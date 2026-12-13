/**
 * The estimates are checked against ARITHMETIC AND PUBLISHED FACTS, never against what this code
 * happens to print today.
 *
 * Two anchors, both outside the implementation:
 *
 *   1. **πr²L, computed here in the test.** A cylinder's volume is not a fact about our slicer; if the
 *      implementation and this expression ever disagree, one of them is wrong about geometry.
 *   2. **Published polymer densities.** PLA is 1.24 g/cm³ and PETG is 1.27 g/cm³ on every filament
 *      datasheet. A worked example is spelled out in full below with the number typed out, so a reader
 *      can check it on paper without running anything.
 *
 * The time assertions are the same shape: 600 mm/min is 10 mm/s, so 10 mm takes exactly one second, and
 * that is true of feed rates rather than of this parser.
 */
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { parseGcode } from "./gcode";
import {
  FILAMENTS,
  estimateFilament,
  estimatePrintTime,
  filamentById,
  filamentIdForProfile,
  splitDuration,
} from "./estimate";

const PLA = filamentById("pla")!;

test("filament volume is πr²L, checked against the geometry rather than against our output", () => {
  const lengthMm = 1000;
  const diameterMm = 1.75;
  const out = estimateFilament(
    { filamentMm: lengthMm, volumetricE: false },
    { diameterMm, densityGPerCm3: PLA.densityGPerCm3 },
  );
  assert.equal(out.ok, true);
  if (!out.ok) return;

  // Independently derived, in the test, from the formula for a cylinder.
  const r = diameterMm / 2;
  const expectedVolume = Math.PI * r * r * lengthMm;
  assert.ok(Math.abs(out.value.volumeMm3 - expectedVolume) < 1e-9);

  // And spelled out numerically so this can be checked on paper: π · 0.875² · 1000 = 2405.28 mm³.
  assert.ok(Math.abs(out.value.volumeMm3 - 2405.2818) < 1e-3);
});

test("a metre of 1.75 mm PLA weighs 2.98 g — the worked example, typed out", () => {
  // 2405.28 mm³ = 2.40528 cm³; × 1.24 g/cm³ = 2.9825 g.
  const out = estimateFilament(
    { filamentMm: 1000, volumetricE: false },
    { diameterMm: 1.75, densityGPerCm3: 1.24 },
  );
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.ok(Math.abs(out.value.grams - 2.9825) < 1e-3, `got ${out.value.grams}`);
});

test("2.85 mm filament is 2.65× the mass per millimetre of 1.75 mm — an area ratio, not a fitted one", () => {
  const thin = estimateFilament(
    { filamentMm: 100, volumetricE: false },
    { diameterMm: 1.75, densityGPerCm3: PLA.densityGPerCm3 },
  );
  const thick = estimateFilament(
    { filamentMm: 100, volumetricE: false },
    { diameterMm: 2.85, densityGPerCm3: PLA.densityGPerCm3 },
  );
  assert.ok(thin.ok && thick.ok);
  if (!thin.ok || !thick.ok) return;
  // (2.85/1.75)² = 2.6522…
  const areaRatio = (2.85 / 1.75) ** 2;
  assert.ok(Math.abs(thick.value.grams / thin.value.grams - areaRatio) < 1e-9);
});

test("the published densities are the ones a spool datasheet states", () => {
  // Not a snapshot of our own table: these are the polymers' documented densities, and the point of
  // asserting them is that a typo here is a mass that is quietly wrong by a few percent.
  assert.equal(filamentById("pla")!.densityGPerCm3, 1.24);
  assert.equal(filamentById("petg")!.densityGPerCm3, 1.27);
  assert.equal(filamentById("abs")!.densityGPerCm3, 1.04);
  // PETG is denser than PLA which is denser than ABS — the ordering, independently of the values.
  const byId = new Map(FILAMENTS.map((f) => [f.id, f.densityGPerCm3]));
  assert.ok(byId.get("petg")! > byId.get("pla")!);
  assert.ok(byId.get("pla")! > byId.get("abs")!);
});

test("volumetric extrusion is refused, not silently read as millimetres", () => {
  const out = estimateFilament(
    { filamentMm: 1000, volumetricE: true },
    { diameterMm: 1.75, densityGPerCm3: PLA.densityGPerCm3 },
  );
  assert.equal(out.ok, false);
  if (out.ok) return;
  assert.equal(out.reason, "volumetric-e");
});

