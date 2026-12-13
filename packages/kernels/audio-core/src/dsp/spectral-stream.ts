// A short-time Fourier transform that runs one sample at a time, for an effect that changes a spectrum (a denoiser).
// Every `hop` samples the last `size` are windowed (Hann), transformed, given to a callback that changes the bins,
// transformed back, windowed again and added to the output. With the bins unchanged the output is the input late by
// `size` frames, to rounding. Frames are counted from the stream's first sample, never from a block's edge, so the
// output does not depend on how the samples were cut into blocks.
import { fft, window as makeWindow } from "../fft";

/** `re` and `im` hold bins 0..size-1 (the upper half mirrors the lower); `end` is the count of samples pushed when
 *  the frame closed (the frame is samples end − size .. end − 1). A callback changes the bins in place and must keep
 *  the mirror (a real gain per bin does). */
export type SpectralChange = (re: Float64Array, im: Float64Array, end: number) => void;

export class SpectralStream {
  readonly latency: number;
  private readonly win: Float64Array;
  private readonly input: Float64Array;
  private readonly output: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly scale: number;
  private count = 0;
  private at = 0;

  constructor(
    readonly size: number,
    readonly hop: number,
    private readonly change: SpectralChange,
  ) {
    this.win = makeWindow("hann", size);
    // The squared Hann windows, overlapped at a hop of a quarter or less, sum to Σw² / hop at every sample.
    let total = 0;
    for (let k = 0; k < size; k++) total += this.win[k]! * this.win[k]!;
    this.scale = hop / total;
    this.input = new Float64Array(size);
    this.output = new Float64Array(size);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.latency = size;
  }

  /** One sample in; the sample `size` frames before it out (changed). */
  push(x: number): number {
    const { size, input, output } = this;
    input[this.at] = x;
    // The output ring holds the next `size` output samples from `at` on; the oldest is complete.
    const y = output[this.at]!;
    output[this.at] = 0;
    this.at = this.at + 1 === size ? 0 : this.at + 1;
    this.count++;
    if (this.count % this.hop === 0) this.frame();
    return y;
  }

  private frame() {
    const { size, input, output, re, im, win } = this;
    let energy = 0;
    for (let i = 0; i < size; i++) {
      const v = input[(this.at + i) % size]!;
      re[i] = v * win[i]!;
      im[i] = 0;
      energy += v < 0 ? -v : v;
    }
    // A frame of silence stays silence: nothing to transform.
    if (energy === 0) return;
    const plan = fft(size);
    plan.forward(re, im);
    this.change(re, im, this.count);
    plan.inverse(re, im);
    // The frame's sample i is input sample count − size + i; it leaves `size` pushes later, at ring place at + i.
    for (let i = 0; i < size; i++) {
      const k = (this.at + i) % size;
      output[k] = output[k]! + re[i]! * win[i]! * this.scale;
    }
  }
}
