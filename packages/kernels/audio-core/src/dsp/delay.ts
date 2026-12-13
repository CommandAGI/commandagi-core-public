// Delay lines for the waveguide instruments, read at a fractional distance, and the phase of what sits in their loops.

const weights = new Float64Array(4);

/** The four weights of a third-order Lagrange interpolator for a position `p` in [1, 2) between its taps 0..3.
 *  In that centre interval the gain never exceeds one, so a loop that holds it stays stable. */
export function lagrange(p: number, into: Float64Array): void {
  const a = p - 1, b = p - 2, c = p - 3;
  into[0] = -(a * b * c) / 6;
  into[1] = (p * b * c) / 2;
  into[2] = -(p * a * c) / 2;
  into[3] = (p * a * b) / 6;
}

/** Gain and phase lag (radians) of a Lagrange-read delay of `delay` samples at `w` radians per sample. */
export function delayResponse(delay: number, w: number): { gain: number; lag: number } {
  const first = Math.floor(delay) - 1;
  lagrange(delay - first, weights);
  let re = 0, im = 0;
  for (let k = 0; k < 4; k++) {
    re += weights[k]! * Math.cos(w * k);
    im -= weights[k]! * Math.sin(w * k);
  }
  return { gain: Math.hypot(re, im), lag: w * first - Math.atan2(im, re) };
}

/** A ring of samples. `read` answers the value pushed `delay` samples before the next push (delay >= 2). */
export class DelayLine {
  readonly buffer: Float64Array;
  readonly mask: number;
  write = 0;
  delay = 2;
  private first = 1;
  private h0 = 0;
  private h1 = 1;
  private h2 = 0;
  private h3 = 0;

  constructor(maxDelay: number) {
    let size = 8;
    while (size < maxDelay + 8) size <<= 1;
    this.buffer = new Float64Array(size);
    this.mask = size - 1;
  }

  get maxDelay() {
    return this.buffer.length - 6;
  }

  setDelay(delay: number): void {
    const d = delay < 2 ? 2 : delay > this.maxDelay ? this.maxDelay : delay;
    this.delay = d;
    const first = Math.floor(d) - 1;
    const p = d - first;
    const a = p - 1, b = p - 2, c = p - 3;
    this.first = first;
    this.h0 = -(a * b * c) / 6;
    this.h1 = (p * b * c) / 2;
    this.h2 = -(p * a * c) / 2;
    this.h3 = (p * a * b) / 6;
  }

  read(): number {
    const buffer = this.buffer, mask = this.mask;
    const r = this.write - this.first;
    return this.h0 * buffer[r & mask]! + this.h1 * buffer[(r - 1) & mask]! + this.h2 * buffer[(r - 2) & mask]! + this.h3 * buffer[(r - 3) & mask]!;
  }

  /** As `read`, at a delay given here (>= 2): for a line with several taps, or one whose delay moves every sample. */
  readAt(delay: number): number {
    const buffer = this.buffer, mask = this.mask;
    const first = Math.floor(delay) - 1;
    const p = delay - first;
    const a = p - 1, b = p - 2, c = p - 3;
    const r = this.write - first;
    return (
      (-(a * b * c) / 6) * buffer[r & mask]! +
      ((p * b * c) / 2) * buffer[(r - 1) & mask]! -
      ((p * a * c) / 2) * buffer[(r - 2) & mask]! +
      ((p * a * b) / 6) * buffer[(r - 3) & mask]!
    );
  }

  /** The value pushed a whole number of samples ago (1 is the last push). */
  tap(samples: number): number {
    return this.buffer[(this.write - samples) & this.mask]!;
  }

  push(x: number): void {
    this.buffer[this.write] = x;
    this.write = (this.write + 1) & this.mask;
  }
}

/** Gain and phase lag of the one-pole filter `y = b·x − a·y₁` at `w`. */
export function onePoleResponse(b: number, a: number, w: number): { gain: number; lag: number } {
  const re = 1 + a * Math.cos(w), im = -a * Math.sin(w);
  return { gain: Math.abs(b) / Math.hypot(re, im), lag: Math.atan2(im, re) };
}

/** Phase lag of the first-order allpass `(a + z⁻¹) / (1 + a·z⁻¹)` at `w`. */
export function allpassLag(a: number, w: number): number {
  const c = Math.cos(w), s = Math.sin(w);
  return Math.atan2(s, a + c) - Math.atan2(a * s, 1 + a * c);
}

/** A one-pole low-pass `y = b·x − a·y₁` that has gain `gLow` at `wLow` and `gHigh` at `wHigh` (gHigh <= gLow <= 1).
 *  A string's loss filter: the two gains are the loss of one trip round the string at two frequencies. */
export function fitLoss(wLow: number, gLow: number, wHigh: number, gHigh: number): { b: number; a: number } {
  let a = 0;
  if (gHigh < gLow * 0.999999 && wHigh > wLow) {
    // The gain ratio between the two frequencies falls as the pole moves to -1: bisection finds the pole.
    let lo = -0.9999, hi = 0;
    const target = gHigh / gLow;
    for (let i = 0; i < 50; i++) {
      a = (lo + hi) / 2;
      const ratio = onePoleResponse(1, a, wHigh).gain / onePoleResponse(1, a, wLow).gain;
      if (ratio > target) hi = a;
      else lo = a;
    }
  }
  const b = gLow / onePoleResponse(1, a, wLow).gain;
  // The loop must lose energy at every frequency, zero included.
  const dc = b / (1 + a);
  return { b: dc > 0.99999 ? 0.99999 * (1 + a) : b, a };
}
