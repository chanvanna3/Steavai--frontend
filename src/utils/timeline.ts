import type { DubSegment, VoiceClip } from "../types";
export { fitVoiceClipsIntoGaps } from "./voiceFit.js";

export const maxPlaybackRate = 1.5;

export function validateDubTimeline(
  segments: DubSegment[],
  clips: Array<VoiceClip | null>,
  videoDuration: number,
): void {
  if (!segments.length) throw new Error("Transcribe the video before exporting.");
  if (clips.length !== segments.length || clips.some((clip) => !clip)) {
    throw new Error("Generate audio for every Khmer line before exporting.");
  }
  const ordered = [...segments].sort((a, b) => a.start - b.start);
  for (let index = 0; index < ordered.length; index += 1) {
    const segment = ordered[index];
    if (
      !Number.isFinite(segment.start) ||
      !Number.isFinite(segment.end) ||
      segment.start < 0 ||
      segment.end <= segment.start ||
      segment.end > videoDuration + 0.05 ||
      !segment.khmer_text.trim()
    ) {
      throw new Error(`Line ${segment.id} has invalid text or timestamps.`);
    }
    const next = ordered[index + 1];
    if (next && segment.end > next.start) {
      throw new Error(
        `Lines ${segment.id} and ${next.id} overlap. Adjust their timestamps so the generated voices do not speak over each other.`,
      );
    }
  }
}
