// Voice leading by search. Every chord has a list of possible voicings; the realization is the path through them
// with the lowest total cost (dynamic programming, as in a Viterbi search). The costs are the part-writing rules of
// Aldwell & Schachter, "Harmony and Voice Leading", and Kostka & Payne, "Tonal Harmony": each is a named number,
// so a style or a caller can change one.

import type { Chord } from "./theory-chords";
import { type Key, mod, pcOf } from "./theory";

export interface VoiceLeadingCosts {
  /** For each semitone a voice moves. */
  motion: number;
  /** For each semitone of a leap beyond a third in an upper voice. */
  leap: number;
  /** For parallel or contrary perfect fifths, octaves and unisons between any two voices. */
  parallel: number;
  /** For outer voices moving the same way into a fifth or an octave when the top voice leaps. */
  hidden: number;
  /** For a leading tone in an outer voice that does not rise to the tonic (a quarter of it in an inner voice). */
  leadingTone: number;
  /** For a chord seventh that does not fall by step or stay. */
  seventh: number;
  /** For more than an octave between upper voices that are next to each other. */
  spacing: number;
  /** For a doubled leading tone or a doubled seventh. Other doublings cost a small share of it. */
  doubling: number;
  /** For a voice moving past where its neighbour just was. */
  overlap: number;
  /** For each semitone a voice is from the middle of its range. */
  centre: number;
}

export const DEFAULT_COSTS: VoiceLeadingCosts = { motion: 1, leap: 2, parallel: 1000, hidden: 8, leadingTone: 12, seventh: 12, spacing: 30, doubling: 50, overlap: 6, centre: 0.15 };

export type Range = readonly [number, number];

/** The cheapest path: one candidate for each step. */
function cheapestPath<C>(steps: readonly (readonly C[])[], own: (c: C, t: number) => number, between: (a: C, b: C, t: number) => number): C[] {
  let costs = steps[0]!.map((c) => own(c, 0));
  const from: number[][] = [];
  for (let t = 1; t < steps.length; t++) {
    const next: number[] = [];
    const back: number[] = [];
    steps[t]!.forEach((c, j) => {
      let best = Infinity;
      let arg = 0;
      steps[t - 1]!.forEach((p, i) => {
        const cost = costs[i]! + between(p, c, t);
        if (cost < best) {
          best = cost;
          arg = i;
        }
      });
      next.push(best + own(c, t));
      back.push(arg);
    });
    costs = next;
    from.push(back);
  }
  let index = costs.indexOf(Math.min(...costs));
  const path: C[] = [];
  for (let t = steps.length - 1; t >= 0; t--) {
    path.unshift(steps[t]![index]!);
    if (t > 0) index = from[t - 1]![index]!;
  }
  return path;
}

const PERFECT = new Set([0, 7]);

/** Pairs of voices that move from one perfect fifth, octave or unison to another of the same kind (parallel, or by
 *  contrary motion). `a` and `b` are two chords, each low to high. */
export function parallels(a: readonly number[], b: readonly number[]): { low: number; high: number; kind: "fifths" | "octaves" }[] {
  const found: { low: number; high: number; kind: "fifths" | "octaves" }[] = [];
  for (let i = 0; i < a.length; i++) {
    for (let j = i + 1; j < a.length; j++) {
      const before = mod(a[j]! - a[i]!, 12);
      if (!PERFECT.has(before) || before !== mod(b[j]! - b[i]!, 12)) continue;
      if (a[i] === b[i] || a[j] === b[j]) continue;
      found.push({ low: i, high: j, kind: before === 7 ? "fifths" : "octaves" });
    }
  }
  return found;
}

const leadingTonePc = (key: Key | undefined) => (key ? mod(pcOf(key.tonic) - 1, 12) : -1);
const seventhPc = (chord: Chord) => {
  const i = chord.degrees.indexOf(7);
  return i < 0 ? -1 : pcOf(chord.tones[i]!);
};
/** A chord acts as a dominant when it holds the key's leading tone as its third, or stands on it. */
const hasLeadingTone = (chord: Chord, key: Key | undefined) => {
  const lt = leadingTonePc(key);
  return lt >= 0 && (pcOf(chord.root) === lt || (chord.degrees.includes(3) && pcOf(chord.tones[chord.degrees.indexOf(3)]!) === lt));
};

