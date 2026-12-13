// The limiter: no value of its output, at a sample or between two samples, passes the ceiling. It reads the same
// 4× interpolation the true-peak meter reads, a short time ahead of the sound, and brings the gain down smoothly
// before each peak arrives.
//
// For each sample the gain it needs is ceiling / (the largest value at it and beside it). The gain used is the
// lowest need of the next `lookahead`, released slowly, then averaged over `lookahead`. Every value in that average
// is at or under the sample's own need, so the average is too.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { TRUE_PEAK_BOUND, TRUE_PEAK_LAG, TruePeakStream } from "./loudness";
import { num, onePole } from "./spec";

export interface LimiterSpec extends EffectSpec {
  kind: "limiter";
  /** dBTP. Default −1. */
  ceilingDb?: number;
  /** Seconds the limiter sees ahead; the output is late by this. Default 0.005. */
  lookahead?: number;
  /** Seconds for 63% of the gain to come back. Default 0.1. */
  release?: number;
}

export class Limiter implements Effect {
  readonly latency: number;
  readonly tail = 0;
  /** The most gain taken off so far, in dB (0 or more). */
  maxReductionDb = 0;

  private readonly ceiling: number;
  private readonly window: number;
  private readonly releaseCoef: number;
  private readonly peaks = [new TruePeakStream(), new TruePeakStream()];
  private readonly audio: [Float64Array, Float64Array];
  private audioAt = 0;
  private previousBetween = 0;
  private quiet = 0;
  // The lowest need in the window: a queue whose values rise from head to tail.
  private readonly queueValue: Float64Array;
  private readonly queueIndex: Float64Array;
  private head = 0;
  private count = 0;
  private step = 0;
  private held = 1;
  private readonly box: Float64Array;
  private boxAt = 0;
  private boxSum: number;
  private lowest = 1;

  constructor(spec: Partial<LimiterSpec>, sampleRate: number) {
    this.ceiling = 10 ** (num(spec.ceilingDb, -1, -60, 0) / 20);
    this.window = Math.max(2, Math.round(num(spec.lookahead, 0.005, 0.0005, 0.05) * sampleRate));
    this.releaseCoef = onePole(num(spec.release, 0.1, 0.001, 5), sampleRate);
    this.latency = this.window + TRUE_PEAK_LAG - 1;
    const size = this.latency + 1;
    this.audio = [new Float64Array(size), new Float64Array(size)];
    this.queueValue = new Float64Array(this.window + 1);
    this.queueIndex = new Float64Array(this.window + 1);
    this.box = new Float64Array(this.window).fill(1);
    this.boxSum = this.window;
  }

  process(left: Float32Array, right: Float32Array, frames: number) {
    const { ceiling, window, audio, queueValue, queueIndex, box } = this;
    const size = audio[0].length;
    const capacity = queueValue.length;
    for (let i = 0; i < frames; i++) {
      const xl = left[i]!;
      const xr = right[i]!;
      // Sixteen small samples in a row cannot hold a value between them that reaches the ceiling.
      const big = Math.max(Math.abs(xl), Math.abs(xr)) * TRUE_PEAK_BOUND > ceiling;
      this.quiet = big ? 0 : this.quiet + 1;
      const measure = this.quiet < 16;
      const between = Math.max(this.peaks[0]!.push(xl, measure), this.peaks[1]!.push(xr, measure));
      audio[0][this.audioAt] = xl;
      audio[1][this.audioAt] = xr;
      // The sample TRUE_PEAK_LAG steps back has the measured span before it (the last step's) and after it (this one's).
      const lagAt = (this.audioAt - TRUE_PEAK_LAG + size * 2) % size;
      const level = Math.max(Math.abs(audio[0][lagAt]!), Math.abs(audio[1][lagAt]!), this.previousBetween, between);
      this.previousBetween = between;
      const need = level > ceiling ? ceiling / level : 1;

      while (this.count > 0 && queueValue[(this.head + this.count - 1) % capacity]! >= need) this.count--;
      const tail = (this.head + this.count) % capacity;
      queueValue[tail] = need;
      queueIndex[tail] = this.step;
      this.count++;
      while (queueIndex[this.head]! <= this.step - window) {
        this.head = (this.head + 1) % capacity;
        this.count--;
      }
      const lowestAhead = queueValue[this.head]!;
      this.step++;

      const released = 1 - (1 - this.held) * this.releaseCoef;
      this.held = lowestAhead < released ? lowestAhead : released;
      this.boxSum += this.held - box[this.boxAt]!;
      box[this.boxAt] = this.held;
      this.boxAt++;
      if (this.boxAt === window) {
        // A running sum drifts by rounding: it is made again from its values once per window.
        this.boxAt = 0;
        let sum = 0;
        for (let k = 0; k < window; k++) sum += box[k]!;
        this.boxSum = sum;
      }
      const gain = Math.min(1, this.boxSum / window);
      if (gain < this.lowest) this.lowest = gain;

      const outAt = (this.audioAt + 1) % size;
      left[i] = audio[0][outAt]! * gain;
      right[i] = audio[1][outAt]! * gain;
      this.audioAt = outAt;
    }
    this.maxReductionDb = Math.max(0, -20 * Math.log10(this.lowest));
  }
}

registerEffect("limiter", (spec, ctx) => new Limiter(spec as LimiterSpec, ctx.sampleRate));
