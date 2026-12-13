// Counterpoint: a checker that reads voices and names each fault, and a writer that adds a voice to a given one.
// The rules are the species rules of Fux, "Gradus ad Parnassum" (1725), as Jeppesen, "Counterpoint" (1939), and
// Salzer & Schachter, "Counterpoint in Composition" (1969), state them. The writer searches (a beam over the notes
// of the new voice): the species are sets of hard rules, and free counterpoint turns the same rules into costs.

import { prng } from "./random";
import { type Key, mod, pcOf } from "./theory";

export interface LineNote {
  start: number;
  dur: number;
  pitch: number;
}

export type RuleCode =
  | "parallel-fifths"
  | "parallel-octaves"
  | "hidden-fifths"
  | "hidden-octaves"
  | "voice-crossing"
  | "voice-overlap"
  | "dissonance-unprepared"
  | "dissonance-unresolved"
  | "leap-unrecovered"
  | "range"
  | "tritone-outline"
  | "simultaneous-leaps";

export interface Finding {
  rule: RuleCode;
  /** Score time, in quarter notes. `describe` adds the bar and the beat. */
  at: number;
  voices: string[];
  detail: string;
}

export interface CheckedVoice {
  name: string;
  notes: readonly LineNote[];
  range?: readonly [number, number];
}

const EPS = 1e-6;
const CONSONANT = new Set([0, 3, 4, 7, 8, 9]);
/** A fourth is a dissonance above the lowest voice, and a consonance between upper voices. */
const dissonant = (low: number, high: number, lowIsBass: boolean) => {
  const ic = mod(high - low, 12);
  return !CONSONANT.has(ic) && !(ic === 5 && !lowIsBass);
};
const perfectKind = (low: number, high: number) => {
  const ic = mod(high - low, 12);
  return ic === 7 ? "fifths" : ic === 0 ? "octaves" : undefined;
};

const noteAt = (notes: readonly LineNote[], t: number) => notes.find((n) => n.start <= t + EPS && t < n.start + n.dur - EPS);
const mean = (notes: readonly LineNote[]) => notes.reduce((sum, n) => sum + n.pitch, 0) / Math.max(1, notes.length);

function checkLine(voice: CheckedVoice, findings: Finding[]) {
  const notes = voice.notes;
  notes.forEach((n, i) => {
    if (voice.range && (n.pitch < voice.range[0] || n.pitch > voice.range[1])) findings.push({ rule: "range", at: n.start, voices: [voice.name], detail: `pitch ${n.pitch} is outside ${voice.range[0]}–${voice.range[1]}` });
    const next = notes[i + 1];
    const after = notes[i + 2];
    if (!next) return;
    const leap = next.pitch - n.pitch;
    if (Math.abs(leap) === 6) findings.push({ rule: "tritone-outline", at: next.start, voices: [voice.name], detail: `a leap of a tritone` });
    if (Math.abs(leap) > 5 && after) {
      const back = after.pitch - next.pitch;
      if (back === 0 || Math.sign(back) === Math.sign(leap)) findings.push({ rule: "leap-unrecovered", at: next.start, voices: [voice.name], detail: `a leap of ${Math.abs(leap)} semitones is not followed by a move the other way` });
    }
  });
  // The notes where the line turns: a tritone between two neighbours of them is heard as an outline.
  const turns: LineNote[] = [];
  notes.forEach((n, i) => {
    const before = notes[i - 1];
    const next = notes[i + 1];
    if (!before || !next || Math.sign(n.pitch - before.pitch) * Math.sign(next.pitch - n.pitch) < 0) turns.push(n);
  });
  for (let i = 1; i < turns.length; i++) {
    const a = turns[i - 1]!;
    const b = turns[i]!;
    const between = notes.indexOf(b) - notes.indexOf(a);
    if (Math.abs(b.pitch - a.pitch) === 6 && between > 1 && between <= 4) findings.push({ rule: "tritone-outline", at: b.start, voices: [voice.name], detail: `the line outlines a tritone from ${a.pitch} to ${b.pitch}` });
  }
}

