import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { z } from "zod";
import {
  ensureDataFiles,
  getProviderConfig,
  listProviderConfigs,
  readCache,
  writeCache,
  writeProviderConfig
} from "./storage.js";
import { parseSrt, serializeCueKey } from "./srt.js";
import { translateSrtFile } from "./translate.js";

dotenv.config();

const app = express();
const port = Number(process.env.PORT || 8787);
const adminToken = process.env.ADMIN_TOKEN || "";
const debugLogs = process.env.DEBUG_LOGS !== "false";

function logDebug(...args) {
  if (debugLogs) {
    console.log(...args);
  }
}

ensureDataFiles();

app.use(
  cors({
    origin: process.env.CORS_ORIGIN || "*"
  })
);
app.use(express.json({ limit: "1mb" }));
app.use(express.static(new URL("../public", import.meta.url).pathname));
app.use((req, _res, next) => {
  logDebug(`[http] ${req.method} ${req.path}`, req.method === "POST" || req.method === "PUT" ? req.body : "");
  next();
});

const providerUpdateSchema = z.object({
  model: z.string().min(1),
  apiKey: z.string().min(1),
  enabled: z.boolean().default(true)
});

const translateSchema = z.object({
  videoId: z.string().min(1).optional(),
  subtitleUrl: z.string().url(),
  sourceLang: z.string().default("en"),
  targetLang: z.string().default("vi"),
  provider: z.enum(["gemini", "openrouter"]).optional(),
  forceRefresh: z.boolean().optional().default(false)
});

function requireAdmin(req, res, next) {
  if (!adminToken || req.header("x-admin-token") !== adminToken) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  next();
}

function pickDefaultProvider() {
  const configs = listProviderConfigs();
  return configs.find((config) => config.enabled && config.apiKey)?.provider || null;
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    providers: listProviderConfigs().map(({ provider, model, enabled }) => ({
      provider,
      model,
      enabled
    }))
  });
});

app.get("/api/providers", (_req, res) => {
  res.json({
    providers: listProviderConfigs().map(({ provider, model, enabled }) => ({
      provider,
      model,
      enabled
    }))
  });
});

app.get("/", (_req, res) => {
  res.sendFile(new URL("../public/index.html", import.meta.url).pathname);
});

app.get("/api/admin/providers", requireAdmin, (_req, res) => {
  res.json({
    providers: listProviderConfigs()
  });
});

app.put("/api/admin/providers/:provider", requireAdmin, (req, res) => {
  const provider = req.params.provider;

  if (!["gemini", "openrouter"].includes(provider)) {
    return res.status(400).json({ error: "Unsupported provider" });
  }

  const parsed = providerUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.flatten() });
  }

  const updated = writeProviderConfig(provider, parsed.data);
  res.json(updated);
});

app.post("/api/translate/subtitles", async (req, res) => {
  try {
    const parsed = translateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.flatten() });
    }

    const { videoId, subtitleUrl, sourceLang, targetLang, forceRefresh } = parsed.data;
    const providerName = parsed.data.provider || pickDefaultProvider();

    if (!providerName) {
      return res.status(400).json({ error: "No enabled provider configured" });
    }

    const provider = getProviderConfig(providerName);
    if (!provider?.enabled || !provider?.apiKey || !provider?.model) {
      return res.status(400).json({ error: `Provider ${providerName} is not configured` });
    }

    logDebug(
      `[translate] provider=${providerName} model=${provider.model} videoId=${videoId || "n/a"} forceRefresh=${forceRefresh}`
    );

    const cacheKey = serializeCueKey({
      videoId: videoId || null,
      subtitleUrl,
      sourceLang,
      targetLang,
      provider: providerName,
      model: provider.model
    });

    if (!forceRefresh) {
      const cached = readCache(cacheKey);
      if (cached) {
        logDebug(`[translate] cache hit key=${cacheKey} cues=${cached.cues?.length || 0}`);
        return res.json({
          ...cached,
          cached: true
        });
      }
    }

    const subtitleResponse = await fetch(subtitleUrl);
    if (!subtitleResponse.ok) {
      return res.status(400).json({ error: `Failed to fetch subtitle: ${subtitleResponse.status}` });
    }

    const srtText = await subtitleResponse.text();
    const cues = parseSrt(srtText);
    logDebug(`[translate] subtitle loaded url=${subtitleUrl} cues=${cues.length}`);
    logDebug("[translate] first cues sample", cues.slice(0, 3));

    if (!cues.length) {
      return res.status(400).json({ error: "No cues parsed from subtitle file" });
    }

    const translatedCues = await translateSrtFile({
      cues,
      sourceLang,
      targetLang,
      provider,
      onProgress: ({ cue, translatedText }) => {
        logDebug("[translate] cue translated", {
          start: cue.start,
          end: cue.end,
          input: cue.text,
          output: translatedText
        });
      }
    });

    const payload = {
      videoId: videoId || null,
      provider: providerName,
      model: provider.model,
      sourceLang,
      targetLang,
      subtitleUrl,
      cues: translatedCues
    };

    writeCache(cacheKey, payload);
    logDebug(`[translate] completed cues=${translatedCues.length} cacheKey=${cacheKey}`);
    res.json({
      ...payload,
      cached: false
    });
  } catch (error) {
    console.error("[translate:error]", error);
    res.status(500).json({
      error: error.message || "Translation failed"
    });
  }
});

app.listen(port, () => {
  console.log(`Subtitle backend listening on http://localhost:${port}`);
});
