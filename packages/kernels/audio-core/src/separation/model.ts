// The voice by a trained model: Spleeter's two-stem U-Nets (Deezer, 2019; MIT, trained on Deezer's own catalogue:
// docs/research/music.md § voice separation by a model). The kernel holds no weights and runs no network: whoever
// runs it gives a `VoiceModel` (onnxruntime in Node or in a page's worker: packages/runtime/separation-model), and
// the kernel does the rest, the same everywhere: the model's short-time grid, the masks, the overlap-add.
//
// The model reads magnitudes on its own grid (44.1 kHz, a 4096-sample Hann window, a hop of 1024, the lowest 1024
// bins: up to 11 kHz) and gives an estimate of each stem's magnitude. The voice's share of a bin is the Wiener
// ratio v² / (v² + a²). Above 11 kHz the share is the mean share of 8 to 11 kHz (the sibilants), which measured
// better than none (Spleeter's own default) on the mixtures of separation.test.ts.
//
// The offline form (`modelVoice`) reads the recording in windows of 256 frames (5.9 s), one every 64, and
// weights the middle of each most; with the four-stem model given too, the voice's share is the mean of both models'.
// The streaming form (`ModelMasks`, for the effects) asks a `Separator` for each frame's
// share a fixed number of frames after the frame: the renderer delays the other paths by the same.
import { window as makeWindow } from "../fft";
import { resample } from "../dsp/resample";
import type { Pcm } from "../performance";
import { StereoFft } from "./engine";

export const MODEL_RATE = 44100;
export const MODEL_SIZE = 4096;
export const MODEL_HOP = 1024;
export const MODEL_BINS = 1024;
const MODEL_BIN_HZ = MODEL_RATE / MODEL_SIZE;
/** The band whose mean share is the share above the model's top bin. */
const SIBILANT_FROM_HZ = 8000;

/** The model: magnitudes in, each stem's estimated magnitude out. Layout [channel 0..1][frame][bin 0..1023], so
 *  2 · frames · 1024 values; `frames` is a multiple of 64 (the U-Net halves it six times). */
export type VoiceModel = (magnitudes: Float32Array, frames: number) => Promise<{ voice: Float32Array; rest: Float32Array }>;

/** The level the model reads a window at: the power of a mastered song, about −12 dB (the owner's four songs measure
 *  −8 to −18). The model was trained on mastered music and is not indifferent to level: on the band of
 *  separation.test.ts (−27 dB) it found almost none of the voice until the window was brought up. */
const LEVEL_DB = -12;
/** The most a window is brought up (36 dB): a window of near silence stays near silence. */
const MOST_GAIN = 64;

/** Scales a window ([channel][frame][1024]) to the model's level, in place: the power of its signal from its
 *  magnitudes (Parseval over both halves of a Hann frame's spectrum; Σw² = 3N/8). */
export function level(x: Float32Array, frames: number) {
  let sum = 0;
  for (let i = 0; i < x.length; i++) sum += x[i]! * x[i]!;
  const power = (2 * sum) / (2 * frames) / (MODEL_SIZE * MODEL_SIZE * 0.375);
  if (!(power > 0)) return;
  const gain = Math.min(MOST_GAIN, Math.sqrt(10 ** (LEVEL_DB / 10) / power));
  for (let i = 0; i < x.length; i++) x[i] = x[i]! * gain;
}

/** The voice's share of each model bin of one frame (both channels), from the model's two estimates. */
export function shareOf(voice: Float32Array, rest: Float32Array, at: number, out: Float32Array, channel: number) {
  for (let k = 0; k < MODEL_BINS; k++) {
    const v = voice[at + k]!, a = rest[at + k]!;
    const vv = v * v, aa = a * a;
    out[channel * MODEL_BINS + k] = (vv + 5e-11) / (vv + aa + 1e-10);
  }
}

