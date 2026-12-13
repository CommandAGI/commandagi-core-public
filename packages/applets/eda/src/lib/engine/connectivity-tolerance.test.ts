// THE TOLERANCE IS A POLICY NOW, so it has to behave like one: authored, reported, and REFUSED when
// it cannot be honest about the sheet it is applied to.
//
// Every claim here is anchored on something that is NOT this code — KiCad's published schematic
// conventions (the 1.27 mm / 50 mil grid, the 1e-4 mm printed coordinate precision) — because a test
// written from current output locks the current behaviour in, including its defects. The one number
// read back off the engine is `closestDistinctMm`, and it is checked against a separation the fixture
// STATES rather than one the engine chose.
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_CONNECTIVITY_TOLERANCE,
  SCHEMATIC_GRID_MM,
  ConnectivityToleranceError,
  measureConnectivityTolerance,
} from "./connectivity-tolerance";
import { computeNetlist, computeNetlistAndTolerance } from "./connectivity";
import { SchDocument } from "../model/sch-doc";
import { SCH_TEXT } from "../../model/fixtures.test-util";

const p = (x: number, y: number) => ({ x, y });

test("the authored default sits two decades inside KiCad's own conventions, on BOTH sides", () => {
  const { onSegmentMm, quantumMm } = DEFAULT_CONNECTIVITY_TOLERANCE;
  // BELOW the grid: a pin or junction is required to sit on the 50 mil grid, so the smallest legal
  // separation between two distinct connection points on a well-formed sheet is 1.27 mm.
  assert.equal(SCHEMATIC_GRID_MM, 1.27);
  assert.ok(onSegmentMm * 100 <= SCHEMATIC_GRID_MM, "the tolerance is not two decades under the grid");
  // ABOVE the file's printed precision: `.kicad_sch` prints millimetres at 1e-4 mm, so the quantum
  // must be coarser than that or a re-print of the same point could split it in two.
  const PRINTED_PRECISION_MM = 1e-4;
  assert.ok(quantumMm >= 10 * PRINTED_PRECISION_MM, "the quantum is not clear of the printed precision");
  assert.ok(quantumMm <= onSegmentMm, "the quantum is coarser than the tolerance it lives under");
});

test("a value that is not a positive length is REFUSED, naming which one", () => {
  for (const bad of [0, -0.01, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => measureConnectivityTolerance([p(0, 0), p(10, 0)], { onSegmentMm: bad, quantumMm: 0.001 }),
      (e: unknown) =>
        e instanceof ConnectivityToleranceError &&
        e.code === "tolerance-not-a-length" &&
        e.message.includes("onSegmentMm"),
      `onSegmentMm=${String(bad)} was accepted`,
    );
    assert.throws(
      () => measureConnectivityTolerance([p(0, 0), p(10, 0)], { onSegmentMm: 0.01, quantumMm: bad }),
      (e: unknown) =>
        e instanceof ConnectivityToleranceError &&
        e.code === "tolerance-not-a-length" &&
        e.message.includes("quantumMm"),
      `quantumMm=${String(bad)} was accepted`,
    );
  }
  // MUST-NOT-FIRE CONTROL: the authored default over the same points is fine, or the rule is just noise.
  assert.ok(measureConnectivityTolerance([p(0, 0), p(10, 0)], DEFAULT_CONNECTIVITY_TOLERANCE));
});

test("a quantum COARSER than the tolerance is REFUSED — the coarser number would be doing the merging", () => {
  assert.throws(
    () => measureConnectivityTolerance([p(0, 0), p(10, 0)], { onSegmentMm: 0.001, quantumMm: 0.01 }),
    (e: unknown) => e instanceof ConnectivityToleranceError && e.code === "quantum-coarser-than-tolerance",
  );
  // Equality is allowed: nothing is hidden when the two thresholds are the same number.
  assert.ok(measureConnectivityTolerance([p(0, 0), p(10, 0)], { onSegmentMm: 0.01, quantumMm: 0.01 }));
});

test("a tolerance at or above the closest separation the sheet KEEPS APART is REFUSED, and the refusal names both points", () => {
  // Two points one grid step apart — the tightest a well-formed KiCad sheet ever gets.
  const points = [p(0, 0), p(SCHEMATIC_GRID_MM, 0)];
  let err: unknown;
  try {
    measureConnectivityTolerance(points, { onSegmentMm: SCHEMATIC_GRID_MM, quantumMm: 0.001 });
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof ConnectivityToleranceError, "a tolerance equal to the separation was accepted");
  assert.equal(err.code, "tolerance-merges-distinct-points");
  assert.match(err.message, /\(0, 0\)/);
  assert.match(err.message, /\(1\.27, 0\)/);
  assert.match(err.message, /1\.27 mm apart/);

  // Just under the separation is honest and must be ACCEPTED — otherwise the rule is "refuse
  // everything", which is not a policy either.
  const ok = measureConnectivityTolerance(points, {
    onSegmentMm: SCHEMATIC_GRID_MM - 1e-6,
    quantumMm: 0.001,
  });
  assert.equal(ok.closestDistinctMm, SCHEMATIC_GRID_MM);
  assert.equal(ok.distinctPoints, 2);
});

