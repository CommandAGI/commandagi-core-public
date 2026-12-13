// DEVICE MODELS — every assertion anchored to something that is not this code.
//
// The bar (CLAUDE.md, "no toy validation"): a test written from current output locks the bug in. So
// every number below comes from one of four places, and the comment on each test says which:
//
//   1. A CLOSED-FORM circuit solution — a divider, a Thevenin equivalence, an RC step, the inverting
//      amplifier with finite gain. Algebra done on paper, not read off a run.
//   2. A PUBLISHED DEVICE EQUATION with published constants — Shockley with kT/q from CODATA,
//      Shichman-Hodges, Ebers-Moll/Gummel-Poon, the ngspice source-function definitions.
//   3. A STRUCTURAL INVARIANT that holds regardless of parameter values — two identical diodes in
//      series split their voltage exactly evenly, a source network gives the same answer in Thevenin
//      and Norton form, an ideal transformer conserves power, a numerical method converges at its
//      stated ORDER.
//   4. An INDEPENDENT SOLVER — the hard-driven diode's operating point is found by bisection on the
//      transcendental equation, in this file, with no reference to the stamp path.
//
// Two MUST-FAIL CONTROLS live at the bottom, each a deliberately wrong device defined right here:
// `UnlimitedDiode` (Shockley with no exponential limiting) and `FrozenDiode` (a fixed linearization
// that ignores StampContext.x). Both pass tests that look reasonable. The controls prove that the
// tests above them can tell the difference — a green suite that a broken implementation also passes
// is not evidence of anything.

import assert from "node:assert/strict";
import test from "node:test";
import {
  DenseSystem,
  GROUND,
  allocate,
  stampConductance,
  stampCurrentSource,
  type Device,
  type Index,
  type IntegrationMethod,
  type StampContext,
  type StampTarget,
} from "./mna";
import {
  BipolarTransistor,
  Capacitor,
  Cccs,
  Ccvs,
  CoupledInductors,
  CurrentSource,
  Diode,
  IdealOpamp,
  IdealTransformer,
  Inductor,
  Mosfet,
  OpampMacromodel,
  Resistor,
  VoltageSource,
  Vccs,
  Vcvs,
  thermalVoltage,
  waveformValue,
  type NonlinearDevice,
} from "./devices";

// ── The harness ─────────────────────────────────────────────────────────────────────────────────────
//
// Deliberately written here rather than imported from ./analysis: a device test that depends on the
// analysis loop cannot distinguish a broken device from a broken loop.

const RELTOL = 1e-12;
const ABSTOL = 1e-14;

function converged(a: Float64Array, b: Float64Array): boolean {
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (Math.abs(x - y) > ABSTOL + RELTOL * Math.abs(y)) return false;
  }
  return true;
}

interface SolveResult {
  x: Float64Array;
  iterations: number;
}

function isNonlinear(d: Device): boolean {
  return d.nonlinear === true;
}

/** Newton's method over one assembled system. Throws on singular or non-convergent, never returns junk. */
function newton(
  devices: readonly Device[],
  size: number,
  makeCtx: (x: Float64Array | null) => StampContext,
  start: Float64Array | null = null,
  maxIter = 300,
): SolveResult {
  const sys = new DenseSystem(size);
  const nonlinear = devices.some(isNonlinear);
  let x = start;
  for (let it = 1; it <= maxIter; it++) {
    sys.reset();
    const ctx = makeCtx(x);
    for (const d of devices) d.stamp(sys, ctx);
    const next = sys.solve();
    if (next === null) throw new Error(`singular matrix at iteration ${it}`);
    if (!nonlinear) return { x: next, iterations: it };
    for (const v of next) if (!Number.isFinite(v)) return { x: next, iterations: it };
    if (x !== null && converged(x, next)) return { x: next, iterations: it };
    x = next;
  }
  throw new Error(`Newton did not converge in ${maxIter} iterations`);
}

function dcContext(x: Float64Array | null): StampContext {
  return { time: 0, h: 0, method: "trapezoidal", x, xPrev: null, xPrev2: null, hPrev: 0 };
}

/** DC operating point. `start` is the initial Newton guess; `null` lets each device pick its own. */
function dc(
  devices: readonly Device[],
  nodeCount: number,
  start: Float64Array | null = null,
  maxIter = 300,
): SolveResult {
  const size = allocate(devices, nodeCount);
  for (const d of devices) (d as Partial<NonlinearDevice>).resetState?.();
  return newton(devices, size, dcContext, start, maxIter);
}

/** One transient run at fixed step, from an explicit initial state. Returns every accepted solution. */
function transient(
  devices: readonly Device[],
  nodeCount: number,
  opts: { h: number; steps: number; method: IntegrationMethod; x0: (size: number) => Float64Array },
): Float64Array[] {
  const size = allocate(devices, nodeCount);
  for (const d of devices) (d as Partial<NonlinearDevice>).resetState?.();
  let xPrev = opts.x0(size);
  let xPrev2: Float64Array | null = null;
  const out: Float64Array[] = [];
  for (let s = 1; s <= opts.steps; s++) {
    const time = s * opts.h;
    const { x } = newton(
      devices,
      size,
      (guess) => ({
        time,
        h: opts.h,
        method: opts.method,
        x: guess,
        xPrev,
        xPrev2,
        hPrev: opts.h,
      }),
      xPrev,
    );
    xPrev2 = xPrev;
    xPrev = x;
    out.push(x);
  }
  return out;
}

function close(actual: number, expected: number, rtol: number, what: string): void {
  const err = Math.abs(actual - expected) / Math.max(Math.abs(expected), Number.MIN_VALUE);
  assert.ok(
    err <= rtol,
    `${what}: got ${actual}, expected ${expected} (relative error ${err} > ${rtol})`,
  );
}

// ── 1. Resistive divider — the closed form that proves the stamps ───────────────────────────────────

test("resistive divider matches the closed form, and the source current is exact", () => {
  // Anchor: V·R2/(R1+R2) — the first thing anyone verifies about a circuit simulator, and the one
  // that catches a sign error in stampConductance or stampVoltageSource immediately.
  const top = 0;
  const mid = 1;
  const v1 = new VoltageSource("V1", top, GROUND, 10);
  const devices = [v1, new Resistor("R1", top, mid, 1000), new Resistor("R2", mid, GROUND, 3000)];
  const { x } = dc(devices, 2);

  close(x[top]!, 10, 1e-14, "V(top)");
  close(x[mid]!, (10 * 3000) / (1000 + 3000), 1e-14, "V(mid)");
  // The branch current is defined flowing INTO terminal a, so a source delivering current to the
  // divider reads negative. 10 V / 4 kΩ = 2.5 mA.
  close(x[v1.currentIndex()]!, -2.5e-3, 1e-14, "I(V1)");
});