/** A model of several stems (Spleeter's four U-Nets): the same magnitudes in as a `VoiceModel`, and each stem's
 *  estimated magnitude out, in the order of `stems`. */
export interface StemsModel {
  /** The stems' names, the voice first: ["voice", "drums", "bass", "other"]. */
  stems: readonly string[];
  read(magnitudes: Float32Array, frames: number): Promise<Float32Array[]>;
}

/** The two-stem model as a model of stems: `voice` and `rest`. */
export const asStems = (model: VoiceModel): StemsModel => ({
  stems: ["voice", "rest"],
  read: async (x, frames) => {
    const { voice, rest } = await model(x, frames);
    return [voice, rest];
  },
});

/** Between a short-time grid of `size` samples at `sampleRate` and the model's: magnitudes onto the model's bins,
 *  and the model's share back onto the grid's bins. At 44.1 kHz with 4096 both are the identity. */
export class ModelGrid {
  readonly bins: number;
  private readonly to: Float32Array;
  private readonly from: Float32Array;
  private readonly sibilantFrom: number;

  constructor(sampleRate: number, size: number) {
    this.bins = (size >> 1) + 1;
    const binHz = sampleRate / size;
    this.to = Float32Array.from({ length: MODEL_BINS }, (_, k) => (k * MODEL_BIN_HZ) / binHz);
    this.from = Float32Array.from({ length: this.bins }, (_, j) => (j * binHz) / MODEL_BIN_HZ);
    this.sibilantFrom = Math.round(SIBILANT_FROM_HZ / MODEL_BIN_HZ);
  }

  /** The two channels' magnitudes on the model's bins, into `out` at [0, 1024) and [1024, 2048). */
  magnitudes(lre: Float32Array, lim: Float32Array, rre: Float32Array, rim: Float32Array, out: Float32Array) {
    const last = this.bins - 1;
    for (let k = 0; k < MODEL_BINS; k++) {
      const x = this.to[k]!, i = Math.min(last - 1, Math.floor(x)), a = Math.min(1, x - i);
      const l0 = Math.hypot(lre[i]!, lim[i]!), l1 = Math.hypot(lre[i + 1]!, lim[i + 1]!);
      const r0 = Math.hypot(rre[i]!, rim[i]!), r1 = Math.hypot(rre[i + 1]!, rim[i + 1]!);
      out[k] = l0 + (l1 - l0) * a;
      out[MODEL_BINS + k] = r0 + (r1 - r0) * a;
    }
  }

  /** One channel's share (model bins, at `channel`·1024 of `share`) on the grid's bins. */
  share(share: Float32Array, channel: number, out: Float32Array) {
    const base = channel * MODEL_BINS;
    let high = 0;
    for (let k = this.sibilantFrom; k < MODEL_BINS; k++) high += share[base + k]!;
    high /= MODEL_BINS - this.sibilantFrom;
    for (let j = 0; j < this.bins; j++) {
      const x = this.from[j]!;
      if (x >= MODEL_BINS - 1) {
        out[j] = high;
        continue;
      }
      const i = Math.floor(x), a = x - i;
      out[j] = share[base + i]! + (share[base + i + 1]! - share[base + i]!) * a;
    }
  }
}

/** The windows the offline form reads: `window` frames every `step` frames, so each frame is read in
 *  window / step windows; its share is their mean, each weighted by a Hann taper over its window (a frame near a
 *  window's edge has less of the U-Net's context there). Windows of 256 frames (5.9 s), chosen by measurement on
 *  real music (docs/music.md § separation, the voice of song 1): windows of 64 frames (1.5 s, `QUICK`, what the
 *  effect streams), each brought to a mastered level, hear a voice in quiet passages of music that has none. On
 *  voiceless BabySlakh songs the rest kept a median 21.7 dB SDR with them, 35.5 dB with 256 frames and both
 *  models. Windows of 512 frames measured within 0.3 dB of 256 on real music and 0.5 to 1 dB worse on the
 *  mixtures of separation.test.ts. */
