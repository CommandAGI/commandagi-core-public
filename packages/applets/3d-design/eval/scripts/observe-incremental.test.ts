// AN OBSERVE OBSERVES ONLY THE BODIES THAT CHANGED (eval/src/engine.ts `observe`). Deleting the ceiling of the 1970s
// office (owner, 2026-11-21) replayed its 68 boxes from the feature cache, and then observed every one again (faces,
// edges, vertices, masses, triangles): about 0.8 s of the kernel worker for bodies that were the same shapes. A body
// that is a kept state of the feature cache the last observe of the same document observed is that observation, and
// its triangles that encoding. The answer is the one a cold engine gives, timings aside. Real kernel; nothing mocked.
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/observe-incremental.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument, removeFeature } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
type Result = { observation: DocumentObservation & { bodyMs?: Record<string, number>; meshMs?: Record<string, number> }; meshes: { id: string }[]; meshTris: number };

/** The answer without what says how long it took or what was reused. */
const timeless = (r: Result) => {
  const { rebuildMs: _r, featureMs: _f, bodyMs: _b, meshMs: _m, reused: _u, digest: _d, cached: _c, ...rest } = r.observation as unknown as Record<string, unknown>;
  return { observation: rest, meshes: r.meshes, meshTris: r.meshTris };
};

test("a delete observes and meshes only the bodies that changed, and answers as a cold engine does", async () => {
  const occt = await loadOcct(), gcs = await createNodePlaneGcs();
  let doc = newDocument("Room");
  for (let i = 0; i < 24; i++)
    doc = addFeature(doc, { id: `box-${i}`, name: `box ${i}`, type: "box", center: [i * 300, 0, 50], size: [200, 200, 100], operation: "new" } as never);
  // A body that reads another: a hole cut in box-20. Deleting box-3 leaves it as it was too.
  doc = addFeature(doc, { id: "hole", name: "hole", type: "cylinder", center: [6000, 0, -10], axis: [0, 0, 1], radius: 20, height: 200, operation: "cut", consumes: ["box-20"] } as never);
  const ask = async (e: ReturnType<typeof createEngine>, d: typeof doc, digest: string) => {
    const a = await e.handle("/v1/observe", { inputs: { doc: docFile(serializeDocument(d)) }, params: { digest, materials: [] } });
    assert.equal(a.status, 200, JSON.stringify(a.body).slice(0, 300));
    return a.body.result as Result;
  };
  const warm = createEngine({ occt, gcs, build: "test" });
  const first = await ask(warm, doc, "a");
  assert.equal(Object.keys(first.observation.bodyMs ?? {}).length, 24, "the open observes every body");
  const edited = removeFeature(doc, "box-3");
  const after = await ask(warm, edited, "b");
  // The hole's step reads box-20 alone (the feature cache keys it by the body it names), so it is replayed too: every
  // box is the kept state it was, and none is observed or meshed again.
  assert.deepEqual(Object.keys(after.observation.bodyMs ?? {}), [], "no body the delete left as it was is observed again");
  assert.deepEqual(Object.keys(after.observation.meshMs ?? {}), [], "nor meshed");
  assert.equal(after.observation.bodies.length, 23);
  const cold = await ask(createEngine({ occt, gcs, build: "test" }), edited, "c");
  assert.deepEqual(timeless(after), timeless(cold));
  // The same body moved is a new shape: observed again, and its mass and box where it now is.
  const moved = { ...edited, features: { ...edited.features, "box-7": { ...edited.features["box-7"]!, center: [7 * 300, 500, 50] } as never } };
  const again = await ask(warm, moved, "d");
  assert.deepEqual(Object.keys(again.observation.bodyMs ?? {}).sort(), ["box-7"], "the moved box alone: the cut names another");
  assert.deepEqual(timeless(again), timeless(await ask(createEngine({ occt, gcs, build: "test" }), moved, "e")));
});