// ── 2. Thevenin/Norton equivalence — one structural claim across several element types ──────────────

test("Thevenin and Norton forms of the same source give identical answers, linear and nonlinear", () => {
  // Anchor: Thevenin's theorem. A source network is fully described by (Vth, Rth), so ANY load must
  // see the same terminal conditions whether it is driven by V=10/Rs=2k or by I=5mA∥2k. This is a
  // strong structural check because it exercises the voltage-source branch row, the current-source
  // right-hand side and the conductance stamp against each other: a sign error in any one of them
  // breaks the equality, and no single-circuit test can.
  const load = 0;

  const thevNode = 1;
  const vth = new VoltageSource("V1", thevNode, GROUND, 10);
  const thevenin = [
    vth,
    new Resistor("Rth", thevNode, load, 2000),
    new Resistor("RL", load, GROUND, 3000),
  ];
  const norton = [
    new CurrentSource("I1", GROUND, load, 10 / 2000),
    new Resistor("Rth", load, GROUND, 2000),
    new Resistor("RL", load, GROUND, 3000),
  ];

  const a = dc(thevenin, 2).x;
  const b = dc(norton, 1).x;
  close(a[load]!, 6, 1e-14, "Thevenin V(load)"); // 10·3k/5k
  close(b[load]!, 6, 1e-14, "Norton V(load)"); // 5 mA · (2k∥3k) = 5 mA · 1.2k
  close(b[load]!, a[load]!, 1e-13, "Norton vs Thevenin");

  // Same claim with a NONLINEAR load, which is where the theorem earns its keep: the load's I-V curve
  // is irrelevant to the equivalence, so the diode must land on exactly the same point either way.
  const dparams = { is: 2.5e-15, n: 1.6, rs: 0.8, gmin: 0 };
  const thevD = [
    new VoltageSource("V1", thevNode, GROUND, 10),
    new Resistor("Rth", thevNode, load, 2000),
    new Diode("D1", load, GROUND, dparams),
  ];
  const nortD = [
    new CurrentSource("I1", GROUND, load, 10 / 2000),
    new Resistor("Rth", load, GROUND, 2000),
    new Diode("D1", load, GROUND, dparams),
  ];
  const da = dc(thevD, 2).x;
  const db = dc(nortD, 1).x;
  close(db[load]!, da[load]!, 1e-10, "diode-loaded Norton vs Thevenin");
});

// ── 3. Diode I-V against the published equation and published constants ─────────────────────────────

test("thermal voltage is kT/q = 25.852 mV at 300 K", () => {
  // Anchor: CODATA 2018 k and q, both exact by SI definition. 25.852 mV is the number every device
  // textbook quotes; if this drifts, every exponential below is wrong by the same factor.
  close(thermalVoltage(300), 0.025852, 1e-5, "Vt(300 K)");
  close(thermalVoltage(300), (1.380649e-23 * 300) / 1.602176634e-19, 0, "Vt from constants");
});

test("diode current at 0.7 V matches Shockley computed from CODATA constants", () => {
  // Anchor: I = Is(exp(V/(n·Vt)) − 1), with Vt built here from the constants rather than from the
  // module under test. GMIN is switched off so the assertion is on the physics alone.
  const vt = (1.380649e-23 * 300) / 1.602176634e-19;
  const is = 1e-14;
  const expected = is * (Math.exp(0.7 / vt) - 1);

  const a = 0;
  const v1 = new VoltageSource("V1", a, GROUND, 0.7);
  const { x } = dc([v1, new Diode("D1", a, GROUND, { is, n: 1, gmin: 0 })], 1);
  // KCL at the anode: the source branch current plus the diode current sum to zero.
  close(-x[v1.currentIndex()]!, expected, 1e-11, "I(D1) at 0.7 V");
  // An independent magnitude claim, from the datasheet world rather than from this equation: a small
  // silicon signal diode passes single-digit milliamps at 0.7 V. A model off by a decade in Is or a
  // factor of n would satisfy the formula above (it is the same formula) and fail this.
  assert.ok(expected > 1e-3 && expected < 1e-2, `${expected} A is not single-digit mA`);
});

test("a decade of diode current costs exactly n·Vt·ln(10) = 59.5 mV at 300 K", () => {
  // Anchor: the published 60-mV-per-decade rule, which is a property of the exponential and not of
  // Is — so it tests the SOLVE and the linearization rather than the parameter set.
  const vt = (1.380649e-23 * 300) / 1.602176634e-19;
  for (const n of [1, 1.45, 2]) {
    const params = { is: 3e-15, n, gmin: 0 };
    const drive = (i: number): number => {
      const devices = [new CurrentSource("I1", GROUND, 0, i), new Diode("D1", 0, GROUND, params)];
      return dc(devices, 1).x[0]!;
    };
    const v1 = drive(1e-3);
    const v2 = drive(1e-2);
    close(v2 - v1, n * vt * Math.LN10, 1e-9, `decade step at n=${n}`);
  }
  close(1 * vt * Math.LN10, 0.05952, 1e-3, "the textbook 59.5 mV");
});

// ── 4. Two identical diodes in series split the voltage exactly ─────────────────────────────────────

test("identical series diodes split their voltage evenly for any Is and n", () => {
  // Anchor: a structural invariant. Whatever the I-V curve is, the same current through two identical
  // elements produces the same voltage across each — so the midpoint sits at exactly half. It is
  // independent of Is, n, drive level and even of GMIN (which is also identical in both), which makes
  // it a test of the SOLVE rather than of the model.
  for (const [is, n] of [
    [1e-14, 1],
    [1e-9, 2],
    [3e-16, 1.5],
  ] as const) {
    for (const drive of [1e-6, 1e-3, 0.1]) {
      const devices = [
        new CurrentSource("I1", GROUND, 0, drive),
        new Diode("D1", 0, 1, { is, n }),
        new Diode("D2", 1, GROUND, { is, n }),
      ];
      const { x } = dc(devices, 2);
      close(x[1]! / x[0]!, 0.5, 1e-11, `midpoint at is=${is} n=${n} drive=${drive}`);
    }
  }
});

// ── 5. MOSFET against Shichman-Hodges ───────────────────────────────────────────────────────────────

const MOS = { w: 1e-5, l: 1e-6, vto: 1, kp: 2e-5, lambda: 0.02, gmin: 0 };

