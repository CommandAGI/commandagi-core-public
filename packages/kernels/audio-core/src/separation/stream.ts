// The voice's masks applied to a stream of samples: a short-time transform every hop, the masks once a frame's
// look-ahead has arrived, and the frames added back. Every frame is on one grid from the stream's first sample, so
// the output does not depend on the block sizes it is given. The masks come from the classical engine
// (`VoiceMasks`, through `classicalSource`) or from the model (`ModelMasks`, ./model.ts).
import { window as makeWindow } from "../fft";
import { StereoFft, VoiceMasks } from "./engine";

/** The voice's share as a gain on each bin: what is kept of the voice and of the rest. */
export interface Keep {
  voice: number;
  rest: number;
}

/** Where a frame's masks come from: frames in, the frames whose masks can be read out, each channel's mask. */
export interface MaskSource {
  readonly size: number;
  readonly hop: number;
  readonly bins: number;
  readonly lookahead: number;
  push(lre: Float32Array, lim: Float32Array, rre: Float32Array, rim: Float32Array): number[];
  frame(t: number): { lre: Float32Array; lim: Float32Array; rre: Float32Array; rim: Float32Array };
  masks(t: number, left: Float32Array, right: Float32Array): void;
}

/** The classical engine as a source: one mask for both channels. */
export const classicalSource = (engine: VoiceMasks): MaskSource => ({
  size: engine.size,
  hop: engine.hop,
  bins: engine.bins,
  lookahead: engine.lookahead,
  push: (lre, lim, rre, rim) => engine.push(lre, lim, rre, rim),
  frame: (t) => engine.frame(t),
  masks(t, left, right) {
    engine.mask(t, left);
    right.set(left);
  },
});

export class VoiceStream {
  /** Frames the output is late: a window less one sample, and the look-ahead's hops. */
  readonly latency: number;
  private readonly masks: MaskSource;
  private readonly fft: StereoFft;
  readonly size: number;
  private readonly hop: number;
  private readonly window: Float64Array;
  private readonly inL: Float64Array;
  private readonly inR: Float64Array;
  private readonly outL: Float64Array;
  private readonly outR: Float64Array;
  private readonly ola: number;
  private n = 0;
  private readonly fl: Float64Array;
  private readonly fr: Float64Array;
  private readonly spectra: Float32Array[];
  private readonly maskL: Float32Array;
  private readonly maskR: Float32Array;
  private readonly norm: number;
  private readonly keep: Keep;

  constructor(source: MaskSource, keep: Keep) {
    this.masks = source;
    this.keep = keep;
    this.size = source.size;
    this.hop = this.masks.hop;
    this.fft = new StereoFft(this.size);
    this.window = makeWindow("hann", this.size);
    let sum = 0;
    for (let i = 0; i < this.size; i += 1) sum += this.window[i]! * this.window[i]!;
    // Hann analysis and synthesis at a quarter-window hop overlap to a constant: the sum of the squares over a hop.
    this.norm = this.hop / sum;
    this.latency = this.size - 1 + this.hop * this.masks.lookahead;
    this.inL = new Float64Array(this.size);
    this.inR = new Float64Array(this.size);
    this.ola = this.latency + this.size + this.hop;
    this.outL = new Float64Array(this.ola);
    this.outR = new Float64Array(this.ola);
    this.fl = new Float64Array(this.size);
    this.fr = new Float64Array(this.size);
    this.spectra = Array.from({ length: 4 }, () => new Float32Array(this.masks.bins));
    this.maskL = new Float32Array(this.masks.bins);
    this.maskR = new Float32Array(this.masks.bins);
  }

  process(left: Float32Array, right: Float32Array, frames: number) {
    const { size, hop } = this;
    for (let i = 0; i < frames; i++) {
      const at = this.n % size;
      this.inL[at] = left[i]!;
      this.inR[at] = right[i]!;
      if ((this.n + 1) % hop === 0) this.frame();
      const read = (this.n - this.latency + this.ola * 4) % this.ola;
      left[i] = this.outL[read]!;
      right[i] = this.outR[read]!;
      this.outL[read] = 0;
      this.outR[read] = 0;
      this.n++;
    }
  }

  private frame() {
    const { size, window: w } = this;
    // The last `size` samples, oldest first.
    const start = this.n + 1 - size;
    for (let j = 0; j < size; j++) {
      const at = (((start + j) % size) + size) % size;
      this.fl[j] = this.inL[at]! * w[j]!;
      this.fr[j] = this.inR[at]! * w[j]!;
    }
    const [lre, lim, rre, rim] = this.spectra as [Float32Array, Float32Array, Float32Array, Float32Array];
    this.fft.forward(this.fl, this.fr, lre, lim, rre, rim);
    const newest = Math.floor((this.n + 1) / this.hop) - 1;
    for (const t of this.masks.push(lre, lim, rre, rim)) this.add(t, newest);
  }

  /** Frame t's masked spectra, added at its place in the output. */
  private add(t: number, newest: number) {
    const f = this.masks.frame(t);
    this.masks.masks(t, this.maskL, this.maskR);
    const [lre, lim, rre, rim] = this.spectra as [Float32Array, Float32Array, Float32Array, Float32Array];
    const { voice, rest } = this.keep;
    for (let k = 0; k < this.maskL.length; k++) {
      const gl = rest + (voice - rest) * this.maskL[k]!, gr = rest + (voice - rest) * this.maskR[k]!;
      lre[k] = f.lre[k]! * gl;
      lim[k] = f.lim[k]! * gl;
      rre[k] = f.rre[k]! * gr;
      rim[k] = f.rim[k]! * gr;
    }
    this.fft.inverse(lre, lim, rre, rim, this.fl, this.fr);
    // Frame t ends at sample (t + 1)·hop - 1; it is (newest - t) frames before the newest.
    const end = this.n - (newest - t) * this.hop;
    const w = this.window;
    for (let j = 0; j < this.size; j++) {
      const s = end - this.size + 1 + j;
      if (s < 0) continue;
      const at = s % this.ola;
      this.outL[at] = this.outL[at]! + this.fl[j]! * w[j]! * this.norm;
      this.outR[at] = this.outR[at]! + this.fr[j]! * w[j]! * this.norm;
    }
  }
}
