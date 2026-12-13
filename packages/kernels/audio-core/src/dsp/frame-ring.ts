// A stereo record of the last frames an effect was given, kept by the performance's frame. A frame the effect was
// not given (its part slept, a cycle turned) reads as silence, never as whatever an older frame left in its place.
export class FrameRing {
  readonly left: Float64Array;
  readonly right: Float64Array;
  private readonly frames: Float64Array;
  private readonly mask: number;

  /** Holds at least `length` frames. */
  constructor(length: number) {
    let size = 8;
    while (size < length + 8) size <<= 1;
    this.mask = size - 1;
    this.left = new Float64Array(size);
    this.right = new Float64Array(size);
    this.frames = new Float64Array(size).fill(-1);
  }

  write(frame: number, left: number, right: number) {
    const i = frame & this.mask;
    this.left[i] = left;
    this.right[i] = right;
    this.frames[i] = frame;
  }

  /** The index of a frame that was written, or −1. */
  index(frame: number): number {
    const i = frame & this.mask;
    return this.frames[i] === frame ? i : -1;
  }

  /** Channel `c` at a fractional frame, read between its two neighbours. */
  read(c: 0 | 1, position: number): number {
    const ring = c === 0 ? this.left : this.right;
    const f0 = Math.floor(position);
    const i0 = this.index(f0);
    const a = i0 < 0 ? 0 : ring[i0]!;
    const frac = position - f0;
    if (frac === 0) return a;
    const i1 = this.index(f0 + 1);
    return a + frac * ((i1 < 0 ? 0 : ring[i1]!) - a);
  }
}
