// The Fourier transform every spectral part of the kernel uses (analysis, convolution, spectral synthesis).

export interface Fft {
  size: number;
  /** In place, complex. */
  forward(re: Float32Array | Float64Array, im: Float32Array | Float64Array): void;
  inverse(re: Float32Array | Float64Array, im: Float32Array | Float64Array): void;
}

const plans = new Map<number, Fft>();

/** A radix-2 transform of `size` points (a power of two). Plans are kept: ask for one as often as you like. */
export function fft(size: number): Fft {
  const kept = plans.get(size);
  if (kept) return kept;
  if (size < 2 || (size & (size - 1)) !== 0) throw new Error(`fft size ${size} is not a power of two`);
  const bits = Math.log2(size);
  const reverse = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >>> b) & 1) << (bits - 1 - b);
    reverse[i] = r;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size);
    sin[i] = Math.sin((2 * Math.PI * i) / size);
  }
  const run = (re: Float32Array | Float64Array, im: Float32Array | Float64Array, sign: number) => {
    for (let i = 0; i < size; i++) {
      const j = reverse[i]!;
      if (j > i) {
        const tr = re[i]!;
        re[i] = re[j]!;
        re[j] = tr;
        const ti = im[i]!;
        im[i] = im[j]!;
        im[j] = ti;
      }
    }
    for (let half = 1; half < size; half <<= 1) {
      const step = size / (half << 1);
      for (let start = 0; start < size; start += half << 1) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step]!;
          const wi = sign * sin[k * step]!;
          const a = start + k;
          const b = a + half;
          const xr = re[b]! * wr - im[b]! * wi;
          const xi = re[b]! * wi + im[b]! * wr;
          re[b] = re[a]! - xr;
          im[b] = im[a]! - xi;
          re[a] = re[a]! + xr;
          im[a] = im[a]! + xi;
        }
      }
    }
  };
  const plan: Fft = {
    size,
    forward: (re, im) => run(re, im, -1),
    inverse: (re, im) => {
      run(re, im, 1);
      for (let i = 0; i < size; i++) {
        re[i] = re[i]! / size;
        im[i] = im[i]! / size;
      }
    },
  };
  plans.set(size, plan);
  return plan;
}

export const nextPowerOfTwo = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));

export type WindowName = "hann" | "hamming" | "blackman" | "blackmanHarris" | "rectangular";

/** A periodic window (the form an overlap-add needs). */
export function window(name: WindowName, size: number): Float64Array {
  const w = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    const x = (2 * Math.PI * i) / size;
    w[i] =
      name === "hann" ? 0.5 - 0.5 * Math.cos(x)
      : name === "hamming" ? 0.54 - 0.46 * Math.cos(x)
      : name === "blackman" ? 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x)
      : name === "blackmanHarris" ? 0.35875 - 0.48829 * Math.cos(x) + 0.14128 * Math.cos(2 * x) - 0.01168 * Math.cos(3 * x)
      : 1;
  }
  return w;
}
