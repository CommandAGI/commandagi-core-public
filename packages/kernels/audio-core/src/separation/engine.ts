// The voice's share of each bin of a stereo short-time spectrum, frame by frame. One engine serves the effects
// (`voiceRemove`, `voiceIsolate`: a bounded look-ahead and history, so the block renderer can run it) and the
// offline `separate` (the whole recording is the look-ahead and the history). Classical signal processing only:
// nothing is trained, and the same samples give the same masks.
//
// Four estimates of the voice's share, each 0..1 per bin:
//
// - centre (Avendano, 2003): the inter-channel similarity 2·Re(L·R*) / (|L|² + |R|²), smoothed over about 50 ms.
//   It is 1 where the two channels hold the same sound in level and phase (a centre-panned voice) and falls for a
//   panned or decorrelated sound. `width` is how far from 1 still counts as centre. On one channel it is 1 everywhere.
// - melody: the predominant pitch and a comb on its harmonics with soft edges (two bins, or 50 cents of the
//   harmonic). The pitch: a harmonic-sum salience per frame (after Salamon & Gómez, 2012) on the layer that is
//   harmonic and moves against a 0.35 s median (a sung line's vibrato, scoops and short notes move, a held chord
//   does not: the cue of two-stage HPSS, Tachibana, Ono & Sagayama, 2014), weighted toward the centre; a Viterbi
//   path through each frame's four strongest candidates with a cost of 0.4 for each semitone of jump; the pitch read
//   again from the frame's first eight harmonic peaks. The comb is scaled by the voicing: the line's level against
//   its loud frames of the seconds around. Near voiced frames, the centred high band of the percussive part is the
//   voice's consonants.
// - repet: the repeating background by REPET-SIM (Rafii & Pardo, 2012): the frames most similar to this one (cosine
//   similarity of the spectra, at least 1 s apart), their median as the background, and the voice as what does not
//   repeat, by a Wiener-style ratio of powers.
// - hpss: the harmonic share by median filtering along time and along frequency (Fitzgerald, 2010). The voice's
//   share of the percussive part is only its consonants, so the drums are not cut with it.
//
// The classical estimate (`method: "classical"`) is the weighted mean of centre, melody and repet (1, 2 and 1 by default): a linear opinion
// pool, which measured better than their geometric mean, their minimum or the centre as a gate (docs/music.md
// § separation). It is then smoothed over three bins, limited to the band, and given the percussive part's
// consonants.
import { fft } from "../fft";

/** The classical engine's estimates: all of them together by their weights, or one alone. */
export type SeparationMethod = "classical" | "center" | "melody" | "repet";

export interface EngineOptions {
  sampleRate: number;
  /** Window in samples (a power of two); the hop is a quarter of it. */
  size: number;
  /** Frames after a frame that its harmonic share reads (the time median is 2·this + 1 frames). */
  hpssReach: number;
  /** Frames the melody's path is held back before a frame is decided. Infinity: the whole recording. */
  lag: number;
  /** Frames before a frame where REPET looks for similar frames. Infinity: the whole recording, both ways. */
  history: number;
  method: SeparationMethod;
  /** The combined method's weights, each ≥ 0. */
  weights: { center: number; melody: number; repet: number };
  /** 0..1: how far the channels' similarity may fall from 1 and still count as centre. */
  width: number;
  lowHz: number;
  highHz: number;
  /** Keep the percussive part out of the voice (its consonants excepted). */
  percussion: boolean;
}

const LOWEST = 55;
const SALIENCE_BINS = 600; // 10 cents each, from 55 Hz: to 55·2^5 = 1760 Hz
const VOICE_LO = 80;
const VOICE_HI = 1100;
const CANDIDATES = 4;
const BANDS = 96;
/** Frames either side over which a sung note's voicing is held. */
const HOLD = 4;

export interface Frame {
  index: number;
  lre: Float32Array;
  lim: Float32Array;
  rre: Float32Array;
  rim: Float32Array;
  /** sqrt((|L|² + |R|²) / 2) */
  mag: Float32Array;
  /** The smoothed similarity of the two channels, -1..1. */
  similar: Float32Array;
  /** REPET's feature: band magnitudes, unit length. */
  feature: Float32Array;
  harmonic: Float32Array | null;
  /** The share of the harmonic part that does not hold still against the last 0.35 s (a sung line's). */
  unsteady: Float32Array;
  /** The melody's candidates: cents above 55 Hz and log salience; and the Viterbi's score and the way back. */
  cents: Float32Array;
  score: Float64Array;
  back: Int16Array;
  count: number;
  /** The share of the frame's harmonic energy on the comb of each candidate. */
  share: Float32Array;
}