/** Drain current of a MOSFET biased by two ideal sources. Positive means into the drain terminal. */
function mosDrainCurrent(
  type: "nmos" | "pmos",
  vgs: number,
  vds: number,
  params: typeof MOS,
): number {
  const g = 0;
  const d = 1;
  const vd = new VoltageSource("VD", d, GROUND, vds);
  const devices = [
    new VoltageSource("VG", g, GROUND, vgs),
    vd,
    new Mosfet("M1", type, d, g, GROUND, GROUND, params),
  ];
  const { x } = dc(devices, 2);
  return -x[vd.currentIndex()]!;
}

test("MOSFET saturation current matches (k'/2)(W/L)(Vgs−Vth)²(1+λVds)", () => {
  // Anchor: the published level-1 saturation equation, evaluated by hand:
  //   (2e-5/2)·10·(3−1)²·(1+0.02·5) = 1e-5·10·4·1.1 = 4.40e-4 A.
  const expected = (MOS.kp / 2) * (MOS.w / MOS.l) * (3 - 1) ** 2 * (1 + MOS.lambda * 5);
  close(expected, 4.4e-4, 1e-15, "the hand-computed anchor");
  close(mosDrainCurrent("nmos", 3, 5, MOS), expected, 1e-11, "Id in saturation");
});

test("MOSFET triode and cutoff regions match the published equations", () => {
  // Anchor: the same paper, the other two branches.
  //   triode: β[(Vgs−Vth)Vds − Vds²/2](1+λVds) with β = k'W/L.
  const beta = MOS.kp * (MOS.w / MOS.l);
  const triode = beta * ((3 - 1) * 0.5 - 0.5 * 0.5 ** 2) * (1 + MOS.lambda * 0.5);
  close(triode, 1.7675e-4, 1e-12, "the hand-computed triode anchor");
  close(mosDrainCurrent("nmos", 3, 0.5, MOS), triode, 1e-11, "Id in triode");

  // Cutoff is EXACTLY zero in level 1 — no subthreshold conduction at all. That is a limitation, and
  // asserting it is how the limitation stays visible.
  assert.ok(mosDrainCurrent("nmos", 0.5, 5, MOS) === 0, "cutoff current is not exactly zero");
});

test("PMOS mirrors NMOS, and drain/source are symmetric", () => {
  // Anchor: the level-1 model is written in terms of the device's own frame, so a PMOS at the mirrored
  // bias must carry the mirrored current — same magnitude, opposite sign. And a MOSFET is a symmetric
  // four-terminal device: reversing Vds must reverse the current exactly, which only happens if the
  // terminals actually swap.
  const p = { ...MOS, vto: -1 };
  const nId = mosDrainCurrent("nmos", 3, 5, MOS);
  close(mosDrainCurrent("pmos", -3, -5, p), -nId, 1e-11, "PMOS mirrored bias");

  // Same bias, opposite pins: the terminal at 5 V is now wired to the SOURCE pin and ground to the
  // DRAIN pin, so Vgs measured pin-wise is −2 V and Vds is −5 V. A device that took those at face
  // value would report cutoff. The physical current must be identical to the forward wiring.
  const g = 0;
  const hi = 1;
  const vd = new VoltageSource("VD", hi, GROUND, 5);
  const devices = [
    new VoltageSource("VG", g, GROUND, 3),
    vd,
    new Mosfet("M1", "nmos", GROUND, g, hi, GROUND, MOS),
  ];
  const { x } = dc(devices, 2);
  close(x[vd.currentIndex()]!, -nId, 1e-11, "reversed-Vds current");
});

// ── 6. BJT against Ebers-Moll / Gummel-Poon ─────────────────────────────────────────────────────────

test("forward-active current gain is exactly BF", () => {
  // Anchor: the transport model's definition. Ic = Ict and Ib = Ict/BF in forward active, so β is the
  // parameter and nothing else. Any deviation must be one of the named mechanisms — here they are all
  // disabled (VAF/VAR/IKF/IKR infinite, ISE/ISC zero, GMIN zero), so β = BF to within the reverse
  // saturation terms, which are ~1e-10 of the answer.
  for (const bf of [50, 100, 250]) {
    const b = 0;
    const c = 1;
    const vc = new VoltageSource("VC", c, GROUND, 5);
    const devices = [
      new CurrentSource("IB", GROUND, b, 1e-5),
      vc,
      new BipolarTransistor("Q1", "npn", c, b, GROUND, { bf, br: 1, is: 1e-16, gmin: 0 }),
    ];
    const { x } = dc(devices, 2);
    const ic = -x[vc.currentIndex()]!;
    close(ic / 1e-5, bf, 1e-8, `beta at BF=${bf}`);
  }
});

test("BJT transconductance is Ic/Vt, measured by finite difference", () => {
  // Anchor: gm = Ic/Vt, the most-quoted small-signal relation in analogue design. Measured by a
  // central difference on the SOLVED circuit, so it tests the model's slope without reading the
  // Jacobian — a device that stamped the right current with the wrong derivative would still pass a
  // DC test and fail this one.
  const vt = (1.380649e-23 * 300) / 1.602176634e-19;
  const params = { bf: 150, br: 2, is: 1e-16, gmin: 0 };
  const collectorCurrent = (vbe: number): number => {
    const b = 0;
    const c = 1;
    const vc = new VoltageSource("VC", c, GROUND, 5);
    const devices = [
      new VoltageSource("VB", b, GROUND, vbe),
      vc,
      new BipolarTransistor("Q1", "npn", c, b, GROUND, params),
    ];
    return -dc(devices, 2).x[vc.currentIndex()]!;
  };
  const v0 = 0.65;
  const d = 1e-5;
  const gm = (collectorCurrent(v0 + d) - collectorCurrent(v0 - d)) / (2 * d);
  close(gm, collectorCurrent(v0) / vt, 1e-6, "gm");
});

test("collector current reverses at Vce = 0, as Ebers-Moll requires", () => {
  // Anchor: with Vbc = Vbe the two transport terms cancel exactly, so Ict = 0 and the only collector
  // current left is the reverse base current −Ir/BR. A model that treated the transistor as a
  // one-way current source would report a positive Ic here, which is the classic saturation bug.
  const is = 1e-16;
  const br = 4;
  const vt = (1.380649e-23 * 300) / 1.602176634e-19;
  const vbe = 0.7;
  const expected = -(is / br) * (Math.exp(vbe / vt) - 1);

  const b = 0;
  const c = 1;
  const vc = new VoltageSource("VC", c, GROUND, 0);
  const devices = [
    new VoltageSource("VB", b, GROUND, vbe),
    vc,
    new BipolarTransistor("Q1", "npn", c, b, GROUND, { bf: 100, br, is, gmin: 0 }),
  ];
  const { x } = dc(devices, 2);
  close(-x[vc.currentIndex()]!, expected, 1e-9, "Ic at Vce = 0");
});

