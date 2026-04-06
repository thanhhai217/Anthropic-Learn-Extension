const backendUrlInput = document.getElementById("backendUrl");
const saveButton = document.getElementById("saveButton");
const statusNode = document.getElementById("status");

const DEFAULT_BACKEND_URL = "http://localhost:8787";

async function loadOptions() {
  const data = await chrome.storage.sync.get({
    backendUrl: DEFAULT_BACKEND_URL
  });

  backendUrlInput.value = data.backendUrl;
}

async function saveOptions() {
  const backendUrl = backendUrlInput.value.trim().replace(/\/$/, "");
  await chrome.storage.sync.set({ backendUrl: backendUrl || DEFAULT_BACKEND_URL });
  statusNode.textContent = "Saved.";
}

saveButton.addEventListener("click", saveOptions);
loadOptions();
