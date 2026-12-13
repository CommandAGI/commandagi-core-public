// Each transformation of a motif against a result written by hand, and the two that undo themselves: a motif
// inverted twice or played backward twice is the motif. Also the note line and the dynamics line.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/motif.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { dynamicsAt, parseDynamics } from "./dynamics";
import { applyChain, applyTransform } from "./motif";
import { type MNote, lengthOf, parseNotes } from "./notes";
import { parseKey } from "./theory";

const head = parseNotes("1:8 2 3 5:4");
const degrees = (notes: readonly MNote[]) => notes.map((n) => (n.rest ? "r" : n.degree));
const durs = (notes: readonly MNote[]) => notes.map((n) => n.dur);

test("a note line: degrees with octaves and accidentals, pitch names, lengths that carry over, marks, slurs and ties", () => {
  const notes = parseNotes("1:8 2 b3':4. | r:8t #4,:16( 5-.-> Bb3:2~) Bb3-fermata");
  assert.deepEqual(notes, [
    { dur: 0.5, degree: 0 },
    { dur: 0.5, degree: 1 },
    { dur: 1.5, degree: 9, alter: -1 },
    { dur: 1 / 3, rest: true },
    { dur: 0.25, degree: -4, alter: 1, slur: "start" },
    { dur: 0.25, degree: 4, marks: ["staccato", "accent"] },
    { dur: 2, pitch: 58, slur: "end", tie: true },
    { dur: 2, pitch: 58, marks: ["fermata"] },
  ]);
  assert.throws(() => parseNotes("8:4"), /not a note/);
  assert.throws(() => parseNotes("1:5"), /not a note value/);
  assert.throws(() => parseNotes("1:4-loud"), /not a mark/);
});

test("transpose, invert, retrograde, augment, diminish", () => {
  assert.deepEqual(degrees(applyTransform(head, { op: "transpose", steps: 2 })), [2, 3, 4, 6]);
  assert.deepEqual(degrees(applyTransform(head, { op: "invert" })), [0, -1, -2, -4]);
  assert.deepEqual(degrees(applyTransform(head, { op: "invert", around: 3 })), [4, 3, 2, 0]);
  const back = applyTransform(head, { op: "retrograde" });
  assert.deepEqual(degrees(back), [4, 2, 1, 0]);
  assert.deepEqual(durs(back), [1, 0.5, 0.5, 0.5]);
  assert.deepEqual(durs(applyTransform(head, { op: "augment" })), [1, 1, 1, 2]);
  assert.deepEqual(durs(applyTransform(head, { op: "diminish" })), [0.25, 0.25, 0.25, 0.5]);
  assert.deepEqual(applyTransform(head, { op: "transpose", semitones: 3 }).map((n) => n.alter), [3, 3, 3, 3]);
});

test("inverting twice and playing backward twice give the motif back, marks, slurs and ties included", () => {
  const marked = parseNotes("1:8( b2 3)~ 3:4-. r:8 #5,:4.->");
  assert.deepEqual(applyChain(marked, [{ op: "invert" }, { op: "invert" }]), marked);
  assert.deepEqual(applyChain(marked, [{ op: "retrograde" }, { op: "retrograde" }]), marked);
});

test("displace starts the motif later and keeps its length; fragment takes a part; sequence repeats it stepwise", () => {
  const late = applyTransform(head, { op: "displace", beats: 0.5 });
  assert.deepEqual(degrees(late), ["r", 0, 1, 2, 4]);
  assert.deepEqual(durs(late), [0.5, 0.5, 0.5, 0.5, 0.5]);
  assert.equal(lengthOf(late), lengthOf(head));
  assert.deepEqual(degrees(applyTransform(head, { op: "fragment", from: 1, count: 2 })), [1, 2]);
  assert.deepEqual(degrees(applyTransform(head, { op: "sequence", times: 3, step: -1 })), [0, 1, 2, 4, -1, 0, 1, 3, -2, -1, 0, 2]);
});

