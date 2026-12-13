/**
 * AC ANALYSIS — tests, every one of them anchored OUTSIDE this code.
 *
 * The rule these obey (docs/operations/ENGINEERING_LESSONS.md, "a test written from current output locks the
 * bug in"): not one assertion here compares ac.ts against ac.ts. Every expected number is either a
 * closed-form transfer function evaluated independently in the test, a published filter polynomial, a
 * physical constant times a textbook formula, or a mathematical invariant that holds regardless of
 * implementation. Where a number is written as a literal, its derivation is written beside it.
 *
 * TWO MUST-FAIL CONTROLS are built here on purpose — a magnitude-only responder and a sign-flipped
 * inductor — and each is shown to PASS the weak version of a test and FAIL the strong one. Without
 * them, "the tests are green" and "the tests can tell" are the same sentence.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AcCapacitor,
  AcCoupledInductors,
  AcCpe,
  AcCurrentSource,
  AcDiode,
  AcInductor,
  AcResistor,
  AcVccs,
  AcVoltageSource,
  BOLTZMANN,
  ELEMENTARY_CHARGE,
  ComplexSystem,
  GROUND,
  acSweep,
  complexAbs,
  complexDiv,
  cpeAdmittance,
  entry,
  groupDelay,
  junctionSmallSignal,
  magnitudeDb,
  noiseAnalysis,
  phaseDegrees,
  portImpedance,
  response,
  solveAcAt,
  stampAdmittance,
  sweepFrequencies,
  thermalVoltage,
  transferFunction,
  unwrapPhaseDeg,
  zeroIndependentSources,
  type AcDevice,
  type AcSweepSpec,
  type Complex,
  type ComplexStampTarget,
  type Index,
} from "./ac";

// ── Assertion helpers ───────────────────────────────────────────────────────────────────────────────

function near(actual: number, expected: number, tol: number, what: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${what}: expected ${expected}, got ${actual} (|Δ| = ${Math.abs(actual - expected)} > ${tol})`,
  );
}

function nearRel(actual: number, expected: number, rel: number, what: string): void {
  const err = Math.abs(actual - expected) / Math.abs(expected);
  assert.ok(err <= rel, `${what}: expected ${expected}, got ${actual} (rel err ${err} > ${rel})`);
}

function nearComplex(actual: Complex, expected: Complex, tol: number, what: string): void {
  near(actual.re, expected.re, tol, `${what} (real part)`);
  near(actual.im, expected.im, tol, `${what} (imaginary part)`);
}

/** −3.0103 dB, i.e. 20·log₁₀(1/√2). The half-power point, by definition of the decibel. */
const HALF_POWER_DB = -10 * Math.log10(2); // = -3.0102999566398120

// ── Circuit builders ────────────────────────────────────────────────────────────────────────────────

const IN: Index = 0;

/** V1 → R → node OUT → C → ground. The textbook single-pole low-pass. */
function rcLowPass(r: number, c: number): { devices: AcDevice[]; nodeCount: number; out: Index } {
  const OUT: Index = 1;
  return {
    devices: [
      new AcVoltageSource("V1", IN, GROUND, 1),
      new AcResistor("R1", IN, OUT, r),
      new AcCapacitor("C1", OUT, GROUND, c),
    ],
    nodeCount: 2,
    out: OUT,
  };
}

/** V1 → L → C → R → ground. Output across R, so V_out/V_in is the series-RLC BANDPASS. */
function seriesRlcBandpass(
  r: number,
  l: number,
  c: number,
  inductor: (ref: string, a: Index, b: Index, l: number) => AcDevice = (ref, a, b, ll) =>
    new AcInductor(ref, a, b, ll),
): { devices: AcDevice[]; nodeCount: number; out: Index } {
  const MID: Index = 1;
  const OUT: Index = 2;
  return {
    devices: [
      new AcVoltageSource("V1", IN, GROUND, 1),
      inductor("L1", IN, MID, l),
      new AcCapacitor("C1", MID, OUT, c),
      new AcResistor("R1", OUT, GROUND, r),
    ],
    nodeCount: 3,
    out: OUT,
  };
}

/** V1 → R → L → node OUT → C → ground. The second-order low-pass; damping set by R. */
function rlcLowPass(
  r: number,
  l: number,
  c: number,
): {
  devices: AcDevice[];
  nodeCount: number;
  out: Index;
} {
  const MID: Index = 1;
  const OUT: Index = 2;
  return {
    devices: [
      new AcVoltageSource("V1", IN, GROUND, 1),
      new AcResistor("R1", IN, MID, r),
      new AcInductor("L1", MID, OUT, l),
      new AcCapacitor("C1", OUT, GROUND, c),
    ],
    nodeCount: 3,
    out: OUT,
  };
}

// ── The two must-fail controls ──────────────────────────────────────────────────────────────────────

/**
 * CONTROL A — the implementation that computes |Z| correctly and throws the phase away.
 *
 * It is not a straw man: dropping to magnitudes is what you get if you build the divider out of
 * impedance MODULI instead of phasors, and it reproduces the entire RC magnitude curve to the last
 * digit. Only a phase assertion can see the difference.
 */
function magnitudeOnlyRc(
  r: number,
  c: number,
  freq: number,
): { magnitudeDb: number; phaseDeg: number } {
  const w = 2 * Math.PI * freq;
  const zc = 1 / (w * c);
  return { magnitudeDb: 20 * Math.log10(zc / Math.hypot(r, zc)), phaseDeg: 0 };
}

/**
 * CONTROL B — an inductor whose admittance is `+j/(ωL)` instead of `−j/(ωL)`.
 *
 * A plausible slip: the impedance is `+jωL`, and inverting it is where the sign goes. The element still
 * has the right magnitude of reactance at every frequency, so a lot of plots still look like plots.
 */
class SignFlippedInductor implements AcDevice {
  readonly nodes: readonly Index[];
  constructor(
    readonly ref: string,
    private readonly a: Index,
    private readonly b: Index,
    private readonly l: number,
  ) {
    this.nodes = [a, b];
  }
  stampAc(t: ComplexStampTarget, ctx: { omega: number }): void {
    stampAdmittance(t, this.a, this.b, 0, +1 / (ctx.omega * this.l)); // WRONG ON PURPOSE
  }
}

// ── Complex LU ──────────────────────────────────────────────────────────────────────────────────────

test("complex LU matches a 2×2 solved by Cramer's rule by hand", () => {
  // A = [[1+2i, 3−i], [2, −1+i]],  b = [5, 1−3i].
  //
  // det A = (1+2i)(−1+i) − 2(3−i) = (−3−i) − (6−2i) = −9+i.
  // x₁ = [5(−1+i) − (3−i)(1−3i)] / det = [(−5+5i) − (−10i)] / det = (−5+15i)/(−9+i)
  //    = (−5+15i)(−9−i)/82 = (60−130i)/82.
  // x₂ = [(1+2i)(1−3i) − 2·5] / det = (7−i−10)/(−9+i) = (−3−i)(−9−i)/82 = (26+12i)/82.
  // Verified by back-substitution on paper: row 1 gives 410/82 = 5, row 2 gives (82−246i)/82 = 1−3i.
  const s = new ComplexSystem(2);
  s.addAComplex(0, 0, 1, 2);
  s.addAComplex(0, 1, 3, -1);
  s.addAComplex(1, 0, 2, 0);
  s.addAComplex(1, 1, -1, 1);
  s.addBComplex(0, 5, 0);
  s.addBComplex(1, 1, -3);

  const x = s.solve();
  assert.ok(x !== null, "the system is nonsingular (det = −9+i) and must solve");
  nearComplex(entry(x, 0), { re: 60 / 82, im: -130 / 82 }, 1e-12, "x₁");
  nearComplex(entry(x, 1), { re: 26 / 82, im: 12 / 82 }, 1e-12, "x₂");
});

test("complex LU pivots — a zero on the diagonal is not a failure", () => {
  // [[0, 1], [1, 0]]·x = [i, 2] swaps the entries: x = [2, i]. Without partial pivoting the first
  // elimination step divides by zero, which is exactly the MNA case a voltage source row creates.
  const s = new ComplexSystem(2);
  s.addAComplex(0, 1, 1, 0);
  s.addAComplex(1, 0, 1, 0);
  s.addBComplex(0, 0, 1);
  s.addBComplex(1, 2, 0);
  const x = s.solve();
  assert.ok(x !== null);
  nearComplex(entry(x, 0), { re: 2, im: 0 }, 1e-15, "x₁");
  nearComplex(entry(x, 1), { re: 0, im: 1 }, 1e-15, "x₂");
});

test("a singular complex matrix returns null rather than a number", () => {
  // Two identical rows: rank 1, no unique solution. This is what a floating node looks like.
  const s = new ComplexSystem(2);
  s.addAComplex(0, 0, 1, 1);
  s.addAComplex(1, 0, 1, 1);
  s.addBComplex(0, 1, 0);
  assert.equal(s.solve(), null);
  assert.equal(s.lastPivotRatio, 0);
});

