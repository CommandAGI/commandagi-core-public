/**
 * CLAUSE 6, AT THE SEAM — the ratsnest is the DIFFERENCE, and it reads the sheet's intent unchanged.
 *
 * The three-way split only holds if the two halves are actually two halves of ONE mechanism. The
 * ratsnest (`../ratsnest.ts`) was written against stored `eda.net` nodes; the sheet authors the same
 * relation and stores nothing. This file drives the WHOLE ROAD — sheet gestures → `readNets` →
 * `ratsnestDiff` → an airwire — against a board whose copper is unbound, and then against the same
 * board with the run bound, and asserts the crosshair appears and vanishes.
 *
 * That is the test that would have caught a schematic surface built BESIDE the document rather than
 * on it: a parallel sheet model would pass every test in `sheet.test.ts` and produce no ratsnest at
 * all, because nothing downstream would be able to see what it said.
 *
 * The board fixture is deliberately the same shape as `../ratsnest.test.ts`'s — two 0805s and one
 * unbound run — so the ONLY difference between the two files is where intent comes from.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { bindTraceEndpoint } from "@commandagi/3d-core/binding";
import { padId } from "@commandagi/3d-core/terminals";
import type {
  ExternalPartRef,
  PcbTraceFeature,
  SketchFeature,
  ThreeDDocument,
} from "@commandagi/3d-core/types";
import type { OpGraph } from "@commandagi/document/graph";
import { SHEET_GRID_MM } from "@commandagi/app-draw/schematic";
import { buildCircuit, readNets, readParts } from "../circuit";
import { ratsnestDiff } from "../ratsnest";
import { resistor } from "./lm358.test-util";
import { addJunction, connectPins, nameNet, placeSymbolUnit, type SheetEdit } from "./commands";

import { literals } from "@commandagi/document/graph";
/* ── the board (REALISATION) ──────────────────────────────────────────────────────────────────── */

const CU_TOP = {
  id: "cu_top",
  name: "F.Cu",
  origin: [0, 0, 1.6] as [number, number, number],
  normal: [0, 0, 1] as [number, number, number],
  xAxis: [1, 0, 0] as [number, number, number],
};
const LAYER = { name: "F.Cu", plane: "cu_top" };

function chip(id: string, part: string, x: number): ExternalPartRef {
  return {
    id,
    name: id,
    type: "externalPart",
    fileName: `${id}.step`,
    importer: "step",
    placement: {
      position: [x, 0, 1.6] as [number, number, number],
      quaternion: [0, 0, 0, 1] as [number, number, number, number],
      scale: 1,
    },
    footprint: {
      libId: "Resistor_SMD:R_0805_2012Metric",
      layers: [LAYER],
      pads: [
        { terminal: "1", layer: "F.Cu", at: [-1, 0] },
        { terminal: "2", layer: "F.Cu", at: [1, 0] },
      ],
      part,
    },
    operation: "new",
  } as unknown as ExternalPartRef;
}

function board(): ThreeDDocument {
  const r1 = chip("r1_place", "part_R1", -10);
  const r2 = chip("r2_place", "part_R2", 10);
  const sketch = {
    id: "run_sketch",
    name: "run_sketch",
    type: "sketch",
    plane: { type: "datum", plane: "cu_top" },
    sketch: {
      points: { p_a: { id: "p_a", x: -9, y: 0 }, p_b: { id: "p_b", x: 9, y: 0 } },
      segments: {},
      constraints: {},
      pointOrder: ["p_a", "p_b"],
      segmentOrder: [],
      constraintOrder: [],
    },
  } as unknown as SketchFeature;
  const run = {
    id: "run",
    name: "run",
    type: "pcbTrace",
    path: { sketch: "run_sketch", points: ["p_a", "p_b"] },
    layer: LAYER,
    rule: "any",
    width: 0.25,
    conductor: { conductivity: 5.8e7, thicknessMm: 0.035 },
    operation: "add",
  } as unknown as PcbTraceFeature;
  return {
    id: "board",
    name: "board",
    units: "mm",
    planes: { cu_top: CU_TOP },
    features: { [r1.id]: r1, [r2.id]: r2, [sketch.id]: sketch, run },
    parameters: {},
    bodyMeta: {},
  } as unknown as ThreeDDocument;
}

const R1_2 = padId("r1_place", "F.Cu", "2");
const R2_1 = padId("r2_place", "F.Cu", "1");

/* ── the sheet (INTENT) ───────────────────────────────────────────────────────────────────────── */

function ok<T>(r: SheetEdit<T>): { kind: "ok"; graph: OpGraph } & T {
  if (r.kind === "refused") assert.fail(`refused (${r.code}): ${r.detail}`);
  return r;
}

/**
 * R1.2 — R2.1 wired and named SIG; R1.1 named VIN and R2.2 named GND, so every pin is claimed.
 *
 * Every fact here is a GESTURE — place, wire, name — and none of it is a net table. The `part_R1`
 * node ids the board's footprints name are `buildCircuit`'s own, so the correspondence is the same
 * declared one the ratsnest already requires.
 */
