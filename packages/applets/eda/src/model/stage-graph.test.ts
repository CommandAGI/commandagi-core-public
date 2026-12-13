// An electronic design AS A STAGE GRAPH, over a real KiCad schematic + board.
//
// These assert the claims the bridge is making, not that it runs: that one component is ONE member with
// FOUR descriptions of itself; that a net is a member at a coarser rung with its own two; that the
// substrate's solid is DERIVED from planar geometry plus a cross-section while a package body is ACQUIRED;
// that a design with no stack says so rather than extruding an invented thickness; and that a PCB and an
// IC are the same graph differing only by rung and params.

import assert from "node:assert/strict";
import { test } from "node:test";

import { stagePlan, indexOfScale, sameLadder } from "@commandagi/document/stage";
import { type OpGraph } from "@commandagi/document/graph";
import { SchDocument } from "../lib/model/sch-doc";
import { importedBoard } from "./kicad-raw.test-util";
import {
  CIRCUIT_SOLVER,
  EDA_LAYERS,
  EDA_NODES,
  edaBundle,
  edaStage,
  stackProgram,
  unstackedLayers,
  type EdaDesign,
  type MaskLayout,
} from "./stage-graph";
import { layerElevations, unextrudableReason, type LayerStack } from "./layer-stack";

import { wiresInto, wiresOf, literals } from "@commandagi/document/graph";
// ── The fixture: a two-resistor divider, schematic + board ───────────────────────────────────────────
//
// Real KiCad s-expressions, not a mock. `computeNetlist` runs its actual union-find over these pin tips:
// a Device:R has pins at (0, ±3.81) with length 1.27, so a resistor placed at (x, y) presents its pin tips
// at (x, y∓2.54). The wire and the two power symbols are positioned to land exactly on them.

const SCH_TEXT = `
(kicad_sch (version 20231120) (generator commandagi)
  (title_block (title "Divider"))
  (lib_symbols
    (symbol "Device:R"
      (symbol "R_0_1"
        (rectangle (start -1.016 -2.54) (end 1.016 2.54) (fill (type none))))
      (symbol "R_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27) (name "~" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "~" (effects (font (size 1.27 1.27)))) (number "2" (effects (font (size 1.27 1.27)))))))
    (symbol "power:VCC" (power)
      (symbol "VCC_0_1"
        (pin power_in line (at 0 0 90) (length 0) (name "VCC" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))))
    (symbol "power:GND" (power)
      (symbol "GND_0_1"
        (pin power_in line (at 0 0 270) (length 0) (name "GND" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27))))))))

  (symbol (lib_id "Device:R") (at 100 100 0) (unit 1) (in_bom yes) (on_board yes) (uuid "r1-uuid")
    (property "Reference" "R1" (at 102 100 0))
    (property "Value" "10k" (at 102 102 0))
    (property "Footprint" "Resistor_SMD:R_0805_2012Metric" (at 100 100 0)))

  (symbol (lib_id "Device:R") (at 100 110 0) (unit 1) (in_bom yes) (on_board yes) (uuid "r2-uuid")
    (property "Reference" "R2" (at 102 110 0))
    (property "Value" "4k7" (at 102 112 0))
    (property "Footprint" "Resistor_SMD:R_0805_2012Metric" (at 100 110 0))
    (property "Sim.Device" "R" (at 100 110 0)))

  (symbol (lib_id "power:VCC") (at 100 96.19 0) (unit 1) (in_bom no) (on_board no) (uuid "pwr1-uuid")
    (property "Reference" "#PWR01" (at 100 96 0))
    (property "Value" "VCC" (at 100 95 0)))

  (symbol (lib_id "power:GND") (at 100 113.81 0) (unit 1) (in_bom no) (on_board no) (uuid "pwr2-uuid")
    (property "Reference" "#PWR02" (at 100 114 0))
    (property "Value" "GND" (at 100 115 0)))

  (wire (pts (xy 100 103.81) (xy 100 106.19)) (uuid "w1"))
  (label "OUT" (at 100 105 0) (effects (font (size 1.27 1.27))))
)
`;

