// The resonant body an instrument's sound leaves through (a guitar's box, a violin's plates, a piano's
// soundboard): the direct sound and a few band-pass resonators beside it.
import { Biquad, biquadCoefficients } from "../biquad";

export interface BodySpec {
  /** Each resonance: hertz, Q, gain as a factor. */
  modes: readonly (readonly [number, number, number])[];
  /** The share of the sound that passes beside the resonators. Default 1. */
  direct?: number;
  /** A high shelf after the body: its corner in hertz and its gain in dB (a bridge's hill, or a dull top). */
  shelfHz?: number;
  shelfDb?: number;
}

export class Body {
  private readonly left: Biquad[] = [];
  private readonly right: Biquad[] = [];
  private readonly gains: number[] = [];
  private readonly direct: number;
  private readonly shelf: [Biquad, Biquad] | null;
  private scratch = new Float32Array(0);
  private sum = new Float32Array(0);

  constructor(spec: BodySpec, sampleRate: number) {
    for (const [hz, q, gain] of spec.modes) {
      if (hz >= sampleRate * 0.45) continue;
      const c = biquadCoefficients("bandpass", sampleRate, hz, q);
      this.left.push(new Biquad(c));
      this.right.push(new Biquad(c));
      this.gains.push(gain);
    }
    this.direct = spec.direct ?? 1;
    const shelf = spec.shelfHz && spec.shelfDb ? biquadCoefficients("highshelf", sampleRate, spec.shelfHz, Math.SQRT1_2, spec.shelfDb) : null;
    this.shelf = shelf ? [new Biquad(shelf), new Biquad(shelf)] : null;
  }

  process(left: Float32Array, right: Float32Array, frames: number): void {
    if (this.scratch.length < frames) {
      this.scratch = new Float32Array(frames);
      this.sum = new Float32Array(frames);
    }
    this.channel(left, this.left, frames);
    this.channel(right, this.right, frames);
    if (this.shelf) {
      this.shelf[0].process(left, frames);
      this.shelf[1].process(right, frames);
    }
  }

  private channel(buffer: Float32Array, filters: Biquad[], frames: number): void {
    const { scratch, sum, direct, gains } = this;
    for (let i = 0; i < frames; i++) sum[i] = buffer[i]! * direct;
    for (let m = 0; m < filters.length; m++) {
      for (let i = 0; i < frames; i++) scratch[i] = buffer[i]!;
      filters[m]!.process(scratch, frames);
      const g = gains[m]!;
      for (let i = 0; i < frames; i++) sum[i] = sum[i]! + scratch[i]! * g;
    }
    for (let i = 0; i < frames; i++) buffer[i] = sum[i]!;
  }
}
