// The form: repeats with endings, a section used again with changes, pickups, changes of meter and key, the bar
// arithmetic over them, and the voices that are written by a search or a pattern.
//
// Run:  cd packages/applets/music && node --import tsx --test src/compose/expand.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { describe } from "./describe";
import { expand } from "./expand";
import type { Score, Section, VoiceItem } from "./score";
import { mod } from "./theory";

const notes = (line: string): VoiceItem => ({ type: "notes", line });
function score(sections: Section[], over: Partial<Score> = {}): Score {
  return { key: "C", meter: "4/4", tempo: 120, players: [{ name: "piano", family: "keyboard" }, { name: "cello", family: "strings" }], sections, ...over };
}
const pitches = (s: Score, voice = "piano") => expand(s).notes.filter((n) => n.voice === voice).map((n) => n.pitch);

test("a repeat with first and second endings is played out, and each ending has its own harmony and notes", () => {
  const x = expand(
    score([
      {
        name: "A",
        bars: 2,
        repeat: 2,
        harmony: "I | IV",
        voices: [{ player: "piano", octave: 4, content: [notes("1:1 4:1")] }],
        endings: [
          { pass: 1, bars: 1, harmony: "V7", voices: [{ player: "piano", octave: 4, content: [notes("5:1")] }] },
          { pass: 2, bars: 2, harmony: "V7 | I", voices: [{ player: "piano", octave: 4, content: [notes("7,:1 1:1")] }] },
        ],
      },
    ]),
  );
  assert.equal(x.bars.length, 2 + 1 + 2 + 2);
  assert.deepEqual(x.chords.map((c) => c.chord.symbol), ["I", "IV", "V7", "I", "IV", "V7", "I"]);
  assert.deepEqual(x.notes.map((n) => n.pitch), [60, 65, 67, 60, 65, 59, 60]);
  assert.deepEqual(x.bars.map((b) => [b.number, b.pass, b.inSection]), [[1, 1, 1], [2, 1, 2], [3, 1, 3], [4, 2, 1], [5, 2, 2], [6, 2, 3], [7, 2, 4]]);
  assert.equal(describe(score([{ name: "A", bars: 2, repeat: 2, endings: [{ pass: 1, bars: 1 }, { pass: 2, bars: 2 }] }])).sections[0]!.bars, "1-7");
});

test("the form orders the sections; a section like another takes its fields, with a key, a voice or a transformation changed", () => {
  const A: Section = { name: "A", bars: 1, harmony: "I", voices: [{ player: "piano", octave: 4, content: [{ type: "use", motif: "m" }] }, { player: "cello", octave: 3, content: [notes("1:1")] }] };
  const base = { motifs: [{ name: "m", notes: "1:4 2 3 5" }] };
  assert.deepEqual(pitches(score([A, { name: "B", like: "A", key: "G" }], base)), [60, 62, 64, 67, 67, 69, 71, 74]);
  assert.deepEqual(pitches(score([A, { name: "B", like: "A", voices: [{ player: "piano", transform: [{ op: "invert" }] }] }], base)), [60, 62, 64, 67, 60, 59, 57, 53]);
  const replaced = expand(score([A, { name: "B", like: "A", voices: [{ player: "cello", octave: 3, content: [notes("1:4 1 1 1")] }] }], base));
  assert.deepEqual(replaced.notes.filter((n) => n.voice === "cello").map((n) => n.start), [0, 4, 5, 6, 7]);
  assert.equal(replaced.notes.filter((n) => n.voice === "piano").length, 8, "the voice that was not named is kept");
  const formed = describe(score([A, { name: "B", like: "A", key: "F" }], { ...base, form: "A B A A" }));
  assert.equal(formed.form, "A B A A");
  assert.equal(formed.bars, 4);
  assert.deepEqual(formed.keys.map((k) => [k.bar, k.key]), [[1, "C major"], [2, "F major"], [3, "C major"]]);
  assert.deepEqual(formed.motifs[0]!.uses.map((u) => u.bar), [1, 2, 3, 4]);
});

