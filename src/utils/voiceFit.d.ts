import type { DubSegment, VoiceClip } from "../types";

export function fitVoiceClipsIntoGaps(
  segments: DubSegment[],
  clips: Array<VoiceClip | null>,
  videoDuration: number,
  maxRate?: number,
): { segments: DubSegment[]; adjustedLineIds: number[] };
