import { test } from "node:test";
import assert from "node:assert/strict";
import { pitchToHz } from "../performance";
import { hpss } from "./hpss";
import { groupByTimbre, partials, resynthesize, timbreOf } from "./partials";
import type { AnalyzedNote } from "./pitch";
import { add, noise, pcmOf, silence, SR, tone } from "./signals";
import { db, median } from "./common";

const power = (x: Float32Array, from = 0, to = x.length) => {
  let p = 0;
  for (let i = from; i < to; i++) p += x[i]! * x[i]!;
  return p / (to - from);
};

test("partials: sines of known frequency and level are tracked within 1 Hz and 0.5 dB, from birth to death", () => {
  const sines: [number, number][] = [[220, 0.3], [331.7, 0.1], [1003.3, 0.05], [2517.9, 0.02], [7040.5, 0.01]];
  const x = silence(2.5);
  for (const [hz, amp] of sines) add(x, tone({ hz, dur: 1.5, amps: [1], gain: amp, attack: 0.005, release: 0.005 }), 0.5);
  const model = partials(pcmOf(x));
  assert.equal(model.tracks.length, sines.length, JSON.stringify(model.tracks.map((t) => [t[0], t.length])));
  for (const [hz, amp] of sines) {
    const track = model.tracks.find((t) => Math.abs(median(t.map((p) => p[1])) - hz) < 1);
    assert.ok(track, `${hz} Hz`);
    const held = track.filter((p) => p[0] > 0.7 && p[0] < 1.8);
    for (const p of held) {
      assert.ok(Math.abs(p[1] - hz) < 1, `${hz}: ${p[1]} Hz`);
      assert.ok(Math.abs(db(p[2]) - db(amp)) < 0.5, `${hz}: ${db(p[2]).toFixed(2)} dB for ${db(amp).toFixed(2)}`);
    }
    assert.ok(Math.abs(track[0]![0] - 0.5) < 0.08 && Math.abs(track.at(-1)![0] - 2) < 0.08, `${hz}: lives ${track[0]![0]}..${track.at(-1)![0]}`);
    assert.equal(track[0]![2], 0);
  }
  // Nothing is left for the residual: it is 40 dB under the sines.
  const left = model.residual.levelsDb.map((row) => 10 * Math.log10(row.reduce((a, v) => a + 10 ** (v / 10), 0)));
  assert.ok(Math.max(...left.slice(70, 140)) < db(0.3) - 40, `residual ${Math.max(...left.slice(70, 140))}`);
});

test("partials: a glissando is one track per harmonic, and noise played back from its model keeps its level within 1.5 dB", () => {
  const glide = partials(pcmOf(tone({ pitch: 57, glideTo: 64, dur: 2, amps: [1, 0.5] })));
  const long = glide.tracks.filter((t) => t.at(-1)![0] - t[0]![0] > 1.8);
  assert.equal(long.length, 2);
  const first = long.sort((a, b) => a[2]![1] - b[2]![1])[0]!;
  assert.ok(Math.abs(first[4]![1] - pitchToHz(57 + (7 * first[4]![0]) / 2)) < 2 && Math.abs(first.at(-4)![1] - pitchToHz(57 + (7 * first.at(-4)![0]) / 2)) < 3);
  const hiss = noise(2, 9, { gain: 0.1 });
  const model = partials(pcmOf(hiss));
  const back = resynthesize(model).channels[0]!;
  assert.ok(Math.abs(10 * Math.log10(power(back, SR / 2, SR + SR / 2) / power(hiss, SR / 2, SR + SR / 2))) < 1.5, "the model of noise has the level of the noise");
});

test("partials: hits are transients at their times, and the model played back keeps the sound's level in each part", () => {
  const x = silence(3);
  add(x, tone({ pitch: 57, dur: 2.6, gain: 0.15 }), 0.2);
  const hits = [0.5, 1.0, 1.5, 2.0, 2.5];
  hits.forEach((t, i) => add(x, noise(0.03, i + 1, { decayDb: 1500, gain: 0.5 }), t));
  const model = partials(pcmOf(x));
  assert.deepEqual(model.transients.map((t) => Math.round(t.t * 50) / 50), hits);
  const back = resynthesize(model).channels[0]!;
  assert.ok(Math.abs(10 * Math.log10(power(back) / power(x))) < 1, `level ${10 * Math.log10(power(back) / power(x))}`);
  const at = (t: number) => 10 * Math.log10(power(back, Math.round((t - 0.005) * SR), Math.round((t + 0.03) * SR)) / power(x, Math.round((t - 0.005) * SR), Math.round((t + 0.03) * SR)));
  for (const t of hits) assert.ok(Math.abs(at(t)) < 3, `hit at ${t}: ${at(t).toFixed(1)} dB`);
  assert.ok(JSON.stringify(model).length < 100000, "the model of 3 s is under 100 kB of JSON");
});

// A stiff string: partial h at h f sqrt(1 + B h²), each falling faster than the one below it.
function string(pitch: number, dur: number, gain: number, B: number, bright: number): Float32Array {
  const f = pitchToHz(pitch);
  const x = new Float32Array(Math.round(dur * SR));
  for (let h = 1; h <= 10; h++) {
    const hz = h * f * Math.sqrt(1 + B * h * h);
    for (let i = 0; i < x.length; i++) {
      const t = i / SR;
      x[i] = x[i]! + gain * bright ** (h - 1) * 10 ** ((-12 * t) / 20) * Math.min(1, t / 0.004) * Math.min(1, (dur - t) / 0.02) * Math.sin(2 * Math.PI * hz * t);
    }
  }
  return x;
}

