// THE INTRINSIC GEOMETRY, held to published closed forms rather than to its own output.
//
// Every expectation in this file is written down from somewhere that is not this code: Gauss–Bonnet
// (∫K dA = 4π over a sphere, 2π(1 − cos θ) over a cap of half-angle θ), the standard curvature of a
// torus of revolution, the area of a cylinder and of a spherical zone (Archimedes). A test written
// from what the implementation currently prints would lock the bug in; these disagree with the code
// if the code is wrong.

import { strict as assert } from "node:assert";
import test from "node:test";
import {
  DEVELOPABLE_TOLERANCE,
  areaElement,
  firstFundamentalForm,
  gaussianCurvature,
  invertSurface,
  isDevelopable,
  orthonormalFrame,
  patchArea,
  surfaceNormal,
  surfacePoint,
  totalAbsoluteCurvature,
  v3,
} from "./surface";
import type {
  ConicalSurface,
  CylindricalSurface,
  PlanarSurface,
  SphericalSurface,
  ToroidalSurface,
} from "./surface";

const FRAME = orthonormalFrame([0, 0, 0], [0, 0, 1], [1, 0, 0]);

const plane: PlanarSurface = { kind: "plane", ...FRAME };
const cylinder: CylindricalSurface = { kind: "cylinder", ...FRAME, radius: 8 };
const cone: ConicalSurface = { kind: "cone", ...FRAME, radius: 5, halfAngle: Math.PI / 6 };
const sphere: SphericalSurface = { kind: "sphere", ...FRAME, radius: 10 };
const torus: ToroidalSurface = { kind: "torus", ...FRAME, majorRadius: 20, minorRadius: 5 };

test("a plane, a cylinder and a cone all have K = 0 — computed from the second fundamental form, not looked up", () => {
  for (const [u, v] of [
    [0, 0],
    [0.7, 3],
    [-1.9, -4.25],
  ] as const) {
    assert.equal(gaussianCurvature(plane, u, v), 0);
    assert.ok(Math.abs(gaussianCurvature(cylinder, u, v)) < 1e-15);
    assert.ok(Math.abs(gaussianCurvature(cone, u, v)) < 1e-15);
  }
});

test("K of a sphere is 1/R², and of a torus cos v / (r(R + r cos v)) — the published closed forms", () => {
  for (const v of [-1.1, -0.3, 0, 0.4, 1.2]) {
    assert.ok(Math.abs(gaussianCurvature(sphere, 0.9, v) - 1 / 100) < 1e-12);
    const expected =
      Math.cos(v) / (torus.minorRadius * (torus.majorRadius + torus.minorRadius * Math.cos(v)));
    assert.ok(Math.abs(gaussianCurvature(torus, -2.2, v) - expected) < 1e-12);
  }
  // The torus's curvature CHANGES SIGN across the tube: positive outside, negative inside. That is
  // why a single distortion number can read as fine while the map is stretching and compressing.
  assert.ok(gaussianCurvature(torus, 0, 0) > 0);
  assert.ok(gaussianCurvature(torus, 0, Math.PI) < 0);
});

test("GAUSS–BONNET: ∫|K| dA is 4π over a whole sphere and 2π(1 − cos θ) over a cap, at any radius", () => {
  for (const radius of [1, 10, 137.5]) {
    const s: SphericalSurface = { ...sphere, radius };
    const whole = totalAbsoluteCurvature(
      s,
      { uMin: 0, uMax: 2 * Math.PI, vMin: -Math.PI / 2, vMax: Math.PI / 2 },
      256,
    );
    assert.ok(
      Math.abs(whole - 4 * Math.PI) < 1e-3,
      `R=${radius}: ∫|K| dA = ${whole}, expected 4π = ${4 * Math.PI}`,
    );
    const theta = Math.PI / 5;
    const cap = totalAbsoluteCurvature(
      s,
      { uMin: 0, uMax: 2 * Math.PI, vMin: Math.PI / 2 - theta, vMax: Math.PI / 2 },
      256,
    );
    const expected = 2 * Math.PI * (1 - Math.cos(theta));
    assert.ok(Math.abs(cap - expected) < 1e-4, `cap: ${cap}, expected ${expected}`);
  }
});

test("patch areas match the textbook formulas: 2πRh for a cylinder, 4πR² for a sphere, πrl for a cone", () => {
  const h = 13;
  assert.ok(
    Math.abs(
      patchArea(cylinder, { uMin: 0, uMax: 2 * Math.PI, vMin: 0, vMax: h }, 128) -
        2 * Math.PI * cylinder.radius * h,
    ) < 1e-6,
  );
  assert.ok(
    Math.abs(
      patchArea(sphere, { uMin: 0, uMax: 2 * Math.PI, vMin: -Math.PI / 2, vMax: Math.PI / 2 }, 512) -
        4 * Math.PI * sphere.radius ** 2,
    ) < 1e-2,
  );
  // A full cone from the apex out to radius R: lateral area = π R l with slant l = R / sinα. In this
  // parameterization the apex is at v = -R/sinα and the rim at v = 0.
  const sa = Math.sin(cone.halfAngle);
  const slant = cone.radius / sa;
  assert.ok(
    Math.abs(
      patchArea(cone, { uMin: 0, uMax: 2 * Math.PI, vMin: -slant, vMax: 0 }, 256) -
        Math.PI * cone.radius * slant,
    ) < 1e-4,
  );
});

