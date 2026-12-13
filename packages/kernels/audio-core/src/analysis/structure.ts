// Form: where the sections of a piece begin, and which of them are the same music.
import type { Pcm } from "../performance";
import { durationOf, round, sizeFor, spectrogram } from "./common";
import { beats as findBeats, type Beats } from "./beats";
import { chroma, melBands, type Chroma } from "./spectra";

export interface Section {
  /** "A", "B", … in order of first appearance. "A′" is A's harmony in another sound or length. */
  label: string;
  from: number;
  to: number;
  /** The bar the section starts in (from 1) and how many bars start in it. */
  fromBar: number;
  bars: number;
}

export interface Structure {
  sections: Section[];
  /** Seconds between the units the form was read in (a beat, or half a second when there are no beats). */
  unit: number;
}

export interface StructureOptions {
  beats?: Beats;
  chroma?: Chroma;
  /** Beats (units) on each side of a boundary that the novelty kernel reads. Default 16. */
  kernel?: number;
  /** The shortest section, in beats (units). Default 8. */
  minUnits?: number;
}

const cosine = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let dot = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!; x += a[i]! * a[i]!; y += b[i]! * b[i]!;
  }
  return x > 0 && y > 0 ? dot / Math.sqrt(x * y) : 0;
};

// Two sounds' likeness from their standardized cepstra: 1 for the same sound, near 0 when every coefficient
// is two spreads apart. (A cosine would call two nearly equal sounds opposite as easily as alike.)
const alike = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += (a[i]! - b[i]!) ** 2;
  return Math.exp(-d / (2 * a.length));
};

/** The form. Method: Foote (2000): a self-similarity matrix of beat-synchronous features (chroma for the
 *  harmony, a cepstrum of mel bands for the sound), a checkerboard kernel slid along its diagonal for the
 *  novelty, and boundaries at the novelty's peaks. Sections with the same mean chroma get one letter (Cooper &
 *  Foote, 2003); a section that shares the letter and differs in sound or length gets a prime. */
