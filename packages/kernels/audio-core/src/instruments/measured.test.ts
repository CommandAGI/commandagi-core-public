// The `measured` kind plays what its tones say: each number of a tone is read back from the rendered sound. (A
// partial's level differs by up to half a decibel from note to note: the tolerances hold that.)
import test from "node:test";
import assert from "node:assert/strict";
import { render } from "../render";
import "./index";
import type { NoteEvent } from "../performance";
import type { MeasuredSpec, MeasuredTone } from "./measured";
import { cents, decayTime, finite, peakNear, rms, solo, spectrum } from "./measure";

const SR = 48000;
const play = (spec: MeasuredSpec, notes: NoteEvent[], seconds: number) => render(solo(spec, notes, seconds), { sampleRate: SR, to: seconds }).channels[0]!;
const dbOf = (a: number) => 20 * Math.log10(a);
const hz = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);

/** A struck tone: four partials, the second 6 dB and the fourth 20 dB under the first, stretched. */
const struck = (pitch: number, vel: number, more: Partial<MeasuredTone> = {}): MeasuredTone => ({ pitch, vel, stretch: 0.0004, level: [-3, -9, -15, -23], rise: [1, 1, 1, 1], fast: [4, 2, 1, 0.5], ...more });
/** A held tone: three partials and a breath in the 2 kHz and 4 kHz bands. */
const held = (pitch: number, vel: number, more: Partial<MeasuredTone> = {}): MeasuredTone => ({ pitch, vel, level: [-3, -9, -15], rise: [30, 30, 30], release: [0.2, 0.1], ...more });

test("a struck tone's partials are where its stretch puts them, at its levels, and die in its times", () => {
  const x = play({ kind: "measured", held: false, tones: [struck(57, 0.8)], velocityCurve: 0 }, [{ t: 0, dur: 3, pitch: 57, vel: 0.8 }], 3);
  assert.ok(finite(x));
  const mags = spectrum(x, Math.round(0.05 * SR), 8192);
  const f1 = hz(57);
  const first = peakNear(mags, SR, f1, 30);
  assert.ok(Math.abs(cents(first.hz, f1)) < 1, `the first partial is ${cents(first.hz, f1).toFixed(2)} cents off`);
  for (const [k, level] of [[2, -6], [4, -20]] as const) {
    const want = f1 * k * Math.sqrt(1 + 0.0004 * (k * k - 1));
    const p = peakNear(mags, SR, want, 30);
    assert.ok(Math.abs(cents(p.hz, want)) < 2, `partial ${k} is ${cents(p.hz, want).toFixed(2)} cents from its stretched place`);
    // The levels are tops: 0.1 s on, a partial has fallen by 6 dB for each tenth of its time.
    const fall = (0.134 * 60) / [4, 2, 1, 0.5][k - 1]! - (0.134 * 60) / 4;
    assert.ok(Math.abs(dbOf(p.amp / first.amp) - (level - fall)) < 1.5, `partial ${k} is ${dbOf(p.amp / first.amp).toFixed(1)} dB against the first, for ${(level - fall).toFixed(1)}`);
  }
  assert.ok(Math.abs(decayTime(x, SR, f1, 0.2, 2.5) / 4 - 1) < 0.08, "the first partial falls 60 dB in 4 s");
  assert.ok(Math.abs(decayTime(x, SR, 2 * f1 * Math.sqrt(1 + 0.0004 * 3), 0.2, 1.6) / 2 - 1) < 0.08, "the second in 2 s");
});

test("a second stage takes over where the tone says, and a beat moves a partial's level", () => {
  const tone = struck(57, 0.8, { level: [-3], rise: [1], fast: [0.6], slow: [8], knee: [20], stretch: 0 });
  const x = play({ kind: "measured", held: false, tones: [tone], velocityCurve: 0 }, [{ t: 0, dur: 4, pitch: 57, vel: 0.8 }], 4);
  const early = decayTime(x, SR, hz(57), 0.02, 0.2), late = decayTime(x, SR, hz(57), 1.5, 3.5);
  assert.ok(early < 1 && early > 0.5, `the first stage falls 60 dB in ${early.toFixed(2)} s`);
  assert.ok(Math.abs(late / 8 - 1) < 0.1, `the second stage falls 60 dB in ${late.toFixed(2)} s`);
  const beating = play({ kind: "measured", held: false, tones: [struck(57, 0.8, { level: [-3], rise: [1], fast: [30], stretch: 0, beats: [[1, 2, 0.5]] })], velocityCurve: 0 }, [{ t: 0, dur: 2, pitch: 57, vel: 0.8 }], 2);
  const levels = Array.from({ length: 16 }, (_, i) => rms(beating, Math.round((0.25 + i / 16) * SR), Math.round((0.25 + i / 16 + 0.05) * SR)));
  assert.ok(Math.abs(dbOf(Math.max(...levels) / Math.min(...levels)) - 6) < 1.2, `a beat of depth 0.5 swings the level ${dbOf(Math.max(...levels) / Math.min(...levels)).toFixed(1)} dB`);
});

