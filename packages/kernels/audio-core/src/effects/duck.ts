// The ducker: while the sound it listens to (its `sidechain`, a kick or a voice) is over the threshold, the sound it
// changes is `amountDb` lower. The gain moves in straight lines in dB: it reaches the full dip in `attack` seconds,
// stays down for `hold` after the key falls under the threshold, and comes back in `release`. Unlike a compressor,
// the dip does not depend on how loud the key is, so a pad pumps by the same depth on every kick.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { fromDb } from "../dsp/dynamics";
import { num, onePole } from "./spec";

export interface DuckSpec extends EffectSpec {
  kind: "duck";
  /** dB the sound goes down while the key sounds. Default 12. */
  amountDb?: number;
  /** dB (peak) of the key over which the sound ducks. Default −30. */
  thresholdDb?: number;
  /** Seconds to reach the full dip, to come back from it, and to stay down after the key falls. Defaults 0.005,
   *  0.2 and 0.05. */
  attack?: number;
  release?: number;
  hold?: number;
}

registerEffect("duck", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const amountDb = num(spec.amountDb, 12, 0, 60);
  const threshold = fromDb(num(spec.thresholdDb, -30, -100, 0));
  const attack = num(spec.attack, 0.005, 0, 1);
  const release = num(spec.release, 0.2, 0.001, 10);
  const holdFrames = Math.round(num(spec.hold, 0.05, 0, 5) * fs);
  // dB a sample, down and up.
  const down = attack <= 0 ? Infinity : amountDb / (attack * fs);
  const up = amountDb / (release * fs);
  // The key's peaks are held for 5 ms: a kick's wave crosses zero and still sounds.
  const decay = onePole(0.005, fs);
  let level = 0;
  let since = holdFrames + 1;
  let gainDb = 0;
  return {
    tail: 0,
    latency: 0,
    process(left, right, frames, _at, key) {
      const kl = key ? key[0] : left;
      const kr = key ? key[1] : right;
      for (let i = 0; i < frames; i++) {
        const l = kl[i]!, r = kr[i]!;
        level = Math.max(l < 0 ? -l : l, r < 0 ? -r : r, level * decay);
        since = level > threshold ? 0 : since + 1;
        if (since <= holdFrames) gainDb = Math.max(-amountDb, gainDb - down);
        else gainDb = Math.min(0, gainDb + up);
        const g = gainDb === 0 ? 1 : fromDb(gainDb);
        left[i] = left[i]! * g;
        right[i] = right[i]! * g;
      }
    },
  };
});
