import test from "node:test";
import assert from "node:assert/strict";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { decodeAnswer, encodeAnswer, encodeBuild } from "@commandagi/3d-core/build-binary";
import { encodeMesh } from "@commandagi/3d-core/mesh-transfer";
import { rebuild, type LoadedPart } from "./rebuild";
import { decodeOffThread, listenForUnwraps } from "./mesh-off-thread";
import type { MeshAsk } from "./mesh-worker";

// The real worker module (`./mesh-worker.ts`) behind a stand-in for the browser's Worker: Node has none. What the page
// posts reaches the module's handler on a later turn, and what the module posts back reaches the page's `onmessage`.
const asks: MeshAsk[] = [];
const worker = {
  onmessage: null as ((e: { data: unknown }) => void) | null,
  onerror: null,
  postMessage(ask: MeshAsk) {
    asks.push(ask);
    setTimeout(() => handler!({ data: ask }));
  },
  terminate() {},
};
(globalThis as { self?: unknown }).self = { postMessage: (data: unknown) => worker.onmessage!({ data }), onmessage: null };
await import("./mesh-worker");
const handler = (globalThis as unknown as { self: { onmessage: (e: { data: unknown }) => void } }).self.onmessage;
let drawAgain: () => void = () => {};
listenForUnwraps(() => drawAgain(), () => worker as unknown as Worker);

test("a placed mesh file's atlas is made in the worker, and the pane draws again with it", async () => {
  const lamp: ExternalPartRef = { id: "lamp", name: "Lamp", type: "externalPart", fileName: "lamp.glb", operation: "new", placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 } };
  const doc = addFeature(newDocument(), lamp);
  // A tetrahedron: four faces that do not all face one way, so its unwrap has charts and seams.
  const mesh: LoadedPart = {
    kind: "mesh",
    positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]),
    normals: new Float32Array(12),
    indices: new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]),
  };
  const parts = new Map([[linkedModelCacheKey(lamp), mesh]]);
  const drawn = new Promise<void>((resolve) => (drawAgain = resolve));

  const first = rebuild(doc, null, parts).meshBodies[0]!;
  assert.equal(asks.length, 1, "the unwrap went to the worker");
  assert.ok(first.uv.every((u) => u === 0), "the page did not unwrap: the body is drawn with an empty atlas meanwhile");
  assert.equal(first.positions.length, 12, "and unsplit");
  const sent = asks[0] as Extract<MeshAsk, { unwrap: string }>;
  assert.notEqual(sent.positions, first.positions, "the worker was sent a copy: the drawn arrays stay the page's");

  rebuild(doc, null, parts);
  assert.equal(asks.length, 1, "a body asked for is not asked again while the worker makes it");
  await drawn;
  const second = rebuild(doc, null, parts).meshBodies[0]!;
  assert.ok(second.uv.some((u) => u !== 0), "the next draw wears the worker's atlas");
  assert.ok(second.positions.length > 12, "split at its seams, as the page's own unwrap splits it");
  assert.equal(asks.length, 1);
});

test("a share door's build is decoded in the worker, and the caller keeps its bytes", async () => {
  const box = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  const observation = { documentId: "doc", digest: "d", rebuildMs: 1, errors: {}, bodies: [] };
  const bytes = encodeAnswer([], encodeBuild({ observation, meshes: [encodeMesh("a", box)], meshTris: 1 }));
  const before = asks.length;
  const decoded = await decodeOffThread(bytes);
  assert.equal(asks.length, before + 1, "decoded there");
  assert.ok(bytes.byteLength > 0, "a copy moved: the caller's bytes are not emptied");
  assert.deepEqual(decoded.meshes.map((m) => [...m.indices]), decodeAnswer(bytes).meshes.map((m) => [...m.indices]));
});
