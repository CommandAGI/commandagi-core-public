// A sheet in code dropped over a ball, through the editor's path: the code, the rebuild (whose paint atlas reorders a
// mesh body's vertices), the one compiler and the one engine (docs/formats.md § a 3D document's cloth). bunker's top
// sheet (2026-11-06) failed this three ways: its captured drape was read in the drawn order and written back in the
// grid's, so its triangles joined points a metre apart; undamped, it never came to rest; and its 50 mm cells of a
// shirting creased at every hinge.
// Run: cd packages/applets/3d-design && node --import tsx --test src/sim/drape.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateSim } from "@commandagi/world/sim.js";
import { parseMaterialsCsv } from "@commandagi/3d-core/engineering";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentToSimScene, boundingSphere, type BodyGeom } from "./compile";
import { EngineWorld, ensureRapier } from "./engine-world";
import { openDeclared } from "../ui/model/data-files";
import { rebuild } from "../ui/model/rebuild";
import { renderMeshes } from "../ui/model/render-meshes";

await ensureRapier();
const REPO = new URL("../../../../../", import.meta.url);
const fabrics = parseMaterialsCsv(readFileSync(new URL("working/home+user-commandagi+global/materials/fabrics.csv", REPO), "utf8"), "fabrics.csv");

/** A 1 m sheet of 21 × 21 points (50 mm cells, bunker's) 120 mm over a ball of 200 mm radius, in code. */
function source(fold?: "fabric") {
  const n = 21, P: number[] = [], I: number[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) P.push(-500 + 50 * i, -500 + 50 * j, 520);
  for (let j = 0; j + 1 < n; j++)
    for (let i = 0; i + 1 < n; i++) {
      const a = j * n + i;
      I.push(a, a + 1, a + n + 1, a, a + n + 1, a + n);
    }
  // The ball: a UV sphere of 200 mm at 200 mm.
  const B: number[] = [], BI: number[] = [], R = 200, rings = 16, segs = 24;
  for (let r = 0; r <= rings; r++)
    for (let s = 0; s < segs; s++) {
      const th = (Math.PI * r) / rings, ph = (2 * Math.PI * s) / segs;
      B.push(R * Math.sin(th) * Math.cos(ph), R * Math.sin(th) * Math.sin(ph), 200 + R * Math.cos(th));
    }
  for (let r = 0; r < rings; r++)
    for (let s = 0; s < segs; s++) {
      const a = r * segs + s, b = r * segs + ((s + 1) % segs);
      BI.push(a, a + segs, b + segs, a, b + segs, b);
    }
  return {
    n,
    P,
    text: `export default () => (
  <assembly name="Drape">
    <meshBody id="ball" name="ball" positions={${JSON.stringify(B)}} indices={${JSON.stringify(BI)}} />
    <meshBody id="sheet" name="sheet" positions={${JSON.stringify(P)}} indices={${JSON.stringify(I)}} />
    <slot name="dynamics" value={{ activation: { cloth: "always", rigid: "always" }, bindings: [
      { feature: "sheet", solver: "cloth", material: "COTTON-PLAIN", collide: ["ball"], friction: 0.5 },
      { feature: "ball", solver: "rigid", fixed: true },
    ] }} />
  </assembly>
);
`,
    fold,
  };
}

/** Drop the sheet; its points in its own vertex order (mm) when it rests, the seconds it took, and the drawn order. */
async function drape(fold?: "fabric") {
  const src = source(fold);
  const doc = await openDeclared(runCodeSource({ path: "Drape.3d.tsx", source: src.text, inputs: {}, files: {} }).graph);
  const result = rebuild(doc, null, new Map());
  const geoms: BodyGeom[] = renderMeshes(result).map((body) => {
    const { center, radius } = boundingSphere(body.mesh.positions), own = "sourceVertex" in body.mesh ? body.mesh.sourceVertex : undefined;
    return { featureId: body.featureIds[0]!, bodyId: body.id, center, radius, vertices: new Float32Array(body.mesh.positions), indices: new Uint32Array(body.mesh.indices), isMesh: true, ...(own ? { sourceVertex: own } : {}) };
  });
  const sheet = geoms.find((g) => g.featureId === "sheet")!;
  const compiled = documentToSimScene(doc, geoms, { materials: fabrics, clothSubsteps: 16 });
  const set = (compiled.scene.particles as { cloth: Record<string, unknown> }[])[0]!;
  if (fold) set.cloth.fold = fold;
  validateSim(compiled.scene);
  const world = new EngineWorld(compiled);
  let t = 0, rest = Infinity;
  try {
    for (; t < 12 && rest === Infinity; t += 0.25) {
      world.step(0.25);
      if (world.motion() < 0.002) rest = t;
    }
    const meta = compiled.bodies.find((b) => b.featureId === "sheet")!, x = world.engine.particles[0]!.set.x;
    // Each drawn vertex's particle, then its own vertex of the sheet (sourceVertex): the order the code lays.
    const pts = new Float64Array(3 * src.n * src.n).fill(NaN), own = sheet.sourceVertex!;
    for (let i = 0; i < own.length; i++) {
      const q = meta.vertexMap ? meta.vertexMap[i]! : i;
      for (let d = 0; d < 3; d++) pts[3 * own[i]! + d] = x[3 * q + d]! * 1000;
    }
    return { pts, rest, n: src.n, sheet, P: src.P };
  } finally {
    world.dispose();
  }
}

