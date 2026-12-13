// Water surface: the tide moves the shoreline by the bed's slope, depth sets the colour, the surf has a band, and a
// mapped berth keeps the orthophoto's boats. A beach of a known slope is the scenario; the invariants are physical.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OsmElement } from "./buildings.js";
import { bathymetryCovers, mercToLat, mercToLon, tileMercatorBounds } from "./ground-sources.js";
import type { WaterMask } from "./water.js";
import { readFileSync } from "node:fs";
import { ASSUMED_FETCH_M, BREAKER_INDEX, KD_RGB, SUSPENDED_KD, WATER_ABSORPTION_PER_M, breakingDepthM, berthZone, depthColour, floorMeasured, foamAt, osmBerths, waterSurface, waveHeightM, type Rgb } from "./water-surface.js";

const tile = { z: 16, x: 10471, y: 25311 };
const N = 64;
const EXTENT_M = 640; // 10 m cells
const SLOPE = 0.05; // m of bed per cell eastward: 1 : 200

/** A beach: the bed rises eastward from -2 m; the sea at mean sea level (0.98 m) is the western part, to where the bed meets it. */
function beach(msl: number) {
  const bed = new Float32Array(N * N);
  const mask = new Uint8Array(N * N);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      bed[j * N + i] = -2 + i * SLOPE;
      if (bed[j * N + i]! < msl) mask[j * N + i] = 1;
    }
  const m: WaterMask = { tile, n: N, mask, counts: { water: 0, sea: 0, area: 0, pier: 0, raised: 0, lowered: 0 }, sea: "coastline", hydroLevelM: null, provenance: { kind: "observed", source: "test", licence: "none", attribution: "" } };
  return { bed, m };
}
const shoreline = (s: { wet: Uint8Array }) => {
  let last = -1;
  for (let i = 0; i < N; i++) if (s.wet[N * 10 + i]) last = i;
  return last;
};

const MSL = -0.5;

test("a higher tide moves the shoreline up the beach by rise / slope, and a lower tide back down", () => {
  const { bed, m } = beach(MSL);
  const wetAt = (level: number) => waterSurface(m, EXTENT_M, { bedM: bed, levelM: level, hsM: 0.1 });
  const mean = shoreline(wetAt(MSL)), high = shoreline(wetAt(MSL + 0.5)), low = shoreline(wetAt(MSL - 0.5));
  // 0.5 m of tide on a 0.05 m/cell bed is 10 cells (100 m).
  assert.equal(high - mean, 10);
  assert.equal(mean - low, 10);
  assert.equal(wetAt(MSL - 0.5).counts.dried > 0, true);
  assert.equal(wetAt(MSL + 0.5).counts.flooded > 0, true);
});

test("a flood stops at its reach, and a hollow that the water does not touch stays dry", () => {
  const { bed, m } = beach(MSL);
  // A flat just under a high tide, from the beach to the tile's edge: 33 cells of it, far more than the reach (12 cells).
  for (let j = 0; j < N; j++) for (let i = 33; i < N; i++) bed[j * N + i] = -0.4;
  bed[10 * N + 60] = 2; // a rise in the flat
  const s = waterSurface(m, EXTENT_M, { bedM: bed, levelM: -0.3, hsM: 0.1 });
  assert.equal(s.wet[10 * N + 40], 1, "within reach the flat floods");
  assert.equal(s.wet[10 * N + 62], 0, "past the reach it does not");
  const hollow = beach(MSL);
  hollow.bed[10 * N + 55] = -5;
  assert.equal(waterSurface(hollow.m, EXTENT_M, { bedM: hollow.bed, levelM: MSL, hsM: 0.1 }).wet[10 * N + 55], 0);
});