const raisedCosine = (x: number) => (x >= 1 ? 0 : x <= 0 ? 1 : 0.5 + 0.5 * Math.cos(Math.PI * x));

export class VoiceMasks {
  readonly size: number;
  readonly hop: number;
  readonly bins: number;
  /** Frames between a frame's arrival and its mask: the effects' latency is size - 1 + hop · this. */
  readonly lookahead: number;
  private readonly o: EngineOptions;
  private readonly binHz: number;
  private readonly ring: Frame[] = [];
  private readonly capacity: number;
  private pushed = 0;
  private decided = 0;
  /** The previous frame's smoothed cross and auto spectra. */
  private readonly cross: Float64Array;
  private readonly autoL: Float64Array;
  private readonly autoR: Float64Array;
  private readonly smooth: number;
  private readonly band: Float32Array;
  private readonly bandOf: Int16Array;
  private readonly tall: number;
  private readonly minApart: number;
  private readonly consonantReach: number;
  private readonly hf: Float32Array;
  /** The whole path, once the recording has ended (offline). */
  private path: Int16Array | null = null;
  private ended = false;
  private readonly salience = new Float64Array(SALIENCE_BINS);
  private readonly scratch: Float32Array;
  private readonly column: Float32Array;
  private readonly parts: Float32Array[];
  private readonly long: number;
  /** Frames either side of a frame over which the line's loudness is read. */
  private readonly window: number;
  private readonly longColumn: Float32Array;

  constructor(options: EngineOptions) {
    this.o = options;
    this.size = options.size;
    this.hop = options.size >> 2;
    this.bins = (options.size >> 1) + 1;
    this.binHz = options.sampleRate / options.size;
    const lag = Number.isFinite(options.lag) ? options.lag : 0;
    this.lookahead = Number.isFinite(options.lag) ? options.hpssReach + lag : Infinity;
    const history = Number.isFinite(options.history) ? options.history : 0;
    this.capacity = Number.isFinite(options.lag) && Number.isFinite(options.history) ? Math.max(2 * options.hpssReach + 1, history) + this.lookahead + 2 : Infinity;
    this.cross = new Float64Array(this.bins * 2);
    this.autoL = new Float64Array(this.bins);
    this.autoR = new Float64Array(this.bins);
    const frameSeconds = this.hop / options.sampleRate;
    this.smooth = Math.exp(-frameSeconds / 0.05);
    this.tall = Math.max(3, Math.round(360 / this.binHz) | 1);
    this.minApart = Math.max(1, Math.round(1 / frameSeconds));
    this.consonantReach = Math.max(1, Math.round(0.12 / frameSeconds));
    this.scratch = new Float32Array(this.bins);
    this.column = new Float32Array(2 * options.hpssReach + 1);
    this.parts = [0, 1, 2].map(() => new Float32Array(this.bins));
    this.long = Math.max(4, Math.round(0.35 / frameSeconds));
    this.window = Math.round(4 / frameSeconds);
    this.longColumn = new Float32Array(this.long + options.hpssReach + 1);
    // The band: one octave of raised-cosine edge at each end, centred on the corner, so the voice's share falls to
    // nothing half an octave outside it.
    this.band = new Float32Array(this.bins);
    this.hf = new Float32Array(this.bins);
    for (let k = 0; k < this.bins; k++) {
      const hz = Math.max(k * this.binHz, 1);
      const low = 1 - raisedCosine(Math.log2(hz / options.lowHz) + 0.5);
      const high = raisedCosine(Math.log2(hz / options.highHz) + 0.5);
      this.band[k] = low * high;
      // Consonants: the band from 2 to 4 kHz upward.
      this.hf[k] = 1 - raisedCosine(Math.log2(hz / 2000));
    }
    // REPET's feature: the magnitudes summed in BANDS bands spaced evenly in log frequency from 60 Hz to 10 kHz.
    this.bandOf = new Int16Array(this.bins).fill(-1);
    const top = Math.min(10000, 0.45 * options.sampleRate);
    for (let k = 1; k < this.bins; k++) {
      const hz = k * this.binHz;
      if (hz < 60 || hz > top) continue;
      this.bandOf[k] = Math.min(BANDS - 1, Math.floor((BANDS * Math.log(hz / 60)) / Math.log(top / 60)));
    }
  }

