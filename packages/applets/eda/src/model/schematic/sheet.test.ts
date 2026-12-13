// THE SCHEMATIC SHEET — refuted rather than demonstrated.
//
// The anchors are outside this code: the LM358's pinout and unit split come from its datasheet
// (`./lm358.test-util.ts`), the 1.27 mm pitch from the definition of the inch, and the terminal
// refusals from `part-pins.ts`, which is the one resolver and which W13 does not reimplement.
//
// The MUST-FAIL CONTROLS are the load-bearing half. Two pins at the SAME sheet coordinate with no
// wire between them must be on DIFFERENT nets: any proximity derivation anywhere on this path shorts
// them, and there is no other way to catch a defect whose whole nature is that it looks ordinary.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { OpGraph } from "@commandagi/document/graph";
import { SHEET_GRID_MM, isPointOnSheetGrid } from "@commandagi/app-draw/schematic";
import {
  buildCircuit,
  conductorNets,
  documentNetlist,
  readNets,
  readParts,
  type EdaPartParams,
} from "../circuit";
import { circuitFromNetlist } from "../../lib/engine/netlist-circuit";
import { lm358, lm358Flattened, lm358Sockets, powerSymbol, resistor, transistor } from "./lm358.test-util";
import {
  addJunction,
  connectPins,
  nameNet,
  placeSymbolUnit,
  removeSheetNode,
  type SheetEdit,
} from "./commands";
import { bindWireEnd, partIndex, resolveSnap } from "./bind";
import {
  SCH_WIRE_TYPE,
  WIRE_ENDS_PORT,
  hasSheet,
  pinPoint,
  placementParams,
  sheetGridReport,
  sheetNets,
  sheetTopology,
  unitPins,
} from "./sheet";
import { drawnPins, endpointPoint, sheetScene, snapAt, terminalsAt } from "./scene";

import { literals, wiresInto } from "@commandagi/document/graph";
/* ── fixtures ─────────────────────────────────────────────────────────────────────────────────── */

function circuitOf(...parts: EdaPartParams[]): OpGraph {
  return buildCircuit({ id: "sheet-test", parts, nets: [] });
}

function ok<T>(r: SheetEdit<T>): { kind: "ok"; graph: OpGraph } & T {
  if (r.kind === "refused") assert.fail(`refused (${r.code}): ${r.detail}`);
  return r;
}

/** Place both units of the LM358, at `aAt` and `bAt`. */
function placedDual(aAt = { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }, bAt = { x: 20 * SHEET_GRID_MM, y: 40 * SHEET_GRID_MM }) {
  let graph = circuitOf(lm358());
  const part = readParts(graph).find((p) => p.params.ref === "U1")!.node.id;
  const a = ok(placeSymbolUnit(graph, { part, unit: 1, at: aAt }));
  graph = a.graph;
  const b = ok(placeSymbolUnit(graph, { part, unit: 2, at: bAt }));
  graph = b.graph;
  return { graph, part, a: a.placement, b: b.placement };
}

/** Which net a given (ref, pin) sits on, by the netlist the document states. */
function netOf(graph: OpGraph, ref: string, pin: string): string | null {
  for (const net of documentNetlist(graph).nets) {
    for (const n of net.nodes) if (n.ref === ref && n.pin === pin) return net.name;
  }
  return null;
}

/* ── clause 3: multi-unit ─────────────────────────────────────────────────────────────────────── */

/** A wire's end channels `ends.1 … ends.N`, one wire each. */
function endsOf(list: { node: string; port: string }[]): Record<string, unknown> {
  return Object.fromEntries(list.map((b, i) => [`${WIRE_ENDS_PORT}.${i + 1}`, { wire: b }]));
}

test("CLAUSE 3 — a placement offers ONLY its unit's pins, plus the unit-0 rails", () => {
  const part = { node: { id: "p", type: "", inputs: {} }, params: lm358() } as never;
  assert.deepEqual(
    unitPins(part, 1, 0).map((p) => p.number),
    ["1", "2", "3", "8", "4"],
    "amp A is pins 1/2/3, and the rails are common",
  );
  assert.deepEqual(
    unitPins(part, 2, 0).map((p) => p.number),
    ["7", "6", "5", "8", "4"],
    "amp B is pins 7/6/5, and the SAME rails",
  );
});

test("CLAUSE 3 (the mutation that passed four tests) — a resistor's pins are UNIT 0 and are on every placement", () => {
  // `pin.unit === placement.unit` is the obvious filter. It is wrong, and no LM358 fixture can show
  // it: every LM358 pin is at unit 1, 2 or 0-as-a-rail. KiCad puts a two-terminal part's pins in
  // `R_0_1`, so under that mutation a resistor has NO pins at all and cannot be placed.
  const part = { node: { id: "p", type: "", inputs: {} }, params: resistor() } as never;
  assert.deepEqual(unitPins(part, 1, 0).map((p) => p.number), ["1", "2"]);
  assert.deepEqual(unitPins(part, 1, 1).map((p) => p.number), ["1", "2"], "style 0 is common to both styles too");
});

test("CLAUSE 3 — the two amplifiers are placed at IDENTICAL local coordinates, which is the hazard", () => {
  // If this stops being true the rest of this file passes for the wrong reason.
  const pins = lm358().pins;
  const at = (n: string) => pins.find((p) => p.number === n)!.sym!.at;
  assert.deepEqual(at("3"), at("5"), "1IN+ and 2IN+ are drawn at one symbol-local point");
  assert.deepEqual(at("2"), at("6"), "1IN- and 2IN-");
  assert.deepEqual(at("1"), at("7"), "1OUT and 2OUT");
});

test("CLAUSE 3 — a dual opamp placed as two units does NOT short its halves", () => {
  let { graph, a, b } = placedDual();
  const jn = (at: { x: number; y: number }) => {
    const r = ok(addJunction(graph, at));
    graph = r.graph;
    return r.junction;
  };
  const wire = (placement: string, terminal: string, junction: string) => {
    graph = ok(
      connectPins(graph, { kind: "terminal", ref: { holder: placement, terminal } }, { kind: "vertex", vertex: junction }),
    ).graph;
  };
  const G = SHEET_GRID_MM;
  wire(a, "1", jn({ x: 40 * G, y: 20 * G }));
  wire(a, "2", jn({ x: 10 * G, y: 20 * G }));
  wire(a, "3", jn({ x: 10 * G, y: 24 * G }));
  wire(b, "7", jn({ x: 40 * G, y: 40 * G }));
  wire(b, "6", jn({ x: 10 * G, y: 40 * G }));
  wire(b, "5", jn({ x: 10 * G, y: 44 * G }));

  const outA = netOf(graph, "U1", "1");
  const outB = netOf(graph, "U1", "7");
  assert.ok(outA && outB);
  assert.notEqual(outA, outB, "1OUT and 2OUT are on different nets — the amplifiers are independent");
  assert.notEqual(netOf(graph, "U1", "3"), netOf(graph, "U1", "5"), "the two non-inverting inputs");
  assert.notEqual(netOf(graph, "U1", "2"), netOf(graph, "U1", "6"), "the two inverting inputs");
  // Six pins, six nets. The measured defect produced three.
  const signal = new Set(["1", "2", "3", "5", "6", "7"].map((p) => netOf(graph, "U1", p)));
  assert.equal(signal.size, 6, "six distinct nets, where the flattened symbol produced three");
});

test("CLAUSE 3 — the unit-0 RAILS are shared: pin 8 reached from two placements is ONE net node", () => {
  // THE TWO JUNCTIONS ARE THE POINT. Wire pin 8 at placement A to one junction and pin 8 at
  // placement B to a DIFFERENT one, with nothing joining the junctions. They are one net only if the
  // two placements' pin 8 is ONE node — which it is, because a pin's identity is (part, socket) and
  // not (placement, port). Wiring both to the SAME junction would have joined them either way, so
  // that version of this test could not tell the two models apart: measured, the mutation keying on
  // the placement SURVIVED it.
  let { graph, a, b } = placedDual();
  const ja = ok(addJunction(graph, { x: 30 * SHEET_GRID_MM, y: 18 * SHEET_GRID_MM }));
  graph = ja.graph;
  const jb = ok(addJunction(graph, { x: 30 * SHEET_GRID_MM, y: 42 * SHEET_GRID_MM }));
  graph = jb.graph;
  // Pin 8 is bindable at BOTH placements — it is common to every unit.
  graph = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: a, terminal: "8" } }, { kind: "vertex", vertex: ja.junction }),
  ).graph;
  graph = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: b, terminal: "8" } }, { kind: "vertex", vertex: jb.junction }),
  ).graph;

  const carrying = documentNetlist(graph).nets.filter((n) => n.nodes.some((x) => x.ref === "U1" && x.pin === "8"));
  assert.equal(carrying.length, 1, "one physical package pin cannot be on two nets");
  assert.equal(
    carrying[0]!.nodes.filter((n) => n.ref === "U1" && n.pin === "8").length,
    1,
    "and it appears once, not once per placement",
  );
});

test("CLAUSE 3 — a pin of ANOTHER unit cannot be bound at this placement, and the refusal names what is offered", () => {
  const { graph, b } = placedDual();
  const r = resolveSnap(graph, partIndex(graph), { kind: "terminal", ref: { holder: b, terminal: "1" } });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "snap-terminal-unknown");
  assert.match(r.detail, /"7", "6", "5", "8", "4"/);
});

