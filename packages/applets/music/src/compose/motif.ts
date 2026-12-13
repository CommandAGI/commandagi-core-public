// The development of a motif: each transformation takes notes and gives notes, so a chain of them written in the
// score is the development the listener hears. All of them work in scale degrees, so a transformed motif stays in
// the key; a motif of fixed pitches takes the chromatic ones only.

import type { MNote } from "./notes";
import type { Transform } from "./score";
import { type Key, degreeToMidi, mod } from "./theory";

/** What `fit` needs from the place the motif is used at. */
export interface FitContext {
  /** The score time of the motif's first note, in quarter notes. */
  at: number;
  keyAt(beat: number): Key;
  /** The pitch classes of the chord sounding at a time. None: no harmony there. */
  chordAt(beat: number): readonly number[] | undefined;
  /** True on a strong place of the bar (a pulse). */
  strongAt(beat: number): boolean;
  octave: number;
}

const sounding = (n: MNote) => !n.rest;
const needDegrees = (notes: readonly MNote[], op: string) => {
  if (notes.some((n) => n.pitch !== undefined)) throw new Error(`compose: "${op}" works in scale degrees; write the motif in degrees (1 to 7), not in pitch names`);
};

function transpose(notes: readonly MNote[], steps: number, semitones: number): MNote[] {
  if (steps) needDegrees(notes, "transpose by steps");
  return notes.map((n) => {
    if (n.rest) return n;
    if (n.pitch !== undefined) return { ...n, pitch: n.pitch + semitones };
    const alter = (n.alter ?? 0) + semitones;
    const out: MNote = { ...n, degree: n.degree! + steps };
    if (alter) out.alter = alter;
    else delete out.alter;
    return out;
  });
}

function invert(notes: readonly MNote[], around: number | undefined): MNote[] {
  const first = notes.find(sounding);
  if (!first) return [...notes];
  if (first.pitch !== undefined) return notes.map((n) => (n.rest ? n : { ...n, pitch: 2 * first.pitch! - n.pitch! }));
  needDegrees(notes, "invert");
  const pivot = around === undefined ? first.degree! : around - 1;
  return notes.map((n) => {
    if (n.rest) return n;
    const out: MNote = { ...n, degree: 2 * pivot - n.degree! };
    if (n.alter) out.alter = -n.alter;
    return out;
  });
}

function retrograde(notes: readonly MNote[]): MNote[] {
  return notes
    .map((n, i) => {
      const out: MNote = { ...n };
      delete out.tie;
      delete out.slur;
      // A tie and a slur join a note to its neighbour: backward, the neighbour comes first.
      if (notes[i - 1]?.tie) out.tie = true;
      if (n.slur) out.slur = n.slur === "start" ? "end" : "start";
      return out;
    })
    .reverse();
}

function displace(notes: readonly MNote[], beats: number): MNote[] {
  if (beats < 0) throw new Error(`compose: displace: ${beats} is before the motif's start; give the beats it starts later`);
  if (beats === 0) return [...notes];
  const out: MNote[] = [{ dur: beats, rest: true }];
  let room = notes.reduce((sum, n) => sum + n.dur, 0) - beats;
  for (const n of notes) {
    if (room <= 1e-9) break;
    out.push(n.dur <= room ? n : { ...n, dur: room });
    room -= n.dur;
  }
  return out;
}

function sequence(notes: readonly MNote[], times: number, step: number): MNote[] {
  const out: MNote[] = [];
  for (let k = 0; k < times; k++) out.push(...transpose(notes, k * step, 0));
  return out;
}

function expand(notes: readonly MNote[], factor: number): MNote[] {
  const first = notes.find(sounding);
  if (!first) return [...notes];
  if (first.pitch !== undefined) return notes.map((n) => (n.rest ? n : { ...n, pitch: first.pitch! + Math.round((n.pitch! - first.pitch!) * factor) }));
  needDegrees(notes, "expand");
  return notes.map((n) => (n.rest ? n : { ...n, degree: first.degree! + Math.round((n.degree! - first.degree!) * factor) }));
}

type Figure = Extract<Transform, { op: "ornament" }>["figure"];

/** One note as its figure: `[steps from the note, share of its length]` for each note played. */
function figureOf(figure: Figure, note: MNote, next: MNote | undefined, lower: boolean): [number, number][] | undefined {
  const side = lower ? -1 : 1;
  switch (figure) {
    case "neighbour":
      return [[0, 0.5], [side, 0.25], [0, 0.25]];
    case "mordent":
      return [[0, 0.25], [-side, 0.25], [0, 0.5]];
    case "turn":
      return [[1, 0.25], [0, 0.25], [-1, 0.25], [0, 0.25]];
    case "trill": {
      const count = Math.max(4, 2 * Math.round(note.dur / 0.5));
      return Array.from({ length: count }, (_, i) => [i % 2 === 0 ? 0 : side, 1 / count] as [number, number]);
    }
    case "passing": {
      if (!next || next.rest || next.degree === undefined) return undefined;
      const gap = next.degree - note.degree!;
      const between = Math.abs(gap) - 1;
      if (between < 1) return undefined;
      const out: [number, number][] = [[0, 0.5]];
      for (let i = 1; i <= between; i++) out.push([Math.sign(gap) * i, 0.5 / between]);
      return out;
    }
  }
}

