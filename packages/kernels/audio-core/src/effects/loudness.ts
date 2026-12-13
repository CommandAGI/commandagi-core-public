// LOUDNESS (ITU-R BS.1770-4, EBU R 128): momentary, short-term and integrated LUFS, the loudness range (EBU Tech
// 3342), and the true peak in dBTP (the peak a converter reconstructs between the samples, measured at 4× the rate).
// Pure: samples in, numbers out. It is the one meter: the master chain reads it over a whole render
// (`measureLoudness`), and the studio's master strip feeds it 100 ms blocks from its tap (`LoudnessMeter`).
// This file imports nothing, so a page that only meters does not load the kernel.

/** One biquad section's coefficients (a0 normalised to 1). */
interface Section {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * The K-weighting filter at `rate`: the high shelf (+4 dB above about 1.5 kHz, the head) then the high pass (below
 * about 38 Hz), as BS.1770-4 gives them at 48 kHz, derived for any rate by the bilinear transform of their analogue
 * prototypes (the formulas of libebur128).
 */
export function kWeighting(rate: number): [Section, Section] {
  let f0 = 1681.974450955533;
  const G = 3.999843853973347;
  let Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / rate);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf: Section = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / rate);
  a0 = 1 + K / Q + K * K;
  const highPass: Section = { b0: 1, b1: -2, b2: 1, a1: (2 * (K * K - 1)) / a0, a2: (1 - K / Q + K * K) / a0 };
  return [shelf, highPass];
}

/** One channel's K-weighting with its state: a block in, the block's mean square out. */
class Channel {
  private s = [0, 0, 0, 0];
  constructor(private readonly f: [Section, Section]) {}
  meanSquare(x: Float32Array): number {
    const [a, b] = this.f;
    let [a1, a2, b1, b2] = this.s as [number, number, number, number];
    let sum = 0;
    for (let i = 0; i < x.length; i++) {
      // Direct form II, the two sections in series.
      const w = x[i]! - a.a1 * a1 - a.a2 * a2;
      const y = a.b0 * w + a.b1 * a1 + a.b2 * a2;
      a2 = a1;
      a1 = w;
      const v = y - b.a1 * b1 - b.a2 * b2;
      const z = b.b0 * v + b.b1 * b1 + b.b2 * b2;
      b2 = b1;
      b1 = v;
      sum += z * z;
    }
    this.s = [a1, a2, b1, b2];
    return x.length ? sum / x.length : 0;
  }
}

const lufs = (power: number) => (power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity);
const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// ── TRUE PEAK (BS.1770-4 annex 2) ───────────────────────────────────────────
// The peak a converter reconstructs between the samples, on the RAW signal (not the K-weighted one): a sample peak
// misses up to about 3 dB at an inter-sample peak. Four times the rate through a windowed-sinc interpolator: the
// coefficients of one phase are every fourth tap of the prototype, and each phase sums to 1 so a constant reads itself.
const OVERSAMPLE = 4;
const TAPS = 16;

/** The prototype's taps, split by phase: phase p's taps are h[p], h[p+4], h[p+8], … A windowed sinc to the input's
 *  Nyquist, so the baseband comes back as it was sampled between the samples. */
function interpolator(): Float64Array[] {
  const total = OVERSAMPLE * TAPS;
  const mid = (total - 1) / 2;
  const raw = new Float64Array(total);
  for (let i = 0; i < total; i++) {
    const t = (i - mid) / OVERSAMPLE;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    raw[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (total - 1))); // Hamming
  }
  const out: Float64Array[] = [];
  for (let p = 0; p < OVERSAMPLE; p++) {
    const c = new Float64Array(TAPS);
    let sum = 0;
    for (let q = 0; q < TAPS; q++) sum += c[q] = raw[p + OVERSAMPLE * q]!;
    for (let q = 0; q < TAPS; q++) c[q]! /= sum;
    out.push(c);
  }
  return out;
}

/** The coefficients, made once: every channel of every meter reads the same table. */
const PHASES = interpolator();

/** No value between the samples is more than this factor above the largest of the 16 samples around it. */
export const TRUE_PEAK_BOUND = Math.max(...PHASES.map((c) => c.reduce((a, v) => a + Math.abs(v), 0)));

