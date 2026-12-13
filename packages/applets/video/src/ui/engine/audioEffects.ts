// ---------------------------------------------------------------------------
// Audio effects rack
// ---------------------------------------------------------------------------
// Each effect builds a small Web Audio subgraph and exposes an input/output
// node so they can be chained. Works with both AudioContext (live preview) and
// OfflineAudioContext (export), since both extend BaseAudioContext.
// ---------------------------------------------------------------------------

import { AudioEffectInstance, AudioEffectType } from "../../types";
import { uid } from "../../utils";

export interface AParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
  default: number;
}

export interface AudioEffectDef {
  type: AudioEffectType;
  name: string;
  params: AParamSpec[];
  /** Heard only in the headless render: the live preview plays the sound without it. */
  offline?: boolean;
  build(
    ctx: BaseAudioContext,
    params: Record<string, number>,
  ): { input: AudioNode; output: AudioNode };
}

const P = (
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  def: number,
): AParamSpec => ({ key, label, min, max, step, default: def });

function biquad(type: BiquadFilterType): AudioEffectDef["build"] {
  return (ctx, p) => {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = p.frequency ?? 1000;
    f.Q.value = p.q ?? 1;
    return { input: f, output: f };
  };
}

function makeDistortionCurve(amount: number) {
  const k = amount * 100;
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

function makeImpulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const len = Math.max(1, Math.floor(seconds * rate));
  const buf = ctx.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

export const AUDIO_EFFECTS: Record<AudioEffectType, AudioEffectDef> = {
  gain: {
    type: "gain",
    name: "Gain",
    params: [P("gain", "Gain", 0, 4, 0.01, 1)],
    build: (ctx, p) => {
      const g = ctx.createGain();
      g.gain.value = p.gain ?? 1;
      return { input: g, output: g };
    },
  },
  // Three bands, as the music studio's EQ: a low shelf at 250 Hz, a peak at 1 kHz (Q 0.8), a high shelf at 4 kHz.
  eq: {
    type: "eq",
    name: "EQ",
    params: [
      P("lowGain", "Low (dB)", -24, 24, 0.5, 0),
      P("midGain", "Mid (dB)", -24, 24, 0.5, 0),
      P("highGain", "High (dB)", -24, 24, 0.5, 0),
    ],
    build: (ctx, p) => {
      const low = ctx.createBiquadFilter();
      low.type = "lowshelf";
      low.frequency.value = 250;
      low.gain.value = p.lowGain ?? 0;
      const mid = ctx.createBiquadFilter();
      mid.type = "peaking";
      mid.frequency.value = 1000;
      mid.Q.value = 0.8;
      mid.gain.value = p.midGain ?? 0;
      const high = ctx.createBiquadFilter();
      high.type = "highshelf";
      high.frequency.value = 4000;
      high.gain.value = p.highGain ?? 0;
      low.connect(mid);
      mid.connect(high);
      return { input: low, output: high };
    },
  },
  lowpass: {
    type: "lowpass",
    name: "Low-pass Filter",
    params: [
      P("frequency", "Cutoff (Hz)", 40, 18000, 1, 1200),
      P("q", "Resonance", 0.1, 18, 0.1, 1),
    ],
    build: biquad("lowpass"),
  },
  highpass: {
    type: "highpass",
    name: "High-pass Filter",
    params: [
      P("frequency", "Cutoff (Hz)", 20, 12000, 1, 300),
      P("q", "Resonance", 0.1, 18, 0.1, 1),
    ],
    build: biquad("highpass"),
  },
  bandpass: {
    type: "bandpass",
    name: "Band-pass Filter",
    params: [
      P("frequency", "Center (Hz)", 40, 16000, 1, 1500),
      P("q", "Width (Q)", 0.1, 18, 0.1, 2),
    ],
    build: biquad("bandpass"),
  },
  compressor: {
    type: "compressor",
    name: "Compressor",
    params: [
      P("threshold", "Threshold (dB)", -60, 0, 1, -24),
      P("ratio", "Ratio", 1, 20, 0.5, 4),
      P("attack", "Attack (s)", 0, 1, 0.001, 0.003),
      P("release", "Release (s)", 0, 1, 0.01, 0.25),
    ],
    build: (ctx, p) => {
      const c = ctx.createDynamicsCompressor();
      c.threshold.value = p.threshold ?? -24;
      c.ratio.value = p.ratio ?? 4;
      c.attack.value = p.attack ?? 0.003;
      c.release.value = p.release ?? 0.25;
      c.knee.value = 24;
      return { input: c, output: c };
    },
  },
  reverb: {
    type: "reverb",
    name: "Reverb",
    params: [P("decay", "Decay (s)", 0.2, 6, 0.1, 2), P("mix", "Mix", 0, 1, 0.01, 0.35)],
    build: (ctx, p) => {
      const input = ctx.createGain();
      const output = ctx.createGain();
      const conv = ctx.createConvolver();
      conv.buffer = makeImpulse(ctx, p.decay ?? 2, 3);
      const wet = ctx.createGain();
      wet.gain.value = p.mix ?? 0.35;
      const dry = ctx.createGain();
      dry.gain.value = 1 - (p.mix ?? 0.35) * 0.5;
      input.connect(dry);
      dry.connect(output);
      input.connect(conv);
      conv.connect(wet);
      wet.connect(output);
      return { input, output };
    },
  },
  delay: {
    type: "delay",
    name: "Delay / Echo",
    params: [
      P("time", "Time (s)", 0.02, 1.5, 0.01, 0.3),
      P("feedback", "Feedback", 0, 0.95, 0.01, 0.4),
      P("mix", "Mix", 0, 1, 0.01, 0.35),
    ],
    build: (ctx, p) => {
      const input = ctx.createGain();
      const output = ctx.createGain();
      const delay = ctx.createDelay(2.0);
      delay.delayTime.value = p.time ?? 0.3;
      const fb = ctx.createGain();
      fb.gain.value = p.feedback ?? 0.4;
      const wet = ctx.createGain();
      wet.gain.value = p.mix ?? 0.35;
      input.connect(output);
      input.connect(delay);
      delay.connect(fb);
      fb.connect(delay);
      delay.connect(wet);
      wet.connect(output);
      return { input, output };
    },
  },
  distortion: {
    type: "distortion",
    name: "Distortion",
    params: [P("amount", "Drive", 0, 1, 0.01, 0.4), P("mix", "Mix", 0, 1, 0.01, 1)],
    build: (ctx, p) => {
      const input = ctx.createGain();
      const output = ctx.createGain();
      const ws = ctx.createWaveShaper();
      ws.curve = makeDistortionCurve(p.amount ?? 0.4);
      ws.oversample = "2x";
      const wet = ctx.createGain();
      wet.gain.value = p.mix ?? 1;
      const dry = ctx.createGain();
      dry.gain.value = 1 - (p.mix ?? 1);
      input.connect(dry);
      dry.connect(output);
      input.connect(ws);
      ws.connect(wet);
      wet.connect(output);
      return { input, output };
    },
  },
  // The two offline ops: the headless renderer runs them with ffmpeg (afftdn; ebur128, then one gain and alimiter).
  // A live graph cannot measure a whole mix before it plays, so the preview passes the sound through (`offline`).
  denoise: {
    type: "denoise",
    name: "Denoise",
    offline: true,
    params: [P("reduction", "Reduction (dB)", 0.01, 97, 0.5, 12), P("floor", "Noise floor (dB)", -80, -20, 1, -50)],
    build: passThrough,
  },
  loudness: {
    type: "loudness",
    name: "Loudness",
    offline: true,
    params: [P("target", "Target (LUFS)", -70, -5, 0.5, -14), P("peak", "Peak (dBFS)", -9, 0, 0.1, -1)],
    build: passThrough,
  },
};

function passThrough(ctx: BaseAudioContext): { input: AudioNode; output: AudioNode } {
  const g = ctx.createGain();
  return { input: g, output: g };
}

export const AUDIO_EFFECT_LIST = Object.values(AUDIO_EFFECTS);

export function createAudioEffect(type: AudioEffectType): AudioEffectInstance {
  const def = AUDIO_EFFECTS[type];
  const params: Record<string, number> = {};
  for (const p of def.params) params[p.key] = p.default;
  return { id: uid("afx"), type, enabled: true, params };
}

/** Build a serial chain of enabled audio effects; null if none. */
export function buildAudioChain(
  ctx: BaseAudioContext,
  effects: AudioEffectInstance[] | undefined,
): { input: AudioNode; output: AudioNode } | null {
  const enabled = (effects ?? []).filter((e) => e.enabled && AUDIO_EFFECTS[e.type]);
  if (!enabled.length) return null;
  let firstInput: AudioNode | null = null;
  let prevOutput: AudioNode | null = null;
  for (const e of enabled) {
    const { input, output } = AUDIO_EFFECTS[e.type].build(ctx, e.params);
    if (!firstInput) firstInput = input;
    if (prevOutput) prevOutput.connect(input);
    prevOutput = output;
  }
  if (!firstInput || !prevOutput) return null;
  return { input: firstInput, output: prevOutput };
}
