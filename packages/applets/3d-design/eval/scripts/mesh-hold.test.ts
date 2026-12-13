// A PLACED MESH AND A ROD HELD ON IT, OPENED IN THE EDITOR'S STORE AND BUILT BY THE PAGE'S KERNEL (src/engine.ts). The
// exocortex helmet places its scalp as a mesh (a GLB the page decodes) and holds its hair on `mesh_scalp`. The page asked
// for the build before it had decoded the mesh and never sent it after, so every build of the helmet said "failed":
// "scalp: linked part geometry not loaded yet" and "hair: its end is held on body mesh_scalp, which is no body here".
// Here the first build waits for the mesh ("pending", not "failed"), the page sends the mesh once it is decoded, and the
// next build is whole, with the hair held on the scalp. Nothing is mocked but the drive, which is a map of files.
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/mesh-hold.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { linkedPartSource } from "@commandagi/app-3d-design/ui/model/linkedPartSource";
import { useStore } from "@commandagi/app-3d-design/ui/store/document";
import { setThreeDPartHost } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { createEngine } from "../src/engine.js";
import { exportDocument } from "../src/kernel-ops.js";
import { loadOcct } from "../src/occ.js";

/** A tetrahedron of side `s` mm as an ASCII STL. */
const stl = (s: number) =>
  `solid t\n${[[[0, 0, 0], [s, 0, 0], [0, s, 0]], [[0, 0, 0], [0, 0, s], [s, 0, 0]], [[0, 0, 0], [0, s, 0], [0, 0, s]], [[s, 0, 0], [0, 0, s], [0, s, 0]]]
    .map((t) => `facet normal 0 0 0\nouter loop\n${t.map((v) => `vertex ${v.join(" ")}`).join("\n")}\nendloop\nendfacet`)
    .join("\n")}\nendsolid t\n`;
const placement = (x = 0) => ({ position: [x, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 });

test("a rod held on a placed mesh waits for the mesh, and the build is whole once the page has decoded it", async () => {
  const shell = addFeature(newDocument("Shell"), { id: "shell", name: "Shell", type: "box", center: [0, 0, 1], size: [40, 40, 2], operation: "new" } as never);
  const files: Record<string, string> = {
    "models/shell.step": (await exportDocument({ docText: serializeDocument(shell), format: "step" })).content,
    "models/scalp.stl": stl(10),
  };
  let doc = newDocument("Head");
  doc = addFeature(doc, { id: "shell", name: "Shell", type: "externalPart", fileName: "models/shell.step", importer: "step", placement: placement(50), operation: "new" } as never);
  doc = addFeature(doc, { id: "scalp", name: "Scalp", type: "externalPart", fileName: "models/scalp.stl", importer: "stl", placement: placement(), operation: "new" } as never);
  doc = addFeature(doc, { id: "hair", name: "Hair", type: "rod", points: [[1, 1, 1], [1, 1, 8], [2, 1, 14]], section: { d: 0.07 }, from: { body: "mesh_scalp", hold: "solder" } } as never);

  const e = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });
  const bytes = (s: string) => new TextEncoder().encode(s);
  const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
  const observed: { observation: DocumentObservation; parts: string[] }[] = [];
  const previous = useStore.getState();
  const clear = setThreeDPartHost({
    resolvePart: linkedPartSource({ readSibling: async (path) => (files[path] !== undefined ? (bytes(files[path]!).buffer as ArrayBuffer) : null) }).resolvePart,
    observe: async (docText, digest, _signal, parts) => {
      const answer = await e.handle("/v1/observe", { inputs: { doc: docFile(docText) }, params: { digest, ...(parts ? { parts } : {}) } });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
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
  useStore.setState({
    doc,
    partGeomCache: new Map(),
    partLoadIssues: {},
    kernel: { gcs: await createNodePlaneGcs() } as never,
    kernelStatus: "ready",
    rebuildResult: null,
    rebuildFailure: null,
    rebuilding: false,
    animPreview: null,
  });
  try {
    // The page asks for the build before it has decoded the mesh (it opens the document, then loads its parts).
    await useStore.getState().rebuildNow();
    const first = observed.at(-1)!;
    assert.deepEqual(first.parts, ["step:name:models/shell.step"], "the mesh is not decoded yet, so it is not sent");
    assert.equal(first.observation.status, "pending", "a placed file not loaded yet is a wait, not a failure");
    assert.deepEqual(first.observation.failures, []);
    assert.deepEqual(first.observation.pending?.map((p) => p.feature).sort(), ["hair", "scalp"]);
    assert.doesNotMatch(first.observation.errors.hair!, /no body here/, "the hold waits for the mesh");
    assert.deepEqual(first.observation.bodies.map((b) => b.id), ["shell"]);

    // The mesh arrives: the page asks again, with it.
    await useStore.getState().loadParts();
    const last = observed.at(-1)!;
    assert.deepEqual(last.parts, ["step:name:models/shell.step", "stl:name:models/scalp.stl"]);
    assert.equal(last.observation.status, "built", JSON.stringify(last.observation.errors));
    assert.deepEqual(last.observation.errors, {});
    assert.deepEqual(last.observation.failures, []);
    assert.equal(last.observation.pending, undefined);
    // The editor's own result is whole too, and the hair is held on the scalp the page drew.
    const s = useStore.getState();
    assert.deepEqual(s.rebuildResult?.errors, {});
    assert.equal(s.rebuildResult?.rods.find((r) => r.featureId === "hair")?.from?.body, "mesh_scalp");
    assert.ok(s.rebuildResult?.meshBodies.some((m) => m.id === "mesh_scalp"));
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});