/** The tones a voicing must hold when it has `n` voices: the bass, then third, seventh, root, extensions, fifth. */
function neededPcs(chord: Chord, n: number): number[] {
  const rank = (degree: number) => [3, 4, 2, 7, 1, 9, 13, 11, 6, 5].indexOf(degree);
  const byNeed = chord.degrees.map((d, i) => ({ pc: pcOf(chord.tones[i]!), rank: rank(d) })).sort((x, y) => x.rank - y.rank);
  const out = [pcOf(chord.bass)];
  for (const t of byNeed) if (!out.includes(t.pc) && out.length < n) out.push(t.pc);
  return out;
}

function lineCandidates(chord: Chord, key: Key | undefined, ranges: readonly Range[], costs: VoiceLeadingCosts, limit: number, fixedTop: boolean): { pitches: number[]; cost: number }[] {
  const pcs = chord.tones.map(pcOf);
  const n = ranges.length;
  const bassPc = pcOf(chord.bass);
  const options = ranges.map(([lo, hi], v) => {
    const out: number[] = [];
    // A given melody is taken as it is: its note may be a passing note, not a note of the chord.
    for (let p = lo; p <= hi; p++) if ((fixedTop && v === ranges.length - 1) || (v === 0 ? mod(p, 12) === bassPc : pcs.includes(mod(p, 12)))) out.push(p);
    return out;
  });
  const lt = hasLeadingTone(chord, key) ? leadingTonePc(key) : -1;
  const seventh = seventhPc(chord);
  const third = chord.degrees.includes(3) ? pcOf(chord.tones[chord.degrees.indexOf(3)]!) : -1;
  const fifth = chord.degrees.includes(5) ? pcOf(chord.tones[chord.degrees.indexOf(5)]!) : -1;
  const collect = (strict: boolean, under = true) => {
    const needed = strict ? neededPcs(chord, n).filter((pc) => !fixedTop || pcs.includes(pc)) : [];
    const found: { pitches: number[]; cost: number }[] = [];
    const walk = (v: number, pitches: number[]) => {
      if (v === n) {
        const present = pitches.map((p) => mod(p, 12));
        if (!needed.every((pc) => present.includes(pc))) return;
        let cost = 0;
        for (let i = 0; i < n; i++) {
          cost += costs.centre * Math.abs(pitches[i]! - (ranges[i]![0] + ranges[i]![1]) / 2);
          if (i >= 2 && pitches[i]! - pitches[i - 1]! > 12) cost += costs.spacing;
        }
        if (n > 1 && pitches[1]! - pitches[0]! > 24) cost += costs.spacing / 2;
        const count = (pc: number) => present.filter((x) => x === pc).length;
        if (lt >= 0 && count(lt) > 1) cost += costs.doubling;
        if (seventh >= 0 && count(seventh) > 1) cost += costs.doubling;
        if (third >= 0 && chord.triad === "major" && chord.inversion === 0 && count(third) > 1) cost += costs.doubling * 0.1;
        if (fifth >= 0 && chord.inversion !== 2 && count(fifth) > 1) cost += costs.doubling * 0.03;
        found.push({ pitches, cost });
        return;
      }
      for (const p of options[v]!) {
        if (v > 0 && p <= pitches[v - 1]! && (under || v < n - 1)) continue;
        walk(v + 1, [...pitches, p]);
      }
    };
    walk(0, []);
    return found;
  };
  let found = collect(true);
  if (found.length === 0) found = collect(false);
  // A melody that dips into the lower voices: they may then lie over it.
  if (found.length === 0 && fixedTop) found = collect(false, false);
  if (found.length === 0) throw new Error(`compose: the chord ${chord.symbol} has no voicing for ${n} voices in the ranges given (${ranges.map((r) => r.join("–")).join(", ")})`);
  return found.sort((a, b) => a.cost - b.cost).slice(0, limit);
}

