// Splicing, against the one invariant that says it is a REFINEMENT of the schematic rather than a
// different circuit: zero every extracted parasitic and the answer must come back EXACTLY to the
// unspliced one.
//
// The first version of this suite tested a splice that operated on a built Circuit. Every resistance
// it computed was right and it changed NOTHING, because the pins stayed on the original net so the
// ladder hung off the side with no current in it — the load saw 5.000000 V through a track supposedly
// dropping 97 mV. That is why these tests assert VOLTAGES at both ends rather than extracted values:
// an extraction test cannot tell a spliced circuit from a decorated one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { circuitFromNetlist, nodeVoltage } from "./netlist-circuit";
import {
  spliceParasitics,
  splicedNets,
  type NetCopper,
  type PinLocation,
} from "./parasitic-netlist";
import { operatingPoint } from "./analysis";
import type { Netlist } from "../model/types";
import type { LayerStack } from "../../model/layer-stack";
import type { EdaConductor } from "../../model/circuit";
import {
  boardPlaneDocument,
  lowerConductors,
  type LoweredConductor,
} from "../../model/conductor-lowering";
import { CONDUCTOR_NODE_TYPE } from "../../model/circuit";
import type { OpGraph } from "@commandagi/document/graph/types";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { traceConductorPlan } from "@commandagi/3d-core/conductor";
import { BEVEL_LENGTH, barrelAtlas, bevelAtlas } from "@commandagi/3d-core/unwrap";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { acNetworkFromNetlist } from "./netlist-ac";
import {
  AcCapacitor,
  AcInductor,
  AcResistor,
  complexAbs,
  entry,
  phaseDegrees,
  portImpedance,
  solveAcAt,
  type AcDevice,
  type Index,
} from "./ac";

const rel = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a / b - 1) <= tol, `${what}: got ${a}, expected ${b} (rel ${tol})`);
const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);

