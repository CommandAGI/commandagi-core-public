// The declicker: a click is a few samples that the sound around them does not predict. The sound is cut into
// segments of 1024 frames; for each, an autoregressive model of order 24 is fitted to it and the 1024 frames before
// it (Levinson–Durbin on the autocorrelation), and a sample whose prediction error is over `threshold` times the
// error's robust spread (its median magnitude / 0.6745) is part of a click. Each click, widened by two samples on
// each side, is filled with the samples that make the model's excitation smallest given every sample around it
// (least-squares AR interpolation: Janssen, Veldhuis and Vries, 1986). A run longer than 200 samples is not a
// click and is left alone. The sound is late by a segment and the 256 frames of the sound after it that a fill
// near its end reads.
//
// `sensitivity` 0..1 sets the threshold from 10 (only the clearest clicks) to 3 (a hard attack may read as a click).
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { num } from "./spec";

export interface DeclickSpec extends EffectSpec {
  kind: "declick";
  /** 0..1. Default 0.5. */
  sensitivity?: number;
}

const ORDER = 24;
const SEGMENT = 1024;
const BEFORE = 1024;
const AFTER = 256;
const LONGEST = 200;
/** Loud errors this close are one click: inside a click some samples happen to be near the sound. */
const JOIN = 16;

/** Prediction-error filter a[0..p] (a[0] = 1) of the samples, by Burg's method: no window, so the poles of a held
 *  tone stay on the unit circle and a fill keeps the tone's level across the gap (a windowed autocorrelation's
 *  model decays, and its fill sags toward zero in the middle of a long click). */
function arModel(x: Float64Array, p: number): Float64Array | null {
  const n = x.length;
  const f = Float64Array.from(x);
  const b = Float64Array.from(x);
  const a = new Float64Array(p + 1);
  const t = new Float64Array(p + 1);
  a[0] = 1;
  for (let m = 1; m <= p; m++) {
    let num = 0, den = 0;
    for (let i = m; i < n; i++) {
      num += f[i]! * b[i - 1]!;
      den += f[i]! * f[i]! + b[i - 1]! * b[i - 1]!;
    }
    if (!(den > 1e-30)) return m === 1 ? null : a;
    const k = (-2 * num) / den;
    t.set(a);
    for (let j = 1; j < m; j++) a[j] = t[j]! + k * t[m - j]!;
    a[m] = k;
    // The errors of the next order, from the top down so each reads the last order's values.
    for (let i = n - 1; i >= m; i--) {
      const fi = f[i]!;
      f[i] = fi + k * b[i - 1]!;
      b[i] = b[i - 1]! + k * fi;
    }
  }
  return a;
}

/** Solves the symmetric positive system M x = b in place of b (Cholesky). False when it is not positive. */
function cholesky(m: Float64Array, b: Float64Array, n: number): boolean {
  for (let j = 0; j < n; j++) {
    let d = m[j * n + j]!;
    for (let k = 0; k < j; k++) d -= m[j * n + k]! ** 2;
    if (!(d > 0)) return false;
    d = Math.sqrt(d);
    m[j * n + j] = d;
    for (let i = j + 1; i < n; i++) {
      let s = m[i * n + j]!;
      for (let k = 0; k < j; k++) s -= m[i * n + k]! * m[j * n + k]!;
      m[i * n + j] = s / d;
    }
  }
  for (let i = 0; i < n; i++) {
    let s = b[i]!;
    for (let k = 0; k < i; k++) s -= m[i * n + k]! * b[k]!;
    b[i] = s / m[i * n + i]!;
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i]!;
    for (let k = i + 1; k < n; k++) s -= m[k * n + i]! * b[k]!;
    b[i] = s / m[i * n + i]!;
  }
  return true;
}

/** Fills x[from..to) (contiguous) so the excitation of the model `a` over every sample it touches is least. */
function fill(x: Float64Array, a: Float64Array, from: number, to: number) {
  const p = a.length - 1;
  const m = to - from;
  // The autocorrelation of the filter: the normal matrix of a run of unknowns is its Toeplitz matrix.
  const c = new Float64Array(p + 1);
  for (let d = 0; d <= p; d++) for (let k = d; k <= p; k++) c[d] = c[d]! + a[k]! * a[k - d]!;
  const matrix = new Float64Array(m * m);
  for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) {
    const d = Math.abs(i - j);
    matrix[i * m + j] = d <= p ? c[d]! : 0;
  }
  // The right side: minus the known samples' part of each excitation that holds an unknown.
  const b = new Float64Array(m);
  for (let n = from; n < to + p; n++) {
    let known = 0;
    for (let k = 0; k <= p; k++) {
      const s = n - k;
      if (s < from || s >= to) known += a[k]! * x[s]!;
    }
    for (let k = 0; k <= p; k++) {
      const u = n - k;
      if (u >= from && u < to) b[u - from] = b[u - from]! - a[k]! * known;
    }
  }
  if (!cholesky(matrix, b, m)) return;
  for (let i = 0; i < m; i++) x[from + i] = b[i]!;
}