test("CLAUSE 3 — a placement DRAWS exactly its unit's pins, at distinct points", () => {
  const { graph, a } = placedDual();
  const drawn = drawnPins(graph, partIndex(graph)).filter((p) => p.placement === a);
  assert.deepEqual(drawn.map((p) => p.number).sort(), ["1", "2", "3", "4", "8"]);
  const points = new Set(drawn.map((p) => `${p.tip.x},${p.tip.y}`));
  assert.equal(points.size, drawn.length, "no two pins of one placement land on one point");
});

/* ── clause 1 + 2: binding, not coincidence ───────────────────────────────────────────────────── */

test("CLAUSE 1 (THE CONTROL) — two pins at the SAME sheet coordinate, with no wire, are on DIFFERENT nets", () => {
  // Both units at the SAME origin, so pin 3 (amp A's +) and pin 5 (amp B's +) are at one point to the
  // last bit — asserted below rather than assumed. Any proximity test anywhere on this path merges
  // them, which is precisely the measured defect.
  //
  // THE DOCUMENT IS BUILT BY HAND, and that is now the honest way to reach it: `placeSymbolUnit`
  // REFUSES to draw a pin onto an occupied point (asserted at the bottom of this test), because that
  // point is one no pointer can ever resolve. Clause 1 is a claim about the DOCUMENT — an import, a
  // merge, or a generic graph edit holds one — so the claim is tested on the document, exactly as the
  // clause-5 junction arm is.
  const at = { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM };
  const first = placedDual(at, { x: 60 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM });
  const moved: OpGraph = {
    ...first.graph,
    nodes: {
      ...first.graph.nodes,
      [first.b]: {
        ...first.graph.nodes[first.b]!,
        inputs: { ...first.graph.nodes[first.b]!.inputs, at },
      },
    },
  };
  const parts = partIndex(moved);
  const part = readParts(moved)[0]!;
  const p3 = pinPoint(part.params.pins.find((p) => p.number === "3")!.sym!, placementParams(moved.nodes[first.a]!));
  const p5 = pinPoint(part.params.pins.find((p) => p.number === "5")!.sym!, placementParams(moved.nodes[first.b]!));
  assert.deepEqual(p3, p5, "the two inputs really are at one coordinate — the control is not vacuous");

  const n3 = netOf(moved, "U1", "3");
  const n5 = netOf(moved, "U1", "5");
  assert.notEqual(n3, n5, "coincident, unwired pins are NOT connected");
  assert.equal(parts.size, 1);

  // AND THE GESTURE REFUSES TO MAKE IT. Two pins drawn on one point are not connected, so the picture
  // says something the netlist does not — which is the state clause 2 forbids, arriving through the
  // placement rather than through a wire end. Measured before this guard: `ok ACCEPTED`, and `snapAt`
  // at that point answered `snap-is-ambiguous` for ever after.
  const fresh = circuitOf(lm358());
  const partNode = readParts(fresh)[0]!.node.id;
  const one = ok(placeSymbolUnit(fresh, { part: partNode, unit: 1, at }));
  const again = placeSymbolUnit(one.graph, { part: partNode, unit: 2, at });
  assert.equal(again.kind, "refused", `the gesture accepted a pin on an occupied point: ${JSON.stringify(again)}`);
  if (again.kind !== "refused") return;
  assert.equal(again.code, "place-pin-lands-on-occupied-point");
});

/**
 * A sheet in which EVERY field of `SheetTopology` is populated — pins, vertices, links, labels AND a
 * dangling end. The structural guard below walks it, and walking anything less is walking a fixture.
 */
function fullTopology() {
  let { graph, a, b } = placedDual();
  const j = ok(addJunction(graph, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  graph = j.graph;
  graph = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: a, terminal: "1" } }, { kind: "vertex", vertex: j.junction }),
  ).graph;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: a, terminal: "2" } },
      { kind: "terminal", ref: { holder: b, terminal: "6" } },
    ),
  ).graph;
  graph = ok(nameNet(graph, { kind: "terminal", ref: { holder: a, terminal: "3" } }, "IN")).graph;
  // One DANGLING end: a wire whose second binding names a junction that has been removed, which is
  // the state a hand-edited or partially-merged document can be in.
  const dead = ok(addJunction(graph, { x: 44 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  graph = ok(
    connectPins(
      dead.graph,
      { kind: "terminal", ref: { holder: b, terminal: "5" } },
      { kind: "vertex", vertex: dead.junction },
    ),
  ).graph;
  const nodes = { ...graph.nodes };
  delete nodes[dead.junction];
  return { graph: { ...graph, nodes } as OpGraph, a, b };
}

test("CLAUSE 1 — the topology connectivity reads contains NO NUMBER, so proximity cannot be tested", () => {
  // THIS TEST USED TO WALK `placedDual()` — two placements and NOTHING ELSE, so four of
  // `SheetTopology`'s five fields were EMPTY and only `pins` was ever examined. A number added to a
  // `TopologyLink` (`gapMm`, say — the field a proximity derivation would actually carry one in)
  // SURVIVED it: 50 executed, 0 failed. A green tick that means "not examined" is the thing this
  // whole arc exists to delete, so the fixture is now one where every field is populated, and the
  // test asserts that BEFORE it walks.
  const { graph } = fullTopology();
  const topology = sheetTopology(graph, partIndex(graph));
  for (const [field, list] of Object.entries(topology)) {
    assert.ok(
      Array.isArray(list) && list.length > 0,
      `SheetTopology.${field} is empty, so walking it examines nothing — the guard would be hollow`,
    );
  }

  const numbers: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (typeof v === "number") numbers.push(path);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
  };
  walk(topology, "topology");
  assert.deepEqual(numbers, [], `sheetNets' input carries numbers at: ${numbers.join(", ")}`);
});

test("CLAUSE 2 — a snap onto empty sheet space is REFUSED; there is no unbound endpoint to create", () => {
  const { graph } = placedDual();
  const r = resolveSnap(graph, partIndex(graph), { kind: "empty", at: { x: 0, y: 0 } });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.match(r.detail, /visually coincident but unbound/);
});

test("CLAUSE 2 — a wire node carries NO coordinates: its drawn ends ARE the terminals'", () => {
  let { graph, a } = placedDual();
  const j = ok(addJunction(graph, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  graph = j.graph;
  const w = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: a, terminal: "1" } }, { kind: "vertex", vertex: j.junction }),
  );
  graph = w.graph;
  const wire = graph.nodes[w.wire]!;
  assert.deepEqual(literals(wire), {}, "a wire's params are empty — the ends are edges, not points");

  // Move the symbol; the drawn wire end MOVES WITH THE PIN, because it was never a stored point.
  const parts = partIndex(graph);
  const before = endpointPoint(graph, parts, { node: a, port: "1" })!;
  const moved: OpGraph = {
    ...graph,
    nodes: {
      ...graph.nodes,
      [a]: { ...graph.nodes[a]!, inputs: { ...graph.nodes[a]!.inputs, at: { x: 30 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } } },
    },
  };
  const after = endpointPoint(moved, partIndex(moved), { node: a, port: "1" })!;
  assert.notDeepEqual(before, after);
  // A float sum of ten pitches, so compare within a nanometre — the same REPRESENTATION tolerance
  // `@commandagi/app-draw/schematic` documents, and not a connection tolerance: nothing here decides
  // whether two things are connected.
  assert.ok(Math.abs(after.x - before.x - 10 * SHEET_GRID_MM) < 1e-6, `moved by ${after.x - before.x}`);
  assert.equal(netOf(moved, "U1", "1"), netOf(graph, "U1", "1"), "moving a symbol changes no connectivity");
});

test("CLAUSE 1 — deleting a wire SPLITS the net, with nothing to keep in sync", () => {
  let { graph, a, b } = placedDual();
  const w = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: a, terminal: "1" } },
      { kind: "terminal", ref: { holder: b, terminal: "6" } },
    ),
  );
  graph = w.graph;
  assert.equal(netOf(graph, "U1", "1"), netOf(graph, "U1", "6"), "wired: one net");
  const cut = ok(removeSheetNode(graph, w.wire));
  assert.notEqual(netOf(cut.graph, "U1", "1"), netOf(cut.graph, "U1", "6"), "cut: two nets, no re-derivation step");
});

test("a wire from a terminal to ITSELF is refused — it would be invisible in the netlist", () => {
  const { graph, a } = placedDual();
  const r = connectPins(
    graph,
    { kind: "terminal", ref: { holder: a, terminal: "1" } },
    { kind: "terminal", ref: { holder: a, terminal: "1" } },
  );
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "wire-joins-a-terminal-to-itself");
});

test("a binding that names a placement that is GONE joins nothing, and is reported by name", () => {
  let { graph, a, b } = placedDual();
  const w = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: a, terminal: "1" } },
      { kind: "terminal", ref: { holder: b, terminal: "6" } },
    ),
  );
  // Remove the placement WITHOUT the cascade, so the wire keeps a binding to a node that is gone —
  // the state a hand-edited or partially-merged document can be in.
  const nodes = { ...w.graph.nodes };
  delete nodes[b];
  const orphaned: OpGraph = { ...w.graph, nodes };
  const topology = sheetTopology(orphaned, partIndex(orphaned));
  assert.equal(topology.links.length, 0, "a half-resolved wire is not a link");
  assert.equal(topology.dangling.length, 1);
  assert.match(topology.dangling[0]!.reason, /not a placement or a junction/);
  assert.notEqual(netOf(orphaned, "U1", "1"), null, "the surviving pin still has a net of its own");
});

