// A BOARD THAT CAME FROM KICAD, IN CODE, EDITED WITH THE BOARD VIEW'S OWN GESTURES — golden rewrites of the shipped
// `Rail monitor.pcb.tsx` (working/home+user-commandagi+examples/template-library/electronics: a four-layer cross-section, an outline of drawn
// lines, pours, library footprints in its own .pretty folder) and of the EEG air buffer (hardware/CommandAGI-EEG-001:
// a netlist circuit whose copper names its nets and uuids). Each edit is written back as the smallest change and the
// new text runs to the edited board (the round trip); a schematic fact the board view changes (a pad's net) is written
// into the schematic's file.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/board-code-kicad.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { DocumentBoard } from "../lib/model/board-view";
import { boardMeaningKey } from "./board-code";
import { codeMeaning, openCodeDocument, withFiles, writeBackCode, type CircuitCode, type CodeDeps } from "./code-document";
import { exportKicadPcb } from "./kicad-export";

const root = new URL("../../../../../", import.meta.url);
const folder = (dir: string): CodeDeps => ({
  read: async (p) => {
    try {
      return readFileSync(new URL(`${dir}/${p}`, root), "utf8");
    } catch {
      return null;
    }
  },
  run: async (p, source, inputs) => runCodeSource({ path: p, source, inputs: inputs ?? {} }).graph,
});
const RAIL = "working/home+user-commandagi+examples/template-library/electronics";
const EEG = "hardware/CommandAGI-EEG-001/ee";
const open = async (dir: string, name: string) => openCodeDocument(name, readFileSync(new URL(`${dir}/${name}`, root), "utf8"), folder(dir));

/** Write the board view's edit back, and check the files then run to the edited circuit. → the written files. */
async function written(dir: string, doc: CircuitCode, edit: (b: DocumentBoard) => void): Promise<Map<string, string>> {
  const board = new DocumentBoard(doc.graph);
  edit(board);
  const r = writeBackCode(doc, board.graph);
  if (r.kind !== "ok") assert.fail(r.reason);
  const next = withFiles(doc, r.writes);
  const files = new Map(next.files.map((f) => [f.path, f.text]));
  const again = await openCodeDocument(doc.files[0]!.path, next.files[0]!.text, { ...folder(dir), read: async (p) => files.get(p) ?? folder(dir).read(p) });
  assert.equal(codeMeaning("pcb", again.graph), codeMeaning("pcb", board.graph), "the written files declare the edited circuit");
  return new Map(r.writes.map((w) => [w.path, w.text]));
}
const once = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
};

/** A written element longer than a line has one attribute per line: read with each element on one line. */
const oneLine = (text: string) => text.replace(/\n\s*(?=[A-Za-z][\w-]*(?:=|\s|\/>|>)|\/>)/g, " ");

test("the Rail monitor board opens from its code with its cross-section, outline, pours and library footprints", async () => {
  const doc = await open(RAIL, "Rail monitor.pcb.tsx");
  const board = new DocumentBoard(doc.graph);
  assert.deepEqual(board.copperLayers(), ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]);
  assert.equal(board.zones().length, 2);
  assert.equal(board.graphics().filter((g) => g.layer === "Edge.Cuts").length, 4);
  assert.ok(board.footprints().every((f) => f.pads.length > 0), "every footprint has the pads its library gives it");
  assert.equal(doc.graph.nodes.stack?.label, "JLCPCB JLC04161H-7628, 1.6 mm 4-layer");
});

test("a drag of a library footprint rewrites its place; its pads stay the library's", async () => {
  const doc = await open(RAIL, "Rail monitor.pcb.tsx");
  const text = doc.files[0]!.text;
  const u2 = (b: DocumentBoard) => b.footprints().find((f) => f.ref === "U2")!.id;
  const w = await written(RAIL, doc, (b) => b.setFootprintPos(u2(b), 15, 7));
  assert.equal(w.get("Rail monitor.pcb.tsx"), once(text, `      name="U2"\n      footprint="Package_TO_SOT_SMD:SOT-23-5"\n      library="Rail monitor.pretty"\n      pcbX={14}\n      pcbY={7}\n`, `      name="U2"\n      footprint="Package_TO_SOT_SMD:SOT-23-5"\n      library="Rail monitor.pretty"\n      pcbX={15}\n      pcbY={7}\n`));
});

