import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeWav } from "../wav";
import { analyze, loudness } from "./analyze";
import { beats } from "./beats";
import { compare } from "./compare";
import { onsets } from "./onsets";
import { notes } from "./pitch";
import { hzToPitch } from "../performance";
import { add, noise, song, SR, tone } from "./signals";

const BARS = [[36, 60, 64, 67], [33, 57, 60, 64], [41, 60, 65, 69], [43, 59, 62, 67]];

test("analyze: one screen says the tempo, the bar, the key, the chords per bar, the notes, the loudness and the balance of a built song", () => {
  const made = song({ bpm: 112, bars: [...BARS, ...BARS, ...BARS, ...BARS], melody: Array.from({ length: 64 }, (_, i) => (i % 2 ? 0 : [76, 79, 77, 74][(i >> 1) % 4]!)) });
  const left = Float32Array.from(made.x), right = Float32Array.from(made.x);
  // A wide hiss in the top bands only: the stereo image by band must say so.
  add(left, noise(made.duration, 31, { gain: 0.004 }), 0);
  add(right, noise(made.duration, 32, { gain: 0.004 }), 0);
  const a = analyze({ sampleRate: SR, channels: [left, right] });
  assert.ok(Math.abs(a.tempo.bpm - 112) < 1.2, `tempo ${a.tempo.bpm}`);
  assert.deepEqual([a.meter.beatsPerBar, a.meter.bars], [4, 16]);
  assert.equal(a.key.name, "C major");
  // The melody plays F and D over the G bars: the chord that sounds there is G7.
  assert.deepEqual(a.chords, Array.from({ length: 16 }, (_, i) => ["C", "Am", "F", "G7"][i % 4]));
  assert.ok(Math.abs(a.tuning.cents) < 3);
  assert.ok(Math.abs(a.swing.ratio - 1) < 0.1);
  assert.ok(a.notes && a.notes.count >= 60 && a.notes.groups.length >= 1, JSON.stringify(a.notes));
  assert.ok(a.loudness.lufs < -10 && a.loudness.lufs > -30 && a.loudness.truePeakDb < 0);
  assert.ok(a.balance["16k"]! < a.balance["250"]! - 15, JSON.stringify(a.balance));
  assert.ok(a.stereo && a.stereo["250"]!.corr > 0.99 && a.stereo["16k"]!.corr < 0.9 && a.stereo["16k"]!.sideDb > a.stereo["250"]!.sideDb + 30, JSON.stringify(a.stereo));
  assert.ok(a.percussiveShare > 0.02 && a.percussiveShare < 0.6);
  assert.equal(a.sections.length, 1);
  assert.equal(a.full, undefined);
  const text = JSON.stringify(a);
  assert.ok(text.length < 2600, `the summary is ${text.length} characters`);
  assert.deepEqual(JSON.parse(text), a);
  const full = analyze({ sampleRate: SR, channels: [left, right] }, { include: ["beats", "notes", "chords", "loudness"], noNotes: true });
  assert.equal(full.notes, undefined);
  assert.ok(full.full!.beats!.beats.length === 64 && full.full!.notes!.length >= 60 && full.full!.chords!.length >= 16 && full.full!.loudness!.momentary.length > 300);

  // Dense polyphony is where the classical method is weak, and this song is the hard case: each bar's chord
  // tones are harmonics of its bass note. The share of the true notes found (onset within 70 ms, pitch within
  // half a semitone) is measured by voice, and only what holds is required.
  const heard = full.full!.notes!;
  const share = (truth: [number, number][]) => truth.filter(([t, p]) => heard.some((n) => Math.abs(n.t - t) < 0.07 && Math.abs(n.pitch - p) < 0.5)).length / truth.length;
  const beat = 60 / 112;
  const bars = Array.from({ length: 16 }, (_, i) => ({ t: 0.5 + i * 4 * beat, chord: BARS[i % 4]! }));
  const found = {
    bass: share(bars.map((b) => [b.t, b.chord[0]!])),
    melody: share(Array.from({ length: 32 }, (_, i) => [0.5 + i * 2 * beat, [76, 79, 77, 74][i % 4]!])),
    inner: share(bars.flatMap((b) => b.chord.slice(1).map((p) => [b.t, p] as [number, number]))),
  };
  console.log({ notesFoundInADenseSong: found, notesReported: heard.length, notesPlayed: 96 + 64 });
  assert.ok(found.bass >= 0.9 && found.melody >= 0.6, JSON.stringify(found));
});

