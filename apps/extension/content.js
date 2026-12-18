const DEFAULT_BACKEND_URL = "http://localhost:8787";
const OVERLAY_ID = "vi-subtitle-overlay";
const CACHE_STORAGE_KEY = "subtitleCache";
const CONTROL_PANEL_ID = "vi-subtitle-controls";
const STATUS_STORAGE_KEY = "subtitleJobStatus";

let cues = [];
let lastVideo = null;
let syncTimer = null;
let currentOverlay = null;
let currentSubtitleUrl = null;
let currentVideoId = null;
let currentSettings = null;
let cueTextMap = new Map();
let captionObserver = null;
let currentMountContainer = null;

function logDebug(label, payload) {
  console.log(`[subtitle:content] ${label}`, payload ?? "");
}

async function extensionFetch(url, options = {}) {
  try {
    const response = await fetch(url, options);
    const text = await response.text();

    return {
      ok: true,
      status: response.status,
      text
    };
  } catch (error) {
    return {
      ok: false,
      error: error.message || "Request failed"
    };
  }
}

function formatElapsed(elapsedMs = 0) {
  const totalSeconds = Math.max(0, Math.round(elapsedMs / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function buildProgressMessage(progress) {
  const completedCues = progress.completedCues || 0;
  const totalCues = progress.totalCues || 0;
  const percent = totalCues ? Math.min(100, Math.round((completedCues / totalCues) * 100)) : 0;
  const completedSegments = progress.completedSegments || 0;
  const totalSegments = progress.totalSegments || 0;
  const elapsed = formatElapsed(progress.elapsedMs || 0);

  return `Đang dịch... ${percent}% (${completedCues}/${totalCues} câu, ${completedSegments}/${totalSegments} đoạn, ${elapsed})`;
}

async function extensionFetchNdjson(url, options = {}, onEvent) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const text = await response.text();
    return {
      ok: false,
      status: response.status,
      text
    };
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return {
      ok: false,
      status: response.status,
      text: text || "Streaming is not supported in this browser context."
    };
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let finalEvent = null;

  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });

    let newlineIndex = buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);

      if (line) {
        const event = JSON.parse(line);
        finalEvent = event;
        await onEvent?.(event);
      }

      newlineIndex = buffer.indexOf("\n");
    }

    if (done) {
      const trailingLine = buffer.trim();
      if (trailingLine) {
        const event = JSON.parse(trailingLine);
        finalEvent = event;
        await onEvent?.(event);
      }
      break;
    }
  }

  return {
    ok: true,
    status: response.status,
    event: finalEvent
  };
}

function setControlPanelStatus(message, state = "info") {
  const statusNode = document.querySelector(`#${CONTROL_PANEL_ID} [data-role="status"]`);
  if (!statusNode) {
    return;
  }

  statusNode.textContent = message;
  statusNode.dataset.state = state;
  logDebug("controlPanel:status", { message, state });
}

async function publishStatus(message, state = "info") {
  const payload = {
    message,
    state,
    updatedAt: Date.now()
  };

  setControlPanelStatus(message, state);
  await chrome.storage.local.set({
    [STATUS_STORAGE_KEY]: payload
  });
}

async function getSettings() {
  const data = await chrome.storage.sync.get({
    backendUrl: DEFAULT_BACKEND_URL,
    provider: "",
    enabled: true,
    bilingualMode: true
  });

  const settings = {
    backendUrl: String(data.backendUrl || DEFAULT_BACKEND_URL).replace(/\/$/, ""),
    provider: String(data.provider || ""),
    enabled: Boolean(data.enabled),
    bilingualMode: Boolean(data.bilingualMode)
  };

  logDebug("getSettings", settings);
  return settings;
}

async function setSettings(nextSettings) {
  await chrome.storage.sync.set(nextSettings);
  currentSettings = {
    ...(currentSettings || {}),
    ...nextSettings
  };
  logDebug("setSettings", currentSettings);
}