/** The values a step of `TruePeakStream` returns are between the samples 8 and 7 steps before it. */
export const TRUE_PEAK_LAG = 8;

/** One channel's values between the samples, one step per sample: what a limiter reads so that it holds the same
 *  true peak the meter reads. */
export class TruePeakStream {
  private readonly ring = new Float64Array(2 * TAPS);
  private at = 0;
  /** Takes sample n. Returns the largest magnitude between samples n − 8 and n − 7, or 0 without the work when
   *  `measure` is false (the caller knows the samples around are too small to matter). */
  push(x: number, measure = true): number {
    this.ring[this.at] = x;
    this.ring[this.at + TAPS] = x;
    this.at = (this.at + 1) % TAPS;
    if (!measure) return 0;
    const newest = this.at + TAPS - 1;
    let max = 0;
    for (let p = 0; p < OVERSAMPLE; p++) {
      const c = PHASES[p]!;
      let y = 0;
      for (let q = 0; q < TAPS; q++) y += c[q]! * this.ring[newest - q]!;
      const a = y < 0 ? -y : y;
      if (a > max) max = a;
    }
    return max;
  }
}

/** One channel's true peak over the blocks pushed so far, carrying the last taps into the next block. */
class TruePeak {
  private carry = new Float32Array(TAPS - 1);
  /** This block's highest value, at or between its samples. `floor`: a block whose samples stay below it is not
   *  interpolated, because no inter-sample peak of a band-limited signal rises more than about 1.5× above its
   *  samples. */
  peak(block: Float32Array, floor: number): number {
    const x = new Float32Array(this.carry.length + block.length);
    x.set(this.carry);
    x.set(block, this.carry.length);
    // A value at a sample is a value of the signal too: the reading is never under the sample peak.
    let max = 0;
    for (let i = 0; i < block.length; i++) {
      const a = Math.abs(block[i]!);
      if (a > max) max = a;
    }
    if (max >= floor) {
      // Start where the whole kernel lies in `x`: the positions over the carry were measured by the last block.
      for (let m = this.carry.length; m < x.length; m++) {
        for (let p = 0; p < OVERSAMPLE; p++) {
          const c = PHASES[p]!;
          let y = 0;
          for (let q = 0; q < TAPS; q++) {
            const i = m - q;
            if (i >= 0) y += c[q]! * x[i]!;
          }
          const a = y < 0 ? -y : y;
          if (a > max) max = a;
        }
      }
    }
    this.carry = x.slice(x.length - this.carry.length);
    return max;
  }
}

export interface LoudnessReading {
  /** Over the last 400 ms. */
  momentary: number;
  /** Over the last 3 s. */
  shortTerm: number;
  /** Since the meter was reset, gated (−70 LUFS absolute, then −10 LU relative). */
  integrated: number;
  /** The highest true peak since the meter was reset, in dBTP: 0 is full scale, and above it an inter-sample over. */
  truePeak: number;
}

/**
 * A loudness meter of a stereo (or mono) signal fed in 100 ms blocks. The left and right channels weigh 1 each
 * (BS.1770's weights for the front pair); a mono signal counts once.
 */
export class LoudnessMeter {
  private channels: Channel[] = [];
  /** Each 100 ms block's channel-summed mean square, newest last (as many as the 3 s window needs). */
  private recent: number[] = [];
  /** The power of every 400 ms window so far (windows overlap by 75 %: one per 100 ms). They are the gating blocks. */
  private gating: number[] = [];
  /** The power of every 3 s window so far, one per 100 ms. */
  private short: number[] = [];
  /** Each channel's true-peak meter. */
  private truePeaks: TruePeak[] = [];
  /** The highest true peak (linear) since reset. */
  private peak = 0;

  /** `peaks` false: the true peak is not measured (it is most of the work, and a caller may want loudness alone). */
  constructor(
    readonly rate: number,
    private readonly peaks = true,
  ) {}

  reset(): void {
    this.channels = [];
    this.recent = [];
    this.gating = [];
    this.short = [];
    this.truePeaks = [];
    this.peak = 0;
  }

