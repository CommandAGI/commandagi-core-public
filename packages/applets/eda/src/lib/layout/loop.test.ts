// The layout loop on small boards: the ground plane it pours when the board has none, and the routing channel it
// chooses after a failed attempt. The benchmark board end to end is layout.test.ts.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/layout/loop.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { OpGraph } from "@commandagi/document/graph";
import { buildCircuit, type EdaPartParams, type EdaPin } from "../../model/circuit";
import { child, childrenOf, numOf, strOf } from "../core/sexpr";
import { parseFootprintMod } from "../model/footprint-lib";
import { projectBoard } from "../model/board-view";
import { runDrc } from "../engine/drc";
import { computeRatsnest } from "../engine/ratsnest";
import { constraintModel, setConstraint } from "./constraints";
import { layoutChecks, measureLayout, modelDesignRules } from "./checks";
import { layoutParts, outlineOf } from "./geometry";
import { layoutBoard } from "./layout";
import { placeParts } from "./place";

const pad = (id: string, x: number, y: number) => ({ id, number: id, pad: { type: "smd", shape: "rect", at: { x, y }, size: { w: 0.8, h: 0.8 }, layers: ["F.Cu"] } });

/**
 * A sensor board on four copper layers: a source and a receiver joined by a sensitive signal, and ground on both and
 * on a capacitor. Its classes say which net is ground; no pour is drawn.
 */
function sensorBoard(): OpGraph {
  const part = (ref: string, x: number, y: number, pins: ReturnType<typeof pad>[]): EdaPartParams => ({ ref, footprint: "Test:Part", placement: { x, y, rot: 0, side: "top" }, pins });
  let graph = buildCircuit({
    id: "sensor",
    parts: [part("U1", 5, 10, [pad("1", 0, -1), pad("2", 0, 1)]), part("U2", 25, 10, [pad("1", 0, -1), pad("2", 0, 1)]), part("C1", 15, 15, [pad("1", -1, 0), pad("2", 1, 0)])],
    nets: [
      { name: "SENSE", contacts: [{ ref: "U1", pin: "1" }, { ref: "U2", pin: "1" }], copper: [] },
      { name: "GND", contacts: [{ ref: "U1", pin: "2" }, { ref: "U2", pin: "2" }, { ref: "C1", pin: "2" }], copper: [] },
      { name: "VCC", contacts: [{ ref: "C1", pin: "1" }], copper: [] },
    ],
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 30, y: 20 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "ground", nets: ["GND"], kind: "ground", width: 0.3 });
  graph = setConstraint(graph, { constraint: "netclass", name: "sense", nets: ["SENSE"], kind: "sensitive" });
  return graph;
}

test("a board with a ground class and no pour: the loop pours its ground plane, and the sensitive net has a return path over it", () => {
  const result = layoutBoard(sensorBoard(), { place: "none", attempts: 1 });
  assert.deepEqual(result.poured, [{ net: "GND", layer: "In1.Cu", plane: true }]);
  assert.deepEqual([result.complete, result.drcErrors], [true, 0], JSON.stringify(result.unrouted));
  const doc = projectBoard(result.graph);
  const [zone, ...more] = doc.zones();
  assert.deepEqual([zone?.netName, zone?.layers, more.length], ["GND", ["In1.Cu"], 0]);
  // The plane is not a routing layer: nothing cuts it, and each ground pad reaches it through a via of its own.
  assert.equal(doc.tracks().filter((t) => t.layer === "In1.Cu").length, 0);
  assert.ok(doc.vias().filter((v) => v.net === zone!.net).length >= 3, "a via into the plane from each ground pad");
  const model = constraintModel(result.graph);
  assert.deepEqual(runDrc(doc, {}, modelDesignRules(model)).map((v) => `${v.rule}: ${v.message}`), []);
  const verdict = (g: OpGraph) => layoutChecks(measureLayout(g, projectBoard(g), constraintModel(g))).find((c) => c.check === "return-path")!;
  assert.equal(verdict(result.graph).pass, true, JSON.stringify(verdict(result.graph).findings));
  // With no pour asked for, the same signal has no reference plane, as before.
  const bare = layoutBoard(sensorBoard(), { place: "none", attempts: 1, pour: "none" });
  assert.equal(bare.poured, undefined);
  assert.equal(projectBoard(bare.graph).zones().length, 0);
  assert.equal(verdict(bare.graph).pass, false);
  // A board that has a pour of its ground keeps it, and gets no second one.
  assert.equal(layoutBoard(result.graph, { place: "none", attempts: 1 }).poured, undefined);
});

/**
 * The sensor board with a power net of its own: a 3 A rail from one end to the other, which its class gives a 1.35 mm
 * track. No pour is drawn; the board's classes say which net is ground and which is the rail.
 */
