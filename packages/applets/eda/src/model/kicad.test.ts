// KICAD AS AN IMPORT — and an export honest enough to be interop.
//
// The claims worth pinning down are the ones that decide whether the format change was real:
//
//   · an import produces exactly the connectivity `computeNetlist` finds in the same file — the native
//     document is not a lossy summary of the circuit, it IS the circuit,
//   · the board leads when a project has one, and the schematic still supplies the pin NAMES,
//   · an export re-emits something KiCad parses, with the same pads on the same nets,
//   · native → KiCad → native is IDENTITY for everything modelled,
//   · what an import could not carry natively is REPORTED — carried verbatim, attached, or named as a gap,
//   · a cross-section is read only when the file states one, and no number is ever invented,
//   · a part the format can hold and a `.kicad_pcb` cannot makes the EXPORT throw, not the document break.
//
// Every claim has a must-fail control beside it: an assertion that fails if the check is insensitive to
// the thing it is guarding.

import assert from "node:assert/strict";
import test from "node:test";
import { computeNetlist, __buildInvocations } from "../lib/engine/connectivity";
import { SchDocument } from "../lib/model/sch-doc";
import { rawKicadBoard } from "./kicad-raw.test-util";
import { unextrudableReason } from "./layer-stack";
import { documentNetlist, readParts, readNets, readConductors, stackOf, boardParams } from "./circuit";
import { constraintModel } from "../lib/layout/constraints";
import { kicadHandoff } from "../lib/layout/kicad";
import { importKicad } from "./kicad-import";
import { exportKicadPcb, exportKicadSch } from "./kicad-export";
import { PCB_TEXT, PCB_WITH_STACKUP, SCH_TEXT } from "./fixtures.test-util";
import { appendChannel, removeChannelFrom } from "@commandagi/document/graph";
import { serialize } from "../lib/core/sexpr";

/** Connectivity as `REF.PIN -> NET`, the form both a netlist and a graph can be flattened into. */
function wiring(netlist: {
  nets: { name: string; nodes: { ref: string; pin: string }[] }[];
}): string[] {
  const out: string[] = [];
  for (const net of netlist.nets)
    for (const node of net.nodes) out.push(`${node.ref}.${node.pin} -> ${net.name}`);
  return out.sort();
}

/** Every pad on a board as `REF.PAD -> NET`, read from the raw text. */
function padNets(pcbText: string): string[] {
  const pcb = rawKicadBoard(pcbText);
  const rows: string[] = [];
  for (const fp of pcb.footprints)
    for (const pad of fp.pads) rows.push(`${fp.ref}.${pad.number} -> ${pad.netName || "—"}`);
  return rows.sort();
}

test("importing a schematic reproduces exactly the connectivity computeNetlist finds in it", () => {
  const { graph } = importKicad({ schText: SCH_TEXT }, { id: "f" });
  const fromEngine = computeNetlist(SchDocument.parse(SCH_TEXT));
  assert.deepEqual(wiring(documentNetlist(graph)), wiring(fromEngine));
  // And it is the real divider, not an empty agreement between two empty answers.
  assert.deepEqual(wiring(documentNetlist(graph)), [
    "#PWR01.1 -> VCC",
    "#PWR02.1 -> GND",
    "R1.1 -> VCC",
    "R1.2 -> OUT",
    "R2.1 -> OUT",
    "R2.2 -> GND",
  ]);
  // MUST-FAIL CONTROL: the comparison has to be sensitive to the wiring. Cutting the wire that joins the
  // two resistors splits OUT in two, and an import that ignored the drawing would not notice.
  const cut = SCH_TEXT.replace('(wire (pts (xy 100 103.81) (xy 100 106.19)) (uuid "w1"))', "");
  const severed = importKicad({ schText: cut }, { id: "f" }).graph;
  assert.notDeepEqual(wiring(documentNetlist(severed)), wiring(fromEngine));
});

