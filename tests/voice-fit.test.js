import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAtempoFilterChain,
  calculateAtempoSpeedFactor,
} from "../src/utils/audioSpeed.js";
import {
  clampOverlappingTimestamps,
  fitVoiceClipsIntoGaps,
} from "../src/utils/voiceFit.js";

test("chains atempo filters when voice needs more than 2x speed", () => {
  assert.equal(
    buildAtempoFilterChain(4.8, 1.5),
    "atempo=2.00000,atempo=1.60000",
  );
});

test("does not slow down clips that already fit their slot", () => {
  assert.equal(calculateAtempoSpeedFactor(1.2, 1.5), 1);
  assert.equal(buildAtempoFilterChain(1.2, 1.5), "atempo=1.00000");
});

test("borrows silent gaps without overlapping the next line", () => {
  const segments = [
    { id: 1, start: 1, end: 2, original_text: "one", khmer_text: "មួយ" },
    { id: 2, start: 4, end: 5, original_text: "two", khmer_text: "ពីរ" },
  ];
  const clips = [{ duration: 3 }, { duration: 1 }];

  const result = fitVoiceClipsIntoGaps(segments, clips, 6, 1);

  assert.ok(result.adjustedLineIds.includes(1));
  assert.ok(result.segments[0].start >= 0);
  assert.ok(result.segments[0].end <= result.segments[1].start);
  assert.ok(result.segments[0].end - result.segments[0].start >= 3);
});

test("speeds up safely when available silence cannot fit the full line", () => {
  const segments = [
    { id: 1, start: 1, end: 2, original_text: "one", khmer_text: "មួយ" },
    { id: 2, start: 2.5, end: 3, original_text: "two", khmer_text: "ពីរ" },
  ];
  const clips = [{ duration: 4.8 }, { duration: 0.5 }];

  const result = fitVoiceClipsIntoGaps(segments, clips, 4, 1);
  const slot = result.segments[0].end - result.segments[0].start;
  const speed = calculateAtempoSpeedFactor(clips[0].duration, slot);

  assert.ok(result.segments[0].end <= result.segments[1].start);
  assert.equal(slot, 2.5);
  assert.equal(speed, 1.92);
  assert.equal(buildAtempoFilterChain(clips[0].duration, slot), "atempo=1.92000");
});

test("clamps overlapping lines with a small buffer", () => {
  const segments = [
    { id: 1, start: 0, end: 2, original_text: "one", khmer_text: "មួយ" },
    { id: 2, start: 1.9, end: 3, original_text: "two", khmer_text: "ពីរ" },
  ];

  const result = clampOverlappingTimestamps(segments, 3);

  assert.deepEqual(result.adjustments, [
    { lineId: 1, nextLineId: 2, action: "clamped" },
  ]);
  assert.ok(Math.abs(result.segments[0].end - 1.85) < 1e-9);
  assert.ok(result.segments[0].end <= result.segments[1].start - 0.05);
});

test("shifts the next line when clamping would make the current line too short", () => {
  const segments = [
    { id: 1, start: 0, end: 1, original_text: "one", khmer_text: "មួយ" },
    { id: 2, start: 0.2, end: 1.2, original_text: "two", khmer_text: "ពីរ" },
    { id: 3, start: 1.3, end: 2, original_text: "three", khmer_text: "បី" },
  ];

  const result = clampOverlappingTimestamps(segments, 2);

  assert.deepEqual(result.adjustments, [
    { lineId: 1, nextLineId: 2, action: "shifted-next" },
    { lineId: 2, nextLineId: 3, action: "clamped" },
  ]);
  assert.equal(result.segments[0].end, 0.3);
  assert.equal(result.segments[1].start, 0.35);
  assert.ok(result.segments[0].end <= result.segments[1].start);
  assert.ok(result.segments[1].end <= result.segments[2].start);
});

test("rejects invalid audio and slot durations", () => {
  assert.throws(() => buildAtempoFilterChain(0, 1), /invalid duration/i);
  assert.throws(() => buildAtempoFilterChain(1, 0), /positive time range/i);
});
