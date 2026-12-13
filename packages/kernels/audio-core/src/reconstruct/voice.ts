// The leading line of a mix (a sung voice above all), as a part of its own. The onset reader finds what starts
// together; a voice glides, slurs and sings vowels with no hit, and in a mix its partials are read as notes of
// other parts or left in the residual. Here the predominant melody is followed as Salamon and Gómez (2012) do:
//
// 1. A salience function per frame on the harmonic layer (the frame's spectrum under the median-filter mask of
//    Fitzgerald, 2010): every spectral peak within 40 dB of the frame's top votes for the pitches it can be the
//    h-th harmonic of, with a weight 0.8^(h-1) spread over a semitone (cos²), on a 10-cent grid from 55 Hz.
// 2. Pitch contours: the salience peaks within 0.9 of each frame's top (and over the piece's mean less 0.9 of
//    its spread) are joined frame to frame within 100 cents; a contour may cross a gap of 4 frames on weaker
//    peaks.
// 3. The melody: contours too weak for the piece (mean salience under the mean less 0.2 of the spread of all
//    contours) are dropped unless they have a vibrato (5 to 8 Hz, 30 to 250 cents: a voice's mark); of two
//    contours an octave apart at once, the one farther from the melody's mean pitch (a 4 s moving mean) goes;
//    a contour over an octave from that mean goes; then at each frame the contour with the most salience in all.
// 4. Notes: the melody's pitch cut where it moves by over 0.6 semitone for 3 frames, or stops. A note's pitch
//    is its median, and all its movement (vibrato, a slide, a scoop) is its `pitchCurve`.
// 5. The voice's sound, source and filter: at every frame the level of each harmonic of the sung pitch is read
//    in the mix: the voice's spectral envelope (its formants) sampled at its harmonics as the pitch and the
//    vowel move. Each note plays its own tone of those curves on an `additive` part. (A cap at twice the
//    neighbours' median, against an accompaniment's partial on a harmonic, was tried: it cut a strong
//    fundamental over weak neighbours by 28 dB on a marimba, and is not kept.)
import type { AdditiveSpec, AdditiveTone } from "../instruments/additive";
import { hzToPitch, pitchToHz, type NoteEvent } from "../performance";
import { harmonicMask } from "../analysis/hpss";
import { framePeaks } from "../analysis/spectra";
import { peakNear, type Heard } from "./hear";
import { HARMONICS, type HeardNote } from "./notes";

const BINS = 600;
const LOWEST = 55;
const centsOf = (hz: number) => 1200 * Math.log2(hz / LOWEST);
const hzOf = (cents: number) => LOWEST * 2 ** (cents / 1200);

interface Peak {
  frame: number;
  cents: number;
  salience: number;
  strong: boolean;
  used: boolean;
}

interface Contour {
  points: Peak[];
  first: number;
  last: number;
  mean: number;
  total: number;
  pitch: number;
  vibrato: boolean;
}

/** Salience per frame on a 10-cent grid, and its peaks. */
function salience(heard: Heard): Peak[][] {
  const spec = heard.mix;
  const mask = harmonicMask(spec);
  const frames: Peak[][] = [];
  const s = new Float32Array(BINS);
  for (let f = 0; f < spec.mag.length; f++) {
    const mag = Float32Array.from(spec.mag[f]!, (v, k) => v * mask[f]![k]!);
    let top = 0;
    for (const v of mag) top = Math.max(top, v);
    s.fill(0);
    if (top > 1e-5) {
      for (const p of framePeaks(spec, mag, 50, 5000, top * 0.01)) {
        for (let h = 1; h <= 20; h++) {
          const centre = centsOf(p.hz / h) / 10;
          if (centre < -10) break;
          const weight = 0.8 ** (h - 1) * p.amp;
          for (let b = Math.max(0, Math.ceil(centre - 10)); b <= Math.min(BINS - 1, Math.floor(centre + 10)); b++) {
            const d = Math.abs(b - centre) / 10;
            s[b] = s[b]! + weight * Math.cos((d * Math.PI) / 2) ** 2;
          }
        }
      }
    }
    let max = 0;
    for (const v of s) max = Math.max(max, v);
    const peaks: Peak[] = [];
    for (let b = 1; b < BINS - 1; b++) {
      if (s[b]! <= 0 || s[b]! < s[b - 1]! || s[b]! <= s[b + 1]!) continue;
      const a = s[b - 1]!, c = s[b + 1]!, v = s[b]!;
      const offset = a - 2 * v + c < 0 ? (0.5 * (a - c)) / (a - 2 * v + c) : 0;
      peaks.push({ frame: f, cents: (b + offset) * 10, salience: v, strong: v >= 0.9 * max, used: false });
    }
    frames.push(peaks);
  }
  // Strong peaks under the piece's mean less 0.9 of its spread are weak.
  const all = frames.flat().filter((p) => p.strong).map((p) => p.salience);
  const mean = all.reduce((a, b) => a + b, 0) / Math.max(1, all.length);
  const spread = Math.sqrt(all.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, all.length));
  for (const peaks of frames) for (const p of peaks) if (p.strong && p.salience < mean - 0.9 * spread) p.strong = false;
  return frames;
}

