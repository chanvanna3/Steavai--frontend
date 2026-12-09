import type { DubSegment, VoiceClip } from "../types";

export const maxPlaybackRate = 1.5;
export const fallbackPlaybackRate = 1.75;

export function calculatePlaybackRate(
  clipDuration: number,
  slotDuration: number,
  maxRate = maxPlaybackRate,
): number {
  if (!Number.isFinite(clipDuration) || clipDuration <= 0) {
    throw new Error("TTS returned an audio clip with an invalid duration.");
  }
  if (!Number.isFinite(slotDuration) || slotDuration <= 0) {
    throw new Error("A subtitle line must have a positive time range.");
  }
  const requiredRate = clipDuration / slotDuration;
  if (requiredRate > maxRate + 0.01) {
    throw new Error(
      `The voice line is ${clipDuration.toFixed(1)}s but its slot is only ${slotDuration.toFixed(1)}s. Even at ${maxRate}x it needs ${(clipDuration / maxRate).toFixed(1)}s. Shorten the Khmer text or extend the end into the pause before the next line.`,
    );
  }
  return Math.min(maxRate, Math.max(1, requiredRate));
}

export function fitVoiceClipsIntoGaps(
  segments: DubSegment[],
  clips: Array<VoiceClip | null>,
  videoDuration: number,
  maxRate = maxPlaybackRate,
): { segments: DubSegment[]; adjustedLineIds: number[] } {
  const fitted = segments.map((segment) => ({ ...segment }));
  const ordered = segments
    .map((segment, index) => ({ segment, index }))
    .sort((left, right) => left.segment.start - right.segment.start);
  const adjustedLineIds: number[] = [];

  for (let index = 0; index < ordered.length; index += 1) {
    const { segment, index: segmentIndex } = ordered[index];
    const clip = clips[segmentIndex];
    if (!clip || !Number.isFinite(clip.duration) || clip.duration <= 0) continue;

    const requiredSlot = clip.duration / maxRate + 0.05;
    if (segment.end - segment.start >= requiredSlot) continue;

    const previousEnd = index > 0 ? fitted[ordered[index - 1].index].end : 0;
    const availableStart = Math.max(0, previousEnd);
    const nextStart = ordered[index + 1]?.segment.start ?? videoDuration;
    const availableEnd = Math.min(nextStart, videoDuration);
    const availableDuration = availableEnd - availableStart;
    if (availableStart > segment.start || availableDuration <= segment.end - segment.start) continue;

    const targetSlot = Math.min(requiredSlot, availableDuration);
    const adjustedEnd = Math.min(
      Math.max(segment.end, segment.start + targetSlot),
      availableEnd,
    );
    const adjustedStart = Math.max(availableStart, adjustedEnd - targetSlot);
    if (adjustedStart < segment.start || adjustedEnd > segment.end) {
      fitted[segmentIndex] = { ...segment, start: adjustedStart, end: adjustedEnd };
      adjustedLineIds.push(segment.id);
    }
  }

  return { segments: fitted, adjustedLineIds };
}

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
