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

export async function synthesizeKhmerLine(
  segment: DubSegment,
  urls: string[],
  voice: VoiceName,
  onAttempt?: (url: string, message: string) => void,
): Promise<VoiceClip> {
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
