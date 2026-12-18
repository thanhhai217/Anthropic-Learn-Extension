const debugLogs = process.env.DEBUG_LOGS !== "false";

function logDebug(...args) {
  if (debugLogs) {
    console.log(...args);
  }
}

const MAX_SEGMENT_CUES = 12;
const MAX_SEGMENT_CHARS = 360;
const MIN_SEGMENT_CHARS = 120;
const PAUSE_BREAK_SECONDS = 0.8;
const TRANSLATE_CONCURRENCY = Math.max(1, Number(process.env.TRANSLATE_CONCURRENCY || 3));
const PROVIDER_TIMEOUT_MS = Math.max(1000, Number(process.env.PROVIDER_TIMEOUT_MS || 90000));
const BAD_BREAK_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "but",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "this",
  "to",
  "with",
  "v",
  "va",
  "và",
  "của",
  "là",
  "mà",
  "để",
  "cho",
  "trong",
  "với",
  "như",
  "khi",
  "thì",
  "hay",
  "hoặc",
  "một",
  "những",
  "các",
  "đã",
  "đang",
  "sẽ",
  "về",
  "theo"
]);

function extractBody(text) {
  const codeBlockMatch = text.match(/```(?:text|plaintext|markdown)?\s*([\s\S]*?)```/i);
  if (codeBlockMatch) {
    return codeBlockMatch[1];
  }

  return text;
}

function normalizeResponseText(rawText) {
  return extractBody(rawText)
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
}

function endsSentence(text) {
  return /[.!?]["')\]]*$/.test(text.trim());
}

function sourceTextLength(cue) {
  return cue.text.replace(/\s+/g, " ").trim().length;
}

function buildSegments(cues) {
  const segments = [];
  let current = [];
  let currentChars = 0;

  for (let index = 0; index < cues.length; index += 1) {
    const cue = cues[index];
    const prevCue = current[current.length - 1] || null;
    const cueChars = sourceTextLength(cue);
    const gap = prevCue ? cue.startSeconds - prevCue.endSeconds : 0;

    current.push(cue);
    currentChars += cueChars;

    const shouldClose =
      current.length >= MAX_SEGMENT_CUES ||
      currentChars >= MAX_SEGMENT_CHARS ||
      (endsSentence(cue.text) && currentChars >= MIN_SEGMENT_CHARS) ||
      (gap > PAUSE_BREAK_SECONDS && currentChars >= MIN_SEGMENT_CHARS);

    if (shouldClose) {
      segments.push(current);
      current = [];
      currentChars = 0;
    }
  }

  if (current.length) {
    segments.push(current);
  }

  logDebug(
    "[segment] built",
    segments.map((segment) => ({
      cueCount: segment.length,
      firstId: segment[0]?.id,
      lastId: segment[segment.length - 1]?.id,
      text: segment.map((cue) => cue.text).join(" ")
    }))
  );

  return segments;
}

function buildSegmentPrompt({ segmentText, sourceLang, targetLang }) {
  return [
    `Translate this subtitle segment from ${sourceLang} to ${targetLang}.`,
    "Return plain text only.",
    "Translate the full meaning naturally for subtitle reading.",
    "Do not explain anything.",
    "Do not preserve the original line breaks.",
    segmentText
  ].join("\n");
}

function providerRequestTimeoutMessage(provider) {
  return `${provider.provider} request timed out after ${Math.round(PROVIDER_TIMEOUT_MS / 1000)}s`;
}

async function fetchWithTimeout(url, options, provider) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(providerRequestTimeoutMessage(provider));
  }, PROVIDER_TIMEOUT_MS);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error(providerRequestTimeoutMessage(provider));
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

function getEffectiveConcurrency(provider) {
  const model = String(provider?.model || "").toLowerCase();
  if (model.includes(":free") || model.includes("/free") || model.endsWith("free")) {
    return 1;
  }

  return TRANSLATE_CONCURRENCY;
}

