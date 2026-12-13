// THE PCB EDITOR'S EDITS, ON THE ONE BOARD MODEL — and KiCad crossed only at import and export.
//
// Each edit is checked where it lands: in the saved document (a save and reopen), in the board
// a fresh projection reads, and in the `.kicad_pcb` the exporter writes, read back by a raw reader
// that shares no code with the importer.

import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { projectBoard } from "./board-view";
import { importKicad, footprintPart } from "../../model/kicad-import";
import { exportKicadPcb } from "../../model/kicad-export";
import { documentNetlist, readConductors, readParts } from "../../model/circuit";
import { reopenEda } from "../../model/reopen.test-util";
import { rawKicadBoard } from "../../model/kicad-raw.test-util";
import { PCB_TEXT } from "../../model/fixtures.test-util";
import { instantiateFootprint } from "./footprint-lib";
import { placeUnplacedParts } from "../../ui/lib/engine/place-parts";

const fixture = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const KICAD = "../../../../../../tests/workbench/fixtures/kicad/";
const board = () => projectBoard(importKicad({ pcbText: PCB_TEXT }, { id: "f" }).graph);
const saved = (b: ReturnType<typeof board>) =>
  projectBoard(reopenEda(b.graph));
/** Connectivity as a set: an export writes a net's pins in footprint order, not binding order. */
const nets = (graph: ReturnType<typeof board>["graph"]) =>
  documentNetlist(graph)
    .nets.map(
      (n) =>
        `${n.name}: ${n.nodes
          .map((p) => `${p.ref}.${p.pin}`)
          .sort()
          .join(" ")}`,
    )
    .sort();

test("move, rotate and flip address a part by id and reach the saved document and the export", () => {
  const b = board();
  // A copy: the board keeps its own views in step with an edit.
  const r1 = structuredClone(b.footprints().find((f) => f.ref === "R1")!);
  const padsBefore = r1.pads.map((p) => ({ ...p.at }));
  b.moveFootprint(r1.id, 2.5, -1.25);
  b.rotateFootprint(r1.id, 90);
  const after = saved(b)
    .footprints()
    .find((f) => f.id === r1.id)!;
  assert.deepEqual(after.at, { x: r1.at.x + 2.5, y: r1.at.y - 1.25 });
  assert.equal(after.rot, (r1.rot + 90) % 360);
  // The pads turned with the part about its own origin.
  assert.ok(after.pads.some((p, i) => Math.abs(p.at.x - padsBefore[i]!.x) > 1e-6));
  const raw = rawKicadBoard(exportKicadPcb(b.graph)!).footprints.find((f) => f.ref === "R1")!;
  assert.deepEqual([raw.at.x, raw.at.y, raw.at.rot], [after.at.x, after.at.y, after.rot]);
  for (const pad of raw.pads) {
    const native = after.pads.find((p) => p.number === pad.number)!;
    assert.ok(Math.hypot(pad.board.x - native.at.x, pad.board.y - native.at.y) < 1e-9, pad.number);
  }

  b.flipFootprint(r1.id);
  const flipped = saved(b)
    .footprints()
    .find((f) => f.id === r1.id)!;
  assert.equal(flipped.layer, "B.Cu");
  assert.ok(flipped.pads.every((p) => p.layers.every((l) => !l.startsWith("F."))));
  b.flipFootprint(r1.id);
  assert.deepEqual(
    saved(b)
      .footprints()
      .find((f) => f.id === r1.id)!.pads,
    after.pads,
  );
});

test("a pad's net is a binding: changing it moves the pin between nets and nowhere else", () => {
  const b = board();
  const r1 = b.footprints().find((f) => f.ref === "R1")!;
  const pad = r1.pads.find((p) => p.number === "2")!;
  const gnd = [...b.nets()].find(([, name]) => name === "GND")![0];
  const before = documentNetlist(b.graph);
  b.setPadNet(pad.id, gnd);
  const pins = (graph: typeof b.graph, net: string) =>
    documentNetlist(graph)
      .nets.find((n) => n.name === net)!
      .nodes.map((n) => `${n.ref}.${n.pin}`)
      .sort();
  assert.ok(pins(b.graph, "GND").includes("R1.2"));
  assert.ok(!(documentNetlist(b.graph).nets.find((n) => n.name === "OUT")?.nodes ?? []).length);
  assert.equal(
    saved(b)
      .footprints()
      .find((f) => f.id === r1.id)!
      .pads.find((p) => p.number === "2")!.netName,
    "GND",
  );
  // Every other pin keeps its net.
  for (const net of before.nets)
    for (const node of net.nodes)
      if (`${node.ref}.${node.pin}` !== "R1.2")
        assert.ok(pins(b.graph, net.name).includes(`${node.ref}.${node.pin}`));
  b.setPadNet(pad.id, 0);
  assert.ok(!pins(b.graph, "GND").includes("R1.2"));
});