  /** A frame the engine still holds: its spectra and what was read of it. */
  frame(t: number): Frame {
    return this.ring[Number.isFinite(this.capacity) ? t % this.capacity : t]!;
  }

  /** Takes the next frame's spectra (bins each). Answers the frames whose masks can now be read (`mask`), in order. */
  push(lre: Float32Array, lim: Float32Array, rre: Float32Array, rim: Float32Array): number[] {
    const t = this.pushed++;
    const f = this.make(t);
    f.lre.set(lre);
    f.lim.set(lim);
    f.rre.set(rre);
    f.rim.set(rim);
    this.describe(f);
    const ready = t - this.o.hpssReach;
    if (ready >= 0) this.hear(ready);
    if (!Number.isFinite(this.lookahead)) return [];
    const out: number[] = [];
    while (this.decided <= t - this.lookahead) out.push(this.decided++);
    return out;
  }

  /** The recording has ended: every frame not yet decided can be read now. */
  end(): number[] {
    this.ended = true;
    for (let t = Math.max(0, this.pushed - this.o.hpssReach); t < this.pushed; t++) this.hear(t);
    const out: number[] = [];
    while (this.decided < this.pushed) out.push(this.decided++);
    return out;
  }

  private make(t: number): Frame {
    const slot = Number.isFinite(this.capacity) ? t % this.capacity : t;
    let f = this.ring[slot];
    if (!f) {
      const n = this.bins;
      f = {
        index: t,
        lre: new Float32Array(n),
        lim: new Float32Array(n),
        rre: new Float32Array(n),
        rim: new Float32Array(n),
        mag: new Float32Array(n),
        similar: new Float32Array(n),
        feature: new Float32Array(BANDS),
        harmonic: null,
        unsteady: new Float32Array(n),
        cents: new Float32Array(CANDIDATES),
        score: new Float64Array(CANDIDATES),
        back: new Int16Array(CANDIDATES),
        count: 0,
        share: new Float32Array(CANDIDATES),
      };
      this.ring[slot] = f;
    }
    f.index = t;
    f.harmonic = null;
    f.count = 0;
    return f;
  }

  /** What is known of a frame from itself and the frames before it: its magnitude, the channels' similarity and
   *  REPET's feature. */
  private describe(f: Frame) {
    const a = this.smooth, b = 1 - a;
    const feature = f.feature;
    feature.fill(0);
    for (let k = 0; k < this.bins; k++) {
      const lr = f.lre[k]!, li = f.lim[k]!, rr = f.rre[k]!, ri = f.rim[k]!;
      const pl = lr * lr + li * li, pr = rr * rr + ri * ri;
      f.mag[k] = Math.sqrt(0.5 * (pl + pr));
      const cre = (this.cross[2 * k] = a * this.cross[2 * k]! + b * (lr * rr + li * ri));
      this.cross[2 * k + 1] = a * this.cross[2 * k + 1]! + b * (li * rr - lr * ri);
      const al = (this.autoL[k] = a * this.autoL[k]! + b * pl);
      const ar = (this.autoR[k] = a * this.autoR[k]! + b * pr);
      f.similar[k] = al + ar > 1e-20 ? (2 * cre) / (al + ar) : 1;
      const band = this.bandOf[k]!;
      if (band >= 0) feature[band] = feature[band]! + f.mag[k]!;
    }
    let norm = 0;
    for (let i = 0; i < BANDS; i++) norm += feature[i]! * feature[i]!;
    norm = Math.sqrt(norm);
    if (norm > 0) for (let i = 0; i < BANDS; i++) feature[i] = feature[i]! / norm;
  }

  private centreOf(similar: number) {
    const w = Math.max(1e-3, this.o.width);
    return Math.min(1, Math.max(0, (similar - (1 - w)) / w));
  }

