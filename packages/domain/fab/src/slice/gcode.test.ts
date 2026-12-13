/**
 * The parser's two new accumulators, checked against the G-code SPECIFICATION rather than against a
 * recorded run of this code: absolute vs relative E (M82/M83), the extruder origin reset (G92 E0), and
 * the retract/un-retract pair that a naive positive-only sum double-counts.
 *
 * The geometry half of this parser is covered by `deployments/platform/cloudflare/web-app-worker/src/components/gcodeArcs.test.ts`, which
 * imports `parseGcode` through `GcodeViewer` — the same function, from the same module, so the arc
 * tests continue to guard the code that moved.
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseGcode } from "./gcode";

const near = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;

test("absolute E (M82): filament is the last E value, not the sum of the words", () => {
  const g = parseGcode(["G90", "M82", "G1 F600 X10 E5", "G1 X20 E9"].join("\n"));
  // Absolute mode: E9 means "the axis is now at 9", so 9 mm has been pushed, not 14.
  assert.ok(near(g.filamentMm, 9), `got ${g.filamentMm}`);
});

test("relative E (M83): filament is the sum of the deltas", () => {
  const g = parseGcode(["G90", "M83", "G1 F600 X10 E5", "G1 X20 E4"].join("\n"));
  assert.ok(near(g.filamentMm, 9), `got ${g.filamentMm}`);
});

test("G92 E0 renumbers the axis; it does not consume filament", () => {
  // This is the shape every PrusaSlicer/Cura file uses at a layer change in absolute-E mode. A parser
  // that read the post-reset E as a delta from the pre-reset one would report a large NEGATIVE jump.
  const g = parseGcode(
    ["G90", "M82", "G1 F600 X10 E5", "G92 E0", "G1 X20 E5", "G92 E0", "G1 X30 E5"].join("\n"),
  );
  assert.ok(near(g.filamentMm, 15), `got ${g.filamentMm}`);
});

test("a retract and its un-retract cancel — the same millimetre is not counted twice", () => {
  const withRetract = parseGcode(
    [
      "G90",
      "M83",
      "G1 F600 X10 E1",
      "G1 E-2", // retract
      "G0 F3000 X50",
      "G1 E2", // un-retract, the SAME filament going back in
      "G1 F600 X60 E1",
    ].join("\n"),
  );
  const without = parseGcode(["G90", "M83", "G1 F600 X10 E1", "G1 F600 X60 E1"].join("\n"));
  assert.ok(near(withRetract.filamentMm, 2), `got ${withRetract.filamentMm}`);
  assert.ok(near(withRetract.filamentMm, without.filamentMm));
});

test("volumetric extrusion is detected, and M200 D0 turns it back off", () => {
  assert.equal(parseGcode("M200 D1.75\nG1 F600 X1 E1").volumetricE, true);
  assert.equal(parseGcode("M200 D1.75\nM200 D0\nG1 F600 X1 E1").volumetricE, false);
  assert.equal(parseGcode("G1 F600 X1 E1").volumetricE, false);
});

test("the modal feed rate carries forward, and a bare F line sets it", () => {
  // 10 mm at 600 mm/min, then 10 mm more with no F word: the same rate is still in force.
  const modal = parseGcode(["G90", "G1 F600 X10", "G1 X20"].join("\n"));
  assert.ok(near(modal.motionSeconds, 2), `got ${modal.motionSeconds}`);
  assert.equal(modal.untimedMoveMm, 0);

  const bare = parseGcode(["G90", "F600", "G1 X10"].join("\n"));
  assert.ok(near(bare.motionSeconds, 1), `got ${bare.motionSeconds}`);
});

test("distance before the first F is counted as untimed, not as free", () => {
  const g = parseGcode(["G90", "G1 X10", "G1 F600 X20"].join("\n"));
  assert.ok(near(g.untimedMoveMm, 10), `got ${g.untimedMoveMm}`);
  assert.ok(near(g.motionSeconds, 1), `got ${g.motionSeconds}`);
});

test("layers come from the slicer's own markers, and the scrubber index is always in range", () => {
  const g = parseGcode([";LAYER:0", "G90", "G1 F600 X10 E1", ";LAYER:1", "G1 X20 E2"].join("\n"));
  assert.equal(g.layerCount, 2);
  assert.equal(g.extrudeLayerEnd.length, 2);
  for (const end of g.extrudeLayerEnd) assert.ok(end <= g.extrude.length / 3);
});
