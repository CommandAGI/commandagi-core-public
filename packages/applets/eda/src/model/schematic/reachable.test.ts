// A SHEET DRAWN ON A PART A REAL FILE PRODUCED — the case the acceptance evidence had none of.
//
// Every clause-3 assertion in `sheet.test.ts` runs on `lm358.test-util.ts`, which is authored beside
// the code it anchors. That is the right anchor for what an LM358 IS (its pinout comes from the
// datasheet, not from this tree), and it is NOT evidence that anything here can make such a part:
// `EdaPin.sym` and `EdaPartParams.units` had no producer anywhere in the repository, so
// `placeSymbolUnit` refused every part any real path could build with
//
//     part "U1" declares no schematic symbol for any of its 8 pin(s)
//
// This file closes that. It imports an ordinary KiCad project, asserts the symbol geometry arrived,
// and then drives the whole gesture vocabulary over the imported part — so clauses 1, 3 and 5 have a
// reachable case behind them and not only a fixture.
//
// It also exercises the OTHER unit convention. KiCad puts the LM358's supply pins in a THIRD UNIT;
// the datasheet fixture puts them at unit 0, "common to every unit". Both are real libraries and the
// model states one rule for both.

import { test } from "node:test";
import assert from "node:assert/strict";
import { SHEET_GRID_MM } from "@commandagi/app-draw/schematic";
import type { OpGraph } from "@commandagi/document/graph";
import { documentNetlist, readNets, readParts } from "../circuit";
import { importKicad } from "../kicad-import";
import { LM358_PCB, LM358_SCH } from "./lm358-kicad.test-util";
import { addJunction, connectPins, placeSymbolUnit, type SheetEdit } from "./commands";
import { partIndex, resolveSnap } from "./bind";
import { sheetGridReport, sheetTopology, unitPins } from "./sheet";
import { drawnPins, snapAt } from "./scene";

import { literals } from "@commandagi/document/graph";
function ok<T>(r: SheetEdit<T>): { kind: "ok"; graph: OpGraph } & T {
  if (r.kind === "refused") assert.fail(`refused (${r.code}): ${r.detail}`);
  return r;
}

function imported(): OpGraph {
  return importKicad({ pcbText: LM358_PCB, schText: LM358_SCH }, { id: "lm358" }).graph;
}

function netOf(graph: OpGraph, ref: string, pin: string): string | null {
  for (const net of documentNetlist(graph).nets) {
    for (const n of net.nodes) if (n.ref === ref && n.pin === pin) return net.name;
  }
  return null;
}

test("a KiCad import PRODUCES the symbol half of every pin, and the part's declared unit count", () => {
  const graph = imported();
  const u1 = readParts(graph).find((p) => p.params.ref === "U1");
  assert.ok(u1, "the DIP-8 footprint must import as a part");
  assert.equal(u1!.params.units, 3, "KiCad's LM358 declares three bodies: amp A, amp B and the supply");
  assert.equal(u1!.params.pins.length, 8);
  for (const pin of u1!.params.pins) {
    assert.ok(pin.pad, `pin ${pin.number} lost its FOOTPRINT half`);
    assert.ok(pin.sym, `pin ${pin.number} has no SYMBOL half — nothing produced EdaPin.sym`);
  }
  // The two halves are DIFFERENT facts about one pin, and the import must not conflate them.
  const p1 = u1!.params.pins.find((p) => p.number === "1")!;
  assert.equal(p1.sym!.unit, 1, "pin 1 is amp A's output");
  assert.equal(p1.sym!.type, "output", "the electrical type came through — real opamp outputs are named `~`");
  assert.equal(u1!.params.pins.find((p) => p.number === "7")!.sym!.unit, 2, "pin 7 is amp B's output");
  assert.equal(u1!.params.pins.find((p) => p.number === "8")!.sym!.unit, 3, "KiCad puts the rails in unit 3");
  assert.notDeepEqual(p1.sym!.at, p1.pad!.at, "the sheet position and the pad position are not one number");
});

test("the unit COUNT counts placeable BODIES, not the common one — a rail-only unit is refused", () => {
  // The LM393 in the fixture puts its supply pins in the COMMON body (unit 0, "common to every
  // unit"), which is the other convention real libraries use. It declares TWO placeable units.
  // Counting the common body would make it three, and `placeSymbolUnit` would then accept a unit 3
  // holding the two rails and nothing else — "a placement that looks legal, draws two pins, and is a
  // symbol nobody ever drew", which is the state `place-unit-out-of-range` exists to refuse.
  const graph = imported();
  const u2 = readParts(graph).find((p) => p.params.ref === "U2")!;
  assert.equal(u2.params.units, 2, "two comparators; the supply body is not a third one");
  assert.equal(u2.params.pins.find((p) => p.number === "8")!.sym!.unit, 0, "the rails ARE common here");
  // …so the rails appear on BOTH units, which is the same rule the datasheet fixture states.
  // In PAD order, which is the order an imported part's pins are in: the rails sit between the two
  // comparators' pins rather than after them, and they are on BOTH units.
  assert.deepEqual(unitPins(u2, 1, 1).map((p) => p.number), ["1", "2", "3", "4", "8"]);
  assert.deepEqual(unitPins(u2, 2, 1).map((p) => p.number), ["4", "5", "6", "7", "8"]);

  const r = placeSymbolUnit(graph, { part: u2.node.id, unit: 3, at: { x: 0, y: 0 } });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "place-unit-out-of-range");
  assert.match(r.detail, /declares 2 unit/);
});

