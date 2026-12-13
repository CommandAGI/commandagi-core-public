// Parasitic extraction against published transmission-line results and first-principles constants.
// Nothing here is asserted from this module's own output.
//
// Two of the anchors are worth naming because they are the ones a plausible-but-wrong implementation
// fails: microstrip's effective permittivity (which is NOT epsR, and an implementation that uses epsR
// gets stripline exactly right and microstrip wrong by ~15%), and copper's skin depth at 1 GHz, which
// is an order of magnitude thinner than the foil and therefore decides every AC loss number.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ALPHA_COPPER,
  C0,
  EPS0,
  MU0,
  OZ_COPPER_METRES,
  RHO_COPPER_20C,
  conductorThicknessM,
  copperResistivity,
  couplingCapacitancePerM,
  ellipticK,
  MICROSTRIP_EXTRACTION,
  MICROSTRIP_FIT,
  PLANAR_CROSS_SECTION,
  STRIPLINE_EXTRACTION,
  STRIPLINE_FIT,
  STRIPLINE_METHOD,
  VIA_BARREL_PRECONDITION,
  extractTrack,
  extractVia,
  microstrip,
  mutualInductance,
  partialSelfInductance,
  skinDepth,
  stripline,
  trackResistanceAc,
  trackResistanceDc,
  viaInductance,
} from "./parasitics";
import type { LayerStack } from "../../model/layer-stack";
import type { ConductorElectrical } from "@commandagi/3d-core/materials";
import { COPPER_CONDUCTIVITY_S_PER_M } from "@commandagi/3d-core/materials";

const rel = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a / b - 1) <= tol, `${what}: got ${a}, expected ${b} (rel ${tol})`);
const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);

// ── constants ───────────────────────────────────────────────────────────────────────────────────────


/**
 * WHAT A CONDUCTOR DECLARES ITS COPPER IS — the block `model/conductor-lowering.ts` writes onto every
 * lowered conductor body, and the number `extractTrack` now computes R from. IEC 60028's 100 % IACS
 * annealed copper, which is the figure a board house quotes when it quotes nothing else.
 */
const COPPER: ConductorElectrical = {
  conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
  finishedThicknessMm: 0.035,
  dielectricEpsR: 4.4,
};

test("one ounce of copper is 34.06 um, derived rather than quoted", () => {
  // 28.349523125 g over 929.0304 cm² at 8.96 g/cm³. The industry quotes 1.37 mil = 34.8 µm, which is
  // the same figure with plating allowance in it — asserting both keeps the difference a definition
  // rather than a discrepancy someone later "fixes".
  rel(OZ_COPPER_METRES * 1e6, 34.06, 1e-3, "geometric oz thickness in µm");
  const industryNominal = 1.37 * 25.4e-6;
  rel(industryNominal * 1e6, 34.8, 2e-3, "the 1.37 mil industry nominal");
  assert.ok(industryNominal > OZ_COPPER_METRES, "the nominal includes plating, so it is thicker");
});

test("copper resistivity tracks temperature at 0.393 %/K", () => {
  // A 60 °C rise raises resistance by 15.7%, which is why a power trace that is fine on the bench
  // browns out in an enclosure.
  rel(copperResistivity(20), RHO_COPPER_20C, 1e-12, "20 °C reference");
  rel(copperResistivity(80) / copperResistivity(20), 1 + ALPHA_COPPER * 60, 1e-9, "60 K rise");
});

test("MUST-FAIL CONTROL: copper skin depth is 2.09 um at 1 GHz and 66 um at 1 MHz", () => {
  // The published figures FOR σ = 5.8e7 S/m — the microwave-engineering table's own copper (Pozar,
  // Balanis), and the same 100 % IACS value `COPPER_CONDUCTIVITY_S_PER_M` declares. They matter
  // because 2.09 µm is an order of magnitude THINNER than 1 oz foil, so at GHz the DC resistance is
  // wrong by that ratio. An implementation that omits µ0 or drops the π gets a number that still
  // falls with √f and is wrong by a constant — which no shape-only test would catch, and this does.
  //
  // These read 2.06 / 65.2 until 2026-09-03, which are the same closed form evaluated at the CRC
  // pure-bar-stock ρ = 1.68e-8 this file used to declare independently of the conductivity every
  // lowered conductor carries. The formula did not change; the material constant stopped being two.
  rel(skinDepth(1e9) * 1e6, 2.09, 5e-3, "copper skin depth at 1 GHz");
  rel(skinDepth(1e6) * 1e6, 66.1, 5e-3, "copper skin depth at 1 MHz");
  // And it falls as 1/sqrt(f) — a decade of frequency is a factor of sqrt(10).
  rel(skinDepth(1e6) / skinDepth(1e8), Math.sqrt(100), 1e-9, "1/sqrt(f) scaling");
  assert.throws(() => skinDepth(0), /positive frequency/);
});

// ── resistance ──────────────────────────────────────────────────────────────────────────────────────

test("track DC resistance is rho·L/A exactly", () => {
  // A 100 mm run of 0.25 mm track in 1 oz copper: a number every board designer has estimated.
  const len = 0.1;
  const w = 0.25e-3;
  const t = OZ_COPPER_METRES;
  const r = trackResistanceDc(len, w, t, RHO_COPPER_20C);
  rel(r, (RHO_COPPER_20C * len) / (w * t), 1e-12, "rho·L/A");
  rel(r * 1000, 202.5, 1e-2, "about 202 milliohms");
  // Sheet resistance: 1 oz copper is the half-milliohm-per-square every designer quotes. IEC 60028's
  // ρ over the derived 34.06 µm gives 0.506; the older 0.493 here was the same square evaluated at
  // the CRC bar-stock ρ. Both round to the quoted 0.5, which is why this needs the third digit.
  const perSquare = RHO_COPPER_20C / t;
  rel(perSquare * 1000, 0.506, 1e-2, "1 oz copper sheet resistance in mOhm/square");
});