function railBoard(layers = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"]): OpGraph {
  const part = (ref: string, x: number, y: number, pins: ReturnType<typeof pad>[]): EdaPartParams => ({ ref, footprint: "Test:Part", placement: { x, y, rot: 0, side: "top" }, pins });
  let graph = buildCircuit({
    id: "rail",
    parts: [part("U1", 5, 10, [pad("1", 0, -1), pad("2", 0, 1), pad("3", 1, 0)]), part("U2", 25, 10, [pad("1", 0, -1), pad("2", 0, 1), pad("3", -1, 0)]), part("C1", 15, 15, [pad("1", -1, 0), pad("2", 1, 0)])],
    nets: [
      { name: "SENSE", contacts: [{ ref: "U1", pin: "1" }, { ref: "U2", pin: "1" }], copper: [] },
      { name: "GND", contacts: [{ ref: "U1", pin: "2" }, { ref: "U2", pin: "2" }, { ref: "C1", pin: "2" }], copper: [] },
      { name: "PWR", contacts: [{ ref: "U1", pin: "3" }, { ref: "U2", pin: "3" }, { ref: "C1", pin: "1" }], copper: [] },
    ],
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: layers.map((name, i) => ({ ordinal: i === layers.length - 1 ? 31 : i, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 30, y: 20 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "ground", nets: ["GND"], kind: "ground", width: 0.3 });
  graph = setConstraint(graph, { constraint: "netclass", name: "rail", nets: ["PWR"], kind: "power", current: 3 });
  return graph;
}

test("a power net poured: a plane of its own, each of its pads a via into it, and the ground plane stays", () => {
  const result = layoutBoard(railBoard(), { place: "none", attempts: 1, pourNets: ["PWR"] });
  // The rail's class states 3 A: each pad joins the plane through four vias, the number one barrel carries its share of
  // (IPC-2221 on π × drill × plating: a 0.3 mm drill carries 0.9 A at a 10 °C rise).
  assert.deepEqual(result.poured, [
    { net: "GND", layer: "In1.Cu", plane: true },
    { net: "PWR", layer: "In2.Cu", plane: true, vias: 4 },
  ]);
  assert.deepEqual([result.complete, result.drcErrors], [true, 0], JSON.stringify(result.unrouted));
  const doc = projectBoard(result.graph);
  const [ground, rail] = doc.zones();
  assert.deepEqual(doc.zones().map((z) => [z.netName, z.layers]), [["GND", ["In1.Cu"]], ["PWR", ["In2.Cu"]]]);
  // Neither plane is a routing layer: no track cuts either, and each pad of a net reaches its plane through a via.
  assert.equal(doc.tracks().filter((t) => t.layer === "In1.Cu" || t.layer === "In2.Cu").length, 0);
  assert.ok(doc.vias().filter((v) => v.net === ground!.net).length >= 3, "a via into the ground plane from each ground pad");
  assert.ok(doc.vias().filter((v) => v.net === rail!.net).length >= 12, "four vias into the rail's plane at each of its PWR pads");
  // The vias carry the rail's current: the check finds nothing to say.
  const verdict = (g: OpGraph) => layoutChecks(measureLayout(g, projectBoard(g), constraintModel(g))).find((c) => c.check === "via-current")!;
  assert.equal(verdict(result.graph).pass, true, JSON.stringify(verdict(result.graph).findings));
  const model = constraintModel(result.graph);
  assert.deepEqual(runDrc(doc, {}, modelDesignRules(model)).map((v) => `${v.rule}: ${v.message}`), []);
  // Without the ask the rail is routed as a track, and only the ground plane is made.
  const plain = layoutBoard(railBoard(), { place: "none", attempts: 1 });
  assert.deepEqual(plain.poured, [{ net: "GND", layer: "In1.Cu", plane: true }]);
  const routed = projectBoard(plain.graph);
  const wide = routed.tracks().filter((t) => t.net === rail!.net).map((t) => t.widthMm);
  assert.ok(wide.some((w) => w > 1.3), `the rail is a track at its class's width: ${JSON.stringify(wide)}`);
  // With it, the rail's copper is its plane: a stub at each pad's width to a via, and nothing wider.
  assert.ok(doc.tracks().filter((t) => t.net === rail!.net).every((t) => t.widthMm <= 0.8), JSON.stringify(doc.tracks().filter((t) => t.net === rail!.net).map((t) => t.widthMm)));
  // A net the circuit does not have is a sentence, and pours nothing.
  const typo = layoutBoard(railBoard(), { place: "none", attempts: 1, pour: "none", pourNets: ["PWRR"] });
  assert.equal(typo.poured, undefined);
  assert.ok(typo.problems.some((p) => p.includes("PWRR")), JSON.stringify(typo.problems));
  // A two-layer board has one free layer, the ground plane takes it, and the rail says why it gets none.
  const thin = layoutBoard(railBoard(["F.Cu", "B.Cu"]), { place: "none", attempts: 1, pourNets: ["PWR"] });
  assert.deepEqual(thin.poured, [{ net: "GND", layer: "B.Cu", plane: false }]);
  assert.ok(thin.problems.some((p) => /<pour> of PWR: every copper layer/.test(p)), JSON.stringify(thin.problems));
});

/**
 * The same rail at 20 A: its class gives it an 18.65 mm track on 35 µm copper, wider than every pad it meets, so the
 * fan-out's stub is the pad's own width. Before 2026-10-25 it searched at the rail's half width, which blocked every
 * cell, and the net stayed open although its plane was poured.
 */
test("a rail wider than its pads: its plane still joins each pad through a stub at the pad's width, and the vias the current needs are counted", () => {
  const graph = setConstraint(railBoard(), { constraint: "netclass", name: "rail", nets: ["PWR"], kind: "power", current: 20 });
  const rule = constraintModel(graph).rules.get("PWR")!;
  assert.ok(rule.width > 10, `a 20 A rail on 35 µm copper: ${rule.width} mm`);
  assert.equal(rule.viasForCurrent, 23, "20 A over the 0.9 A one 0.3 mm barrel carries");
  const result = layoutBoard(graph, { place: "none", attempts: 1, pourNets: ["PWR"] });
  assert.deepEqual([result.complete, result.drcErrors], [true, 0], JSON.stringify(result.unrouted));
  const doc = projectBoard(result.graph);
  const rail = doc.zones().find((z) => z.netName === "PWR")!;
  // The stub is the pad's width: the rail's own 18.65 mm would not leave the pad.
  assert.ok(doc.tracks().filter((t) => t.net === rail.net).length >= 3, "a stub at each pad");
  assert.ok(doc.tracks().filter((t) => t.net === rail.net).every((t) => t.widthMm <= 0.8), JSON.stringify(doc.tracks().filter((t) => t.net === rail.net).map((t) => t.widthMm)));
  // Each pad reaches the plane, and the vias that carry the current are what the check counts: a 20 A rail needs 23 at
  // each pad, and the fan-out lays as many as the pads have room for. Each parallel via searches again after the ones
  // before it, so here it finds room for all 69 and the check has nothing to say.
  const railVias = doc.vias().filter((v) => v.net === rail.net).length;
  assert.ok(railVias >= 3, "a via into the plane from each PWR pad");
  assert.ok(railVias >= 23 * 3, `the barrels a 20 A rail needs at its three pads: ${railVias}`);
  const verdict = result.checks.find((c) => c.check === "via-current")!;
  assert.equal(verdict.severity, "warning");
  assert.equal(verdict.pass, true, JSON.stringify(verdict.findings));
  assert.deepEqual(verdict.findings, []);
});

// A plane the board draws itself is a plane too: an inner layer one net's pour covers is not routed on (the microfab
// tracer's In1.Cu ground plane was, before 2026-10-23: tracks cut it and 4 ground connections stayed open). The
// sensor board with its own ground pour over the whole of In1.Cu, laid out again.
test("an inner layer the board's own pour of one net covers is a plane: no track on it, each pad joined through it", () => {
  const graph = layoutBoard(sensorBoard(), { place: "none", attempts: 1 }).graph;
  const again = layoutBoard(graph, { place: "none", attempts: 1, pour: "none" });
  assert.deepEqual([again.complete, again.drcErrors], [true, 0], JSON.stringify(again.unrouted));
  const doc = projectBoard(again.graph);
  assert.deepEqual(doc.zones().map((z) => [z.netName, z.layers]), [["GND", ["In1.Cu"]]]);
  assert.equal(doc.tracks().filter((t) => t.layer === "In1.Cu").length, 0, "no track on the plane");
  const gnd = doc.zones()[0]!.net;
  assert.ok(doc.vias().filter((v) => v.net === gnd).length >= 3, "a via into the plane from each ground pad");
});

/**
 * A ground pad in a pocket. Copper walls (pads on no net) leave one channel 0.9 mm wide: 1.5 mm east and then 4.5 mm
 * north, into a sealed chamber. The walls stand 0.45 mm from the channel's line, so a track of the pad's class passes
 * and a via does not: no straight way out of the pad reaches a free via, and the fan-out has to turn the corner.
 * The microfab tracer's two open ground pins (U4.3, U7.5) are this shape of a failure: no via place within 3 mm.
 */
function pocketBoard(): OpGraph {
  const pin = (w: number, h: number, layers: string[] = ["F.Cu"]) => [{ id: "1", number: "1", pad: { type: "smd" as const, shape: "rect" as const, at: { x: 0, y: 0 }, size: { w, h }, layers } }];
  const part = (ref: string, x: number, y: number, w = 0.4, h = 0.4, layers?: string[]): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x, y, rot: 0, side: "top" }, pins: pin(w, h, layers) });
  // The walls stand on every layer the router routes (not on the plane's, which they would cut into islands): the
  // chamber has one way in, and no track gets out of it.
  const wall = (ref: string, x: number, y: number, w: number, h: number) => part(ref, x, y, w, h, ["F.Cu", "In2.Cu", "B.Cu"]);
  let graph = buildCircuit({
    id: "pocket",
    parts: [
      part("U1", 6, 8),
      part("U2", 3, 3),
      part("U3", 16, 13),
      // The walls are pads, not runs (the loop rips up every routed net's copper before it routes), on no net.
      wall("W1", 6.325, 7.35, 4.05, 0.4),
      wall("W2", 5.575, 8.65, 2.55, 0.4),
      wall("W3", 4.85, 8, 0.4, 1.7),
      wall("W4", 6.85, 10.025, 0.4, 3.15),
      wall("W5", 8.15, 9.375, 0.4, 4.45),
      wall("W6", 6.525, 11.8, 1.05, 0.4),
      wall("W7", 8.675, 11.8, 1.45, 0.4),
      wall("W8", 7.7, 13.8, 3.4, 0.4),
      wall("W9", 6.2, 12.8, 0.4, 2.4),
      wall("W10", 9.2, 12.8, 0.4, 2.4),
    ],
    nets: [{ name: "GND", contacts: ["U1", "U2", "U3"].map((ref) => ({ ref, pin: "1" })), copper: [] }],
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 16 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "ground", nets: ["GND"], kind: "ground", width: 0.25 });
  return graph;
}

