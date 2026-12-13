// The voice-leading search on a set of progressions: no parallel fifths or octaves, every voice in its range and
// in order, every chord complete; a dominant seventh resolves as the textbooks write it; and the declared jazz
// voicings are what their names say.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/voicing.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseKey, mod, pcOf } from "./theory";
import { chordPcs, parseHarmony } from "./theory-chords";
import { parallels, realizeComp, realizeLines } from "./voicing";

const SATB = [[40, 60], [48, 67], [55, 74], [60, 81]] as const;
const chordsOf = (line: string, key: string) => parseHarmony(line, parseKey(key)).bars.flat().map((s) => s.chord);

const PROGRESSIONS: [string, string][] = [
  ["C", "I | IV | V7 | I"],
  ["C", "I | ii | V | I"],
  ["D minor", "i | iv6 | V7 | i"],
  ["A minor", "i | VI | iv | V | i"],
  ["Eb", "I | vi | ii65 | V7 | I"],
  ["G", "I | V6 | vi | iii | IV | I | ii65 | V7 | I"],
  ["F", "I | V7/V | V7 | vi | bII6 | V7 | I"],
  ["Bb", "I | IV | viio6 | I6 | ii6 | Cad64 | V7 | I"],
];

test("four voices: no parallel fifths or octaves, in range, in order, and every chord complete", () => {
  for (const [key, line] of PROGRESSIONS) {
    const chords = chordsOf(line, key);
    const voiced = realizeLines(chords, SATB, { key: parseKey(key) });
    assert.equal(voiced.length, chords.length);
    voiced.forEach((pitches, t) => {
      const where = `${key}: ${line} at chord ${t + 1} (${pitches.join(" ")})`;
      pitches.forEach((p, v) => assert.ok(p >= SATB[v]![0] && p <= SATB[v]![1], `voice ${v} out of range, ${where}`));
      for (let v = 1; v < 4; v++) assert.ok(pitches[v]! > pitches[v - 1]!, `voices cross, ${where}`);
      assert.equal(mod(pitches[0]!, 12), pcOf(chords[t]!.bass), `the bass is not the chord's bass, ${where}`);
      const present = new Set(pitches.map((p) => mod(p, 12)));
      const tones = chordPcs(chords[t]!);
      for (const pc of present) assert.ok(tones.includes(pc), `a note that is not in the chord, ${where}`);
      assert.ok(present.size >= Math.min(3, tones.length), `the chord is not complete, ${where}`);
      if (t > 0) assert.deepEqual(parallels(voiced[t - 1]!, pitches), [], `parallels into ${where}`);
    });
  }
});

test("a dominant seventh resolves: the seventh falls by step, and a leading tone in the top voice rises", () => {
  for (const key of ["C", "A", "Eb", "F#"]) {
    const k = parseKey(key);
    const chords = chordsOf("I | V7 | I", key);
    const voiced = realizeLines(chords, SATB, { key: k });
    const seventh = mod(pcOf(k.tonic) + 5, 12);
    const leading = mod(pcOf(k.tonic) - 1, 12);
    const v = voiced[1]!.findIndex((p) => mod(p, 12) === seventh);
    assert.ok(v > 0, "the seventh is in an upper voice");
    const fall = voiced[2]![v]! - voiced[1]![v]!;
    assert.ok(fall === -1 || fall === -2, `${key}: the seventh moves by ${fall}`);
    if (mod(voiced[1]![3]!, 12) === leading) assert.equal(voiced[2]![3]! - voiced[1]![3]!, 1);
  }
});

test("the search uses the declared costs: with no cost for parallels it writes them", () => {
  const chords = chordsOf("I | ii | iii | IV", "C");
  const strict = realizeLines(chords, SATB, { key: parseKey("C") });
  const loose = realizeLines(chords, SATB, { key: parseKey("C"), costs: { parallel: 0, hidden: 0, overlap: 0 } });
  const count = (v: number[][]) => v.slice(1).reduce((sum, p, i) => sum + parallels(v[i]!, p).length, 0);
  assert.equal(count(strict), 0);
  assert.ok(count(loose) > 0, "parallel root-position triads are the smoothest path when nothing forbids them");
});

test("jazz voicings: drop-2 is a close seventh chord with its second voice from the top an octave lower; rootless has the third and seventh and no root", () => {
  const chords = chordsOf("Dm7 | G7 | Cmaj7 | A7b9", "C");
  const drop2 = realizeComp(chords, [48, 79], { voicing: "drop2" });
  drop2.forEach((pitches, t) => {
    assert.equal(pitches.length, 4);
    const close = [...pitches.slice(1), pitches[0]! + 12].sort((a, b) => a - b);
    assert.ok(close[3]! - close[0]! < 12, `chord ${t + 1}: ${pitches.join(" ")} is not a drop-2 voicing`);
    assert.equal(close[2], pitches[0]! + 12, "the dropped voice is the second from the top");
    assert.equal(new Set(pitches.map((p) => mod(p, 12))).size, 4);
  });
  const rootless = realizeComp(chords, [48, 72], { voicing: "rootless" });
  rootless.forEach((pitches, t) => {
    const pcs = pitches.map((p) => mod(p, 12));
    const root = pcOf(chords[t]!.root);
    assert.ok(!pcs.includes(root), `chord ${t + 1} holds its root`);
    assert.ok(pcs.includes(pcOf(chords[t]!.tones[1]!)) && pcs.includes(pcOf(chords[t]!.tones[3]!)), `chord ${t + 1} lacks its third or seventh`);
    if (t > 0) assert.ok(Math.abs(pitches[pitches.length - 1]! - rootless[t - 1]![3]!) <= 4, "the top voice moves by a third at most");
  });
});
