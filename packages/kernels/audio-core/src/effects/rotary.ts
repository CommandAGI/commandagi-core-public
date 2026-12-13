// The rotary speaker (a Leslie): the sound is split at 800 Hz (fourth-order Linkwitz–Riley); the highs come from a
// horn and the lows through a drum, each turning at its own speed. Each is heard by two microphones `spread` apart:
// its distance to a microphone moves as it turns, so the sound is read from a delay that moves (the Doppler shift),
// and it is louder while it faces the microphone. The speeds are a cabinet's: the horn 0.83 Hz slow and 6.7 Hz fast,
// the drum 0.67 and 5.9; at a change the horn reaches the new speed in about a second and the heavy drum in about
// five (63% in 0.6 s up, 0.9 s down; the drum 4 and 4.5 s).
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Crossover } from "../dsp/crossover";
import { DelayLine } from "../dsp/delay";
import { Hold } from "./compressor";
import { choice, frameCounter, num, onePole } from "./spec";

export interface RotarySpec extends EffectSpec {
  kind: "rotary";
  /** Default "slow". */
  speed?: "slow" | "fast";
  /** Seconds of the performance where the speed switches to the other one. Default: never. */
  switchAt?: number;
  /** 0..1: the microphones' angle apart, as a share of 180°. Default 0.75. */
  spread?: number;
  /** 0 dry .. 1 the cabinet. Default 1. */
  mix?: number;
}

const SOUND = 343;
const HORN = { slow: 0.83, fast: 6.7, radius: 0.15, am: 0.6, up: 0.6, down: 0.9 };
const DRUM = { slow: 0.67, fast: 5.9, radius: 0.1, am: 0.35, up: 4, down: 4.5 };

registerEffect("rotary", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const startFast = choice(spec.speed, ["slow", "fast"] as const, "slow") === "fast";
  const switchFrame = typeof spec.switchAt === "number" && Number.isFinite(spec.switchAt) ? Math.round(num(spec.switchAt, 0, 0, 1e6) * fs) : Infinity;
  const spread = num(spec.spread, 0.75, 0, 1);
  const mix = num(spec.mix, 1, 0, 1);
  const mics = [-spread * 0.25, spread * 0.25]; // turns
  const split = new Crossover([800], fs);
  const bands = new Float64Array(2);
  const rotors = [HORN, DRUM].map((r) => ({
    ...r,
    line: new DelayLine(Math.ceil((2 * r.radius * fs) / SOUND) + 8),
    swing: (r.radius * fs) / SOUND,
    hz: startFast ? r.fast : r.slow,
    turn: r === HORN ? 0 : 0.37,
    upCoef: onePole(r.up, fs),
    downCoef: onePole(r.down, fs),
  }));
  const base = 3;
  const latency = Math.round(base + HORN.radius * fs / SOUND);
  const dry = new Hold(latency);
  const count = frameCounter();
  return {
    tail: (latency + 2 * DRUM.radius * fs / SOUND) / fs + 0.01,
    latency,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        const fast = (count.at(at, i) >= switchFrame) !== startFast;
        split.split(0.5 * (left[i]! + right[i]!), bands);
        let outLeft = 0, outRight = 0;
        for (let b = 0; b < 2; b++) {
          const r = rotors[b === 0 ? 1 : 0]!;
          const target = fast ? r.fast : r.slow;
          r.hz = target + (target > r.hz ? r.upCoef : r.downCoef) * (r.hz - target);
          r.turn += r.hz / fs;
          r.turn -= Math.floor(r.turn);
          r.line.push(bands[b]!);
          for (let m = 0; m < 2; m++) {
            // The rotor's distance to this microphone, as a delay, and its level as it faces it.
            const facing = Math.cos(2 * Math.PI * (r.turn - mics[m]!));
            const y = r.line.readAt(base + r.swing * (1 - facing)) * (1 - (r.am * (1 - facing)) / 2);
            if (m === 0) outLeft += y;
            else outRight += y;
          }
        }
        dry.tick(left[i]!, right[i]!);
        left[i] = dry.outLeft * (1 - mix) + outLeft * mix;
        right[i] = dry.outRight * (1 - mix) + outRight * mix;
      }
      split.flush();
      count.advance(frames);
    },
  };
});