test("Early voltage modulates Ic by exactly (1 − Vbc/VAF)", () => {
  // Anchor: the Gummel-Poon base-charge factor. At fixed Vbe, Ic ∝ 1/qb = 1 − Vbc/VAF, so the ratio
  // between two collector voltages is a closed form with no fitted constants.
  const vaf = 50;
  const vbe = 0.65;
  const params = { bf: 100, br: 1, is: 1e-16, vaf, gmin: 0 };
  const at = (vce: number): number => {
    const b = 0;
    const c = 1;
    const vc = new VoltageSource("VC", c, GROUND, vce);
    const devices = [
      new VoltageSource("VB", b, GROUND, vbe),
      vc,
      new BipolarTransistor("Q1", "npn", c, b, GROUND, params),
    ];
    return -dc(devices, 2).x[vc.currentIndex()]!;
  };
  const expected = (1 + (10 - vbe) / vaf) / (1 + (5 - vbe) / vaf);
  close(at(10) / at(5), expected, 1e-9, "Early ratio");
  assert.ok(expected > 1.09 && expected < 1.1, `Early ratio anchor drifted: ${expected}`);
});

// ── 7. Opamp: the finite-gain ERROR, not the ideal gain ─────────────────────────────────────────────

test("inverting amplifier matches the closed form INCLUDING the finite-gain error term", () => {
  // Anchor: the closed-form solution of an inverting amplifier around an amplifier of open-loop gain
  // A and output resistance Rout, derived on paper:
  //
  //     vout/vin = −(Rf/Rin) / (1 + (1 + Rf/Rin)/Aeff),   Aeff = (A·Rf − Rout)/(Rf + Rout)
  //
  // The Aeff term is the macromodel's finite output resistance loading the feedback network; it is
  // part of the model, so leaving it out of the anchor would be asserting against a model this is
  // not. The ERROR is the point of the test: an ideal opamp gives exactly −10 and would pass a test
  // written on the ideal gain alone.
  const rin = 1000;
  const rf = 10000;
  const rout = 75;
  const vin = 0.1;
  const inNode = 0;
  const x1 = 1;
  const out = 2;

  const solveFor = (gain: number): number => {
    const devices = [
      new VoltageSource("V1", inNode, GROUND, vin),
      new Resistor("Rin", inNode, x1, rin),
      new Resistor("Rf", x1, out, rf),
      new OpampMacromodel("U1", GROUND, x1, out, { gain, rout, rin: 1e15 }),
    ];
    return dc(devices, 3).x[out]!;
  };

  const gain = 1e5;
  const aEff = (gain * rf - rout) / (rf + rout);
  const ideal = -(rf / rin);
  const expected = vin * (ideal / (1 + (1 + rf / rin) / aEff));
  close(solveFor(gain), expected, 1e-9, "Vout");

  // The error term itself: |G|/10 = 1/(1 + 11/Aeff), so the fractional shortfall is 11/(Aeff + 11).
  const measured = 1 - Math.abs(solveFor(gain) / vin) / (rf / rin);
  close(measured, 11 / (aEff + 11), 1e-8, "fractional gain error");
  // ~1.1e-4 for A = 1e5 — the textbook (1 + Rf/Rin)/A. Assert it against the textbook form too, which
  // must agree to within the Rout correction (a fraction of a percent) but NOT exactly.
  close(measured, 11 / gain, 1e-2, "textbook error term");
  assert.notEqual(measured, 11 / gain);

  // And it must track A: a thousandfold better amplifier makes a thousandfold smaller error. A model
  // with a hardcoded gain would pass every assertion above and fail this one.
  const better = 1 - Math.abs(solveFor(gain * 1000) / vin) / (rf / rin);
  close(better / measured, 1 / 1000, 1e-2, "error scaling with open-loop gain");
});

test("the opamp output saturates inside its supply rails", () => {
  // Anchor: a physical invariant — an amplifier powered from ±15 V cannot put 50 V on its output. The
  // ideal-gain closed form says −50 V here, so this is exactly where a linear macromodel lies.
  const inNode = 0;
  const x1 = 1;
  const out = 2;
  const devices = [
    new VoltageSource("V1", inNode, GROUND, 5),
    new Resistor("Rin", inNode, x1, 1000),
    new Resistor("Rf", x1, out, 10000),
    new OpampMacromodel("U1", GROUND, x1, out, { vsp: 15, vsn: -15, railKnee: 0.2 }),
  ];
  const vout = dc(devices, 3).x[out]!;
  assert.ok(vout > -15, `output ${vout} V is outside the −15 V rail`);
  assert.ok(vout < -14.8, `output ${vout} V never reached the rail region`);
});

test("an ideal opamp gives the ideal gain exactly, which is what makes it the wrong model", () => {
  // Anchor: the textbook −Rf/Rin, to machine precision. The nullor's virtual short is an equation, not
  // an approximation, so the ONLY error is floating point. Read alongside the test above, the pair is
  // the statement that the macromodel's departure from −10 is physics and not noise.
  const inNode = 0;
  const x1 = 1;
  const out = 2;
  const devices = [
    new VoltageSource("V1", inNode, GROUND, 0.1),
    new Resistor("Rin", inNode, x1, 1000),
    new Resistor("Rf", x1, out, 10000),
    new IdealOpamp("U1", GROUND, x1, out),
  ];
  const { x } = dc(devices, 3);
  close(x[out]!, -1, 1e-14, "ideal inverting gain");
  // Exactly zero, because the virtual short is a matrix ROW and not a large-gain approximation of
  // one. (`=== 0` rather than strictEqual: the solve legitimately produces a signed zero.)
  assert.ok(x[x1]! === 0, `virtual ground sat at ${x[x1]!} V`);
});

// ── 8. Companion models against analytic step responses, and against their stated ORDER ─────────────

/** Final capacitor voltage of an RC step after `steps` steps of size h. */
function rcStep(method: IntegrationMethod, h: number, steps: number, r: number, c: number): number {
  const src = 0;
  const cap = 1;
  const capacitor = new Capacitor("C1", cap, GROUND, c);
  const devices = [
    new VoltageSource("V1", src, GROUND, 5),
    new Resistor("R1", src, cap, r),
    capacitor,
  ];
  const xs = transient(devices, 2, {
    h,
    steps,
    method,
    // Initial state at t = 0+: the capacitor is discharged and already carrying the current the step
    // drives into it. Handing the integrator a CONSISTENT initial state is what lets a second-order
    // formula show second-order error; seeding i(0) = 0 instead injects an O(h) error on step one and
    // silently degrades trapezoidal to first order.
    x0: (size) => {
      const x = new Float64Array(size);
      x[src] = 5;
      x[capacitor.currentIndex()] = 5 / r;
      return x;
    },
  });
  return xs[xs.length - 1]![cap]!;
}