const PCB_TEXT = `
(kicad_pcb (version 20240108) (generator commandagi)
  (general (thickness 1.6))
  (layers
    (0 "F.Cu" signal)
    (1 "In1.Cu" signal)
    (2 "In2.Cu" signal)
    (31 "B.Cu" signal)
    (37 "F.SilkS" user)
    (38 "F.Mask" user))
  (net 0 "")
  (net 1 "VCC")
  (net 2 "OUT")
  (net 3 "GND")
  (footprint "Resistor_SMD:R_0805_2012Metric" (layer "F.Cu") (uuid "fp-r1") (at 50 40)
    (property "Reference" "R1" (at 0 -1.65 0))
    (property "Value" "10k" (at 0 1.65 0))
    (pad "1" smd roundrect (at -0.9375 0) (size 1.025 1.4) (layers "F.Cu" "F.Paste" "F.Mask") (net 1 "VCC") (uuid "p11"))
    (pad "2" smd roundrect (at 0.9375 0) (size 1.025 1.4) (layers "F.Cu" "F.Paste" "F.Mask") (net 2 "OUT") (uuid "p12"))
    (model "\${KICAD8_3DMODEL_DIR}/Resistor_SMD.3dshapes/R_0805_2012Metric.wrl"
      (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))
  (footprint "Resistor_SMD:R_0805_2012Metric" (layer "F.Cu") (uuid "fp-r2") (at 56 40)
    (property "Reference" "R2" (at 0 -1.65 0))
    (property "Value" "4k7" (at 0 1.65 0))
    (pad "1" smd roundrect (at -0.9375 0) (size 1.025 1.4) (layers "F.Cu" "F.Paste" "F.Mask") (net 2 "OUT") (uuid "p21"))
    (pad "2" smd roundrect (at 0.9375 0) (size 1.025 1.4) (layers "F.Cu" "F.Paste" "F.Mask") (net 3 "GND") (uuid "p22"))
    (model "\${KICAD8_3DMODEL_DIR}/Resistor_SMD.3dshapes/R_0805_2012Metric.wrl"
      (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))
  (segment (start 50.94 40) (end 55.06 40) (width 0.25) (layer "F.Cu") (net 2) (uuid "t1"))
  (via (at 53 40) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 2) (uuid "v1"))
)
`;

function sch(): SchDocument {
  return SchDocument.parse(SCH_TEXT);
}
function pcb() {
  return importedBoard(PCB_TEXT);
}

/**
 * A PCB cross-section. EVERY NUMBER HERE IS THE FIXTURE'S, standing in for a user's: no KiCad file states
 * a per-layer thickness, a copper weight or a Dk, and `layer-stack.ts` deliberately defines no defaults.
 */
function pcbStack(): LayerStack {
  const copper = {
    name: "electrodeposited copper",
    conductivity: 5.96e7,
    thermalConductivity: 401,
  };
  const fr4 = { name: "FR-4 370HR", dk: 4.4, df: 0.02, dkAtHz: 1e9, thermalConductivity: 0.3 };
  return {
    id: "jlc-4l-1oz",
    domain: "pcb",
    units: "mm",
    layers: [
      { name: "F.Mask", role: "mask", thickness: 0.0127, material: { name: "LPI solder mask" } },
      { name: "F.Cu", role: "conductor", thickness: 0.035, copperWeightOz: 1, material: copper },
      { name: "prepreg-1", role: "dielectric", thickness: 0.2104, ply: "prepreg", material: fr4 },
      {
        name: "In1.Cu",
        role: "conductor",
        thickness: 0.0175,
        copperWeightOz: 0.5,
        material: copper,
      },
      { name: "core", role: "dielectric", thickness: 1.065, ply: "core", material: fr4 },
      {
        name: "In2.Cu",
        role: "conductor",
        thickness: 0.0175,
        copperWeightOz: 0.5,
        material: copper,
      },
      { name: "prepreg-2", role: "dielectric", thickness: 0.2104, ply: "prepreg", material: fr4 },
      { name: "B.Cu", role: "conductor", thickness: 0.035, copperWeightOz: 1, material: copper },
      { name: "B.Mask", role: "mask", thickness: 0.0127, material: { name: "LPI solder mask" } },
    ],
    process: { name: "JLC04161H-7628", conductorLevels: 4, viaStructures: ["through"] },
    overallThickness: 1.6,
  };
}