function waitForVideo(timeoutMs = 15000) {
  return new Promise((resolve) => {
    const existing = document.querySelector("video");
    if (existing) {
      resolve(existing);
      return;
    }

    const observer = new MutationObserver(() => {
      const video = document.querySelector("video");
      if (video) {
        observer.disconnect();
        resolve(video);
      }
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });

    setTimeout(() => {
      observer.disconnect();
      resolve(null);
    }, timeoutMs);
  });
}

function findPlaybackJsonUrl() {
  const entries = performance.getEntriesByType("resource");
  const directMatch = entries.find((entry) => /\/playback\.json/i.test(entry.name));
  const playbackUrl = directMatch?.name || null;
  logDebug("findPlaybackJsonUrl", playbackUrl);
  return playbackUrl;
}

function extractVideoIdFromPlaybackUrl(playbackUrl) {
  const match = playbackUrl.match(/\/media\/([^/]+)\/playback\.json/i);
  return match?.[1] || null;
}

async function fetchEnglishSubtitleUrl() {
  const playbackUrl = findPlaybackJsonUrl();
  if (!playbackUrl) {
    throw new Error("JW playback.json not found");
  }

  const backendResponse = await extensionFetch(playbackUrl, {
    method: "GET"
  });

  if (!backendResponse?.ok) {
    throw new Error(backendResponse?.error || "Cannot load playback.json.");
  }

  if (backendResponse.status < 200 || backendResponse.status >= 300) {
    throw new Error(`Cannot load playback.json: ${backendResponse.status}`);
  }

  let data;
  try {
    data = JSON.parse(backendResponse.text || "{}");
  } catch (_error) {
    throw new Error("JW playback.json returned invalid JSON.");
  }

  logDebug("playbackJson", data);

  const tracks = data.playlist?.[0]?.tracks || [];
  const englishTrack = tracks.find(
    (track) => track.kind === "captions" && String(track.label || "").toLowerCase() === "english"
  );

  if (!englishTrack?.file) {
    throw new Error("English subtitle track not found");
  }

  const result = {
    subtitleUrl: englishTrack.file,
    videoId: extractVideoIdFromPlaybackUrl(playbackUrl)
  };
  logDebug("englishSubtitleTrack", result);
  return result;
}

function ensureOverlay(video) {
  const playerContainer =
    video.closest(".jwplayer") ||
    document.querySelector(".jwplayer") ||
    video.closest(".video-player") ||
    document.querySelector(".video-player") ||
    video.parentElement ||
    document.querySelector(".video-max");

  if (!playerContainer) {
    throw new Error("Player container not found");
  }

  const mountContainer = playerContainer;
  currentMountContainer = mountContainer;

  const computedStyle = window.getComputedStyle(mountContainer);
  if (computedStyle.position === "static") {
    mountContainer.style.position = "relative";
  }

  let overlay = document.getElementById(OVERLAY_ID);
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.innerHTML = `
      <div class="vi-subtitle-overlay__inner">
        <div class="vi-subtitle-overlay__english"></div>
        <div class="vi-subtitle-overlay__text"></div>
      </div>
    `;
    mountContainer.appendChild(overlay);
    logDebug("ensureOverlay:created", {
      tag: mountContainer.tagName,
      id: mountContainer.id || "",
      className: mountContainer.className || ""
    });
  }

  if (!document.getElementById("vi-subtitle-style")) {
    const style = document.createElement("style");
    style.id = "vi-subtitle-style";
    style.textContent = `
      #${OVERLAY_ID} {
        position: absolute;
        left: 5%;
        right: 5%;
        bottom: 10%;
        z-index: 30;
        display: flex;
        justify-content: center;
        pointer-events: none;
      }
      #${OVERLAY_ID} .vi-subtitle-overlay__inner {
        max-width: 88%;
        padding: 10px 16px 12px;
        border-radius: 16px;
        background: rgba(12, 18, 28, 0.78);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.25);
        backdrop-filter: blur(6px);
        color: #f7f4ea;
        text-align: center;
      }
      #${OVERLAY_ID} .vi-subtitle-overlay__english {
        font-size: 14px;
        line-height: 1.3;
        color: rgba(236, 242, 255, 0.88);
        margin-bottom: 4px;
        text-shadow: rgba(0, 0, 0, 0.55) 0 2px 8px;
        white-space: pre-wrap;
        font-family: "Segoe UI", "Helvetica Neue", Arial, "Noto Sans", sans-serif;
      }
      #${OVERLAY_ID} .vi-subtitle-overlay__text {
        font-size: 18px;
        line-height: 1.35;
        text-shadow: rgba(0, 0, 0, 0.65) 0 2px 8px;
        white-space: pre-wrap;
        font-weight: 600;
        font-family: "Tahoma", "Segoe UI", "Helvetica Neue", Arial, "Noto Sans", sans-serif;
        letter-spacing: 0.01em;
      }
      @media (max-width: 900px) {
        #${OVERLAY_ID} {
          bottom: 16%;
        }
        #${OVERLAY_ID} .vi-subtitle-overlay__english {
          font-size: 12px;
        }
        #${OVERLAY_ID} .vi-subtitle-overlay__text {
          font-size: 18px;
        }
      }
    `;
    document.head.appendChild(style);
  }

  currentOverlay = overlay;
  return overlay;
}

