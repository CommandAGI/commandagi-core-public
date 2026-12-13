// The photo a tile wears: about a pixel per screen pixel, never finer than its source's own pixels, cut exactly to the
// tile's extent from an ancestor's photo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { EOX_SOURCE, IMAGERY_PX, LANDSD_IMAGERY_SOURCE, NAIP_PC_SOURCE, imagerySourceForTile } from "./ground-sources.js";
import { ancestorAt, photoTileFor, photoUv, tileScreenPx } from "./ground-photos.js";
import { tileForGeodetic } from "./terrain.js";

const at = (latDeg: number, lonDeg: number, z: number) => tileForGeodetic({ latDeg, lonDeg, heightM: 0 }, z);
const GOLDEN_GATE = at(37.82, -122.49, 17);
const VICTORIA_HARBOUR = at(22.285, 114.16, 17);
const SHENZHEN = at(22.545, 114.06, 17);

test("a photo has at least one pixel per screen pixel, and is no finer than that needs", () => {
  for (const px of [4, 37, 115, 230, 300, 511, 512, 2000]) {
    const p = photoTileFor(GOLDEN_GATE, px);
    const photoPxOnScreen = IMAGERY_PX / 2 ** (GOLDEN_GATE.z - p.z);
    assert.ok(photoPxOnScreen >= Math.min(px, IMAGERY_PX), `${px} px on screen: the photo gives ${photoPxOnScreen}`);
    if (p.z < GOLDEN_GATE.z && imagerySourceForTile(p).id === NAIP_PC_SOURCE.id) assert.ok(photoPxOnScreen / 2 < px, `${px} px: one zoom coarser would do`);
  }
});

test("EOX's 10 m mosaic is asked at zoom 13 at most, however near the tile", () => {
  assert.equal(imagerySourceForTile(SHENZHEN).id, EOX_SOURCE.id);
  for (const px of [100, 512, 4000]) assert.ok(photoTileFor(SHENZHEN, px).z <= 13);
  // Hong Kong wears the Lands Department's 256 px aerial photographs: its own zoom from 256 px on screen.
  assert.equal(imagerySourceForTile(VICTORIA_HARBOUR).id, LANDSD_IMAGERY_SOURCE.id);
  assert.equal(photoTileFor(VICTORIA_HARBOUR, 300).z, 17);
  assert.equal(photoTileFor(VICTORIA_HARBOUR, 100).z, 16);
  // NAIP keeps the tile's own zoom when the tile is big on screen.
  assert.equal(photoTileFor(GOLDEN_GATE, 600).z, 17);
});

test("the four children of a photo cut it into four quarters, the north-west one at the top left", () => {
  const photo = ancestorAt(GOLDEN_GATE, 15);
  const quarters = [0, 1].flatMap((dy) => [0, 1].map((dx) => photoUv({ z: 16, x: photo.x * 2 + dx, y: photo.y * 2 + dy }, photo)));
  assert.deepEqual(quarters.map((q) => q.scale), [0.5, 0.5, 0.5, 0.5]);
  // v runs from the south: the northern row is the top half.
  assert.deepEqual(quarters.map((q) => q.offset), [[0, 0.5], [0.5, 0.5], [0, 0], [0.5, 0]]);
  assert.deepEqual(photoUv(photo, photo), { offset: [0, 0], scale: 1 });
  assert.throws(() => photoUv(photo, GOLDEN_GATE));
});

test("a tile's size on screen falls with its distance", () => {
  const origin = { latDeg: 37.82, lonDeg: -122.49, heightM: 0 };
  const cam = (h: number) => ({ position: [0, 0, h] as [number, number, number], forward: [0, 1, 0] as [number, number, number], fovRad: Math.PI / 3, aspect: 1.5 });
  const tile = at(37.84, -122.49, 16);
  assert.ok(tileScreenPx(tile, cam(300), 800, origin) > tileScreenPx(tile, cam(3000), 800, origin));
});
