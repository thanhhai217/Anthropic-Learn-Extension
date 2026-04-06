chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "backend-fetch") {
    return false;
  }

  console.log("[subtitle:bg] fetch start", {
    url: message.url,
    options: message.options
  });

  fetch(message.url, message.options || {})
    .then(async (response) => {
      const text = await response.text();
      console.log("[subtitle:bg] fetch done", {
        url: message.url,
        status: response.status,
        text
      });
      sendResponse({
        ok: true,
        status: response.status,
        text
      });
    })
    .catch((error) => {
      console.error("[subtitle:bg] fetch error", {
        url: message.url,
        error: error.message || "Backend fetch failed"
      });
      sendResponse({
        ok: false,
        error: error.message || "Backend fetch failed"
      });
    });

  return true;
});