async function fetchEnabledProviders(backendUrl) {
  const response = await extensionFetch(`${backendUrl}/api/providers`, {
    method: "GET"
  });

  if (!response?.ok) {
    throw new Error(response?.error || "Cannot load providers.");
  }

  const payload = JSON.parse(response.text || "{}");
  return (payload.providers || []).filter((provider) => provider.enabled);
}

async function populateProviderSelect(selectNode, backendUrl, selectedProvider) {
  const providers = await fetchEnabledProviders(backendUrl);
  selectNode.innerHTML = providers
    .map(
      (provider) =>
        `<option value="${provider.provider}">${provider.provider} - ${provider.model}</option>`
    )
    .join("");

  if (!providers.length) {
    selectNode.innerHTML = `<option value="">No enabled providers</option>`;
    return;
  }

  selectNode.value = selectedProvider && providers.some((item) => item.provider === selectedProvider)
    ? selectedProvider
    : providers[0].provider;
}

async function ensureControlPanel(video) {
  const overlay = ensureOverlay(video);
  const lessonMainContent =
    document.querySelector("#lesson-main-content") ||
    document.querySelector(".course-fixed-content-video") ||
    overlay.parentElement;

  if (!lessonMainContent) {
    throw new Error("Control panel mount container not found");
  }

  let panel = document.getElementById(CONTROL_PANEL_ID);
  if (!panel) {
    panel = document.createElement("section");
    panel.id = CONTROL_PANEL_ID;
    panel.innerHTML = `
      <div class="vi-subtitle-controls__row">
        <div class="vi-subtitle-controls__brand">
          <span class="vi-subtitle-controls__icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M12 8.5A3.5 3.5 0 1 0 12 15.5A3.5 3.5 0 1 0 12 8.5Z"></path>
              <path d="M19.4 15a1 1 0 0 0 .2 1.1l.1.1a1.2 1.2 0 0 1 0 1.7l-1.6 1.6a1.2 1.2 0 0 1-1.7 0l-.1-.1a1 1 0 0 0-1.1-.2 1 1 0 0 0-.6.9V20a1.2 1.2 0 0 1-1.2 1.2h-2.3A1.2 1.2 0 0 1 10 20v-.2a1 1 0 0 0-.6-.9 1 1 0 0 0-1.1.2l-.1.1a1.2 1.2 0 0 1-1.7 0l-1.6-1.6a1.2 1.2 0 0 1 0-1.7l.1-.1a1 1 0 0 0 .2-1.1 1 1 0 0 0-.9-.6H4A1.2 1.2 0 0 1 2.8 13v-2.3A1.2 1.2 0 0 1 4 9.5h.2a1 1 0 0 0 .9-.6 1 1 0 0 0-.2-1.1l-.1-.1a1.2 1.2 0 0 1 0-1.7l1.6-1.6a1.2 1.2 0 0 1 1.7 0l.1.1a1 1 0 0 0 1.1.2 1 1 0 0 0 .6-.9V4A1.2 1.2 0 0 1 11.1 2.8h2.3A1.2 1.2 0 0 1 14.6 4v.2a1 1 0 0 0 .6.9 1 1 0 0 0 1.1-.2l.1-.1a1.2 1.2 0 0 1 1.7 0l1.6 1.6a1.2 1.2 0 0 1 0 1.7l-.1.1a1 1 0 0 0-.2 1.1 1 1 0 0 0 .9.6h.2A1.2 1.2 0 0 1 21.2 10.7V13A1.2 1.2 0 0 1 20 14.2h-.2a1 1 0 0 0-.4.8Z"></path>
            </svg>
          </span>
          <h3 class="vi-subtitle-controls__title">Playback</h3>
        </div>
        <div class="vi-subtitle-controls__fields">
          <label class="vi-subtitle-controls__field">
            <span>URL</span>
            <input data-role="backend-url" type="url" />
          </label>
          <label class="vi-subtitle-controls__field">
            <span>Provider</span>
            <select data-role="provider"></select>
          </label>
        </div>
        <div class="vi-subtitle-controls__right">
          <div class="vi-subtitle-controls__toggles">
            <label class="vi-subtitle-controls__check">
              <input data-role="enabled" type="checkbox" />
              <span>VN Overlay</span>
            </label>
            <label class="vi-subtitle-controls__check">
              <input data-role="bilingual" type="checkbox" />
              <span>Song ngữ</span>
            </label>
          </div>
          <div class="vi-subtitle-controls__actions">
            <button data-role="save" type="button">Save</button>
            <button data-role="refresh" type="button" class="secondary">Refresh</button>
          </div>
        </div>
      </div>
      <p class="vi-subtitle-controls__status" data-role="status"></p>
    `;
    lessonMainContent.insertAdjacentElement("afterend", panel);

    const style = document.createElement("style");
    style.id = "vi-subtitle-controls-style";
    style.textContent = `
      #${CONTROL_PANEL_ID} {
        width: min(88%, 960px);
        margin: 14px auto 0;
        padding: 10px 12px 8px;
        border-radius: 12px;
        background: #f8fafc;
        box-shadow: 0 4px 6px -1px rgba(15, 23, 42, 0.05), 0 2px 4px -2px rgba(15, 23, 42, 0.05);
        color: #0f172a;
        border: 1px solid #e2e8f0;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__row {
        display: flex;
        align-items: center;
        gap: 14px;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__brand {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: 0 0 auto;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__icon {
        display: inline-flex;
        width: 16px;
        height: 16px;
        color: #4f46e5;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__icon svg {
        width: 100%;
        height: 100%;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__title {
        margin: 0;
        font-size: 13px;
        line-height: 1;
        font-weight: 700;
        color: #1e293b;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__fields {
        flex: 1 1 auto;
        min-width: 0;
        display: grid;
        grid-template-columns: minmax(180px, 1fr) minmax(220px, 1.2fr);
        gap: 10px;
        align-items: center;
        margin: 0;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__field {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        min-height: 28px;
        margin: 0;
      }
      #${CONTROL_PANEL_ID} input[type="url"],
      #${CONTROL_PANEL_ID} select {
        width: 100%;
        min-width: 0;
        height: 28px;
        padding: 4px 8px;
        border-radius: 4px;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        font-size: 12px;
        line-height: 1.2;
        color: #1e293b;
        margin: 0;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__field span {
        font-size: 10px;
        line-height: 1;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: #64748b;
        flex: 0 0 auto;
        white-space: nowrap;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__right {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 12px;
        flex: 0 0 auto;
        min-height: 28px;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__toggles {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 24px;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__check {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        margin: 0;
        font-size: 12px;
        font-weight: 500;
        color: #334155;
        white-space: nowrap;
        line-height: 1;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__check input {
        width: 13px;
        height: 13px;
        accent-color: #4f46e5;
        margin-bottom: 0;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__actions {
        display: flex;
        gap: 6px;
        align-items: center;
        min-height: 24px;
      }
      #${CONTROL_PANEL_ID} button {
        border: 0;
        border-radius: 5px;
        padding: 5px 10px;
        min-height: 24px;
        background: #4338ca;
        color: #ffffff;
        cursor: pointer;
        font-size: 12px;
        line-height: 1;
        font-weight: 700;
        margin: 0;
      }
      #${CONTROL_PANEL_ID} button.secondary {
        background: #475569;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__status {
        margin: 6px 0 0;
        min-height: 14px;
        font-size: 11px;
        line-height: 1.2;
        color: #64748b;
        text-align: right;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__status[data-state="loading"] {
        color: #1d4ed8;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__status[data-state="success"] {
        color: #047857;
      }
      #${CONTROL_PANEL_ID} .vi-subtitle-controls__status[data-state="error"] {
        color: #b91c1c;
      }
      @media (max-width: 900px) {
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__row {
          flex-wrap: wrap;
          align-items: flex-start;
        }
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__fields {
          width: 100%;
          grid-template-columns: 1fr;
        }
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__right {
          width: 100%;
          justify-content: space-between;
          flex-wrap: wrap;
        }
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__actions {
          justify-content: flex-end;
        }
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__status {
          text-align: left;
        }
      }
      @media (max-width: 640px) {
        #${CONTROL_PANEL_ID} {
          width: min(92%, 960px);
          padding: 10px;
        }
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__field {
          flex-direction: column;
          align-items: stretch;
          gap: 4px;
        }
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__right {
          gap: 10px;
        }
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__toggles {
          width: 100%;
          justify-content: flex-start;
          flex-wrap: wrap;
        }
        #${CONTROL_PANEL_ID} .vi-subtitle-controls__actions {
          width: 100%;
          justify-content: flex-start;
        }
      }
    `;

    if (!document.getElementById(style.id)) {
      document.head.appendChild(style);
    }

    logDebug("ensureControlPanel:created", {
      anchorTag: lessonMainContent.tagName,
      anchorId: lessonMainContent.id || "",
      anchorClass: lessonMainContent.className || ""
    });

    const backendUrlInput = panel.querySelector('[data-role="backend-url"]');
    const providerSelect = panel.querySelector('[data-role="provider"]');
    const enabledInput = panel.querySelector('[data-role="enabled"]');
    const bilingualInput = panel.querySelector('[data-role="bilingual"]');
    const saveButton = panel.querySelector('[data-role="save"]');
    const refreshButton = panel.querySelector('[data-role="refresh"]');

    const syncForm = async () => {
      const settings = await getSettings();
      backendUrlInput.value = settings.backendUrl;
      enabledInput.checked = settings.enabled;
      bilingualInput.checked = settings.bilingualMode;
      await populateProviderSelect(providerSelect, settings.backendUrl, settings.provider);
      const statusData = await chrome.storage.local.get({
        [STATUS_STORAGE_KEY]: null
      });
      if (statusData[STATUS_STORAGE_KEY]?.message) {
        setControlPanelStatus(
          statusData[STATUS_STORAGE_KEY].message,
          statusData[STATUS_STORAGE_KEY].state || "info"
        );
      }
    };

    backendUrlInput.addEventListener("change", async () => {
      try {
        await populateProviderSelect(providerSelect, backendUrlInput.value.trim().replace(/\/$/, ""), providerSelect.value);
      } catch (error) {
        await publishStatus(error.message || "Cannot load providers.", "error");
      }
    });

    saveButton.addEventListener("click", async () => {
      try {
        const payload = {
          backendUrl: backendUrlInput.value.trim().replace(/\/$/, "") || DEFAULT_BACKEND_URL,
          provider: providerSelect.value,
          enabled: enabledInput.checked,
          bilingualMode: bilingualInput.checked
        };
        await setSettings(payload);
        await checkExistingTranslation();
      } catch (error) {
        await publishStatus(error.message || "Save failed.", "error");
      }
    });

    refreshButton.addEventListener("click", async () => {
      try {
        const payload = {
          backendUrl: backendUrlInput.value.trim().replace(/\/$/, "") || DEFAULT_BACKEND_URL,
          provider: providerSelect.value,
          enabled: enabledInput.checked,
          bilingualMode: bilingualInput.checked
        };
        await setSettings(payload);
        await loadTranslations({ forceRefresh: true });
      } catch (error) {
        await publishStatus(error.message || "Refresh failed.", "error");
      }
    });

    await syncForm();
  }

  return panel;
}

