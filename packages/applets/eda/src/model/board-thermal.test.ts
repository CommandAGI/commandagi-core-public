/**
 * THE BOARD'S ELECTROTHERMAL BRIDGE on the plate (./plate-thermal, the one engine): the circuit's operating point
 * decides the watts, the placement decides which body they land in, and the plate refuses watts for a body it never
 * rasterized. The physics is checked against what the plate must conserve: every watt handed in leaves through the
 * faces at the answer.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyBoardDissipation } from "./board-thermal";
import { PlateThermalSolver } from "./plate-thermal";
import type { Netlist } from "../lib/model/types";

const AMBIENT = 293.15;
const SHORT_ELECTRICAL_LENGTH = 0.01;

function netlistOf(nets: [string, [string, string][]][], components: { ref: string; value: string }[]): Netlist {
  return {
    nets: nets.map(([name, nodes], i) => ({ name, code: i + 1, nodes: nodes.map(([ref, pin]) => ({ ref, pin })) })),
    components: components.map((c) => ({ ...c, footprint: "", libId: "", uuidPath: "" })),
  };
}
/** A linear regulator at its operating point: a pass resistance R1 dropping 12 V - Vout into a 50 ohm load R2. */
function regulatorBoard(): Netlist {
  return netlistOf(
    [
      ["VIN", [["V1", "1"], ["R1", "1"]]],
      ["VOUT", [["R1", "2"], ["R2", "1"]]],
      ["GND", [["V1", "2"], ["R2", "2"]]],
    ],
    [
      { ref: "V1", value: "12" },
      { ref: "R1", value: "70" },
      { ref: "R2", value: "50" },
    ],
  );
}
function box(min: [number, number, number], max: [number, number, number]) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  return {
    positions: [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1],
    indices: [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1, 5, 6, 1, 6, 2],
  };
}
/** A 60 x 20 x 1.6 mm FR-4 board with the regulator's package (3 x 3 mm) at x = `at`. */
function board(at: number) {
  return new PlateThermalSolver(
    [
      { id: "board", ...box([0, 0, 0], [60, 20, 1.6]), thermalConductivity: 0.3 },
      { id: "U1", ...box([at - 1.5, 8.5, 1.6], [at + 1.5, 11.5, 2.6]), thermalConductivity: 20 },
    ],
    { ambientK: AMBIENT, cellMm: 0.5, tolerance: 1e-12 },
  );
}

test("a regulator's watts come from THIS circuit's operating point, heat the plate where its package is, and all of them leave through the faces", () => {
  const solver = board(20);
  const report = applyBoardDissipation(regulatorBoard(), SHORT_ELECTRICAL_LENGTH, solver, (ref) => (ref === "R1" ? { bodyId: "U1" } : null));
  // I = 12 / 120 = 0.1 A: the pass element drops 7 V and dissipates 0.7 W; the load's 0.5 W has no body here.
  assert.equal(report.applied.length, 1);
  assert.ok(Math.abs(report.appliedW - 0.7) < 1e-9, `pass element ${report.appliedW} W`);
  assert.deepEqual(report.unplaced.map((u) => u.ref), ["R2"]);
  const r = solver.solve();
  assert.ok(Math.abs(r.deviceW - report.appliedW) < 1e-12);
  assert.ok(Math.abs(r.lostW - r.deviceW) / r.deviceW < 1e-6, `lost ${r.lostW} W of ${r.deviceW} W`);
  assert.ok(Math.abs(r.hotSpotMm[0] - 20) < 2 && Math.abs(r.hotSpotMm[1] - 10) < 2, `hot spot at ${r.hotSpotMm}`);
  assert.ok(r.peakK > AMBIENT + 1, `peak ${r.peakK} K`);
  assert.equal(r.degradations[0]!.code, "model-simplified", "every run says it is a plate");
});

test("A MULTI-BODY TARGET splits its watts EVENLY across every body it names, and none is dropped", () => {
  const solver = new PlateThermalSolver(
    [
      { id: "board", ...box([0, 0, 0], [60, 20, 1.6]), thermalConductivity: 0.3 },
      { id: "A", ...box([10, 8, 1.6], [13, 11, 2.6]), thermalConductivity: 20 },
      { id: "B", ...box([40, 8, 1.6], [43, 11, 2.6]), thermalConductivity: 20 },
    ],
    { ambientK: AMBIENT, cellMm: 0.5 },
  );
  const report = applyBoardDissipation(regulatorBoard(), SHORT_ELECTRICAL_LENGTH, solver, (ref) => (ref === "R1" ? { bodyId: ["A", "B"] } : null));
  assert.deepEqual(report.applied.map((a) => [a.bodyId, a.watts.toFixed(6)]), [["A", "0.350000"], ["B", "0.350000"]]);
  assert.ok(Math.abs(solver.solve().deviceW - report.appliedW) < 1e-12);
});

test("a multi-body target naming ZERO bodies is refused, and a region on a multi-body target is refused", () => {
  assert.throws(() => applyBoardDissipation(regulatorBoard(), SHORT_ELECTRICAL_LENGTH, board(20), (ref) => (ref === "R1" ? { bodyId: [] } : null)), /names ZERO bodies/);
  assert.throws(() => applyBoardDissipation(regulatorBoard(), SHORT_ELECTRICAL_LENGTH, board(20), (ref) => (ref === "R1" ? { bodyId: ["U1", "board"], region: { at: [20, 10, 1], radiusMm: 1 } } : null)), /AND a region/);
});

test("MOVING THE REGULATOR MOVES THE HOT SPOT — same netlist, same watts, different placement", () => {
  const spot = (at: number) => {
    const s = board(at);
    applyBoardDissipation(regulatorBoard(), SHORT_ELECTRICAL_LENGTH, s, (ref) => (ref === "R1" ? { bodyId: "U1" } : null));
    return s.solve().hotSpotMm[0];
  };
  const left = spot(15), right = spot(45);
  assert.ok(Math.abs(left - 15) < 2 && Math.abs(right - 45) < 2, `${left} then ${right}`);
});

test("watts attributed to a part this plate never rasterized are REFUSED, naming the part", () => {
  assert.throws(() => applyBoardDissipation(regulatorBoard(), SHORT_ELECTRICAL_LENGTH, board(20), (ref) => (ref === "R1" ? { bodyId: "U9" } : null)), /REFUSED .* "R1" on body "U9"/);
});

test("an ELECTRICALLY LONG board is REFUSED before any watt is computed — the precondition runs on this bridge", () => {
  assert.throws(() => applyBoardDissipation(regulatorBoard(), 0.5, board(20), (ref) => (ref === "R1" ? { bodyId: "U1" } : null)), /electrically-short/);
});