const STACK: LayerStack = {
  id: "s",
  domain: "pcb",
  units: "mm",
  layers: [
    { name: "F.Cu", role: "conductor", thickness: 0.035 },
    { name: "core", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
    { name: "In1.Cu", role: "conductor", thickness: 0.035 },
  ],
  overallThickness: 1.6,
};
/** The stack states 35 µm explicitly, so THAT is the thickness — not the 34.06 µm oz conversion. */
const FOIL_M = 35e-6;
/**
 * Copper resistivity at 20 °C, Ω·m — RESTATED FROM THE STANDARD, not imported from the code it checks.
 *
 * IEC 60028 defines 100 % IACS as exactly `1/58 Ω·mm²/m`, and one Ω·mm²/m is 1e-6 Ω·m. This was an
 * independent `1.68e-8` (CRC, pure annealed bar stock) while the conductors these fixtures lower
 * DECLARE the IACS value — two accounts of one constant, 2.6 % apart, on the same run.
 */
const RHO = (1 / 58) * 1e-6;

/**
 * COPPER REACHES THE SPLICE AS LOWERED CONDUCTORS, so the fixtures build it the way the product does.
 *
 * These used to be `EdaCopper` literals — a `{start, end, width, layer}` list handed straight to the
 * splice. There is no such type any more, and this is not a mechanical rename: every fixture here now
 * goes through `lowerConductor`, i.e. through the SAME `route → offset` ladder and the SAME
 * `conductorPlan` the 3D rebuild builds a body with. A conductor the ladder refuses cannot be handed
 * to the extraction at all, which is the property the flat list could not have.
 */
/**
 * Lower a roster of conductors exactly as the board simulator does, THROUGH THE ONE DOOR.
 *
 * A graph of `eda.conductor` nodes and `lowerConductors` — the production entry point — rather than a
 * per-conductor helper the product does not have. The node ids are `cu_1…` so the numeric sort the
 * document relies on puts them back in roster order.
 */
function cu(conductors: readonly EdaConductor[], stack: LayerStack = STACK): LoweredConductor[] {
  const { doc, planeOf } = boardPlaneDocument(stack);
  const nodes: OpGraph["nodes"] = {};
  for (const [index, source] of conductors.entries()) {
    const id = `cu_${index + 1}`;
    nodes[id] = { id, type: CONDUCTOR_NODE_TYPE, label: id, inputs: source as never };
  }
  return lowerConductors({ id: "g", nodes } as OpGraph, { doc, planeOf, stack });
}

const run = (
  x0: number,
  x1: number,
  widthMm = 0.25,
  layer = "F.Cu",
  y0 = 0,
  y1 = 0,
): EdaConductor => ({
  kind: "run",
  points: [
    { x: x0, y: y0 },
    { x: x1, y: y1 },
  ],
  widthMm,
  layer,
  rule: "any",
});

/** A pour on one layer, as the document carries it — no s-expression anywhere. */
const pour = (...layers: string[]): EdaConductor => ({
  kind: "pour",
  points: [
    { x: -10, y: -10 },
    { x: 110, y: -10 },
    { x: 110, y: 40 },
    { x: -10, y: 40 },
  ],
  layers,
});

/** V1 at x=0 feeding RL at x=`loadAtMm` through copper. */
function supply(loadOhms: string, loadAtMm: number): { netlist: Netlist; pins: PinLocation[] } {
  return {
    netlist: {
      nets: [
        {
          name: "VBUS",
          code: 1,
          nodes: [
            { ref: "V1", pin: "1" },
            { ref: "R1", pin: "1" },
          ],
        },
        {
          name: "GND",
          code: 2,
          nodes: [
            { ref: "V1", pin: "2" },
            { ref: "R1", pin: "2" },
          ],
        },
      ],
      components: [
        { ref: "V1", value: "5", footprint: "", libId: "", uuidPath: "" },
        { ref: "R1", value: loadOhms, footprint: "", libId: "", uuidPath: "" },
      ],
    },
    pins: [
      { ref: "V1", pin: "1", atMm: { x: 0, y: 0 } },
      { ref: "R1", pin: "1", atMm: { x: loadAtMm, y: 0 } },
    ],
  };
}

const opts = { frequencyHz: 1e3, referencePlaneLayer: "In1.Cu" };

/** Solve a netlist and return the voltage on a net. */
function solveNet(n: Netlist, net: string): number {
  const c = circuitFromNetlist(n);
  return nodeVoltage(c, operatingPoint(c).x, net);
}

// ── the invariant ───────────────────────────────────────────────────────────────────────────────────

test("MUST-FAIL CONTROL: zeroing every parasitic reproduces the unspliced answer EXACTLY", () => {
  // What says splicing is a refinement rather than a different circuit. Thresholds above every
  // extracted value make each element vanish and its two vertices weld back into one net, so the
  // circuit must be the original — same nets, same voltages.
  const { netlist, pins } = supply("10", 100);
  const copper: NetCopper[] = [{ net: "VBUS", conductors: cu([run(0, 100)]), pins }];
  const collapsed = spliceParasitics(netlist, copper, STACK, {
    ...opts,
    minResistanceOhm: 1e9,
    minInductanceH: 1e9,
  });
  assert.equal(collapsed.netlist.components.length, netlist.components.length, "no parts added");
  near(solveNet(collapsed.netlist, "VBUS"), solveNet(netlist, "VBUS"), 0, "identical answer");
  near(solveNet(collapsed.netlist, "VBUS"), 5, 1e-6, "…which is the full supply");
});

test("MUST-FAIL CONTROL: the load actually sees LESS voltage — the splice carries current", () => {
  // The failure the first design had: every resistance right, and nothing changed, because the pins
  // never moved. 100 mm of 0.25 mm track in 35 µm copper is 197 mOhm; into 10 ohms drawing 0.49 A the
  // drop is ~97 mV. The load must be on the FAR net, and the far net must be lower.
  const { netlist, pins } = supply("10", 100);
  const r = spliceParasitics(
    netlist,
    [{ net: "VBUS", conductors: cu([run(0, 100)]), pins }],
    STACK,
    opts,
  );
  const expectedR = (RHO * 0.1) / (0.25e-3 * FOIL_M);
  rel(r.totals.resistanceOhm, expectedR, 1e-6, "extracted track resistance");
  rel(expectedR, 0.19704, 0.01, "…which is 197 milliohms");

  const nets = splicedNets(r, "VBUS");
  assert.ok(nets.length > 1, `VBUS must have become several nets, got ${nets.join(", ")}`);
  const c = circuitFromNetlist(r.netlist);
  const x = operatingPoint(c).x;
  const source = nodeVoltage(c, x, "VBUS");
  near(source, 5, 1e-6, "the source end is still 5 V");

  // The load's net is whichever spliced net RL.1 ended up on.
  const loadNet = r.netlist.nets.find((n) =>
    n.nodes.some((nd) => nd.ref === "R1" && nd.pin === "1"),
  )!;
  assert.notEqual(loadNet.name, "VBUS", "the load must NOT be on the source's net any more");
  const atLoad = nodeVoltage(c, x, loadNet.name);
  const expectedDrop = (5 / (10 + expectedR)) * expectedR;
  rel(source - atLoad, expectedDrop, 1e-6, "IR drop along the track");
  rel(source - atLoad, 0.0966, 0.01, "…which is about 97 mV");
  assert.ok(atLoad < 4.95, `and the load genuinely sees less: ${atLoad}`);
});

test("a longer track drops proportionally more", () => {
  const dropFor = (lengthMm: number) => {
    const { netlist, pins } = supply("100", lengthMm);
    const r = spliceParasitics(
      netlist,
      [{ net: "VBUS", conductors: cu([run(0, lengthMm)]), pins }],
      STACK,
      opts,
    );
    const c = circuitFromNetlist(r.netlist);
    const x = operatingPoint(c).x;
    const loadNet = r.netlist.nets.find((n) => n.nodes.some((nd) => nd.ref === "R1"))!;
    return nodeVoltage(c, x, "VBUS") - nodeVoltage(c, x, loadNet.name);
  };
  rel(dropFor(200) / dropFor(100), 2, 0.01, "twice the track, twice the drop");
});

test("MUST-FAIL CONTROL: segments chain in SERIES, not in parallel onto one node", () => {
  // The natural wrong implementation attaches every element to the net's single node, putting them in
  // PARALLEL — ten segments then give a TENTH of the resistance instead of the same. Ten 10 mm
  // segments are the same copper as one 100 mm track, so the totals and the drops must MATCH.
  const one = spliceParasitics(
    supply("100", 100).netlist,
    [{ net: "VBUS", conductors: cu([run(0, 100)]), pins: supply("100", 100).pins }],
    STACK,
    opts,
  );
  const ten = spliceParasitics(
    supply("100", 100).netlist,
    [
      {
        net: "VBUS",
        conductors: cu(Array.from({ length: 10 }, (_, i) => run(i * 10, (i + 1) * 10))),
        pins: supply("100", 100).pins,
      },
    ],
    STACK,
    opts,
  );
  rel(ten.totals.resistanceOhm, one.totals.resistanceOhm, 1e-9, "ten segments = one long track");
  const dropOf = (r: typeof one) => {
    const c = circuitFromNetlist(r.netlist);
    const x = operatingPoint(c).x;
    const loadNet = r.netlist.nets.find((n) => n.nodes.some((nd) => nd.ref === "R1"))!;
    return nodeVoltage(c, x, "VBUS") - nodeVoltage(c, x, loadNet.name);
  };
  rel(dropOf(ten), dropOf(one), 1e-6, "and they drop the same voltage");
  assert.ok(dropOf(ten) > 0.001, "a real drop, not a rounding difference");
});

test("MUST-FAIL CONTROL: a TEE is a tee, not a chain", () => {
  // A net fanning out from a junction to two loads is a star. A chain model puts one load's current
  // through the other's branch, so the two loads see DIFFERENT voltages when their branches are
  // identical. Two symmetric branches must land at the same potential.
  const netlist: Netlist = {
    nets: [
      {
        name: "VBUS",
        code: 1,
        nodes: [
          { ref: "V1", pin: "1" },
          { ref: "R1", pin: "1" },
          { ref: "R2", pin: "1" },
        ],
      },
      {
        name: "GND",
        code: 2,
        nodes: [
          { ref: "V1", pin: "2" },
          { ref: "R1", pin: "2" },
          { ref: "R2", pin: "2" },
        ],
      },
    ],
    components: [
      { ref: "V1", value: "5", footprint: "", libId: "", uuidPath: "" },
      { ref: "R1", value: "10", footprint: "", libId: "", uuidPath: "" },
      { ref: "R2", value: "10", footprint: "", libId: "", uuidPath: "" },
    ],
  };
  // Trunk from the source to a junction, then two identical branches to +y and −y.
  const tracks = [run(0, 50), run(50, 50, 0.25, "F.Cu", 0, 30), run(50, 50, 0.25, "F.Cu", 0, -30)];
  const r = spliceParasitics(
    netlist,
    [
      {
        net: "VBUS",
        conductors: cu(tracks),
        pins: [
          { ref: "V1", pin: "1", atMm: { x: 0, y: 0 } },
          { ref: "R1", pin: "1", atMm: { x: 50, y: 30 } },
          { ref: "R2", pin: "1", atMm: { x: 50, y: -30 } },
        ],
      },
    ],
    STACK,
    opts,
  );
  const c = circuitFromNetlist(r.netlist);
  const x = operatingPoint(c).x;
  const netOf = (ref: string) =>
    r.netlist.nets.find((n) => n.nodes.some((nd) => nd.ref === ref && nd.pin === "1"))!.name;
  const va = nodeVoltage(c, x, netOf("R1"));
  const vb = nodeVoltage(c, x, netOf("R2"));
  assert.notEqual(netOf("R1"), netOf("R2"), "the two branches are different nets");
  near(va, vb, 1e-9, "symmetric branches must reach the SAME potential — a chain would not");
  assert.ok(va < 5 - 0.01, "and both are below the source");
});

// ── what it refuses ─────────────────────────────────────────────────────────────────────────────────

test("MUST-FAIL CONTROL: a net with an unlocated pin is REFUSED", () => {
  // Placing a pin arbitrarily produces a specific, plausible IR drop that is an artifact of which pin
  // was listed first — which is worse than not splicing, because it is a number.
  const { netlist } = supply("10", 100);
  const r = spliceParasitics(
    netlist,
    [
      {
        net: "VBUS",
        conductors: cu([run(0, 100)]),
        pins: [{ ref: "V1", pin: "1", atMm: { x: 0, y: 0 } }], // RL.1 missing
      },
    ],
    STACK,
    opts,
  );
  assert.equal(r.netlist.components.length, netlist.components.length, "nothing spliced");
  assert.ok(
    r.unspliced.find((u) => u.net === "VBUS")?.reason.includes("no location"),
    "and it says why",
  );
  near(solveNet(r.netlist, "VBUS"), 5, 1e-6, "the net is still an equipotential");
});

test("MUST-FAIL CONTROL: an unextractable segment rolls the WHOLE net back", () => {
  // A graph missing an edge is not a smaller graph, it is a disconnected one. Splicing a partial graph
  // would report a plausible smaller resistance for a net whose copper it silently truncated.
  const { netlist, pins } = supply("100", 100);
  const r = spliceParasitics(
    netlist,
    [
      {
        net: "VBUS",
        conductors: cu([run(0, 50), run(50, 100, 0.25, "B.Cu")]),
        pins,
      },
    ],
    STACK,
    opts,
  );
  assert.equal(r.totals.resistanceOhm, 0, "NO partial resistance was counted");
  assert.equal(r.netlist.components.length, netlist.components.length, "and nothing was spliced");
  assert.ok(
    r.unspliced.find((u) => u.net === "VBUS"),
    "the refusal is reported",
  );
});

test("a copper pour is refused, because a plane has no track graph", () => {
  const { netlist, pins } = supply("100", 100);
  const r = spliceParasitics(
    netlist,
    [{ net: "VBUS", conductors: cu([pour("F.Cu")]), pins }],
    STACK,
    opts,
  );
  assert.ok(r.unspliced.find((u) => u.net === "VBUS")?.reason.includes("pour"));
});

test("shunt capacitance is computed but reported as NOT spliced", () => {
  // Its far terminal is the reference plane's own net, and wiring it to ground would be a guess about
  // which net that is. Computing it and saying it was not used beats silently dropping it.
  const { netlist, pins } = supply("100", 100);
  const r = spliceParasitics(
    netlist,
    [{ net: "VBUS", conductors: cu([run(0, 100)]), pins }],
    STACK,
    opts,
  );
  const c = r.unsplicedCapacitanceF.get("VBUS");
  assert.ok(c !== undefined && c > 0, "the capacitance was computed");
  assert.ok(
    !r.netlist.components.some((p) => p.ref.startsWith("C_")),
    "and no capacitor was inserted",
  );
});

test("a net the netlist does not have is reported rather than ignored", () => {
  const { netlist, pins } = supply("100", 100);
  const r = spliceParasitics(
    netlist,
    [{ net: "NOPE", conductors: cu([run(0, 10)]), pins }],
    STACK,
    opts,
  );
  assert.ok(r.unspliced.find((u) => u.net === "NOPE")?.reason.includes("not in the netlist"));
});

test("splicing does not mutate the netlist it was given", () => {
  const { netlist, pins } = supply("10", 100);
  const before = JSON.stringify(netlist);
  spliceParasitics(netlist, [{ net: "VBUS", conductors: cu([run(0, 100)]), pins }], STACK, opts);
  assert.equal(JSON.stringify(netlist), before, "the input is untouched");
});

// ── Shunt capacitance to the plane ──────────────────────────────────────────────────────────────────
//
// The far terminal used to be the reason this was not spliced: the extraction gives a capacitance to
// "the reference plane", which is a LAYER, and a capacitor needs a NET. It is derivable — a plane is a
// zone, a zone belongs to a net, and a zone names its layer — so the tests here are about the
// derivation and about the ONE closed form that can check the wiring.
//
// That closed form is worth stating, because it is what makes this testable at all: WELL BELOW its
// first resonance, an open-circuited length of transmission line is a lumped capacitor of exactly its
// total capacitance. Nothing about the splice topology is in that statement. So driving the track from
// a source and measuring the current into it at 1 kHz must give |I| = ω·C_total·|V|, and it must do so
// whether the capacitance was lumped as one element or distributed over a hundred vertices.

test("the reference plane's net is read off the pours, and named in the result", () => {
  const { netlist, pins } = supply("10", 100);
  const copper: NetCopper[] = [
    { net: "VBUS", conductors: cu([run(0, 100)]), pins },
    { net: "GND", conductors: cu([pour("In1.Cu")]), pins: [] },
  ];
  const r = spliceParasitics(netlist, copper, STACK, opts);
  assert.equal(r.referencePlane.net, "GND", "the net pouring In1.Cu is the plane");
  assert.match(r.referencePlane.reason, /pours In1\.Cu/);
  assert.ok(r.splicedCapacitanceF.get("VBUS")! > 0, "and the track's capacitance was wired to it");
  assert.equal(r.unsplicedCapacitanceF.size, 0, "nothing was left reported-but-unwired");
});

test("with no pour on the reference layer the capacitance stays REPORTED, not grounded", () => {
  // The old behaviour, and it is still the right one when the board does not say. Wiring to ground is
  // wrong on any board whose plane is a supply, and that is a large fraction of real boards.
  const { netlist, pins } = supply("10", 100);
  const r = spliceParasitics(
    netlist,
    [{ net: "VBUS", conductors: cu([run(0, 100)]), pins }],
    STACK,
    opts,
  );
  assert.equal(r.referencePlane.net, null);
  assert.match(r.referencePlane.reason, /no net pours/);
  assert.ok(r.unsplicedCapacitanceF.get("VBUS")! > 0, "reported");
  assert.equal(r.splicedCapacitanceF.size, 0, "and not wired anywhere");
});

test("a SPLIT PLANE is refused, and the refusal names the nets", () => {
  // Two nets pouring one layer. Which one a trace returns through depends on where the trace runs,
  // which is a field question — and picking the bigger zone would be inventing an answer out of a
  // number that is not even in this data.
  const { netlist, pins } = supply("10", 100);
  const r = spliceParasitics(
    netlist,
    [
      { net: "VBUS", conductors: cu([run(0, 100)]), pins },
      { net: "GND", conductors: cu([pour("In1.Cu")]), pins: [] },
      { net: "AGND", conductors: cu([pour("In1.Cu")]), pins: [] },
    ],
    STACK,
    opts,
  );
  assert.equal(r.referencePlane.net, null);
  assert.match(r.referencePlane.reason, /SPLIT PLANE/);
  assert.match(r.referencePlane.reason, /GND/);
  assert.deepEqual([...r.referencePlane.pouring].sort(), ["AGND", "GND"]);

  // AND THE WHOLE EXTRACTION IS NOW REFUSED, not just the capacitor's far terminal. A split plane is
  // not a missing net for one shunt element: the return current's path is a field question, so the
  // loop inductance and the microstrip capacitance are both wrong, not merely unattributed. This is
  // the `reference-plane` clause of `PLANAR_CROSS_SECTION` firing from PRODUCTION data for the first
  // time — before this, that clause could only fail when a test passed `referencePlaneContinuous:
  // false` by hand, which is the precondition-INERT state the clause list was written to end.
  const refused = r.unspliced.find((u) => u.net === "VBUS")!;
  assert.ok(refused, "the net must be reported, never silently spliced with a wrong number");
  assert.match(refused.reason, /"reference-plane"/, "the failing CLAUSE is named");
  assert.match(refused.reason, /split or voided/);
  assert.equal(r.unsplicedCapacitanceF.get("VBUS"), undefined, "nothing was extracted to report");
});

test("the spliced capacitance loads the line by exactly its total, checked in AC", () => {
  // The closed form: an open-ended line well below resonance is a lumped capacitor of its total C. The
  // track here is 100 mm broken into 20 segments, so the splice distributes the capacitance over 21
  // vertices — and the answer must not know that.
  const tracks = Array.from({ length: 20 }, (_, i) => run(i * 5, (i + 1) * 5));
  const netlist: Netlist = {
    nets: [
      { name: "SIG", code: 1, nodes: [{ ref: "V1", pin: "1" }] },
      { name: "GND", code: 2, nodes: [{ ref: "V1", pin: "2" }] },
    ],
    components: [{ ref: "V1", value: "1", footprint: "", libId: "", uuidPath: "" }],
  };
  const r = spliceParasitics(
    netlist,
    [
      {
        net: "SIG",
        conductors: cu(tracks),
        pins: [{ ref: "V1", pin: "1", atMm: { x: 0, y: 0 } }],
      },
      { net: "GND", conductors: cu([pour("In1.Cu")]), pins: [] },
    ],
    STACK,
    opts,
  );
  assert.equal(r.referencePlane.net, "GND");
  const cTotal = r.splicedCapacitanceF.get("SIG")!;
  assert.ok(cTotal > 0, "there is capacitance to wire");
  // Every farad extracted must be wired; a pi model that dropped an end would lose half of one segment
  // and nothing else in this suite would notice.
  rel(cTotal, r.totals.capacitanceF, 1e-12, "every extracted farad reached the netlist");

  // Drive the line and read the current the source delivers. At 1 kHz the series R and L of 100 mm of
  // copper are utterly negligible against a ~10 pF reactance of ~16 MOhm, so the source sees C alone.
  const circuit = circuitFromNetlist(r.netlist);
  const freq = 1e3;
  // The AC devices are reconstructed HERE, from the spliced netlist, rather than imported. There is no
  // netlist -> AC bridge in the engine yet, and building the small-signal network independently is the
  // better oracle anyway: it cannot inherit a mistake from the DC converter.
  const nodeOf = circuit.nodeIndex;
  const pinNode = new Map<string, Index>();
  for (const n of r.netlist.nets)
    for (const node of n.nodes) pinNode.set(`${node.ref}.${node.pin}`, nodeOf.get(n.name)!);
  const devices: AcDevice[] = [];
  for (const c of r.netlist.components) {
    const a = pinNode.get(`${c.ref}.1`);
    const b = pinNode.get(`${c.ref}.2`);
    if (a === undefined || b === undefined) continue;
    const v = Number(c.value);
    switch (c.ref[0]) {
      case "R":
        devices.push(new AcResistor(c.ref, a, b, v));
        break;
      case "L":
        devices.push(new AcInductor(c.ref, a, b, v));
        break;
      case "C":
        devices.push(new AcCapacitor(c.ref, a, b, v));
        break;
      case "V":
        // Left OUT of the small-signal network on purpose. V1 exists so the splice has a pin to place
        // at the near end; switching it off would SHORT the port to ground (a zeroed voltage source is
        // a short, exactly as the textbook rule says), and there would be nothing left to measure.
        break;
      default:
        assert.fail(`unexpected part ${c.ref} in a spliced netlist`);
    }
  }
  // Look INTO the line's near end. Below resonance that is the port impedance of a lumped
  // capacitor, so |Z| = 1/(wC) — a closed form that owes nothing to this splice.
  const z = portImpedance(
    devices,
    circuit.nodeCount,
    { kind: "linear", start: freq, stop: freq, points: 1 },
    nodeOf.get("SIG")!,
  );
  const magnitude = complexAbs(z.z[0]!);
  const expected = 1 / (2 * Math.PI * freq * cTotal);
  rel(magnitude, expected, 5e-3, "the near end looks like the total capacitance");
  // And it is a CAPACITOR, not merely the right number of ohms: the current leads by 90 degrees.
  near(phaseDegrees(z.z[0]!), -90, 0.5, "the port is capacitive");
});

// ── Coupled-line crosstalk ──────────────────────────────────────────────────────────────────────────
//
// The mutual term is the one parasitic that is not a series element on either net, so it is the one the
// netlist could not previously express. What it becomes is a FOUR-TERMINAL device that carries both
// self-inductances and the coupling — which means the two standalone inductors have to go, and the
// control that matters most here is that they did. Leaving them behind produces a board whose every
// series inductance is doubled, which solves, and whose every impedance is smoothly wrong.

/** Aggressor and victim: two parallel runs, each 50 mm, each terminated at both ends. */
function twoTraces(
  separationMm: number,
  reverseVictim = false,
): { netlist: Netlist; copper: NetCopper[] } {
  const netlist: Netlist = {
    nets: [
      {
        name: "AGG",
        code: 1,
        nodes: [
          { ref: "V1", pin: "1" },
          { ref: "R1", pin: "1" },
        ],
      },
      {
        name: "VIC",
        code: 2,
        nodes: [
          { ref: "R2", pin: "1" },
          { ref: "R3", pin: "1" },
        ],
      },
      {
        name: "GND",
        code: 3,
        nodes: [
          { ref: "V1", pin: "2" },
          { ref: "R1", pin: "2" },
          { ref: "R2", pin: "2" },
          { ref: "R3", pin: "2" },
        ],
      },
    ],
    components: [
      { ref: "V1", value: "1", footprint: "", libId: "", uuidPath: "" },
      { ref: "R1", value: "50", footprint: "", libId: "", uuidPath: "" },
      { ref: "R2", value: "50", footprint: "", libId: "", uuidPath: "" },
      { ref: "R3", value: "50", footprint: "", libId: "", uuidPath: "" },
    ],
  };
  const y = separationMm;
  const vicTrack: EdaConductor = reverseVictim
    ? run(50, 0, 0.2, "F.Cu", y, y)
    : run(0, 50, 0.2, "F.Cu", y, y);
  return {
    netlist,
    copper: [
      {
        net: "AGG",
        conductors: cu([run(0, 50, 0.2)]),
        pins: [
          { ref: "V1", pin: "1", atMm: { x: 0, y: 0 } },
          { ref: "R1", pin: "1", atMm: { x: 50, y: 0 } },
        ],
      },
      {
        net: "VIC",
        conductors: cu([vicTrack]),
        pins: [
          { ref: "R2", pin: "1", atMm: { x: 0, y } },
          { ref: "R3", pin: "1", atMm: { x: 50, y } },
        ],
      },
    ],
  };
}

const xtalkOpts = { frequencyHz: 1e8, referencePlaneLayer: "In1.Cu" };

/** Drive the aggressor and read the victim's near end, at one frequency. */
function victimVolts(spliced: Netlist, victimNet: string, freq: number): number {
  const net = acNetworkFromNetlist(spliced, { drive: { V1: { magnitude: 1 } } });
  const sol = solveAcAt(net.devices, net.nodeCount, freq);
  return complexAbs(entry(sol.x, net.nodeIndex.get(victimNet)!));
}

test("MUST-FAIL CONTROL: the coupled pair REPLACES both inductors, it does not add to them", () => {
  // The likeliest implementation bug, and it is invisible from the crosstalk number: leave the two
  // standalone inductors in place beside the coupled device and every self term is counted twice. The
  // victim still responds, plausibly, and the aggressor's own impedance is double what the copper has.
  const { netlist, copper } = twoTraces(0.5);
  const r = spliceParasitics(netlist, copper, STACK, xtalkOpts);
  assert.equal(r.couplings.length, 1, "the pair was modelled");

  const parts = r.netlist.components.filter((c) => c.libId === "parasitic");
  assert.deepEqual(
    parts.filter((c) => c.ref.startsWith("L_")).map((c) => c.ref),
    [],
    "no standalone inductor survives — its self term moved into the coupled device",
  );
  const km = parts.find((c) => c.ref.startsWith("KM_"))!;
  const spec = JSON.parse(km.value) as { l1: number; l2: number; k: number };

  // The self-inductances inside the device are the ones the extraction produced, unchanged.
  const solo = spliceParasitics(netlist, twoTraces(30).copper, STACK, xtalkOpts);
  assert.deepEqual(solo.couplings, [], "30 mm apart, nothing is coupled");
  const soloL = Number(solo.netlist.components.find((c) => c.ref === "L_AGG_1")!.value);
  rel(spec.l1, soloL, 1e-12, "l1 is exactly the standalone inductance");
  rel(spec.l2, soloL, 1e-12, "and so is l2");
  rel(r.totals.inductanceH, solo.totals.inductanceH, 1e-12, "the total is conserved");

  // And the aggressor's own impedance is unchanged by its neighbour being modelled. That is the
  // assertion the double-count fails: it would come out at twice the reactance.
  const withNeighbour = acNetworkFromNetlist(r.netlist, {});
  const alone = acNetworkFromNetlist(solo.netlist, {});
  const f = 1e8;
  const zOf = (n: ReturnType<typeof acNetworkFromNetlist>, netName: string) =>
    complexAbs(
      portImpedance(
        n.devices,
        n.nodeCount,
        { kind: "linear", start: f, stop: f, points: 1 },
        n.nodeIndex.get(netName)!,
      ).z[0]!,
    );
  rel(zOf(withNeighbour, "AGG#1"), zOf(alone, "AGG#1"), 0.05, "the aggressor's own impedance");
});

test("the victim responds, and its response scales with the coupling", () => {
  // Nothing in this file's DC half could produce a nonzero number here at all: a victim net that
  // touches the aggressor nowhere has no DC path to it, and crosstalk is entirely a stored-energy
  // effect.
  const f = 1e8;
  const tight = spliceParasitics(
    ...(() => {
      const { netlist, copper } = twoTraces(0.5);
      return [netlist, copper, STACK, xtalkOpts] as const;
    })(),
  );
  const loose = spliceParasitics(
    ...(() => {
      const { netlist, copper } = twoTraces(1.5);
      return [netlist, copper, STACK, xtalkOpts] as const;
    })(),
  );

  const vTight = victimVolts(tight.netlist, "VIC", f);
  const vLoose = victimVolts(loose.netlist, "VIC", f);
  assert.ok(
    vTight > 1e-4,
    `a 1 V aggressor should put something measurable on the victim, got ${vTight}`,
  );
  assert.ok(vLoose < vTight, "and less of it three times further away");
  // The couplings differ by about 8x; the victim voltage is roughly linear in the coupling, so the
  // ratio should be in the same region rather than an order out.
  const kRatio = tight.couplings[0]!.coupling / loose.couplings[0]!.coupling;
  const vRatio = vTight / vLoose;
  assert.ok(
    vRatio > kRatio / 2 && vRatio < kRatio * 2,
    `the response should track the coupling: k ratio ${kRatio}, voltage ratio ${vRatio}`,
  );
});

test("MUST-FAIL CONTROL: an unmodelled pair leaves the victim at EXACTLY zero", () => {
  // Not "small". A pair past the modelled spacing contributes no element at all, so the victim has no
  // path to the aggressor and its voltage is zero to the bit. That is the honest answer and it is
  // distinguishable from a small computed one, which is the point of reporting rather than derating.
  const { netlist, copper } = twoTraces(30);
  const r = spliceParasitics(netlist, copper, STACK, xtalkOpts);
  assert.deepEqual(r.couplings, [], "nothing modelled");
  assert.ok(r.unmodelledCouplings.length > 0, "but the pair is named");
  assert.equal(victimVolts(r.netlist, "VIC", 1e8), 0, "and the victim is silent, exactly");
});

test("reversing the victim's run flips the SIGN of the coupled voltage", () => {
  // The same copper drawn the other way. Every magnitude is identical, so only a signed comparison can
  // see it — and a sign error flips every crosstalk number in a report while leaving it looking right.
  const f = 1e8;
  const forward = spliceParasitics(
    ...(() => {
      const { netlist, copper } = twoTraces(0.5, false);
      return [netlist, copper, STACK, xtalkOpts] as const;
    })(),
  );
  const reversed = spliceParasitics(
    ...(() => {
      const { netlist, copper } = twoTraces(0.5, true);
      return [netlist, copper, STACK, xtalkOpts] as const;
    })(),
  );
  rel(
    Math.abs(reversed.couplings[0]!.coupling),
    Math.abs(forward.couplings[0]!.coupling),
    1e-12,
    "identical magnitude",
  );
  assert.ok(
    forward.couplings[0]!.coupling > 0 && reversed.couplings[0]!.coupling < 0,
    "and opposite sign",
  );

  const signed = (spliced: Netlist, netName: string) => {
    const n = acNetworkFromNetlist(spliced, { drive: { V1: { magnitude: 1 } } });
    return entry(solveAcAt(n.devices, n.nodeCount, f).x, n.nodeIndex.get(netName)!);
  };
  // The victim's NEAR end, which is net `VIC` in both — the pin at x = 0 either way.
  const a = signed(forward.netlist, "VIC");
  const b = signed(reversed.netlist, "VIC");
  near(a.re + b.re, 0, Math.abs(a.re) * 1e-6 + 1e-15, "the real parts cancel");
  near(a.im + b.im, 0, Math.abs(a.im) * 1e-6 + 1e-15, "as do the imaginary");
});

// ── W5: WHAT THE COPPER ACTUALLY IS ─────────────────────────────────────────────────────────────────

test("THE ROUTED CENTRELINE IS WHAT IS EXTRACTED, not the straight line between the ends", () => {
  // A 90° route from (0, 0) to (30, 40) is TWO legs — 30 mm then 40 mm — with a corner at (30, 0)
  // that the author never placed. Its copper is 70 mm long. The chord between its two ends is 50 mm,
  // and a converter reading the authored points would report 5/7 of the resistance: a smaller number,
  // a smaller IR drop, and nothing anywhere to say the copper was 20 mm longer than the answer.
  //
  // ANCHORED on `R = ρl/A` with l taken from the ROUTE'S OWN geometry (30 + 40, arithmetic anyone can
  // do), not on whatever this converter returned.
  const bent: EdaConductor = {
    kind: "run",
    points: [
      { x: 0, y: 0 },
      { x: 30, y: 40 },
    ],
    widthMm: 0.25,
    layer: "F.Cu",
    rule: "90",
  };
  const netlist: Netlist = {
    nets: [
      {
        name: "VBUS",
        code: 1,
        nodes: [
          { ref: "V1", pin: "1" },
          { ref: "R1", pin: "1" },
        ],
      },
      {
        name: "GND",
        code: 2,
        nodes: [
          { ref: "V1", pin: "2" },
          { ref: "R1", pin: "2" },
        ],
      },
    ],
    components: [
      { ref: "V1", value: "5", footprint: "", libId: "", uuidPath: "" },
      { ref: "R1", value: "10", footprint: "", libId: "", uuidPath: "" },
    ],
  };
  const r = spliceParasitics(
    netlist,
    [
      {
        net: "VBUS",
        conductors: cu([bent]),
        pins: [
          { ref: "V1", pin: "1", atMm: { x: 0, y: 0 } },
          { ref: "R1", pin: "1", atMm: { x: 30, y: 40 } },
        ],
      },
    ],
    STACK,
    opts,
  );
  assert.deepEqual(r.unspliced, [], "the bent run splices");
  const routedMm = 30 + 40;
  rel(r.totals.resistanceOhm, (RHO * routedMm * 1e-3) / (0.25e-3 * FOIL_M), 1e-6, "routed length");

  // MUST-FAIL CONTROL: the chord's resistance is a different number, so this test can tell them
  // apart. Without it, "the resistance is right" is a claim about a quantity that never differed.
  const chordMm = Math.hypot(30, 40);
  assert.ok(
    Math.abs(r.totals.resistanceOhm / ((RHO * chordMm * 1e-3) / (0.25e-3 * FOIL_M)) - 1) > 0.3,
    "the chord would be 5/7 of this — the two answers are 40% apart",
  );
  // And the route really did emit MORE geometry than was authored: two edges, not one.
  assert.equal([...r.added.values()].flat().length, 2, "two legs, one per routed segment");
});

test("A RUN ON A CURVED SURFACE IS REFUSED by the planar closed form, naming the clause", () => {
  // `coplanar` is MEASURED from the conductor's mount, not asserted by this call site. There is no
  // production path that reaches here with an unwrap mount YET — an `.edax` conductor names copper
  // LAYERS, which resolve to datum planes — so this drives `NetCopper`, the public input, with a
  // conductor whose plan the 3D package produced on a barrel's unwrapped domain. The wiring is what
  // is under test: the day a MID conductor reaches this converter, it must refuse rather than hand
  // Hammerstad–Jensen a run whose height above its return plane varies along its length.
  const doc = newDocument("mid");
  const atlas = barrelAtlas();
  const sketch = emptySketch();
  sketch.points.a = { id: "a", x: 0, y: 15 } as never;
  sketch.points.b = { id: "b", x: 10, y: 15 } as never;
  sketch.pointOrder.push("a", "b");
  const withSketch = addFeature(doc, {
    id: "s",
    name: "s",
    type: "sketch",
    plane: { type: "unwrap", domain: atlas },
    sketch,
  } as never);
  const trace = {
    id: "t",
    name: "t",
    type: "pcbTrace",
    path: { sketch: "s", points: ["a", "b"] },
    layer: { name: "F.Cu" },
    rule: "any",
    width: 0.25,
    conductor: { conductivitySPerM: 5.8e7, finishedThicknessMm: 0.035, dielectricEpsR: 4.4 },
    operation: "new",
  } as never;
  const withTrace = addFeature(withSketch, trace);
  const plan = traceConductorPlan(withTrace, withTrace.features.t as never);
  assert.ok(!("kind" in plan), "the conformal run plans");
  if ("kind" in plan) return;
  assert.equal(plan.mount.kind, "unwrap", "and it is mounted on the atlas, not a plane");

  const { netlist, pins } = supply("10", 10);
  const r = spliceParasitics(
    netlist,
    [
      {
        net: "VBUS",
        conductors: [
          {
            id: "c0",
            source: {
              kind: "run",
              points: [
                { x: 0, y: 15 },
                { x: 10, y: 15 },
              ],
              widthMm: 0.25,
              layer: "F.Cu",
              rule: "any",
            },
            featureId: "t",
            plan,
          },
        ],
        pins,
      },
    ],
    STACK,
    opts,
  );
  const refusal = r.unspliced.find((u) => u.net === "VBUS");
  assert.ok(refusal, "the net is left as an equipotential rather than given a number");
  assert.match(refusal!.reason, /coplanar/, "and the refusal names the clause that failed");
});

test("a synthetic plan containing disjoint planar curves is refused instead of publishing their summed resistance", () => {
  // This malformed value cannot be authored through conductorPlan. The old test required it to
  // publish a plausible resistance while the source and load were physically disconnected.
  const a = cu([run(0, 10)])[0]!;
  const b = cu([run(20, 30)])[0]!;
  const merged: LoweredConductor = {
    ...a,
    plan: {
      ...a.plan!,
      centrelines: [...a.plan!.centrelines, ...b.plan!.centrelines],
      regions: [...a.plan!.regions, ...b.plan!.regions],
      patches: [...a.plan!.patches, ...b.plan!.patches],
      lengthMm: a.plan!.lengthMm + b.plan!.lengthMm,
    },
  };
  const { netlist, pins } = supply("10", 30);
  const r = spliceParasitics(netlist, [{ net: "VBUS", conductors: [merged], pins }], STACK, opts);
  assert.match(r.unspliced[0]?.reason ?? "", /disconnect/i);
  assert.equal(r.totals.resistanceOhm, 0);
});

test("W6 CLAUSE 3 — the fact is MEASURED off the distortion field, so ONE FLAT FACE is admitted", () => {
  // The control for the test above, and the reason `coplanar` stopped being `mount.kind === "plane"`.
  //
  // A run confined to the TOP FACE of the bevel rail is on an UNWRAPPED atlas and is coplanar: the
  // chart is flat (K = 0, a length-preserving map, one constant normal), so the conductor lies in one
  // plane at a fixed height and Hammerstad-Jensen is admissible. The old proxy refused it for being
  // an unwrap mount, which is a fact about which TYPE the mount is rather than about the geometry.
  // `planarRunFacts` is the derivation, and this is the pair of documents that tells the two apart:
  // same atlas, same width, same layer, same stack — only the run's x range differs.
  const atlas = bevelAtlas();
  const y = BEVEL_LENGTH / 2;
  const planFor = (x0: number, x1: number) => {
    const sketch = emptySketch();
    sketch.points.a = { id: "a", x: x0, y } as never;
    sketch.points.b = { id: "b", x: x1, y } as never;
    sketch.pointOrder.push("a", "b");
    let doc = addFeature(newDocument("rail"), {
      id: "s",
      name: "s",
      type: "sketch",
      plane: { type: "unwrap", domain: atlas },
      sketch,
    } as never);
    doc = addFeature(doc, {
      id: "t",
      name: "t",
      type: "pcbTrace",
      path: { sketch: "s", points: ["a", "b"] },
      layer: { name: "F.Cu" },
      rule: "any",
      width: 0.25,
      conductor: { conductivitySPerM: 5.8e7, finishedThicknessMm: 0.035, dielectricEpsR: 4.4 },
      operation: "new",
    } as never);
    const plan = traceConductorPlan(doc, doc.features.t as never);
    assert.ok(!("kind" in plan), `refused: ${JSON.stringify(plan)}`);
    if ("kind" in plan) throw new Error("refused");
    assert.equal(plan.mount.kind, "unwrap", "both runs are on the ATLAS, not on a datum plane");
    return plan;
  };
  const splice = (plan: ReturnType<typeof planFor>, x0: number, x1: number) => {
    const { netlist, pins } = supply("10", 10);
    return spliceParasitics(
      netlist,
      [
        {
          net: "VBUS",
          conductors: [
            {
              id: "c0",
              source: {
                kind: "run",
                points: [
                  { x: x0, y },
                  { x: x1, y },
                ],
                widthMm: 0.25,
                layer: "F.Cu",
                rule: "any",
                mount: { kind: "unwrap", domain: atlas },
              },
              featureId: "t",
              plan,
            },
          ],
          pins: pins.map((pin, index) => ({ ...pin, atMm: { x: index === 0 ? x0 : x1, y } })),
        },
      ],
      STACK,
      opts,
    );
  };

  // The top face's flat image runs x from -16.71 to -4.71. A run inside it is ADMITTED.
  const flat = splice(planFor(-15, -6), -15, -6);
  assert.deepEqual(flat.unspliced, [], "a run on ONE FLAT FACE of a moulded part is extractable");
  assert.ok([...flat.added.values()].flat().length > 0, "and it really was extracted");

  // MUST-FAIL CONTROL: extend the SAME run over the fillet and it is refused, naming the clause. The
  // mount is identical in both, so nothing but the geometry can be making the difference.
  const rounded = splice(planFor(-15, 1), -15, 1);
  const refusal = rounded.unspliced.find((u) => u.net === "VBUS");
  assert.ok(refusal, "a run rounding the bevel is left as an equipotential");
  assert.match(refusal!.reason, /coplanar/);
});

test("THE REFERENCE PLANE IS THE NET POURING *THAT* LAYER, not any net with a pour on it", () => {
  // A board routinely has pours on several layers — a ground plane on In1.Cu and a supply flood on
  // F.Cu. Counting "has a pour" instead of "pours THIS layer" wires every trace's shunt capacitance
  // to whichever net happened to be asked first, which is a specific, plausible, wrong answer.
  const { netlist, pins } = supply("10", 100);
  const r = spliceParasitics(
    netlist,
    [
      { net: "VBUS", conductors: cu([run(0, 100), pour("F.Cu")]), pins },
      { net: "GND", conductors: cu([pour("B.Cu")]), pins: [] },
    ],
    STACK,
    { ...opts, referencePlaneLayer: "In1.Cu" },
  );
  assert.equal(r.referencePlane.net, null, "nothing pours In1.Cu, so there is no far terminal");
  assert.deepEqual(r.referencePlane.pouring, [], "and no net is claimed to pour it");
  assert.match(r.referencePlane.reason, /no net pours In1\.Cu/);
  // MUST-FAIL CONTROL: move ONE of those pours onto the reference layer and the answer appears. A
  // test that only ever asserts `null` cannot tell "reads the layer" from "never finds anything".
  const found = spliceParasitics(
    netlist,
    [
      { net: "VBUS", conductors: cu([run(0, 100), pour("F.Cu")]), pins },
      { net: "GND", conductors: cu([pour("In1.Cu")]), pins: [] },
    ],
    STACK,
    { ...opts, referencePlaneLayer: "In1.Cu" },
  );
  assert.equal(found.referencePlane.net, "GND");
});

test("a translated nonzero-Y board retains its actual load current after 3D copper lowering", () => {
  const { netlist, pins } = supply("10", 100);
  const shiftedPins = pins.map((pin) => ({ ...pin, atMm: { x: pin.atMm.x + 7, y: 23 } }));
  const conductors = cu([run(7, 107, 0.25, "F.Cu", 23, 23)]);
  const result = spliceParasitics(
    netlist,
    [{ net: "VBUS", conductors, pins: shiftedPins }],
    STACK,
    opts,
  );
  assert.deepEqual(result.unspliced, [], "board pins must still meet the reflected 3D centreline");
  const load = result.netlist.nets.find((net) =>
    net.nodes.some((node) => node.ref === "R1" && node.pin === "1"),
  )!;
  assert.notEqual(load.name, "VBUS");
  const resistance = (RHO * 0.1) / (0.25e-3 * FOIL_M);
  near(
    solveNet(result.netlist, load.name),
    (5 * 10) / (10 + resistance),
    1e-6,
    "same physical IR drop after translation",
  );
});

const VIA_STACK: LayerStack = {
  id: "via-board",
  domain: "pcb",
  units: "mm",
  overallThickness: 1.6,
  layers: [
    { name: "F.Cu", role: "conductor", thickness: 0.035 },
    { name: "top-core", role: "dielectric", thickness: 0.7, material: { name: "FR4", dk: 4.4 } },
    { name: "In1.Cu", role: "conductor", thickness: 0.035 },
    { name: "bottom-core", role: "dielectric", thickness: 0.7, material: { name: "FR4", dk: 4.4 } },
    { name: "B.Cu", role: "conductor", thickness: 0.035 },
  ],
};
function viaCircuit(includeVia: boolean, terminalLayers?: readonly string[]) {
  const { netlist, pins } = supply("10", 40);
  const conductors: EdaConductor[] = [
    run(0, 20, 0.25, "F.Cu", 9, 9),
    run(20, 40, 0.25, "B.Cu", 9, 9),
  ];
  if (includeVia)
    conductors.push({
      kind: "via",
      points: [{ x: 20, y: 9 }],
      layers: ["F.Cu", "B.Cu"],
      drillMm: 0.3,
      padDiameterMm: 0.32,
    });
  const located: PinLocation[] = pins.map((pin, i) => ({
    ...pin,
    atMm: { x: pin.atMm.x, y: 9 },
    layers: [i === 0 ? "F.Cu" : "B.Cu"],
  }));
  if (terminalLayers) {
    netlist.nets[0]!.nodes.push({ ref: "J1", pin: "1" });
    located.push({ ref: "J1", pin: "1", atMm: { x: 20, y: 9 }, layers: terminalLayers });
  }
  return spliceParasitics(
    netlist,
    [{ net: "VBUS", conductors: cu(conductors, VIA_STACK), pins: located }],
    VIA_STACK,
    opts,
  );
}

test("a layer-changing route carries actual load current through its via resistance", () => {
  const result = viaCircuit(true);
  assert.deepEqual(result.unspliced, []);
  const load = result.netlist.nets.find((net) =>
    net.nodes.some((node) => node.ref === "R1" && node.pin === "1"),
  )!;
  const trackR = (RHO * 0.04) / (0.25e-3 * FOIL_M);
  // The declared solid spans1.505mm; its explicit annulus is0.32/0.30mm. This is the modeled
  // annular body, not an inference about a fabricator's plating thickness.
  const viaR = (RHO * 0.001505) / (Math.PI * ((0.00032 / 2) ** 2 - (0.0003 / 2) ** 2));
  near(
    solveNet(result.netlist, load.name),
    (5 * 10) / (10 + trackR + viaR),
    1e-9,
    "the via is in series, not a dangling branch",
  );
  near(result.totals.resistanceOhm, trackR + viaR, 1e-10, "actual modeled series resistance");
});

test("tracks meeting in XY on different layers without a via are refused as disconnected", () => {
  const result = viaCircuit(false);
  assert.match(result.unspliced[0]?.reason ?? "", /disconnect/i);
  assert.equal(result.totals.resistanceOhm, 0, "no partial circuit is published");
});

test("a pin outside the actual copper is refused rather than snapped arbitrarily far", () => {
  const { netlist, pins } = supply("10", 100);
  const result = spliceParasitics(
    netlist,
    [{ net: "VBUS", conductors: cu([run(0, 10)]), pins }],
    STACK,
    opts,
  );
  assert.match(result.unspliced[0]?.reason ?? "", /does not reach|outside|unreached/i);
  assert.equal(result.totals.resistanceOhm, 0);
});

test("a declared plated through-hole terminal joins its copper layers; a one-sided pad does not", () => {
  const result = viaCircuit(false, ["*.Cu"]);
  assert.deepEqual(result.unspliced, []);
  const load = result.netlist.nets.find((net) =>
    net.nodes.some((node) => node.ref === "R1" && node.pin === "1"),
  )!;
  const trackR = (RHO * 0.04) / (0.25e-3 * FOIL_M);
  near(
    solveNet(result.netlist, load.name),
    50 / (10 + trackR),
    1e-9,
    "explicit terminal continuity carries the load",
  );
  assert.match(viaCircuit(false, ["F.Cu"]).unspliced[0]?.reason ?? "", /disconnect/i);
});

test("more than two declared via taps refuse the two-terminal model before emitting a partial circuit", () => {
  const { netlist, pins } = supply("10", 40);
  const conductors = cu(
    [
      run(0, 20, 0.25, "F.Cu"),
      run(20, 40, 0.25, "B.Cu"),
      {
        kind: "via",
        points: [{ x: 20, y: 0 }],
        layers: ["F.Cu", "In1.Cu", "B.Cu"],
        drillMm: 0.3,
        padDiameterMm: 0.32,
      },
    ],
    VIA_STACK,
  );
  const result = spliceParasitics(netlist, [{ net: "VBUS", conductors, pins }], VIA_STACK, opts);
  assert.match(result.unspliced[0]?.reason ?? "", /more than two.*taps.*distributed/i);
  assert.equal(result.totals.resistanceOhm, 0);
  assert.equal(result.netlist.components.length, netlist.components.length);
});

test("endpoint welding crosses a quantization boundary using the declared distance", () => {
  const tolerance = 1e-4;
  const { netlist, pins } = supply("10", 40);
  const conductors = cu([run(0, 20 + 0.49 * tolerance), run(20 + 0.51 * tolerance, 40)]);
  for (const roster of [conductors, [...conductors].reverse()]) {
    const result = spliceParasitics(netlist, [{ net: "VBUS", conductors: roster, pins }], STACK, {
      ...opts,
      weldToleranceMm: tolerance,
    });
    assert.deepEqual(result.unspliced, []);
    const load = result.netlist.nets.find((n) =>
      n.nodes.some((p) => p.ref === "R1" && p.pin === "1"),
    )!;
    const resistance = (RHO * (40 - 0.02 * tolerance) * 1e-3) / (0.25e-3 * FOIL_M);
    near(
      solveNet(result.netlist, load.name),
      50 / (10 + resistance),
      1e-9,
      "both real track lengths carry load",
    );
  }
});

test("diagonal endpoints in one quantization cell remain apart beyond the distance tolerance", () => {
  const tolerance = 1e-4;
  const delta = 0.49 * tolerance;
  const { netlist, pins } = supply("10", 40);
  const conductors = cu([
    run(0, 20 - delta, 0.25, "F.Cu", 0, -delta),
    run(20 + delta, 40, 0.25, "F.Cu", delta, 0),
  ]);
  const result = spliceParasitics(netlist, [{ net: "VBUS", conductors, pins }], STACK, {
    ...opts,
    weldToleranceMm: tolerance,
  });
  assert.match(result.unspliced[0]?.reason ?? "", /disconnect/i);
  assert.equal(result.totals.resistanceOhm, 0);
});

test("welding refuses non-finite or non-positive distances before producing a circuit", () => {
  const { netlist, pins } = supply("10", 40);
  for (const weldToleranceMm of [0, -1, NaN, Infinity]) {
    assert.throws(
      () =>
        spliceParasitics(netlist, [{ net: "VBUS", conductors: cu([run(0, 40)]), pins }], STACK, {
          ...opts,
          weldToleranceMm,
        }),
      /weld.*positive.*finite/i,
    );
  }
});

test("exact arc bodies do not admit straight-track RLC formulas without curvature validity", () => {
  const { netlist, pins } = supply("10", 10);
  const conductors = cu([
    {
      kind: "arc",
      points: [
        { x: 0, y: 0 },
        { x: 5, y: 5 },
        { x: 10, y: 0 },
      ],
      widthMm: 0.25,
      layer: "F.Cu",
    },
  ]);
  assert.equal(conductors[0]!.refusal, undefined, "the geometry itself is supported");
  const result = spliceParasitics(netlist, [{ net: "VBUS", conductors, pins }], STACK, opts);
  assert.equal(result.netlist.components.length, netlist.components.length);
  assert.ok(result.unspliced.some((r) => r.net === "VBUS" && /curvature/.test(r.reason)));
  assert.equal(result.totals.resistanceOhm, 0);
});