/** An IC cross-section — the SAME shape, different names, different units, a process node instead of none. */
function icStack(): LayerStack {
  const oxide = { name: "SiO2", dk: 3.9, thermalConductivity: 1.4 };
  return {
    id: "sky130a-5m",
    domain: "ic",
    units: "nm",
    layers: [
      { name: "passivation", role: "mask", thickness: 1000, material: { name: "Si3N4" } },
      {
        name: "met5",
        role: "conductor",
        thickness: 1260,
        sheetResistanceOhmSq: 0.0285,
        material: { name: "aluminium" },
      },
      { name: "via4", role: "via", thickness: 1000, connects: ["met5", "met4"], material: oxide },
      {
        name: "met4",
        role: "conductor",
        thickness: 845,
        sheetResistanceOhmSq: 0.0285,
        material: { name: "aluminium" },
      },
      { name: "imd3", role: "dielectric", thickness: 900, material: oxide },
      {
        name: "met1",
        role: "conductor",
        thickness: 360,
        sheetResistanceOhmSq: 0.125,
        material: { name: "aluminium" },
      },
      { name: "poly", role: "poly", thickness: 180, material: { name: "polysilicon" } },
      {
        name: "substrate",
        role: "substrate",
        thickness: 300_000,
        material: { name: "p-type silicon", thermalConductivity: 148 },
      },
    ],
    process: {
      name: "SKY130A",
      node: 130,
      conductorLevels: 5,
      viaStructures: ["via1", "via2", "via3", "via4"],
    },
  };
}

function boardDesign(extra: Partial<EdaDesign> = {}): EdaDesign {
  return {
    id: "divider",
    name: "Divider",
    rung: "board",
    sch: sch(),
    pcb: pcb(),
    stack: pcbStack(),
    ...extra,
  };
}

// ── What the documents actually carry ────────────────────────────────────────────────────────────────

test("a component is ONE member with FOUR descriptions of itself", () => {
  const bundle = edaBundle(boardDesign());
  const r1 = bundle.members.find((m) => m.id === "component:R1");
  assert.ok(r1, "R1 is not on the wire");
  const kinds = r1!.representations.map((r) => `${r.level}·${r.kind}`);

  // The schematic symbol: a connectivity description, no geometry at all.
  assert.ok(kinds.includes("component·graph"));
  const graph = r1!.representations.find((r) => r.kind === "graph")!;
  assert.deepEqual((graph.params as { nets: string[] }).nets.sort(), ["OUT", "VCC"]);

  // The footprint: pads on named copper layers — the same member, described planar.
  assert.ok(kinds.includes("component·planar"));
  const planar = r1!.representations.find((r) => r.kind === "planar")!;
  const pads = (planar.params as { pads: { number: string; net: string; layers: string[] }[] })
    .pads;
  assert.deepEqual(
    pads.map((p) => p.net),
    ["VCC", "OUT"],
  );
  assert.ok(pads[0]!.layers.includes("F.Cu"));

  // The package body: ACQUIRED. A `(model …)` reference the footprint names, declared with an `asset` key
  // and NOT resolved — nothing here fetches a mechanical library because a document mentioned one.
  assert.ok(kinds.includes("component·brep"));
  const brep = r1!.representations.find((r) => r.kind === "brep")!;
  assert.match(brep.asset ?? "", /R_0805_2012Metric\.wrl$/);
  assert.equal(brep.feature, undefined, "an acquired package must be declared, not staged");
  assert.equal((brep.params as { acquired: boolean }).acquired, true);

  // R1 states no simulation model, so it has NO device representation. R2 does, so it has one — and the
  // difference is the document's, not this module's. No `.model` line is invented for anything.
  assert.ok(
    !kinds.includes("device·state"),
    "R1 has no simulation model and must not be given one",
  );
  const r2 = bundle.members.find((m) => m.id === "component:R2")!;
  const device = r2.representations.find((r) => r.level === "device")!;
  assert.equal(device.kind, "state");
  assert.equal(device.source, "sch:Sim.Device");
  assert.deepEqual(bundle.devices, ["component:R2"]);
});