test("points quantization already merged are ONE point, not a zero separation that fails every sheet", () => {
  // 0.1 µm apart: below the 1 µm quantum, so they are two spellings of one node. If they counted as
  // a distinct pair with separation 1e-4, EVERY sheet would be refused.
  const r = measureConnectivityTolerance(
    [p(0, 0), p(1e-4, 0), p(SCHEMATIC_GRID_MM, 0)],
    DEFAULT_CONNECTIVITY_TOLERANCE,
  );
  assert.equal(r.points, 3);
  assert.equal(r.distinctPoints, 2);
  assert.equal(r.closestDistinctMm, SCHEMATIC_GRID_MM);
});

test("the closest pair is EXACT — it is found even when the two points are not x-adjacent", () => {
  // The sweep's break condition is the whole algorithm. A version that compares each point only to
  // its immediate successor in x order gets the right answer on most fixtures by luck, and this is
  // the arrangement where it does not: A and C are 2 mm apart with B sitting between them in x and
  // 10 mm away in y. Measured as a SURVIVED mutation on 2026-09-03 — every other case in this file
  // happened to have an x-adjacent closest pair.
  const A = p(0, 0);
  const B = p(1, 10);
  const C = p(2, 0);
  const r = measureConnectivityTolerance([A, B, C], DEFAULT_CONNECTIVITY_TOLERANCE);
  assert.equal(r.closestDistinctMm, 2);
  // ...and the refusal must be taken at that number, not at the x-adjacent one (10.049875…).
  assert.throws(
    () => measureConnectivityTolerance([A, B, C], { onSegmentMm: 2, quantumMm: 0.001 }),
    (e: unknown) =>
      e instanceof ConnectivityToleranceError && e.code === "tolerance-merges-distinct-points",
    "a tolerance equal to the true closest separation was accepted because the sweep stopped early",
  );
});

test("a sheet with fewer than two distinct points has nothing to merge, and says so with null", () => {
  const r = measureConnectivityTolerance([p(4, 4)], DEFAULT_CONNECTIVITY_TOLERANCE);
  assert.equal(r.closestDistinctMm, null);
  assert.equal(r.distinctPoints, 1);
  assert.equal(r.authored, false);
});

test("the REAL fixture sheet reports its applied policy, and the margin under it", () => {
  const doc = SchDocument.parse(SCH_TEXT);
  const r = computeNetlistAndTolerance(doc).tolerance;
  assert.equal(r.onSegmentMm, DEFAULT_CONNECTIVITY_TOLERANCE.onSegmentMm);
  assert.equal(r.quantumMm, DEFAULT_CONNECTIVITY_TOLERANCE.quantumMm);
  assert.equal(r.authored, false);
  // THE POINT SET IS THE ONE THE DERIVATION USES, counted here by an independent route: every pin the
  // netlist names, plus every label anchor, junction and wire vertex. A report measured over a
  // narrower set (pins only, say) would print a margin that is about a different sheet — and it would
  // still look perfectly reasonable, which is why the count is asserted rather than eyeballed.
  const netlistPins = computeNetlist(doc).nets.reduce((n, net) => n + net.nodes.length, 0);
  const wireVertices = doc
    .wires()
    .filter((w) => !w.bus)
    .reduce((n, w) => n + w.pts.length, 0);
  assert.equal(r.points, netlistPins + doc.labels().length + doc.junctions().length + wireVertices);
  assert.ok(r.points > netlistPins, "the report counted pins only");
  assert.ok(r.distinctPoints > 1, "the fixture sheet has no distinct connection points");
  assert.ok(
    r.closestDistinctMm !== null && r.closestDistinctMm > r.onSegmentMm,
    `the applied tolerance ${r.onSegmentMm} has no margin under ${String(r.closestDistinctMm)}`,
  );
});

test("a caller may AUTHOR the tolerance, and a dishonest one is refused on the real sheet", () => {
  const doc = SchDocument.parse(SCH_TEXT);
  const closest = computeNetlistAndTolerance(doc).tolerance.closestDistinctMm!;

  // Authored and honest: accepted, and reported AS authored.
  const authored = computeNetlistAndTolerance(doc, { onSegmentMm: closest / 2, quantumMm: 0.001 }).tolerance;
  assert.equal(authored.authored, true);
  assert.equal(authored.onSegmentMm, closest / 2);

  // Authored and dishonest: a tolerance wider than the sheet's own closest pair is a MERGE, and the
  // netlist door refuses it rather than quietly returning fewer nets.
  for (const call of [
    () => computeNetlistAndTolerance(doc, { onSegmentMm: closest, quantumMm: 0.001 }),
    () => computeNetlist(doc, { onSegmentMm: closest * 2, quantumMm: 0.001 }),
  ])
    assert.throws(
      call,
      (e: unknown) =>
        e instanceof ConnectivityToleranceError && e.code === "tolerance-merges-distinct-points",
    );
});

test("the default netlist over the real sheet is unchanged by the policy landing", () => {
  // The regression control. Authoring the threshold must not move any net: the numbers are the same
  // numbers, now stated. A netlist that changed here would mean the policy altered the circuit.
  const doc = SchDocument.parse(SCH_TEXT);
  const nets = computeNetlist(doc)
    .nets.map((n) => `${n.name}: ${n.nodes.map((x) => `${x.ref}.${x.pin}`).sort().join(",")}`)
    .sort();
  assert.ok(nets.length > 0);
  assert.deepEqual(
    computeNetlist(doc, DEFAULT_CONNECTIVITY_TOLERANCE)
      .nets.map((n) => `${n.name}: ${n.nodes.map((x) => `${x.ref}.${x.pin}`).sort().join(",")}`)
      .sort(),
    nets,
  );
});
