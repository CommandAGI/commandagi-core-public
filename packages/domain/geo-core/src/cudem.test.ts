// CUDEM: the tile names, and the reader on a small TIFF built the way NCEI's are (tiled, Deflate, floating-point predictor).
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { test } from "node:test";
import { CudemTile, cudemFileFor, cudemTileName, unpredictFloat32, type RangeSource } from "./cudem.js";
import { predict, smallCudem } from "./cudem-fixture.js";

test("tile names count quarter degrees from the north-west corner, and the index picks the newest file", () => {
  assert.equal(cudemTileName(37.85, -122.47), "n38x00_w122x50");
  assert.equal(cudemTileName(37.8, -122.6), "n38x00_w122x75");
  assert.equal(cudemTileName(37.6, -122.2), "n37x75_w122x25");
  const list = "https://x/CA/ncei19_n38x00_w122x50_2021v1.tif\nhttps://x/CA/ncei19_n38x00_w122x50_2022v1.tif\nhttps://x/CA/ncei19_n38x00_w122x75_2022v1.tif\n";
  assert.equal(cudemFileFor(list, 37.85, -122.47), "https://x/CA/ncei19_n38x00_w122x50_2022v1.tif");
  assert.equal(cudemFileFor(list, 10, 10), null, "no file, no bed");
});

test("the floating-point predictor is undone exactly, no-data becomes NaN", () => {
  const f = Float32Array.from([-47.17664337158203, -0.3, 0, 1.867, 276.05, -9999, 3.5, -3.5]);
  const back = unpredictFloat32(predict(f, 4, 2), 4, 2, -9999);
  assert.deepEqual([...back].map((v) => (Number.isNaN(v) ? "nan" : v)), [...f].map((v) => (v === -9999 ? "nan" : v)));
});

test("a file read by byte range: only the blocks a box touches are fetched, and heights land where the georeference says", async () => {
  const file = smallCudem((x, y) => -10 + x * 0.5 + y * 0.01);
  const asked: Array<[number, number]> = [];
  const src: RangeSource = {
    async range(_u, start, len) {
      asked.push([start, len]);
      return file.slice(start, start + len);
    },
    inflate: (b) => new Uint8Array(inflateSync(b)),
  };
  const t = await CudemTile.open("mem://cudem", src);
  assert.equal(t.width, 16);
  asked.length = 0;
  // The box over pixels x 0–6, y 0–6 (lon -122.5 → -122.44, lat 38 → 37.94): block 0 alone.
  assert.equal(await t.load(37.941, -122.499, 37.999, -122.441), 1);
  assert.equal(asked.length, 1);
  // The centre of pixel (3, 2): lon -122.5 + 3.5/100, lat 38 - 2.5/100.
  assert.ok(Math.abs(t.at(38 - 0.025, -122.5 + 0.035) - (-10 + 3 * 0.5 + 2 * 0.01)) < 1e-4);
  assert.ok(Number.isNaN(t.at(38 - 0.025, -122.5 + 0.12)), "a block not loaded is NaN, not a guess");
  assert.ok(Number.isNaN(t.at(39, -122.4)), "outside the file is NaN");
  assert.equal(await t.load(37.941, -122.499, 37.999, -122.441), 0, "a block is read once");
});
