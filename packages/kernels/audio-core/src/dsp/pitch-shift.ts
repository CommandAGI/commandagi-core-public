// Pitch and time, streaming: a phase vocoder that stretches time (and with a resampler after it, shifts pitch), a
// running fundamental tracker (YIN), and a pitch-synchronous overlap-add (PSOLA) for a monophonic line.
//
// Rule: every decision is taken on the count of samples pushed, never on a block's edge, so a caller's block size
// never changes a sample. Each class takes one frame at a time.
import { fft, nextPowerOfTwo, window as makeWindow } from "../fft";

const TWO_PI = 2 * Math.PI;
const princarg = (p: number) => p - TWO_PI * Math.round(p / TWO_PI);

// ---------------------------------------------------------------------------------------------------------------
// A windowed-sinc reader (Kaiser, 8 zero crossings each side), from a table.

const ZEROS = 8;
const STEPS = 512;
function bessel0(x: number) {
  let sum = 1, term = 1;
  for (let k = 1; k < 30; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}
const SINC = (() => {
  const beta = 8;
  const table = new Float64Array(ZEROS * STEPS + 2);
  const norm = bessel0(beta);
  for (let i = 0; i < table.length; i++) {
    const x = i / STEPS;
    if (x >= ZEROS) continue;
    const s = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    table[i] = (s * bessel0(beta * Math.sqrt(1 - (x / ZEROS) ** 2))) / norm;
  }
  return table;
})();

/** The sample of a ring at a fractional position, low-passed at `scale` of the Nyquist frequency (1: none). */
function readRing(ring: Float64Array, mask: number, position: number, scale: number): number {
  const base = Math.floor(position);
  const reach = Math.ceil(ZEROS / scale);
  let sum = 0;
  for (let k = base - reach + 1; k <= base + reach; k++) {
    const x = Math.abs(k - position) * scale * STEPS;
    if (x >= ZEROS * STEPS) continue;
    const i = Math.floor(x);
    const f = x - i;
    sum += ring[k & mask]! * (SINC[i]! + f * (SINC[i + 1]! - SINC[i]!));
  }
  return sum * scale;
}

// ---------------------------------------------------------------------------------------------------------------
// The phase vocoder (Laroche & Dolson, 1999): frames of 2048 samples, read every `hop / ratio` samples and written
// every `hop`, so the stretched sound S is `ratio` times as long. Each frame's peaks keep their own frequency (the
// phase advances by the frequency measured between two frames) and the bins around a peak keep their phases
// against it (identity phase locking), so a partial stays one sinusoid. Two channels share one transform.

export interface StretchOptions {
  /** Frame length. Default 2048. */
  size?: number;
  /** When set, the frame's spectral envelope is moved so that, after the stretched sound is read `formant` times
   *  faster, the envelope is where it was: a pitch shift that keeps the formants. */
  formant?: number;
}

export class PvStretch {
  readonly size: number;
  /** Samples of S between two frames. */
  readonly hop: number;
  private readonly analysisHop: number;
  private readonly win: Float64Array;
  private readonly norm: number;
  private readonly inRing: Float64Array[];
  private readonly inMask: number;
  /** The stretched sound, per channel. */
  readonly out: Float64Array[];
  readonly outMask: number;
  private received = 0;
  private frame = 0;
  private lastCenter = 0;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly mag: Float64Array[];
  private readonly phase: Float64Array[];
  private readonly prevPhase: Float64Array[];
  private readonly synth: Float64Array[];
  private readonly isPeak: Uint8Array;
  private readonly peaks: Int32Array;
  private readonly locked: Float64Array;
  private readonly formant: number;
  private readonly lifter: number;
  private readonly env: Float64Array[];
  private released = -Infinity;

  constructor(
    readonly ratio: number,
    readonly channels: 1 | 2,
    options: StretchOptions = {},
    sampleRate = 48000,
  ) {
    const n = (this.size = options.size ?? 2048);
    this.hop = ratio < 0.5 ? n / 8 : n / 4;
    this.analysisHop = this.hop / ratio;
    this.win = makeWindow("hann", n);
    // The windows squared, laid every `hop`, sum to 0.375 n / hop.
    this.norm = this.hop / (0.375 * n);
    const bins = n / 2 + 1;
    this.inMask = nextPowerOfTwo(2 * n + 2 * this.analysisHop + 64) - 1;
    this.outMask = nextPowerOfTwo(4 * n + 4 * this.hop + 64 * Math.max(1, ratio)) - 1;
    const per = <T>(make: () => T) => Array.from({ length: channels }, make);
    this.inRing = per(() => new Float64Array(this.inMask + 1));
    this.out = per(() => new Float64Array(this.outMask + 1));
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.mag = per(() => new Float64Array(bins));
    this.phase = per(() => new Float64Array(bins));
    this.prevPhase = per(() => new Float64Array(bins));
    this.synth = per(() => new Float64Array(bins));
    this.env = per(() => new Float64Array(n));
    this.isPeak = new Uint8Array(bins);
    this.peaks = new Int32Array(bins);
    this.locked = new Float64Array(bins);
    this.formant = options.formant ?? 0;
    // The curve through the peaks has no harmonic ripple to smooth away: a cut at 5 ms keeps detail of about 200 Hz.
    this.lifter = Math.max(8, Math.round(0.005 * sampleRate));
  }

  /** Positions of S under this are final: no frame still to come writes there. */
  get finalBefore(): number {
    return this.frame * this.hop - this.size / 2;
  }

  /** Takes one frame (one sample per channel) and makes every frame whose input is now complete. */
  push(left: number, right = 0) {
    const at = this.received & this.inMask;
    this.inRing[0]![at] = left;
    if (this.channels === 2) this.inRing[1]![at] = right;
    this.received++;
    for (;;) {
      const center = Math.round(this.frame * this.analysisHop);
      if (center + this.size / 2 > this.received) break;
      this.make(center);
      this.lastCenter = center;
      this.frame++;
    }
  }

  /** Zeroes S before `position` (a reader is done with it). */
  release(position: number) {
    const from = Math.max(this.released, position - this.outMask);
    for (let m = Math.ceil(from); m < position; m++) for (const ring of this.out) ring[m & this.outMask] = 0;
    this.released = Math.max(this.released, position);
  }

  private make(center: number) {
    const n = this.size, half = n / 2, bins = half + 1;
    const { re, im, win } = this;
    const start = center - half;
    for (let i = 0; i < n; i++) {
      const k = start + i;
      const ok = k >= 0 && k < this.received;
      re[i] = ok ? this.inRing[0]![k & this.inMask]! * win[i]! : 0;
      im[i] = ok && this.channels === 2 ? this.inRing[1]![k & this.inMask]! * win[i]! : 0;
    }
    const plan = fft(n);
    plan.forward(re, im);
    // Two real spectra out of one complex one.
    for (let k = 0; k < bins; k++) {
      const j = (n - k) & (n - 1);
      const lr = (re[k]! + re[j]!) / 2, li = (im[k]! - im[j]!) / 2;
      this.mag[0]![k] = Math.hypot(lr, li);
      this.phase[0]![k] = Math.atan2(li, lr);
      if (this.channels === 2) {
        const rr = (im[k]! + im[j]!) / 2, ri = -(re[k]! - re[j]!) / 2;
        this.mag[1]![k] = Math.hypot(rr, ri);
        this.phase[1]![k] = Math.atan2(ri, rr);
      }
    }
    const step = center - this.lastCenter;
    for (let c = 0; c < this.channels; c++) this.lock(c, step);
    if (this.formant > 0) this.envelopes();
    // Back to one complex spectrum: Y = YL + j YR.
    for (let k = 0; k < bins; k++) {
      let a = 0, b = 0, cr = 0, d = 0;
      for (let c = 0; c < this.channels; c++) {
        let m = this.mag[c]![k]!;
        if (this.formant > 0) m *= this.correction(c, k);
        let x = m * Math.cos(this.synth[c]![k]!), y = m * Math.sin(this.synth[c]![k]!);
        if (k === 0 || k === half) y = 0;
        if (c === 0) (a = x), (b = y);
        else (cr = x), (d = y);
      }
      re[k] = a - d;
      im[k] = b + cr;
      if (k > 0 && k < half) {
        re[n - k] = a + d;
        im[n - k] = cr - b;
      }
    }
    plan.inverse(re, im);
    const base = this.frame * this.hop - half;
    for (let c = 0; c < this.channels; c++) {
      const ring = this.out[c]!, src = c === 0 ? re : im;
      for (let i = 0; i < n; i++) { const at = (base + i) & this.outMask; ring[at] = ring[at]! + src[i]! * win[i]! * this.norm; }
    }
  }

  /** The synthesis phases of one channel's frame: peaks advance by their measured frequency, and the bins of a
   *  peak's region keep their analysis phase against it. */
  private lock(c: number, step: number) {
    const n = this.size, bins = n / 2 + 1;
    const mag = this.mag[c]!, phase = this.phase[c]!, prev = this.prevPhase[c]!, synth = this.synth[c]!;
    if (this.frame === 0) {
      synth.set(phase);
      prev.set(phase);
      return;
    }
    const peak = this.isPeak;
    peak.fill(0);
    let count = 0;
    for (let k = 2; k < bins - 2; k++) {
      const m = mag[k]!;
      if (m > mag[k - 1]! && m >= mag[k + 1]! && m > mag[k - 2]! && m >= mag[k + 2]! && m > 0) {
        peak[k] = 1;
        count++;
      }
    }
    const advance = (k: number) => {
      const expected = (TWO_PI * k * step) / n;
      const w = (TWO_PI * k) / n + princarg(phase[k]! - prev[k]! - expected) / step;
      return synth[k]! + this.hop * w;
    };
    if (count === 0) {
      for (let k = 0; k < bins; k++) synth[k] = princarg(advance(k));
    } else {
      // Each bin goes with its nearest peak (the boundary is midway).
      const peaks = this.peaks, locked = this.locked;
      let count2 = 0;
      for (let k = 0; k < bins; k++) if (peak[k]) peaks[count2++] = k;
      for (let p = 0; p < count2; p++) locked[p] = advance(peaks[p]!);
      let p = 0;
      for (let k = 0; k < bins; k++) {
        while (p + 1 < count2 && Math.abs(peaks[p + 1]! - k) < Math.abs(peaks[p]! - k)) p++;
        synth[k] = princarg(locked[p]! + phase[k]! - phase[peaks[p]!]!);
      }
    }
    prev.set(phase);
  }

  /** The log magnitude through the spectrum's peaks (each the largest within 3 bins), straight between them: the
   *  envelope a harmonic sound's partials sample, with none of the valleys between them. */
  private peakCurve(mag: Float64Array, into: Float64Array) {
    const half = this.size / 2;
    let last = -1, lastLog = 0;
    for (let k = 0; k <= half; k++) {
      const m = mag[k]!;
      let top = m > 0;
      for (let j = Math.max(0, k - 3); top && j <= Math.min(half, k + 3); j++) if (j !== k && (mag[j]! > m || (mag[j]! === m && j < k))) top = false;
      if (!top) continue;
      const log = Math.log(m + 1e-9);
      if (last < 0) for (let j = 0; j < k; j++) into[j] = log;
      else for (let j = last + 1; j < k; j++) into[j] = lastLog + ((log - lastLog) * (j - last)) / (k - last);
      into[k] = log;
      last = k;
      lastLog = log;
    }
    if (last < 0) into.fill(Math.log(1e-9), 0, half + 1);
    else for (let j = last + 1; j <= half; j++) into[j] = lastLog;
  }

  /** Each channel's log spectral envelope: the curve through its peaks, smoothed by the real cepstrum cut at
   *  `lifter` (two channels in one transform). */
  private envelopes() {
    const n = this.size, half = n / 2;
    const { re, im } = this;
    this.peakCurve(this.mag[0]!, this.env[0]!);
    if (this.channels === 2) this.peakCurve(this.mag[1]!, this.env[1]!);
    for (let k = 0; k <= half; k++) {
      const l = this.env[0]![k]!;
      const r = this.channels === 2 ? this.env[1]![k]! : 0;
      re[k] = l;
      im[k] = r;
      if (k > 0 && k < half) {
        re[n - k] = l;
        im[n - k] = r;
      }
    }
    const plan = fft(n);
    plan.inverse(re, im);
    const q = this.lifter;
    for (let i = 0; i < n; i++) {
      const d = Math.min(i, n - i);
      // A half-cosine taper over the last quarter of the kept quefrencies.
      const g = d <= q * 0.75 ? 1 : d >= q ? 0 : 0.5 + 0.5 * Math.cos((Math.PI * (d - q * 0.75)) / (q * 0.25));
      re[i] = re[i]! * g;
      im[i] = im[i]! * g;
    }
    plan.forward(re, im);
    for (let k = 0; k <= half; k++) {
      this.env[0]![k] = re[k]!;
      if (this.channels === 2) this.env[1]![k] = im[k]!;
    }
  }

  /** The gain that puts the envelope at bin `k * formant` back on bin `k`. */
  private correction(c: number, k: number): number {
    const env = this.env[c]!, half = this.size / 2;
    const at = Math.min(half, k * this.formant);
    const i = Math.min(half - 1, Math.floor(at));
    const f = at - i;
    const target = env[i]! + f * (env[i + 1]! - env[i]!);
    return Math.min(1000, Math.exp(target - env[k]!));
  }
}

/** A pitch shifter: the phase vocoder's stretch by `ratio`, read `ratio` times faster through a windowed sinc. */
export class VocoderShift {
  readonly latency: number;
  private readonly stretch: PvStretch;
  private readonly reach: number;
  private readonly scale: number;
  private count = 0;

  constructor(
    readonly ratio: number,
    channels: 1 | 2,
    formant: boolean,
    sampleRate: number,
  ) {
    this.stretch = new PvStretch(ratio, channels, formant ? { formant: ratio } : {}, sampleRate);
    this.scale = Math.min(1, 1 / ratio);
    this.reach = Math.ceil(ZEROS / this.scale) + 1;
    const half = this.stretch.size / 2;
    this.latency = Math.ceil((this.reach + half) / ratio + half);
  }

  /** One frame in; the frame of `latency` frames ago out, into `out[0]` (and `out[1]`). */
  tick(left: number, right: number, out: Float64Array) {
    const s = this.stretch;
    s.push(left, right);
    const n = this.count++ - this.latency;
    if (n < 0) {
      out[0] = out[1] = 0;
      return;
    }
    const position = n * this.ratio;
    for (let c = 0; c < s.channels; c++) out[c] = readRing(s.out[c]!, s.outMask, position, this.scale);
    s.release(Math.floor(position) - this.reach);
  }
}

/** The whole sound stretched `ratio` times longer at its pitch, by the phase vocoder: `round(length * ratio)`
 *  samples. */
export function pvStretch(x: Float32Array, ratio: number, sampleRate: number): Float32Array {
  const s = new PvStretch(ratio, 1, {}, sampleRate);
  const length = Math.round(x.length * ratio);
  const out = new Float32Array(length);
  let written = 0;
  const take = () => {
    const final = Math.min(length, Math.floor(s.finalBefore));
    for (; written < final; written++) out[written] = s.out[0]![written & s.outMask]!;
    s.release(written);
  };
  for (let i = 0; i < x.length; i++) {
    s.push(x[i]!);
    take();
  }
  // Silence after the end, until the last frame that holds the sound is made.
  while (written < length) {
    s.push(0);
    take();
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The fundamental, as it is played: YIN (de Cheveigné & Kawahara, 2002) on the last window, every `hop` samples.
// The difference function's cross term is one transform.

export class F0Tracker {
  readonly minLag: number;
  readonly maxLag: number;
  readonly hop: number;
  private readonly window: number;
  private readonly ring: Float64Array;
  private readonly mask: number;
  private readonly n: number;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly d: Float64Array;
  private readonly prefix: Float64Array;
  private count = 0;
  /** Each estimate's centre and period (0: unvoiced), oldest first, a few hundred kept. */
  private readonly centers: Float64Array;
  private readonly periods: Float64Array;
  private made = 0;

  constructor(
    readonly sampleRate: number,
    minHz = 70,
    maxHz = 1200,
    window = 1024,
    hop = 256,
  ) {
    this.minLag = Math.max(2, Math.floor(sampleRate / maxHz));
    this.maxLag = Math.ceil(sampleRate / minHz);
    this.window = window;
    this.hop = hop;
    this.n = nextPowerOfTwo(window + this.maxLag + 1);
    this.mask = nextPowerOfTwo(this.n * 2) - 1;
    this.ring = new Float64Array(this.mask + 1);
    this.re = new Float64Array(this.n);
    this.im = new Float64Array(this.n);
    this.d = new Float64Array(this.maxLag + 2);
    this.prefix = new Float64Array(window + this.maxLag + 2);
    this.centers = new Float64Array(512);
    this.periods = new Float64Array(512);
  }

  push(x: number) {
    this.ring[this.count & this.mask] = x;
    this.count++;
    const span = this.window + this.maxLag + 1;
    if (this.count % this.hop === 0 && this.count >= span) this.estimate(this.count - span);
  }

  /** The period in samples at the estimate nearest `position` (the latest one when it is ahead), 0 when unvoiced
   *  or when none is made yet. */
  periodAt(position: number): number {
    if (this.made === 0) return 0;
    const last = this.made - 1;
    const first = Math.max(0, this.made - this.centers.length);
    const c0 = this.centers[first % this.centers.length]!;
    let e = Math.round((position - c0) / this.hop) + first;
    e = Math.max(first, Math.min(last, e));
    return this.periods[e % this.periods.length]!;
  }

  private estimate(start: number) {
    const { re, im, d, window: w, maxLag } = this;
    const n = this.n;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < w + maxLag + 1; i++) {
      const x = this.ring[(start + i) & this.mask]!;
      if (i < w) re[i] = x;
      im[i] = x;
    }
    // Squares for the energy terms.
    let ea = 0;
    for (let i = 0; i < w; i++) ea += re[i]! * re[i]!;
    const prefix = this.prefix;
    for (let i = 0; i < w + maxLag + 1; i++) prefix[i + 1] = prefix[i]! + im[i]! * im[i]!;
    const plan = fft(n);
    plan.forward(re, im);
    // a = real part's signal, b = imaginary part's: A(k) and B(k) from Z, then conj(A) * B.
    for (let k = 0; k <= n / 2; k++) {
      const j = (n - k) & (n - 1);
      const ar = (re[k]! + re[j]!) / 2, ai = (im[k]! - im[j]!) / 2;
      const br = (im[k]! + im[j]!) / 2, bi = -(re[k]! - re[j]!) / 2;
      const cr = ar * br + ai * bi, ci = ar * bi - ai * br;
      re[k] = cr;
      im[k] = ci;
      if (k > 0 && k < n / 2) {
        re[j] = cr;
        im[j] = -ci;
      }
    }
    plan.inverse(re, im);
    const center = start + (w + maxLag + 1) / 2;
    const slot = this.made % this.centers.length;
    this.centers[slot] = center;
    this.made++;
    if (ea < w * 1e-8) {
      this.periods[slot] = 0;
      return;
    }
    d[0] = 1;
    let sum = 0;
    for (let tau = 1; tau <= maxLag + 1; tau++) {
      const diff = ea + (prefix[tau + w]! - prefix[tau]!) - 2 * re[tau]!;
      sum += diff;
      d[tau] = sum > 0 ? (diff * tau) / sum : 1;
    }
    let best = -1;
    for (let tau = this.minLag; tau <= maxLag; tau++) {
      if (d[tau]! < 0.15) {
        while (tau + 1 <= maxLag && d[tau + 1]! < d[tau]!) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      let low = Infinity;
      for (let tau = this.minLag; tau <= maxLag; tau++) if (d[tau]! < low) (low = d[tau]!), (best = tau);
      if (low > 0.35) best = -1;
    }
    if (best < 0) {
      this.periods[slot] = 0;
      return;
    }
    const a = d[best - 1]!, b = d[best]!, c = d[best + 1]!;
    const curve = a - 2 * b + c;
    this.periods[slot] = best + (curve > 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * curve))) : 0);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// PSOLA: grains two periods long, taken at marks one period apart in the input, laid one period / ratio apart in
// the output. A monophonic line keeps its formants (each grain is one pulse of its source), and the latency is
// 2.5 of the longest period. Several voices share the analysis (a harmonizer).

export class Psola {
  readonly latency: number;
  readonly tracker: F0Tracker;
  private readonly channels: number;
  private readonly inRing: Float64Array[];
  private readonly outRing: Float64Array[][];
  private readonly mask: number;
  private readonly marks: Float64Array;
  private readonly markPeriods: Float64Array;
  private markCount = 0;
  private readonly synth: Float64Array;
  private readonly nearest: Int32Array;
  private readonly unvoiced: number;
  private count = 0;

  /** `ratio(voice, hz, position)`: the pitch factor of a voice's grain at a mark whose fundamental is `hz` (0:
   *  unvoiced, when the factor is 1 whatever it answers). */
  constructor(
    sampleRate: number,
    channels: 1 | 2,
    readonly voices: number,
    private readonly ratio: (voice: number, hz: number, position: number) => number,
    minHz = 70,
  ) {
    this.channels = channels;
    this.tracker = new F0Tracker(sampleRate, minHz);
    const longest = this.tracker.maxLag;
    this.latency = Math.ceil(2.5 * longest) + this.tracker.hop;
    this.unvoiced = Math.round(0.005 * sampleRate);
    this.mask = nextPowerOfTwo(4 * (this.latency + longest) + 64) - 1;
    this.inRing = Array.from({ length: channels }, () => new Float64Array(this.mask + 1));
    this.outRing = Array.from({ length: voices }, () => Array.from({ length: channels }, () => new Float64Array(this.mask + 1)));
    this.marks = new Float64Array(1024);
    this.markPeriods = new Float64Array(1024);
    this.synth = new Float64Array(voices);
    this.nearest = new Int32Array(voices);
  }

  private period(position: number) {
    return this.tracker.periodAt(position);
  }

  private mark(i: number) {
    return this.marks[i & 1023]!;
  }

  /** One frame in; each voice's frame of `latency` frames ago out, at `out[voice * channels + channel]`. */
  tick(left: number, right: number, out: Float64Array) {
    const at = this.count & this.mask;
    this.inRing[0]![at] = left;
    if (this.channels === 2) this.inRing[1]![at] = right;
    this.tracker.push(this.channels === 2 ? 0.5 * (left + right) : left);
    const n = this.count - this.latency;
    this.count++;
    const longest = this.tracker.maxLag;
    for (let v = 0; v < this.voices; v++) {
      while (this.synth[v]! <= n + longest) this.grain(v);
    }
    for (let v = 0; v < this.voices; v++) {
      for (let c = 0; c < this.channels; c++) {
        const ring = this.outRing[v]![c]!;
        const k = n & this.mask;
        out[v * this.channels + c] = n >= 0 ? ring[k]! : 0;
        if (n >= 0) ring[k] = 0;
      }
    }
  }

  private grain(v: number) {
    const s = this.synth[v]!;
    // Marks one period apart, up to past this grain.
    while (this.markCount === 0 || this.mark(this.markCount - 1) < s + this.tracker.maxLag) {
      const last = this.markCount === 0 ? 0 : this.mark(this.markCount - 1);
      const p = this.markCount === 0 ? 0 : this.markPeriods[(this.markCount - 1) & 1023]!;
      const next = this.markCount === 0 ? 0 : last + (p > 0 ? p : this.unvoiced);
      this.marks[this.markCount & 1023] = next;
      this.markPeriods[this.markCount & 1023] = this.period(next);
      this.markCount++;
    }
    let i = Math.max(this.nearest[v]!, this.markCount - 1000);
    while (i + 1 < this.markCount && Math.abs(this.mark(i + 1) - s) <= Math.abs(this.mark(i) - s)) i++;
    this.nearest[v] = i;
    const ta = Math.round(this.mark(i));
    const p = this.markPeriods[i & 1023]!;
    const voiced = p > 0;
    const period = voiced ? p : this.unvoiced;
    const r = voiced ? Math.max(0.25, Math.min(4, this.ratio(v, this.tracker.sampleRate / p, s))) : 1;
    const half = Math.max(1, Math.round(period));
    const centre = Math.round(s);
    const gain = 1 / r;
    for (let c = 0; c < this.channels; c++) {
      const src = this.inRing[c]!, dst = this.outRing[v]![c]!;
      for (let k = -half + 1; k < half; k++) {
        const from = ta + k;
        if (from < 0) continue;
        const w = 0.5 + 0.5 * Math.cos((Math.PI * k) / half);
        { const at = (centre + k) & this.mask; dst[at] = dst[at]! + src[from & this.mask]! * w * gain; }
      }
    }
    this.synth[v] = s + period / r;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Scales, for the harmonizer and the pitch corrector.

export const KEYS = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"] as const;
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  pentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
} as const;
export type ScaleName = keyof typeof SCALES;
export const SCALE_NAMES = Object.keys(SCALES) as ScaleName[];

/** The notes of a key's scale as a function of a step: step 0 is the tonic of octave -1 (MIDI note `tonic`). */
export function scaleOf(tonic: number, scale: ScaleName) {
  const steps = SCALES[scale];
  const len = steps.length;
  const noteOf = (step: number) => tonic + 12 * Math.floor(step / len) + steps[((step % len) + len) % len]!;
  /** The step of the scale's note nearest a (fractional) MIDI pitch. */
  const nearest = (pitch: number) => {
    let step = Math.floor(((pitch - tonic) / 12) * len) - 1;
    let best = step, gap = Infinity;
    for (let s = step - 1; s <= step + len + 1; s++) {
      const g = Math.abs(noteOf(s) - pitch);
      if (g < gap) (gap = g), (best = s);
    }
    return best;
  };
  return { noteOf, nearest };
}
