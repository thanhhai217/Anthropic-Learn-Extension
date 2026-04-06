const adminTokenInput = document.getElementById("adminToken");
const providerList = document.getElementById("providerList");
const statusNode = document.getElementById("status");

function setStatus(message) {
  statusNode.textContent = message;
}

function providerTemplate(provider) {
  return `
    <article class="provider-card" data-provider="${provider.provider}">
      <h2>${provider.provider}</h2>
      <div class="row">
        <label class="field">
          <span>Model</span>
          <input name="model" value="${provider.model || ""}" />
        </label>
        <label class="field">
          <span>API Key</span>
          <input name="apiKey" type="password" value="${provider.apiKey || ""}" />
        </label>
      </div>
      <label class="checkbox">
        <input name="enabled" type="checkbox" ${provider.enabled ? "checked" : ""} />
        <span>Enabled</span>
      </label>
      <button type="button">Save ${provider.provider}</button>
    </article>
  `;
}

async function fetchProviders() {
  providerList.innerHTML = "";
  setStatus("");

  const response = await fetch("/api/admin/providers", {
    headers: {
      "x-admin-token": adminTokenInput.value.trim()
    }
  });

  if (!response.ok) {
    throw new Error("Cannot load providers. Check admin token.");
  }

  const data = await response.json();
  providerList.innerHTML = data.providers.map(providerTemplate).join("");

  for (const button of providerList.querySelectorAll("button")) {
    button.addEventListener("click", handleSave);
  }
}

async function handleSave(event) {
  const card = event.currentTarget.closest("[data-provider]");
  const provider = card.dataset.provider;

  const payload = {
    model: card.querySelector('[name="model"]').value.trim(),
    apiKey: card.querySelector('[name="apiKey"]').value.trim(),
    enabled: card.querySelector('[name="enabled"]').checked
  };

  const response = await fetch(`/api/admin/providers/${provider}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "x-admin-token": adminTokenInput.value.trim()
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    setStatus(`Failed to save ${provider}.`);
    return;
  }

  setStatus(`Saved ${provider}.`);
}

adminTokenInput.addEventListener("change", () => {
  fetchProviders().catch((error) => setStatus(error.message));
});