/* ── clause 5: the grid ───────────────────────────────────────────────────────────────────────── */

test("CLAUSE 5 — every LM358 pin lands on the 1.27 mm pitch", () => {
  const { graph } = placedDual();
  assert.deepEqual(sheetGridReport(graph, partIndex(graph)), []);
  for (const p of drawnPins(graph, partIndex(graph))) {
    assert.ok(isPointOnSheetGrid(p.tip), `pin ${p.number} of ${p.ref} at ${p.tip.x},${p.tip.y}`);
  }
});

test("CLAUSE 5 — an off-grid pin is a NAMED error, and binding to it is refused rather than snapped", () => {
  const bad = lm358();
  bad.pins.find((p) => p.number === "3")!.sym!.at = { x: -4 * SHEET_GRID_MM + 0.1, y: 2 * SHEET_GRID_MM };
  let graph = circuitOf(bad);
  const part = readParts(graph).find((p) => p.params.ref === "U1")!.node.id;
  const placed = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } }));
  graph = placed.graph;

  const report = sheetGridReport(graph, partIndex(graph));
  assert.equal(report.length, 1);
  assert.match(report[0]!.detail, /pin 3 of U1/);
  assert.match(report[0]!.detail, /50 mil/);

  const r = resolveSnap(graph, partIndex(graph), { kind: "terminal", ref: { holder: placed.placement, terminal: "3" } });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "pin-off-grid");
  assert.match(r.detail, /pin 3 of U1/);
  // And nothing was moved: the refusal is not a nudge.
  assert.equal(readParts(graph)[0]!.params.pins.find((p) => p.number === "3")!.sym!.at.x, -4 * SHEET_GRID_MM + 0.1);
});

/* ── clause 4: the terminals, through the ONE resolver ────────────────────────────────────────── */

test("CLAUSE 4 — a symbol whose pin names do not identify its terminals is REFUSED, naming the pins it saw", () => {
  // The sheet's job is to carry the NAMES through; `part-pins.ts` is the one resolver and W13 does
  // not write a second. `Q_NPN_BCE`, `_CBE`, `_BEC` and `_ECB` are four KiCad symbols for one
  // transistor because the numbering follows the PACKAGE — so pin ORDER cannot identify a terminal,
  // and a 2N3904 wired emitter-for-collector converges and reports a gain of 3 instead of 200.
  let graph = circuitOf(transistor("Q1", ["1", "2", "3"]), resistor("R1"), powerSymbol("#PWR01", "GND"));
  const q = readParts(graph).find((p) => p.params.ref === "Q1")!.node.id;
  const r1 = readParts(graph).find((p) => p.params.ref === "R1")!.node.id;
  const pwr = readParts(graph).find((p) => p.params.ref === "#PWR01")!.node.id;
  const G = SHEET_GRID_MM;
  const pq = ok(placeSymbolUnit(graph, { part: q, at: { x: 20 * G, y: 20 * G } }));
  graph = pq.graph;
  const pr = ok(placeSymbolUnit(graph, { part: r1, at: { x: 30 * G, y: 20 * G } }));
  graph = pr.graph;
  const pp = ok(placeSymbolUnit(graph, { part: pwr, at: { x: 20 * G, y: 40 * G } }));
  graph = pp.graph;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: pq.placement, terminal: "2" } },
      { kind: "terminal", ref: { holder: pr.placement, terminal: "1" } },
    ),
  ).graph;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: pq.placement, terminal: "3" } },
      { kind: "terminal", ref: { holder: pp.placement, terminal: "1" } },
    ),
  ).graph;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: pq.placement, terminal: "1" } },
      { kind: "terminal", ref: { holder: pr.placement, terminal: "2" } },
    ),
  ).graph;

  const converted = circuitFromNetlist(documentNetlist(graph));
  const refusal = converted.unsupported.find((u) => u.ref === "Q1");
  assert.ok(refusal, `Q1 must be refused; unsupported was ${JSON.stringify(converted.unsupported)}`);
  assert.match(refusal!.reason, /collector/);
  assert.match(refusal!.reason, /1:1, 2:2, 3:3/, "the refusal quotes the pins it actually saw");
});

test("CLAUSE 4 — the SAME sheet with B/C/E names resolves, so the refusal is about the names and not the sheet", () => {
  let graph = circuitOf(transistor("Q1", ["B", "C", "E"]), resistor("R1"), powerSymbol("#PWR01", "GND"));
  const q = readParts(graph).find((p) => p.params.ref === "Q1")!.node.id;
  const r1 = readParts(graph).find((p) => p.params.ref === "R1")!.node.id;
  const pwr = readParts(graph).find((p) => p.params.ref === "#PWR01")!.node.id;
  const G = SHEET_GRID_MM;
  const pq = ok(placeSymbolUnit(graph, { part: q, at: { x: 20 * G, y: 20 * G } }));
  graph = pq.graph;
  const pr = ok(placeSymbolUnit(graph, { part: r1, at: { x: 30 * G, y: 20 * G } }));
  graph = pr.graph;
  const pp = ok(placeSymbolUnit(graph, { part: pwr, at: { x: 20 * G, y: 40 * G } }));
  graph = pp.graph;
  for (const [qt, ot] of [
    ["1", "1"],
    ["2", "2"],
  ] as const) {
    graph = ok(
      connectPins(
        graph,
        { kind: "terminal", ref: { holder: pq.placement, terminal: qt } },
        { kind: "terminal", ref: { holder: pr.placement, terminal: ot } },
      ),
    ).graph;
  }
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: pq.placement, terminal: "3" } },
      { kind: "terminal", ref: { holder: pp.placement, terminal: "1" } },
    ),
  ).graph;
  const converted = circuitFromNetlist(documentNetlist(graph));
  // A DEVICE WAS BUILT — that is the claim. `unsupported` also carries PROVENANCE caveats (the
  // curated 2N3904 has two fitted parameters and says so), and reading "the list is empty" as "the
  // part resolved" would conflate a refusal with a confidence note. `byRef` is the unambiguous answer.
  assert.ok(converted.byRef.has("Q1"), `Q1 should build a device: ${JSON.stringify(converted.unsupported)}`);
  const notes = converted.unsupported.filter((u) => u.ref === "Q1");
  for (const n of notes) assert.ok(!/cannot be identified|no pin of/.test(n.reason), n.reason);
});

test("CLAUSE 4 — a part number the library does not know is a REFUSAL, not a default transistor", () => {
  let graph = circuitOf(transistor("Q1", ["B", "C", "E"], "MYSTERY-9000"), resistor("R1"), powerSymbol("#PWR01", "GND"));
  const q = readParts(graph).find((p) => p.params.ref === "Q1")!.node.id;
  const r1 = readParts(graph).find((p) => p.params.ref === "R1")!.node.id;
  const pwr = readParts(graph).find((p) => p.params.ref === "#PWR01")!.node.id;
  const G = SHEET_GRID_MM;
  const pq = ok(placeSymbolUnit(graph, { part: q, at: { x: 20 * G, y: 20 * G } }));
  graph = pq.graph;
  const pr = ok(placeSymbolUnit(graph, { part: r1, at: { x: 30 * G, y: 20 * G } }));
  graph = pr.graph;
  const pp = ok(placeSymbolUnit(graph, { part: pwr, at: { x: 20 * G, y: 40 * G } }));
  graph = pp.graph;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: pq.placement, terminal: "1" } },
      { kind: "terminal", ref: { holder: pr.placement, terminal: "1" } },
    ),
  ).graph;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: pq.placement, terminal: "3" } },
      { kind: "terminal", ref: { holder: pp.placement, terminal: "1" } },
    ),
  ).graph;
  const converted = circuitFromNetlist(documentNetlist(graph));
  const refusal = converted.unsupported.find((u) => u.ref === "Q1");
  assert.ok(refusal, "a transistor with no library entry cannot be built — nothing says NPN or PNP");
  assert.match(refusal!.reason, /MYSTERY-9000|library|model/i);
});

/* ── clause 6: intent is authored, never stored as realisation ────────────────────────────────── */

test("CLAUSE 6 — a sheet document's nets are DERIVED and stored nowhere", () => {
  const { graph } = placedDual();
  assert.ok(hasSheet(graph));
  const stored = Object.values(graph.nodes).filter((n) => n.type === "eda.net");
  assert.deepEqual(stored, [], "no net node is written into the document");
  assert.ok(readNets(graph).length > 0, "and yet every consumer sees the nets");
});

test("CLAUSE 6 — a document holding BOTH a sheet and stored net nodes THROWS: two accounts of one fact", () => {
  const { graph, part } = placedDual();
  const withStored: OpGraph = {
    ...graph,
    nodes: {
      ...graph.nodes,
      net_x: { id: "net_x", type: "eda.net", label: "VCC", inputs: { "pins.1": { wire: { node: part, port: "8" } } } },
    },
  };
  assert.throws(() => readNets(withStored), /two accounts of one fact/);
});

