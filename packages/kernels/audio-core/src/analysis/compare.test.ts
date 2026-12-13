import { test } from "node:test";
import assert from "node:assert/strict";
import { prng } from "../registry";
import { compare } from "./compare";
import { partials, resynthesize } from "./partials";
import { add, noise, pcmOf, silence, song, SR, tone } from "./signals";

const BARS = [[36, 60, 64, 67], [33, 57, 60, 64], [41, 60, 65, 69], [43, 59, 62, 67]];
const MELODY = [72, 0, 76, 0, 72, 74, 0, 72, 65, 0, 69, 72, 67, 0, 71, 74];

interface Take {
  /** 0..1: how far the chord instrument's spectrum is from the target's. */
  dull?: number;
  /** Cents the melody is flat. */
  flat?: number;
  /** Seconds of timing error on the hits (each hit has its own fixed share of it). */
  loose?: number;
  /** 0..1: how much of the melody's level is missing. */
  quiet?: number;
  /** Bars whose off-beat hits are left out, and a melody note played a semitone high at this beat. */
  noHats?: number[];
  wrongAt?: number;
  bpm?: number;
  sampleRate?: number;
}

/** A band of chords, a melody and hits, 8 bars at 100 bpm. With no arguments it is the target. */
function take(p: Take = {}): Float32Array {
  const sr = p.sampleRate ?? SR;
  const bpm = p.bpm ?? 100;
  const beat = 60 / bpm;
  const x = silence(0.5 + 32 * beat + 0.6, sr);
  const jitter = prng(5);
  const dull = p.dull ?? 0;
  const amps = [1, 0.7, 0.5, 0.4, 0.3, 0.2, 0.15, 0.1].map((v, h) => v * (1 - dull) + dull * (h === 0 ? 1 : 0.05));
  for (let bar = 0; bar < 8; bar++) {
    const start = 0.5 + bar * 4 * beat;
    BARS[bar % 4]!.forEach((pitch, i) => add(x, tone({ pitch, dur: 4 * beat - 0.03, amps, gain: i === 0 ? 0.1 : 0.05, decayDb: 4 }, sr), start, 1, sr));
    for (let b = 0; b < 4; b++) {
      const t = start + b * beat;
      const index = bar * 4 + b;
      const pitch = MELODY[index % 16]!;
      if (pitch) add(x, tone({ pitch: pitch + (p.wrongAt === index ? 1 : 0) - (p.flat ?? 0) / 100, dur: beat * 0.9, amps: [1, 0.4, 0.2, 0.1], gain: 0.1 * (1 - (p.quiet ?? 0)) }, sr), t, 1, sr);
      const late = (p.loose ?? 0) * (jitter() * 2 - 1), late2 = (p.loose ?? 0) * (jitter() * 2 - 1);
      add(x, tone({ pitch: b === 0 ? 33 : 40, dur: 0.15, decayDb: 200, attack: 0.002, amps: [1, 0.3], gain: b === 0 ? 0.4 : 0.2 }, sr), t + late, 1, sr);
      add(x, noise(0.04, index + 1, { decayDb: 900, gain: 0.08 }, sr), t + late, 1, sr);
      if (!p.noHats?.includes(bar)) add(x, noise(0.04, 999 + index, { decayDb: 900, gain: 0.08 }, sr), t + beat / 2 + late2, 1, sr);
    }
  }
  return x;
}

const target = take();

test("compare: a sound against its own copy is 0 in every part, with an empty table", () => {
  const c = compare(pcmOf(target), pcmOf(Float32Array.from(target)));
  assert.equal(c.distance, 0);
  for (const [kind, value] of Object.entries(c.parts)) assert.equal(value, 0, kind);
  assert.deepEqual(c.table, []);
  assert.deepEqual(c.aligned, { offset: 0, gainDb: 0 });
  assert.equal(compare(pcmOf(silence(1)), pcmOf(silence(1))).distance, 0);
});

test("compare: a copy 0.317 s late and 6 dB down is aligned, matched and then near 0; another sample rate too", () => {
  const late = silence(target.length / SR + 0.317);
  add(late, target, 0.317, 0.5);
  const c = compare(pcmOf(target), pcmOf(late));
  assert.ok(Math.abs(c.aligned.offset - 0.317) < 0.003, `offset ${c.aligned.offset}`);
  assert.ok(Math.abs(c.aligned.gainDb - 6.02) < 0.1, `gain ${c.aligned.gainDb}`);
  assert.ok(c.distance < 0.02, `distance ${c.distance}`);
  assert.equal(c.aligned.warp, undefined);
  const other = compare(pcmOf(target), pcmOf(take({ sampleRate: 48000 }), 48000));
  // The hits are other noise at another rate, so this is not 0.
  assert.ok(other.distance < 0.06, `at 48 kHz: ${other.distance}`);
});

