// The granular delay: short windowed grains read from the recent sound, `density` a second, each from a place up to
// `positionSpread` before `delay` and at its own pitch (`pitch`, give or take `pitchSpread` semitones), panned
// within `spread`. The grains are summed at a level that keeps the loudness of the input whatever their overlap.
// `feedback` writes the grains back into what they read (a cloud that grows). At `freeze` seconds of the
// performance the recording stops: the grains go on reading the last seconds for as long as the song lasts.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { FrameRing } from "../dsp/frame-ring";
import { feedbackTail } from "./modulation";
import { frameCounter, num } from "./spec";

export interface GranularSpec extends EffectSpec {
  kind: "granular";
  /** Seconds of a grain. Default 0.08. */
  grainSize?: number;
  /** Grains a second. Default 20. */
  density?: number;
  /** Seconds back that a grain starts reading, and the most it starts earlier at random. Defaults 0.1 and 0.1. */
  delay?: number;
  positionSpread?: number;
  /** Semitones every grain is moved, and the most a grain moves from that at random. Defaults 0 and 0. */
  pitch?: number;
  pitchSpread?: number;
  /** 0..1: how far apart the grains are panned. Default 0.5. */
  spread?: number;
  /** 0..0.95 of the grains written back. Default 0. */
  feedback?: number;
  /** Seconds of the performance where the recording stops and the grains hold what they have. Default: never. */
  freeze?: number;
  /** 0 dry .. 1 grains. Default 0.5. */
  mix?: number;
}

interface Grain {
  /** The performance's frame (fractional) read next, the frames it moves a sample, the frames left, its length. */
  at: number;
  rate: number;
  left: number;
  length: number;
  gainLeft: number;
  gainRight: number;
}

const MOST = 64;

registerEffect("granular", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const size_ = num(spec.grainSize, 0.08, 0.005, 0.5);
  const density = num(spec.density, 20, 1, 200);
  const delay = num(spec.delay, 0.1, 0, 2);
  const spreadBack = num(spec.positionSpread, 0.1, 0, 2);
  const pitch = num(spec.pitch, 0, -24, 24);
  const pitchSpread = num(spec.pitchSpread, 0, 0, 24);
  const pan = num(spec.spread, 0.5, 0, 1);
  const feedback = num(spec.feedback, 0, 0, 0.95);
  const freeze = typeof spec.freeze === "number" && Number.isFinite(spec.freeze) ? Math.round(num(spec.freeze, 0, 0, 1e6) * fs) : Infinity;
  const mix = num(spec.mix, 0.5, 0, 1);
  const grainFrames = Math.max(4, Math.round(size_ * fs));
  const fastest = 2 ** ((Math.abs(pitch) + pitchSpread) / 12);
  const reach = Math.ceil((delay + spreadBack) * fs + grainFrames * fastest) + 16;
  const ring = new FrameRing(reach);
  // Grains that overlap at random add in power: N of them with a Hann window (mean square 0.375) give 0.375 N.
  const scale = 1 / Math.sqrt(Math.max(1, 0.375 * density * size_));
  const grains: Grain[] = [];
  const count = frameCounter();
  let wait = 0;
  const lifeOfWet = (delay + spreadBack + size_ * fastest) * 1.01;
  return {
    tail: freeze < Infinity ? 120 : lifeOfWet + feedbackTail(Math.max(delay, size_), feedback),
    latency: 0,
    process(left, right, frames, at) {
      for (let i = 0; i < frames; i++) {
        const frame = count.at(at, i);
        const frozen = frame >= freeze;
        // The newest frame the grains may read.
        const head = frozen ? freeze - 1 : frame;
        if (--wait <= 0) {
          wait = Math.max(1, Math.round((fs / density) * (0.5 + ctx.random())));
          const u = ctx.random(), v = ctx.random(), p = ctx.random();
          const rate = 2 ** ((pitch + (2 * u - 1) * pitchSpread) / 12);
          // A grain must not read past the head while it plays: it starts far enough back.
          const back = Math.max(delay * fs + v * spreadBack * fs, grainFrames * Math.max(rate, 1) + 4);
          if (grains.length < MOST) {
            const side = (2 * p - 1) * pan;
            const angle = ((side + 1) * Math.PI) / 4;
            grains.push({ at: head - back, rate, left: grainFrames, length: grainFrames, gainLeft: Math.cos(angle) * Math.SQRT2 * scale, gainRight: Math.sin(angle) * Math.SQRT2 * scale });
          }
        }
        let wetLeft = 0, wetRight = 0;
        for (let g = grains.length - 1; g >= 0; g--) {
          const grain = grains[g]!;
          const k = grain.length - grain.left;
          const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / grain.length);
          wetLeft += w * grain.gainLeft * ring.read(0, grain.at);
          wetRight += w * grain.gainRight * ring.read(1, grain.at);
          grain.at += grain.rate;
          if (--grain.left <= 0) grains.splice(g, 1);
        }
        if (!frozen) {
          ring.write(frame, left[i]! + (feedback > 0 ? Math.tanh(feedback * wetLeft) : 0), right[i]! + (feedback > 0 ? Math.tanh(feedback * wetRight) : 0));
        }
        left[i] = left[i]! * (1 - mix) + wetLeft * mix;
        right[i] = right[i]! * (1 - mix) + wetRight * mix;
      }
      count.advance(frames);
    },
  };
});
