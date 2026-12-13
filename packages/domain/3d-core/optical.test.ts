// NOTE: this file names `@commandagi/sim-core/optical` directly, unlike its neighbours, because there
// is no `./optical.ts` any more. The CAD-side copy was byte-for-byte identical to the substrate's apart
// from two import specifiers and had exactly ONE importer in the whole repo — this test. A duplicate
// with no consumers does not earn a forwarding stub; it was deleted, and the test it carried now
// exercises the module that ships.

// Anchored to published catalogue indices and closed-form optics. Nothing is asserted from this
// module's own output. The two tests labelled MUST-FAIL CONTROL are the ones a plausible-but-wrong
// implementation passes everything else and still fails.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DISPERSION,
  METAL_OPTICAL,
  abbeNumber,
  beerLambertTransmittance,
  brewsterAngle,
  criticalAngle,
  evaluateCurve,
  fresnelConductor,
  fresnelDielectric,
  metalReflectance,
  opticalOf,
  refractAngle,
  refractiveIndex,
  requireOptical,
  withOptical,
} from "./optical.js";
import { DEFAULT_MATERIAL } from "./materials";
import { frequencyHz } from "./spectrum";

const near = (actual: number, expected: number, tol: number, what: string) =>
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${what}: got ${actual}, expected ${expected} ± ${tol}`,
  );

const at = (nm: number) => frequencyHz(nm);
const D_LINE = at(587.5618); // helium d
const F_LINE = at(486.1327); // hydrogen F
const C_LINE = at(656.2725); // hydrogen C
const deg = (rad: number) => (rad * 180) / Math.PI;

// ── Sellmeier reproduces the published catalogue index ──────────────────────────────────────────────

test("N-BK7: n_d = 1.51680, n_F = 1.52238, n_C = 1.51432", () => {
  const bk7 = DISPERSION["n-bk7"]!;
  near(refractiveIndex(bk7, D_LINE), 1.5168, 5e-5, "N-BK7 n_d");
  near(refractiveIndex(bk7, F_LINE), 1.52238, 5e-5, "N-BK7 n_F");
  near(refractiveIndex(bk7, C_LINE), 1.51432, 5e-5, "N-BK7 n_C");
});

test("N-BK7: Abbe number V_d = 64.17", () => {
  // A DERIVED quantity from three independent evaluations — it can only come out right if the whole
  // dispersion curve is right, not merely one point on it.
  near(abbeNumber(DISPERSION["n-bk7"]!), 64.17, 0.1, "N-BK7 Abbe number");
});

test("N-SF11 is the dense flint it claims: n_d = 1.78472, V_d = 25.68", () => {
  near(refractiveIndex(DISPERSION["n-sf11"]!, D_LINE), 1.78472, 5e-5, "N-SF11 n_d");
  near(abbeNumber(DISPERSION["n-sf11"]!), 25.68, 0.1, "N-SF11 Abbe number");
});

test("fused silica: n(587.6 nm) = 1.45846", () => {
  near(refractiveIndex(DISPERSION["fused-silica"]!, D_LINE), 1.45846, 5e-5, "fused silica n_d");
});

test("water: n_d = 1.333", () => {
  near(refractiveIndex(DISPERSION.water!, D_LINE), 1.333, 1e-3, "water n_d");
});

test("index falls with wavelength across the visible — normal dispersion", () => {
  // Blue bends more than red. This sign is what makes a rainbow the order it is; getting it backwards
  // still produces a spectrum, just an inverted one, which no colour test would catch.
  const bk7 = DISPERSION["n-bk7"]!;
  assert.ok(
    refractiveIndex(bk7, at(400)) > refractiveIndex(bk7, at(700)),
    "n(400) must exceed n(700)",
  );
});

test("a wavelength outside the published fit is refused, not given a plausible number", () => {
  // N-BK7's fit is validated 300–2500 nm. At 77.5 nm it sits 5e-6 from a pole and returns a finite
  // n ≈ 42 — plausible enough to trace as a ray, which is the whole danger. Both ends must refuse.
  assert.throws(() => refractiveIndex(DISPERSION["n-bk7"]!, at(77.5)), /validated over/);
  assert.throws(() => refractiveIndex(DISPERSION["n-bk7"]!, at(4000)), /validated over/);
  // And the window itself must be usable right up to its edges.
  assert.ok(refractiveIndex(DISPERSION["n-bk7"]!, at(300)) > 1.5, "300 nm is inside the window");
  assert.ok(refractiveIndex(DISPERSION.water!, at(1100)) > 1.3, "water is valid into the near-IR");
});

// ── Fresnel at a dielectric interface ───────────────────────────────────────────────────────────────

const nBK7 = refractiveIndex(DISPERSION["n-bk7"]!, D_LINE);

test("normal incidence gives ((n2-n1)/(n2+n1))² = 4.2%", () => {
  const closedForm = ((nBK7 - 1) / (nBK7 + 1)) ** 2;
  near(closedForm, 0.0421, 5e-4, "closed-form normal reflectance");
  const r = fresnelDielectric(1, nBK7, 0);
  near(r.unpolarized, closedForm, 1e-12, "Fresnel at normal incidence");
  near(r.s, r.p, 1e-12, "polarization is meaningless at normal incidence");
});

test("MUST-FAIL CONTROL: R_p is exactly zero at Brewster's angle", () => {
  // The null that no polarization-blind implementation can produce. One that averages s and p into a
  // single number, or that uses Schlick's approximation, passes the normal-incidence test above and
  // cannot pass this one. θ_B = atan(1.5168) = 56.61°.
  const thetaB = brewsterAngle(1, nBK7);
  near(deg(thetaB), 56.61, 0.05, "Brewster angle");
  assert.ok(fresnelDielectric(1, nBK7, thetaB).p < 1e-12, "R_p must vanish at Brewster's angle");
  assert.ok(fresnelDielectric(1, nBK7, thetaB).s > 0.14, "R_s must NOT vanish there");
});

test("reflectance rises monotonically to unity at grazing incidence", () => {
  // The SHAPE, not a threshold: 0.98996 at 89.9° is the correct answer and a single cutoff at 0.99
  // would have called it a failure. Monotonic approach to 1 is the claim worth making.
  const r = [0, 30, 60, 80, 89, 89.9, 89.99].map(
    (d) => fresnelDielectric(1, nBK7, (d * Math.PI) / 180).unpolarized,
  );
  for (let i = 1; i < r.length; i++)
    assert.ok(r[i]! > r[i - 1]!, `reflectance must rise at step ${i}`);
  // And it approaches unity the way Fresnel says it does: (1 − R) falls LINEARLY in cos θ, so a
  // decade closer to grazing is a decade less transmitted. That is a law; a threshold is a guess.
  const missing = (d: number) => 1 - fresnelDielectric(1, nBK7, (d * Math.PI) / 180).unpolarized;
  const decade = missing(89.9) / missing(89.99);
  assert.ok(decade > 8 && decade < 12, `(1 − R) should fall ~10× per decade, got ${decade}`);
});

test("total internal reflection past the critical angle", () => {
  // Glass→air critical angle = asin(1/1.5168) = 41.24°. How a fibre and a roof prism actually work.
  const c = criticalAngle(nBK7, 1)!;
  near(deg(c), 41.24, 0.05, "critical angle");
  assert.equal(refractAngle(nBK7, 1, c + 0.01), null);
  assert.equal(fresnelDielectric(nBK7, 1, c + 0.01).unpolarized, 1);
  assert.ok(
    fresnelDielectric(nBK7, 1, c - 0.05).unpolarized < 1,
    "below critical must transmit some",
  );
  assert.equal(
    criticalAngle(1, nBK7),
    null,
    "there is no critical angle going into a denser medium",
  );
});

test("Snell's law: 45° into BK7 refracts to 27.8°", () => {
  near(deg(refractAngle(1, nBK7, Math.PI / 4)!), 27.79, 0.05, "refracted angle");
});

test("dispersion actually separates colours — a prism has something to do", () => {
  // Angular spread of blue vs red refracting into BK7 at 45°: small, real, and the entire content of
  // a prism experiment. An RGB-indexed implementation carrying one index gets exactly zero here.
  const bk7 = DISPERSION["n-bk7"]!;
  const blue = refractAngle(1, refractiveIndex(bk7, at(486.1)), Math.PI / 4)!;
  const red = refractAngle(1, refractiveIndex(bk7, at(656.3)), Math.PI / 4)!;
  const spread = deg(red - blue);
  assert.ok(spread > 0.15 && spread < 0.3, `blue-red spread should be ~0.2°, got ${spread}`);
});

// ── Fresnel at a conductor: why gold is gold ────────────────────────────────────────────────────────

test("silver is highly reflective and rises toward the red", () => {
  // Silver is ~92% at 450 nm and ~98% by 650 nm — it is not flat, and claiming a flat 97% was wrong.
  // The rise is real physics (k climbs steeply away from the plasma edge near 320 nm).
  const r = [450, 550, 650].map((nm) => metalReflectance("silver", at(nm), 0).unpolarized);
  for (const v of r) assert.ok(v > 0.9, `silver reflectance ${v} too low`);
  assert.ok(r[2]! > r[0]!, "silver must reflect red better than blue");
  assert.ok(
    r[2]! - r[0]! < 0.1,
    "…but only slightly — it is still a broadband mirror, unlike gold",
  );
});

test("MUST-FAIL CONTROL: gold reflects red and absorbs blue", () => {
  // 96% at 700 nm, 39% at 400 nm. That ratio IS the colour of gold, and it is unreachable by any
  // implementation whose refractive index is a single real number — that one gives a neutral mirror.
  const red = metalReflectance("gold", at(700), 0).unpolarized;
  const blue = metalReflectance("gold", at(400), 0).unpolarized;
  near(red, 0.96, 0.02, "gold reflectance at 700 nm");
  near(blue, 0.39, 0.03, "gold reflectance at 400 nm");
  assert.ok(red / blue > 2, "gold must reflect red at least twice as well as blue");
});

test("aluminium is the neutral broadband mirror it is used as", () => {
  const r = [400, 500, 600, 700].map((nm) => metalReflectance("aluminum", at(nm), 0).unpolarized);
  for (const v of r) assert.ok(v > 0.85, `aluminium reflectance ${v} too low`);
  assert.ok(Math.max(...r) - Math.min(...r) < 0.08, "aluminium must be flat, unlike gold");
});

test("the conductor formula reduces to its closed form at normal incidence", () => {
  // R = ((n-n1)² + k²)/((n+n1)² + k²), checked against the full angular formulation at θ=0.
  const n = 0.124;
  const k = 3.73;
  const closedForm = ((n - 1) ** 2 + k * k) / ((n + 1) ** 2 + k * k);
  near(fresnelConductor(1, n, k, 0).unpolarized, closedForm, 1e-12, "conductor normal incidence");
  near(fresnelConductor(1, n, k, 0).s, fresnelConductor(1, n, k, 0).p, 1e-12, "s = p at θ=0");
});

test("an unknown metal is refused", () => {
  assert.throws(() => metalReflectance("mithril", at(550), 0), /no optical constants/);
});

// ── Beer-Lambert ────────────────────────────────────────────────────────────────────────────────────

test("one attenuation length transmits 1/e", () => {
  near(beerLambertTransmittance(1, 1), 1 / Math.E, 1e-12, "T at one attenuation length");
});

test("Beer-Lambert is multiplicative in path length", () => {
  // T(2L) = T(L)² — the property that makes it composable along a ray crossing several segments.
  const t = beerLambertTransmittance(0.03, 10);
  near(beerLambertTransmittance(0.03, 20), t * t, 1e-12, "T(2L) = T(L)²");
});

// ── spectral curves clamp rather than extrapolate ───────────────────────────────────────────────────

test("a table holds its endpoint value outside the measured range", () => {
  const k = METAL_OPTICAL.gold!.k;
  assert.equal(evaluateCurve(k, at(300)), evaluateCurve(k, at(400)));
  assert.equal(evaluateCurve(k, at(1200)), evaluateCurve(k, at(700)));
});

test("a table interpolates linearly between measured points", () => {
  const k = METAL_OPTICAL.gold!.k; // 2.97 at 600 nm, 3.80 at 700 nm
  near(evaluateCurve(k, at(650)), (2.97 + 3.8) / 2, 1e-9, "midpoint interpolation");
});

// ── a material makes no optical claim unless it says so ─────────────────────────────────────────────

test("a material has no optical block by default", () => {
  assert.equal(opticalOf(DEFAULT_MATERIAL), undefined);
});

test("requireOptical throws instead of inventing glass", () => {
  assert.throws(() => requireOptical(DEFAULT_MATERIAL, "beam trace"), /carries no optical/);
});

test("attaching optics leaves the PBR half untouched", () => {
  const m = withOptical(DEFAULT_MATERIAL, { dispersion: DISPERSION["n-bk7"]! });
  assert.equal(m.color, DEFAULT_MATERIAL.color);
  assert.equal(m.roughness, DEFAULT_MATERIAL.roughness);
  near(refractiveIndex(requireOptical(m, "x").dispersion, D_LINE), 1.5168, 5e-5, "attached index");
});
