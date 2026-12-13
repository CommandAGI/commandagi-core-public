// A take played in (a typed key or a MIDI keyboard) lands on the note tool's grid, as a drawn note does
// (docs/creative-apps.md § music). Run: cd packages/applets/music && node --import tsx --test src/ui/shared.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { takeSpan } from "./shared";

test("a take starts on the grid beat nearest the key-down and is at least one grid step long", () => {
  // A 0.37-beat tap on a 1/2-beat grid: a pressed key is never a note shorter than the grid.
  assert.deepEqual(takeSpan(1.37, 1.74, 0.5, 32), { start: 1.5, length: 0.5 });
  // A held note keeps its length, rounded to the grid.
  assert.deepEqual(takeSpan(2, 4.3, 0.5, 32), { start: 2, length: 2.5 });
  // An off-grid key-down still lands on the grid.
  assert.deepEqual(takeSpan(0.2, 0.9, 0.25, 32), { start: 0.25, length: 0.75 });
});

test("a key still held when the song ends wraps to its start, so the take has a length", () => {
  // Down at beat 31.5, up at 0.5 of the next pass: 1 beat, not a negative length.
  assert.deepEqual(takeSpan(31.5, 0.5, 0.5, 32), { start: 31.5, length: 1 });
});