test("depth is the surface over the bed, colour follows it, and foam sits in the surf band at the waterline", () => {
  const { bed, m } = beach(0.98);
  const s = waterSurface(m, EXTENT_M, { bedM: bed, levelM: 0.98, hsM: 0.3 });
  assert.ok(Math.abs(s.depthM[10 * N + 2]! - (0.98 - (-2 + 2 * SLOPE))) < 1e-5);
  const shore = shoreline(s);
  assert.ok(s.foam[10 * N + shore]! > 0, "the waterline is foamy");
  assert.equal(s.foam[10 * N + 2], 0, "deep water is not");
  // Foam only where the depth is under the breaking depth.
  const brk = breakingDepthM(0.3);
  for (let c = 0; c < N * N; c++) if (s.foam[c]) assert.ok(s.depthM[c]! < brk);
  assert.equal(brk, 0.3 / BREAKER_INDEX);
});

test("water turns from the bay's colour to the shallows' as it shoals, in linear light", () => {
  const body: Rgb = [71, 102, 99], mud: Rgb = [118, 104, 78];
  assert.deepEqual(depthColour(40, body, mud), body);
  assert.deepEqual(depthColour(0, body, mud), mud);
  const d = [0, 0.3, 0.6, 1, 2, 4].map((z) => depthColour(z, body, mud));
  // Red falls from the mud's 118 to the body's 71 monotonically.
  for (let k = 1; k < d.length; k++) assert.ok(d[k]![0] <= d[k - 1]![0]);
  assert.deepEqual(depthColour(Number.NaN, body, mud), body, "an unknown depth is the deep colour");
});

test("the depth colour is Beer-Lambert's formula in each channel, from Pope and Fry's absorption", () => {
  // Pope and Fry 1997 (omlc.org/spectra/water/data/pope97.txt): 620, 550 and 450 nm, per cm; here per metre.
  assert.deepEqual(WATER_ABSORPTION_PER_M, [0.002755 * 100, 0.000565 * 100, 0.0000922 * 100].map((v) => Number(v.toPrecision(4))));
  assert.deepEqual(KD_RGB, WATER_ABSORPTION_PER_M.map((a) => a + SUSPENDED_KD));
  const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const srgb = (v: number) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  const body: Rgb = [30, 74, 86], bed: Rgb = [118, 104, 78];
  for (const z of [0, 0.1, 0.25, 0.5, 1, 2]) {
    const want = [0, 1, 2].map((c) => {
      const T = Math.exp(-2 * (WATER_ABSORPTION_PER_M[c]! + SUSPENDED_KD) * z);
      return srgb(lin(body[c]!) * (1 - T) + lin(bed[c]!) * T);
    });
    assert.deepEqual(depthColour(z, body, bed), want, `depth ${z} m`);
  }
  // Clear water (no suspended matter) a metre deep keeps the bed's green and blue and loses its red, by the water alone.
  const clear = depthColour(1, body, bed, WATER_ABSORPTION_PER_M);
  const keep = (c: number) => Math.exp(-2 * WATER_ABSORPTION_PER_M[c]!);
  assert.ok(keep(0) < 0.6 && keep(1) > 0.88 && keep(2) > 0.98, "the red goes first");
  // Over a white bed, clear water a metre deep is bluer than the bed: red is the channel that fell the most.
  const white = depthColour(1, [0, 0, 0], [255, 255, 255], WATER_ABSORPTION_PER_M);
  assert.ok(white[0]! < white[1]! && white[1]! < white[2]! && clear.length === 3);
});

test("the terrain tiles measure San Francisco Bay's floor and not Victoria Harbour's: the harbour is not drawn as mud", () => {
  // Their floor under OSM's water cells, 32 × 32 samples of a tile each (./fixtures, read 2026-11-07).
  const f = JSON.parse(readFileSync(new URL("./fixtures/terrarium-floor-under-water.json", import.meta.url), "utf8"));
  assert.equal(floorMeasured(f.sanFranciscoBay.floorM, 0), true, "NOAA's bathymetry under the bay");
  assert.equal(floorMeasured(f.victoriaHarbour.floorM, 0), false, "SRTM's flattened sea under the harbour");
  // Not measured: no depth, so the deep water's colour, never the mud's.
  const body: Rgb = [28, 70, 79], mud: Rgb = [118, 104, 78];
  assert.deepEqual(depthColour(Number.NaN, body, mud), body);
  assert.equal(floorMeasured([], 0), false, "no water, no floor");
  assert.equal(floorMeasured(f.sanFranciscoShore.floorM, 0), true, "a shore tile of 4 % water keeps its shallows");
  // Where the terrain tiles hold no sea floor at all, no tile's noise is taken for one.
  assert.equal(bathymetryCovers({ z: 15, x: 26775, y: 14301 }), false, "Victoria Harbour");
  assert.equal(bathymetryCovers({ z: 15, x: 5234, y: 12660 }), true, "the Golden Gate");
});

