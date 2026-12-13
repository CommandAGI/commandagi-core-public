// The ground under a walker (./ground-patch.ts) on the Presidio, from production's ground door as the view asks it
// (fixtures/presidio-walk-buildings-fetched-2026-11-25.json and the six zoom-17 3DEP tiles beside it, fetched
// 2026-11-25; ODbL and public domain, as the fixture says): the posts are the drawn ground's heights, a slope is one
// surface across two patches, every building is closed, its foot is the drawn one, a tile not come is named and never
// invented, the patch follows a walker without thrashing, and every body has a body id. Courtyards on
// real buildings from our extract (fixtures/courtyard-buildings.json): Fort Point's parade ground is open air.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { lowestGround, osmBuildings, seatParts, type BuildingPart, type OsmElement } from "./buildings.js";
import { enuToGeodetic, geodeticToEnu, type GeoReference } from "./geodesy.js";
import { GROUND_PATCH, buildingBodyId, groundPatch, groundPatchDue, patchCentre, type GroundBody, type GroundPatch, type SeatedPart } from "./ground-patch.js";
import { decodeHeights } from "./heights-code.js";
import { drawnHeightAt, tileForGeodetic, tileGrid } from "./terrain.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const fx = JSON.parse(fixture("presidio-walk-buildings-fetched-2026-11-25.json").toString("utf8")) as {
  heights: string[];
  buildings: Record<string, { parts: BuildingPart[] }>;
};
/** The Presidio place's georeference (examples/matrix/presidio.3d.tsx). */
const geo: GeoReference = { datum: "WGS84", origin: { latDeg: 37.8038, lonDeg: -122.4585, heightM: 0 }, frame: "ENU", heightDatum: "orthometric", extentM: 6359 } as GeoReference;

/** The view's grid of a zoom-17 tile: 33 × 33 vertices (./terrainLayer GRID), from its 3DEP heights. */
const GRID = 33;
const grids = new Map<string, Float32Array>(
  fx.heights.map((k) => {
    const [, x, y] = k.split("/");
    const h = decodeHeights(fixture(`3dep-cm-17-${x}-${y}-presidio-fetched-2026-11-25.hcm1`));
    return [k, tileGrid({ data: h.data, px: h.width, edge: true }, GRID)];
  }),
);
/** The drawn ground, as the page's sampler answers it (./terrainLayer `groundFor`): undefined where the tile has not come. */
const sampler = (without: ReadonlySet<string> = new Set()) => (latDeg: number, lonDeg: number) => {
  const t = tileForGeodetic({ latDeg, lonDeg, heightM: 0 }, 17), k = `17/${t.x}/${t.y}`;
  const g = without.has(k) ? undefined : grids.get(k);
  return g ? drawnHeightAt(g, GRID, t, latDeg, lonDeg) : undefined;
};
const sample = sampler();
/** Each tile's parts seated as the view seats them (geo-core `seatParts` over the lowest ground under each). */
const seated: SeatedPart[] = Object.values(fx.buildings).flatMap(({ parts }) => seatParts(parts, parts.map((p) => lowestGround(p.outline, sample))).seated.filter((s): s is SeatedPart => !!s));

const A = groundPatch({ geo, centre: [3, -2, 1.7], sample, buildings: seated });
const B = groundPatch({ geo, centre: [0, -256], sample, buildings: seated });

const heightfields = (p: GroundPatch) => p.bodies.filter((b): b is GroundBody & { shape: { type: "heightfield" } } => b.shape.type === "heightfield");
const meshes = (p: GroundPatch) => p.bodies.filter((b): b is GroundBody & { shape: { type: "mesh" } } => b.shape.type === "mesh");
/** Every post of a patch: its ENU place and its height in the frame. */
function posts(p: GroundPatch): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of heightfields(p)) {
    const { nx, ny, sx, sy, heights } = b.shape;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) out.set(`${b.at[0] - sx / 2 + (i * sx) / (nx - 1)},${b.at[1] - sy / 2 + (j * sy) / (ny - 1)}`, b.at[2] + heights[j * nx + i]!);
  }
  return out;
}