test("a pickup sounds before the first bar, and bars and beats are counted from the bar line", () => {
  const x = expand(score([{ name: "A", bars: 2, pickup: 1, meter: "3/4", voices: [{ player: "piano", octave: 4, content: [notes("5,:4 | 1:2. | 1:2.")] }] }]));
  assert.deepEqual(x.notes.map((n) => [n.start, n.pitch]), [[0, 55], [1, 60], [4, 60]]);
  assert.equal(x.length, 7);
  assert.equal(x.inBar(0), 2, "the pickup is the last beat of a bar");
  assert.equal(x.barAt(1).number, 1);
  assert.equal(x.barAt(0).pickup, true);
  assert.equal(describe(score([{ name: "A", bars: 2, pickup: 1, meter: "3/4" }])).bars, 2);
});

test("meters and tempos change by section, and a place is counted in its own meter", () => {
  const x = expand(
    score([
      { name: "A", bars: 2, voices: [{ player: "piano", content: [notes("1:1"), { ...notes("5:4"), at: "2.3" }] }] },
      { name: "B", bars: 2, meter: "6/8", tempo: 80, tempoChanges: [{ at: "2.2", to: 60, over: 1.5 }], voices: [{ player: "piano", content: [{ type: "rest", bars: 1 }, notes("1:4."), { ...notes("3:8"), at: "2.2+0.5" }] }] },
      { name: "C", bars: 1, meter: "2+2+3/8", voices: [{ player: "piano", content: [{ ...notes("1:8"), at: "1.3" }] }] },
    ]),
  );
  assert.deepEqual(x.bars.map((b) => [b.start, b.beats]), [[0, 4], [4, 4], [8, 3], [11, 3], [14, 3.5]]);
  assert.deepEqual(x.notes.map((n) => n.start), [0, 6, 11, 13.25, 16]);
  assert.deepEqual(x.tempo, [{ at: 0, qpm: 120 }, { at: 8, qpm: 120 }, { at: 12.5, qpm: 90, over: 1.5, shape: undefined }, { at: 14, qpm: 60 }]);
  assert.ok(x.onPulse(9.5) && !x.onPulse(9), "a 6/8 bar has its second pulse a dotted quarter in");
  assert.throws(() => expand(score([{ name: "A", bars: 1, voices: [{ player: "piano", content: [{ ...notes("1:4"), at: "3" }] }] }])), /past its 1 bars/);
});

test("scale degrees follow the key in force: a pivot in the harmony changes what the same motif sounds", () => {
  const s = score([{ name: "A", bars: 4, harmony: "I | vi=G:ii | V7 | I", voices: [{ player: "piano", octave: 4, content: [{ type: "use", motif: "m", times: 4 }] }] }], { motifs: [{ name: "m", notes: "1:2 7:2" }] });
  assert.deepEqual(pitches(s), [60, 71, 67, 78, 67, 78, 67, 78]);
  const d = describe(s);
  assert.deepEqual(d.keys, [{ bar: 1, key: "C major" }, { bar: 2, key: "G major", pivot: "vi = ii" }]);
});