test("a held tone sounds until it is let go, then falls in its release; a struck one is stopped by its damper", () => {
  const spec: MeasuredSpec = { kind: "measured", held: true, tones: [held(60, 0.8)], velocityCurve: 0 };
  const x = play(spec, [{ t: 0, dur: 1, pitch: 60, vel: 0.8 }], 2);
  const during = rms(x, Math.round(0.5 * SR), Math.round(0.9 * SR));
  assert.ok(Math.abs(dbOf(rms(x, Math.round(0.2 * SR), Math.round(0.4 * SR)) / during)) < 0.5, "the level holds");
  // At 262 Hz the release is 0.17 s for 60 dB (between 0.2 s at 100 Hz and 0.1 s at 5 kHz): 35 dB after 0.1 s.
  const after = rms(x, Math.round(1.09 * SR), Math.round(1.11 * SR));
  assert.ok(Math.abs(dbOf(after / during) + 35) < 4, `0.1 s after the let-go the level is ${dbOf(after / during).toFixed(1)} dB`);
  assert.equal(rms(x, Math.round(1.6 * SR), Math.round(2 * SR)), 0);

  const piano: MeasuredSpec = { kind: "measured", held: false, tones: [struck(60, 0.8)], damper: 0.15, velocityCurve: 0 };
  const stopped = play(piano, [{ t: 0, dur: 0.5, pitch: 60, vel: 0.8 }], 2);
  const ringing = play({ ...piano, damped: false }, [{ t: 0, dur: 0.5, pitch: 60, vel: 0.8 }], 2);
  assert.ok(rms(stopped, Math.round(0.9 * SR), Math.round(1 * SR)) < 1e-4, "the damper stops the tone");
  assert.ok(rms(ringing, Math.round(0.9 * SR), Math.round(1 * SR)) > 0.01, "without one it rings");
  const pedal = render(solo(piano, [{ t: 0, dur: 0.5, pitch: 60, vel: 0.8 }], 2, { parts: [{ id: "solo", instrument: piano, notes: [{ t: 0, dur: 0.5, pitch: 60, vel: 0.8 }], controls: { sustain: [[0, 1], [1.2, 1], [1.21, 0]] } }] }), { sampleRate: SR, to: 2 }).channels[0]!;
  assert.ok(rms(pedal, Math.round(0.9 * SR), Math.round(1 * SR)) > 0.01, "the pedal holds the damper off");
  assert.ok(rms(pedal, Math.round(1.7 * SR), Math.round(1.8 * SR)) < 1e-4, "and the damper falls when the pedal comes up");
});

test("a note between two tones sounds their interpolation, by pitch and by strength", () => {
  const level = (spec: MeasuredSpec, pitch: number, vel: number, partial: number) => {
    const x = play(spec, [{ t: 0, dur: 1, pitch, vel }], 1);
    const mags = spectrum(x, Math.round(0.3 * SR), 8192);
    return dbOf(peakNear(mags, SR, hz(pitch) * partial, 30).amp / peakNear(mags, SR, hz(pitch), 30).amp);
  };
  const byPitch: MeasuredSpec = { kind: "measured", held: true, tones: [held(60, 0.8, { level: [-3, -9] }), held(72, 0.8, { level: [-3, -29] })], velocityCurve: 0 };
  assert.ok(Math.abs(level(byPitch, 60, 0.8, 2) + 6) < 1.2, `at the first tone: ${level(byPitch, 60, 0.8, 2).toFixed(1)} dB`);
  assert.ok(Math.abs(level(byPitch, 66, 0.8, 2) + 16) < 1.2, `halfway in pitch: ${level(byPitch, 66, 0.8, 2).toFixed(1)} dB`);
  assert.ok(Math.abs(level(byPitch, 80, 0.8, 2) + 26) < 1.2, "above the highest tone: the highest tone");
  const byStrength: MeasuredSpec = { kind: "measured", held: true, tones: [held(60, 0.2, { level: [-3, -33] }), held(60, 1, { level: [-3, -9] })] };
  assert.ok(Math.abs(level(byStrength, 60, 0.6, 2) + 18) < 1.2, `halfway in strength: ${level(byStrength, 60, 0.6, 2).toFixed(1)} dB`);
  // A harder note is louder, by the velocity curve.
  const soft = rms(play(byStrength, [{ t: 0, dur: 1, pitch: 60, vel: 0.5 }], 1)), hard = rms(play(byStrength, [{ t: 0, dur: 1, pitch: 60, vel: 1 }], 1));
  assert.ok(dbOf(hard / soft) > 6 && dbOf(hard / soft) < 14, `half the strength is ${dbOf(hard / soft).toFixed(1)} dB softer`);
  // A timbre curve takes the strength's place in the colour.
  const dark = play(byStrength, [{ t: 0, dur: 1, pitch: 60, vel: 1, timbreCurve: [[0, 0]] }], 1);
  const mags = spectrum(dark, Math.round(0.3 * SR), 8192);
  assert.ok(Math.abs(dbOf(peakNear(mags, SR, hz(60) * 2, 30).amp / peakNear(mags, SR, hz(60), 30).amp) + 30) < 1.2, "a timbre curve at 0 plays the softest tone's colour");
});

