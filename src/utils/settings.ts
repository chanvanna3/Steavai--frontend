import type { VoiceName } from "../types";

const apiKeysStorageKey = "ai-video-dubber-studio.keys";
const ttsUrlsStorageKey = "ai-video-dubber-studio.tts-urls";
const voiceStorageKey = "ai-video-dubber-studio.voice";
const autoSubtitlesStorageKey = "ai-video-dubber-studio.auto-subtitles";
const blurSubtitlesStorageKey = "ai-video-dubber-studio.blur-subtitles";
export const builtInTtsUrl = "https://steavai-backend.onrender.com";

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch (error) {
    console.error(`Unable to read ${key} from browser storage.`, error);
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch (error) {
    console.error(`Unable to save ${key} to browser storage.`, error);
  }
}

function parseStringList(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch (error) {
    console.error("Saved studio settings are invalid JSON.", error);
    return [];
  }
}

const configuredTtsUrls: string[] = String(import.meta.env.VITE_TTS_URLS || "")
  .split(",")
  .map((url: string) => url.trim())
  .filter(Boolean);

export function loadApiKeys(): string[] {
  const keys = parseStringList(readStorage(apiKeysStorageKey));
  return keys.length ? keys : [""];
}

export function saveApiKeys(keys: string[]): void {
  writeStorage(apiKeysStorageKey, JSON.stringify(keys));
}

export function loadTtsUrls(): string[] {
  const stored = parseStringList(readStorage(ttsUrlsStorageKey));
  return [...new Set([builtInTtsUrl, ...stored, ...configuredTtsUrls]
    .map((url) => url.trim().replace(/\/+$/, ""))
    .filter(Boolean))];
}

export function saveTtsUrls(urls: string[]): void {
  writeStorage(
    ttsUrlsStorageKey,
    JSON.stringify([...new Set(urls
      .map((url) => url.trim().replace(/\/+$/, ""))
      .filter((url) => Boolean(url) && url !== builtInTtsUrl))]),
  );
}

export function loadVoice(): VoiceName {
  const saved = readStorage(voiceStorageKey);
  if (
    saved === "km-KH-SreymomNeural" ||
    saved === "gemini-Puck" ||
    saved === "gemini-Kore" ||
    saved === "gemini-Puck-Kore"
  ) {
    return saved;
  }
  return "km-KH-PisethNeural";
}

export function saveVoice(voice: VoiceName): void {
  writeStorage(voiceStorageKey, voice);
}

function loadBoolean(key: string, defaultValue: boolean): boolean {
  const saved = readStorage(key);
  if (saved === "true") return true;
  if (saved === "false") return false;
  return defaultValue;
}

export function loadAutoSubtitles(): boolean {
  return loadBoolean(autoSubtitlesStorageKey, false);
}

export function saveAutoSubtitles(enabled: boolean): void {
  writeStorage(autoSubtitlesStorageKey, String(enabled));
}

export function loadBlurSubtitles(): boolean {
  return loadBoolean(blurSubtitlesStorageKey, false);
}

export function saveBlurSubtitles(enabled: boolean): void {
  writeStorage(blurSubtitlesStorageKey, String(enabled));
}
