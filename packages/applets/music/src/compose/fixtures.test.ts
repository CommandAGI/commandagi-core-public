// The three fixture scores: a short declaration becomes a long, coherent performance. Each expands to its bar
// count, its description shows the declared form, keys and motif development, and its performance is whole.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/fixtures.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, describeText } from "./describe";
import { expand } from "./expand";
import { blues } from "./fixtures/blues";
import { invention } from "./fixtures/invention";
import { quartet } from "./fixtures/quartet";
import { perform } from "./perform";
import { mod } from "./theory";
import { parallels } from "./voicing";

const noteCount = (score: typeof blues) => perform(score).parts.reduce((sum, p) => sum + (p.notes?.length ?? 0), 0);

test("the invention: 15 bars from one subject, answered in the dominant key, returned in the relative major", () => {
  const d = describe(invention);
  assert.equal(d.bars, 15);
  assert.equal(d.form, "exposition episode return close");
  assert.deepEqual(d.sections.map((s) => [s.name, s.bars, s.key]), [["exposition", "1-4", "D minor"], ["episode", "5-8", "D minor"], ["return", "9-12", "F major"], ["close", "13-15", "D minor"]]);
  assert.equal(d.sections[2]!.like, "exposition");
  assert.deepEqual(d.keys.map((k) => [k.bar, k.key]), [[1, "D minor"], [3, "A minor"], [5, "D minor"], [9, "F major"], [11, "C major"], [13, "D minor"]]);
  const subject = d.motifs.find((m) => m.motif === "subject")!;
  assert.equal(d.motifs.length, 1, "one subject is all the material");
  assert.equal(subject.uses.length, 11);
  // The lower voice enters a bar after the upper one, and the episode develops a fragment in sequence and inverted.
  assert.deepEqual(subject.uses.slice(0, 4).map((u) => [u.voice, u.bar]), [["upper", 1], ["upper", 3], ["lower", 2], ["lower", 4]]);
  assert.deepEqual(subject.uses[4]!.transform, ["fragment 1+4", "transpose +7", "sequence ×8 by -1"]);
  assert.deepEqual(subject.uses[5]!.transform, ["fragment 1+4", "invert", "sequence ×8 by +1"]);
  const x = expand(invention);
  const upper = x.notes.filter((n) => n.voice === "upper");
  const lower = x.notes.filter((n) => n.voice === "lower");
  // D E F D E A G E A D, then the same an octave lower one bar later, then the answer a fifth higher in A minor.
  assert.deepEqual(upper.slice(0, 10).map((n) => n.pitch), [62, 64, 65, 62, 64, 69, 67, 64, 57, 62]);
  assert.deepEqual(lower.slice(0, 10).map((n) => [n.pitch, n.start]), upper.slice(0, 10).map((n) => [n.pitch - 12, n.start + 4]));
  assert.deepEqual(upper.filter((n) => n.start >= 8).slice(0, 10).map((n) => n.pitch), [69, 71, 72, 69, 71, 76, 74, 71, 64, 69]);
  // The return is the same subject in F major.
  assert.deepEqual(upper.filter((n) => n.start >= 32).slice(0, 6).map((n) => n.pitch), [65, 67, 69, 65, 67, 72]);
  // Against each entry of the subject the other voice has a counterpoint written by the search: both voices sound
  // in every bar but the two where the subject enters alone, and the two never move in parallel fifths or octaves.
  for (const bar of [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14]) for (const voice of [upper, lower]) assert.ok(voice.some((n) => n.start < (bar + 1) * 4 && n.start + n.dur > bar * 4), `a voice is silent in bar ${bar + 1}`);
  assert.deepEqual(d.counterpoint.filter((f) => f.rule.startsWith("parallel")), []);
  assert.ok(d.counterpoint.length <= 10, `${d.counterpoint.length} findings`);
  assert.deepEqual(x.issues, []);
});