export function structure(pcm: Pcm, options: StructureOptions = {}): Structure {
  const duration = durationOf(pcm);
  const grid = options.beats ?? findBeats(pcm);
  let edges: number[];
  if (grid.beats.length >= 16) {
    const period = 60 / grid.tempo.bpm;
    edges = [...grid.beats];
    while (edges[0]! - period > -period / 2 && edges[0]! > period / 2) edges.unshift(Math.max(0, edges[0]! - period));
    while (edges.at(-1)! + period < duration) edges.push(edges.at(-1)! + period);
    edges.push(duration);
  } else {
    edges = [];
    for (let t = 0; t < duration; t += 0.5) edges.push(t);
    edges.push(duration);
  }
  let n = edges.length - 1;
  const unit = round((edges[n]! - edges[0]!) / Math.max(1, n), 4);
  if (n < 4) return { sections: [{ label: "A", from: 0, to: round(duration, 3), fromBar: 1, bars: 0 }], unit };
  const c = options.chroma ?? chroma(pcm);
  const cFps = c.sampleRate / c.hop;
  const size = sizeFor(pcm.sampleRate, 0.046);
  const s = spectrogram(pcm, size, size >> 2);
  const sFps = pcm.sampleRate / s.hop;
  const mel = melBands(s, 24, 40, 12000);
  const COEFS = 10;
  const harmony: Float64Array[] = [], sound: Float64Array[] = [];
  for (let u = 0; u < n; u++) {
    const h = new Float64Array(12);
    for (let f = Math.max(0, Math.ceil(edges[u]! * cFps)); f < Math.min(c.frames.length, Math.ceil(edges[u + 1]! * cFps)); f++) for (let k = 0; k < 12; k++) h[k] = h[k]! + c.frames[f]![k]! * c.energy[f]!;
    harmony.push(h);
    const bands = new Float64Array(24);
    let count = 0;
    for (let f = Math.max(0, Math.ceil(edges[u]! * sFps)); f < Math.min(s.mag.length, Math.ceil(edges[u + 1]! * sFps)); f++, count++) {
      const p = mel.apply(s.mag[f]!);
      for (let b = 0; b < 24; b++) bands[b] = bands[b]! + p[b]!;
    }
    // The cepstrum of the log band powers: coefficient 0 is the level, the next ones the spectrum's shape.
    const cep = new Float64Array(COEFS);
    for (let q = 0; q < COEFS; q++) for (let b = 0; b < 24; b++) cep[q] = cep[q]! + Math.log10(bands[b]! / Math.max(1, count) + 1e-10) * Math.cos((Math.PI * q * (b + 0.5)) / 24);
    sound.push(cep);
  }
  // Silence before and after the music is no section: the units there are left out, and the first and last
  // sections reach to the ends.
  const loud = harmony.map((h) => h.reduce((a, x) => a + x, 0));
  const quiet = 0.05 * [...loud].sort((a, b) => a - b)[n >> 1]!;
  let first = 0, last = n - 1;
  while (first < last && loud[first]! <= quiet) first++;
  while (last > first && loud[last]! <= quiet) last--;
  if (last - first + 1 >= 4 && (first > 0 || last < n - 1)) {
    harmony.splice(last + 1);
    harmony.splice(0, first);
    sound.splice(last + 1);
    sound.splice(0, first);
    edges = edges.slice(first, last + 2);
    n = edges.length - 1;
  }
  // Each sound coefficient in units of its spread over the piece, so no one coefficient decides. The spread
  // has a floor (about 1 dB of spectral shape): in a piece of one sound, the small changes are not blown up.
  for (let q = 0; q < COEFS; q++) {
    let m = 0, v = 0;
    for (const x of sound) m += x[q]! / n;
    for (const x of sound) v += (x[q]! - m) ** 2 / n;
    const sd = Math.max(1, Math.sqrt(v));
    for (const x of sound) x[q] = (x[q]! - m) / sd;
  }
  const half = Math.max(2, Math.min(options.kernel ?? 16, Math.floor(n / 3)));
  // Each unit is read with the units around it (a mean over the kernel's half): a chord loop inside a section
  // then looks the same all through the section, and only a change of section is new.
  const reach = half >> 1;
  const smooth = (rows: Float64Array[], unitLength: boolean) => {
    const scaled = rows.map((r) => {
      const norm = unitLength ? Math.sqrt(r.reduce((a, x) => a + x * x, 0)) || 1 : 1;
      return r.map((x) => x / norm);
    });
    return rows.map((_, i) => {
      const out = new Float64Array(rows[0]!.length);
      // At an end the window keeps its length and moves inward, so the ends are not read as new.
      const from = Math.max(0, Math.min(n - 1 - 2 * reach, i - reach));
      const to = Math.min(n - 1, from + 2 * reach);
      for (let j = from; j <= to; j++) for (let k = 0; k < out.length; k++) out[k] = out[k]! + scaled[j]![k]! / (to - from + 1);
      return out;
    });
  };
  const wideHarmony = smooth(harmony, true), wideSound = smooth(sound, false);
  const similar = (i: number, j: number) => 0.5 * cosine(wideHarmony[i]!, wideHarmony[j]!) + 0.5 * alike(wideSound[i]!, wideSound[j]!);
  const novelty = new Float64Array(n + 1);
  for (let at = 2; at <= n - 2; at++) {
    // Near an end the kernel is as small as the shorter side: a lopsided kernel reads a steady passage as new.
    const h = Math.min(half, at, n - at);
    let sum = 0, weight = 0;
    for (let a = -h; a < h; a++) {
      for (let b = -h; b < h; b++) {
        const taper = Math.exp(-2 * (((a + 0.5) / h) ** 2 + ((b + 0.5) / h) ** 2));
        sum += (a < 0 === b < 0 ? 1 : -1) * taper * similar(at + a, at + b);
        weight += taper;
      }
    }
    novelty[at] = weight > 0 ? sum / weight : 0;
  }
  let highest = 0;
  for (let i = 1; i < n; i++) highest = Math.max(highest, novelty[i]!);
  // A section lasts 8 units and 6 s at least.
  const minUnits = Math.max(options.minUnits ?? 8, Math.ceil(6 / Math.max(unit, 1e-3)));
  const candidates: number[] = [];
  for (let i = minUnits; i <= n - minUnits; i++) {
    const value = novelty[i]!;
    // A boundary is a peak of the novelty that is a fifth of the piece's largest and stands out of the
    // novelty on both sides by 0.4 of its own height.
    if (value < 0.03 || value < 0.2 * highest) continue;
    let top = true;
    for (let j = Math.max(1, i - minUnits + 1); j <= Math.min(n - 1, i + minUnits - 1) && top; j++) if (novelty[j]! > value || (novelty[j] === value && j < i)) top = false;
    if (!top) continue;
    let left = value, right = value;
    for (let j = Math.max(1, i - half); j < i; j++) left = Math.min(left, novelty[j]!);
    for (let j = i + 1; j <= Math.min(n - 1, i + half); j++) right = Math.min(right, novelty[j]!);
    if (value - Math.max(left, right) >= 0.4 * value) candidates.push(i);
  }
  // The smoothing places a peak within a few units of the change. The change itself is where single units stop
  // being like the passage before and start being like the passage after: the largest running sum of
  // (likeness to before - likeness to after).
  const single = (u: number, h: Float64Array, t: Float64Array) => 0.5 * cosine(harmony[u]!, h) + 0.5 * alike(sound[u]!, t);
  const meanOf = (from: number, to: number) => {
    const h = new Float64Array(12), t = new Float64Array(COEFS);
    for (let u = Math.max(0, from); u < Math.min(n, to); u++) {
      const norm = Math.sqrt(harmony[u]!.reduce((a, x) => a + x * x, 0)) || 1;
      for (let k = 0; k < 12; k++) h[k] = h[k]! + harmony[u]![k]! / norm;
      for (let q = 0; q < COEFS; q++) t[q] = t[q]! + sound[u]![q]! / Math.max(1, Math.min(n, to) - Math.max(0, from));
    }
    return { h, t };
  };
  const refined = candidates.map((i) => {
    const slack = Math.min(reach, minUnits - 1);
    const before = meanOf(i - half, i - slack), after = meanOf(i + slack, i + half);
    let sum = 0, best = 0, at = i - slack;
    for (let u = i - slack; u < i + slack; u++) {
      sum += single(u, before.h, before.t) - single(u, after.h, after.t);
      if (sum > best) {
        best = sum;
        at = u + 1;
      }
    }
    return at;
  });
  // A boundary within a beat of a downbeat is that downbeat.
  const down = grid.downbeats;
  const cuts = [0, ...refined.map((i) => {
    const t = edges[i]!;
    const near = down.reduce((best, d) => (Math.abs(d - t) < Math.abs(best - t) ? d : best), Infinity);
    return Math.abs(near - t) <= 1.1 * unit ? near : t;
  }), duration];
  const spans = cuts.slice(0, -1).map((from, i) => ({ from, to: cuts[i + 1]! })).filter((x) => x.to - x.from > unit);
  const describe = (from: number, to: number) => {
    const h = new Float64Array(12), t = new Float64Array(COEFS);
    let count = 0;
    for (let u = 0; u < n; u++) {
      const mid = (edges[u]! + edges[u + 1]!) / 2;
      if (mid < from || mid >= to) continue;
      const norm = Math.sqrt(harmony[u]!.reduce((a, x) => a + x * x, 0)) || 1;
      for (let k = 0; k < 12; k++) h[k] = h[k]! + harmony[u]![k]! / norm;
      for (let q = 0; q < COEFS; q++) t[q] = t[q]! + sound[u]![q]!;
      count++;
    }
    for (let q = 0; q < COEFS; q++) t[q] = t[q]! / Math.max(1, count);
    return { h, t };
  };
  const described = spans.map((x) => describe(x.from, x.to));
  // The piece's own mean chroma is taken off first: two sections in one key share most of it.
  const centre = new Float64Array(12);
  for (const d of described) for (let k = 0; k < 12; k++) centre[k] = centre[k]! + d.h[k]! / Math.sqrt(d.h.reduce((a, x) => a + x * x, 0) || 1) / described.length;
  const centred = described.map((d) => {
    const norm = Math.sqrt(d.h.reduce((a, x) => a + x * x, 0)) || 1;
    return d.h.map((x, k) => x / norm - centre[k]!);
  });
  const letters: number[] = [];
  const firsts: number[] = [];
  const sections: Section[] = spans.map((x, i) => {
    let letter = firsts.findIndex((f) => cosine(centred[f]!, centred[i]!) > 0.5 || cosine(described[f]!.h, described[i]!.h) > 0.985);
    if (letter < 0) {
      letter = firsts.length;
      firsts.push(i);
    }
    letters.push(letter);
    const first = firsts[letter]!;
    let apart = 0;
    for (let q = 0; q < COEFS; q++) apart += (described[first]!.t[q]! - described[i]!.t[q]!) ** 2;
    const firstSpan = spans[first]!;
    const varied = first !== i && (Math.sqrt(apart / COEFS) > 0.6 || Math.abs((x.to - x.from) / (firstSpan.to - firstSpan.from) - 1) > 0.25);
    let fromBar = 1, bars = 0;
    for (const d of down) {
      if (d < x.from - 0.05) fromBar++;
      if (d >= x.from - 0.05 && d < x.to - 0.05) bars++;
    }
    return { label: String.fromCharCode(65 + (letter % 26)) + (varied ? "′" : ""), from: round(x.from, 3), to: round(x.to, 3), fromBar, bars };
  });
  // Two neighbours with one label are one section: the boundary between them was a change inside it.
  const joined: Section[] = [];
  for (const section of sections) {
    const before = joined.at(-1);
    if (before && before.label === section.label) {
      before.to = section.to;
      before.bars += section.bars;
    } else joined.push(section);
  }
  return { sections: joined, unit };
}
