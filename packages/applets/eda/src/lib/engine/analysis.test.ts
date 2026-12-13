// DC operating point and transient, against closed-form circuit solutions. Every anchor here is an
// analytic result a textbook states, not a number this code produced.
//
// The device models live in devices.ts (written concurrently), so this file builds its circuits from
// mna.ts primitives directly with tiny local device classes. That is deliberate beyond scheduling: it
// means these tests exercise the ANALYSIS and cannot be rescued or broken by a device model.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GROUND,
  capacitorCompanion,
  inductorCompanion,
  stampConductance,
  stampCurrentSource,
  stampVoltageSource,
  type Device,
  type Index,
  noteLimited,
  type StampContext,
  type StampTarget,
} from "./mna";
import { operatingPoint, transient, waveform, type Circuit, type ScalableSource } from "./analysis";

/**
 * A local-truncation-error estimate the way the contract requires it: a SECOND difference (curvature,
 * which is the leading error term of a second-order method) over a MIXED absolute/relative denominator
 * whose relative part uses a running peak rather than the instantaneous value.
 *
 * Both halves were learned the hard way in this file. A first-difference metric refuses to take large
 * steps through a smooth fast ramp, where they are free. And an instantaneous denominator divides by
 * zero every time an oscillating state crosses zero, which stalled a high-Q LC tank at 1 µs of a 795 µs
 * run — a failure that presents as a hang rather than an error.
 */
class LteEstimator {
  private peak = 0;
  constructor(
    private readonly abstol: number,
    private readonly reltol = 1e-3,
  ) {}
  /** `x` now, `x1` one step back, `x2` two steps back. */
  estimate(x: number, x1: number, x2: number): number {
    this.peak = Math.max(this.peak, Math.abs(x));
    const curvature = Math.abs(x - 2 * x1 + x2);
    return curvature / (this.abstol + this.reltol * this.peak);
  }
}

