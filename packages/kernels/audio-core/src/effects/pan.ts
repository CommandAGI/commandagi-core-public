// Pan: equal power between the two channels. At the centre both channels pass as they are; to one side that side
// rises 3 dB and the other falls to nothing, so the power of two unrelated channels stays the same.
import { curveAt, type Curve, type EffectSpec } from "../performance";
import { registerEffect, type Effect, type FrameReader } from "../registry";
import { curve, num } from "./spec";

export interface PanSpec extends EffectSpec {
  kind: "pan";
  /** −1 left .. 1 right. Default 0. */
  pan?: number;
  /** The pan over the performance's time. It replaces `pan`. */
  panCurve?: Curve;
}

export class Pan implements Effect {
  readonly tail = 0;
  readonly latency = 0;
  private frame = 0;
  constructor(
    private readonly pan: number,
    private readonly sampleRate = 48000,
    private readonly over?: Curve,
  ) {}
  process(left: Float32Array, right: Float32Array, frames: number, at?: FrameReader) {
    let gainLeft = 0;
    let gainRight = 0;
    const set = (pan: number) => {
      const angle = ((Math.min(1, Math.max(-1, pan)) + 1) * Math.PI) / 4;
      gainLeft = Math.SQRT2 * Math.cos(angle);
      gainRight = Math.SQRT2 * Math.sin(angle);
    };
    set(this.pan);
    for (let i = 0; i < frames; i++) {
      if (this.over) set(curveAt(this.over, (at ? at(i) : this.frame + i) / this.sampleRate, this.pan));
      left[i] = left[i]! * gainLeft;
      right[i] = right[i]! * gainRight;
    }
    this.frame += frames;
  }
}

registerEffect("pan", (spec, ctx) => new Pan(num(spec.pan, 0, -1, 1), ctx.sampleRate, curve(spec.panCurve)));