test("compare: the distance falls at every step as a take is brought to its target, on each axis and on all at once", () => {
  const axes: Record<string, (s: number) => Take> = {
    spectrum: (s) => ({ dull: s }),
    pitch: (s) => ({ flat: 80 * s }),
    timing: (s) => ({ loose: 0.06 * s }),
    level: (s) => ({ quiet: 0.9 * s }),
    all: (s) => ({ dull: s, flat: 80 * s, loose: 0.06 * s, quiet: 0.9 * s }),
  };
  const table: Record<string, string> = {};
  for (const [name, at] of Object.entries(axes)) {
    const distances = [1, 0.75, 0.5, 0.25, 0].map((s) => compare(pcmOf(target), pcmOf(take(at(s))), { noPitch: true }).distance);
    table[name] = distances.join(" > ");
    for (let i = 1; i < distances.length; i++) assert.ok(distances[i]! < distances[i - 1]!, `${name}: ${distances}`);
    assert.equal(distances.at(-1), 0, name);
  }
  console.log(table);
});

test("compare: the table names the bar with the missing hits and the bar with the wrong note", () => {
  const c = compare(pcmOf(target), pcmOf(take({ noHats: [2], wrongAt: 21 })));
  const beat = 0.6;
  const onset = c.table.find((r) => r.kind === "onset");
  assert.ok(onset && onset.kind === "onset" && onset.bar === 3, JSON.stringify(c.table.slice(0, 6)));
  assert.deepEqual(onset.extra_in_b, []);
  assert.equal(onset.missing_in_b.length, 4);
  onset.missing_in_b.forEach((t, i) => assert.ok(Math.abs(t - (0.5 + (8 + i + 0.5) * beat)) < 0.03, `${t}`));
  const pitch = c.table.find((r) => r.kind === "pitch");
  // Beat 21 is the second beat of bar 6: the melody's D5 is played as D#5.
  assert.deepEqual(pitch, { kind: "pitch", from: pitch!.from, to: pitch!.to, bar: 6, missing_in_b: ["D5"], extra_in_b: ["D#5"], score: 12 });
  assert.equal(c.table.filter((r) => r.kind === "pitch").length, 1);
  const high = c.table.filter((r) => r.kind === "spectrum" && r.bar === 3);
  assert.ok(high.length >= 1 && high.every((r) => r.kind === "spectrum" && ["4k", "8k", "16k"].includes(r.band) && r.a_db > r.b_db), JSON.stringify(high));
  assert.ok(c.table.every((r, i) => i === 0 || r.score <= c.table[i - 1]!.score), "worst first");
  assert.ok(c.detail.onsets.recall < 1 && c.detail.onsets.precision === 1);
});

test("compare: a take 5% slow is warped onto the target's time, and is then 2.5 times nearer than unwarped", () => {
  const slow = pcmOf(take({ bpm: 95 }));
  const warped = compare(pcmOf(target), slow, { noPitch: true });
  assert.ok(warped.aligned.warp && Math.abs(warped.aligned.tempoRatio! - 0.95) < 0.01, JSON.stringify(warped.aligned));
  const end = warped.aligned.warp.at(-2)!;
  assert.ok(Math.abs((end[1] - 0.5) / (end[0] - 0.5) - 1 / 0.95) < 0.02, `${end}`);
  const plain = compare(pcmOf(target), slow, { noPitch: true, warp: false });
  console.log({ warped: warped.distance, unwarped: plain.distance });
  assert.ok(warped.distance < plain.distance / 2.5, `${warped.distance} against ${plain.distance}`);
});

test("compare: a wide take against a narrow target shows in the stereo part and its rows by band", () => {
  const wideL = Float32Array.from(target), wideR = Float32Array.from(target);
  add(wideL, noise(target.length / SR, 21, { gain: 0.05 }), 0);
  add(wideR, noise(target.length / SR, 22, { gain: 0.05 }), 0);
  const narrow = Float32Array.from(target);
  add(narrow, noise(target.length / SR, 21, { gain: 0.05 }), 0);
  const a = { sampleRate: SR, channels: [narrow, narrow] }, b = { sampleRate: SR, channels: [wideL, wideR] };
  const c = compare(a, b, { noPitch: true });
  assert.ok(c.parts.stereo > 0.3, `stereo ${c.parts.stereo}`);
  const rows = c.table.filter((r) => r.kind === "stereo");
  assert.ok(rows.some((r) => r.kind === "stereo" && r.band === "8k" && r.a_corr > 0.99 && r.b_corr < 0.5 && r.b_side_db > r.a_side_db + 20), JSON.stringify(rows));
  assert.equal(compare(b, { sampleRate: SR, channels: [Float32Array.from(wideL), Float32Array.from(wideR)] }, { noPitch: true }).parts.stereo, 0);
});

test("compare: the sines + noise + transients model played back is near its source, and far from another piece", () => {
  const x = pcmOf(target);
  const back = compare(x, resynthesize(partials(x)));
  const other = compare(x, pcmOf(song({ bpm: 132, bars: [[38, 62, 66, 69], [35, 59, 62, 66], [40, 59, 64, 68], [45, 61, 64, 69], [38, 62, 66, 69], [35, 59, 62, 66]], amps: [1, 0.2, 0.1] }).x));
  console.log({ resynthesized: back.distance, parts: back.parts, unrelated: other.distance });
  assert.ok(back.distance < 0.2, `resynthesized ${back.distance}`);
  assert.ok(back.detail.onsets.f > 0.9 && back.parts.chroma < 0.1 && back.detail.melDb < 3);
  assert.ok(other.distance > 4 * back.distance, `unrelated ${other.distance}`);
});
