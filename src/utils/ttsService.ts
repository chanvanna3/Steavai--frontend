import type { DubSegment, ServiceState, VoiceClip, VoiceName } from "../types";

let endpointCursor = 0;

function timeoutSignal(timeoutMs: number): {
  signal: AbortSignal;
  clear: () => void;
} {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    clear: () => window.clearTimeout(timer),
  };
}

function getServiceRoot(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`Invalid Render TTS URL: ${value}`);
  }
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(isLocal && url.protocol === "http:")) {
    throw new Error("TTS URLs must use HTTPS. HTTP is allowed only for localhost.");
  }
  return url.href.replace(/\/+$/, "").replace(/\/(?:health|tts)$/i, "");
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const timeout = timeoutSignal(timeoutMs);
  try {
    return await fetch(url, { ...init, signal: timeout.signal });
  } finally {
    timeout.clear();
  }
}

export async function wakeTtsServices(urls: string[]): Promise<ServiceState[]> {
  const uniqueUrls = [...new Set(urls.map((url) => url.trim()).filter(Boolean))];
  return Promise.all(
    uniqueUrls.map(async (url): Promise<ServiceState> => {
      try {
        const root = getServiceRoot(url);
        const response = await fetchWithTimeout(
          `${root}/health`,
          { method: "GET", cache: "no-store" },
          90_000,
        );
        if (!response.ok) {
          return {
            url,
            status: "unavailable",
            message: `Health check returned HTTP ${response.status}`,
          };
        }
        const body: unknown = await response.json();
        if (
          !body ||
          typeof body !== "object" ||
          !("status" in body) ||
          body.status !== "ok"
        ) {
          return {
            url,
            status: "unavailable",
            message: "Health endpoint returned an unexpected response",
          };
        }
        return { url, status: "ready", message: "Service is awake" };
      } catch (error) {
        return {
          url,
          status: "unavailable",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
}

async function decodeDuration(blob: Blob): Promise<number> {
  const AudioContextConstructor = window.AudioContext;
  if (!AudioContextConstructor) {
    throw new Error("This browser does not support Web Audio for voice timing.");
  }
  const context = new AudioContextConstructor();
  try {
    const audio = await context.decodeAudioData(await blob.arrayBuffer());
    return audio.duration;
  } finally {
    await context.close();
  }
}

function resolveGeminiVoice(voice: VoiceName, segmentId: number): "Puck" | "Kore" | null {
  if (voice === "gemini-Puck") return "Puck";
  if (voice === "gemini-Kore") return "Kore";
  if (voice === "gemini-Puck-Kore") return segmentId % 2 === 1 ? "Puck" : "Kore";
  return null;
}

function isRenderVoice(
  voice: VoiceName,
): voice is "km-KH-PisethNeural" | "km-KH-SreymomNeural" {
  return voice === "km-KH-PisethNeural" || voice === "km-KH-SreymomNeural";
}

export function isGeminiTtsVoice(voice: VoiceName): boolean {
  return !isRenderVoice(voice);
}

function decodeBase64Audio(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function synthesizeWithGemini(
  segment: DubSegment,
  voice: "Puck" | "Kore",
  apiKeys: string[],
  onAttempt?: (url: string, message: string) => void,
): Promise<VoiceClip> {
  const keys = apiKeys.map((key) => key.trim()).filter(Boolean);
  if (!keys.length) throw new Error("Add at least one Gemini API key in Settings.");

  const { GoogleGenAI } = await import("@google/genai");
  const failures: string[] = [];
  for (const key of keys) {
    try {
      const client = new GoogleGenAI({
        apiKey: key,
        httpOptions: { apiVersion: "v1beta" },
      });
      const response = await client.interactions.create({
        model: "gemini-3.8-flash-tts",
        input: [{
          type: "user_input",
          content: [{
            type: "text",
            text: segment.khmer_text,
            annotations: [{
              type: "speech_metadata",
              style: "Speak this Khmer text naturally and clearly, without adding or omitting words.",
            }],
          }],
        }],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: [{ voice }],
        },
      });
      const audio = response.output_audio;
      if (!audio?.data) throw new Error("Gemini TTS returned no audio data.");

      const blob = new Blob([decodeBase64Audio(audio.data)], {
        type: audio.mime_type || "audio/wav",
      });
      const duration = await decodeDuration(blob);
      onAttempt?.(`Gemini ${voice}`, "Voice generated");
      return { blob, duration, speed: 1 };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const safeMessage = message.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[API key hidden]");
      failures.push(`Gemini ${voice}: ${safeMessage}`);
      onAttempt?.(`Gemini ${voice}`, safeMessage);
    }
  }
  throw new Error(`Gemini ${voice} TTS failed. ${failures.join(" | ")}`);
}

export async function synthesizeKhmerLine(
  segment: DubSegment,
  urls: string[],
  voice: VoiceName,
  apiKeys: string[],
  onAttempt?: (url: string, message: string) => void,
): Promise<VoiceClip> {
  const geminiVoice = resolveGeminiVoice(voice, segment.id);
  if (geminiVoice) {
    return synthesizeWithGemini(segment, geminiVoice, apiKeys, onAttempt);
  }
  if (!isRenderVoice(voice)) {
    throw new Error(`Unsupported voice selection: ${voice}`);
  }

  const endpoints = [...new Set(urls.map((url) => url.trim()).filter(Boolean))];
  if (!endpoints.length) {
    throw new Error("Add at least one Render TTS service URL in Settings.");
  }
  const start = endpointCursor % endpoints.length;
  const orderedEndpoints = [
    ...endpoints.slice(start),
    ...endpoints.slice(0, start),
  ];
  endpointCursor = (start + 1) % endpoints.length;
  const failures: string[] = [];

  for (const endpoint of orderedEndpoints) {
    try {
      const root = getServiceRoot(endpoint);
      const response = await fetchWithTimeout(
        `${root}/tts`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: segment.khmer_text,
            voice,
            rate: "+0%",
            pitch: "+0Hz",
          }),
        },
        90_000,
      );
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
      }
      const contentType = response.headers.get("content-type") || "";
      if (!contentType.toLowerCase().startsWith("audio/")) {
        throw new Error(`Expected audio/mpeg, received ${contentType || "no content type"}`);
      }
      const blob = await response.blob();
      if (!blob.size) throw new Error("TTS service returned an empty audio file.");
      const duration = await decodeDuration(blob);
      onAttempt?.(endpoint, "Voice generated");
      return { blob, duration, speed: 1 };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${endpoint}: ${message}`);
      onAttempt?.(endpoint, message);
    }
  }
  throw new Error(`All configured Khmer TTS servers failed. ${failures.join(" | ")}`);
}