/** The turn (degrees) between each cell and its neighbour along each row and column of the grid. */
function turns(pts: Float64Array, n: number): number[] {
  const at = (i: number, j: number) => [0, 1, 2].map((d) => pts[3 * (j * n + i) + d]!);
  const normal = (i: number, j: number) => {
    const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1);
    const u = b.map((v, d) => v - a[d]!), v = c.map((w, d) => w - a[d]!);
    const m = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!], l = Math.hypot(...m);
    return m.map((x) => x / l);
  };
  const out: number[] = [];
  for (let j = 0; j + 1 < n; j++)
    for (let i = 0; i + 1 < n; i++) {
      const a = normal(i, j);
      for (const b of [i + 2 < n ? normal(i + 1, j) : null, j + 2 < n ? normal(i, j + 1) : null])
        if (b) out.push((Math.acos(Math.max(-1, Math.min(1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!))) * 180) / Math.PI);
    }
  return out.sort((p, q) => p - q);
}

test("a sheet in code drapes over a ball and rests; its drape reads back in the code's vertex order; it folds, not creases at every cell", async () => {
  const mesh = await drape();
  // The rebuild draws the sheet in its paint atlas's order: each drawn vertex names its own vertex of the code.
  const own = mesh.sheet.sourceVertex!;
  assert.equal(own.length, mesh.sheet.vertices!.length / 3);
  for (let i = 0; i < own.length; i++)
    for (let d = 0; d < 3; d++) assert.equal(mesh.sheet.vertices![3 * i + d], Math.fround(mesh.P[3 * own[i]! + d]!), `drawn vertex ${i} is the code's vertex ${own[i]}`);
  // Read back in that order, every cell is a cell: no edge of the grid is longer than the cloth stretches.
  const n = mesh.n, P = mesh.pts;
  let longest = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = 3 * (j * n + i);
      if (i + 1 < n) longest = Math.max(longest, Math.hypot(P[k + 3]! - P[k]!, P[k + 4]! - P[k + 1]!, P[k + 5]! - P[k + 2]!));
      if (j + 1 < n) longest = Math.max(longest, Math.hypot(P[k + 3 * n]! - P[k]!, P[k + 3 * n + 1]! - P[k + 1]!, P[k + 3 * n + 2]! - P[k + 2]!));
    }
  assert.ok(longest < 55, `the longest edge of the drape read back is ${longest.toFixed(1)} mm (rest 50)`);
  // Damped (the air and the fabric), it comes to rest.
  assert.ok(mesh.rest < 10, `at rest after ${mesh.rest} s`);
  // It lies on the ball: its centre on the ball's top.
  const c = 3 * ((n >> 1) * n + (n >> 1));
  assert.ok(Math.abs(P[c + 2]! - 400) < 40, `its centre at z ${P[c + 2]!.toFixed(0)} mm, on the ball's top (400 mm)`);
  // Its hinges bend no tighter than its cells draw: few cells turn past 30° from the next (11 % on 2026-11-06, where the
  // ball and the folds it hangs in turn them). The fabric's own bending
  // at this mesh (fold: "fabric", a bending length of 13 mm on 50 mm cells) creases at nearly every other cell (46 %).
  const fabric = await drape("fabric");
  const sharp = (t: number[]) => t.filter((x) => x > 30).length / t.length;
  const meshT = turns(mesh.pts, n), fabricT = turns(fabric.pts, n);
  console.log(`cells past 30°: ${(100 * sharp(meshT)).toFixed(1)} % (the fabric's own bending: ${(100 * sharp(fabricT)).toFixed(1)} %); median turn ${meshT[meshT.length >> 1]!.toFixed(1)}° (${fabricT[fabricT.length >> 1]!.toFixed(1)}°); at rest after ${mesh.rest} s (${fabric.rest} s)`);
  assert.ok(sharp(meshT) < 0.2, `${(100 * sharp(meshT)).toFixed(1)} % of the cells turn past 30° from the next`);
  assert.ok(sharp(fabricT) > 2.5 * sharp(meshT), `the fabric's own bending creases more: ${(100 * sharp(fabricT)).toFixed(1)} % against ${(100 * sharp(meshT)).toFixed(1)} %`);
});