class Channel {
  /** Samples from base − BEFORE to base + SEGMENT + AFTER; `filled` of them are written. */
  private readonly buf = new Float64Array(BEFORE + SEGMENT + AFTER);
  private filled = BEFORE;
  private readonly out = new Float64Array(SEGMENT);
  private outAt = 0;
  private started = false;
  constructor(private readonly threshold: number) {}

  push(x: number): number {
    const y = this.started ? this.out[this.outAt]! : 0;
    if (this.started) this.outAt++;
    this.buf[this.filled++] = x;
    if (this.filled === this.buf.length) {
      this.repair();
      this.out.set(this.buf.subarray(BEFORE, BEFORE + SEGMENT));
      this.buf.copyWithin(0, SEGMENT);
      this.filled -= SEGMENT;
      this.outAt = 0;
      this.started = true;
    }
    return y;
  }

  /** The runs the first pass filled, as [from, to) pairs of the buffer. */
  private readonly runs: number[] = [];

  private repair() {
    // Twice: the model of the second pass is fitted to the sound with the first pass's clicks taken out, and it
    // fills again what the first filled (a model fitted over a click fills poorly) and anything it finds anew.
    this.runs.length = 0;
    for (let pass = 0; pass < 2; pass++) if (!this.pass(pass)) return;
  }

  private pass(pass: number): boolean {
    const x = this.buf;
    const a = arModel(x, ORDER);
    if (!a) return false;
    if (pass === 1) for (let r = 0; r < this.runs.length; r += 2) fill(x, a, this.runs[r]!, this.runs[r + 1]!);
    // A click is loud in the error of the prediction from before it and of the prediction from after it. A clean
    // sample just after a click is loud only in the first (the click is in its past), so the smaller of the two
    // marks the click alone.
    const last = SEGMENT + AFTER - ORDER - 8;
    const error = new Float64Array(last);
    for (let n = 0; n < last; n++) {
      let f = 0, b = 0;
      for (let k = 0; k <= ORDER; k++) {
        f += a[k]! * x[BEFORE + n - k]!;
        b += a[k]! * x[BEFORE + n + k]!;
      }
      f = f < 0 ? -f : f;
      b = b < 0 ? -b : b;
      error[n] = f < b ? f : b;
    }
    const sorted = Float64Array.from(error.subarray(0, SEGMENT)).sort();
    const spread = sorted[SEGMENT >> 1]! / 0.6745;
    if (!(spread > 1e-12)) return false;
    const limit = this.threshold * spread;
    // Runs of loud errors that start in this segment; a run may reach into the samples after it.
    let n = 0;
    while (n < SEGMENT) {
      if (error[n]! <= limit) {
        n++;
        continue;
      }
      let end = n + 1;
      // Joined across short quiet gaps: one click makes loud errors for as long as it is in the model's memory.
      for (let k = end; k < Math.min(last, end + JOIN); k++) if (error[k]! > limit) end = k + 1;
      const from = Math.max(0, n - 2);
      const to = Math.min(last, end + 2);
      if (to - from <= LONGEST && to > from) {
        fill(x, a, BEFORE + from, BEFORE + to);
        if (pass === 0) this.runs.push(BEFORE + from, BEFORE + to);
      }
      n = end + 2;
    }
    return true;
  }
}

registerEffect("declick", (spec): Effect => {
  const threshold = 10 - 7 * num(spec.sensitivity, 0.5, 0, 1);
  const left = new Channel(threshold);
  const right = new Channel(threshold);
  return {
    latency: SEGMENT + AFTER,
    tail: 0,
    process(l, r, frames) {
      for (let i = 0; i < frames; i++) {
        l[i] = left.push(l[i]!);
        r[i] = right.push(r[i]!);
      }
    },
  };
});
