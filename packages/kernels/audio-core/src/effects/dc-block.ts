// The DC blocker: a first-order high-pass at `hz` (y[n] = x[n] − x[n−1] + R·y[n−1]). It takes off a constant offset
// (a converter's, or what an uneven curve leaves) and passes the music: −3 dB at `hz`, under 0.01 dB from 20 × `hz`.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { num } from "./spec";

export interface DcBlockSpec extends EffectSpec {
  kind: "dcBlock";
  /** Hz of the corner. Default 5. */
  hz?: number;
}

registerEffect("dcBlock", (spec, ctx): Effect => {
  const hz = num(spec.hz, 5, 1, 40);
  const pole = Math.exp((-2 * Math.PI * hz) / ctx.sampleRate);
  let xl = 0, yl = 0, xr = 0, yr = 0;
  return {
    latency: 0,
    // The pole's decay to −60 dB.
    tail: 6.91 / (2 * Math.PI * hz),
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const l = left[i]!, r = right[i]!;
        yl = l - xl + pole * yl;
        yr = r - xr + pole * yr;
        xl = l;
        xr = r;
        left[i] = yl;
        right[i] = yr;
      }
      if (Math.abs(yl) < 1e-30) yl = 0;
      if (Math.abs(yr) < 1e-30) yr = 0;
    },
  };
});
