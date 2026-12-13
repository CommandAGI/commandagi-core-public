/**
 * The time axis — the pure arithmetic every transport in the product shares.
 *
 * This module is deliberately UNIT-BLIND. A "time" here is just a number on a domain's own axis:
 * seconds for a 3D animation or a video, BEATS for the DAW, PAGE INDEX for a drawing played in order.
 * Nothing in this file knows which of those it is holding — that knowledge lives entirely in
 * {@link ./timeFormat}, so a video's timecode can never leak into a DAW's bars-and-beats readout.
 *
 * It is also DOM-free and React-free, which is the point: time↔pixel mapping, clamping, snapping,
 * quantisation and playback advance are the parts that used to be re-derived (slightly differently)
 * inside four separate timeline components, and they are the parts a test can actually pin down.
 *
 * THE ONE INVARIANT WORTH SAYING OUT LOUD: **the axis clamps, it never wraps.** Dragging a playhead
 * past either end of a document parks it on that end. The single exception is {@link advance} with
 * `looping: true`, where wrapping is the feature being asked for — and even there it wraps by the
 * remainder, so a slow frame can never teleport the playhead to an arbitrary position.
 */

/** A closed interval on a domain's own axis. `end` is the last addressable position, not "one past". */
export interface TimeRange {
  start: number;
  end: number;
}

/** The zero-length range at 0 — an empty document still has a well-defined (single) position. */
export const EMPTY_RANGE: TimeRange = { start: 0, end: 0 };

/** `[0, end]`, the shape almost every document has. */
export function rangeOf(end: number): TimeRange {
  return { start: 0, end: Math.max(0, end) };
}

/** How long the range is. Never negative: an inverted range has no extent rather than a mirrored one. */
export function rangeSpan(range: TimeRange): number {
  return Math.max(0, range.end - range.start);
}

/**
 * Park `t` inside `range`. CLAMPS — a value past either end lands ON that end, never on the other
 * side. Every seek, scrub, keyboard step and drop-target in the product goes through here.
 */
export function clampTime(t: number, range: TimeRange): number {
  if (!Number.isFinite(t)) return range.start;
  if (range.end <= range.start) return range.start;
  if (t < range.start) return range.start;
  if (t > range.end) return range.end;
  return t;
}

/** Where `t` sits, in pixels from the range's left edge, at `pixelsPerUnit` zoom. */
export function timeToPx(t: number, pixelsPerUnit: number, range: TimeRange): number {
  return (t - range.start) * pixelsPerUnit;
}

/** The (clamped) time at `px` pixels from the range's left edge. The scrub primitive. */
export function pxToTime(px: number, pixelsPerUnit: number, range: TimeRange): number {
  if (pixelsPerUnit <= 0) return range.start;
  return clampTime(range.start + px / pixelsPerUnit, range);
}

/** Fraction of the way through the range, in `[0, 1]`. A zero-length range is 0, never NaN. */
export function timeToFraction(t: number, range: TimeRange): number {
  const span = rangeSpan(range);
  if (span <= 0) return 0;
  return Math.min(1, Math.max(0, (t - range.start) / span));
}

/** The (clamped) time at a `[0, 1]` fraction of the range — how a full-width scrub rail seeks. */
export function fractionToTime(fraction: number, range: TimeRange): number {
  return clampTime(range.start + rangeSpan(range) * fraction, range);
}

/** Round `t` onto a grid of `step` (a video frame, a MIDI 16th, a page). `step <= 0` is a no-op. */
export function quantize(t: number, step: number): number {
  if (!(step > 0)) return t;
  return Math.round(t / step) * step;
}

/**
 * Pull `t` onto the nearest of `points` when one is within `thresholdPx` SCREEN pixels.
 *
 * The threshold is in pixels, not time, deliberately: snapping should feel the same at every zoom,
 * and a time-denominated threshold gets uselessly sticky when you zoom out.
 */
export function snapTime(
  t: number,
  points: readonly number[],
  pixelsPerUnit: number,
  thresholdPx = 8,
): number {
  if (!(pixelsPerUnit > 0) || points.length === 0) return t;
  const threshold = thresholdPx / pixelsPerUnit;
  let best = t;
  let bestDistance = threshold;
  for (const p of points) {
    const d = Math.abs(p - t);
    if (d < bestDistance) {
      bestDistance = d;
      best = p;
    }
  }
  return best;
}

/**
 * The coarsest `candidates` spacing that still puts at least `targetPx` between ruler labels.
 *
 * The candidates are the DOMAIN's (seconds for a video, beats for a DAW, pages for a deck) — this only
 * picks among them, which is why a ruler never has to be re-implemented per editor.
 */
export function chooseTickStep(
  pixelsPerUnit: number,
  candidates: readonly number[],
  targetPx = 64,
): number {
  const last = candidates[candidates.length - 1];
  if (last === undefined) return 1;
  if (!(pixelsPerUnit > 0)) return last;
  const minimum = targetPx / pixelsPerUnit;
  for (const c of candidates) if (c >= minimum) return c;
  return last;
}

/** Every tick position in `range` at `step` spacing, inclusive of both ends where they land on grid. */
export function ticksIn(range: TimeRange, step: number, limit = 2000): number[] {
  const out: number[] = [];
  if (!(step > 0)) return out;
  const firstIndex = Math.ceil(range.start / step - 1e-9);
  // Each tick is derived from its INDEX rather than accumulated, so a long ruler cannot drift off the
  // grid by repeated float addition (which is what makes far-out gridlines miss their labels).
  for (let i = firstIndex; out.length < limit; i++) {
    const rounded = Math.round(i * step * 1e6) / 1e6;
    // Normalise -0 (which `Math.ceil` produces for a start of exactly 0) — it prints as "-0" in a
    // ruler label and compares unequal under deep-equality, for no benefit whatsoever.
    const t = rounded === 0 ? 0 : rounded;
    if (t > range.end + 1e-9) break;
    out.push(t);
  }
  return out;
}

/** A keyboard/button step: move by `delta`, CLAMPED. Never wraps, whatever the loop setting says. */
export function stepTime(t: number, delta: number, range: TimeRange): number {
  return clampTime(t + delta, range);
}

/** The result of advancing playback by one frame's worth of wall clock. */
export interface AdvanceResult {
  time: number;
  /** True when playback ran off the end (or start) of a NON-looping range — the host should pause. */
  ended: boolean;
}

/**
 * Advance the playhead by `delta` for one animation frame.
 *
 * This is the ONE place looping is decided. Non-looping playback clamps and reports `ended` so the
 * caller pauses; looping playback wraps BY THE REMAINDER, so a dropped frame or a backgrounded tab
 * resumes at the right phase instead of skipping a whole cycle.
 */
export function advance(
  t: number,
  delta: number,
  opts: { range: TimeRange; looping?: boolean },
): AdvanceResult {
  const { range } = opts;
  const span = rangeSpan(range);
  if (span <= 0) return { time: range.start, ended: true };
  const next = t + delta;
  if (next > range.end) {
    if (!opts.looping) return { time: range.end, ended: true };
    return { time: range.start + ((next - range.start) % span), ended: false };
  }
  if (next < range.start) {
    if (!opts.looping) return { time: range.start, ended: true };
    return { time: range.end - ((range.start - next) % span), ended: false };
  }
  return { time: next, ended: false };
}

/** Clamp a zoom level into the shared `[min, max]` pixels-per-unit envelope. */
export function clampZoom(pixelsPerUnit: number, min = 4, max = 400): number {
  if (!Number.isFinite(pixelsPerUnit)) return min;
  return Math.min(max, Math.max(min, pixelsPerUnit));
}
