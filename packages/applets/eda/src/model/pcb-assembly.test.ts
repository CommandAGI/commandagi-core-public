import { assemblyCableSegments } from "./assembly-cables";
import { setBoardPlacement } from "./pcb-assembly";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repo, runCode, skipPython } from "@commandagi/document/code/languages.test-util";
import { serializeDocument, deserializeDocument } from "@commandagi/3d-core/io";
import { blankCircuit } from "./circuit";
import { runCodeSource } from "@commandagi/document/code/runner";
import { circuitToCode } from "./circuit-code";
import { addIdealPart } from "./schematic/authoring";
import { placeSymbolUnit } from "./schematic/commands";
import { sheetHost } from "./schematic/host";
import { createBoard, assignFootprint, placeBoardPart } from "./schematic/board-authoring";
import {
  addAssemblyBoard,
  newPcbAssembly,
  connectAssemblyPins,
  resolveAssemblyBoards,
  assemblyNetlist,
  simulateAssembly,
  removeAssemblyBoard,
} from "./pcb-assembly";

function divider() {
  let graph = blankCircuit();
  delete graph.nodes.board;
  graph.outputs = [];
  for (const [kind, x, y] of [
    ["R", -12.7, -12.7],
    ["R", 12.7, -12.7],
    ["V", -12.7, 12.7],
    ["GND", 12.7, 12.7],
  ] as const) {
    const added = addIdealPart(graph, kind);
    graph = added.graph;
    const result = placeSymbolUnit(graph, { part: added.part, at: { x, y } });
    assert.equal(result.kind, "ok");
    if (result.kind === "ok") graph = result.graph;
  }
  const host = sheetHost({
    graph: () => graph,
    pendingSymbol: () => null,
    commit: (g) => {
      graph = g;
    },
  });
  for (const [a, b] of [
    [
      [-17.78, -12.7],
      [-17.78, 12.7],
    ],
    [
      [-7.62, -12.7],
      [7.62, -12.7],
    ],
    [
      [17.78, -12.7],
      [-7.62, 12.7],
    ],
    [
      [-7.62, 12.7],
      [7.62, 12.7],
    ],
  ]) {
    assert.equal(host.connect({ x: a![0]!, y: a![1]! }, { x: b![0]!, y: b![1]! }).kind, "ok");
  }
  graph = createBoard(graph, 40, 30, 1.5, 0.035);
  for (const [i, id] of ["R1", "R2", "V1"].entries()) {
    graph = assignFootprint(graph, id, "header-2.54");
    graph = placeBoardPart(graph, id, 10 + i * 10, 10, 0, "top");
  }
  return graph;
}
test("two boards in code retain explicit interconnect and placement through the assembly's code and a reopen", async () => {
  const circuit = divider();
  const run = async (path: string, source: string) => runCodeSource({ path: path.split("/").pop()!, source, inputs: {} }).graph;
  const written = await circuitToCode(circuit, "divider", { read: async () => null, run });
  assert.equal(written.kind, "ok", written.kind === "refused" ? written.reason : "");
  const files = new Map(written.kind === "ok" ? written.files.map((f) => [f.path, f.text]) : []);
  let doc = addAssemblyBoard(newPcbAssembly("Two boards"), "a/divider.pcb.tsx");
  doc = addAssemblyBoard(doc, "b/divider.pcb.tsx", undefined, {
    position: [60, 0, 15],
    quaternion: [0, 0, 0, 1],
    scale: 1,
  });
  const ids = Object.keys(doc.features);
  const read = async (path: string) => {
    const value = files.get(path.split("/").pop()!);
    return value == null ? null : (new TextEncoder().encode(value).buffer as ArrayBuffer);
  };
  let boards = await resolveAssemblyBoards(doc, read, run);
  assert.equal(
    assemblyNetlist(doc, boards).nets.length,
    6,
    "identical names on two boards do not short them",
  );
  assert.throws(() => simulateAssembly(doc, boards), /isolated/);
  doc = connectAssemblyPins(
    doc,
    { component: ids[0]!, ref: "V1", pin: "2" },
    { component: ids[1]!, ref: "V1", pin: "2" },
  );
  doc = deserializeDocument(serializeDocument(doc));
  boards = await resolveAssemblyBoards(doc, read, run);
  assert.equal(assemblyNetlist(doc, boards).nets.length, 5);
  const result = simulateAssembly(doc, boards);
  assert.equal(result.voltages.filter((v) => Math.abs(v.volts - 2.5) < 1e-6).length, 2);
  assert.deepEqual((doc.features[ids[1]!] as { placement: unknown }).placement, {
    position: [60, 0, 15],
    quaternion: [0, 0, 0, 1],
    scale: 1,
  });
  const changed = structuredClone(doc);
  changed.assembly!.electrical!.connections[0]!.to.pin = "missing";
  assert.throws(() => assemblyNetlist(changed, boards), /missing or unconnected pin/);
  assert.equal(removeAssemblyBoard(doc, ids[1]!).assembly!.electrical!.connections.length, 0);
});

