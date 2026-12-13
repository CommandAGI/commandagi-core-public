// The ear's distance (ear.ts) against what the owner heard on 2026-11-13, and the edge check it reads.
//
// The figures are of four songs' rebuilds (the notes alone) against their voice-removed references, 30 s each:
// `compare`'s distance, the traits' distance, the clicks a second and the side-to-middle ratio, read by this kernel
// on 2026-11-13 on the files of the owner's folders 7, 9, 10, 11 and 12. The songs are the owner's and are not in
// the repository. The owner heard: folder 11 as much nearer than folder 10 on each of the four songs; folder 9 as
// worse than folder 7; and, of folder 12 against folder 11's files "with the rule", folder 12 as better on songs
// 1, 2 and 4 and folder 11 as better on song 3 (all eight "pretty bad").
//
// Run:  cd packages/kernels/audio-core && node --import tsx --test src/reconstruct/ear.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { edgesOf } from "../analysis/edges";
import type { Pcm } from "../performance";
import { earOf } from "./ear";

type Reading = [sound: number, traits: number, clicks: number, width: number];
/** Per folder: the four readings; `target`: the reference's clicks and width. "11r" is folder 11's file "with the
 *  rule" (for song 3 another render than folder 11's own file, which is "11"). */
const HEARD: { song: number; target: [clicks: number, width: number]; folders: Record<string, Reading> }[] = [
  { song: 1, target: [0.13, 0.438], folders: { 7: [0.647, 0.519, 0.69, 0.515], 9: [0.737, 0.515, 0.09, 0.345], 10: [0.614, 0.325, 1.98, 0.225], 11: [0.696, 0.197, 0.03, 0.169], "11r": [0.696, 0.197, 0.03, 0.169], 12: [0.652, 0.193, 0.09, 0.4] } },
  { song: 2, target: [0, 0.211], folders: { 7: [0.709, 1.139, 0.06, 0.26], 9: [0.765, 1.946, 0.38, 0.295], 10: [0.609, 1.144, 0.19, 0.271], 11: [0.6, 0.933, 0.07, 0.243], "11r": [0.6, 0.933, 0.07, 0.243], 12: [0.686, 0.574, 0, 0.216] } },
  { song: 3, target: [0.1, 0.529], folders: { 7: [0.845, 0.605, 2.42, 0.524], 9: [0.74, 0.384, 0.06, 0.337], 10: [0.644, 0.237, 3.77, 0.361], 11: [0.759, 0.289, 0.32, 0.15], "11r": [0.704, 0.177, 1.6, 0.182], 12: [0.703, 0.376, 0.25, 0.442] } },
  { song: 4, target: [0, 0.409], folders: { 7: [0.522, 0.467, 0.06, 0.492], 9: [0.582, 0.56, 0, 0.363], 10: [0.479, 0.402, 4.35, 0.257], 11: [0.539, 0.224, 0, 0.095], "11r": [0.539, 0.224, 0, 0.095], 12: [0.502, 0.279, 0.03, 0.207] } },
];
const ear = (row: (typeof HEARD)[number], folder: number | string) => {
  const [sound, traits, clicks, width] = row.folders[folder]!;
  return earOf(sound, traits, { attempt: clicks, target: row.target[0] }, { attempt: width, target: row.target[1] }).distance;
};
/** The least margin a verdict is held by. */
const MARGIN = 0.03;

test("the ear's distance names folder 11 nearer than folder 10 on each of the four songs", () => {
  for (const row of HEARD) assert.ok(ear(row, 11) < ear(row, 10) - MARGIN, `song ${row.song}: ${ear(row, 11)} against ${ear(row, 10)}`);
  // The comparison's distance alone says the other on three of the four: it is not what a listener hears.
  assert.equal(HEARD.filter((row) => row.folders[11]![0] > row.folders[10]![0]).length, 3);
});

test("the ear's distance names folder 9 worse than folder 7 over the four songs", () => {
  const sum = (folder: number) => HEARD.reduce((s, row) => s + ear(row, folder), 0);
  assert.ok(sum(9) > sum(7) + 0.3, `${sum(9)} against ${sum(7)}`);
  // Not on every song: on song 3 every reading but the width has folder 9 nearer. docs/next/music.md says so.
  assert.deepEqual(HEARD.filter((row) => ear(row, 9) > ear(row, 7) + MARGIN).map((row) => row.song), [1, 2, 4]);
});

test("the ear's distance names folder 12 nearer than folder 11 on songs 1, 2 and 4, and folder 11 on song 3", () => {
  for (const row of HEARD) {
    const [better, worse] = row.song === 3 ? ["11r", 12] : [12, "11r"];
    assert.ok(ear(row, better!) < ear(row, worse!) - MARGIN, `song ${row.song}: ${ear(row, better!)} against ${ear(row, worse!)}`);
  }
  // Without the width, song 4's verdict is not held: folder 12's traits are farther there, and it is broader.
  const narrow = (row: (typeof HEARD)[number], folder: number | string) => earOf(row.folders[folder]![0], row.folders[folder]![1], { attempt: row.folders[folder]![2], target: row.target[0] }).distance;
  assert.ok(narrow(HEARD[3]!, 12) > narrow(HEARD[3]!, "11r"));
});

test("a click is counted, and a drum's hit and a held tone are not", () => {
  const sr = 44100, n = sr * 2;
  const tone = Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / sr));
  const pcm = (x: Float32Array): Pcm => ({ sampleRate: sr, channels: [x] });
  assert.equal(edgesOf(pcm(tone)).clicks, 0);
  // The tone cut to silence for 20 ms, four times: eight edges at full level.
  const cut = Float32Array.from(tone);
  for (const at of [0.3, 0.7, 1.1, 1.5]) cut.fill(0, Math.round(at * sr), Math.round((at + 0.02) * sr));
  assert.ok(edgesOf(pcm(cut)).clicks >= 3, String(edgesOf(pcm(cut)).clicks));
  // A burst of noise that starts at once and dies in 50 ms (a hit) is loud all around its start.
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const hits = Float32Array.from(tone);
  for (const at of [0.3, 0.7, 1.1, 1.5]) for (let i = 0; i < 0.1 * sr; i++) hits[Math.round(at * sr) + i] = hits[Math.round(at * sr) + i]! + 0.5 * noise() * Math.exp(-i / (0.012 * sr));
  assert.ok(edgesOf(pcm(hits)).clicks < 1, String(edgesOf(pcm(hits)).clicks));
  // A tone that is cut and begun again changes more from frame to frame than the same tone held.
  assert.ok(edgesOf(pcm(cut)).flux > edgesOf(pcm(tone)).flux);
});