  /** A frame whose neighbours within `hpssReach` have arrived: its harmonic share, its melody candidates and the
   *  Viterbi's step to it. */
  private hear(t: number) {
    const f = this.frame(t);
    if (f.harmonic) return;
    const reach = this.o.hpssReach;
    const harmonic = (f.harmonic = new Float32Array(this.bins));
    // The median along time over the frames there are, then along frequency (Fitzgerald, 2010).
    const from = Math.max(0, t - reach), to = Math.min(this.pushed - 1, t + reach);
    const count = to - from + 1;
    const column = this.column.subarray(0, count);
    const across = this.scratch;
    medianAcross(f.mag, this.tall, across);
    for (let k = 0; k < this.bins; k++) {
      for (let j = 0; j < count; j++) column[j] = this.frame(from + j).mag[k]!;
      column.sort();
      const h = count & 1 ? column[count >> 1]! : 0.5 * (column[(count >> 1) - 1]! + column[count >> 1]!);
      const p = across[k]!;
      harmonic[k] = h * h + p * p > 0 ? (h * h) / (h * h + p * p) : 0.5;
    }
    // Against a long median (0.35 s before, the reach after), what moves: a sung line's vibrato, slides and short
    // notes move, a held chord does not (two-stage HPSS, Tachibana, Ono & Sagayama, 2014).
    const longFrom = Math.max(0, t - this.long, this.pushed - (Number.isFinite(this.capacity) ? this.capacity : Infinity));
    const longCount = to - longFrom + 1;
    const longColumn = this.longColumn.subarray(0, longCount);
    for (let k = 0; k < this.bins; k++) {
      for (let j = 0; j < longCount; j++) longColumn[j] = this.frame(longFrom + j).mag[k]!;
      longColumn.sort();
      const steady = longColumn[longCount >> 1]!;
      const x = f.mag[k]!;
      const moving = Math.max(0, x - steady);
      f.unsteady[k] = x > 0 ? (harmonic[k]! * moving * moving) / (moving * moving + steady * steady) : 0;
    }
    this.candidates(f);
    this.step(f, t);
  }

  /** The predominant pitch's candidates on this frame: the strongest peaks of a harmonic-sum salience (each
   *  spectral peak votes for the pitches it can be the h-th harmonic of, 0.8^(h-1), over ±100 cents with a cos²
   *  weight) of the harmonic layer, weighted toward the centre. */
  private candidates(f: Frame) {
    const mag = this.scratch;
    let top = 0;
    const lo = Math.max(2, Math.floor(VOICE_LO / this.binHz)), hi = Math.min(this.bins - 2, Math.ceil(5000 / this.binHz));
    for (let k = lo - 1; k <= hi + 1; k++) {
      mag[k] = f.mag[k]! * (0.1 + f.unsteady[k]!) * (0.3 + 0.7 * this.centreOf(f.similar[k]!));
      if (k >= lo && k <= hi) top = Math.max(top, mag[k]!);
    }
    f.count = 0;
    if (top <= 1e-7) return;
    const s = this.salience;
    s.fill(0);
    for (let k = lo; k <= hi; k++) {
      const m = mag[k]!;
      if (m <= top * 0.01 || m < mag[k - 1]! || m <= mag[k + 1]!) continue;
      const a = Math.log(mag[k - 1]! + 1e-12), b = Math.log(m), c = Math.log(mag[k + 1]! + 1e-12);
      const d = a - 2 * b + c;
      const offset = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0;
      const hz = (k + offset) * this.binHz;
      const amp = Math.exp(b - 0.25 * (a - c) * offset);
      for (let h = 1; h <= 20; h++) {
        const centre = (1200 * Math.log2(hz / h / LOWEST)) / 10;
        if (centre < -10) break;
        const weight = 0.8 ** (h - 1) * amp;
        for (let bin = Math.max(0, Math.ceil(centre - 10)); bin <= Math.min(SALIENCE_BINS - 1, Math.floor(centre + 10)); bin++) {
          const x = Math.cos(((Math.abs(bin - centre) / 10) * Math.PI) / 2);
          s[bin] = s[bin]! + weight * x * x;
        }
      }
    }
    const first = Math.ceil((1200 * Math.log2(VOICE_LO / LOWEST)) / 10), last = Math.floor((1200 * Math.log2(VOICE_HI / LOWEST)) / 10);
    let max = 0;
    for (let b = first; b <= last; b++) max = Math.max(max, s[b]!);
    if (max <= 0) return;
    // The strongest peaks, in order.
    const found: [number, number][] = [];
    for (let b = Math.max(first, 1); b <= Math.min(last, SALIENCE_BINS - 2); b++) {
      const v = s[b]!;
      if (v < 0.1 * max || v < s[b - 1]! || v <= s[b + 1]!) continue;
      const a = s[b - 1]!, c = s[b + 1]!;
      const d = a - 2 * v + c;
      const offset = d < 0 ? (0.5 * (a - c)) / d : 0;
      found.push([(b + offset) * 10, v]);
    }
    found.sort((x, y) => y[1] - x[1]);
    for (const [cents, value] of found.slice(0, CANDIDATES)) {
      const i = f.count++;
      f.cents[i] = cents;
      f.score[i] = Math.log(value / max);
      f.share[i] = this.combShare(mag, LOWEST * 2 ** (cents / 1200), lo, hi);
    }
  }

