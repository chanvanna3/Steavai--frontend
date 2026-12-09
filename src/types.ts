export type DubSegment = {
  id: number;
  start: number;
  end: number;
  original_text: string;
  khmer_text: string;
};

export type VoiceName =
  | "km-KH-PisethNeural"
  | "km-KH-SreymomNeural"
  | "gemini-Puck"
  | "gemini-Kore"
  | "gemini-Puck-Kore";

export type VoiceClip = {
  blob: Blob;
  duration: number;
  speed: number;
};

export type NormalizedRegion = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type SubtitleOverlay = {
  blob: Blob;
  start: number;
  end: number;
};

export type LogEntry = {
  id: number;
  time: string;
  level: "info" | "success" | "warning" | "error";
  message: string;
};

export type ServiceState = {
  url: string;
  status: "checking" | "ready" | "unavailable";
  message: string;
};
