import { test } from "node:test";
import assert from "node:assert/strict";
import { hzToPitch } from "../performance";
import { prng } from "../registry";
import { f0, multiPitch, notes } from "./pitch";
import { add, noise, pcmOf, silence, SR, tone } from "./signals";

const SPECTRA = [
  [1, 1 / 2, 1 / 3, 1 / 4, 1 / 5, 1 / 6, 1 / 7, 1 / 8],
  [1, 0.1, 0.6, 0.1, 0.4, 0.05, 0.2, 0.05, 0.1],
  [0.6, 1, 0.8, 0.5, 0.3, 0.2, 0.1, 0.05, 0.03, 0.02],
  [1, 0.7, 0.5, 0.35, 0.25, 0.18, 0.12, 0.09, 0.06, 0.04, 0.03, 0.02],
];

test("f0: tones from 65 Hz to 1500 Hz are found within 5 cents; silence and noise have no pitch", () => {
  let worst = 0;
  for (const hz of [65.4, 82.41, 110, 196, 261.63, 329.63, 440, 587.33, 880, 1046.5, 1500]) {
    for (const amps of SPECTRA) {
      const track = f0(pcmOf(tone({ hz, dur: 0.6, amps })));
      const truth = hzToPitch(hz);
      let voiced = 0, total = 0;
      for (let f = 0; f < track.pitch.length; f++) {
        const t = (f * track.hop) / SR;
        if (t < 0.1 || t > 0.5) continue;
        total++;
        if (track.pitch[f]! === 0) continue;
        voiced++;
        worst = Math.max(worst, Math.abs(track.pitch[f]! - truth) * 100);
      }
      assert.equal(voiced, total, `${hz} Hz voiced`);
    }
  }
  console.log({ f0WorstCents: +worst.toFixed(2) });
  assert.ok(worst < 5, `worst ${worst} cents`);
  assert.ok(f0(pcmOf(silence(0.5))).pitch.every((p) => p === 0));
  const hiss = f0(pcmOf(noise(1, 5)));
  assert.ok(hiss.pitch.filter((p) => p !== 0).length / hiss.pitch.length < 0.05);
});

test("f0: a glissando over an octave is followed within 10 cents", () => {
  const dur = 2;
  const track = f0(pcmOf(tone({ pitch: 57, glideTo: 69, dur })));
  let worst = 0;
  for (let f = 0; f < track.pitch.length; f++) {
    const t = (f * track.hop) / SR;
    if (t < 0.1 || t > dur - 0.1) continue;
    worst = Math.max(worst, Math.abs(track.pitch[f]! - (57 + (12 * t) / dur)) * 100);
  }
  assert.ok(worst < 10, `worst ${worst} cents`);
});

test("notes of one voice: a vibrato's rate within 0.2 Hz and depth within 5 cents, kept as the note's pitch curve", () => {
  for (const [rate, cents] of [[5.5, 40], [6.5, 25], [4.5, 70]] as const) {
    const x = silence(2.4);
    add(x, tone({ pitch: 67, dur: 2, vibrato: { rate, cents } }), 0.2);
    const got = notes(pcmOf(x), { voices: "one" });
    assert.equal(got.length, 1);
    const n = got[0]!;
    assert.ok(Math.abs(n.pitch - 67) < 0.05, `pitch ${n.pitch}`);
    assert.ok(Math.abs(n.t - 0.2) < 0.02 && Math.abs(n.dur - 2) < 0.05, `span ${n.t} ${n.dur}`);
    assert.ok(n.vibrato && Math.abs(n.vibrato.rate - rate) < 0.2 && Math.abs(n.vibrato.cents - cents) < 5, JSON.stringify(n.vibrato));
    assert.ok(n.pitchCurve && n.pitchCurve.length <= 26);
  }
  const bend = notes(pcmOf(tone({ pitch: 60, glideTo: 62, dur: 1 })), { voices: "one" });
  assert.equal(bend.length, 1);
  assert.ok(Math.abs(bend[0]!.pitchCurve!.at(-1)![1] - bend[0]!.pitchCurve![0]![1] - 200) < 25);
  assert.equal(bend[0]!.vibrato, undefined);
});

/** Random chords of harmonic tones: `voices` pitches between E2 and C6, a semitone apart at least, each with
 *  one of four spectra and a level within 6 dB. Returns the frame-level scores. */
