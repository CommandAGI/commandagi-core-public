/**
 * A tile's surface under its water mask (./terrainLayer `surfaceAt`, `waterIsInland`): the sea stands at its level over
 * its floor; a river 540 m up lies on its own ground and is not cut down to the sea's level.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { INLAND_OVER_M, surfaceAt, waterIsInland, type TileHeights } from "./terrainLayer";

const heights = (at: (u: number, v: number) => number, px = 16): TileHeights => {
  const data = new Float32Array(px * px);
  for (let j = 0; j < px; j++) for (let i = 0; i < px; i++) data[j * px + i] = at((i + 0.5) / px, (j + 0.5) / px);
  return { px, data, edge: false, source: "a test" };
};
// The west half of the tile is water.
const mask = { n: 8, mask: Uint8Array.from({ length: 64 }, (_, k) => (k % 8 < 4 ? 1 : 0)) };

test("the sea stands at its level over its floor, and the land beside it is the ground", () => {
  const h = heights((u) => (u < 0.5 ? -40 : 12));
  assert.equal(waterIsInland(h, mask, 0.97), false);
  const wet = { mask, levelM: 0.97, inland: false };
  assert.equal(surfaceAt(h, 0.2, 0.5, wet), 0.97);
  assert.equal(surfaceAt(h, 0.8, 0.5, wet), 12);
});

test("a river far over the sea's level lies on its own ground: no slot down to the sea", () => {
  // The Daiya at Nikko: its bed falls from 545 m to 535 m across the tile.
  const h = heights((u, v) => (u < 0.5 ? 545 - 10 * v : 560));
  assert.equal(waterIsInland(h, mask, 0), true);
  const wet = { mask, levelM: 0, inland: true };
  const river = surfaceAt(h, 0.2, 0.5, wet);
  assert.ok(river > 535 && river < 545, `the river's surface is its ground: ${river}`);
  assert.equal(surfaceAt(h, 0.8, 0.5, wet), 560);
  // A bay a survey flattened a little over the datum's zero is still the sea's.
  assert.equal(waterIsInland(heights(() => INLAND_OVER_M - 1), mask, 0), false);
  // No water in the tile: nothing inland.
  assert.equal(waterIsInland(h, { n: 8, mask: new Uint8Array(64) }, 0), false);
});
