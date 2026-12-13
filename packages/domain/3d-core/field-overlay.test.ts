// (d) — A SOLVED FIELD PROJECTED ONTO A PLANE, and the clamp that would have made it a lie.
//
// The anchors here are deliberately NOT this code:
//
//   • the values are checked against an ANALYTIC field written into the volume — f(x,y,z) = x — so
//     every expected sample is arithmetic on the patch coordinates, computed in the test from the
//     plane frame rather than read back from the implementation;
//   • the out-of-domain refusal carries a POSITIVE CONTROL that measures what `makeGridSampler`
//     actually does outside its grid. If sim-core ever stops clamping, that control fails and this
//     module's central refusal has to be re-argued rather than silently kept;
//   • the under-sampling ratio is checked against the grid spacing and the patch pitch, both of which
//     the test states.

import assert from "node:assert/strict";
import test from "node:test";

import { makeGridSampler, type FieldVolume } from "./field-volume.js";
import { emptyStepReport, type StepReport } from "./step-report.js";
import {
  DerivedAnnotationLayer,
  derivedTrust,
  derivedWarnings,
  fieldRange,
  isDerivedAnnotation,
  surfaceFieldSamples,
} from "./derived-annotations";
import {
  FieldOverlayError,
  fieldRampColor,
  overlayLegend,
  outsideBy,
  patchCorners,
  patchFace,
  planePoint,
  projectFieldOntoPlane,
  sampleFieldOnPlane,
  underSampling,
  volumeBounds,
  volumePatchOnPlane,
  type PlanePatch,
} from "./field-overlay";
import { planeBasis } from "./terminals";
import { newDocument } from "./document";
import type { BoxFeature, DatumPlane, ThreeDDocument } from "./types";

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────────

/** The copper plane a board's top layer sits on: z = 1.6, u = +X, v = +Y. */
const TOP_CU: DatumPlane = {
  id: "cu_top",
  name: "F.Cu",
  origin: [0, 0, 1.6],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

function docWith(...planes: DatumPlane[]): ThreeDDocument {
  return {
    id: "board",
    name: "board",
    units: "mm",
    planes: Object.fromEntries(planes.map((p) => [p.id, p])),
    features: {},
    parameters: {},
    bodyMeta: {},
  };
}

/**
 * A volume whose value at every cell is its own WORLD X. Anything read out of it can therefore be
 * checked against the sample position rather than against this module's own output.
 */
function rampVolume(
  opts?: Partial<{ origin: [number, number, number]; h: number; n: number }>,
): FieldVolume {
  const n = opts?.n ?? 9;
  const h = opts?.h ?? 5;
  // 9 cells of 5 mm from -20 spans -20..20 on every axis: a 40 mm cube around the board origin.
  const origin = opts?.origin ?? ([-20, -20, -20] as [number, number, number]);
  const data = new Float32Array(n * n * n);
  for (let k = 0; k < n; k++)
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) data[i + n * (j + n * k)] = origin[0] + i * h;
  return { dims: [n, n, n], origin, spacing: [h, h, h], data };
}

/**
 * A volume with a DIFFERENT extent, spacing and origin on every axis, whose value at each node is
 * `x + 10y + 100z` — its own world position, weighted so no two axes can be swapped without changing
 * the number.
 *
 * `rampVolume` above is a perfect cube with a symmetric origin and `f = x`, which constrains ONE axis:
 * a sampler reading `(x, z, y)` instead of `(x, y, z)` produces identical output on it, and a mutation
 * that did exactly that survived the whole suite. Nothing here is symmetric in any pair of axes.
 */
function skewVolume(): FieldVolume {
  const dims: [number, number, number] = [9, 7, 5];
  const origin: [number, number, number] = [-7, -3, -1];
  const spacing: [number, number, number] = [2, 3, 0.5];
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  for (let k = 0; k < dims[2]; k++)
    for (let j = 0; j < dims[1]; j++)
      for (let i = 0; i < dims[0]; i++)
        data[i + dims[0] * (j + dims[1] * k)] =
          origin[0] +
          i * spacing[0] +
          10 * (origin[1] + j * spacing[1]) +
          100 * (origin[2] + k * spacing[2]);
  return { dims, origin, spacing, data };
}

function converged(): StepReport {
  const r = emptyStepReport(0.01);
  r.advanced = 0.01;
  r.solvers = ["thermal"];
  return r;
}

function nonConverged(): StepReport {
  const r = converged();
  r.degradations.push({
    code: "solve-not-converged",
    detail: "residual 3.1e-2 after 200 sweeps",
    severity: "approximation",
    solver: "thermal",
  });
  return r;
}

