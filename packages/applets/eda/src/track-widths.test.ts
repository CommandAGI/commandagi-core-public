// The Track tool's width list on a net whose class asks for a width: it starts at the class width (a narrower choice
// would be overruled by the class, so it is not offered).
//
// Run:  cd packages/applets/eda && node --import tsx --test src/track-widths.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { PCB_TOOLS, TRACK_WIDTHS, trackWidthsFor } from "./operations";

test("the width list starts at the net class's width", () => {
  assert.deepEqual(trackWidthsFor(undefined), [...TRACK_WIDTHS], "no class: every width");
  assert.deepEqual(trackWidthsFor(0.5), [0.5, 0.8, 1], "a width in the list: from it");
  assert.deepEqual(trackWidthsFor(0.35), [0.35, 0.4, 0.5, 0.8, 1], "a class width between two: it is offered itself, then the wider ones");
  assert.deepEqual(trackWidthsFor(2), [2], "wider than every choice: only the class width");
  assert.deepEqual((PCB_TOOLS.track.options.properties!.width as { enum: number[] }).enum, [...TRACK_WIDTHS], "the tool declares the same list");
});