test("analyze and loudness: silence and a second of tone do not fail", () => {
  const quiet = analyze({ sampleRate: SR, channels: [new Float32Array(SR)] });
  assert.equal(quiet.tempo.bpm, 0);
  assert.equal(quiet.loudness.lufs, -70);
  assert.deepEqual(JSON.parse(JSON.stringify(quiet)), quiet);
  const short = analyze({ sampleRate: SR, channels: [tone({ pitch: 69, dur: 1, gain: 0.5 })] });
  assert.equal(short.notes!.count, 1);
  assert.equal(short.notes!.range[0], "A4");
  const l = loudness({ sampleRate: SR, channels: [tone({ hz: 997, dur: 5, amps: [1], gain: 0.1, attack: 0.001, release: 0.001 })] });
  // A 997 Hz sine of amplitude 0.1 in one channel is -23.0 LUFS: its mean square is -23.01 dB, and BS.1770's
  // -0.691 dB meets the K-weighting's +0.69 dB at that frequency.
  assert.ok(Math.abs(l.lufs - -23.0) < 0.1, `lufs ${l.lufs}`);
});

// Recordings of our own: the sound of two computer-use games, taken from a private PulseAudio sink for
// docs/research/computer-use-harnesses.md (2026). The figures expected here come from a second method that uses
// none of this code (docs/verification.md, 2026-11-11): a sound starts at the first sample over a tenth of the
// file's peak after 0.1 s under it, and its frequency is its count of rising zero crossings over the time
// between the first and the last of them.
const recorded = (name: string) => decodeWav(new Uint8Array(readFileSync(new URL(`../../../../../docs/research/computer-use-realtime-${name}.wav`, import.meta.url))));
const GOLDEN = {
  echoA: { starts: [3.0098, 3.5092, 4.0097, 4.5097], hz: [261.626, 293.665, 329.628, 391.996], bpm: 120 },
  echoBLate: 3.2757 - 3.0098,
  rhythm: { starts: [0, 1.3202, 4.3205], hz: 440 },
};

test("golden: four recorded notes have the onsets, pitches and tempo that a count of zero crossings gives", () => {
  const pcm = recorded("echo-a");
  assert.equal(pcm.sampleRate, 24000);
  const found = onsets(pcm).map((o) => o.t);
  assert.equal(found.length, 4, `${found}`);
  found.forEach((t, i) => assert.ok(Math.abs(t - GOLDEN.echoA.starts[i]!) < 0.03, `onset ${i} at ${t}`));
  const heard = notes(pcm, { voices: "one" });
  assert.equal(heard.length, 4, JSON.stringify(heard));
  heard.forEach((n, i) => assert.ok(Math.abs(n.pitch - hzToPitch(GOLDEN.echoA.hz[i]!)) < 0.05, `note ${i}: ${n.pitch}`));
  const grid = beats(pcm);
  assert.ok(Math.abs(grid.tempo.bpm / GOLDEN.echoA.bpm - 1) < 0.02, `tempo ${grid.tempo.bpm}`);
  const a = analyze(pcm);
  assert.equal(a.notes!.count, 4);
  assert.deepEqual(a.notes!.range, ["C4", "G4"]);
});

test("golden: the second recording of the notes is found 266 ms late, and is then the same sound", () => {
  const c = compare(recorded("echo-a"), recorded("echo-b"));
  assert.ok(Math.abs(c.aligned.offset - GOLDEN.echoBLate) < 0.005, `offset ${c.aligned.offset}`);
  assert.ok(c.distance < 0.05, `distance ${c.distance}`);
  assert.equal(c.table.filter((r) => r.kind === "pitch" || r.kind === "onset").length, 0);
});

test("golden: three recorded beeps are at 440 Hz within 5 cents, at their times", () => {
  const pcm = recorded("rhythm");
  const heard = notes(pcm, { voices: "one" });
  assert.equal(heard.length, 3, JSON.stringify(heard));
  heard.forEach((n, i) => {
    assert.ok(Math.abs(n.pitch - 69) < 0.05, `beep ${i}: ${n.pitch}`);
    assert.ok(Math.abs(n.t - GOLDEN.rhythm.starts[i]!) < 0.03, `beep ${i} at ${n.t}`);
  });
});
