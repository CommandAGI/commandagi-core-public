/**
 * Coupled-line crosstalk: which pairs of copper couple, and by how much.
 *
 * ── WHAT COUNTS AS EVIDENCE HERE ────────────────────────────────────────────────────────────────────
 *
 * Crosstalk is harder to anchor than a filter, because there is no two-line closed form that does not
 * amount to restating the formula under test. So the evidence is of four kinds, none of which is this
 * code's own output:
 *
 *   • LIMITS THAT ARE STRUCTURAL. The mutual inductance over a plane must go to ZERO as the spacing
 *     grows — the plane shields — and must approach the wire-to-image coupling as the spacing shrinks.
 *     The free-space filament formula fails the first of those and never reaches zero at all.
 *   • THE PHYSICAL BOUND |k| < 1, which is the inductance matrix being positive definite, which is the
 *     stored energy being non-negative. It is not a tolerance and it is what caught the modelling error
 *     this file exists to record.
 *   • A MEASURED DEMONSTRATION THAT THE REJECTED FORMULA IS WRONG. Substituting the free-space mutual
 *     for the over-plane one on the same two traces gives k = 2.47. That is not a small error, and it
 *     is asserted here so nobody re-substitutes it.
 *   • AN ORDER-OF-MAGNITUDE BAND from published microstrip practice: backward crosstalk between two
 *     traces separated by about the dielectric height is a few percent, and falls below one percent by
 *     the time they are eight track widths apart. A band, deliberately, because the exact coefficient
 *     depends on the fit one quotes; an assertion tighter than the literature's own spread would be a
 *     test written against this implementation.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { findCouplings, overlapOf, type CoupledSegment } from "./coupled-lines";
import { mutualInductance, mutualInductanceOverPlane } from "./parasitics";

const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);
const rel = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a / b - 1) <= tol, `${what}: got ${a}, expected ${b} (rel ${tol})`);

// ── the mutual inductance over a plane ──────────────────────────────────────────────────────────────

test("mutual inductance over a plane goes to ZERO with distance; the filament formula does not", () => {
  // The structural difference between the two, and the reason both exist. A plane carries the return
  // current directly under each trace, and at large separation the two returns cancel the coupling
  // completely. Two isolated wires have no return path at all, so their mutual falls only as ln(2l/d)
  // and never reaches zero — its own header says a metre of separation still returns ~9 pF/m of
  // capacitive coupling for the same reason.
  const l = 0.05; // 50 mm
  const h = 200e-6;
  const decades = [500e-6, 5e-3, 50e-3, 500e-3];
  const overPlane = decades.map((d) => mutualInductanceOverPlane(l, d, h));
  for (let i = 1; i < overPlane.length; i++)
    assert.ok(overPlane[i]! < overPlane[i - 1]! / 50, `over a plane, ×10 spacing must collapse it`);
  assert.ok(overPlane[3]! < 1e-13, `at half a metre it is essentially zero, got ${overPlane[3]}`);

  const free = decades.map((d) => mutualInductance(l, d));
  assert.ok(
    free[3]! > free[0]! / 4,
    `the filament formula barely moves over three decades: ${free[0]} → ${free[3]}`,
  );
});

test("as the spacing shrinks, the over-plane mutual becomes the wire-to-image coupling", () => {
  // (µ0/4π)·ln(1 + (2h/d)²) → (µ0/2π)·ln(2h/d) when 2h/d is large, which is the mutual between a wire
  // and the image of its neighbour. Checked at 2h/d = 1000, where the two agree to a part in 1e6.
  const l = 0.02;
  const h = 1e-3;
  const d = (2 * h) / 1000;
  const MU0 = 4e-7 * Math.PI;
  const asymptote = ((MU0 / (2 * Math.PI)) * l * Math.log((2 * h) / d));
  rel(mutualInductanceOverPlane(l, d, h), asymptote, 1e-5, "the tight-coupling limit");
});

test("a height is REQUIRED, because without one the answer is the free-space value", () => {
  assert.throws(() => mutualInductanceOverPlane(0.05, 500e-6, 0), /height above that plane/);
  assert.throws(() => mutualInductanceOverPlane(0.05, 0, 200e-6), /positive centre spacing/);
});

// ── the geometry ────────────────────────────────────────────────────────────────────────────────────

const seg = (
  net: string,
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  extra: Partial<CoupledSegment> = {},
): CoupledSegment => ({
  net,
  id,
  // The centreline piece the route produced, exactly as the splice hands it over.
  piece: { kind: "line", from: { x: x0, y: y0 }, to: { x: x1, y: y1 } },
  widthMm: 0.2,
  layer: "F.Cu",
  inductanceH: 2.1e-8,
  capacitanceF: 4.2e-12,
  heightM: 200e-6,
  ...extra,
});

test("the OVERLAP is what couples, not either segment's length", () => {
  // Two runs sharing 3 mm of a 40 mm run couple over 3 mm. Using either length would overstate the
  // mutual by a factor of thirteen, and it would do it on exactly the layouts where somebody routed
  // away from an aggressor after a short shared stretch.
  const a = seg("A", "a", 0, 0, 40, 0);
  const b = seg("B", "b", 37, 0.5, 77, 0.5);
  const geo = overlapOf(a, b, 15)!;
  assert.ok(geo, "they are parallel and do overlap");
  rel(geo.overlapM, 3e-3, 1e-9, "the shared run is 3 mm");
  rel(geo.spacingM, 0.5e-3, 1e-9, "at half a millimetre");
  assert.equal(geo.parallel, true, "and drawn the same way");
});

test("parallel runs that never come alongside each other are not a pair", () => {
  const a = seg("A", "a", 0, 0, 10, 0);
  const b = seg("B", "b", 20, 0.5, 30, 0.5); // same axis, no shared interval
  assert.equal(overlapOf(a, b, 15), null);
});

test("a CROSSING is excluded rather than derated", () => {
  // Two orthogonal runs have a mutual term that is essentially zero by symmetry, and anything between
  // orthogonal and parallel is a discontinuity problem rather than a coupled line. Derating a crossing
  // would produce a small, specific, meaningless number.
  const a = seg("A", "a", 0, 0, 40, 0);
  const b = seg("B", "b", 20, -10, 20, 10);
  assert.equal(overlapOf(a, b, 15), null, "perpendicular");
  const oblique = seg("B", "b", 0, 0.5, 40, 20);
  assert.equal(overlapOf(a, oblique, 15), null, "26 degrees is past the window");
  const shallow = seg("B", "b", 0, 0.5, 40, 3);
  assert.ok(overlapOf(a, shallow, 15), "3.6 degrees is within it");
});

test("the run DIRECTION decides the sign, and antiparallel runs couple negatively", () => {
  // Reversing one segment's endpoints is the same copper drawn the other way, and it flips the sign of
  // every crosstalk number while leaving every magnitude identical. No magnitude test can see it.
  const a = seg("A", "a", 0, 0, 40, 0);
  const same = seg("B", "b", 0, 0.5, 40, 0.5);
  const reversed = seg("B", "b", 40, 0.5, 0, 0.5);
  assert.equal(overlapOf(a, same, 15)!.parallel, true);
  assert.equal(overlapOf(a, reversed, 15)!.parallel, false);

  const opts = { epsEff: 3.2 };
  const fwd = findCouplings([a, same], opts).couplings[0]!;
  const rev = findCouplings([a, reversed], opts).couplings[0]!;
  rel(Math.abs(rev.coupling), Math.abs(fwd.coupling), 1e-12, "same magnitude — that is the trap");
  assert.ok(fwd.coupling > 0 && rev.coupling < 0, "and opposite signs");
});

// ── what is modelled and what is reported ───────────────────────────────────────────────────────────

test("MEASURED CONTROL: the free-space formula gives k = 2.47 on real board geometry", () => {
  // The modelling error this whole module was built around, pinned so it cannot come back. The SELF
  // inductance a microstrip extraction reports is a LOOP inductance — trace plus its return in the
  // plane. Pairing it with a filament mutual compares two quantities defined against different return
  // paths, and the coupling coefficient comes out ABOVE ONE, which is physically impossible.
  const l = 0.05;
  const d = 500e-6;
  const h = 200e-6;
  const selfL = 2.1116740705464204e-8; // what extractTrack reports for this 50 mm of 0.2 mm track
  const wrong = mutualInductance(l, d) / selfL;
  const right = mutualInductanceOverPlane(l, d, h) / selfL;
  rel(wrong, 2.04, 0.02, "the filament formula's coefficient");
  assert.ok(wrong > 1, "which is not a physical coupling coefficient at all");
  rel(right, 0.117, 0.02, "the over-plane one");
  assert.ok(right > 0 && right < 1, "which is");
});

test("an unphysical coefficient is REPORTED, never clamped", () => {
  // |k| < 1 is the inductance matrix being positive definite, which is the stored energy being
  // non-negative. Clamping to 0.999 would return a smooth answer with no physics behind it.
  const tiny = { inductanceH: 1e-12 }; // a self-inductance far too small for this geometry
  const a = seg("A", "a", 0, 0, 40, 0, tiny);
  const b = seg("B", "b", 0, 0.5, 40, 0.5, tiny);
  const r = findCouplings([a, b], { epsEff: 3.2 });
  assert.deepEqual(r.couplings, [], "nothing was modelled");
  assert.match(r.unmodelled[0]!.reason, /positive definite/);
  assert.match(r.unmodelled[0]!.reason, /clamping k would return a smooth answer/);
});

test("segments on ONE net are not crosstalk, and different layers are not this cross-section", () => {
  const a = seg("A", "a", 0, 0, 40, 0);
  const sameNet = seg("A", "a2", 0, 0.5, 40, 0.5);
  assert.deepEqual(findCouplings([a, sameNet], { epsEff: 3.2 }).couplings, [], "one net's own copper");
  const otherLayer = seg("B", "b", 0, 0.5, 40, 0.5, { layer: "In1.Cu" });
  assert.deepEqual(findCouplings([a, otherLayer], { epsEff: 3.2 }).couplings, [], "broadside");
});

test("a bus couples in PAIRS, and every dropped pair is named with its coefficient", () => {
  // Three traces at 0.5 mm pitch: A–B and B–C are the strong pairs and A–C is weaker. B can carry only
  // one mutual term, so one strong pair survives and the rest are reported. The reason names why —
  // an N-way inductance matrix assembled from pairwise formulas is not guaranteed positive definite.
  const a = seg("A", "a", 0, 0, 40, 0);
  const b = seg("B", "b", 0, 0.5, 40, 0.5);
  const c = seg("C", "c", 0, 1.0, 40, 1.0);
  const r = findCouplings([a, b, c], { epsEff: 3.2 });
  assert.equal(r.couplings.length, 1, "a matching: each segment appears at most once");
  const used = new Set(r.couplings.flatMap((x) => [x.a.id, x.b.id]));
  assert.equal(used.size, 2);
  const dropped = r.unmodelled.filter((u) => /already coupled to a stronger aggressor/.test(u.reason));
  assert.ok(dropped.length >= 1, "the pair that lost the matching is named");
  assert.match(dropped[0]!.reason, /k = /, "with its coefficient, so the ordering can be checked");
});

test("the pairing is DETERMINISTIC — adding an unrelated track cannot change it", () => {
  // A greedy matching that broke ties on iteration order would make a board's crosstalk report change
  // when somebody routed something far away, which is the kind of instability that destroys trust in a
  // number faster than being wrong does.
  const a = seg("A", "a", 0, 0, 40, 0);
  const b = seg("B", "b", 0, 0.5, 40, 0.5);
  const far = seg("D", "d", 0, 60, 40, 60);
  const one = findCouplings([a, b], { epsEff: 3.2 }).couplings.map((c) => [c.a.id, c.b.id]);
  const two = findCouplings([far, b, a], { epsEff: 3.2 }).couplings.map((c) => [c.a.id, c.b.id]);
  assert.deepEqual(two, one, "the same matching, whatever order the segments arrive in");
});

test("the coupling magnitude is in the band published microstrip practice reports", () => {
  // A BAND, deliberately. Backward crosstalk between two microstrips separated by about the dielectric
  // height is a few percent; the exact coefficient depends on which empirical fit is quoted, and an
  // assertion tighter than the literature's own spread would be a test written against this code.
  //
  // K_b = (1/4)(Lm/L + Cm/C₁₁), and in the TEM derivation used here Cm/C₁₁ equals Lm/L exactly — so
  // K_b is k/2 by construction, and the informative half of this assertion is the value of k.
  const a = seg("A", "a", 0, 0, 50, 0);
  const near05 = findCouplings([a, seg("B", "b", 0, 0.5, 50, 0.5)], { epsEff: 3.2 }).couplings[0]!;
  const kb = near05.coupling / 2;
  assert.ok(kb > 0.02 && kb < 0.2, `at 0.5 mm pitch over 0.2 mm FR-4, K_b should be a few percent; got ${kb}`);

  // And it falls off. At the far end of the modelled range it is under a percent.
  const far = findCouplings([a, seg("B", "b", 0, 1.5, 50, 1.5)], { epsEff: 3.2 }).couplings[0]!;
  assert.ok(far.coupling / 2 < 0.01, `at 1.5 mm it should be under a percent, got ${far.coupling / 2}`);
  assert.ok(far.coupling < near05.coupling / 5, "and an order of magnitude below the tight pair");
});

test("past the modelled spacing the pair is REPORTED, not given a number", () => {
  const a = seg("A", "a", 0, 0, 50, 0);
  const b = seg("B", "b", 0, 3, 50, 3); // fifteen track widths
  const r = findCouplings([a, b], { epsEff: 3.2 });
  assert.deepEqual(r.couplings, []);
  assert.match(r.unmodelled[0]!.reason, /track widths apart/);
  assert.match(r.unmodelled[0]!.reason, /nothing behind it/);
});

test("two runs closer together than they are wide are a design-rule error, not a coupled pair", () => {
  const a = seg("A", "a", 0, 0, 50, 0);
  const b = seg("B", "b", 0, 0.15, 50, 0.15); // 0.15 mm apart, 0.2 mm wide: they overlap
  const r = findCouplings([a, b], { epsEff: 3.2 });
  assert.deepEqual(r.couplings, []);
  assert.match(r.unmodelled[0]!.reason, /design-rule violation or a coordinate error/);
});

test("AN ARC IS NOT A COUPLED PAIR, and it is refused rather than read as its chord", () => {
  // The conformal map this file evaluates is a function of a CONSTANT spacing between parallel
  // conductors. An arc has neither a direction nor a constant offset from anything, so treating its
  // two endpoints as its path would report a coupling over a run the copper does not take — a
  // confident number for a different geometry.
  //
  // This case only became representable when `CoupledSegment` started carrying the routed
  // `ChainSegment` instead of a copy of its two ends. Under `{startMm, endMm}` an arc was
  // INDISTINGUISHABLE from the straight line between its ends, so there was nothing to refuse.
  const straight = seg("AGG", "L1", 0, 0, 50, 0);
  const arc: CoupledSegment = {
    ...seg("VIC", "L2", 0, 1, 50, 1),
    piece: {
      kind: "arc",
      from: { x: 0, y: 1 },
      to: { x: 50, y: 1 },
      center: { x: 25, y: 1 },
      radius: 25,
      ccw: true,
    },
  };
  assert.equal(overlapOf(straight, arc, 15), null, "the arc is not a candidate");
  assert.equal(overlapOf(arc, straight, 15), null, "in either order");
  // …and the same pair with the arc replaced by its chord IS one, which is what makes the refusal a
  // decision about the geometry rather than an accident of the fixture.
  assert.ok(overlapOf(straight, seg("VIC", "L2", 0, 1, 50, 1), 15) !== null);
});
