// The master chain: the master's own effects in order, then one gain that brings the mix to the loudness asked,
// then the limiter that holds the true-peak ceiling. It works on a whole render, so it measures before it sets the
// gain, and it measures the result.
//
// A limiter that works hard makes the sound quieter than the gain alone would, so the gain is found by trying: gain,
// limit, measure, correct. When the limiter takes off more than a few dB the result says so in `notes`: the mix's
// peaks are too far above its loudness for the target, and that is the mix's to change.
import type { Master, Pcm } from "../performance";
import { makeEffect, type Effect, type KernelContext } from "../registry";
import { Limiter } from "./limiter";
import { measureLoudness } from "./loudness";
import { num } from "./spec";

export interface Mastered {
  pcm: Pcm;
  /** Integrated loudness of `pcm`, LUFS. */
  lufs: number;
  /** True peak of `pcm`, dBTP. */
  truePeakDb: number;
  /** What a person should know about how the result was reached. Empty when nothing needs saying. */
  notes: string[];
}

/** dB of limiting above which the master says so. */
const HARD_LIMITING_DB = 3;
const BLOCK = 4096;

/** Runs effects over a whole signal. The result starts where the input starts (the effects' latency is taken off)
 *  and is longer than the input by `extra` frames. */
function run(effects: readonly Effect[], left: Float32Array, right: Float32Array, extra: number): [Float32Array, Float32Array] {
  const latency = effects.reduce((a, e) => a + (e.latency ?? 0), 0);
  const frames = left.length + extra;
  const l = new Float32Array(frames + latency);
  const r = new Float32Array(frames + latency);
  l.set(left);
  r.set(right);
  for (let at = 0; at < l.length; at += BLOCK) {
    const n = Math.min(BLOCK, l.length - at);
    for (const effect of effects) effect.process(l.subarray(at, at + n), r.subarray(at, at + n), n);
  }
  return [l.subarray(latency), r.subarray(latency)];
}

export function createMaster(master: Master | undefined, ctx: KernelContext): { process(pcm: Pcm): Mastered } {
  const ceilingDb = num(master?.ceilingDb, -1, -60, 0);
  const target = typeof master?.targetLufs === "number" && Number.isFinite(master.targetLufs) ? master.targetLufs : undefined;
  return {
    process(pcm) {
      const notes: string[] = [];
      const rate = pcm.sampleRate;
      const mono = pcm.channels.length < 2;
      const inLeft = pcm.channels[0] ?? new Float32Array(0);
      const inRight = pcm.channels[1] ?? inLeft;

      const effects = (master?.effects ?? []).filter((spec) => !spec.bypass).map((spec) => makeEffect(spec, { ...ctx, sampleRate: rate }));
      const tail = Math.ceil(effects.reduce((a, e) => a + (e.tail ?? 0), 0) * rate);
      const [mixLeft, mixRight] = run(effects, inLeft, inRight, tail);

      const limit = (gain: number) => {
        const limiter = new Limiter({ ceilingDb }, rate);
        const l = Float32Array.from(mixLeft, (v) => v * gain);
        const r = Float32Array.from(mixRight, (v) => v * gain);
        const [outLeft, outRight] = run([limiter], l, r, 0);
        return { left: outLeft, right: outRight, reductionDb: limiter.maxReductionDb };
      };

      let out: ReturnType<typeof limit> | undefined;
      const mixLufs = measureLoudness({ sampleRate: rate, channels: [mixLeft, mixRight] }, false).lufs;
      if (target !== undefined && !Number.isFinite(mixLufs)) {
        notes.push(`the mix is too quiet or too short to measure, so it was not brought to ${target} LUFS`);
      } else if (target !== undefined) {
        let gainDb = target - mixLufs;
        let error = Infinity;
        for (let pass = 0; pass < 10; pass++) {
          out = limit(10 ** (gainDb / 20));
          error = target - measureLoudness({ sampleRate: rate, channels: [out.left, out.right] }, false).lufs;
          if (Math.abs(error) < 0.05) break;
          gainDb += error;
        }
        if (Math.abs(error) >= 0.05) notes.push(`the master is ${Math.abs(error).toFixed(1)} LU ${error > 0 ? "under" : "over"} its target of ${target} LUFS: the limiter cannot give more`);
      }
      out ??= limit(1);
      if (out.reductionDb > HARD_LIMITING_DB) {
        notes.push(
          `the limiter takes off up to ${out.reductionDb.toFixed(1)} dB to hold ${ceilingDb} dBTP` +
            (target !== undefined ? ` at ${target} LUFS` : "") +
            `: the mix's peaks are that far above its loudness. Lower the target, or bring the peaks down in the mix (a compressor on the loud parts)`,
        );
      }

      const channels = mono ? [out.left] : [out.left, out.right];
      let measured = measureLoudness({ sampleRate: rate, channels });
      // The limiter's gain moves between two samples, so a value between them can pass the ceiling by a few
      // hundredths of a dB. One gain over the whole result takes that off.
      if (measured.truePeakDb > ceilingDb) {
        const trim = 10 ** ((ceilingDb - measured.truePeakDb) / 20);
        for (const channel of channels) for (let i = 0; i < channel.length; i++) channel[i] = channel[i]! * trim;
        measured = measureLoudness({ sampleRate: rate, channels });
      }
      return { pcm: { sampleRate: rate, channels }, lufs: measured.lufs, truePeakDb: measured.truePeakDb, notes };
    },
  };
}
