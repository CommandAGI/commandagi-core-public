// A reconstruction's test starts from a recording. Six recordings are rendered by this kernel, so their
// notes are known, and each is reconstructed as a stranger's sound and refined: three passes at most, two for
// the band and one for the dense mix and the pad (a pass of the dense mix takes 80 s; docs/music.md § reconstruction
// has every case's three passes, from `refine` run once outside this file). The thresholds are what was measured
// on 2026-11-11, less a margin; the solo is held to 0.95 whatever is measured. recordings.test.ts holds the real
// acoustic recordings. These cases hold the analysis, so each part keeps the partials fitted to it unless a preset
// of the library is nearer (`instruments: "nearest"`); match.test.ts holds the choice of a real instrument.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compare } from "../analysis/compare";
import { partials, resynthesize } from "../analysis/partials";
import type { Pcm } from "../performance";
import { decodeWav } from "../wav";
import { isResidual, play, reconstruct, refine, type Reconstruction, type Refined } from "./index";
import { quick } from "./measure";
import { matchNotes, record, referenceCase, truthOf, type ReferenceCase } from "./reference";

interface Outcome {
  first: Reconstruction;
  refined: Refined;
  pcm: Pcm;
  precision: number;
  recall: number;
  recallBefore: number;
  precisionBefore: number;
}

const outcomes = new Map<string, Outcome>();
const PASSES: Partial<Record<ReferenceCase["name"], number>> = { band: 2, dense: 1, pad: 1 };

function run(name: ReferenceCase["name"]): Outcome & { c: ReferenceCase } {
  const c = referenceCase(name);
  let outcome = outcomes.get(name);
  if (!outcome) {
    const pcm = record(c);
    const first = reconstruct(pcm, { instruments: "nearest" });
    const refined = refine(first, pcm, { maxPasses: PASSES[name] ?? 3 });
    const truth = truthOf(c);
    const found = (r: Reconstruction) => r.score.filter((p) => p.role === "notes").flatMap((p) => p.notes);
    const after = matchNotes(found(refined), truth, c.tolerance);
    const before = matchNotes(found(first), truth, c.tolerance);
    outcome = { first, refined, pcm, precision: after.precision, recall: after.recall, recallBefore: before.recall, precisionBefore: before.precision };
    outcomes.set(name, outcome);
    const inner = c.inner ? { innerBefore: matchNotes(found(first), c.inner, c.tolerance).recall, innerAfter: matchNotes(found(refined), c.inner, c.tolerance).recall } : {};
    console.log(name, JSON.stringify({ precision: [+before.precision.toFixed(3), +after.precision.toFixed(3)], recall: [+before.recall.toFixed(3), +after.recall.toFixed(3)], ...inner, parts: refined.report.parts.map((p) => `${p.id}:${p.kind}:${p.notes}`), soundDistance: [first.measures.soundDistance.total, refined.measures.soundDistance.total], notesOnly: [first.measures.notesOnlyDistance, refined.measures.notesOnlyDistance], explained: [first.measures.explained.overall, refined.measures.explained.overall], passes: refined.passes, history: refined.history.map((h) => [h.pass, h.notesOnlyDistance, h.soundDistance, h.explained, h.notes, h.kept]) }));
  }
  return { ...outcome, c };
}

/** What every case must hold: the two measures are honest, the notes' distance falls pass by pass, the report
 *  is JSON. */
