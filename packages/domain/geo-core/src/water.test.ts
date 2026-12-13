// Water: the sea is the right side of the coastline wherever the nearest segment or joint is, lakes and piers are cut
// in and out, 3DEP's flattened shoreline corrects the line, and the things that explain a false tree are found.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OsmElement } from "./buildings.js";
import { featuresQuery, mercToLat, mercToLon, tileMercatorBounds } from "./ground-sources.js";
import { explainTop, osmFeatures, seaFloorMask, structureNear, waterBodyColour, waterLevel, waterMask, waterRoughness, type MaskHeights } from "./water.js";

const tile = { z: 16, x: 10471, y: 25311 };
const [x0, y0, x1, y1] = tileMercatorBounds(tile);
/** A place by its fraction across the tile: u east 0 → 1, v south 0 → 1 (the mask's own rows). */
const at = (u: number, v: number): [number, number] => [mercToLat(y1 - v * (y1 - y0)), mercToLon(x0 + u * (x1 - x0))];

/** An Overpass answer from ways given as node lists of (u, v) and tags. */
function answer(ways: Array<{ pts: Array<[number, number]>; tags: Record<string, string>; ids?: number[] }>, nodes: Array<{ uv: [number, number]; tags: Record<string, string> }> = []): { elements: OsmElement[] } {
  const elements: OsmElement[] = [];
  let id = 1000;
  for (const w of ways) {
    const ids = w.ids ?? w.pts.map(() => id++);
    w.pts.forEach((p, k) => {
      const [lat, lon] = at(...p);
      if (!elements.some((e) => e.type === "node" && e.id === ids[k])) elements.push({ type: "node", id: ids[k]!, lat, lon });
    });
    elements.push({ type: "way", id: id++, nodes: ids, tags: w.tags });
  }
  for (const n of nodes) {
    const [lat, lon] = at(...n.uv);
    elements.push({ type: "node", id: id++, lat, lon, tags: n.tags });
  }
  return { elements };
}

const share = (mask: Uint8Array, n: number, inside: (u: number, v: number) => boolean) => {
  let agree = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if ((mask[j * n + i] === 1) === inside((i + 0.5) / n, (j + 0.5) / n)) agree++;
  return agree / (n * n);
};

test("an island's coastline (land on its left) makes land inside and sea all round, corners included", () => {
  // Counter-clockwise on the map (north up) has its inside on the left: (0.3, 0.3) → (0.3, 0.7) runs south, west edge.
  const ring: Array<[number, number]> = [[0.3, 0.3], [0.3, 0.7], [0.7, 0.7], [0.7, 0.3], [0.3, 0.3]];
  // Two ways joined at shared nodes: the joint between them must be decided by both its segments.
  const ids = [1, 2, 3, 4, 1];
  const f = osmFeatures(answer([
    { pts: ring.slice(0, 3), tags: { natural: "coastline" }, ids: ids.slice(0, 3) },
    { pts: ring.slice(2), tags: { natural: "coastline" }, ids: ids.slice(2) },
  ]));
  assert.equal(f.coastlines.length, 1, "the two ways are one chain");
  const m = waterMask(f, tile, { n: 128 });
  assert.equal(m.sea, "coastline");
  const island = (u: number, v: number) => u > 0.3 && u < 0.7 && v > 0.3 && v < 0.7;
  assert.equal(share(m.mask, 128, (u, v) => !island(u, v)), 1, "every cell on the right side");
  // The same ring drawn the other way round is a lake shore: water inside.
  const lake = waterMask(osmFeatures(answer([{ pts: [...ring].reverse(), tags: { natural: "coastline" } }])), tile, { n: 128 });
  assert.equal(share(lake.mask, 128, island), 1);
});

test("a coast that leaves the tile decides the cells by its nearest segment, even across a bay's reflex corner", () => {
  // From past the east edge, west along v = 0.6, north to v = 0.2, then back east, with water on the right of travel.
  const pts: Array<[number, number]> = [[1.2, 0.6], [0.4, 0.6], [0.4, 0.2], [1.2, 0.2]];
  const m = waterMask(osmFeatures(answer([{ pts, tags: { natural: "coastline" } }])), tile, { n: 128 });
  // Travelling west, the right is north; then north, the right is east; then east, the right is south: the water is the
  // rectangle u > 0.4, 0.2 < v < 0.6.
  const bay = (u: number, v: number) => u > 0.4 && v > 0.2 && v < 0.6;
  assert.equal(share(m.mask, 128, bay), 1);
});