function ornament(notes: readonly MNote[], t: Extract<Transform, { op: "ornament" }>): MNote[] {
  needDegrees(notes, "ornament");
  const wanted = t.at === undefined ? undefined : new Set(typeof t.at === "number" ? [t.at] : t.at);
  const out: MNote[] = [];
  notes.forEach((n, i) => {
    const figure = n.rest || (wanted && !wanted.has(i)) ? undefined : figureOf(t.figure, n, notes[i + 1], t.lower ?? false);
    if (!figure) {
      out.push(n);
      return;
    }
    figure.forEach(([steps, share], k) => {
      const part: MNote = { dur: n.dur * share, degree: n.degree! + steps };
      if (steps === 0 && n.alter) part.alter = n.alter;
      if (k === 0 && n.marks) part.marks = n.marks.filter((m) => m !== "fermata" && m !== "trill");
      if (k === 0 && n.slur === "start") part.slur = "start";
      if (k === figure.length - 1 && n.slur === "end") part.slur = "end";
      if (k === figure.length - 1 && n.tie) part.tie = true;
      out.push(part);
    });
  });
  return out;
}

function fit(notes: readonly MNote[], ctx: FitContext): MNote[] {
  const out: MNote[] = [];
  let at = ctx.at;
  notes.forEach((n, i) => {
    const start = at;
    at += n.dur;
    const chord = ctx.chordAt(start);
    if (n.rest || !chord || !ctx.strongAt(start)) {
      out.push(n);
      return;
    }
    const key = ctx.keyAt(start);
    if (n.pitch !== undefined) {
      const moved = [0, -1, 1, -2, 2].map((d) => n.pitch! + d).find((p) => chord.includes(mod(p, 12)));
      out.push(moved === undefined ? n : { ...n, pitch: moved });
      return;
    }
    const pcOfDegree = (degree: number, alter = 0) => mod(degreeToMidi(key, degree, ctx.octave, alter), 12);
    if (chord.includes(pcOfDegree(n.degree!, n.alter))) {
      out.push(n);
      return;
    }
    // The contour is kept when the note stays on the same side of the note before it (as already fitted).
    const before = [...out].reverse().find((x) => !x.rest && x.degree !== undefined);
    const original = [...notes.slice(0, i)].reverse().find((x) => !x.rest && x.degree !== undefined);
    const direction = before && original ? Math.sign(n.degree! - original.degree!) : 0;
    const candidates = [-1, 1, -2, 2]
      .map((d) => n.degree! + d)
      .filter((d) => chord.includes(pcOfDegree(d)))
      .sort((a, b) => {
        const keeps = (d: number) => (before && direction !== 0 && Math.sign(d - before.degree!) !== direction ? 1 : 0);
        return keeps(a) - keeps(b) || Math.abs(a - n.degree!) - Math.abs(b - n.degree!);
      });
    if (candidates.length === 0) {
      out.push(n);
      return;
    }
    const moved: MNote = { ...n, degree: candidates[0]! };
    delete moved.alter;
    out.push(moved);
  });
  return out;
}

export function applyTransform(notes: readonly MNote[], t: Transform, ctx?: FitContext): MNote[] {
  switch (t.op) {
    case "transpose":
      return transpose(notes, t.steps ?? 0, t.semitones ?? 0);
    case "invert":
      return invert(notes, t.around);
    case "retrograde":
      return retrograde(notes);
    case "augment":
      return notes.map((n) => ({ ...n, dur: n.dur * (t.factor ?? 2) }));
    case "diminish":
      return notes.map((n) => ({ ...n, dur: n.dur / (t.factor ?? 2) }));
    case "displace":
      return displace(notes, t.beats);
    case "fragment":
      return notes.slice(t.from ?? 0, (t.from ?? 0) + t.count);
    case "sequence":
      needDegrees(notes, "sequence");
      return sequence(notes, t.times, t.step);
    case "ornament":
      return ornament(notes, t);
    case "expand":
      return expand(notes, t.factor);
    case "fit":
      if (!ctx) throw new Error(`compose: "fit" needs the harmony of the place the motif is used at`);
      return fit(notes, ctx);
  }
}

export function applyChain(notes: readonly MNote[], chain: readonly Transform[] | undefined, ctx?: FitContext): MNote[] {
  let out = [...notes];
  for (const t of chain ?? []) out = applyTransform(out, t, ctx);
  return out;
}

/** A transformation as a few words, for `describe`. */
export function transformText(t: Transform): string {
  const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
  switch (t.op) {
    case "transpose":
      return t.semitones ? `transpose ${signed(t.semitones)} semitones` : `transpose ${signed(t.steps ?? 0)}`;
    case "invert":
      return t.around === undefined ? "invert" : `invert around ${t.around}`;
    case "augment":
    case "diminish":
      return `${t.op} ×${t.factor ?? 2}`;
    case "displace":
      return `displace ${t.beats}`;
    case "fragment":
      return `fragment ${t.from ?? 0}+${t.count}`;
    case "sequence":
      return `sequence ×${t.times} by ${signed(t.step)}`;
    case "ornament":
      return `ornament ${t.figure}`;
    case "expand":
      return `expand ×${t.factor}`;
    default:
      return t.op;
  }
}
