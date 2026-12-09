"use strict";

const address = new URLSearchParams(location.hash.slice(1));
const extensionAPI = globalThis.browser ?? chrome;
const reviewId = address.get("id");
const sourceTab = Number(address.get("tab"));
const sourceDocument = address.get("document");
const sourceFrame = Number(address.get("frame"));
let currentReview;
let busy = true;
let done = false;
const closePreferenceKey = "closeRedactor";
const closeRedactor = $("close-redactor");
closeRedactor.checked = localStorage.getItem(closePreferenceKey) === "true";
closeRedactor.onchange = () => {
  localStorage.setItem(closePreferenceKey, String(closeRedactor.checked));
};
window.addEventListener("storage", (event) => {
  if (event.key === closePreferenceKey) closeRedactor.checked = event.newValue === "true";
});

function sendToSource(type, fields = {}) {
  const destination = sourceDocument ? {documentId: sourceDocument} : {frameId: sourceFrame};
  return extensionAPI.tabs.sendMessage(sourceTab, {type, id: reviewId, ...fields}, destination);
}

function refreshApproval() {
  $("approve").disabled = busy || done || !batches.length || !!scan;
  $("use-original").disabled = busy || done || !loaded || !!scan;
}

async function loadNextImage() {
  const result = await sendToSource("next");
  if (result.error) throw new Error(result.error);
  const blob = await (await fetch(result.url)).blob();
  currentReview = result;
  loaded = false;
  batches = [];
  refresh();
  await importImage(new File([blob], "review-image", {type: blob.type}));
  const mode = result.mode === "upload" ? "upload" : "paste";
  $("review-details").textContent = `Review image ${result.index + 1} of ${result.total} for ${mode}.`;
  if (loaded && !$("status").classList.contains("error")) {
    status("Mask the sensitive details, then approve the redacted image.");
  }
}

function asDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not encode the redacted PNG."));
    reader.readAsDataURL(blob);
  });
}

async function initReview() {
  try {
    await loadNextImage();
  } catch (error) {
    status(error.message || "Could not open the image review.", true);
  } finally {
    busy = false;
    refreshApproval();
  }
}

$("cancel-review").onclick = async () => {
  if (!done) {
    try {
      await sendToSource("cancel");
    } catch {
      // The original document may already be closed.
    }
  }
  window.close();
};
async function submitReview(useOriginal) {
  busy = true;
  refreshApproval();
  try {
    const fields = {index: currentReview.index};
    if (!useOriginal) {
      const blob = await renderPng();
      if (blob.size > 45 * 1024 * 1024) {
        throw new Error("This PNG is too large to return automatically. Download it and attach it manually.");
      }
      fields.url = await asDataURL(blob);
    }
    const response = await sendToSource(useOriginal ? "original" : "approve", fields);
    if (response.error) throw new Error(response.error);
    if (response.more) {
      done = true;
      await loadNextImage();
      done = false;
    } else {
      done = true;
      if (!useOriginal && closeRedactor.checked) {
        window.close();
        return;
      }
      $("cancel-review").textContent = "Close review";
      $("review-details").textContent = response.includesOriginal
        ? "Reviewed selection returned to the original tab."
        : "Redacted image returned to the original tab.";
      status(useOriginal
        ? "The original image was passed back without redaction. Check the website to confirm it accepted the image."
        : "Check the original tab. If the website did not accept the image, download the PNG and attach it manually.");
    }
  } catch (error) {
    status(error.message || "Could not return the image. Download the PNG and attach it manually.", true);
  } finally {
    busy = false;
    refreshApproval();
  }
}

$("approve").onclick = () => submitReview(false);
$("use-original").onclick = () => submitReview(true);

const downloadNormally = $("download").onclick;
$("download").onclick = async () => {
  if (!closeRedactor.checked) return downloadNormally();
  if (busy) return;
  busy = true;
  refreshApproval();
  try {
    // A data URL remains valid after the review window closes.
    await extensionAPI.downloads.download({
      url: await asDataURL(await renderPng()),
      filename: "redacted.png",
      saveAs: true,
    });
    if (!done) await sendToSource("cancel").catch(() => {});
    window.close();
  } catch (error) {
    status(error.message || "Could not download the redacted PNG.", true);
  } finally {
    busy = false;
    refreshApproval();
  }
};

document.addEventListener("redactionchange", refreshApproval);
$("privacy").textContent = "Manual editing stays in this browser. For automatic form-text detection, run the Python app on this computer at 127.0.0.1:3000.";
initReview();
