// The circuit's two halves (what its schematic says and what its board says), the circuit written as code, and the
// shipped circuits opened from their code.

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCodeSource } from "@commandagi/document/code/runner";
import { demoBoard } from "../demoBoard";
import { buildCircuit, documentNetlist, masksOf, readParts } from "./circuit";
import { importKicad } from "./kicad-import";
import { lm358 } from "./schematic/lm358.test-util";
import { PCB_TEXT, SCH_TEXT } from "./fixtures.test-util";
import { availableCircuitStem, importCircuitFile, joinCircuit, relativePath, resolveRelative, splitCircuit } from "./files";
import { circuitToCode } from "./circuit-code";
import { openCodeDocument, type CodeDeps } from "./code-document";

const utf8 = (s: string) => new TextEncoder().encode(s);
const run: CodeDeps["run"] = async (path, source, inputs) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph;

function imported() {
  return importKicad({ pcbText: PCB_TEXT, schText: SCH_TEXT, proText: '{"board":{}}\n' }, { id: "f", name: "Divider" }).graph;
}

test("split and join are exact inverses", () => {
  for (const graph of [demoBoard(), imported(), buildCircuit({ id: "sheet", parts: [lm358()], nets: [] })]) {
    const { schematic, board } = splitCircuit(graph);
    assert.deepStrictEqual(joinCircuit(schematic, board), graph);
  }
});

test("the board holds the board: placements, pads, copper; the schematic holds the circuit", () => {
  const graph = demoBoard();
  const { schematic, board } = splitCircuit(graph);
  const schText = JSON.stringify(schematic);
  for (const key of ['"placement"', '"pad"', '"footprint"', '"copper"']) assert.ok(!schText.includes(key), key);
  assert.ok(board);
  assert.ok(Object.values(board.nodes).some((n) => n.type === "eda.conductor"));
  assert.ok(Object.keys(board.parts).length > 0);
  // The schematic alone still carries the connectivity (net codes and footprint ids are the board's).
  const wiring = (g: typeof graph) => documentNetlist(g).nets.map((n) => [n.name, n.nodes.map((p) => `${p.ref}.${p.pin}`)]);
  assert.deepStrictEqual(wiring(joinCircuit(schematic, null)), wiring(graph));
  assert.equal(splitCircuit(buildCircuit({ id: "sheet", parts: [lm358()], nets: [] })).board, null, "a circuit with no board has a schematic alone");
});

test("a board fact with nowhere to land is refused", () => {
  const { schematic, board } = splitCircuit(demoBoard());
  assert.throws(() => joinCircuit(schematic, { ...board!, parts: { ...board!.parts, ghost: {} } }), /does not have/);
});

test("a circuit is written as code and runs back to itself: its schematic, its board and the libraries they name", async () => {
  for (const [graph, stem] of [
    [demoBoard(), "Rail monitor"],
    [imported(), "Divider"],
  ] as const) {
    const disk = new Map<string, string>([["Divider.kicad_sch", SCH_TEXT]]);
    const r = await circuitToCode(graph, stem, { read: async (p) => disk.get(p) ?? null, run }, { attachments: new Map([["schematic.kicad_sch", "Divider.kicad_sch"]]) });
    assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
    if (r.kind !== "ok") return;
    const names = r.files.map((f) => f.path);
    assert.deepEqual(names.slice(0, 2), [`${stem}.sch.tsx`, `${stem}.pcb.tsx`]);
    assert.ok(names.some((n) => n.startsWith(`${stem}.pretty/`) && n.endsWith(".kicad_mod")), names.join(", "));
    for (const f of r.files) disk.set(f.path, f.text);
    const board = await openCodeDocument(`${stem}.pcb.tsx`, disk.get(`${stem}.pcb.tsx`)!, { read: async (p) => disk.get(p) ?? null, run });
    assert.equal(readParts(board.graph).length, readParts(graph).length);
    // circuitToCode compared the files with the circuit by meaning; here the board opens from the files alone.
    assert.ok(Object.values(board.graph.nodes).some((n) => n.type === "eda.conductor"));
  }
  const amp = await circuitToCode(buildCircuit({ id: "sheet", parts: [lm358()], nets: [] }), "amp", { read: async () => null, run });
  assert.deepEqual(amp.kind === "ok" && amp.files.map((f) => f.path), ["amp.sch.tsx", "amp.kicad_sym"], "a circuit with no board is its schematic and its library");
});

