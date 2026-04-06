import fs from "fs";
import path from "path";

const dataDir = path.resolve(process.cwd(), "apps/backend/data");
const providerFile = path.join(dataDir, "providers.json");
const translationDir = path.join(dataDir, "translations");

const defaultProviders = {
  gemini: {
    provider: "gemini",
    model: "gemini-2.5-flash",
    apiKey: "",
    enabled: false
  },
  openrouter: {
    provider: "openrouter",
    model: "google/gemini-2.5-flash-preview",
    apiKey: "",
    enabled: false
  }
};

export function ensureDataFiles() {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(translationDir, { recursive: true });

  if (!fs.existsSync(providerFile)) {
    fs.writeFileSync(providerFile, JSON.stringify(defaultProviders, null, 2));
  }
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
  const providers = readJson(providerFile, defaultProviders);
  return Object.values(providers);
}

export function getProviderConfig(providerName) {
  const providers = readJson(providerFile, defaultProviders);
  return providers[providerName] || null;
}

export function writeProviderConfig(providerName, config) {
  const providers = readJson(providerFile, defaultProviders);
  providers[providerName] = {
    provider: providerName,
    ...providers[providerName],
    ...config
  };
  writeJson(providerFile, providers);
  return providers[providerName];
}

export function readCache(cacheKey) {
  const filePath = path.join(translationDir, `${cacheKey}.json`);
  return readJson(filePath, null);
}

export function writeCache(cacheKey, payload) {
  const filePath = path.join(translationDir, `${cacheKey}.json`);
  writeJson(filePath, payload);
}