test("AC resistance equals DC well below the skin frequency and rises above it", () => {
  const len = 0.1;
  const w = 0.25e-3;
  const t = OZ_COPPER_METRES;
  const rdc = trackResistanceDc(len, w, t);
  // At 1 kHz the skin depth is 2 mm, sixty times the foil: the track is fully used.
  rel(trackResistanceAc(len, w, t, 1e3), rdc, 1e-3, "DC-like at 1 kHz");
  // At 1 GHz the skin depth is 2 µm against 34 µm of copper, so R must rise substantially.
  const rac = trackResistanceAc(len, w, t, 1e9);
  assert.ok(rac > 3 * rdc, `AC resistance at 1 GHz should be several times DC, got ${rac / rdc}x`);
  // And it must be monotonic in frequency — a non-monotonic loss curve reads as a resonance.
  let prev = 0;
  for (const f of [1e3, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10]) {
    const r = trackResistanceAc(len, w, t, f);
    assert.ok(r >= prev - 1e-12, `R(f) must not decrease: ${f} Hz gave ${r} after ${prev}`);
    prev = r;
  }
});

// ── inductance ──────────────────────────────────────────────────────────────────────────────────────

test("a via is about 1.3 nH, the number that ruins fast edges", () => {
  // 1.6 mm board, 0.3 mm drill. The published rule of thumb is 1-1.5 nH, and this is why: at 1 GHz it
  // is 8 ohms of series reactance from a feature nobody drew as a component.
  const l = viaInductance(1.6e-3, 0.3e-3);
  rel(l * 1e9, 1.3, 0.05, "via inductance in nH");
  const xl = 2 * Math.PI * 1e9 * l;
  rel(xl, 8.2, 0.06, "reactance at 1 GHz, ohms");
  // Shorter is better, and only logarithmically wider helps: halving the height more than halves L.
  assert.ok(viaInductance(0.8e-3, 0.3e-3) < l / 2, "height dominates");
  assert.ok(viaInductance(1.6e-3, 0.6e-3) > l / 2, "diameter helps only logarithmically");
});

test("partial self-inductance is about 1 nH per mm, the other rule of thumb", () => {
  // A 10 mm, 0.25 mm wide trace in 1 oz copper. The classic estimate is "1 nH per mm of trace" and the
  // formula has to reproduce it or one of them is wrong.
  const l = partialSelfInductance(10e-3, 0.25e-3, OZ_COPPER_METRES);
  rel(l * 1e9, 10, 0.25, "about 10 nH for a 10 mm trace");
  // Superlinear in length, because the log term grows too.
  assert.ok(
    partialSelfInductance(20e-3, 0.25e-3, OZ_COPPER_METRES) > 2 * l,
    "superlinear in length",
  );
});

test("mutual inductance falls only LOGARITHMICALLY with spacing", () => {
  // The reason crosstalk is hard: doubling the gap between two traces buys very little isolation.
  const l = 25e-3;
  const m1 = mutualInductance(l, 0.25e-3);
  const m2 = mutualInductance(l, 0.5e-3);
  assert.ok(m2 > 0.7 * m1, `doubling the spacing should barely help, got ${m2 / m1}`);
  // The difference is exactly (mu0/2pi)·l·ln(2), which is a closed form the code must reproduce.
  near(
    m1 - m2,
    (MU0 / (2 * Math.PI)) * l * Math.log(2) - (MU0 / (2 * Math.PI)) * l * (0.25e-3 / l),
    1e-12,
    "log spacing law",
  );
});

// ── transmission lines ──────────────────────────────────────────────────────────────────────────────

test("STRUCTURAL: L·C = epsEff/c^2 and Z0 = sqrt(L/C), for both cross-sections", () => {
  // Two identities that hold for ANY lossless line regardless of which closed form produced Z0. They
  // can only both be satisfied if the impedance and the permittivity are mutually consistent, so they
  // catch a transcription error in either without needing a published value for either.
  // THE STRIPLINE FIXTURE MOVED, AND THE REASON IS THE FINDING. It was `stripline(0.2e-3, 0.5e-3,
  // 35e-6, 4.4)` — W/(b - t) = 0.2/0.465 = 0.43, OUTSIDE the narrow-strip form's own published window
  // of 0.35, which the function's docblock has stated since the day it was written and which nothing
  // ever evaluated. Two tests asserted numbers from a formula applied outside its validity for as long
  // as this file has existed, and switching the clause on is what found it. 0.15 mm puts it at 0.32.
  //
  // The claim is what was wrong, not the code, and it is fixed by moving to where the limit actually
  // is rather than by widening the window.
  for (const line of [microstrip(0.3e-3, 0.2e-3, 4.4), stripline(0.15e-3, 0.5e-3, 35e-6, 4.4)]) {
    rel(line.lPerM * line.cPerM, line.epsEff / (C0 * C0), 1e-12, "L·C = epsEff/c²");
    rel(Math.sqrt(line.lPerM / line.cPerM), line.z0, 1e-12, "Z0 = sqrt(L/C)");
    rel(line.deleyPerM, Math.sqrt(line.lPerM * line.cPerM), 1e-12, "delay = sqrt(LC)");
  }
});

test("MUST-FAIL CONTROL: microstrip's epsEff is NOT epsR, and stripline's IS", () => {
  // The single most useful discriminator in this file. Microstrip's field is split between laminate
  // and air, so its effective permittivity is strictly between 1 and epsR; stripline is buried in a
  // homogeneous medium so its effective permittivity is EXACTLY epsR. An implementation that uses epsR
  // everywhere gets stripline perfect and microstrip wrong by about 15%, and every magnitude-only
  // check still passes.
  const epsR = 4.4;
  const ms = microstrip(0.3e-3, 0.2e-3, epsR);
  assert.ok(
    ms.epsEff > 1 && ms.epsEff < epsR,
    `microstrip epsEff must be strictly between: ${ms.epsEff}`,
  );
  rel(ms.epsEff, 3.2, 0.12, "microstrip epsEff on FR-4 is around 3.2");
  // 0.15 mm rather than 0.2 mm — see the fixture note above: 0.2 mm is outside this form's own
  // W/(b - t) < 0.35. epsEff and the delay depend on epsR alone, so the claims below are unchanged.
  const sl = stripline(0.15e-3, 0.5e-3, 35e-6, epsR);
  rel(sl.epsEff, epsR, 1e-12, "stripline epsEff is EXACTLY epsR — a homogeneous medium");
  // So microstrip is FASTER than stripline on the same laminate. Published: ~6.0 vs ~7.0 ns/m on FR-4.
  rel(ms.deleyPerM * 1e9, 6.0, 0.12, "microstrip delay ns/m on FR-4");
  rel(sl.deleyPerM * 1e9, 7.0, 0.03, "stripline delay ns/m on FR-4");
  assert.ok(ms.deleyPerM < sl.deleyPerM, "microstrip must be the faster of the two");
});

