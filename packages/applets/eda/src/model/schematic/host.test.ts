// THE DRAW HOST — the pointer-to-binding seam, driven the way the toolbar drives it.
//
// This is the layer where the four schematic tools stopped being inert. Draw declares them and cannot
// perform them; `sheetHost` performs them over an `.edax` op-graph, and the property under test is
// not that the gestures work (sheet.test.ts covers that) but that NOTHING HERE DOES NOTHING: every
// call either names the node it made or names what failed.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { OpGraph } from "@commandagi/document/graph";
import { SHEET_GRID_MM } from "@commandagi/app-draw/schematic";
import { buildCircuit, documentNetlist, readParts } from "../circuit";
import { lm358, lm358Flattened } from "./lm358.test-util";
import { placeSymbolUnit, type SheetEdit } from "./commands";
import { partIndex } from "./bind";
import { drawnPins } from "./scene";
import { sheetHost } from "./host";

const G = SHEET_GRID_MM;

function ok<T>(r: SheetEdit<T>): { kind: "ok"; graph: OpGraph } & T {
  if (r.kind === "refused") assert.fail(`refused (${r.code}): ${r.detail}`);
  return r;
}

/** A live host over a mutable graph, exactly as an editor holds one. */
function live(graph: OpGraph, pending: { part: string; unit?: number } | null = null) {
  const state = { graph };
  const host = sheetHost({
    graph: () => state.graph,
    commit: (next) => {
      state.graph = next;
    },
    pendingSymbol: () => pending,
  });
  return { host, state };
}

test("the SYMBOL gesture places the chosen unit, and refuses when nothing is chosen", () => {
  const graph = buildCircuit({ id: "h", parts: [lm358()], nets: [] });
  const part = readParts(graph)[0]!.node.id;

  const none = live(graph, null);
  const refusal = none.host.placeSymbol({ x: 20 * G, y: 20 * G });
  assert.equal(refusal.kind, "refused");
  if (refusal.kind !== "refused") return;
  assert.equal(refusal.code, "no-symbol-chosen");
  assert.equal(none.state.graph, graph, "a refused gesture commits nothing");

  const chosen = live(graph, { part, unit: 2 });
  const placed = chosen.host.placeSymbol({ x: 20 * G, y: 20 * G });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  assert.deepEqual(
    drawnPins(chosen.state.graph, partIndex(chosen.state.graph)).map((p) => p.number).sort(),
    ["4", "5", "6", "7", "8"],
    "amp B and the rails — the gesture placed the unit that was chosen",
  );
});

test("the WIRE gesture binds the terminals under two POINTS, and the netlist says so", () => {
  let graph = buildCircuit({ id: "h", parts: [lm358()], nets: [] });
  const part = readParts(graph)[0]!.node.id;
  const a = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * G, y: 20 * G } }));
  const b = ok(placeSymbolUnit(a.graph, { part, unit: 2, at: { x: 20 * G, y: 40 * G } }));
  graph = b.graph;
  const parts = partIndex(graph);
  const outA = drawnPins(graph, parts).find((p) => p.placement === a.placement && p.number === "1")!;
  const inB = drawnPins(graph, parts).find((p) => p.placement === b.placement && p.number === "6")!;

  const { host, state } = live(graph);
  const wired = host.connect(outA.tip, inB.tip);
  assert.equal(wired.kind, "ok", JSON.stringify(wired));

  const netOf = (pin: string) => {
    for (const net of documentNetlist(state.graph).nets)
      for (const n of net.nodes) if (n.ref === "U1" && n.pin === pin) return net.name;
    return null;
  };
  assert.equal(netOf("1"), netOf("6"), "the two points the pointer named are now one net");
  assert.notEqual(netOf("1"), netOf("2"));
});

test("a WIRE to EMPTY SPACE is refused naming the point — never a wire ending nowhere", () => {
  let graph = buildCircuit({ id: "h", parts: [lm358()], nets: [] });
  const part = readParts(graph)[0]!.node.id;
  const a = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * G, y: 20 * G } }));
  graph = a.graph;
  const pin = drawnPins(graph, partIndex(graph))[0]!;
  const { host, state } = live(graph);
  const r = host.connect(pin.tip, { x: 200, y: 200 });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.match(r.detail, /visually coincident but unbound/);
  assert.equal(state.graph, graph, "nothing was committed");
});