test("a drawn line and a text are new <graphic> and <text> elements after the drawings; a new thickness is written on <board>", async () => {
  const doc = await open(RAIL, "Rail monitor.pcb.tsx");
  const w = await written(RAIL, doc, (b) => {
    b.addGraphicLine([{ x: 2, y: 2 }, { x: 8, y: 2 }], 0.15, "F.SilkS");
    b.addGraphicText("REV A", { x: 3, y: 4 }, "F.SilkS");
    b.setThickness(1.2);
  });
  const text = oneLine(w.get("Rail monitor.pcb.tsx")!);
  assert.match(text, /<board schematic="Rail monitor.sch.tsx" thickness=\{1.2\}/);
  const lines = text.split("\n");
  const last = lines.length - 1 - [...lines].reverse().findIndex((l) => l.includes(`<graphic kind="line" layer="Edge.Cuts"`));
  assert.match(lines[last + 1]!, /^ {4}<graphic kind="line" layer="F.SilkS" points=\{\[\[2, 2\], \[8, 2\]\]\} width=\{0.15\} id="[^"]+" \/>$/);
  assert.match(lines[last + 2]!, /^ {4}<text text="REV A" at=\{\[3, 4\]\} layer="F.SilkS" size=\{1\} thickness=\{0.15\} kind="user" id="[^"]+" \/>$/);
});

test("deleting a pour removes its element; the vias it named stay", async () => {
  const doc = await open(RAIL, "Rail monitor.pcb.tsx");
  const text = doc.files[0]!.text;
  const w = await written(RAIL, doc, (b) => assert.ok(b.removeElement(b.zones().find((z) => z.layers.includes("In2.Cu"))!.id)));
  assert.equal(w.get("Rail monitor.pcb.tsx"), once(text, `    <pour\n      layers={["In2.Cu"]}\n      points={[[27, 14.6], [36, 14.6], [36, 22.5], [27, 22.5]]}\n      terminals={[[0, ".VIA1"]]}\n    />\n`, ""));
});

