import {
  GoogleGenerativeAI,
  SchemaType,
  type GenerativeModel,
  type Schema,
} from "@google/generative-ai";
import type { DubSegment } from "../types";
import { geminiFallbackTarget } from "./geminiFallback.js";

const defaultModel = import.meta.env.VITE_GEMINI_MODEL || "gemini-3.1-flash-lite";
const fallbackModels = ["gemini-3.5-flash-lite", "gemini-3.6-flash"];
const maxOverloadRetries = 2;
const overlapSeconds = 1.5;

const responseSchema: Schema = {
  type: SchemaType.ARRAY,
  items: {
    type: SchemaType.OBJECT,
    properties: {
      id: { type: SchemaType.INTEGER },
      start: { type: SchemaType.NUMBER },
      end: { type: SchemaType.NUMBER },
      original_text: { type: SchemaType.STRING },
      khmer_text: { type: SchemaType.STRING },
    },
    required: ["id", "start", "end", "original_text", "khmer_text"],
  },
};

const conciseTranslationSchema: Schema = {
  type: SchemaType.OBJECT,
  properties: {
    khmer_text: { type: SchemaType.STRING },
  },
  required: ["khmer_text"],
};

function apiErrorStatus(error: unknown): number {
  if (error && typeof error === "object" && "status" in error) {
    const status = Number(error.status);
    if (Number.isFinite(status)) return status;
  }
  const message = error instanceof Error ? error.message : String(error);
  const status =
    message.match(/\[(\d{3})(?:\s|\])/i) ??
    message.match(/\b(?:HTTP|status)\s*[:=]?\s*(\d{3})\b/i);
  return Number(status?.[1]) || 0;
}

function retryDelay(error: unknown, attempt: number): number {
  if (error && typeof error === "object" && "errorDetails" in error && Array.isArray(error.errorDetails)) {
    for (const detail of error.errorDetails) {
      if (!detail || typeof detail !== "object" || !("retryDelay" in detail)) continue;
      const match = String(detail.retryDelay).match(/([\d.]+)\s*s/i);
      const delay = Number(match?.[1]) * 1000;
      if (Number.isFinite(delay) && delay > 0) return Math.min(delay, 30_000);
    }
  }
  return 1000 * (2 ** attempt);
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function base64FromBlob(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const batchSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += batchSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + batchSize));
    }
    return btoa(binary);
  });
}

function getModel(
  apiKey: string,
  modelName: string,
  schema: Schema = responseSchema,
): GenerativeModel {
  const client = new GoogleGenerativeAI(apiKey);
  return client.getGenerativeModel({
    model: modelName,
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: schema,
    },
  });
}

async function generateForChunk(
  chunk: Blob,
  keys: string[],
  chunkIndex: number,
  chunkCount: number,
  onStatus?: (message: string) => void,
): Promise<unknown> {
  const encodedAudio = await base64FromBlob(chunk);
  const prompt = [
    `Transcribe all audible speech, spoken in any language, in audio chunk ${chunkIndex + 1} of ${chunkCount}. Detect each source language automatically.`,
    "Return only a JSON array. For every spoken line include a stable integer id, start and end times in seconds relative to the beginning of this chunk, original_text in its source language, and khmer_text translated into Khmer only.",
    "Use simple, common conversational Khmer with short, natural phrasing that is easy to understand and listen to. Choose the shortest wording that preserves the essential meaning, names, important facts, and speaker intent. Remove fillers, redundant repetitions, and nonessential details; do not add explanations, invent information, omit essential dialogue, or merge distinct speakers. Keep timestamps aligned to the original speech and natural pauses.",
  ].join(" ");

  const models = [...new Set([defaultModel, ...fallbackModels])];
  let lastError: unknown;
  for (const key of keys) {
    let keyRateLimited = false;
    let tryNextKey = false;
    for (let modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
      const modelName = models[modelIndex];
      for (let attempt = 0; ; attempt += 1) {
        try {
          const model = getModel(key, modelName);
          const result = await model.generateContent([
            { inlineData: { mimeType: "audio/mpeg", data: encodedAudio } },
            { text: prompt },
          ]);
          return JSON.parse(result.response.text()) as unknown;
        } catch (error) {
          lastError = error;
          const status = apiErrorStatus(error);
          const fallbackTarget = geminiFallbackTarget(status);
          if (fallbackTarget === "key") {
            if (keys.length > 1) {
              onStatus?.("Gemini បានបដិសេធ API key នេះ។ កំពុងសាក API key បន្ទាប់…");
            }
            tryNextKey = true;
            break;
          }

          const overloaded = [500, 502, 503, 504].includes(status);
          if (status === 429 && modelIndex === models.length - 1) {
            keyRateLimited = true;
            break;
          }
          if (overloaded && attempt < maxOverloadRetries) {
            const delay = retryDelay(error, attempt);
            onStatus?.(
              `Gemini ${modelName} រវល់ (${status})។ កំពុងសាកម្ដងទៀតក្នុង ${Math.ceil(delay / 1000)} វិនាទី…`,
            );
            await wait(delay);
            continue;
          }
          if (fallbackTarget === "model" && modelIndex < models.length - 1) {
            onStatus?.(
              `Gemini ${modelName} មាន error${status ? ` (${status})` : ""}។ កំពុងសាកម៉ូដែល ${models[modelIndex + 1]}…`,
            );
            break;
          }
          if (overloaded) {
            tryNextKey = true;
            break;
          }
          throw error;
        }
      }
      if (keyRateLimited || tryNextKey) break;
    }
    if (keyRateLimited || tryNextKey) continue;
  }

  const details = lastError instanceof Error ? lastError.message : String(lastError);
  if (apiErrorStatus(lastError) === 503) {
    throw new Error(
      `Gemini កំពុងរវល់លើម៉ូដែលដែលបានសាក (${models.join(", ")}). កម្មវិធីបាន retry និងប្ដូរម៉ូដែលរួចហើយ។ សូមរង់ចាំពីរបីនាទី រួចសាកម្ដងទៀត។ API key មិនត្រូវបានបដិសេធទេ. ${details}`,
    );
  }
  throw new Error(
    `Gemini transcription failed after trying ${keys.length} API key(s). ${
      apiErrorStatus(lastError) === 429
        ? "All configured keys are rate-limited."
        : details
    }`,
  );
}

