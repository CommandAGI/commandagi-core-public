// Work at a multiple of the sample rate. A curve that bends the signal (saturation, clipping) adds harmonics above
// half the sample rate, and they fold back as tones that are not harmonics. At 4× the rate the fold lands above the
// band a person hears, and the filter on the way down removes it.

/** A linear-phase low-pass of `taps` points (odd) with its −6 dB point at `cutoff` cycles per sample, by a Kaiser
 *  window. `beta` 10 gives a stop band near −100 dB. Its gain at 0 Hz is 1. */
export function kaiserLowpass(taps: number, cutoff: number, beta = 10.06): Float64Array {
  const h = new Float64Array(taps);
  const mid = (taps - 1) / 2;
  const i0 = (x: number) => {
    let sum = 1;
    let term = 1;
    for (let k = 1; k < 40; k++) {
      term *= (x / (2 * k)) ** 2;
      sum += term;
    }
    return sum;
  };
  const norm = i0(beta);
  let total = 0;
  for (let i = 0; i < taps; i++) {
    const t = i - mid;
    const sinc = t === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t);
    const r = mid === 0 ? 0 : t / mid;
    h[i] = sinc * (i0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / norm);
    total += h[i]!;
  }
  for (let i = 0; i < taps; i++) h[i] = h[i]! / total;
  return h;
}

/** One channel through a curve at `factor` times the rate. The filters pass up to about 0.45 of the sample rate and
 *  stop from about 0.55, so what folds lands above 0.45. */
export class Oversampler {
  /** Frames the output is late. */
  readonly latency: number;
  private readonly up: Float64Array[] = [];
  private readonly down: Float64Array;
  private readonly inRing: Float64Array;
  private readonly hiRing: Float64Array;
  private inAt = 0;
  private hiAt = 0;
  private readonly inLength: number;
  private readonly hiLength: number;

  constructor(
    readonly factor: number,
    halfTaps = 32,
  ) {
    if (![1, 2, 4, 8].includes(factor)) throw new Error(`oversampling by ${factor}: use 1, 2, 4 or 8`);
    const L = factor;
    this.hiLength = 2 * L * halfTaps + 1;
    this.inLength = 2 * halfTaps + 1;
    this.latency = L === 1 ? 0 : 2 * halfTaps;
    const h = L === 1 ? new Float64Array([1]) : kaiserLowpass(this.hiLength, 0.5 / L);
    this.down = h;
    for (let p = 0; p < L; p++) {
      const phase = new Float64Array(this.inLength);
      for (let k = 0; k * L + p < h.length; k++) phase[k] = L * h[k * L + p]!;
      this.up.push(phase);
    }
    // Each ring is written twice, one length apart, so the newest `length` values are always one straight run.
    this.inRing = new Float64Array(2 * this.inLength);
    this.hiRing = new Float64Array(2 * this.hiLength);
  }

  process(x: number, curve: (v: number) => number): number {
    const L = this.factor;
    if (L === 1) return curve(x);
    const n = this.inLength;
    this.inRing[this.inAt] = x;
    this.inRing[this.inAt + n] = x;
    this.inAt = (this.inAt + 1) % n;
    const newest = this.inAt + n - 1;
    const m = this.hiLength;
    let out = 0;
    for (let p = 0; p < L; p++) {
      const c = this.up[p]!;
      let v = 0;
      for (let k = 0; k < n; k++) v += c[k]! * this.inRing[newest - k]!;
      v = curve(v);
      this.hiRing[this.hiAt] = v;
      this.hiRing[this.hiAt + m] = v;
      this.hiAt = (this.hiAt + 1) % m;
      if (p === 0) {
        // Decimate on the first of the L values: the whole path is then late by a whole number of frames.
        const last = this.hiAt + m - 1;
        const h = this.down;
        for (let j = 0; j < m; j++) out += h[j]! * this.hiRing[last - j]!;
      }
    }
    return out;
  }
}
