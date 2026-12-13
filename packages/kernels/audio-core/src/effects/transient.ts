// The transient shaper: more or less attack, more or less sustain, whatever the level (a compressor needs a
// threshold; this does not). It follows the level four ways. A follower that rises fast, against one that rises
// slowly, is ahead only during an attack. A follower that falls slowly, against one that falls fast, is ahead only
// while a note dies away. Each difference, in dB, drives a gain.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { fromDb, toDb } from "../dsp/dynamics";
import { num, onePole } from "./spec";

export interface TransientSpec extends EffectSpec {
  kind: "transient";
  /** dB added to attacks (negative softens them). Default 0. */
  attackDb?: number;
  /** dB added to what follows an attack (negative shortens notes). Default 0. */
  sustainDb?: number;
}

/** A level follower with its own rise and fall time. */
class Follower {
  value = 0;
  constructor(
    private readonly rise: number,
    private readonly fall: number,
  ) {}
  tick(level: number): number {
    this.value = level + (level > this.value ? this.rise : this.fall) * (this.value - level);
    if (this.value < 1e-30) this.value = 0;
    return this.value;
  }
}

/** dB of difference between two followers at which the whole of `attackDb` or `sustainDb` is applied, above the
 *  few dB by which they differ on a steady sound (its level is not steady from sample to sample). */
const FULL_DB = 12;
const STEADY_DB = 3;

registerEffect("transient", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const attackDb = num(spec.attackDb, 0, -24, 24);
  const sustainDb = num(spec.sustainDb, 0, -24, 24);
  const quick = new Follower(onePole(0.0005, fs), onePole(0.03, fs));
  const slowRise = new Follower(onePole(0.02, fs), onePole(0.03, fs));
  const slowFall = new Follower(onePole(0.0005, fs), onePole(0.4, fs));
  const smooth = onePole(0.001, fs);
  const held = onePole(0.005, fs);
  let level = 0;
  let gainDb = 0;
  return {
    tail: 0,
    latency: 0,
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        // The wave's peaks, held for 5 ms: the followers then see a level and not the wave.
        level = Math.max(Math.abs(left[i]!), Math.abs(right[i]!), level * held);
        const fast = toDb(quick.tick(level));
        const rising = Math.min(Math.max((fast - toDb(slowRise.tick(level)) - STEADY_DB) / FULL_DB, 0), 1);
        const dying = Math.min(Math.max((toDb(slowFall.tick(level)) - fast - STEADY_DB) / FULL_DB, 0), 1);
        // In silence every follower is at the floor of the dB scale and both differences are 0.
        const target = attackDb * rising + sustainDb * dying;
        gainDb = target + smooth * (gainDb - target);
        const gain = fromDb(gainDb);
        left[i] = left[i]! * gain;
        right[i] = right[i]! * gain;
      }
    },
  };
});
