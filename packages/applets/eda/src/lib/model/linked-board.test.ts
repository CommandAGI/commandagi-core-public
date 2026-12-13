import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { repo, runCode, skipPython } from "@commandagi/document/code/languages.test-util";
import { blankCircuit } from "../../model/circuit";
import { runCodeSource } from "@commandagi/document/code/runner";
import { circuitToCode } from "../../model/circuit-code";
import { addIdealPart } from "../../model/schematic/authoring";
import {
  assignFootprint,
  createBoard,
  placeBoardPart,
} from "../../model/schematic/board-authoring";
import { newDocument } from "@commandagi/3d-core/document";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { meshFromObservedBodies } from "@commandagi/app-3d-design/ui/model/observedPart";
import { needsServerRebuild } from "@commandagi/app-3d-design/ui/model/rebuild-thin";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { resolveLinkedModel } from "@commandagi/app-3d-design/ui/model/linkedAsset";
import { decodeLinkedBoard } from "./linked-board";

test("a linked board in code resolves its schematic and keeps its pad geometry", async () => {
  let graph = addIdealPart(blankCircuit(), "R").graph;
  delete graph.nodes.board;
  graph.outputs = [];
  graph = createBoard(graph, 40, 30, 1.5, 0.035);
  graph = assignFootprint(graph, "R1", "smd-0805");
  graph = placeBoardPart(graph, "R1", 10, 10, 0, "top");
  const run = async (path: string, source: string) => runCodeSource({ path: path.split("/").pop()!, source, inputs: {} }).graph;
  const written = await circuitToCode(graph, "power", { read: async () => null, run });
  assert.equal(written.kind, "ok", written.kind === "refused" ? written.reason : "");
  const files = new Map(written.kind === "ok" ? written.files.map((f) => [f.path, f.text]) : []);
  const bytes = new TextEncoder().encode(files.get("power.pcb.tsx")!).buffer as ArrayBuffer;
  const reads: string[] = [];
  const readCompanion = async (path: string) => {
    reads.push(path);
    const t = files.get(path);
    return t == null ? null : new TextEncoder().encode(t);
  };
  const result = await decodeLinkedBoard(bytes, { id: "board-1", fileName: "power.pcb.tsx" }, readCompanion, run);
  const linked = await resolveLinkedModel(
    bytes,
    { id: "board-1", fileName: "power.pcb.tsx" },
    {
      decodeDocument: (b, ref, companion) => decodeLinkedBoard(b, ref, companion, run),
      readCompanion: async (path) => {
        const t = files.get(path);
        return t == null ? null : (new TextEncoder().encode(t).buffer as ArrayBuffer);
      },
    },
  );
  assert.equal(linked.geometry.kind, "document");
  const component: ExternalPartRef = {
    id: "power",
    type: "externalPart",
    name: "Power board",
    fileName: "power.pcb.tsx",
    operation: "new",
    placement: { position: [100, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
  };
  const assembly = newDocument("Two-board assembly");
  assembly.features[component.id] = component;
  const rebuilt = rebuild(
    assembly,
    null,
    new Map([[linkedModelCacheKey(component), linked.geometry]]),
  );
  assert.deepEqual(rebuilt.errors, {});
  assert.ok(rebuilt.meshBodies.length > 0);
  assert.ok(linked.geometry.kind === "document");
  const declaredColors = new Set(
    Object.values(linked.geometry.doc.bodyMeta)
      .map((meta) => meta.material?.color)
      .filter(Boolean),
  );
  assert.ok(
    declaredColors.size > 1,
    "board projection declares distinct substrate and pad materials",
  );
  const renderedColors = new Set(
    rebuilt.meshBodies.map((body) => body.sourceMaterial?.color).filter(Boolean),
  );
  for (const color of declaredColors)
    assert.ok(renderedColors.has(color), `linked board retains declared color ${color}`);
  assert.ok(rebuilt.meshBodies.every((body) => body.featureId === component.id));
  assert.ok(
    Math.min(
      ...rebuilt.meshBodies.flatMap((body) =>
        Array.from(body.positions).filter((_, index) => index % 3 === 0),
      ),
    ) >= 100,
  );

  assert.deepEqual(reads, ["power.sch.tsx"]);
  assert.ok(result);
  assert.equal(
    needsServerRebuild(result.document),
    false,
    "mesh board and footprint-only placements need no server",
  );
  const local = rebuild(result.document, null);
  const retained = meshFromObservedBodies([], local.meshBodies, result.document);
  assert.ok(retained);
  assert.equal(
    retained.indices.length,
    local.meshBodies.reduce((count, mesh) => count + mesh.indices.length, 0),
  );
  assert.equal(retained.materialGroups?.length, local.meshBodies.length);
  assert.ok(
    Object.values(result.document.features).some(
      (feature) => feature.type === "externalPart" && feature.footprint?.pads.length === 2,
    ),
  );
  assert.ok(Object.values(result.document.features).some((feature) => feature.type === "meshBody"));
  await assert.rejects(
    () => decodeLinkedBoard(bytes, { id: "board-1", fileName: "power.pcb.tsx" }, async () => null, run),
    /cannot be read/,
  );
});

test("a board in code is decoded in the language it is written in: a `.pcb.py` or `.pcb.rs` link is not dropped", async () => {
  // The board's language changes the file's name and the parser its text goes through, not the board the
  // assembly places. Before the language was part of the linked-model format, only a `.pcb.tsx` link resolved:
  // a `.pcb.py` link was `null`, so the assembly showed the board's error instead of the board.
  const seed = (name: string) => readFileSync(new URL(`../../../../../../working/home+user-commandagi+examples/eda/code/${name}`, import.meta.url), "utf8");
  const schematic = seed("Divider.sch.tsx");
  const board = seed("Divider.pcb.tsx");
  const run = async (path: string, source: string) => runCodeSource({ path: path.split("/").pop()!, source, inputs: {} }).graph;
  // Python's interpreter and Rust's compiler are the sandbox's edge, not a file's reader: the declared graph
  // is stubbed to the one the same circuit's TSX board declares. What is under test is the link, the format and
  // the schematic read beside it.
  const sandbox = async (path: string, source: string) =>
    /\.pcb\.(py|rs)$/.test(path) ? run("Divider.pcb.tsx", board) : run(path, source);
  for (const name of ["Divider.pcb.py", "Divider.pcb.rs"]) {
    const text = seed(name);
    const result = await decodeLinkedBoard(
      new TextEncoder().encode(text).buffer as ArrayBuffer,
      { id: "divider", fileName: name },
      async (path) => (path.endsWith("Divider.sch.tsx") ? new TextEncoder().encode(schematic) : null),
      sandbox,
    );
    assert.ok(result, `${name} is decoded`);
    assert.ok(Object.values(result.document.features).some((f) => f.type === "externalPart"), `${name} places its parts`);
  }
  assert.equal(
    await decodeLinkedBoard(new TextEncoder().encode("x").buffer as ArrayBuffer, { id: "b", fileName: "Divider.step" }, async () => null, sandbox),
    null,
    "a solid is not a board",
  );
});

test("the seed's Python board is a model part: its own file runs under Python", { skip: skipPython }, async () => {
  // The test above stubs the sandbox at the interpreter's edge. This one does not: `Divider.pcb.py` is a real
  // Python board naming the TSX schematic beside it, so the decoder must route by the board's language, run it
  // under Pyodide and join the schematic it names — the same part a `.pcb.tsx` gives.
  const folder = repo("working/home+user-commandagi+examples/eda/code");
  const file = readFileSync(join(folder, "Divider.pcb.py"));
  const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  const reads: string[] = [];
  const readBeside = async (path: string) => {
    reads.push(path);
    try {
      const raw = readFileSync(join(folder, path));
      return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    } catch {
      return null;
    }
  };
  const run = async (path: string, source: string) => (await runCode(path, source)).graph;
  const result = await decodeLinkedBoard(bytes, { id: "board-py", fileName: "Divider.pcb.py" }, readBeside, run);
  assert.ok(result, "a Python board is a board, not an unknown extension");
  assert.deepEqual(reads, ["Divider.sch.tsx"], "the schematic the board names, read beside it");
  const pads = Object.values(result.document.features).filter(
    (feature) => feature.type === "externalPart" && feature.footprint?.pads.length === 2,
  );
  assert.equal(pads.length, 3, "R1, R2 and V1 arrive with their pads");
  // The 3D decoder hands a board in any language to the board reader; the model is a document, not triangle bytes.
  const linked = await resolveLinkedModel(bytes, { id: "board-py", fileName: "Divider.pcb.py" }, {
    decodeDocument: (b, ref, companion) => decodeLinkedBoard(b, ref, companion, run),
    readCompanion: readBeside,
  });
  assert.equal(linked.format, "pcb.py");
  assert.equal(linked.geometry.kind, "document");
});