test("developability is PROVED, and it refuses the doubly-curved surfaces naming the theorem", () => {
  const strip = { uMin: -1, uMax: 1, vMin: 0, vMax: 20 };
  for (const s of [plane, cylinder, cone]) {
    const verdict = isDevelopable(s, strip);
    assert.equal(verdict.developable, true, `${s.kind} should be developable`);
    // K is COMPUTED, so a developable surface's total curvature vanishes to floating-point round-off
    // rather than to a literal zero — measured at ~2e-33 here, eleven orders below even 1e-20 and
    // twenty-four below the tolerance. A real curved surface cannot reach this range: the gentlest
    // case in the next test is 1e-6.
    assert.ok(verdict.totalAbsoluteCurvature < 1e-20, `${s.kind}: ${verdict.totalAbsoluteCurvature}`);
    assert.equal(verdict.because, undefined);
  }
  for (const s of [sphere, torus]) {
    const verdict = isDevelopable(s, { uMin: -1, uMax: 1, vMin: -0.6, vMax: 0.6 });
    assert.equal(verdict.developable, false, `${s.kind} must NOT be developable`);
    assert.ok(verdict.totalAbsoluteCurvature > DEVELOPABLE_TOLERANCE);
    assert.match(String(verdict.because), /Theorema Egregium/);
  }
});

test("the tolerance is small enough that a real doubly-curved patch cannot slip through it", () => {
  // THE CALIBRATION SENTENCE ON `DEVELOPABLE_TOLERANCE`, UNDER TEST. It claims a 100 mm sphere over a
  // 1 mm² patch integrates to 1e-4, five orders above the tolerance — and it said "three orders" for
  // months, because the number beside it came from the 1000 mm case below. A threshold whose stated
  // reasoning nothing checks is a threshold nobody has checked.
  const stated: SphericalSurface = { ...sphere, radius: 100 };
  const dw = 1 / 100; // radians; on R = 100 mm that is a 1 mm x 1 mm patch
  const asDocumented = isDevelopable(stated, { uMin: 0, uMax: dw, vMin: 0, vMax: dw });
  // Exactly Δu·sin(Δv) for a spherical band, which is 9.99983e-5 — "1e-4" to four figures.
  assert.ok(
    Math.abs(asDocumented.totalAbsoluteCurvature - dw * Math.sin(dw)) < 1e-12, // midpoint quadrature
    `${asDocumented.totalAbsoluteCurvature}`,
  );
  assert.ok(Math.abs(asDocumented.totalAbsoluteCurvature - 1e-4) < 1e-8);
  const orders = Math.log10(asDocumented.totalAbsoluteCurvature / DEVELOPABLE_TOLERANCE);
  assert.ok(orders > 4.9 && orders < 5.1, `five orders above the tolerance, not three: ${orders}`);
  assert.equal(asDocumented.developable, false);

  // The gentlest interesting case: a 1000 mm sphere over a 1 mm x 1 mm patch. Even that integrates
  // three orders of magnitude above the tolerance, so `developable` is never a near-miss.
  const gentle: SphericalSurface = { ...sphere, radius: 1000 };
  const du = 1 / 1000; // radians; on R = 1000 mm that is a 1 mm x 1 mm patch
  const verdict = isDevelopable(gentle, { uMin: 0, uMax: du, vMin: 0, vMax: du });
  assert.equal(verdict.developable, false);
  // For a sphere, ∫|K| dA = (1/R²)·∫∫R²cos v du dv = ∫∫cos v du dv — INDEPENDENT of the radius. So
  // this patch integrates to du·dv = 1e-6 no matter how gentle the sphere is made, which is why the
  // measure cannot be defeated by scaling the part up.
  assert.ok(Math.abs(verdict.totalAbsoluteCurvature - du * du) < 1e-12);
  assert.ok(verdict.totalAbsoluteCurvature > 100 * DEVELOPABLE_TOLERANCE);
});

test("the first fundamental form matches the analytic metric of each kind", () => {
  const u = 0.63;
  const v = 2.5;
  const cyl = firstFundamentalForm(cylinder, u, v);
  assert.ok(Math.abs(cyl.E - cylinder.radius ** 2) < 1e-12);
  assert.ok(Math.abs(cyl.F) < 1e-12);
  assert.ok(Math.abs(cyl.G - 1) < 1e-12);

  const sph = firstFundamentalForm(sphere, u, 0.4);
  assert.ok(Math.abs(sph.E - sphere.radius ** 2 * Math.cos(0.4) ** 2) < 1e-12);
  assert.ok(Math.abs(sph.G - sphere.radius ** 2) < 1e-12);

  const cn = firstFundamentalForm(cone, u, v);
  const r = cone.radius + v * Math.sin(cone.halfAngle);
  assert.ok(Math.abs(cn.E - r * r) < 1e-12);
  assert.ok(Math.abs(cn.G - 1) < 1e-12);
  assert.ok(Math.abs(areaElement(cone, u, v) - r) < 1e-12);
});

test("inversion is exact for every analytic kind, so the reverse map needs no iteration", () => {
  const cases: [import("./surface").UnwrapSurface, number, number][] = [
    [plane, 3.5, -7.25],
    [cylinder, 1.1, 4],
    [cone, -0.8, 6],
    [sphere, 2.0, -0.75],
    [torus, 0.35, 1.9],
  ];
  for (const [s, u, v] of cases) {
    const p = surfacePoint(s, u, v);
    const [iu, iv] = invertSurface(s, p);
    assert.ok(Math.abs(iu - u) < 1e-12, `${s.kind}: u ${iu} != ${u}`);
    assert.ok(Math.abs(iv - v) < 1e-12, `${s.kind}: v ${iv} != ${v}`);
    assert.ok(v3.dist(surfacePoint(s, iu, iv), p) < 1e-9);
  }
});

test("a parametric pole is a refusal, not a normal", () => {
  assert.throws(() => surfaceNormal(sphere, 0.4, Math.PI / 2), /singular|pole/i);
});