test("capacitor companion tracks the analytic RC step response", () => {
  // Anchor: v(t) = V(1 − e^(−t/RC)), the closed-form solution of the ODE the companion model
  // discretizes. τ = 1 ms; sampled at t = τ, where the answer is V(1 − 1/e) = 3.1606 V.
  const r = 1000;
  const c = 1e-6;
  const tau = r * c;
  const analytic = 5 * (1 - Math.exp(-1));
  close(analytic, 3.16060279, 1e-8, "the closed-form anchor at t = τ");
  close(rcStep("trapezoidal", tau / 1000, 1000, r, c), analytic, 1e-7, "trapezoidal at h = τ/1000");
  close(rcStep("backward-euler", tau / 100000, 100000, r, c), analytic, 1e-5, "BE at h = τ/1e5");
});

test("the integration formulas converge at their published orders", () => {
  // Anchor: numerical analysis, not this code. Trapezoidal is second order and Gear-2 is second
  // order, so halving the step must quarter the error; backward Euler is first order, so halving the
  // step halves it. This is the strongest available statement that the companion models are the
  // formulas they claim to be — a model that used C/h where it said 2C/h would still converge to the
  // right answer and would betray itself here.
  const r = 1000;
  const c = 1e-6;
  const tau = r * c;
  const analytic = 5 * (1 - Math.exp(-1));
  const order = (method: IntegrationMethod, n: number): number => {
    const e1 = Math.abs(rcStep(method, tau / n, n, r, c) - analytic);
    const e2 = Math.abs(rcStep(method, tau / (2 * n), 2 * n, r, c) - analytic);
    return e1 / e2;
  };
  close(order("trapezoidal", 100), 4, 0.05, "trapezoidal order");
  close(order("gear2", 100), 4, 0.15, "Gear-2 order");
  close(order("backward-euler", 100), 2, 0.05, "backward Euler order");
});

test("inductor companion tracks the analytic RL step response", () => {
  // Anchor: i(t) = (V/R)(1 − e^(−tR/L)), the dual of the RC above. Sampled at t = L/R.
  const r = 100;
  const l = 1e-3;
  const tau = l / r;
  const src = 0;
  const analytic = (5 / r) * (1 - Math.exp(-1));
  const run = (h: number, steps: number): number => {
    const ind = new Inductor("L1", 1, GROUND, l);
    const devices = [new VoltageSource("V1", src, GROUND, 5), new Resistor("R1", src, 1, r), ind];
    const xs = transient(devices, 2, {
      h,
      steps,
      method: "trapezoidal",
      x0: (size) => {
        const x = new Float64Array(size);
        x[src] = 5;
        x[1] = 5; // the inductor holds off the full step at t = 0+, carrying no current
        return x;
      },
    });
    return xs[xs.length - 1]![ind.currentIndex()]!;
  };
  close(run(tau / 1000, 1000), analytic, 1e-7, "I(L1) at t = τ");
  const e1 = Math.abs(run(tau / 100, 100) - analytic);
  const e2 = Math.abs(run(tau / 200, 200) - analytic);
  close(e1 / e2, 4, 0.05, "trapezoidal order on the inductor");
});

// ── 9. Magnetics ────────────────────────────────────────────────────────────────────────────────────

test("coupled inductors transfer voltage in the ratio k·sqrt(L2/L1)", () => {
  // Anchor: with the secondary open, i₂ = 0, so v₂ = M·di₁/dt and v₁ = L₁·di₁/dt, hence
  // v₂/v₁ = M/L₁ = k·√(L₂/L₁) — independent of the drive, the step size and the primary current.
  // k = 0.6, L₁ = 1 mH, L₂ = 4 mH gives exactly 1.2.
  const l1 = 1e-3;
  const l2 = 4e-3;
  const k = 0.6;
  const expected = k * Math.sqrt(l2 / l1);
  close(expected, 1.2, 1e-15, "the hand-computed ratio");

  const src = 0;
  const p = 1;
  const s = 2;
  const devices = [
    new VoltageSource("V1", src, GROUND, 1),
    new Resistor("R1", src, p, 10),
    new CoupledInductors("K1", p, GROUND, s, GROUND, l1, l2, k),
    new Resistor("Rload", s, GROUND, 1e9), // "open" — 1 GΩ leaks ~1 nA
  ];
  const xs = transient(devices, 3, {
    h: 1e-6,
    steps: 5,
    method: "backward-euler",
    x0: (size) => {
      const x = new Float64Array(size);
      x[src] = 1;
      x[p] = 1;
      return x;
    },
  });
  for (const x of xs) close(x[s]! / x[p]!, expected, 1e-5, "secondary/primary voltage");
});

test("an ideal transformer reflects n²·Z and conserves power exactly", () => {
  // Anchor: the two defining equations give Zin = n²·ZL as an identity, and Tellegen's theorem says
  // the power into the primary equals the power out of the secondary with nothing left over. n = 2
  // into 100 Ω must look like 400 Ω, so a 10 V source delivers 25 mA and 250 mW at both ends.
  const src = 0;
  const sec = 1;
  const v1 = new VoltageSource("V1", src, GROUND, 10);
  const devices = [
    v1,
    new IdealTransformer("T1", src, GROUND, sec, GROUND, 2),
    new Resistor("RL", sec, GROUND, 100),
  ];
  const { x } = dc(devices, 2);
  const iIn = -x[v1.currentIndex()]!;
  close(10 / iIn, 400, 1e-12, "reflected impedance");
  close(x[sec]!, 5, 1e-12, "secondary voltage");
  const pIn = 10 * iIn;
  const pOut = (x[sec]! * x[sec]!) / 100;
  close(pIn, 0.25, 1e-12, "input power");
  close(pOut, pIn, 1e-12, "power conservation");
});

// ── 10. Controlled sources ──────────────────────────────────────────────────────────────────────────

