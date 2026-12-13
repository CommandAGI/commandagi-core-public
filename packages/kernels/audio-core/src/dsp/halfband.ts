// Two samples in, one out. A model with a hard nonlinearity (a bow's friction, a reed) runs at twice the render's
// rate, and this filter removes what it made above the render's half rate before every second sample is kept.

const HALF = 19;
let kernel: Float64Array | null = null;

/** A Kaiser-windowed half-band low-pass of 39 taps: it passes to 18 kHz and stops from 30 kHz by about 78 dB, at a
 *  48 kHz render. Every second tap beside the centre is zero. */
function taps(): Float64Array {
  if (kernel) return kernel;
  const beta = 7.64;
  const bessel = (x: number) => {
    let sum = 1, term = 1;
    for (let k = 1; k < 40; k++) {
      term *= (x / (2 * k)) ** 2;
      sum += term;
    }
    return sum;
  };
  const made = new Float64Array(2 * HALF + 1);
  let total = 0;
  for (let k = -HALF; k <= HALF; k++) {
    const sinc = k === 0 ? 1 : Math.sin((Math.PI * k) / 2) / ((Math.PI * k) / 2);
    made[k + HALF] = sinc * (bessel(beta * Math.sqrt(1 - (k / HALF) ** 2)) / bessel(beta));
    total += made[k + HALF]!;
  }
  for (let i = 0; i < made.length; i++) made[i] = made[i]! / total;
  kernel = made;
  return made;
}

export class Halver {
  private readonly history = new Float64Array(64);
  private at = 0;
  private readonly taps = taps();

  /** Reads `2·frames` samples of `input` and adds `frames` samples to `output` at `offset`. */
  process(input: Float64Array, output: Float32Array, offset: number, frames: number): void {
    const history = this.history, h = this.taps;
    let at = this.at;
    for (let i = 0; i < frames; i++) {
      history[at] = input[2 * i]!;
      history[(at + 1) & 63] = input[2 * i + 1]!;
      at = (at + 2) & 63;
      // The newest sample is at `at - 1`. The centre tap is HALF samples behind it.
      const centre = at - 1 - HALF;
      let sum = h[HALF]! * history[centre & 63]!;
      for (let k = 1; k <= HALF; k += 2) sum += h[HALF + k]! * (history[(centre + k) & 63]! + history[(centre - k) & 63]!);
      output[offset + i] = output[offset + i]! + sum;
    }
    this.at = at;
  }
}
