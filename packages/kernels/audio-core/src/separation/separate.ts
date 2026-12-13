// A recording as stems: the voice, the drums, the bass and the rest. The voice is the models' (`method: "model"`,
// the default, where a model is given: ./model.ts, the whole recording read in overlapping windows of 5.9 s) or
// the classical engine's, as `voiceRemove`'s, with the whole recording as its look-ahead and its history: the melody's path is the best through the whole piece, and
// REPET finds a frame's repeats anywhere in it (Rafii & Pardo's REPET-SIM as published). Then, of what is not the
// voice:
//
// - drums: the percussive part (Fitzgerald's median filtering, the engine's harmonic share);
// - bass: the harmonic part under 150 Hz (falling to nothing at 400 Hz), and the harmonics of the lowest strong
//   pitch from 35 to 250 Hz up to 1.2 kHz (a sub-harmonic sum on the low band, the median over five frames);
// - other: the rest, so that the four add up to the recording.
//
// Each stem is the recording's spectrum times a soft mask; the masks sum to one in every bin. With a model of
// stems (`stemsModel`: Spleeter's four U-Nets), every stem is the model's: the Wiener ratio of its estimates, the
// last stem the recording less the others; with the two-stem model too, the voice's share is the mean of both
// models'. With the two-stem model alone, the voice is the model's and the rest (the recording less the
// voice) is split into drums, bass and other as above, with no voice in it. `method: "quick"` reads one model (the
// two-stem model where it is given) in windows of 1.5 s: a third of the work, and the voice of song 1 heard as bad.
import { window as makeWindow } from "../fft";
import type { Pcm } from "../performance";
import { voiceOptions, type VoiceSpec } from "../effects/voice";
import { StereoFft, VoiceMasks } from "./engine";
import { modelStems, modelVoice, QUICK, type StemsModel, type VoiceModel } from "./model";

export const STEMS = ["voice", "drums", "bass", "other"] as const;
export type Stem = (typeof STEMS)[number];

export const SEPARATE_METHODS = ["model", "quick", "classical"] as const;
export type SeparateMethod = (typeof SEPARATE_METHODS)[number];

export interface SeparateOptions extends Omit<VoiceSpec, "kind" | "amount" | "latency" | "history" | "method"> {
  /** "model" (the default): both models where both are given, in windows of 5.9 s. "quick": one model (the
   *  two-stem model where it is given) in windows of 1.5 s. "classical", or one classical estimate alone. With no
   *  model given, "model" and "quick" are "classical". */
  method?: SeparateMethod | Exclude<VoiceSpec["method"], "model">;
  /** The stems to make. Default all four. */
  stems?: readonly Stem[];
  /** Told now and then how far the work is, 0..1. */
  progress?: (done: number) => void;
  /** The model `method: "model"` reads. None: the classical method, whatever `method` says. */
  model?: VoiceModel;
  /** A model of stems: with it, `method: "model"` takes every stem from it (it goes before `model`). */
  stemsModel?: StemsModel;
}

const raisedCosine = (x: number) => (x >= 1 ? 0 : x <= 0 ? 1 : 0.5 + 0.5 * Math.cos(Math.PI * x));

/** The recording's stems, each with its channels and rate, and the method that made the voice. A model that fails
 *  (its files could not be fetched) leaves the classical method, and `failed` says why. */
export async function separate(pcm: Pcm, options: SeparateOptions = {}): Promise<Partial<Record<Stem, Pcm>> & { method: "model" | "quick" | "classical"; failed?: string }> {
  const wanted = new Set(options.stems ?? STEMS);
  const method = options.method ?? "model";
  if ((method !== "model" && method !== "quick") || !(options.model || options.stemsModel)) return { ...classical(pcm, options, wanted, false), method: "classical" };
  const progress = options.progress;
  const quick = method === "quick";
  const plan = quick ? QUICK : undefined;
  // "quick" reads the two-stem model alone where it is given; "model" reads both where both are.
  const stemsModel = quick && options.model ? undefined : options.stemsModel;
  const fallBack = (e: unknown) => ({ ...classical(pcm, options, wanted, false), method: "classical" as const, failed: e instanceof Error ? e.message : String(e) });
  if (stemsModel) {
    let made: Record<string, Pcm>;
    try {
      made = await modelStems(pcm, stemsModel, progress, { plan, ...(quick ? {} : { voice: options.model }) });
    } catch (e) {
      return fallBack(e);
    }
    const out: Partial<Record<Stem, Pcm>> = {};
    for (const stem of wanted) if (made[stem]) out[stem] = made[stem];
    return { ...out, method };
  }
  let made: { voice: Pcm; rest: Pcm };
  try {
    made = await modelVoice(pcm, options.model!, progress && ((d) => progress(0.5 * d)), { plan });
  } catch (e) {
    return fallBack(e);
  }
  const { voice, rest } = made;
  const others = wanted.has("drums") || wanted.has("bass") || wanted.has("other") ? classical(rest, { ...options, progress: progress && ((d) => progress(0.5 + 0.5 * d)) }, wanted, true) : {};
  return { ...others, ...(wanted.has("voice") ? { voice } : {}), method };
}