export const OFFLINE = { window: 256, step: 64 };
/** The `"quick"` method's windows: 1.5 s, the effect's own. */
export const QUICK = { window: 64, step: 16 };

/** Each stem's share of every frame of `magnitudes` ([channel][frame][1024], `frames` frames), by the model read
 *  in overlapping windows: the Wiener ratio of the squared estimates, y_i² / Σ y² (Spleeter's own masks, its
 *  `separation_exponent` 2). Out: one array a stem, the same layout. */
export async function stemShares(model: StemsModel, magnitudes: Float32Array, frames: number, progress?: (done: number) => void, plan = OFFLINE): Promise<Float32Array[]> {
  const { window: W, step } = plan;
  const n = model.stems.length;
  const out = Array.from({ length: n }, () => new Float32Array(2 * frames * MODEL_BINS));
  const weights = new Float32Array(frames);
  const taper = Float32Array.from({ length: W }, (_, t) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (t + 0.5)) / W));
  const x = new Float32Array(2 * W * MODEL_BINS);
  for (let start = step - W; start < frames; start += step) {
    x.fill(0);
    for (let c = 0; c < 2; c++)
      for (let t = 0; t < W; t++) {
        const f = start + t;
        if (f >= 0 && f < frames) x.set(magnitudes.subarray((c * frames + f) * MODEL_BINS, (c * frames + f + 1) * MODEL_BINS), (c * W + t) * MODEL_BINS);
      }
    level(x, W);
    const ys = await model.read(x, W);
    for (let t = 0; t < W; t++) {
      const f = start + t;
      if (f < 0 || f >= frames) continue;
      const g = taper[t]!;
      weights[f] = weights[f]! + g;
      for (let c = 0; c < 2; c++) {
        const from = (c * W + t) * MODEL_BINS, at = (c * frames + f) * MODEL_BINS;
        for (let k = 0; k < MODEL_BINS; k++) {
          let all = 1e-10;
          for (let s = 0; s < n; s++) all += ys[s]![from + k]! ** 2;
          for (let s = 0; s < n; s++) out[s]![at + k] = out[s]![at + k]! + (g * (ys[s]![from + k]! ** 2 + 1e-10 / n)) / all;
        }
      }
    }
    progress?.(Math.min(1, (start + W) / (frames + W)));
  }
  for (const o of out)
    for (let c = 0; c < 2; c++)
      for (let f = 0; f < frames; f++) {
        const g = weights[f]! || 1, at = (c * frames + f) * MODEL_BINS;
        for (let k = 0; k < MODEL_BINS; k++) o[at + k] = o[at + k]! / g;
      }
  return out;
}

/** The voice's share of every frame of `magnitudes` ([channel][frame][1024], `frames` frames), by the two-stem
 *  model read in overlapping windows. Out: the same layout. */
export async function shares(model: VoiceModel, magnitudes: Float32Array, frames: number, progress?: (done: number) => void, plan = OFFLINE): Promise<Float32Array> {
  return (await stemShares(asStems(model), magnitudes, frames, progress, plan))[0]!;
}

/** A recording's stems by a model of stems: each the recording's spectrum times its share, and the last the
 *  recording less the others, so that they add up to it exactly. The model reads the recording at 44.1 kHz; each
 *  stem is brought back to the recording's rate. */
