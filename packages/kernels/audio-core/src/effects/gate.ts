// The gate: under a threshold the sound is turned down by `rangeDb` (a tom's ring between hits, a hum between
// phrases). It opens fast, stays open for `hold`, and closes over `release`. It closes at a level a little under
// the one that opens it (`hysteresisDb`), so a sound that hovers at the threshold does not chatter.
import { Biquad, biquadCoefficients } from "../biquad";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { fromDb } from "../dsp/dynamics";
import { Hold } from "./compressor";
import { num, onePole } from "./spec";

export interface GateSpec extends EffectSpec {
  kind: "gate";
  /** dB (peak). Default −40. */
  thresholdDb?: number;
  /** dB the closed gate takes off. Default 60. */
  rangeDb?: number;
  /** dB under the threshold where an open gate closes. Default 4. */
  hysteresisDb?: number;
  /** Seconds. Defaults 0.001, 0.05 and 0.1. */
  attack?: number;
  hold?: number;
  release?: number;
  /** Seconds the sound is delayed so the gate is open when a hit arrives. The output is late by this. Default 0. */
  lookahead?: number;
  /** Hz of the high-pass before the detector. Default 0: none. */
  sidechainHz?: number;
}

registerEffect("gate", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const open = fromDb(num(spec.thresholdDb, -40, -120, 0));
  const close = open * fromDb(-num(spec.hysteresisDb, 4, 0, 24));
  const floor = fromDb(-num(spec.rangeDb, 60, 0, 200));
  const attack = onePole(num(spec.attack, 0.001, 0, 1), fs);
  const release = onePole(num(spec.release, 0.1, 0.001, 10), fs);
  const holdFrames = Math.round(num(spec.hold, 0.05, 0, 10) * fs);
  const lookahead = Math.round(num(spec.lookahead, 0, 0, 0.1) * fs);
  const hz = num(spec.sidechainHz, 0, 0, 5000);
  const coefficients = biquadCoefficients("highpass", fs, Math.max(hz, 1));
  const sidechain = hz > 0 ? [new Biquad(coefficients), new Biquad(coefficients)] : null;
  const hold = new Hold(lookahead);
  const decay = onePole(0.005, fs);
  let level = 0;
  let isOpen = false;
  let since = 0;
  let gain = floor;
  return {
    tail: 0,
    latency: lookahead,
    process(left, right, frames, _at, key) {
      for (let i = 0; i < frames; i++) {
        hold.tick(left[i]!, right[i]!);
        // A key opens the gate in its place: a tom's ring gated by the kick's hits.
        let l = key ? key[0][i]! : left[i]!;
        let r = key ? key[1][i]! : right[i]!;
        if (sidechain) {
          l = sidechain[0]!.tick(l);
          r = sidechain[1]!.tick(r);
        }
        // The peaks of a wave, held for a few milliseconds: a wave crosses zero twice a period and is still sounding.
        level = Math.max(Math.abs(l), Math.abs(r), level * decay);
        if (level > open) {
          isOpen = true;
          since = 0;
        } else if (isOpen && level < close && ++since > holdFrames) {
          isOpen = false;
        } else if (isOpen && level >= close) {
          since = 0;
        }
        const target = isOpen ? 1 : floor;
        gain = target + (target > gain ? attack : release) * (gain - target);
        left[i] = hold.outLeft * gain;
        right[i] = hold.outRight * gain;
      }
      sidechain?.[0]!.flush();
      sidechain?.[1]!.flush();
    },
  };
});