test("a ground pad walled in: the plane fan-out reaches round the corner, past 3 mm, and joins it to the plane", () => {
  const result = layoutBoard(pocketBoard(), { place: "none", attempts: 1 });
  const doc = projectBoard(result.graph);
  const gnd = doc.zones().find((z) => z.mount === "plane")!.net;
  // The pad's fan-out via is up the channel, in the chamber its mouth opens into.
  const vias = doc.vias().filter((v) => v.net === gnd);
  const up = vias.filter((v) => v.at.y > 11.6 && v.at.x < 10);
  assert.equal(up.length, 1, `a fan-out via out of the channel's mouth: ${JSON.stringify(vias.map((v) => v.at))}`);
  assert.ok(Math.hypot(up[0]!.at.x - 7.5, up[0]!.at.y - 12.6) < 1.2, `the pad's via up the channel: ${JSON.stringify(up[0]!.at)}`);
  // The stub follows the channel: it turns, and it is longer than the 3 mm the straight search had.
  const stub = doc.tracks().filter((t) => t.net === gnd && t.layer === "F.Cu" && t.points.every((p) => p.x < 10 && p.y > 7));
  assert.ok(stub.length >= 2, `the fan-out's bent stub: ${JSON.stringify(doc.tracks().filter((t) => t.net === gnd).map((t) => t.points))}`);
  const legs = stub.reduce((sum, t) => sum + t.points.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - t.points[i]!.x, p.y - t.points[i]!.y), 0), 0);
  assert.ok(legs > 3.5, `the stub reaches ${legs.toFixed(2)} mm`);
  assert.deepEqual([result.complete, result.drcErrors], [true, 0], JSON.stringify(result.unrouted));
  assert.deepEqual(runDrc(doc, {}, modelDesignRules(constraintModel(result.graph))).map((v) => `${v.rule}: ${v.message}`), []);
  assert.equal(computeRatsnest(doc).length, 0, "every ground pad reaches the plane");
});