test("microstrip reduces to the air line as epsR goes to 1", () => {
  // With no dielectric there is nothing to split, so epsEff must be exactly 1 and the delay exactly
  // 1/c. Independent of every fitted coefficient in the Hammerstad-Jensen form.
  const air = microstrip(0.3e-3, 0.2e-3, 1);
  rel(air.epsEff, 1, 1e-12, "epsEff = 1 in air");
  rel(air.deleyPerM, 1 / C0, 1e-12, "delay is exactly 1/c");
});

test("a 50 ohm microstrip comes out at the geometry designers actually use", () => {
  // On FR-4 (epsR 4.4) over 1.6 mm, 50 ohms wants roughly a 2.9 mm track — the number every impedance
  // calculator gives. Solve for it and check the width rather than asserting an impedance for a width.
  let lo = 0.1e-3;
  let hi = 20e-3;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (microstrip(mid, 1.6e-3, 4.4).z0 > 50) lo = mid;
    else hi = mid;
  }
  rel(((lo + hi) / 2) * 1e3, 2.9, 0.12, "width in mm for 50 ohms on 1.6 mm FR-4");
});

test("impedance falls as the track widens and rises as the dielectric thickens", () => {
  // Monotonicity in both directions. Trivially true physically, and the check that catches an inverted
  // ratio in the u = W/h substitution, which a single-point impedance test cannot.
  const base = microstrip(0.3e-3, 0.2e-3, 4.4).z0;
  assert.ok(microstrip(0.6e-3, 0.2e-3, 4.4).z0 < base, "wider is lower impedance");
  assert.ok(
    microstrip(0.3e-3, 0.4e-3, 4.4).z0 > base,
    "further from the plane is higher impedance",
  );
  assert.ok(microstrip(0.3e-3, 0.2e-3, 2.2).z0 > base, "lower Dk is higher impedance");
});

test("track capacitance includes fringing, so it exceeds the parallel-plate value", () => {
  // The whole reason the capacitance comes from the microstrip solution rather than eps0·epsR·W/h: for
  // a typical geometry the fringing field off the track's edges is not a correction, it is roughly
  // half the total.
  const w = 0.2e-3;
  const h = 0.2e-3;
  const epsR = 4.4;
  const parallelPlate = (EPS0 * epsR * w) / h;
  const actual = microstrip(w, h, epsR).cPerM;
  assert.ok(
    actual > 1.4 * parallelPlate,
    `fringing must dominate: ${actual / parallelPlate}x plate`,
  );
});

test("the elliptic integral matches its published values", () => {
  // K(0) = pi/2 exactly, and K(1/sqrt(2)) = 1.8540746773013719 (the lemniscate constant / a published
  // value). The AGM has to reproduce both or the conformal-mapping capacitance below means nothing.
  rel(ellipticK(0), Math.PI / 2, 1e-15, "K(0)");
  rel(ellipticK(Math.SQRT1_2), 1.854_074_677_301_371_9, 1e-14, "K(1/sqrt2)");
  rel(ellipticK(0.5), 1.685_750_354_812_596, 1e-13, "K(0.5)");
  assert.throws(() => ellipticK(1), /0 <= k < 1/);
});

test("MUST-FAIL CONTROL: coupling capacitance falls MONOTONICALLY with spacing", () => {
  // The weakest possible statement about the physics, and it caught a real defect: the first version
  // summed a 1/s term and a "fringing" term whose denominator SHRANK with spacing, so moving two
  // traces apart increased their coupling. Monotonicity over a wide sweep is the check, because a
  // single pair of points can straddle a non-monotonic formula and miss it.
  let prev = Infinity;
  for (const s of [0.05e-3, 0.1e-3, 0.2e-3, 0.4e-3, 0.8e-3, 1.6e-3, 3.2e-3, 10e-3]) {
    const c = couplingCapacitancePerM(0.2e-3, s, 3.2);
    assert.ok(c < prev, `coupling must fall as the gap widens: ${s} gave ${c} after ${prev}`);
    prev = c;
  }
  // The divergence at zero gap is LOGARITHMIC, and that is worth asserting as itself rather than as a
  // magnitude. K(k') ~ ln(4/k), so closing the gap by three orders of magnitude raises the coupling by
  // well under a factor of three — which is why "just move the traces closer" buys so little, in the
  // same way "just move them apart" buys so little at the other end. The first version of this line
  // asserted C > 1 nF/m at a 1 nm gap; the true value is 258 pF/m, and the claim was wrong because it
  // assumed a power-law divergence where the physics gives a log.
  const tight = couplingCapacitancePerM(0.2e-3, 1e-9, 3.2);
  const loose = couplingCapacitancePerM(0.2e-3, 1e-6, 3.2);
  assert.ok(tight > loose, "closing the gap does raise the coupling");
  assert.ok(
    tight / loose < 3,
    `but only logarithmically — got ${tight / loose}x for 1000x the gap`,
  );
  rel(tight * 1e12, 258, 0.05, "258 pF/m at a 1 nm gap, from K(k\') ~ ln(4/k)");
  // At the far end the same log keeps it from ever reaching zero: a metre of separation still gives
  // ~9 pF/m. That is NOT a bug — it is the conformal map's homogeneous, unbounded medium, which has no
  // ground plane in it. A real board's plane shields the pair and the coupling falls far faster than
  // this. Asserting the model's own behaviour and naming the discrepancy is the honest option; picking
  // a threshold that made it look like it decays properly would hide a limitation in a passing test.
  const farApart = couplingCapacitancePerM(0.2e-3, 1, 3.2);
  rel(farApart * 1e12, 9.0, 0.1, "~9 pF/m at a metre — the unbounded-medium floor, not zero");
  assert.ok(farApart < loose / 3, "still far below a close pair");
  assert.throws(() => couplingCapacitancePerM(0.2e-3, 0, 3.2), /positive spacing/);
});