async function translateWithGemini({ prompt, provider }) {
  logDebug("[provider:gemini] request", {
    model: provider.model,
    promptPreview: prompt.slice(0, 1200)
  });

  const response = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${provider.model}:generateContent?key=${encodeURIComponent(provider.apiKey)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: prompt }]
          }
        ],
        generationConfig: {
          temperature: 0.2
        }
      })
    },
    provider
  );

  if (!response.ok) {
    throw new Error(`Gemini request failed: ${response.status} ${await response.text()}`);
  }

  const data = await response.json();
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
  logDebug("[provider:gemini] raw response preview", text.slice(0, 1200));
  return text;
}

async function translateWithOpenRouter({ prompt, provider }) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${provider.apiKey}`
  };

  if (process.env.OPENROUTER_HTTP_REFERER) {
    headers["HTTP-Referer"] = process.env.OPENROUTER_HTTP_REFERER;
  }

  if (process.env.OPENROUTER_APP_TITLE) {
    headers["X-OpenRouter-Title"] = process.env.OPENROUTER_APP_TITLE;
  }

  logDebug("[provider:openrouter] request", {
    model: provider.model,
    promptPreview: prompt.slice(0, 1200),
    referer: process.env.OPENROUTER_HTTP_REFERER || null,
    title: process.env.OPENROUTER_APP_TITLE || null
  });

  const response = await fetchWithTimeout(
    "https://openrouter.ai/api/v1/chat/completions",
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: provider.model,
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content: "You are a subtitle translator. Return plain translated text only."
          },
          {
            role: "user",
            content: prompt
          }
        ]
      })
    },
    provider
  );

  if (!response.ok) {
    throw new Error(`OpenRouter request failed: ${response.status} ${await response.text()}`);
  }

  const data = await response.json();
  const text = data.choices?.[0]?.message?.content || "";
  logDebug("[provider:openrouter] raw response preview", text.slice(0, 1200));
  return text;
}

async function translateWithShopAIKey({ prompt, provider }) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${provider.apiKey}`
  };

  logDebug("[provider:shopaikey] request", {
    model: provider.model,
    promptPreview: prompt.slice(0, 1200)
  });

  const response = await fetchWithTimeout(
    "https://api.shopaikey.com/v1/chat/completions",
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: provider.model,
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content: "You are a subtitle translator. Return plain translated text only."
          },
          {
            role: "user",
            content: prompt
          }
        ]
      })
    },
    provider
  );

  if (!response.ok) {
    throw new Error(`ShopAIKey request failed: ${response.status} ${await response.text()}`);
  }

  const data = await response.json();
  const text = data.choices?.[0]?.message?.content || "";
  logDebug("[provider:shopaikey] raw response preview", text.slice(0, 1200));
  return text;
}

async function callProvider({ prompt, provider }) {
  let raw;
  if (provider.provider === "gemini") {
    raw = await translateWithGemini({ prompt, provider });
  } else if (provider.provider === "shopaikey") {
    raw = await translateWithShopAIKey({ prompt, provider });
  } else {
    raw = await translateWithOpenRouter({ prompt, provider });
  }

  const normalized = normalizeResponseText(raw);
  if (!normalized) {
    throw new Error("Provider returned an empty translation.");
  }
  return normalized;
}