test("importing a board reproduces the pads' own account of the nets", () => {
  const { graph, report } = importKicad({ pcbText: PCB_TEXT }, { id: "f" });
  assert.equal(report.connectivity.from, "board");
  assert.deepEqual(wiring(documentNetlist(graph)), [
    "C1.1 -> GND",
    "C1.2 -> GND", // two pins of ONE part on ONE net stay two contacts, not one
    "R1.1 -> VCC",
    "R1.2 -> OUT",
  ]);
  // MUST-FAIL CONTROL: an unconnected pad must mint no net. TP1 has one pad naming none.
  assert.equal(
    readNets(graph).some((n) => n.name === "TP1"),
    false,
  );
  assert.equal(readParts(graph).find((p) => p.params.ref === "TP1")!.params.pins.length, 1);
});

test("a schematic beside a board supplies the pin NAMES, and never a second account of the wiring", () => {
  const named = SCH_TEXT.replace(
    '(name "~" (effects (font (size 1.27 1.27)))) (number "1"',
    '(name "IN" (effects (font (size 1.27 1.27)))) (number "1"',
  );
  const { graph, report } = importKicad({ pcbText: PCB_TEXT, schText: named }, { id: "f" });
  const r1 = readParts(graph).find((p) => p.params.ref === "R1")!;
  assert.deepEqual(
    r1.params.pins.map((p) => `${p.number}${p.name ? ` ${p.name}` : ""}`),
    ["1 IN", "2"],
  );
  assert.equal(r1.params.symbol, "Device:R", "the schematic also says which symbol the part is");
  assert.equal(report.connectivity.from, "board");
  // MUST-FAIL CONTROL: the sheet-only power symbols must NOT become parts of a board-read circuit.
  assert.equal(
    readParts(graph).some((p) => p.params.ref === "#PWR01"),
    false,
  );
});

test("when the two documents disagree, the import says so instead of picking quietly", () => {
  // Move R1 pin 2 to GND on the BOARD only. The schematic still says OUT.
  const rewired = PCB_TEXT.replace(
    '(size 1.025 1.4) (layers "F.Cu") (roundrect_rratio 0.25) (net 2 "OUT")',
    '(size 1.025 1.4) (layers "F.Cu") (roundrect_rratio 0.25) (net 3 "GND")',
  );
  const { report } = importKicad({ pcbText: rewired, schText: SCH_TEXT }, { id: "f" });
  assert.deepEqual(report.connectivity.disagreements, [
    "R1.2: the board says GND, the schematic says OUT",
  ]);
  // MUST-FAIL CONTROL: an agreeing pair must report NO disagreements, or the check is just noise.
  assert.deepEqual(
    importKicad({ pcbText: PCB_TEXT, schText: SCH_TEXT }, { id: "f" }).report.connectivity
      .disagreements,
    [],
  );
});

test("the import REPORTS the tolerance it derived connectivity with, and the margin under it", () => {
  // THE ONE PLACE A DRAWING BECOMES A BINDING. Until 2026-09-03 the two numbers that decide it
  // (`TOL = 0.01`, `QUANT = 1000`) were module-private literals no report ever mentioned: a sheet
  // whose points landed 0.011 mm apart was two nets and at 0.009 mm one net, with nothing in the
  // output that said which threshold had been applied. `connectivity.from` and `disagreements` were
  // already reported; the threshold that produced them was not.
  const sch = importKicad({ schText: SCH_TEXT }, { id: "f" }).report.connectivity;
  assert.equal(sch.from, "schematic");
  assert.ok(sch.tolerance, "a schematic import reported no tolerance");
  assert.equal(sch.tolerance.onSegmentMm, 0.01);
  assert.equal(sch.tolerance.quantumMm, 0.001);
  assert.equal(sch.tolerance.authored, false);
  // The MARGIN, which is the number that makes the threshold checkable rather than trusted: the
  // closest pair this sheet keeps apart must be comfortably wider than the tolerance applied to it.
  assert.ok(
    sch.tolerance.closestDistinctMm !== null &&
      sch.tolerance.closestDistinctMm > sch.tolerance.onSegmentMm * 10,
    `no margin: closest pair ${String(sch.tolerance.closestDistinctMm)} vs tolerance ${sch.tolerance.onSegmentMm}`,
  );

  // MUST-FAIL CONTROL — a BOARD-ONLY import derives nothing from geometry (its connectivity is the
  // declared `eda.net` bindings), so a tolerance there would be a fiction. It reports null.
  const board = importKicad({ pcbText: PCB_TEXT }, { id: "f" }).report.connectivity;
  assert.equal(board.from, "board");
  assert.equal(board.tolerance, null);
});

