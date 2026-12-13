// Accompaniment patterns: a harmony played as a figure. A pattern is a function from the chords of a span to notes,
// registered by name, so a style or a score names it (`<accompany pattern="walking">`). Drum patterns are data (steps
// for each voice of the kit) and one function reads them.

import type { Mark } from "./notes";
import { mod, pcOf } from "./theory";
import type { Chord } from "./theory-chords";
import type { Meter } from "./theory-meter";
import { type CompVoicing, type Range, realizeComp } from "./voicing";

export interface PatternNote {
  start: number;
  dur: number;
  pitch: number;
  marks?: readonly Mark[];
  /** dB against the player's level at that place. */
  accent?: number;
  drum?: { voice: string; flam?: true; open?: true };
}

export interface PatternContext {
  /** The chords that sound in the span, in time order, in score time. */
  chords: readonly { start: number; dur: number; chord: Chord }[];
  bars: readonly { start: number; beats: number; meter: Meter }[];
  from: number;
  to: number;
  range: Range;
  rand: () => number;
  voicing?: CompVoicing;
  voices?: number;
  /** The last pitch the voice played before the span, so a line goes on from where it was. */
  after?: number;
}

type Pattern = (ctx: PatternContext) => PatternNote[];

const chordIndexAt = (ctx: PatternContext, t: number) => {
  let index = -1;
  ctx.chords.forEach((c, i) => {
    if (c.start <= t + 1e-6) index = i;
  });
  return index;
};
const comp = (ctx: PatternContext, voicing: CompVoicing, voices: number, range: Range = ctx.range) =>
  realizeComp(ctx.chords.map((c) => c.chord), range, { voicing: ctx.voicing ?? voicing, voices: ctx.voices ?? voices });
const nearest = (pc: number, to: number, [lo, hi]: Range) => {
  let p = to + mod(pc - to + 6, 12) - 6;
  while (p < lo) p += 12;
  while (p > hi) p -= 12;
  return p;
};
/** Every pulse of the span: its time, its length, its bar and its number in the bar. */
function pulses(ctx: PatternContext) {
  const out: { t: number; length: number; bar: number; index: number; count: number }[] = [];
  ctx.bars.forEach((bar, b) => {
    bar.meter.pulses.forEach((p, i) => {
      const t = bar.start + p;
      if (t >= ctx.from - 1e-6 && t < ctx.to - 1e-6) out.push({ t, length: bar.meter.pulseBeats[i]!, bar: b, index: i, count: bar.meter.pulses.length });
    });
  });
  return out;
}

const block: Pattern = (ctx) => {
  const voiced = comp(ctx, "close", 3);
  return ctx.chords.flatMap((c, i) => voiced[i]!.map((pitch) => ({ start: c.start, dur: c.dur, pitch })));
};

/** The chord broken in a fixed order, a half pulse a note (a third of one in a compound meter). */
const broken = (order: (size: number) => number[]): Pattern => (ctx) => {
  const voiced = comp(ctx, "close", 3);
  const out: PatternNote[] = [];
  for (const p of pulses(ctx)) {
    const division = ctx.bars[p.bar]!.meter.division;
    for (let k = 0; k < division; k++) {
      const t = p.t + (k * p.length) / division;
      const i = chordIndexAt(ctx, t);
      if (i < 0) continue;
      const chord = voiced[i]!;
      const steps = order(chord.length);
      const since = Math.round((t - ctx.chords[i]!.start) / (p.length / division));
      out.push({ start: t, dur: p.length / division, pitch: chord[steps[since % steps.length]!]! });
    }
  }
  return out;
};

/** Low, high, middle, high (Domenico Alberti's figure, as in Mozart's K. 545). */
const alberti = broken((size) => (size >= 3 ? [0, size - 1, 1, size - 1] : [0, size - 1]));
const arpeggio = broken((size) => [...Array.from({ length: size }, (_, i) => i), ...Array.from({ length: Math.max(0, size - 2) }, (_, i) => size - 2 - i)]);

const roots: Pattern = (ctx) => {
  const low = ctx.range[0] + 7;
  return ctx.chords.map((c) => ({ start: c.start, dur: c.dur, pitch: nearest(pcOf(c.chord.bass), low, ctx.range) }));
};

/** A walking bass: the root when a chord starts, a note that leads into the next root on the beat before it, and
 *  chord notes between (Friedland, "Building Walking Bass Lines", 1995). */
