"use strict";

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d", {alpha: false});
const original = document.createElement("canvas");
const source = original.getContext("2d", {alpha: false});
const pixelBuffer = document.createElement("canvas");
const pixelCtx = pixelBuffer.getContext("2d", {alpha: false});
const supported = new Set(["image/png", "image/jpeg", "image/webp"]);
const maxPixels = 24_000_000;

let loaded = false;
let importVersion = 0;
let imageVersion = 0;
let scan;
let scannedLines;
let batches = [];
let drag;
let frame;

function status(message, error = false) {
  $("status").textContent = message;
  $("status").classList.toggle("error", error);
}

function selectedStyle() {
  return document.querySelector('input[name="style"]:checked').value;
}

function refresh() {
  $("empty").hidden = loaded;
  canvas.hidden = !loaded;
  $("replace").hidden = !loaded;
  $("detect").disabled = !loaded || !!scan;
  $("detect-faces").disabled = !loaded || !!scan;
  $("cover").disabled = !loaded;
  for (const id of ["undo", "clear", "download"]) {
    $(id).disabled = !batches.length;
  }
  const total = batches.reduce((sum, batch) => sum + batch.length, 0);
  $("count").textContent = loaded ? `${total} ${total === 1 ? "region" : "regions"}` : "";
  document.dispatchEvent(new Event("redactionchange"));
}

function pixelateRegion(target, x, y, w, h) {
  const blockSize = Math.max(12, Math.round(Math.min(w, h) / 2.5));
  const cols = Math.max(1, Math.ceil(w / blockSize));
  const rows = Math.max(1, Math.ceil(h / blockSize));

  pixelBuffer.width = cols;
  pixelBuffer.height = rows;
  pixelCtx.imageSmoothingEnabled = true;
  pixelCtx.drawImage(original, x, y, w, h, 0, 0, cols, rows);

  target.save();
  target.imageSmoothingEnabled = false;
  target.drawImage(pixelBuffer, 0, 0, cols, rows, x, y, w, h);
  target.restore();
}

function paint(target, showDrag = false) {
  target.drawImage(original, 0, 0);
  const regions = batches.flat();
  for (const {x, y, w, h, style} of regions) {
    if (style === "pixelate") pixelateRegion(target, x, y, w, h);
  }
  target.fillStyle = "#151522";
  for (const {x, y, w, h, style} of regions) {
    if (style === "solid") target.fillRect(x, y, w, h);
  }
  if (showDrag && drag) {
    const {x, y, w, h} = rectangle(drag.start, drag.end);
    const scale = canvas.width / canvas.getBoundingClientRect().width;
    target.fillStyle = "#6650d044";
    target.fillRect(x, y, w, h);
    target.strokeStyle = "#9c89ff";
    target.lineWidth = 2 * scale;
    target.strokeRect(x, y, w, h);
  }
}

function redraw() {
  if (frame) cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    frame = null;
    if (loaded) paint(ctx, true);
  });
}

function addRegions(regions) {
  batches.push(regions);
  refresh();
  redraw();
}

function setImage(image, width, height) {
  scan?.abort();
  scan = null;
  scannedLines = null;
  imageVersion++;
  batches = [];
  drag = null;
  original.width = canvas.width = width;
  original.height = canvas.height = height;
  source.fillStyle = "white";
  source.fillRect(0, 0, width, height);
  source.drawImage(image, 0, 0);
  loaded = true;
  $("details").textContent = `${width.toLocaleString()} × ${height.toLocaleString()} px`;
  status("Scan for form text or drag to mark an area.");
  refresh();
  redraw();
}

