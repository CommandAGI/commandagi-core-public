// A signal split into bands that sum back flat: fourth-order Linkwitz–Riley crossovers (two Butterworth sections in
// series for each side). A low and a high side of one crossover are in phase at every frequency, so their sum has
// the gain 1 everywhere; its phase is that of a second-order all-pass. With more than two bands, each band below a
// later crossover goes through that crossover's all-pass, so all bands keep the same phase and the whole sum stays
// flat.
import { Biquad, biquadCoefficients } from "../biquad";

/** One channel's splitter. `frequencies` rise; there is one band more than there are frequencies. */
export class Crossover {
  readonly bands: number;
  private readonly low: [Biquad, Biquad][] = [];
  private readonly high: [Biquad, Biquad][] = [];
  /** `align[i][j]`: crossover i's all-pass for band j (j < i). */
  private readonly align: Biquad[][] = [];

  constructor(frequencies: readonly number[], sampleRate: number) {
    this.bands = frequencies.length + 1;
    frequencies.forEach((hz, i) => {
      const lowpass = biquadCoefficients("lowpass", sampleRate, hz, Math.SQRT1_2);
      const highpass = biquadCoefficients("highpass", sampleRate, hz, Math.SQRT1_2);
      const allpass = biquadCoefficients("allpass", sampleRate, hz, Math.SQRT1_2);
      this.low.push([new Biquad(lowpass), new Biquad(lowpass)]);
      this.high.push([new Biquad(highpass), new Biquad(highpass)]);
      this.align.push(Array.from({ length: i }, () => new Biquad(allpass)));
    });
  }

  /** One sample in, one sample per band into `out` (lowest band first). */
  split(x: number, out: Float64Array) {
    let rest = x;
    const count = this.low.length;
    for (let i = 0; i < count; i++) {
      const low = this.low[i]!;
      const high = this.high[i]!;
      out[i] = low[1].tick(low[0].tick(rest));
      rest = high[1].tick(high[0].tick(rest));
      const align = this.align[i]!;
      for (let j = 0; j < i; j++) out[j] = align[j]!.tick(out[j]!);
    }
    out[count] = rest;
  }

  /** Once per block (denormals). */
  flush() {
    for (const pair of [...this.low, ...this.high]) {
      pair[0].flush();
      pair[1].flush();
    }
    for (const row of this.align) for (const filter of row) filter.flush();
  }
}
