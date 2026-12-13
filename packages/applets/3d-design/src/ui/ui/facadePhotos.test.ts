import assert from "node:assert/strict";
import { test } from "node:test";
import { buildingMesh } from "@commandagi/geo-core/buildings";
import { ATLAS_MAX_PX, FacadePhotos, packFacadeAtlas, photoVertexUvs, type FacadeSetRecord } from "./facadePhotos";

// The wall's ends in facades.json are degrees; here a degree is a metre (toLocal swaps lat, lon to x, y).
const toLocal = (lat: number, lon: number) => [lon, lat] as const;
const TEXEL = 0.05;

function set(capture: string, instantUtc: string, licence = "CC-BY-SA-4.0"): FacadeSetRecord {
  return {
    capture,
    texelM: TEXEL,
    licence,
    attribution: "KartaView contributors",
    light: { instantUtc },
    buildings: [
      // Its photo walls side by side: the 10 m south wall (200 × 160 texels), the 6 m east wall at column 200 (120 × 160).
      {
        id: "way/1",
        file: "way-1.jpg",
        width: 320,
        height: 160,
        walls: [
          { edge: 0, a: [0, 0], b: [0, 10], state: "photo", atlas: { x: 0, width: 200, height: 160 } },
          { edge: 1, a: [0, 10], b: [6, 10], state: "photo", atlas: { x: 200, width: 120, height: 160 } },
          { edge: 2, a: [6, 10], b: [6, 0], state: "synthetic" },
          // A photo wall whose start is 3 m from the mesh's: another footprint; it keeps its family.
          { edge: 3, a: [3, 0], b: [0, 0], state: "photo", atlas: { x: 0, width: 10, height: 10 } },
        ],
      },
      // A taller JPEG packs first, so way/1 is not at the atlas's corner.
      { id: "way/2", file: "way-2.jpg", width: 100, height: 400, walls: [{ edge: 0, a: [50, 50], b: [50, 55], state: "photo", atlas: { x: 0, width: 100, height: 400 } }] },
    ],
  };
}

test("a building whose façade is listed gets the photo's rectangle on its photo walls, and its other walls none", () => {
  const photos = new FacadePhotos();
  photos.add(set("pass-1830", "2017-03-21T18:30:00Z"), async () => null);
  photos.add(set("pass-1957", "2017-03-21T19:57:00Z"), async () => null);
  photos.add(set("unlicensed", "2017-03-21T19:00:00Z", "all-rights-reserved"), async () => null);
  const photo = photos.forPart("way/1", Date.parse("2017-03-21T19:40:00Z"));
  assert.ok(photo, "the listed building has its photo");
  assert.equal(photo.capture, "pass-1957", "of the two passes, the one nearest the instant drawn");
  assert.equal(photos.forPart("way/9", null), null, "a building no set lists keeps its family");
  assert.deepEqual((photos.stats().refused as unknown[]).length, 1, "a set we may not serve is refused and listed");
  assert.ok(photo.rect.x > 0 || photo.rect.y > 0, "way/1 is not at the corner");

  const mesh = buildingMesh({ minHeightM: 0, wallHeightM: 8, roofHeightM: 0, roofShape: "flat", roofDirectionDeg: null, roofAcross: false }, [[0, 0], [10, 0], [10, 6], [0, 6]], 0);
  assert.deepEqual(mesh.walls.map((w) => w.a), [[0, 0], [10, 0], [10, 6], [0, 6]], "the mesh numbers its walls as the bake does");
  const { uvs, matched, listed } = photoVertexUvs(photo, mesh, toLocal);
  assert.deepEqual([matched, listed], [2, 3]);
  const byWall = new Map<number, Array<[number, number]>>();
  for (let i = 0; i < uvs.length; i += 3) {
    const edge = mesh.wallEdge[Math.floor(uvs[i]! / 3)]!;
    byWall.set(edge, [...(byWall.get(edge) ?? []), [uvs[i + 1]!, uvs[i + 2]!]]);
  }
  assert.deepEqual([...byWall.keys()].sort(), [0, 1], "only the matched photo walls' vertices take the photo");
  // Each wall spans its own columns of the JPEG, full height, half a texel in from every edge, in the atlas's (u, v up).
  const { x, y, scale } = photo.rect, n = photo.atlasPx;
  for (const [edge, x0, w] of [[0, 0, 200], [1, 200, 120]] as const) {
    const pts = byWall.get(edge)!;
    const us = pts.map((p) => p[0]), vs = pts.map((p) => p[1]);
    const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} against ${b}`);
    near(Math.min(...us), (x + scale * (x0 + 0.5)) / n, `wall ${edge} left`);
    near(Math.max(...us), (x + scale * (x0 + w - 0.5)) / n, `wall ${edge} right`);
    near(Math.max(...vs), 1 - (y + scale * (160 - 159.5)) / n, `wall ${edge} top`);
    near(Math.min(...vs), 1 - (y + scale * (160 - 0.5)) / n, `wall ${edge} foot`);
  }
});

test("the atlas holds every JPEG under its cap: smaller where they do not fit at full size, never overlapping", () => {
  const small = packFacadeAtlas([{ key: "a", width: 300, height: 200 }]);
  assert.deepEqual([small.size, small.scale], [512, 1], "the smallest square that holds them");
  // 40 JPEGs of 2 000 × 1 000: 80 Mpx at full size, 20 Mpx at a half, 5 at a quarter.
  const big = packFacadeAtlas(Array.from({ length: 40 }, (_, i) => ({ key: `b${i}`, width: 2000, height: 1000 })));
  assert.deepEqual([big.size, big.scale, big.dropped.length, big.rects.size], [ATLAS_MAX_PX, 0.25, 0, 40]);
  const rs = [...big.rects.values()];
  for (const r of rs) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= big.size && r.y + r.h <= big.size, "inside the atlas");
  for (const [i, p] of rs.entries()) for (const q of rs.slice(i + 1)) assert.ok(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y, "no two overlap");
  const over = packFacadeAtlas(Array.from({ length: 400 }, (_, i) => ({ key: `c${i}`, width: 4000, height: 2000 })));
  assert.deepEqual([over.size, over.scale], [ATLAS_MAX_PX, 0.125]);
  assert.ok(over.dropped.length > 0 && over.rects.size + over.dropped.length === 400, "what does not fit at an eighth is dropped and counted");
});