test("a net is a member at a COARSER rung, with its own connectivity and its own copper", () => {
  const bundle = edaBundle(boardDesign());
  const out = bundle.members.find((m) => m.name === "OUT");
  assert.ok(out, "the labelled net is not on the wire");
  assert.equal(out!.layer, EDA_LAYERS.net);

  const graph = out!.representations.find((r) => r.kind === "graph")!;
  assert.equal(graph.level, "net");
  assert.deepEqual((graph.params as { nodes: string[] }).nodes.sort(), ["R1.2", "R2.1"]);

  // Routed copper is a PLANAR description of the same net — a different description, not a different thing.
  const planar = out!.representations.find((r) => r.kind === "planar")!;
  assert.equal(planar.level, "net");
  const cu = planar.params as { tracks: number; vias: number; layers: string[]; lengthMm: number };
  assert.equal(cu.tracks, 1);
  assert.equal(cu.vias, 1);
  assert.deepEqual(cu.layers, ["B.Cu", "F.Cu"]);
  assert.ok(cu.lengthMm > 4 && cu.lengthMm < 4.2);

  // …and the rungs are ordered the way the ladder says: a net is coarser than a component.
  assert.ok(indexOfScale("net") < indexOfScale("component"));
  assert.ok(indexOfScale("board") < indexOfScale("net"));

  // Power flags form nets but are not components. VCC and GND exist as nets; #PWR01 is nobody's part.
  assert.deepEqual(
    bundle.members
      .filter((m) => m.layer === EDA_LAYERS.net)
      .map((m) => m.name)
      .sort(),
    ["GND", "OUT", "VCC"],
  );
  assert.deepEqual(bundle.symbolic.sort(), ["component:R1", "component:R2"]);
});

// ── planar + stack = solid ───────────────────────────────────────────────────────────────────────────

