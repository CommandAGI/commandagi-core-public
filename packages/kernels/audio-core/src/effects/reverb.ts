// The reverb: a space that is not the performance's room (a plate on a voice, a hall on a send). Its late part is
// the feedback delay network (`dsp/fdn.ts`: 16 lines, a decay time per band, moving lines, input diffusion, two
// outputs that are not correlated). Before it: a pre-delay, and a few early echoes at fixed times.
//
// The late part is scaled so that one unit of energy in gives about one unit out whatever the decay time: a longer
// reverb is longer, not louder, and `mix` means the same at every setting.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { DelayLine } from "../dsp/delay";
import { Fdn } from "../dsp/fdn";
import { choice, num } from "./spec";

export type ReverbPreset = "room" | "hall" | "plate";

export interface ReverbSpec extends EffectSpec {
  kind: "reverb";
  /** The starting point of every field below. Default "hall". */
  preset?: ReverbPreset;
  /** Seconds to fall 60 dB: one number (the preset's balance of bands is kept) or a time per band. */
  rt60?: number | { low: number; mid: number; high: number };
  /** The corners between the bands. Defaults 250 and 4000 Hz. */
  lowHz?: number;
  highHz?: number;
  /** A factor on the lines' lengths and the early echoes' times: under 1 a smaller space. */
  size?: number;
  /** Seconds before the reverb starts. */
  predelay?: number;
  /** 0..1: how much the input is smeared before the lines (1: dense at once, as a plate). */
  diffusion?: number;
  /** Hz and samples of the lines' slow movement; 0 samples stops it (a held note may then ring). */
  modRate?: number;
  modDepth?: number;
  /** 0 only the early echoes .. 1 only the late part. */
  earlyLate?: number;
  /** 0 dry .. 1 only the reverb. Default 0.3; on a send's bus use 1. */
  mix?: number;
}

interface Preset {
  rt60: { low: number; mid: number; high: number };
  size: number;
  predelay: number;
  diffusion: number;
  modDepth: number;
  earlyLate: number;
}

export const REVERB_PRESETS: Record<ReverbPreset, Preset> = {
  room: { rt60: { low: 0.6, mid: 0.5, high: 0.35 }, size: 0.6, predelay: 0.004, diffusion: 0.6, modDepth: 4, earlyLate: 0.55 },
  hall: { rt60: { low: 2.6, mid: 2.2, high: 1.2 }, size: 1.4, predelay: 0.022, diffusion: 0.8, modDepth: 6, earlyLate: 0.75 },
  // A plate has no walls to send single echoes: it is dense from the start, and its highs last.
  plate: { rt60: { low: 1.3, mid: 1.6, high: 1.4 }, size: 0.8, predelay: 0, diffusion: 1, modDepth: 3, earlyLate: 1 },
};

// Early echoes: seconds at size 1 and gains, one set per channel so the two sides differ.
const EARLY_LEFT: readonly (readonly [number, number])[] = [[0.0043, 0.84], [0.0215, -0.5], [0.0225, 0.49], [0.0268, 0.38], [0.027, -0.35], [0.0298, 0.29], [0.0458, 0.19], [0.0485, -0.18]];
const EARLY_RIGHT: readonly (readonly [number, number])[] = [[0.005, 0.82], [0.019, 0.52], [0.0239, -0.45], [0.0277, 0.37], [0.0311, 0.31], [0.0352, -0.27], [0.0411, 0.2], [0.05, 0.17]];

registerEffect("reverb", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const preset = REVERB_PRESETS[choice(spec.preset, ["room", "hall", "plate"] as const, "hall")];
  const given = spec.rt60 as ReverbSpec["rt60"];
  const scale = typeof given === "number" && Number.isFinite(given) ? Math.max(given, 0.05) / preset.rt60.mid : 1;
  const bands = typeof given === "object" && given !== null ? given : undefined;
  const rt60 = {
    low: num(bands?.low, preset.rt60.low * scale, 0.05, 60),
    mid: num(bands?.mid, preset.rt60.mid * scale, 0.05, 60),
    high: num(bands?.high, preset.rt60.high * scale, 0.05, 60),
  };
  const size = num(spec.size, preset.size, 0.2, 3);
  const predelay = Math.round(num(spec.predelay, preset.predelay, 0, 0.5) * fs);
  const balance = (num(spec.earlyLate, preset.earlyLate, 0, 1) * Math.PI) / 2;
  const mix = num(spec.mix, 0.3, 0, 1);
  const fdn = new Fdn({
    sampleRate: fs,
    rt60,
    lowHz: num(spec.lowHz, 250, 40, 2000),
    highHz: num(spec.highHz, 4000, 1000, 0.4 * fs),
    minDelay: 0.021 * size,
    maxDelay: 0.089 * size,
    diffusion: num(spec.diffusion, preset.diffusion, 0, 1),
    modRate: num(spec.modRate, 0.6, 0.01, 5),
    modDepth: num(spec.modDepth, preset.modDepth, 0, 20),
    random: ctx.random,
  });
  const late = Math.sin(balance) * fdn.unitEnergyGain;
  const taps = (set: readonly (readonly [number, number])[]) => {
    const energy = Math.sqrt(set.reduce((sum, [, gain]) => sum + gain * gain, 0));
    return set.map(([seconds, gain]) => ({ frames: predelay + Math.max(1, Math.round(seconds * size * fs)), gain: (Math.cos(balance) * gain) / energy }));
  };
  const early = [taps(EARLY_LEFT), taps(EARLY_RIGHT)];
  const longest = Math.max(predelay + 1, ...early.flat().map((tap) => tap.frames));
  const lines = [new DelayLine(longest), new DelayLine(longest)];
  return {
    tail: predelay / fs + Math.max(rt60.low, rt60.mid, rt60.high) + 0.2,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const l = left[i]!;
        const r = right[i]!;
        lines[0]!.push(l);
        lines[1]!.push(r);
        // After a push, `tap(n + 1)` is the sample of n frames ago.
        fdn.tick(lines[0]!.tap(predelay + 1), lines[1]!.tap(predelay + 1));
        let wetLeft = fdn.outLeft * late;
        let wetRight = fdn.outRight * late;
        for (const tap of early[0]!) wetLeft += tap.gain * lines[0]!.tap(tap.frames + 1);
        for (const tap of early[1]!) wetRight += tap.gain * lines[1]!.tap(tap.frames + 1);
        left[i] = l * (1 - mix) + wetLeft * mix;
        right[i] = r * (1 - mix) + wetRight * mix;
      }
      fdn.flush();
    },
  };
});
