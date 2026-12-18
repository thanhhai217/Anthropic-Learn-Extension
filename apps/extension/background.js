chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "backend-fetch") {
    return;
  }

  port.onMessage.addListener((message) => {
    if (message?.type !== "backend-fetch") {
      port.postMessage({
        ok: false,
        error: "Unsupported message type"
      });
      return;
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
          status: response.status
        });
        port.postMessage({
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
        port.postMessage({
          ok: false,
          error: error.message || "Backend fetch failed"
        });
      });
  });
});