test("the adjoint solve satisfies the identity it exists for: eᵀA⁻¹b = x̂ᵀb", () => {
  // The whole of noise analysis rests on this identity, so it is checked against a direct solve of the
  // ORIGINAL system rather than against another transposed one. Fixed, arbitrary, non-symmetric A.
  const A: readonly (readonly [number, number])[][] = [
    [
      [2, 1],
      [-1, 3],
      [0.5, -2],
    ],
    [
      [4, -1],
      [1, 1],
      [-3, 0],
    ],
    [
      [0, 2],
      [2, -0.5],
      [1, 1],
    ],
  ];
  const b: readonly (readonly [number, number])[] = [
    [1, 0],
    [0, -2],
    [3, 1],
  ];
  const fill = (s: ComplexSystem) => {
    for (let r = 0; r < 3; r++)
      for (let c = 0; c < 3; c++) {
        const v = A[r]![c]!;
        s.addAComplex(r, c, v[0], v[1]);
      }
  };

  const direct = new ComplexSystem(3);
  fill(direct);
  for (let r = 0; r < 3; r++) direct.addBComplex(r, b[r]![0], b[r]![1]);
  const x = direct.solve();
  assert.ok(x !== null);
  const out: Index = 1;
  const vDirect = entry(x, out);

  const adjoint = new ComplexSystem(3);
  fill(adjoint);
  adjoint.addBComplex(out, 1, 0); // e = unit vector at the output row
  const xhat = adjoint.solveTransposed();
  assert.ok(xhat !== null);
  let re = 0;
  let im = 0;
  for (let r = 0; r < 3; r++) {
    const h = entry(xhat, r);
    re += h.re * b[r]![0] - h.im * b[r]![1];
    im += h.re * b[r]![1] + h.im * b[r]![0];
  }
  nearComplex({ re, im }, vDirect, 1e-12, "x̂ᵀb against eᵀA⁻¹b");
});

// ── RC low-pass: the closed form H(jω) = 1/(1 + jωRC) ───────────────────────────────────────────────

const R_RC = 1e3;
const C_RC = 1e-6;
const FC_RC = 1 / (2 * Math.PI * R_RC * C_RC); // 159.15494309189535 Hz

/** The analytic answer, computed in the test and owing nothing to ac.ts. */
function rcClosedForm(freq: number): Complex {
  const x = 2 * Math.PI * freq * R_RC * C_RC;
  return complexDiv({ re: 1, im: 0 }, { re: 1, im: x });
}

test("RC low-pass is exactly −3.0103 dB and exactly −45° at its corner", () => {
  const { devices, nodeCount, out } = rcLowPass(R_RC, C_RC);
  const sol = solveAcAt(devices, nodeCount, FC_RC);
  const h = complexDiv(entry(sol.x, out), entry(sol.x, IN));
  // At ω = 1/RC the impedance divider is 1/(1+j): magnitude 1/√2, phase −45°. Both exact, and both
  // named on every filter datasheet ever printed.
  near(magnitudeDb(h), HALF_POWER_DB, 1e-9, "corner magnitude");
  near(phaseDegrees(h), -45, 1e-9, "corner phase");
});

test("RC low-pass matches 1/(1+jωRC) at every frequency of a five-decade sweep", () => {
  const { devices, nodeCount, out } = rcLowPass(R_RC, C_RC);
  const spec: AcSweepSpec = { kind: "decade", start: FC_RC / 100, stop: FC_RC * 1e3, points: 40 };
  const res = acSweep(devices, nodeCount, spec);
  const h = transferFunction(res, out, IN);
  assert.equal(h.length, res.frequencies.length);
  for (const p of h) {
    const want = rcClosedForm(p.freq);
    nearRel(complexAbs(p.value), complexAbs(want), 1e-12, `|H| at ${p.freq} Hz`);
    near(p.phaseDeg, phaseDegrees(want), 1e-9, `∠H at ${p.freq} Hz`);
  }
});

test("RC low-pass rolls off at −20 dB per decade (the SLOPE, not a point)", () => {
  // A single pole's asymptotic slope is exactly −20 dB/decade — 6.0206 dB/octave. Measured far out,
  // where the closed form's own residual (−10·log₁₀(1+x²) versus −20·log₁₀ x) has decayed to nothing:
  // at x = 10⁴ and 10⁵ the analytic slope is −19.999999957, so a 1e-6 window is a real claim.
  const { devices, nodeCount, out } = rcLowPass(R_RC, C_RC);
  const f1 = FC_RC * 1e4;
  const f2 = FC_RC * 1e5;
  const s1 = solveAcAt(devices, nodeCount, f1);
  const s2 = solveAcAt(devices, nodeCount, f2);
  const db1 = magnitudeDb(complexDiv(entry(s1.x, out), entry(s1.x, IN)));
  const db2 = magnitudeDb(complexDiv(entry(s2.x, out), entry(s2.x, IN)));
  near(db2 - db1, -20, 1e-6, "roll-off per decade");

  // And a per-octave restatement of the same physics, one decade lower: −20 dB/decade is
  // −20·log₁₀(2) = −6.0205999 dB/octave. A simulator with a factor-of-two error in the decibel
  // definition passes neither.
  const s3 = solveAcAt(devices, nodeCount, FC_RC * 2e3);
  const s4 = solveAcAt(devices, nodeCount, FC_RC * 4e3);
  const db3 = magnitudeDb(complexDiv(entry(s3.x, out), entry(s3.x, IN)));
  const db4 = magnitudeDb(complexDiv(entry(s4.x, out), entry(s4.x, IN)));
  near(db4 - db3, -20 * Math.log10(2), 1e-6, "roll-off per octave");
});

test("RC phase tracks −arctan(ωRC) across four decades", () => {
  // The phase is where a magnitude-only implementation dies — see the control below.
  const { devices, nodeCount, out } = rcLowPass(R_RC, C_RC);
  for (const x of [0.01, 0.1, 1, 10, 100]) {
    const f = FC_RC * x;
    const sol = solveAcAt(devices, nodeCount, f);
    const h = complexDiv(entry(sol.x, out), entry(sol.x, IN));
    const expected = -Math.atan(2 * Math.PI * f * R_RC * C_RC) * (180 / Math.PI);
    near(phaseDegrees(h), expected, 1e-9, `phase at ωRC = ${x}`);
  }
});

test("MUST-FAIL CONTROL A: a magnitude-only implementation passes every magnitude test and fails phase", () => {
  const { devices, nodeCount, out } = rcLowPass(R_RC, C_RC);
  for (const x of [0.1, 1, 10]) {
    const f = FC_RC * x;
    const sol = solveAcAt(devices, nodeCount, f);
    const h = complexDiv(entry(sol.x, out), entry(sol.x, IN));
    const wrong = magnitudeOnlyRc(R_RC, C_RC, f);
    // Indistinguishable on magnitude — this is why a magnitude-only test suite proves nothing.
    near(wrong.magnitudeDb, magnitudeDb(h), 1e-12, `control A magnitude at ωRC = ${x}`);
    // And plainly wrong on phase. At the corner the true phase is −45° and the control says 0°.
    assert.ok(
      Math.abs(wrong.phaseDeg - phaseDegrees(h)) > 5,
      `control A must disagree on phase at ωRC = ${x}, but it reported ${wrong.phaseDeg}° against ` +
        `${phaseDegrees(h)}° — the phase assertions above would then have no discriminating power`,
    );
  }
});

// ── Series RLC: three independent consequences of one circuit ───────────────────────────────────────

const R_RLC = 10;
const L_RLC = 1e-3;
const C_RLC = 1e-6;
const F0_RLC = 1 / (2 * Math.PI * Math.sqrt(L_RLC * C_RLC)); // 5032.921210448704 Hz
const Q_RLC = (1 / R_RLC) * Math.sqrt(L_RLC / C_RLC); // 3.1622776601683795
const BW_RLC = F0_RLC / Q_RLC; // 1591.5494309189535 Hz — and independently R/(2πL)

test("series RLC resonates at f₀ = 1/(2π√(LC)) with unity gain and zero phase", () => {
  const { devices, nodeCount, out } = seriesRlcBandpass(R_RLC, L_RLC, C_RLC);
  const sol = solveAcAt(devices, nodeCount, F0_RLC);
  const h = complexDiv(entry(sol.x, out), entry(sol.x, IN));
  // At resonance jωL and 1/(jωC) cancel exactly, leaving Z = R, so V_R = V_in.
  nearRel(complexAbs(h), 1, 1e-12, "|H| at resonance");
  near(phaseDegrees(h), 0, 1e-9, "∠H at resonance");
});