test("a placement of the imported part offers ONLY that unit's pins", () => {
  const graph = imported();
  const part = readParts(graph).find((p) => p.params.ref === "U1")!;
  assert.deepEqual(unitPins(part, 1, 1).map((p) => p.number), ["1", "2", "3"]);
  assert.deepEqual(unitPins(part, 2, 1).map((p) => p.number), ["5", "6", "7"]);
  assert.deepEqual(unitPins(part, 3, 1).map((p) => p.number), ["4", "8"], "the supply body IS placeable here");
});

test("CLAUSE 3, ON A REAL FILE — the two amplifiers of an imported LM358 do not short", () => {
  let graph = imported();
  const part = readParts(graph).find((p) => p.params.ref === "U1")!.node.id;
  const G = SHEET_GRID_MM;
  const a = ok(placeSymbolUnit(graph, { part, unit: 1, at: { x: 20 * G, y: 20 * G } }));
  graph = a.graph;
  const b = ok(placeSymbolUnit(graph, { part, unit: 2, at: { x: 20 * G, y: 40 * G } }));
  graph = b.graph;

  // Every unit is drawn at IDENTICAL local coordinates — assert it, so the rest is not vacuous.
  const parts0 = partIndex(graph);
  const outA = drawnPins(graph, parts0).find((p) => p.placement === a.placement && p.number === "1")!;
  const outB = drawnPins(graph, parts0).find((p) => p.placement === b.placement && p.number === "7")!;
  const partParams = readParts(graph).find((p) => p.params.ref === "U1")!.params;
  assert.deepEqual(
    partParams.pins.find((p) => p.number === "1")!.sym!.at,
    partParams.pins.find((p) => p.number === "7")!.sym!.at,
    "1OUT and 2OUT are drawn at one symbol-local point — the hazard is real in the imported file too",
  );
  assert.notDeepEqual(outA.tip, outB.tip, "…and the two PLACEMENTS are apart, so nothing is coincident");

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
  for (const [p, t, x, y] of [
    [a.placement, "1", 40, 20],
    [a.placement, "2", 8, 20],
    [a.placement, "3", 8, 24],
    [b.placement, "7", 40, 40],
    [b.placement, "6", 8, 40],
    [b.placement, "5", 8, 44],
  ] as const) {
    wire(p, t, jn({ x: x * G, y: y * G }));
  }

  const nets = new Set(["1", "2", "3", "5", "6", "7"].map((p) => netOf(graph, "U1", p)));
  assert.equal(nets.size, 6, "six pins, six nets — the flattened symbol produced three");
  assert.equal(nets.has(null), false);

  // A pin of the other unit is not bindable at this placement, and the refusal quotes what IS.
  const r = resolveSnap(graph, partIndex(graph), {
    kind: "terminal",
    ref: { holder: b.placement, terminal: readParts(graph).find((p) => p.params.ref === "U1")!.params.pins.find((p) => p.number === "1")!.id },
  });
  assert.equal(r.kind, "refused");
  if (r.kind !== "refused") return;
  assert.equal(r.code, "snap-terminal-unknown");
});

test("CLAUSE 5, ON A REAL FILE — every pin of the imported symbol lands on the 1.27 mm pitch", () => {
  let graph = imported();
  const part = readParts(graph).find((p) => p.params.ref === "U1")!.node.id;
  const G = SHEET_GRID_MM;
  for (const unit of [1, 2, 3]) {
    graph = ok(placeSymbolUnit(graph, { part, unit, at: { x: 20 * unit * G, y: 20 * G } })).graph;
  }
  assert.deepEqual(sheetGridReport(graph, partIndex(graph)), []);
  const drawn = drawnPins(graph, partIndex(graph));
  assert.equal(drawn.length, 8, "three placements, eight pins, each drawn exactly once");
  // AND the hit test can name every one of them back to a bindable terminal.
  for (const pin of drawn) {
    const snap = snapAt(graph, partIndex(graph), pin.tip);
    assert.equal(snap.kind, "terminal", `pin ${pin.number}: ${JSON.stringify(snap)}`);
    assert.equal(resolveSnap(graph, partIndex(graph), snap as never).kind, "bound", `pin ${pin.number}`);
  }
});

test("the imported document has NO stored nets, which is what makes a sheet placeable on it at all", () => {
  const graph = imported();
  assert.deepEqual(readNets(graph), [], "the board states no pad nets, so nothing was imported as an eda.net");
  assert.deepEqual(sheetTopology(graph, partIndex(graph)), {
    pins: [],
    vertices: [],
    links: [],
    labels: [],
    dangling: [],
  });
});