/**
 * A ground pin in a corridor narrower than its net's width. The supply class lays 0.4 mm and allows a 0.2 mm neck-down;
 * the corridor is 0.76 mm wide, so a 0.4 mm track keeps no clearance from its walls and a 0.2 mm one does. The only
 * free via place out of the pad is in a sealed chamber above it, so the pad reaches its plane (In1.Cu) only by the
 * fan-out, and only at the width it lays. This is the shape a fine-pitch ground pin takes when the pins beside it and
 * the copper round them wall it in: the microfab tracer's U4.3 and U7.5 had no path at all at the 0.125 mm grid.
 */
function corridorBoard(): OpGraph {
  const pin = (w: number, h: number, layers: string[] = ["F.Cu"]) => [{ id: "1", number: "1", pad: { type: "smd" as const, shape: "rect" as const, at: { x: 0, y: 0 }, size: { w, h }, layers } }];
  const part = (ref: string, x: number, y: number, w = 0.4, h = 0.4, layers?: string[]): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x, y, rot: 0, side: "top" }, pins: pin(w, h, layers) });
  // The walls are pads on no net, on every layer the router routes: the pad has one way out, up the corridor, and the
  // chamber its mouth opens into has none.
  const wall = (ref: string, x: number, y: number, w: number, h: number) => part(ref, x, y, w, h, ["F.Cu", "In2.Cu", "B.Cu"]);
  let graph = buildCircuit({
    id: "corridor",
    parts: [
      // The walled pin: 0.3 mm wide at a 0.5 mm pitch, the pad of a VSSOP's ground pin. The other ground pad is free.
      part("U1", 6, 4, 0.3, 0.85),
      part("U2", 14, 8),
      // The corridor's sides: x 4.00..5.62 and 6.38..8.00, from below the pad to the chamber's floor.
      wall("W1", 4.81, 6, 1.62, 6),
      wall("W2", 7.19, 6, 1.62, 6),
      wall("W3", 6, 2.7, 4, 0.6),
      // The chamber's floor, sides and ceiling, x 3.60..8.40 and y 8.60..12.80: its inside is 4 x 3.4 mm.
      wall("W4", 4.61, 8.8, 2.02, 0.4),
      wall("W5", 7.39, 8.8, 2.02, 0.4),
      wall("W6", 3.8, 10.7, 0.4, 4.2),
      wall("W7", 8.2, 10.7, 0.4, 4.2),
      wall("W8", 6, 12.6, 4.8, 0.4),
    ],
    nets: [{ name: "GND", contacts: [{ ref: "U1", pin: "1" }, { ref: "U2", pin: "1" }], copper: [] }],
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 16 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "supply", nets: ["GND"], kind: "ground", width: 0.4, minWidth: 0.2 });
  return graph;
}