export async function modelStems(pcm: Pcm, model: StemsModel, progress?: (done: number) => void, options: { voice?: VoiceModel; plan?: typeof OFFLINE } = {}): Promise<Record<string, Pcm>> {
  const fs = pcm.sampleRate;
  const mono = pcm.channels.length < 2;
  const left = resample(pcm.channels[0]!, fs, MODEL_RATE), right = mono ? left : resample(pcm.channels[1]!, fs, MODEL_RATE);
  const n = left.length, size = MODEL_SIZE, hop = MODEL_HOP;
  const frames = Math.ceil((n + size) / hop);
  const startOf = (t: number) => (t + 1) * hop - size;
  const fft = new StereoFft(size);
  const w = makeWindow("hann", size);
  const bins = fft.bins;
  const grid = new ModelGrid(MODEL_RATE, size);
  const l = new Float64Array(size), r = new Float64Array(size);
  const spectra = Array.from({ length: 4 }, () => new Float32Array(bins)) as [Float32Array, Float32Array, Float32Array, Float32Array];
  const kept = new Float32Array(frames * bins * 4);
  const mags = new Float32Array(2 * frames * MODEL_BINS);
  const pair = new Float32Array(2 * MODEL_BINS);
  for (let t = 0; t < frames; t++) {
    const start = startOf(t);
    for (let j = 0; j < size; j++) {
      const i = start + j;
      l[j] = i >= 0 && i < n ? left[i]! * w[j]! : 0;
      r[j] = i >= 0 && i < n ? right[i]! * w[j]! : 0;
    }
    fft.forward(l, r, ...spectra);
    for (let s = 0; s < 4; s++) kept.set(spectra[s]!, (t * 4 + s) * bins);
    grid.magnitudes(...spectra, pair);
    mags.set(pair.subarray(0, MODEL_BINS), t * MODEL_BINS);
    mags.set(pair.subarray(MODEL_BINS), (frames + t) * MODEL_BINS);
  }
  progress?.(0.1);
  const two = options.voice && model.stems.length > 2;
  const share = await stemShares(model, mags, frames, progress && ((d) => progress(0.1 + (two ? 0.5 : 0.8) * d)), options.plan);
  if (two) mergeVoice(share, (await stemShares(asStems(options.voice!), mags, frames, progress && ((d) => progress(0.6 + 0.3 * d)), options.plan))[0]!);
  let sum = 0;
  for (let j = 0; j < size; j++) sum += w[j]! * w[j]!;
  const norm = hop / sum;
  const back = (c: Float64Array) => {
    const at = resample(Float32Array.from(c), MODEL_RATE, fs);
    const out = new Float32Array(pcm.channels[0]!.length);
    out.set(at.subarray(0, out.length));
    return out;
  };
  const out: Record<string, Pcm> = {};
  const gl = new Float32Array(bins), gr = new Float32Array(bins);
  for (const [s, name] of model.stems.slice(0, -1).entries()) {
    const vl = new Float64Array(n), vr = new Float64Array(n);
    for (let t = 0; t < frames; t++) {
      pair.set(share[s]!.subarray(t * MODEL_BINS, (t + 1) * MODEL_BINS), 0);
      pair.set(share[s]!.subarray((frames + t) * MODEL_BINS, (frames + t + 1) * MODEL_BINS), MODEL_BINS);
      grid.share(pair, 0, gl);
      grid.share(pair, 1, gr);
      for (let k = 0; k < bins; k++) {
        spectra[0][k] = kept[(t * 4) * bins + k]! * gl[k]!;
        spectra[1][k] = kept[(t * 4 + 1) * bins + k]! * gl[k]!;
        spectra[2][k] = kept[(t * 4 + 2) * bins + k]! * gr[k]!;
        spectra[3][k] = kept[(t * 4 + 3) * bins + k]! * gr[k]!;
      }
      fft.inverse(...spectra, l, r);
      const start = startOf(t);
      for (let j = 0; j < size; j++) {
        const i = start + j;
        if (i < 0 || i >= n) continue;
        vl[i] = vl[i]! + l[j]! * w[j]! * norm;
        vr[i] = vr[i]! + r[j]! * w[j]! * norm;
      }
    }
    out[name] = { sampleRate: fs, channels: mono ? [back(vl)] : [back(vl), back(vr)] };
  }
  progress?.(1);
  const made = Object.values(out);
  out[model.stems.at(-1)!] = { sampleRate: fs, channels: pcm.channels.map((c, i) => Float32Array.from(c, (v, j) => made.reduce((x, m) => x - m.channels[i]![j]!, v))) };
  return out;
}