test("CLAUSE 6 — a sheet stores no copper: the SAME document holds both, and only the sheet's nodes are clean", () => {
  // THE OLD VERSION OF THIS TEST COULD NOT FAIL. It serialised a `buildCircuit({parts, nets: []})`
  // graph plus symbol/junction/wire/label nodes and asserted that "tracks"/"vias"/"widthMm"/"layer"/
  // "copper" were absent — from a fixture that has no code path capable of emitting any of them. An
  // assertion about the absence of something the fixture could never contain is a green tick that
  // means "not examined".
  //
  // So the control comes first: this document DOES carry copper, on an `eda.conductor` node, and the
  // words really are in its JSON. The claim is then about WHICH nodes carry them — the sheet's four
  // node types state a relation and never a realisation.
  const withCopper = buildCircuit({
    id: "both",
    parts: [lm358()],
    nets: [],
    conductors: [
      {
        kind: "run",
        layer: "F.Cu",
        widthMm: 0.25,
        rule: "any",
        points: [
          { x: 0, y: 0 },
          { x: 5, y: 0 },
        ],
      },
    ],
  });
  // The words below are asserted PRESENT here and ABSENT from the sheet's nodes below, and they are
  // the same list on purpose: an absence claim over a word the document never contains says nothing.
  const REALISED = ["widthMm", "F.Cu", "eda.conductor", '"run"'];
  const wholeDocument = JSON.stringify(withCopper);
  for (const realised of REALISED) {
    assert.ok(
      wholeDocument.includes(realised),
      `the CONTROL is vacuous: this document was supposed to contain ${realised}`,
    );
  }

  const part = readParts(withCopper).find((p) => p.params.ref === "U1")!.node.id;
  let graph = ok(placeSymbolUnit(withCopper, { part, unit: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } })).graph;
  const j = ok(addJunction(graph, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  graph = j.graph;
  const placement = Object.values(graph.nodes).find((n) => n.type.startsWith("sch.symbol."))!.id;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: placement, terminal: "1" } },
      { kind: "vertex", vertex: j.junction },
    ),
  ).graph;
  graph = ok(nameNet(graph, { kind: "terminal", ref: { holder: placement, terminal: "8" } }, "V+")).graph;

  const sheetNodes = Object.values(graph.nodes).filter(
    (n) => n.type.startsWith("sch.") || n.type === "sch.junction",
  );
  assert.ok(sheetNodes.length >= 4, "the sheet must actually have nodes for this to say anything");
  const sheetJson = JSON.stringify(sheetNodes);
  for (const realised of REALISED) {
    assert.ok(
      !sheetJson.includes(realised),
      `a sheet node carries ${realised} — that is the PCB's half, and neither is stored as the other`,
    );
  }
});

test("CLAUSE 6 — an authored sheet BESIDE copper REFUSES rather than reporting every track on no net", () => {
  // The net→copper relation lives on an `eda.net` node's `copper` fan-in, and an authored sheet
  // stores no net nodes. `conductorNets` used to answer with an EMPTY MAP, silently: the KiCad
  // exporter then wrote every track on no net, and `conductorSpecs` — whose own docblock says "a
  // rebuild that forgot it would delete a board's routing while reporting that it updated the
  // netlist" — handed `buildCircuit` a board with its routing detached.
  const withCopper = buildCircuit({
    id: "both",
    parts: [lm358()],
    nets: [],
    conductors: [
      { kind: "run", layer: "F.Cu", widthMm: 0.25, rule: "any", points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] },
    ],
  });
  // The control: with no sheet, the same call answers normally (and says nothing about this track,
  // because no net names it).
  assert.deepEqual([...conductorNets(withCopper)], []);
  const part = readParts(withCopper).find((p) => p.params.ref === "U1")!.node.id;
  const placed = ok(placeSymbolUnit(withCopper, { part, unit: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } }));
  assert.throws(() => conductorNets(placed.graph), /nowhere for that relation|nowhere to live/);
});

/* ── naming ───────────────────────────────────────────────────────────────────────────────────── */

test("a label NAMES a net, and two labels with one text are ONE net — a declaration, not a measurement", () => {
  let { graph, a, b } = placedDual();
  graph = ok(nameNet(graph, { kind: "terminal", ref: { holder: a, terminal: "1" } }, "OUT")).graph;
  assert.equal(netOf(graph, "U1", "1"), "OUT");
  graph = ok(nameNet(graph, { kind: "terminal", ref: { holder: b, terminal: "6" } }, "OUT")).graph;
  assert.equal(netOf(graph, "U1", "6"), "OUT");
  const outs = documentNetlist(graph).nets.filter((n) => n.name === "OUT");
  assert.equal(outs.length, 1, "same name, one net");
  assert.equal(outs[0]!.nodes.length, 2);
});

test("a power symbol FORCES the net name, and a label on the same net does not rename it", () => {
  let graph = circuitOf(lm358(), powerSymbol("#PWR01", "VCC"));
  const u1 = readParts(graph).find((p) => p.params.ref === "U1")!.node.id;
  const pwr = readParts(graph).find((p) => p.params.ref === "#PWR01")!.node.id;
  const G = SHEET_GRID_MM;
  const pu = ok(placeSymbolUnit(graph, { part: u1, unit: 1, at: { x: 20 * G, y: 20 * G } }));
  graph = pu.graph;
  const pp = ok(placeSymbolUnit(graph, { part: pwr, at: { x: 20 * G, y: 40 * G } }));
  graph = pp.graph;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: pu.placement, terminal: "8" } },
      { kind: "terminal", ref: { holder: pp.placement, terminal: "1" } },
    ),
  ).graph;
  graph = ok(nameNet(graph, { kind: "terminal", ref: { holder: pu.placement, terminal: "8" } }, "RAIL")).graph;
  assert.equal(netOf(graph, "U1", "8"), "VCC", "the rail keeps its name; a stray label does not rename it");
});

test("an unnamed net is named after its lexicographically first pin, deterministically", () => {
  const { graph, a } = placedDual();
  let g = graph;
  const j = ok(addJunction(g, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  g = j.graph;
  g = ok(connectPins(g, { kind: "terminal", ref: { holder: a, terminal: "1" } }, { kind: "vertex", vertex: j.junction })).graph;
  assert.equal(netOf(g, "U1", "1"), "Net-(U1-Pad1)");
  assert.equal(netOf(g, "U1", "1"), netOf(sheetRebuild(g), "U1", "1"), "stable across a re-read");
});

/** Re-read the document through the same path, to catch order dependence. */
function sheetRebuild(graph: OpGraph): OpGraph {
  return JSON.parse(JSON.stringify(graph)) as OpGraph;
}

/* ── placement refusals ───────────────────────────────────────────────────────────────────────── */

test("a part with no schematic symbol cannot be placed on a sheet, and the refusal says why", () => {
  const graph = circuitOf({ ref: "J1", pins: [{ id: "1", number: "1" }] });
  const part = readParts(graph)[0]!.node.id;
  const r = placeSymbolUnit(graph, { part, at: { x: 0, y: 0 } });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "place-unit-has-no-pins");
  assert.match(r.detail, /declares no schematic symbol/);
});

test("a unit the part does not have is refused, naming the units it does", () => {
  const graph = circuitOf(lm358());
  const part = readParts(graph)[0]!.node.id;
  const r = placeSymbolUnit(graph, { part, unit: 3, at: { x: 0, y: 0 } });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  // NOT "has no pins": unit 3 of an LM358 would come out holding the two unit-0 rails and nothing
  // else, which is a placement that looks legal and is a symbol nobody drew. The DECLARED unit count
  // is what makes it refusable at all — a fact only the library has.
  assert.equal(r.code, "place-unit-out-of-range");
  assert.match(r.detail, /declares 2 unit/);
});

test("re-binding one end of a wire moves the connection and leaves the other end alone", () => {
  let { graph, a, b } = placedDual();
  const w = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: a, terminal: "1" } },
      { kind: "terminal", ref: { holder: b, terminal: "6" } },
    ),
  );
  graph = w.graph;
  const moved = bindWireEnd(graph, { wire: w.wire, end: 1, snap: { kind: "terminal", ref: { holder: b, terminal: "5" } } });
  assert.equal(moved.kind, "bound");
  if (moved.kind !== "bound") return;
  assert.equal(netOf(moved.graph, "U1", "1"), netOf(moved.graph, "U1", "5"));
  assert.notEqual(netOf(moved.graph, "U1", "1"), netOf(moved.graph, "U1", "6"));
});

/* ── the picture is a projection ──────────────────────────────────────────────────────────────── */

test("the scene draws one path per wire, between the two pins the wire is BOUND to", () => {
  let { graph, a, b } = placedDual();
  const w = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: a, terminal: "1" } },
      { kind: "terminal", ref: { holder: b, terminal: "6" } },
    ),
  );
  graph = w.graph;
  const scene = sheetScene(graph, partIndex(graph));
  const wires = scene.nodes.find((n) => n.id === "wires");
  assert.ok(wires && wires.kind === "group");
  assert.equal((wires as { children: unknown[] }).children.length, 1);
  assert.equal(scene.unit, "mm");
});

