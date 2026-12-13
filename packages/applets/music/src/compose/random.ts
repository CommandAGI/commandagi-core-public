// Seeded randomness. A score's seed, a player's name and a purpose give one stream, so adding a player or a rule
// does not change the numbers another one draws.

/** A 32-bit hash of the parts (FNV-1a over their text). */
export function seedOf(...parts: (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const c of parts.join("\u0001")) {
    h ^= c.codePointAt(0)!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Numbers in [0, 1) (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `n` values of 1/f noise ("pink": equal power in each octave of period), with mean 0 and standard deviation 1.
 *  It is built in the frequency domain (power 1/f, random phases), so the slope of the spectrum is exact and not
 *  that of a filter's approximation. People's timing errors have this spectrum (Hennig et al. 2011): a late note is followed by more
 *  late notes, which white jitter never gives. */
export function pinkNoise(n: number, rand: () => number): number[] {
  if (n <= 0) return [];
  let size = 4;
  while (size < Math.max(n, 4)) size *= 2;
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let k = 1; k <= size / 2; k++) {
    const magnitude = 1 / Math.sqrt(k);
    const phase = 2 * Math.PI * rand();
    re[k] = magnitude * Math.cos(phase);
    im[k] = magnitude * Math.sin(phase);
    if (k < size / 2) {
      re[size - k] = re[k]!;
      im[size - k] = -im[k]!;
    } else im[k] = 0;
  }
  fft(re, im, true);
  const out = Array.from(re.slice(0, n));
  const mean = out.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(out.reduce((a, b) => a + (b - mean) ** 2, 0) / n) || 1;
  return out.map((v) => (v - mean) / sd);
}

/** An in-place radix-2 FFT. `inverse` leaves out the 1/n: the caller normalizes. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(angle * k);
        const wi = Math.sin(angle * k);
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b]! * wr - im[b]! * wi;
        const xi = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - xr;
        im[b] = im[a]! - xi;
        re[a] = re[a]! + xr;
        im[a] = im[a]! + xi;
      }
    }
  }
}