test("the EEG air buffer: copper on a net keeps its net and uuid; new copper names the net it is on", async () => {
  const doc = await open(EEG, "Air buffer.pcb.tsx");
  const text = doc.files[0]!.text;
  // Delete one routed segment: its element goes, with its net and uuid.
  const first = text.split("\n").find((l) => l.includes("<trace ") && l.includes('net="AVDD"'))!;
  const at = /points=\{\[\[([\d.]+), ([\d.]+)\]/.exec(first)!;
  const gone = await written(EEG, doc, (b) =>
    assert.ok(b.removeElement(b.tracks().find((t) => t.points[0]!.x === Number(at[1]) && t.points[0]!.y === Number(at[2]))!.id)),
  );
  assert.equal(gone.get("Air buffer.pcb.tsx"), once(text, `${first}\n`, ""));
  // A new via on GND: its own element after the copper, naming its net, with the uuid the board view gave it.
  const added = await written(EEG, doc, (b) => b.addVia({ x: 1, y: 1 }, 0.6, 0.3, ["F.Cu", "B.Cu"], [...b.nets()].find(([, n]) => n === "GND")![0]));
  assert.match(oneLine(added.get("Air buffer.pcb.tsx")!), /\n {4}<via pcbX=\{1\} pcbY=\{1\} drill=\{0.3\} diameter=\{0.6\} net="GND" uuid="[0-9a-f-]+" \/>\n {2}<\/board>/);
});

test("a branch drawn from the middle of a new run cuts it into two traces, each with the uuid of its own leg, and KiCad export takes it", async () => {
  const doc = await open(EEG, "Air buffer.pcb.tsx");
  const board = new DocumentBoard(doc.graph);
  const gnd = [...board.nets()].find(([, n]) => n === "GND")![0];
  const run = board.addRun([{ x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 3 }], 0.25, "F.Cu", gnd);
  board.addRun([{ x: 3, y: 1 }, { x: 5, y: 1 }], 0.25, "F.Cu", gnd, [{ point: 0, contact: { kind: "run", id: run, point: "p1" } }]);
  const legs = (board.graph.nodes[run]!.inputs as { segmentUuids: string[] }).segmentUuids;
  const r = writeBackCode(doc, board.graph);
  if (r.kind !== "ok") assert.fail(r.reason);
  const files = new Map(r.writes.map((w) => [w.path, w.text]));
  const pieces = [...oneLine(files.get("Air buffer.pcb.tsx")!).matchAll(/<trace (?:name="\w+" )?layer="F.Cu" width=\{0.25\} points=\{(\[\[[^}]*\]\])\}[^<]*?segmentUuids=\{(\[[^}]*\])\}/g)].map((m) => ({ points: JSON.parse(m[1]!), uuids: JSON.parse(m[2]!) }));
  assert.deepEqual(
    pieces.filter((p) => legs.includes(p.uuids[0])),
    [
      { points: [[1, 1], [3, 1]], uuids: [legs[0]] },
      { points: [[3, 1], [3, 3]], uuids: [legs[1]] },
    ],
    "the run is cut at its joint; each piece names its own leg",
  );
  // The file runs to the same copper, as two runs and a branch, and KiCad export takes it.
  const again = await openCodeDocument(doc.files[0]!.path, files.get(doc.files[0]!.path)!, { ...folder(EEG), read: async (p) => files.get(p) ?? folder(EEG).read(p) });
  const copper = (b: DocumentBoard) => b.tracks().flatMap((t) => t.points.slice(1).map((q, i) => [t.points[i]!, q].map((p) => `${p.x},${p.y}`).sort().join(" "))).sort();
  assert.deepEqual(copper(new DocumentBoard(again.graph)), copper(board));
  const pcb = exportKicadPcb(again.graph)!;
  const uuids = [...pcb.matchAll(/\(segment [\s\S]*?\(uuid "([^"]+)"\)/g)].map((m) => m[1]);
  assert.equal(new Set(uuids).size, uuids.length, "every exported segment has its own uuid");
  for (const id of legs) assert.ok(uuids.includes(id), `the leg ${id} is exported with its uuid`);
});

test("a pad moved to another net is written into the netlist circuit's schematic, not the board", async () => {
  const doc = await open(EEG, "Air buffer.pcb.tsx");
  const sch = doc.files[1]!;
  assert.equal(sch.path, "Air buffer.sch.tsx");
  const w = await written(EEG, doc, (b) => {
    const r1 = b.footprints().find((f) => f.ref === "R1")!;
    const pad = r1.pads.find((p) => p.number === "2")!;
    b.setPadNet(pad.id, [...b.nets()].find(([, n]) => n === "GND")![0]);
  });
  assert.deepEqual([...w.keys()], ["Air buffer.sch.tsx"], "the board file does not change");
  const now = w.get("Air buffer.sch.tsx")!;
  assert.equal(now, once(once(sch.text, `<net name="GND" pins={[".C2 > .pin2", ".U1 > .pin3", ".C1 > .pin2", ".J1 > .pin2"]} />`, `<net name="GND" pins={[".C2 > .pin2", ".U1 > .pin3", ".C1 > .pin2", ".J1 > .pin2", ".R1 > .pin2"]} />`), `<net name="VCM" pins={[".R1 > .pin2", ".J1 > .pin5"]} />`, `<net name="VCM" pins={[".J1 > .pin5"]} />`));
});

test("a board meaning holds what a KiCad board carries: its forms, net codes and each copper object's identity", async () => {
  const doc = await open(EEG, "Air buffer.pcb.tsx");
  const key = boardMeaningKey(doc.graph);
  for (const fact of ["(paper", "19a9fa3c-4918-454e-b25b-fae2d4091936", "AVDD"]) assert.ok(key.includes(fact), fact);
  const bare: OpGraph = { ...doc.graph, nodes: { ...doc.graph.nodes, cu_1: { ...doc.graph.nodes.cu_1!, inputs: { ...doc.graph.nodes.cu_1!.inputs, uuid: "another" } } } };
  assert.notEqual(boardMeaningKey(bare), key, "a run's uuid is part of what the board says");
});

test("a field set on a part with a library footprint is the schematic's: it is written into the schematic's code", async () => {
  const doc = await open(RAIL, "Rail monitor.pcb.tsx");
  const files = await written(RAIL, doc, (b) => b.setFootprintProperty(b.footprints().find((f) => f.ref === "U1")!.id, "MPN", "OPA2333AIDR"));
  assert.deepEqual([...files.keys()], ["Rail monitor.sch.tsx"]);
  assert.match(oneLine(files.get("Rail monitor.sch.tsx")!), /name="U1" symbol="Amplifier_Operational:LM358" library="Rail monitor\.kicad_sym" value="LM358" schX=\{139\.7\} schY=\{63\.5\} mpn="OPA2333AIDR"/);
});

test("a pad changed on a library footprint is refused, naming the library file that holds it", async () => {
  const doc = await open(RAIL, "Rail monitor.pcb.tsx");
  const graph = structuredClone(doc.graph);
  const u1 = Object.values(graph.nodes).find((n) => n.inputs.ref === "U1")!;
  (u1.inputs.pins as { pad?: { size: { w: number } } }[])[0]!.pad!.size.w += 0.1;
  const r = writeBackCode(doc, graph);
  assert.equal(r.kind, "refused");
  assert.match(r.kind === "refused" ? r.reason : "", /^U1's footprint is Rail monitor\.pretty\/SOIC-8_3\.9x4\.9mm_P1\.27mm\.kicad_mod; its pads and properties are written there/);
});