test("all four controlled sources match their defining equations", () => {
  // Anchor: each element's own constitutive relation, in a circuit small enough to solve by hand.
  const ctrl = 0;
  const outN = 1;

  // E (VCVS): v(out) = 4 · v(ctrl) = 8 V, unloaded.
  {
    const devices = [
      new VoltageSource("V1", ctrl, GROUND, 2),
      new Vcvs("E1", outN, GROUND, ctrl, GROUND, 4),
      new Resistor("RL", outN, GROUND, 1000),
    ];
    close(dc(devices, 2).x[outN]!, 8, 1e-13, "VCVS output");
  }
  // G (VCCS): i = 2 mS · 2 V = 4 mA into 1 kΩ = 4 V. Sign: the source pushes current OUT of its first
  // terminal, so driving ground→out puts a positive voltage on out.
  {
    const devices = [
      new VoltageSource("V1", ctrl, GROUND, 2),
      new Vccs("G1", GROUND, outN, ctrl, GROUND, 2e-3),
      new Resistor("RL", outN, GROUND, 1000),
    ];
    close(dc(devices, 2).x[outN]!, 4, 1e-13, "VCCS output");
  }
  // H (CCVS): the sensed source delivers 2 V/500 Ω = 4 mA (branch current −4 mA by the sign
  // convention), and 250 Ω of transresistance turns it into −1 V.
  {
    const v1 = new VoltageSource("V1", ctrl, GROUND, 2);
    const devices = [
      v1,
      new Resistor("Rs", ctrl, GROUND, 500),
      new Ccvs("H1", outN, GROUND, v1, 250),
      new Resistor("RL", outN, GROUND, 1000),
    ];
    const { x } = dc(devices, 2);
    close(x[v1.currentIndex()]!, -4e-3, 1e-13, "sensed current");
    close(x[outN]!, -1, 1e-13, "CCVS output");
  }
  // F (CCCS): 10 × the same −4 mA branch current, pushed ground→out through 1 kΩ.
  {
    const v1 = new VoltageSource("V1", ctrl, GROUND, 2);
    const devices = [
      v1,
      new Resistor("Rs", ctrl, GROUND, 500),
      new Cccs("F1", GROUND, outN, v1, 10),
      new Resistor("RL", outN, GROUND, 1000),
    ];
    close(dc(devices, 2).x[outN]!, -40, 1e-13, "CCCS output");
  }
});

test("a CCCS can sense an inductor's current in both DC and transient", () => {
  // Anchor: at DC an inductor is a short, so a 5 V source through 50 Ω pushes exactly 100 mA through
  // it, and a current gain of 3 must produce exactly 300 mA into the sense resistor — 3 V across
  // 10 Ω. This is the reason inductors carry an explicit branch current at all.
  const src = 0;
  const mid = 1;
  const outN = 2;
  const ind = new Inductor("L1", mid, GROUND, 1e-3);
  const devices = [
    new VoltageSource("V1", src, GROUND, 5),
    new Resistor("R1", src, mid, 50),
    ind,
    new Cccs("F1", GROUND, outN, ind, 3),
    new Resistor("RL", outN, GROUND, 10),
  ];
  const { x } = dc(devices, 3);
  close(x[ind.currentIndex()]!, 0.1, 1e-13, "inductor DC current");
  close(x[outN]!, 3, 1e-13, "mirrored current into RL");
});

// ── 11. Source waveforms against the ngspice definitions ────────────────────────────────────────────

test("PULSE follows the SPICE definition, edges and period included", () => {
  // Anchor: PULSE(V1 V2 TD TR TF PW PER) as published — V1 until TD, LINEAR ramp over TR, V2 for PW,
  // linear ramp over TF, V1 for the balance of PER.
  const w = {
    kind: "pulse",
    v1: 0,
    v2: 5,
    td: 1e-6,
    tr: 2e-6,
    tf: 1e-6,
    pw: 3e-6,
    per: 10e-6,
  } as const;
  assert.equal(waveformValue(w, 0), 0);
  assert.equal(waveformValue(w, 1e-6), 0);
  // Ramp samples are asserted to a tolerance, not bit-exactly: the interpolation divides differences
  // of microsecond-scale doubles, so half of 5 V comes out as 2.5000000000000004. The shape is the
  // claim; the last bit is arithmetic.
  close(waveformValue(w, 2e-6), 2.5, 1e-12, "half way up a linear ramp");
  assert.equal(waveformValue(w, 3e-6), 5);
  // TD+TR+PW is exactly a segment boundary. The modulo lands ~4e-22 s past it, so the value is 5 to
  // within one part in 1e15 rather than bit-exact — floating point at a breakpoint, which is why
  // SPICE forces a timepoint at every edge instead of trusting the arithmetic.
  close(waveformValue(w, 6e-6), 5, 1e-14, "end of the flat top");
  close(waveformValue(w, 6.5e-6), 2.5, 1e-12, "half way down");
  assert.equal(waveformValue(w, 7e-6), 0);
  assert.equal(waveformValue(w, 11e-6), 0); // one full period later, back to the start
  // The second period starts at TD+PER = 11 µs, so mid-rise recurs at 12 µs and the flat top at 13.
  close(waveformValue(w, 12e-6), 2.5, 1e-12, "mid-rise, one period later");
  close(waveformValue(w, 13e-6), 5, 1e-12, "flat top, one period later");
  // A period that cannot contain its own pulse is a netlist error, not something to silently clip.
  assert.throws(() => waveformValue({ ...w, per: 1e-6 }, 0));
});

test("SIN follows the SPICE definition, with PHASE in degrees and THETA damping", () => {
  // Anchor: VO + VA·e^(−(t−TD)·THETA)·sin(2π·FREQ·(t−TD) + 2π·PHASE/360).
  const w = { kind: "sin", vo: 1, va: 2, freq: 1000, phaseDeg: 90 } as const;
  close(waveformValue(w, 0), 3, 1e-15, "a 90° phase starts at the peak"); // 1 + 2·sin(90°)
  close(waveformValue(w, 0.25e-3), 1, 1e-12, "quarter period later, at the mean");
  const damped = { ...w, theta: 1000, phaseDeg: 0, td: 1e-3 } as const;
  assert.equal(waveformValue(damped, 0), 1); // held at VO before TD
  close(
    waveformValue(damped, 1e-3 + 0.25e-3),
    1 + 2 * Math.exp(-0.25) * Math.sin(Math.PI / 2),
    1e-12,
    "damped quarter cycle",
  );
});