test("series RLC −3 dB bandwidth equals f₀/Q, and equals R/(2πL)", () => {
  // The half-power frequencies solve ωL − 1/(ωC) = ±R:
  //   ω = ±R/2L + √((R/2L)² + ω₀²),  so ω_hi − ω_lo = R/L exactly and ω_hi·ω_lo = ω₀² exactly.
  const w0 = 2 * Math.PI * F0_RLC;
  const alpha = R_RLC / (2 * L_RLC);
  const root = Math.sqrt(alpha * alpha + w0 * w0);
  const fLo = (root - alpha) / (2 * Math.PI);
  const fHi = (root + alpha) / (2 * Math.PI);

  // The two closed-form facts, checked before the simulation is consulted at all.
  nearRel(fHi - fLo, BW_RLC, 1e-12, "analytic bandwidth against f₀/Q");
  nearRel(fHi - fLo, R_RLC / (2 * Math.PI * L_RLC), 1e-12, "analytic bandwidth against R/(2πL)");
  nearRel(fLo * fHi, F0_RLC * F0_RLC, 1e-12, "resonance is the geometric mean of the −3 dB points");

  // And now the simulation, at those two frequencies, must be exactly at half power.
  const { devices, nodeCount, out } = seriesRlcBandpass(R_RLC, L_RLC, C_RLC);
  for (const [label, f] of [
    ["lower", fLo],
    ["upper", fHi],
  ] as const) {
    const sol = solveAcAt(devices, nodeCount, f);
    const h = complexDiv(entry(sol.x, out), entry(sol.x, IN));
    near(magnitudeDb(h), HALF_POWER_DB, 1e-9, `${label} half-power point`);
    // ±45° is the other half of the half-power condition: |X| = R there, so ∠Z = ∓45°.
    near(Math.abs(phaseDegrees(h)), 45, 1e-9, `${label} half-power phase`);
  }

  // Q recovered from the simulated curve, against Q = (1/R)√(L/C).
  nearRel(F0_RLC / (fHi - fLo), Q_RLC, 1e-12, "Q from the −3 dB bandwidth");
});

test("series RLC is capacitive BELOW resonance and inductive ABOVE it", () => {
  // The sign of the phase, not its size. Below f₀ the capacitor dominates, the current leads, and the
  // voltage across R leads the source; above f₀ the inductor dominates and it lags. A simulator that
  // gets the reactance signs backwards produces a curve that never crosses zero.
  const { devices, nodeCount, out } = seriesRlcBandpass(R_RLC, L_RLC, C_RLC);
  const spec: AcSweepSpec = { kind: "decade", start: F0_RLC / 100, stop: F0_RLC * 100, points: 20 };
  const h = transferFunction(acSweep(devices, nodeCount, spec), out, IN);
  let below = 0;
  let above = 0;
  for (const p of h) {
    const detune = Math.abs(Math.log10(p.freq / F0_RLC));
    if (detune < 0.02) continue; // skip the immediate neighbourhood of the zero crossing
    if (p.freq < F0_RLC) {
      assert.ok(p.phaseDeg > 0, `phase at ${p.freq} Hz (below f₀) must lead, got ${p.phaseDeg}°`);
      below++;
    } else {
      assert.ok(p.phaseDeg < 0, `phase at ${p.freq} Hz (above f₀) must lag, got ${p.phaseDeg}°`);
      above++;
    }
  }
  assert.ok(below > 30 && above > 30, "the sweep must actually straddle resonance");
});

test("MUST-FAIL CONTROL B: a sign-flipped inductor never resonates", () => {
  const wrong = seriesRlcBandpass(
    R_RLC,
    L_RLC,
    C_RLC,
    (ref, a, b, l) => new SignFlippedInductor(ref, a, b, l),
  );
  const spec: AcSweepSpec = { kind: "decade", start: F0_RLC / 100, stop: F0_RLC * 100, points: 20 };
  const h = transferFunction(acSweep(wrong.devices, wrong.nodeCount, spec), wrong.out, IN);

  // With Y_L = +j/(ωL) both reactances are the same sign, so Z = R − j(ωL + 1/ωC) can never be real:
  // the phase is strictly positive everywhere and there is no resonance to find.
  for (const p of h)
    assert.ok(
      p.phaseDeg > 0,
      `the sign-flipped build should lead at every frequency; at ${p.freq} Hz it reported ${p.phaseDeg}°`,
    );

  // And its "resonant" gain is nowhere near unity — 10/|10 − j63.25| ≈ 0.156, i.e. −16.1 dB.
  const at0 = solveAcAt(wrong.devices, wrong.nodeCount, F0_RLC);
  const h0 = complexDiv(entry(at0.x, wrong.out), entry(at0.x, IN));
  assert.ok(
    Math.abs(complexAbs(h0) - 1) > 0.5,
    `the sign-flipped build must NOT show unity gain at f₀; it gave |H| = ${complexAbs(h0)}`,
  );

  // The correct build passes both of the assertions the control just failed, at the same frequencies.
  const right = seriesRlcBandpass(R_RLC, L_RLC, C_RLC);
  const rightH = transferFunction(acSweep(right.devices, right.nodeCount, spec), right.out, IN);
  assert.ok(
    rightH.some((p) => p.phaseDeg < 0),
    "the correct build must lag above resonance",
  );
});

// ── Second-order Butterworth: the published normalized polynomial ───────────────────────────────────

test("a second-order Butterworth realizes |H|² = 1/(1+u⁴) exactly", () => {
  // The normalized Butterworth polynomial of order 2 is B₂(s) = s² + √2·s + 1 (Zverev; every filter
  // table). Realized as an RLC low-pass, H = 1/(1 − u² + j·(R√(C/L))·u) with u = ω/ω₀, so choosing
  // R = √2·√(L/C) makes the damping term exactly √2 and hence |H|² = 1/((1−u²)² + 2u²) = 1/(1+u⁴) —
  // the maximally-flat magnitude, the defining property of the family.
  const l = 1e-3;
  const c = 1e-6;
  const r = Math.SQRT2 * Math.sqrt(l / c); // 44.721359549995796 Ω
  const f0 = 1 / (2 * Math.PI * Math.sqrt(l * c));
  const { devices, nodeCount, out } = rlcLowPass(r, l, c);
  const spec: AcSweepSpec = { kind: "decade", start: f0 / 100, stop: f0 * 100, points: 30 };
  const h = transferFunction(acSweep(devices, nodeCount, spec), out, IN);

  for (const p of h) {
    const u = p.freq / f0;
    const mag2 = p.value.re * p.value.re + p.value.im * p.value.im;
    nearRel(mag2, 1 / (1 + u * u * u * u), 1e-11, `|H|² at u = ${u}`);
  }

  // The corner is the half-power point by construction: |H(u=1)|² = 1/2.
  const at1 = solveAcAt(devices, nodeCount, f0);
  near(
    magnitudeDb(complexDiv(entry(at1.x, out), entry(at1.x, IN))),
    HALF_POWER_DB,
    1e-9,
    "Butterworth corner",
  );
});

test("Butterworth flatness: the first three derivatives of |H|² vanish at DC", () => {
  // Stated in the numerically clean form g(u) := 1/|H(u)|², which for a maximally flat second-order
  // response is exactly the polynomial 1 + u⁴. Then g′ = 4u³ and g″ = 12u², both → 0 as u → 0 while
  // the FOURTH derivative is 24 ≠ 0 — which is precisely what "maximally flat" asserts. Measuring the
  // SCALING (g′/u³ → 4, g″/u² → 12) rather than "is small" is what makes this discriminating: any
  // response with a nonzero second derivative fails it by orders of magnitude, as the control below shows.
  const l = 1e-3;
  const c = 1e-6;
  const r = Math.SQRT2 * Math.sqrt(l / c);
  const f0 = 1 / (2 * Math.PI * Math.sqrt(l * c));

  const g = (uu: number): number => {
    const { devices, nodeCount, out } = rlcLowPass(r, l, c);
    const sol = solveAcAt(devices, nodeCount, uu * f0);
    const hv = complexDiv(entry(sol.x, out), entry(sol.x, IN));
    return 1 / (hv.re * hv.re + hv.im * hv.im);
  };

  const u = 0.01;
  // The step is not free to choose. For g = 1 + u⁴ the central difference gives 4u³(1 + h²/u²) and the
  // second difference 12u²(1 + h²/6u²), so the truncation error is fixed by the RATIO h/u: at h/u =
  // 1/5 it is 4%, and at h/u = 1/50 it is 4e-4. Round-off pushes the other way (g ≈ 1 and the
  // differences are ~1e-9), so h/u = 1/50 sits in the middle with ~1e-7 of noise. Both windows below
  // are the analytic truncation, not a tolerance chosen to make the test pass.
  const step = u / 50;
  const gm = g(u - step);
  const g0 = g(u);
  const gp = g(u + step);
  const d1 = (gp - gm) / (2 * step);
  const d2 = (gp - 2 * g0 + gm) / (step * step);
  nearRel(d1 / (u * u * u), 4, 1e-3, "g′(u)/u³ → 4");
  nearRel(d2 / (u * u), 12, 1e-3, "g″(u)/u² → 12");

  // CONTROL: the same topology with Q = 1 instead of 1/√2 is NOT maximally flat — g(u) = 1 − u² + u⁴,
  // so g″(0) = −2 and the ratio g″/u² is −2/u² = −20000 rather than +12.
  const rQ1 = Math.sqrt(l / c);
  const gq = (uu: number): number => {
    const { devices, nodeCount, out } = rlcLowPass(rQ1, l, c);
    const sol = solveAcAt(devices, nodeCount, uu * f0);
    const hv = complexDiv(entry(sol.x, out), entry(sol.x, IN));
    return 1 / (hv.re * hv.re + hv.im * hv.im);
  };
  const q2 = (gq(u + step) - 2 * gq(u) + gq(u - step)) / (step * step);
  nearRel(q2, -2, 0.01, "the Q = 1 control's g″ is −2, not 12u²");
  assert.ok(
    Math.abs(q2 / (u * u) - 12) > 1000,
    "the flatness test must reject a non-Butterworth damping by a wide margin",
  );
});

