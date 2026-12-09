import type { DubSegment, VoiceClip } from "../types";

export function fitVoiceClipsIntoGaps(
  segments: DubSegment[],
  clips: Array<VoiceClip | null>,
  videoDuration: number,
  maxRate?: number,
): { segments: DubSegment[]; adjustedLineIds: number[] };

export type TimelineAdjustment = {
  lineId: number;
  nextLineId: number;
  action: "clamped" | "shifted-next";
};

export function clampOverlappingTimestamps(
  segments: DubSegment[],
  videoDuration: number,
  minimumDuration?: number,
  minimumGap?: number,
): { segments: DubSegment[]; adjustments: TimelineAdjustment[] };