export function multiPitchScore(voices: number, chords = 40): { precision: number; recall: number; f: number } {
  const random = prng(100 + voices);
  let hits = 0, found = 0, truth = 0;
  for (let c = 0; c < chords; c++) {
    const pitches: number[] = [];
    while (pitches.length < voices) {
      const p = 40 + Math.floor(random() * 45);
      if (pitches.every((q) => Math.abs(q - p) >= 1)) pitches.push(p);
    }
    const x = silence(0.6);
    for (const p of pitches) add(x, tone({ pitch: p, dur: 0.6, amps: SPECTRA[Math.floor(random() * SPECTRA.length)]!, gain: 0.1 * (0.5 + 0.5 * random()) }), 0);
    const got = multiPitch(pcmOf(x));
    for (let f = 0; f < got.frames.length; f++) {
      const t = (f * got.hop) / SR;
      if (t < 0.15 || t > 0.45) continue;
      const frame = got.frames[f]!.map((p) => p.pitch);
      truth += pitches.length;
      found += frame.length;
      hits += pitches.filter((p) => frame.some((q) => Math.abs(q - p) < 0.5)).length;
    }
  }
  const precision = hits / found, recall = hits / truth;
  return { precision, recall, f: (2 * precision * recall) / (precision + recall) };
}

test("multiPitch: frame-level F-measure for 1, 2, 3 and 4 harmonic tones at once", () => {
  const scores = Object.fromEntries([1, 2, 3, 4].map((v) => [v, multiPitchScore(v)]));
  console.log(Object.fromEntries(Object.entries(scores).map(([v, s]) => [`voices ${v}`, `P ${s.precision.toFixed(3)} R ${s.recall.toFixed(3)} F ${s.f.toFixed(3)}`])));
  assert.ok(scores[1]!.f > 0.97);
  assert.ok(scores[2]!.f > 0.9);
  assert.ok(scores[3]!.f > 0.85);
  assert.ok(scores[4]!.f > 0.75);
});

test("notes of two voices: a melody over a bass line is found, each note's onset within 50 ms and pitch within 20 cents", () => {
  const melody = [72, 74, 76, 77, 79, 77, 76, 74, 72, 76, 79, 84];
  const bass = [48, 43, 45, 41, 48, 43];
  const x = silence(melody.length * 0.4 + 1);
  const truth: { t: number; pitch: number; dur: number }[] = [];
  melody.forEach((p, i) => {
    truth.push({ t: 0.3 + i * 0.4, pitch: p, dur: 0.35 });
    add(x, tone({ pitch: p, dur: 0.35, amps: SPECTRA[2]!, gain: 0.15 }), 0.3 + i * 0.4);
  });
  bass.forEach((p, i) => {
    truth.push({ t: 0.3 + i * 0.8, pitch: p, dur: 0.75 });
    add(x, tone({ pitch: p, dur: 0.75, amps: SPECTRA[3]!, gain: 0.15 }), 0.3 + i * 0.8);
  });
  const got = notes(pcmOf(x));
  const used = new Set<number>();
  let hits = 0, durError = 0;
  for (const t of truth) {
    const i = got.findIndex((n, k) => !used.has(k) && Math.abs(n.t - t.t) < 0.05 && Math.abs(n.pitch - t.pitch) < 0.2);
    if (i < 0) continue;
    used.add(i);
    hits++;
    durError += Math.abs(got[i]!.dur - t.dur);
  }
  const precision = hits / got.length, recall = hits / truth.length;
  console.log({ notesPrecision: precision, notesRecall: recall, meanDurErrorMs: Math.round((durError / hits) * 1000) });
  assert.ok(recall >= 0.95 && precision >= 0.9, `P ${precision} R ${recall}: ${JSON.stringify(got.map((n) => [n.t, n.pitch, n.dur]))}`);
  assert.ok(durError / hits < 0.06);
});

test("notes: a louder note has a higher velocity, and a note struck twice is two notes", () => {
  const x = silence(2.2);
  add(x, tone({ pitch: 60, dur: 0.5, gain: 0.05, decayDb: 20 }), 0.2);
  add(x, tone({ pitch: 60, dur: 0.5, gain: 0.3, decayDb: 20 }), 0.9);
  add(x, tone({ pitch: 60, dur: 0.5, gain: 0.3, decayDb: 20 }), 1.4);
  const got = notes(pcmOf(x));
  assert.equal(got.length, 3, JSON.stringify(got));
  assert.ok(got[1]!.vel > got[0]!.vel + 0.2);
  assert.ok(Math.abs(got[1]!.levelDb - got[0]!.levelDb - 15.6) < 1.5);
  assert.ok(got[0]!.ampCurve && got[0]!.ampCurve.at(-1)![1] < 0.6);
});
