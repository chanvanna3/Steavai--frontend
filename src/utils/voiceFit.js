export function fitVoiceClipsIntoGaps(
  segments,
  clips,
  videoDuration,
  maxRate = 1.5,
) {
  const fitted = segments.map((segment) => ({ ...segment }));
  const ordered = segments
    .map((segment, index) => ({ segment, index }))
    .sort((left, right) => left.segment.start - right.segment.start);
  const adjustedLineIds = [];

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
