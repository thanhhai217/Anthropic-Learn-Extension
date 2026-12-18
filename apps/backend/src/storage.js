import fs from "fs";
import path from "path";

const dataDir = path.resolve(process.cwd(), "apps/backend/data");
const translationDir = path.join(dataDir, "translations");

export function ensureDataFiles() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(translationDir, { recursive: true });
}

function readEnvFlag(value, fallback = false) {
  if (value == null || value === "") {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

function maskApiKey(value) {
  if (!value) {
    return "";
  }

  if (value.length <= 8) {
    return "*".repeat(value.length);
  }

  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function readJson(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_error) {
    return fallback;
  }
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

export function listProviderConfigs() {
  return [
    {
      provider: "gemini",
      model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
      apiKey: process.env.GEMINI_API_KEY || "",
      apiKeyMasked: maskApiKey(process.env.GEMINI_API_KEY || ""),
      enabled: readEnvFlag(process.env.GEMINI_ENABLED, false)
    },
    {
      provider: "openrouter",
      model: process.env.OPENROUTER_MODEL || "google/gemini-2.5-flash-preview",
      apiKey: process.env.OPENROUTER_API_KEY || "",
      apiKeyMasked: maskApiKey(process.env.OPENROUTER_API_KEY || ""),
      enabled: readEnvFlag(process.env.OPENROUTER_ENABLED, false)
    },
    {
      provider: "shopaikey",
      model: process.env.SHOPAIKEY_MODEL || "",
      apiKey: process.env.SHOPAIKEY_API_KEY || "",
      apiKeyMasked: maskApiKey(process.env.SHOPAIKEY_API_KEY || ""),
      enabled: readEnvFlag(process.env.SHOPAIKEY_ENABLED, false)
    }
  ];
}

export function getProviderConfig(providerName) {
  return listProviderConfigs().find((provider) => provider.provider === providerName) || null;
}

export function readCache(cacheKey) {
  const filePath = path.join(translationDir, `${cacheKey}.json`);
  return readJson(filePath, null);
}

export function writeCache(cacheKey, payload) {
  const filePath = path.join(translationDir, `${cacheKey}.json`);
  writeJson(filePath, payload);
}
