// The filter: one resonant band edge that can move (a sweep, a wah, a synth's filter opened by a curve). It is a
// state-variable filter in the trapezoidal form (Zavalishin; Simper's solution), which stays stable and in tune
// while its frequency moves at any speed, where a direct-form filter would click or blow up.
import { curveAt, type Curve, type EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { choice, curve, num } from "./spec";

export type FilterMode = "lowpass" | "highpass" | "bandpass" | "notch";

export interface FilterSpec extends EffectSpec {
  kind: "filter";
  /** Default "lowpass". All modes are 12 dB per octave. */
  mode?: FilterMode;
  /** Default 1000. */
  hz?: number;
  /** Hz over the performance's time. It replaces `hz`. */
  hzCurve?: Curve;
  /** Resonance: 0.707 is flat to the corner, higher rings at it. A band-pass has the gain 1 at its centre. Default 0.707. */
  q?: number;
}

/** One channel of the filter. `set` may be called every sample. */
export class StateVariable {
  private ic1 = 0;
  private ic2 = 0;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private k = 1;
  low = 0;
  band = 0;
  high = 0;

  constructor(
    private readonly sampleRate: number,
    hz: number,
    q: number,
  ) {
    this.set(hz, q);
  }

  set(hz: number, q: number) {
    const g = Math.tan((Math.PI * Math.min(Math.max(hz, 5), this.sampleRate * 0.49)) / this.sampleRate);
    this.k = 1 / Math.max(q, 0.05);
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  tick(x: number) {
    const v3 = x - this.ic2;
    const v1 = this.a1 * this.ic1 + this.a2 * v3;
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1;
    this.ic2 = 2 * v2 - this.ic2;
    if (Math.abs(this.ic1) < 1e-30) this.ic1 = 0;
    if (Math.abs(this.ic2) < 1e-30) this.ic2 = 0;
    this.low = v2;
    this.band = v1 * this.k;
    this.high = x - this.k * v1 - v2;
  }
}

registerEffect("filter", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const mode = choice(spec.mode, ["lowpass", "highpass", "bandpass", "notch"] as const, "lowpass");
  const hz = num(spec.hz, 1000, 5, fs * 0.49);
  const q = num(spec.q, Math.SQRT1_2, 0.05, 50);
  const over = curve(spec.hzCurve);
  const filters = [new StateVariable(fs, hz, q), new StateVariable(fs, hz, q)];
  let frame = 0;
  const lowest = over ? Math.max(5, Math.min(...over.map((point) => point[1]))) : hz;
  return {
    tail: Math.min((7 * q) / (Math.PI * lowest), 5),
    latency: 0,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        if (over) {
          const now = curveAt(over, (at ? at(i) : frame + i) / fs, hz);
          filters[0]!.set(now, q);
          filters[1]!.set(now, q);
        }
        for (let c = 0; c < 2; c++) {
          const f = filters[c]!;
          const buffer = c === 0 ? left : right;
          f.tick(buffer[i]!);
          buffer[i] = mode === "lowpass" ? f.low : mode === "highpass" ? f.high : mode === "bandpass" ? f.band : f.low + f.high;
        }
      }
      frame += frames;
    },
  };
});