function parseChunkSegments(
  result: unknown,
  offset: number,
  duration: number,
): DubSegment[] {
  if (!Array.isArray(result)) {
    throw new Error("Gemini returned an invalid response: expected a JSON array.");
  }
  return result.flatMap((entry, index) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    const start = Number(item.start);
    const end = Number(item.end);
    const original = typeof item.original_text === "string" ? item.original_text.trim() : "";
    const khmer = typeof item.khmer_text === "string" ? item.khmer_text.trim() : "";
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end <= start ||
      start > duration ||
      !original ||
      !khmer
    ) {
      return [];
    }
    return [{
      id: Number.isInteger(item.id) ? Number(item.id) : index + 1,
      start: offset + start,
      end: offset + Math.min(duration, end),
      original_text: original,
      khmer_text: khmer,
    }];
  });
}

function normalizeText(text: string): string {
  return text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

export async function transcribeAndTranslate(
  chunks: Array<{ blob: Blob; offset: number }>,
  apiKeys: string[],
  totalDuration: number,
  onProgress: (done: number, total: number) => void,
  onStatus?: (message: string) => void,
): Promise<DubSegment[]> {
  const keys = apiKeys.map((key) => key.trim()).filter(Boolean);
  if (!keys.length) throw new Error("Add at least one Gemini API key in Settings.");
  if (!chunks.length) throw new Error("No audio chunks are available to transcribe.");

  const results: DubSegment[][] = new Array(chunks.length);
  let nextIndex = 0;
  let firstError: Error | null = null;
  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= chunks.length || firstError) return;
      try {
        const chunk = chunks[index];
        const result = await generateForChunk(
          chunk.blob,
          keys,
          index,
          chunks.length,
          onStatus,
        );
        const chunkDuration = Math.min(90, totalDuration - chunk.offset);
        results[index] = parseChunkSegments(result, chunk.offset, chunkDuration);
        onProgress(index + 1, chunks.length);
      } catch (error) {
        firstError =
          error instanceof Error ? error : new Error("Gemini transcription failed.");
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, chunks.length) }, worker));
  if (firstError) throw firstError;

  const combined = results.flat().sort((a, b) => a.start - b.start);
  const unique: DubSegment[] = [];
  for (const segment of combined) {
    const normalized = normalizeText(segment.original_text);
    const duplicate = unique.find(
      (existing) =>
        normalized &&
        normalizeText(existing.original_text) === normalized &&
        Math.abs(existing.start - segment.start) <= overlapSeconds + 1,
    );
    if (duplicate) {
      duplicate.start = Math.min(duplicate.start, segment.start);
      duplicate.end = Math.max(duplicate.end, segment.end);
      continue;
    }
    unique.push({ ...segment, id: unique.length + 1 });
  }
  if (!unique.length) {
    throw new Error("Gemini did not detect any valid spoken lines in the selected video.");
  }
  return unique.map((segment) => ({
    ...segment,
    start: Math.max(0, segment.start),
    end: Math.min(totalDuration, segment.end),
  }));
}

