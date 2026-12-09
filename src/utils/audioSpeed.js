export function calculateAtempoSpeedFactor(clipDuration, slotDuration) {
  if (!Number.isFinite(clipDuration) || clipDuration <= 0) {
    throw new Error("TTS returned an audio clip with an invalid duration.");
  }
  if (!Number.isFinite(slotDuration) || slotDuration <= 0) {
    throw new Error("A subtitle line must have a positive time range.");
  }
  return Math.max(1, clipDuration / slotDuration);
}

export function buildAtempoFilterChain(clipDuration, slotDuration) {
  let remaining = calculateAtempoSpeedFactor(clipDuration, slotDuration);
  const filters = [];
  while (remaining > 2) {
    filters.push("atempo=2.00000");
    remaining /= 2;
  }
  if (remaining > 1.00000001 || filters.length === 0) {
    filters.push(`atempo=${remaining.toFixed(5)}`);
  }
  return filters.join(",");
}