function renderCurrentCue(video, overlay) {
  const currentTime = video.currentTime;
  const currentCue = cues.find((cue) => currentTime >= cue.startSeconds && currentTime <= cue.endSeconds);
  const englishNode = overlay.querySelector(".vi-subtitle-overlay__english");
  const textNode = overlay.querySelector(".vi-subtitle-overlay__text");

  englishNode.textContent = currentSettings?.bilingualMode ? currentCue?.text || "" : "";
  textNode.textContent = currentCue?.translatedText || "";
  overlay.style.display =
    currentSettings?.enabled && currentCue?.translatedText ? "flex" : "none";
}

function normalizeCaptionText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function renderFromVisibleCaption(overlay) {
  const captionNode = document.querySelector(".jw-text-track-cue");
  const visibleEnglish = normalizeCaptionText(captionNode?.textContent || "");
  const translatedText = cueTextMap.get(visibleEnglish) || "";
  const englishNode = overlay.querySelector(".vi-subtitle-overlay__english");
  const textNode = overlay.querySelector(".vi-subtitle-overlay__text");

  if (!visibleEnglish) {
    return false;
  }

  englishNode.textContent = currentSettings?.bilingualMode ? visibleEnglish : "";
  textNode.textContent = translatedText;
  overlay.style.display =
    currentSettings?.enabled && translatedText ? "flex" : "none";

  logDebug("renderFromVisibleCaption", {
    visibleEnglish,
    translatedText,
    hasCaptionNode: Boolean(captionNode)
  });

  return true;
}

