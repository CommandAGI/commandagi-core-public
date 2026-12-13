// A DELETE OF A BODY NOTHING READS, END TO END ON THE PAGE'S PATH (owner, 2026-11-21: the 1970s office, 155 features,
// 86 placed models). The page's own engine (../src/engine.ts, what its kernel workers run) builds the document; the page
// rebuilds over its answer (`rebuildFromObservation`) with the placed models it decoded; the edit is drawn at once from
// that build (`provisionalResult`); then the engine builds the edit and the page rebuilds over it again. It fails when:
//   - the engine runs any feature but the deleted one's neighbours again (its feature cache answers every other one);
//   - the page's provisional draw is not there, or copies another body's arrays;
//   - the build of the edit gives another body triangles or inputs other than the ones its view was made from, so the
//     viewport would make that view again and upload it (`ui/ui/viewKeep.ts`, what `Viewport.drawResult` keeps by);
//   - a placed model holds vertices of its own instead of being an instance of its file's.
// Real kernel; nothing mocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import * as THREE from "three";
import { newDocument, removeFeature } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { rebuildFromObservation } from "@commandagi/app-3d-design/ui/model/rebuild-thin";
import { provisionalResult } from "@commandagi/app-3d-design/ui/model/provisional";
import type { LoadedPart, RebuildResult } from "@commandagi/app-3d-design/ui/model/rebuild";
import { meshViewInputs, sameInputs, sameTriangles } from "@commandagi/app-3d-design/ui/ui/viewKeep";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });

/** A room of boxes and a desk file placed `placements` times, every feature a body of its own (as the offices are). */
function room(boxes: number, placements: number): ThreeDDocument {
  const doc = newDocument("Room");
  const features: Record<string, Feature> = {};
  for (let i = 0; i < boxes; i++)
    features[`wall-${i}`] = { id: `wall-${i}`, type: "box", name: "wall", center: [i * 600, 0, 1350], size: [500, 150, 2700], operation: "new" } as unknown as Feature;
  for (let i = 0; i < placements; i++)
    features[`desk-${i}`] = {
      id: `desk-${i}`, type: "externalPart", name: "desk", fileName: "desk.glb", importer: "glb", operation: "new",
      placement: { position: [i * 1000, 2000, 0], quaternion: [0, 0, Math.sin(i / 4), Math.cos(i / 4)], scale: 1 },
    } as unknown as Feature;
  return { ...doc, features };
}

test("a delete of an independent body runs no other feature, is drawn at once, and makes no other body's view again", async () => {
  const gcs = await createNodePlaneGcs();
  const engine = createEngine({ occt: await loadOcct(), gcs, build: "delete-keeps-views" });
  const box = new THREE.BoxGeometry(1600, 800, 750, 4, 4, 4);
  const desk: LoadedPart = { kind: "mesh", positions: box.getAttribute("position").array as Float32Array, normals: box.getAttribute("normal").array as Float32Array, indices: Uint32Array.from(box.getIndex()!.array) };
  const doc = room(24, 12);
  const parts = new Map<string, LoadedPart>([[linkedModelCacheKey(doc.features["desk-0"] as never), desk]]);
  // The page's own placed models are drawn by the page: the kernel is sent none of them (`rebuildNow`).
  const observe = async (d: ThreeDDocument) => {
    const answer = await engine.handle("/v1/observe", { inputs: { doc: docFile(serializeDocument(d)) }, params: { digest: "d" } });
    assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300));
    const result = structuredClone((answer.body as { result: { observation: never; meshes: never[] } }).result);
    return { observation: result.observation as { reused?: string[]; featureMs?: Record<string, number> }, page: rebuildFromObservation(d, result.observation, result.meshes, gcs, parts) as RebuildResult };
  };
  const before = (await observe(doc)).page;
  for (const m of before.meshBodies) assert.ok(m.instance, `${m.id} is an instance of its file`);
  assert.equal(new Set(before.meshBodies.map((m) => m.instance!.positions)).size, 1, "one set of vertices for the 12 placements");

  for (const gone of ["wall-7", "desk-5"]) {
    const after = removeFeature(doc, gone);
    // Drawn at once, from the build on screen: every other body is the same arrays.
    const draw = provisionalResult(doc, after, before);
    assert.ok(draw, `${gone}'s delete is drawn before its build`);
    const drawn = draw.result;
    assert.ok(!drawn.meshes.some((m) => m.featureIds.includes(gone)) && !drawn.meshBodies.some((m) => m.featureId === gone), `${gone} is gone`);
    for (const m of drawn.meshes) assert.equal(m, before.meshes.find((b) => b.id === m.id), `${m.id} keeps its triangles`);
    for (const m of drawn.meshBodies) assert.equal(m, before.meshBodies.find((b) => b.id === m.id), `${m.id} keeps its arrays`);

    // Its build: no other feature runs, and every other body's view is kept.
    const built = await observe(after);
    const ran = Object.keys(built.observation.featureMs ?? {}).filter((id) => !(built.observation.reused ?? []).includes(id));
    assert.deepEqual(ran.filter((id) => after.features[id]?.type === "box"), [], `deleting ${gone} ran no other box`);
    assert.equal(built.page.meshes.length, drawn.meshes.length);
    for (const m of built.page.meshes) assert.ok(sameTriangles(before.meshes.find((b) => b.id === m.id)?.mesh, m.mesh), `${m.id}'s view is kept (its triangles are the same)`);
    const look = { explicit: null, cloth: false, ownVertices: false };
    for (const m of built.page.meshBodies) {
      const was = before.meshBodies.find((b) => b.id === m.id)!;
      assert.ok(sameInputs(meshViewInputs(was, look), meshViewInputs(m, look)), `${m.id}'s view is kept (the same file arrays and look)`);
    }
  }
});