test("a circuit with an IC mask layout is written as code and runs back to it", async () => {
  const layout = {
    polygons: [
      { layer: 1, datatype: 0, points: [[0, 0], [4, 0], [4, 2], [0, 2]] as [number, number][] },
      { layer: 2, datatype: 1, points: [[1, 1], [3, 1], [2, 1.5]] as [number, number][] },
    ],
    unitUmPerDb: 0.001,
    libName: "Inverter",
  };
  const graph = demoBoard();
  graph.nodes["masks"] = { id: "masks", type: "eda.masks", label: "Inverter", inputs: layout as unknown as Record<string, unknown> };
  const r = await circuitToCode(graph, "Chip", { read: async () => null, run });
  assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
  if (r.kind !== "ok") return;
  const pcb = r.files.find((f) => f.path === "Chip.pcb.tsx")!;
  assert.match(pcb.text, /<masks[\s\S]*libName="Inverter"/);
  // The board's own file declares the layout, run on its own (the layout is not in the schematic).
  const board = await openCodeDocument("Chip.pcb.tsx", pcb.text, { read: async (p) => r.files.find((f) => f.path === p)?.text ?? null, run });
  assert.deepEqual(masksOf(board.graph), layout);
});

test("the shipped circuits open from their code", async () => {
  const root = fileURLToPath(new URL("../../../../../", import.meta.url));
  for (const file of [
    "Demos/Rail monitor.pcb.tsx",
    "tests/workbench/fixtures/drives/user-mock-linus/hardware/Sensor board.pcb.tsx",
    "hardware/CommandAGI-EEG-001/ee/Air buffer.pcb.tsx",
  ]) {
    const dir = file.slice(0, file.lastIndexOf("/") + 1);
    const read = async (rel: string) => {
      try {
        return readFileSync(root + resolveRelative(file, rel), "utf8");
      } catch {
        return null;
      }
    };
    const doc = await openCodeDocument(file.slice(dir.length), readFileSync(root + file, "utf8"), { read, run });
    assert.ok(readParts(doc.graph).length > 0, file);
    assert.ok(readParts(doc.graph).every((p) => p.params.footprint), `${file}: every part has its footprint`);
  }
});

test("a KiCad file opens as an import; another file is not one", async () => {
  const doc = await importCircuitFile(utf8(PCB_TEXT), "divider.kicad_pcb");
  assert.ok(readParts(doc).length > 0);
  await assert.rejects(() => importCircuitFile(utf8("{}"), "divider.json"), /not a KiCad file/);
});

test("paths and names", () => {
  assert.equal(resolveRelative("a/b/x.sch.tsx", "../c/x.pcb.tsx"), "a/c/x.pcb.tsx");
  assert.equal(resolveRelative("x.sch.tsx", "x.pcb.tsx"), "x.pcb.tsx");
  assert.throws(() => resolveRelative("x.sch.tsx", "../y"), /climbs above/);
  assert.equal(relativePath("a/b/x.sch.tsx", "a/c/x.pcb.tsx"), "../c/x.pcb.tsx");
  assert.equal(relativePath("x.sch.tsx", "x.pcb.tsx"), "x.pcb.tsx");
  assert.equal(availableCircuitStem("divider.kicad_pcb", []), "divider");
  assert.equal(availableCircuitStem("divider.kicad_pcb", ["Divider.pcb.tsx"]), "divider 2");
  assert.equal(availableCircuitStem("divider.kicad_pcb", ["divider.pretty"]), "divider 2", "its footprint library is one of its files");
});