  /** The energy of `mag` (from `lo` to `hi`) on the comb of f0's harmonics. */
  private combShare(mag: Float32Array, f0: number, lo: number, hi: number, only = 0) {
    let on = 0;
    for (let h = 1; h * f0 <= hi * this.binHz; h++) {
      if (only === 1 && h % 2 === 0) continue;
      if (only === 2 && h % 2 === 1) continue;
      const centre = (h * f0) / this.binHz;
      const width = this.combWidth(h, f0);
      for (let k = Math.max(lo, Math.ceil(centre - width)); k <= Math.min(hi, Math.floor(centre + width)); k++) {
        const g = raisedCosine(Math.abs(k - centre) / width);
        on += g * mag[k]! * mag[k]!;
      }
    }
    return on;
  }

  /** Bins either side of harmonic h of f0 that the comb reaches: two bins (a window's main lobe), or 50 cents of the
   *  harmonic (a vibrato moves it inside one window). */
  private combWidth(h: number, f0: number) {
    return Math.max(2, (h * f0 * (2 ** (50 / 1200) - 1)) / this.binHz);
  }

  /** The Viterbi's step to frame t: each candidate's best way from the frame before, with a cost of 0.4 for each
   *  semitone of jump (an octave costs about as much as a candidate a hundred times weaker). */
  private step(f: Frame, t: number) {
    const before = t > 0 ? this.frame(t - 1) : null;
    for (let i = 0; i < f.count; i++) {
      let best = 0, from = -1;
      if (before && before.count > 0) {
        best = -Infinity;
        for (let j = 0; j < before.count; j++) {
          const v = before.score[j]! - (0.4 * Math.abs(f.cents[i]! - before.cents[j]!)) / 100;
          if (v > best) {
            best = v;
            from = j;
          }
        }
      }
      f.score[i] = f.score[i]! + best;
      f.back[i] = from;
    }
    // Keep the scores near 0.
    if (f.count > 0) {
      let top = -Infinity;
      for (let i = 0; i < f.count; i++) top = Math.max(top, f.score[i]!);
      for (let i = 0; i < f.count; i++) f.score[i] = f.score[i]! - top;
    }
  }

  /** The candidate the path takes at frame t (-1: none), from the latest frame heard back to t. */
  private choice(t: number): number {
    if (this.ended && !Number.isFinite(this.lookahead)) {
      if (!this.path) {
        const path = (this.path = new Int16Array(this.pushed).fill(-1));
        let at = -1;
        for (let u = this.pushed - 1; u >= 0; u--) {
          const g = this.frame(u);
          if (at < 0 || at >= g.count) {
            at = -1;
            let best = -Infinity;
            for (let i = 0; i < g.count; i++) if (g.score[i]! > best) {
              best = g.score[i]!;
              at = i;
            }
          }
          path[u] = at;
          at = at >= 0 ? g.back[at]! : -1;
        }
      }
      return this.path[t]!;
    }
    const last = Math.min(this.pushed - 1, this.ended ? this.pushed - 1 : t + this.o.lag);
    let at = -1;
    for (let u = last; u >= t; u--) {
      const g = this.frame(u);
      if (!g.harmonic) continue;
      if (at < 0 || at >= g.count) {
        at = -1;
        let best = -Infinity;
        for (let i = 0; i < g.count; i++) if (g.score[i]! > best) {
          best = g.score[i]!;
          at = i;
        }
      }
      if (u === t) return at;
      at = at >= 0 ? g.back[at]! : -1;
    }
    return at;
  }