function authoredSheet(): OpGraph {
  let graph = buildCircuit({ id: "divider", parts: [resistor("R1"), resistor("R2")], nets: [] });
  const idOf = (ref: string) => readParts(graph).find((p) => p.params.ref === ref)!.node.id;
  const G = SHEET_GRID_MM;
  const p1 = ok(placeSymbolUnit(graph, { part: idOf("R1"), at: { x: 20 * G, y: 20 * G } }));
  graph = p1.graph;
  const p2 = ok(placeSymbolUnit(graph, { part: idOf("R2"), at: { x: 20 * G, y: 40 * G } }));
  graph = p2.graph;
  graph = ok(
    connectPins(
      graph,
      { kind: "terminal", ref: { holder: p1.placement, terminal: "2" } },
      { kind: "terminal", ref: { holder: p2.placement, terminal: "1" } },
    ),
  ).graph;
  graph = ok(nameNet(graph, { kind: "terminal", ref: { holder: p1.placement, terminal: "2" } }, "SIG")).graph;
  const jv = ok(addJunction(graph, { x: 20 * G, y: 10 * G }));
  graph = jv.graph;
  graph = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: p1.placement, terminal: "1" } }, { kind: "vertex", vertex: jv.junction }),
  ).graph;
  graph = ok(nameNet(graph, { kind: "vertex", vertex: jv.junction }, "VIN")).graph;
  const jg = ok(addJunction(graph, { x: 20 * G, y: 50 * G }));
  graph = jg.graph;
  graph = ok(
    connectPins(graph, { kind: "terminal", ref: { holder: p2.placement, terminal: "2" } }, { kind: "vertex", vertex: jg.junction }),
  ).graph;
  graph = ok(nameNet(graph, { kind: "vertex", vertex: jg.junction }, "GND")).graph;
  return graph;
}

/* ── the tests ────────────────────────────────────────────────────────────────────────────────── */

test("the sheet states three nets, and stores none of them", () => {
  const graph = authoredSheet();
  assert.deepEqual(readNets(graph).map((n) => n.name).sort(), ["GND", "SIG", "VIN"]);
  assert.deepEqual(
    Object.values(graph.nodes).filter((n) => n.type === "eda.net"),
    [],
    "intent is authored as gestures; nothing is written down twice",
  );
});

test("CLAUSE 6 — an unrouted net authored ON THE SHEET produces exactly one airwire", () => {
  const diff = ratsnestDiff(authoredSheet(), board());
  assert.deepEqual(
    diff.airwires.map((w) => `${w.net} ${w.from} -> ${w.to}`),
    [`SIG ${R1_2} -> ${R2_1}`],
    "intent with no realisation, named — and the sheet is where the intent came from",
  );
  assert.deepEqual(diff.shorts, [], "no realisation without intent");
  assert.deepEqual(diff.undeclared, [], "both placements declare which part they realise");
});

test("CLAUSE 6 — binding the run makes the airwire vanish, with nothing re-derived on the sheet", () => {
  const circuit = authoredSheet();
  let doc = board();
  for (const [point, pad] of [
    ["p_a", R1_2],
    ["p_b", R2_1],
  ] as const) {
    const outcome = bindTraceEndpoint(doc, { trace: "run", point, hit: { kind: "pad", pad } });
    assert.equal(outcome.kind, "bound", JSON.stringify(outcome));
    if (outcome.kind === "bound") doc = outcome.doc;
  }
  const diff = ratsnestDiff(circuit, doc);
  assert.deepEqual(diff.airwires, [], "realisation now matches intent");
  assert.deepEqual(diff.routedNets, ["SIG"]);
});

test("CLAUSE 6 — cutting the SHEET's wire turns a routed net into a SHORT, which is the other diff", () => {
  // Realisation with no intent. The copper still joins R1.2 and R2.1; the schematic no longer says
  // they are one net, so the same mechanism reports it from the other side — and neither half was
  // edited to make that happen.
  const circuit = authoredSheet();
  const wire = Object.values(circuit.nodes).find((n) => n.type === "sch.wire")!;
  const nodes = { ...circuit.nodes };
  delete nodes[wire.id];
  const cut: OpGraph = { ...circuit, nodes };

  let doc = board();
  for (const [point, pad] of [
    ["p_a", R1_2],
    ["p_b", R2_1],
  ] as const) {
    const outcome = bindTraceEndpoint(doc, { trace: "run", point, hit: { kind: "pad", pad } });
    if (outcome.kind === "bound") doc = outcome.doc;
  }
  const diff = ratsnestDiff(cut, doc);
  assert.equal(diff.shorts.length, 1, `expected one short, got ${JSON.stringify(diff.shorts)}`);
  assert.deepEqual(diff.shorts[0]!.pads.sort(), [R1_2, R2_1].sort());
  assert.equal(diff.shorts[0]!.nets.length, 2, "two intent nets on one piece of copper");
});
