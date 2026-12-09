import type { VoiceName } from "../types";

const apiKeysStorageKey = "ai-video-dubber-studio.keys";
const ttsUrlsStorageKey = "ai-video-dubber-studio.tts-urls";
const voiceStorageKey = "ai-video-dubber-studio.voice";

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
  if (stored.length) return stored;
  return configuredTtsUrls.length
    ? configuredTtsUrls
    : import.meta.env.DEV
      ? ["http://localhost:8001"]
      : [];
}

export function saveTtsUrls(urls: string[]): void {
  writeStorage(ttsUrlsStorageKey, JSON.stringify(urls));
}

export function loadVoice(): VoiceName {
  const saved = readStorage(voiceStorageKey);
  return saved === "km-KH-SreymomNeural" ? saved : "km-KH-PisethNeural";
}

export function saveVoice(voice: VoiceName): void {
  writeStorage(voiceStorageKey, voice);
}