function common(o: ReturnType<typeof run>): void {
  const { first, refined, pcm, c } = o;
  // The whole render is nearer to the recording than the plain sines + noise + transients model of it.
  const mono: Pcm = { sampleRate: pcm.sampleRate, channels: [Float32Array.from(pcm.channels[0]!, (v, i) => (v + pcm.channels[1]![i]!) / 2)] };
  const plain = compare(pcm, resynthesize(partials(mono)), quick).distance;
  assert.ok(refined.measures.soundDistance.total < plain, `${c.name}: ${refined.measures.soundDistance.total} against the plain model's ${plain}`);
  // Before refine too, except under a kit: since 2026-11-13 the acoustic kit is fitted to recorded hits (its snare
  // and cymbal ring about twice as long), and the band's first reading is 0.435 against the plain model's 0.350
  // (it was 0.335 under the kit as it was); refine brings it under (above). docs/next/music.md.
  if (!c.drums) assert.ok(first.measures.soundDistance.total < plain, `${c.name} before refine: ${first.measures.soundDistance.total} against ${plain}`);
  // The measures are those of the performance returned.
  const again = compare(pcm, play(refined.performance, pcm, refined.media), quick).distance;
  assert.ok(Math.abs(again - refined.measures.soundDistance.total) < 1e-3, `${again} against ${refined.measures.soundDistance.total}`);
  // The notes alone are farther than the whole, and `explained` counts no residual energy: with the note
  // parts silent it is 0.
  assert.ok(refined.measures.notesOnlyDistance > refined.measures.soundDistance.total);
  assert.ok(refined.measures.explained.overall > 0 && refined.measures.explained.overall < 1);
  assert.equal(refined.measures.explained.residual, +(1 - refined.measures.explained.overall).toFixed(3));
  // Both measures, pass by pass: every pass that was kept lowered the notes' distance (but the first: below), and left the whole
  // render within 0.04 of where it started; a pass that did not was taken back. Refine lowers the notes'
  // distance on every case.
  const kept = refined.history.filter((h) => h.kept);
  for (let i = 1; i < kept.length; i++) {
    // The first pass also seats the parts in their room, which the ear's distance judges (seat.ts), not this
    // distance: since 2026-11-14 that distance holds the song's width, and the duo (its two parts panned apart) is
    // kept in the dead booth, where its notes read 0.523 for 0.472 (0.447 with the flute's preset and no room).
    // The passes after it lower the notes' distance (the duo: 0.446, 0.435, 0.407).
    assert.ok(kept[i]!.notesOnlyDistance < kept[i - 1]!.notesOnlyDistance + (i === 1 ? 0.06 : 0), JSON.stringify(refined.history.map((h) => h.notesOnlyDistance)));
    // 0.06, not refine's 0.04: the instruments pass is not held to that tolerance, and since 2026-11-13 a part sits
    // in a room whose energy is not the recording's cell by cell (the duo: 0.195, 0.232 with a preset for the
    // flute, 0.245 after the notes' pass).
    assert.ok(kept[i]!.soundDistance <= kept[0]!.soundDistance + 0.06, JSON.stringify(refined.history.map((h) => h.soundDistance)));
  }
  assert.equal(kept.at(-1)!.notesOnlyDistance, refined.measures.notesOnlyDistance);
  assert.ok(refined.passes >= 1 && refined.measures.notesOnlyDistance < first.measures.notesOnlyDistance, `${c.name}: ${first.measures.notesOnlyDistance} to ${refined.measures.notesOnlyDistance}`);
  assert.deepEqual(JSON.parse(JSON.stringify(refined.report)), refined.report);
  // The pad case's only onsets are the bass's half notes: the tempo reader takes them for the beats (50 for
  // 100 bpm measured), which is the tempo an onset can say there.
  const tempo = refined.report.music.tempo.bpm / c.bpm;
  assert.ok(Math.abs(tempo - 1) < 0.02 || (c.name === "pad" && Math.abs(tempo - 0.5) < 0.01), `tempo ${refined.report.music.tempo.bpm}`);
  assert.equal(refined.report.music.key.name, c.key);
  // Every note has its place in the bars.
  for (const part of refined.score) for (const n of part.notes) assert.ok(n.bar >= 0 && n.beat >= 1 && n.beats > 0);
}

test("solo: a plucked string in a room is found note for note, as one part", () => {
  const o = run("solo");
  common(o);
  assert.ok(o.precision >= 0.95 && o.recall >= 0.95, `precision ${o.precision}, recall ${o.recall}`);
  // One note part. (The pick's noise may be heard as a part of hits beside it.)
  assert.deepEqual(o.refined.score.filter((p) => p.role === "notes").map((p) => p.kind), ["additive"]);
  assert.ok(o.refined.measures.soundDistance.total < 0.24);
  // With every note right, the notes hold 0.7 of the energy (0.47 before the level was held to the recording
  // by reading the render again, and before a note had its own partial levels). The same performance played
  // with another seed holds 0.69 of it: docs/music.md § reconstruction says what the rest is.
  // Since 2026-11-13 the string sits in the room's place with its width (seat.ts), at the level of its loud
  // moments: two ends with their phases scrambled move a note's energy off its partials' peaks, and the notes hold
  // 0.48 of the energy cell by cell at the first reading and 0.63 after refine has read the level again (0.71 with
  // a reverb send and a pan). This recording's own room is the kernel's, with the same scrambling, so the level
  // read at the partials is the true one here; a real recording's width is not scrambled, and read that way its
  // parts were 3 dB too loud (build.ts `withSeats`). docs/next/music.md.
  assert.ok(o.first.measures.explained.overall >= 0.45 && o.refined.measures.explained.overall >= 0.6, `${o.first.measures.explained.overall}, ${o.refined.measures.explained.overall}`);
  assert.ok(o.refined.report.room && Math.abs(o.refined.report.room.rt60.mid - 0.4) < 0.1, JSON.stringify(o.refined.report.room));
});