  /** How voiced the melody is at frame t, 0..1: the share of the frame's harmonic energy its comb holds. */
  private voicing(t: number): { f0: number; voiced: number } {
    const i = this.choice(t);
    if (i < 0) return { f0: 0, voiced: 0 };
    const f0 = LOWEST * 2 ** (this.frame(t).cents[i]! / 1200);
    // How loud the line's comb is on the moving layer, in dB against the loud frames of the seconds around
    // (`loudness`): sung at −14 dB and over, silent at −22 and under. A sung note moves only part of the time (a
    // vibrato's turns, a scoop), so the level is the most of the frames within HOLD where the path keeps this pitch.
    const reach = Math.min(HOLD, Number.isFinite(this.o.lag) ? this.o.lag : HOLD);
    let level = -100;
    for (let u = Math.max(0, t - HOLD); u <= Math.min(this.pushed - 1, t + reach); u++) {
      const j = u === t ? i : this.choice(u);
      if (j < 0) continue;
      const g = this.frame(u);
      if (Math.abs(this.frame(t).cents[i]! - g.cents[j]!) > 60) continue;
      const own = this.levelOf(g.share[j]!, u);
      level = Math.max(level, own);
    }
    return { f0, voiced: Math.min(1, Math.max(0, (level + 22) / 8)) };
  }

  /** The pitch read again from the frame's own peaks: each of the first eight harmonics' peak within 60 cents,
   *  divided by its number, weighted by its power. The salience grid is 10 cents and a frame's peak of it is
   *  pulled by the other lines; the comb is 50 cents wide at each harmonic. */
  private refine(f: Frame, f0: number): number {
    let sum = 0, weight = 0;
    const mag = f.mag;
    for (let h = 1; h <= 8; h++) {
      const centre = (h * f0) / this.binHz;
      const reach = Math.max(1.5, centre * (2 ** (60 / 1200) - 1));
      let best = -1;
      for (let k = Math.max(1, Math.ceil(centre - reach)); k <= Math.min(this.bins - 2, Math.floor(centre + reach)); k++) {
        if (mag[k]! >= mag[k - 1]! && mag[k]! > mag[k + 1]! && (best < 0 || mag[k]! > mag[best]!)) best = k;
      }
      if (best < 0) continue;
      const a = Math.log(mag[best - 1]! + 1e-12), b = Math.log(mag[best]! + 1e-12), c = Math.log(mag[best + 1]! + 1e-12);
      const d = a - 2 * b + c;
      const offset = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0;
      const power = mag[best]! * mag[best]!;
      sum += (((best + offset) * this.binHz) / h) * power;
      weight += power;
    }
    return weight > 0 ? sum / weight : f0;
  }

  /** dB of a comb energy against the line's loud frames around frame t. */
  private levelOf(energy: number, t: number) {
    const reference = this.loudness(t);
    return reference > 0 ? 10 * Math.log10(Math.max(energy, 1e-30) / reference) : -100;
  }

  private loudCache = new Map<number, number>();
  /** The 90th percentile of the strongest candidate's comb energy over 4 s around frame t (what the engine holds). */
  private loudness(t: number): number {
    const key = t >> 3;
    const kept = this.loudCache.get(key);
    if (kept !== undefined) return kept;
    const span = this.window;
    const from = Math.max(0, key * 8 - span, Number.isFinite(this.capacity) ? this.pushed - this.capacity : 0);
    const to = Math.min(this.pushed - 1, key * 8 + span);
    const values: number[] = [];
    for (let u = from; u <= to; u++) {
      const g = this.frame(u);
      if (!g.harmonic) continue;
      let best = 0;
      for (let c = 0; c < g.count; c++) best = Math.max(best, g.share[c]!);
      values.push(best);
    }
    values.sort((a, b) => a - b);
    const v = values.length ? values[Math.floor(0.9 * (values.length - 1))]! : 0;
    if (this.loudCache.size > 64) this.loudCache.clear();
    this.loudCache.set(key, v);
    return v;
  }