test("a ground pad in a corridor narrower than its net's width reaches the plane at the width it lays", () => {
  const result = layoutBoard(corridorBoard(), { place: "none", attempts: 1 });
  const doc = projectBoard(result.graph);
  const gnd = doc.zones().find((z) => z.mount === "plane")!.net;
  // The walled pin's fan-out via: the first place in the chamber, past the corridor's mouth.
  const chamber = doc.vias().filter((v) => v.net === gnd && v.at.y > 9 && v.at.x > 4 && v.at.x < 8);
  assert.equal(chamber.length, 1, `the walled pad's via in the chamber: ${JSON.stringify(doc.vias().map((v) => v.at))}`);
  // Its stub runs up the corridor, and it is no wider than the net's least width: a wider one would not fit.
  const stub = doc.tracks().filter((t) => t.net === gnd && t.layer === "F.Cu" && t.points.every((p) => p.x > 5.6 && p.x < 6.4 && p.y > 3.5));
  assert.ok(stub.length >= 1, `the fan-out's stub up the corridor: ${JSON.stringify(doc.tracks().filter((t) => t.net === gnd).map((t) => [t.points, t.widthMm]))}`);
  assert.ok(stub.every((t) => t.widthMm <= 0.2 + 1e-9), `the stub's width: ${stub.map((t) => t.widthMm).join(", ")}`);
  assert.deepEqual([result.complete, result.drcErrors], [true, 0], JSON.stringify(result.unrouted));
  assert.deepEqual(runDrc(doc, {}, modelDesignRules(constraintModel(result.graph))).map((v) => `${v.rule}: ${v.message}`), []);
  assert.equal(computeRatsnest(doc).length, 0, "every ground pad reaches the plane");
});

// Fixtures, not a board's own library: a board's design change must not break a layout-engine test (fixtures/README.md).
const FOOTPRINTS = fileURLToPath(new URL("./fixtures/", import.meta.url));

/** The pads of a footprint in this folder's fixtures, as a part declares them (a `.kicad_mod` file). */
function libraryPins(file: string): EdaPin[] {
  const footprint = parseFootprintMod(readFileSync(path.join(FOOTPRINTS, file), "utf8"));
  return childrenOf(footprint, "pad").map((pad) => {
    const number = strOf(pad.items[1]), at = child(pad, "at")!, size = child(pad, "size")!;
    return { id: number, number, pad: { type: "smd", shape: strOf(pad.items[3], "rect"), at: { x: numOf(at.items[1]), y: numOf(at.items[2]) }, size: { w: numOf(size.items[1]), h: numOf(size.items[2]) }, layers: ["F.Cu"] } };
  });
}

/**
 * THE MICROFAB TRACER'S TWO GND PINS THAT STAYED OPEN (docs/eda-layout.md § the loop): U4.3, the middle pad of a
 * 0.5 mm-pitch VSSOP-10's row, and U7.5, a pad of a 0.65 mm-pitch TSSOP-16's, at the library's own pads and pitches on
 * the tracer's four copper layers: a ground pour over the whole of In1.Cu (a plane) and one net's pour island on In2.Cu.
 * Each ground pin's only way out is an L-shaped corridor about 0.7 mm wide that turns a corner and ends in a sealed
 * chamber: the first free via place is more than 3 mm from the pad and round the corner, so the fan-out must search past
 * 3 mm, bend, and lay a stub at the width it searched. The net is 0.4 mm wide with a 0.2 mm least width, so the corridor
 * holds the least width and not the full one; the VSSOP's pad is finer than its net and its stub is 0.2 at once, the
 * TSSOP's pad is as wide as its net and its stub is the least width only because the full one finds no way. One pin from
 * each row is the tracer's failure; the rest of the rows are unused pads.
 */