test("foam fades with depth and the wind's wave height grows with wind and fetch but not past a full sea", () => {
  assert.equal(foamAt(0.5, 0.2, 0.5), 0);
  assert.ok(foamAt(0, 0.2, 0.5) > foamAt(0.1, 0.2, 0.5));
  assert.ok(waveHeightM(8) > waveHeightM(4));
  assert.ok(waveHeightM(4, 20_000) > waveHeightM(4, 2_000));
  assert.ok(waveHeightM(30, 1e7) <= (0.21 * 900) / 9.80665 + 1e-9);
  assert.equal(waveHeightM(0), 0);
  assert.ok(waveHeightM(4.3, ASSUMED_FETCH_M) > 0.1 && waveHeightM(4.3, ASSUMED_FETCH_M) < 0.3, "the bay's breeze makes a ripple of a few decimetres");
});

test("a berth keeps the orthophoto where it shows a hull and drops it where it shows water", () => {
  const [x0, y0, x1, y1] = tileMercatorBounds(tile);
  const at = (u: number, v: number): [number, number] => [mercToLat(y1 - v * (y1 - y0)), mercToLon(x0 + u * (x1 - x0))];
  const ring = [at(0.2, 0.2), at(0.6, 0.2), at(0.6, 0.6), at(0.2, 0.6), at(0.2, 0.2)];
  const nodeId = (k: number) => 100 + k;
  const els: OsmElement[] = [
    ...ring.map(([lat, lon], k) => ({ type: "node" as const, id: nodeId(k), lat, lon })),
    { type: "way" as const, id: 1, nodes: [100, 101, 102, 103, 100], tags: { leisure: "marina" } },
    { type: "way" as const, id: 2, nodes: [100, 102], tags: { "seamark:type": "berth" } },
    { type: "way" as const, id: 3, nodes: [100, 101], tags: { highway: "residential" } },
  ];
  const f = osmBerths({ elements: els });
  assert.equal(f.areas.length, 1);
  assert.equal(f.lines.length, 1, "a street is no berth");
  const zone = berthZone(f, tile, N);
  assert.equal(zone[Math.floor(N * 0.4) * N + Math.floor(N * 0.4)], 1);
  assert.equal(zone[Math.floor(N * 0.9) * N + Math.floor(N * 0.9)], 0);
  // The whole tile is sea; the orthophoto shows a white hull at one cell of the marina and water elsewhere.
  const { m } = beach(5);
  const body: Rgb = [71, 102, 99];
  const hull = Math.floor(N * 0.4) * N + Math.floor(N * 0.45);
  const s = waterSurface(m, EXTENT_M, { levelM: 5, hsM: 0.1, berths: zone, body, ortho: (i, j) => (j * N + i === hull ? [235, 235, 230] : [74, 104, 100]) });
  assert.equal(s.wet[hull], 0, "the hull stays the photograph");
  assert.equal(s.counts.kept, 1);
  assert.equal(s.wet[Math.floor(N * 0.4) * N + Math.floor(N * 0.4)], 1, "water inside the marina stays water");
  // The same hull outside a mapped berth is not kept: only a mapped place is trusted.
  const s2 = waterSurface(m, EXTENT_M, { levelM: 5, hsM: 0.1, berths: new Uint8Array(N * N), body, ortho: () => [235, 235, 230] });
  assert.equal(s2.counts.kept, 0);
});
