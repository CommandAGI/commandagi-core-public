// Lo-fi: a worn tape or a cheap record player in one effect. The pitch wobbles slowly (wow, a warped reel) and fast
// (flutter, the capstan), read from a delay whose length moves; the band is narrowed by two second-order high-passes
// and two low-passes; and a hiss is added that follows the sound's own level (an envelope of 1 ms attack and 100 ms
// release), so silence stays silence and the hiss breathes with the music as a noise reduction would leave it.
import { Biquad, biquadCoefficients } from "../biquad";
import { dbToGain, type EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { DelayLine } from "../dsp/delay";
import { num, onePole } from "./spec";

export interface LofiSpec extends EffectSpec {
  kind: "lofi";
  /** Cents the pitch moves to each side, slowly, and the rate. Defaults 12 and 0.5 Hz. */
  wow?: number;
  wowRate?: number;
  /** Cents of the fast wobble (two rates near 6 and 9.7 Hz). Default 4. */
  flutter?: number;
  /** dB of the hiss under the sound's level. Default −30. */
  noiseDb?: number;
  /** Hz of the band's two edges (24 dB per octave each). Defaults 120 and 5000. */
  lowHz?: number;
  highHz?: number;
  /** 0 dry .. 1 worn. Default 1. */
  mix?: number;
}

const FLUTTER = [6, 9.7];

registerEffect("lofi", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const wow = num(spec.wow, 12, 0, 100);
  const wowRate = num(spec.wowRate, 0.5, 0.05, 4);
  const flutter = num(spec.flutter, 4, 0, 50);
  const noise = dbToGain(num(spec.noiseDb, -30, -120, 0));
  const lowHz = num(spec.lowHz, 120, 10, 2000);
  const highHz = Math.max(lowHz * 1.5, num(spec.highHz, 5000, 500, 20000));
  const mix = num(spec.mix, 1, 0, 1);
  // A delay d(t) = A sin(2π f t) plays at the speed 1 − d'(t): its most is A 2π f, which is the cents asked.
  const swingOf = (cents: number, hz: number) => ((2 ** (cents / 1200) - 1) / (2 * Math.PI * hz)) * fs;
  const wowSwing = swingOf(wow, wowRate);
  // The two flutter rates share the depth: 0.6 and 0.4 of it.
  const flutterSwing = FLUTTER.map((hz, k) => swingOf(flutter * (k === 0 ? 0.6 : 0.4), hz));
  const centre = Math.ceil(wowSwing + flutterSwing[0]! + flutterSwing[1]!) + 3;
  const lines = [new DelayLine(2 * centre + 4), new DelayLine(2 * centre + 4)];
  const band = () => [
    new Biquad(biquadCoefficients("highpass", fs, lowHz)),
    new Biquad(biquadCoefficients("highpass", fs, lowHz)),
    new Biquad(biquadCoefficients("lowpass", fs, Math.min(highHz, 0.45 * fs))),
    new Biquad(biquadCoefficients("lowpass", fs, Math.min(highHz, 0.45 * fs))),
  ];
  const filters = [band(), band()];
  const attack = onePole(0.001, fs);
  const release = onePole(0.1, fs);
  let envelope = 0;
  // Each wave's phase in turns, kept in [0, 1).
  const turns = [0, 0, 0.16];
  const steps = [wowRate / fs, FLUTTER[0]! / fs, FLUTTER[1]! / fs];
  return {
    // The envelope's release takes 0.7 s to fall 60 dB; the delay holds `centre` more.
    tail: 0.7 + (2 * centre) / fs,
    latency: centre + 1,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const level = Math.max(Math.abs(left[i]!), Math.abs(right[i]!));
        envelope = level + (level > envelope ? attack : release) * (envelope - level);
        if (envelope < 1e-30) envelope = 0;
        const delay = centre + 1 + wowSwing * Math.sin(2 * Math.PI * turns[0]!) + flutterSwing[0]! * Math.sin(2 * Math.PI * turns[1]!) + flutterSwing[1]! * Math.sin(2 * Math.PI * turns[2]!);
        for (let k = 0; k < 3; k++) {
          turns[k] = turns[k]! + steps[k]!;
          if (turns[k]! >= 1) turns[k] = turns[k]! - 1;
        }
        for (let c = 0; c < 2; c++) {
          const x = c === 0 ? left[i]! : right[i]!;
          const line = lines[c]!;
          line.push(x);
          let y = line.readAt(delay);
          if (envelope > 0) y += noise * envelope * (2 * ctx.random() - 1);
          const f = filters[c]!;
          y = f[3]!.tick(f[2]!.tick(f[1]!.tick(f[0]!.tick(y))));
          const dry = line.tap(centre + 1);
          const out = dry * (1 - mix) + y * mix;
          if (c === 0) left[i] = out;
          else right[i] = out;
        }
      }
      for (const f of filters) for (const b of f) b.flush();
    },
  };
});