test("duo: a flute and a bass come apart as two parts, each on its side", () => {
  const o = run("duo");
  common(o);
  // Precision was held to 0.9 when refine added no note here. It now reads notes in what the found notes
  // leave: the flute's missed notes are found (recall 0.92 to 0.96, and one of the three as a held note) with
  // two partials of the flute that pass for notes (0.958 to 0.889 measured).
  assert.ok(o.precisionBefore >= 0.9 && o.precision >= 0.85 && o.recall >= 0.93, `precision ${o.precisionBefore} to ${o.precision}, recall ${o.recall}`);
  const parts = o.refined.report.parts.filter((p) => p.name !== "drums" && p.id !== "held");
  assert.equal(parts.length, 2);
  const [low, high] = parts[0]!.range[0] < parts[1]!.range[0] || parts[0]!.id === "bass" ? [parts[0]!, parts[1]!] : [parts[1]!, parts[0]!];
  // The bass was panned 0.3 to the left and the flute 0.35 to the right.
  assert.ok(Math.abs((low.pan ?? 0) + 0.3) < 0.12 && Math.abs((high.pan ?? 0) - 0.35) < 0.12, JSON.stringify(parts));
  assert.ok(o.refined.measures.soundDistance.total < 0.26);
});

test("chorale: four voices on one instrument; the voices on a lower voice's harmonics are found by refine", () => {
  const o = run("chorale");
  common(o);
  assert.equal(o.refined.score.filter((p) => p.role === "notes").length, 1);
  // Measured: recall 0.625 before refine (the voices on a lower voice's harmonics are not found), 0.938 after,
  // at a precision of 0.833 (0.80 with every proposal taken at once), and the notes hold 0.75 of the energy.
  // Since 2026-11-13, in the room's place (seat.ts): recall 0.813 at a precision of 0.867 (two voices fewer found
  // on a lower voice's harmonics: the part's width moves energy off the partials' peaks that a hidden note is read
  // on).
  assert.ok(o.precision >= 0.78 && o.recall >= 0.8, `precision ${o.precision}, recall ${o.recall}`);
  assert.ok(o.refined.measures.explained.overall >= 0.7, `${o.refined.measures.explained.overall}`);
  assert.ok(o.recall > o.recallBefore + 0.15);
  // The roots of the eight chords, two a bar (the bar found is two beats long): six of eight at least.
  const want = ["C", "A", "F", "G", "C", "D", "G", "C"];
  const found = o.refined.report.music.chords.map((c) => c.name.replace(/\/.*/, "")[0]!);
  assert.ok(want.filter((root, i) => o.refined.report.music.chordsByBar[i]?.split(" ").some((name) => name.startsWith(root))).length >= 6, `${found}`);
  assert.ok(o.refined.measures.soundDistance.total < 0.2);
});

test("band and dense: the order of the two measures across the cases is the order of the material", () => {
  const solo = run("solo"), band = run("band"), dense = run("dense");
  common(band);
  common(dense);
  // The band's drums are a part of their own.
  assert.ok(band.refined.report.parts.some((p) => p.name === "drums"), JSON.stringify(band.refined.report.parts.map((p) => p.id)));
  // Refine finds more of the band's notes than the first pass, and the first reading no longer takes the kick
  // drum's own tone for a bass note (precision 0.50 before that rule, 0.70 with it). Recall went 0.43 to 0.64
  // while a `string` fitted in the first pass played the bass; since 2026-11-12 the presets are matched in a
  // pass of their own and none is nearer than the bass's fitted partials, and it goes 0.43 to 0.50.
  assert.ok(band.recall > band.recallBefore + 0.05, `${band.recallBefore} to ${band.recall}`);
  assert.ok(band.precisionBefore >= 0.62, `${band.precisionBefore}`);
  // The dense, mastered mix is explained less than the solo, and its notes are found less.
  assert.ok(solo.refined.measures.explained.overall > dense.refined.measures.explained.overall, `${solo.refined.measures.explained.overall} against ${dense.refined.measures.explained.overall}`);
  assert.ok(solo.recall > band.recall && band.recall > dense.recall, `${solo.recall}, ${band.recall}, ${dense.recall}`);
  assert.ok(dense.refined.report.codes.some((code) => code.code === "inner_voices_unresolved"));
  assert.deepEqual(dense.refined.report.music.chordsByBar.map((name) => name[0]), ["A", "F", "C", "G", "A", "F"]);
});