function tokenize(text) {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function joinTokens(tokens) {
  return tokens.join(" ").trim();
}

function cueWeight(cue) {
  const charWeight = Math.max(sourceTextLength(cue), 1);
  const durationWeight = Math.max((cue.endSeconds - cue.startSeconds) * 14, 1);
  return charWeight + durationWeight;
}

function isBadBoundaryWord(word) {
  return BAD_BREAK_WORDS.has(word.toLowerCase());
}

function scoreCut({ leftText, rightText, targetChars }) {
  const leftChars = leftText.length;
  let score = Math.abs(leftChars - targetChars);

  const leftLast = leftText.split(/\s+/).filter(Boolean).slice(-1)[0] || "";
  const rightFirst = rightText.split(/\s+/).filter(Boolean)[0] || "";

  if (isBadBoundaryWord(leftLast)) {
    score += 20;
  }
  if (isBadBoundaryWord(rightFirst)) {
    score += 20;
  }
  if (leftText.length < 8 || rightText.length < 8) {
    score += 40;
  }

  return score;
}

function splitTranslatedSegment(segmentCues, translatedText) {
  if (segmentCues.length === 1) {
    return [translatedText];
  }

  const tokens = tokenize(translatedText);
  if (tokens.length <= segmentCues.length) {
    const pieces = new Array(segmentCues.length).fill("");
    for (let i = 0; i < segmentCues.length; i += 1) {
      pieces[i] = tokens[i] || "";
    }
    if (tokens.length) {
      pieces[segmentCues.length - 1] = joinTokens(tokens.slice(segmentCues.length - 1));
    }
    return pieces.map((piece) => piece.trim());
  }

  const weights = segmentCues.map(cueWeight);
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const pieces = [];
  let tokenStart = 0;
  let remainingWeight = totalWeight;

  for (let index = 0; index < segmentCues.length - 1; index += 1) {
    const remainingCueCount = segmentCues.length - index;
    const remainingTokens = tokens.length - tokenStart;
    const currentWeight = weights[index];
    const remainingText = joinTokens(tokens.slice(tokenStart));
    const targetChars = Math.max(
      1,
      Math.round((remainingText.length * currentWeight) / Math.max(remainingWeight, 1))
    );

    const minCut = tokenStart + 1;
    const maxCut = tokenStart + (remainingTokens - (remainingCueCount - 1));
    let bestCut = minCut;
    let bestScore = Number.POSITIVE_INFINITY;

    for (let cut = minCut; cut <= maxCut; cut += 1) {
      const leftText = joinTokens(tokens.slice(tokenStart, cut));
      const rightText = joinTokens(tokens.slice(cut));
      const score = scoreCut({ leftText, rightText, targetChars });
      if (score < bestScore) {
        bestScore = score;
        bestCut = cut;
      }
    }

    pieces.push(joinTokens(tokens.slice(tokenStart, bestCut)));
    tokenStart = bestCut;
    remainingWeight -= currentWeight;
  }

  pieces.push(joinTokens(tokens.slice(tokenStart)));
  return pieces;
}

async function translateSegment({ segmentCues, sourceLang, targetLang, provider }) {
  const segmentText = segmentCues.map((cue) => cue.text).join(" ");
  const prompt = buildSegmentPrompt({
    segmentText,
    sourceLang,
    targetLang
  });
  const translatedText = await callProvider({ prompt, provider });
  const splitTexts = splitTranslatedSegment(segmentCues, translatedText);

  logDebug("[segment] translated", {
    firstId: segmentCues[0]?.id,
    lastId: segmentCues[segmentCues.length - 1]?.id,
    source: segmentText,
    translated: translatedText,
    splitTexts
  });

  return segmentCues.map((cue, index) => ({
    ...cue,
    translatedText: splitTexts[index] || translatedText
  }));
}

export async function translateSrtFile({
  cues,
  sourceLang,
  targetLang,
  provider,
  onProgress
}) {
  const segments = buildSegments(cues);
  const effectiveConcurrency = Math.min(getEffectiveConcurrency(provider), segments.length || 1);
  logDebug("[translate] execution-plan", {
    segmentCount: segments.length,
    concurrency: effectiveConcurrency,
    maxSegmentCues: MAX_SEGMENT_CUES,
    maxSegmentChars: MAX_SEGMENT_CHARS,
    providerTimeoutMs: PROVIDER_TIMEOUT_MS,
    model: provider.model
  });

  const translatedSegments = new Array(segments.length);
  let nextIndex = 0;
  let completedSegments = 0;
  let completedCues = 0;

  async function runWorker() {
    while (nextIndex < segments.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;

      translatedSegments[currentIndex] = await translateSegment({
        segmentCues: segments[currentIndex],
        sourceLang,
        targetLang,
        provider
      });

      completedSegments += 1;
      completedCues += translatedSegments[currentIndex].length;
      onProgress?.({
        type: "segment-complete",
        segmentIndex: currentIndex,
        totalSegments: segments.length,
        completedSegments,
        completedCues,
        totalCues: cues.length,
        segmentSize: translatedSegments[currentIndex].length
      });
    }
  }

  const workerCount = effectiveConcurrency;
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return translatedSegments.flatMap((translatedSegment) => {
    translatedSegment.forEach((cue, indexInBatch) => {
      onProgress?.({
        cue,
        translatedText: cue.translatedText,
        indexInBatch,
        batchSize: translatedSegment.length
      });
    });

    return translatedSegment;
  });
}
