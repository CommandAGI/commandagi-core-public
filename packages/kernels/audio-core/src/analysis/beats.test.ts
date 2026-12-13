import { test } from "node:test";
import assert from "node:assert/strict";
import { beats, swing } from "./beats";
import { onsets } from "./onsets";
import { add, matchTimes, noise, pcmOf, silence, tone } from "./signals";

const CHORDS = [[48, 64, 67, 72], [53, 65, 69, 72], [55, 62, 67, 71], [45, 64, 69, 72]];

/** A band in code: a low drum on the first beat of each bar, a quieter one on the others, a short noise on
 *  every half beat (placed at `offbeat` of the beat), and a chord held for each bar. */
function band(bpm: number, beatsPerBar: number, bars: number, offbeat = 0.5, lead = 0.4) {
  const beat = 60 / bpm;
  const x = silence(lead + bars * beatsPerBar * beat + 1);
  const beatTimes: number[] = [], downbeats: number[] = [], offbeats: number[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const start = lead + bar * beatsPerBar * beat;
    downbeats.push(start);
    for (const p of CHORDS[bar % CHORDS.length]!) add(x, tone({ pitch: p, dur: beatsPerBar * beat - 0.02, gain: 0.05 }), start);
    for (let b = 0; b < beatsPerBar; b++) {
      const t = start + b * beat;
      beatTimes.push(t);
      add(x, tone({ pitch: b === 0 ? 33 : 40, dur: 0.15, decayDb: 200, attack: 0.002, amps: [1, 0.3], gain: b === 0 ? 0.5 : 0.25 }), t);
      add(x, noise(0.04, bar * 16 + b, { decayDb: 900, gain: 0.08 }), t);
      offbeats.push(t + offbeat * beat);
      add(x, noise(0.04, 999 + bar * 16 + b, { decayDb: 900, gain: 0.08 }), t + offbeat * beat);
    }
  }
  return { x, beatTimes, downbeats, offbeats };
}

test("tempo within 1% and beats within 20 ms on click tracks of 72 to 168 bpm", () => {
  for (const bpm of [72, 97, 120, 133.3, 168]) {
    const x = silence(31);
    const truth: number[] = [];
    for (let t = 0.37, i = 0; t < 30; t += 60 / bpm, i++) {
      truth.push(t);
      add(x, noise(0.05, i + 1, { decayDb: 800 }), t);
    }
    const got = beats(pcmOf(x));
    assert.ok(Math.abs(got.tempo.bpm / bpm - 1) < 0.01, `${bpm}: ${got.tempo.bpm}`);
    const m = matchTimes(got.beats, truth, 0.02);
    assert.ok(m.f > 0.97, `${bpm}: beats F ${m.f.toFixed(3)}, error ${(m.meanError * 1000).toFixed(1)} ms`);
    assert.equal(got.tempo.curve, undefined);
  }
});

test("a bar of four and a bar of three are counted, with their downbeats", () => {
  for (const [bpm, perBar] of [[120, 4], [140, 3], [96, 4]] as const) {
    const made = band(bpm, perBar, 16);
    const got = beats(pcmOf(made.x));
    assert.ok(Math.abs(got.tempo.bpm / bpm - 1) < 0.01, `${bpm}: ${got.tempo.bpm}`);
    assert.equal(got.meter.beatsPerBar, perBar);
    assert.ok(matchTimes(got.beats, made.beatTimes, 0.02).f > 0.97);
    const down = matchTimes(got.downbeats, made.downbeats, 0.02);
    assert.ok(down.f > 0.93, `${bpm} in ${perBar}: downbeats F ${down.f.toFixed(3)}`);
  }
});

test("swing: the off-beat's place in the beat is recovered within 0.02 of a beat, straight and swung", () => {
  for (const offbeat of [0.5, 0.58, 0.667]) {
    const made = band(110, 4, 12, offbeat);
    const pcm = pcmOf(made.x);
    const s = swing(onsets(pcm), beats(pcm).beats);
    assert.ok(Math.abs(s.offbeat - offbeat) < 0.02, `${offbeat}: ${s.offbeat}`);
    assert.ok(Math.abs(s.ratio - offbeat / (1 - offbeat)) < 0.15, `${offbeat}: ratio ${s.ratio}`);
    assert.ok(Math.abs(s.halves[0]!.meanMs) < 10 && s.halves[0]!.count >= 40);
  }
});

test("a tempo that rises from 100 to 132 bpm gives a curve, and the beats follow within 35 ms", () => {
  const x = silence(42);
  const truth: number[] = [];
  let t = 0.4;
  for (let i = 0; t < 40; i++) {
    truth.push(t);
    add(x, noise(0.05, i + 1, { decayDb: 800 }), t);
    t += 60 / (100 + (32 * t) / 40);
  }
  const got = beats(pcmOf(x));
  assert.ok(got.tempo.curve, "a curve is given");
  const first = got.tempo.curve![0]!, last = got.tempo.curve!.at(-1)!;
  assert.ok(Math.abs(first[1] - (100 + (32 * first[0]) / 40)) < 4, `starts ${first}`);
  assert.ok(Math.abs(last[1] - (100 + (32 * last[0]) / 40)) < 4, `ends ${last}`);
  const m = matchTimes(got.beats, truth, 0.035);
  assert.ok(m.f > 0.95, `beats F ${m.f.toFixed(3)}`);
});