/** `assert.throws` returns nothing, so the error has to be caught to read its sentence. */
function caught<E extends Error>(fn: () => unknown): E {
  try {
    fn();
  } catch (err) {
    return err as E;
  }
  throw new Error("expected a refusal and got none");
}

const PATCH: PlanePatch = { uMin: -10, uMax: 10, vMin: -10, vMax: 10, nu: 5, nv: 5 };
const KELVIN = { name: "temperature", unit: "K" };

// ── The plane frame ─────────────────────────────────────────────────────────────────────────────────

test("a patch's corners are the plane's own (u,v) frame, in W11's declared order", () => {
  const [c00, c10, c01, c11] = patchCorners(TOP_CU, PATCH);
  // v = n x u = [0,0,1] x [1,0,0] = [0,1,0], so (u,v) is (x,y) at z = 1.6.
  assert.deepEqual(c00, [-10, -10, 1.6]);
  assert.deepEqual(c10, [10, -10, 1.6]);
  assert.deepEqual(c01, [-10, 10, 1.6]);
  assert.deepEqual(c11, [10, 10, 1.6]);
});

test("the face a patch stands for declares the plane's normal, so W11 can hold samples to it", () => {
  const face = patchFace(TOP_CU, "cu_top", PATCH);
  assert.equal(face.kind, "face");
  assert.equal(face.feature, "cu_top");
  assert.deepEqual(face.signature.normal, [0, 0, 1]);
  assert.deepEqual(face.signature.point, [0, 0, 1.6]);
  assert.equal(face.signature.area, 400);
});

test("a rotated plane's patch stays IN that plane — the frame is used, not world XY", () => {
  const side: DatumPlane = {
    id: "side",
    name: "side",
    origin: [3, 0, 0],
    normal: [1, 0, 0],
    xAxis: [0, 1, 0],
  };
  for (const [u, v] of [
    [0, 0],
    [4, -2],
    [-1, 7],
  ] as const) {
    const p = planePoint(side, u, v);
    assert.equal(
      p[0],
      3,
      `every point of a plane with normal +X has x = 3; (${u},${v}) gave ${p[0]}`,
    );
  }
});

// ── The values are the field, checked against the analytic ramp ────────────────────────────────────

test("every sample reads the field at its own position — checked against f(x,y,z) = x", () => {
  const doc = docWith(TOP_CU);
  const { field } = sampleFieldOnPlane({
    doc,
    plane: "cu_top",
    patch: PATCH,
    volume: rampVolume(),
    quantity: KELVIN,
  });
  const samples = surfaceFieldSamples(field);
  assert.equal(samples.length, 25);
  for (const s of samples) {
    // The ramp is exactly linear in x and the sampler is trilinear, so interpolation is exact here.
    assert.ok(
      Math.abs(s.value - s.at[0]) < 1e-4,
      `sample at [${s.at}] read ${s.value}, and the field at that point is ${s.at[0]}`,
    );
  }
  assert.deepEqual(fieldRange(field), { min: -10, max: 10 });
});

test("THE SAMPLER READS (x, y, z) IN THAT ORDER — anchored on a field of all three", () => {
  // f = x + 10y + 100z on a volume that is 9x7x5 cells of 2 / 3 / 0.5 mm from (-7, -3, -1). No pair of
  // axes can be exchanged without changing every number, and the expected value is arithmetic on the
  // sample's own world position rather than anything this module returned.
  const plane: DatumPlane = {
    id: "z_half",
    name: "z = 0.5",
    origin: [0, 0, 0.5],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
  };
  const { field } = sampleFieldOnPlane({
    doc: docWith(plane),
    plane: "z_half",
    patch: { uMin: -6, uMax: 8, vMin: -2, vMax: 14, nu: 4, nv: 3 },
    volume: skewVolume(),
    quantity: KELVIN,
  });
  const samples = surfaceFieldSamples(field);
  assert.equal(samples.length, 12);
  for (const s of samples) {
    const expected = s.at[0] + 10 * s.at[1] + 100 * s.at[2];
    assert.ok(
      Math.abs(s.value - expected) < 1e-3,
      `sample at [${s.at}] read ${s.value}; f(x,y,z) = x + 10y + 100z is ${expected} there`,
    );
  }
});

test("row-major order: v is the outer index, so the lattice is not transposed", () => {
  const doc = docWith(TOP_CU);
  const { field } = sampleFieldOnPlane({
    doc,
    plane: "cu_top",
    patch: { uMin: -10, uMax: 10, vMin: -10, vMax: 10, nu: 3, nv: 3 },
    volume: rampVolume(),
    quantity: KELVIN,
  });
  // With f = x and u = +X, each ROW of the lattice repeats the same three values.
  assert.deepEqual([...field.values], [-10, 0, 10, -10, 0, 10, -10, 0, 10]);
});