function applyBilingualMode(enabled) {
  const originalCaptions = document.querySelector(".jw-captions");
  if (originalCaptions) {
    originalCaptions.style.display = "none";
  }
}

async function readLocalCache() {
  const data = await chrome.storage.local.get({
    [CACHE_STORAGE_KEY]: {}
  });

  const cache = data[CACHE_STORAGE_KEY] || {};
  logDebug("readLocalCache", Object.keys(cache));
  return cache;
}

async function writeLocalCacheEntry(key, payload) {
  const cache = await readLocalCache();
  cache[key] = {
    savedAt: Date.now(),
    payload
  };
  await chrome.storage.local.set({
    [CACHE_STORAGE_KEY]: cache
  });
  logDebug("writeLocalCacheEntry", {
    key,
    cues: payload?.cues?.length || 0
  });
}

async function readLocalCacheEntry(key) {
  const cache = await readLocalCache();
  const entry = cache[key]?.payload || null;
  logDebug("readLocalCacheEntry", {
    key,
    hit: Boolean(entry),
    cues: entry?.cues?.length || 0
  });
  return entry;
}

function buildLocalCacheKey({ videoId, subtitleUrl, provider }) {
  return JSON.stringify({
    videoId: videoId || null,
    subtitleUrl,
    provider: provider || "default",
    targetLang: "vi"
  });
}