test("a board in code joins an assembly in the language it is written in", () => {
  // A circuit is code in TSX, Python and Rust (`docs/formats.md`). Picking `Divider.pcb.py` used to be refused
  // with "Choose a board file (.pcb.tsx)", so a Python or Rust board could not be placed in an assembly at all.
  for (const [path, format, name] of [
    ["divider.pcb.tsx", "pcb.tsx", "divider"],
    ["divider.pcb.jsx", "pcb.jsx", "divider"],
    ["boards/Divider.pcb.py", "pcb.py", "Divider"],
    ["boards/Divider.pcb.rs", "pcb.rs", "Divider"],
  ] as const) {
    const doc = addAssemblyBoard(newPcbAssembly(), path);
    const feature = Object.values(doc.features).find((f) => f.type === "externalPart");
    if (feature?.type !== "externalPart") assert.fail(`${path} is placed`);
    assert.equal(feature.importer, format, `${path} says its language`);
    assert.equal(feature.path, path);
    assert.equal(feature.name, name, `${path}'s whole kind-and-language extension is stripped from its name`);
  }
  assert.throws(
    () => addAssemblyBoard(newPcbAssembly(), "divider.sch.py"),
    /Choose a board file \(\.pcb\.tsx, \.pcb\.jsx, \.pcb\.py or \.pcb\.rs\)/,
  );
});

test("assembly DC uses saved source DC values and refuses absent grounds or provisional models", () => {
  const circuit = divider();
  circuit.nodes.V1!.inputs = {
    ...circuit.nodes.V1!.inputs,
    excitation: {
      acMagnitude: 100,
      acPhase: 90,
      waveform: { kind: "pulse", v1: 0, v2: 100, tr: 0.001, tf: 0.001, pw: 0.01, per: 0.1 },
    },
  };
  const doc = addAssemblyBoard(newPcbAssembly("Source semantics"), "divider.pcb.tsx");
  const id = Object.keys(doc.features)[0]!;
  const boards = new Map([[id, circuit]]);
  const result = simulateAssembly(doc, boards);
  assert.ok(
    result.voltages.some((v) => Math.abs(v.volts - 2.5) < 1e-6),
    "AC and transient excitation must not replace DC source values",
  );
  const noGround = structuredClone(circuit);
  noGround.nodes["#PWR1"]!.inputs.value = "REFERENCE";
  assert.throws(() => simulateAssembly(doc, new Map([[id, noGround]])), /explicit ground/);
  const unknownDiode = structuredClone(circuit);
  unknownDiode.nodes.R1!.inputs = {
    ...unknownDiode.nodes.R1!.inputs,
    ref: "D1",
    value: "unknown-diode",
  };
  assert.throws(
    () => simulateAssembly(doc, new Map([[id, unknownDiode]])),
    /not in the model library/,
  );
});

test("an assembly saved before its first cable retains its electrical editing mode", () => {
  const doc = deserializeDocument(serializeDocument(newPcbAssembly("Unwired boards")));
  assert.deepEqual(doc.assembly?.electrical, { connections: [] });
});

test("a rotated board keeps its saved orientation and cable endpoints on its actual pads", () => {
  let doc = addAssemblyBoard(newPcbAssembly(), "one.pcb.tsx");
  doc = addAssemblyBoard(doc, "two.pcb.tsx");
  const [a, b] = Object.keys(doc.features);
  const boards = new Map([
    [a!, divider()],
    [b!, divider()],
  ]);
  doc = connectAssemblyPins(
    doc,
    { component: a!, ref: "V1", pin: "2" },
    { component: b!, ref: "V1", pin: "2" },
  );
  const before = assemblyCableSegments(doc, boards)[0]!;
  const placement = {
    position: [60, 0, 15] as [number, number, number],
    quaternion: [Math.SQRT1_2, 0, 0, Math.SQRT1_2] as [number, number, number, number],
    scale: 1,
  };
  doc = deserializeDocument(serializeDocument(setBoardPlacement(doc, b!, placement)));
  const after = assemblyCableSegments(doc, boards)[0]!;
  assert.deepEqual(after.from, before.from);
  const expected = [before.to[0] + 60, -before.to[2], before.to[1] + 15];
  after.to.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]!) < 1e-8));
  assert.deepEqual((doc.features[b!] as { placement: unknown }).placement, placement);
});

test("an assembly takes a board written in any of the three languages, named by the one it is in", () => {
  // The board link is a model part in the language it is written in (`docs/formats.md` § a board in code), so a
  // `.pcb.py` or `.pcb.rs` is a board here too, and its component says which language it is in.
  let doc = addAssemblyBoard(newPcbAssembly("Languages"), "boards/Divider.pcb.py");
  doc = addAssemblyBoard(doc, "boards/Divider.pcb.rs");
  doc = addAssemblyBoard(doc, "boards/Divider.pcb.tsx");
  const boards = Object.values(doc.features).map((f) => ({ name: f.name, importer: f.type === "externalPart" ? f.importer : null }));
  assert.deepEqual(boards, [
    { name: "Divider", importer: "pcb.py" },
    { name: "Divider 2", importer: "pcb.rs" },
    { name: "Divider 3", importer: "pcb.tsx" },
  ]);
  assert.throws(() => addAssemblyBoard(doc, "boards/Divider.sch.py"), /Choose a board file/);
});

test("the assembly resolves and netlists a Python board, running it in its own language", { skip: skipPython }, async () => {
  const folder = repo("working/home+user-commandagi+examples/eda/code");
  const doc = addAssemblyBoard(newPcbAssembly("Python board"), "Divider.pcb.py");
  const id = Object.keys(doc.features)[0]!;
  const run = async (path: string, source: string) => (await runCode(path, source)).graph;
  const boards = await resolveAssemblyBoards(
    doc,
    async (path) => {
      try {
        const raw = readFileSync(join(folder, path.replace(/^boards\//, "")));
        return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
      } catch {
        return null;
      }
    },
    run,
  );
  assert.deepEqual([...boards.keys()], [id], "the .pcb.py link is followed, not skipped");
  const netlist = assemblyNetlist(doc, boards);
  assert.equal(netlist.components.length, 3, "R1, R2 and V1 from the Python board");
});