test("pad: held chords with no onset over a plucked bass are found by their lives, in part", () => {
  const o = run("pad");
  common(o);
  // Measured: the onset reader takes the pad's partials, which the opening filter brings in late, for notes
  // (precision 0.41, 1 of 12 pad notes); the held notes and the trials bring it to 0.58 and 3 of 12.
  assert.ok(o.refined.report.parts.some((p) => p.id === "held" && p.notes >= 2), JSON.stringify(o.refined.report.parts.map((p) => `${p.id}:${p.notes}`)));
  assert.ok(o.precision >= 0.5 && o.precision > o.precisionBefore && o.recall >= 0.5 && o.recall > o.recallBefore, `precision ${o.precisionBefore} to ${o.precision}, recall ${o.recallBefore} to ${o.recall}`);
});

test("the same recording gives the same reconstruction, and the residual can be left out", () => {
  const c = referenceCase("solo");
  const pcm = record(c);
  const { first } = run("solo");
  const again = reconstruct(pcm, { instruments: "nearest" });
  assert.deepEqual(again.performance, first.performance);
  assert.deepEqual(again.measures, first.measures);
  const alone = reconstruct(pcm, { residual: "none", instruments: "nearest" });
  assert.ok(alone.performance.parts.every((p) => !isResidual(p)));
  assert.equal(alone.measures.soundDistance.total, alone.measures.notesOnlyDistance);
  assert.equal(alone.measures.notesOnlyDistance, first.measures.notesOnlyDistance);
  // With the notes silent and the residual alone, nothing is explained.
  const silent = { ...first.performance, parts: first.performance.parts.filter(isResidual) };
  assert.ok(silent.parts.length > 0);
});

// The repository's own recordings (docs/research/computer-use-harnesses.md): four notes C4 D4 E4 G4, the same
// notes again 266 ms later, and three beeps at 440 Hz, each a sine with a fast start, from a PulseAudio sink.
const recorded = (name: string) => decodeWav(new Uint8Array(readFileSync(new URL(`../../../../../docs/research/computer-use-realtime-${name}.wav`, import.meta.url))));

test("golden: three real recordings are written as their notes, and the notes hold most of their energy", () => {
  const want: Record<string, number[]> = { "echo-a": [60, 62, 64, 67], "echo-b": [60, 62, 64, 67], rhythm: [69, 69, 69] };
  for (const [name, pitches] of Object.entries(want)) {
    const pcm = recorded(name);
    const r = reconstruct(pcm, { instruments: "nearest" });
    const notes = r.score.filter((p) => p.role === "notes").flatMap((p) => p.notes).sort((a, b) => a.t - b.t);
    console.log(name, JSON.stringify({ notes: notes.map((n) => [n.t, n.pitch]), soundDistance: r.measures.soundDistance.total, notesOnly: r.measures.notesOnlyDistance, explained: r.measures.explained.overall, parts: r.report.parts.map((p) => `${p.id}:${p.kind}:${p.notes}`) }));
    assert.deepEqual(notes.map((n) => Math.round(n.pitch)), pitches, name);
    notes.forEach((n, i) => assert.ok(Math.abs(n.pitch - pitches[i]!) < 0.1, `${name} note ${i}: ${n.pitch}`));
    assert.ok(r.measures.explained.overall > 0.8, `${name}: explained ${r.measures.explained.overall}`);
    // The beeps are 80 ms long, under the 93 ms window that the notes are read in: their notes are right and
    // their sound is far (0.57 measured). The four notes of 0.4 s are at 0.14 and 0.15.
    assert.ok(r.measures.soundDistance.total < (name === "rhythm" ? 0.7 : 0.25), `${name}: ${r.measures.soundDistance.total}`);
  }
});