test("water areas fill even–odd with their islands, piers are land, and a tile with no coast is decided by its heights", () => {
  const lake: Array<[number, number]> = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9], [0.1, 0.1]];
  const isle: Array<[number, number]> = [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6], [0.4, 0.4]];
  const a = answer([
    { pts: lake, tags: {} },
    { pts: isle, tags: {} },
    { pts: [[0.2, 0.2], [0.2, 0.35]], tags: { man_made: "pier", width: "6" } },
  ]);
  const [outer, inner] = a.elements.filter((e) => e.type === "way");
  a.elements.push({ type: "relation", id: 1, tags: { type: "multipolygon", natural: "water" }, members: [{ type: "way", ref: outer!.id, role: "outer" }, { type: "way", ref: inner!.id, role: "inner" }] });
  const f = osmFeatures(a);
  assert.equal(f.areas.length, 1);
  assert.equal(f.piers.length, 1);
  const n = 128;
  const m = waterMask(f, tile, { n });
  // A zoom-16 tile is about 483 m wide at 37.9°N: the pier is 6 m of it.
  const pierAt = (u: number, v: number) => Math.abs(u - 0.2) * 483 < 3 && v > 0.2 && v < 0.35;
  const lakeAt = (u: number, v: number) => u > 0.1 && u < 0.9 && v > 0.1 && v < 0.9 && !(u > 0.4 && u < 0.6 && v > 0.4 && v < 0.6);
  assert.ok(share(m.mask, n, (u, v) => lakeAt(u, v) && !pierAt(u, v)) > 0.995, "the lake around its island, the pier cut out");
  assert.ok(m.counts.pier > 0);
  assert.equal(m.mask[Math.floor(0.27 * n) * n + Math.floor(0.2 * n)], 0, "on the pier");
  // No coastline: a tile of the open bay (3DEP's flattened −0.30 m under a 0.97 m sea) is all water; a hill is not.
  const flat = (h: number): MaskHeights => ({ data: new Float32Array(257 * 257).fill(h), px: 257, edge: true, source: "3dep" });
  const none = osmFeatures({ elements: [] });
  assert.equal(waterMask(none, tile, { n: 32, heights: flat(-0.3), levelM: 0.97 }).counts.water, 32 * 32);
  assert.equal(waterMask(none, tile, { n: 32, heights: flat(40), levelM: 0.97 }).counts.water, 0);
  assert.equal(waterMask(none, tile, { n: 32 }).sea, "undecided");
});

test("3DEP's shoreline: what stands out of the water is land, and its flattened water by the coast is water", () => {
  // A coast along v = 0.5 running west: water north of it. 3DEP says the north-west corner stands 5 m up (a sea wall),
  // and a strip just south of the line is flattened water the line left out.
  const n = 128;
  const f = osmFeatures(answer([{ pts: [[1.2, 0.5], [-0.2, 0.5]], tags: { natural: "coastline" } }]));
  const px = 257;
  const data = new Float32Array(px * px);
  for (let j = 0; j < px; j++)
    for (let i = 0; i < px; i++) {
      const u = i / (px - 1), v = j / (px - 1);
      data[j * px + i] = v < 0.5 ? (u < 0.1 && v < 0.1 ? 5 : -0.3) : v < 0.51 ? -0.3 : 3 + 10 * (v - 0.5);
    }
  const m = waterMask(f, tile, { n, heights: { data, px, edge: true, source: "3dep" }, levelM: 0.97 });
  assert.equal(m.hydroLevelM, -0.3);
  assert.ok(m.counts.raised > 0 && m.mask[2 * n + 2] === 0, "the sea wall is land");
  assert.ok(m.counts.lowered > 0, "the flattened strip south of the line is water");
  assert.equal(m.mask[Math.floor(0.505 * n) * n + 64], 1);
  assert.equal(m.mask[Math.floor(0.8 * n) * n + 64], 0, "the hill stays land");
});