// ── Constant-phase element ──────────────────────────────────────────────────────────────────────────

test("CPE at n = 1 IS a capacitor, bit for bit", () => {
  const q = 1e-6;
  for (const f of [1, 10, 1e3, 1e5]) {
    const w = 2 * Math.PI * f;
    const y = cpeAdmittance(q, 1, w);
    // Not "close to": exactly. sin((1−n)π/2) is sin(0), which is exactly zero in IEEE 754.
    assert.equal(y.re, 0, `CPE(n=1) must have exactly zero conductance at ${f} Hz`);
    assert.equal(y.im, w * q, `CPE(n=1) must be exactly jωC at ${f} Hz`);
  }
  // And the whole network response is identical, not merely similar.
  const spec: AcSweepSpec = { kind: "decade", start: 1, stop: 1e5, points: 10 };
  const cap = acSweep(
    [
      new AcVoltageSource("V1", IN, GROUND, 1),
      new AcResistor("R1", IN, 1, 1e3),
      new AcCapacitor("C1", 1, GROUND, q),
    ],
    2,
    spec,
  );
  const cpe = acSweep(
    [
      new AcVoltageSource("V1", IN, GROUND, 1),
      new AcResistor("R1", IN, 1, 1e3),
      new AcCpe("Z1", 1, GROUND, q, 1),
    ],
    2,
    spec,
  );
  for (let i = 0; i < cap.frequencies.length; i++)
    assert.deepEqual(
      Array.from(cpe.solutions[i]!),
      Array.from(cap.solutions[i]!),
      `CPE(n=1) and a capacitor must give identical solutions at ${cap.frequencies[i]} Hz`,
    );
});

test("CPE at n = 0 IS a resistor, bit for bit", () => {
  const r = 2200;
  const q = 1 / r;
  for (const f of [1, 10, 1e3, 1e5]) {
    const y = cpeAdmittance(q, 0, 2 * Math.PI * f);
    assert.equal(y.re, q, `CPE(n=0) must be exactly a conductance of 1/R at ${f} Hz`);
    assert.equal(y.im, 0, `CPE(n=0) must have exactly zero susceptance at ${f} Hz`);
  }
  const spec: AcSweepSpec = { kind: "decade", start: 1, stop: 1e5, points: 10 };
  const res = acSweep(
    [
      new AcVoltageSource("V1", IN, GROUND, 1),
      new AcResistor("R1", IN, 1, 1e3),
      new AcResistor("R2", 1, GROUND, r),
    ],
    2,
    spec,
  );
  const cpe = acSweep(
    [
      new AcVoltageSource("V1", IN, GROUND, 1),
      new AcResistor("R1", IN, 1, 1e3),
      new AcCpe("Z1", 1, GROUND, q, 0),
    ],
    2,
    spec,
  );
  for (let i = 0; i < res.frequencies.length; i++)
    assert.deepEqual(
      Array.from(cpe.solutions[i]!),
      Array.from(res.solutions[i]!),
      `CPE(n=0) and a resistor must give identical solutions at ${res.frequencies[i]} Hz`,
    );
});

test("CPE phase is CONSTANT at −n·90°, which no R/L/C network can do", () => {
  // The defining property, and the reason the element has its name. n = 0.8 is squarely in the
  // 0.7–0.9 band measured for electrode–electrolyte and electrode–skin interfaces.
  const q = 1e-6;
  const n = 0.8;
  const devices = [new AcCurrentSource("I1", GROUND, IN, 1), new AcCpe("Z1", IN, GROUND, q, n)];
  const spec: AcSweepSpec = { kind: "decade", start: 0.1, stop: 1e6, points: 12 };
  const z = response(acSweep(devices, 1, spec), IN); // one amp in, so V = Z
  for (const p of z) {
    near(p.phaseDeg, -n * 90, 1e-10, `∠Z at ${p.freq} Hz`);
    // |Z| = 1/(Q·ω^n), an exact power law over seven decades.
    nearRel(complexAbs(p.value), 1 / (q * Math.pow(p.omega, n)), 1e-12, `|Z| at ${p.freq} Hz`);
  }
  // Its magnitude slope is −n·20 dB/decade — between a resistor's 0 and a capacitor's −20.
  const first = z[0]!;
  const last = z[z.length - 1]!;
  near(
    (last.magnitudeDb - first.magnitudeDb) / Math.log10(last.freq / first.freq),
    -n * 20,
    1e-9,
    "CPE magnitude slope",
  );
});

// ── Group delay ─────────────────────────────────────────────────────────────────────────────────────

test("group delay of an RC low-pass matches RC/(1+(ωRC)²)", () => {
  // −dφ/dω for φ = −arctan(ωRC). At DC it is RC itself — the pole's time constant, 1 ms here.
  const { devices, nodeCount, out } = rcLowPass(R_RC, C_RC);
  const spec: AcSweepSpec = { kind: "decade", start: 10, stop: 1e4, points: 1000 };
  const h = transferFunction(acSweep(devices, nodeCount, spec), out, IN);
  const tau = groupDelay(h);
  assert.equal(tau.length, h.length);
  // Interior points only: the endpoints use a one-sided fit whose error constant is four times larger,
  // and saying so is more honest than quietly widening the window for everybody.
  for (let i = 1; i < h.length - 1; i++) {
    const p = h[i]!;
    const x = p.omega * R_RC * C_RC;
    nearRel(tau[i]!, (R_RC * C_RC) / (1 + x * x), 1e-5, `group delay at ${p.freq} Hz`);
  }
  // The ω → 0 LIMIT is RC itself, but 10 Hz is not ω → 0: at ωRC = 0.063 the true delay is already
  // 0.4% below RC, which the loop above confirms. Testing the limit needs a sweep that actually
  // approaches it — at 0.01 Hz, ωRC = 6.3e-5 and RC/(1+x²) differs from RC by 4e-9.
  const low = transferFunction(
    acSweep(devices, nodeCount, { kind: "decade", start: 0.01, stop: 1, points: 200 }),
    out,
    IN,
  );
  const lowTau = groupDelay(low);
  nearRel(lowTau[1]!, R_RC * C_RC, 1e-6, "group delay tends to RC as ω → 0");
});

test("phase unwrapping is what makes group delay finite through a folded response", () => {
  // A response has to rotate PAST −180° before atan2 folds it, so a second-order low-pass — which only
  // asymptotes to −180° — never exercises this at all. Three poles do: an R–L–C section followed by a
  // second R–C rotates to −270°, and the principal value jumps from about −180° to about +180° part
  // way through the sweep. That jump is the branch cut, not the circuit.
  const l = 1e-3;
  const c = 1e-6;
  const r = Math.SQRT2 * Math.sqrt(l / c);
  const f0 = 1 / (2 * Math.PI * Math.sqrt(l * c));
  const OUT: Index = 3;
  const devices: AcDevice[] = [
    new AcVoltageSource("V1", IN, GROUND, 1),
    new AcResistor("R1", IN, 1, r),
    new AcInductor("L1", 1, 2, l),
    new AcCapacitor("C1", 2, GROUND, c),
    new AcResistor("R2", 2, OUT, 1e3),
    new AcCapacitor("C2", OUT, GROUND, 1e-9),
  ];
  const spec: AcSweepSpec = { kind: "decade", start: f0 / 10, stop: f0 * 1000, points: 400 };
  const h = transferFunction(acSweep(devices, 4, spec), OUT, IN);

  // The fold really happens: some adjacent pair of principal values differs by more than 180°.
  let foldIndex = -1;
  for (let i = 1; i < h.length; i++)
    if (Math.abs(h[i]!.phaseDeg - h[i - 1]!.phaseDeg) > 180) foldIndex = i;
  assert.ok(
    foldIndex > 1,
    "the sweep must actually cross the branch cut for this test to mean anything",
  );

  // Unwrapped, the phase is monotone and reaches −270°: three poles, ninety degrees each.
  const unwrapped = unwrapPhaseDeg(h);
  for (let i = 1; i < unwrapped.length; i++)
    assert.ok(
      unwrapped[i]! <= unwrapped[i - 1]! + 1e-9,
      `unwrapped phase must fall monotonically through a cascade of poles; it rose at ${h[i]!.freq} Hz`,
    );
  assert.ok(
    unwrapped[unwrapped.length - 1]! < -265 && unwrapped[unwrapped.length - 1]! > -271,
    `three poles must end near −270°, got ${unwrapped[unwrapped.length - 1]}`,
  );

  // Group delay of a passive minimum-phase ladder is positive everywhere — an invariant of the network
  // class, not of this code — and it is finite through the fold.
  const tau = groupDelay(h);
  for (let i = 0; i < tau.length; i++) {
    assert.ok(Number.isFinite(tau[i]!), `group delay must be finite at ${h[i]!.freq} Hz`);
    assert.ok(
      tau[i]! > 0,
      `group delay of a passive ladder must be positive, got ${tau[i]} at ${h[i]!.freq} Hz`,
    );
  }

  // MUST-FAIL DEMONSTRATION: the same derivative taken on the WRAPPED phase puts a huge spike exactly
  // at the fold. Without unwrapping the group delay of any multi-pole filter is nonsense at one point,
  // and nowhere else — the easiest kind of bug to look at and not see.
  const wrappedTau =
    -((h[foldIndex]!.phaseDeg - h[foldIndex - 1]!.phaseDeg) * (Math.PI / 180)) /
    (h[foldIndex]!.omega - h[foldIndex - 1]!.omega);
  assert.ok(
    Math.abs(wrappedTau) > 1000 * Math.abs(tau[foldIndex]!),
    `the wrapped derivative must blow up at the fold (it gave ${wrappedTau} against the unwrapped ` +
      `${tau[foldIndex]}), or unwrapping would be a no-op worth deleting`,
  );
});