/** The voice's share as the mean of two models' (the four-stem model's in `shares`, the two-stem model's in
 *  `voice`), in place; the other stems keep their proportions of what is left. Each model leaves voice in the rest
 *  where the other does not (docs/music.md § separation: the rest 0.2 to 0.6 dB nearer its truth than either). */
function mergeVoice(shares: Float32Array[], voice: Float32Array) {
  const v4 = shares[0]!;
  for (let i = 0; i < v4.length; i++) {
    const v = 0.5 * (v4[i]! + voice[i]!), scale = (1 - v) / Math.max(1e-9, 1 - v4[i]!);
    for (let s = 1; s < shares.length; s++) shares[s]![i] = shares[s]![i]! * scale;
    v4[i] = v;
  }
}

/** A recording's voice by the model, and the rest: the recording less the voice, so the two add up to it exactly.
 *  With `stems` (the four-stem model) the voice's share is the mean of both models'. The model reads the recording
 *  at 44.1 kHz; the voice is brought back to the recording's rate. */
export async function modelVoice(pcm: Pcm, model: VoiceModel, progress?: (done: number) => void, options: { stems?: StemsModel; plan?: typeof OFFLINE } = {}): Promise<{ voice: Pcm; rest: Pcm }> {
  const made = options.stems ? await modelStems(pcm, options.stems, progress, { voice: model, plan: options.plan }) : await modelStems(pcm, asStems(model), progress, { plan: options.plan });
  const voice = made.voice!;
  return { voice, rest: { sampleRate: pcm.sampleRate, channels: pcm.channels.map((c, i) => Float32Array.from(c, (v, j) => v - voice.channels[i]![j]!)) } };
}

/** One stream of frames to the model and its shares back, as an effect runs. `push` gives frame `t`'s magnitudes
 *  (model bins, both channels: 2048 values) in order from 0; `share(t)` is frame t's share (2048 values: the model
 *  bins of each channel), or null when it has not come. It is asked `lookahead` frames after frame t was pushed. */
export interface ShareStream {
  push(magnitudes: Float32Array): void;
  share(t: number): Float32Array | null;
}

/** What gives an effect the model: the frames a share comes after its frame, and a stream for each effect. */
export interface Separator {
  /** "normal" or "low", as the effect's `latency` asks. */
  stream(latency: "normal" | "low"): { lookahead: number; stream: ShareStream };
}

/** How a stream reads the model as the frames come: every `every` frames, the last `window` frames, the shares of
 *  the newest `every` frames but the last `ahead` (the frames the U-Net sees after a frame). The model's answer must
 *  come within `slack` frames, or the frame keeps the share before it. */
export interface StreamPlan {
  window: number;
  every: number;
  ahead: number;
  slack: number;
}

/** The plans for `latency` "normal" and "low", chosen by measurement (docs/music.md § separation). A read of 64
 *  frames takes about 60 ms in onnxruntime-web's wasm build on one thread (Chrome, Linux arm64, 2026-11-12): three
 *  hops of 21 ms at 48 kHz. So a read every four frames, and four frames for its answer. */
export const STREAM_PLANS: Record<"normal" | "low", StreamPlan> = {
  normal: { window: 64, every: 4, ahead: 8, slack: 4 },
  low: { window: 64, every: 4, ahead: 2, slack: 4 },
};

export const planLookahead = (p: StreamPlan) => p.ahead + p.every - 1 + p.slack;

/** A stream that reads `model` by `plan` (the studio's worker, or Node). What it counts: the model's reads, the
 *  frames whose share came late (they kept the share before), and the longest a read took in frames. */
