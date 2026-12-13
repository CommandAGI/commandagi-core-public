/**
 * Time UNITS — the one thing a shared transport must NOT decide for its host.
 *
 * A video counts in timecode at a project frame rate. A 3D animation counts in seconds. A DAW counts in
 * bars and beats and does not know what a second is until you tell it the tempo. A drawing played in
 * order counts in PAGES, which are not a duration at all. Those are four genuinely different axes, and
 * flattening them into "seconds, formatted differently" is how you end up with a DAW that says
 * "3.20s" or an NLE that says "bar 4".
 *
 * So {@link ./timeAxis} does all the arithmetic on a bare number, and a {@link TimeFormat} is the only
 * thing that knows what that number MEANS. Each editor supplies one. The shared bar renders whatever it
 * returns and never composes two of them, so a unit cannot leak across a domain boundary — the tests
 * assert exactly that.
 */

/** Which axis a format speaks. Distinct ids so a mismatch is a type error, not a rendering surprise. */
export type TimeUnitId = "seconds" | "timecode" | "beats" | "pages";

export interface TimeFormat {
  /** The axis this format speaks. Two formats with different ids are never interchangeable. */
  readonly unit: TimeUnitId;
  /** The playhead readout — the big number that says where you are. */
  format(t: number): string;
  /** The same position said as a TOTAL ("5.00s", "12 pages") — what the readout shows after the slash. */
  total(t: number): string;
  /** A short ruler-tick label at `t`. Must stay narrow: it sits under a gridline. */
  tick(t: number): string;
  /** Candidate ruler spacings in this axis's own unit, ascending. Fed to `chooseTickStep`. */
  readonly tickCandidates: readonly number[];
  /** One arrow-key step in this axis's own unit (a frame, a beat, a page, a tenth of a second). */
  readonly step: number;
  /** One shift-arrow step — the "jump about" increment (a second, a bar, a page). */
  readonly coarseStep: number;
  /** Grid the axis quantises onto when the host asks for it (0 = continuous). */
  readonly quantum: number;
}

function pad(n: number, width = 2): string {
  return Math.abs(Math.trunc(n)).toString().padStart(width, "0");
}

/**
 * Plain seconds — the 3D animation axis, and the sane default for anything continuous.
 * `2.5 → "2.50s"`.
 */
export function secondsFormat(opts: { decimals?: number } = {}): TimeFormat {
  const decimals = opts.decimals ?? 2;
  return {
    unit: "seconds",
    format: (t) => `${Math.max(0, t).toFixed(decimals)}s`,
    total: (t) => `${Math.max(0, t).toFixed(decimals)}s`,
    // Ruler labels drop the trailing zeros a readout keeps — "1s", not "1.00s".
    tick: (t) => `${Number(t.toFixed(3))}s`,
    tickCandidates: [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 300],
    step: 0.1,
    coarseStep: 1,
    quantum: 0,
  };
}

/**
 * SMPTE-ish timecode at a project frame rate — the video axis. `1.5 @ 30fps → "00:00:01:15"`.
 *
 * The axis is still seconds; what changes is that the smallest meaningful move is ONE FRAME, so the
 * arrow-key step is `1/fps` and the axis quantises onto the frame grid. That is the whole difference
 * between an NLE and a keyframe editor, and it is expressed here rather than forked into a component.
 */
export function timecodeFormat(opts: { fps: number }): TimeFormat {
  const fps = Math.max(1, Math.round(opts.fps));
  const write = (t: number): string => {
    const sign = t < 0 ? "-" : "";
    const totalFrames = Math.round(Math.abs(t) * fps);
    const f = totalFrames % fps;
    const totalSeconds = Math.floor(totalFrames / fps);
    return `${sign}${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor(totalSeconds / 60) % 60)}:${pad(totalSeconds % 60)}:${pad(f)}`;
  };
  return {
    unit: "timecode",
    format: write,
    total: write,
    // A ruler has no room for hours it does not have: mm:ss, and ss alone under a minute.
    tick: (t) => {
      const s = Math.max(0, t);
      const m = Math.floor(s / 60);
      return m > 0 ? `${m}:${pad(Math.floor(s % 60))}` : `${Number(s.toFixed(2))}s`;
    },
    tickCandidates: [1 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600],
    step: 1 / fps,
    coarseStep: 1,
    quantum: 1 / fps,
  };
}

/**
 * Bars · beats · ticks — the DAW axis. The number on the wire is BEATS, never seconds: a musician moves
 * by a bar, and how long a bar lasts is a tempo the transport is not entitled to assume.
 * `9 beats @ 4/4 → "003:2:1"`.
 */
export function beatsFormat(opts: { beatsPerBar: number; ticksPerBeat?: number }): TimeFormat {
  const beatsPerBar = Math.max(1, Math.round(opts.beatsPerBar));
  const ticksPerBeat = Math.max(1, Math.round(opts.ticksPerBeat ?? 4));
  return {
    unit: "beats",
    format: (t) => {
      const beats = Math.max(0, t);
      const bar = Math.floor(beats / beatsPerBar) + 1;
      const beat = Math.floor(beats % beatsPerBar) + 1;
      const tick = Math.floor((beats % 1) * ticksPerBeat) + 1;
      return `${pad(bar, 3)}:${pad(beat)}:${pad(tick)}`;
    },
    total: (t) => {
      const bars = Math.max(0, Math.round(t / beatsPerBar));
      return `${bars} ${bars === 1 ? "bar" : "bars"}`;
    },
    tick: (t) => {
      const beats = Math.max(0, t);
      const bar = Math.floor(beats / beatsPerBar) + 1;
      const beat = Math.floor(beats % beatsPerBar) + 1;
      return beat === 1 ? `${bar}` : `${bar}.${beat}`;
    },
    tickCandidates: [
      1,
      beatsPerBar,
      beatsPerBar * 2,
      beatsPerBar * 4,
      beatsPerBar * 8,
      beatsPerBar * 16,
    ],
    step: 1,
    coarseStep: beatsPerBar,
    quantum: 1 / ticksPerBeat,
  };
}

/**
 * PAGES — a deck played in order. The number is a page INDEX, and the axis is integral: there is no
 * "half a page", so the quantum, the step and the coarse step are all 1.
 *
 * This is the honest axis for a document whose only temporal fact is HOW MANY instants it has (see
 * `packages/applets/draw/src/stage-graph.ts`, which says exactly that and refuses to claim more). A transport
 * over this axis plays real pages in real order; it does not imply keyframes, because the unit itself
 * cannot express one.
 */
export function pagesFormat(opts: { noun?: string } = {}): TimeFormat {
  const noun = opts.noun ?? "Page";
  const plural = `${noun.toLowerCase()}s`;
  return {
    unit: "pages",
    format: (t) => `${noun} ${Math.max(1, Math.round(t) + 1)}`,
    total: (t) => {
      const n = Math.max(1, Math.round(t) + 1);
      return `${n} ${n === 1 ? noun.toLowerCase() : plural}`;
    },
    tick: (t) => `${Math.round(t) + 1}`,
    tickCandidates: [1, 2, 5, 10, 25],
    step: 1,
    coarseStep: 1,
    quantum: 1,
  };
}