test("the Presidio's patch: 16 blocks of 65 × 65 posts a metre apart round the block corner nearest the walker, each post the drawn ground's height", () => {
  assert.deepEqual(A.centre, [0, 0]);
  assert.equal(A.ready, true);
  assert.deepEqual(A.missing, []);
  assert.equal(A.blocks.built.length, 16);
  assert.equal(A.posts, 257 * 257);
  const hf = heightfields(A);
  for (const b of hf) assert.deepEqual([b.shape.nx, b.shape.ny, b.shape.sx, b.shape.sy, b.type], [65, 65, 64, 64, "fixed"]);
  const at = posts(A);
  assert.equal(at.size, 257 * 257, "each post once, a block's edge shared with its neighbour");
  // Every 7th post: the height is the sampler's at the post's place, as a drawn vertex is placed (geodetic → ENU), to the millimetre.
  let n = 0, worst = 0;
  for (const [k, z] of at) {
    if (n++ % 7) continue;
    const [x, y] = k.split(",").map(Number) as [number, number];
    const g = enuToGeodetic([x, y, 0], geo.origin);
    const drawn = geodeticToEnu({ latDeg: g.latDeg, lonDeg: g.lonDeg, heightM: sample(g.latDeg, g.lonDeg)! }, geo.origin)[2];
    worst = Math.max(worst, Math.abs(z - drawn));
  }
  assert.ok(worst <= 0.0006, `a post is ${worst} m off the drawn ground`);
  // Real ground: Crissy Field's edge at 1 to 5 m, rising to the Main Post's slope.
  const zs = [...at.values()];
  assert.ok(Math.min(...zs) > -2 && Math.max(...zs) < 20 && Math.max(...zs) - Math.min(...zs) > 5, `${Math.min(...zs)} to ${Math.max(...zs)} m`);
});

test("a slope is one surface across two patches: the posts they share have one height, and a block in two patches is the same body", () => {
  const a = posts(A), b = posts(B);
  const shared = [...a.keys()].filter((k) => b.has(k));
  assert.equal(shared.length, 257, "the row y = -128 m");
  for (const k of shared) assert.equal(a.get(k), b.get(k), `post ${k}`);
  // The row climbs the Main Post's bank: it is a slope, not flat ground.
  const row = shared.map((k) => a.get(k)!);
  assert.ok(Math.max(...row) - Math.min(...row) > 5, `the shared row rises ${Math.max(...row) - Math.min(...row)} m`);
  // A patch half way between holds blocks of both: each with the same id holds the same heights.
  const mid = groundPatch({ geo, centre: [0, -128], sample, buildings: seated });
  const byId = new Map([...A.bodies, ...B.bodies].map((x) => [x.id, x]));
  let same = 0;
  for (const body of mid.bodies) {
    const was = byId.get(body.id);
    if (!was) continue;
    assert.deepEqual(body, was, `${body.id} is one body whichever patch holds it`);
    same++;
  }
  assert.ok(same >= 16 + 1, `${same} bodies shared`);
});

test("a tile not come is named, and its blocks are left out: no height is invented", () => {
  const without = new Set(["17/20950/50649"]);
  const p = groundPatch({ geo, centre: [0, -256], sample: sampler(without), buildings: seated });
  assert.equal(p.ready, false);
  assert.deepEqual(p.missing, ["17/20950/50649"]);
  assert.ok(p.blocks.missing.length > 0 && p.blocks.built.length + p.blocks.missing.length === 16);
  // Each block that stands is B's, post for post; no block stands over the missing tile.
  const b = new Map(B.bodies.map((x) => [x.id, x]));
  for (const body of heightfields(p)) assert.deepEqual(body, b.get(body.id));
  // No post of a block that stands lies in the tile that has not come.
  for (const body of heightfields(p)) {
    const { nx, ny, sx, sy } = body.shape;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const g = enuToGeodetic([body.at[0] - sx / 2 + (i * sx) / (nx - 1), body.at[1] - sy / 2 + (j * sy) / (ny - 1), 0], geo.origin);
        const t = tileForGeodetic(g, 17);
        assert.notEqual(`17/${t.x}/${t.y}`, "17/20950/50649", `${body.id} stands over the tile that has not come`);
      }
  }
  // The description says what it lacks, so the next patch, with the tile, differs from it.
  assert.notEqual(p.description, B.description);
});