function checkPair(lowVoice: CheckedVoice, highVoice: CheckedVoice, lowIsBass: boolean, outer: boolean, strong: (beat: number) => boolean, findings: Finding[]) {
  const names = [highVoice.name, lowVoice.name];
  const times = [...new Set([...lowVoice.notes, ...highVoice.notes].map((n) => Math.round(n.start * 960) / 960))].sort((a, b) => a - b);
  type Slice = { t: number; low: LineNote; high: LineNote; lowNew: boolean; highNew: boolean };
  const slices: Slice[] = [];
  for (const t of times) {
    const low = noteAt(lowVoice.notes, t);
    const high = noteAt(highVoice.notes, t);
    if (low && high) slices.push({ t, low, high, lowNew: Math.abs(low.start - t) < EPS, highNew: Math.abs(high.start - t) < EPS });
  }
  const neighbours = (voice: CheckedVoice, note: LineNote) => {
    const i = voice.notes.indexOf(note);
    return { before: voice.notes[i - 1], after: voice.notes[i + 1] };
  };
  slices.forEach((s, i) => {
    const prev = slices[i - 1];
    if (s.high.pitch < s.low.pitch) findings.push({ rule: "voice-crossing", at: s.t, voices: names, detail: `${highVoice.name} is under ${lowVoice.name}` });
    if (prev && prev.low !== s.low && prev.high !== s.high) {
      const lowMove = s.low.pitch - prev.low.pitch;
      const highMove = s.high.pitch - prev.high.pitch;
      const kind = perfectKind(s.low.pitch, s.high.pitch);
      if (kind && lowMove !== 0 && highMove !== 0) {
        if (perfectKind(prev.low.pitch, prev.high.pitch) === kind) findings.push({ rule: `parallel-${kind}`, at: s.t, voices: names, detail: `two ${kind} in a row` });
        else if (outer && lowMove * highMove > 0 && Math.abs(highMove) > 2) findings.push({ rule: `hidden-${kind}`, at: s.t, voices: names, detail: `both voices move the same way into ${kind === "fifths" ? "a fifth" : "an octave"} and the upper one leaps` });
      }
      if (lowMove * highMove > 0 && Math.abs(lowMove) > 4 && Math.abs(highMove) > 4) findings.push({ rule: "simultaneous-leaps", at: s.t, voices: names, detail: `both voices leap the same way` });
    }
    if (prev && (s.low.pitch > prev.high.pitch || s.high.pitch < prev.low.pitch) && s.high.pitch >= s.low.pitch) {
      findings.push({ rule: "voice-overlap", at: s.t, voices: names, detail: `a voice moves past the note the other one just had` });
    }
    if (!dissonant(s.low.pitch, s.high.pitch, lowIsBass)) return;
    const wasDissonant = prev ? dissonant(prev.low.pitch, prev.high.pitch, lowIsBass) : false;
    const on = strong(s.t);
    if (s.lowNew && s.highNew) {
      if (on || !prev) {
        findings.push({ rule: "dissonance-unprepared", at: s.t, voices: names, detail: `both voices strike a dissonance on a strong beat` });
        return;
      }
    }
    const stepwise = (voice: CheckedVoice, note: LineNote) => {
      const { before, after } = neighbours(voice, note);
      return { in: !before || Math.abs(note.pitch - before.pitch) <= 2, out: !after || Math.abs(after.pitch - note.pitch) <= 2 };
    };
    if (on && s.lowNew !== s.highNew) {
      // A suspension: the held voice was consonant, and now falls by step.
      const heldVoice = s.lowNew ? highVoice : lowVoice;
      const held = s.lowNew ? s.high : s.low;
      const { after } = neighbours(heldVoice, held);
      if (wasDissonant) findings.push({ rule: "dissonance-unprepared", at: s.t, voices: names, detail: `a strong-beat dissonance is held from another dissonance` });
      else if (after && !(after.pitch - held.pitch === -1 || after.pitch - held.pitch === -2)) findings.push({ rule: "dissonance-unresolved", at: s.t, voices: names, detail: `the suspended note does not fall by step` });
      return;
    }
    // A weak-beat dissonance is a passing or a neighbour note: reached by step and left by step.
    const movers = [s.lowNew ? stepwise(lowVoice, s.low) : undefined, s.highNew ? stepwise(highVoice, s.high) : undefined].filter((m) => m !== undefined);
    if (movers.some((m) => m.in && m.out)) return;
    if (movers.some((m) => !m.in)) findings.push({ rule: "dissonance-unprepared", at: s.t, voices: names, detail: `a dissonance is reached by leap` });
    else findings.push({ rule: "dissonance-unresolved", at: s.t, voices: names, detail: `a dissonance is left by leap` });
  });
}