export class ModelStream implements ShareStream {
  readonly plan: StreamPlan;
  private readonly model: VoiceModel;
  private readonly ring: Float32Array;
  private pushed = 0;
  private busy = false;
  private pending: Promise<void> = Promise.resolve();
  private readonly ready = new Map<number, Float32Array>();
  private last: Float32Array | null = null;
  readonly counts: { reads: number; skipped: number; late: number; slowestFrames: number };

  constructor(model: VoiceModel, plan: StreamPlan, counts = { reads: 0, skipped: 0, late: 0, slowestFrames: 0 }) {
    this.model = model;
    this.plan = plan;
    this.counts = counts;
    this.ring = new Float32Array(plan.window * 2 * MODEL_BINS);
  }

  push(magnitudes: Float32Array) {
    const { window: W } = this.plan;
    this.ring.set(magnitudes, (this.pushed % W) * 2 * MODEL_BINS);
    this.pushed++;
    if (this.pushed % this.plan.every === 0) this.read();
  }

  private read() {
    if (this.busy) {
      this.counts.skipped++;
      return;
    }
    const { window: W, every, ahead } = this.plan;
    const newest = this.pushed - 1, at = this.pushed;
    // Oldest first, channel-major; frames before the stream's start are silence.
    const x = new Float32Array(2 * W * MODEL_BINS);
    for (let t = 0; t < W; t++) {
      const f = newest - W + 1 + t;
      if (f < 0) continue;
      const src = (f % W) * 2 * MODEL_BINS;
      for (let c = 0; c < 2; c++) x.set(this.ring.subarray(src + c * MODEL_BINS, src + (c + 1) * MODEL_BINS), (c * W + t) * MODEL_BINS);
    }
    level(x, W);
    this.busy = true;
    this.counts.reads++;
    this.pending = this.model(x, W).then(({ voice, rest }) => {
      this.busy = false;
      this.counts.slowestFrames = Math.max(this.counts.slowestFrames, this.pushed - at);
      for (let t = W - ahead - every; t < W - ahead; t++) {
        const f = newest - W + 1 + t;
        if (f < 0) continue;
        const share = new Float32Array(2 * MODEL_BINS);
        for (let c = 0; c < 2; c++) shareOf(voice, rest, (c * W + t) * MODEL_BINS, share, c);
        this.ready.set(f, share);
      }
    }, () => {
      this.busy = false;
    });
  }

  /** Resolves when the read under way has answered (a test that stands for a worker always on time awaits it). */
  idle(): Promise<void> {
    return this.pending;
  }

  share(t: number): Float32Array | null {
    const s = this.ready.get(t);
    for (const k of this.ready.keys()) if (k <= t) this.ready.delete(k);
    if (s) this.last = s;
    else this.counts.late++;
    return s ?? this.last;
  }
}

/** A separator over a model, for a renderer in Node or a page: each effect gets its own stream. `streams`: the
 *  last eight made (a renderer makes its effects again on an edit); `counts`: all of theirs, added. */
export function modelSeparator(model: VoiceModel, plans = STREAM_PLANS): Separator & { streams: ModelStream[]; counts: ModelStream["counts"] } {
  const streams: ModelStream[] = [];
  const counts = { reads: 0, skipped: 0, late: 0, slowestFrames: 0 };
  return {
    streams,
    counts,
    stream(latency) {
      const s = new ModelStream(model, plans[latency], counts);
      streams.push(s);
      if (streams.length > 8) streams.shift();
      return { lookahead: planLookahead(plans[latency]), stream: s };
    },
  };
}

/** The model's shares as the effects' masks: each frame's spectra held until its share is asked for, `lookahead`
 *  frames after it came. The same shape as the classical engine (`VoiceMasks`) for `VoiceStream`. */
export class ModelMasks {
  readonly size: number;
  readonly hop: number;
  readonly bins: number;
  readonly lookahead: number;
  private readonly grid: ModelGrid;
  private readonly stream: ShareStream;
  private readonly ring: { lre: Float32Array; lim: Float32Array; rre: Float32Array; rim: Float32Array }[];
  private readonly two = new Float32Array(2 * MODEL_BINS);
  private pushed = 0;