test("a schematic import runs the connectivity derivation exactly ONCE, not once for the netlist and once for the tolerance report", () => {
  // `build()` is pure, so a caller that invokes it twice for one sheet produces byte-identical output
  // on both calls — comparing the two RESULTS proves nothing about whether it happened. Only counting
  // the calls can prove it. This is `computeNetlistAndTolerance`'s whole reason to exist: `kicad-import.ts`
  // used to call `computeNetlist(schDoc)` for the graph and a (now-deleted) standalone
  // `connectivityTolerance(schDoc)` for the report separately, which ran the union-find over every pin,
  // wire and label on the sheet twice per import.
  //
  // The counter is read as a DELTA across the call under test, never reset to zero: `__buildInvocations`
  // is shared module state, and other tests in this file run earlier in registration order and may
  // have already incremented it — a reset-to-zero export would make this test order-dependent on
  // every other test in the file. Before/after is safe regardless of what ran first.
  const before = __buildInvocations;
  const { report } = importKicad({ schText: SCH_TEXT }, { id: "f" });
  assert.ok(report.connectivity.tolerance, "the import reported no tolerance to have derived");
  const importCalls = __buildInvocations - before;
  assert.equal(
    importCalls,
    1,
    `importing a schematic invoked the connectivity derivation ${importCalls} time(s), not 1 — ` +
      `a second derivation crept back in`,
  );

  // MUST-FAIL CONTROL: the counter must be sensitive to a genuine second call, or it is measuring
  // nothing. `computeNetlist` on its own performs exactly one.
  const before2 = __buildInvocations;
  computeNetlist(SchDocument.parse(SCH_TEXT));
  assert.equal(
    __buildInvocations - before2,
    1,
    "the control call itself should invoke build() exactly once",
  );
});

