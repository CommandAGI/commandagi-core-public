// The shape of one drum hit: its level in 18 half-octave bands (those of analysis/tone.ts) over ten spans from its
// onset, each twice as long as the one before (to 2.5 ms, 5, 10 … 1.28 s, 2.56 s), as power a second in dB under
// the hit's loudest cell, floored at −60. Two hits are the mean difference of their cells, each cell weighed by how
// loud the louder of the two is there (dB). It holds what tells an 808's boom from an acoustic kick's thump (the
// low bands' length) and a machine's six squares from a cymbal's noise (the bands' fill and their fall).
// docs/music.md § the drum kits.
import { TONE_BAND_EDGES } from "./tone";
import { fft } from "../fft";

const SPANS = Array.from({ length: 10 }, (_, i) => [i === 0 ? 0 : 0.0025 * 2 ** (i - 1), 0.0025 * 2 ** i] as const);
const FLOOR = -60;

export interface HitShape {
  /** dB under the loudest cell, [span][band], floored at −60. */
  cells: number[][];
}

/** A hit from its onset (where its level over 1 ms first passes 30 dB under its top). */
export function hitShape(x: Float32Array, sampleRate: number): HitShape {
  const ms = Math.max(1, Math.round(sampleRate / 1000));
  let top = 0;
  for (let i = 0; i + ms <= x.length; i += ms) {
    let s = 0;
    for (let j = 0; j < ms; j++) s += x[i + j]! ** 2;
    top = Math.max(top, s);
  }
  let onset = 0;
  for (let i = 0; i + ms <= x.length; i += ms) {
    let s = 0;
    for (let j = 0; j < ms; j++) s += x[i + j]! ** 2;
    if (s > top * 1e-3) {
      onset = i;
      break;
    }
  }
  const size = 4096;
  const bandOf = Int8Array.from({ length: size / 2 }, (_, k) => {
    const hz = (k * sampleRate) / size;
    const band = TONE_BAND_EDGES.findIndex((e, i) => hz >= e && hz < (TONE_BAND_EDGES[i + 1] ?? 0));
    return band < TONE_BAND_EDGES.length - 1 ? band : -1;
  });
  const cells = SPANS.map(([from, to]) => {
    const a = onset + Math.round(from * sampleRate), b = Math.min(x.length, onset + Math.round(to * sampleRate));
    const power = new Float64Array(TONE_BAND_EDGES.length - 1);
    // Each span in windows of up to `size`, zero-padded, no window shape (the spans are short and adjacent).
    for (let at = a; at < b; at += size) {
      const re = new Float64Array(size), im = new Float64Array(size);
      for (let i = 0; i < size && at + i < b; i++) re[i] = x[at + i]!;
      fft(size).forward(re, im);
      for (let k = 1; k < size / 2; k++) {
        const band = bandOf[k]!;
        if (band >= 0) power[band] = power[band]! + re[k]! ** 2 + im[k]! ** 2;
      }
    }
    // Power a second, so spans of different lengths compare.
    const seconds = Math.max(1e-4, (b - a) / sampleRate);
    return Array.from(power, (p) => 10 * Math.log10(p / seconds + 1e-30));
  });
  const loudest = Math.max(...cells.flat());
  return { cells: cells.map((row) => row.map((v) => Math.max(FLOOR, v - loudest))) };
}

/** `fromBand`: the bands under it are left out (a bass under the drums fills them). */
export function hitDistance(a: HitShape, b: HitShape, fromBand = 0): number {
  let sum = 0, weight = 0;
  for (let s = 0; s < a.cells.length; s++)
    for (let k = fromBand; k < a.cells[s]!.length; k++) {
      const x = a.cells[s]![k]!, y = b.cells[s]![k]!;
      const w = (Math.max(x, y) - FLOOR) / -FLOOR;
      sum += w * Math.abs(x - y);
      weight += w;
    }
  return sum / Math.max(weight, 1e-9);
}