function contours(frames: Peak[][], dt: number): Contour[] {
  const out: Contour[] = [];
  const seeds = frames.flat().filter((p) => p.strong).sort((a, b) => b.salience - a.salience);
  const step = (from: Peak, frame: number) => {
    let best: Peak | null = null;
    for (const p of frames[frame] ?? []) if (!p.used && Math.abs(p.cents - from.cents) <= 100 && (!best || Math.abs(p.cents - from.cents) < Math.abs(best.cents - from.cents))) best = p;
    return best;
  };
  for (const seed of seeds) {
    if (seed.used) continue;
    seed.used = true;
    const points = [seed];
    for (const direction of [1, -1]) {
      let at = seed, weak = 0;
      const grown: Peak[] = [];
      for (let f = seed.frame + direction; f >= 0 && f < frames.length; f += direction) {
        const next = step(at, f);
        if (!next) break;
        next.used = true;
        grown.push(next);
        weak = next.strong ? 0 : weak + 1;
        if (weak > 4) break;
        at = next;
      }
      // A contour ends on a strong peak.
      while (grown.length && !grown[grown.length - 1]!.strong) grown.pop()!.used = false;
      if (direction === 1) points.push(...grown);
      else points.unshift(...grown.reverse());
    }
    if (points.length < 5) continue;
    const total = points.reduce((a, p) => a + p.salience, 0);
    const pitch = points.reduce((a, p) => a + p.cents * p.salience, 0) / total;
    out.push({ points, first: points[0]!.frame, last: points.at(-1)!.frame, mean: total / points.length, total, pitch, vibrato: vibratoOf(points, dt) });
  }
  return out;
}

/** A vibrato: the pitch less its 0.16 s moving mean swings at 5 to 8 Hz (the autocorrelation's peak there over
 *  0.3), by 30 to 250 cents from top to bottom. */
function vibratoOf(points: readonly Peak[], dt: number): boolean {
  const n = points.length;
  if (n * dt < 0.3) return false;
  const w = Math.max(1, Math.round(0.08 / dt));
  const d = points.map((p, i) => {
    let s = 0, c = 0;
    for (let j = Math.max(0, i - w); j <= Math.min(n - 1, i + w); j++) {
      s += points[j]!.cents;
      c++;
    }
    return p.cents - s / c;
  });
  const energy = d.reduce((a, v) => a + v * v, 0);
  if (energy <= 0) return false;
  const extent = 2.8 * Math.sqrt(energy / n);
  if (extent < 30 || extent > 250) return false;
  let best = 0;
  for (let lag = Math.max(1, Math.round(1 / (8 * dt))); lag <= Math.round(1 / (5 * dt)); lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += d[i]! * d[i + lag]!;
    best = Math.max(best, s / energy);
  }
  return best > 0.3;
}

/** The melody's pitch in cents per frame, NaN where there is none, and whether it sings (vibrato on a fifth of
 *  its time at least). */