export interface RealizeOptions {
  /** The key, for the leading tone, when a chord does not carry its own. */
  key?: Key;
  costs?: Partial<VoiceLeadingCosts>;
  /** Voicings kept for each chord, the cheapest first. Default 160. */
  limit?: number;
  /** A line that is already written over the others (the pitch it has at each chord). The search leads the lines
   *  under it and counts it in every rule; the answer holds only the lines asked for. */
  melody?: readonly (number | undefined)[];
  /** The pitch the melody has last in each chord, when it moves inside the chord. */
  leaving?: readonly (number | undefined)[];
  /** The pitches the lines had just before the first chord (and the melody's), so a section joins the one before
   *  it without parallels or a jump. */
  before?: readonly number[];
  melodyBefore?: number;
}

/** A progression as `ranges.length` lines, the bass first: the pitches of each chord, low to high. */
export function realizeLines(chords: readonly Chord[], ranges: readonly Range[], options: RealizeOptions = {}): number[][] {
  if (chords.length === 0) return [];
  const costs = { ...DEFAULT_COSTS, ...options.costs };
  const keyOf = (c: Chord) => c.key ?? options.key;
  // A chord the melody rests over takes the melody's nearest note, so every chord has the same number of lines.
  const known = options.melody?.filter((p): p is number => p !== undefined) ?? [];
  const melody = known.length > 0 ? chords.map((_, t) => options.melody![t] ?? options.melody!.slice(0, t).reverse().find((p) => p !== undefined) ?? known[0]!) : undefined;
  const n = ranges.length + (melody ? 1 : 0);
  const steps = chords.map((c, t) => lineCandidates(c, keyOf(c), melody ? [...ranges, [melody[t]!, melody[t]!]] : ranges, costs, options.limit ?? 160, melody !== undefined));
  const between = (a: { pitches: number[] }, b: { pitches: number[] }, t: number) => {
    const from = chords[t - 1]!;
    const to = chords[t]!;
    const key = keyOf(from);
    const left = melody && options.leaving?.[t - 1] !== undefined ? [...a.pitches.slice(0, n - 1), options.leaving[t - 1]!] : a.pitches;
    let cost = parallels(left, b.pitches).length * costs.parallel;
    const lt = hasLeadingTone(from, key) ? leadingTonePc(key) : -1;
    const tonicNext = key ? to.tones.some((tone) => pcOf(tone) === pcOf(key.tonic)) : false;
    const seventh = seventhPc(from);
    for (let i = 0; i < n; i++) {
      const move = b.pitches[i]! - a.pitches[i]!;
      const size = Math.abs(move);
      cost += costs.motion * size * (i === 0 ? 0.5 : 1);
      if (i > 0 && size > 4) cost += costs.leap * (size - 4);
      if (size === 6) cost += costs.leap * 2;
      const pc = mod(a.pitches[i]!, 12);
      if (pc === lt && tonicNext && move !== 1) cost += i === 0 || i === n - 1 ? costs.leadingTone : costs.leadingTone / 4;
      if (pc === seventh && !(move === 0 || move === -1 || move === -2)) cost += costs.seventh;
      if (i + 1 < n && (b.pitches[i]! > a.pitches[i + 1]! || b.pitches[i + 1]! < a.pitches[i]!)) cost += costs.overlap;
    }
    if (n > 1) {
      const low = b.pitches[0]! - a.pitches[0]!;
      const high = b.pitches[n - 1]! - a.pitches[n - 1]!;
      if (low * high > 0 && Math.abs(high) > 2 && PERFECT.has(mod(b.pitches[n - 1]! - b.pitches[0]!, 12))) cost += costs.hidden;
    }
    return cost;
  };
  // The first chord also pays for how it is reached from what the lines had before.
  const joined = options.before && options.before.length === ranges.length && (!melody || options.melodyBefore !== undefined) ? [...options.before, ...(melody ? [options.melodyBefore!] : [])] : undefined;
  const own = (c: { pitches: number[]; cost: number }, t: number) => {
    if (t > 0 || !joined) return c.cost;
    let cost = c.cost + parallels(joined, c.pitches).length * costs.parallel;
    for (let i = 0; i < ranges.length; i++) cost += costs.motion * Math.abs(c.pitches[i]! - joined[i]!) * (i === 0 ? 0.5 : 1);
    return cost;
  };
  return cheapestPath(steps, own, between).map((c) => c.pitches.slice(0, ranges.length));
}