test("EXP sums a rise and a fall, so a short pulse never reaches V2", () => {
  // Anchor: the two-exponential definition. At TD1+TAU1 the rise alone has covered 1 − 1/e of the
  // span; after TD2 the fall term is ADDED, which is why EXP overshoots nothing and undershoots.
  const w = {
    kind: "exp",
    v1: 0,
    v2: 5,
    td1: 1e-6,
    tau1: 2e-6,
    td2: 5e-6,
    tau2: 3e-6,
  } as const;
  assert.equal(waveformValue(w, 0), 0);
  close(waveformValue(w, 3e-6), 5 * (1 - Math.exp(-1)), 1e-15, "one rise time constant");
  const t = 1e-5;
  const expected = 5 * (1 - Math.exp(-(t - 1e-6) / 2e-6)) - 5 * (1 - Math.exp(-(t - 5e-6) / 3e-6));
  close(waveformValue(w, t), expected, 1e-15, "rise and fall summed");
  assert.ok(expected < 5);
});

test("PWL interpolates linearly and holds its endpoints", () => {
  const w = {
    kind: "pwl",
    points: [
      [0, 0],
      [1e-3, 1],
      [2e-3, -1],
    ],
  } as const;
  assert.equal(waveformValue(w, -1), 0);
  assert.equal(waveformValue(w, 0.5e-3), 0.5);
  assert.equal(waveformValue(w, 1.5e-3), 0);
  assert.equal(waveformValue(w, 5), -1);
  // Out-of-order breakpoints are refused whatever time is asked for, including one that would have
  // returned the held first value without ever looking at the rest of the list.
  const backwards = {
    kind: "pwl",
    points: [
      [1e-3, 1],
      [0, 0],
    ],
  } as const;
  assert.throws(() => waveformValue(backwards, 0.5e-3), /increase/);
  assert.throws(() => waveformValue(backwards, 2e-3), /increase/);
});

test("a source uses its DC value for the operating point and its waveform in transient", () => {
  // Anchor: SPICE's own split. `V1 1 0 DC 5 PULSE(0 5 …)` biases at 5 V and starts its transient at
  // 0 V; the step at t = 0 is real. A source that used the waveform for the operating point would
  // give a different bias point for every circuit that has one.
  const n = 0;
  const wf = { kind: "pulse", v1: 0, v2: 5, td: 1e-6, tr: 0, tf: 0, pw: 1e-6 } as const;
  const devices = [new VoltageSource("V1", n, GROUND, 5, wf), new Resistor("R1", n, GROUND, 1000)];
  close(dc(devices, 1).x[n]!, 5, 1e-15, "operating point uses DC");
  const xs = transient(devices, 1, {
    h: 5e-7,
    steps: 4,
    method: "backward-euler",
    x0: (size) => new Float64Array(size),
  });
  assert.equal(xs[0]![n]!, 0); // t = 0.5 µs, still before TD
  assert.equal(xs[2]![n]!, 5); // t = 1.5 µs, inside the pulse
});

// ── 12. MUST-FAIL CONTROL A: a diode with no exponential limiting ───────────────────────────────────

/**
 * The naive Shockley diode: correct equations, correct linearization, NO limiting. It is exactly what
 * anyone writes first, it passes a gentle test, and it is unusable.
 */
class UnlimitedDiode implements Device {
  readonly nodes: readonly Index[];
  readonly nonlinear = true;
  private readonly vt: number;

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    private readonly is = 1e-14,
  ) {
    this.nodes = [a, b];
    this.vt = (1.380649e-23 * 300) / 1.602176634e-19;
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const [a, b] = [this.nodes[0]!, this.nodes[1]!];
    const va = ctx.x === null || a < 0 ? 0 : ctx.x[a]!;
    const vb = ctx.x === null || b < 0 ? 0 : ctx.x[b]!;
    const v = va - vb;
    const e = Math.exp(v / this.vt);
    const i = this.is * (e - 1);
    const g = (this.is / this.vt) * e;
    stampConductance(t, a, b, g);
    stampCurrentSource(t, a, b, i - g * v);
  }
}

/** The exact operating point of V = I·R + n·Vt·ln(I/Is + 1), by bisection. Independent of the kernel. */
function diodeSeriesCurrent(v: number, r: number, is: number, n: number): number {
  const vt = ((1.380649e-23 * 300) / 1.602176634e-19) * n;
  const f = (i: number): number => i * r + vt * Math.log(i / is + 1) - v;
  let lo = 0;
  let hi = v / r;
  for (let k = 0; k < 300; k++) {
    const mid = 0.5 * (lo + hi);
    if (f(mid) > 0) hi = mid;
    else lo = mid;
  }
  return 0.5 * (lo + hi);
}

test("MUST-FAIL CONTROL: an unlimited diode dies on a circuit the limited one solves", () => {
  // Both diodes are started from a zero initial guess, which is what a cold DC analysis actually has.
  // The circuit is a 100 V supply through 100 Ω — nothing exotic, and a load line that puts ~1 A
  // through the junction.
  //
  // The unlimited model's first Newton step places nearly the whole 100 V across the junction, and
  // exp(100/0.02585) = exp(3868) is +Infinity. The limited one walks up the exponential
  // logarithmically and lands on the answer an independent bisection agrees with.
  const anode = 0;
  const supply = 1;
  const build = (d: Device): Device[] => [
    new VoltageSource("V1", supply, GROUND, 100),
    new Resistor("R1", supply, anode, 100),
    d,
  ];

  const good = build(new Diode("D1", anode, GROUND, { is: 1e-14, n: 1, gmin: 0 }));
  const size = allocate(good, 2);
  const solved = newton(good, size, dcContext, new Float64Array(size));
  const iExact = diodeSeriesCurrent(100, 100, 1e-14, 1);
  close(solved.x[anode]!, 100 - 100 * iExact, 1e-9, "limited diode operating point");
  assert.ok(solved.iterations < 60, `took ${solved.iterations} iterations`);

  const bad = build(new UnlimitedDiode("D1", anode, GROUND, 1e-14));
  const badSize = allocate(bad, 2);
  let failed = false;
  try {
    const r = newton(bad, badSize, dcContext, new Float64Array(badSize), 300);
    failed = !Number.isFinite(r.x[anode]!);
  } catch {
    failed = true; // singular, or refused to converge — either way it did not produce an answer
  }
  assert.ok(failed, "the unlimited diode was expected to fail and did not — the control is broken");

  // And the control is a control, not a strawman: on a gentle circuit (1 V through 1 kΩ, where the
  // first step lands inside the exponential's usable range) the two agree to nine digits. Limiting is
  // the ONLY difference, and it only shows up when the solver starts far from the answer.
  const gentle = (d: Device): number => {
    const devices = [
      new VoltageSource("V1", supply, GROUND, 1),
      new Resistor("R1", supply, anode, 1000),
      d,
    ];
    const n = allocate(devices, 2);
    return newton(devices, n, dcContext, new Float64Array(n)).x[anode]!;
  };
  close(
    gentle(new UnlimitedDiode("D1", anode, GROUND, 1e-14)),
    gentle(new Diode("D1", anode, GROUND, { is: 1e-14, n: 1, gmin: 0 })),
    1e-9,
    "the two models agree where limiting is not needed",
  );
});