/** How often a ray from `o` along `d` crosses a mesh's triangles (Möller–Trumbore), in the body's frame. */
function crossings(m: { vertices: number[]; indices: number[] }, o: [number, number, number], d: [number, number, number]): number {
  let n = 0;
  const v = (i: number): [number, number, number] => [m.vertices[3 * i]!, m.vertices[3 * i + 1]!, m.vertices[3 * i + 2]!];
  const sub = (a: number[], b: number[]) => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
  const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  for (let k = 0; k < m.indices.length; k += 3) {
    const a = v(m.indices[k]!), b = v(m.indices[k + 1]!), c = v(m.indices[k + 2]!);
    const e1 = sub(b, a), e2 = sub(c, a), p = cross(d, e2), det = dot(e1, p);
    if (Math.abs(det) < 1e-12) continue;
    const s = sub(o, a), u = dot(s, p) / det;
    if (u < 0 || u > 1) continue;
    const q = cross(s, e1), w = dot(d, q) / det;
    if (w < 0 || u + w > 1) continue;
    if (dot(e2, q) / det > 0) n++;
  }
  return n;
}
/** A point inside a ring (planar): the middle of its first triangle whose middle is inside and outside every hole. */
function inside(ring: Array<[number, number]>, contains: (p: [number, number]) => boolean): [number, number] {
  for (let i = 1; i + 1 < ring.length; i++)
    for (let j = i + 1; j < ring.length; j++) {
      const p: [number, number] = [(ring[0]![0] + ring[i]![0] + ring[j]![0]) / 3, (ring[0]![1] + ring[i]![1] + ring[j]![1]) / 3];
      if (contains(p)) return p;
    }
  throw new Error("no inside point");
}
const ringIn = (p: [number, number], r: Array<[number, number]>) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i]![1] > p[1] !== r[j]![1] > p[1] && p[0] < ((r[j]![0] - r[i]![0]) * (p[1] - r[i]![1])) / (r[j]![1] - r[i]![1]) + r[i]![0]) c = !c;
  return c;
};
/** A part's rings in a body's frame (ENU less the body's place). */
const ringsOf = (part: BuildingPart, at: number[]) =>
  [part.outline, ...part.holes].map((r) => r.map(([la, lo]) => {
    const q = geodeticToEnu({ latDeg: la, lonDeg: lo, heightM: 0 }, geo.origin);
    return [q[0] - at[0]!, q[1] - at[1]!] as [number, number];
  }));

test("every building is closed: a ray from inside its footprint crosses its walls an odd number of times whichever way it goes", () => {
  const parts = new Map(seated.map((s) => [s.part.id, s]));
  const all = [...meshes(A), ...meshes(B)];
  assert.ok(all.length >= 12, `${all.length} buildings`);
  const names = new Map([...A.buildings, ...B.buildings].map((b) => [b.id, b.part]));
  for (const body of all) {
    const { part } = parts.get(names.get(body.id)!)!;
    const [outer, ...holes] = ringsOf(part, body.at);
    const p = inside(outer!, (q) => ringIn(q, outer!) && !holes.some((h) => ringIn(q, h)));
    const top = part.wallHeightM - part.minHeightM;
    for (let k = 0; k < 12; k++) {
      // Directions off every axis and every wall's run (an irrational turn), level and climbing.
      const a = k * 0.5235987756 + 0.1234567, up = k % 3 === 0 ? 0.3 : 0;
      assert.equal(crossings(body.shape, [p[0], p[1], top / 2], [Math.cos(a), Math.sin(a), up]) % 2, 1, `${body.id}: a ray at ${a.toFixed(2)} rad`);
    }
    // Every face looks out of the solid: a trimesh pushes a body out along its faces' normals, and a face that looked in
    // pushed a walker leaning on a wall into the building (tests/workbench/matrix-walk-ground.test.mjs).
    const v = body.shape.vertices, ix = body.shape.indices, at = (i: number) => [v[3 * i]!, v[3 * i + 1]!, v[3 * i + 2]!];
    for (let t = 0; t < ix.length; t += 3) {
      const a = at(ix[t]!), b = at(ix[t + 1]!), c = at(ix[t + 2]!);
      const e1 = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], e2 = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
      const nrm = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
      const len = Math.hypot(nrm[0]!, nrm[1]!, nrm[2]!);
      if (len < 1e-9) continue;
      const mid = [0, 1, 2].map((k) => (a[k]! + b[k]! + c[k]!) / 3);
      const off = (s: number): [number, number, number] => [mid[0]! + (s * nrm[0]!) / len, mid[1]! + (s * nrm[1]!) / len, mid[2]! + (s * nrm[2]!) / len];
      // A ray off every axis from a point 2 cm out of the face, and from one 2 cm in.
      const d: [number, number, number] = [0.5671, 0.4231, 0.0713];
      assert.equal(crossings(body.shape, off(0.02), d) % 2, 0, `${body.id}: face ${t / 3} looks into the solid`);
      assert.equal(crossings(body.shape, off(-0.02), d) % 2, 1, `${body.id}: face ${t / 3} has the solid behind it`);
    }
    // Outside it, beside a wall, a ray crosses it an even number of times.
    assert.equal(crossings(body.shape, [Math.max(...outer!.map((q) => q[0])) + 1, p[1], top / 2], [1, 0.01, 0]) % 2, 0);
  }
});

