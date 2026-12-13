// ---------------------------------------------------------------------------
// THE DOCUMENT'S UNIT — what a number in a .vid.tsx actually counts.
// ---------------------------------------------------------------------------
//
// Before this file, a video document carried THREE time units and converted
// between them lossily through context that never travelled with the values:
//
//   • `Project` — seconds, as floats. A clip's `start`, `duration`, `inPoint`,
//     a transition's length, a keyframe's position.
//   • `RenderPlan` — milliseconds, as integers, produced by a scattered
//     `s2ms = s => Math.round(s * 1000)` at nine call sites.
//   • `MotionTracker.samples[].frame` — an integer FRAME INDEX, sitting inside
//     the same clip as second-valued keyframes, and unplaceable without
//     reaching out to `project.settings.fps` three hops away.
//
// Every one of those conversions is a place a boundary can move. At 29.97 fps a
// frame edge falls at 33.3667 ms, so `Math.round(s * 1000)` puts every clip
// boundary up to half a millisecond off the frame it was cut on, and the error
// is fresh at every conversion rather than bounded across them.
//
// So: **one unit, declared on the document, and one exact conversion.** A tick
// is a FRAME. Everything a `.vid.tsx` authors — a clip's placement, a keyframe's
// position, a tracker sample's moment — is an integer count of them, which is
// also what an NLE actually means: no clip starts a third of the way into a
// frame, and pretending otherwise is what made the rounding necessary.
//
// The arithmetic is `@commandagi/time`'s exact rational rescale, so a
// conversion either lands on a tick or reports what it cost.
import {
  TB_MILLIS,
  TB_SECONDS,
  rescale,
  videoTimebase,
  type Rounding,
  type Timebase,
} from "@commandagi/time";
import type { ProjectSettings } from "./types";

/**
 * The NTSC-family rates, as the exact rationals they are.
 *
 * `ProjectSettings.fps` is a `number`, and the three rates below have no finite
 * decimal expansion — `29.97` is not a frame rate, it is a rounding of one.
 * Mapping them here is not a special case bolted on: it is the recognition that
 * a float frame-rate field carries values drawn from a small standardized set,
 * and that the standard defines each of them as a ratio. SMPTE says
 * 30000/1001; the document says 29.97; this table is the translation, and it is
 * the only place the two spellings meet.
 */
const NTSC_RATES: { approx: number; num: number; den: number }[] = [
  { approx: 23.976, num: 24_000, den: 1001 },
  { approx: 29.97, num: 30_000, den: 1001 },
  { approx: 47.952, num: 48_000, den: 1001 },
  { approx: 59.94, num: 60_000, den: 1001 },
  { approx: 119.88, num: 120_000, den: 1001 },
];

/**
 * How close a stored float must be to a standard rate to be recognized as it.
 *
 * Wide enough to catch the spellings that exist in the wild (29.97 and 29.976 are the same rate written
 * two ways), and far narrower than the gap to the nearest integer rate — 59.94 is 0.06 from 60, and
 * 23.976 is 0.024 from 24 — so it can never swallow one standard into another.
 */
const RATE_TOLERANCE = 0.01;

/**
 * A stored frame rate as its EXACT rational form.
 *
 * An integer rate is itself over one. A non-integer rate is matched against the
 * NTSC family. Anything else THROWS, naming the value — because a frame rate
 * that is neither an integer nor a standard broadcast rate is a number nobody
 * can convert without inventing a denominator, and inventing one silently is
 * how a document ends up rendering to boundaries it never specified.
 */
export function rationalizeFps(fps: number): { num: number; den: number } {
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError(
      `video/timebase: ${fps} is not a frame rate. A project must state a positive, finite rate; there is ` +
        `no default that would not be an invented fact about someone's document.`,
    );
  }
  if (Number.isInteger(fps)) return { num: fps, den: 1 };
  for (const r of NTSC_RATES) {
    if (Math.abs(fps - r.approx) < RATE_TOLERANCE) return { num: r.num, den: r.den };
  }
  throw new RangeError(
    `video/timebase: ${fps} fps is neither an integer rate nor a standard NTSC rate ` +
      `(${NTSC_RATES.map((r) => r.approx).join(", ")}). It has no exact rational form, so every frame ` +
      `boundary derived from it would be a rounding nobody chose. State an exact rate.`,
  );
}

/**
 * **THE DOCUMENT'S TIMEBASE**: one tick is one FRAME, exactly.
 *
 * This is the unit every authored number in a `.vid.tsx` counts in, and the reason
 * the seconds/ms/frame-index sprawl above is gone. It is derived from the
 * project's own settings and from nothing else, so a consumer that has the
 * document has the unit — no reaching for a render option, no walking to a
 * settings node.
 */