function tracerRowsBoard(): OpGraph {
  const part = (ref: string, file: string, x: number, y: number): EdaPartParams => ({ ref, footprint: `Fixtures:${file.replace(/\.kicad_mod$/, "")}`, placement: { x, y, rot: 0, side: "top" }, pins: libraryPins(file) });
  // A wall on every layer the router routes, on no net (the loop rips up routed copper, not pads).
  const wall = (ref: string, cx: number, cy: number, w: number, h: number): EdaPartParams => ({
    ref,
    footprint: "Test:Wall",
    placement: { x: cx, y: cy, rot: 0, side: "top" },
    pins: [{ id: "1", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w, h }, layers: ["F.Cu", "In2.Cu", "B.Cu"] } }],
  });
  let graph = buildCircuit({
    id: "tracer-rows",
    parts: [
      part("U4", "VSSOP-10_3x3mm_P0.5mm.kicad_mod", 7, 5),
      part("U7", "TSSOP-16_4.4x5mm_P0.65mm.kicad_mod", 7.7, 16),
      // The VSSOP pin's corridor: west along the pad's long axis, then north up to the chamber (x 1.1..2.4, y 8..11).
      wall("W1", 2.5, 4.375, 2.8, 0.55),
      wall("W2", 3.15, 5.625, 1.5, 0.55),
      // The part's own side: copper under the body (as another part's copper was on the tracer), so the pad's only
      // way out is west, into the corridor.
      wall("W13", 6.4, 5, 1.2, 1.8),
      wall("W3", 0.825, 7.85, 0.55, 7.5),
      wall("W4", 2.1, 6.675, 0.6, 2.65),
      wall("W5", 2.7, 9.8, 0.6, 3.6),
      wall("W6", 1.775, 11.3, 2.45, 0.6),
      // The TSSOP pin's, the same shape one row down (its pad is at y 16.325).
      wall("W7", 2.55, 15.7, 2.9, 0.55),
      wall("W8", 3.2, 16.975, 1.6, 0.55),
      wall("W14", 6.4, 16.325, 1.2, 1.8),
      wall("W9", 0.825, 19.175, 0.55, 7.5),
      wall("W10", 2.1, 18, 0.6, 2.65),
      wall("W11", 2.7, 21.125, 0.6, 3.6),
      wall("W12", 1.775, 22.625, 2.45, 0.6),
      // The supply island's test point, on the island's own layer.
      { ref: "TP1", footprint: "Test:TP", placement: { x: 20, y: 8, rot: 0, side: "top" }, pins: [{ id: "1", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["In2.Cu"] } }] },
    ],
    nets: [
      { name: "GND", contacts: [{ ref: "U4", pin: "3" }, { ref: "U7", pin: "5" }], copper: [0] },
      { name: "3V3", contacts: [{ ref: "TP1", pin: "1" }], copper: [1] },
    ],
    conductors: [
      { kind: "pour", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 26 }, { x: 0, y: 26 }], layers: ["In1.Cu"], net: "GND" },
      { kind: "pour", points: [{ x: 14, y: 1 }, { x: 29, y: 1 }, { x: 29, y: 25 }, { x: 14, y: 25 }], layers: ["In2.Cu"], net: "3V3" },
    ],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 30, y: 26 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.15, clearance: 0.15 });
  graph = setConstraint(graph, { constraint: "netclass", name: "supply", nets: ["GND"], kind: "ground", width: 0.4, minWidth: 0.2, clearance: 0.15 });
  return graph;
}