export type CompVoicing = "close" | "open" | "drop2" | "rootless";

/** The pitch classes of a comping voicing, as semitones above the lowest, before it is placed in a register. */
function compShapes(chord: Chord, voicing: CompVoicing, voices: number): number[][] {
  const root = pcOf(chord.root);
  const tone = (degree: number) => {
    const i = chord.degrees.indexOf(degree);
    return i < 0 ? undefined : mod(pcOf(chord.tones[i]!) - root, 12);
  };
  let stack: number[];
  if (voicing === "rootless") {
    // Third and seventh with two colours over them, the root left to the bass player (Levine, "The Jazz Piano
    // Book", ch. 7: the left-hand voicings 3-5-7-9 and 7-9-3-5, with the 13 in place of the 5 on a dominant).
    const third = tone(3) ?? tone(4) ?? tone(2) ?? 4;
    const seventh = tone(7) ?? tone(6) ?? (chord.triad === "minor" ? 10 : 9);
    const ninth = tone(9) ?? (chord.triad === "diminished" ? undefined : 2);
    const dominant = third === 4 && seventh === 10;
    const colour = dominant ? (tone(13) ?? (tone(5) === 7 || tone(5) === undefined ? 9 : tone(5)!)) : (tone(5) ?? 7);
    stack = [third, colour, seventh, ...(ninth === undefined ? [] : [ninth])];
  } else {
    stack = chord.tones.map((t) => mod(pcOf(t) - root, 12));
    // More tones than voices: the fifth goes first, then the root, as arrangers thin a chord.
    for (const drop of [tone(5), 0, tone(11)]) if (stack.length > voices && drop !== undefined) stack = stack.filter((s) => s !== drop);
  }
  stack = [...new Set(stack)].slice(0, Math.max(voices, 1)).sort((a, b) => a - b);
  const shapes: number[][] = [];
  for (let r = 0; r < stack.length; r++) {
    const rotated = [...stack.slice(r), ...stack.slice(0, r).map((s) => s + 12)];
    const close = rotated.map((s) => s - rotated[0]! + mod(root + rotated[0]!, 12));
    if (voicing === "drop2" && close.length >= 3) {
      const second = close[close.length - 2]! - 12;
      shapes.push([second, ...close.filter((_, i) => i !== close.length - 2)]);
    } else if (voicing === "open" && close.length >= 3) {
      shapes.push([close[0]!, ...close.slice(2), close[1]! + 12]);
    } else shapes.push(close);
  }
  return shapes;
}

/** A progression as chords for one comping player: smooth from chord to chord, inside the range, in the declared
 *  voicing. The parallel rules do not apply to a comping hand. */
export function realizeComp(chords: readonly Chord[], range: Range, options: { voicing?: CompVoicing; voices?: number } = {}): number[][] {
  if (chords.length === 0) return [];
  const voicing = options.voicing ?? "close";
  const voices = options.voices ?? (voicing === "drop2" || voicing === "rootless" ? 4 : 3);
  const centre = (range[0] + range[1]) / 2;
  const steps = chords.map((chord) => {
    const out: number[][] = [];
    for (const shape of compShapes(chord, voicing, voices)) {
      for (let octave = -1; octave <= 9; octave++) {
        const pitches = shape.map((s) => s + 12 * octave);
        if (pitches[0]! >= range[0] && pitches[pitches.length - 1]! <= range[1]) out.push(pitches);
      }
    }
    if (out.length === 0) throw new Error(`compose: the chord ${chord.symbol} has no ${voicing} voicing between ${range[0]} and ${range[1]}`);
    return out;
  });
  const mean = (p: number[]) => p.reduce((a, b) => a + b, 0) / p.length;
  return cheapestPath(
    steps,
    (c) => 0.3 * Math.abs(mean(c) - centre),
    (a, b) => {
      let cost = 2 * Math.abs(b[b.length - 1]! - a[a.length - 1]!);
      for (let i = 0; i < Math.min(a.length, b.length); i++) cost += Math.abs(b[i]! - a[i]!);
      return cost;
    },
  );
}
