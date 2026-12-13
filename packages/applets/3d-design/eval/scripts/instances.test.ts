// A FILE PLACED MANY TIMES IS IMPORTED, MESHED AND OBSERVED ONCE (src/ui/model/instances.ts), AND EACH BODY READS AS IF
// IT WERE MEASURED ITSELF. The exocortex helmet places 63 files as 417 bodies; the page drew it after minutes because
// every placement imported, meshed and observed its file again. Here: a STEP block placed four times (turned, moved,
// and inside a placed 3D document placed twice), each body's moved observation (its box too) held to the observation of
// its own shape, on the real kernel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { observeBody } from "@commandagi/app-3d-design/ui/model/observe";
import { exportDocument } from "../src/kernel-ops.js";
import { rebuildDocument } from "../src/rebuilds.js";
import { observeRebuilt } from "../src/observe-core.js";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { rebuildFromObservation } from "@commandagi/app-3d-design/ui/model/rebuild-thin";

const block = async () => {
  const doc = addFeature(newDocument("Block"), { id: "block", name: "Block", type: "box", center: [0, 0, 2], size: [20, 10, 4], operation: "new" } as never);
  return (await exportDocument({ docText: serializeDocument(doc), format: "step" })).content as string;
};
const turned = (deg: number) => [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)];
const placement = (id: string, file: string, at: number[], q: number[]) => ({
  id, name: id, type: "externalPart", fileName: file, importer: file.endsWith(".step") ? "step" : "3d", operation: "new",
  placement: { position: at, quaternion: q, scale: 1 },
});

test("a placed file's bodies are observed once per file and each reads as its own shape measured", async () => {
  const step = await block();
  let pair = newDocument("Pair");
  pair = addFeature(pair, placement("a", "block.step", [0, 0, 0], turned(30)) as never);
  pair = addFeature(pair, placement("b", "block.step", [50, 0, 0], [0, 0, 0, 1]) as never);
  let doc = newDocument("Room");
  doc = addFeature(doc, placement("one", "block.step", [10, 20, 30], turned(90)) as never);
  doc = addFeature(doc, placement("two", "block.step", [-40, 7, 3], [0, 0, 0, 1]) as never);
  doc = addFeature(doc, placement("p1", "Pair.3d.tsx", [0, 100, 0], turned(45)) as never);
  doc = addFeature(doc, placement("p2", "Pair.3d.tsx", [0, -100, 5], [0, 0, 0, 1]) as never);
  const parts = { "step:name:block.step": { format: "step" as const, data: step }, "3d:name:Pair.3d.tsx": { docText: serializeDocument(pair) } };
  const { result } = await rebuildDocument(serializeDocument(doc), parts);
  assert.deepEqual(result.errors, {});
  assert.equal(result.meshes.length, 6);
  assert.equal(new Set(result.meshes.map((m) => m.instance?.source)).size, 1, "six bodies, one source");
  const { observation } = observeRebuilt(doc, result, { meshes: true });
  const near = (a: number[], b: number[], what: string) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) < 1e-6, `${what}: ${a} against ${b}`));
  for (const m of result.meshes) {
    const own = observeBody(result.occ, m.id, m.shape, m.featureIds as string[], m.mesh);
    const moved = observation.bodies.find((b) => b.id === m.id)!;
    assert.ok(Math.abs(moved.mass.volume - own.mass.volume) < 1e-6 * own.mass.volume, m.id);
    near(moved.mass.centerOfMass, own.mass.centerOfMass, `${m.id} centre of mass`);
    // A body only moved (b in p2, "two") takes its source's box moved; a turned one has the kernel's box of its shape.
    near(moved.bounds.min, own.bounds.min, `${m.id} box`);
    near(moved.bounds.max, own.bounds.max, `${m.id} box`);
    assert.equal(moved.faces.length, own.faces.length);
    own.faces.forEach((f, i) => {
      near(moved.faces[i]!.center, f.center, `${m.id} face ${i}`);
      near(moved.faces[i]!.normal, f.normal, `${m.id} face ${i} normal`);
      assert.equal(moved.faces[i]!.triStart, f.triStart);
    });
    own.vertices.forEach((v, i) => near(moved.vertices[i]!.position, v.position, `${m.id} vertex ${i}`));
    own.edges.forEach((e, i) => near(moved.edges[i]!.midpoint, e.midpoint, `${m.id} edge ${i}`));
    near(Array.from(m.mesh.positions.slice(0, 9)), Array.from(result.occ.mesh(m.shape, 0.1).positions.slice(0, 9)), `${m.id} triangles`);
  }
});

