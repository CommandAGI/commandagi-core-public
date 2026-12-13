// The sheet pitch, anchored on the DEFINITION of the inch rather than on this file's arithmetic.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GRID_EPSILON_MM,
  MM_PER_MIL,
  SHEET_GRID_MM,
  isOnSheetGrid,
  isPointOnSheetGrid,
  offGrid,
  snapPointToSheetGrid,
  snapToSheetGrid,
} from "./grid.js";

test("the pitch is 50 mil, and 50 mil is 1.27 mm because an inch is EXACTLY 25.4 mm", () => {
  // The international inch has been exactly 25.4 mm since 1959, so 0.050 in = 1.27 mm exactly.
  // Anchored on that definition, not on the constant: 1000 mil = 1 in = 25.4 mm.
  assert.equal(MM_PER_MIL * 1000, 25.4);
  assert.equal(SHEET_GRID_MM, 1.27);
});

test("KiCad's own default grid steps land on the pitch", () => {
  // 100/50/25 mil are the three grids a KiCad schematic offers; the first two are multiples of the
  // 50 mil pin pitch and the third is not a PIN grid — it is for text. So 100 mil is on, 25 is off.
  assert.ok(isOnSheetGrid(100 * MM_PER_MIL));
  assert.ok(isOnSheetGrid(50 * MM_PER_MIL));
  assert.ok(!isOnSheetGrid(25 * MM_PER_MIL));
});

test("a pin at a whole number of pitches is on the grid, at any magnitude a sheet reaches", () => {
  // An A0 sheet is 1189 mm; 936 pitches is 1188.72 mm. Float error accumulates in the division, and
  // the epsilon exists for exactly that — a REPRESENTATION tolerance, never a connection one.
  for (const n of [0, 1, 10, 100, 936, -37]) {
    assert.ok(isOnSheetGrid(n * SHEET_GRID_MM), `${n} pitches must be on the grid`);
  }
});

test("half a pitch is OFF, and so is a tenth of a millimetre of drift", () => {
  assert.ok(!isOnSheetGrid(SHEET_GRID_MM / 2));
  assert.ok(!isOnSheetGrid(12.7 + 0.1));
  // The epsilon is 1 nm: ten times it is still off, a tenth of it is on.
  assert.ok(!isOnSheetGrid(12.7 + GRID_EPSILON_MM * 10));
  assert.ok(isOnSheetGrid(12.7 + GRID_EPSILON_MM / 10));
});

test("a non-finite coordinate is never on the grid", () => {
  assert.ok(!isOnSheetGrid(Number.NaN));
  assert.ok(!isOnSheetGrid(Number.POSITIVE_INFINITY));
});

test("snapping is to the NEAREST pitch, and it is idempotent", () => {
  // 12.8 is 0.1 past the 10th pitch and 1.17 short of the 11th, so it lands back on 12.7. 13.5 is
  // 0.8 past the 10th and 0.47 short of the 11th, so it goes UP — the two cases either side of the
  // midpoint, which is what makes this "nearest" rather than "floor".
  assert.equal(snapToSheetGrid(12.8), 10 * SHEET_GRID_MM);
  assert.equal(snapToSheetGrid(13.5), 11 * SHEET_GRID_MM);
  assert.equal(snapToSheetGrid(snapToSheetGrid(13.5)), 11 * SHEET_GRID_MM);
  assert.deepEqual(snapPointToSheetGrid({ x: 12.8, y: -1.2 }), { x: 12.7, y: -1.27 });
});

test("a point is on the grid only when BOTH axes are", () => {
  assert.ok(isPointOnSheetGrid({ x: 12.7, y: 2.54 }));
  assert.ok(!isPointOnSheetGrid({ x: 12.7, y: 2.5 }));
  assert.ok(!isPointOnSheetGrid({ x: 12.5, y: 2.54 }));
});

test("an off-grid point earns a NAMED error carrying the drift and the nearest pitch", () => {
  const msg = offGrid("pin 3 of U1", { x: 12.5, y: 2.54 });
  assert.ok(msg);
  assert.match(msg!, /pin 3 of U1/);
  assert.match(msg!, /12\.5/);
  assert.match(msg!, /12\.7/); // the nearest grid point
  assert.match(msg!, /50 mil/);
});

test("an on-grid point earns NO error — the report is a refusal, never a nudge", () => {
  assert.equal(offGrid("pin 1 of R1", { x: 0, y: -3.81 }), null);
});