  /** REPET-SIM's background at frame t: the median, bin by bin, of the frames most similar to it (at most ten, at
   *  least 1 s apart, among those it may read), no louder than the frame. */
  private background(t: number, out: Float32Array): boolean {
    const f = this.frame(t);
    const from = Number.isFinite(this.o.history) ? Math.max(0, t - this.o.history, this.pushed - this.capacity) : 0;
    const to = this.pushed - 1;
    const scored: [number, number][] = [];
    for (let u = from; u <= to; u++) {
      const g = this.frame(u).feature;
      let dot = 0;
      for (let i = 0; i < BANDS; i++) dot += g[i]! * f.feature[i]!;
      if (dot > 0) scored.push([u, dot]);
    }
    scored.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const chosen: number[] = [];
    for (const [u] of scored) {
      if (chosen.every((c) => Math.abs(c - u) >= this.minApart)) chosen.push(u);
      if (chosen.length === 10) break;
    }
    if (chosen.length < 3) return false;
    const n = chosen.length;
    const values = new Float32Array(n);
    const mags = chosen.map((u) => this.frame(u).mag);
    for (let k = 0; k < this.bins; k++) {
      for (let j = 0; j < n; j++) values[j] = mags[j]![k]!;
      values.sort();
      const m = n & 1 ? values[n >> 1]! : 0.5 * (values[(n >> 1) - 1]! + values[n >> 1]!);
      out[k] = Math.min(m, f.mag[k]!);
    }
    return true;
  }

  /** The voice's share of each bin of frame t (one of those `push` or `end` answered), into `out`. */
  mask(t: number, out: Float32Array) {
    const f = this.frame(t);
    const o = this.o;
    const method = o.method;
    const use = {
      center: method === "center" || (method === "classical" && o.weights.center > 0),
      melody: method === "melody" || (method === "classical" && o.weights.melody > 0),
      repet: method === "repet" || (method === "classical" && o.weights.repet > 0),
    };
    const total = method === "classical" ? (use.center ? o.weights.center : 0) + (use.melody ? o.weights.melody : 0) + (use.repet ? o.weights.repet : 0) : 1;
    const w = {
      center: method === "classical" ? o.weights.center / (total || 1) : 1,
      melody: method === "classical" ? o.weights.melody / (total || 1) : 1,
      repet: method === "classical" ? o.weights.repet / (total || 1) : 1,
    };
    if (total <= 0) {
      out.fill(0);
      return;
    }
    const raw = this.scratch;
    const masks: [Float32Array, number][] = [];
    if (use.center) {
      const m = this.parts[0]!;
      for (let k = 0; k < this.bins; k++) m[k] = this.centreOf(f.similar[k]!);
      masks.push([m, w.center]);
    }
    const heard = use.melody || o.percussion ? this.voicing(t) : { f0: 0, voiced: 0 };
    const voiced = heard.voiced;
    const f0 = heard.voiced > 0 ? this.refine(f, heard.f0) : heard.f0;
    if (use.melody) {
      const comb = this.parts[1]!;
      comb.fill(0);
      if (voiced > 0) {
        for (let h = 1; h * f0 < 0.48 * o.sampleRate; h++) {
          const centre = (h * f0) / this.binHz;
          const width = this.combWidth(h, f0);
          for (let k = Math.max(0, Math.ceil(centre - width)); k <= Math.min(this.bins - 1, Math.floor(centre + width)); k++) comb[k] = Math.max(comb[k]!, raisedCosine(Math.abs(k - centre) / width));
        }
        for (let k = 0; k < this.bins; k++) comb[k] = comb[k]! * voiced;
      }
      masks.push([comb, w.melody]);
    }
    if (use.repet) {
      const background = this.parts[2]!;
      if (this.background(t, background)) {
        for (let k = 0; k < this.bins; k++) {
          const v = f.mag[k]!, b = background[k]!, rest = v - b;
          background[k] = v > 0 ? (rest * rest) / (rest * rest + b * b) : 0;
        }
        masks.push([background, w.repet]);
      } else if (method === "repet") masks.push([background.fill(0), 1]);
    }
    // The weighted mean of the methods' shares (a linear opinion pool). Measured against their weighted geometric
    // mean, their minimum and the centre as a gate on the stronger of the others: docs/music.md § separation.
    raw.fill(0);
    const present = masks.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [m, weight] of masks) for (let k = 0; k < this.bins; k++) raw[k] = raw[k]! + (weight / (present || 1)) * m[k]!;
    // Smoothed over three bins, against the isolated bins that are heard as musical noise.
    for (let k = 0; k < this.bins; k++) out[k] = (raw[Math.max(0, k - 1)]! + 2 * raw[k]! + raw[Math.min(this.bins - 1, k + 1)]!) / 4;
    if (o.percussion) {
      // The consonants: the centred high band of the percussive part, near a voiced frame.
      let near = 0;
      for (let u = Math.max(0, t - this.consonantReach); u <= Math.min(this.pushed - 1, t + Math.min(this.consonantReach, Number.isFinite(o.lag) ? o.lag : this.consonantReach)); u++) {
        if (u === t) near = Math.max(near, voiced);
        else if (this.frame(u).harmonic) near = Math.max(near, this.voicing(u).voiced);
      }
      for (let k = 0; k < this.bins; k++) {
        const h = f.harmonic![k]!;
        const consonant = use.melody ? near * this.hf[k]! * this.centreOf(f.similar[k]!) : 0;
        out[k] = h * out[k]! + (1 - h) * consonant;
      }
    }
    for (let k = 0; k < this.bins; k++) out[k] = out[k]! * this.band[k]!;
  }
}