async function importImage(file) {
  const version = ++importVersion;
  if (!supported.has(file.type)) {
    status("Choose a PNG, JPEG or WebP image.", true);
    return;
  }
  if (file.size > 32 * 1024 * 1024) {
    status("Choose an image up to 32 MB.", true);
    return;
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (version !== importVersion) return;
    if (image.naturalWidth * image.naturalHeight > maxPixels ||
        Math.max(image.naturalWidth, image.naturalHeight) > 8192) {
      status("Choose an image up to 24 megapixels and 8,192 px per side.", true);
      return;
    }
    setImage(image, image.naturalWidth, image.naturalHeight);
  } catch {
    if (version === importVersion) status("Could not open this image.", true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function pngBlob(image) {
  return new Promise((resolve, reject) => {
    image.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not create a PNG."));
    }, "image/png");
  });
}

async function scanImage(path, controller) {
  const blob = await pngBlob(original);
  const base = document.documentElement.dataset.ocrEndpoint || location.href;
  const response = await fetch(new URL(path, base), {
    method: "POST",
    body: blob,
    signal: controller.signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Image detection failed.");
  return result;
}

function newRegions(regions) {
  const key = ({x, y, w, h, style}) => [x, y, w, h, style].join(",");
  const existing = new Set(batches.flat().map(key));
  return regions.filter((region) => !existing.has(key(region)));
}

async function detect() {
  const version = imageVersion;
  const controller = new AbortController();
  const style = selectedStyle();
  const phrases = $("phrases").value.split("\n").map(textTokens).filter((tokens) => tokens.length);
  scan = controller;
  refresh();
  status("Scanning for form fields and additional text…");
  try {
    if (!scannedLines) {
      const result = await scanImage("/detect", controller);
      if (version !== imageVersion) return;
      const pixels = source.getImageData(0, 0, original.width, original.height);
      scannedLines = result.lines.map((line) => line.map((word) => ({
        ...word,
        inField: insideOutlinedField(word, pixels),
      })));
    }
    const {selected, unmatched} = matchingWords(scannedLines, phrases);
    const regions = newRegions(selected.map((word) => paddedRegion(word, style)));
    let message;
    if (regions.length) {
      addRegions(regions);
      message = `Marked ${regions.length} text ${regions.length === 1 ? "region" : "regions"}.`;
    } else {
      message = selected.length ? "The matching text already has marks in this style." :
        "No form text or added phrases matched.";
    }
    if (unmatched) {
      message += ` ${unmatched} of ${phrases.length} added ${phrases.length === 1 ? "entry" : "entries"} could not be found.`;
    }
    status(`${message} Review the image and mark anything the scan missed.`);
  } catch (error) {
    if (version === imageVersion) status(error.message || "Text detection failed.", true);
  } finally {
    if (scan === controller) {
      scan = null;
      refresh();
    }
  }
}

async function redactFaces() {
  const version = imageVersion;
  const controller = new AbortController();
  const style = selectedStyle();
  scan = controller;
  refresh();
  status("Scanning for faces…");
  try {
    const {faces} = await scanImage("/detect-faces", controller);
    if (version !== imageVersion) return;
    const regions = newRegions(faces.map((face) => ({...face, style})));
    if (regions.length) addRegions(regions);
    const message = regions.length
      ? `Marked ${regions.length} ${regions.length === 1 ? "face" : "faces"}.`
      : faces.length ? "The detected faces already have marks in this style." : "No faces detected.";
    status(`${message} Review the image and mark any missed faces by hand.`);
  } catch (error) {
    if (version === imageVersion) status(error.message || "Face detection failed.", true);
  } finally {
    if (scan === controller) {
      scan = null;
      refresh();
    }
  }
}

function textTokens(value) {
  return value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+|[^\s]/gu) || [];
}

function matchingWords(lines, phrases) {
  const selected = new Set();
  const matched = new Set();
  for (const line of lines) {
    const tokens = line.flatMap((word) => {
      if (word.inField) selected.add(word);
      return textTokens(word.text).map((value) => ({value, word}));
    });
    for (const phrase of phrases) {
      for (let i = 0; i <= tokens.length - phrase.length; i++) {
        if (phrase.every((value, offset) => value === tokens[i + offset].value)) {
          matched.add(phrase);
          tokens.slice(i, i + phrase.length).forEach(({word}) => selected.add(word));
        }
      }
    }
  }
  return {selected: [...selected], unmatched: phrases.length - matched.size};
}

function paddedRegion({x, y, w, h}, style) {
  const padding = Math.max(3, Math.round(h * 0.16));
  const left = Math.max(0, x - padding);
  const top = Math.max(0, y - padding);
  const bottom = Math.min(original.height, y + h + padding);
  const step = Math.max(80, Math.round(h * 4));
  const quantizedWidth = Math.ceil((w + padding * 2) / step) * step;
  const right = Math.min(original.width, left + quantizedWidth);
  return {x: left, y: top, w: right - left, h: bottom - top, style};
}

function insideOutlinedField(word, {data, width, height}) {
  const {x, y, w, h} = word;
  // Find color transitions outside the word, then verify they form an outline.
  function edge(px, py, horizontal) {
    const step = horizontal ? width : 1;
    const center = (py * width + px) * 4;
    const offset = 4 * step;
    return [0, 1, 2].some((channel) => {
      const before = data[center - offset + channel];
      const current = data[center + channel];
      const after = data[center + offset + channel];
      return Math.max(before, current, after) - Math.min(before, current, after) >= 24;
    });
  }
  function findEdge(start, end, direction, matches) {
    for (let point = start; direction * point <= direction * end; point += direction) {
      if (matches(point)) return point;
    }
    return null;
  }
  function sample(start, length) {
    return [0.22, 0.5, 0.78].map((fraction) => Math.round(start + fraction * length));
  }

  const gap = Math.max(2, Math.round(h * 0.13));
  const acrossWord = sample(x, w - 1);
  const horizontalEdge = (row) => acrossWord.every((column) => edge(column, row, true));
  const top = findEdge(y - gap, Math.max(1, y - h * 5), -1, horizontalEdge);
  const bottom = findEdge(y + h - 1 + gap, Math.min(height - 2, y + h * 6), 1, horizontalEdge);
  if (top === null || bottom === null || bottom - top < h * 1.4 || bottom - top > h * 9) {
    return false;
  }
  const rows = sample(top, bottom - top);
  const verticalEdge = (column) => rows.every((row) => edge(column, row, false));
  const left = findEdge(x - gap, 1, -1, verticalEdge);
  const right = findEdge(x + w - 1 + gap, width - 2, 1, verticalEdge);
  if (left === null || right === null || right - left < h * 3) return false;
  return sample(left, right - left).every((column) =>
    edge(column, top, true) && edge(column, bottom, true));
}

function imagePoint(event) {
  const bounds = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(canvas.width, Math.round((event.clientX - bounds.left) * canvas.width / bounds.width))),
    y: Math.max(0, Math.min(canvas.height, Math.round((event.clientY - bounds.top) * canvas.height / bounds.height))),
  };
}