test("the substrate's solid is DERIVED from the cross-section, in the document, by a producer", () => {
  const { graph, report } = edaStage(boardDesign());
  const producer = graph.nodes[EDA_NODES.substrate];
  assert.ok(producer, "a design with an extrudable stack must produce its own solid");
  assert.equal(producer!.type, "produce");
  // The DERIVATION is in the program, not baked into a member list this module computed. That is the
  // difference between "the board's shape is its layers" and "somebody handed me a shape".
  assert.match(String((literals(producer) as { code: string }).code), /z0: sum\(map\(filter\(stack/);

  const plan = stagePlan(graph, {});
  assert.deepEqual(Object.entries(plan.errors), [], "the derivation must actually evaluate");
  const slabs = plan.outputs[0]!.members.filter((m) => m.id.startsWith("layer:"));
  assert.equal(slabs.length, pcbStack().layers.length);
  assert.ok(
    slabs.every((s) => s.representation.kind === "brep" && s.representation.level === "board"),
  );

  // The elevations the program computed must be the ones the stack implies — bottom-up, top layer highest.
  const byName = new Map(
    slabs.map((s) => [
      String((s.representation.params as { layer: string }).layer),
      s.representation.params as { z0: number; z1: number },
    ]),
  );
  for (const e of layerElevations(pcbStack())) {
    const got = byName.get(e.name)!;
    assert.ok(Math.abs(got.z0 - e.z0) < 1e-9, `${e.name} z0`);
    assert.ok(Math.abs(got.z1 - e.z1) < 1e-9, `${e.name} z1`);
  }
  assert.equal(report.derivedSolid, true);
  assert.equal(report.notDerivable, undefined);

  // The two brep sources coexist and are distinguishable: the substrate is derived, packages are acquired.
  assert.deepEqual(report.acquired.sort(), ["component:R1", "component:R2"]);
});

test("no stack means NO SOLID — the thickness is refused, not defaulted", () => {
  // This is the honest state of every design in this repo: a KiCad board states its overall thickness and
  // the NAMES of its copper layers, and not one number about how that thickness is divided up.
  const { graph, report } = edaStage(boardDesign({ stack: undefined }));
  assert.equal(graph.nodes[EDA_NODES.substrate], undefined);
  assert.equal(report.derivedSolid, false);
  assert.match(report.notDerivable ?? "", /no layer stack/);
  // …and the design still works: everything the documents DO carry is on the wire.
  assert.deepEqual(Object.entries(stagePlan(graph, {}).errors), []);
  assert.ok(report.representations["board·planar"]! >= 1);

  // A stack that names layers but no thicknesses is the same refusal, and it names the silent layers.
  const partial: LayerStack = {
    id: "unknown",
    domain: "pcb",
    units: "mm",
    overallThickness: 1.6,
    layers: [
      { name: "F.Cu", role: "conductor" },
      { name: "B.Cu", role: "conductor" },
    ],
  };
  assert.match(unextrudableReason(partial) ?? "", /states no thickness for F\.Cu, B\.Cu/);
  assert.throws(() => layerElevations(partial), /states no thickness/);
  assert.throws(() => stackProgram(partial, "board"), /states no thickness/);
});

test("geometry on a layer the cross-section never mentions is findable, not silently extruded to nowhere", () => {
  const used = pcb().copperLayers();
  assert.deepEqual(unstackedLayers(pcbStack(), used), [], "the fixture's board and stack agree");
  const thin: LayerStack = {
    ...pcbStack(),
    layers: pcbStack().layers.filter((l) => l.name !== "In2.Cu"),
  };
  assert.deepEqual(unstackedLayers(thin, used), ["In2.Cu"]);
});

// ── A PCB and an IC ──────────────────────────────────────────────────────────────────────────────────

test("a PCB and an IC are the SAME GRAPH, differing only by rung and params", () => {
  // The same design content, read at two rungs with two cross-sections. The claim being checked is
  // structural, not physical: there is no code path, node type or wire that one has and the other does not.
  const board = edaStage(boardDesign());
  const chip = edaStage(boardDesign({ id: "divider-ic", rung: "die", stack: icStack() }));

  const shape = (g: OpGraph): string[] =>
    Object.values(g.nodes)
      .map(
        (n) =>
          `${n.id}:${n.type}<-${wiresOf(n)
            .map(({ port, wire: b }) => `${port}=${b.node}.${b.port}`)
            .sort()
            .join(",")}`,
      )
      .sort();
  assert.deepEqual(
    shape(chip.graph),
    shape(board.graph),
    "the two graphs must have identical topology",
  );

  // Every difference is a RUNG or a PARAM. Enumerated rather than asserted in the abstract, because "only
  // differs by params" is the kind of claim that is true until somebody adds one conditional branch.
  assert.equal(board.report.rung, "board");
  assert.equal(chip.report.rung, "die");
  assert.ok(indexOfScale("board") < indexOfScale("die"), "a die is a finer rung than a board");
  assert.ok(
    sameLadder("board", "die"),
    "…and they are rungs of ONE ladder, which is the whole point",
  );

  // The representations differ ONLY in their level: same kinds, same counts, one rung apart.
  const kindsOf = (r: Record<string, number>): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const [k, n] of Object.entries(r))
      out[k.split("·")[1]!] = (out[k.split("·")[1]!] ?? 0) + n;
    return out;
  };
  assert.deepEqual(kindsOf(chip.report.representations), {
    ...kindsOf(board.report.representations),
    // the IC stack has one fewer layer than the PCB stack, so one fewer derived slab
    brep:
      kindsOf(board.report.representations).brep! -
      (pcbStack().layers.length - icStack().layers.length),
  });
  assert.ok(board.report.representations["board·planar"]! > 0);
  assert.ok(chip.report.representations["die·planar"]! > 0);
  assert.equal(board.report.representations["die·planar"], undefined);

  // The cross-section is a param, and it is the thing an author actually changes: different units,
  // different layer names, a process NODE where a board has none.
  const boardProduce = literals(board.graph.nodes[EDA_NODES.substrate]) as {
    constants: Record<string, string>;
  };
  const chipProduce = literals(chip.graph.nodes[EDA_NODES.substrate]) as {
    constants: Record<string, string>;
  };
  assert.deepEqual(boardProduce.constants, {
    stack: "jlc-4l-1oz",
    domain: "pcb",
    units: "mm",
    process: "JLC04161H-7628",
  });
  assert.deepEqual(chipProduce.constants, {
    stack: "sky130a-5m",
    domain: "ic",
    units: "nm",
    process: "SKY130A",
  });
  assert.equal(
    pcbStack().process?.node,
    undefined,
    "a board has no technology node, and says so by absence",
  );
  assert.equal(icStack().process?.node, 130);

  // Both compile.
  assert.deepEqual(Object.entries(stagePlan(board.graph, {}).errors), []);
  assert.deepEqual(Object.entries(stagePlan(chip.graph, {}).errors), []);
});

test("an IC mask layout attaches at the DIE rung, and says only what a flattened stream says", () => {
  // `parseGdsPolygons` flattens the hierarchy, so a stream genuinely does not say which polygon belongs to
  // which cell. The die therefore gets the planar description and the cells do not — attributing it
  // per-cell would be a guess, which is the one thing this bridge never does.
  const masks: MaskLayout = {
    libName: "INV_X1",
    unitUmPerDb: 1e-3,
    polygons: [
      {
        layer: 67,
        datatype: 20,
        points: [
          [0, 0],
          [1, 0],
          [1, 2],
          [0, 2],
        ],
      },
      {
        layer: 68,
        datatype: 20,
        points: [
          [0.2, 0.2],
          [0.4, 0.2],
          [0.4, 1.8],
          [0.2, 1.8],
        ],
      },
      {
        layer: 68,
        datatype: 20,
        points: [
          [0.6, 0.2],
          [0.8, 0.2],
          [0.8, 1.8],
          [0.6, 1.8],
        ],
      },
    ],
  };
  const { bundle } = edaStage({ id: "inv", rung: "die", sch: sch(), masks, stack: icStack() });
  const die = bundle.members.find((m) => m.id === "die:inv")!;
  const planar = die.representations.find((r) => r.kind === "planar")!;
  assert.equal(planar.level, "die");
  assert.equal(planar.source, "gdsii");
  assert.deepEqual(planar.params, {
    layers: ["67", "68"],
    polygons: 3,
    unitUmPerDb: 1e-3,
    library: "INV_X1",
  });
  assert.deepEqual(
    bundle.planar,
    ["die:inv"],
    "no cell gets a planar description a flat stream cannot give",
  );
});

// ── Stages, sheets and outputs ───────────────────────────────────────────────────────────────────────

test("SPICE is a stage over the connectivity representation, carrying the REAL deck in its params", () => {
  const { graph } = edaStage(boardDesign({ analysis: ".tran 1u 5m" }));
  const plan = stagePlan(graph, {});
  const circuit = plan.stages.find((s) => s.id === EDA_NODES.circuit);
  assert.ok(circuit, "the circuit stage is missing from the plan");
  assert.equal(circuit!.solver, CIRCUIT_SOLVER);
  assert.equal(circuit!.level, "component", "a circuit solves over the components it governs");
  assert.deepEqual(circuit!.members.map((m) => m.id).sort(), ["component:R1", "component:R2"]);

  // The deck is `exportSpice`'s own output, not a re-implementation — so a runner that ever appears gets
  // exactly what the editor's SPICE panel would hand it.
  const deck = String((circuit!.params as { deck: string }).deck);
  assert.match(deck, /^R1 VCC OUT 10k$/m);
  // `exportSpice`'s own RKM handling: the schematic says "4k7", SPICE gets "4.7k". Asserted as the
  // exporter's real output rather than as a value this module re-derived.
  assert.match(deck, /^R2 OUT 0 4\.7k$/m);
  assert.match(deck, /^\.tran 1u 5m$/m);
  assert.match(deck, /^\.end$/m);
  assert.deepEqual((circuit!.params as { nodeMap: Record<string, string> }).nodeMap.GND, "0");
});

test("the circuit stage is DECLARED and carries its deck; the stage graph runs nothing", () => {
  // `exportSpice` emits a deck and does not run one; the circuit solve that runs is ./circuit-kernel's, called
  // directly (the solver registry this stage once dispatched through was deleted with sim-core).
  const { graph, report } = edaStage(boardDesign());
  assert.equal(report.circuitSolver, CIRCUIT_SOLVER);
  const circuit = stagePlan(graph, {}).stages.find((s) => s.id === EDA_NODES.circuit)!;
  assert.ok(
    circuit.params?.deck,
    "a stage that does not execute must still carry what it would have run",
  );
});

test("a hierarchical sheet is a CONTAINER — the substrate's boundary, not a second nesting mechanism", () => {
  const sheet: EdaDesign = { id: "psu", name: "Power supply", rung: "board", sch: sch() };
  const { graph } = edaStage(boardDesign({ sheets: [sheet] }));
  const container = graph.nodes[`${EDA_NODES.sheet}_0`];
  assert.ok(container, "the sheet did not become a node");
  assert.equal(container!.type, "container");
  const inner = (literals(container) as { graph: OpGraph }).graph;
  assert.equal(Object.values(inner.nodes).filter((n) => n.type === "outlet").length, 1);
  assert.ok(inner.nodes[EDA_NODES.members], "the sheet's own members live INSIDE the boundary");
  // The parent's flat node map does NOT contain the sheet's nodes — that is what makes it a boundary.
  assert.equal(graph.nodes[`${EDA_NODES.sheet}_0_outlet`], undefined);
  assert.ok(
    wiresInto(graph.nodes[EDA_NODES.all], "in").some(
      (b) => b.node === `${EDA_NODES.sheet}_0`,
    ),
  );
  assert.deepEqual(Object.entries(stagePlan(graph, {}).errors), []);
});

test("fabrication is an OUTPUT TAP, not a representation, and checks are neither", () => {
  const { graph } = edaStage(boardDesign({ fabrication: ["gerber", "drill", "pick-and-place"] }));
  const plan = stagePlan(graph, {});
  const fab = plan.outputs.find((o) => o.id === EDA_NODES.fabrication)!;
  assert.equal(fab.role, "export");
  assert.match(fab.label ?? "", /gerber, drill, pick-and-place/);
  assert.ok(plan.outputs.find((o) => o.id === EDA_NODES.viewport)?.role === "viewport");

  // Nothing named for a CHECK is ever a member: a clearance violation is a predicate's result, not a thing
  // in the world, and putting one on the wire would make every downstream stage filter them out.
  const ids = edaBundle(boardDesign()).members.map((m) => m.id);
  assert.ok(!ids.some((id) => /drc|erc|violation|rule/i.test(id)));
});

test("the rungs a design uses are all on ONE ladder, and the device rung reaches the physical one", () => {
  // The payoff of the join: a component's device model sits at `device`, and one rung finer than a compact
  // model is the lattice the physical ladder already calls `molecular`. A design can therefore be routed
  // from a board all the way down to atoms without leaving a single ordering.
  for (const a of ["board", "net", "component", "die", "device"]) {
    for (const b of ["board", "net", "component", "die", "device"]) {
      assert.ok(sameLadder(a, b), `${a} and ${b} must be comparable`);
    }
  }
  assert.ok(sameLadder("device", "molecular"));
  assert.ok(indexOfScale("device") < indexOfScale("molecular"));
  // …and it did not become comparable to everything: a board is not a firm and never becomes one.
  assert.equal(sameLadder("board", "firm"), false);
  assert.equal(sameLadder("component", "organ"), false);
});
