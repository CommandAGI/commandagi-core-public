// The shape of a tone, read back from tones made with known numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { partialDb, toneDistance, toneShape } from "./tone";
import { prng } from "../registry";

const SR = 44100;

interface Made {
  hz: number;
  seconds: number;
  /** Seconds of silence before the note. */
  lead?: number;
  /** dB an octave of the partials' fall. */
  slope?: number;
  stretch?: number;
  /** Seconds a linear rise takes. */
  rise?: number;
  /** Seconds to fall 60 dB; none: the tone holds, and stops at `seconds`. */
  t60?: number;
  vibrato?: { hz: number; cents: number };
  /** The level of white noise beside the partials, against one partial of amplitude 1. */
  noise?: number;
  /** A level that grows after the attack: the factor it reaches at the end. */
  swell?: number;
}

function make(m: Made): Float32Array {
  const lead = Math.round((m.lead ?? 0.1) * SR), n = Math.round(m.seconds * SR);
  const x = new Float32Array(lead + n + Math.round(0.3 * SR));
  const random = prng(5);
  const phase = new Float64Array(24);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const cents = m.vibrato ? m.vibrato.cents * Math.sin(2 * Math.PI * m.vibrato.hz * t) : 0;
    const bend = 2 ** (cents / 1200);
    let level = Math.min(1, t / (m.rise ?? 0.002)) * (m.t60 ? 10 ** ((-3 * t) / m.t60) : Math.min(1, (m.seconds - t) / 0.01));
    if (m.swell) level *= 1 + (m.swell - 1) * (t / m.seconds);
    let v = 0;
    for (let k = 1; k <= 24; k++) {
      const f = m.hz * k * Math.sqrt(1 + (m.stretch ?? 0) * (k * k - 1)) * bend;
      if (f > 0.45 * SR) break;
      phase[k - 1] = phase[k - 1]! + (2 * Math.PI * f) / SR;
      v += Math.sin(phase[k - 1]!) * 10 ** (((m.slope ?? -6) * Math.log2(k)) / 20);
    }
    x[lead + i] = 0.2 * level * (v + (m.noise ?? 0) * (random() * 2 - 1));
  }
  return x;
}

test("a tone's pitch, stretch, partial levels, onset and attack are read back", () => {
  const shape = toneShape(make({ hz: 220, seconds: 2, slope: -6, stretch: 0.0004, rise: 0.05, t60: 3 }), SR, { hz: 222 });
  assert.ok(Math.abs(1200 * Math.log2(shape.hz / 220)) < 1, `the pitch is ${shape.hz.toFixed(2)} Hz`);
  assert.ok(Math.abs(shape.stretch / 0.0004 - 1) < 0.15, `the stretch is ${shape.stretch}`);
  assert.ok(Math.abs(shape.onset - 0.1) < 0.012, `the onset is at ${shape.onset.toFixed(3)} s`);
  // A linear rise of 50 ms: 40 ms from a tenth to nine tenths.
  assert.ok(Math.abs(shape.attack - 0.04) < 0.012, `the attack is ${shape.attack.toFixed(3)} s`);
  for (const k of [1, 3, 7]) {
    const got = partialDb(shape, k, 0.3) - partialDb(shape, 0, 0.3);
    assert.ok(Math.abs(got - -6 * Math.log2(k + 1)) < 1, `partial ${k + 1} is ${got.toFixed(1)} dB under the first`);
  }
  // 60 dB in 3 s: 20 dB a second.
  assert.ok(Math.abs(partialDb(shape, 0, 0.5) - partialDb(shape, 0, 1.5) - 20) < 1.5, "the first partial falls 20 dB in a second");
});

test("a vibrato's rate and depth, and the noise beside the partials, are read back", () => {
  const shape = toneShape(make({ hz: 440, seconds: 2, vibrato: { hz: 6, cents: 20 } }), SR, { hz: 440 });
  assert.ok(Math.abs(shape.vibrato.hz - 6) < 0.4 && Math.abs(shape.vibrato.cents - 20) < 3, `a vibrato of ${shape.vibrato.hz} Hz and ${shape.vibrato.cents.toFixed(1)} cents`);
  assert.equal(toneShape(make({ hz: 440, seconds: 2 }), SR, { hz: 440 }).vibrato.cents, 0, "a steady tone has none");
  const clean = toneShape(make({ hz: 440, seconds: 1.5 }), SR, { hz: 440 }), noisy = toneShape(make({ hz: 440, seconds: 1.5, noise: 0.3 }), SR, { hz: 440 });
  assert.ok(clean.noiseSustainDb < -45, `a tone of partials alone holds ${clean.noiseSustainDb.toFixed(1)} dB between them`);
  // White noise of ±0.3 (a power of 0.03) beside partials of a power of 0.67 (1/k², halved): −13.5 dB, less what lies under the partials' own lines.
  assert.ok(noisy.noiseSustainDb > -20 && noisy.noiseSustainDb < -10, `with noise beside them: ${noisy.noiseSustainDb.toFixed(1)} dB`);
});

test("a player's swell is not the attack, and the let-go is found", () => {
  const plain = toneShape(make({ hz: 330, seconds: 2, rise: 0.03 }), SR, { hz: 330 });
  const swelled = toneShape(make({ hz: 330, seconds: 2, rise: 0.03, swell: 4 }), SR, { hz: 330 });
  assert.ok(Math.abs(swelled.attack - plain.attack) < 0.012, `the attack is ${plain.attack.toFixed(3)} s, and ${swelled.attack.toFixed(3)} s under a swell to four times the level`);
  assert.ok(Math.abs(plain.off - 2.1) < 0.03, `the let-go is at ${plain.off.toFixed(2)} s`);
});

test("the distance is none between a tone and itself, and grows with what differs", () => {
  const base = toneShape(make({ hz: 220, seconds: 1.5, slope: -6, t60: 2 }), SR, { hz: 220 });
  assert.equal(toneDistance(base, base).distance, 0);
  // Silence before the note and its level count for nothing, but for the reading's own grain: its frames are 5 ms
  // apart from the start of the sound, so a note that starts elsewhere against them reads about 1 away.
  const later = make({ hz: 220, seconds: 1.5, slope: -6, t60: 2, lead: 0.2 }).map((v) => v * 0.5);
  const moved = toneDistance(toneShape(later, SR, { hz: 220 }), base).distance;
  assert.ok(moved < 1.5, `the same tone later and softer is ${moved.toFixed(2)} away`);
  const far = (m: Partial<Made>) => toneDistance(toneShape(make({ hz: 220, seconds: 1.5, slope: -6, t60: 2, ...m }), SR, { hz: 220 }), base);
  const brighter = far({ slope: -5 }), bright = far({ slope: -3 });
  assert.ok(brighter.distance > 1 && bright.distance > 2 * brighter.distance, `a little brighter ${brighter.distance.toFixed(2)}, much brighter ${bright.distance.toFixed(2)}`);
  const shorter = far({ t60: 0.5 });
  assert.ok(shorter.envelope > 5 && shorter.envelope > brighter.envelope + 5, `a shorter ring is in the envelope: ${shorter.envelope.toFixed(1)} dB`);
  const slower = far({ rise: 0.08 });
  assert.ok(slower.attack > 2, `a slower rise is ${slower.attack.toFixed(1)} octaves of attack time`);
  assert.ok(far({ noise: 0.5 }).noise > 8, "noise beside the partials is in the noise");
});