test("a DANGLING wire is drawn as nothing rather than as a line to a guessed point", () => {
  let { graph, a, b } = placedDual();
  const w = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: a, terminal: "1" } },
      { kind: "terminal", ref: { holder: b, terminal: "6" } },
    ),
  );
  const nodes = { ...w.graph.nodes };
  delete nodes[b];
  const scene = sheetScene({ ...w.graph, nodes }, partIndex({ ...w.graph, nodes }));
  assert.equal(scene.nodes.find((n) => n.id === "wires"), undefined);
});

/* ── the sheet does not disturb an imported document ──────────────────────────────────────────── */

test("a document with no sheet reads its stored net nodes exactly as before", () => {
  const graph = buildCircuit({
    id: "imported",
    parts: [resistor("R1"), resistor("R2")],
    nets: [{ name: "N1", contacts: [{ ref: "R1", pin: "1" }, { ref: "R2", pin: "1" }] }],
  });
  assert.equal(hasSheet(graph), false);
  const nets = readNets(graph);
  assert.equal(nets.length, 1);
  assert.equal(nets[0]!.name, "N1");
  assert.equal(documentNetlist(graph).nets[0]!.nodes.length, 2);
});

test("sheetNets is a pure function of the topology — the same topology twice gives the same nets", () => {
  const { graph } = placedDual();
  const t = sheetTopology(graph, partIndex(graph));
  assert.deepEqual(sheetNets(t), sheetNets(t));
});

test("CLAUSE 3 (THE SHORT, MADE VISIBLE) — no two terminals are drawn at one point, so every hit is unambiguous", () => {
  // FLATTENING is what breaks this and it breaks it exactly here. Every unit of a symbol is drawn at
  // identical local coordinates, so a placement carrying every unit's pins draws 1OUT and 2OUT on
  // one point — the superimposed picture the 2026-09-02 finding describes, which reads as a z-order
  // glitch and is a netlist bug. A hit test that returned the first of them would be a coincidence
  // deciding electricity, through the one door that legitimately has coordinates in it.
  const { graph, a, b } = placedDual();
  const parts = partIndex(graph);
  for (const pin of drawnPins(graph, parts)) {
    const hits = terminalsAt(graph, parts, pin.tip);
    assert.equal(
      hits.length,
      1,
      `pin ${pin.number} of ${pin.ref} shares its drawn point with ${hits
        .filter((h) => h.number !== pin.number)
        .map((h) => h.number)
        .join(", ")} — that sheet is unclickable, and under a coincidence netlist it is SHORTED`,
    );
  }
  // And the two placements really are drawn apart, so the check above is not vacuous.
  assert.notDeepEqual(
    terminalsAt(graph, parts, drawnPins(graph, parts).find((p) => p.placement === a)!.tip)[0]!.placement,
    b,
  );
});

test("the electrical TYPE reaches the netlist — without it every real opamp output is unidentifiable", () => {
  // Most KiCad amplifier symbols leave the output pin named `~`, the symbol editor's "no name", so
  // `part-pins.ts` reads the TYPE instead. A netlist that drops it makes that path unreachable, and
  // the failure looks like a missing pin name rather than a missing field.
  let { graph, a } = placedDual();
  const j = ok(addJunction(graph, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  graph = j.graph;
  graph = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: a, terminal: "1" } }, { kind: "vertex", vertex: j.junction }),
  ).graph;
  const node = documentNetlist(graph)
    .nets.flatMap((n) => n.nodes)
    .find((n) => n.ref === "U1" && n.pin === "1")!;
  assert.equal(node.pinType, "output");
  assert.equal(node.pinName, "~");
});

test("a refused wire names WHICH end failed — \"the snap was refused\" is unactionable on a two-ended gesture", () => {
  const { graph, a, b } = placedDual();
  const first = connectPins(
    graph,
    { kind: "terminal", ref: { holder: b, terminal: "1" } },
    { kind: "terminal", ref: { holder: a, terminal: "2" } },
  );
  assert.equal(first.kind, "refused");
  if (first.kind !== "refused") return;
  assert.match(first.detail, /the wire's first end/);
  const second = connectPins(
    graph,
    { kind: "terminal", ref: { holder: a, terminal: "2" } },
    { kind: "terminal", ref: { holder: b, terminal: "1" } },
  );
  assert.equal(second.kind, "refused");
  if (second.kind !== "refused") return;
  assert.match(second.detail, /the wire's second end/);
});

/* ── the guards the first pass shipped without ────────────────────────────────────────────────── */

test("CLAUSE 3 (THE HIT TEST) — a FLATTENED symbol returns MORE THAN ONE terminal, and snapAt REFUSES", () => {
  // `terminalsAt` exists because flattening cannot short THIS model (a pin's identity is (part node,
  // pin socket), so nothing merges) — it is wrong in the PICTURE instead, and this is where that
  // becomes checkable. Its own header says returning more than one "is a real answer that the caller
  // must refuse rather than resolve", and until `snapAt` existed there was no caller: the guard was
  // `hits.length === 1` on a CORRECT sheet, which a function that can only ever return one satisfies
  // trivially. Measured: mutating the filter to `.slice(0, 1)` SURVIVED — 50 executed, 0 failed.
  const graph0 = circuitOf(lm358Flattened());
  const part = readParts(graph0).find((p) => p.params.ref === "U1")!.node.id;
  const placed = ok(placeSymbolUnit(graph0, { part, unit: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } }));
  const graph = placed.graph;
  const parts = partIndex(graph);

  const drawn = drawnPins(graph, parts);
  assert.equal(drawn.length, 8, "the flattened library draws every unit's pins at one placement");
  const out1 = drawn.find((p) => p.number === "1")!;
  const out2 = drawn.find((p) => p.number === "7")!;
  assert.deepEqual(out1.tip, out2.tip, "1OUT and 2OUT are superimposed — the control is not vacuous");

  const hits = terminalsAt(graph, parts, out1.tip);
  assert.equal(hits.length, 2, `two terminals share that point; terminalsAt returned ${hits.length}`);
  assert.deepEqual(hits.map((h) => h.number).sort(), ["1", "7"]);

  const snap = snapAt(graph, parts, out1.tip);
  assert.equal(snap.kind, "refused");
  if (snap.kind !== "refused") return;
  assert.equal(snap.code, "snap-is-ambiguous");
  assert.match(snap.detail, /pin 1/);
  assert.match(snap.detail, /pin 7/);

  // AND THE CORRECT SHEET STILL BINDS: the refusal is about ambiguity, not about hit-testing.
  const good = placedDual();
  const goodParts = partIndex(good.graph);
  const pin = drawnPins(good.graph, goodParts).find((p) => p.placement === good.a && p.number === "1")!;
  const ok1 = snapAt(good.graph, goodParts, pin.tip);
  assert.equal(ok1.kind, "terminal");
});

test("the HIT TEST names the SOCKET, so its own output is bindable when a socket id is not a pin number", () => {
  // `TerminalRef.terminal` is a socket id — `sheetCatalog.terminalsOf` answers with
  // `unitPins(...).map(p => p.id)` — and `kicad-import.ts` mints ids with `uniqueSlugId(number, …)`
  // precisely because one pin number can appear on two units of a multi-unit symbol. A `DrawnPin`
  // that carried only `number` therefore could not be fed back to `resolveSnap` at all: measured, it
  // was refused with `snap-terminal-unknown` ('"sym_U1_1" does not offer a terminal "1"').
  let graph = circuitOf(lm358Sockets());
  const part = readParts(graph).find((p) => p.params.ref === "U1")!.node.id;
  const placed = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } }));
  graph = placed.graph;
  const parts = partIndex(graph);
  const drawn = drawnPins(graph, parts).find((p) => p.number === "1")!;
  assert.notEqual(drawn.terminal, drawn.number, "the fixture's socket ids differ from its numbers");
  assert.equal(drawn.terminal, "s_1");

  const snap = snapAt(graph, parts, drawn.tip);
  assert.equal(snap.kind, "terminal", `snapAt refused its own hit: ${JSON.stringify(snap)}`);
  const bound = resolveSnap(graph, parts, snap as never);
  assert.equal(bound.kind, "bound", `resolveSnap refused the hit test's answer: ${JSON.stringify(bound)}`);
  if (bound.kind !== "bound") return;
  assert.deepEqual(bound.binding, { node: placed.placement, port: "s_1" });
});

test("CLAUSE 1 (THE READ PATH) — a wire bound to a pin the placement does not offer joins NOTHING, by name", () => {
  // The GESTURE path refuses this (`snap-terminal-unknown`), but every consumer — readNets,
  // documentNetlist, the exporter, the ratsnest — reads through `sheetTopology`, and that is the path
  // a hand-edited, merged, re-imported or unit-changed document takes. Measured: replacing
  // `ports.get(b.port)` with `ports.get(b.port) ?? [...ports.values()][0]` — a silent rebind to the
  // placement's FIRST pin — SURVIVED the whole suite, 50 executed, 0 failed.
  let { graph, a, b } = placedDual();
  const j = ok(addJunction(graph, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  graph = j.graph;
  const w = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: a, terminal: "1" } }, { kind: "vertex", vertex: j.junction }),
  );
  // Re-point the wire's first end at pin "7" — amp B's output, which placement `a` (unit 1) does NOT
  // offer. This is a legal graph edit and an illegal circuit.
  const wire = w.graph.nodes[w.wire]!;
  const edited: OpGraph = {
    ...w.graph,
    nodes: {
      ...w.graph.nodes,
      [w.wire]: { ...wire, inputs: { ...wire.inputs, ...endsOf([{ node: a, port: "7" }, { node: j.junction, port: "v" }]) } },
    },
  };
  const topology = sheetTopology(edited, partIndex(edited));
  assert.equal(topology.links.length, 0, "a wire to a pin the placement does not offer is not a link");
  assert.equal(topology.dangling.length, 1);
  assert.match(topology.dangling[0]!.reason, /does not offer pin "7"/);
  // And nothing was resolved to a neighbour: amp A's output is on its own net, not on the junction's.
  assert.notEqual(netOf(edited, "U1", "1"), netOf(edited, "U1", "7"));
  assert.equal(b.length > 0, true);
});