test("the tracer's two boxed pins: a VSSOP's 0.5 mm and a TSSOP's 0.65 mm ground pad each reach the plane", () => {
  // Two attempts: the TSSOP's corridor leaves the least width one lane, 16.375 mm from the board's edge, and the
  // 0.25 mm grid has no centre in it — the tracer's "no path at the 0.125 mm grid".
  const result = layoutBoard(tracerRowsBoard(), { place: "none", attempts: 2 });
  const doc = projectBoard(result.graph);
  const gnd = doc.zones().find((z) => z.mount === "plane")!.net;
  const vias = doc.vias().filter((v) => v.net === gnd);
  // One fan-out via in each sealed chamber, past the 3 mm the straight search reached and round the corner.
  for (const [pin, chamber] of [["U4.3", { x: 1.75, y: 9.5 }], ["U7.5", { x: 1.75, y: 20.825 }]] as const) {
    const near = vias.filter((v) => Math.hypot(v.at.x - chamber.x, v.at.y - chamber.y) < 1.2);
    assert.equal(near.length, 1, `${pin}'s via in its chamber: ${JSON.stringify(vias.map((v) => v.at))}`);
  }
  // The fan-out is the ground's only copper here: each stub runs down a corridor that fits the net's least width and
  // not its full width, so it is laid narrow, and the loop routes no other ground track (one laid at the net's width
  // would mean the plane's join was not there, or a 0.4 mm course through a corridor that holds 0.2).
  const tracks = doc.tracks().filter((t) => t.net === gnd);
  const atARow = (p: { x: number; y: number }) => p.y < 9.0 || p.y > 15.0;
  assert.ok(tracks.length >= 4, `the two fan-outs' bent stubs: ${JSON.stringify(tracks.map((t) => [t.points, t.widthMm]))}`);
  assert.ok(tracks.every((t) => t.points.every(atARow)), `no ground track between the rows: ${JSON.stringify(tracks.map((t) => t.points))}`);
  assert.ok(tracks.every((t) => t.widthMm <= 0.2 + 1e-9), `the stubs' width: ${tracks.map((t) => t.widthMm).join(", ")}`);
  assert.deepEqual([result.complete, result.drcErrors], [true, 0], JSON.stringify(result.unrouted));
  assert.deepEqual(runDrc(doc, {}, modelDesignRules(constraintModel(result.graph))).map((v) => `${v.rule}: ${v.message}`), []);
  assert.equal(computeRatsnest(doc).length, 0, "both ground pins reach the plane");
});

/**
 * A ground pin finer than its net's width, in a corridor that fits the net's copper and not a via. The supply class
 * lays 0.4 mm and states no least width, so 0.4 mm is the narrowest its DRC allows anywhere; the corridor is 0.95 mm
 * wide, so the 0.4 mm track passes and the 0.6/0.3 mm via does not. The only free via place is in the chamber above,
 * 5.25 mm from the pad. A stub laid at the pad's 0.3 mm narrow side is past a neck-down's reach and the board's own
 * DRC faults the copper the loop laid; laid at the class's width, the pad reaches its plane and the board is clean.
 */
