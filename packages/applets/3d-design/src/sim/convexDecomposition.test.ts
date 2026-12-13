// A CONCAVE BODY COLLIDES AS CONVEX PIECES. One hull of a U-bracket fills its gap, so a block set in the gap is pushed
// out of it; the bracket's convex pieces (world/convex.js, bound by compile.ts) leave the gap open and the block rests
// on the bracket's floor. Through the one compiler and the one engine, nothing mocked.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { validateSim } from "@commandagi/world/sim.js";
import { convexDecomposition, decompositionCacheStats } from "@commandagi/world/convex.js";
import { boundingSphere, documentToSimScene, type BodyGeom } from "./compile";
import { EngineWorld, ensureRapier } from "./engine-world";

const doc = { name: "bracket", features: {}, order: [] } as unknown as ThreeDDocument;

/** A closed mesh of the union of grid cells of side `s` (mm) moved by `at`: each cell face with no cell behind it. */
function cells(list: number[][], s: number, at: number[] = [0, 0, 0]) {
  const has = new Set(list.map((c) => c.join())), P: number[] = [], I: number[] = [], V = new Map<string, number>();
  const vid = (c: number[]) => {
    const k = c.join();
    if (!V.has(k)) {
      V.set(k, P.length / 3);
      P.push(c[0]! * s + at[0]!, c[1]! * s + at[1]!, c[2]! * s + at[2]!);
    }
    return V.get(k)!;
  };
  for (const [i, j, k] of list)
    for (const [d, sgn] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]] as const) {
      const nb = [i!, j!, k!];
      nb[d]! += sgn;
      if (has.has(nb.join())) continue;
      const e = (d + 1) % 3, f = (d + 2) % 3, q: number[] = [];
      for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const c = [i!, j!, k!];
        if (sgn > 0) c[d]!++;
        c[e]! += a!;
        c[f]! += b!;
        q.push(vid(c));
      }
      if (sgn > 0) I.push(q[0]!, q[1]!, q[2]!, q[0]!, q[2]!, q[3]!);
      else I.push(q[0]!, q[2]!, q[1]!, q[0]!, q[3]!, q[2]!);
    }
  return { vertices: new Float32Array(P), indices: new Uint32Array(I) };
}

/** A U-bracket 60 × 20 × 40 mm on the ground: a 10 mm floor and two 10 mm arms, the gap 40 mm wide and 30 mm deep. */
const U: number[][] = [];
for (let i = 0; i < 6; i++) for (let j = 0; j < 2; j++) for (let k = 0; k < 4; k++) if (k === 0 || i === 0 || i === 5) U.push([i, j, k]);

const geom = (id: string, mesh: { vertices: Float32Array; indices: Uint32Array }): BodyGeom => {
  const { center, radius } = boundingSphere(mesh.vertices);
  return { featureId: id, bodyId: id, center, radius, ...mesh, isMesh: true };
};

/** The block's centre (mm) is within the gap: between the arms, over the floor, under the arms' tops. */
const inside = ([x, y, z]: number[]) => x! > 10 && x! < 50 && y! > 0 && y! < 20 && z! > 10 && z! < 40;

/** The block's centre (mm) after two seconds of `scene`. */
async function settle(scene: Record<string, unknown>, compiled: ReturnType<typeof documentToSimScene>) {
  await ensureRapier();
  const world = new EngineWorld({ ...compiled, scene: scene as typeof compiled.scene });
  try {
    for (let i = 0; i < 120; i++) world.step(1 / 60);
    const block = world.engine.bodyList.find((b) => b.id === compiled.bodies.find((m) => m.bodyId === "block")!.sceneId)!;
    const p = block.rb.translation();
    return [p.x * 1000, p.y * 1000, p.z * 1000];
  } finally {
    world.dispose();
  }
}

test("a block set in a U-bracket's gap rests on its floor with the bracket's convex pieces, and is pushed out by one hull", async () => {
  const bracket = cells(U, 10);
  // A 16 mm block in the gap, 0.5 mm above the floor (its top 1.5 mm below the arms' tops).
  const block = cells([[0, 0, 0]], 16, [22, 2, 10.5]);
  const compiled = documentToSimScene(doc, [geom("bracket", bracket), geom("block", block)]);
  validateSim(compiled.scene);
  const shape = (compiled.scene.bodies as Array<{ id: string; shape: { type: string; pieces?: number[][][] } }>)[1]!.shape;
  assert.equal(shape.type, "hulls");
  // The pieces: within the budget, and their volume within 3 % of the solid's (24 000 mm³, the closed mesh's own).
  const [c] = compiled.colliders;
  assert.equal(c?.bodyId, "bracket");
  assert.ok(c!.pieces >= 3 && c!.pieces <= 8, `${c!.pieces} pieces`);
  assert.ok(c!.error >= 0 && c!.error < 0.03, `error ${c!.error}`);
  assert.equal(c!.volumeFrom, "mesh");

  const inGap = await settle(compiled.scene, compiled);
  // On the floor: its centre 18 mm up, less the 1 to 2 mm the engine lets the bracket and the block sink (its contact
  // tolerances are a millimetre at the scene's metre scale).
  assert.ok(inGap[2]! > 15 && inGap[2]! < 18.5, `the block's centre is at z ${inGap[2]!.toFixed(2)} mm, not on the floor (18 mm)`);
  assert.ok(inside(inGap), `the block left the gap: ${inGap.map((x) => x.toFixed(1))}`);

  // The same scene with the bracket as one hull of the same points: the hull fills the gap and throws the block out.
  const one = structuredClone(compiled.scene) as unknown as { bodies: Array<{ shape: Record<string, unknown> }> };
  one.bodies[1]!.shape = { type: "hull", points: shape.pieces!.flat() };
  const thrown = await settle(one, compiled);
  assert.ok(!inside(thrown), `one hull kept the block in the gap: ${thrown.map((x) => x.toFixed(1))}`);
});

test("a convex mesh stays one hull; a concave one is decomposed once and found in the cache after, wherever it is placed", () => {
  const box = cells([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0]], 10);
  const d = convexDecomposition(box.vertices, box.indices);
  assert.equal(d.pieces.length, 1);
  assert.equal(d.concave, false);
  const compiledBox = documentToSimScene(doc, [geom("box", box)]);
  assert.equal((compiledBox.scene.bodies as Array<{ shape: { type: string } }>)[1]!.shape.type, "hull");
  assert.deepEqual(compiledBox.colliders, []);

  // A bracket no test has decomposed yet (its own size), then the same bracket moved: the second is a cache hit.
  const first = documentToSimScene(doc, [geom("bracket", cells(U, 11))]);
  const before = decompositionCacheStats();
  const moved = documentToSimScene(doc, [geom("bracket", cells(U, 11, [200, -50, 0]))]);
  assert.equal(first.colliders[0]!.cached, false);
  assert.equal(moved.colliders[0]!.cached, true);
  assert.equal(decompositionCacheStats().hits, before.hits + 1);
  assert.deepEqual((moved.scene.bodies as Array<{ shape: unknown }>)[1]!.shape, (first.scene.bodies as Array<{ shape: unknown }>)[1]!.shape);
});