export async function shortenKhmerLine(
  segment: DubSegment,
  currentVoiceDuration: number,
  targetDuration: number,
  apiKeys: string[],
  onStatus?: (message: string) => void,
): Promise<string> {
  const keys = apiKeys.map((key) => key.trim()).filter(Boolean);
  if (!keys.length) throw new Error("Add at least one Gemini API key in Settings.");
  if (
    !Number.isFinite(currentVoiceDuration) ||
    currentVoiceDuration <= 0 ||
    !Number.isFinite(targetDuration) ||
    targetDuration <= 0
  ) {
    throw new Error("Valid current and target durations are required to shorten a voice line.");
  }

  const targetLengthPercent = Math.max(
    1,
    Math.floor((targetDuration / currentVoiceDuration) * 100),
  );
  const prompt = [
    "Rewrite the Khmer translation of one spoken line to be concise enough to speak naturally within the given time.",
    "Use simple, common conversational Khmer and short phrasing that is easy to understand and listen to. Keep the core meaning, names, essential numbers, and speaker intent. Remove secondary details and unnecessary words; do not add explanations or repetition.",
    "The current version was measured by TTS and is too long. Aim for the requested duration, not a full literal translation. The rewrite must be distinctly shorter, not just a similarly long paraphrase; prioritize only the core meaning if needed.",
    "Return only a JSON object with one property named khmer_text. The value must contain only the revised Khmer line.",
    `Current measured TTS duration: ${currentVoiceDuration.toFixed(2)} seconds.`,
    `Maximum target TTS duration: ${targetDuration.toFixed(2)} seconds (about ${targetLengthPercent}% of the current spoken length).`,
    `Original spoken line: ${JSON.stringify(segment.original_text)}`,
    `Current Khmer translation: ${JSON.stringify(segment.khmer_text)}`,
  ].join("\n");
  const retryPrompt = [
    prompt,
    "Your previous response repeated the current Khmer translation without shortening it.",
    "Rewrite it with fewer spoken words. Remove secondary details if needed, preserve only the core meaning, and do not copy the current line.",
  ].join("\n");
  const prompts = [prompt, retryPrompt];
  const models = [...new Set([defaultModel, ...fallbackModels])];
  let lastError: unknown;

  for (const key of keys) {
    let keyRateLimited = false;
    let tryNextKey = false;
    for (let modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
      const modelName = models[modelIndex];
      let tryNextModel = false;
      for (let promptIndex = 0; promptIndex < prompts.length; promptIndex += 1) {
        try {
          const result = await getModel(key, modelName, conciseTranslationSchema)
            .generateContent([{ text: prompts[promptIndex] }]);
          const parsed: unknown = JSON.parse(result.response.text());
          if (
            !parsed ||
            typeof parsed !== "object" ||
            !("khmer_text" in parsed) ||
            typeof parsed.khmer_text !== "string" ||
            !parsed.khmer_text.trim()
          ) {
            throw new Error("Gemini returned an invalid shortened Khmer line.");
          }
          const shortenedText = parsed.khmer_text.trim();
          if (normalizeText(shortenedText) === normalizeText(segment.khmer_text)) {
            lastError = new Error("Gemini repeated the original Khmer line without shortening it.");
            if (promptIndex < prompts.length - 1) {
              onStatus?.("Gemini បានផ្តល់ឃ្លាដដែល។ កំពុងសាកសរសេរឲ្យខ្លីជាងមុន…");
              continue;
            }
            tryNextModel = true;
            if (modelIndex === models.length - 1) tryNextKey = true;
            break;
          }
          return shortenedText;
        } catch (error) {
          lastError = error;
          const status = apiErrorStatus(error);
          const fallbackTarget = geminiFallbackTarget(status);
          if (fallbackTarget === "key") {
            if (keys.length > 1) {
              onStatus?.("Gemini បានបដិសេធ API key នេះ។ កំពុងសាក API key បន្ទាប់…");
            }
            tryNextKey = true;
            break;
          }

          const overloaded = [500, 502, 503, 504].includes(status);
          if (status === 429 && modelIndex === models.length - 1) {
            keyRateLimited = true;
            break;
          }
          if (fallbackTarget === "model") {
            if (modelIndex < models.length - 1) {
              onStatus?.(
                `Gemini ${modelName} មាន error${status ? ` (${status})` : ""}។ កំពុងសាកម៉ូដែល ${models[modelIndex + 1]}…`,
              );
              tryNextModel = true;
              break;
            }
            if (overloaded) {
              tryNextKey = true;
              break;
            }
          }
          throw error;
        }
      }
      if (keyRateLimited || tryNextKey) break;
      if (tryNextModel) continue;
    }
    if (keyRateLimited || tryNextKey) continue;
    break;
  }

  const details = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Gemini could not provide a shorter Khmer line ${segment.id}. ${details}`);
}