/** Every fault of the voices, by rule. `strong` says which score times are strong beats. */
export function checkCounterpoint(voices: readonly CheckedVoice[], strong: (beat: number) => boolean): Finding[] {
  const findings: Finding[] = [];
  const sounding = voices.filter((v) => v.notes.length > 0);
  const byHeight = [...sounding].sort((a, b) => mean(a.notes) - mean(b.notes));
  for (const v of sounding) checkLine(v, findings);
  for (let i = 0; i < byHeight.length; i++) {
    for (let j = i + 1; j < byHeight.length; j++) checkPair(byHeight[i]!, byHeight[j]!, i === 0, i === 0 && j === byHeight.length - 1, strong, findings);
  }
  return findings.sort((a, b) => a.at - b.at);
}

export interface WriteOptions {
  key: Key;
  species: 1 | 2 | 3 | 4 | 5 | "free";
  /** Above the given voice (the default) or below it. */
  above?: boolean;
  range: readonly [number, number];
  seed?: number;
  /** Strong beats, for free counterpoint. Default: each note of the given voice starts one. */
  strong?: (beat: number) => boolean;
  /** Paths kept at each note. Default 400. */
  beam?: number;
  /** The pitch the voice had just before, so the new line starts near it. */
  after?: number;
  /** The pitch the given voice had just before, so the first notes are checked for parallels too. */
  givenBefore?: number;
  /** The pitch the voice has next, after the new line, so the line ends near it. */
  then?: number;
}

interface Slot {
  start: number;
  dur: number;
  /** Starts with a note of the given voice (a strong place in the species). */
  strong: boolean;
  /** Fourth species: this slot would be the same pitch as the one before it, tied over. */
  tied: boolean;
  /** The first and the last slot have their own rules. */
  first: boolean;
  last: boolean;
}

function slotsFor(cantus: readonly LineNote[], species: WriteOptions["species"], rand: () => number, strong?: (beat: number) => boolean): Slot[] {
  const slots: Slot[] = [];
  if (species === "free") {
    // Complementary rhythm: the new voice moves where the given one holds, and holds where it runs.
    const end = cantus[cantus.length - 1]!.start + cantus[cantus.length - 1]!.dur;
    let at = cantus[0]!.start;
    while (at < end - EPS) {
      const c = noteAt(cantus, at)!;
      const final = c === cantus[cantus.length - 1];
      if (final || c.dur < 1 - EPS) {
        // Under a run the new voice may hold (a slot that repeats the pitch before it is one held note) or move.
        const dur = c.start + c.dur - at;
        slots.push({ start: at, dur, strong: strong ? strong(at) : true, tied: slots.length > 0 && !final, first: false, last: false });
        at += dur;
      } else {
        const parts = rand() < 0.5 ? 2 : 4;
        for (let i = 0; i < parts; i++) slots.push({ start: at + (i * c.dur) / parts, dur: c.dur / parts, strong: strong ? strong(at + (i * c.dur) / parts) : i === 0, tied: false, first: false, last: false });
        at += c.dur;
      }
    }
    slots[0]!.first = true;
    slots[slots.length - 1]!.last = true;
    return slots;
  }
  cantus.forEach((c, k) => {
    const last = k === cantus.length - 1;
    let cells: number[];
    let tied = false;
    if (last || species === 1) cells = [1];
    else if (species === 2) cells = [0.5, 0.5];
    else if (species === 3) cells = [0.25, 0.25, 0.25, 0.25];
    else if (species === 4) {
      cells = [0.5, 0.5];
      tied = k > 0;
    } else {
      // Fifth species mixes the others; the choice of each bar's rhythm is the seed's.
      const options = [[0.5, 0.5], [0.25, 0.25, 0.5], [0.5, 0.25, 0.25], [0.25, 0.25, 0.25, 0.25], [0.5, 0.5]];
      const pick = Math.floor(rand() * options.length);
      cells = options[pick]!;
      tied = pick === 4 && k > 0;
    }
    let at = c.start;
    cells.forEach((share, i) => {
      slots.push({ start: at, dur: c.dur * share, strong: i === 0, tied: tied && i === 0, first: false, last: false });
      at += c.dur * share;
    });
  });
  slots[0]!.first = true;
  slots[slots.length - 1]!.last = true;
  return slots;
}

interface Path {
  pitches: number[];
  cost: number;
}