test("the noise is in the bands the tone names, held with the note, and the burst dies in its time", () => {
  const quiet: MeasuredSpec = { kind: "measured", held: true, tones: [held(60, 0.8)], velocityCurve: 0 };
  const breathy: MeasuredSpec = { kind: "measured", held: true, tones: [held(60, 0.8, { noise: [-120, -120, -120, -120, -120, -30, -30, -120, -120] })], velocityCurve: 0 };
  const band = (x: Float32Array, lo: number, hi: number, at: number) => {
    // Between the partials: the bins that are not within 30 Hz of a multiple of the pitch.
    const mags = spectrum(x, Math.round(at * SR), 8192, 1);
    let sum = 0;
    for (let k = Math.round((lo * 8192) / SR); k < Math.round((hi * 8192) / SR); k++) {
      const f = (k * SR) / 8192;
      if (Math.abs(f - Math.round(f / hz(60)) * hz(60)) > 30) sum += mags[k]! ** 2;
    }
    return 10 * Math.log10(sum + 1e-20);
  };
  const a = play(quiet, [{ t: 0, dur: 1, pitch: 60, vel: 0.8 }], 1.5), b = play(breathy, [{ t: 0, dur: 1, pitch: 60, vel: 0.8 }], 1.5);
  assert.ok(band(b, 1500, 5500, 0.5) > band(a, 1500, 5500, 0.5) + 30, "the breath is in its bands");
  assert.ok(band(b, 11500, 16000, 0.5) < band(b, 1500, 5500, 0.5) - 25, "and not two octaves above them");
  assert.ok(band(b, 1500, 5500, 1.25) < band(b, 1500, 5500, 0.5) - 25, "it stops with the note");
  const twice = play({ ...breathy, noise: 2 }, [{ t: 0, dur: 1, pitch: 60, vel: 0.8 }], 1.5);
  assert.ok(Math.abs(band(twice, 1500, 5500, 0.5) - band(b, 1500, 5500, 0.5) - 6) < 1.5, "`noise: 2` is 6 dB more of it");
  const thump: MeasuredSpec = { kind: "measured", held: false, tones: [struck(60, 0.8, { level: [-90], burst: [-120, -10, -120, -120, -120, -120, -120, -120, -120], burstDecay: [0.05, 0.3, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05] })], velocityCurve: 0 };
  const c = play(thump, [{ t: 0, dur: 1, pitch: 84, vel: 0.8 }], 1);
  // 0.3 s for 60 dB: 20 dB from 0.02 s to 0.12 s.
  const early = rms(c, Math.round(0.01 * SR), Math.round(0.03 * SR)), later = rms(c, Math.round(0.11 * SR), Math.round(0.13 * SR));
  assert.ok(Math.abs(dbOf(early / later) - 20) < 5, `the burst falls ${dbOf(early / later).toFixed(1)} dB in 0.1 s`);
});

