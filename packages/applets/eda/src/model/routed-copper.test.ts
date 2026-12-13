// WHAT IS SEEN IS WHAT IS CHECKED AND FABRICATED. A run's legs are its copper as `routeLegs` lays them under the run's
// rule. The 2D view draws that shape (`pcb-scene.test.ts`); DRC, the Gerber writer and the KiCad export must use the
// same shape, or a stored leg its rule does not allow is checked and fabricated straight while it is drawn with a
// corner.
//
// The case: one 45 run whose stored leg is at 30°, and another net's via just beside the corner the rule puts in. The
// straight leg clears the via by about 1 mm; the routed copper passes 0.175 mm from it.
import test from "node:test";
import assert from "node:assert/strict";
import { importedBoard } from "./kicad-raw.test-util";
import { runDrc } from "../lib/engine/drc";
import { exportGerbers } from "../lib/export/gerber";
import { exportKicadPcb } from "./kicad-export";
import type { RoutingRule } from "@commandagi/2d-core/geometry/route";

const BOARD = `
(kicad_pcb (version 20221018) (generator test)
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
  (net 0 "")
  (net 1 "SIG")
  (net 2 "GND")
  (gr_line (start 0 0) (end 40 0) (layer "Edge.Cuts") (width 0.05) (tstamp e1))
  (gr_line (start 40 0) (end 40 30) (layer "Edge.Cuts") (width 0.05) (tstamp e2))
  (gr_line (start 40 30) (end 0 30) (layer "Edge.Cuts") (width 0.05) (tstamp e3))
  (gr_line (start 0 30) (end 0 0) (layer "Edge.Cuts") (width 0.05) (tstamp e4))
)`;

const A = { x: 5, y: 10 };
const B = { x: 5 + 6 * Math.sqrt(3), y: 16 }; // 30° from A
// x-first under 45: along x by the excess (|dx| - |dy|), then the diagonal.
const CORNER = { x: B.x - 6, y: 10 };

function board(rule: RoutingRule) {
  const b = importedBoard(BOARD);
  b.addRun([A, B], 0.25, "F.Cu", 1, [], rule);
  b.addVia({ x: 9, y: 10.6 }, 0.6, 0.3, ["F.Cu", "B.Cu"], 2);
  return b;
}

const clearances = (rule: RoutingRule) =>
  runDrc(board(rule), { clearance: 0.2 }).filter((v) => v.rule === "clearance" || /clearance/i.test(v.message));

test("DRC checks a 45 run's routed corner, not its stored straight leg", () => {
  assert.equal(clearances("any").length, 0, "the straight 30° leg clears the via");
  const found = clearances("45");
  assert.ok(found.length >= 1, "the routed corner passes 0.175 mm from the via: a clearance violation");
});

test("the Gerber holds the corner's segments", () => {
  const copper = (rule: RoutingRule) => exportGerbers(board(rule)).find((f) => /F_Cu/.test(f.name))!.content;
  // Gerber coordinates are 4.6 in mm: 1e6 per mm.
  const xy = (p: { x: number; y: number }) => `X${Math.round(p.x * 1e6)}Y${Math.round(-p.y * 1e6)}`;
  const xyPos = (p: { x: number; y: number }) => `X${Math.round(p.x * 1e6)}Y${Math.round(p.y * 1e6)}`;
  const has = (text: string, p: { x: number; y: number }, op: string) => text.includes(`${xy(p)}${op}`) || text.includes(`${xyPos(p)}${op}`);
  const at45 = copper("45");
  assert.ok(has(at45, A, "D02*"), "the run starts at A");
  assert.ok(has(at45, CORNER, "D01*"), "the run draws to the corner");
  assert.ok(has(at45, B, "D01*"), "then to B");
  assert.ok(!has(copper("any"), CORNER, "D01*"), "a run at any has no corner");
});

test("the KiCad export writes the routed segments, one per piece", () => {
  const segments = (rule: RoutingRule) =>
    [...exportKicadPcb(board(rule).graph)!.matchAll(/\(segment \(start ([-\d.e]+) ([-\d.e]+)\) \(end ([-\d.e]+) ([-\d.e]+)\)/g)].map((m) =>
      m.slice(1, 5).map(Number),
    );
  const near = (got: number[], want: number[]) => got.every((v, i) => Math.abs(v - want[i]!) < 1e-6);
  const at45 = segments("45");
  assert.equal(at45.length, 2);
  assert.ok(near(at45[0]!, [A.x, A.y, CORNER.x, CORNER.y]), `first piece ${at45[0]}`);
  assert.ok(near(at45[1]!, [CORNER.x, CORNER.y, B.x, B.y]), `second piece ${at45[1]}`);
  const atAny = segments("any");
  assert.equal(atAny.length, 1);
  assert.ok(near(atAny[0]!, [A.x, A.y, B.x, B.y]));
});
