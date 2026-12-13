import assert from "node:assert/strict";
import test from "node:test";
import { useStore } from "./document";
import { setThreeDPartHost } from "./hostBridge";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import type { ExternalPartRef } from "@commandagi/3d-core/types";

function part(id: string, fileName?: string): ExternalPartRef {
  return {
    id,
    name: id,
    type: "externalPart",
    operation: "new",
    fileName,
    placement: { position: [1, 2, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      layers: [{ name: "F.Cu", plane: "plane_xy" }],
      pads: [{ terminal: "1", layer: "F.Cu", at: [0, 0] }],
    },
  };
}

test("the actual linked-part loader never fetches footprint-only placements but still reports absent assigned files", async () => {
  const previous = useStore.getState();
  const anchor = part("placement");
  const linked = part("assigned", "actual.step");
  const orphan = { ...part("orphan"), footprint: undefined };
  const doc = [anchor, linked, orphan].reduce(
    (doc, feature) => addFeature(doc, feature),
    newDocument("board"),
  );
  const reads: string[] = [];
  const clearHost = setThreeDPartHost({
    resolvePart: async (ref) => {
      reads.push(ref.id);
      return null;
    },
  });
  useStore.setState({
    doc,
    partGeomCache: new Map(),
    partLoadIssues: { placement: { severity: "error", message: "old false missing-model issue" } },
  });
  try {
    await useStore.getState().loadParts();
    assert.deepEqual(reads.sort(), ["assigned", "orphan"]);
    assert.equal(useStore.getState().partLoadIssues.placement, undefined);
    assert.equal(useStore.getState().partLoadIssues.assigned?.severity, "error");
    assert.equal(useStore.getState().partLoadIssues.orphan?.severity, "error");
  } finally {
    clearHost();
    useStore.setState(previous, true);
  }
});

test("a footprint-only document clears its stale issue even without a file host", async () => {
  const previous = useStore.getState();
  const clear = setThreeDPartHost(null);
  useStore.setState({
    doc: addFeature(newDocument("pads"), part("placement")),
    partGeomCache: new Map(),
    partLoadIssues: { placement: { severity: "error", message: "old false issue" } },
  });
  try {
    await useStore.getState().loadParts();
    assert.deepEqual(useStore.getState().partLoadIssues, {});
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});

// REGRESSION (wave K landing): `Sensor mount.3d.tsx` names its five components by file name beside it; the editor's part
// host resolved a component by drive id only, so the assembly opened with its tree but drew none of them.
test("the seed assembly's five linked parts resolve by their paths beside it, as files", async () => {
  const { readFile } = await import("node:fs/promises");
  const { dirname, join, normalize } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { documentOfGraph } = await import("../model/code-source");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const { linkedPartSource } = await import("../model/linkedPartSource");
  const hardware = join(dirname(fileURLToPath(import.meta.url)), "../../../../../../tests/workbench/fixtures/drives/user-mock-linus/hardware");
  const reads: string[] = [];
  const readSibling = async (path: string) => {
    reads.push(path);
    const abs = normalize(join(hardware, path));
    if (!abs.startsWith(hardware)) return null;
    const b = await readFile(abs).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const byId: string[] = [];
  const doc = documentOfGraph(await runCode(await readFile(join(hardware, "Sensor mount.3d.tsx"), "utf8"), "Sensor mount.3d.tsx"));
  const source = linkedPartSource({ readSibling, readFileById: async (id) => (byId.push(id), null) });
  const previous = useStore.getState();
  const clear = setThreeDPartHost({ resolvePart: source.resolvePart, resolveCompanion: source.resolveCompanionByPath, runCode });
  useStore.setState({ doc, partGeomCache: new Map(), partLoadIssues: {} });
  try {
    await useStore.getState().loadParts();
    assert.deepEqual(useStore.getState().partLoadIssues, {}, "every component resolved");
    const kinds = [...useStore.getState().partGeomCache.values()].map((p) => p.kind).sort();
    assert.deepEqual(kinds, ["document", "mesh"], "the bracket part (no 3D service here) and the one spacer mesh the four standoffs share");
    assert.ok(reads.includes("Mounting bracket.3d.tsx") && reads.includes("spacer.stl"));
    assert.deepEqual(byId, [], "nothing was asked for by drive id");
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});

test("a linked part's path wins over its drive id; the id is the fallback; a companion resolves beside its source", async () => {
  const { linkedPartSource, linkedPartPath } = await import("../model/linkedPartSource");
  const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
  const files: Record<string, string> = { "parts/a.gltf": "A", "parts/a.bin": "BIN" };
  const src = linkedPartSource({
    readSibling: async (p) => (files[p] ? buf(files[p]!) : null),
    readFileById: async (id) => (id === "drive-1" ? buf("BY-ID") : null),
  });
  const dec = (b: ArrayBuffer | null) => (b ? new TextDecoder().decode(b) : null);
  const ref = (extra: Partial<ExternalPartRef>) => ({ ...part("c"), footprint: undefined, ...extra }) as ExternalPartRef;
  assert.equal(dec(await src.resolvePart(ref({ path: "parts/a.gltf", fileName: "a.gltf", fileId: "drive-1" }))), "A");
  assert.equal(dec(await src.resolvePart(ref({ fileName: "gone.stl", fileId: "drive-1" }))), "BY-ID");
  assert.equal(await src.resolvePart(ref({ fileName: "gone.stl" })), null);
  assert.equal(dec(await src.resolveCompanionByPath({ path: "parts/a.gltf" }, "a.bin")), "BIN");
  assert.equal(await src.resolveCompanionByPath({ path: "parts/a.gltf" }, "https://x/a.bin"), null);
  assert.equal(linkedPartPath({ fileName: "${KIPRJMOD}/x.step" }), null);
  assert.equal(linkedPartPath({ path: "./sub\\b.stl" }), "sub/b.stl");
});

test("a linked native part with solids is observed on its own by the 3D service and placed as its triangles", async () => {
  const { readFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { documentOfGraph } = await import("../model/code-source");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const { linkedPartSource } = await import("../model/linkedPartSource");
  const { encodeMesh } = await import("@commandagi/3d-core/mesh-transfer");
  const hardware = join(dirname(fileURLToPath(import.meta.url)), "../../../../../../tests/workbench/fixtures/drives/user-mock-linus/hardware");
  const readSibling = async (path: string) => {
    const b = await readFile(join(hardware, path)).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const doc = documentOfGraph(await runCode(await readFile(join(hardware, "Sensor mount.3d.tsx"), "utf8"), "Sensor mount.3d.tsx"));
  const observed: string[] = [];
  const tri = (z: number) => ({ positions: new Float32Array([0, 0, z, 1, 0, z, 0, 1, z]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) });
  const source = linkedPartSource({ readSibling });
  const previous = useStore.getState();
  const clear = setThreeDPartHost({
    resolvePart: source.resolvePart,
    runCode,
    observe: async (text) => {
      observed.push(JSON.parse(text).meta?.name);
      return { observation: { errors: {} } as never, meshes: [encodeMesh("a", tri(0)), encodeMesh("b", tri(5))] };
    },
  });
  useStore.setState({ doc, partGeomCache: new Map(), partLoadIssues: {}, kernel: null });
  try {
    await useStore.getState().loadParts();
    assert.deepEqual(useStore.getState().partLoadIssues, {});
    assert.equal(observed.length, 1, "only the native part is observed (the STL is a mesh already)");
    const parts = [...useStore.getState().partGeomCache.values()];
    assert.deepEqual(parts.map((p) => p.kind), ["mesh", "mesh"]);
    const bracket = parts.find((p) => p.kind === "mesh" && p.indices.length === 6) as Extract<(typeof parts)[number], { kind: "mesh" }>;
    assert.ok(bracket, "the bracket is the two observed bodies' triangles, as one mesh");
    assert.deepEqual([...bracket.indices], [0, 1, 2, 3, 4, 5]);
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});

// Found in the desktop app on Sensor mount: "Solids not rebuilt: … not installed" outlived `commandagi threed install`.
// The page's backend client remembered the first answer (fixed in packages/appkit/workbench/backend.js); here, Retry
// must also ask again for the linked native part that the same missing service failed, not only rebuild the assembly.
test("Retry after the 3D service is installed clears the notice AND loads the linked part the service had failed", async () => {
  const { readFile } = await import("node:fs/promises");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { documentOfGraph } = await import("../model/code-source");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const { linkedPartSource } = await import("../model/linkedPartSource");
  const { encodeMesh } = await import("@commandagi/3d-core/mesh-transfer");
  const hardware = join(dirname(fileURLToPath(import.meta.url)), "../../../../../../tests/workbench/fixtures/drives/user-mock-linus/hardware");
  const readSibling = async (path: string) => {
    const b = await readFile(join(hardware, path)).catch(() => null);
    return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
  };
  const doc = documentOfGraph(await runCode(await readFile(join(hardware, "Sensor mount.3d.tsx"), "utf8"), "Sensor mount.3d.tsx"));
  const NOT_INSTALLED = "no 3D geometry service: the local 3D design service is not installed: run `commandagi threed install`";
  let installed = false;
  const tri = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  const source = linkedPartSource({ readSibling });
  const previous = useStore.getState();
  const clear = setThreeDPartHost({
    resolvePart: source.resolvePart,
    runCode,
    observe: async (text) => {
      if (!installed) throw new Error(NOT_INSTALLED);
      const bracket = JSON.parse(text).meta?.name === "Mounting bracket";
      return { observation: { documentId: "x", digest: "", bodies: [], errors: {}, rebuildMs: 0 } as never, meshes: bracket ? [encodeMesh("b", tri)] : [] };
    },
  });
  const gcs = { solve: () => ({ status: "ok", dof: 0, conflicting: [], redundant: [] }) } as never;
  useStore.setState({ doc, partGeomCache: new Map(), partLoadIssues: {}, kernel: { gcs } as never, kernelStatus: "ready", rebuildResult: null, rebuildFailure: null, rebuilding: false, animPreview: null });
  try {
    await useStore.getState().loadParts();
    await useStore.getState().rebuildNow();
    assert.match(useStore.getState().rebuildFailure?.message ?? "", /not installed/);
    assert.match(useStore.getState().partLoadIssues.sm_bracket?.message ?? "", /not installed/);
    installed = true; // `commandagi threed install`, the page still open
    await useStore.getState().retryRebuild();
    const s = useStore.getState();
    assert.equal(s.rebuildFailure, null, "the notice goes with the fresh answer");
    assert.equal(s.partLoadIssues.sm_bracket, undefined, "the bracket is asked for again");
    const meshIds = (s.rebuildResult?.meshBodies ?? []).map((m) => m.featureId).sort();
    assert.deepEqual(meshIds, ["sm_bracket", "sm_standoff1", "sm_standoff2", "sm_standoff3", "sm_standoff4"]);
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});

// The world's library writes a world's model in code (packages/domain/world/world-model.js); the 3D document's own
// reader must read back each placed file as a linked part by its ref, where the world's view and the 3D editor read it.
test("a file the world's library placed in a world's model is read back as a linked part by its ref", async () => {
  const { newWorldModel, withPlacedFile } = await import("../../../../../domain/world/world-model.js");
  const { documentOfGraph } = await import("../model/code-source");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const asset = "cloud://home/user-commandagi/assets/simready/IV_pole_a01/simready_usd/sm_IV_pole_a01_01.usd";
  const first = newWorldModel("yard", { ref: "simready/panel_a01/simready_usd/sm_panel_a01_01.usda", position: [500, 0, 0] });
  const code = withPlacedFile(first, { ref: asset, position: [1200, -300, 0] });
  assert.ok(code);
  const doc = documentOfGraph(runCodeSource({ path: "model.3d.tsx", source: code!, inputs: {} }).graph);
  const placed = Object.values(doc.features ?? {}).filter((f) => (f as ExternalPartRef).type === "externalPart") as ExternalPartRef[];
  assert.deepEqual(
    placed.map((f) => [f.path, f.placement?.position]),
    [
      ["simready/panel_a01/simready_usd/sm_panel_a01_01.usda", [500, 0, 0]],
      [asset, [1200, -300, 0]],
    ],
  );
  assert.equal(new Set(placed.map((f) => f.id)).size, 2, "each placed file has its own id");
});

// REGRESSION (2026-11-03, the exocortex helmet): an assembly placed `parts/camera.3d.tsx`, which placed STEP files of
// its own, and the page loaded only the assembly's own placed files: "board: linked part geometry not loaded yet". A
// placed document's placed files load too, at any depth, each from the folder of the file that holds it, each once.
test("a nested assembly loads every file it places at any depth, each from its holder's folder, each once", async () => {
  const { documentOfGraph } = await import("../model/code-source");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const { linkedPartSource } = await import("../model/linkedPartSource");
  const { rebuild } = await import("../model/rebuild");
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  // A tetrahedron as an ASCII STL, `s` mm across, at height `z`: each leaf is told apart by its size.
  const stl = (s: number, z = 0) =>
    `solid t\n${[[[0, 0, z], [s, 0, z], [0, s, z]], [[0, 0, z], [0, 0, z + s], [s, 0, z]], [[0, 0, z], [0, s, z], [0, 0, z + s]], [[s, 0, z], [0, 0, z + s], [0, s, z]]]
      .map((t) => `facet normal 0 0 0\nouter loop\n${t.map((v) => `vertex ${v.join(" ")}`).join("\n")}\nendloop\nendfacet`)
      .join("\n")}\nendsolid t\n`;
  const place = (id: string, fileName: string, importer: string, x = 0) =>
    `<externalPart id="${id}" name="${id}" fileName="${fileName}" importer="${importer}" placement={{ position: [${x}, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`;
  const doc3d = (name: string, ...els: string[]) => `export default () => (<assembly name="${name}">${els.join("")}</assembly>);`;
  // Three levels of 3D documents, with mesh leaves; `spacer.stl` is two files in two folders.
  const files: Record<string, string> = {
    "Top.3d.tsx": doc3d("Top", place("c1", "cells/Cell.3d.tsx", "3d"), place("c2", "cells/Cell.3d.tsx", "3d", 100), place("sp", "spacer.stl", "stl", 200)),
    "spacer.stl": stl(1),
    "cells/Cell.3d.tsx": doc3d("Cell", place("t", "../tiles/Tile.3d.tsx", "3d"), place("sp", "spacer.stl", "stl", 20)),
    "cells/spacer.stl": stl(2),
    "tiles/Tile.3d.tsx": doc3d("Tile", place("board", "../models/board.stl", "stl"), `<body id="board" name="board" material={{ color: "#1e5c34", metalness: 0, roughness: 0.45 }} />`),
    "models/board.stl": stl(3),
  };
  const reads: string[] = [];
  const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
  const readSibling = async (path: string) => {
    reads.push(path);
    return files[path] !== undefined ? buf(files[path]!) : null;
  };
  const source = linkedPartSource({ readSibling });
  const previous = useStore.getState();
  const clear = setThreeDPartHost({ resolvePart: source.resolvePart, resolveCompanion: source.resolveCompanionByPath, runCode });
  useStore.setState({ doc: documentOfGraph(await runCode(files["Top.3d.tsx"]!, "Top.3d.tsx")), partGeomCache: new Map(), partLoadIssues: {}, kernel: null });
  try {
    await useStore.getState().loadParts();
    const s = useStore.getState();
    assert.deepEqual(s.partLoadIssues, {}, "every placement at every depth resolved");
    assert.deepEqual(reads.sort(), ["cells/Cell.3d.tsx", "cells/spacer.stl", "models/board.stl", "spacer.stl", "tiles/Tile.3d.tsx"], "each file read once, by its path from the open document's folder");
    const built = rebuild(s.doc, null, s.partGeomCache);
    assert.deepEqual(built.errors, {});
    const bodies = built.meshBodies.map((m) => m.id).sort();
    assert.deepEqual(bodies, ["c1/mesh_sp", "c1/t/mesh_board", "c2/mesh_sp", "c2/t/mesh_board", "mesh_sp"], "a placed document's bodies are `<id>/<its own id>`, at every depth");
    const extent = (id: string) => {
      const p = built.meshBodies.find((m) => m.id === id)!.positions;
      let lo = Infinity, hi = -Infinity;
      for (let i = 2; i < p.length; i += 3) (lo = Math.min(lo, p[i]!)), (hi = Math.max(hi, p[i]!));
      return Math.round(hi - lo);
    };
    assert.deepEqual([extent("mesh_sp"), extent("c1/mesh_sp"), extent("c1/t/mesh_board")], [1, 2, 3], "each `spacer.stl` is the one beside the file that names it");
    assert.equal(built.meshBodies.find((m) => m.id === "c2/t/mesh_board")?.sourceMaterial?.color, "#1e5c34", "the tile's own <body> material holds where the tile is placed");
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});

test("a cycle of placed files (A places B places A) is the placement's error, naming the chain", async () => {
  const { documentOfGraph } = await import("../model/code-source");
  const { runCodeSource } = await import("@commandagi/document/code/runner");
  const { linkedPartSource } = await import("../model/linkedPartSource");
  const runCode = async (source: string, path: string) => runCodeSource({ path, source, inputs: {} }).graph;
  const place = (id: string, fileName: string) =>
    `<externalPart id="${id}" name="${id}" fileName="${fileName}" importer="3d" placement={{ position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`;
  const files: Record<string, string> = {
    "a/A.3d.tsx": `export default () => (<assembly name="A">${place("b", "../b/B.3d.tsx")}</assembly>);`,
    "b/B.3d.tsx": `export default () => (<assembly name="B">${place("a", "../a/A.3d.tsx")}</assembly>);`,
  };
  const reads: string[] = [];
  const source = linkedPartSource({
    readSibling: async (path) => (reads.push(path), files[path] !== undefined ? (new TextEncoder().encode(files[path]!).buffer as ArrayBuffer) : null),
  });
  const previous = useStore.getState();
  const clear = setThreeDPartHost({ resolvePart: source.resolvePart, runCode });
  const top = `export default () => (<assembly name="Top">${place("x", "a/A.3d.tsx")}</assembly>);`;
  useStore.setState({ doc: documentOfGraph(await runCode(top, "Top.3d.tsx")), partGeomCache: new Map(), partLoadIssues: {}, kernel: null });
  try {
    await useStore.getState().loadParts();
    assert.equal(useStore.getState().partLoadIssues.x?.message, "b: the placed files form a cycle: a/A.3d.tsx → b/B.3d.tsx → a/A.3d.tsx");
    assert.deepEqual(reads.sort(), ["a/A.3d.tsx", "b/B.3d.tsx"], "each file of the cycle is read once");
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});