/** A voice against `cantus` (one note after another, no gaps). The result starts and ends with it. */
export function writeCounterpoint(cantus: readonly LineNote[], options: WriteOptions): LineNote[] {
  if (cantus.length < 2) throw new Error(`compose: counterpoint needs a voice of at least two notes to write against`);
  const above = options.above ?? true;
  const free = options.species === "free";
  const rand = prng(options.seed ?? 0);
  const slots = slotsFor(cantus, options.species, rand, options.strong);
  const tonic = pcOf(options.key.tonic);
  const scale = new Set(options.key.semis.map((s) => mod(tonic + s, 12)));
  // The raised seventh is a note of a minor key's cadence.
  const leading = mod(tonic - 1, 12);
  const pool: number[] = [];
  for (let p = options.range[0]; p <= options.range[1]; p++) if (scale.has(mod(p, 12)) || mod(p, 12) === leading) pool.push(p);
  const centre = (options.range[0] + options.range[1]) / 2;
  const HARD = free ? 40 : Infinity;
  const finalPc = mod(cantus[cantus.length - 1]!.pitch, 12);

  const stepCost = (path: Path, slot: Slot, index: number, pitch: number): number => {
    const c = noteAt(cantus, slot.start)!;
    const low = above ? c.pitch : pitch;
    const high = above ? pitch : c.pitch;
    let cost = 0.08 * Math.abs(pitch - centre) + rand() * 1.5;
    const ic = mod(high - low, 12);
    const harsh = dissonant(low, high, true);
    const raised = mod(pitch, 12) === leading && !scale.has(leading);
    const prev = path.pitches[index - 1];
    const before = path.pitches[index - 2];
    if (high < low) return Infinity;
    if (high === low && !slot.first && !slot.last) cost += HARD;
    // A species exercise begins on a perfect consonance and closes by step on the final. Free counterpoint is a
    // stretch of a piece: it begins and ends on any consonance, near where the voice was.
    if (!free && slot.first && !(ic === 0 || (above && ic === 7))) return Infinity;
    if (!free && slot.last && (mod(pitch, 12) !== finalPc || (prev !== undefined && Math.abs(pitch - prev) > 2))) return Infinity;
    if (free && (slot.first || slot.last) && harsh) return Infinity;
    if (slot.last && options.then !== undefined) cost += Math.abs(pitch - options.then) * 0.8 + (Math.abs(pitch - options.then) > 5 ? 8 : 0);
    if (raised && !(index === slots.length - 2)) cost += HARD;
    if (prev === undefined) {
      if (harsh) return Infinity;
      if (options.after === undefined) return cost;
      const joins = options.givenBefore !== undefined && options.givenBefore !== c.pitch && options.after !== pitch;
      const kind = perfectKind(low, high);
      const was = joins ? perfectKind(above ? options.givenBefore! : options.after, above ? options.after : options.givenBefore!) : undefined;
      if (joins && kind && kind === was) return Infinity;
      return cost + Math.abs(pitch - options.after) * 0.8;
    }

    const move = pitch - prev;
    const size = Math.abs(move);
    const prevSlot = slots[index - 1]!;
    const prevCantus = noteAt(cantus, prevSlot.start)!;
    const prevLow = above ? prevCantus.pitch : prev;
    const prevHigh = above ? prev : prevCantus.pitch;
    const prevHarsh = dissonant(prevLow, prevHigh, true);
    const suspended = slot.tied && move === 0;

    // The line itself.
    if (size > 12 || size === 6 || size === 10 || size === 11) cost += HARD;
    if (size === 0 && !suspended) cost += options.species === 1 ? 4 : HARD;
    if (size === 0 && before === prev && !suspended) cost += HARD;
    if (free && slot.tied && !suspended) cost += slot.strong ? 0 : 2;
    const cantusIndex = cantus.indexOf(c);
    const cantusPasses = cantusIndex > 0 && Math.abs(c.pitch - cantus[cantusIndex - 1]!.pitch) <= 2 && (!cantus[cantusIndex + 1] || Math.abs(cantus[cantusIndex + 1]!.pitch - c.pitch) <= 2);
    cost += size <= 2 ? 0 : size <= 4 ? 1.5 : 3 + 0.5 * size;
    // The note where the line turns, with the turn before it, must not outline a tritone.
    const outlines = (end: number, endPitch: number) => {
      let j = end - 1;
      const direction = Math.sign(endPitch - path.pitches[j]!);
      if (direction === 0) return false;
      while (j > 0 && Math.sign(path.pitches[j]! - path.pitches[j - 1]!) === direction) j--;
      return Math.abs(endPitch - path.pitches[j]!) === 6 && end - j > 1 && end - j <= 4;
    };
    if (slot.last && outlines(index, pitch)) cost += HARD;
    if (before !== undefined) {
      const lastMove = prev - before;
      if (move * lastMove < 0 && outlines(index - 1, prev)) cost += HARD;
      if (Math.abs(lastMove) > 5 && (move === 0 || Math.sign(move) === Math.sign(lastMove))) cost += HARD;
      if (Math.abs(lastMove) > 5 && size > 4) cost += 3;
      if (Math.abs(lastMove) > 2 && size > 2 && Math.sign(move) === Math.sign(lastMove)) cost += 4;
      // A dissonance must go on by step: a passing note the same way, a neighbour back (third species), a
      // suspension down.
      if (prevHarsh) {
        const wasHeld = prevSlot.tied && before === prev;
        // Held over a strong beat it was a suspension and falls by step; held over a weak one the given voice
        // was passing under it, and it is free.
        if (wasHeld && prevSlot.strong && !(move === -1 || move === -2)) cost += HARD;
        if (!wasHeld && !(size >= 1 && size <= 2 && (Math.sign(move) === Math.sign(lastMove) || options.species === 3 || options.species === 5 || free))) cost += HARD;
      }
    } else if (prevHarsh) cost += HARD;

    // Against the given voice.
    if (harsh) {
      if (prevHarsh) cost += HARD;
      else if (suspended && slot.strong) cost += 0;
      else if (suspended) cost += cantusPasses ? 0.5 : HARD;
      else if (slot.strong) cost += HARD;
      else if (size < 1 || size > 2) cost += HARD;
      else cost += 1;
    } else {
      if (slot.tied && !suspended) cost += 6;
      if (ic === 0 || ic === 7) cost += slot.strong ? 2 : 1;
    }
    if (free) {
      // A held note meets every note the given voice plays under it.
      for (const other of cantus) {
        if (other.start <= slot.start + EPS || other.start >= slot.start + slot.dur - EPS) continue;
        if (!dissonant(above ? other.pitch : pitch, above ? pitch : other.pitch, true)) continue;
        // Under a held note the given voice may pass through a dissonance by step, on a weak place.
        const i = cantus.indexOf(other);
        const passes = Math.abs(other.pitch - cantus[i - 1]!.pitch) <= 2 && (!cantus[i + 1] || Math.abs(cantus[i + 1]!.pitch - other.pitch) <= 2);
        cost += options.strong?.(other.start) ? 14 : passes ? 0.5 : HARD;
        if (above ? pitch < other.pitch : pitch > other.pitch) cost += HARD;
      }
    }
    const cantusMove = c.pitch - prevCantus.pitch;
    if (cantusMove !== 0 && move !== 0) {
      const kind = perfectKind(low, high);
      if (kind && perfectKind(prevLow, prevHigh) === kind) return Infinity;
      if (kind && cantusMove * move > 0 && Math.abs(above ? move : cantusMove) > 2) cost += free ? 8 : HARD;
      if (cantusMove * move > 0 && Math.abs(cantusMove) > 4 && size > 4) cost += HARD;
      if (cantusMove * move < 0) cost -= 0.8;
      if (above ? pitch < prevCantus.pitch : pitch > prevCantus.pitch) cost += HARD;
    }
    // Fifths or octaves on two strong beats in a row are heard through the notes between them.
    if (slot.strong && !slot.first) {
      let j = index - 1;
      while (j > 0 && !slots[j]!.strong) j--;
      const strongCantus = noteAt(cantus, slots[j]!.start)!;
      const strongPitch = path.pitches[j]!;
      const kind = perfectKind(low, high);
      if (j < index - 1 && kind && kind === perfectKind(above ? strongCantus.pitch : strongPitch, above ? strongPitch : strongCantus.pitch) && strongPitch !== pitch) cost += free ? 6 : HARD;
    }
    return cost;
  };

  const run = (width: number): Path | undefined => {
    let beam: Path[] = [{ pitches: [], cost: 0 }];
    slots.forEach((slot, index) => {
      const next: Path[] = [];
      for (const path of beam) {
        for (const pitch of pool) {
          const cost = stepCost(path, slot, index, pitch);
          if (cost !== Infinity) next.push({ pitches: [...path.pitches, pitch], cost: path.cost + cost });
        }
      }
      next.sort((a, b) => a.cost - b.cost);
      beam = next.slice(0, width);
    });
    return beam[0];
  };
  const best = run(options.beam ?? 400);
  if (!best) throw new Error(`compose: no ${free ? "free" : `species ${options.species}`} counterpoint ${above ? "above" : "below"} this voice fits the range ${options.range[0]}–${options.range[1]}; widen the range or change the voice`);

  const out: LineNote[] = [];
  slots.forEach((slot, i) => {
    const pitch = best.pitches[i]!;
    const last = out[out.length - 1];
    if (slot.tied && last && last.pitch === pitch) last.dur += slot.dur;
    else out.push({ start: slot.start, dur: slot.dur, pitch });
  });
  return out;
}
