// Real acoustic recordings (fixtures/recordings, whose README gives each file's source, licence and edit),
// reconstructed and refined for one pass. The bounds are what was measured on 2026-11-11, less a margin:
// docs/music.md § reconstruction has the table. They are the system's figures on real sound, good and bad: the
// flute's bound on false notes is as loose as it is because that is what is measured. Each part keeps the
// partials fitted to it unless a preset is nearer (`instruments: "nearest"`): the cases hold the analysis.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Pcm } from "../performance";
import { decodeWav } from "../wav";
import { reconstruct, refine } from "./index";

const recording = (name: string): Pcm => decodeWav(new Uint8Array(readFileSync(new URL(`../../fixtures/recordings/${name}.wav`, import.meta.url))));

interface Truth {
  t: number;
  pitch: number;
  /** Seconds after `t` within which the found note may start (a flute speaks late). */
  late: number;
}

/** Where the notes of a one-line file start, by a rule that uses none of the kernel: the first sample over a
 *  tenth of the file's peak, then on to 0.12 s under a thirtieth of it. */
function starts(pcm: Pcm): number[] {
  const x = pcm.channels[0]!, sr = pcm.sampleRate;
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const out: number[] = [];
  let i = 0;
  while (i < x.length) {
    while (i < x.length && Math.abs(x[i]!) < 0.1 * peak) i++;
    if (i >= x.length) break;
    out.push(i / sr);
    let last = i;
    for (let j = i; j < x.length; j++) {
      if (Math.abs(x[j]!) > 0.03 * peak) last = j;
      else if (j - last > 0.12 * sr) break;
    }
    i = last + Math.round(0.12 * sr);
  }
  return out;
}

interface Case {
  name: string;
  /** A one-line file's pitches in order (its starts come from `starts`), or the notes of a file put together. */
  line?: number[];
  notes?: Truth[];
  /** The fewest true notes found, and the most notes reported. */
  found: number;
  reported: number;
  explained: number;
  soundDistance: number;
}

const at = (pitches: number[], first: number, every: number, late = 0.1): Truth[] => pitches.map((pitch, i) => ({ t: first + i * every, pitch, late }));

const CASES: Case[] = [
  { name: "iowa-cello-arco-c4-eb4", line: [60, 61, 62, 63], found: 4, reported: 6, explained: 0.7, soundDistance: 0.27 },
  { name: "iowa-trumpet-c4-d4", line: [60, 61, 62], found: 3, reported: 4, explained: 0.78, soundDistance: 0.27 },
  { name: "iowa-marimba-c4-g4", line: [60, 61, 62, 63, 64, 65, 66, 67], found: 8, reported: 10, explained: 0.84, soundDistance: 0.24 },
  // The flute's harmonics speak after its fundamental and move with the breath: they are read as notes of
  // their own (48 notes for 3).
  { name: "iowa-flute-b3-db4", line: [59, 60, 61], found: 3, reported: 60, explained: 0.55, soundDistance: 0.33 },
  // The chord's C4, E4 and G4 lie on the harmonics of its C3 and G3: they are not found. Since 2026-11-13 the
  // felt piano that plays it sits in a room of 0.6 s, close (seat.ts: the ear's distance of the notes 0.71 to
  // 0.57; the recording is of an anechoic chamber, and the room is the piano's own ring that the preset lacks):
  // the notes hold less of the energy cell by cell (0.82 to 0.68).
  { name: "iowa-piano-arpeggio-chord", notes: [...at([60, 64, 67, 72], 0.12, 0.5), ...[48, 55, 60, 64, 67].map((pitch) => ({ t: 3.42, pitch, late: 0.1 }))], found: 6, reported: 13, explained: 0.65, soundDistance: 0.17 },
  { name: "iowa-trio-assembled", notes: [...at([48, 55, 48, 55], 0.12, 2), ...at([60, 64, 67, 64, 65, 69, 67, 62], 0.12, 1), ...at([67, 69, 67, 64], 0.12, 2, 0.35)], found: 10, reported: 20, explained: 0.76, soundDistance: 0.24 },
  // Two performances with no notes written: the measures alone.
  { name: "ishizaka-goldberg-aria", found: 0, reported: 45, explained: 0.5, soundDistance: 0.35 },
  { name: "marine-band-ravel-septet", found: 0, reported: 40, explained: 0.25, soundDistance: 0.26 },
];

for (const c of CASES) {
  test(`${c.name}: a real recording as its notes`, () => {
    const pcm = recording(c.name);
    const first = reconstruct(pcm, { instruments: "nearest" });
    const refined = refine(first, pcm, { maxPasses: 1 });
    const truth: Truth[] = c.notes ?? (c.line ? starts(pcm).map((t, i) => ({ t, pitch: c.line![i] ?? -1, late: 0.15 })) : []);
    if (c.line) assert.equal(truth.length, c.line.length, `${c.name}: the level rule finds ${truth.length} starts`);
    const found = refined.score.filter((p) => p.role === "notes").flatMap((p) => p.notes);
    const used = new Set<number>();
    let hits = 0;
    for (const want of truth) {
      const i = found.findIndex((n, k) => !used.has(k) && Math.abs(n.pitch - want.pitch) <= 0.5 && n.t >= want.t - 0.12 && n.t <= want.t + want.late);
      if (i < 0) continue;
      used.add(i);
      hits++;
    }
    console.log(c.name, JSON.stringify({ seconds: +(pcm.channels[0]!.length / pcm.sampleRate).toFixed(1), true: truth.length, found: hits, reported: found.length, soundDistance: [first.measures.soundDistance.total, refined.measures.soundDistance.total], notesOnly: [first.measures.notesOnlyDistance, refined.measures.notesOnlyDistance], explained: [first.measures.explained.overall, refined.measures.explained.overall], parts: refined.report.parts.map((p) => `${p.id}:${p.notes}`), passes: refined.passes }));
    assert.ok(hits >= c.found, `${c.name}: ${hits} of ${truth.length} true notes found`);
    assert.ok(found.length <= c.reported, `${c.name}: ${found.length} notes reported`);
    assert.ok(refined.measures.explained.overall >= c.explained, `${c.name}: explained ${refined.measures.explained.overall}`);
    assert.ok(refined.measures.soundDistance.total <= c.soundDistance, `${c.name}: soundDistance ${refined.measures.soundDistance.total}`);
    // A kept pass lowered the notes' distance, and the report is JSON.
    assert.ok(refined.measures.notesOnlyDistance <= first.measures.notesOnlyDistance);
    assert.deepEqual(JSON.parse(JSON.stringify(refined.report)), refined.report);
  });
}