// ── Port impedance ──────────────────────────────────────────────────────────────────────────────────

test("input impedance of a series R–C is R − j/(ωC)", () => {
  const r = 1e3;
  const c = 1e-6;
  const devices = [new AcResistor("R1", IN, 1, r), new AcCapacitor("C1", 1, GROUND, c)];
  const spec: AcSweepSpec = { kind: "decade", start: 1, stop: 1e5, points: 20 };
  const zin = portImpedance(devices, 2, spec, IN);
  for (let i = 0; i < zin.frequencies.length; i++) {
    const w = 2 * Math.PI * zin.frequencies[i]!;
    nearComplex(
      zin.z[i]!,
      { re: r, im: -1 / (w * c) },
      Math.abs(r) * 1e-11,
      `Zin at ${zin.frequencies[i]} Hz`,
    );
  }
  // Where the reactance equals the resistance, Z = R(1 − j): |Z| = R√2 and ∠Z = −45°, exactly.
  const fx = 1 / (2 * Math.PI * r * c);
  const at = portImpedance(devices, 2, { kind: "linear", start: fx, stop: fx, points: 1 }, IN);
  nearRel(complexAbs(at.z[0]!), r * Math.SQRT2, 1e-11, "|Zin| where X = R");
  near(phaseDegrees(at.z[0]!), -45, 1e-9, "∠Zin where X = R");
});

test("output impedance of the RC low-pass is R∥(1/jωC), with the source switched off", () => {
  const { devices, nodeCount, out } = rcLowPass(R_RC, C_RC);
  const small = zeroIndependentSources(devices); // V1 at zero volts is a short — the textbook rule
  const spec: AcSweepSpec = { kind: "decade", start: 1, stop: 1e5, points: 20 };
  const zout = portImpedance(small, nodeCount, spec, out);
  for (let i = 0; i < zout.frequencies.length; i++) {
    const w = 2 * Math.PI * zout.frequencies[i]!;
    // R/(1 + jωRC)
    const want = complexDiv({ re: R_RC, im: 0 }, { re: 1, im: w * R_RC * C_RC });
    nearComplex(zout.z[i]!, want, R_RC * 1e-11, `Zout at ${zout.frequencies[i]} Hz`);
  }
});

test("Thévenin output impedance of a resistive divider is R1∥R2", () => {
  // 1 kΩ ∥ 3 kΩ = 750 Ω, real at every frequency. If the source were NOT zeroed the probe would read
  // the divider's output voltage as well and this number would be wrong — which is the whole point of
  // the zeroing step, so it is asserted rather than assumed.
  const devices = [
    new AcVoltageSource("V1", IN, GROUND, 5),
    new AcResistor("R1", IN, 1, 1e3),
    new AcResistor("R2", 1, GROUND, 3e3),
  ];
  const spec: AcSweepSpec = { kind: "decade", start: 1, stop: 1e4, points: 4 };
  const zout = portImpedance(zeroIndependentSources(devices), 2, spec, 1);
  for (const z of zout.z) nearComplex(z, { re: 750, im: 0 }, 1e-9, "R1∥R2");

  // With the source left live the reading is contaminated — the failure this API's contract warns about.
  const contaminated = portImpedance(devices, 2, spec, 1);
  assert.ok(
    Math.abs(contaminated.z[0]!.re - 750) > 1,
    "leaving the source on must visibly change the reading, or the zeroing step means nothing",
  );
});

// ── Nonlinear devices and the operating point ───────────────────────────────────────────────────────

test("a nonlinear device with no operating point THROWS", () => {
  const devices = [
    new AcVoltageSource("V1", IN, GROUND, 1),
    new AcResistor("R1", IN, 1, 1e3),
    new AcDiode("D1", 1, GROUND, { is: 1e-14 }),
  ];
  assert.throws(
    () => acSweep(devices, 2, { kind: "decade", start: 1, stop: 1e3, points: 4 }),
    /D1.*operating point/s,
    "linearizing about an unstated bias must be an error, not a default",
  );
});

test("a linearized diode is exactly a resistor of V_T/(I_D+I_S)", () => {
  // The textbook small-signal junction resistance: r_d = V_T/I_D, about 26 Ω at 1 mA and room
  // temperature. Checked as a divider against R, with r_d computed here from k, T and q.
  const temperature = 300;
  const is = 1e-14;
  const targetCurrent = 1e-3;
  const vt = thermalVoltage(temperature);
  const vd = vt * Math.log(targetCurrent / is + 1);
  const ss = junctionSmallSignal(vd, { is }, temperature);
  nearRel(ss.current, targetCurrent, 1e-12, "the bias really is 1 mA");
  const rd = 1 / ss.conductance;
  nearRel(rd, vt / (targetCurrent + is), 1e-12, "r_d = V_T/(I_D+I_S)");
  assert.ok(rd > 25 && rd < 27, `r_d at 1 mA should be the familiar ~26 Ω, got ${rd}`);

  const r = 1e3;
  const devices = [
    new AcVoltageSource("V1", IN, GROUND, 1),
    new AcResistor("R1", IN, 1, r),
    new AcDiode("D1", 1, GROUND, { is }),
  ];
  // Node 0 = 0 V (the source's own node is irrelevant to the diode), node 1 = v_d, index 2 = branch.
  const op = Float64Array.from([0, vd, 0]);
  const spec: AcSweepSpec = { kind: "decade", start: 1, stop: 1e6, points: 6 };
  const h = transferFunction(acSweep(devices, 2, spec, { op, temperature }), 1, IN);
  for (const p of h) {
    // No capacitance declared, so the divider is purely resistive at every frequency.
    nearRel(complexAbs(p.value), rd / (r + rd), 1e-12, `|H| at ${p.freq} Hz`);
    near(p.phaseDeg, 0, 1e-12, `∠H at ${p.freq} Hz`);
  }
});

test("a linearized diode with junction capacitance rolls off at 1/(2πr_d C_j)", () => {
  const temperature = 300;
  const is = 1e-14;
  const cj = 10e-12;
  const vt = thermalVoltage(temperature);
  const vd = vt * Math.log(1e-3 / is + 1);
  const rd = 1 / junctionSmallSignal(vd, { is, cj }, temperature).conductance;
  const r = 1e3;
  const devices = [
    new AcVoltageSource("V1", IN, GROUND, 1),
    new AcResistor("R1", IN, 1, r),
    new AcDiode("D1", 1, GROUND, { is, cj }),
  ];
  const op = Float64Array.from([0, vd, 0]);
  const spec: AcSweepSpec = { kind: "decade", start: 1e3, stop: 1e12, points: 15 };
  const h = transferFunction(acSweep(devices, 2, spec, { op, temperature }), 1, IN);
  for (const p of h) {
    // H = Z_d/(R + Z_d) with Z_d = 1/(g_d + jωC_j) — the closed form, evaluated independently.
    const zd = complexDiv({ re: 1, im: 0 }, { re: 1 / rd, im: p.omega * cj });
    const want = complexDiv(zd, { re: r + zd.re, im: zd.im });
    nearRel(complexAbs(p.value), complexAbs(want), 1e-11, `|H| at ${p.freq} Hz`);
    near(p.phaseDeg, phaseDegrees(want), 1e-8, `∠H at ${p.freq} Hz`);
  }
});