test("removing one leg of a run splits it; the pieces keep their net and save", () => {
  const b = board();
  const net = [...b.nets()].find(([, n]) => n === "OUT")![0];
  const run = b.addRun(
    [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
      { x: 5, y: 5 },
      { x: 10, y: 5 },
    ],
    0.25,
    "F.Cu",
    net,
  );
  assert.deepEqual(
    b
      .tracks()
      .filter((t) => t.node === run)
      .map((t) => t.id),
    [`${run}#0`, `${run}#1`, `${run}#2`],
  );
  const before = new Set(readConductors(b.graph).map((c) => c.node.id));
  assert.ok(b.removeElement(`${run}#1`));
  const pieces = readConductors(b.graph).filter((c) => c.node.id === run || !before.has(c.node.id));
  assert.deepEqual(
    pieces.map((c) => c.params.points.map((p) => [p.x, p.y])),
    [
      [
        [0, 0],
        [5, 0],
      ],
      [
        [5, 5],
        [10, 5],
      ],
    ],
  );
  const s = saved(b);
  const ids = new Set(pieces.map((c) => c.node.id));
  assert.deepEqual(
    s
      .tracks()
      .filter((t) => ids.has(t.node))
      .map((t) => t.net),
    [net, net],
  );
  b.setTrackEndpoints(pieces[1]!.node.id, [
    { x: 6, y: 6 },
    { x: 11, y: 6 },
  ]);
  assert.deepEqual(
    saved(b)
      .tracks()
      .find((t) => t.id === pieces[1]!.node.id)!
      .points.map((p) => [p.x, p.y]),
    [
      [6, 6],
      [11, 6],
    ],
  );
});

test("a part's properties, the thickness and the copper layer count are document edits", () => {
  const b = board();
  const r1 = b.footprints().find((f) => f.ref === "R1")!;
  b.setFootprintProperty(r1.id, "MPN", "RC0805FR-0710KL");
  b.setFootprintProperty(r1.id, "Value", "10k");
  b.setThickness(0.8);
  b.setCopperLayerCount(4);
  const s = saved(b);
  const after = s.footprints().find((f) => f.id === r1.id)!;
  assert.equal(after.properties?.MPN, "RC0805FR-0710KL");
  assert.equal(after.value, "10k");
  assert.equal(s.thickness, 0.8);
  assert.deepEqual(s.copperLayers(), ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]);
  const raw = rawKicadBoard(exportKicadPcb(b.graph)!);
  assert.equal(raw.thickness, 0.8);
  assert.deepEqual(raw.copperLayers, ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]);
  b.setFootprintProperty(r1.id, "MPN", "");
  assert.equal(
    projectBoard(b.graph)
      .footprints()
      .find((f) => f.id === r1.id)!.properties?.MPN,
    undefined,
  );
});

test("a library footprint becomes a part, and an unplaced schematic part gets its footprint's pads", () => {
  const b = board();
  const mod = `(footprint "Test:TP" (layer "F.Cu")
    (property "Reference" "REF**") (property "Value" "TP")
    (pad "1" smd circle (at 0 0) (size 1 1) (layers "F.Cu" "F.Mask")))`;
  const form = instantiateFootprint(mod, { ref: "TP7", at: { x: 3, y: 4 }, layer: "F.Cu" });
  const id = b.addFootprint(footprintPart(form, b.layers()));
  const tp = saved(b)
    .footprints()
    .find((f) => f.id === id)!;
  assert.equal(tp.ref, "TP7");
  assert.deepEqual(tp.at, { x: 3, y: 4 });
  assert.equal(tp.pads.length, 1);
  assert.ok(b.removeElement(id), "a part only on the board leaves the circuit");
  assert.ok(!readParts(b.graph).some((p) => p.node.id === id));

  // A part with pins but no placement: the shape a schematic edit leaves.
  const graph = structuredClone(b.graph);
  const r1 = readParts(graph).find((p) => p.params.ref === "R1")!;
  delete (graph.nodes[r1.node.id]!.inputs as { placement?: unknown }).placement;
  const unplaced = projectBoard(graph);
  assert.deepEqual(unplaced.unplaced, ["R1"]);
  const r = `(footprint "R" (layer "F.Cu") (property "Reference" "R") (property "Value" "R")
    (pad "1" smd rect (at -1 0) (size 1 1) (layers "F.Cu")) (pad "2" smd rect (at 1 0) (size 1 1) (layers "F.Cu")))`;
  const report = placeUnplacedParts(unplaced, (fp) => (fp === r1.params.footprint ? r : null));
  assert.deepEqual(
    report.placed.map((p) => p.ref),
    ["R1"],
  );
  assert.deepEqual(unplaced.unplaced, []);
  // The pins keep their nets: the schematic's connectivity is untouched by placing the part.
  assert.deepEqual(nets(unplaced.graph), nets(b.graph));
});

