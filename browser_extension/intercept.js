"use strict";

(() => {
  const extensionAPI = globalThis.browser ?? chrome;
  const reviews = new Map();
  const suppressedChanges = new WeakSet();
  const editorURL = extensionAPI.runtime.getURL("review.html");
  const acceptedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
  const allowedBytes = 32 * 1024 * 1024;

  function isImage(file) {
    return file.type.startsWith("image/") ||
      /\.(?:png|jpe?g|webp|gif|avif|bmp|svg|heic|heif|ico|tiff?)$/i.test(file.name);
  }

  function warn(message) {
    window.alert("Image Redactor\n\n" + message);
  }

  async function requestReview(files, target, mode) {
    const images = files.filter(isImage);
    if (images.some((file) => !acceptedTypes.has(file.type) || file.size > allowedBytes)) {
      warn("This selection was stopped. Review supports PNG, JPEG and WebP up to 32 MB per image.");
      return;
    }
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      (byte) => byte.toString(16).padStart(2, "0")).join("");
    const expiry = setTimeout(() => reviews.delete(id), 30 * 60 * 1000);
    reviews.set(id, {files, images, target, mode, expiry, output: []});
    try {
      const result = await extensionAPI.runtime.sendMessage({type: "open-review", id});
      if (result?.ok) return;
    } catch {
      // The extension may have been reloaded since this tab opened.
    }
    discard(id);
    warn("The review window could not open. Reload this tab and try again.");
  }

  function discard(id) {
    const review = reviews.get(id);
    if (review) clearTimeout(review.expiry);
    reviews.delete(id);
  }

  window.addEventListener("paste", (event) => {
    if (!event.isTrusted) return;
    const files = Array.from(event.clipboardData?.files || []);
    if (!files.some(isImage)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    requestReview(files, event.composedPath()[0], "paste");
  }, true);

  function interceptSelection(event) {
    if (!event.isTrusted) return;
    const input = event.composedPath()[0];
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    if (event.type === "change" && suppressedChanges.delete(input)) {
      event.stopImmediatePropagation();
      return;
    }
    if (event.type === "input") suppressedChanges.delete(input);
    const files = Array.from(input.files);
    if (!files.some(isImage)) return;
    event.stopImmediatePropagation();
    if (event.type === "input") suppressedChanges.add(input);
    input.value = "";
    requestReview(files, input, "upload");
  }

  window.addEventListener("input", interceptSelection, true);
  window.addEventListener("change", interceptSelection, true);

  function readImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Could not read the selected image."));
      reader.readAsDataURL(file);
    });
  }

  async function handle(message, review) {
    const {id, type, index} = message;
    if (type === "cancel") {
      discard(id);
      return {ok: true};
    }
    if (type === "next") {
      const position = review.output.length;
      return {
        url: await readImage(review.images[position]),
        index: position,
        total: review.images.length,
        mode: review.mode,
      };
    }
    const useOriginal = type === "original";
    const pngPrefix = "data:image/png;base64,";
    if ((!useOriginal && type !== "approve") || index !== review.output.length ||
        index >= review.images.length || review.approving ||
        (!useOriginal && (typeof message.url !== "string" || !message.url.startsWith(pngPrefix) ||
          message.url.length > 4 * Math.ceil(45 * 1024 * 1024 / 3) + 32))) {
      throw new Error("Could not accept the reviewed image.");
    }

    review.approving = true;
    try {
      if (reviews.get(id) !== review) throw new Error("This review was canceled.");
      const file = useOriginal ? review.images[index] : new File(
        [Uint8Array.fromBase64(message.url.slice(pngPrefix.length))],
        `redacted-${index + 1}.png`, {type: "image/png"},
      );
      review.output.push(file);
      if (review.output.length < review.images.length) return {more: true};

      const {target, files, mode, output} = review;
      discard(id);
      if (!target?.isConnected || (mode === "upload" && target.type !== "file")) {
        throw new Error("The original field is no longer available. Download the redacted image and attach it manually.");
      }
      const transfer = new DataTransfer();
      let nextImage = 0;
      for (const original of files) {
        transfer.items.add(isImage(original) ? output[nextImage++] : original);
      }
      if (mode === "upload") {
        target.files = transfer.files;
        target.dispatchEvent(new Event("input", {bubbles: true, composed: true}));
        target.dispatchEvent(new Event("change", {bubbles: true}));
      } else {
        target.dispatchEvent(new ClipboardEvent("paste", {
          clipboardData: transfer, bubbles: true, cancelable: true, composed: true,
        }));
      }
      return {more: false, includesOriginal: output.some((file, index) => file === review.images[index])};
    } finally {
      review.approving = false;
    }
  }

  extensionAPI.runtime.onMessage.addListener((message, sender, reply) => {
    if (!sender.url || sender.url.split("#")[0] !== editorURL) return;
    const review = reviews.get(message?.id);
    if (!review) {
      reply({error: "This review expired or the original tab was refreshed."});
      return;
    }
    handle(message, review).then(reply, (error) => reply({error: error.message}));
    return true;
  });
})();