test("an export re-emits a board KiCad parses, with the same pads on the same nets", () => {
  const { graph } = importKicad({ pcbText: PCB_TEXT }, { id: "f" });
  const text = exportKicadPcb(graph);
  assert.ok(text, "a document with a board exports one");
  const pcb = rawKicadBoard(text);
  assert.deepEqual(padNets(text), padNets(PCB_TEXT));
  assert.deepEqual(pcb.footprints.map((f) => f.ref).sort(), ["C1", "R1", "TP1"]);
  assert.equal(pcb.footprints.find((f) => f.ref === "C1")!.layer, "B.Cu");
  assert.equal(pcb.thickness, 1.6);
  assert.deepEqual(pcb.copperLayers, ["F.Cu", "B.Cu"]);
  // The routed copper and the board outline came back too — they are the document's, not the source's.
  assert.equal(pcb.count("segment"), 1);
  assert.equal(pcb.count("via"), 1);
  assert.equal(
    pcb.root.items.filter((n) => /^\(gr_\w+ [\s\S]*\(layer "Edge\.Cuts"\)/.test(serialize(n).replace(/\s+/g, " "))).length,
    1,
  );
  // MUST-FAIL CONTROL: a schematic-only circuit must NOT get a board invented for it.
  assert.equal(exportKicadPcb(importKicad({ schText: SCH_TEXT }, { id: "f" }).graph), null);
});

test("native → KiCad → native is identity for everything the format models", () => {
  const first = importKicad({ pcbText: PCB_TEXT }, { id: "f" }).graph;
  const round = importKicad({ pcbText: exportKicadPcb(first)! }, { id: "f" }).graph;
  assert.deepEqual(wiring(documentNetlist(round)), wiring(documentNetlist(first)));
  assert.deepEqual(
    readParts(round).map((p) => p.params),
    readParts(first).map((p) => p.params),
  );
  assert.deepEqual(boardParams(round), boardParams(first));
  assert.deepEqual(
    readNets(round).map((n) => [n.name, n.params]),
    readNets(first).map((n) => [n.name, n.params]),
  );
  // MUST-FAIL CONTROL: the comparison has to see a real change. Renaming a net must survive the trip and
  // must NOT compare equal to the original — otherwise the identity above would hold for anything.
  const renamed = structuredClone(first);
  const outNode = Object.values(renamed.nodes).find((n) => n.label === "OUT")!;
  outNode.label = "SENSE";
  const afterRename = importKicad({ pcbText: exportKicadPcb(renamed)! }, { id: "f" }).graph;
  assert.ok(wiring(documentNetlist(afterRename)).includes("R1.2 -> SENSE"));
  assert.notDeepEqual(wiring(documentNetlist(afterRename)), wiring(documentNetlist(first)));
});

test("an edit made in the graph reaches the exported board", () => {
  const { graph } = importKicad({ pcbText: PCB_TEXT }, { id: "f" });
  let next = structuredClone(graph);
  // R1.2 leaves OUT and joins GND — one binding moved, which is the whole edit.
  const out = Object.values(next.nodes).find((n) => n.label === "OUT")!;
  const gnd = Object.values(next.nodes).find((n) => n.label === "GND")!;
  const r1 = Object.values(next.nodes).find((n) => n.label === "R1")!;
  next = removeChannelFrom(next, out.id, "pins", { node: r1.id, port: "2" });
  next = appendChannel(next, r1.id, "2", gnd.id, "pins");

  const written = exportKicadPcb(next)!;
  assert.deepEqual(padNets(written), [
    "C1.1 -> GND",
    "C1.2 -> GND",
    "R1.1 -> VCC",
    "R1.2 -> GND",
    "TP1.1 -> —",
  ]);
  // The net kept its own code rather than minting a duplicate.
  const pcb = rawKicadBoard(written);
  assert.equal(
    pcb.footprints.find((f) => f.ref === "R1")!.pads.find((p) => p.number === "2")!.net,
    pcb.netCode.get("GND"),
  );
  // MUST-FAIL CONTROL: the OTHER pad of the same part is untouched. A writer that rewrote a whole
  // footprint, or only the pads it found wired, would pass the line above and fail here.
  assert.ok(padNets(written).includes("R1.1 -> VCC"));
});

test("a part the circuit can hold and a KiCad board cannot makes the EXPORT throw, naming it", () => {
  const { graph } = importKicad({ pcbText: PCB_TEXT }, { id: "f" });
  const withUnplaced = structuredClone(graph);
  const r1 = Object.values(withUnplaced.nodes).find((n) => n.label === "R1")!;
  withUnplaced.nodes.part_U9 = {
    id: "part_U9",
    type: r1.type,
    label: "U9",
    inputs: { ref: "U9", pins: [] },
  };
  assert.throws(() => exportKicadPcb(withUnplaced), /U9.*has not been placed/s);
  // MUST-FAIL CONTROL: the DOCUMENT is still fine — an unplaced part is a state the native format holds,
  // and only the KiCad export refuses it. If this threw too, the format would not be native at all.
  assert.equal(readParts(withUnplaced).length, 4);
  assert.equal(documentNetlist(withUnplaced).components.length, 4);
});

test("a KiCad project's net classes are the imported board's <netclass> elements", () => {
  const net = documentNetlist(importKicad({ pcbText: PCB_TEXT, schText: SCH_TEXT }, { id: "f" }).graph).nets[0]!.name;
  const proText = JSON.stringify({ net_settings: { classes: [{ name: "Default", clearance: 0.15 }, { name: "Wide", track_width: 0.6 }], netclass_assignments: { [net]: "Wide" } } });
  const { graph } = importKicad({ pcbText: PCB_TEXT, schText: SCH_TEXT, proText }, { id: "f" });
  const classes = (boardParams(graph) as unknown as { constraints?: { name: string; nets: string[]; width?: number; clearance?: number }[] }).constraints ?? [];
  assert.deepEqual(classes.map((c) => [c.name, c.nets, c.width, c.clearance]), [["Default", ["*"], undefined, 0.15], ["Wide", [net], 0.6, undefined]]);
});

test("what the import could not carry natively is reported, not dropped", () => {
  const { graph, report } = importKicad(
    { pcbText: PCB_TEXT, schText: SCH_TEXT, proText: '{"board":{}}' },
    { id: "f" },
  );
  const tags = report.carried.map((r) => r.tag);
  // Setup and property forms remain exchange extras; supported graphic geometry is now native.
  for (const tag of ["setup", "paper", "property"]) {
    assert.ok(tags.includes(tag), `${tag} must be named in the report`);
  }
  assert.ok(boardParams(graph)!.boardArtwork!.graphics.length > 0);
  assert.ok(!tags.includes("gr_line") && !tags.includes("fp_line"));
  assert.deepEqual(report.attached.map((a) => a.name).sort(), [
    "project.kicad_pro",
    "schematic.kicad_sch",
  ]);
  assert.match(report.attached.find((a) => a.name === "schematic.kicad_sch")!.why, /drawing/i);
  assert.ok(
    report.gaps.some((g) => /no cross-section/i.test(g)),
    "a board with no stackup says its solid is not derivable",
  );
  // Carried means CARRIED: the forms are in the document, so the export puts them back.
  const text = exportKicadPcb(graph)!;
  assert.ok(text.includes("pad_to_mask_clearance"), "the setup block survived the round trip");
  assert.ok(text.includes("Edge.Cuts"), "the board outline survived the round trip");
  assert.equal(
    exportKicadSch(graph),
    SCH_TEXT,
    "the schematic drawing is re-emitted exactly as it came in",
  );
  // MUST-FAIL CONTROL: the report must be a report, not a constant. A document with no attachments and no
  // unmodelled forms says so.
  const bare = importKicad(
    { pcbText: '(kicad_pcb (version 20240108) (layers (0 "F.Cu" signal)) (net 0 ""))' },
    { id: "f" },
  );
  assert.deepEqual(bare.report.attached, []);
  assert.deepEqual(bare.report.carried, []);
});

test("a cross-section is read only when the file states one, and never invented", () => {
  // The ordinary case: a board that says nothing about what it is made of.
  const plain = importKicad({ pcbText: PCB_TEXT }, { id: "f" }).graph;
  assert.equal(stackOf(plain), null);

  // The board that DOES carry a stackup: every stated value is read, and the one it omits stays omitted.
  const { graph, report } = importKicad({ pcbText: PCB_WITH_STACKUP }, { id: "f" });
  const stack = stackOf(graph);
  assert.ok(stack, "a stated cross-section is imported");
  assert.deepEqual(
    stack.layers.map((l) => l.name),
    ["F.Cu", "dielectric 1", "B.Cu"],
  );
  assert.deepEqual(
    stack.layers.map((l) => l.role),
    ["conductor", "dielectric", "conductor"],
  );
  assert.equal(stack.layers[0]!.thickness, 0.035);
  assert.equal(stack.layers[1]!.material?.dk, 4.5);
  assert.equal(stack.layers[1]!.material?.df, 0.02);
  // MUST-FAIL CONTROL — the one that matters most in this file. B.Cu states no thickness, so it HAS no
  // thickness, and the design's solid is not derivable. A default copper weight here would be believed.
  assert.equal(stack.layers[2]!.thickness, undefined);
  assert.match(unextrudableReason(stack)!, /states no thickness for B\.Cu/);
  assert.equal(
    report.gaps.some((g) => /no cross-section/i.test(g)),
    false,
    "this board DOES state one",
  );

  // And it round-trips: the stack goes back into `(setup (stackup …))` where KiCad keeps it.
  const back = stackOf(importKicad({ pcbText: exportKicadPcb(graph)! }, { id: "f" }).graph);
  assert.deepEqual(
    back?.layers.map((l) => [l.name, l.thickness]),
    stack.layers.map((l) => [l.name, l.thickness]),
  );
});

test("a schematic-only circuit reports what having no board means, and exports no board", () => {
  const { graph, report } = importKicad({ schText: SCH_TEXT }, { id: "f" });
  assert.equal(report.connectivity.from, "schematic");
  assert.ok(report.gaps.some((g) => /no board/i.test(g)));
  // A symbol pin wired to nothing is not in the netlist, so it is not on the imported part either — said
  // out loud rather than discovered later by a user counting pins.
  assert.ok(report.gaps.some((g) => /wired to nothing/i.test(g)));
  assert.equal(boardParams(graph), null);
  assert.equal(exportKicadPcb(graph), null);
  // MUST-FAIL CONTROL: it is still a complete circuit — parts, values and every net.
  assert.deepEqual(
    readParts(graph).map((p) => p.params.ref),
    ["#PWR01", "#PWR02", "R1", "R2"],
  );
  assert.equal(readParts(graph).find((p) => p.params.ref === "R1")!.params.value, "10k");
  assert.deepEqual(
    readNets(graph).map((n) => n.name),
    ["GND", "OUT", "VCC"],
  );
});

test("a KiCad rule area is the board's <keepout>, not a netless pour, and goes back to KiCad once as a rule area", () => {
  const ruleAreas = `  (zone (net 0) (net_name "") (layers "F.Cu" "B.Cu") (uuid "ra1") (name "ANT0") (hatch edge 0.5)
    (connect_pads (clearance 0)) (min_thickness 0.25) (filled_areas_thickness no)
    (keepout (tracks not_allowed) (vias not_allowed) (pads allowed) (copperpour not_allowed) (footprints allowed))
    (fill (thermal_gap 0.5) (thermal_bridge_width 0.5))
    (polygon (pts (xy 46 36) (xy 49 36) (xy 49 38) (xy 46 38))))
  (zone (net 0) (net_name "") (layers "*.Cu") (uuid "ra2") (name "ANT0")
    (keepout (tracks allowed) (vias not_allowed) (pads allowed) (copperpour allowed) (footprints not_allowed))
    (polygon (pts (xy 61 36) (xy 63 36) (xy 63 38))))
)`;
  const pcbText = PCB_TEXT.trimEnd().replace(/\)$/, ruleAreas);
  const { graph } = importKicad({ pcbText }, { id: "f" });
  assert.deepEqual(constraintModel(graph).keepouts, [
    { constraint: "keepout", name: "ANT0", points: [[46, 36], [49, 36], [49, 38], [46, 38]], layers: ["F.Cu", "B.Cu"], no: ["track", "via", "pour"] },
    // The second of one name stays a keep-out of its own; `*.Cu` is every copper layer.
    { constraint: "keepout", points: [[61, 36], [63, 36], [63, 38]], no: ["via", "component"] },
  ]);
  assert.equal(readConductors(graph).filter((c) => c.params.kind === "pour").length, 0, "a rule area is no copper");
  // Exported for KiCad, each is one rule area again, and the board read back holds the same keep-outs.
  const back = kicadHandoff(graph, "f")!.find((f) => f.name === "f.kicad_pcb")!.content;
  assert.equal(back.match(/\(keepout /g)?.length, 2);
  assert.deepEqual(
    constraintModel(importKicad({ pcbText: back }, { id: "f" }).graph).keepouts.map((k) => k.no),
    [["track", "via", "pour"], ["via", "component"]],
  );
});