// ── The refusal this module exists for ─────────────────────────────────────────────────────────────

test("POSITIVE CONTROL — sim-core's sampler really does clamp outside its grid, silently", () => {
  const volume = rampVolume();
  const sample = makeGridSampler(volume);
  const { max } = volumeBounds(volume);
  assert.equal(max[0], 20, "the ramp volume spans x = -20..20");
  // 1000 mm beyond the domain reads the boundary cell's value and reports nothing about it.
  assert.equal(sample(1020, 0, 0), sample(20, 0, 0));
  assert.equal(sample(1020, 0, 0), 20);
  // If this ever fails, the refusal below is guarding a hazard that no longer exists — re-derive it.
});

test("a patch that leaves the solved domain is REFUSED, naming how far outside", () => {
  const doc = docWith(TOP_CU);
  const volume = rampVolume();
  const err = caught<FieldOverlayError>(() =>
    sampleFieldOnPlane({
      doc,
      plane: "cu_top",
      // The domain is x,y,z = -20..20; a 100 mm board around the origin leaves it in every direction.
      patch: { uMin: -50, uMax: 50, vMin: -50, vMax: 50, nu: 5, nv: 5 },
      volume,
      quantity: KELVIN,
    }),
  );
  assert.ok(err instanceof FieldOverlayError);
  assert.match(err.message, /outside the solved domain/);
  assert.match(err.message, /30\.000mm/, "the first refused corner is 30mm past x = -20");
  assert.match(err.message, /CLAMPS/);
});

test("AN OVERHANG SMALLER THAN ONE GRID CELL IS STILL REFUSED — the threshold is zero", () => {
  // The refusal exists because the sampler CLAMPS, and a clamp is a lie at any distance: half a cell
  // past the boundary renders as a smooth continuation of the edge value exactly as thirty millimetres
  // does. The only defensible threshold is 0, and this is the fixture that says so — the suite's other
  // overhang is 30 mm against a 5 mm grid, which cannot tell "refuses any overhang" from "refuses more
  // than one cell of it".
  const doc = docWith(TOP_CU);
  const volume = rampVolume(); // -20..20 on every axis, 5 mm cells
  const err = caught<FieldOverlayError>(() =>
    sampleFieldOnPlane({
      doc,
      plane: "cu_top",
      // 0.5 mm past x = -20: a TENTH of a cell.
      patch: { uMin: -20.5, uMax: 20, vMin: -20, vMax: 20, nu: 5, nv: 5 },
      volume,
      quantity: KELVIN,
    }),
  );
  assert.ok(err instanceof FieldOverlayError);
  assert.match(err.message, /0\.500mm outside the solved domain/);
});

test("THE OUT-OF-DOMAIN THRESHOLD IS ZERO — a MICRON of overhang is refused, not a fraction of a cell", () => {
  // The 0.5 mm fixture above is a TENTH of a cell, so it cannot tell "the threshold is zero" from
  // "the threshold is a twentieth of a cell": a mutation replacing `worstOutside > 0` with
  // `worstOutside > min(spacing) / 20` (0.25 mm here) passed the whole suite. The refusal exists
  // because the sampler CLAMPS, and a clamp is a lie at any distance — so the fixture has to be a
  // distance no fraction of a 5 mm cell can be confused with.
  //
  // 1e-6 mm is a nanometre: nine orders of magnitude above the double-precision noise floor at these
  // coordinates (eps(20) ≈ 3.6e-15) and six below the smallest cell fraction anyone would write.
  const doc = docWith(TOP_CU);
  const volume = rampVolume(); // -20..20 on every axis, 5 mm cells
  const err = caught<FieldOverlayError>(() =>
    sampleFieldOnPlane({
      doc,
      plane: "cu_top",
      patch: { uMin: -20.000001, uMax: 20, vMin: -20, vMax: 20, nu: 5, nv: 5 },
      volume,
      quantity: KELVIN,
    }),
  );
  assert.ok(err instanceof FieldOverlayError, "a nanometre of overhang must still be refused");
  assert.match(err.message, /outside the solved domain/);
  // …and the sentence SAYS the nanometre rather than printing it as "0.000mm", which reads as a
  // contradiction and invites giving the comparison slack so that "0.000" stops appearing.
  assert.match(err.message, /1\.00e-6mm outside/);
  // POSITIVE CONTROL: the same patch pulled INSIDE is accepted, so the refusal above is the overhang
  // and not some other property of this fixture. (Both bounds move: a patch whose far corner lands on
  // the boundary EXACTLY is not reachable in floating point — `uMin + (uMax-uMin)·i/(nu-1)` lands a
  // few ulps out — and a threshold of zero refuses those few ulps too, correctly.)
  const { field } = sampleFieldOnPlane({
    doc,
    plane: "cu_top",
    patch: { uMin: -19.999999, uMax: 19.999999, vMin: -19.999999, vMax: 19.999999, nu: 5, nv: 5 },
    volume,
    quantity: KELVIN,
  });
  assert.equal(field.values.length, 25);
  // …and `outsideBy` itself reports that nanometre rather than rounding it to nothing.
  assert.ok(outsideBy(volume, [-20.000001, 0, 0]) > 0);
  assert.ok(Math.abs(outsideBy(volume, [-20.000001, 0, 0]) - 1e-6) < 1e-12);
});

