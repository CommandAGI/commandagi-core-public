// Band-limited reading of recorded sound at any position and rate: a Kaiser-windowed sinc, kept as a table.

const PHASES = 512;

const tables = new Map<number, Float32Array>();

function bessel0(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; k < 40; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

function sinc(zeros: number): Float32Array {
  const kept = tables.get(zeros);
  if (kept) return kept;
  const beta = 9;
  const n = zeros * PHASES;
  const table = new Float32Array(n + 2);
  for (let i = 0; i <= n; i++) {
    const x = i / PHASES;
    const s = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    table[i] = s * (bessel0(beta * Math.sqrt(1 - (x / zeros) ** 2)) / bessel0(beta));
  }
  tables.set(zeros, table);
  return table;
}

/** The value of `source` at the fractional index `position`. `scale` (0..1] lowers the cut-off for a read faster
 *  than the source's rate (scale = 1 / step). `zeros` is the zero crossings on each side: 16 for a file read once,
 *  8 for a voice that plays in real time. With a loop, an index past `loopEnd` reads from `loopStart` on. */
export function readSinc(source: Float32Array, position: number, scale = 1, zeros = 16, loopStart = -1, loopEnd = -1): number {
  const table = sinc(zeros);
  const base = Math.floor(position);
  const reach = Math.ceil(zeros / scale);
  const length = source.length;
  const loop = loopEnd > loopStart && loopStart >= 0 ? loopEnd - loopStart : 0;
  const end = zeros * PHASES;
  let sum = 0;
  for (let j = base - reach + 1; j <= base + reach; j++) {
    let at = j;
    if (loop > 0 && at >= loopEnd) at = loopStart + ((at - loopStart) % loop);
    if (at < 0 || at >= length) continue;
    const x = Math.abs(j - position) * scale * PHASES;
    const i = x | 0;
    if (i >= end) continue;
    const lower = table[i]!;
    sum += source[at]! * (lower + (table[i + 1]! - lower) * (x - i));
  }
  return sum * scale;
}

/** One channel at another sample rate. */
export function resample(source: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return source;
  const step = fromRate / toRate;
  const out = new Float32Array(Math.ceil(source.length / step));
  const scale = Math.min(1, toRate / fromRate);
  for (let i = 0; i < out.length; i++) out[i] = readSinc(source, i * step, scale);
  return out;
}