export function projectTimebase(settings: Pick<ProjectSettings, "fps">): Timebase {
  const { num, den } = rationalizeFps(settings.fps);
  return videoTimebase(num, den);
}

/** The document's AUDIO timebase — one tick is one sample. Used where audio is counted, not displayed. */
export function projectAudioTimebase(settings: Pick<ProjectSettings, "sampleRate">): Timebase {
  const rate = settings.sampleRate;
  if (!Number.isSafeInteger(rate) || rate <= 0) {
    throw new RangeError(`video/timebase: ${rate} is not a sample rate.`);
  }
  return { num: 1, den: rate };
}

/**
 * Seconds → frame ticks. The ONE conversion a UI performs, when a human types a
 * time into a field.
 *
 * `rounding` is required and never defaulted: which way a boundary moves when a
 * typed second does not land on a frame is a decision, and it differs for a
 * clip's start (keep material: floor) from its end (keep material: ceil).
 */
export function secondsToTicks(seconds: number, tb: Timebase, rounding: Rounding): number {
  // Seconds arrive as floats from a UI field, so they are scaled to microseconds first — an integer
  // count the exact rescale can work on — rather than being multiplied by a denominator as a float.
  const micros = Math.round(seconds * 1_000_000);
  return rescale(micros, { num: 1, den: 1_000_000 }, tb, rounding);
}

/** Frame ticks → seconds, for display only. Exact for every rate that has an exact rational form. */
export function ticksToSeconds(ticks: number, tb: Timebase): number {
  return (ticks * tb.num) / tb.den;
}

/**
 * Frame ticks → milliseconds, EXACTLY, with the rounding stated.
 *
 * The replacement for `s2ms`. The difference is not cosmetic: `s2ms` rounded a
 * float product at nine independent call sites, so two quantities that were
 * adjacent in the document could round apart and leave a one-millisecond seam
 * in the render. This converts an integer frame count through an exact rational,
 * once per quantity, in the direction the caller asked for — so a clip's end and
 * the next clip's start still meet.
 */
export function ticksToMs(ticks: number, tb: Timebase, rounding: Rounding): number {
  return rescale(ticks, tb, TB_MILLIS, rounding);
}

/** Milliseconds → frame ticks (for importing a foreign timeline that speaks ms). */
export function msToTicks(ms: number, tb: Timebase, rounding: Rounding): number {
  return rescale(Math.round(ms), TB_MILLIS, tb, rounding);
}

/** A whole number of seconds as ticks — exact for every rate, since a second is `den/num` frames. */
export function wholeSecondsToTicks(seconds: number, tb: Timebase): number {
  return rescale(seconds, TB_SECONDS, tb, "nearest");
}

/**
 * Snap an authored second to the nearest FRAME BOUNDARY, and return it as a second.
 *
 * The complement of the exact read-side conversion in `render-plan.ts`. That one guarantees the RENDER
 * lands on frames; this one guarantees the DOCUMENT does. Both matter, for different reasons: snapping
 * only at read time means the stored value drifts a little further off-grid with every ripple edit,
 * trim and nudge, and a value that is 0.4 of a frame off today is a frame off after enough of them —
 * at which point the render is faithfully reproducing a timeline nobody authored.
 *
 * Idempotent by construction: a value already on the grid converts to a tick and back unchanged.
 */
export function snapSeconds(seconds: number, tb: Timebase): number {
  if (!Number.isFinite(seconds)) return 0;
  return ticksToSeconds(secondsToTicks(seconds, tb, "nearest"), tb);
}

/**
 * Snap every TIME on a clip to the project's frame grid — the one place a clip's placement is made
 * exact, applied at every write.
 *
 * Only the times. A clip's opacity, transform and colour are continuous quantities that have no grid,
 * and quantizing them would be a different (and wrong) idea wearing the same name.
 *
 * `duration` is snapped through the clip's END rather than on its own, for the reason
 * `render-plan.ts` derives lengths from endpoints: `snap(start) + snap(duration)` and
 * `snap(start + duration)` are different numbers whenever either rounds, and two clips authored to
 * touch must still touch afterwards.
 */
export function snapClipTimes<T extends { start: number; duration: number; inPoint: number }>(
  clip: T,
  tb: Timebase,
): T {
  const from = secondsToTicks(Number.isFinite(clip.start) ? clip.start : 0, tb, "nearest");
  const to = secondsToTicks(Number.isFinite(clip.start + clip.duration) ? clip.start + clip.duration : 0, tb, "nearest");
  return {
    ...clip,
    start: ticksToSeconds(from, tb),
    // The length's own frames to seconds, not end − start in floats: 2.3 − 1.9 is 0.3999…, and code says what it holds.
    duration: Math.max(0, ticksToSeconds(to - from, tb)),
    inPoint: snapSeconds(clip.inPoint, tb),
  };
}
