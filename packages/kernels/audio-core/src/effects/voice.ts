// `voiceRemove` and `voiceIsolate`: a song's lead voice taken out of a recording, or kept alone. One algorithm with
// two outputs that add up to the input (`separation/engine.ts` says the methods). Two kinds, not one kind with a
// switch, because the element then says what it does where it is written: `<voiceRemove />` on a track is an
// instrumental, `<voiceIsolate />` is an a cappella.
//
// Two engines, named by `method`: "model" (the default: Spleeter's two-stem U-Nets, separation/model.ts, where the
// place that runs the kernel gives the model as `ctx.separator`) and "classical" (separation/engine.ts: no weights,
// no download), or one of the classical estimates alone. With no model given, "model" is the classical method.
//
// The masks need sound after the frame they decide (the harmonic share's median over time, the melody's path), so
// the output is late by `latency` frames: the renderer delays the other parts by the same. REPET reads only the
// `history` seconds before (and the look-ahead): the offline `separate` reads the whole recording.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect, type KernelContext } from "../registry";
import { VoiceMasks, type EngineOptions, type SeparationMethod } from "../separation/engine";
import { ModelMasks } from "../separation/model";
import { classicalSource, VoiceStream } from "../separation/stream";
import { choice, flag, num } from "./spec";

export interface VoiceSpec extends EffectSpec {
  /** 0..1: how much of the voice is taken out (`voiceRemove`) or of the rest (`voiceIsolate`). Default 1. */
  amount?: number;
  /** "model" (the default: the trained model, where it is given), "classical" (centre, melody and repet together,
   *  by their weights), or one classical estimate alone. */
  method?: VoiceMethod;
  /** The classical method's weights, each 0..4. Defaults 1, 2, 1. */
  centerWeight?: number;
  melodyWeight?: number;
  repetWeight?: number;
  /** 0..1: how far the two channels' similarity may fall from 1 and still count as the centre. Default 0.3. */
  width?: number;
  /** The band the voice is taken from: below `lowHz` (the bass, the kick) and above `highHz` nothing is changed.
   *  Defaults 120 and 8000 Hz; each edge is an octave of raised cosine centred on it. */
  lowHz?: number;
  highHz?: number;
  /** Keep the percussive part out of the voice (its consonants excepted). Default true. */
  percussion?: boolean;
  /** "normal": a window of 85 ms and 107 ms of look-ahead (192 ms late at 48 kHz). "low": 43 ms and 53 ms (96 ms
   *  late). At 48 kHz. */
  latency?: "normal" | "low";
  /** Seconds before a frame where REPET looks for the background. Default 8. */
  history?: number;
}

export type VoiceMethod = "model" | SeparationMethod;
export const VOICE_METHODS = ["model", "classical", "center", "melody", "repet"] as const;

/** The classical engine's options for a spec, at a sample rate. `separate` passes `lag` and `history` as Infinity. */
export function voiceOptions(spec: VoiceSpec, sampleRate: number): EngineOptions {
  const low = choice(spec.latency, ["normal", "low"] as const, "normal") === "low";
  // 85 ms (or 43) in a power of two: 4096 at 44.1 and 48 kHz.
  const size = 2 ** Math.round(Math.log2(sampleRate * (low ? 0.0427 : 0.0853)));
  const frameSeconds = size / 4 / sampleRate;
  // Three hops of look-ahead for the harmonic share's median (seven frames), two for the melody's path.
  return {
    sampleRate,
    size,
    hpssReach: 3,
    lag: 2,
    history: Math.round(num(spec.history, 8, 2, 30) / frameSeconds),
    method: ((m) => (m === "model" ? "classical" : m))(choice(spec.method, VOICE_METHODS, "model")),
    weights: { center: num(spec.centerWeight, 1, 0, 4), melody: num(spec.melodyWeight, 2, 0, 4), repet: num(spec.repetWeight, 1, 0, 4) },
    width: num(spec.width, 0.3, 0.01, 1),
    lowHz: num(spec.lowHz, 120, 20, 2000),
    highHz: Math.max(num(spec.lowHz, 120, 20, 2000) * 2, num(spec.highHz, 8000, 1000, 0.45 * sampleRate)),
    percussion: flag(spec.percussion, true),
  };
}

function voiceEffect(keepVoice: boolean) {
  return (spec: EffectSpec, ctx: KernelContext): Effect => {
    const amount = num((spec as VoiceSpec).amount, 1, 0, 1);
    const options = voiceOptions(spec as VoiceSpec, ctx.sampleRate);
    const model = choice((spec as VoiceSpec).method, VOICE_METHODS, "model") === "model" && ctx.separator;
    const latency = choice((spec as VoiceSpec).latency, ["normal", "low"] as const, "normal");
    // The model's grid is a 4096-sample window at 44.1 kHz; at another rate the window is the same 4096 samples.
    const source = model ? new ModelMasks(ctx.sampleRate, 4096, model.stream(latency)) : classicalSource(new VoiceMasks(options));
    const stream = new VoiceStream(source, keepVoice ? { voice: 1, rest: 1 - amount } : { voice: 1 - amount, rest: 1 });
    // A masked frame sounds over its whole window: the last input reaches the output up to a window later.
    return { latency: stream.latency, tail: stream.size / ctx.sampleRate, process: (left, right, frames) => stream.process(left, right, frames) };
  };
}

registerEffect("voiceRemove", voiceEffect(false));
registerEffect("voiceIsolate", voiceEffect(true));