test("outsideBy is 0 inside and the true overhang outside — on every axis", () => {
  const v = rampVolume();
  assert.equal(outsideBy(v, [0, 0, 0]), 0);
  assert.equal(outsideBy(v, [-20, -20, -20]), 0, "the domain includes its own corner");
  assert.equal(outsideBy(v, [20, 20, 20]), 0);
  assert.equal(outsideBy(v, [-22, 0, 0]), 2);
  assert.equal(outsideBy(v, [0, 26, 0]), 6);
  assert.equal(outsideBy(v, [0, 0, 21]), 1);
});

test("a plane that is gone is a refusal, not an overlay floating at remembered coordinates", () => {
  const err = caught<FieldOverlayError>(() =>
    sampleFieldOnPlane({
      doc: docWith(TOP_CU),
      plane: "cu_inner_1",
      patch: PATCH,
      volume: rampVolume(),
      quantity: KELVIN,
    }),
  );
  assert.ok(err instanceof FieldOverlayError);
  assert.match(err.message, /name a plane "cu_inner_1"/);
});

test("a REBUILD's resolved datums are consulted before doc.planes — W4's layer planes are features", () => {
  // A copper layer plane generated by `generateLayerPlanes` is a `datumPlane` FEATURE and is not in
  // `doc.planes` at all; it exists only in the rebuild's `datums`. Without that precedence a board's
  // own layers would be unaddressable and every PCB heatmap would refuse.
  const inner: DatumPlane = {
    id: "cu_in1",
    name: "In1.Cu",
    origin: [0, 0, 0.8],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
  };
  const { field } = sampleFieldOnPlane({
    doc: docWith(TOP_CU),
    plane: "cu_in1",
    datums: { cu_in1: inner },
    patch: { uMin: -5, uMax: 5, vMin: -5, vMax: 5, nu: 3, nv: 3 },
    volume: rampVolume(),
    quantity: KELVIN,
  });
  assert.equal(field.faces[0]!.feature, "cu_in1");
  assert.deepEqual(field.faces[0]!.signature.point, [0, 0, 0.8]);
});

test("the legend is MEASURED from the samples and shares W11's single trust derivation", () => {
  const overlay = projectFieldOntoPlane({
    id: "leg",
    producer: "thermal",
    doc: docWith(TOP_CU),
    plane: "cu_top",
    patch: PATCH,
    volume: rampVolume(),
    quantity: KELVIN,
    report: nonConverged(),
  });
  const legend = overlayLegend(overlay);
  assert.equal(legend.title, "temperature (K)");
  assert.deepEqual(
    [legend.min, legend.max],
    [-10, 10],
    "the range is the samples', not a declaration",
  );
  assert.equal(legend.trust, derivedTrust(overlay), "one derivation, not two");
  assert.ok(legend.warnings.some((w) => /did not converge/.test(w)));
});

test("the ramp is clamped and total over a non-finite t", () => {
  assert.notDeepEqual(fieldRampColor(0), fieldRampColor(1));
  assert.deepEqual(fieldRampColor(-5), fieldRampColor(0), "below the range clamps to the bottom");
  assert.deepEqual(fieldRampColor(5), fieldRampColor(1), "above the range clamps to the top");
  assert.deepEqual(
    fieldRampColor(Number.NaN),
    fieldRampColor(0),
    "a NaN never yields a NaN colour",
  );
  for (const c of [0, 0.25, 0.5, 0.75, 1].map((t) => fieldRampColor(t)))
    for (const ch of c) assert.ok(ch >= 0 && ch <= 1, `channel ${ch} is outside [0,1]`);
});

