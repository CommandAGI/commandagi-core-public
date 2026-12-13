/**
 * The lamp plate (UpperBody-001, `lampPlateR`) exported as STEP is placed at Z 531.95..534.95 mm in the module's frame.
 * The program below has the shape FreeCAD writes for its contour (GRBL post) in that frame: 6 mm clearance over the top,
 * the cut 1 mm below the bottom. The checks are the G-code grammar's (`gcodeMoves`) and the plate's own numbers.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gcodeMoves, holdTravel } from "./job";
import { holdPlace, moveToStockOrigin, stepBounds, stockCorner } from "./work-offset";

const plate = stepBounds(readFileSync(new URL("./fixtures/lamp-plate-r.step", import.meta.url)));

const PLACED = [
  "%",
  "(FreeCAD contour)",
  "G90 G21",
  "G0 Z540.950",
  "G0 X42.000 Y66.700",
  "G1 Z530.950 F100.000",
  "G1 X133.950 Y66.700 F370.000",
  "G3 X133.950 Y112.700 I0.000 J23.000",
  "G1 X42.000 Y112.700",
  "G1 X42.000 Y66.700",
  "G91",
  "G1 X1.000",
  "G90",
  "G0 Z540.950",
  "M2",
].join("\n");

test("the lamp plate's STEP places the stock at its place in the assembly", () => {
  assert.deepEqual(plate.low, [42, 66.7, 531.95]);
  assert.deepEqual(plate.high, [133.95, 112.7, 534.95]);
});

test("the program placed in the assembly runs Z 530.95..540.95, and the machine's envelope refuses it", () => {
  const z = gcodeMoves(PLACED).map((m) => m.z);
  assert.equal(Math.min(...z), 530.95);
  assert.equal(Math.max(...z), 540.95);
  assert.throws(() => holdPlace(PLACED, [300, 180, 45]), /reaches Z 530\.950 to 540\.950 mm, and the machine.s envelope is Z -2 to 45/);
});

test("the program moved to the stock's origin stays on the plate, and says where the origin was", () => {
  const out = moveToStockOrigin(PLACED, plate.low);
  assert.equal(out.split("\n")[1], "(work offset: X0 Y0 Z0 is the stock's low corner, at X42.000 Y66.700 Z531.950 mm of the part's frame)");
  const moves = gcodeMoves(out);
  const z = moves.map((m) => m.z);
  assert.ok(Math.abs(Math.min(...z) - -1) < 1e-9 && Math.abs(Math.max(...z) - 9) < 1e-9, `Z ${Math.min(...z)}..${Math.max(...z)}`);
  // The cut itself lies within the plate: Z 0..t, X 0..91.95, Y 0..46 (the 1 mm under the plate is the through cut).
  const t = plate.high[2] - plate.low[2];
  assert.equal(t, 3);
  assert.ok(moves.every((m) => m.x >= -1e-9 && m.x <= 91.95 + 1e-9 && m.y >= -1e-9 && m.y <= 46 + 1e-9 && m.z >= -1 - 1e-9));
  // The arc centre offset (I J) and the incremental X1.000 are differences: unchanged.
  assert.match(out, /G3 X91\.950 Y46\.000 I0\.000 J23\.000/);
  assert.match(out, /G91\nG1 X1\.000\nG90/);
  assert.match(out, /^%\n\(work offset/);
  holdPlace(out, [300, 180, 45]);
  holdTravel(gcodeMoves(out), [300, 180, 45]);
});

test("a program outside the envelope is refused by place, not only by span", () => {
  // Its span fits the machine, so holdTravel admits it where it is.
  holdTravel(gcodeMoves(PLACED), [300, 180, 45]);
  assert.throws(() => holdPlace(moveToStockOrigin(PLACED, plate.low), [80, 180, 45]), /reaches X 0\.000 to 91\.950 mm, and the machine's envelope is X 0 to 80 mm/);
  assert.throws(() => holdPlace(moveToStockOrigin(PLACED, [0, 0, plate.low[2]]), [100, 180, 45]), /reaches X 0\.000 to 133\.950 mm, and the machine.s envelope is X 0 to 100/);
  assert.throws(() => holdPlace("G90\nG1 X10 Y10 Z-5", [100, 100, 45]), /reaches Z -5\.000 to -5\.000/);
});

test("inches and absolute arc centres move with the corner", () => {
  const out = moveToStockOrigin("G20 G90 G90.1\nG2 X2 Y2 I1 J1", [25.4, 25.4, 0]);
  assert.match(out, /G2 X1\.000 Y1\.000 I0\.000 J0\.000/);
});

test("a contour that runs the tool's centre outside the part needs stock past the part", () => {
  const OUTSIDE = PLACED.replace("G0 X42.000 Y66.700", "G0 X40.413 Y65.113").replace("G1 X42.000 Y66.700\nG91", "G1 X40.413 Y65.113\nG91");
  assert.throws(() => holdPlace(moveToStockOrigin(OUTSIDE, plate.low), [300, 180, 45]), /reaches X -1\.587/);
  const out = moveToStockOrigin(OUTSIDE, stockCorner(plate.low, 5));
  assert.match(out, /^%\n\(work offset: X0 Y0 Z0 is the stock's low corner, at X37\.000 Y61\.700 Z531\.950 mm/);
  holdPlace(out, [300, 180, 45]);
  assert.throws(() => stockCorner(plate.low, -1), /margin/);
});
