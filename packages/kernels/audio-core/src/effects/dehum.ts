// The hum remover: the mains' hum at `hz` (50 or 60) and its harmonics is followed and taken away. The hum's exact
// frequency is read from the sound: its fundamental is brought to 0 Hz by a quadrature oscillator at `hz`, low-passed,
// and the turn of that phasor is the hum's distance from `hz` (averaged over half a second, held within ±1.5 Hz).
// Each harmonic k is then brought to 0 Hz by an oscillator at k times that frequency, low-passed to `width` Hz (its
// amplitude and phase, followed as they drift), and the sine it makes is subtracted. Each harmonic is so a notch
// about `width` wide around its own frequency, wherever the mains are this minute, and nothing else changes.
import type { EffectSpec } from "../performance";
import { registerEffect, type Effect } from "../registry";
import { num } from "./spec";

export interface DehumSpec extends EffectSpec {
  kind: "dehum";
  /** The mains' frequency: 50 or 60. Default 50. */
  hz?: number;
  /** Harmonics taken away, the fundamental counted. Default 8. */
  harmonics?: number;
  /** Hz each notch is wide. Default 1.5. */
  width?: number;
}

/** A complex one-pole low-pass, twice in series. */
class Smooth {
  re1 = 0;
  im1 = 0;
  re = 0;
  im = 0;
  constructor(private readonly k: number) {}
  tick(re: number, im: number) {
    const k = this.k;
    this.re1 += k * (re - this.re1);
    this.im1 += k * (im - this.im1);
    this.re += k * (this.re1 - this.re);
    this.im += k * (this.im1 - this.im);
  }
  flush() {
    if (Math.abs(this.re1) < 1e-30) this.re1 = 0;
    if (Math.abs(this.im1) < 1e-30) this.im1 = 0;
    if (Math.abs(this.re) < 1e-30) this.re = 0;
    if (Math.abs(this.im) < 1e-30) this.im = 0;
  }
}

registerEffect("dehum", (spec, ctx): Effect => {
  const fs = ctx.sampleRate;
  const nominal = num(spec.hz, 50, 40, 70);
  const count = Math.round(num(spec.harmonics, 8, 1, 40));
  const harmonics = Math.max(1, Math.min(count, Math.floor((0.45 * fs) / nominal)));
  const width = num(spec.width, 1.5, 0.2, 10);
  // Two one-poles in series at this corner make a low-pass about `width` wide at −3 dB, both sides of 0 Hz.
  const corner = width / 2 / 0.6436;
  const k = 1 - Math.exp((-2 * Math.PI * corner) / fs);
  // The fundamental's tracker: a narrower low-pass, so the other harmonics and the music do not reach it.
  const track = new Smooth(1 - Math.exp((-2 * Math.PI * 1) / fs));
  const average = 1 - Math.exp(-1 / (0.5 * fs));
  const each = Array.from({ length: harmonics }, () => [new Smooth(k), new Smooth(k)] as const);
  let nominalPhase = 0;
  let phase = 0;
  let offset = 0;
  let lastRe = 0;
  let lastIm = 0;
  const step = (2 * Math.PI * nominal) / fs;
  return {
    latency: 0,
    // The low-passes ring on the hum they hold for about 7 of their time constants after the sound stops.
    tail: 8 / (2 * Math.PI * Math.min(corner, 1)),
    process(left, right, frames) {
      for (let i = 0; i < frames; i++) {
        const l = left[i]!, r = right[i]!;
        const mid = 0.5 * (l + r);
        // The fundamental at 0 Hz, and how fast it turns there.
        track.tick(mid * Math.cos(nominalPhase), -mid * Math.sin(nominalPhase));
        const turn = Math.atan2(track.im * lastRe - track.re * lastIm, track.re * lastRe + track.im * lastIm);
        lastRe = track.re;
        lastIm = track.im;
        if (lastRe !== 0 || lastIm !== 0) offset += average * ((turn * fs) / (2 * Math.PI) - offset);
        offset = Math.max(-1.5, Math.min(1.5, offset));
        nominalPhase += step;
        if (nominalPhase > Math.PI) nominalPhase -= 2 * Math.PI;
        // The harmonics, each at k times the followed frequency, subtracted.
        const c1 = Math.cos(phase), s1 = Math.sin(phase);
        let c = 1, s = 0;
        let humL = 0, humR = 0;
        for (let h = 0; h < harmonics; h++) {
          const cn = c * c1 - s * s1;
          s = s * c1 + c * s1;
          c = cn;
          const [fl, fr] = each[h]!;
          fl.tick(l * c, -l * s);
          fr.tick(r * c, -r * s);
          humL += 2 * (fl.re * c - fl.im * s);
          humR += 2 * (fr.re * c - fr.im * s);
        }
        left[i] = l - humL;
        right[i] = r - humR;
        phase += (2 * Math.PI * (nominal + offset)) / fs;
        if (phase > Math.PI) phase -= 2 * Math.PI;
      }
      track.flush();
      for (const [fl, fr] of each) {
        fl.flush();
        fr.flush();
      }
    },
  };
});