// ── extraction refuses rather than guessing ─────────────────────────────────────────────────────────

/**
 * WHAT THE CALLER STATES about placement, in the shape `parasitic-netlist.ts` states it.
 *
 * Both fields are REQUIRED on `PlanarClaim` now: the first version read `claim.coplanar ?? true`, so
 * the two structural clauses could only fail when a test passed `false` by hand and the sole production
 * caller passed no claim at all. `sim-core/precondition.ts` states the rule this broke — "Absent is a
 * refusal, never a default" — and the type is what enforces it here.
 */
const PLANAR = { coplanar: true, referencePlaneContinuous: true } as const;

const stackWith = (over: Partial<LayerStack> = {}): LayerStack => ({
  id: "s",
  domain: "pcb",
  units: "mm",
  layers: [
    { name: "F.Cu", role: "conductor", thickness: 0.035 },
    { name: "core", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
    { name: "In1.Cu", role: "conductor", thickness: 0.035 },
  ],
  overallThickness: 1.6,
  ...over,
});

test("a full stack extracts a track's R, L and C", () => {
  const e = extractTrack(
    { lengthMm: 50, widthMm: 0.25, layer: "F.Cu", electrical: COPPER },
    stackWith(),
    "In1.Cu",
    1e6,
    {},
    PLANAR,
  );
  // 50 mm of 0.25 mm track in 35 µm copper: R = rho·L/A.
  // At 1 MHz the skin depth is 65 µm against 35 µm of foil, so the whole conductor carries current and
  // the AC resistance must equal the DC value EXACTLY — not approximately. The first AC formula
  // returned 1.29x here, because its blend of two equal quantities did not return either of them.
  rel(
    e.resistanceOhm,
    (RHO_COPPER_20C * 0.05) / (0.25e-3 * 35e-6),
    1e-9,
    "extracted resistance = DC at 1 MHz",
  );
  // L and C must agree with the line parameters times the length — the extraction adds no physics.
  const line = microstrip(0.25e-3, 0.2e-3, 4.4);
  rel(e.inductanceH, line.lPerM * 0.05, 1e-9, "extracted inductance");
  rel(e.capacitanceF, line.cPerM * 0.05, 1e-9, "extracted capacitance");
  // NOT `validity.holds`, which used to be written as a LITERAL `true` and therefore asserted nothing:
  // a returned value is by construction one whose window was met. What is worth asserting is WHICH
  // method answered and which clauses it satisfied.
  assert.equal(e.provenance.validity.method, "Hammerstad-Jensen microstrip closed form");
  assert.ok(e.provenance.validity.clauses.includes("air-above"));
  assert.ok(
    e.provenance.unmodelled.length > 0,
    "every closed form omits something and must say so",
  );
});

test("MUST-FAIL CONTROL: a stack missing a number REFUSES rather than assuming one", () => {
  // LayerStack is deliberately value-free and layerElevations already refuses rather than inventing.
  // An extraction that quietly substituted 35 µm and 4.4 would produce a confident number from a board
  // file that states neither — which is worse than no extraction, because it arrives computed.
  const noDk = stackWith({
    layers: [
      { name: "F.Cu", role: "conductor", thickness: 0.035 },
      { name: "core", role: "dielectric", thickness: 0.2, material: { name: "unknown laminate" } },
      { name: "In1.Cu", role: "conductor", thickness: 0.035 },
    ],
  });
  const track = { lengthMm: 50, widthMm: 0.25, layer: "F.Cu", electrical: COPPER };
  assert.throws(() => extractTrack(track, noDk, "In1.Cu", 1e6, {}, PLANAR), /dielectric constant/);
  // …and it proceeds once the caller ASSERTS the number, which is then recorded as an assumption.
  const e = extractTrack(track, noDk, "In1.Cu", 1e6, { dk: 4.4 }, PLANAR);
  assert.equal(e.provenance.assumed.dk, 4.4, "the assumption must be recorded, not absorbed");

  const noThickness = stackWith({
    layers: [
      { name: "F.Cu", role: "conductor", copperWeightOz: 1 },
      { name: "core", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
      { name: "In1.Cu", role: "conductor", thickness: 0.035 },
    ],
  });
  assert.throws(() => extractTrack(track, noThickness, "In1.Cu", 1e6, {}, PLANAR), /oz.*m|ozToMetres/);
  const e2 = extractTrack(track, noThickness, "In1.Cu", 1e6, { ozToMetres: OZ_COPPER_METRES }, PLANAR);
  rel(
    e2.provenance.measured.thicknessM!,
    OZ_COPPER_METRES,
    1e-12,
    "the stated conversion was used",
  );
});

test("extraction refuses geometry it cannot describe", () => {
  const stack = stackWith();
  const t = (layer: string) => ({ electrical: COPPER, lengthMm: 10,
    widthMm: 0.25,
    layer,
  });
  assert.throws(() => extractTrack(t("Nope.Cu"), stack, "In1.Cu", 1e6, {}, PLANAR), /does not describe/);
  assert.throws(() => extractTrack(t("core"), stack, "In1.Cu", 1e6, {}, PLANAR), /cannot live on it/);
  assert.throws(() => extractTrack(t("F.Cu"), stack, "Missing", 1e6, {}, PLANAR), /not in the stack/);
  assert.throws(
    () => extractTrack({ ...t("F.Cu"), lengthMm: 0 }, stack, "In1.Cu", 1e6, {}, PLANAR),
    /zero length/,
  );
});

test("a via extracts its barrel resistance and inductance", () => {
  const e = extractVia({ drillMm: 0.3, sizeMm: 0.6 }, stackWith(), 1e9);
  rel(e.inductanceH, viaInductance(1.6e-3, 0.3e-3), 1e-12, "barrel inductance");
  // The barrel is an annulus: 0.15 mm plating around a 0.15 mm radius hole.
  const area = Math.PI * (0.3e-3 ** 2 - 0.15e-3 ** 2);
  rel(e.resistanceOhm, (RHO_COPPER_20C * 1.6e-3) / area, 1e-9, "annular barrel resistance");
  assert.equal(e.capacitanceF, 0, "antipad capacitance is NOT modelled and must not be implied");
  assert.ok(
    e.provenance.unmodelled.some((u) => u.includes("antipad")),
    "and the omission has to be stated",
  );
  assert.throws(() => extractVia({ drillMm: 0.6, sizeMm: 0.6 }, stackWith(), 1e9), /must exceed/);
});

test("conductor thickness comes from the stack, in the stack's own units", () => {
  const um: LayerStack = {
    id: "ic",
    domain: "ic",
    units: "um",
    layers: [{ name: "M1", role: "conductor", thickness: 0.9 }],
  };
  rel(conductorThicknessM(um.layers[0]!, um), 0.9e-6, 1e-15, "0.9 um metal in an IC stack");
  const mm = stackWith();
  rel(conductorThicknessM(mm.layers[0]!, mm), 35e-6, 1e-15, "0.035 mm foil in a board stack");
});

// ── A SPECIALISED METHOD MUST PROVE ITS PRECONDITION ────────────────────────────────────────────────
//
// The correction this section records, because it changes what the work was: this file was NOT
// precondition-free. `extractTrack` already computed `0.05 <= W/h <= 20 && epsR <= 16` and recorded it
// as `provenance.validity.holds`; `extractVia` already computed `h > 2d`. Both were RETURNED AND NEVER
// READ. Nothing threw, nothing warned, and the only test that touched `holds` asserted it was true for
// an in-window geometry — so nothing anywhere had ever handed one of these an out-of-window geometry.
// Meanwhile the closed forms themselves checked nothing at all.
//
// So what follows is not a new predicate. It is the existing one, wired to a refusal.

test("the CLOSED FORMS refuse outside their own published windows", () => {
  // Before this, `microstrip(0.2, 0.001, 4.4)` — a W/h of 200 — returned a number. Of the right kind,
  // in the right units, at a plausible magnitude, from coefficients fitted to a decade of that.
  assert.throws(() => microstrip(0.2, 1e-3, 4.4), (e: Error) => {
    assert.match(e.message, /"w-over-h"/, "the refusal must name the clause");
    assert.match(e.message, /0\.05 <= W\/h <= 20/, "and quote the published window");
    assert.match(e.message, /a confident answer to a different problem/);
    return true;
  });
  assert.throws(() => microstrip(1e-5, 1e-3, 4.4), /"w-over-h"/); // W/h = 0.01, below the window
  assert.throws(() => microstrip(0.3e-3, 0.2e-3, 50), /"eps-r"/); // epsR = 50, a ferroelectric
  // THE BOUNDARY IS WHERE THE PUBLISHED WINDOW PUTS IT, inclusive, not where this code drifts to.
  assert.doesNotThrow(() => microstrip(0.3e-3, 0.2e-3, 16));
  assert.throws(() => microstrip(0.3e-3, 0.2e-3, 16.0001), /"eps-r"/);
  assert.doesNotThrow(() => microstrip(20e-3, 1e-3, 4.4)); // W/h = 20 exactly
  assert.throws(() => microstrip(20.01e-3, 1e-3, 4.4), /"w-over-h"/);

  // STRIPLINE'S WINDOW WAS COMPUTED NOWHERE AT ALL. The docblock has said "Valid for W/(b - t) < 0.35
  // and t/b < 0.25" since the function was written, and the first thing evaluating it did was refuse
  // this file's own fixture at 0.43.
  assert.throws(() => stripline(0.2e-3, 0.5e-3, 35e-6, 4.4), (e: Error) => {
    assert.match(e.message, /"w-over-b-minus-t"/);
    assert.match(e.message, /W\/\(b - t\) is 0\.43/);
    return true;
  });
  assert.doesNotThrow(() => stripline(0.15e-3, 0.5e-3, 35e-6, 4.4));
  // t/b: a 0.2 mm "foil" between plates 0.5 mm apart is 0.4 — a bar, not a strip.
  assert.throws(() => stripline(0.05e-3, 0.5e-3, 0.2e-3, 4.4), /"t-over-b"/);
});

test("A NON-COPLANAR CONDUCTOR SET IS REFUSED by the planar path, naming the clause", () => {
  // THE TARGET CASE, and the reason the whole mechanism exists: a conformal trace on a moulded surface
  // is not a microstrip. Nothing in a `TrackSegment` can say so — it is two 2D points on a layer — so
  // the caller that holds the real geometry declares it, which is exactly the shape a distortion field
  // will report in.
  const track = { lengthMm: 50, widthMm: 0.25, layer: "F.Cu", electrical: COPPER };
  assert.throws(
    () => extractTrack(track, stackWith(), "In1.Cu", 1e6, {}, { ...PLANAR, coplanar: false }),
    (e: Error) => {
      assert.match(e.message, /"coplanar"/);
      assert.match(e.message, /nothing for a 2D closed form to be a closed form OF/);
      assert.match(e.message, /Hammerstad-Jensen microstrip closed form/, "name the METHOD, not 'the fit'");
      return true;
    },
  );
  // A SPLIT PLANE is the second structural clause, and `unmodelled` has called it "the single most
  // common cause of this being wrong" all along while nothing could act on it.
  assert.throws(
    () => extractTrack(track, stackWith(), "In1.Cu", 1e6, {}, { ...PLANAR, referencePlaneContinuous: false }),
    /"reference-plane"/,
  );
  // MUST-FAIL CONTROL: the same geometry with neither claim made is admissible, so the refusals above
  // are the CLAUSES biting and not some incidental arithmetic in the fixture.
  assert.doesNotThrow(() => extractTrack(track, stackWith(), "In1.Cu", 1e6, {}, PLANAR));
});

test("AN ELECTRICALLY LONG RUN IS REFUSED — a lumped model of a distributed line is a different model", () => {
  // The clause this file's provenance never had. Every formula here is quasi-static and returns R, L
  // and C per metre; the textbook criterion for using a lumped description is l < lambda/10.
  //
  // 50 mm of FR-4 microstrip has epsEff ~ 3.2, so lambda is 168 mm at 1 GHz and the run is 0.3 of it.
  const track = { lengthMm: 50, widthMm: 0.25, layer: "F.Cu", electrical: COPPER };
  assert.throws(() => extractTrack(track, stackWith(), "In1.Cu", 1e9, {}, PLANAR), (e: Error) => {
    assert.match(e.message, /"electrically-short"/);
    assert.match(e.message, /wavelengths long/);
    return true;
  });
  // At 1 MHz the same run is 3e-4 wavelengths, which is what every existing extraction in this package
  // does and must keep doing.
  assert.doesNotThrow(() => extractTrack(track, stackWith(), "In1.Cu", 1e6, {}, PLANAR));
});

test("A VIA THAT IS A PAD WITH A HOLE IN IT IS REFUSED — h > 2d, computed here since day one", () => {
  const thin: LayerStack = {
    id: "s",
    domain: "pcb",
    units: "mm",
    layers: [{ name: "F.Cu", role: "conductor", thickness: 0.035 }],
    overallThickness: 0.4,
  };
  // 0.4 mm board, 0.3 mm drill: h/d = 1.33, and ln(4h/d) is describing a barrel that is not there.
  assert.throws(() => extractVia({ drillMm: 0.3, sizeMm: 0.6 }, thin, 1e6), (e: Error) => {
    assert.match(e.message, /"barrel-aspect"/);
    assert.match(e.message, /h\/d is 1\.33/);
    return true;
  });
  assert.doesNotThrow(() => extractVia({ drillMm: 0.3, sizeMm: 0.6 }, stackWith(), 1e9));
});

test("THE WINDOW A RESULT RECORDS IS THE WINDOW THAT REFUSES — one text, not two", () => {
  const e = extractTrack(
    { lengthMm: 50, widthMm: 0.25, layer: "F.Cu", electrical: COPPER },
    stackWith(),
    "In1.Cu",
    1e6,
    {},
    PLANAR,
  );
  // The recorded window is DERIVED from the declaration. The old pair was a hand-written string beside
  // a hand-written boolean, and the string outlived every attempt to act on the boolean.
  for (const clause of MICROSTRIP_EXTRACTION) {
    assert.ok(
      e.provenance.validity.window.includes(clause.requires),
      `the recorded window omits the clause "${clause.id}", which can therefore drift from it`,
    );
  }
  // The CLAUSE IDS, not a boolean. `holds: true` was a literal in the source and could not fail for
  // any input, so the assertion that read it contributed nothing to this suite's count while making it
  // look like the window was still being checked.
  assert.deepEqual(e.provenance.validity.clauses, MICROSTRIP_EXTRACTION.map((c) => c.id));
  assert.deepEqual(
    MICROSTRIP_EXTRACTION.map((c) => c.id),
    [
      ...PLANAR_CROSS_SECTION.map((c) => c.id),
      "air-above",
      "homogeneous-dielectric",
      ...MICROSTRIP_FIT.map((c) => c.id),
    ],
  );
  assert.deepEqual(STRIPLINE_FIT.map((c) => c.id), ["w-over-b-minus-t", "t-over-b", "eps-r"]);
  assert.deepEqual(VIA_BARREL_PRECONDITION.map((c) => c.id), ["barrel-aspect"]);
});

// ── THE CROSS-SECTION IS READ OFF THE STACK, NOT ASSUMED ────────────────────────────────────────────
//
// The defect these tests pin, measured before they existed: `extractTrack` called `microstrip(w, h, dk)`
// UNCONDITIONALLY, so a fully buried inner-layer trace with copper above and below — a stripline — was
// answered by the microstrip form. It succeeded, reported epsEff = 3.2222 where the correct
// homogeneous-medium answer is exactly epsR = 4.4, and recorded its window as satisfied. Meanwhile
// `stripline()` had ZERO non-test callers anywhere in the repo while the agent-tool surface published
// it as the method for "a track buried between two reference planes".
//
// That is L4 — a specialised method must prove its precondition — violated inside the file this work
// package exists to fix.

/** F.Cu / prepreg / In1.Cu / prepreg / B.Cu — a track on In1.Cu has copper on BOTH sides. */
const BURIED: LayerStack = {
  id: "s5",
  domain: "pcb",
  units: "mm",
  layers: [
    { name: "F.Cu", role: "conductor", thickness: 0.035 },
    { name: "pre1", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
    { name: "In1.Cu", role: "conductor", thickness: 0.035 },
    { name: "pre2", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
    { name: "B.Cu", role: "conductor", thickness: 0.035 },
  ],
  overallThickness: 1.6,
};

test("A BURIED TRACK IS A STRIPLINE, and the extraction says so instead of answering as microstrip", () => {
  const buried = { lengthMm: 50, widthMm: 0.1, layer: "In1.Cu", electrical: COPPER };
  const e = extractTrack(buried, BURIED, "F.Cu", 1e6, {}, PLANAR);

  // THE ANCHOR IS PHYSICS, NOT THIS CODE. A stripline's medium is homogeneous, so the wave sees exactly
  // epsR with no approximation — a structural identity that holds for any correct implementation, and
  // the one thing the microstrip form can never produce.
  assert.equal(e.epsEff, 4.4, "a homogeneous medium's effective permittivity IS its epsR, exactly");
  assert.match(e.provenance.formula, /stripline/);
  assert.match(e.provenance.formula, /"B\.Cu"/, "and it names the plane on the other side");
  assert.equal(e.provenance.validity.method, STRIPLINE_METHOD);
  assert.ok(e.provenance.validity.clauses.includes("planes-both-sides"));

  // AND THE SIZE OF THE ERROR THAT WAS SHIPPING. The microstrip form applied to the same geometry
  // returns an effective permittivity ~27% low, which is ~13% in Z0 and in propagation delay — a
  // confident number of the right kind from a derivation nobody asked for.
  const wrong = microstrip(0.1e-3, 0.2e-3, 4.4).epsEff;
  assert.ok(wrong < 3.2 && wrong > 2.9, `microstrip on this geometry gives ${wrong}`);
  assert.ok(1 - wrong / 4.4 > 0.29, "the old answer was ~30% low, which is ~15% in Z0 and in delay");

  // THE MUST-FAIL CONTROL: the same width and separation on an OUTER layer really is a microstrip, so
  // the branch is decided by the stack and not by the fixture.
  const outer = { ...buried, layer: "F.Cu" };
  const m = extractTrack(outer, BURIED, "In1.Cu", 1e6, {}, PLANAR);
  assert.equal(m.provenance.validity.method, "Hammerstad-Jensen microstrip closed form");
  assert.ok(m.epsEff! > 1 && m.epsEff! < 4.4, "microstrip's field is split with air");
});

test("the `air-above` clause is what refuses, and it names the cross-section", () => {
  // Delete the dispatch and this is the clause that catches it: the facts still state copper on the
  // far side, and `MICROSTRIP_CROSS_SECTION` requires there be none.
  const clause = MICROSTRIP_EXTRACTION.find((c) => c.id === "air-above")!;
  assert.ok(clause, "the microstrip extraction must declare what makes it a microstrip");
  assert.match(String(clause.holds({ copperOnFarSide: true })), /STRIPLINE cross-section/);
  assert.equal(clause.holds({ copperOnFarSide: false }), true);
  // And the stripline extraction declares the mirror of it, so neither can be used for the other.
  const mirror = STRIPLINE_EXTRACTION.find((c) => c.id === "planes-both-sides")!;
  assert.equal(mirror.holds({ copperOnFarSide: true }), true);
  assert.match(String(mirror.holds({ copperOnFarSide: false })), /partly in air/);
});

test("A PLANE THAT IS NOT THE NEAREST ONE IS REFUSED — the copper in between is the reference", () => {
  // Naming B.Cu as the reference for a track on F.Cu is not a coarser choice: In1.Cu carries the
  // return current and shields the track from everything past it.
  const top = { lengthMm: 50, widthMm: 0.1, layer: "F.Cu", electrical: COPPER };
  assert.throws(
    () => extractTrack(top, BURIED, "B.Cu", 1e6, {}, PLANAR),
    /"In1\.Cu" is a conductor layer between "F\.Cu" and the reference plane "B\.Cu"/,
  );
});

test("A STRATIFIED DIELECTRIC IS REFUSED — both closed forms are single-substrate", () => {
  // The previous code took whichever dk it read LAST off the layers in between, so a 4.4 prepreg
  // against a 3.6 core silently answered from one of them. A choice nobody made.
  const mixed: LayerStack = {
    ...BURIED,
    layers: [
      { name: "F.Cu", role: "conductor", thickness: 0.035 },
      { name: "pre1", role: "dielectric", thickness: 0.1, material: { name: "prepreg", dk: 4.4 } },
      { name: "core", role: "dielectric", thickness: 0.1, material: { name: "core", dk: 3.6 } },
      { name: "In1.Cu", role: "conductor", thickness: 0.035 },
    ],
  };
  const t = { lengthMm: 50, widthMm: 0.25, layer: "F.Cu", electrical: COPPER };
  assert.throws(() => extractTrack(t, mixed, "In1.Cu", 1e6, {}, PLANAR), (e: Error) => {
    assert.match(e.message, /"homogeneous-dielectric"/);
    assert.match(e.message, /2 different/);
    return true;
  });
});

// ── THE PUBLISHED CONSTANTS ARE PINNED AT THE LIMIT, NOT MERELY GUARDED ─────────────────────────────
//
// A test that proves a guard EXISTS is not a test that proves it is AT THE PUBLISHED NUMBER. Measured
// with `scripts/testing/mutate.mjs` before these tests existed: widening stripline's W/(b-t) window from 0.35
// to 0.42 (a 20% WRONG constant) SURVIVED; so did t/b 0.25 -> 0.35, the via aspect 2 -> 3.5, and the
// lumped criterion lambda/10 -> lambda/5 — three orders of magnitude of slack on the last one.
// Microstrip's two clauses showed the standard that was available and not applied: they were already
// pinned by inclusive boundary tests at 20/20.01 and 16/16.0001.

test("STRIPLINE'S TWO WINDOWS ARE PINNED AT 0.35 AND 0.25, exactly where the form publishes them", () => {
  // b - t = 1 mm exactly, so the ratio is the width in mm and floating point is not in the way.
  assert.equal(0.35e-3 / (1e-3 - 0), 0.35, "the fixture straddles the limit exactly");
  assert.throws(() => stripline(0.35e-3, 1e-3, 0, 4.4), /"w-over-b-minus-t"/); // strictly less than
  assert.doesNotThrow(() => stripline(0.3499e-3, 1e-3, 0, 4.4));

  assert.equal(0.25e-3 / 1e-3, 0.25);
  assert.throws(() => stripline(0.1e-3, 1e-3, 0.25e-3, 4.4), /"t-over-b"/);
  assert.doesNotThrow(() => stripline(0.1e-3, 1e-3, 0.2499e-3, 4.4));

  // AND THE PUBLISHED TEXT CARRIES THE SAME NUMBERS as the predicate, so `requires` and `holds` cannot
  // drift into disagreeing — which is the exact pair this whole mechanism replaced.
  const w = STRIPLINE_FIT.find((c) => c.id === "w-over-b-minus-t")!;
  const tb = STRIPLINE_FIT.find((c) => c.id === "t-over-b")!;
  assert.match(w.requires, /0\.35/);
  assert.match(tb.requires, /0\.25/);
});

test("epsR HAS A LOWER BOUND AND IT IS 1 — below it a line is superluminal", () => {
  // Only the UPPER bound was ever tested. epsR < 1 is the physically more serious end: the wave would
  // travel faster than c, and both forms divide by sqrt(epsR) or sqrt(epsEff).
  assert.doesNotThrow(() => microstrip(0.3e-3, 0.2e-3, 1), "vacuum is admissible");
  assert.throws(() => microstrip(0.3e-3, 0.2e-3, 0.9999), /"eps-r"/);
  assert.throws(() => microstrip(0.3e-3, 0.2e-3, 0.5), /"eps-r"/);
  assert.throws(() => microstrip(0.3e-3, 0.2e-3, -2), /"eps-r"/);
  assert.doesNotThrow(() => stripline(0.1e-3, 1e-3, 0, 1));
  assert.throws(() => stripline(0.1e-3, 1e-3, 0, 0.9999), /"eps-r"/);
  assert.throws(() => stripline(0.1e-3, 1e-3, 0, -2), /"eps-r"/);
  assert.match(MICROSTRIP_FIT.find((c) => c.id === "eps-r")!.requires, /1 <= epsR <= 16/);
  assert.match(STRIPLINE_FIT.find((c) => c.id === "eps-r")!.requires, /epsR >= 1/);
});

test("THE VIA BARREL ASPECT IS PINNED AT 2, and the lumped criterion at lambda/10", () => {
  const board = (overallThickness: number): LayerStack => ({
    id: "s",
    domain: "pcb",
    units: "mm",
    layers: [{ name: "F.Cu", role: "conductor", thickness: 0.035 }],
    overallThickness,
  });
  assert.equal(0.6e-3 / 0.3e-3, 2, "the fixture straddles the limit exactly");
  assert.throws(() => extractVia({ drillMm: 0.3, sizeMm: 0.6 }, board(0.6), 1e6), /"barrel-aspect"/);
  assert.doesNotThrow(() => extractVia({ drillMm: 0.3, sizeMm: 0.6 }, board(0.6001), 1e6));
  assert.match(VIA_BARREL_PRECONDITION[0]!.requires, /h > 2d/);

  // lambda/10, decided at the extraction frequency. The frequency that puts a 50 mm run at exactly
  // 0.1 wavelengths is computed from the epsEff the form itself produces, so this pins the THRESHOLD
  // rather than a fixture that happens to be far from it.
  const track = { lengthMm: 50, widthMm: 0.25, layer: "F.Cu", electrical: COPPER };
  const epsEff = microstrip(0.25e-3, 0.2e-3, 4.4).epsEff;
  const fAt = (n: number) => (n * C0) / (0.05 * Math.sqrt(epsEff));
  assert.doesNotThrow(() => extractTrack(track, stackWith(), "In1.Cu", fAt(0.1), {}, PLANAR));
  assert.throws(
    () => extractTrack(track, stackWith(), "In1.Cu", fAt(0.1 * (1 + 1e-9)), {}, PLANAR),
    /"electrically-short"/,
  );
  assert.match(
    PLANAR_CROSS_SECTION.find((c) => c.id === "electrically-short")!.requires,
    /lambda\/10/,
  );
});

test("THE CONDUCTOR'S OWN DECLARATION IS WHAT R IS COMPUTED FROM, not the layer stack's", () => {
  // MEASURED defect this closes: `ConductorElectrical.conductivitySPerM` was WRITE-ONLY. Every
  // conductor declared it, `extractTrack` re-derived resistivity from `layer.material?.conductivity`
  // on the LAYER STACK (absent on every real KiCad board, so a third constant in this file answered),
  // and a verifier stamped ALUMINIUM on every lowered conductor with the whole suite staying green.
  //
  // The anchor is IEC 60028, restated: 100 % IACS is exactly 1/58 Ω·mm²/m = 1.724138e-8 Ω·m.
  const IACS_RHO = (1 / 58) * 1e-6;
  const geometry = { lengthMm: 100, widthMm: 0.25, layer: "F.Cu" as const };
  const area = 0.25e-3 * 0.035e-3;

  const copper = extractTrack(
    { ...geometry, electrical: COPPER },
    stackWith(),
    "In1.Cu",
    1e6,
    {},
    PLANAR,
  );
  rel(copper.resistanceOhm, (IACS_RHO * 0.1) / area, 1e-9, "R = rho·l/A at the IACS value");

  // A DIFFERENT METAL GIVES A DIFFERENT ANSWER, in exact inverse proportion to what it declares.
  // 6061 aluminium is 3.5e7 S/m — the value the verifier's mutation used.
  const aluminium = extractTrack(
    { ...geometry, electrical: { ...COPPER, conductivitySPerM: 3.5e7 } },
    stackWith(),
    "In1.Cu",
    1e6,
    {},
    PLANAR,
  );
  rel(
    aluminium.resistanceOhm / copper.resistanceOhm,
    COPPER_CONDUCTIVITY_S_PER_M / 3.5e7,
    1e-9,
    "R scales as 1/sigma",
  );

  // AND THE LAYER STACK'S OWN `material.conductivity` NO LONGER ANSWERS. A stack claiming aluminium
  // under a conductor that declares copper extracts COPPER — there is one account of what the metal
  // is, and it is the conductor's.
  const lying = stackWith({
    layers: [
      { name: "F.Cu", role: "conductor", thickness: 0.035, material: { name: "Al", conductivity: 3.5e7 } },
      { name: "core", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
      { name: "In1.Cu", role: "conductor", thickness: 0.035 },
    ],
  });
  const unmoved = extractTrack(
    { ...geometry, electrical: COPPER },
    lying,
    "In1.Cu",
    1e6,
    {},
    PLANAR,
  );
  rel(unmoved.resistanceOhm, copper.resistanceOhm, 1e-12, "the stack does not override the body");

  // The temperature coefficient applies to the declared value, uniformly. It used to apply ONLY when
  // the stack stated no conductivity, and be silently ignored when it did.
  const hot = extractTrack(
    { ...geometry, electrical: COPPER },
    stackWith(),
    "In1.Cu",
    1e6,
    { temperatureC: 85 },
    PLANAR,
  );
  rel(hot.resistanceOhm / copper.resistanceOhm, 1 + 3.93e-3 * 65, 1e-9, "alpha·(T−20)");
});