test("a gesture on an AMBIGUOUS point is refused — the flattened symbol is unclickable, and says so", () => {
  // The one place a coordinate becomes a terminal name, and the one place a flattened multi-unit
  // symbol is caught. `terminalsAt` returns two hits; picking the first would be a coincidence
  // deciding electricity.
  let graph = buildCircuit({ id: "h", parts: [lm358Flattened()], nets: [] });
  const part = readParts(graph)[0]!.node.id;
  graph = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * G, y: 20 * G } })).graph;
  const shared = drawnPins(graph, partIndex(graph)).find((p) => p.number === "1")!.tip;

  const { host, state } = live(graph);
  const r = host.connect(shared, { x: 40 * G, y: 20 * G });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "snap-is-ambiguous");
  assert.equal(state.graph, graph);
});

test("the JUNCTION and NETLABEL gestures commit, and an empty name is refused", () => {
  let graph = buildCircuit({ id: "h", parts: [lm358()], nets: [] });
  const part = readParts(graph)[0]!.node.id;
  const a = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * G, y: 20 * G } }));
  graph = a.graph;
  const { host, state } = live(graph);

  const j = host.placeVertex({ x: 40 * G, y: 20 * G });
  assert.equal(j.kind, "ok");
  if (j.kind !== "ok") return;
  assert.equal(state.graph.nodes[j.node]!.type, "sch.junction");

  const pin = drawnPins(state.graph, partIndex(state.graph)).find((p) => p.number === "1")!;
  const blank = host.nameNet(pin.tip, "   ");
  assert.equal(blank.kind, "refused");
  if (blank.kind !== "refused") return;
  assert.equal(blank.code, "label-has-no-text");

  const named = host.nameNet(pin.tip, "OUTA");
  assert.equal(named.kind, "ok", JSON.stringify(named));
  const net = documentNetlist(state.graph).nets.find((n) => n.nodes.some((x) => x.pin === "1"));
  assert.equal(net!.name, "OUTA");
});

test("the REMOVE gesture takes a node back, and the wires that named it go with it", () => {
  // `removeSheetNode` existed from this package's first commit with NO PATH TO IT: `SchematicHost`
  // declared four gestures, all of which CREATE, and Draw's own `deleteSelected` operates on Draw's
  // op-graph, where a sheet's nodes are not. So Delete on a sheet removed nothing and said nothing —
  // and every state a gesture could wrongly create was UNRECOVERABLE rather than merely wrong.
  let graph = buildCircuit({ id: "h", parts: [lm358()], nets: [] });
  const part = readParts(graph)[0]!.node.id;
  graph = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * G, y: 20 * G } })).graph;
  graph = ok(placeSymbolUnit(graph, { part, unit: 2, at: { x: 40 * G, y: 20 * G } })).graph;
  const { host, state } = live(graph);
  const pins = drawnPins(graph, partIndex(graph));
  const wire = host.connect(pins.find((p) => p.number === "1")!.tip, pins.find((p) => p.number === "6")!.tip);
  assert.equal(wire.kind, "ok", JSON.stringify(wire));
  if (wire.kind !== "ok") return;
  const junction = host.placeVertex({ x: 60 * G, y: 20 * G });
  assert.equal(junction.kind, "ok");
  if (junction.kind !== "ok") return;

  // Deleting the WIRE splits the net it was holding, with nothing to re-derive: the nets were never
  // stored, so removing the edge is the whole edit. That is why the topology is the model.
  const joined = documentNetlist(state.graph).nets.filter((n) => n.nodes.length === 2).length;
  assert.equal(joined, 1, "the control: the wire really did join two pins into one net");
  const gone = host.remove(wire.node);
  assert.equal(gone.kind, "ok", JSON.stringify(gone));
  assert.equal(state.graph.nodes[wire.node], undefined);
  assert.equal(documentNetlist(state.graph).nets.filter((n) => n.nodes.length === 2).length, 0);

  // Deleting a JUNCTION takes the wires that named it too — a binding to a node that is gone joins
  // nothing, so leaving it would be a dangling end nobody asked for.
  const w2 = host.connect(pins.find((p) => p.number === "2")!.tip, { x: 60 * G, y: 20 * G });
  assert.equal(w2.kind, "ok", JSON.stringify(w2));
  if (w2.kind !== "ok") return;
  assert.equal(host.remove(junction.node).kind, "ok");
  assert.equal(state.graph.nodes[junction.node], undefined);
  assert.equal(state.graph.nodes[w2.node], undefined, "the wire that named the junction went with it");

  // A node that is not in the document is a REFUSAL with a sentence, never a silent no-op — which is
  // the whole reason this contract returns an outcome rather than void.
  const missing = host.remove("no-such-node");
  assert.equal(missing.kind, "refused");
  if (missing.kind !== "refused") return;
  assert.equal(missing.code, "remove-node-unknown");
});