test("an undo restores the document before the edit, exactly", () => {
  const b = board();
  const before = b.graph;
  b.rotateFootprint(b.footprints()[0]!.id, 90);
  b.addVia({ x: 1, y: 1 }, 0.6, 0.3, ["F.Cu", "B.Cu"], 0);
  const after = b.graph;
  b.setGraph(before);
  assert.deepEqual(saved(b).footprints(), projectBoard(before).footprints());
  assert.equal(b.vias().length, projectBoard(before).vias().length);
  b.setGraph(after);
  assert.equal(b.vias().length, projectBoard(before).vias().length + 1);
});

/**
 * THE RECORDED KiCad FIXTURES (`pnpm workbench:kicad-fixtures`): a board KiCad itself plotted and
 * placed, imported, exported and imported again. Everything the model holds must survive both crossings,
 * and the placement must agree with KiCad's own position file.
 */
for (const name of ["indicator", "interf_u"] as const) {
  test(`KiCad round trip on the recorded ${name} board`, () => {
    const text =
      name === "indicator"
        ? fixture(`${KICAD}indicator/indicator.kicad_pcb`)
        : fixture("../../model/__fixtures__/interf_u.kicad_pcb");
    const first = importKicad({ pcbText: text }, { id: name }).graph;
    const exported = exportKicadPcb(first)!;
    const second = importKicad({ pcbText: exported }, { id: name }).graph;
    const a = projectBoard(first);
    const b = projectBoard(second);
    const strip = <T extends { id: string; node: string }>(xs: T[]) =>
      xs.map(({ id: _, node: __, ...rest }) => rest);
    assert.deepEqual(strip(b.footprints()), strip(a.footprints()));
    assert.deepEqual(strip(b.tracks()), strip(a.tracks()));
    assert.deepEqual(strip(b.arcs()), strip(a.arcs()));
    assert.deepEqual(strip(b.vias()), strip(a.vias()));
    assert.deepEqual(strip(b.zones()), strip(a.zones()));
    assert.deepEqual(strip(b.graphics()), strip(a.graphics()));
    assert.deepEqual(nets(second), nets(first));
    // Against the source text, read raw: the same parts, pads and nets, and the same copper census.
    const raw = rawKicadBoard(text);
    const out = rawKicadBoard(exported);
    assert.deepEqual(
      out.footprints.map((f) => [f.ref, f.at, f.pads.map((p) => [p.number, p.netName])]).sort(),
      raw.footprints.map((f) => [f.ref, f.at, f.pads.map((p) => [p.number, p.netName])]).sort(),
    );
    for (const tag of ["segment", "arc", "via", "zone", "dimension"])
      assert.equal(out.count(tag), raw.count(tag), tag);
    assert.ok(a.footprints().length > 0 && a.tracks().length > 0);
  });
}

test("the imported indicator board's placement agrees with KiCad's own position file", () => {
  const b = projectBoard(
    importKicad({ pcbText: fixture(`${KICAD}indicator/indicator.kicad_pcb`) }, { id: "i" }).graph,
  );
  const rows = fixture(`${KICAD}indicator/pos.csv`)
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => line.split(",").map((c) => c.replace(/"/g, "")));
  assert.ok(rows.length >= 2);
  const fp = (ref: string) => b.footprints().find((f) => f.ref === ref)!;
  const [first] = rows;
  for (const [ref, , , x, y, rot, side] of rows) {
    const f = fp(ref!);
    // KiCad's position file is y-up and relative to its own origin, so differences are compared.
    assert.ok(Math.abs(f.at.x - fp(first![0]!).at.x - (Number(x) - Number(first![3]))) < 1e-6, ref);
    assert.ok(
      Math.abs(-(f.at.y - fp(first![0]!).at.y) - (Number(y) - Number(first![4]))) < 1e-6,
      ref,
    );
    assert.equal(((f.rot % 360) + 360) % 360, Number(rot) % 360, ref);
    assert.equal(f.layer === "B.Cu" ? "bottom" : "top", side, ref);
  }
});