test("a building stands on its drawn foot: its seat, the lowest drawn ground under its corners, placed as the view places it", () => {
  const parts = new Map(seated.map((s) => [s.part.id, s]));
  for (const { id, part } of B.buildings) {
    const body = B.bodies.find((b) => b.id === id)!, s = parts.get(part)!;
    const foot = geodeticToEnu({ latDeg: s.part.outline[0]![0], lonDeg: s.part.outline[0]![1], heightM: s.seatM }, geo.origin)[2] + s.part.minHeightM;
    assert.ok(Math.abs(body.at[2] - foot) <= 0.0005, `${id}: its base is at ${body.at[2]} m, the drawn foot at ${foot} m`);
    const zs = (body.shape as { vertices: number[] }).vertices.filter((_, i) => i % 3 === 2);
    assert.ok(Math.abs(Math.max(...zs) - (s.part.wallHeightM - s.part.minHeightM)) < 0.001, `${id}: its cap is at its eaves`);
    // Never above the drawn ground at a corner: no wall hangs over lower ground.
    for (const [la, lo] of s.part.outline) assert.ok(s.seatM <= sample(la, lo)! + 1e-9);
  }
});

test("courtyards are open air: Fort Point's parade ground has walls round it and no cap over it", () => {
  const courts = JSON.parse(fixture("courtyard-buildings.json").toString("utf8")) as { elements: OsmElement[] };
  const parts = osmBuildings(courts).filter((p) => p.holes.length);
  assert.ok(parts.length >= 3);
  // Each set on flat ground at the place's origin's height: what is tested is the shape, not the ground.
  const far = parts.map((part) => ({ part, seatM: 0 }));
  for (const { part } of far) {
    const centre = geodeticToEnu({ latDeg: part.outline[0]![0], lonDeg: part.outline[0]![1], heightM: 0 }, geo.origin);
    const p = groundPatch({ geo, centre: [centre[0], centre[1]], halfM: 300, sample: () => 0, buildings: [{ part, seatM: 0 }] });
    const { id } = p.buildings.find((b) => b.part === part.id)!;
    const body = meshes(p).find((b) => b.id === id)!;
    assert.equal(p.holesFilled, 0);
    const [outer, ...holes] = ringsOf(part, body.at);
    const h = (part.wallHeightM - part.minHeightM) / 2;
    for (const hole of holes) {
      const c = inside(hole, (q) => ringIn(q, hole));
      // In the courtyard: outside the solid. Straight up: open sky.
      assert.equal(crossings(body.shape, [c[0], c[1], h], [0.7071, 0.7071, 0.01]) % 2, 0, `${part.id}: its courtyard is outside it`);
      assert.equal(crossings(body.shape, [c[0], c[1], h], [0.001, 0.002, 1]), 0, `${part.id}: no cap over its courtyard`);
    }
    const q = inside(outer!, (x) => ringIn(x, outer!) && !holes.some((r) => ringIn(x, r)));
    assert.equal(crossings(body.shape, [q[0], q[1], h], [0.001, 0.002, 1]), 1, `${part.id}: the cap over its solid`);
  }
});