test("a top over water or by a mapped mast, power line or bridge is explained; elsewhere nothing explains it", () => {
  const f = osmFeatures(
    answer(
      [
        { pts: [[1.2, 0.5], [-0.2, 0.5]], tags: { natural: "coastline" } },
        { pts: [[0.1, 0.7], [0.9, 0.7]], tags: { power: "line" } },
      ],
      [{ uv: [0.3, 0.9], tags: { man_made: "mast" } }],
    ),
  );
  const m = waterMask(f, tile, { n: 128 });
  const explain = explainTop(f, m);
  assert.equal(explain(...at(0.5, 0.2)), "water");
  assert.equal(explain(...at(0.3, 0.9)), "mast");
  assert.equal(explain(...at(0.5, 0.7), { fill: 0.2 }), "power line");
  assert.equal(explain(...at(0.5, 0.7), { fill: 0.95 }), null, "a full crown beside a power line is a tree");
  assert.equal(explain(...at(0.3, 0.9), { fill: 0.95 }), "mast", "a mast explains whatever stands by it");
  assert.equal(explain(...at(0.5, 0.85)), null);
  assert.equal(structureNear(f, ...at(0.3, 0.95)), null, "a mast explains only what stands within its radius");
  assert.match(featuresQuery(tile), /power/);
  assert.doesNotMatch(featuresQuery({ z: 12, x: 654, y: 1582 }), /power/, "a coarse tile asks for water only");
});

test("the surface stands at the station's mean sea level, the wind roughens it by Cox–Munk, and glint is not the water's colour", () => {
  const sf = waterLevel(37.85, -122.47);
  assert.equal(sf.heightM, 0.987, "Sausalito's station is the nearest to Sausalito");
  assert.equal(waterLevel(37.806, -122.466).heightM, 0.969, "the Golden Gate's own");
  assert.equal(sf.provenance.kind, "observed");
  const far = waterLevel(40.7, -74.0);
  assert.deepEqual([far.heightM, far.provenance.kind], [0, "synthetic"]);
  // σ² = 0.003 + 5.12e-3 U12.5: calm 0.003, 10 m/s at 10 m about 0.0558; roughness is σ^½.
  assert.ok(Math.abs(waterRoughness(0) - 0.003 ** 0.25) < 1e-9);
  assert.ok(Math.abs(waterRoughness(10) - (0.003 + 5.12e-3 * 10 * 1.25 ** (1 / 7)) ** 0.25) < 1e-9);
  assert.ok(waterRoughness(15) > waterRoughness(5));
  // An orthophoto of dark water with a bright glint over a third of it: the body is the dark water.
  const w = 64, rgba = new Uint8Array(w * w * 4);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) rgba.set(x < w / 3 ? [235, 240, 245, 255] : [40, 62, 70, 255], (y * w + x) * 4);
  const all = { tile, n: 8, mask: new Uint8Array(64).fill(1) } as unknown as Parameters<typeof waterBodyColour>[3];
  assert.deepEqual(waterBodyColour(rgba, w, w, all), [40, 62, 70]);
});

test("before OSM answers, the sea floor under mean sea level is water: the strait and the flats, not the shore", () => {
  // The terrain tiles' floor (terrarium, zoom 14, read 2026-11-07): the Golden Gate strait −44.5 m, Richardson Bay's
  // flats −1.1 m, the Sausalito shore +3.8 m; NOAA's mean sea level there is 0.969 m over NAVD88. Columns west to east.
  const floor = [-44.5, -1.1, 3.8, undefined];
  const tile = { z: 14, x: 2617, y: 6327 };
  const [minX, , maxX] = tileMercatorBounds(tile);
  const west = mercToLon(minX), east = mercToLon(maxX);
  const m = seaFloorMask(tile, 4, 0.969, (_lat, lon) => floor[Math.min(3, Math.floor(((lon - west) / (east - west)) * 4))], { kind: "derived", source: "test", licence: "-", attribution: "-" });
  assert.deepEqual([...m.mask.slice(0, 4)], [1, 1, 0, 0], "a column with no floor held stays land");
  assert.equal(m.counts.water, 8);
});