test("the blues: three choruses of twelve bars, the second developed, with walking bass, comping and drums", () => {
  const d = describe(blues);
  assert.equal(d.bars, 36);
  assert.equal(d.form, "head chorus out");
  assert.equal(d.sections[1]!.like, "head");
  assert.ok(d.sections[0]!.chords.startsWith("F7 Bb7 F7 Cm7 F7 Bb7 Bdim7"));
  const riff = d.motifs.find((m) => m.motif === "riff")!;
  assert.equal(riff.uses.length, 12);
  assert.deepEqual(riff.uses[4]!.transform, ["ornament neighbour", "displace 0.5"]);
  const x = expand(blues);
  // The bass walks: a note on every beat, the chord's root where a chord starts, and never out of its range.
  const bass = x.notes.filter((n) => n.voice === "bass");
  assert.equal(bass.length, 36 * 4);
  for (const chord of x.chords) {
    const note = bass.find((n) => Math.abs(n.start - chord.start) < 1e-6)!;
    assert.equal(mod(note.pitch, 12), mod([0, 2, 4, 5, 7, 9, 11][chord.chord.bass.step]! + chord.chord.bass.alter, 12), `bar ${x.barAt(chord.start).number}: the bass is not on the root of ${chord.chord.symbol}`);
  }
  assert.ok(bass.every((n) => n.pitch >= 28 && n.pitch <= 55));
  assert.ok(bass.slice(1).every((n, i) => Math.abs(n.pitch - bass[i]!.pitch) <= 12));
  // The choruses differ: the walking line is written again each time, and the second head is pushed by half a beat.
  const chorusOf = (voice: string, k: number) => x.notes.filter((n) => n.voice === voice && n.start >= k * 48 && n.start < (k + 1) * 48).map((n) => [n.start - k * 48, n.pitch]);
  assert.notDeepEqual(chorusOf("bass", 0), chorusOf("bass", 1));
  assert.deepEqual(chorusOf("saxophone", 0), chorusOf("saxophone", 2));
  assert.equal(chorusOf("saxophone", 1)[0]![0], chorusOf("saxophone", 0)[0]![0]! + 0.5);
  // The comping chords have no root, and the drums fill the last bar of each chorus.
  const comp = x.notes.filter((n) => n.voice === "piano" && n.start < 4);
  assert.ok(comp.length >= 4 && comp.every((n) => mod(n.pitch, 12) !== 5), "the first bar's F7 is voiced without F");
  assert.ok(x.notes.some((n) => n.drum?.voice === "tom1" && n.start >= 44 && n.start < 48));
  assert.ok(!x.notes.some((n) => n.drum?.voice === "tom1" && n.start < 44));
});

test("the quartet: A, B in the relative minor, A again developed; the lower lines are led without parallels", () => {
  const d = describe(quartet);
  assert.equal(d.bars, 24);
  assert.equal(d.form, "A B A'");
  assert.deepEqual(d.keys.map((k) => [k.bar, k.key]), [[1, "G major"], [9, "E minor"], [17, "G major"]]);
  assert.equal(d.voices.length, 4);
  // The lower lines are led under the melody: no parallel fifths or octaves among all four voices, nothing crossed.
  assert.deepEqual(d.counterpoint, []);
  const x = expand(quartet);
  const lower = ["cello", "viola", "violin2"].map((v) => x.notes.filter((n) => n.voice === v));
  const chordsOfA = x.chords.filter((c) => c.start < 24);
  assert.ok(lower.every((line) => line.filter((n) => n.start < 24).length === chordsOfA.length));
  for (let i = 1; i < chordsOfA.length; i++) assert.deepEqual(parallels(lower.map((line) => line[i - 1]!.pitch), lower.map((line) => line[i]!.pitch)), [], `parallels into chord ${i + 1}`);
  // A' has the melody of A with passing notes: more notes, the same first note of each bar.
  const melody = (from: number) => x.notes.filter((n) => n.voice === "violin1" && n.start >= from && n.start < from + 24);
  assert.ok(melody(48).length > melody(0).length);
  for (let bar = 0; bar < 8; bar++) assert.equal(melody(48).find((n) => n.start >= 48 + bar * 3)!.pitch, melody(0).find((n) => n.start >= bar * 3)!.pitch);
  // The declared ritardando makes A' longer than A.
  const p = perform(quartet);
  const first = p.parts[0]!.notes!;
  assert.ok(p.duration > (72 * 60) / 84);
  assert.ok(first.some((n) => n.articulation === "legato") && first.some((n) => n.pitchCurve));
  assert.deepEqual(p.room, quartet.room);
});

test("a short declaration becomes a long performance, and the description reads as text", () => {
  const size = (score: unknown) => JSON.stringify(score).length;
  for (const score of [invention, blues, quartet]) {
    const notes = noteCount(score);
    assert.ok(notes > 150, `${score.name}: ${notes} notes`);
    assert.ok(size(perform(score)) > 5 * size(score), `${score.name}: the performance is not much longer than the score`);
    const text = describeText(describe(score));
    assert.ok(text.includes(`Form: ${describe(score).form}`));
    assert.ok(text.includes("Tension by bar"));
  }
});