  constructor(sampleRate: number, size: number, from: { lookahead: number; stream: ShareStream }) {
    this.size = size;
    this.hop = size >> 2;
    this.bins = (size >> 1) + 1;
    this.lookahead = from.lookahead;
    this.stream = from.stream;
    this.grid = new ModelGrid(sampleRate, size);
    this.ring = Array.from({ length: this.lookahead + 1 }, () => ({ lre: new Float32Array(this.bins), lim: new Float32Array(this.bins), rre: new Float32Array(this.bins), rim: new Float32Array(this.bins) }));
  }

  frame(t: number) {
    return this.ring[t % this.ring.length]!;
  }

  push(lre: Float32Array, lim: Float32Array, rre: Float32Array, rim: Float32Array): number[] {
    const t = this.pushed++;
    const f = this.frame(t);
    f.lre.set(lre);
    f.lim.set(lim);
    f.rre.set(rre);
    f.rim.set(rim);
    this.grid.magnitudes(lre, lim, rre, rim, this.two);
    this.stream.push(this.two);
    return t - this.lookahead >= 0 ? [t - this.lookahead] : [];
  }

  /** Frame t's voice share on each bin of the two channels. None has come yet: none of it is the voice. */
  masks(t: number, left: Float32Array, right: Float32Array) {
    const share = this.stream.share(t);
    if (!share) {
      left.fill(0);
      right.fill(0);
      return;
    }
    this.grid.share(share, 0, left);
    this.grid.share(share, 1, right);
  }
}

/** A separator that keeps what each stream was given and answers no share (the first of two renders), and one that
 *  answers the shares read from all of it at once (the second). A render in Node or a worker with `method: "model"`
 *  is these two renders: the effects' inputs do not depend on the shares, so the second render's effects are given
 *  the frames the first one kept, and each frame's share is read with the whole recording around it. */
export async function twoRenders<T>(model: VoiceModel, render: (separator: Separator) => T, progress?: (done: number) => void, stems?: StemsModel): Promise<T> {
  const kept: { frames: Float32Array[] }[] = [];
  render({
    stream() {
      const mine = { frames: [] as Float32Array[] };
      kept.push(mine);
      return { lookahead: 0, stream: { push: (m) => void mine.frames.push(Float32Array.from(m)), share: () => null } };
    },
  });
  const answers: Float32Array[] = [];
  for (const [i, { frames }] of kept.entries()) {
    const n = frames.length;
    const mags = new Float32Array(2 * n * MODEL_BINS);
    frames.forEach((m, t) => {
      mags.set(m.subarray(0, MODEL_BINS), t * MODEL_BINS);
      mags.set(m.subarray(MODEL_BINS), (n + t) * MODEL_BINS);
    });
    const step = (from: number, of: number) => progress && ((d: number) => progress((i + from + of * d) / kept.length));
    if (!stems) {
      answers.push(await shares(model, mags, n, step(0, 1)));
      continue;
    }
    // With the four-stem model too, the voice's share is the mean of both models' (as `separate`'s).
    const both = await stemShares(stems, mags, n, step(0, 0.6));
    mergeVoice(both, await shares(model, mags, n, step(0.6, 0.4)));
    answers.push(both[0]!);
  }
  let next = 0;
  return render({
    stream() {
      const all = answers[next++], n = all ? all.length / (2 * MODEL_BINS) : 0;
      const out = new Float32Array(2 * MODEL_BINS);
      return {
        lookahead: 0,
        stream: {
          push() {},
          share(t) {
            if (!all || t >= n) return null;
            out.set(all.subarray(t * MODEL_BINS, (t + 1) * MODEL_BINS), 0);
            out.set(all.subarray((n + t) * MODEL_BINS, (n + t + 1) * MODEL_BINS), MODEL_BINS);
            return out;
          },
        },
      };
    },
  });
}
