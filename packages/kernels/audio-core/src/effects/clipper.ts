// The clipper: every peak over the ceiling is cut off, at once, with no gain that moves (a limiter's gain moves and
// is heard as pumping; a clipper's cut is heard, a little, as edge). It is what a master does before its limiter, so
// the limiter has fewer peaks to work on.
//
// - "hard": a flat cut at the ceiling. "soft": straight up to `kneeDb` under the ceiling, then bent to reach it
//   smoothly (a tanh), so the cut adds fewer high harmonics.
// - The curve runs at `oversample` times the rate (`dsp/oversample.ts`), so what it adds above half the rate does
//   not fold back. The low-pass on the way down rings a little over a cut: a last stage, a true-peak limiter with a
//   0.5 ms look-ahead and a fast release, takes those overshoots off, so no value at or between the samples (read as
//   the true-peak meter reads it) passes the ceiling.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { fromDb } from "../dsp/dynamics";
import { Oversampler } from "../dsp/oversample";
import { Limiter } from "./limiter";
import { choice, num } from "./spec";

export interface ClipperSpec extends EffectSpec {
  kind: "clipper";
  /** Default "soft". */
  mode?: "soft" | "hard";
  /** dBTP. Default −1. */
  ceilingDb?: number;
  /** "soft" only: dB under the ceiling where the bend starts. Default 6. */
  kneeDb?: number;
  /** dB into the clipper. Default 0. */
  driveDb?: number;
  /** 1, 2, 4 or 8. Default 4. */
  oversample?: number;
}

registerEffect("clipper", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const mode = choice(spec.mode, ["soft", "hard"] as const, "soft");
  const ceilingDb = num(spec.ceilingDb, -1, -24, 0);
  const ceiling = fromDb(ceilingDb);
  const knee = mode === "soft" ? ceiling * fromDb(-num(spec.kneeDb, 6, 0.1, 24)) : ceiling;
  const drive = fromDb(num(spec.driveDb, 0, 0, 24));
  const factor = [1, 2, 4, 8].includes(spec.oversample as number) ? (spec.oversample as number) : 4;
  const span = ceiling - knee;
  const curve =
    mode === "hard"
      ? (x: number) => (x > ceiling ? ceiling : x < -ceiling ? -ceiling : x)
      : (x: number) => {
          const a = x < 0 ? -x : x;
          if (a <= knee) return x;
          const y = knee + span * Math.tanh((a - knee) / span);
          return x < 0 ? -y : y;
        };
  const over = [new Oversampler(factor), new Oversampler(factor)];
  // The limiter holds the ceiling a hair under itself: it may pass its own ceiling by 0.005 dB.
  const safety = new Limiter({ ceilingDb: ceilingDb - 0.01, lookahead: 0.002, release: 0.02 }, fs);
  const latency = over[0]!.latency + safety.latency;
  return {
    latency,
    // The way down's filter rings for as long again as its latency; the limiter's release is short.
    tail: over[0]!.latency / fs + 0.05,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        left[i] = over[0]!.process(left[i]! * drive, curve);
        right[i] = over[1]!.process(right[i]! * drive, curve);
      }
      safety.process(left, right, frames);
    },
  };
});
