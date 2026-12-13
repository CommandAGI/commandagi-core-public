// The denoiser: spectral subtraction (Boll, 1979). The noise's power in each bin is learned, and each frame keeps
// what is left of its power after `amount` times the noise is taken off (oversubtraction, Berouti, Schwartz and
// Makhoul, 1979), never less than `floorDb` of the noise itself, so a bin does not fall to nothing in one frame and
// back in the next (that flicker is the "musical noise" of plain subtraction). No bin is cut by more than
// `reductionDb`.
//
// Where the noise is learned from:
// - a marked span (`learnFrom`, `learnTo`: seconds of the performance): the mean of the frames inside it. The
//   denoiser acts from the span on (it hears in order: before the span it has no profile and passes the sound).
// - by default, the quietest frames: a frame whose energy is within 3 dB of the quietest of the last `memory`
//   seconds is noise, and the profile is the running mean of such frames (over about the last 20; a quiet frame 6 dB
//   under the profile starts it again). So a noise that grows or falls is followed. Digital silence is not noise and
//   is passed over. A tone held steady for longer than `memory` with nothing quieter around it is, to this rule,
//   noise: mark a span for such a sound.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { SpectralStream } from "../dsp/spectral-stream";
import { frameCounter, num } from "./spec";

export interface DenoiseSpec extends EffectSpec {
  kind: "denoise";
  /** Times the noise's power taken off each bin. Default 3. */
  amount?: number;
  /** dB of the noise's power that a bin keeps at least. Default −25. */
  floorDb?: number;
  /** dB: the most a bin is cut. Default 24. */
  reductionDb?: number;
  /** Seconds over which the quietest frame is looked for, when no span is marked. Default 4. */
  memory?: number;
  /** Seconds of the performance where only noise sounds. Both or none. */
  learnFrom?: number;
  learnTo?: number;
}

const SIZE = 2048;
const HOP = 512;
/** Energy of a frame that is digital silence, not noise: under −140 dB of a full-scale frame. */
const SILENT = 1e-14 * SIZE * SIZE;

registerEffect("denoise", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const amount = num(spec.amount, 3, 0, 10);
  const floor = 10 ** (num(spec.floorDb, -25, -80, 0) / 10);
  const least = 10 ** (-num(spec.reductionDb, 24, 0, 80) / 20);
  const from = typeof spec.learnFrom === "number" && Number.isFinite(spec.learnFrom) ? spec.learnFrom : null;
  const to = typeof spec.learnTo === "number" && Number.isFinite(spec.learnTo) ? spec.learnTo : null;
  const marked = from !== null && to !== null && to > from ? { from: from * fs, to: to * fs } : null;
  const bins = SIZE / 2 + 1;
  const memory = num(spec.memory, 4, 0.5, 30);
  const clock = frameCounter();
  let reader: ((i: number) => number) | undefined;
  let index = 0;

  const channel = () => {
    const noise = new Float64Array(bins);
    const power = new Float64Array(bins);
    let learned = 0;
    let profile = 0;
    // The energies of the frames of the last `memory` seconds (digital silence left out).
    const energies = new Float64Array(Math.max(1, Math.round((memory * fs) / HOP))).fill(Infinity);
    let place = 0;
    const stream = new SpectralStream(SIZE, HOP, (re, im, end) => {
      let energy = 0;
      for (let k = 0; k < bins; k++) energy += power[k] = re[k]! * re[k]! + im[k]! * im[k]!;
      if (marked) {
        // The frame's middle, in the performance's frames.
        const centre = clock.at(reader, index) - SIZE / 2;
        if (centre >= marked.from && centre <= marked.to && energy > SILENT) {
          learned++;
          for (let k = 0; k < bins; k++) noise[k] = noise[k]! + (power[k]! - noise[k]!) / learned;
        }
      } else if (energy > SILENT && end >= SIZE) {
        // (A frame that began before the first sample is partly empty, and would read as the quietest.)
        energies[place] = energy;
        place = (place + 1) % energies.length;
        let quietest = Infinity;
        for (let f = 0; f < energies.length; f++) if (energies[f]! < quietest) quietest = energies[f]!;
        if (energy <= 2 * quietest) {
          // A quiet frame 6 dB under the profile is a quieter noise than the one learned: start again from it.
          if (energy < profile / 4) learned = 0;
          // A running mean of the quiet frames, over about the last 20 of them.
          learned++;
          const weight = Math.max(1 / learned, 0.05);
          profile = 0;
          for (let k = 0; k < bins; k++) profile += noise[k] = noise[k]! + (power[k]! - noise[k]!) * weight;
        }
      }
      if (learned === 0) return;
      for (let k = 0; k < bins; k++) {
        const p = power[k]!;
        const n = noise[k]!;
        let g = 1;
        if (p > 0 && n > 0) {
          const kept = Math.max(p - amount * n, floor * n);
          g = kept >= p ? 1 : Math.max(least, Math.sqrt(kept / p));
        }
        re[k] = re[k]! * g;
        im[k] = im[k]! * g;
        if (k > 0 && k < SIZE / 2) {
          re[SIZE - k] = re[SIZE - k]! * g;
          im[SIZE - k] = im[SIZE - k]! * g;
        }
      }
    });
    return stream;
  };
  const left = channel();
  const right = channel();
  return {
    latency: SIZE,
    // A gain on a frame spreads its sound over the whole frame: the last frame that holds input ends a frame later.
    tail: SIZE / fs,
    process(l, r, frames, at) {
      reader = at;
      for (let i = 0; i < frames; i++) {
        index = i;
        l[i] = left.push(l[i]!);
        r[i] = right.push(r[i]!);
      }
      clock.advance(frames);
    },
  };
});