test("a vibrato moves a partial's level through the body, and other ways of playing have their own tones", () => {
  // A body that rises 12 dB over the semitone above the note's second partial.
  const db = Array.from({ length: 80 }, (_, i) => (i <= 37 ? -6 : i >= 39 ? 6 : 0));
  const spec: MeasuredSpec = { kind: "measured", held: true, tones: [held(60, 0.8, { level: [-100, -3], vibrato: [5, 40, 0] })], body: { hz: 55, db }, velocityCurve: 0 };
  const x = play(spec, [{ t: 0, dur: 2, pitch: 60, vel: 0.8 }], 2);
  const levels = Array.from({ length: 40 }, (_, i) => rms(x, Math.round((0.6 + i / 40) * SR), Math.round((0.6 + i / 40 + 0.02) * SR)));
  assert.ok(dbOf(Math.max(...levels) / Math.min(...levels)) > 1.5, `the body turns the vibrato into ${dbOf(Math.max(...levels) / Math.min(...levels)).toFixed(1)} dB of level`);
  const flat = play({ ...spec, vibrato: 0 }, [{ t: 0, dur: 2, pitch: 60, vel: 0.8 }], 2);
  const still = Array.from({ length: 40 }, (_, i) => rms(flat, Math.round((0.6 + i / 40) * SR), Math.round((0.6 + i / 40 + 0.02) * SR)));
  assert.ok(dbOf(Math.max(...still) / Math.min(...still)) < 0.5, "`vibrato: 0` is none");

  const bowed: MeasuredSpec = { kind: "measured", held: true, tones: [held(60, 0.8)], articulations: { pizzicato: { held: false, damped: false, tones: [struck(60, 0.8, { fast: [0.5, 0.4, 0.3, 0.2] })] } }, velocityCurve: 0 };
  const plucked = play(bowed, [{ t: 0, dur: 1, pitch: 60, vel: 0.8, articulation: "pizzicato" }], 1);
  assert.ok(rms(plucked, Math.round(0.6 * SR), Math.round(0.7 * SR)) < 0.03 * rms(plucked, 0, Math.round(0.05 * SR)), "a pizzicato note dies by itself");
  const joined = play(bowed, [{ t: 0, dur: 0.5, pitch: 60, vel: 0.8 }, { t: 0.5, dur: 0.5, pitch: 62, vel: 0.8, articulation: "legato" }], 1.2);
  const mags = spectrum(joined, Math.round(0.7 * SR), 8192);
  assert.ok(Math.abs(cents(peakNear(mags, SR, hz(62), 60).hz, hz(62))) < 3, "a legato note joins the voice and arrives at its pitch");
});

test("a spec names one of the kernel's tables, and a name that is none is refused with the list", () => {
  const named = play({ kind: "measured", table: "violin" }, [{ t: 0, dur: 0.5, pitch: 67, vel: 0.8 }], 1);
  assert.ok(finite(named) && rms(named, Math.round(0.2 * SR), Math.round(0.4 * SR)) > 0.01);
  // The table's own ways of playing come with it.
  const plucked = play({ kind: "measured", table: "violin" }, [{ t: 0, dur: 0.5, pitch: 67, vel: 0.8, articulation: "pizzicato" }], 1);
  assert.ok(rms(plucked, Math.round(0.4 * SR), Math.round(0.5 * SR)) < 0.3 * rms(named, Math.round(0.4 * SR), Math.round(0.5 * SR)), "a pizzicato note has died where the bowed one sounds");
  assert.throws(() => play({ kind: "measured", table: "theremin" }, [{ t: 0, dur: 0.5, pitch: 67, vel: 0.8 }], 1), /a measured instrument's table "theremin" is not one of the kernel's \(grandPiano, /);
  assert.throws(() => play({ kind: "measured" }, [{ t: 0, dur: 0.5, pitch: 67, vel: 0.8 }], 1), /names a table \(grandPiano, .*\) or holds its own held and tones/);
});

test("the fields a song changes scale the tone: brightness, attack, decay, release", () => {
  const base: MeasuredSpec = { kind: "measured", held: false, tones: [struck(57, 0.8, { stretch: 0 })], velocityCurve: 0 };
  const note = [{ t: 0, dur: 3, pitch: 57, vel: 0.8 }];
  const second = (x: Float32Array) => {
    const mags = spectrum(x, Math.round(0.02 * SR), 4096);
    return dbOf(peakNear(mags, SR, hz(57) * 2, 30).amp / peakNear(mags, SR, hz(57), 30).amp);
  };
  assert.ok(Math.abs(second(play({ ...base, brightness: 3 }, note, 1)) - second(play(base, note, 1)) - 3) < 0.3, "3 dB an octave on the second partial");
  assert.ok(Math.abs(decayTime(play({ ...base, decay: 0.5 }, note, 3), SR, hz(57), 0.2, 1.5) / 2 - 1) < 0.08, "`decay: 0.5` halves the times");
  const slow = play({ ...base, attack: 40 }, note, 1), quick = play(base, note, 1);
  assert.ok(rms(slow, 0, Math.round(0.01 * SR)) < 0.5 * rms(quick, 0, Math.round(0.01 * SR)), "`attack` stretches the rise");
});
