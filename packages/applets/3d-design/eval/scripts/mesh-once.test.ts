// A PLACED MESH IS SENT TO A KERNEL WORKER ONCE (packages/appkit/workbench/page-kernel.js `sendable`). The page named a
// mesh by its bytes in every observe: an assembly whose rod is held on a model copied every model's base64 into the
// worker at each edit (2026-11-21). The engine keeps what it was sent, by sha256, and a request that names a mesh by its
// sha256 alone builds as the one that sent it; an engine that does not have it says which it needs (409 need_parts).
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/mesh-once.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { encodeMesh } from "@commandagi/3d-core/mesh-transfer";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });

test("a mesh sent once is named by its sha256 after; an engine without it asks for it", async () => {
  const occt = await loadOcct(), gcs = await createNodePlaneGcs();
  const scalp = { id: "scalp", name: "Scalp", type: "externalPart", fileName: "scalp.stl", importer: "stl", placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" };
  let doc = addFeature(newDocument("Head"), { id: "base", name: "Base", type: "box", center: [0, 0, -5], size: [40, 40, 10], operation: "new" } as never);
  doc = addFeature(doc, scalp as never);
  doc = addFeature(doc, { id: "hair", name: "Hair", type: "rod", points: [[1, 1, 1], [1, 1, 8]], section: { d: 0.07 }, from: { body: "mesh_scalp", hold: "solder" } } as never);
  const key = linkedModelCacheKey(scalp as never);
  const arrays = { positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]), normals: new Float32Array(12), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]) };
  const whole = { format: "mesh", mesh: encodeMesh(key, arrays), sha256: "f".repeat(64) };
  const named = { format: "mesh", sha256: whole.sha256 };
  const text = serializeDocument(doc);
  const ask = (e: ReturnType<typeof createEngine>, part: object, digest: string) =>
    e.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest, parts: { [key]: part } } });

  const e = createEngine({ occt, gcs, build: "test" });
  const sent = await ask(e, whole, "a");
  assert.equal(sent.status, 200, JSON.stringify(sent.body).slice(0, 300));
  const again = await ask(e, named, "b");
  assert.equal(again.status, 200, JSON.stringify(again.body).slice(0, 300));
  const errors = (a: typeof sent) => (a.body.result as { observation: { errors: Record<string, string> } }).observation.errors;
  assert.deepEqual(errors(again), errors(sent));
  assert.equal(errors(again).hair, undefined, "the rod is held on the mesh named by its sha256");

  const fresh = createEngine({ occt, gcs, build: "test" });
  const lacking = await ask(fresh, { format: "mesh", sha256: "e".repeat(64) }, "c");
  assert.equal(lacking.status, 409);
  assert.deepEqual(lacking.body.need, ["e".repeat(64)]);
  assert.equal(lacking.body.error, "need_parts");
});
