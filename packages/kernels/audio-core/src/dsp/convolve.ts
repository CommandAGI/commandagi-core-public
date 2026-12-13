// Convolution with a long impulse response, with no latency. A response of N taps costs N multiplications a sample
// when done directly: two seconds of room is 96 000. Here the first 64 taps are done directly, and the rest in the
// frequency domain, in blocks: taps 64 to 1023 in blocks of 64, and the taps from 1024 on in blocks of 1024
// (Gardner, 1995). A block's result is ready one block late, and its taps start one block into the response, so each
// part arrives exactly on time.
import { fft, type Fft } from "../fft";

const HEAD = 64;
const LARGE = 1024;

/** Taps `[offset, offset + length)` of a response, convolved in blocks of `block` (uniform partitions). Its output
 *  is `block` samples late, which is where its first tap is. */
class Stage {
  private readonly size: number;
  private readonly plan: Fft;
  private readonly partsRe: Float64Array[] = [];
  private readonly partsIm: Float64Array[] = [];
  private readonly pastRe: Float64Array[] = [];
  private readonly pastIm: Float64Array[] = [];
  private newest = 0;
  private readonly input: Float64Array;
  private readonly out: Float64Array;
  private readonly workRe: Float64Array;
  private readonly workIm: Float64Array;
  private at = 0;

  constructor(
    taps: Float64Array,
    private readonly block: number,
  ) {
    this.size = 2 * block;
    this.plan = fft(this.size);
    const count = Math.ceil(taps.length / block);
    for (let p = 0; p < count; p++) {
      const re = new Float64Array(this.size);
      const im = new Float64Array(this.size);
      re.set(taps.subarray(p * block, Math.min(taps.length, (p + 1) * block)));
      this.plan.forward(re, im);
      this.partsRe.push(re);
      this.partsIm.push(im);
      this.pastRe.push(new Float64Array(this.size));
      this.pastIm.push(new Float64Array(this.size));
    }
    this.input = new Float64Array(this.size);
    this.out = new Float64Array(block);
    this.workRe = new Float64Array(this.size);
    this.workIm = new Float64Array(this.size);
  }

  tick(x: number): number {
    const y = this.out[this.at]!;
    this.input[this.block + this.at] = x;
    if (++this.at === this.block) {
      this.at = 0;
      this.transform();
    }
    return y;
  }

  private transform() {
    const { size, block, input, workRe, workIm } = this;
    const count = this.partsRe.length;
    this.newest = (this.newest + count - 1) % count;
    const re = this.pastRe[this.newest]!;
    const im = this.pastIm[this.newest]!;
    re.set(input);
    im.fill(0);
    this.plan.forward(re, im);
    workRe.fill(0);
    workIm.fill(0);
    // The input is real, so the upper half of each spectrum mirrors the lower: only the lower half is multiplied.
    const half = size / 2;
    for (let p = 0; p < count; p++) {
      const xr = this.pastRe[(this.newest + p) % count]!;
      const xi = this.pastIm[(this.newest + p) % count]!;
      const hr = this.partsRe[p]!;
      const hi = this.partsIm[p]!;
      for (let k = 0; k <= half; k++) {
        workRe[k] = workRe[k]! + xr[k]! * hr[k]! - xi[k]! * hi[k]!;
        workIm[k] = workIm[k]! + xr[k]! * hi[k]! + xi[k]! * hr[k]!;
      }
    }
    for (let k = 1; k < half; k++) {
      workRe[size - k] = workRe[k]!;
      workIm[size - k] = -workIm[k]!;
    }
    this.plan.inverse(workRe, workIm);
    // The second half of the result is free of the wrap-around of the first.
    for (let i = 0; i < block; i++) this.out[i] = workRe[block + i]!;
    input.copyWithin(0, block);
  }
}

/** One channel through one impulse response. */
export class Convolver {
  private readonly head: Float64Array;
  private readonly history: Float64Array;
  private at = 0;
  private readonly small: Stage | null;
  private readonly large: Stage | null;

  constructor(response: ArrayLike<number>) {
    const taps = Float64Array.from(response);
    this.head = taps.slice(0, HEAD);
    // Written twice, one length apart, so the newest HEAD samples are one straight run.
    this.history = new Float64Array(2 * HEAD);
    this.small = taps.length > HEAD ? new Stage(taps.slice(HEAD, LARGE), HEAD) : null;
    this.large = taps.length > LARGE ? new Stage(taps.slice(LARGE), LARGE) : null;
  }

  tick(x: number): number {
    const history = this.history;
    history[this.at] = x;
    history[this.at + HEAD] = x;
    this.at = (this.at + 1) % HEAD;
    const newest = this.at + HEAD - 1;
    const head = this.head;
    let y = 0;
    for (let k = 0; k < head.length; k++) y += head[k]! * history[newest - k]!;
    if (this.small) y += this.small.tick(x);
    if (this.large) y += this.large.tick(x);
    return y;
  }
}