function melodyOf(heard: Heard): { cents: Float32Array; sung: boolean; contours: number } {
  const frames = salience(heard);
  const all = contours(frames, heard.dt);
  const cents = new Float32Array(frames.length).fill(NaN);
  if (all.length === 0) return { cents, sung: false, contours: 0 };
  const means = all.map((c) => c.mean);
  const mean = means.reduce((a, b) => a + b, 0) / means.length;
  const spread = Math.sqrt(means.reduce((a, b) => a + (b - mean) ** 2, 0) / means.length);
  let kept = all.filter((c) => c.vibrato || c.mean >= mean - 0.2 * spread);
  const trajectory = () => {
    const sum = new Float64Array(frames.length), weight = new Float64Array(frames.length);
    for (const c of kept) for (const p of c.points) {
      sum[p.frame] = sum[p.frame]! + p.cents * p.salience;
      weight[p.frame] = weight[p.frame]! + p.salience;
    }
    const w = Math.round(2 / heard.dt);
    const out = new Float64Array(frames.length);
    let s = 0, c = 0;
    for (let f = 0; f < frames.length + w; f++) {
      if (f < frames.length) {
        s += sum[f]!;
        c += weight[f]!;
      }
      if (f - 2 * w - 1 >= 0) {
        s -= sum[f - 2 * w - 1]!;
        c -= weight[f - 2 * w - 1]!;
      }
      if (f - w >= 0 && f - w < frames.length) out[f - w] = c > 0 ? s / c : NaN;
    }
    return out;
  };
  for (let round = 0; round < 3; round++) {
    const p = trajectory();
    const away = (c: Contour) => {
      let s = 0, n = 0;
      for (const q of c.points) if (!Number.isNaN(p[q.frame]!)) {
        s += Math.abs(q.cents - p[q.frame]!);
        n++;
      }
      return n ? s / n : 0;
    };
    const gone = new Set<Contour>();
    for (const a of kept) for (const b of kept) {
      if (a === b || gone.has(a) || gone.has(b)) continue;
      const overlap = Math.min(a.last, b.last) - Math.max(a.first, b.first);
      if (overlap < 0.5 * Math.min(a.last - a.first, b.last - b.first)) continue;
      if (Math.abs(Math.abs(a.pitch - b.pitch) - 1200) > 50) continue;
      gone.add(away(a) > away(b) ? a : b);
    }
    kept = kept.filter((c) => !gone.has(c) && away(c) <= 1200);
  }
  const owner = new Array<Contour | null>(frames.length).fill(null);
  for (const c of kept) for (const p of c.points) if (!owner[p.frame] || owner[p.frame]!.total < c.total) owner[p.frame] = c;
  for (const c of kept) for (const p of c.points) if (owner[p.frame] === c) cents[p.frame] = p.cents;
  const voiced = kept.filter((c) => owner.some((o) => o === c));
  const length = (cs: Contour[]) => cs.reduce((a, c) => a + c.points.length, 0);
  return { cents, sung: length(voiced.filter((c) => c.vibrato)) >= 0.2 * length(voiced), contours: voiced.length };
}

export interface Voice {
  /** "voice" when the line has a vibrato on a fifth of its time or its pitch moves inside its notes, else
   *  "melody". */
  name: "voice" | "melody";
  /** The notes as the rest of the reconstruction reads notes (for their place, their level and their doubts). */
  heard: HeardNote[];
  instrument: AdditiveSpec;
  notes: NoteEvent[];
  /** Seconds of the recording that the line covers. */
  seconds: number;
  /** Cents: the median spread of the pitch inside a note. */
  wander: number;
}

/** The leading line of the recording as notes on an `additive` part with a tone for each note, or null when it
 *  covers under a fifth of the recording or has fewer than four notes. */
