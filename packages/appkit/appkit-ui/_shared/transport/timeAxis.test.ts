import assert from "node:assert/strict";
import { test } from "node:test";

import {
  advance,
  chooseTickStep,
  clampTime,
  clampZoom,
  fractionToTime,
  pxToTime,
  quantize,
  rangeOf,
  rangeSpan,
  snapTime,
  stepTime,
  ticksIn,
  timeToFraction,
  timeToPx,
} from "./timeAxis";

const R = rangeOf(10);

// ── MUST FAIL CONTROL #1 ─────────────────────────────────────────────────────────────────────────
// A scrub past either end must CLAMP, never wrap. This is the bug the four forked timelines were one
// sign error away from each: a modulo in the scrub path reads fine until you drag off the right edge
// and the playhead reappears at zero. Every entry point into the axis is checked, not just one.
test("scrubbing past either end clamps — it never wraps", () => {
  assert.equal(pxToTime(-500, 60, R), 0, "drag left of the start parks on the start");
  assert.equal(pxToTime(99999, 60, R), 10, "drag right of the end parks on the end");
  assert.equal(clampTime(-1, R), 0);
  assert.equal(clampTime(1e9, R), 10);
  assert.equal(stepTime(0, -1, R), 0, "stepping back from the start stays at the start");
  assert.equal(stepTime(10, 1, R), 10, "stepping forward from the end stays at the end");
  assert.equal(fractionToTime(-3, R), 0);
  assert.equal(fractionToTime(4, R), 10);
  // A non-looping advance parks on the end and reports it, so the host pauses rather than restarting.
  assert.deepEqual(advance(9.9, 5, { range: R }), { time: 10, ended: true });
  assert.deepEqual(advance(0.1, -5, { range: R }), { time: 0, ended: true });
  // And an offset range clamps to ITS ends, not to zero.
  const offset = { start: 4, end: 6 };
  assert.equal(pxToTime(-100, 60, offset), 4);
  assert.equal(pxToTime(100000, 60, offset), 6);
});

test("looping advance wraps by the remainder, so a dropped frame keeps its phase", () => {
  assert.deepEqual(advance(9, 2, { range: R, looping: true }), { time: 1, ended: false });
  // A stall three cycles long resumes at the right phase rather than skipping to the start.
  assert.deepEqual(advance(0, 32, { range: R, looping: true }), { time: 2, ended: false });
  assert.deepEqual(advance(1, -2, { range: R, looping: true }), { time: 9, ended: false });
  // A degenerate (zero-length) range cannot loop forever — it parks and reports ended.
  assert.deepEqual(advance(0, 1, { range: rangeOf(0), looping: true }), { time: 0, ended: true });
});

test("time↔pixel mapping round-trips and respects the range origin", () => {
  assert.equal(timeToPx(2, 50, R), 100);
  assert.equal(pxToTime(100, 50, R), 2);
  // An offset range measures pixels from ITS start, not from zero.
  const offset = { start: 4, end: 6 };
  assert.equal(timeToPx(5, 50, offset), 50);
  assert.equal(pxToTime(50, 50, offset), 5);
  // Zero/negative zoom cannot produce Infinity or NaN.
  assert.equal(pxToTime(100, 0, R), 0);
  assert.equal(timeToFraction(5, R), 0.5);
  assert.equal(timeToFraction(5, rangeOf(0)), 0, "an empty document is 0%, never NaN");
  assert.equal(
    rangeSpan({ start: 8, end: 2 }),
    0,
    "an inverted range has no extent, not a mirrored one",
  );
});

test("quantisation snaps to the grid and treats a zero grid as continuous", () => {
  const frame = 1 / 30;
  assert.equal(quantize(0.5, frame), 15 * frame);
  assert.equal(quantize(0.51, frame), 15 * frame);
  assert.equal(quantize(2.4, 1), 2);
  assert.equal(quantize(2.4, 0), 2.4, "no grid means no rounding");
  assert.equal(quantize(2.4, -1), 2.4);
});

test("snapping is a PIXEL threshold, so it feels the same at every zoom", () => {
  const points = [0, 3, 7.5];
  // At 60px/s an 8px threshold is 0.133s — 3.05 snaps, 3.4 does not.
  assert.equal(snapTime(3.05, points, 60), 3);
  assert.equal(snapTime(3.4, points, 60), 3.4);
  // Zoomed way out the same 8px covers much more time, so 3.4 now snaps.
  assert.equal(snapTime(3.4, points, 10), 3);
  assert.equal(snapTime(3.05, [], 60), 3.05, "no points, no snapping");
});

test("ruler ticks stay on grid and thin out as you zoom out", () => {
  const candidates = [0.1, 0.25, 0.5, 1, 2, 5, 10];
  assert.equal(
    chooseTickStep(600, candidates),
    0.25,
    "zoomed in, quarter seconds still clear 64px",
  );
  assert.equal(chooseTickStep(10, candidates), 10, "zoomed out, only 10s intervals clear 64px");
  assert.equal(
    chooseTickStep(0.0001, candidates),
    10,
    "past the coarsest candidate, use the coarsest",
  );
  assert.deepEqual(ticksIn(rangeOf(4), 1), [0, 1, 2, 3, 4]);
  assert.deepEqual(ticksIn({ start: 2, end: 5 }, 1), [2, 3, 4, 5]);
  // Derived from the index, so a long ruler at an awkward step never drifts off grid.
  const long = ticksIn(rangeOf(100), 0.1);
  assert.equal(long.length, 1001);
  assert.equal(long[1000], 100);
  assert.deepEqual(ticksIn(rangeOf(4), 0), [], "no step, no ticks — not an infinite loop");
});

test("zoom is clamped into one shared envelope", () => {
  assert.equal(clampZoom(1e9), 400);
  assert.equal(clampZoom(0), 4);
  assert.equal(clampZoom(Number.NaN), 4);
  assert.equal(clampZoom(60), 60);
});
