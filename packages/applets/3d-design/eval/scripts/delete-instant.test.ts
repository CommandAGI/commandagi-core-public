// A DELETE IN A ROOM OF BOXES AND PLACED MODELS RUNS NOTHING ELSE (owner, 2026-11-21: the 1970s office, 155 features and
// 86 placed models; its first delete took about 4 s). Opened in the editor's store and built by the page's engine: the
// models are drawn by the page and never sent to the kernel (the kernel reads none of them), the delete of an
// independent box runs no other feature (every other one is the feature cache's), and its observe observes and meshes
// no body the delete left as it was. Nothing is mocked but the drive, which is a map of files.
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/delete-instant.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { linkedPartSource } from "@commandagi/app-3d-design/ui/model/linkedPartSource";
import { useStore } from "@commandagi/app-3d-design/ui/store/document";
import { setThreeDPartHost } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

/** A tetrahedron of side `s` mm as an ASCII STL. */
const stl = (s: number) =>
  `solid t\n${[[[0, 0, 0], [s, 0, 0], [0, s, 0]], [[0, 0, 0], [0, 0, s], [s, 0, 0]], [[0, 0, 0], [0, s, 0], [0, 0, s]], [[s, 0, 0], [0, 0, s], [0, s, 0]]]
    .map((t) => `facet normal 0 0 0\nouter loop\n${t.map((v) => `vertex ${v.join(" ")}`).join("\n")}\nendloop\nendfacet`)
    .join("\n")}\nendsolid t\n`;

test("deleting an independent box runs no other feature, observes no other body, and sends the kernel no model", async () => {
  const files: Record<string, string> = { "models/desk.stl": stl(400), "models/chair.stl": stl(200) };
  let doc = newDocument("Office");
  for (let i = 0; i < 20; i++)
    doc = addFeature(doc, { id: `wall-${i}`, name: "wall", type: "box", center: [i * 500, 0, 1350], size: [400, 150, 2700], operation: "new" } as never);
  for (let i = 0; i < 12; i++)
    doc = addFeature(doc, { id: `desk-${i}`, name: "desk", type: "externalPart", fileName: i % 2 ? "models/chair.stl" : "models/desk.stl", importer: "stl", placement: { position: [i * 600, 2000, 0], quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" } as never);
  doc = addFeature(doc, { id: "ceiling", name: "ceiling", type: "box", center: [5000, 0, 2760], size: [11000, 6000, 120], operation: "new" } as never);
  for (let i = 0; i < 6; i++)
    doc = addFeature(doc, { id: `lamp-${i}`, name: "lamp", type: "box", center: [i * 1500, 0, 2650], size: [1200, 300, 100], operation: "new" } as never);

  const e = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });
  const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
  const bytes = (s: string) => new TextEncoder().encode(s);
  const observed: { observation: DocumentObservation & { bodyMs?: Record<string, number>; meshMs?: Record<string, number> }; parts: string[] }[] = [];
  const previous = useStore.getState();
  const clear = setThreeDPartHost({
    resolvePart: linkedPartSource({ readSibling: async (path) => (files[path] !== undefined ? (bytes(files[path]!).buffer as ArrayBuffer) : null) }).resolvePart,
    observe: async (docText, digest, _signal, parts) => {
      const answer = await e.handle("/v1/observe", { inputs: { doc: docFile(docText) }, params: { digest, ...(parts ? { parts } : {}) } });
      assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 400));
      const result = (answer.body as { result: { observation: DocumentObservation } }).result;
      observed.push({ observation: result.observation, parts: Object.keys(parts ?? {}).sort() });
      return result as never;
    },
    placedFiles: {
      read: async (path) => (files[path] !== undefined ? bytes(files[path]!) : null),
      open: async () => {
        throw new Error("no 3D document is placed here");
      },
    },
  });
  useStore.setState({ doc, partGeomCache: new Map(), partLoadIssues: {}, kernel: { gcs: await createNodePlaneGcs() } as never, kernelStatus: "ready", rebuildResult: null, rebuildFailure: null, rebuilding: false, animPreview: null });
  try {
    await useStore.getState().rebuildNow();
    // The models land; the page draws them, and asks the kernel nothing more for them.
    await useStore.getState().loadParts();
    assert.equal(useStore.getState().rebuildResult?.meshBodies.length, 12, "every model is drawn");
    const opened = observed.length;
    for (const o of observed) assert.deepEqual(o.parts, [], "no model goes to the kernel");

    useStore.getState().deleteFeature("ceiling" as never);
    await useStore.getState().rebuildNow();
    assert.equal(observed.length, opened + 1);
    const del = observed.at(-1)!;
    assert.deepEqual(del.parts, [], "the delete sends the kernel no model");
    // A model the kernel was not sent is a placement it waits for (`pending`): it builds nothing for it.
    const ran = Object.keys(useStore.getState().doc.features).filter((id) => !(del.observation.reused ?? []).includes(id));
    assert.deepEqual(ran.filter((id) => !id.startsWith("desk-")), [], "every other box is the feature cache's: none runs");
    assert.deepEqual(del.observation.bodyMs ?? {}, {}, "no body the delete left is observed again");
    assert.deepEqual(del.observation.meshMs ?? {}, {}, "nor meshed");
    const s = useStore.getState();
    assert.equal(s.rebuildResult?.meshes.length, 26);
    assert.equal(s.rebuildResult?.meshBodies.length, 12, "the models are still drawn");
    assert.deepEqual(s.rebuildResult?.errors, {}, "a model the kernel was not sent is no failure on the page");
    assert.equal(s.rebuildFailure, null);
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});