  /** One 100 ms block of each channel's samples. */
  push(block: readonly Float32Array[]): void {
    while (this.channels.length < block.length) this.channels.push(new Channel(kWeighting(this.rate)));
    let z = 0;
    block.forEach((x, i) => (z += this.channels[i]!.meanSquare(x)));
    this.pushPeak(block);
    this.recent.push(z);
    if (this.recent.length > 30) this.recent.shift();
    if (this.recent.length >= 4) this.gating.push(mean(this.recent.slice(-4)));
    if (this.recent.length >= 30) this.short.push(mean(this.recent));
  }

  /** Samples that count for the true peak only: the end of a file that is shorter than one block. */
  pushPeak(block: readonly Float32Array[]): void {
    if (!this.peaks) return;
    while (this.truePeaks.length < block.length) this.truePeaks.push(new TruePeak());
    block.forEach((x, i) => {
      // Half the peak so far is below any inter-sample peak this block could hold, so a quiet passage costs the
      // interpolation nothing (its samples still feed the next block's filter).
      const p = this.truePeaks[i]!.peak(x, this.peak / 2);
      if (p > this.peak) this.peak = p;
    });
  }

  reading(): LoudnessReading {
    const momentary = this.recent.length >= 4 ? lufs(mean(this.recent.slice(-4))) : -Infinity;
    const shortTerm = this.recent.length >= 30 ? lufs(mean(this.recent)) : -Infinity;
    const loud = this.gating.filter((p) => lufs(p) > -70);
    const relative = lufs(mean(loud)) - 10;
    const gated = loud.filter((p) => lufs(p) > relative);
    const truePeak = this.peak > 0 ? 20 * Math.log10(this.peak) : -Infinity;
    return { momentary, shortTerm, integrated: gated.length ? lufs(mean(gated)) : -Infinity, truePeak };
  }

  /** The momentary and the short-term loudness of every 100 ms so far, in LUFS, from the first full window. */
  history(): { momentary: Float32Array; shortTerm: Float32Array } {
    return { momentary: Float32Array.from(this.gating, lufs), shortTerm: Float32Array.from(this.short, lufs) };
  }

  /**
   * The loudness range in LU (EBU Tech 3342): the spread of the short-term loudness, from its 10th to its 95th
   * percentile, of the windows above −70 LUFS and no more than 20 LU under their mean. 0 with too little sound.
   */
  range(): number {
    const loud = this.short.filter((p) => lufs(p) > -70);
    if (!loud.length) return 0;
    const relative = lufs(mean(loud)) - 20;
    const kept = loud.map(lufs).filter((l) => l > relative).sort((a, b) => a - b);
    if (kept.length < 2) return 0;
    const at = (share: number) => kept[Math.round((kept.length - 1) * share)]!;
    return at(0.95) - at(0.1);
  }
}

export interface Loudness {
  /** Integrated loudness, LUFS. −Infinity for silence and for less than 400 ms of sound. */
  lufs: number;
  /** dBTP. −Infinity for silence. */
  truePeakDb: number;
  /** LUFS of every 3 s window, one per 100 ms. */
  shortTerm: Float32Array;
  /** LUFS of every 400 ms window, one per 100 ms. */
  momentary: Float32Array;
  /** Loudness range, LU. */
  lra: number;
}

/** The loudness of a whole recording (mono or stereo). `peaks` false leaves the true peak out (−Infinity). */
export function measureLoudness(pcm: { sampleRate: number; channels: Float32Array[] }, peaks = true): Loudness {
  const meter = new LoudnessMeter(pcm.sampleRate, peaks);
  const block = Math.round(pcm.sampleRate / 10);
  const frames = pcm.channels[0]?.length ?? 0;
  let at = 0;
  for (; at + block <= frames; at += block) meter.push(pcm.channels.map((c) => c.subarray(at, at + block)));
  if (at < frames) meter.pushPeak(pcm.channels.map((c) => c.subarray(at, frames)));
  const reading = meter.reading();
  return { lufs: reading.integrated, truePeakDb: reading.truePeak, ...meter.history(), lra: meter.range() };
}