function applyTranslationPayload(payload, video) {
  cues = payload.cues || [];
  cueTextMap = new Map(
    cues.map((cue) => [normalizeCaptionText(cue.text), cue.translatedText || ""])
  );

  const overlay = ensureOverlay(video);
  bindSync(video, overlay);
  const renderedFromCaption = renderFromVisibleCaption(overlay);
  if (!renderedFromCaption) {
    renderCurrentCue(video, overlay);
  }
}

async function resolveTranslationContext(video) {
  lastVideo = video;
  await ensureControlPanel(video);
  currentSettings = await getSettings();
  logDebug("translationContext", currentSettings);
  applyBilingualMode(currentSettings.bilingualMode);

  if (!currentSettings.enabled) {
    cues = [];
    if (currentOverlay) {
      currentOverlay.style.display = "none";
    }
    logDebug("translationContext:disabled");
    await publishStatus("Đã tắt phụ đề tiếng Việt.", "success");
    return null;
  }

  const { backendUrl, provider } = currentSettings;
  const { subtitleUrl, videoId } = await fetchEnglishSubtitleUrl();
  currentSubtitleUrl = subtitleUrl;
  currentVideoId = videoId;

  return {
    backendUrl,
    provider,
    subtitleUrl,
    videoId,
    localCacheKey: buildLocalCacheKey({ videoId, subtitleUrl, provider })
  };
}