test("CLAUSE 2 (THE FAN-IN) — a wire with THREE bindings joins NOTHING and says so, per end", () => {
  // `ends` is a channel set of exactly two, but a document written by hand (or by another tool) can
  // still carry a third channel. `sheetTopology` read only ends[0] and ends[1], so the
  // third was SILENTLY DROPPED — a real dependency edge the author drew, ignored by the netlist, with
  // no link, no dangling entry and no refusal. Measured: links.length === 1, dangling === [].
  let { graph, a, b } = placedDual();
  const j = ok(addJunction(graph, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  graph = j.graph;
  const w = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: a, terminal: "1" } }, { kind: "vertex", vertex: j.junction }),
  );
  const wire = w.graph.nodes[w.wire]!;
  const three: OpGraph = {
    ...w.graph,
    nodes: {
      ...w.graph.nodes,
      [w.wire]: {
        ...wire,
        inputs: {
          ...wire.inputs,
          ...endsOf([
            { node: a, port: "1" },
            { node: j.junction, port: "v" },
            { node: b, port: "6" },
          ]),
        },
      },
    },
  };
  const topology = sheetTopology(three, partIndex(three));
  assert.equal(topology.links.length, 0, "a malformed wire connects nothing — not two of its three ends");
  assert.equal(topology.dangling.length, 3, "every end is reported, so the report names what to fix");
  for (const d of topology.dangling) assert.match(d.reason, /has 3 bound end\(s\), not 2/);
  assert.notEqual(netOf(three, "U1", "1"), netOf(three, "U1", "6"));
  assert.equal(three.nodes[w.wire]!.type, SCH_WIRE_TYPE);
});

test("CLAUSE 3 (THE DEDUP) — sheetTopology itself carries a unit-0 rail ONCE, not once per placement", () => {
  // The rails test one screen up asserts "it appears once, not once per placement" through
  // `documentNetlist` → `sheetIntentNets`, which used to dedup `(part, socket)` a SECOND time with its
  // own `seen` set. So that assertion measured circuit.ts and not this module: deleting the dedup HERE
  // SURVIVED — 50 executed, 0 failed — while `SheetTopology.pins` and `SheetNet.pins`, which the
  // exporter and any direct consumer read, would have carried the rail twice. The second copy is gone
  // and this asserts the surviving one directly.
  const { graph } = placedDual();
  const topology = sheetTopology(graph, partIndex(graph));
  const rails = topology.pins.filter((p) => p.number === "8");
  assert.equal(rails.length, 1, "pin 8 is ONE physical package pin, seen from two placements");
  assert.equal(sheetNets(topology).flatMap((n) => n.pins).filter((p) => p.number === "8").length, 1);
  // And the two placements really do both offer it, so the dedup is doing work rather than the
  // fixture being one-sided.
  assert.equal(drawnPins(graph, partIndex(graph)).filter((p) => p.number === "8").length, 2);
});

test("CLAUSE 5 (THE JUNCTION ARM) — an off-grid VERTEX is refused too, and the refusal names it", () => {
  // `addJunction` snaps, so no gesture can produce this — which is exactly why the refusal was dead
  // code until now: mutating it to `if (false && detail)` SURVIVED, 50 executed, 0 failed. A
  // hand-edited or imported document can hold one, and clause 5 is about the DOCUMENT, not the
  // gesture.
  let { graph } = placedDual();
  const j = ok(addJunction(graph, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  const off = { x: 40 * SHEET_GRID_MM + 0.1, y: 20 * SHEET_GRID_MM };
  const moved: OpGraph = {
    ...j.graph,
    nodes: { ...j.graph.nodes, [j.junction]: { ...j.graph.nodes[j.junction]!, inputs: { ...j.graph.nodes[j.junction]!.inputs, at: off } } },
  };
  const report = sheetGridReport(moved, partIndex(moved));
  assert.equal(report.length, 1);
  assert.match(report[0]!.detail, new RegExp(`junction "${j.junction}"`));

  const r = resolveSnap(moved, partIndex(moved), { kind: "vertex", vertex: j.junction });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "vertex-off-grid");
  assert.match(r.detail, /50 mil/);
  // Nothing was nudged.
  assert.deepEqual((literals(moved.nodes[j.junction]) as { at: { x: number } }).at.x, off.x);
});

test("a placement on an IMPORTED document is refused at the gesture, not at the next read", () => {
  // `readNets` throws on a document holding both a sheet and stored `eda.net` nodes — and every
  // consumer goes through `readNets`. Accepting the gesture therefore made the file unreadable by
  // documentNetlist, wiredNets, conductorNets, the ratsnest, the KiCad exporter and the SPICE deck at
  // once, with the refusal firing on the victim rather than on the cause.
  const imported = buildCircuit({
    id: "imported",
    parts: [lm358()],
    nets: [{ name: "VCC", contacts: [{ ref: "U1", pin: "8" }] }],
  });
  const part = readParts(imported).find((p) => p.params.ref === "U1")!.node.id;
  const r = placeSymbolUnit(imported, { part, unit: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "place-on-imported-nets");
  assert.match(r.detail, /VCC/);
  // The document is still readable, which is the property the refusal protects.
  assert.equal(readNets(imported).length, 1);
});

test("a non-orthogonal ROTATION is refused at the gesture — otherwise the library is blamed for it", () => {
  // Measured: `rot: 30` returned kind:"ok" and `sheetGridReport` then reported EVERY pin of that
  // placement off-grid, so `resolveSnap` refused each one with `pin-off-grid` and a message saying
  // "a symbol drawn off it cannot be wired on the grid by anyone else's editor". The library was
  // correct. `at` was snapped; `rot`, which moves the pins just as much, was taken verbatim.
  const graph = circuitOf(lm358());
  const part = readParts(graph)[0]!.node.id;
  const r = placeSymbolUnit(graph, { part, unit: 1, at: { x: 0, y: 0 }, rot: 30 });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "place-rotation-not-orthogonal");
  assert.match(r.detail, /0, 90, 180 or 270/);
  // The control: the four legal rotations are accepted, and every pin still lands on the pitch.
  for (const rot of [0, 90, 180, 270]) {
    const good = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }, rot }));
    assert.deepEqual(sheetGridReport(good.graph, partIndex(good.graph)), [], `rot ${rot} took a pin off the grid`);
  }
});

test("an unrecognised MIRROR is refused rather than stored and then ignored by the transform", () => {
  const graph = circuitOf(lm358());
  const part = readParts(graph)[0]!.node.id;
  const r = placeSymbolUnit(graph, { part, unit: 1, at: { x: 0, y: 0 }, mirror: "z" });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "place-mirror-unknown");
  for (const mirror of ["", "x", "y"]) {
    assert.equal(
      placeSymbolUnit(graph, { part, unit: 1, at: { x: 0, y: 0 }, mirror }).kind,
      "ok",
      `mirror "${mirror}" must be accepted`,
    );
  }
});

test("the SAME unit cannot be placed twice — two copies of one amplifier, wireable to each other", () => {
  // A wire between two placements of unit 1 binds two different sockets of ONE unit and looks like an
  // ordinary connection. The unit-0 rails ARE on every placement and that is a different thing, which
  // is why this keys on the DECLARED unit rather than on the ports.
  let graph = circuitOf(lm358());
  const part = readParts(graph)[0]!.node.id;
  const first = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } }));
  const again = placeSymbolUnit(first.graph, { part, unit: 1, at: { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } });
  assert.equal(again.kind, "refused");
  if (again.kind !== "refused") return;
  assert.equal(again.code, "place-unit-already-placed");
  assert.match(again.detail, new RegExp(first.placement));
  // The OTHER unit is still placeable — the refusal is about the unit, not about the part.
  assert.equal(
    placeSymbolUnit(first.graph, { part, unit: 2, at: { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } }).kind,
    "ok",
  );
});

/**
 * Write a junction into the graph AT A GIVEN POINT, the way an import, a merge, or the registered
 * `sch.junction` op does — none of which goes through {@link addJunction} and none of which snaps.
 *
 * Every junction state the gestures now REFUSE is still reachable this way, so the read path has to
 * hold on its own. Building it here rather than through the gesture is what makes that testable at
 * all: a test that can only produce the state through the gesture that refuses it cannot test the
 * reader, and a reader nothing tests is the second line of defence that turns out to be missing.
 */
function withJunctionAt(graph: OpGraph, id: string, at: { x: number; y: number }): OpGraph {
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [id]: { id, type: "sch.junction", label: "Junction", inputs: { at } },
    },
  };
}