// A factory hall places a few members thousands of times (Factory C: 16,432 bodies, owner 2026-11-21): answered body by
// body, every copy's faces, edges and triangles were sent, decoded and drawn on their own. Asked with `instances`, the
// answer holds each source once and each copy as its motion; the page's payload kernel answers every query of a copy
// as the full answer does, and its drawn triangles are the source's with the copy's motion.
test("an answer of instances holds each source once and reads, body by body, as the full answer", async () => {
  const step = await block();
  let pair = newDocument("Pair");
  pair = addFeature(pair, placement("a", "block.step", [0, 0, 0], turned(30)) as never);
  pair = addFeature(pair, placement("b", "block.step", [50, 0, 0], [0, 0, 0, 1]) as never);
  let doc = newDocument("Room");
  doc = addFeature(doc, placement("one", "block.step", [10, 20, 30], turned(90)) as never);
  doc = addFeature(doc, placement("p1", "Pair.3d.tsx", [0, 100, 0], turned(45)) as never);
  doc = addFeature(doc, placement("p2", "Pair.3d.tsx", [0, -100, 5], [0, 0, 0, 1]) as never);
  doc = addFeature(doc, { id: "slab", name: "Slab", type: "box", center: [0, 0, -5], size: [300, 300, 10], operation: "new" } as never);
  const parts = { "step:name:block.step": { format: "step" as const, data: step }, "3d:name:Pair.3d.tsx": { docText: serializeDocument(pair) } };
  const { result } = await rebuildDocument(serializeDocument(doc), parts);
  assert.deepEqual(result.errors, {});
  const full = observeRebuilt(doc, result, { meshes: true });
  const compact = observeRebuilt(doc, result, { meshes: true, instances: true });
  const copies = compact.observation.bodies.filter((b) => b.instance);
  assert.equal(copies.length, 5, "the five placed blocks are copies");
  assert.equal(Object.keys(compact.observation.sources ?? {}).length, 1, "of one source");
  for (const c of copies) assert.deepEqual([c.faces.length, c.edges.length, c.vertices.length], [0, 0, 0], `${c.id} carries no topology of its own`);
  assert.equal(compact.meshes.length, 2, "the slab's triangles and the source's, once");
  // The page reads the compact answer as it reads the full one.
  const gcs = await createNodePlaneGcs();
  const page = (o: typeof full) => rebuildFromObservation(doc, structuredClone(o.observation), structuredClone(o.meshes), gcs, new Map());
  const a = page(full), b = page(compact);
  assert.deepEqual(b.meshes.map((m) => m.id), a.meshes.map((m) => m.id));
  const near = (x: ArrayLike<number>, y: ArrayLike<number>, what: string) => {
    assert.equal(x.length, y.length, what);
    for (let i = 0; i < x.length; i++) assert.ok(Math.abs(x[i]! - y[i]!) < 1e-3, `${what} [${i}]: ${x[i]} against ${y[i]}`);
  };
  for (const [i, m] of b.meshes.entries()) {
    const own = a.meshes[i]!;
    near(m.mesh.positions, own.mesh.positions, `${m.id} triangles`);
    if (m.drawn) assert.equal(m.drawn.mesh, b.meshes.find((x) => x.drawn)!.drawn!.mesh, "copies draw one source's triangles");
    const fa = a.occ.getFaces(a.bodies[i]!.shape), fb = b.occ.getFaces(b.bodies[i]!.shape);
    assert.equal(fb.length, fa.length, `${m.id} faces`);
    fa.forEach((f, k) => near(b.occ.faceCenter(fb[k]!), a.occ.faceCenter(f), `${m.id} face ${k}`));
    near(b.occ.getBoundingBox(b.bodies[i]!.shape).min, a.occ.getBoundingBox(a.bodies[i]!.shape).min, `${m.id} box`);
    const ea = a.occ.getEdges(a.bodies[i]!.shape), eb = b.occ.getEdges(b.bodies[i]!.shape);
    ea.forEach((e, k) => near(b.occ.edgeMidpoint(eb[k]!), a.occ.edgeMidpoint(e), `${m.id} edge ${k}`));
  }
});
