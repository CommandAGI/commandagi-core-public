// A perforated plate of about a thousand holes, as a pattern of one sketched hole and as one sketch of every circle
// (./many-holes.ts): the cut is one boolean of all the holes, the two holed faces are triangulated by the kernel's own
// planar triangulation (none left to OpenCascade's mesher, which is quadratic in their points), and the drawing is
// closed. Counts, not the clock: at 5000 holes the mesh took 49 s before 2026-11-08 and 15 s after (docs/verification.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { planarFaceCounts } from "@commandagi/app-3d-design/ui/kernel/occ/planar-mesh";
import { getKernel } from "../src/kernel.js";
import { observeRebuilt } from "../src/observe-core.js";
import { manyHoles, grid, plateSize, RADIUS, THICKNESS, type Form } from "./many-holes.js";

const N = 1000;

async function build(form: Form) {
  const kernel = await getKernel();
  const slots = kernel.occ as never as Record<string, (...a: unknown[]) => unknown>;
  const names = ["cut", "cutMultiple", "fuse", "fuseMultiple"];
  const calls: Record<string, number> = {};
  for (const name of names) {
    const f = slots[name]!;
    slots[name] = (...a: unknown[]) => ((calls[name] = (calls[name] ?? 0) + 1), f.apply(kernel.occ, a));
  }
  try {
    const doc = documentOfGraph(runCodeSource({ path: "Panel.3d.tsx", source: manyHoles(N, form), inputs: {} }).graph);
    const result = rebuild(doc, kernel as never);
    assert.deepEqual(result.errors, {});
    const booleans = { ...calls };
    const before = { ...planarFaceCounts };
    const seen = observeRebuilt(doc, result);
    const planar = { triangulated: planarFaceCounts.triangulated - before.triangulated, refused: planarFaceCounts.refused - before.refused };
    return { volume: kernel.occ.getVolume(result.bodies[0]!.shape as never), faces: seen.observation.bodies[0]!.faces!.length, mesh: result.meshes[0]!.mesh, booleans, planar };
  } finally {
    for (const name of names) delete slots[name];
  }
}

/** Edges not met once the other way, with equal points as one vertex, and the volume the triangles hold. */
function closure({ positions: p, indices }: { positions: Float32Array; indices: Uint32Array }) {
  const ids = new Map<string, number>();
  const id = (i: number) => {
    const key = `${p[i * 3]},${p[i * 3 + 1]},${p[i * 3 + 2]}`;
    let v = ids.get(key);
    if (v === undefined) ids.set(key, (v = ids.size));
    return v;
  };
  const edges = new Map<string, number>();
  let volume = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    const [ia, ib, ic] = [id(a), id(b), id(c)];
    for (const [s, e] of [[ia, ib], [ib, ic], [ic, ia]] as const) edges.set(`${s}>${e}`, (edges.get(`${s}>${e}`) ?? 0) + 1);
    const ax = p[a * 3]!, ay = p[a * 3 + 1]!, az = p[a * 3 + 2]!;
    const bx = p[b * 3]!, by = p[b * 3 + 1]!, bz = p[b * 3 + 2]!;
    const cx = p[c * 3]!, cy = p[c * 3 + 1]!, cz = p[c * 3 + 2]!;
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  let open = 0;
  for (const [key, count] of edges) {
    const [s, e] = key.split(">");
    if (count !== 1 || edges.get(`${e}>${s}`) !== 1) open++;
  }
  return { open, volume };
}

test("a plate of a thousand holes is one cut, its holed faces are triangulated by the kernel, and its drawing is closed", { timeout: 300_000 }, async () => {
  const { cols, rows } = grid(N);
  const { w, d } = plateSize(N);
  const exact = w * d * THICKNESS - cols * rows * Math.PI * RADIUS ** 2 * THICKNESS;
  const pattern = await build("pattern");
  const sketch = await build("sketch");
  // The seed's own cut, then one cut of every other instance; the sketch's circles are one tool, fused once.
  assert.deepEqual(pattern.booleans, { cut: 1, cutMultiple: 1 });
  assert.deepEqual(sketch.booleans, { fuseMultiple: 1, cut: 1 });
  for (const [form, built] of Object.entries({ pattern, sketch })) {
    assert.ok(Math.abs(built.volume - exact) < 1e-6 * exact, `${form}: volume ${built.volume}, not ${exact}`);
    // The top and the bottom: each of more than 32 edges, so each is triangulated here, and neither is refused.
    assert.deepEqual(built.planar, { triangulated: 2, refused: 0 }, form);
    // The plate's 6 faces and one wall per hole.
    assert.equal(built.faces, 6 + cols * rows, form);
    const { open, volume } = closure(built.mesh);
    assert.equal(open, 0, `${form}: every edge of the drawing is shared by two triangles, one each way`);
    // Each hole is a polygon inside its circle, so the drawing holds a little more than the part.
    assert.ok(volume > built.volume && volume < built.volume * 1.01, `${form}: the drawing's volume ${volume} beside the part's ${built.volume}`);
  }
  // Two ways to write one part: the same part.
  assert.ok(Math.abs(pattern.volume - sketch.volume) < 1e-6 * exact);
  assert.equal(pattern.mesh.indices.length, sketch.mesh.indices.length);
});
