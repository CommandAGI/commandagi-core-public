// The Matrix trees layer's shapes, sizes and colours (./treeShapes, docs/research/matrix-photoreal.md § tree shapes in the
// viewer). The golden tile is a real tile of our OSM extract (the Presidio, zoom 16, 10475/25324), its trees placed by
// geo-core's mapped-trees.ts as the worker places them; the colours are NAIP means measured at that tile's crowns.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { TreeTuple } from "@commandagi/geo-core/canopy";
import { mercToLat, mercToLon, tileMercatorBounds } from "@commandagi/geo-core/ground-sources";
import { mappedTrees } from "@commandagi/geo-core/mapped-trees";
import type { LandCoverElement } from "@commandagi/geo-core/land-cover";
import { CROWN_SHAPES, crownColour, crownGeometry, treesByShape } from "./treeShapes";

const TILE = { z: 16, x: 10475, y: 25324 };
const fixture = new URL("../../../../../domain/geo-core/src/fixtures/presidio-landcover-16-10475-25324.json", import.meta.url);
const golden = JSON.parse(readFileSync(fixture, "utf8")) as { elements: LandCoverElement[] };

/** A closed mesh: every edge in two triangles, once each way; its signed volume, positive when the faces point out. */
function shapeFacts(shape: (typeof CROWN_SHAPES)[number]) {
  const { positions: p, index } = crownGeometry(shape);
  const edges = new Map<string, number>();
  let vol = 0;
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t]!, index[t + 1]!, index[t + 2]!];
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) edges.set(`${u}>${v}`, (edges.get(`${u}>${v}`) ?? 0) + 1);
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [p[3 * a]!, p[3 * a + 1]!, p[3 * a + 2]!, p[3 * b]!, p[3 * b + 1]!, p[3 * b + 2]!, p[3 * c]!, p[3 * c + 1]!, p[3 * c + 2]!];
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  const closed = [...edges].every(([k, n]) => n === 1 && edges.get(k.split(">").reverse().join(">")) === 1);
  let zMin = Infinity, zMax = -Infinity, rMax = 0;
  for (let i = 0; i < p.length; i += 3) (zMin = Math.min(zMin, p[i + 2]!)), (zMax = Math.max(zMax, p[i + 2]!)), (rMax = Math.max(rMax, Math.hypot(p[i]!, p[i + 1]!)));
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return { triangles: index.length / 3, closed, z: [r3(zMin), r3(zMax)], rMax: r3(rMax), volume: r3(vol) };
}

test("golden: each crown shape's volume (the façade bake's occluder) is a closed unit mesh, standing where the shape's crown stands", () => {
  assert.deepEqual(Object.fromEntries(CROWN_SHAPES.map((s) => [s, shapeFacts(s)])), {
    round: { triangles: 48, closed: true, z: [0.38, 1], rMax: 1, volume: 0.998 },
    conifer: { triangles: 64, closed: true, z: [0.12, 1], rMax: 0.85, volume: 0.674 },
    broadleaf: { triangles: 80, closed: true, z: [0.3, 1], rMax: 1.1, volume: 1.417 },
    palm: { triangles: 48, closed: true, z: [0.84, 1], rMax: 1.1, volume: 0.273 },
    shrub: { triangles: 48, closed: true, z: [0, 1], rMax: 1, volume: 1.94 },
  });
});

test("golden: the Presidio tile's mapped trees go by shape, sized by height and crown", () => {
  const box = tileMercatorBounds(TILE);
  const { trees } = mappedTrees(golden, { tile: TILE, box, mercatorScale: 1 / Math.cos((mercToLat((box[1] + box[3]) / 2) * Math.PI) / 180), excluded: () => false });
  const tuples: TreeTuple[] = trees.map((t) => [mercToLat(t.y), mercToLon(t.x), t.groundZ, t.heightM, t.crownRadiusM, t.shape ?? "round", t.origin ?? "derived"]);
  // A LiDAR tree in the same tile, and one from a tile written before trees had shapes (five fields).
  tuples.push([37.8, -122.46, 0, 21, 4.2, "conifer", "derived"], [37.8, -122.46, 0, 9, 2, undefined, undefined] as unknown as TreeTuple);
  const by = treesByShape(tuples);
  const summary = Object.fromEntries(
    [...by].map(([shape, list]) => [
      shape,
      {
        n: list.length,
        origins: list.reduce<Record<string, number>>((o, { draw }) => ((o[draw.origin] = (o[draw.origin] ?? 0) + 1), o), {}),
      },
    ]),
  );
  assert.deepEqual(summary, {
    // The tile's eight single trees, its tree row's one tree, and the five-field tuple, which is drawn round.
    round: { n: 10, origins: { observed: 8, synthetic: 1, derived: 1 } },
    shrub: { n: 614, origins: { synthetic: 614 } },
    conifer: { n: 1, origins: { derived: 1 } },
  });
  const [shrub] = by.get("shrub")!;
  assert.deepEqual(shrub!.draw.crownScale, [shrub!.tree[4], shrub!.tree[4], shrub!.tree[3]], "a crown is scaled by its radius across and its height up");
  assert.deepEqual(by.get("conifer")![0]!.draw.crownScale, [4.2, 4.2, 21]);
});

test("golden: a crown takes the orthophoto's mean only where it reads as vegetation, else the model's own leaves", () => {
  // NAIP means (sRGB) at the tile's crowns: two shrubs over sand and a path, an observed tree over grass, none read.
  const sand: [number, number, number] = [0.625, 0.614, 0.611], path: [number, number, number] = [0.546, 0.547, 0.514], grass: [number, number, number] = [0.321, 0.367, 0.332];
  assert.equal(crownColour(sand), null);
  assert.equal(crownColour(path), null);
  assert.deepEqual(crownColour(grass), grass);
  assert.equal(crownColour(null), null);
});