export function voiceOf(heard: Heard): Voice | null {
  const { cents, sung } = melodyOf(heard);
  const dt = heard.dt;
  // The window's centre is the frame's time; a sound is first seen half a window early.
  const lead = heard.spec.size / heard.sampleRate / 4;
  const pitchAt = (f: number) => hzToPitch(hzOf(cents[f]!), heard.tuningHz);
  // Notes: runs of frames, cut where the pitch leaves the note's running median by 0.6 semitone for 3 frames.
  const runs: [number, number][] = [];
  let start = -1;
  for (let f = 0; f <= cents.length; f++) {
    const on = f < cents.length && !Number.isNaN(cents[f]!);
    if (on && start < 0) start = f;
    if (on && start >= 0 && f - start >= 3) {
      const own = Array.from({ length: f - start }, (_, i) => pitchAt(start + i)).sort((a, b) => a - b);
      const middle = own[own.length >> 1]!;
      let away = 0;
      while (away < 3 && f + away < cents.length && !Number.isNaN(cents[f + away]!) && Math.abs(pitchAt(f + away) - middle) > 0.6) away++;
      if (away === 3) {
        runs.push([start, f - 1]);
        start = f;
      }
    }
    if (!on && start >= 0) {
      runs.push([start, f - 1]);
      start = -1;
    }
  }
  const tones: AdditiveTone[] = [];
  const notes: NoteEvent[] = [];
  const heardNotes: HeardNote[] = [];
  let seconds = 0;
  for (const [a, b] of runs) {
    if (b - a + 1 < 4) continue;
    const pitches = Array.from({ length: b - a + 1 }, (_, i) => pitchAt(a + i));
    const sorted = pitches.slice().sort((x, y) => x - y);
    const pitch = Math.round(sorted[sorted.length >> 1]!);
    const t = Math.max(0, a * dt - lead);
    const dur = (b - a + 1) * dt;
    // The source and the filter: each harmonic's level at each frame.
    const hz0 = pitchToHz(pitch, heard.tuningHz);
    const count = Math.min(HARMONICS, Math.floor((0.45 * heard.sampleRate) / (hz0 * 2 ** ((Math.max(...pitches) - pitch) / 12))));
    const levels: number[][] = pitches.map((p, i) => {
      const f0 = pitchToHz(p, heard.tuningHz);
      return Array.from({ length: count }, (_, h) => peakNear((h + 1) * f0 < 180 ? heard.lowMix : heard.mix, a + i, (h + 1) * f0, 40)?.amp ?? 0);
    });
    const fade = Math.min(0.01, dur / 4);
    const partials = Array.from({ length: count }, (_, h) => {
      const curve: [number, number][] = [[0, 0]];
      levels.forEach((row, i) => curve.push([+(fade + i * dt).toFixed(4), +row[h]!.toPrecision(4)]));
      return [h + 1, curve] as const;
    }).filter(([, curve]) => curve.some(([, v]) => v > 1e-5));
    if (partials.length === 0) continue;
    tones.push({ partials });
    const step = Math.max(1, Math.ceil(pitches.length / 24));
    notes.push({
      t: +t.toFixed(4),
      dur: +dur.toFixed(4),
      pitch,
      vel: 1,
      pitchCurve: pitches.filter((_, i) => i % step === 0).map((p, i) => [+(fade + i * step * dt).toFixed(3), +((p - pitch) * 100).toFixed(1)] as [number, number]),
      params: { tone: tones.length },
    });
    const gained = new Float32Array(HARMONICS);
    levels[Math.min(levels.length - 1, 2)]!.forEach((v, h) => (gained[h] = v));
    heardNotes.push({ t, dur, pitch: sorted[sorted.length >> 1]!, hz: pitchToHz(sorted[sorted.length >> 1]!, heard.tuningHz), amp: Math.sqrt(gained.reduce((x, v) => x + v * v, 0)), gained, stretch: 0, from: "melody" });
    seconds += dur;
  }
  if (notes.length < 4 || seconds < 0.2 * heard.duration) return null;
  // A sung pitch moves inside its notes (scoops, slides, an unsteady vowel). Measured on 2026-11-12 (the median
  // over the notes of the median distance of a note's pitch from its own median): 8.9 to 15.3 cents in three
  // sung commercial pop recordings, 3.0 in a fourth, and 0.4 to 5.6 cents in every instrument line of the
  // reference cases and the real recordings (a lead synth with a written vibrato: 5.6). Over 8 cents, or a
  // vibrato on a fifth of the line, it is a voice.
  const middle = (v: number[]) => v.slice().sort((x, y) => x - y)[v.length >> 1]!;
  const spreads = notes.map((n) => {
    const c = n.pitchCurve!.map((p) => p[1]);
    const m = middle(c);
    return middle(c.map((v) => Math.abs(v - m)));
  }).sort((x, y) => x - y);
  const wander = spreads[spreads.length >> 1]!;
  return { name: sung || wander >= 8 ? "voice" : "melody", wander: +wander.toFixed(1), heard: heardNotes, instrument: { kind: "additive", partials: [], tones, velocityCurve: 1, release: 0.06 }, notes, seconds };
}

/** True when a found note is the line's own: it starts while a note of the line sounds (or within 80 ms of its
 *  start) on its pitch or on one of its harmonics 2 to 6. */
export function inLine(note: HeardNote, line: readonly HeardNote[]): boolean {
  return line.some((v) => {
    if (note.t < v.t - 0.08 || note.t > v.t + v.dur) return false;
    const ratio = note.hz / v.hz;
    const h = Math.round(ratio);
    return h >= 1 && h <= 6 && Math.abs(ratio / h - 1) < 0.03;
  });
}
