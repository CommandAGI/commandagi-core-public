// The compressor: above a threshold, each dB in gives 1/ratio dB out. It is feed-forward (the gain is computed from
// the input, never from its own output), and it works in dB: level → static curve → attack and release → gain.
//
// - knee: the curve bends over `kneeDb` around the threshold.
// - attack, release: seconds for the gain to cover 63% of a change, in dB.
// - programRelease: a part of a long reduction is released eight times slower (`dsp/dynamics.ts`).
// - lookahead: the sound is delayed, so the gain is already down when a peak arrives.
// - sidechainHz: the level is read after a high-pass, so a bass drum does not pull the whole mix down.
// - sidechain: the level is read from another part or bus (a pad ducked by the kick pumps with it).
// - mix: the compressed sound beside the dry sound (parallel compression).
import { Biquad, biquadCoefficients } from "../biquad";
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { Ballistics, compressionDb, Detector, fromDb, toDb } from "../dsp/dynamics";
import { choice, num } from "./spec";

export interface CompressorBand {
  /** dB. Default −18. As peak a full-scale sine reads 0, as RMS −3. */
  thresholdDb?: number;
  /** 1 or more; 1 does nothing. Default 4. */
  ratio?: number;
  /** dB. Default 6. */
  kneeDb?: number;
  /** Seconds. Defaults 0.01 and 0.15. */
  attack?: number;
  release?: number;
  /** 0..1. Default 0.3; 0 is one fixed release. */
  programRelease?: number;
  /** "peak" or "rms". Default "peak". */
  detector?: "peak" | "rms";
  /** Seconds the RMS is taken over. Default 0.03. */
  rmsTime?: number;
  /** Hz of the high-pass before the detector. Default 0: none. */
  sidechainHz?: number;
  /** dB added after the compression. Default 0. */
  makeupDb?: number;
}

export interface CompressorSpec extends EffectSpec, CompressorBand {
  kind: "compressor";
  /** Seconds. The output is late by this. Default 0. */
  lookahead?: number;
  /** 0 dry .. 1 compressed. Default 1. */
  mix?: number;
}

/** The part that turns a stereo sample into a gain. A multiband compressor has one for each band. */
export class CompressorCore {
  /** The gain reduction now, in dB (0 or less). */
  reductionDb = 0;
  private readonly thresholdDb: number;
  private readonly ratio: number;
  private readonly kneeDb: number;
  private readonly makeup: number;
  private readonly detector: Detector;
  private readonly ballistics: Ballistics;
  private readonly sidechain: [Biquad, Biquad] | null;

  constructor(band: CompressorBand, sampleRate: number) {
    this.thresholdDb = num(band.thresholdDb, -18, -100, 0);
    this.ratio = num(band.ratio, 4, 1, 1000);
    this.kneeDb = num(band.kneeDb, 6, 0, 40);
    this.makeup = fromDb(num(band.makeupDb, 0, -40, 40));
    this.detector = new Detector(choice(band.detector, ["peak", "rms"] as const, "peak"), sampleRate, num(band.rmsTime, 0.03, 0.001, 1));
    this.ballistics = new Ballistics(num(band.attack, 0.01, 0, 2), num(band.release, 0.15, 0.001, 10), sampleRate, num(band.programRelease, 0.3, 0, 1));
    const hz = num(band.sidechainHz, 0, 0, 2000);
    const coefficients = biquadCoefficients("highpass", sampleRate, Math.max(hz, 1));
    this.sidechain = hz > 0 ? [new Biquad(coefficients), new Biquad(coefficients)] : null;
  }

  /** The gain (a factor, makeup included) for this sample of the two channels. */
  gain(left: number, right: number): number {
    if (this.sidechain) {
      left = this.sidechain[0].tick(left);
      right = this.sidechain[1].tick(right);
    }
    const level = toDb(this.detector.tick(left, right));
    this.reductionDb = this.ballistics.tick(compressionDb(level, this.thresholdDb, this.ratio, this.kneeDb));
    return fromDb(this.reductionDb) * this.makeup;
  }

  flush() {
    this.sidechain?.[0].flush();
    this.sidechain?.[1].flush();
  }
}

/** A stereo delay of a whole number of frames (0 is none). */
export class Hold {
  private readonly left: Float64Array;
  private readonly right: Float64Array;
  private at = 0;
  outLeft = 0;
  outRight = 0;
  constructor(private readonly frames: number) {
    this.left = new Float64Array(Math.max(1, frames));
    this.right = new Float64Array(Math.max(1, frames));
  }
  tick(left: number, right: number) {
    if (this.frames === 0) {
      this.outLeft = left;
      this.outRight = right;
      return;
    }
    this.outLeft = this.left[this.at]!;
    this.outRight = this.right[this.at]!;
    this.left[this.at] = left;
    this.right[this.at] = right;
    this.at = this.at + 1 === this.frames ? 0 : this.at + 1;
  }
}

registerEffect("compressor", (spec, ctx): Effect => {
  const core = new CompressorCore(spec as CompressorSpec, ctx.sampleRate);
  const lookahead = Math.round(num(spec.lookahead, 0, 0, 0.1) * ctx.sampleRate);
  const mix = num(spec.mix, 1, 0, 1);
  const hold = new Hold(lookahead);
  return {
    tail: 0,
    latency: lookahead,
    process(left, right, frames, _at, key) {
      const kl = key ? key[0] : left;
      const kr = key ? key[1] : right;
      for (let i = 0; i < frames; i++) {
        const gain = core.gain(kl[i]!, kr[i]!);
        hold.tick(left[i]!, right[i]!);
        const applied = 1 - mix + mix * gain;
        left[i] = hold.outLeft * applied;
        right[i] = hold.outRight * applied;
      }
      core.flush();
    },
  };
});