test("an ideal inductor has no admittance at DC and says so", () => {
  const devices = [
    new AcVoltageSource("V1", IN, GROUND, 1),
    new AcInductor("L1", IN, GROUND, 1e-3),
  ];
  assert.throws(
    () => acSweep(devices, 1, { kind: "linear", start: 0, stop: 0, points: 1 }),
    /inductor.*DC|DC.*short/i,
  );
});

// ── The sweep grid ──────────────────────────────────────────────────────────────────────────────────

test("sweep grids hit their endpoints exactly and use SPICE's per-decade convention", () => {
  const dec = sweepFrequencies({ kind: "decade", start: 1, stop: 1000, points: 10 });
  assert.equal(dec.length, 31, "three decades at ten points per decade, plus the endpoint");
  assert.equal(dec[0], 1);
  assert.equal(dec[30], 1000, "the last point must be the requested stop, not a rounding of it");
  assert.equal(dec[10], 10, "one decade in is exactly a factor of ten");

  const oct = sweepFrequencies({ kind: "octave", start: 1, stop: 8, points: 2 });
  assert.equal(oct.length, 7, "three octaves at two points per octave, plus the endpoint");
  assert.equal(oct[6], 8);
  assert.equal(oct[2], 2);

  const lin = sweepFrequencies({ kind: "linear", start: 0, stop: 100, points: 5 });
  assert.deepEqual(lin, [0, 25, 50, 75, 100]);

  assert.throws(
    () => sweepFrequencies({ kind: "decade", start: 0, stop: 10, points: 5 }),
    /positive/,
  );
  assert.throws(() => sweepFrequencies({ kind: "linear", start: 10, stop: 1, points: 5 }), /below/);
});

// ── Noise ───────────────────────────────────────────────────────────────────────────────────────────

test("a resistor's output noise is Johnson–Nyquist 4kTR, flat with frequency", () => {
  // 1928, and no fitted constant anywhere in it. At 290 K (the IEEE reference temperature) a 1 kΩ
  // resistor is the textbook 4 nV/√Hz.
  const r = 1e3;
  const t = 290;
  const res = noiseAnalysis({
    devices: [new AcResistor("R1", IN, GROUND, r)],
    nodeCount: 1,
    sweep: { kind: "decade", start: 1, stop: 1e6, points: 10 },
    output: IN,
    temperature: t,
  });
  const expected = 4 * BOLTZMANN * t * r; // 1.60155e-17 V²/Hz
  for (let i = 0; i < res.frequencies.length; i++)
    nearRel(res.outputPsd[i]!, expected, 1e-12, `PSD at ${res.frequencies[i]} Hz`);
  const density = res.outputDensity[0]!;
  assert.ok(
    density > 3.99e-9 && density < 4.01e-9,
    `1 kΩ at 290 K is the standard 4 nV/√Hz; got ${density}`,
  );
});

test("resistors in series add as RESISTANCES, not as voltages — Σ|H|²S, uncorrelated", () => {
  // 1 kΩ then 3 kΩ to ground, measured at the top: the answer must be 4kT(R1+R2) exactly, which is
  // the thermal noise of the 4 kΩ series resistance. Summing amplitudes instead of powers, or
  // double-counting a shared node, both break this and nothing else in the suite would notice.
  const r1 = 1e3;
  const r2 = 3e3;
  const t = 290;
  const res = noiseAnalysis({
    devices: [new AcResistor("R1", IN, 1, r1), new AcResistor("R2", 1, GROUND, r2)],
    nodeCount: 2,
    sweep: { kind: "decade", start: 1, stop: 1e3, points: 4 },
    output: IN,
    temperature: t,
  });
  const total = 4 * BOLTZMANN * t;
  nearRel(res.outputPsd[0]!, total * (r1 + r2), 1e-12, "series thermal noise");
  nearRel(res.contributions.get("R1")![0]!, total * r1, 1e-12, "R1's share is 4kT·R1");
  nearRel(res.contributions.get("R2")![0]!, total * r2, 1e-12, "R2's share is 4kT·R2");
});

test("kTC noise: an RC's total integrated noise is kT/C, independent of R", () => {
  // The famous invariant. ∫₀^∞ 4kTR/(1+(2πfRC)²) df = 4kTR · 1/(4RC) = kT/C, so the resistance
  // cancels completely: a bigger R makes more noise per hertz over a proportionally narrower band.
  // For 1 pF at 300 K it is the standard 64 µV rms. Two values of R are run to check the cancellation
  // is real and not an accident of one arithmetic path.
  const c = 1e-12;
  const t = 300;
  const expected = Math.sqrt((BOLTZMANN * t) / c); // 6.4358e-5 V
  assert.ok(
    expected > 64e-6 && expected < 64.5e-6,
    `kTC for 1 pF should be ~64 µV, got ${expected}`,
  );

  for (const r of [1e6, 1e4]) {
    const fc = 1 / (2 * Math.PI * r * c);
    const res = noiseAnalysis({
      devices: [new AcResistor("R1", IN, GROUND, r), new AcCapacitor("C1", IN, GROUND, c)],
      nodeCount: 1,
      // Ten decades centred well outside the corner. The band that is missing — below fc/10⁴ and above
      // fc·10⁶ — accounts for 6.5e-4 of the POWER, hence ~3e-4 of the rms, which is inside the window.
      sweep: { kind: "decade", start: fc / 1e4, stop: fc * 1e6, points: 200 },
      output: IN,
      temperature: t,
    });
    nearRel(res.totalRms, expected, 2e-3, `integrated noise for R = ${r}`);
  }
});

test("a junction's shot noise is exactly HALF the thermal noise of an equal resistance", () => {
  // 2qI against 4kT/r_d, with r_d = V_T/I: the shot term is 2qI = 2kT/(q·r_d)·q = 2kT/r_d, i.e. half
  // of 4kT/r_d. A century-old identity, and it ties the two noise mechanisms to each other rather than
  // to this file. The residual is the I_S in r_d = V_T/(I_D+I_S), which is 1e-11 of the answer.
  const temperature = 300;
  const is = 1e-14;
  const vt = thermalVoltage(temperature);
  const vd = vt * Math.log(1e-3 / is + 1);
  const ss = junctionSmallSignal(vd, { is }, temperature);
  const rd = 1 / ss.conductance;

  const shot = noiseAnalysis({
    devices: [new AcDiode("D1", IN, GROUND, { is })],
    nodeCount: 1,
    sweep: { kind: "decade", start: 1, stop: 1e4, points: 4 },
    output: IN,
    op: Float64Array.from([vd]),
    temperature,
  });
  // Directly: |Z|²·2qI with Z = r_d.
  nearRel(
    shot.outputPsd[0]!,
    rd * rd * 2 * ELEMENTARY_CHARGE * ss.current,
    1e-12,
    "shot noise = r_d²·2qI",
  );
  // And the invariant.
  nearRel(
    shot.outputPsd[0]!,
    0.5 * 4 * BOLTZMANN * temperature * rd,
    1e-9,
    "shot = ½ · thermal(r_d)",
  );
});

test("flicker noise falls as exactly 1/f — a decade is a factor of ten in power", () => {
  const r = 1e3;
  const res = noiseAnalysis({
    devices: [new AcResistor("R1", IN, GROUND, r)],
    nodeCount: 1,
    sweep: { kind: "decade", start: 1, stop: 1e4, points: 1 },
    output: IN,
    temperature: 290,
    extraSources: [
      { kind: "flicker", ref: "F1", a: IN, b: GROUND, kf: 1e-16, current: 1e-3, af: 1, ef: 1 },
    ],
  });
  const f = res.contributions.get("F1")!;
  assert.equal(f.length, 5);
  for (let i = 1; i < f.length; i++)
    nearRel(f[i - 1]! / f[i]!, 10, 1e-12, "one decade of 1/f noise is a factor of ten");
  // Its absolute value: |Z|²·KF·I^AF/f, with Z = R here.
  nearRel(f[0]!, r * r * ((1e-16 * 1e-3) / 1), 1e-12, "flicker PSD at 1 Hz");
  // 1/f has no value at DC and must refuse rather than return Infinity.
  assert.throws(
    () =>
      noiseAnalysis({
        devices: [new AcResistor("R1", IN, GROUND, r)],
        nodeCount: 1,
        sweep: { kind: "linear", start: 0, stop: 0, points: 1 },
        output: IN,
        extraSources: [{ kind: "flicker", ref: "F1", a: IN, b: GROUND, kf: 1e-16, current: 1e-3 }],
      }),
    /diverges at DC|0 Hz/,
  );
});