const rel = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a / b - 1) <= tol, `${what}: got ${a}, expected ${b} (rel ${tol})`);
const near = (a: number, b: number, tol: number, what: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${what}: got ${a}, expected ${b} ± ${tol}`);

// ── minimal devices, defined here so the analysis is what is under test ─────────────────────────────

class R implements Device {
  readonly nodes: Index[];
  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    private ohms: number,
  ) {
    if (!(ohms > 0)) throw new Error(`${ref}: resistance must be positive, got ${ohms}`);
    this.nodes = [a, b];
  }
  stamp(t: StampTarget): void {
    stampConductance(t, this.nodes[0]!, this.nodes[1]!, 1 / this.ohms);
  }
}

class Vsrc implements ScalableSource {
  readonly nodes: Index[];
  readonly branches = 1;
  private branch: Index = GROUND;
  private scale = 1;
  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    private volts: number,
  ) {
    this.nodes = [a, b];
  }
  bind(br: readonly Index[]): void {
    this.branch = br[0]!;
  }
  setScale(k: number): void {
    this.scale = k;
  }
  stamp(t: StampTarget): void {
    stampVoltageSource(t, this.nodes[0]!, this.nodes[1]!, this.branch, this.volts * this.scale);
  }
  /** The branch index, so a test can read the source current. */
  get branchIndex(): Index {
    return this.branch;
  }
}

class Isrc implements ScalableSource {
  readonly nodes: Index[];
  private scale = 1;
  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    private amps: number,
  ) {
    this.nodes = [a, b];
  }
  setScale(k: number): void {
    this.scale = k;
  }
  stamp(t: StampTarget): void {
    stampCurrentSource(t, this.nodes[0]!, this.nodes[1]!, this.amps * this.scale);
  }
}

class C implements Device {
  readonly nodes: Index[];
  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    private farads: number,
  ) {
    this.nodes = [a, b];
  }
  private vAcross(x: Float64Array | null): number {
    if (!x) return 0;
    const [a, b] = this.nodes as [Index, Index];
    return (a >= 0 ? x[a]! : 0) - (b >= 0 ? x[b]! : 0);
  }
  stamp(t: StampTarget, ctx: StampContext): void {
    // At DC a capacitor is an open circuit and contributes nothing. Stamping a huge conductance or a
    // tiny one instead would be inventing a DC path that does not exist.
    if (ctx.h <= 0) return;
    const v = this.vAcross(ctx.xPrev);
    const v2 = this.vAcross(ctx.xPrev2 ?? ctx.xPrev);
    // Current at the start of the step, from the previous companion — trapezoidal needs it.
    const iPrev = this.lastCurrent;
    const co = capacitorCompanion(this.farads, ctx.h, ctx.method, v, iPrev, v2);
    stampConductance(t, this.nodes[0]!, this.nodes[1]!, co.geq);
    stampCurrentSource(t, this.nodes[1]!, this.nodes[0]!, co.ieq);
    this.pendingGeq = co.geq;
    this.pendingIeq = co.ieq;
  }
  private lastCurrent = 0;
  private pendingGeq = 0;
  private pendingIeq = 0;
  private readonly lte = new LteEstimator(1e-6);
  localError(ctx: StampContext): number | undefined {
    if (!ctx.x || ctx.h <= 0 || !ctx.xPrev2) return undefined;
    return this.lte.estimate(
      this.vAcross(ctx.x),
      this.vAcross(ctx.xPrev),
      this.vAcross(ctx.xPrev2),
    );
  }
  /** Latch the terminal current — trapezoidal needs i(t_n) at the start of the next step. */
  commit(ctx: StampContext): void {
    if (!ctx.x || ctx.h <= 0) return;
    this.lastCurrent = this.pendingGeq * this.vAcross(ctx.x) - this.pendingIeq;
  }
}

class L implements Device {
  readonly nodes: Index[];
  readonly branches = 1;
  private branch: Index = GROUND;
  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    private henries: number,
  ) {
    this.nodes = [a, b];
  }
  bind(br: readonly Index[]): void {
    this.branch = br[0]!;
  }
  stamp(t: StampTarget, ctx: StampContext): void {
    const [a, b] = this.nodes as [Index, Index];
    if (ctx.h <= 0) {
      // At DC an inductor is a short: v_a − v_b = 0, expressed through its own branch row.
      stampVoltageSource(t, a, b, this.branch, 0);
      return;
    }
    const i = ctx.xPrev ? ctx.xPrev[this.branch]! : 0;
    const v = ctx.xPrev ? (a >= 0 ? ctx.xPrev[a]! : 0) - (b >= 0 ? ctx.xPrev[b]! : 0) : 0;
    const co = inductorCompanion(this.henries, ctx.h, ctx.method, i, v);
    // The companion is a conductance in parallel with a source; express it through the branch so the
    // branch current stays a readable unknown.
    const req = 1 / co.geq;
    t.addA(a, this.branch, 1);
    t.addA(b, this.branch, -1);
    t.addA(this.branch, a, 1);
    t.addA(this.branch, b, -1);
    t.addA(this.branch, this.branch, -req);
    // +req·ieq, not −. The branch row reads `v − req·i = B`, so `i = geq·(v − B)`, and matching the
    // companion convention `i = geq·v − ieq` requires `B = req·ieq`. With the sign flipped the
    // inductor's current history is inverted, so the tank GAINS energy each cycle instead of ringing —
    // the truncation error then grows without bound, every step is rejected, and the run stalls. It
    // presents as a hang, which is why the step budget above exists to turn it into a sentence.
    t.addB(this.branch, req * co.ieq);
  }
  private readonly lte = new LteEstimator(1e-9);
  localError(ctx: StampContext): number | undefined {
    if (!ctx.x || ctx.h <= 0 || !ctx.xPrev || !ctx.xPrev2) return undefined;
    return this.lte.estimate(
      ctx.x[this.branch]!,
      ctx.xPrev[this.branch]!,
      ctx.xPrev2[this.branch]!,
    );
  }
}

/** A diode, present ONLY to exercise the convergence aids. The real model is in devices.ts. */
class Diode implements Device {
  readonly nodes: Index[];
  readonly nonlinear = true;
  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    private is = 1e-14,
    private vt = 0.025852,
  ) {
    this.nodes = [a, b];
  }
  stamp(t: StampTarget, ctx: StampContext): void {
    const [a, b] = this.nodes as [Index, Index];
    const va = a >= 0 && ctx.x ? ctx.x[a]! : 0;
    const vb = b >= 0 && ctx.x ? ctx.x[b]! : 0;
    // Junction limiting: without this the exponential overflows on the first Newton step from zero.
    const vLimited = Math.min(va - vb, 0.8);
    const e = Math.exp(vLimited / this.vt);
    const i = this.is * (e - 1);
    const g = (this.is * e) / this.vt;
    stampConductance(t, a, b, g);
    stampCurrentSource(t, a, b, i - g * vLimited);
  }
}

// ── DC operating point ──────────────────────────────────────────────────────────────────────────────

test("a resistive divider gives the closed-form answer", () => {
  // V_out = V·R2/(R1+R2). 10 V across 1k and 3k gives 7.5 V. The test that proves the stamps.
  const v = new Vsrc("V1", 0, GROUND, 10);
  const circuit: Circuit = {
    devices: [v, new R("R1", 0, 1, 1000), new R("R2", 1, GROUND, 3000)],
    nodeCount: 2,
  };
  const op = operatingPoint(circuit);
  near(op.x[0]!, 10, 1e-9, "source node");
  // 1e-7, not 1e-9, and the reason is worth stating rather than absorbing: GMIN_FLOOR shunts every node
  // with 1e-12 S, which perturbs a 3k node by gmin/G ~ 3e-9 relative — about 2e-8 volts here. The first
  // version of this test asserted 1e-9 and failed, which was the TEST being tighter than the model's
  // own documented error, not the model being wrong.
  near(op.x[1]!, 7.5, 1e-7, "divider output");
  assert.equal(op.method, "direct", "a linear circuit needs no convergence aid");
  // And the source current is −(10/4000) = −2.5 mA, negative because it flows OUT of the + terminal.
  near(op.x[v.branchIndex]!, -2.5e-3, 1e-9, "source branch current");
});

test("the divider's residual error IS the gmin shunt, and scales with it", () => {
  // Rather than absorbing the deviation above into a looser tolerance, pin its CAUSE: raising gmin by
  // 1000x must raise the deviation from the ideal divider by about 1000x. That turns a tolerance into a
  // statement about the model, and it would catch a future change that introduced error somewhere else.
  const build = (): Circuit => ({
    devices: [new Vsrc("V1", 0, GROUND, 10), new R("R1", 0, 1, 1000), new R("R2", 1, GROUND, 3000)],
    nodeCount: 2,
  });
  const dev = (gmin: number) => Math.abs(operatingPoint(build(), { gmin }).x[1]! - 7.5);
  const small = dev(1e-12);
  const large = dev(1e-9);
  rel(large / small, 1000, 0.02, "the deviation is proportional to gmin");
});

test("MUST-FAIL CONTROL: Thevenin and Norton give identical answers", () => {
  // Structural, and independent of any single stamp being right: a 10 V source behind 1k and a 10 mA
  // source across 1k must load a 3k identically. An implementation with the current-source sign
  // convention backwards passes the divider test above and fails this one.
  const load = 3000;
  const thevenin: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 10), new R("Rs", 0, 1, 1000), new R("RL", 1, GROUND, load)],
    nodeCount: 2,
  };
  const norton: Circuit = {
    devices: [
      new Isrc("I1", GROUND, 1, 10e-3),
      new R("Rs", 1, GROUND, 1000),
      new R("RL", 1, GROUND, load),
    ],
    nodeCount: 2,
  };
  const a = operatingPoint(thevenin).x[1]!;
  const b = operatingPoint(norton).x[1]!;
  near(a, 7.5, 1e-7, "Thevenin output (see the gmin note above)");
  // The two forms must agree to MACHINE precision, not merely to the gmin tolerance: they see the same
  // shunt, so it cancels exactly and any disagreement is a sign convention rather than a model error.
  near(a, b, 1e-12, "Thevenin and Norton must agree exactly");
});

test("superposition holds across independent sources", () => {
  // Two sources into one node: the answer must equal the sum of each acting alone. A linear-circuit
  // theorem, and it can only hold if the whole assemble/solve path is linear as claimed.
  const build = (v1: number, i1: number): Circuit => ({
    devices: [
      new Vsrc("V1", 0, GROUND, v1),
      new R("R1", 0, 1, 1000),
      new R("R2", 1, GROUND, 2000),
      new Isrc("I1", GROUND, 1, i1),
    ],
    nodeCount: 2,
  });
  const both = operatingPoint(build(6, 3e-3)).x[1]!;
  const onlyV = operatingPoint(build(6, 0)).x[1]!;
  const onlyI = operatingPoint(build(0, 3e-3)).x[1]!;
  near(both, onlyV + onlyI, 1e-9, "superposition");
});

test("a floating node is well-posed because of GMIN, not by accident", () => {
  // A node connected only through a capacitor has no DC path. Without the gmin floor the matrix is
  // singular and the analysis would refuse a perfectly buildable circuit; with it the node sits at 0 V
  // and the error introduced is a picoamp, below every tolerance in the file.
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 5), new C("C1", 0, 1, 1e-6)],
    nodeCount: 2,
  };
  const op = operatingPoint(circuit);
  near(op.x[0]!, 5, 1e-9, "driven node");
  near(op.x[1]!, 0, 1e-6, "floating node sits at the reference");
});

test("a nonlinear circuit converges, and the diode drop is physical", () => {
  // 5 V through 1k into a diode. The answer is where I = (5−V)/1000 crosses Is(exp(V/Vt)−1) — around
  // 0.55–0.75 V for Is = 1e-14. Assert the CROSSING (the two currents must agree), which is a property
  // of the solution rather than a number to look up.
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 5), new R("R1", 0, 1, 1000), new Diode("D1", 1, GROUND)],
    nodeCount: 2,
  };
  const op = operatingPoint(circuit);
  const vd = op.x[1]!;
  assert.ok(vd > 0.4 && vd < 0.9, `diode drop should be a few hundred mV, got ${vd}`);
  const iR = (5 - vd) / 1000;
  const iD = 1e-14 * (Math.exp(vd / 0.025852) - 1);
  rel(iR, iD, 1e-3, "KCL at the diode node: the two branch currents must be the same current");
});

test("MUST-FAIL CONTROL: an unsolvable circuit is REPORTED, never approximated", () => {
  // Two different voltage sources across the same node pair is a contradiction, and the matrix is
  // singular. The dangerous behaviour would be returning the last Newton iterate — a vector of
  // plausible node voltages nothing downstream could tell from a solution.
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 5), new Vsrc("V2", 0, GROUND, 3)],
    nodeCount: 1,
  };
  assert.throws(() => operatingPoint(circuit), /did not converge|singular/i);
});

// ── transient ───────────────────────────────────────────────────────────────────────────────────────

test("RC step response matches the analytic exponential", () => {
  // v(t) = V(1 − e^(−t/RC)). THE canonical anchor: closed form, and every part of the transient path
  // (operating point, companion model, step control) has to be right for it to hold at every sample.
  const Rv = 1000;
  const Cv = 1e-6;
  const tau = Rv * Cv;
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 5), new R("R1", 0, 1, Rv), new C("C1", 1, GROUND, Cv)],
    nodeCount: 2,
  };
  const r = transient(circuit, { stop: 5 * tau, step: tau / 200, useInitialConditions: true });
  const w = waveform(r, 1);
  for (let i = 0; i < w.t.length; i++) {
    const expected = 5 * (1 - Math.exp(-w.t[i]! / tau));
    near(w.v[i]!, expected, 0.01, `RC step at t=${w.t[i]!.toExponential(2)}`);
  }
  near(w.v[w.v.length - 1]!, 5 * (1 - Math.exp(-5)), 0.01, "final value after 5 tau");
});

test("one time constant is 63.2% — the number everyone knows", () => {
  const Rv = 10_000;
  const Cv = 1e-9;
  const tau = Rv * Cv;
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 1), new R("R1", 0, 1, Rv), new C("C1", 1, GROUND, Cv)],
    nodeCount: 2,
  };
  const r = transient(circuit, { stop: tau, step: tau / 500, useInitialConditions: true });
  const w = waveform(r, 1);
  near(w.v[w.v.length - 1]!, 1 - Math.exp(-1), 2e-3, "v(tau)/V = 0.632");
});

test("an LC tank rings at 1/(2*pi*sqrt(LC))", () => {
  // A pure LC has no loss, so it oscillates forever at exactly its resonant frequency. Measuring that
  // frequency off the waveform is a strong test of the inductor companion AND the step controller,
  // because an over-damping integrator kills the ring and a wrongly-signed one changes its period.
  const Lv = 1e-3;
  const Cv = 1e-6;
  const f0 = 1 / (2 * Math.PI * Math.sqrt(Lv * Cv)); // 5032.9 Hz
  near(f0, 5032.92, 0.1, "the analytic resonant frequency");
  const period = 1 / f0;

  // Charge the cap, then let it ring: the initial condition is the operating point of a DC source that
  // the transient then leaves in place, so instead we drive with a source and watch the LC loop.
  const circuit: Circuit = {
    devices: [
      new Vsrc("V1", 0, GROUND, 1),
      new R("R1", 0, 1, 1),
      new L("L1", 1, 2, Lv),
      new C("C1", 2, GROUND, Cv),
    ],
    nodeCount: 3,
  };
  const r = transient(circuit, {
    stop: 4 * period,
    step: period / 400,
    maxStep: period / 200,
    useInitialConditions: true,
    method: "trapezoidal",
  });
  const w = waveform(r, 2);
  // Count zero crossings of (v − final) to recover the frequency. Over 4 periods there are 8.
  const mean = w.v.reduce((a, b) => a + b, 0) / w.v.length;
  let crossings = 0;
  for (let i = 1; i < w.v.length; i++) {
    if ((w.v[i - 1]! - mean) * (w.v[i]! - mean) < 0) crossings++;
  }
  const measured = crossings / 2 / (4 * period);
  rel(measured, f0, 0.1, "ring frequency recovered from the waveform");
});

test("MUST-FAIL CONTROL: the step controller shrinks at a fast edge and grows on the flat", () => {
  // A fixed-step run is a sampling of a simulation, not a simulation. This asserts the controller is
  // ALIVE: a circuit with a fast transient followed by a long settle must not take uniform steps. An
  // implementation whose localError is ignored (or always zero) takes the maximum step throughout and
  // passes every accuracy test above, because those are all slow circuits.
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 5), new R("R1", 0, 1, 100), new C("C1", 1, GROUND, 1e-9)],
    nodeCount: 2,
  };
  const tau = 100 * 1e-9;
  const r = transient(circuit, {
    stop: 50 * tau,
    step: tau / 100,
    maxStep: 5 * tau,
    useInitialConditions: true,
  });
  const gaps: number[] = [];
  for (let i = 1; i < r.points.length; i++) gaps.push(r.points[i]!.time - r.points[i - 1]!.time);
  const first = gaps[0]!;
  const last = gaps[gaps.length - 1]!;
  assert.ok(last > first * 5, `the step must GROW once the circuit settles: ${first} -> ${last}`);
  assert.ok(r.minStepUsed <= first * 1.0001, "and the smallest step is taken at the edge");
});

test("a rejected step is retried, not accepted with a note", () => {
  // Rejections are reported because they are the cost of the accuracy. A run that reports zero
  // rejections at a tight tolerance on a stiff circuit is one whose controller is not engaging.
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 5), new R("R1", 0, 1, 10), new C("C1", 1, GROUND, 1e-9)],
    nodeCount: 2,
  };
  const r = transient(circuit, {
    stop: 1e-6,
    step: 1e-7,
    maxStep: 1e-7,
    useInitialConditions: true,
    reltol: 1e-6,
  });
  assert.ok(r.points.length > 1, "the run must produce a waveform");
  // Monotonic time, no duplicates: a retried step must not appear in the output at all.
  for (let i = 1; i < r.points.length; i++) {
    assert.ok(r.points[i]!.time > r.points[i - 1]!.time, "time must strictly increase");
  }
});

test("without UIC the run starts AT the operating point, not at zero", () => {
  // A circuit that has been powered for a while IS at its operating point; starting from zero
  // simulates a power-on transient nobody asked for. The difference is visible in the first sample.
  const circuit = (): Circuit => ({
    devices: [new Vsrc("V1", 0, GROUND, 5), new R("R1", 0, 1, 1000), new R("R2", 1, GROUND, 1000)],
    nodeCount: 2,
  });
  const settled = transient(circuit(), { stop: 1e-3, step: 1e-4 });
  near(settled.points[0]!.x[1]!, 2.5, 1e-7, "starts settled (gmin, as above)");
  const cold = transient(circuit(), { stop: 1e-3, step: 1e-4, useInitialConditions: true });
  near(cold.points[0]!.x[1]!, 0, 1e-12, "UIC starts from zero");
});

test("the transient is deterministic", () => {
  // Load-bearing: the same netlist must give the same waveform on every machine, or a regression is
  // indistinguishable from a platform difference.
  const build = (): Circuit => ({
    devices: [new Vsrc("V1", 0, GROUND, 5), new R("R1", 0, 1, 1000), new C("C1", 1, GROUND, 1e-9)],
    nodeCount: 2,
  });
  const run = () =>
    JSON.stringify(
      transient(build(), { stop: 1e-5, step: 1e-8, useInitialConditions: true }).points.map((p) => [
        p.time,
        [...p.x],
      ]),
    );
  assert.equal(run(), run());
});

test("malformed runs are refused", () => {
  const circuit: Circuit = { devices: [new Vsrc("V1", 0, GROUND, 5)], nodeCount: 1 };
  assert.throws(() => transient(circuit, { stop: 0, step: 1e-6 }), /stop time must be positive/);
  assert.throws(() => transient(circuit, { stop: 1e-3, step: 0 }), /step must be positive/);
  assert.throws(() => new R("R1", 0, GROUND, -5), /must be positive/);
});

// ── the two solvers must agree ──────────────────────────────────────────────────────────────────────

test("MUST-FAIL CONTROL: dense and sparse give the SAME answer", () => {
  // The size threshold is a performance choice between two EXACT solvers, so it must never change an
  // answer. That is not obvious from the outside — a circuit large enough to cross the threshold is
  // also large enough that nobody checks its numbers by hand — so it is asserted directly.
  //
  // The mesh matters: a sparse solver using textbook Markowitz WITHOUT diagonal-first pivoting returns
  // node voltages far outside the source range on exactly this shape, with no error and an
  // unremarkable pivot ratio. A chain would not catch it.
  const N = 12;
  const devices: Device[] = [new Vsrc("V1", 0, GROUND, 5)];
  const idx = (i: number, j: number) => i * N + j;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      if (i + 1 < N) devices.push(new R(`Rr${i}_${j}`, idx(i, j), idx(i + 1, j), 100));
      if (j + 1 < N) devices.push(new R(`Rc${i}_${j}`, idx(i, j), idx(i, j + 1), 100));
    }
  }
  devices.push(new R("Rload", idx(N - 1, N - 1), GROUND, 1000));
  const circuit: Circuit = { devices, nodeCount: N * N };

  const dense = operatingPoint(circuit, { solver: "dense" });
  const sparse = operatingPoint(circuit, { solver: "sparse" });
  for (let i = 0; i < dense.x.length; i++) {
    const a = dense.x[i]!;
    const b = sparse.x[i]!;
    assert.ok(
      Math.abs(a - b) <= 1e-9 + 1e-9 * Math.max(Math.abs(a), Math.abs(b)),
      `unknown ${i}: dense ${a} vs sparse ${b}`,
    );
  }

  // And the DISCRETE MAXIMUM PRINCIPLE: a resistor mesh driven by one 5 V source has every node
  // between 0 and 5 V. This needs no reference solver at all, which is what makes it the cheap check
  // that catches uncontrolled growth at scale.
  for (let i = 0; i < N * N; i++) {
    assert.ok(
      sparse.x[i]! >= -1e-9 && sparse.x[i]! <= 5 + 1e-9,
      `node ${i} out of range: ${sparse.x[i]}`,
    );
  }
});

test("the transient agrees between solvers too", () => {
  // A FRESH circuit per run. Devices are stateful — a capacitor keeps its terminal current and the
  // error estimator its running peak — so reusing one starts the second run from wherever the first
  // finished. The first version of this test did reuse it, and the two "solvers" produced 70,559 and
  // 19,518 steps: a difference that looked exactly like a numerical disagreement between them and was
  // entirely the carried state.
  const build = (): Circuit => ({
    devices: [new Vsrc("V1", 0, GROUND, 5), new R("R1", 0, 1, 1000), new C("C1", 1, GROUND, 1e-6)],
    nodeCount: 2,
  });
  const run = (solver: "dense" | "sparse") =>
    transient(build(), { stop: 1e-3, step: 1e-5, useInitialConditions: true, solver }).points.map(
      (p) => p.x[1]!,
    );
  const d = run("dense");
  const s = run("sparse");
  assert.equal(d.length, s.length, "the same number of steps");
  for (let i = 0; i < d.length; i++) near(d[i]!, s[i]!, 1e-9, `sample ${i}`);
});

test("MUST-FAIL CONTROL: the step controller does not thrash", () => {
  // Accuracy alone does not say a controller is working. Before the safety factor and the
  // no-growth-after-rejection rule, this circuit produced 631,158 REJECTED steps against 3,297
  // accepted — a 191:1 ratio, two hundred times the necessary work — and the final voltage was
  // correct to six digits the whole time. Every accuracy test in this file passed.
  //
  // The mechanism was a limit cycle: an accepted step grew h by up to 2x, which landed the next one
  // just over tolerance, which rejected and shrank it back to where it already was.
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 5), new R("R1", 0, 1, 1000), new C("C1", 1, GROUND, 1e-6)],
    nodeCount: 2,
  };
  const r = transient(circuit, { stop: 1e-3, step: 1e-5, useInitialConditions: true });
  assert.ok(r.points.length > 10, "the run produced a waveform");
  assert.ok(
    r.rejectedSteps < r.points.length,
    `rejections must not exceed accepted steps: ${r.rejectedSteps} rejected vs ${r.points.length} accepted`,
  );
  // And the answer is still right, so the cheaper run is not a less accurate one.
  const tau = 1e-3;
  near(r.points[r.points.length - 1]!.x[1]!, 5 * (1 - Math.exp(-1e-3 / tau)), 5e-3, "v(tau)");
});

// ── the limiting signal ─────────────────────────────────────────────────────────────────────────────

/**
 * A MOSFET-like device with a deliberately tight step clamp — the shape that produced a FALSE
 * CONVERGENCE before `wasLimited()` existed.
 *
 * It is a square-law switch: off below `vth`, conducting above it. The clamp admits only `maxStep`
 * volts of gate movement per Newton iteration, exactly as `devices.ts`'s Level-1 MOSFET does.
 */
class ClampedSwitch implements Device {
  readonly nodes: Index[];
  readonly nonlinear = true;
  private vgsLast = 0;
  constructor(
    readonly ref: string,
    gate: Index,
    drain: Index,
    source: Index,
    private vth: number,
    private k: number,
    private maxStep: number,
  ) {
    this.nodes = [gate, drain, source];
  }
  stamp(t: StampTarget, ctx: StampContext): void {
    const [g, d, s] = this.nodes as [Index, Index, Index];
    const v = (n: Index) => (n >= 0 && ctx.x ? ctx.x[n]! : 0);
    const raw = v(g) - v(s);
    // THE CLAMP. Without reporting it, the solver cannot tell a settled circuit from one whose
    // devices are still crawling toward their operating point one clamp-width at a time.
    const step = raw - this.vgsLast;
    let vgs = raw;
    if (Math.abs(step) > this.maxStep) {
      vgs = this.vgsLast + Math.sign(step) * this.maxStep;
      noteLimited();
    }
    this.vgsLast = vgs;
    const over = vgs - this.vth;
    const gm = over > 0 ? this.k * over : 0;
    stampConductance(t, d, s, Math.max(gm, 1e-12));
  }
}

test("MUST-FAIL CONTROL: a limiting device blocks convergence", () => {
  // The exact shape of the defect: a 10 V gate on a 3 V-threshold device with a 1 V clamp. The first
  // solve leaves it off; the clamp then admits 1 V per iteration; the SOLUTION VECTOR does not move at
  // all, because the gate is driven by an independent source and nothing else in the circuit changed.
  //
  // Newton used to declare convergence on iteration 2 with the device still off, and return a
  // plausible operating point for a circuit that was not in one. Measured before the fix on a real
  // MOSFET: a threshold of 1.25e8 V and an on-resistance of 5e14 Ω, reported without an error.
  //
  // Now the device votes against convergence until it stops clamping — so it needs at least ten
  // iterations to walk a 10 V gate up at 1 V a time, and the answer is the ON state.
  const devices: Device[] = [
    new Vsrc("VG", 0, GROUND, 10), // gate
    new Vsrc("VD", 1, GROUND, 5), // drain supply
    new R("RD", 1, 2, 1000),
    new ClampedSwitch("M1", 0, 2, GROUND, 3, 0.05, 1),
  ];
  const op = operatingPoint({ devices, nodeCount: 3 });
  assert.ok(op.iterations >= 10, `must walk the clamp, not skip it: ${op.iterations} iterations`);
  // gm = 0.05·(10−3) = 0.35 S, so the drain sits at 5·(1/0.35)/(1000 + 1/0.35) = 14.2 mV.
  const rOn = 1 / (0.05 * (10 - 3));
  near(op.x[2]!, 5 * (rOn / (1000 + rOn)), 1e-6, "the device is fully ON");
  assert.ok(
    op.x[2]! < 0.05,
    "not sitting at the supply, which is what the false convergence returned",
  );
});

test("a circuit with no limiter converges in the usual couple of iterations", () => {
  // The signal must cost nothing when nothing limits — otherwise it would be a tax on every linear
  // circuit in exchange for one nonlinear failure mode.
  const circuit: Circuit = {
    devices: [new Vsrc("V1", 0, GROUND, 10), new R("R1", 0, 1, 1000), new R("R2", 1, GROUND, 3000)],
    nodeCount: 2,
  };
  assert.ok(operatingPoint(circuit).iterations <= 2, "a linear circuit still solves in one pass");
});