const walking: Pattern = (ctx) => {
  const beats = pulses(ctx);
  const out: PatternNote[] = [];
  let prev = nearest(pcOf(ctx.chords[0]?.chord.bass ?? { step: 0, alter: 0 }), ctx.after ?? ctx.range[0] + 8, ctx.range);
  let direction = 1;
  beats.forEach((beat, k) => {
    const i = chordIndexAt(ctx, beat.t);
    if (i < 0) return;
    const chord = ctx.chords[i]!.chord;
    const before = k > 0 ? chordIndexAt(ctx, beats[k - 1]!.t) : -1;
    const after = k + 1 < beats.length ? chordIndexAt(ctx, beats[k + 1]!.t) : -1;
    let pitch: number;
    if (before !== i) pitch = k === 0 ? prev : nearest(pcOf(chord.bass), prev, ctx.range);
    else if (after !== i && after >= 0) {
      const target = nearest(pcOf(ctx.chords[after]!.chord.bass), prev, ctx.range);
      const r = ctx.rand();
      pitch = r < 0.45 ? target - 1 : r < 0.75 ? target + 1 : r < 0.9 ? target + 2 : target - 5;
    } else {
      const tones = chord.tones.slice(0, 4).map((t) => nearest(pcOf(t), prev + direction * 3, ctx.range)).filter((p) => p !== prev);
      pitch = tones[Math.floor(ctx.rand() * tones.length)] ?? prev + direction * 2;
    }
    while (pitch < ctx.range[0]) pitch += 12;
    while (pitch > ctx.range[1]) pitch -= 12;
    if (pitch === prev && before === i) pitch += pitch + 2 <= ctx.range[1] ? 2 : -2;
    if (pitch > ctx.range[1] - 5) direction = -1;
    else if (pitch < ctx.range[0] + 5) direction = 1;
    else if (ctx.rand() < 0.25) direction = -direction;
    out.push({ start: beat.t, dur: beat.length, pitch });
    prev = pitch;
  });
  return out;
};

/** Chords on chosen places of each bar, as a jazz pianist comps: the place is the seed's choice among the common
 *  ones (the Charleston first), and a chord on the last offbeat is already the next bar's (Levine, "The Jazz Piano
 *  Book", ch. 21). */
const swingComp: Pattern = (ctx) => {
  const voiced = comp(ctx, "rootless", 4);
  const cells: [number, number][][] = [[[0, 1], [1.5, 1.5]], [[1.5, 0.5], [3.5, 1]], [[0, 0.5], [2.5, 1]], [[3.5, 1.5]], [[1, 0.5], [2.5, 1.5]]];
  const out: PatternNote[] = [];
  ctx.bars.forEach((bar) => {
    const pulse = bar.meter.pulseBeats[0]!;
    const count = bar.meter.pulses.length;
    const cell = cells[Math.floor(ctx.rand() * cells.length)]!;
    for (const [place, length] of cell) {
      if (place >= count) continue;
      const t = bar.start + place * pulse;
      if (t < ctx.from - 1e-6 || t >= ctx.to - 1e-6) continue;
      const anticipates = place > count - 1 && bar.start + bar.beats < ctx.to - 1e-6;
      const i = chordIndexAt(ctx, anticipates ? bar.start + bar.beats : t);
      if (i < 0) continue;
      const marks: Mark[] = length <= 0.5 ? ["staccato"] : [];
      for (const pitch of voiced[i]!) out.push({ start: t, dur: Math.min(length * pulse, ctx.to - t), pitch, marks, accent: place % 1 === 0 ? 0 : 1.5 });
    }
  });
  return out;
};

/** The two-bar bossa nova guitar rhythm: beats 1, 2-and, 4 of the first bar, 2 and 3-and of the second (Faria,
 *  "The Brazilian Guitar Book", 1995). */
const bossaComp: Pattern = (ctx) => {
  const voiced = comp(ctx, "close", 3);
  const out: PatternNote[] = [];
  ctx.bars.forEach((bar, b) => {
    const pulse = bar.meter.pulseBeats[0]!;
    for (const place of b % 2 === 0 ? [0, 1.5, 3] : [1, 2.5]) {
      const t = bar.start + place * pulse;
      if (place >= bar.meter.pulses.length || t < ctx.from - 1e-6 || t >= ctx.to - 1e-6) continue;
      const i = chordIndexAt(ctx, t);
      if (i >= 0) for (const pitch of voiced[i]!) out.push({ start: t, dur: 0.75 * pulse, pitch });
    }
  });
  return out;
};

/** Root and fifth, each pushed by an eighth (the surdo's part on the bass; Faria 1995). */
const bossaBass: Pattern = (ctx) => {
  const out: PatternNote[] = [];
  const low = ctx.range[0] + 7;
  ctx.bars.forEach((bar) => {
    const pulse = bar.meter.pulseBeats[0]!;
    const half = Math.floor(bar.meter.pulses.length / 2);
    const places: [number, number, "root" | "fifth" | "next"][] = [[0, 1.5, "root"], [1.5, 0.5, "root"], [half, 1.5, "fifth"], [half + 1.5, 0.5, "next"]];
    for (const [place, length, what] of places) {
      const t = bar.start + place * pulse;
      if (place >= bar.meter.pulses.length || t < ctx.from - 1e-6 || t >= ctx.to - 1e-6) continue;
      const next = bar.start + bar.beats;
      const i = chordIndexAt(ctx, what === "next" && next < ctx.to - 1e-6 ? next : t);
      if (i < 0) continue;
      const chord = ctx.chords[i]!.chord;
      const root = nearest(pcOf(chord.bass), low, ctx.range);
      const fifthTone = chord.tones[chord.degrees.indexOf(5)];
      const fifth = nearest(fifthTone ? pcOf(fifthTone) : mod(pcOf(chord.root) + 7, 12), root - 5, ctx.range);
      out.push({ start: t, dur: length * pulse, pitch: what === "fifth" ? fifth : root });
    }
  });
  return out;
};