test("timbreOf: the harmonic levels within 1 dB, the decay within 2 dB/s, the string's stiffness, and a brighter spectrum when louder", () => {
  const x = silence(9);
  const notes: AnalyzedNote[] = [];
  [48, 52, 55, 60, 64, 67, 72, 76].forEach((pitch, i) => {
    const gain = 0.02 * 1.5 ** i;
    // The louder the note, the slower its harmonics fall off: 0.5 per harmonic at the softest, 0.71 at the loudest.
    add(x, string(pitch, 0.9, gain, 3e-4, 0.5 + 0.03 * i), 0.2 + i);
    notes.push({ t: 0.2 + i, dur: 0.9, pitch, vel: 0.5, levelDb: db(gain) });
  });
  const model = partials(pcmOf(x));
  const one = timbreOf([notes[0]!], model);
  for (let h = 0; h < 6; h++) assert.ok(Math.abs(one.harmonicsDb[h]! - 20 * Math.log10(0.5 ** h)) < 1, `harmonic ${h + 1}: ${one.harmonicsDb[h]}`);
  assert.ok(Math.abs(one.decayDbPerSecond - 12) < 2, `decay ${one.decayDbPerSecond}`);
  assert.ok(one.attack < 0.06);
  const all = timbreOf(notes, model);
  assert.equal(all.notes, 8);
  assert.ok(Math.abs(all.inharmonicity - 3e-4) < 1e-4, `B ${all.inharmonicity}`);
  assert.ok(all.perLevelDb && Math.abs(all.perLevelDb[0]! - 1) < 0.15 && all.perLevelDb[4]! > all.perLevelDb[2]! && all.perLevelDb[2]! > 1.1, JSON.stringify(all.perLevelDb));
  assert.ok(all.overTime.length >= 3 && all.overTime.every((m) => m.harmonicsDb.length >= 6));
});

test("groupByTimbre: plucked strings and a held reed, mixed in time and register, come apart into two parts", () => {
  const x = silence(13);
  const notes: AnalyzedNote[] = [];
  const kinds: number[] = [];
  for (let i = 0; i < 24; i++) {
    const reed = i % 2 === 1;
    const pitch = 50 + ((i * 5) % 24);
    const t = 0.2 + i * 0.5;
    if (reed) add(x, tone({ pitch, dur: 0.45, amps: [1, 0.05, 0.7, 0.05, 0.5, 0.05, 0.3], attack: 0.06, gain: 0.1 }), t);
    else add(x, string(pitch, 0.45, 0.1, 1e-4, 0.6), t);
    notes.push({ t, dur: 0.45, pitch, vel: 0.5, levelDb: -20 });
    kinds.push(reed ? 1 : 0);
  }
  const groups = groupByTimbre(notes, partials(pcmOf(x)));
  assert.equal(groups.length, 2);
  for (const g of groups) assert.equal(new Set(g.notes.map((i) => kinds[i])).size, 1, "a group holds one instrument");
  assert.equal(groups[0]!.notes.length + groups[1]!.notes.length, 24);
  const reed = groups.find((g) => kinds[g.notes[0]!] === 1)!;
  assert.ok(reed.timbre.harmonicsDb[1]! < -20 && reed.timbre.harmonicsDb[2]! > -6 && reed.timbre.decayDbPerSecond < 3);
  assert.equal(groupByTimbre(notes.filter((_, i) => kinds[i] === 0), partials(pcmOf(x))).length, 1);
});

test("hpss: a held tone goes to the harmonic part, hits to the percussive part, and the two add up to the input", () => {
  const held = silence(3), hits = silence(3);
  add(held, tone({ pitch: 57, dur: 2.6, gain: 0.15 }), 0.2);
  for (let i = 0; i < 10; i++) add(hits, noise(0.03, i + 1, { decayDb: 1500, gain: 0.5 }), 0.3 + i * 0.25);
  const x = silence(3);
  add(x, held, 0);
  add(x, hits, 0);
  const parts = hpss({ sampleRate: SR, channels: [x, x] });
  const h = parts.harmonic.channels[0]!, p = parts.percussive.channels[1]!;
  let worst = 0, errH = 0, errP = 0;
  for (let i = 0; i < x.length; i++) {
    worst = Math.max(worst, Math.abs(h[i]! + p[i]! - x[i]!));
    errH += (h[i]! - held[i]!) ** 2;
    errP += (p[i]! - hits[i]!) ** 2;
  }
  assert.ok(db(worst) < -90, `sum ${db(worst)}`);
  const snrH = 10 * Math.log10(power(held) / (errH / x.length)), snrP = 10 * Math.log10(power(hits) / (errP / x.length));
  console.log({ hpssHarmonicSnrDb: +snrH.toFixed(1), hpssPercussiveSnrDb: +snrP.toFixed(1), percussiveShare: +parts.percussiveShare.toFixed(3) });
  assert.ok(snrH > 15 && snrP > 8, `${snrH} ${snrP}`);
  assert.ok(Math.abs(parts.percussiveShare - power(hits) / power(x)) < 0.1);
});