test("noise through a NON-RECIPROCAL network — the test that the adjoint is actually transposed", () => {
  // Every R/L/C network is reciprocal, so its MNA matrix is symmetric and Aᵀ = A: a noise analysis that
  // forgot to transpose gives the right answer on all of them. A controlled source breaks the symmetry,
  // and that is the only place the bug can be seen. (Found exactly this way: swapping solveTransposed()
  // for solve() left every other test in this file green.)
  //
  // A transconductance stage: R_s from the input node to ground, a VCCS of g_m driving the output node,
  // R_L from output to ground. Then
  //
  //     A = [[1/R_s, 0], [g_m, 1/R_L]]   — plainly not symmetric,
  //
  // and Aᵀx̂ = e_out gives x̂_out = R_L, x̂_in = −R_s·g_m·R_L. So the source resistor's thermal noise
  // reaches the output multiplied by the stage gain g_m·R_L — the textbook result — while the load
  // resistor contributes its own 4kT·R_L. An untransposed solve gives x̂_in = 0 and loses the first
  // term entirely, which for g_m·R_L = 200 is a factor of 4000 in output power.
  const rs = 1e3;
  const rl = 1e4;
  const gm = 0.02; // 20 mS, so the voltage gain is g_m·R_L = 200
  const t = 290;
  const OUT: Index = 1;
  const devices: AcDevice[] = [
    new AcResistor("Rs", IN, GROUND, rs),
    // An IDEAL VCCS is noiseless; a real device's noise would be an explicit input-referred source.
    new AcVccs("G1", OUT, GROUND, IN, GROUND, gm),
    new AcResistor("RL", OUT, GROUND, rl),
  ];

  // First confirm the topology really is a g_m stage of gain g_m·R_L, driven by one amp into the input.
  const gain = solveAcAt([...devices, new AcCurrentSource("I1", GROUND, IN, 1)], 2, 1e3);
  nearRel(complexAbs(entry(gain.x, IN)), rs, 1e-12, "input node sees R_s");
  nearRel(complexAbs(entry(gain.x, OUT)), rs * gm * rl, 1e-12, "stage gain is g_m·R_L");

  const res = noiseAnalysis({
    devices,
    nodeCount: 2,
    sweep: { kind: "decade", start: 1, stop: 1e4, points: 4 },
    output: OUT,
    temperature: t,
  });
  const kt4 = 4 * BOLTZMANN * t;
  nearRel(
    res.contributions.get("Rs")![0]!,
    kt4 * rs * (gm * rl) ** 2,
    1e-12,
    "R_s referred to the output",
  );
  nearRel(res.contributions.get("RL")![0]!, kt4 * rl, 1e-12, "R_L's own thermal noise");
  nearRel(
    res.outputPsd[0]!,
    kt4 * (rs * (gm * rl) ** 2 + rl),
    1e-12,
    "total output noise of the stage",
  );
  // The amplified source noise dominates by 4000×; an untransposed adjoint would report only R_L.
  assert.ok(
    res.contributions.get("Rs")![0]! > 1000 * res.contributions.get("RL")![0]!,
    "the amplified input noise must dominate, or this test cannot see a missing transpose",
  );
});

test("noise contributions sum to the reported total", () => {
  // An invariant of the bookkeeping rather than of the physics, and the one that catches a source
  // silently dropped from the table while still counted in the sum, or vice versa.
  const res = noiseAnalysis({
    devices: [
      new AcResistor("R1", IN, 1, 1e3),
      new AcResistor("R2", 1, GROUND, 3e3),
      new AcCapacitor("C1", 1, GROUND, 1e-9),
    ],
    nodeCount: 2,
    sweep: { kind: "decade", start: 10, stop: 1e6, points: 8 },
    output: 1,
  });
  for (let i = 0; i < res.frequencies.length; i++) {
    let sum = 0;
    for (const row of res.contributions.values()) sum += row[i]!;
    nearRel(sum, res.outputPsd[i]!, 1e-12, `contribution sum at ${res.frequencies[i]} Hz`);
  }
});

// ── Superposition, the invariant the whole linear premise rests on ──────────────────────────────────

test("the response is exactly proportional to the drive — this analysis is LINEAR by construction", () => {
  // Doubling the source doubles every node voltage to the last bit. It is also the honest statement of
  // what AC analysis cannot see: a real amplifier that slews would not do this, and nothing here can
  // tell you that. Stated as a test because a "small-signal" analysis that was subtly amplitude-
  // dependent would be wrong in a way no filter response reveals.
  const build = (amplitude: number): AcDevice[] => [
    new AcVoltageSource("V1", IN, GROUND, amplitude),
    new AcResistor("R1", IN, 1, R_RC),
    new AcCapacitor("C1", 1, GROUND, C_RC),
  ];
  const spec: AcSweepSpec = { kind: "decade", start: 1, stop: 1e4, points: 6 };
  const one = acSweep(build(1), 2, spec);
  const seven = acSweep(build(7), 2, spec);
  for (let i = 0; i < one.frequencies.length; i++) {
    const a = entry(one.solutions[i]!, 1);
    const b = entry(seven.solutions[i]!, 1);
    nearRel(b.re, 7 * a.re, 1e-13, `real part at ${one.frequencies[i]} Hz`);
    nearRel(b.im, 7 * a.im, 1e-13, `imaginary part at ${one.frequencies[i]} Hz`);
  }
});

test("a source phase shift rotates the answer and changes nothing else", () => {
  // Another consequence of linearity with an external anchor: driving at 90° must multiply every
  // phasor by exactly j. A stamp that put the phase on the wrong side of the equation would still
  // produce a correct-looking magnitude plot.
  const spec: AcSweepSpec = { kind: "decade", start: 10, stop: 1e4, points: 6 };
  const at0 = acSweep(
    [
      new AcVoltageSource("V1", IN, GROUND, 1, 0),
      new AcResistor("R1", IN, 1, R_RC),
      new AcCapacitor("C1", 1, GROUND, C_RC),
    ],
    2,
    spec,
  );
  const at90 = acSweep(
    [
      new AcVoltageSource("V1", IN, GROUND, 1, 90),
      new AcResistor("R1", IN, 1, R_RC),
      new AcCapacitor("C1", 1, GROUND, C_RC),
    ],
    2,
    spec,
  );
  for (let i = 0; i < at0.frequencies.length; i++) {
    const a = entry(at0.solutions[i]!, 1);
    const b = entry(at90.solutions[i]!, 1);
    nearComplex(b, { re: -a.im, im: a.re }, 1e-15, `j·V at ${at0.frequencies[i]} Hz`);
  }
});

// ── A composed check: everything at once ────────────────────────────────────────────────────────────

test("an electrode model — R_s in series with a CPE — has the impedance its closed form says", () => {
  // The case the frequency-domain path exists for: Z(ω) = R_s + 1/(Q(jω)^n) is the standard
  // electrode–skin model (n ≈ 0.8, R_s from a few kΩ gelled to hundreds of kΩ dry). In the time domain
  // this is a fractional derivative and would need a ladder of RC sections; here it is two elements.
  const rs = 5e3;
  const q = 2e-7;
  const n = 0.82;
  const devices = [
    new AcCurrentSource("I1", GROUND, IN, 1),
    new AcResistor("Rs", IN, 1, rs),
    new AcCpe("Zcpe", 1, GROUND, q, n),
  ];
  const spec: AcSweepSpec = { kind: "decade", start: 0.1, stop: 1e5, points: 15 };
  const z = response(acSweep(devices, 2, spec), IN);
  for (const p of z) {
    const y = {
      re: q * Math.pow(p.omega, n) * Math.cos((n * Math.PI) / 2),
      im: q * Math.pow(p.omega, n) * Math.sin((n * Math.PI) / 2),
    };
    const want = {
      re: rs + complexDiv({ re: 1, im: 0 }, y).re,
      im: complexDiv({ re: 1, im: 0 }, y).im,
    };
    nearRel(complexAbs(p.value), complexAbs(want), 1e-11, `|Z| at ${p.freq} Hz`);
    near(p.phaseDeg, phaseDegrees(want), 1e-8, `∠Z at ${p.freq} Hz`);
  }
  // At low frequency the CPE dominates and the phase tends to −n·90°; at high frequency R_s does and
  // it tends to 0°. Both limits are properties of the model, not of the solver.
  const lo = z[0]!;
  const hi = z[z.length - 1]!;
  near(lo.phaseDeg, -n * 90, 0.5, "low-frequency phase tends to the CPE's");
  near(hi.phaseDeg, 0, 1.0, "high-frequency phase tends to the series resistance's");
});

// ── The sparse AC path ──────────────────────────────────────────────────────────────────────────────
//
// Below AC_SPARSE_THRESHOLD an AC analysis factorizes densely and above it sparsely, and the two must
// be indistinguishable to a caller. The unit-level evidence for the complex solver lives in
// sparse.test.ts (agreement with this file's dense factorization, residuals, the shared pivot order,
// the measured case against the real embedding). What is checked here is the SEAM: that the analyses
// answer identically whichever solver they were handed, on the same circuits the closed forms above
// already pin down.

/** An RC ladder: n stages of series R and shunt C. Large enough to cross the threshold, and its
 * response is a real filter rather than a random matrix. */
function rcLadder(stages: number): { devices: AcDevice[]; nodeCount: number; out: Index } {
  const devices: AcDevice[] = [new AcVoltageSource("V1", 0, GROUND, 1)];
  for (let i = 0; i < stages; i++) {
    devices.push(new AcResistor(`R${i}`, i, i + 1, 1e3));
    devices.push(new AcCapacitor(`C${i}`, i + 1, GROUND, 1e-9));
  }
  return { devices, nodeCount: stages + 1, out: stages };
}