/** The classical stems; `voiceless`: the recording has no voice (the model took it), so its share is none. */
function classical(pcm: Pcm, options: SeparateOptions, wanted: Set<Stem>, voiceless: boolean): Partial<Record<Stem, Pcm>> {
  const fs = pcm.sampleRate;
  const spec = { ...options, kind: "voiceRemove", method: options.method === "quick" ? "model" : options.method } as VoiceSpec;
  const engine = new VoiceMasks({ ...voiceOptions(spec, fs), lag: Infinity, history: Infinity });
  const size = engine.size, hop = engine.hop, bins = engine.bins;
  const left = pcm.channels[0]!, right = pcm.channels[1] ?? left;
  const n = left.length;
  const frames = Math.ceil((n + size) / hop);
  const fft = new StereoFft(size);
  const w = makeWindow("hann", size);
  const l = new Float64Array(size), r = new Float64Array(size);
  const spectra = Array.from({ length: 4 }, () => new Float32Array(bins)) as [Float32Array, Float32Array, Float32Array, Float32Array];
  // Frame t covers the samples up to (t + 1)·hop − 1, a window long.
  const startOf = (t: number) => (t + 1) * hop - size;
  for (let t = 0; t < frames; t++) {
    const start = startOf(t);
    for (let j = 0; j < size; j++) {
      const i = start + j;
      l[j] = i >= 0 && i < n ? left[i]! * w[j]! : 0;
      r[j] = i >= 0 && i < n ? right[i]! * w[j]! : 0;
    }
    fft.forward(l, r, ...spectra);
    engine.push(...spectra);
    if (t % 200 === 0) options.progress?.((0.4 * t) / frames);
  }
  engine.end();
  let sum = 0;
  for (let j = 0; j < size; j++) sum += w[j]! * w[j]!;
  const norm = hop / sum;
  const made = voiceless ? [...wanted].filter((s) => s !== "voice") : [...wanted];
  const out = Object.fromEntries(made.map((stem) => [stem, [new Float64Array(n), new Float64Array(n)]])) as Partial<Record<Stem, [Float64Array, Float64Array]>>;
  const voice = new Float32Array(bins);
  const masks: Record<Stem, Float32Array> = { voice, drums: new Float32Array(bins), bass: new Float32Array(bins), other: new Float32Array(bins) };
  const binHz = fs / size;
  const low = Float32Array.from({ length: bins }, (_, k) => raisedCosine(Math.log2(Math.max(k * binHz, 1) / 150) / Math.log2(400 / 150)));
  const bassF0 = bassLine(engine, frames, binHz);
  for (let t = 0; t < frames; t++) {
    const f = engine.frame(t);
    if (voiceless) voice.fill(0);
    else engine.mask(t, voice);
    const f0 = bassF0[t]!;
    for (let k = 0; k < bins; k++) {
      const rest = 1 - voice[k]!;
      const h = f.harmonic![k]!;
      let comb = 0;
      if (f0 > 0 && k * binHz < 1200) {
        const at = (k * binHz) / f0, harmonic = Math.round(at);
        if (harmonic >= 1) comb = raisedCosine(Math.abs(at - harmonic) * f0 / Math.max(2 * binHz, harmonic * f0 * 0.03));
      }
      const bass = Math.max(low[k]!, comb);
      masks.drums[k] = rest * (1 - h);
      masks.bass[k] = rest * h * bass;
      masks.other[k] = rest * h * (1 - bass);
    }
    const start = startOf(t);
    for (const stem of made) {
      const m = masks[stem];
      for (let k = 0; k < bins; k++) {
        const g = m[k]!;
        spectra[0][k] = f.lre[k]! * g;
        spectra[1][k] = f.lim[k]! * g;
        spectra[2][k] = f.rre[k]! * g;
        spectra[3][k] = f.rim[k]! * g;
      }
      fft.inverse(...spectra, l, r);
      const [ol, or] = out[stem]!;
      for (let j = 0; j < size; j++) {
        const i = start + j;
        if (i < 0 || i >= n) continue;
        ol[i] = ol[i]! + l[j]! * w[j]! * norm;
        or[i] = or[i]! + r[j]! * w[j]! * norm;
      }
    }
    if (t % 200 === 0) options.progress?.(0.4 + (0.6 * t) / frames);
  }
  options.progress?.(1);
  const channels = pcm.channels.length > 1 ? 2 : 1;
  return Object.fromEntries(Object.entries(out).map(([stem, [ol, or]]) => [stem, { sampleRate: fs, channels: [Float32Array.from(ol), Float32Array.from(or)].slice(0, channels) }])) as Partial<Record<Stem, Pcm>>;
}

/** The bass's pitch per frame (0: none): the strongest of a four-harmonic sum on the harmonic layer from 35 to
 *  250 Hz, at least a twentieth of the frame's low band, the median over five frames. */
function bassLine(engine: VoiceMasks, frames: number, binHz: number): Float32Array {
  const raw = new Float32Array(frames);
  const steps = 160; // 25 cents from 35 Hz to 250 Hz
  for (let t = 0; t < frames; t++) {
    const f = engine.frame(t);
    const at = (hz: number) => {
      const x = hz / binHz, k = Math.floor(x), a = x - k;
      if (k + 1 >= f.mag.length) return 0;
      return (f.mag[k]! * (1 - a) + f.mag[k + 1]! * a) * (f.harmonic![k]! * (1 - a) + f.harmonic![k + 1]! * a);
    };
    let best = 0, bestHz = 0, total = 0;
    for (let k = Math.ceil(35 / binHz); k <= 500 / binHz; k++) total += f.mag[k]! * f.harmonic![k]!;
    for (let i = 0; i <= steps; i++) {
      const hz = 35 * 2 ** ((i * 25) / 1200);
      const v = at(hz) + 0.7 * at(2 * hz) + 0.5 * at(3 * hz) + 0.35 * at(4 * hz);
      if (v > best) {
        best = v;
        bestHz = hz;
      }
    }
    raw[t] = total > 0 && at(bestHz) > 0.05 * total ? bestHz : 0;
  }
  const out = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    const near = Array.from(raw.subarray(Math.max(0, t - 2), Math.min(frames, t + 3))).sort((a, b) => a - b);
    out[t] = near[near.length >> 1]!;
  }
  return out;
}
