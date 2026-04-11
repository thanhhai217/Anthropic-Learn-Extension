const DEFAULT_BACKEND_URL = "http://localhost:8787";
const STATUS_STORAGE_KEY = "subtitleJobStatus";

const backendUrlInput = document.getElementById("backendUrl");
const providerSelect = document.getElementById("provider");
const enabledInput = document.getElementById("enabled");
const bilingualModeInput = document.getElementById("bilingualMode");
const saveButton = document.getElementById("saveButton");
const refreshButton = document.getElementById("refreshButton");
const statusNode = document.getElementById("status");

function setStatus(message) {
  console.log("[subtitle:popup] status", message);
  statusNode.textContent = message;
}

function applyStoredStatus(status) {
  if (!status?.message) {
    return;
  }

  setStatus(status.message);
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

async function notifyActiveTab(message) {
  const tabId = await getActiveTabId();
  if (!tabId) {
    return { ok: false, error: "No active tab found." };
  }

  try {
    console.log("[subtitle:popup] sendMessage", { tabId, message });
    const response = await chrome.tabs.sendMessage(tabId, message);
    console.log("[subtitle:popup] sendMessage response", response);
    return response;
  } catch (_error) {
    console.error("[subtitle:popup] sendMessage failed", { tabId, message });
    return { ok: false, error: "Content script is not available on this tab." };
  }
}

async function loadProviders(backendUrl) {
  providerSelect.innerHTML = "";
  console.log("[subtitle:popup] loadProviders", backendUrl);

  try {
    const response = await fetch(`${backendUrl}/api/providers`);
    if (!response.ok) {
      throw new Error("Cannot load providers");
    }

    const data = await response.json();
    console.log("[subtitle:popup] providers response", data);
    const enabledProviders = data.providers.filter((provider) => provider.enabled);

    providerSelect.innerHTML = enabledProviders
      .map(
        (provider) =>
          `<option value="${provider.provider}">${provider.provider} - ${provider.model}</option>`
      )
      .join("");

    if (!enabledProviders.length) {
      providerSelect.innerHTML = `<option value="">No enabled providers</option>`;
    }
  } catch (_error) {
    providerSelect.innerHTML = `<option value="">Unavailable</option>`;
  }
}

async function loadSettings() {
  const data = await chrome.storage.sync.get({
    backendUrl: DEFAULT_BACKEND_URL,
    provider: "",
    enabled: true,
    bilingualMode: true
  });

  backendUrlInput.value = data.backendUrl;
  enabledInput.checked = data.enabled;
  bilingualModeInput.checked = data.bilingualMode;
  console.log("[subtitle:popup] loadSettings", data);

  await loadProviders(data.backendUrl);
  if (data.provider) {
    providerSelect.value = data.provider;
  }

  const statusData = await chrome.storage.local.get({
    [STATUS_STORAGE_KEY]: null
  });
  applyStoredStatus(statusData[STATUS_STORAGE_KEY]);
}

async function saveSettings() {
  const payload = {
    backendUrl: backendUrlInput.value.trim().replace(/\/$/, "") || DEFAULT_BACKEND_URL,
    provider: providerSelect.value,
    enabled: enabledInput.checked,
    bilingualMode: bilingualModeInput.checked
  };

  await chrome.storage.sync.set(payload);
  console.log("[subtitle:popup] saveSettings", payload);
  const result = await notifyActiveTab({ type: "subtitle-settings-updated" });

  if (result?.ok) {
    setStatus("Saved. Đang kiểm tra bản dịch sẵn có.");
    return;
  }

  setStatus(result?.error || "Saved, but could not apply settings to the current tab.");
}

async function refreshTranslation() {
  const payload = {
    backendUrl: backendUrlInput.value.trim().replace(/\/$/, "") || DEFAULT_BACKEND_URL,
    provider: providerSelect.value,
    enabled: enabledInput.checked,
    bilingualMode: bilingualModeInput.checked
  };

  await chrome.storage.sync.set(payload);
  console.log("[subtitle:popup] refreshTranslation", payload);
  setStatus("Refreshing translation...");

  const result = await notifyActiveTab({ type: "subtitle-refresh" });

  if (result?.ok) {
    setStatus("Refresh started in current tab.");
    return;
  }

  setStatus(result?.error || "Refresh failed.");
}

backendUrlInput.addEventListener("change", async () => {
  await loadProviders(backendUrlInput.value.trim().replace(/\/$/, "") || DEFAULT_BACKEND_URL);
});

saveButton.addEventListener("click", saveSettings);
refreshButton.addEventListener("click", refreshTranslation);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes[STATUS_STORAGE_KEY]?.newValue) {
    return;
  }

  applyStoredStatus(changes[STATUS_STORAGE_KEY].newValue);
});

loadSettings();
