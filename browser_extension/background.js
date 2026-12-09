"use strict";

const extensionAPI = globalThis.browser ?? chrome;

extensionAPI.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "open-review" || !Number.isInteger(sender.tab?.id) ||
      !Number.isInteger(sender.frameId) ||
      !/^[0-9a-f]{32}$/.test(message.id)) return;
  const params = new URLSearchParams({
    id: message.id,
    tab: sender.tab.id,
    frame: sender.frameId,
  });
  if (sender.documentId) params.set("document", sender.documentId);
  extensionAPI.windows.create({
    type: "popup",
    focused: true,
    width: 1080,
    height: 820,
    url: extensionAPI.runtime.getURL("review.html") + "#" + params,
  }).then(() => reply({ok: true}), () => reply({ok: false}));
  return true;
});
