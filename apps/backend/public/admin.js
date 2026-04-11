const adminTokenInput = document.getElementById("adminToken");
const providerList = document.getElementById("providerList");
const statusNode = document.getElementById("status");

function setStatus(message) {
  statusNode.textContent = message;
}

function providerTemplate(provider) {
  const configured = provider.configured;
  return `
    <article class="provider-card" data-provider="${provider.provider}">
      <h2>${provider.provider}</h2>
      <div class="row">
        <label class="field">
          <span>Model</span>
          <input name="model" value="${provider.model || ""}" readonly />
        </label>
        <label class="field">
          <span>API Key</span>
          <input name="apiKey" type="text" value="${provider.apiKeyMasked || ""}" readonly />
        </label>
      </div>
      <label class="checkbox">
        <input name="enabled" type="checkbox" ${provider.enabled ? "checked" : ""} disabled />
        <span>${configured ? "Enabled" : "Not ready"}</span>
      </label>
      <p class="status">Edit <code>apps/backend/.env</code> rồi restart backend để cập nhật.</p>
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
}

adminTokenInput.addEventListener("change", () => {
  fetchProviders().catch((error) => setStatus(error.message));
});