// The scene format's validator (world/sim.js `validateSim`) takes a patch's bodies in tests/workbench/matrix-walk-ground.test.mjs.
test("every body has a body id: fixed, a heightfield or a mesh, each id once", () => {
  for (const p of [A, B]) {
    for (const b of p.bodies) assert.match(b.id, /^[a-z0-9][a-z0-9-]{0,47}$/);
    assert.equal(new Set(p.bodies.map((b) => b.id)).size, p.bodies.length);
    assert.ok(p.bodies.every((b) => b.type === "fixed"));
  }
  // A long id (Overture's) is its hash, the same each time; a short one reads as the part.
  assert.equal(buildingBodyId("mg", "way/288340246"), "mg-b-w-288340246");
  const ov = buildingBodyId("mg", "overture/a6b43337-5dae-4d64-83b7-155bf84bfde1");
  assert.match(ov, /^mg-b-[a-z0-9-]+$/);
  assert.ok(ov.length <= 48);
  assert.equal(ov, buildingBodyId("mg", "overture/a6b43337-5dae-4d64-83b7-155bf84bfde1"));
  assert.notEqual(buildingBodyId("mg", "overture/a6b43337-5dae-4d64-83b7-155bf84bfde2"), ov);
});

test("the description is deterministic: the same patch describes and hashes the same, another differs", () => {
  const again = groundPatch({ geo, centre: [-20, 25], sample, buildings: [...seated].reverse() });
  assert.equal(again.description, A.description);
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  assert.equal(sha(again.description), sha(A.description));
  assert.notEqual(sha(B.description), sha(A.description));
  assert.notEqual(groundPatch({ geo, centre: [0, 0], sample, buildings: seated, revision: "17/20950/50648>17/20950/50648#2" }).description, A.description);
});

test("the patch follows a walker without thrashing: a new one 64 m from the centre, the walker then within 32 m of it; new data waits 3 s unless the patch lacks some", () => {
  assert.equal(groundPatchDue(null, [0, 0], "r", 0), "first");
  let held = { centre: patchCentre([5, 5]), revision: "r", builtMs: 0, ready: true };
  // A walk east along y = 10, and back and forth across the trigger line: each build moves the centre, and a step
  // back across where the last build was due does not build again.
  const builds: number[] = [];
  const walk = [...Array.from({ length: 400 }, (_, i) => i * 0.5), ...Array.from({ length: 60 }, (_, i) => 200 - (i % 6))];
  walk.forEach((x, k) => {
    const due = groundPatchDue(held, [x, 10], "r", k * 300);
    if (!due) return;
    assert.equal(due, "edge");
    held = { centre: patchCentre([x, 10]), revision: "r", builtMs: k * 300, ready: true };
    assert.ok(Math.abs(x - held.centre[0]) <= 32 && Math.abs(10 - held.centre[1]) <= 32);
    builds.push(x);
  });
  for (let i = 1; i < builds.length; i++) assert.ok(builds[i]! - builds[i - 1]! >= 32, `builds at ${builds.join(", ")}`);
  assert.ok(builds.length >= 2 && builds.length <= 4, `builds at ${builds.join(", ")}`);
  // Finer ground came: built again, but not within 3 s of the last build.
  const h = { centre: [0, 0] as [number, number], revision: "a", builtMs: 10_000, ready: true };
  assert.equal(groundPatchDue(h, [3, 3], "b", 12_000), null);
  assert.equal(groundPatchDue(h, [3, 3], "b", 13_000), "data");
  assert.equal(groundPatchDue(h, [3, 3], "a", 60_000), null);
  // A patch that waits for a tile is built again as soon as anything comes.
  assert.equal(groundPatchDue({ ...h, ready: false }, [3, 3], "b", 10_001), "data");
  assert.equal(groundPatchDue({ ...h, ready: false }, [3, 3], "a", 10_001), null);
  // The edge does not wait.
  assert.equal(groundPatchDue(h, [65, 3], "a", 10_001), "edge");
  assert.equal(GROUND_PATCH.followM, 64);
});

test("a patch is built in tens of milliseconds: 66,049 posts and the buildings", (t) => {
  const t0 = performance.now();
  const p = groundPatch({ geo, centre: [64, -192], sample, buildings: seated });
  const ms = performance.now() - t0;
  const bytes = JSON.stringify(p.bodies).length;
  t.diagnostic(`built in ${ms.toFixed(1)} ms: ${p.bodies.length} bodies (${heightfields(p).length} blocks, ${meshes(p).length} buildings), ${(bytes / 1024).toFixed(0)} kB as JSON`);
  assert.equal(p.posts, 66_049);
});