function wallBoard(): OpGraph {
  const pin = (w: number, h: number, layers: string[] = ["F.Cu"]) => [{ id: "1", number: "1", pad: { type: "smd" as const, shape: "rect" as const, at: { x: 0, y: 0 }, size: { w, h }, layers } }];
  const part = (ref: string, x: number, y: number, w = 0.4, h = 0.4, layers?: string[]): EdaPartParams => ({ ref, footprint: "Test:Pad", placement: { x, y, rot: 0, side: "top" }, pins: pin(w, h, layers) });
  const wall = (ref: string, x: number, y: number, w: number, h: number) => part(ref, x, y, w, h, ["F.Cu", "In2.Cu", "B.Cu"]);
  const half = 0.475;
  let graph = buildCircuit({
    id: "wall",
    parts: [
      part("U1", 6, 4, 0.3, 0.85),
      part("U2", 14, 8),
      // The corridor's sides, from below the pad to the chamber's floor, and the pad's own floor.
      wall("W1", (4.0 + 6 - half) / 2, 6, 6 - half - 4.0, 6),
      wall("W2", (6 + half + 8.0) / 2, 6, 8.0 - (6 + half), 6),
      wall("W3", 6, 2.7, 4, 0.6),
      // The chamber: its mouth is the corridor's width, its inside 4 x 3.4 mm.
      wall("W4", (3.6 + 6 - half) / 2, 8.8, 6 - half - 3.6, 0.4),
      wall("W5", (6 + half + 8.4) / 2, 8.8, 8.4 - (6 + half), 0.4),
      wall("W6", 3.8, 10.7, 0.4, 4.2),
      wall("W7", 8.2, 10.7, 0.4, 4.2),
      wall("W8", 6, 12.6, 4.8, 0.4),
    ],
    nets: [{ name: "GND", contacts: [{ ref: "U1", pin: "1" }, { ref: "U2", pin: "1" }], copper: [] }],
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"].map((name, i) => ({ ordinal: i === 3 ? 31 : i, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 16 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "supply", nets: ["GND"], kind: "ground", width: 0.4 });
  return graph;
}

test("a fan-out stub is never narrower than the width its class allows: the pad reaches its plane at the class's width", () => {
  const result = layoutBoard(wallBoard(), { place: "none", attempts: 1 });
  const doc = projectBoard(result.graph);
  const gnd = doc.zones().find((z) => z.mount === "plane")!.net;
  // The pad's fan-out via: the chamber above the corridor, past the mouth the via cannot fit through.
  const chamber = doc.vias().filter((v) => v.net === gnd && v.at.y > 8.6);
  assert.equal(chamber.length, 1, `the walled pad's via in the chamber: ${JSON.stringify(doc.vias().map((v) => v.at))}`);
  // Its stub runs up the corridor at the class's width: the pad's own narrow side (0.3) would be under the 0.4 mm the
  // class allows, and the board's DRC faults copper that narrow this far from its pad.
  const stub = doc.tracks().filter((t) => t.net === gnd && t.layer === "F.Cu" && t.points.every((p) => p.x > 5.5 && p.x < 6.5 && p.y > 3.5));
  assert.ok(stub.length >= 1, `the fan-out's stub up the corridor: ${JSON.stringify(doc.tracks().filter((t) => t.net === gnd).map((t) => [t.points, t.widthMm]))}`);
  assert.ok(stub.every((t) => t.widthMm >= 0.4 - 1e-9), `the stub's width: ${stub.map((t) => t.widthMm).join(", ")}`);
  assert.deepEqual([result.complete, result.drcErrors], [true, 0], JSON.stringify(result.unrouted));
  assert.deepEqual(runDrc(doc, {}, modelDesignRules(constraintModel(result.graph))).map((v) => `${v.rule}: ${v.message}`), []);
  assert.equal(computeRatsnest(doc).length, 0, "every ground pad reaches the plane");
});

/**
 * Twenty 3.5 × 2.1 mm parts on a 26 × 16 mm board, chained by their nets: they fit with a narrow channel, not with a
 * wide one. One more net joins a pad on the back to one on the front, and the loop is given the front only: every
 * attempt fails on copper, so each next attempt is the channel rule's choice.
 */
function crowdedBoard(): OpGraph {
  const parts: EdaPartParams[] = Array.from({ length: 20 }, (_, i) => ({
    ref: `R${i + 1}`,
    footprint: "Test:R",
    pins: [pad("1", -1, 0), pad("2", 1, 0)].map((p) => ({ ...p, pad: { ...p.pad, size: { w: 1, h: 1.6 } } })),
  }));
  parts.push({ ref: "TP1", footprint: "Test:TP", pins: [{ id: "1", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["B.Cu"] } }] });
  return buildCircuit({
    id: "crowded",
    parts,
    nets: [
      ...Array.from({ length: 19 }, (_, i) => ({ name: `N${i + 1}`, contacts: [{ ref: `R${i + 1}`, pin: "2" }, { ref: `R${i + 2}`, pin: "1" }], copper: [] })),
      { name: "X", contacts: [{ ref: "R20", pin: "2" }, { ref: "TP1", pin: "1" }], copper: [] },
    ],
    conductors: [],
    board: {
      thicknessMm: 1.6,
      layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })),
      boardArtwork: { graphics: [{ id: "outline", kind: "rect", points: [{ x: 0, y: 0 }, { x: 26, y: 16 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] },
    },
  });
}

test("after a failed attempt the channel widens only while the parts fit, and narrows again when they do not", () => {
  // What a wider channel costs a crowded board, measured: the placer leaves parts with no free place.
  const graph = crowdedBoard();
  const parts = layoutParts(graph), outline = outlineOf(graph)!, model = constraintModel(graph);
  // A part with no place at the channel: none at all, or one only without the channel (`cramped`).
  const illegalAt = (channel: number) => { const r = placeParts(parts, outline, model, { seed: 1, channel, edgeGap: 0.5 }); return r.illegal.length + r.cramped.length; };
  const narrow = illegalAt(0.6), wide = illegalAt(1.6);
  assert.equal(narrow, 0);
  assert.ok(wide > 10, `parts with no free place: ${narrow} at a 0.6 mm channel, ${wide} at 1.6 mm`);

  // The channel once widened by 0.25 mm after every failed attempt: 2.35 mm by the eighth, where no part fits.
  const result = layoutBoard(graph, { place: "all", attempts: 8, budgetMinutes: 3, layers: ["F.Cu"] });
  const steps = result.steps.filter((s) => s.kind === "attempt" && s.grid === 0.25);
  const trace = JSON.stringify(steps.map((s) => [s.channel, s.illegal.length, s.unrouted]));
  assert.ok(steps.length >= 3, trace);
  assert.ok(steps.every((s) => s.unrouted > 0), "the net from the back to the front is never routed on the front alone");
  for (let i = 1; i < steps.length; i++) {
    const before = steps[i - 1]!, now = steps[i]!;
    if (before.illegal.length || before.cramped?.length) assert.ok(now.channel < before.channel, `a crowded attempt is followed by a narrower channel: ${trace}`);
    else assert.ok(now.channel > before.channel || now.channel === 0.6 + 0.75, `the parts fitted: the channel widens: ${trace}`);
  }
  assert.ok(Math.max(...steps.map((s) => s.channel)) <= 0.6 + 0.75 + 1e-9, trace);
  assert.deepEqual(result.steps[result.best]!.illegal, [], "the best attempt is one where every part fitted");
});