test("THE RAMP IS MONOTONE IN LUMINANCE — the whole ramp, under the coefficients a display uses", () => {
  // The claim in the source is that a greyscale print and a colour screen ORDER THE VALUES THE SAME
  // WAY. The predecessor of this ramp stated it and did not have it: recomputed under Rec.709 its
  // luminance peaked at t = 0.65 and fell away, 35 of these 101 samples went DOWN, and the hottest
  // sample was greyscale-indistinguishable from t = 0.08. The test that was supposed to guard it
  // asserted `L(0.5) > L(0)` — one point inside a window wide enough to hold the defect.
  //
  // The anchor is NOT this code: the coefficients are ITU-R BT.709-6 §3 and the stops are viridis,
  // whose published design brief is monotonically increasing lightness.
  const lum = (c: [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const ls = Array.from({ length: 101 }, (_, i) => lum(fieldRampColor(i / 100)));
  for (let i = 1; i < ls.length; i++)
    assert.ok(
      ls[i]! > ls[i - 1]!,
      `luminance fell between t = ${(i - 1) / 100} (${ls[i - 1]}) and t = ${i / 100} (${ls[i]})`,
    );
  // And the ends are far enough apart that the ORDER survives being printed: the hottest sample must
  // not be confusable with any cold one, which is precisely what the old ramp failed.
  assert.ok(ls[100]! - ls[0]! > 0.7, `the ramp spans only ${ls[100]! - ls[0]!} of luminance`);
  const top = ls[100]!;
  for (let i = 0; i < 90; i++)
    assert.ok(top - ls[i]! > 0.05, `t = ${i / 100} is greyscale-confusable with the maximum`);
});

test("a degenerate patch is refused — every sample would land on one line", () => {
  const doc = docWith(TOP_CU);
  for (const patch of [
    { uMin: 0, uMax: 0, vMin: -10, vMax: 10, nu: 5, nv: 5 },
    { uMin: -10, uMax: 10, vMin: 4, vMax: 4, nu: 5, nv: 5 },
  ] as PlanePatch[])
    assert.throws(
      () =>
        sampleFieldOnPlane({ doc, plane: "cu_top", patch, volume: rampVolume(), quantity: KELVIN }),
      /has no area/,
    );
  assert.throws(
    () =>
      sampleFieldOnPlane({
        doc,
        plane: "cu_top",
        patch: { ...PATCH, nu: 1 },
        volume: rampVolume(),
        quantity: KELVIN,
      }),
    /at least a 2x2 lattice/,
  );
});

// ── Under-sampling is REPORTED, not refused ────────────────────────────────────────────────────────

test("a lattice coarser than the grid it samples says so on the overlay", () => {
  const doc = docWith(TOP_CU);
  const volume = rampVolume({ h: 1, n: 41, origin: [-20, -20, -20] });
  // 40 mm across 3 samples is a 20 mm pitch over a 1 mm grid: 20x coarser.
  const patch: PlanePatch = { uMin: -20, uMax: 20, vMin: -20, vMax: 20, nu: 3, nv: 3 };
  const under = underSampling(patch, volume, TOP_CU);
  assert.ok(under);
  assert.equal(under.pitchMm, 20);
  assert.equal(under.cellMm, 1);
  assert.equal(under.ratio, 20);

  const overlay = projectFieldOntoPlane({
    id: "o1",
    producer: "thermal",
    doc,
    plane: "cu_top",
    patch,
    volume,
    quantity: KELVIN,
    report: converged(),
  });
  assert.match(overlay.text ?? "", /20\.0x coarser/);
  assert.match(overlay.text ?? "", /finer than the sample pitch is not in this picture/);
});

test("a lattice at least as fine as the grid reports nothing — the notice is not decoration", () => {
  const volume = rampVolume({ h: 5, n: 9 });
  assert.equal(
    underSampling({ uMin: 0, uMax: 20, vMin: 0, vMax: 20, nu: 5, nv: 5 }, volume, TOP_CU),
    null,
  );
  const overlay = projectFieldOntoPlane({
    id: "o2",
    producer: "thermal",
    doc: docWith(TOP_CU),
    plane: "cu_top",
    patch: { uMin: 0, uMax: 20, vMin: 0, vMax: 20, nu: 5, nv: 5 },
    volume,
    quantity: KELVIN,
    report: converged(),
    text: "steady state",
  });
  assert.equal(overlay.text, "steady state");
});

test("THE UNDER-SAMPLING THRESHOLD IS 1, not a band — a 2% coarse lattice already says so", () => {
  // The suite's other two fixtures sit at ratio exactly 1 (silent) and 20 (reported), which leaves
  // everything between them unstated: a mutation moving the threshold to 5 passed. 20.4 mm across 5
  // samples is a 5.1 mm pitch over a 5 mm grid — 1.02x, the smallest coarseness there is.
  const volume = rampVolume({ h: 5, n: 9 });
  const patch: PlanePatch = { uMin: -10.2, uMax: 10.2, vMin: -10, vMax: 10, nu: 5, nv: 5 };
  const under = underSampling(patch, volume, TOP_CU);
  assert.ok(under, "a lattice 2% coarser than the grid has already dropped some of it");
  assert.ok(Math.abs(under.ratio - 1.02) < 1e-9, `ratio was ${under?.ratio}`);
  assert.equal(under.cellMm, 5);
  // …and the overlay carries it, so the 2% case is not merely computed.
  const overlay = projectFieldOntoPlane({
    id: "u1",
    producer: "thermal",
    doc: docWith(TOP_CU),
    plane: "cu_top",
    patch,
    volume,
    quantity: KELVIN,
    report: converged(),
  });
  assert.match(overlay.text ?? "", /1\.0x coarser/);
});

test("AN ANISOTROPIC SOLVE IS JUDGED BY THE CELLS THE PLANE RUNS ALONG, not by every axis", () => {
  // Every other fixture in this file is ISOTROPIC (`spacing: [h,h,h]`), so which axis the notice
  // measures against was never exercised at all. A real PCB solve is not: it refines through the
  // copper and not across the board.
  const dims: [number, number, number] = [11, 11, 5];
  const spacing: [number, number, number] = [4, 1, 0.05];
  const origin: [number, number, number] = [-20, -5, 1.5];
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  const volume: FieldVolume = { dims, origin, spacing, data };

  // u = +X (4 mm cells), v = +Y (1 mm cells), and z — 0.05 mm, the finest axis in the whole volume —
  // is the plane's NORMAL and contributes nothing to a picture of this plane.
  const patch: PlanePatch = { uMin: -20, uMax: 20, vMin: -5, vMax: 5, nu: 11, nv: 11 };
  const under = underSampling(patch, volume, TOP_CU);
  assert.ok(under, "a 4 mm pitch over 1 mm in-plane cells is coarse and must say so");
  assert.equal(under.cellMm, 1, "the finest IN-PLANE cell, not the 0.05 mm through-copper one");
  assert.equal(under.ratio, 4);

  // The same volume through a plane whose frame DOES run along z sees the 0.05 mm cells.
  const side: DatumPlane = {
    id: "side",
    name: "side",
    origin: [0, 0, 1.6],
    normal: [0, 1, 0],
    xAxis: [1, 0, 0],
  };
  const acrossZ = underSampling(patch, volume, side);
  assert.ok(acrossZ);
  assert.equal(acrossZ.cellMm, 0.05, "u = +X and v = -Z, so z IS in this picture");
});

test("A TILTED PLANE COUNTS EVERY AXIS ITS FRAME RUNS ALONG — the oblique ones are in the picture", () => {
  // `inPlaneCell` tests each axis for a frame component `> 1e-9`, and its docstring spends a paragraph
  // justifying that branch for a TILTED plane. Both anisotropic fixtures above are AXIS-ALIGNED, so
  // that branch was never exercised: widening the test from 1e-9 to 0.9 — which drops every oblique
  // axis — passed the whole suite. This is the fixture where an axis contributes 0.707 of itself.
  //
  // 45° about +Y: u = (X - Z)/√2, n = (X + Z)/√2, so v = n × u = +Y. The frame runs along ALL THREE
  // axes, and structure along x and z appears in this slice — half a cell of it per unit, which is why
  // "has a component on" and not "is aligned with" is the honest bound.
  const r = Math.SQRT1_2;
  const tilted: DatumPlane = {
    id: "tilt",
    name: "45° bevel",
    origin: [0, 0, 0],
    normal: [r, 0, r],
    xAxis: [r, 0, -r],
  };
  const { u, v } = planeBasis(tilted);
  assert.ok(Math.abs(Math.abs(u[0]!) - r) < 1e-12 && Math.abs(Math.abs(u[2]!) - r) < 1e-12);
  assert.ok(Math.abs(Math.abs(v[1]!) - 1) < 1e-12, "v is +Y — so y is in the picture outright");

  // z is the FINEST axis (0.05 mm) and the plane runs obliquely along it, so it is the answer.
  const dims: [number, number, number] = [11, 11, 5];
  const spacing: [number, number, number] = [4, 1, 0.05];
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  const volume: FieldVolume = { dims, origin: [-20, -5, -0.1], spacing, data };
  const patch: PlanePatch = { uMin: -20, uMax: 20, vMin: -5, vMax: 5, nu: 11, nv: 11 };
  const under = underSampling(patch, volume, tilted);
  assert.ok(under, "a 4 mm pitch over 0.05 mm cells is coarse and must say so");
  assert.equal(under.cellMm, 0.05, "the oblique z axis counts — dropping it reports 1 mm and lies");
  assert.equal(under.ratio, 80);

  // POSITIVE CONTROL for the fixture: the SAME volume through the axis-aligned plane whose frame has
  // no z component at all reports 1 mm, so 0.05 above is the tilt and not the volume.
  assert.equal(underSampling(patch, volume, TOP_CU)!.cellMm, 1);
});

test("a plane with no frame is refused — a patch on it is a line drawn as a rectangle", () => {
  const flat: DatumPlane = {
    id: "flat",
    name: "degenerate",
    origin: [0, 0, 0],
    normal: [0, 0, 0],
    xAxis: [1, 0, 0],
  };
  const err = caught<FieldOverlayError>(() =>
    sampleFieldOnPlane({
      doc: docWith(flat),
      plane: "flat",
      patch: PATCH,
      volume: rampVolume(),
      quantity: KELVIN,
    }),
  );
  assert.ok(err instanceof FieldOverlayError);
  assert.match(err.message, /not spanned by a unit frame/);
});

// ── The overlay is a W11 derived annotation, with W11's honesty ────────────────────────────────────

test("the overlay is a branded derived annotation anchored to a FIELD, not a point", () => {
  const overlay = projectFieldOntoPlane({
    id: "o3",
    producer: "thermal",
    doc: docWith(TOP_CU),
    plane: "cu_top",
    patch: PATCH,
    volume: rampVolume(),
    quantity: KELVIN,
    report: converged(),
  });
  assert.ok(isDerivedAnnotation(overlay));
  assert.equal(overlay.type, "derivedFieldOverlay");
  assert.equal(overlay.field.quantity.unit, "K");
  assert.equal(derivedTrust(overlay), "trusted");
  // And it cannot survive a file: JSON drops the brand.
  assert.equal(isDerivedAnnotation(JSON.parse(JSON.stringify(overlay))), false);
});

test("AN OVERLAY FROM A NON-CONVERGED SOLVE SAYS SO — there is no parameter that could hide it", () => {
  const overlay = projectFieldOntoPlane({
    id: "o4",
    producer: "thermal",
    doc: docWith(TOP_CU),
    plane: "cu_top",
    patch: PATCH,
    volume: rampVolume(),
    quantity: KELVIN,
    report: nonConverged(),
    severity: "info", // asked for the quietest badge there is
  });
  assert.equal(overlay.provenance.kind, "solved");
  assert.equal(overlay.provenance.kind === "solved" && overlay.provenance.converged, false);
  assert.equal(derivedTrust(overlay), "unreliable");
  assert.equal(overlay.severity, "error", "the requested severity is FLOORED by the trust");
  assert.ok(derivedWarnings(overlay).some((w) => /did not converge/.test(w)));
});

test("a report in which no solver ran cannot produce an overlay at all", () => {
  assert.throws(
    () =>
      projectFieldOntoPlane({
        id: "o5",
        producer: "thermal",
        doc: docWith(TOP_CU),
        plane: "cu_top",
        patch: PATCH,
        volume: rampVolume(),
        quantity: KELVIN,
        report: emptyStepReport(0.01),
      }),
    /names no solver/,
  );
});

test("a volume carrying NaN is refused rather than normalised to a clean uniform ramp", () => {
  const volume = rampVolume();
  // The cell the patch centre (0, 0, 1.6) interpolates from: i = j = k = 4 in a 9^3 grid.
  volume.data[4 + 9 * (4 + 9 * 4)] = Number.NaN;
  assert.throws(
    () =>
      sampleFieldOnPlane({
        doc: docWith(TOP_CU),
        plane: "cu_top",
        patch: { uMin: -5, uMax: 5, vMin: -5, vMax: 5, nu: 3, nv: 3 },
        volume,
        quantity: KELVIN,
      }),
    /non-finite/,
  );
});

// ── (d) END TO END: the producer's output actually REACHES W11's layer ─────────────────────────────
//
// Every test above stops at `projectFieldOntoPlane`'s return value, and every mutation in the (d) block
// targets this module alone. That left the COMPOSITION — project, then publish — with no coverage at
// all, and the composition is what surface (d) is: `SimPanel` calls exactly these two functions in
// sequence, so an overlay this module builds happily and W11 refuses is an overlay no user ever sees.

/** `newDocument()` plus one solid — the document a user has after drawing one box, and no more. */
function boxDocument(): ThreeDDocument {
  const box: BoxFeature = {
    id: "box1",
    name: "Box",
    type: "box",
    center: [0, 0, 0],
    size: [20, 20, 4],
    operation: "new",
  };
  const doc = newDocument();
  return { ...doc, features: { box1: box } };
}

test("A HEATMAP PUBLISHES ONTO A BUILTIN PLANE — the only planes a fresh document has", () => {
  // `newDocument()` gives every document `plane_xy` / `plane_xz` / `plane_yz`, and NO datumPlane
  // feature. They are entries of `doc.planes`, not features, so an anchor naming one is outside any
  // producer's feature closure — which refused every overlay on a mechanical part with
  // `Annotation … is anchored to feature plane_xy, which is not in sim.thermal's input closure`.
  const doc = boxDocument();
  const volume = rampVolume();
  const layer = new DerivedAnnotationLayer();
  const producer = {
    id: "sim.thermal",
    label: "Thermal",
    inputs: Object.keys(doc.features).sort(),
  };
  const overlay = projectFieldOntoPlane({
    id: "sim.thermal.plane_xy",
    producer: "sim.thermal",
    doc,
    plane: "plane_xy",
    patch: volumePatchOnPlane(doc.planes!["plane_xy"]!, volume),
    volume,
    quantity: KELVIN,
    report: converged(),
  });
  layer.publish(doc, producer, [overlay]);
  const read = layer.read(doc, "sim.thermal");
  assert.equal(read?.status, "fresh");
  assert.equal(read?.status === "fresh" && read.annotations.length, 1);
});

test("…and it DIES when that plane moves — accepting a plane ref did not cost the dependency edge", () => {
  const doc = boxDocument();
  const volume = rampVolume();
  const layer = new DerivedAnnotationLayer();
  const producer = { id: "sim.thermal", label: "Thermal", inputs: ["box1"] };
  layer.publish(doc, producer, [
    projectFieldOntoPlane({
      id: "sim.thermal.plane_xy",
      producer: "sim.thermal",
      doc,
      plane: "plane_xy",
      patch: volumePatchOnPlane(doc.planes!["plane_xy"]!, volume),
      volume,
      quantity: KELVIN,
      report: converged(),
    }),
  ]);
  assert.equal(layer.read(doc, "sim.thermal")?.status, "fresh");

  // `box1` never moves; the PLANE the heatmap is drawn on does. No feature of the closure changed, so
  // this is stale only because the plane ref is digested.
  const moved: ThreeDDocument = {
    ...doc,
    planes: { ...doc.planes, plane_xy: { ...doc.planes!["plane_xy"]!, origin: [0, 0, 3] } },
  };
  const read = layer.read(moved, "sim.thermal");
  assert.equal(read?.status, "stale");
  assert.deepEqual(read?.status === "stale" ? [...read.changed.planes] : [], ["plane_xy"]);
});

test("an anchor naming NEITHER a closure feature nor a plane is still refused by name", () => {
  const doc = boxDocument();
  const volume = rampVolume();
  const layer = new DerivedAnnotationLayer();
  const overlay = projectFieldOntoPlane({
    id: "sim.thermal.plane_xy",
    producer: "sim.thermal",
    doc,
    plane: "plane_xy",
    patch: volumePatchOnPlane(doc.planes!["plane_xy"]!, volume),
    volume,
    quantity: KELVIN,
    report: converged(),
  });
  // The same overlay against a document that does NOT hold `plane_xy` at all.
  const stripped: ThreeDDocument = { ...doc, planes: {} };
  assert.throws(
    () => layer.publish(stripped, { id: "sim.thermal", label: "T", inputs: ["box1"] }, [overlay]),
    /neither a plane of this document nor in sim\.thermal's input closure/,
  );
});

test("volumePatchOnPlane spans the solved box's cross-section on an axis-aligned plane", () => {
  const volume = rampVolume(); // -20..20 on every axis, 5 mm cells
  const patch = volumePatchOnPlane(TOP_CU, volume);
  assert.deepEqual(
    [patch.uMin, patch.uMax, patch.vMin, patch.vMax],
    [-20, 20, -20, 20],
    "the plane's u/v are world X/Y, so the rectangle is the box's own extent",
  );
  // 40 mm of 5 mm cells is 9 samples per axis — the lattice that resolves the grid exactly.
  assert.deepEqual([patch.nu, patch.nv], [9, 9]);
  // …and it is inside the domain by construction, so it does not refuse.
  const { field, underSampled } = sampleFieldOnPlane({
    doc: docWith(TOP_CU),
    plane: "cu_top",
    patch,
    volume,
    quantity: KELVIN,
  });
  assert.equal(underSampled, null, "a patch at the grid pitch carries no under-sampling notice");
  assert.equal(field.values.length, 81);
});

test("volumePatchOnPlane's lattice is capped, and the cap is REPORTED as under-sampling", () => {
  const volume = rampVolume({ h: 0.1, n: 41, origin: [-2, -2, -2] }); // 4 mm box, 0.1 mm cells
  const patch = volumePatchOnPlane(TOP_CU, volume, 8);
  assert.deepEqual([patch.nu, patch.nv], [8, 8], "the rendering budget bounds the lattice");
  const under = underSampling(patch, volume, TOP_CU);
  assert.ok(under, "a budgeted lattice under-samples, and says so rather than hiding it");
  assert.ok(under.ratio > 1);
});
