// The 3DEP tiles' centimetre code on real tiles from production's door (fetched 2026-11-13): East Peak's slope and the
// Presidio's shore (hydro-flattened water). Every height comes back within half a centimetre of 3DEP's float, the code
// is a fraction of the TIFF, and a code is refused where it is not one. The terrarium tiles' decimetre code on real
// tiles from AWS Terrain Tiles (fetched 2026-11-13): East Peak at zoom 15, the Peninsula, the Bay and the sea at zoom
// 10; every height within 5 cm of the PNG's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { DEP3_CM_SOURCE, DEP_PX, TERRARIUM_DM_SOURCE, TERRARIUM_STEP_M, dep3Heights, groundDoorPath, parseGroundDoorPath } from "./ground-sources.js";
import { codeDep3Tiff, codeTerrarium, decodeHeights, encodeHeights, HEIGHTS_STEP_M } from "./heights-code.js";
import { decodeTerrarium } from "./terrain.js";
import { readFloatTiff } from "./tiff.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const TILES = [
  { name: "3dep-17-20906-50590-east-peak-fetched-2026-11-13.tif", atMost: 0.25 },
  { name: "3dep-17-20949-50647-presidio-shore-fetched-2026-11-13.tif", atMost: 0.2 },
];

/** Half a step, and float32's rounding of the decoded value (under 0.1 mm below 2,000 m). */
const BOUND_M = HEIGHTS_STEP_M / 2 + 1e-4;

for (const { name, atMost } of TILES)
  test(`a real 3DEP tile comes back within half a centimetre, in under ${atMost * 100}% of its TIFF: ${name}`, () => {
    const tiff = fixture(name);
    const heights = dep3Heights(readFloatTiff(tiff));
    const code = codeDep3Tiff(tiff)!;
    assert.ok(code.length < tiff.length * atMost, `${code.length} bytes against the TIFF's ${tiff.length}`);
    const back = decodeHeights(code);
    assert.equal(back.width, DEP_PX);
    assert.equal(back.height, DEP_PX);
    let worst = 0;
    for (let i = 0; i < heights.length; i++) worst = Math.max(worst, Math.abs(back.data[i]! - heights[i]!));
    assert.ok(worst <= BOUND_M, `the worst height is ${worst} m off`);
    // A height already on the step comes back as it was: the code itself loses nothing.
    const again = decodeHeights(encodeHeights(back.data, DEP_PX, DEP_PX)!);
    assert.deepEqual(again.data, back.data);
  });

/** An 8-bit RGB or RGBA PNG's pixels as RGBA (the layout a browser's canvas and the worker's decoder give). */
function pngRgba(png: Uint8Array): { px: number; rgba: Uint8Array } {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = dv.getUint32(16), height = dv.getUint32(20), colour = png[25]!;
  assert.ok(png[24] === 8 && (colour === 2 || colour === 6) && png[28] === 0, "an 8-bit RGB(A) PNG, not interlaced");
  const idat: Uint8Array[] = [];
  for (let o = 8; o < png.length; ) {
    const len = dv.getUint32(o), type = String.fromCharCode(...png.subarray(o + 4, o + 8));
    if (type === "IDAT") idat.push(png.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat)), ch = colour === 2 ? 3 : 4, stride = width * ch;
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!, row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? px[y * stride + i - ch]! : 0, b = y ? px[(y - 1) * stride + i]! : 0, c = y && i >= ch ? px[(y - 1) * stride + i - ch]! : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]!;
      px[y * stride + i] = (row[i]! + pred) & 0xff;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) for (let k = 0; k < 4; k++) rgba[i * 4 + k] = k < ch ? px[i * ch + k]! : 255;
  assert.equal(width, height);
  return { px: width, rgba };
}

const TERRARIUM = [
  { name: "terrarium-15-5226-12647-east-peak-fetched-2026-11-13.png", atMost: 0.4 },
  { name: "terrarium-10-163-396-bay-and-sea-fetched-2026-11-13.png", atMost: 0.5 },
];
/** Half a decimetre, and float32's rounding of the decoded value (under 0.5 mm down to the deep sea's −8,000 m). */
const TERRARIUM_BOUND_M = TERRARIUM_STEP_M / 2 + 5e-4;

for (const { name, atMost } of TERRARIUM)
  test(`a real terrarium tile comes back within 5 cm of its PNG, in under ${atMost * 100}% of its bytes: ${name}`, () => {
    const png = fixture(name);
    const { px, rgba } = pngRgba(png);
    const heights = decodeTerrarium(rgba, px);
    const code = codeTerrarium(rgba, px);
    assert.ok(code.length < png.length * atMost, `${code.length} bytes against the PNG's ${png.length}`);
    const back = decodeHeights(code);
    assert.deepEqual([back.width, back.height], [px, px]);
    let worst = 0;
    for (let i = 0; i < heights.length; i++) worst = Math.max(worst, Math.abs(back.data[i]! - heights[i]!));
    assert.ok(worst <= TERRARIUM_BOUND_M, `the worst height is ${worst} m off`);
  });

test("the code holds a cliff, a pit and a mountain's top (the escape past the unary limit) and a tile that is not square", () => {
  const w = 9, h = 5;
  const data = new Float32Array(w * h).map((_, i) => (i === 0 ? 8848.86 : i % 7 === 0 ? -430.5 : i % 5 === 0 ? 3000 : 12.34 + i * 0.01));
  const back = decodeHeights(encodeHeights(data, w, h)!);
  assert.equal(back.width, w);
  assert.equal(back.height, h);
  for (let i = 0; i < data.length; i++) assert.ok(Math.abs(back.data[i]! - data[i]!) <= BOUND_M + 5e-4, `${i}: ${back.data[i]} for ${data[i]}`);
});

test("no data is no code, and a body that is not a code is refused", () => {
  const data = new Float32Array(4).fill(1);
  data[2] = Number.NaN;
  assert.equal(encodeHeights(data, 2, 2), null);
  assert.throws(() => decodeHeights(new Uint8Array(32)), /not a heights code/);
  const code = encodeHeights(new Float32Array(DEP_PX * DEP_PX).map((_, i) => (i * 37) % 101), DEP_PX, DEP_PX)!;
  assert.throws(() => decodeHeights(code.subarray(0, 64)), /ends early|corrupt/);
});

test("the door names the coded tiles by their code's extension, so a cache never serves one code for another", () => {
  assert.equal(groundDoorPath(DEP3_CM_SOURCE, "17/20906/50590"), "/platform/v1/matrix/ground/3dep-cm/17/20906/50590.hcm1");
  assert.deepEqual(parseGroundDoorPath("/platform/v1/matrix/ground/3dep-cm/17/20906/50590.hcm1"), { source: DEP3_CM_SOURCE, key: "17/20906/50590" });
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/3dep-cm/17/20906/50590.tif"), null);
  assert.equal(groundDoorPath(TERRARIUM_DM_SOURCE, "15/5226/12647"), "/platform/v1/matrix/ground/terrarium-dm/15/5226/12647.hcm1");
  assert.deepEqual(parseGroundDoorPath("/platform/v1/matrix/ground/terrarium-dm/15/5226/12647.hcm1"), { source: TERRARIUM_DM_SOURCE, key: "15/5226/12647" });
  assert.equal(parseGroundDoorPath("/platform/v1/matrix/ground/terrarium-dm/16/1/1.hcm1"), null, "terrarium stops at zoom 15");
});