// ── 13. MUST-FAIL CONTROL B: a device that ignores the operating point ──────────────────────────────

/**
 * A diode frozen at one linearization: the right current and the right slope at ONE bias, stamped
 * regardless of `StampContext.x`. It is a correct device model of a resistor in series with a battery,
 * and it is what a device that forgets to read the Newton guess degenerates into.
 */
class FrozenDiode implements Device {
  readonly nodes: readonly Index[];
  readonly nonlinear = true;
  private readonly geq: number;
  private readonly ieq: number;

  constructor(ref: string, a: Index, b: Index, v0: number, is: number, n: number) {
    this.ref = ref;
    this.nodes = [a, b];
    const vt = (((1.380649e-23 * 300) / 1.602176634e-19) * n) as number;
    const e = Math.exp(v0 / vt);
    const i = is * (e - 1);
    this.geq = (is / vt) * e;
    this.ieq = i - this.geq * v0;
  }
  readonly ref: string;

  stamp(t: StampTarget): void {
    stampConductance(t, this.nodes[0]!, this.nodes[1]!, this.geq);
    stampCurrentSource(t, this.nodes[0]!, this.nodes[1]!, this.ieq);
  }
}

test("MUST-FAIL CONTROL: incremental conductance must move with the operating point", () => {
  // Anchor: gd = I/(n·Vt), the published small-signal conductance of a junction. Measured on the
  // solved circuit by perturbing the drive current, so it never reads the Jacobian.
  //
  // A real diode's gd rises in exact proportion to its current: a hundredfold change in drive must
  // produce a hundredfold change in gd. A frozen linearization is indistinguishable at the bias it was
  // taken at — which is the whole trap — and reports the SAME gd everywhere else.
  const is = 1e-14;
  const n = 1;
  const vt = ((1.380649e-23 * 300) / 1.602176634e-19) * n;

  const measure = (make: () => Device, drive: number): { v: number; gd: number } => {
    const solveAt = (i: number): number => {
      const devices = [new CurrentSource("I1", GROUND, 0, i), make()];
      return dc(devices, 1).x[0]!;
    };
    const d = drive * 1e-4;
    const v = solveAt(drive);
    return { v, gd: (2 * d) / (solveAt(drive + d) - solveAt(drive - d)) };
  };

  const real = (): Device => new Diode("D1", 0, GROUND, { is, n, gmin: 0 });
  const lo = measure(real, 1e-4);
  const hi = measure(real, 1e-2);
  close(lo.gd, 1e-4 / vt, 1e-6, "gd at 100 µA");
  close(hi.gd, 1e-2 / vt, 1e-6, "gd at 10 mA");
  close(hi.gd / lo.gd, 100, 1e-5, "gd tracks the drive current");

  // The frozen device, linearized at the 100 µA operating point the real diode just found.
  const frozen = (): Device => new FrozenDiode("D1", 0, GROUND, lo.v, is, n);
  const fLo = measure(frozen, 1e-4);
  const fHi = measure(frozen, 1e-2);
  // It passes the single-operating-point test to ten digits...
  close(fLo.v, lo.v, 1e-10, "frozen device at its own bias");
  // Tolerance from the measurement, not from the run: V(I) = nVt·ln(I/Is), so a central difference
  // carries a relative truncation error of (2/6)(δI/I)² = 3.3e-9 at δI/I = 1e-4. The frozen device is
  // linear and has none, so the two differ by exactly that and no more.
  close(fLo.gd, lo.gd, 1e-8, "frozen gd at its own bias");
  // ...and fails the moment the operating point moves. If this ratio ever comes out near 100, the
  // conductance test above is not actually testing anything.
  close(fHi.gd / fLo.gd, 1, 1e-9, "frozen gd does not move");
  assert.ok(
    Math.abs(fHi.v - hi.v) > 0.05,
    `the frozen device tracked the real one to ${Math.abs(fHi.v - hi.v)} V — the control is broken`,
  );
});

// ── 14. Refusals ────────────────────────────────────────────────────────────────────────────────────

test("impossible parameters are refused by name, not silently corrected", () => {
  // "No fallbacks — fail loudly." Each of these has an obvious wrong-but-plausible coercion available
  // (clamp to zero, take the absolute value, substitute a default), and taking any of them would hide
  // a netlist error inside a plausible-looking answer.
  assert.throws(() => new Resistor("R7", 0, GROUND, -10), /R7/);
  assert.throws(() => new Resistor("R7", 0, GROUND, 0), /R7/);
  assert.throws(() => new Capacitor("C3", 0, GROUND, 0), /C3/);
  assert.throws(() => new Inductor("L2", 0, GROUND, Number.NaN), /L2/);
  assert.throws(() => new Diode("D9", 0, GROUND, { is: 0 }), /D9/);
  assert.throws(() => new Diode("D9", 0, GROUND, { fc: 1 }), /D9/);
  assert.throws(() => new Mosfet("M4", "nmos", 0, 1, GROUND, GROUND, { w: 1e-5, l: 0 }), /M4/);
  assert.throws(() => new BipolarTransistor("Q2", "npn", 0, 1, GROUND, { bf: 0 }), /Q2/);
  // Perfect coupling is a different element, and saying so beats returning a singular matrix.
  assert.throws(() => new CoupledInductors("K9", 0, GROUND, 1, GROUND, 1e-3, 1e-3, 1), /K9/);
  // A transient step with no history is a caller error: the operating point was never run.
  const cap = new Capacitor("C1", 0, GROUND, 1e-9);
  allocate([cap], 1);
  assert.throws(
    () =>
      cap.stamp(new DenseSystem(2), {
        time: 1e-6,
        h: 1e-6,
        method: "trapezoidal",
        x: null,
        xPrev: null,
        xPrev2: null,
        hPrev: 0,
      }),
    /C1/,
  );
});

test("a circuit with no ground reference is reported as singular rather than answered", () => {
  // Anchor: KCL rows sum to zero when every node is an unknown, so the matrix is singular BY
  // CONSTRUCTION. There is a family of answers differing by a constant, and returning one of them
  // would be inventing a reference the netlist never named.
  const devices = [
    new VoltageSource("V1", 0, 1, 5),
    new Resistor("R1", 0, 1, 1000),
    new Resistor("R2", 0, 1, 2000),
  ];
  assert.throws(() => dc(devices, 2), /singular/);
});