async function checkExistingTranslation() {
  try {
    const video = lastVideo || (await waitForVideo());
    if (!video) {
      logDebug("checkExistingTranslation:no-video");
      await publishStatus("Không tìm thấy video trên trang này.", "error");
      return;
    }

    await publishStatus("Đang kiểm tra bản dịch đã có...", "loading");
    const context = await resolveTranslationContext(video);
    if (!context) {
      return { ok: true, message: "Vietnamese overlay disabled." };
    }

    const { backendUrl, provider, subtitleUrl, videoId, localCacheKey } = context;
    const localCached = await readLocalCacheEntry(localCacheKey);
    if (localCached?.cues?.length) {
      applyTranslationPayload(localCached, video);
      await publishStatus("Đã có bản dịch cục bộ, đang dùng lại.", "success");
      return { ok: true, message: "Loaded translation from local cache." };
    }

    const backendResponse = await extensionFetch(`${backendUrl}/api/translate/subtitles/status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        videoId,
        subtitleUrl,
        sourceLang: "en",
        targetLang: "vi",
        provider: provider || undefined
      })
    });

    if (!backendResponse?.ok) {
      throw new Error(backendResponse?.error || "Failed to reach backend.");
    }

    let payload;
    try {
      payload = JSON.parse(backendResponse.text || "{}");
    } catch (_error) {
      throw new Error("Backend returned invalid JSON.");
    }

    if (backendResponse.status < 200 || backendResponse.status >= 300) {
      const detail = payload?.error ? ` - ${payload.error}` : "";
      throw new Error(`Backend error: ${backendResponse.status}${detail}`);
    }

    if (payload?.exists && payload?.payload?.cues?.length) {
      applyTranslationPayload(payload.payload, video);
      await writeLocalCacheEntry(localCacheKey, payload.payload);
      await publishStatus("Đã có file phụ đề đã dịch, đang dùng lại.", "success");
      return { ok: true, message: "Loaded translation from backend cache." };
    }

    if (currentOverlay) {
      currentOverlay.style.display = "none";
    }
    cues = [];
    cueTextMap = new Map();
    await publishStatus("Chưa có file phụ đề đã dịch. Bấm Refresh để bắt đầu dịch.", "info");
    return { ok: true, message: "No translated subtitle file found yet." };
  } catch (error) {
    await publishStatus(error.message || "Failed to inspect translation cache.", "error");
    throw error;
  }
}

function bindSync(video, overlay) {
  if (syncTimer) {
    clearInterval(syncTimer);
  }

  if (captionObserver) {
    captionObserver.disconnect();
    captionObserver = null;
  }

  lastVideo = video;
  syncTimer = setInterval(() => {
    if (!document.contains(video)) {
      clearInterval(syncTimer);
      syncTimer = null;
      return;
    }

    const renderedFromCaption = renderFromVisibleCaption(overlay);
    if (!renderedFromCaption) {
      renderCurrentCue(video, overlay);
    }
  }, 120);

  const captionRoot = document.querySelector(".jw-text-track-display") || document.querySelector(".jw-captions");
  if (captionRoot) {
    captionObserver = new MutationObserver(() => {
      renderFromVisibleCaption(overlay);
    });

    captionObserver.observe(captionRoot, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }
}

async function loadTranslations({ forceRefresh = false } = {}) {
  try {
    const video = lastVideo || (await waitForVideo());
    if (!video) {
      logDebug("loadTranslations:no-video");
      await publishStatus("Không tìm thấy video trên trang này.", "error");
      return;
    }

    const context = await resolveTranslationContext(video);
    logDebug("loadTranslations:start", { forceRefresh, currentSettings });
    if (!context) {
      return { ok: true, message: "Vietnamese overlay disabled." };
    }

    await publishStatus(
      forceRefresh ? "Đang làm mới bản dịch..." : "Đang tải phụ đề để dịch...",
      "loading"
    );

    const { backendUrl, provider, subtitleUrl, videoId, localCacheKey } = context;
    logDebug("loadTranslations:cacheKey", localCacheKey);
    if (!forceRefresh) {
      await publishStatus("Đang kiểm tra bản dịch đã lưu...", "loading");
      const cached = await readLocalCacheEntry(localCacheKey);
      if (cached?.cues?.length) {
        applyTranslationPayload(cached, video);
        logDebug("loadTranslations:local-cache-hit", {
          cues: cues.length
        });
        await publishStatus("Đã tải bản dịch từ bộ nhớ cục bộ.", "success");
        return { ok: true, message: "Loaded translation from local cache." };
      }
    }

    await publishStatus("Đang gửi subtitle tới backend để dịch...", "loading");
    const backendResponse = await extensionFetchNdjson(`${backendUrl}/api/translate/subtitles/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        videoId,
        subtitleUrl,
        sourceLang: "en",
        targetLang: "vi",
        provider: provider || undefined,
        forceRefresh
      })
    }, async (event) => {
      if (event?.type === "started") {
        await publishStatus(`Đã bắt đầu dịch... (${formatElapsed(event.elapsedMs || 0)})`, "loading");
        return;
      }

      if (event?.type === "progress") {
        await publishStatus(buildProgressMessage(event), "loading");
        return;
      }

      if (event?.type === "error") {
        throw new Error(event.error || "Translation failed.");
      }
    });

    if (!backendResponse?.ok) {
      throw new Error(backendResponse?.error || "Failed to reach backend.");
    }

    const finalEvent = backendResponse.event;
    if (!finalEvent) {
      throw new Error("Backend stream ended without a final response.");
    }

    if (finalEvent.type === "error") {
      throw new Error(finalEvent.error || "Translation failed.");
    }

    const payload = finalEvent.payload;
    logDebug("loadTranslations:backend-success", {
      status: backendResponse.status,
      cues: payload.cues?.length || 0,
      provider: payload.provider,
      model: payload.model,
      cached: finalEvent.cached
    });
    await writeLocalCacheEntry(localCacheKey, payload);
    applyTranslationPayload(payload, video);

    const successMessage = finalEvent.cached
      ? `Đã tải bản dịch từ cache backend. (${formatElapsed(finalEvent.elapsedMs || 0)})`
      : `Đã dịch xong subtitle. (${formatElapsed(finalEvent.elapsedMs || 0)})`;
    await publishStatus(successMessage, "success");

    return {
      ok: true,
      message: finalEvent.cached ? "Loaded translation from backend cache." : "Translation completed."
    };
  } catch (error) {
    await publishStatus(error.message || "Translation failed.", "error");
    throw error;
  }
}

async function bootstrap() {
  try {
    logDebug("bootstrap");
    const video = await waitForVideo();
    if (video) {
      await ensureControlPanel(video);
    }
    await checkExistingTranslation();
  } catch (error) {
    console.error("[vi-subtitle-overlay]", error);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  logDebug("runtimeMessage", message);
  if (message?.type === "subtitle-settings-updated") {
    sendResponse({ ok: true, started: true });
    checkExistingTranslation().catch((error) => {
      console.error(error);
    });
    return false;
  }

  if (message?.type === "subtitle-refresh") {
    sendResponse({ ok: true, started: true });
    loadTranslations({ forceRefresh: true }).catch((error) => {
      console.error(error);
    });
    return false;
  }

  return false;
});

bootstrap();