test("the sparse and dense AC solvers answer identically across a sweep", () => {
  for (const stages of [3, 40, 400]) {
    const { devices, nodeCount, out } = rcLadder(stages);
    const spec: AcSweepSpec = { kind: "decade", start: 1e2, stop: 1e7, points: 12 };
    const dense = transferFunction(acSweep(devices, nodeCount, spec, { solver: "dense" }), out, 0);
    const sparse = transferFunction(acSweep(devices, nodeCount, spec, { solver: "sparse" }), out, 0);
    assert.equal(sparse.length, dense.length);
    for (let i = 0; i < dense.length; i++) {
      const d = dense[i]!;
      const s = sparse[i]!;
      assert.equal(s.freq, d.freq);
      // Relative, because a 400-stage ladder attenuates by many orders of magnitude across the sweep
      // and an absolute tolerance would be vacuous at the top end.
      const scale = Math.max(complexAbs(d.value), 1e-300);
      assert.ok(
        Math.hypot(s.value.re - d.value.re, s.value.im - d.value.im) / scale < 1e-9,
        `${stages} stages at ${d.freq} Hz: sparse ${s.value.re}+${s.value.im}j vs dense ${d.value.re}+${d.value.im}j`,
      );
    }
  }
});

test("the sparse AC solver still hits the RC closed form exactly", () => {
  // Forcing sparse on a two-unknown system is not what the threshold would do, and that is the point:
  // the answer is a statement about the circuit, not about which factorization was used.
  const { devices, nodeCount, out } = rcLowPass(R_RC, C_RC);
  const spec: AcSweepSpec = { kind: "decade", start: FC_RC / 100, stop: FC_RC * 1e3, points: 20 };
  for (const p of transferFunction(acSweep(devices, nodeCount, spec, { solver: "sparse" }), out, IN)) {
    const want = rcClosedForm(p.freq);
    nearRel(complexAbs(p.value), complexAbs(want), 1e-12, `|H| at ${p.freq} Hz, sparse`);
    near(p.phaseDeg, phaseDegrees(want), 1e-9, `∠H at ${p.freq} Hz, sparse`);
  }
});

test("noise analysis agrees between the two solvers, adjoint solve included", () => {
  // The adjoint path is the one that needs saying: it solves the TRANSPOSE, which the sparse solver
  // does from the same factorization rather than from a second one. A reciprocal RLC network hides a
  // swapped transpose completely, so the circuit here carries a one-way transconductance.
  const build = (): { devices: AcDevice[]; nodeCount: number } => ({
    devices: [
      new AcVoltageSource("V1", 0, GROUND, 1),
      new AcResistor("R1", 0, 1, 1e3),
      new AcCapacitor("C1", 1, GROUND, 1e-9),
      new AcVccs("G1", 2, GROUND, 1, GROUND, 2e-3),
      new AcResistor("R2", 2, GROUND, 5e3),
      new AcCapacitor("C2", 2, GROUND, 2e-10),
    ],
    nodeCount: 3,
  });
  const sweep: AcSweepSpec = { kind: "decade", start: 1e3, stop: 1e7, points: 10 };
  const { devices, nodeCount } = build();
  const dense = noiseAnalysis({ devices, nodeCount, sweep, output: 2, solver: "dense" });
  const sparse = noiseAnalysis({ devices, nodeCount, sweep, output: 2, solver: "sparse" });
  assert.equal(sparse.outputPsd.length, dense.outputPsd.length);
  for (let i = 0; i < dense.outputPsd.length; i++)
    nearRel(sparse.outputPsd[i]!, dense.outputPsd[i]!, 1e-10, `PSD at point ${i}`);
  nearRel(sparse.totalRms, dense.totalRms, 1e-10, "integrated noise");
});

// ── Coupled inductors ───────────────────────────────────────────────────────────────────────────────
//
// Two closed forms, both textbook and both exact, and they probe different halves of the 2x2 matrix:
// the OPEN-circuit voltage ratio only sees the off-diagonal, and the SHORT-circuit input impedance only
// sees the determinant. A stamp with the mutual term in the wrong place passes one and fails the other.

test("a coupled pair's open-circuit voltage ratio is k·sqrt(L2/L1)", () => {
  // With winding 2 open, i2 = 0, so v2 = jwM·i1 and i1 = V/(jwL1). The ratio is M/L1 = k·sqrt(L2/L1),
  // independent of frequency — which is itself part of the claim, and is checked across five decades.
  const L1 = 1e-6;
  const L2 = 4e-6;
  const k = 0.42;
  const IN: Index = 0;
  const OUT: Index = 1;
  const devices: AcDevice[] = [
    new AcVoltageSource("V1", IN, GROUND, 1),
    new AcCoupledInductors("K1", IN, GROUND, OUT, GROUND, L1, L2, k),
    // Winding 2 is "open": a very large resistor, because a node touched by nothing else has no KCL
    // row to be solved for. The residual current puts an imaginary part of about (wL2/R)·ratio into
    // the answer — 2.5e-7 with a 1 GOhm at the top of this band, which is ABOVE the window a sign
    // error has to be caught in. So the resistor is sized from that ratio rather than from a round
    // number: at 1 TOhm the leak is 2.5e-10 and the window can stay four orders tighter than 1.68,
    // which is what a flipped mutual moves the real part by.
    new AcResistor("R1", OUT, GROUND, 1e12),
  ];
  const expected = k * Math.sqrt(L2 / L1);
  for (const f of [1e3, 1e4, 1e5, 1e6, 1e7]) {
    const sol = solveAcAt(devices, 2, f);
    const ratio = complexDiv(entry(sol.x, OUT), entry(sol.x, IN));
    // The COMPLEX ratio, not its magnitude. M/L1 is real and POSITIVE for positive k, and asserting
    // only |ratio| leaves the mutual term's sign untested — a flipped sign on one off-diagonal passes
    // a magnitude test and passes the +k/−k symmetry test below too, because both sides flip. Found by
    // mutating the stamp: it survived until this line read the real part.
    // 1e-7 absolute, because the 1 GOhm standing in for "open" leaks a couple of nanoamps and puts
    // ~2e-9 into the imaginary part. A flipped mutual sign moves the real part by 1.68, so the window
    // is four orders of magnitude tighter than the thing it has to catch.
    nearComplex(ratio, { re: expected, im: 0 }, 1e-7, `open-circuit ratio at ${f} Hz`);
  }
});

test("a coupled pair with its secondary SHORTED looks like jwL1(1−k²)", () => {
  // The leakage inductance, and the only one of the two forms that can see the determinant. It is also
  // the form that says why |k| = 1 is refused: at k = 1 the input impedance is exactly zero.
  const L1 = 2e-6;
  const L2 = 5e-6;
  const IN: Index = 0;
  for (const k of [0, 0.3, 0.7, 0.95]) {
    const devices: AcDevice[] = [
      new AcCoupledInductors("K1", IN, GROUND, 1, GROUND, L1, L2, k),
      new AcResistor("Rshort", 1, GROUND, 1e-9),
    ];
    const f = 1e6;
    const z = portImpedance(devices, 2, { kind: "linear", start: f, stop: f, points: 1 }, IN);
    const expected = 2 * Math.PI * f * L1 * (1 - k * k);
    nearRel(complexAbs(z.z[0]!), expected, 1e-4, `leakage reactance at k = ${k}`);
  }
});

test("MUST-FAIL CONTROL: the SIGN of k reverses the secondary, and |k| >= 1 is refused", () => {
  // Two runs carrying current in opposite directions couple negatively. Nothing about the magnitude
  // changes, so a test on |ratio| alone cannot see a sign error — and a sign error flips every
  // crosstalk number in a report while every magnitude stays right.
  const L1 = 1e-6;
  const L2 = 1e-6;
  const build = (k: number): AcDevice[] => [
    new AcVoltageSource("V1", 0, GROUND, 1),
    new AcCoupledInductors("K1", 0, GROUND, 1, GROUND, L1, L2, k),
    new AcResistor("R1", 1, GROUND, 1e9),
  ];
  const pos = solveAcAt(build(0.5), 2, 1e6);
  const neg = solveAcAt(build(-0.5), 2, 1e6);
  const vp = entry(pos.x, 1);
  const vn = entry(neg.x, 1);
  nearRel(complexAbs(vp), complexAbs(vn), 1e-9, "the magnitudes are identical, which is the trap");
  near(vp.re + vn.re, 0, 1e-9, "and the real parts cancel — they are opposite");
  near(vp.im + vn.im, 0, 1e-12, "as do the imaginary");

  assert.throws(() => new AcCoupledInductors("K1", 0, GROUND, 1, GROUND, 1e-6, 1e-6, 1), /\|k\| < 1/);
  assert.throws(
    () => new AcCoupledInductors("K1", 0, GROUND, 1, GROUND, 1e-6, 1e-6, -1.2),
    /\|k\| < 1/,
  );
});