test("ties join notes, slurs group them, and what does not fit is reported and not played", () => {
  const x = expand(score([{ name: "A", bars: 1, voices: [{ player: "piano", octave: 4, content: [notes("1:4~ 1:8( 2 3:4) 4:2")] }] }]));
  assert.deepEqual(x.notes.map((n) => [n.start, n.dur, n.pitch, n.slur]), [[0, 1.5, 60, 1], [1.5, 0.5, 62, 1], [2, 1, 64, 1], [3, 2, 65, undefined]]);
  const trilled = expand(score([{ name: "A", bars: 1, voices: [{ player: "piano", octave: 4, content: [notes("2:2-tr 1:2")] }] }]));
  assert.deepEqual(trilled.notes.map((n) => [n.pitch, n.dur]), [...[62, 64, 62, 64, 62, 64, 62, 64].map((p) => [p, 0.25]), [60, 2]], "a trill mark is played out in sixteenths");
  const long = expand(score([{ name: "A", bars: 1, voices: [{ player: "piano", content: [notes("1:1 2:1")] }] }]));
  assert.equal(long.notes.length, 1);
  assert.match(long.issues[0]!, /past the section's end/);
});

test("lines of the harmony come from one search, an accompaniment from its pattern, and a counterpoint is written against its voice", () => {
  const x = expand(
    score(
      [
        {
          name: "A",
          bars: 4,
          harmony: "I | IV | V7 | I",
          voices: [
            { player: "cello", role: "bass", content: [{ type: "harmonize", part: 1, of: 3 }] },
            { player: "viola", content: [{ type: "harmonize", part: 2, of: 3 }] },
            { player: "piano", role: "comp", content: [{ type: "accompany", pattern: "alberti", bars: 2 }, { type: "accompany", pattern: "block" }] },
            { player: "flute", content: [{ type: "counterpoint", against: "cello", species: 2 }] },
          ],
        },
      ],
      { players: [{ name: "piano", family: "keyboard", range: ["C3", "C5"] }, { name: "cello", family: "strings", range: ["C2", "G3"] }, { name: "viola", family: "strings", range: ["C3", "E4"] }, { name: "flute", family: "woodwind", range: ["C4", "C6"] }], seed: 3 },
    ),
  );
  const of = (voice: string) => x.notes.filter((n) => n.voice === voice);
  assert.deepEqual(of("cello").map((n) => mod(n.pitch, 12)), [0, 5, 7, 0], "the lowest line has the roots");
  assert.equal(of("viola").length, 4);
  assert.ok(of("viola").every((n, i) => n.pitch > of("cello")[i]!.pitch));
  // Alberti: low, high, middle, high, in eighths, over two bars; then block chords.
  const piano = of("piano");
  const firstBar = piano.filter((n) => n.start < 4);
  assert.equal(firstBar.length, 8);
  const [low, high, middle] = [firstBar[0]!.pitch, firstBar[1]!.pitch, firstBar[2]!.pitch];
  assert.ok(low < middle && middle < high);
  assert.deepEqual(firstBar.map((n) => n.pitch), [low, high, middle, high, low, high, middle, high]);
  assert.equal(piano.filter((n) => n.start >= 8).length, 6, "two block chords of three notes");
  // Second species: two notes against each note of the bass, and one at the end.
  assert.equal(of("flute").length, 7);
  assert.ok(of("flute").every((n) => n.pitch > 48));
});

test("what a score names must exist, and the error says what does", () => {
  const one = (section: Partial<Section>, over: Partial<Score> = {}) => () => expand(score([{ name: "A", bars: 1, ...section }], over));
  assert.throws(one({ voices: [{ player: "tuba" }] }), /no player has that name \(piano, cello\)/);
  assert.throws(one({ voices: [{ player: "piano", content: [{ type: "use", motif: "x" }] }] }), /no motif has that name/);
  assert.throws(one({}, { form: "A B" }), /no section has that name \(A\)/);
  assert.throws(one({ like: "A" }), /like each other in a circle/);
  assert.throws(one({ bars: 3, harmony: "I | V" }), /must fill the bars a whole number of times/);
  assert.throws(one({ voices: [{ player: "piano", content: [{ type: "accompany", pattern: "oompah" }] }], harmony: "I" }), /no accompaniment pattern is named "oompah"/);
  assert.throws(one({ voices: [{ player: "piano", content: [{ type: "drums" }] }] }), /give a kit, or a pattern of the song's style/);
  assert.throws(() => expand(score([{ name: "A" }])), /has no length/);
});