test("a program with no extrusion declines rather than reporting 0 g", () => {
  const out = estimateFilament(
    { filamentMm: 0, volumetricE: false },
    { diameterMm: 1.75, densityGPerCm3: PLA.densityGPerCm3 },
  );
  assert.equal(out.ok, false);
  if (out.ok) return;
  assert.equal(out.reason, "no-extrusion");
});

test("time is distance ÷ commanded feed: 600 mm/min over 10 mm is one second", () => {
  const parsed = parseGcode(["G90", "G1 F600", "G1 X10 E1"].join("\n"));
  const out = estimatePrintTime(parsed);
  assert.equal(out.ok, true);
  if (!out.ok) return;
  assert.ok(Math.abs(out.value.seconds - 1) < 1e-9, `got ${out.value.seconds}`);
  assert.equal(out.value.atCommandedFeed, true);
});

test("a rapid is timed at its own F: 30 mm at 3000 mm/min is 0.6 s, and the two add", () => {
  const parsed = parseGcode(["G90", "G0 F3000 X30", "G1 F600 X40 E1"].join("\n"));
  const out = estimatePrintTime(parsed);
  assert.equal(out.ok, true);
  if (!out.ok) return;
  // 30 mm at 50 mm/s = 0.6 s, then 10 mm at 10 mm/s = 1.0 s.
  assert.ok(Math.abs(out.value.seconds - 1.6) < 1e-9, `got ${out.value.seconds}`);
});

test("an arc is timed by its ARC LENGTH, not its chord", () => {
  // A quarter circle of radius 10: length = 2πr/4 = 15.70796…, chord = 14.1421…
  const parsed = parseGcode(["G17", "G90", "G1 F600 X10 Y0", "G3 X0 Y10 I-10 J0"].join("\n"));
  const out = estimatePrintTime(parsed);
  assert.equal(out.ok, true);
  if (!out.ok) return;
  // First move is 10 mm (1 s); the arc is 15.708 mm at 10 mm/s.
  const quarter = (2 * Math.PI * 10) / 4;
  const expected = 1 + quarter / 10;
  // The chord is 14.142 mm and the arc is 15.708 mm: 11% apart, which is the whole point — a chorded
  // arc would be visibly and systematically fast. The measured value must be the arc.
  const chordTime = 1 + Math.hypot(10, 10) / 10;
  assert.ok(out.value.seconds > chordTime + 0.1, `got ${out.value.seconds}, chord is ${chordTime}`);
  // It is a POLYLINE of the arc, flattened to a 0.05 mm sag, so it is inscribed: shorter than the true
  // arc by the sagitta sum and never longer. Eight segments over a quarter turn of r=10 leaves ~0.16%.
  assert.ok(out.value.seconds <= expected, `${out.value.seconds} must not exceed the true arc`);
  assert.ok((expected - out.value.seconds) / expected < 0.002, `got ${out.value.seconds}`);
});

test("motion before any F word makes the estimate incomplete, and it declines", () => {
  const parsed = parseGcode(["G90", "G1 X10 E1", "G1 F600 X20 E2"].join("\n"));
  assert.ok(parsed.untimedMoveMm > 0);
  const out = estimatePrintTime(parsed);
  assert.equal(out.ok, false);
  if (out.ok) return;
  assert.equal(out.reason, "untimed-motion");
});

test("splitDuration rounds up to the whole minute and keeps hours as hours", () => {
  assert.deepEqual(splitDuration(0), { hours: 0, minutes: 0 });
  assert.deepEqual(splitDuration(1), { hours: 0, minutes: 1 });
  assert.deepEqual(splitDuration(3600), { hours: 1, minutes: 0 });
  assert.deepEqual(splitDuration(9660), { hours: 2, minutes: 41 });
  // 28 h, not "1 d 4 h".
  assert.deepEqual(splitDuration(100_800), { hours: 28, minutes: 0 });
});

test("a profile id implies its material, and an unrecognised one implies nothing", () => {
  assert.equal(filamentIdForProfile("fdm_pla_0.20_draft"), "pla");
  assert.equal(filamentIdForProfile("fdm_petg_0.20"), "petg");
  assert.equal(filamentIdForProfile("something_else"), undefined);
});
