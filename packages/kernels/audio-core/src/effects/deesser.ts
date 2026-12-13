// The de-esser: a compressor that hears only the band of "s" and "sh" and turns only that band down. The sound is
// split at `hz` by a crossover that sums back flat; the level of the high side drives a gain on the high side.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Crossover } from "../dsp/crossover";
import { Ballistics, compressionDb, fromDb, toDb } from "../dsp/dynamics";
import { flag, num } from "./spec";

export interface DeesserSpec extends EffectSpec {
  kind: "deesser";
  /** Hz where the sibilance starts. Default 5500. */
  hz?: number;
  /** dB (peak) of the high band above which it is turned down. Default −30. */
  thresholdDb?: number;
  /** Default 4. */
  ratio?: number;
  /** dB: the most that is taken off. Default 12. */
  rangeDb?: number;
  /** Seconds. Defaults 0.0005 and 0.06. */
  attack?: number;
  release?: number;
  /** True turns the whole sound down while the high band is loud (smoother on a single voice, duller). Default false. */
  wide?: boolean;
}

registerEffect("deesser", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const hz = num(spec.hz, 5500, 1000, 0.4 * fs);
  const thresholdDb = num(spec.thresholdDb, -30, -100, 0);
  const ratio = num(spec.ratio, 4, 1, 100);
  const rangeDb = num(spec.rangeDb, 12, 0, 60);
  const wide = flag(spec.wide, false);
  const split = [new Crossover([hz], fs), new Crossover([hz], fs)];
  const ballistics = new Ballistics(num(spec.attack, 0.0005, 0, 0.1), num(spec.release, 0.06, 0.001, 2), fs);
  const decay = Math.exp(-1 / (0.002 * fs));
  const bandsLeft = new Float64Array(2);
  const bandsRight = new Float64Array(2);
  // A key's own split: the high band of another part (a dry voice) drives the gain of this one (its reverb).
  let keySplit: Crossover[] | null = null;
  const keyLeft = new Float64Array(2);
  const keyRight = new Float64Array(2);
  let level = 0;
  return {
    tail: 4 / hz,
    latency: 0,
    process(left, right, frames, _at, key) {
      if (key) keySplit ??= [new Crossover([hz], fs), new Crossover([hz], fs)];
      for (let i = 0; i < frames; i++) {
        split[0]!.split(left[i]!, bandsLeft);
        split[1]!.split(right[i]!, bandsRight);
        let hl = bandsLeft[1]!, hr = bandsRight[1]!;
        if (key) {
          keySplit![0]!.split(key[0][i]!, keyLeft);
          keySplit![1]!.split(key[1][i]!, keyRight);
          hl = keyLeft[1]!;
          hr = keyRight[1]!;
        }
        // The high band's peaks, held for 2 ms: at these frequencies that is many periods.
        level = Math.max(Math.abs(hl), Math.abs(hr), level * decay);
        const gain = fromDb(Math.max(-rangeDb, ballistics.tick(compressionDb(toDb(level), thresholdDb, ratio, 6))));
        left[i] = (wide ? gain : 1) * bandsLeft[0]! + gain * bandsLeft[1]!;
        right[i] = (wide ? gain : 1) * bandsRight[0]! + gain * bandsRight[1]!;
      }
      split[0]!.flush();
      split[1]!.flush();
      keySplit?.[0]!.flush();
      keySplit?.[1]!.flush();
    },
  };
});
