// A NESTED ASSEMBLY OPENED IN THE EDITOR'S STORE, BUILT ON THE REAL KERNEL (the page's engine, src/engine.ts). The
// exocortex helmet placed `parts/camera.3d.tsx`, which placed STEP files of its own, beside a mesh (its beanie, a GLB);
// the page loaded only the helmet's own placed files, and the camera drew nothing: "board: linked part geometry not
// loaded yet". Here: three levels of 3D documents with STEP leaves, a mesh beside them, each file read from the folder
// of the file that names it. Nothing is mocked but the drive, which is a map of files.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { linkedPartSource } from "@commandagi/app-3d-design/ui/model/linkedPartSource";
import { useStore } from "@commandagi/app-3d-design/ui/store/document";
import { setThreeDPartHost } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { createEngine } from "../src/engine.js";
import { exportDocument } from "../src/kernel-ops.js";
import { loadOcct } from "../src/occ.js";

const engine = (async () => createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" }))();
/** A block as a STEP file, made by this kernel. */
const block = async (size: [number, number, number]) => {
  const doc = addFeature(newDocument("Block"), { id: "block", name: "Block", type: "box", center: [0, 0, size[2] / 2], size, operation: "new" } as never);
  return (await exportDocument({ docText: serializeDocument(doc), format: "step" })).content;
};
const stl = (s: number) =>
  `solid t\n${[[[0, 0, 0], [s, 0, 0], [0, s, 0]], [[0, 0, 0], [0, 0, s], [s, 0, 0]], [[0, 0, 0], [0, s, 0], [0, 0, s]], [[s, 0, 0], [0, 0, s], [0, s, 0]]]
    .map((t) => `facet normal 0 0 0\nouter loop\n${t.map((v) => `vertex ${v.join(" ")}`).join("\n")}\nendloop\nendfacet`)
    .join("\n")}\nendsolid t\n`;
const place = (id: string, fileName: string, importer: string, x = 0) =>
  `<externalPart id="${id}" name="${id}" fileName="${fileName}" importer="${importer}" placement={{ position: [${x}, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`;
const assembly = (name: string, ...els: string[]) => `export default () => (<assembly name="${name}">${els.join("")}</assembly>);`;

test("a nested assembly opens in the editor with every placed file's bodies, at every depth, beside a mesh", async () => {
  const files: Record<string, string> = {
    "Helmet.3d.tsx": assembly("Helmet", place("c1", "cells/Cell.3d.tsx", "3d"), place("c2", "cells/Cell.3d.tsx", "3d", 100), place("beanie", "models/beanie.stl", "stl")),
    "cells/Cell.3d.tsx": assembly(
      "Cell",
      place("t", "../tiles/Tile.3d.tsx", "3d"),
      place("plate", "../models/plate.step", "step", 40),
      `<body id="plate" name="plate" material={{ color: "#c0c0c0", metalness: 1, roughness: 0.3 }} />`,
    ),
    "tiles/Tile.3d.tsx": assembly(
      "Tile",
      place("board", "../models/board.step", "step"),
      `<body id="board" name="board" material={{ color: "#1e5c34", metalness: 0, roughness: 0.45 }} engineering={{ material: "FR-4", partNumber: "EXO-511", process: "purchased" }} />`,
      place("pins", "../models/pins.step", "step", 5),
    ),
    "models/board.step": await block([20, 10, 1]),
    "models/pins.step": await block([2, 2, 4]),
    "models/plate.step": await block([30, 30, 2]),
    "models/beanie.stl": stl(10),
  };
  const reads: string[] = [];
  const bytes = (s: string) => new TextEncoder().encode(s);
  const readSibling = async (path: string) => {
    reads.push(path);
    return files[path] !== undefined ? (bytes(files[path]!).buffer as ArrayBuffer) : null;
  };
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const source = linkedPartSource({ readSibling });
  const e = await engine;
  const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
  const previous = useStore.getState();
  const clear = setThreeDPartHost({
    resolvePart: source.resolvePart,
    runCode,
    observe: async (docText, digest, _signal, parts) => {
      const answer = await e.handle("/v1/observe", { inputs: { doc: docFile(docText) }, params: { digest, ...(parts ? { parts } : {}) } });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      return (answer.body as { result: never }).result;
    },
    // The page's reader of the files an assembly places (model/page-placed-files.ts), its code run here, not in a worker.
    placedFiles: {
      read: async (path) => (files[path] !== undefined ? bytes(files[path]!) : null),
      open: async (path, b) => documentOfGraph(await runCode(new TextDecoder().decode(b), path)),
    },
  });
  useStore.setState({
    doc: documentOfGraph(await runCode(files["Helmet.3d.tsx"]!, "Helmet.3d.tsx")),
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
    await useStore.getState().loadParts();
    await useStore.getState().rebuildNow();
    const s = useStore.getState();
    assert.deepEqual(s.partLoadIssues, {}, "every placed file loaded, at every depth");
    assert.equal(s.rebuildFailure, null);
    assert.deepEqual(s.rebuildResult?.errors, {});
    // The kernel built each STEP leaf where the nest places it: `<placement>/<its own id>` at each level.
    const solids = (s.rebuildResult?.bodies ?? []).map((b) => b.id).sort();
    assert.deepEqual(solids, ["c1/plate", "c1/t/board", "c1/t/pins", "c2/plate", "c2/t/board", "c2/t/pins"]);
    assert.deepEqual((s.rebuildResult?.meshes ?? []).map((m) => m.id).sort(), solids, "each solid has its triangles");
    assert.ok((s.rebuildResult?.meshBodies ?? []).some((m) => m.featureId === "beanie"), "the mesh is drawn by the page");
    // What a placed file says of its bodies holds where it is placed, two levels down.
    const meta = s.rebuildResult?.linked?.bodyMeta ?? {};
    assert.equal(meta["c2/t/board"]?.material?.color, "#1e5c34");
    assert.equal(meta["c2/t/board"]?.engineering?.partNumber, "EXO-511");
    assert.equal(meta["c2/t/board"]?.name, "c2/t/board", "named under each placement that holds it");
    assert.equal(meta["c1/plate"]?.material?.color, "#c0c0c0");
    const c2board = s.rebuildResult!.observation!.bodies.find((b) => b.id === "c2/t/board")!;
    assert.ok(Math.abs(c2board.bounds.min[0] - 90) < 1e-6, `c2's board is at x 90 (100 - 10), not ${c2board.bounds.min[0]}`);
    // The page's load read each file once (the store); the requests to the kernel read them again, through placedFiles.
    for (const f of ["cells/Cell.3d.tsx", "tiles/Tile.3d.tsx", "models/board.step", "models/beanie.stl"])
      assert.equal(reads.filter((r) => r === f).length, 1, `${f} read once by the page's load`);
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});