test("CLAUSE 2 (THE JUNCTION ARM) — a junction on a pin is REFUSED at the gesture, and AMBIGUOUS at the read", () => {
  // MEASURED, twice, at two different depths.
  //
  // At the READ: `snapAt` tested the PINS for multiplicity and then fell through to a loop over the
  // junctions that returned the first one inside the radius, so a junction drawn on a pin tip
  // resolved silently to `{kind:"terminal", …}`. A junction is a STANDALONE vertex with no binding to
  // the pin under it, so binding to the pin and binding to the vertex put the wire on two DIFFERENT
  // nets, and the pointer was the only thing deciding which.
  //
  // At the GESTURE: `addJunction on pin tip => ok j_2`, and `snapAt` at that point then answered
  // `snap-is-ambiguous` FOR EVER. The refusal fired on the victim — the next person to wire that pin
  // — rather than on the cause, and `SchematicHost` declares no gesture that could take the junction
  // back. Placing a junction where a wire meets a pin is an ordinary schematic gesture, and it
  // bricked the pin.
  const { graph, a } = placedDual();
  const parts = partIndex(graph);
  const pin = drawnPins(graph, parts).find((p) => p.placement === a && p.number === "1")!;

  const gesture = addJunction(graph, pin.tip);
  assert.equal(gesture.kind, "refused", `the gesture accepted a junction on a pin: ${JSON.stringify(gesture)}`);
  if (gesture.kind !== "refused") return;
  assert.equal(gesture.code, "junction-on-a-pin");
  assert.match(gesture.detail, new RegExp(`"${a}"`), "the refusal must name the placement it collides with");

  // THE READ PATH, on the document an import or a merge holds — which no gesture can now produce.
  const imported = withJunctionAt(graph, "j_imported", pin.tip);
  const snap = snapAt(imported, partIndex(imported), pin.tip);
  assert.equal(snap.kind, "refused", `snapAt resolved an ambiguous point: ${JSON.stringify(snap)}`);
  if (snap.kind !== "refused") return;
  assert.equal(snap.code, "snap-is-ambiguous");
  // The refusal names BOTH candidates and which kind each is — "2 terminals" with no list is not
  // actionable, and the two arms are fixed by different edits.
  assert.match(snap.detail, /U1 pin 1/);
  assert.match(snap.detail, /junction "j_imported"/);

  // …AND THE WHOLE INTERVAL, NOT JUST THE EXACT POINT. The junction candidate filter is a HIT RADIUS
  // test, and a test that only ever places the junction exactly on the tip leaves every distance
  // between 0 and the radius unexamined. Measured: shrinking that radius by 1000x SURVIVED the whole
  // suite — "a junction anywhere inside the pin's own hit radius is silently pin-wins again", which
  // is the exact defect the guard says it closed. Half a hit radius is inside it and is not zero.
  const HIT = 0.6;
  const near = withJunctionAt(graph, "j_near", { x: pin.tip.x + HIT / 2, y: pin.tip.y });
  const nearSnap = snapAt(near, partIndex(near), pin.tip, HIT);
  assert.equal(nearSnap.kind, "refused", `a junction INSIDE the hit radius did not make the point ambiguous`);
  if (nearSnap.kind !== "refused") return;
  assert.equal(nearSnap.code, "snap-is-ambiguous");
  assert.match(nearSnap.detail, /junction "j_near"/);

  // TWO JUNCTIONS AND NO PIN — the arm with no pin in it at all, which is what makes the ambiguity a
  // property of the POINT rather than of pins. Measured surviving mutation: `candidates > 1 &&
  // hits.length > 0`, i.e. the refusal fires only when a PIN is among the candidates, so two
  // junctions at one point resolve silently to whichever node id sorts first. Nothing in this package
  // noticed. This is that mutation's test.
  const empty = { x: 60 * SHEET_GRID_MM, y: 60 * SHEET_GRID_MM };
  const twin = withJunctionAt(withJunctionAt(graph, "j_one", empty), "j_two", empty);
  const twinSnap = snapAt(twin, partIndex(twin), empty);
  assert.equal(twinSnap.kind, "refused", `two junctions at one point resolved to one of them`);
  if (twinSnap.kind !== "refused") return;
  assert.equal(twinSnap.code, "snap-is-ambiguous");
  assert.match(twinSnap.detail, /junction "j_one"/);
  assert.match(twinSnap.detail, /junction "j_two"/);

  // THE CONTROL, so none of this is passing because `snapAt` refuses everything: the SAME point on
  // the SAME sheet, with the junction one pitch away, resolves to the pin.
  const clear = ok(addJunction(graph, { x: pin.tip.x + SHEET_GRID_MM, y: pin.tip.y }));
  const okSnap = snapAt(clear.graph, partIndex(clear.graph), pin.tip);
  assert.equal(okSnap.kind, "terminal", JSON.stringify(okSnap));
  // …and the junction's own point still resolves to the junction, so the vertex arm is alive.
  const atVertex = snapAt(clear.graph, partIndex(clear.graph), { x: pin.tip.x + SHEET_GRID_MM, y: pin.tip.y });
  assert.deepEqual(atVertex, { kind: "vertex", vertex: clear.junction });
});

test("a SECOND junction at a point that already has one is REFUSED — one dot, one vertex", () => {
  // MEASURED before this guard existed: `addJunction` returned ok, the document held `j_2` and `j_3`
  // at one coordinate, and `snapAt` answered `j_2` — whichever node id sorted first. Two vertices of
  // the binding graph drawn as a single dot, so two wires "to the dot" are two nets that look like
  // one connection.
  const { graph } = placedDual();
  const at = { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM };
  const first = ok(addJunction(graph, at));
  const again = addJunction(first.graph, at);
  assert.equal(again.kind, "refused");
  if (again.kind !== "refused") return;
  assert.equal(again.code, "junction-already-here");
  assert.match(again.detail, new RegExp(first.junction));

  // AND IT IS THE SNAPPED POINT THAT COLLIDES, not the raw one: a click a fifth of a pitch away lands
  // on the same grid point, so accepting it would reintroduce the defect through rounding.
  const nudged = addJunction(first.graph, { x: at.x + SHEET_GRID_MM / 5, y: at.y });
  assert.equal(nudged.kind, "refused", "a click that SNAPS onto an occupied point must refuse too");

  // The control: one pitch away is a different vertex and is accepted.
  assert.equal(addJunction(first.graph, { x: at.x + SHEET_GRID_MM, y: at.y }).kind, "ok");
});

test("the duplicate-junction guard holds at a coordinate a REAL DOCUMENT carries, not only at one this code computed", () => {
  // THE GUARD THIS REPLACES WAS DEFEATABLE, AND THE TEST THAT PASSED ON IT IS WHY NOBODY SAW IT.
  //
  // It compared `p.x !== snapped.x || p.y !== snapped.y` — exact floats — against
  // `snapPointToSheetGrid`'s output, while every other grid decision in this arc uses
  // `GRID_EPSILON_MM`. Its test anchored on `40 * SHEET_GRID_MM`, which round-trips through
  // `Math.round(v / G) * G` BIT-EXACTLY by construction, so the comparison could not fail there: a
  // test written from the implementation's own lattice arithmetic, which is the shape _COMMON.md
  // names ("a test written from current output locks the bug in — anchor on something that is NOT
  // this code").
  //
  // 41.91 and 62.23 are ANCHORED OUTSIDE THIS CODE: they are 33 and 49 pitches, the two-decimal
  // millimetre values a `.kicad_sch` prints verbatim, and their doubles differ from `Math.round(v/G)*G`
  // in the last bit. 83 of the ~945 on-grid coordinates inside an A0 sheet behave this way.
  // MEASURED on the old guard: a document holding one junction at (41.91, 62.23) accepted a second,
  // and the file then held BOTH — one drawn dot, two vertices — with `snapAt` refusing that point for
  // ever while each vertex stayed separately bindable.
  const at = { x: 41.91, y: 62.23 };
  // The anchor is the PITCH, not this code: 41.91 = 33 x 1.27 and 62.23 = 49 x 1.27, exactly, in
  // decimal. And the whole hazard is that the DOUBLES do not agree — which is asserted here rather
  // than assumed, because a version of this test in which they did agree would prove nothing.
  assert.ok(isPointOnSheetGrid(at), "41.91 / 62.23 really are grid points");
  assert.notEqual(at.x, 33 * SHEET_GRID_MM, "the two spellings of 33 pitches differ in the last bit");
  assert.notEqual(at.y, 49 * SHEET_GRID_MM, "the two spellings of 49 pitches differ in the last bit");
  assert.ok(Math.abs(at.x - 33 * SHEET_GRID_MM) < 1e-9, "…by a last bit, not by a real distance");
  const { graph } = placedDual();
  const imported = withJunctionAt(graph, "j_imported", at);
  const again = addJunction(imported, at);
  assert.equal(again.kind, "refused", `a second junction was accepted at ${JSON.stringify(at)}`);
  if (again.kind !== "refused") return;
  assert.equal(again.code, "junction-already-here");
  assert.match(again.detail, /j_imported/);
  // The document still holds exactly one junction there, and the point is still snappable.
  assert.deepEqual(snapAt(imported, partIndex(imported), at), { kind: "vertex", vertex: "j_imported" });
});