/** The left hand of stride piano: a bass note on the strong pulses and a chord on the weak ones. */
const stride: Pattern = (ctx) => {
  const split = ctx.range[0] + Math.round((ctx.range[1] - ctx.range[0]) * 0.4);
  const voiced = comp(ctx, "close", 3, [split, ctx.range[1]]);
  const out: PatternNote[] = [];
  let turn = 0;
  let lastChord = -1;
  for (const p of pulses(ctx)) {
    const i = chordIndexAt(ctx, p.t);
    if (i < 0) continue;
    if (i !== lastChord) turn = 0;
    lastChord = i;
    const chord = ctx.chords[i]!.chord;
    if (p.index % 2 === 0) {
      const fifthTone = chord.tones[chord.degrees.indexOf(5)];
      const pc = turn % 2 === 0 || !fifthTone ? pcOf(chord.bass) : pcOf(fifthTone);
      out.push({ start: p.t, dur: p.length, pitch: nearest(pc, ctx.range[0] + 6, [ctx.range[0], split]), accent: 1 });
      turn++;
    } else for (const pitch of voiced[i]!) out.push({ start: p.t, dur: p.length * 0.6, pitch, marks: ["staccato"] });
  }
  return out;
};

export const PATTERNS: Readonly<Record<string, Pattern>> = { block, alberti, arpeggio, roots, walking, "swing-comp": swingComp, "bossa-comp": bossaComp, "bossa-bass": bossaBass, stride };

/** The General MIDI percussion numbers: what a kernel drum kit reads as the voice. */
export const DRUM_PITCH: Readonly<Record<string, number>> = { kick: 36, rim: 37, snare: 38, clap: 39, hat: 42, pedal: 44, openHat: 46, tom3: 43, tom2: 47, tom1: 50, ride: 51, crash: 49, cowbell: 56, conga: 63, shaker: 70, clave: 75 };

export interface DrumPattern {
  /** Bars one pass of the steps covers. Default 1. */
  per?: number;
  kit: Readonly<Record<string, string>>;
}

const FILL: Readonly<Record<string, string>> = { kick: "x.......x.......", snare: "....x...xxxx....", tom1: "............xx..", tom3: "..............xx" };

/** A kit's steps as notes over the bars. The last bar is the fill when one is given. */
export function drumNotes(pattern: DrumPattern, bars: readonly { start: number; beats: number; meter: Meter }[], fill?: Readonly<Record<string, string>> | boolean): PatternNote[] {
  const out: PatternNote[] = [];
  const per = pattern.per ?? 1;
  const play = (kit: Readonly<Record<string, string>>, span: readonly { start: number; beats: number; meter: Meter }[], cycle: number, rising: boolean) => {
    const start = span[0]!.start;
    const sounding = span.reduce((sum, b) => sum + b.beats, 0);
    const length = span[0]!.beats * cycle;
    const meter = span[0]!.meter;
    for (const [voice, text] of Object.entries(kit)) {
      const pitch = DRUM_PITCH[voice];
      if (pitch === undefined) throw new Error(`compose: "${voice}" is not a voice of the kit (${Object.keys(DRUM_PITCH).join(", ")})`);
      const steps = [...text.replace(/[\s|]/g, "")];
      steps.forEach((step, i) => {
        if (step === "." || step === "-") return;
        if (!"xXgfo".includes(step)) throw new Error(`compose: drums "${text}": "${step}" is not a step (x hit, X accent, g ghost, f flam, o open, . nothing)`);
        const at = (i / steps.length) * length;
        if (at >= sounding - 1e-6) return;
        const inBar = at % span[0]!.beats;
        const onPulse = meter.pulses.some((p) => Math.abs(p - inBar) < 1e-6);
        const marks: Mark[] = step === "X" ? ["accent"] : step === "g" ? ["ghost"] : [];
        // The hands: a timekeeping voice is stronger on the pulse than between; a fill grows to its end.
        const timekeeper = voice === "hat" || voice === "ride" || voice === "shaker";
        const accent = (timekeeper && !onPulse ? -4 : 0) + (rising ? -5 + 8 * (i / steps.length) : 0);
        const note: PatternNote = { start: start + at, dur: length / steps.length, pitch: step === "o" && voice === "hat" ? DRUM_PITCH.openHat! : pitch, marks, accent, drum: { voice } };
        if (step === "f") note.drum = { voice, flam: true };
        if (step === "o") note.drum = { voice, open: true };
        out.push(note);
      });
    }
  };
  const filled = fill ? bars.length - 1 : bars.length;
  for (let b = 0; b < filled; b += per) play(pattern.kit, bars.slice(b, Math.min(b + per, filled)), per, false);
  if (fill && bars.length > 0) play(fill === true ? FILL : fill, bars.slice(-1), 1, true);
  return out.sort((a, b) => a.start - b.start);
}