function rectangle(a, b) {
  return {x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y)};
}

canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || drag) return;
  const point = imagePoint(event);
  drag = {id: event.pointerId, start: point, end: point};
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", (event) => {
  if (event.pointerId !== drag?.id) return;
  drag.end = imagePoint(event);
  redraw();
});
canvas.addEventListener("pointerup", (event) => {
  if (event.pointerId !== drag?.id) return;
  const region = rectangle(drag.start, imagePoint(event));
  drag = null;
  if (region.w && region.h) {
    addRegions([{...region, style: selectedStyle()}]);
    status("Region added.");
  } else {
    redraw();
  }
});
canvas.addEventListener("lostpointercapture", (event) => {
  if (event.pointerId !== drag?.id) return;
  drag = null;
  redraw();
});

for (const id of ["browse", "replace"]) $(id).onclick = () => $("file").click();
$("file").onchange = () => {
  const file = $("file").files[0];
  if (file) importImage(file);
  $("file").value = "";
};
window.addEventListener("paste", (event) => {
  if (document.documentElement.dataset.ocrEndpoint) return;
  const file = [...(event.clipboardData?.files || [])].find((item) => item.type.startsWith("image/"));
  if (!file) return;
  event.preventDefault();
  importImage(file);
});
$("paste").onclick = async () => {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((value) => supported.has(value));
      if (type) {
        await importImage(await item.getType(type));
        return;
      }
    }
    status("Copy a PNG, JPEG or WebP image first.", true);
  } catch {
    status("Use Ctrl+V or ⌘V to paste an image, or choose a file.", true);
  }
};
window.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  if (document.documentElement.dataset.ocrEndpoint) return;
  $("stage").classList.add("dragging");
});
window.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) $("stage").classList.remove("dragging");
});
window.addEventListener("drop", (event) => {
  event.preventDefault();
  if (document.documentElement.dataset.ocrEndpoint) return;
  $("stage").classList.remove("dragging");
  const file = event.dataTransfer.files[0];
  if (file) importImage(file);
});

$("sample").onclick = () => {
  importVersion++;
  const sample = document.createElement("canvas");
  sample.width = 1000;
  sample.height = 580;
  const ink = sample.getContext("2d");
  ink.fillStyle = "#eae6f8";
  ink.fillRect(0, 0, 1000, 580);
  ink.fillStyle = "#ffffff";
  ink.beginPath();
  ink.roundRect(65, 55, 870, 470, 26);
  ink.fill();
  ink.fillStyle = "#32265b";
  ink.font = "bold 55px system-ui";
  ink.fillText("Shipping details", 108, 143);
  const fields = [["Recipient", "Taylor Example"], ["Street address", "47 Sample Lane"]];
  for (const [index, [label, value]] of fields.entries()) {
    const y = 194 + index * 122;
    ink.font = "24px system-ui";
    ink.fillText(label, 108, y);
    ink.strokeStyle = "#8d849f";
    ink.lineWidth = 2;
    ink.beginPath();
    ink.roundRect(108, y + 14, 560, 65, 7);
    ink.stroke();
    ink.font = "30px system-ui";
    ink.fillText(value, 129, y + 57);
  }
  ink.font = "24px system-ui";
  ink.fillText("Order 0042", 108, 480);
  setImage(sample, sample.width, sample.height);
};

$("detect").onclick = detect;
$("detect-faces").onclick = redactFaces;
$("undo").onclick = () => {
  batches.pop();
  refresh();
  redraw();
  status("Last edit undone.");
};
$("clear").onclick = () => {
  batches = [];
  refresh();
  redraw();
  status("All regions cleared.");
};
$("cover").onclick = () => {
  addRegions([{x: 0, y: 0, w: original.width, h: original.height, style: "solid"}]);
  status("Entire image masked.");
};
document.querySelectorAll('input[name="style"]').forEach((input) => {
  input.onchange = () => {
    $("style-help").textContent = selectedStyle() === "solid" ?
      "Solid masks replace the covered pixels." : "Pixelation can leave details recognizable. Use solid masks for sensitive information.";
  };
});

function renderPng() {
  const output = document.createElement("canvas");
  output.width = original.width;
  output.height = original.height;
  paint(output.getContext("2d", {alpha: false}));
  return pngBlob(output);
}

$("download").onclick = async () => {
  try {
    const url = URL.createObjectURL(await renderPng());
    const link = document.createElement("a");
    link.href = url;
    link.download = "redacted.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status("Redacted PNG exported.");
  } catch (error) {
    status(error.message, true);
  }
};

if (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
  $("privacy").textContent = "Text and face detection run on your computer. Manual editing and PNG export run in this browser.";
}
refresh();