test("a junction lands on the PITCH whatever the click was — the stored point is the snapped one", () => {
  // MEASURED SURVIVING MUTATION: storing `{ x: at.x, y: at.y }` — the raw click — instead of the
  // snapped point passed the entire W13 suite. Clause 5's junction arm rests on "`addJunction` snaps,
  // so no gesture can produce an off-grid vertex", and that premise was load-bearing and untested:
  // under the mutation every ordinary click places an off-pitch vertex, `sheetGridReport` flags it,
  // `resolveSnap` refuses it as `vertex-off-grid`, and the author has made an unusable document with
  // one click. Clause 5 was met by inspection rather than by evidence.
  const { graph } = placedDual();
  const target = { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM };
  // A click a third of a pitch off, in both axes — an ordinary pointer, nowhere near the grid.
  const click = { x: target.x + SHEET_GRID_MM / 3, y: target.y - SHEET_GRID_MM / 3 };
  assert.ok(!isPointOnSheetGrid(click), "the control: the CLICK is genuinely off the pitch");
  const j = ok(addJunction(graph, click));
  const stored = (literals(j.graph.nodes[j.junction]) as { at: { x: number; y: number } }).at;
  assert.ok(isPointOnSheetGrid(stored), `the stored point is off the pitch: ${JSON.stringify(stored)}`);
  assert.deepEqual(stored, target);
  // …and the document is usable: nothing to report, and the vertex binds.
  assert.deepEqual(sheetGridReport(j.graph, partIndex(j.graph)), []);
  assert.equal(resolveSnap(j.graph, partIndex(j.graph), { kind: "vertex", vertex: j.junction }).kind, "bound");
});

test("a wire bound to a junction on a port it does not have joins NOTHING, by name", () => {
  // MEASURED SURVIVING MUTATION: replacing this arm with an unconditional `{ key: vertexKey(b.node) }`
  // — a wire bound to a junction on ANY port silently becomes a real connection — passed the whole
  // suite. It is the same defect preserved findings 5 and 15 named in the PIN arm ("a silent nearest
  // fit ON the connectivity read path survives the whole suite"), one branch above the branch that
  // got the test. `inputs` is an ordinary graph edge, so a generic node-graph edit, a merge or a
  // hand-written document can name any port at all.
  const { graph, a } = placedDual();
  const j = ok(addJunction(graph, { x: 40 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM }));
  const wired = ok(
    connectPins(j.graph, { kind: "terminal", ref: { holder: a, terminal: "1" } }, { kind: "vertex", vertex: j.junction }),
  );
  // Repoint the junction end at a port the junction does not have. `v` is its only one.
  const wire = wired.graph.nodes[wired.wire]!;
  const ends = wiresInto(wire, WIRE_ENDS_PORT).map((b) =>
    b.node === j.junction ? { node: b.node, port: "out" } : b,
  );
  const bad: OpGraph = {
    ...wired.graph,
    nodes: { ...wired.graph.nodes, [wired.wire]: { ...wire, inputs: { ...wire.inputs, ...endsOf(ends) } } },
  };
  const topology = sheetTopology(bad, partIndex(bad));
  assert.equal(topology.links.length, 0, "a binding to a port the junction has not got is not a link");
  const named = topology.dangling.find((d) => d.binding?.node === j.junction);
  assert.ok(named, `the dropped end was not reported: ${JSON.stringify(topology.dangling)}`);
  assert.match(named.reason, new RegExp(`junction "${j.junction}" has no port "out"`));
  // THE CONTROL: the same wire on the port the junction DOES have is a link.
  assert.equal(sheetTopology(wired.graph, partIndex(wired.graph)).links.length, 1);
});

test("a LABEL whose carrier does not resolve is REPORTED, not silently dropped", () => {
  // MEASURED SURVIVING MUTATION: deleting the `dangling.push` in the label arm — so the label simply
  // vanishes with no report — passed the whole suite. A net name the author wrote and the netlist
  // never applied is exactly "looks connected and is not" wearing the label's clothes, and this arm
  // had no test at all.
  const { graph, a } = placedDual();
  const labelled = ok(nameNet(graph, { kind: "terminal", ref: { holder: a, terminal: "3" } }, "IN"));
  const node = labelled.graph.nodes[labelled.label]!;
  const orphaned: OpGraph = {
    ...labelled.graph,
    nodes: {
      ...labelled.graph.nodes,
      [labelled.label]: { ...node, inputs: { on: { wire: { node: a, port: "no-such-pin" } } } },
    },
  };
  const topology = sheetTopology(orphaned, partIndex(orphaned));
  assert.equal(topology.labels.length, 0, "the label does not name anything");
  const named = topology.dangling.find((d) => d.wire === labelled.label);
  assert.ok(named, `the dropped label was not reported: ${JSON.stringify(topology.dangling)}`);
  assert.match(named.reason, /does not offer pin "no-such-pin"/);
  // THE CONTROL: the label as authored DOES resolve, so this is about the broken binding.
  assert.equal(sheetTopology(labelled.graph, partIndex(labelled.graph)).labels.length, 1);
});

test("an undeclared BODY STYLE is refused — it is the one parameter that selects WHICH pins exist", () => {
  // `unit`, `rot` and `mirror` each earned a gesture-time refusal; `style` did not, and it is the one
  // that does more than move the pins. MEASURED: `placeSymbolUnit(graph, { style: 42, … })` returned
  // ok and stored `{"unit":1,"style":42,…}`. `unitPins` filters through `inSymbolBody`
  // (`item.style === 0 || item.style === style`), so on a library whose pins are drawn in the COMMON
  // style — which is what every real symbol in this package is — an arbitrary integer was accepted
  // verbatim; on a part that DOES carry an alternate body it would place a symbol with holes in it.
  const graph = circuitOf(lm358());
  const part = readParts(graph)[0]!.node.id;
  const r = placeSymbolUnit(graph, { part, unit: 1, style: 42, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } });
  assert.equal(r.kind, "refused", `style 42 was accepted: ${JSON.stringify(r)}`);
  if (r.kind !== "refused") return;
  assert.equal(r.code, "place-style-unknown");
  assert.match(r.detail, /body style\(s\) 1/);

  // THE CONTROL, in both directions. Style 1 — the format's own default — is accepted on a part whose
  // pins are all common-style…
  assert.equal(
    placeSymbolUnit(graph, { part, unit: 1, style: 1, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } }).kind,
    "ok",
  );
  // …and a part that really DOES draw an alternate body accepts style 2, so the rule is "what the
  // library declares" and not a hardcoded allow-list of one.
  const demorgan = lm358();
  const alt: EdaPartParams = {
    ...demorgan,
    ref: "U2",
    pins: demorgan.pins.map((pin) => ({ ...pin, sym: { ...pin.sym!, style: pin.sym!.unit === 0 ? 0 : 2 } })),
  };
  const g2 = circuitOf(alt);
  const p2 = readParts(g2)[0]!.node.id;
  assert.equal(
    placeSymbolUnit(g2, { part: p2, unit: 1, style: 2, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } }).kind,
    "ok",
    "a part that declares style 2 must accept it",
  );
  const three = placeSymbolUnit(g2, { part: p2, unit: 1, style: 3, at: { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM } });
  assert.equal(three.kind, "refused", "and must still refuse a style it does not draw");
});

test("a placement whose pin lands on an existing JUNCTION is refused at the gesture", () => {
  // The same permanent-ambiguity trap as a junction on a pin, in the other direction, and it had no
  // docblock and no test. MEASURED: a junction placed on empty sheet space, then a symbol placed so
  // its pin 1 lands on that junction, returned ok — and `snapAt` at that point answered
  // `snap-is-ambiguous` for ever after. Two things that were separately fine became a point no
  // gesture can use, reachable straight from `sheetHost.placeSymbol` with no `snapAt` in front of it.
  const graph = circuitOf(lm358());
  const part = readParts(graph)[0]!.node.id;
  const at = { x: 20 * SHEET_GRID_MM, y: 20 * SHEET_GRID_MM };
  // Where pin 1 will land, taken from the picture rather than recomputed here.
  const probe = ok(placeSymbolUnit(graph, { part, unit: 1, at }));
  const tip = drawnPins(probe.graph, partIndex(probe.graph)).find((p) => p.number === "1")!.tip;
  const j = ok(addJunction(graph, tip));

  const r = placeSymbolUnit(j.graph, { part, unit: 1, at });
  assert.equal(r.kind, "refused", `the placement was accepted onto a junction: ${JSON.stringify(r)}`);
  if (r.kind !== "refused") return;
  assert.equal(r.code, "place-pin-lands-on-occupied-point");
  assert.match(r.detail, new RegExp(`junction "${j.junction}"`));
  assert.match(r.detail, /pin 1 of "U1"/);

  // THE CONTROL: one pitch away the same placement is accepted, and every point is unambiguous.
  const clear = ok(addJunction(graph, { x: tip.x + SHEET_GRID_MM, y: tip.y }));
  const good = placeSymbolUnit(clear.graph, { part, unit: 1, at });
  assert.equal(good.kind, "ok", JSON.stringify(good));
  if (good.kind !== "ok") return;
  const parts = partIndex(good.graph);
  for (const pin of drawnPins(good.graph, parts)) {
    assert.notEqual(snapAt(good.graph, parts, pin.tip).kind, "refused", `pin ${pin.number} became unsnappable`);
  }
});