test("ornaments: neighbour, passing, turn, trill and mordent, each within the note's own length", () => {
  const on = (figure: "neighbour" | "passing" | "turn" | "trill" | "mordent", line: string, at?: number) => {
    const out = applyTransform(parseNotes(line), { op: "ornament", figure, at });
    assert.equal(lengthOf(out), lengthOf(parseNotes(line)));
    return [degrees(out), durs(out)];
  };
  assert.deepEqual(on("neighbour", "1:8 2 3 5:4", 3), [[0, 1, 2, 4, 5, 4], [0.5, 0.5, 0.5, 0.5, 0.25, 0.25]]);
  assert.deepEqual(on("passing", "1:4 3 5"), [[0, 1, 2, 3, 4], [0.5, 0.5, 0.5, 0.5, 1]]);
  assert.deepEqual(on("passing", "5:4 1"), [[4, 3, 2, 1, 0], [0.5, 1 / 6, 1 / 6, 1 / 6, 1]]);
  assert.deepEqual(on("turn", "3:4"), [[3, 2, 1, 2], [0.25, 0.25, 0.25, 0.25]]);
  assert.deepEqual(on("trill", "3:4"), [[2, 3, 2, 3], [0.25, 0.25, 0.25, 0.25]]);
  assert.deepEqual(on("mordent", "3:4"), [[2, 1, 2], [0.25, 0.25, 0.5]]);
});

test("expand widens each interval from the first note", () => {
  assert.deepEqual(degrees(applyTransform(head, { op: "expand", factor: 2 })), [0, 2, 4, 8]);
});

test("fit moves a strong-beat note that is not in the chord to a chord note and keeps the line rising", () => {
  const key = parseKey("C");
  const ctx = { at: 0, keyAt: () => key, chordAt: () => [0, 4, 7], strongAt: (beat: number) => beat % 1 === 0, octave: 4 };
  // D F G A over C major: D and F and A are not chord notes.
  assert.deepEqual(degrees(applyTransform(parseNotes("2:4 4 5 6"), { op: "fit" }, ctx)), [0, 2, 4, 7]);
  // Notes off the beat are left alone: the passing D stays.
  assert.deepEqual(degrees(applyTransform(parseNotes("1:8 2 3 4 5:2"), { op: "fit" }, ctx)), [0, 1, 2, 3, 4]);
  assert.throws(() => applyTransform(head, { op: "fit" }), /needs the harmony/);
});

test("a motif of fixed pitches takes the chromatic transformations and refuses the ones that need a scale", () => {
  const fixed = parseNotes("C4:4 E4 G4");
  assert.deepEqual(applyTransform(fixed, { op: "invert" }).map((n) => n.pitch), [60, 56, 53]);
  assert.deepEqual(applyTransform(fixed, { op: "transpose", semitones: -2 }).map((n) => n.pitch), [58, 62, 65]);
  assert.throws(() => applyTransform(fixed, { op: "transpose", steps: 1 }), /scale degrees/);
});

test("a dynamics line: marks spread over the span, hairpins between them, a step where there is none", () => {
  const arch = parseDynamics("p < f > p");
  assert.equal(dynamicsAt(arch, 0), 0.38);
  assert.equal(dynamicsAt(arch, 0.5), 0.76);
  assert.ok(Math.abs(dynamicsAt(arch, 0.25) - 0.57) < 1e-9);
  assert.equal(dynamicsAt(arch, 1), 0.38);
  const step = parseDynamics("p f");
  assert.equal(dynamicsAt(step, 0.9), 0.38);
  assert.equal(dynamicsAt(step, 1), 0.76);
  assert.equal(dynamicsAt(parseDynamics("mf"), 0.3), 0.62);
  assert.ok(dynamicsAt(parseDynamics("p <"), 1) > 0.38);
  assert.throws(() => parseDynamics("p loud"), /not a dynamic mark/);
});