/** A median across `width` bins (odd) of a frame, the ends using the values there are. */
function medianAcross(x: Float32Array, width: number, out: Float32Array) {
  const n = x.length, half = width >> 1;
  const sorted = new Float64Array(width + 1);
  let count = 0;
  for (let i = 0; i < Math.min(half, n); i++) insert(x[i]!);
  for (let i = 0; i < n; i++) {
    if (i + half < n) insert(x[i + half]!);
    if (i - half - 1 >= 0) remove(x[i - half - 1]!);
    out[i] = sorted[count >> 1]!;
  }
  function insert(v: number) {
    let i = count++;
    while (i > 0 && sorted[i - 1]! > v) {
      sorted[i] = sorted[i - 1]!;
      i--;
    }
    sorted[i] = v;
  }
  function remove(v: number) {
    let i = 0;
    while (i < count - 1 && sorted[i]! !== v) i++;
    for (count--; i < count; i++) sorted[i] = sorted[i + 1]!;
  }
}

/** Two real channels' spectra by one complex transform, and back. */
export class StereoFft {
  readonly size: number;
  readonly bins: number;
  private readonly plan;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(size: number) {
    this.size = size;
    this.bins = (size >> 1) + 1;
    this.plan = fft(size);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
  }

  /** `left` and `right` (windowed, `size` long) to their spectra. */
  forward(left: Float64Array, right: Float64Array, lre: Float32Array, lim: Float32Array, rre: Float32Array, rim: Float32Array) {
    const { re, im, size } = this;
    re.set(left);
    im.set(right);
    this.plan.forward(re, im);
    for (let k = 0; k < this.bins; k++) {
      const j = (size - k) & (size - 1);
      const ar = re[k]!, ai = im[k]!, br = re[j]!, bi = im[j]!;
      lre[k] = 0.5 * (ar + br);
      lim[k] = 0.5 * (ai - bi);
      rre[k] = 0.5 * (ai + bi);
      rim[k] = -0.5 * (ar - br);
    }
  }

  /** Two spectra (bins each) back to `size` samples each. */
  inverse(lre: Float32Array, lim: Float32Array, rre: Float32Array, rim: Float32Array, left: Float64Array, right: Float64Array) {
    const { re, im, size } = this;
    for (let k = 0; k < this.bins; k++) {
      // Z = L + iR at k; at size - k each is its conjugate.
      re[k] = lre[k]! - rim[k]!;
      im[k] = lim[k]! + rre[k]!;
      if (k > 0 && k < size >> 1) {
        const j = size - k;
        re[j] = lre[k]! + rim[k]!;
        im[j] = -lim[k]! + rre[k]!;
      }
    }
    // The ends of a real spectrum have no imaginary part.
    re[0] = lre[0]!;
    im[0] = rre[0]!;
    const n2 = size >> 1;
    re[n2] = lre[n2]!;
    im[n2] = rre[n2]!;
    this.plan.inverse(re, im);
    left.set(re);
    right.set(im);
  }
}
