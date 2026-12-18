import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { z } from "zod";
import {
  ensureDataFiles,
  getProviderConfig,
  listProviderConfigs,
  readCache,
  writeCache
} from "./storage.js";
import { parseSrt, serializeCueKey } from "./srt.js";
import { translateSrtFile } from "./translate.js";

dotenv.config({
  path: new URL("../.env", import.meta.url).pathname
});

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

const translateSchema = z.object({
  videoId: z.string().min(1).optional(),
  subtitleUrl: z.string().url(),
  sourceLang: z.string().default("en"),
  targetLang: z.string().default("vi"),
  provider: z.enum(["gemini", "openrouter", "shopaikey"]).optional(),
  forceRefresh: z.boolean().optional().default(false)
});

function buildCacheKey({ videoId, subtitleUrl, sourceLang, targetLang, providerName, model }) {
  return serializeCueKey({
    videoId: videoId || null,
    subtitleUrl,
    sourceLang,
    targetLang,
    provider: providerName,
    model
  });
}

function requireAdmin(req, res, next) {
  if (!adminToken || req.header("x-admin-token") !== adminToken) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  next();
}

function pickDefaultProvider() {
  const configs = listProviderConfigs();
  return configs.find((config) => config.enabled && config.apiKey && config.model)?.provider || null;
}

function mapPublicProvider(config) {
  return {
    provider: config.provider,
    model: config.model,
    enabled: Boolean(config.enabled && config.apiKey && config.model)
  };
}

function mapAdminProvider(config) {
  return {
    provider: config.provider,
    model: config.model,
    enabled: Boolean(config.enabled),
    apiKeyMasked: config.apiKeyMasked,
    configured: Boolean(config.enabled && config.apiKey && config.model)
  };
}

function writeNdjson(res, event) {
  res.write(`${JSON.stringify(event)}\n`);
}

function formatErrorResponse(error) {
  return {
    error: error.message || "Translation failed"
  };
}

function resolveTranslationRequest(body) {
  const parsed = translateSchema.safeParse(body);
  if (!parsed.success) {
    return {
      error: {
        status: 400,
        body: { error: parsed.error.flatten() }
      }
    };
  }

  const { videoId, subtitleUrl, sourceLang, targetLang, forceRefresh } = parsed.data;
  const providerName = parsed.data.provider || pickDefaultProvider();

  if (!providerName) {
    return {
      error: {
        status: 400,
        body: { error: "No enabled provider configured" }
      }
    };
  }

  const provider = getProviderConfig(providerName);
  if (!provider?.enabled || !provider?.apiKey || !provider?.model) {
    return {
      error: {
        status: 400,
        body: { error: `Provider ${providerName} is not configured` }
      }
    };
  }

  const cacheKey = buildCacheKey({
    videoId,
    subtitleUrl,
    sourceLang,
    targetLang,
    providerName,
    model: provider.model
  });

  return {
    data: {
      videoId,
      subtitleUrl,
      sourceLang,
      targetLang,
      forceRefresh,
      providerName,
      provider,
      cacheKey
    }
  };
}

async function fetchSubtitleCues(subtitleUrl) {
  const subtitleResponse = await fetch(subtitleUrl);
  if (!subtitleResponse.ok) {
    throw new Error(`Failed to fetch subtitle: ${subtitleResponse.status}`);
  }

  const srtText = await subtitleResponse.text();
  const cues = parseSrt(srtText);
  logDebug(`[translate] subtitle loaded url=${subtitleUrl} cues=${cues.length}`);
  logDebug("[translate] first cues sample", cues.slice(0, 3));

  if (!cues.length) {
    throw new Error("No cues parsed from subtitle file");
  }

  return cues;
}

async function performTranslation(context, onProgress) {
  const { videoId, subtitleUrl, sourceLang, targetLang, providerName, provider, cacheKey } = context;
  const cues = await fetchSubtitleCues(subtitleUrl);

  const translatedCues = await translateSrtFile({
    cues,
    sourceLang,
    targetLang,
    provider,
    onProgress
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
  return payload;
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    providers: listProviderConfigs().map(mapPublicProvider)
  });
});

app.get("/api/providers", (_req, res) => {
  res.json({
    providers: listProviderConfigs().map(mapPublicProvider)
  });
});

app.get("/", (_req, res) => {
  res.sendFile(new URL("../public/index.html", import.meta.url).pathname);
});

app.get("/api/admin/providers", requireAdmin, (_req, res) => {
  res.json({
    providers: listProviderConfigs().map(mapAdminProvider)
  });
});

app.post("/api/translate/subtitles/status", async (req, res) => {
  try {
    const resolved = resolveTranslationRequest(req.body);
    if (resolved.error) {
      return res.status(resolved.error.status).json(resolved.error.body);
    }

    const { videoId, sourceLang, targetLang, providerName, provider, cacheKey } = resolved.data;
    const cached = readCache(cacheKey);

    return res.json({
      exists: Boolean(cached),
      cacheKey,
      provider: providerName,
      model: provider.model,
      payload: cached
    });
  } catch (error) {
    console.error("[translate:status:error]", error);
    res.status(500).json({
      error: error.message || "Failed to inspect translation cache"
    });
  }
});

app.post("/api/translate/subtitles/stream", async (req, res) => {
  const startedAt = Date.now();

  try {
    const resolved = resolveTranslationRequest(req.body);
    if (resolved.error) {
      return res.status(resolved.error.status).json(resolved.error.body);
    }

    const context = resolved.data;
    logDebug(
      `[translate:stream] provider=${context.providerName} model=${context.provider.model} videoId=${context.videoId || "n/a"} forceRefresh=${context.forceRefresh}`
    );

    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    if (!context.forceRefresh) {
      const cached = readCache(context.cacheKey);
      if (cached) {
        writeNdjson(res, {
          type: "done",
          cached: true,
          elapsedMs: Date.now() - startedAt,
          payload: cached
        });
        return res.end();
      }
    }

    writeNdjson(res, {
      type: "started",
      elapsedMs: 0
    });

    const payload = await performTranslation(context, (progress) => {
      writeNdjson(res, {
        type: "progress",
        elapsedMs: Date.now() - startedAt,
        ...progress
      });
    });

    writeNdjson(res, {
      type: "done",
      cached: false,
      elapsedMs: Date.now() - startedAt,
      payload
    });
    res.end();
  } catch (error) {
    console.error("[translate:stream:error]", error);
    writeNdjson(res, {
      type: "error",
      elapsedMs: Date.now() - startedAt,
      ...formatErrorResponse(error)
    });
    res.end();
  }
});

app.post("/api/translate/subtitles", async (req, res) => {
  try {
    const resolved = resolveTranslationRequest(req.body);
    if (resolved.error) {
      return res.status(resolved.error.status).json(resolved.error.body);
    }

    const { videoId, forceRefresh, providerName, provider, cacheKey } = resolved.data;
    logDebug(
      `[translate] provider=${providerName} model=${provider.model} videoId=${videoId || "n/a"} forceRefresh=${forceRefresh}`
    );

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

    const payload = await performTranslation(resolved.data, ({ cue, translatedText }) => {
      logDebug("[translate] cue translated", {
        start: cue?.start,
        end: cue?.end,
        input: cue?.text,
        output: translatedText
      });
    });
    res.json({
      ...payload,
      cached: false
    });
  } catch (error) {
    console.error("[translate:error]", error);
    res.status(500).json(formatErrorResponse(error));
  }
});

app.listen(port, () => {
  console.log(`Subtitle backend listening on http://localhost:${port}`);
});
