/**
 * DEVICE MODELS — the physics half of the circuit kernel, written against the stamp contract in
 * ./mna.ts. Everything here answers one question: what does this component contribute to A and b at
 * this operating point, on this timestep, under this integration formula.
 *
 * See docs/records/decisions/2026-08-20-the-electromagnetic-ladder.md. This is rung L (lumped): node voltages
 * and branch currents, time domain, nonlinear. It is the rung where transients and nonlinearity ARE the
 * question — a diode has no impedance, so a frequency-domain kernel structurally cannot host one.
 *
 * ── WHICH SPICE LEVEL EACH MODEL IS, AND WHAT IT OMITS ──────────────────────────────────────────────
 *
 * Stated up front because a model whose domain is not written down gets used outside it:
 *
 *   Diode      SPICE Level-1 junction diode (Berkeley `DIO`): Shockley current with emission
 *              coefficient N, ohmic RS on an internal node, depletion charge (CJ0/VJ/M with the
 *              standard FC linear extension) plus diffusion charge (TT), and reverse breakdown
 *              (BV/IBV). OMITS: temperature dependence of IS/VJ (T is a parameter, not a sweep —
 *              there is no XTI/EG extrapolation), recombination current, high-injection rolloff,
 *              1/f and shot noise, and any statement about reverse recovery beyond what TT implies.
 *   BJT        Gummel-Poon, DC + Early + high-injection: transport current with the qb charge factor
 *              (VAF/VAR base-width modulation, IKF/IKR knee), separate ideal and leakage base
 *              currents (BF/BR, ISE/NE, ISC/NC), ohmic RB/RC/RE on internal nodes, and CHARGE
 *              STORAGE — the base-emitter and base-collector depletion capacitances (CJE/VJE/MJE,
 *              CJC/VJC/MJC, split across RB by XCJC) plus the forward and reverse diffusion charges
 *              TF and TR. That is what gives it a finite fT, a storage time and a switching delay.
 *              OMITS the high-current transit-time modulation (XTF/ITF/VTF), excess phase (PTF), the
 *              collector-substrate junction (CJS), RB modulation with current (IRB), avalanche,
 *              quasi-saturation and self-heating. The forward diffusion charge is TF*(If/qb) — the
 *              TRANSPORT current, as SPICE stores it — which is what makes Cpi = TF*gm and therefore
 *              fT <= 1/(2*pi*TF); using TF*If instead breaks that ceiling wherever qb < 1.
 *   MOSFET     Level-1 Shichman-Hodges: cutoff / triode / saturation, channel-length modulation
 *              LAMBDA, body effect GAMMA/PHI, drain-source symmetry (the terminals swap when VDS < 0),
 *              optional ohmic RD/RS, the gate OVERLAP capacitances CGSO/CGDO/CGBO and the bulk
 *              junction capacitances CBD/CBS (PB/MJ). OMITS: subthreshold conduction (below VTH the
 *              channel current is EXACTLY zero here, which is wrong by many decades for a real device
 *              and makes this model useless for leakage or weak-inversion work), velocity saturation,
 *              mobility degradation, short-channel VTH rolloff, DIBL, the bulk junction DIODES (the
 *              capacitance is here, the conduction is not), and the MEYER INTRINSIC CHANNEL CHARGE —
 *              there is no 2/3*W*L*Cox term, because Cox comes from TOX and this kernel derives
 *              nothing from process parameters. For a datasheet-fitted power part, whose Ciss/Crss are
 *              published as lumps, the overlap terms carry the whole capacitance and that is right;
 *              for an IC-scale device with real W and L it UNDER-reports Cgs, and says so here rather
 *              than being discovered. It is a textbook long-channel device, not a process node.
 *   Opamp      Two-pole-free macromodel: finite differential gain, one dominant pole (so a real
 *              gain-bandwidth product), finite common-mode gain (CMRR), finite differential input
 *              resistance, finite output resistance, and smooth supply-rail saturation.
 *              OMITS: slew rate (the output follows the internal pole with no large-signal current
 *              limit, so a step response is exponential where a real part would be a ramp), input
 *              offset and bias currents, the second pole and therefore the true phase margin, noise,
 *              and PSRR. A stability answer from this model is about the dominant pole only.
 *
 * No BSIM, no VBIC, no Mextram, no HICUM. Device-level IC design stays with ngspice; this kernel exists
 * because co-simulation needs a circuit that can be stepped from the outside, which the wasm ngspice
 * build cannot be.
 *
 * ── THE COMPANION SIGN, STATED ONCE ─────────────────────────────────────────────────────────────────
 *
 * For the {@link Companion} values mna.ts returns, the element current from `a` to `b` is
 *
 *     i_element = geq·(v_a − v_b) − ieq
 *
 * so the parallel source that reproduces it is `stampCurrentSource(t, a, b, −ieq)` — NEGATED. (The
 * doc comment on `Companion.ieq` says "in the stampCurrentSource convention", which is off by that
 * sign; the formulas themselves are right, and this is the reading that makes backward Euler come out
 * as i = (C/h)(v − v_prev).) A LINEARIZED nonlinear device is the opposite: its `ieq = I(v0) − geq·v0`
 * is exactly what `stampCurrentSource` takes, because that source really does inject I(v0) at v = v0.
 * Two conventions one sign apart is precisely the kind of thing that produces a circuit which almost
 * works, so both are spelled out here rather than re-derived at each call site.
 *
 * ── EVERY REACTIVE ELEMENT CARRIES ITS OWN CURRENT AS AN UNKNOWN ────────────────────────────────────
 *
 * A trapezoidal companion needs the element's current at the START of the step, and a Gear-2 one needs
 * the step before that. SPICE keeps that in per-device state, updated by an accept-the-step callback.
 * {@link Device} has no such callback — there is `stamp` and nothing else — so a stateful device would
 * have to GUESS when a step was accepted, from `ctx.time` moving or from `ctx.xPrev` changing identity.
 * Both guesses are wrong the first time the step controller rejects a step and retries at a smaller h.
 *
 * So capacitors, inductors, coupled inductors and the nonlinear junction charges each request one extra
 * unknown and put their own current in it. Then i_prev is literally `xPrev[branch]` and i_prev2 is
 * `xPrev2[branch]`, the history is whatever the caller says it is, and a rejected step costs nothing
 * because the device remembers nothing to roll back. It costs one row and column per reactive element,
 * which at dense-LU scale is the cheap side of the trade, and it hands every reactive element's current
 * to the result vector for free — which is also what lets a CCVS/CCCS sense an inductor.
 *
 * The one genuinely stateful thing left is the Newton LIMITER's previous iterate, which is not history:
 * it is a property of the iteration, it is discarded at the start of each analysis via
 * {@link NonlinearDevice.resetState}, and using a stale one costs at most one extra iteration.
 *
 * ── INTERNAL NODES ARE EXTRA UNKNOWNS ───────────────────────────────────────────────────────────────
 *
 * A diode's RS, a BJT's RB/RC/RE and an opamp's gain node all need a node that no netlist names. The
 * assembler does not care what an extra unknown MEANS — `allocate` hands out indices and the stamps
 * decide whether a given index gets a KCL row or a constitutive row. So an internal node is requested
 * the same way a branch current is, and a macromodel is just a subcircuit whose nodes happen to be
 * numbered after the user's.
 *
 * ── LIMITING, AND WHY THE DIODE IS THE HARD ONE ─────────────────────────────────────────────────────
 *
 * Newton on `I = Is(exp(v/nVt) − 1)` from v = 0 is not slow, it is DEAD. The linearization at zero has
 * a conductance of Is/nVt ≈ 4e-13 S, so a 10 V source through 10 Ω puts essentially the whole 10 V
 * across the diode on the first step, and exp(10/0.0259) = exp(387) is +Infinity. Every subsequent
 * number is NaN. This is not an edge case; it is what happens on the FIRST iteration of the most
 * ordinary circuit anyone will type.
 *
 * The fix is Berkeley's `pnjlim` ({@link limitJunction}), reproduced here: past the critical voltage
 * `vcrit = nVt·ln(nVt/(√2·Is))`, an increase of Δ volts is replaced by nVt·ln(1 + Δ/nVt) — logarithmic
 * in the requested step, so the iterate walks up the exponential instead of leaping off it. It changes
 * only the ITERATE, never the equations, so the converged answer is the unlimited one to the last bit;
 * at convergence Δ → 0 and the limiter is inactive by construction. `devices.test.ts` carries the
 * must-fail control that proves this matters: an otherwise identical unlimited diode reaches Infinity
 * on the same circuit this one solves.
 *
 * The MOSFET gets a plain per-iteration step clamp instead of Berkeley's `fetlim`/`limvds`. Level-1 is
 * piecewise QUADRATIC — its failure mode is region chattering, not overflow — and a clamp with one
 * stated constant is preferable to a transcription of a limiter with four remembered ones.
 *
 * GMIN is a model parameter here, not a rescue: a small fixed conductance across every junction, as
 * `.options gmin` is in every SPICE. It is what stops a fully-off device from floating its node into a
 * singular matrix. It is 1e-12 S by default and it is visible in the answer — a reverse-biased diode's
 * current is dominated by it, which is a statement this model makes and a real diode does not.
 *
 * PURE: arithmetic only, no DOM, no IO, no wasm, and no `Math.random` anywhere.
 */

import {
  GROUND,
  noteLimited,
  capacitorCompanion,
  inductorCompanion,
  stampConductance,
  stampCurrentSource,
  stampVccs,
  type Device,
  type Index,
  type IntegrationMethod,
  type StampContext,
  type StampTarget,
} from "./mna";

// ── Physical constants and small helpers ────────────────────────────────────────────────────────────

/** Boltzmann constant, J/K. CODATA 2018 exact value (the SI definition of the kelvin). */
export const BOLTZMANN_J_PER_K = 1.380649e-23;

/** Elementary charge, C. CODATA 2018 exact value (the SI definition of the ampere). */
export const ELEMENTARY_CHARGE_C = 1.602176634e-19;

/**
 * Default junction temperature, kelvin.
 *
 * 300 K, not SPICE's 300.15 K (27 °C). The round number is the one every textbook quotes kT/q at
 * (25.852 mV), so a hand-check against a datasheet curve lands on the same number; a model that wants
 * TNOM should pass 300.15 explicitly.
 */
export const DEFAULT_TEMPERATURE_K = 300;

/** Thermal voltage kT/q in volts. 25.852 mV at 300 K. */
export function thermalVoltage(temperatureK: number = DEFAULT_TEMPERATURE_K): number {
  if (!(temperatureK > 0))
    throw new Error(`temperature must be a positive number of kelvin, got ${temperatureK}`);
  return (BOLTZMANN_J_PER_K * temperatureK) / ELEMENTARY_CHARGE_C;
}

/** Read a node or branch value out of a solution vector; {@link GROUND} is always exactly zero. */
export function solutionValue(x: Float64Array | null, i: Index): number {
  if (i < 0) return 0;
  if (x === null) return 0;
  const v = x[i];
  if (v === undefined)
    throw new Error(`index ${i} is outside a solution vector of length ${x.length}`);
  return v;
}

function positive(ref: string, name: string, v: number): number {
  if (!Number.isFinite(v) || v <= 0)
    throw new Error(`${ref}: ${name} must be a positive finite number, got ${v}`);
  return v;
}

/**
 * For parameters whose "this mechanism is off" value is genuinely infinite — VAF, VAR, IKF, IKR, CMRR.
 * Infinity is a legal VALUE there (it makes the term vanish exactly), not a missing one, so rejecting
 * it the way {@link positive} does would force every caller to pick an arbitrary large number and get
 * an arbitrary small error instead of none.
 */
function positiveOrInfinite(ref: string, name: string, v: number): number {
  if (Number.isNaN(v) || v <= 0)
    throw new Error(`${ref}: ${name} must be positive (Infinity means the term is off), got ${v}`);
  return v;
}

function nonNegative(ref: string, name: string, v: number): number {
  if (!Number.isFinite(v) || v < 0)
    throw new Error(`${ref}: ${name} must be a finite number >= 0, got ${v}`);
  return v;
}

function finite(ref: string, name: string, v: number): number {
  if (!Number.isFinite(v)) throw new Error(`${ref}: ${name} must be finite, got ${v}`);
  return v;
}

/**
 * Which formula this step actually runs.
 *
 * Gear-2 is a TWO-step formula and on the first step there is no second step to look back at. mna.ts's
 * own header names the answer — backward Euler "is what to fall back to on the first step (no history
 * exists for a two-step formula)" — and it is a STARTUP RULE rather than a fallback: BDF2 is undefined
 * there, not merely inconvenient, and one backward-Euler step contributes O(h²) to a second-order run.
 *
 * Note that the companion helpers' `vPrev2 = v` default does NOT do this. Passing the previous value
 * twice keeps the 3C/2h coefficient against a one-step difference, which is a 50%-too-stiff step whose
 * O(h) local error drags the WHOLE run down to first order. The convergence-order test in
 * devices.test.ts is what caught it, and is the reason that test asserts an order rather than a value.
 */
function stepMethod(ctx: StampContext): IntegrationMethod {
  return ctx.method === "gear2" && ctx.xPrev2 === null ? "backward-euler" : ctx.method;
}

function requireStep(ref: string, ctx: StampContext): number {
  if (!(ctx.h > 0))
    throw new Error(`${ref}: transient stamp needs a positive timestep, got h=${ctx.h}`);
  return ctx.h;
}

function requireHistory(ref: string, ctx: StampContext): Float64Array {
  if (ctx.xPrev === null)
    throw new Error(
      `${ref}: a transient step needs the previous solution — run a DC operating point first, ` +
        `or hand the transient loop an explicit set of initial conditions`,
    );
  return ctx.xPrev;
}

/** A device that owns a branch current another device may sense (CCVS, CCCS). */
export interface CurrentSensor {
  readonly ref: string;
  /** Index of the unknown holding this device's branch current, after {@link Device.bind}. */
  currentIndex(): Index;
}

/** A device with a Newton iterate to forget between analyses. */
export interface NonlinearDevice extends Device {
  /**
   * Discard the limiter's previous iterate. Call before starting an unrelated analysis: carrying an
   * iterate forward is a legitimate continuation and costs nothing when it is close, but it makes one
   * analysis's convergence depend on whatever ran before it, which is not a property a test can have.
   */
  resetState(): void;
}

// ── Linear two-terminal elements ────────────────────────────────────────────────────────────────────

/** An ideal resistor. The only device with no unknowns, no history and no opinion about the step. */
export class Resistor implements Device {
  readonly nodes: readonly Index[];
  private readonly g: number;

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    /** Resistance in ohms. Must be strictly positive: a negative resistor is a source. */
    readonly resistance: number,
  ) {
    positive(ref, "resistance", resistance);
    this.nodes = [a, b];
    this.g = 1 / resistance;
  }

  stamp(t: StampTarget): void {
    stampConductance(t, this.nodes[0]!, this.nodes[1]!, this.g);
  }
}

/**
 * A capacitor, carrying its own current in an extra unknown (see the header).
 *
 * At DC it is an OPEN CIRCUIT — exactly, not approximately — so its branch row simply asserts i = 0. A
 * node reachable only through capacitors therefore floats at DC and {@link DenseSystem.solve} reports
 * the matrix singular, which is the truthful answer: the operating point really is undetermined.
 */
export class Capacitor implements Device {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    /** Capacitance in farads. */
    readonly capacitance: number,
    /** Absolute voltage floor for {@link localError}, so a node at 0 V is not infinitely sensitive. */
    readonly voltageFloor = 1e-6,
  ) {
    positive(ref, "capacitance", capacitance);
    positive(ref, "voltageFloor", voltageFloor);
    this.nodes = [a, b];
  }

  bind(branches: readonly Index[]): void {
    const b = branches[0];
    if (b === undefined) throw new Error(`${this.ref}: expected one branch index`);
    this.branch = b;
  }

  /** Index of the unknown holding the capacitor current, positive flowing from node a to node b. */
  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const [a, b] = [this.nodes[0]!, this.nodes[1]!];
    const k = this.currentIndex();
    // KCL: the branch current leaves a and arrives at b.
    t.addA(a, k, 1);
    t.addA(b, k, -1);

    if (ctx.h === 0) {
      t.addA(k, k, 1); // open circuit at DC: i = 0
      return;
    }
    const h = requireStep(this.ref, ctx);
    const xp = requireHistory(this.ref, ctx);
    const vPrev = solutionValue(xp, a) - solutionValue(xp, b);
    const iPrev = solutionValue(xp, k);
    const vPrev2 =
      ctx.xPrev2 === null ? vPrev : solutionValue(ctx.xPrev2, a) - solutionValue(ctx.xPrev2, b);
    const { geq, ieq } = capacitorCompanion(
      this.capacitance,
      h,
      stepMethod(ctx),
      vPrev,
      iPrev,
      vPrev2,
    );
    // i_k = geq·(v_a − v_b) − ieq
    t.addA(k, k, 1);
    t.addA(k, a, -geq);
    t.addA(k, b, geq);
    t.addB(k, -ieq);
  }

  localError(ctx: StampContext): number | undefined {
    if (ctx.xPrev === null || ctx.xPrev2 === null) return undefined;
    const [a, b] = [this.nodes[0]!, this.nodes[1]!];
    const v1 = solutionValue(ctx.xPrev, a) - solutionValue(ctx.xPrev, b);
    const v0 = solutionValue(ctx.xPrev2, a) - solutionValue(ctx.xPrev2, b);
    return Math.abs(v1 - v0) / Math.max(Math.abs(v1), Math.abs(v0), this.voltageFloor);
  }
}

/**
 * An inductor, in the same branch-current form as the capacitor.
 *
 * At DC it is a SHORT — its row degenerates to v_a − v_b = 0, which is a zero-volt voltage source and
 * is why the branch unknown has to exist even in an analysis with no time in it.
 */
export class Inductor implements Device, CurrentSensor {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    /** Inductance in henries. */
    readonly inductance: number,
    /** Absolute current floor for {@link localError}. */
    readonly currentFloor = 1e-9,
  ) {
    positive(ref, "inductance", inductance);
    positive(ref, "currentFloor", currentFloor);
    this.nodes = [a, b];
  }

  bind(branches: readonly Index[]): void {
    const b = branches[0];
    if (b === undefined) throw new Error(`${this.ref}: expected one branch index`);
    this.branch = b;
  }

  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const [a, b] = [this.nodes[0]!, this.nodes[1]!];
    const k = this.currentIndex();
    t.addA(a, k, 1);
    t.addA(b, k, -1);

    if (ctx.h === 0) {
      // Short circuit: v_a − v_b = 0, with the current free to take whatever value KCL demands.
      t.addA(k, a, 1);
      t.addA(k, b, -1);
      return;
    }
    const h = requireStep(this.ref, ctx);
    const xp = requireHistory(this.ref, ctx);
    const iPrev = solutionValue(xp, k);
    const vPrev = solutionValue(xp, a) - solutionValue(xp, b);
    const iPrev2 = ctx.xPrev2 === null ? iPrev : solutionValue(ctx.xPrev2, k);
    const { geq, ieq } = inductorCompanion(
      this.inductance,
      h,
      stepMethod(ctx),
      iPrev,
      vPrev,
      iPrev2,
    );
    t.addA(k, k, 1);
    t.addA(k, a, -geq);
    t.addA(k, b, geq);
    t.addB(k, -ieq);
  }

  localError(ctx: StampContext): number | undefined {
    if (ctx.xPrev === null || ctx.xPrev2 === null) return undefined;
    const k = this.currentIndex();
    const i1 = solutionValue(ctx.xPrev, k);
    const i0 = solutionValue(ctx.xPrev2, k);
    return Math.abs(i1 - i0) / Math.max(Math.abs(i1), Math.abs(i0), this.currentFloor);
  }
}

/**
 * Two magnetically coupled inductors: v₁ = L₁ di₁/dt + M di₂/dt, v₂ = M di₁/dt + L₂ di₂/dt, with
 * M = k√(L₁L₂).
 *
 * This one does NOT use {@link inductorCompanion}, and the reason is structural rather than stylistic:
 * that helper produces a scalar Norton equivalent, and mutual coupling is a 2×2 inductance matrix. A
 * pair of scalar companions cannot express the off-diagonal term at all. The branch-current form here
 * discretizes the matrix equation directly with the same three formulas.
 *
 * |k| = 1 is REFUSED. The inductance matrix determinant is L₁L₂(1 − k²), so perfect coupling makes the
 * system singular — the currents are no longer independent unknowns. That is not a numerical
 * difficulty to be nudged past with k = 0.999999; it is a different element, and it is
 * {@link IdealTransformer}.
 */
export class CoupledInductors implements Device {
  readonly nodes: readonly Index[];
  readonly branches = 2;
  private k1: Index = GROUND;
  private k2: Index = GROUND;
  readonly mutual: number;

  constructor(
    readonly ref: string,
    a1: Index,
    b1: Index,
    a2: Index,
    b2: Index,
    readonly l1: number,
    readonly l2: number,
    /** Coupling coefficient, |k| < 1. Negative reverses the secondary's polarity. */
    readonly coupling: number,
  ) {
    positive(ref, "l1", l1);
    positive(ref, "l2", l2);
    finite(ref, "coupling", coupling);
    if (Math.abs(coupling) >= 1)
      throw new Error(
        `${ref}: coupling coefficient must satisfy |k| < 1, got ${coupling} — a perfectly coupled ` +
          `pair has a singular inductance matrix and is an IdealTransformer, not a coupled pair`,
      );
    this.nodes = [a1, b1, a2, b2];
    this.mutual = coupling * Math.sqrt(l1 * l2);
  }

  bind(branches: readonly Index[]): void {
    const [k1, k2] = [branches[0], branches[1]];
    if (k1 === undefined || k2 === undefined)
      throw new Error(`${this.ref}: expected two branch indices`);
    this.k1 = k1;
    this.k2 = k2;
  }

  /** Index of the unknown holding the primary (winding 1) current. */
  primaryCurrentIndex(): Index {
    if (this.k1 === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.k1;
  }
  /** Index of the unknown holding the secondary (winding 2) current. */
  secondaryCurrentIndex(): Index {
    if (this.k2 === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.k2;
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const [a1, b1, a2, b2] = [this.nodes[0]!, this.nodes[1]!, this.nodes[2]!, this.nodes[3]!];
    const k1 = this.primaryCurrentIndex();
    const k2 = this.secondaryCurrentIndex();
    t.addA(a1, k1, 1);
    t.addA(b1, k1, -1);
    t.addA(a2, k2, 1);
    t.addA(b2, k2, -1);

    const row = (k: Index, pa: Index, pb: Index): void => {
      t.addA(k, pa, 1);
      t.addA(k, pb, -1);
    };
    row(k1, a1, b1);
    row(k2, a2, b2);

    if (ctx.h === 0) return; // both windings are shorts at DC: v = 0

    const h = requireStep(this.ref, ctx);
    const xp = requireHistory(this.ref, ctx);
    const i1p = solutionValue(xp, k1);
    const i2p = solutionValue(xp, k2);
    const v1p = solutionValue(xp, a1) - solutionValue(xp, b1);
    const v2p = solutionValue(xp, a2) - solutionValue(xp, b2);
    const x2 = ctx.xPrev2;
    const i1p2 = x2 === null ? i1p : solutionValue(x2, k1);
    const i2p2 = x2 === null ? i2p : solutionValue(x2, k2);
    const m = this.mutual;

    // Each row reads v_w − Σ c_ww' · i_w' = rhs_w, with c and rhs set by the integration formula.
    let cSelf1: number;
    let cSelf2: number;
    let rhs1: number;
    let rhs2: number;
    let cM: number;
    switch (stepMethod(ctx)) {
      case "backward-euler": {
        cSelf1 = this.l1 / h;
        cSelf2 = this.l2 / h;
        cM = m / h;
        rhs1 = -(cSelf1 * i1p + cM * i2p);
        rhs2 = -(cM * i1p + cSelf2 * i2p);
        break;
      }
      case "trapezoidal": {
        cSelf1 = (2 * this.l1) / h;
        cSelf2 = (2 * this.l2) / h;
        cM = (2 * m) / h;
        rhs1 = -(cSelf1 * i1p + cM * i2p) - v1p;
        rhs2 = -(cM * i1p + cSelf2 * i2p) - v2p;
        break;
      }
      case "gear2": {
        cSelf1 = (3 * this.l1) / (2 * h);
        cSelf2 = (3 * this.l2) / (2 * h);
        cM = (3 * m) / (2 * h);
        const g1 = this.l1 / (2 * h);
        const g2 = this.l2 / (2 * h);
        const gm = m / (2 * h);
        rhs1 = -(g1 * (4 * i1p - i1p2) + gm * (4 * i2p - i2p2));
        rhs2 = -(gm * (4 * i1p - i1p2) + g2 * (4 * i2p - i2p2));
        break;
      }
    }
    t.addA(k1, k1, -cSelf1);
    t.addA(k1, k2, -cM);
    t.addB(k1, rhs1);
    t.addA(k2, k1, -cM);
    t.addA(k2, k2, -cSelf2);
    t.addB(k2, rhs2);
  }
}

/**
 * An ideal transformer with turns ratio n = N_primary/N_secondary: v_p = n·v_s and i_s = −n·i_p, at all
 * frequencies including DC.
 *
 * That DC behaviour is the honest limit of the word "ideal": a real transformer has finite magnetizing
 * inductance and passes nothing at DC. Use {@link CoupledInductors} when the magnetizing current, the
 * leakage inductance or the low-frequency rolloff is part of the question. This element is for
 * impedance scaling and isolation, where it is exact and cheap: the reflected impedance is n²Z, which
 * is a two-line consequence of the two equations above rather than an approximation of them.
 */
export class IdealTransformer implements Device, CurrentSensor {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;

  constructor(
    readonly ref: string,
    p1: Index,
    p2: Index,
    s1: Index,
    s2: Index,
    /** Turns ratio N_p/N_s. Nonzero; negative inverts the secondary. */
    readonly ratio: number,
  ) {
    finite(ref, "ratio", ratio);
    if (ratio === 0) throw new Error(`${ref}: turns ratio must be nonzero`);
    this.nodes = [p1, p2, s1, s2];
  }

  bind(branches: readonly Index[]): void {
    const b = branches[0];
    if (b === undefined) throw new Error(`${this.ref}: expected one branch index`);
    this.branch = b;
  }

  /** Index of the unknown holding the primary current, positive flowing into the p1 terminal. */
  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }

  stamp(t: StampTarget): void {
    const [p1, p2, s1, s2] = [this.nodes[0]!, this.nodes[1]!, this.nodes[2]!, this.nodes[3]!];
    const k = this.currentIndex();
    const n = this.ratio;
    // Primary current leaves p1; the secondary current is −n times it, which is exactly the statement
    // that the element stores and dissipates nothing: v_p·i_p + v_s·i_s = i_p(v_p − n·v_s) = 0.
    t.addA(p1, k, 1);
    t.addA(p2, k, -1);
    t.addA(s1, k, -n);
    t.addA(s2, k, n);
    t.addA(k, p1, 1);
    t.addA(k, p2, -1);
    t.addA(k, s1, -n);
    t.addA(k, s2, n);
  }
}

// ── Independent sources and their waveforms ─────────────────────────────────────────────────────────

/**
 * The standard SPICE transient source functions, with their published parameter semantics.
 *
 * Reproduced faithfully rather than approximated, because these are the shapes every existing netlist
 * and every engineer's intuition is written in: a PULSE whose edges are not linear ramps, or a SIN
 * whose PHASE is in radians, silently invalidates every deck imported from anywhere else.
 */
export type SourceWaveform =
  | { readonly kind: "dc"; readonly value: number }
  /**
   * PULSE(V1 V2 TD TR TF PW PER): V1 until TD, a LINEAR ramp to V2 over TR, V2 held for PW, a linear
   * ramp back over TF, then V1 for the rest of PER. PER = 0 means a single pulse.
   */
  | {
      readonly kind: "pulse";
      readonly v1: number;
      readonly v2: number;
      readonly td?: number;
      readonly tr?: number;
      readonly tf?: number;
      readonly pw: number;
      readonly per?: number;
    }
  /**
   * SIN(VO VA FREQ TD THETA PHASE): VO + VA·sin(2π·PHASE/360) before TD, then
   * VO + VA·e^(−(t−TD)·THETA)·sin(2π·FREQ·(t−TD) + 2π·PHASE/360). PHASE is in DEGREES and THETA is a
   * damping factor in 1/s, both as in ngspice.
   */
  | {
      readonly kind: "sin";
      readonly vo: number;
      readonly va: number;
      readonly freq: number;
      readonly td?: number;
      readonly theta?: number;
      readonly phaseDeg?: number;
    }
  /**
   * PWL(t1 v1 t2 v2 …): linear interpolation between the breakpoints, held flat at the first value
   * before t1 and at the last after tn. Times must be strictly increasing.
   */
  | { readonly kind: "pwl"; readonly points: readonly (readonly [number, number])[] }
  /**
   * EXP(V1 V2 TD1 TAU1 TD2 TAU2): V1 until TD1, then a rise toward V2 with time constant TAU1, and
   * from TD2 a simultaneous decay back toward V1 with TAU2. The two exponentials SUM, which is why the
   * peak of a short pulse never reaches V2.
   */
  | {
      readonly kind: "exp";
      readonly v1: number;
      readonly v2: number;
      readonly td1: number;
      readonly tau1: number;
      readonly td2: number;
      readonly tau2: number;
    };

/** Evaluate a {@link SourceWaveform} at a time in seconds. */
export function waveformValue(w: SourceWaveform, time: number): number {
  switch (w.kind) {
    case "dc":
      return w.value;
    case "pulse": {
      const td = w.td ?? 0;
      const tr = w.tr ?? 0;
      const tf = w.tf ?? 0;
      const per = w.per ?? 0;
      if (tr < 0 || tf < 0 || w.pw < 0 || per < 0)
        throw new Error(`PULSE: TR, TF, PW and PER must be >= 0`);
      // Checked before the early return, so a period that cannot contain its own pulse is rejected
      // at t = 0 rather than at whatever time first happens to reach the modulo.
      if (per > 0 && per < tr + w.pw + tf)
        throw new Error(
          `PULSE: PER=${per} is shorter than TR+PW+TF=${tr + w.pw + tf}; the period cannot ` +
            `contain the pulse it repeats`,
        );
      let t = time - td;
      if (t < 0) return w.v1;
      if (per > 0) t = t % per;
      if (t < tr) return w.v1 + ((w.v2 - w.v1) * t) / tr;
      t -= tr;
      if (t < w.pw) return w.v2;
      t -= w.pw;
      if (t < tf) return w.v2 + ((w.v1 - w.v2) * t) / tf;
      return w.v1;
    }
    case "sin": {
      const td = w.td ?? 0;
      const theta = w.theta ?? 0;
      const phase = (2 * Math.PI * (w.phaseDeg ?? 0)) / 360;
      if (time < td) return w.vo + w.va * Math.sin(phase);
      const t = time - td;
      return w.vo + w.va * Math.exp(-t * theta) * Math.sin(2 * Math.PI * w.freq * t + phase);
    }
    case "pwl": {
      const p = w.points;
      const first = p[0];
      if (first === undefined) throw new Error(`PWL: needs at least one breakpoint`);
      // Validate the WHOLE list, not just the span being interpolated: an out-of-order breakpoint is
      // a netlist error whether or not this particular timestep happens to land near it, and a
      // waveform that is well formed at t=0 and malformed at t=1ms is the worst way to find out.
      for (let i = 1; i < p.length; i++) {
        if (!(p[i]![0] > p[i - 1]![0]))
          throw new Error(
            `PWL: breakpoint times must strictly increase, got ${p[i - 1]![0]} then ${p[i]![0]}`,
          );
      }
      if (time <= first[0]) return first[1];
      for (let i = 1; i < p.length; i++) {
        const lo = p[i - 1]!;
        const hi = p[i]!;
        if (time <= hi[0]) return lo[1] + ((hi[1] - lo[1]) * (time - lo[0])) / (hi[0] - lo[0]);
      }
      return p[p.length - 1]![1];
    }
    case "exp": {
      if (!(w.tau1 > 0) || !(w.tau2 > 0)) throw new Error(`EXP: TAU1 and TAU2 must be positive`);
      if (time < w.td1) return w.v1;
      const rise = (w.v2 - w.v1) * (1 - Math.exp(-(time - w.td1) / w.tau1));
      if (time < w.td2) return w.v1 + rise;
      const fall = (w.v1 - w.v2) * (1 - Math.exp(-(time - w.td2) / w.tau2));
      return w.v1 + rise + fall;
    }
  }
}

/**
 * The value an independent source takes on a given step.
 *
 * DC ANALYSIS USES THE DC VALUE, transient uses the waveform — the same split SPICE makes, and it is
 * deliberate: `V1 1 0 DC 5 PULSE(0 5 …)` has an operating point at 5 V and a transient that starts at
 * 0 V, and the resulting step at t = 0 is a real thing the circuit sees, not a bug.
 */
function sourceValue(dc: number, wf: SourceWaveform | undefined, ctx: StampContext): number {
  if (ctx.h === 0 || wf === undefined) return dc;
  return waveformValue(wf, ctx.time);
}

/** An independent voltage source. Needs one unknown for its current, which every other device may sense. */
export class VoltageSource implements Device, CurrentSensor {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    /** DC value, used for the operating point and whenever there is no waveform. */
    readonly dc: number,
    readonly waveform?: SourceWaveform,
  ) {
    finite(ref, "dc", dc);
    this.nodes = [a, b];
  }

  bind(branches: readonly Index[]): void {
    const b = branches[0];
    if (b === undefined) throw new Error(`${this.ref}: expected one branch index`);
    this.branch = b;
  }

  /** Index of the unknown holding the source current, positive flowing into terminal a. */
  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const k = this.currentIndex();
    const [a, b] = [this.nodes[0]!, this.nodes[1]!];
    const v = sourceValue(this.dc, this.waveform, ctx);
    t.addA(a, k, 1);
    t.addA(b, k, -1);
    t.addA(k, a, 1);
    t.addA(k, b, -1);
    t.addB(k, v);
  }
}

/** An independent current source, pushing current out of terminal a and into terminal b. */
export class CurrentSource implements Device {
  readonly nodes: readonly Index[];

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    readonly dc: number,
    readonly waveform?: SourceWaveform,
  ) {
    finite(ref, "dc", dc);
    this.nodes = [a, b];
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    stampCurrentSource(t, this.nodes[0]!, this.nodes[1]!, sourceValue(this.dc, this.waveform, ctx));
  }
}

// ── The four controlled sources ─────────────────────────────────────────────────────────────────────
//
// SPICE names them E (VCVS), G (VCCS), H (CCVS) and F (CCCS), and the split that matters is not
// voltage-versus-current output but whether the CONTROL is a voltage or a current. A voltage-controlled
// element reads two node voltages that already exist. A current-controlled one needs a current, and a
// current is only an unknown when some device asked for it — which is why H and F take a CurrentSensor
// rather than a pair of nodes, and why SPICE makes you insert a zero-volt source to sense with.

/** VCVS (SPICE E): v(a,b) = gain · v(c,d). */
export class Vcvs implements Device, CurrentSensor {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    c: Index,
    d: Index,
    readonly gain: number,
  ) {
    finite(ref, "gain", gain);
    this.nodes = [a, b, c, d];
  }

  bind(branches: readonly Index[]): void {
    const b = branches[0];
    if (b === undefined) throw new Error(`${this.ref}: expected one branch index`);
    this.branch = b;
  }

  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }

  stamp(t: StampTarget): void {
    const [a, b, c, d] = [this.nodes[0]!, this.nodes[1]!, this.nodes[2]!, this.nodes[3]!];
    const k = this.currentIndex();
    t.addA(a, k, 1);
    t.addA(b, k, -1);
    t.addA(k, a, 1);
    t.addA(k, b, -1);
    t.addA(k, c, -this.gain);
    t.addA(k, d, this.gain);
  }
}

/** VCCS (SPICE G): i(a→b) = gm · v(c,d). The one controlled source that needs no extra unknown. */
export class Vccs implements Device {
  readonly nodes: readonly Index[];

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    c: Index,
    d: Index,
    /** Transconductance in siemens. */
    readonly gm: number,
  ) {
    finite(ref, "gm", gm);
    this.nodes = [a, b, c, d];
  }

  stamp(t: StampTarget): void {
    stampVccs(t, this.nodes[0]!, this.nodes[1]!, this.nodes[2]!, this.nodes[3]!, this.gm);
  }
}

/** CCVS (SPICE H): v(a,b) = transresistance · i(control). */
export class Ccvs implements Device, CurrentSensor {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    readonly control: CurrentSensor,
    /** Transresistance in ohms. */
    readonly transresistance: number,
  ) {
    finite(ref, "transresistance", transresistance);
    this.nodes = [a, b];
  }

  bind(branches: readonly Index[]): void {
    const b = branches[0];
    if (b === undefined) throw new Error(`${this.ref}: expected one branch index`);
    this.branch = b;
  }

  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }

  stamp(t: StampTarget): void {
    const [a, b] = [this.nodes[0]!, this.nodes[1]!];
    const k = this.currentIndex();
    const kc = this.control.currentIndex();
    t.addA(a, k, 1);
    t.addA(b, k, -1);
    t.addA(k, a, 1);
    t.addA(k, b, -1);
    t.addA(k, kc, -this.transresistance);
  }
}

/** CCCS (SPICE F): i(a→b) = gain · i(control). */
export class Cccs implements Device {
  readonly nodes: readonly Index[];

  constructor(
    readonly ref: string,
    a: Index,
    b: Index,
    readonly control: CurrentSensor,
    readonly gain: number,
  ) {
    finite(ref, "gain", gain);
    this.nodes = [a, b];
  }

  stamp(t: StampTarget): void {
    const kc = this.control.currentIndex();
    t.addA(this.nodes[0]!, kc, this.gain);
    t.addA(this.nodes[1]!, kc, -this.gain);
  }
}

// ── Newton limiting ─────────────────────────────────────────────────────────────────────────────────

/**
 * The critical voltage of a pn junction: where the exponential's curvature is steep enough that a
 * Newton step computed there overshoots catastrophically. `vcrit = vte·ln(vte/(√2·Is))`.
 *
 * For Is = 1e-14 A, n = 1 at 300 K this is 0.7298 V — recognisably "a diode drop", which is not a
 * coincidence: it is the voltage at which the junction's incremental resistance falls to the same
 * order as the noise in the rest of the circuit.
 */
export function junctionCriticalVoltage(saturationCurrent: number, vte: number): number {
  return vte * Math.log(vte / (Math.SQRT2 * saturationCurrent));
}

/**
 * Berkeley's `pnjlim`, verbatim in behaviour: limit a proposed junction voltage given the previous
 * iterate.
 *
 * Past `vcrit`, an increase of Δ becomes vte·ln(1 + Δ/vte) — logarithmic, so a step that would land on
 * exp(387) lands one decade of current further along instead. Coming from a non-positive previous
 * iterate the new value is set to vte·ln(v/vte) directly, which is the same idea started from scratch.
 * Below vcrit, or for steps smaller than 2·vte, nothing happens: the limiter has no effect anywhere
 * Newton was already going to behave, which is what makes it safe to leave on.
 */
export function limitJunction(vnew: number, vold: number, vte: number, vcrit: number): number {
  if (vnew > vcrit && Math.abs(vnew - vold) > 2 * vte) {
    if (vold > 0) {
      const arg = 1 + (vnew - vold) / vte;
      noteLimited();
      return arg > 0 ? vold + vte * Math.log(arg) : vcrit;
    }
    noteLimited();
    return vte * Math.log(vnew / vte);
  }
  return vnew;
}

/** A plain symmetric step clamp. Used where the nonlinearity is polynomial rather than exponential. */
function limitStep(vnew: number, vold: number, maxStep: number): number {
  const d = vnew - vold;
  if (d > maxStep) {
    noteLimited();
    return vold + maxStep;
  }
  if (d < -maxStep) {
    noteLimited();
    return vold - maxStep;
  }
  return vnew;
}

/**
 * WHAT A TRANSISTOR'S CHARGE MODEL IS MISSING, when it is missing something.
 *
 * "Both halves or neither" is the rule this engine's small-signal path is built on: the conductances
 * of a hybrid-pi are free (the DC Newton Jacobian already computes them) and conductances WITHOUT
 * capacitance report a Bode plot that is flat forever — a claim that the user's amplifier has infinite
 * bandwidth. That is strictly worse than refusing, because a refusal says the model does not cover
 * this and a flat plot answers the question wrongly.
 *
 * The rule was first written as "any charge parameter is nonzero", and that is a claim about the
 * PARAMETER LIST rather than about the capacitance. Both halves of the counterexample were measured:
 * a BJT card carrying only `TR` and a MOSFET card carrying only `CBD`/`CBS` were admitted with an
 * empty `unsupported`, and both reported a response identical to nine significant figures from 1 Hz
 * to 1 THz. So the predicate is per-JUNCTION and it is about the forward-active region an amplifier
 * is biased in — which is the region the parameters have to be alive in for the answer to mean
 * anything.
 */
export interface ChargeModelGap {
  /** The parameters that would close the gap, spelled as the SPICE card spells them. */
  readonly missing: string;
  /** What is identically zero because of it, and what that costs the answer. */
  readonly effect: string;
}

/**
 * Which region a MOSFET channel is operating in at a bias. Reported by {@link Mosfet.evaluate} and
 * carried through {@link Mosfet.linearize}, because it is the PRECONDITION of the saturation-only
 * channel-noise coefficient and a precondition stated in prose is a precondition nobody checks.
 */
export type MosfetRegion = "cutoff" | "triode" | "saturation";

// ── Diode ───────────────────────────────────────────────────────────────────────────────────────────

/** Parameters of the SPICE Level-1 junction diode. Names follow the SPICE `.model D` card. */
/**
 * ONE DEPLETION JUNCTION, and there is exactly one of these formulas in this file.
 *
 * `q(v)` is SPICE's abrupt/graded depletion charge `CJ0*VJ/(1-M) * (1 - (1 - v/VJ)^(1-M))`, and above
 * `FC*VJ` it is continued by the TANGENT LINE — matched in value AND slope at the switchover, which is
 * what keeps Newton from seeing a kink at a bias every forward-conducting junction sits past.
 *
 * It is a class rather than a function because `f1`, `f2` and `f3` depend only on the parameters, and
 * because a diode, both of a BJT's junctions and both of a MOSFET's bulk junctions are the SAME
 * formula. Writing it five times is how the tangent-line continuation ends up present in one of them
 * and absent in the others — which agrees everywhere anyone checks (reverse bias) and diverges exactly
 * where the capacitance matters (forward bias, where a transistor is biased).
 */
class DepletionJunction {
  private readonly f1: number;
  private readonly f2: number;
  private readonly f3: number;

  constructor(
    readonly cj0: number,
    readonly vj: number,
    readonly m: number,
    readonly fc: number,
  ) {
    this.f2 = Math.pow(1 - fc, 1 + m);
    this.f3 = 1 - fc * (1 + m);
    this.f1 = (vj / (1 - m)) * (1 - Math.pow(1 - fc, 1 - m));
  }

  /** Stored charge (C) and its slope, the capacitance (F), at a junction voltage. */
  at(v: number): { q: number; c: number } {
    if (this.cj0 === 0) return { q: 0, c: 0 };
    if (v < this.fc * this.vj) {
      const u = 1 - v / this.vj;
      return {
        q: ((this.cj0 * this.vj) / (1 - this.m)) * (1 - Math.pow(u, 1 - this.m)),
        c: this.cj0 * Math.pow(u, -this.m),
      };
    }
    const dv = v - this.fc * this.vj;
    return {
      q:
        this.cj0 *
        (this.f1 +
          (1 / this.f2) *
            (this.f3 * dv +
              (this.m / (2 * this.vj)) * (v * v - this.fc * this.fc * this.vj * this.vj))),
      c: (this.cj0 / this.f2) * (this.f3 + (this.m * v) / this.vj),
    };
  }
}

/**
 * Stamp ONE CHARGE BRANCH: an extra unknown holding the displacement current of a charge `q(v)`,
 * linearized about `v0` with slope `c`.
 *
 * Every reactive element in this file carries its own current for the reason the module header gives —
 * the companion formulas need history and {@link Device} has no accept-the-step callback — and this is
 * that pattern written once. A diode has one of these, a BJT up to three and a MOSFET up to five, and
 * a second copy of the Gear-2 coefficient is exactly the defect the module header records as having
 * dropped a whole order of accuracy while reporting second.
 *
 * `charge` is called at the linearization point and at one or two history points, so it must be a pure
 * function of the CIRCUIT-frame voltage across (a, b) — a PNP passes one that folds its own sign in.
 * At DC (`ctx.h === 0`) the branch row asserts i = 0, which is the exact statement that a capacitance
 * carries no current at zero frequency.
 */
function stampChargeBranch(
  t: StampTarget,
  ctx: StampContext,
  ref: string,
  k: Index,
  a: Index,
  b: Index,
  v0: number,
  c: number,
  charge: (v: number) => number,
): void {
  t.addA(a, k, 1);
  t.addA(b, k, -1);
  if (ctx.h === 0) {
    t.addA(k, k, 1);
    return;
  }
  const h = requireStep(ref, ctx);
  const xp = requireHistory(ref, ctx);
  const vPrev = solutionValue(xp, a) - solutionValue(xp, b);
  const q = charge(v0);
  const qPrev = charge(vPrev);
  let gc: number;
  let i0: number;
  switch (stepMethod(ctx)) {
    case "backward-euler": {
      gc = c / h;
      i0 = (q - qPrev) / h;
      break;
    }
    case "trapezoidal": {
      gc = (2 * c) / h;
      i0 = (2 * (q - qPrev)) / h - solutionValue(xp, k);
      break;
    }
    case "gear2": {
      const x2 = ctx.xPrev2;
      const vPrev2 = x2 === null ? vPrev : solutionValue(x2, a) - solutionValue(x2, b);
      const qPrev2 = charge(vPrev2);
      gc = (1.5 * c) / h;
      i0 = (1.5 * q - 2 * qPrev + 0.5 * qPrev2) / h;
      break;
    }
  }
  t.addA(k, k, 1);
  t.addA(k, a, -gc);
  t.addA(k, b, gc);
  t.addB(k, i0 - gc * v0);
}

export interface DiodeParams {
  /** IS — saturation current, A. */
  is?: number;
  /** N — emission coefficient. 1 is an ideal junction; real silicon signal diodes run 1.0–2.0. */
  n?: number;
  /** RS — ohmic series resistance, Ω. Nonzero adds one internal node. */
  rs?: number;
  /** CJ0 — zero-bias depletion capacitance, F. */
  cj0?: number;
  /** VJ — junction potential, V. */
  vj?: number;
  /** M — grading coefficient. 0.5 is an abrupt junction, 1/3 a linearly graded one. */
  m?: number;
  /** FC — forward-bias coefficient at which the depletion capacitance is linearly extended. */
  fc?: number;
  /** TT — transit time, s. Gives the diffusion capacitance TT·gd, hence the stored minority charge. */
  tt?: number;
  /** BV — reverse breakdown voltage, positive volts. Infinity means no breakdown is modelled. */
  bv?: number;
  /** IBV — current magnitude at BV, A. */
  ibv?: number;
  /** Junction temperature, K. */
  temperatureK?: number;
  /** GMIN — parallel conductance, S. A model parameter, not a rescue; see the module header. */
  gmin?: number;
}

/**
 * A pn junction diode.
 *
 * Three current regions, exactly as SPICE has them, and the seam between them is worth stating because
 * it is visible in an I-V sweep: forward and moderate reverse follow Shockley; below −5·n·Vt the
 * exponential is dropped and the current is the constant −IS; below −BV it is the breakdown
 * exponential, which passes through −IBV at exactly −BV. IS and IBV are independent parameters, so
 * there is a STEP of (IBV − IS) at −BV. Every SPICE has it, nobody notices it because IBV ≫ IS makes it
 * invisible on a log plot, and it is a discontinuity a Newton solver can in principle sit on.
 */
export class Diode implements NonlinearDevice, CurrentSensor {
  readonly nodes: readonly Index[];
  readonly branches: number;
  readonly nonlinear = true;

  readonly is: number;
  readonly n: number;
  readonly rs: number;
  readonly cj0: number;
  readonly vj: number;
  readonly m: number;
  readonly fc: number;
  readonly tt: number;
  readonly bv: number;
  readonly ibv: number;
  readonly gmin: number;
  readonly vt: number;
  readonly vte: number;
  readonly vcrit: number;
  private readonly storesCharge: boolean;

  private internal: Index = GROUND;
  private chargeBranch: Index = GROUND;
  private vLast = Number.NaN;

  /** The depletion junction, shared with the BJT and the MOSFET's bulk junctions. */
  private readonly depletion: DepletionJunction;

  constructor(
    readonly ref: string,
    /** Anode. */
    anode: Index,
    /** Cathode. */
    cathode: Index,
    params: DiodeParams = {},
  ) {
    this.nodes = [anode, cathode];
    this.is = positive(ref, "is", params.is ?? 1e-14);
    this.n = positive(ref, "n", params.n ?? 1);
    this.rs = nonNegative(ref, "rs", params.rs ?? 0);
    this.cj0 = nonNegative(ref, "cj0", params.cj0 ?? 0);
    this.vj = positive(ref, "vj", params.vj ?? 1);
    this.m = positive(ref, "m", params.m ?? 0.5);
    this.fc = params.fc ?? 0.5;
    if (!(this.fc > 0 && this.fc < 1))
      throw new Error(`${ref}: fc must lie strictly between 0 and 1, got ${this.fc}`);
    this.tt = nonNegative(ref, "tt", params.tt ?? 0);
    const bv = params.bv ?? Infinity;
    if (!(bv > 0)) throw new Error(`${ref}: bv must be a positive voltage magnitude, got ${bv}`);
    this.bv = bv;
    this.ibv = positive(ref, "ibv", params.ibv ?? 1e-3);
    this.gmin = nonNegative(ref, "gmin", params.gmin ?? 1e-12);
    this.vt = thermalVoltage(params.temperatureK ?? DEFAULT_TEMPERATURE_K);
    this.vte = this.n * this.vt;
    this.vcrit = junctionCriticalVoltage(this.is, this.vte);
    this.storesCharge = this.cj0 > 0 || this.tt > 0;
    this.depletion = new DepletionJunction(this.cj0, this.vj, this.m, this.fc);

    this.branches = (this.rs > 0 ? 1 : 0) + (this.storesCharge ? 1 : 0);
  }

  bind(branches: readonly Index[]): void {
    let i = 0;
    if (this.rs > 0) {
      const v = branches[i++];
      if (v === undefined) throw new Error(`${this.ref}: expected an internal-node index`);
      this.internal = v;
    }
    if (this.storesCharge) {
      const v = branches[i++];
      if (v === undefined) throw new Error(`${this.ref}: expected a charge-current index`);
      this.chargeBranch = v;
    }
  }

  resetState(): void {
    this.vLast = Number.NaN;
  }

  /**
   * Index of the unknown holding the diode's DISPLACEMENT current — the charge branch only. Present
   * solely because the junction charge needs a current unknown; a diode with no CJ0 and no TT has no
   * current unknown at all, and the conduction current is not an unknown in either case (it is a
   * function of the node voltages, which is what "not voltage-defined" means).
   */
  currentIndex(): Index {
    if (this.chargeBranch === GROUND)
      throw new Error(
        `${this.ref}: this diode stores no charge, so it has no branch current to sense — ` +
          `sense a series voltage source instead`,
      );
    return this.chargeBranch;
  }

  /** The junction's anode node, which is the internal node when RS > 0. */
  private junctionAnode(): Index {
    return this.rs > 0 ? this.internal : this.nodes[0]!;
  }

  /**
   * The voltage across the JUNCTION at a solved operating point — not across the terminals.
   *
   * With RS > 0 those differ by the ohmic drop, and the difference is not small where it matters: a
   * 1N4148 at a milliamp drops ~26 mV across its bulk resistance, which at 26 mV per e-fold is a
   * factor of 2.7 in current. Anything linearizing this diode from the terminal voltage therefore
   * biases it about an operating point it is not at, and gets a slope that is smoothly, plausibly
   * wrong. `x` must come from a solve of the circuit this device is bound into.
   */
  junctionVoltage(x: Float64Array): number {
    const at = (i: Index) => (i === GROUND ? 0 : (x[i] ?? 0));
    return at(this.junctionAnode()) - at(this.nodes[1]!);
  }

  /** Conduction current and its slope at a junction voltage. Excludes GMIN. */
  currentAt(vd: number): { i: number; g: number } {
    if (vd >= -5 * this.vte) {
      const e = Math.exp(vd / this.vte);
      return { i: this.is * (e - 1), g: (this.is / this.vte) * e };
    }
    if (Number.isFinite(this.bv) && vd <= -this.bv) {
      const e = Math.exp(-(this.bv + vd) / this.vte);
      return { i: -this.ibv * e, g: (this.ibv / this.vte) * e };
    }
    return { i: -this.is, g: 0 };
  }

  /** Stored charge and its slope (the total capacitance) at a junction voltage. */
  chargeAt(vd: number): { q: number; c: number } {
    const dep = this.depletion.at(vd);
    let q = dep.q;
    let c = dep.c;
    if (this.tt > 0) {
      const { i, g } = this.currentAt(vd);
      q += this.tt * i;
      c += this.tt * g;
    }
    return { q, c };
  }

  /** The junction voltage this stamp will linearize about, after limiting. */
  private operatingVoltage(ctx: StampContext): number {
    const ja = this.junctionAnode();
    const ca = this.nodes[1]!;
    if (ctx.x === null) {
      // No guess at all: start at vcrit, which is SPICE's INIT_JCT. Starting at 0 would be legal
      // too — the limiter handles it — but it costs iterations for no reason.
      this.vLast = this.vcrit;
      return this.vcrit;
    }
    const raw = solutionValue(ctx.x, ja) - solutionValue(ctx.x, ca);
    const old = Number.isNaN(this.vLast) ? raw : this.vLast;
    let vd = limitJunction(raw, old, this.vte, this.vcrit);
    if (Number.isFinite(this.bv)) {
      // Mirror the same limiter into the breakdown exponential, which is just as steep.
      const u = -(vd + this.bv);
      if (u > 0) {
        const uOld = -(old + this.bv);
        const uCrit = junctionCriticalVoltage(this.ibv, this.vte);
        vd = -this.bv - limitJunction(u, uOld, this.vte, uCrit);
      }
    }
    this.vLast = vd;
    return vd;
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const an = this.nodes[0]!;
    const ca = this.nodes[1]!;
    const ja = this.junctionAnode();
    if (this.rs > 0) stampConductance(t, an, ja, 1 / this.rs);

    const vd = this.operatingVoltage(ctx);
    const { i, g } = this.currentAt(vd);
    const geq = g + this.gmin;
    const ieq = i + this.gmin * vd - geq * vd;
    stampConductance(t, ja, ca, geq);
    stampCurrentSource(t, ja, ca, ieq);

    if (!this.storesCharge) return;
    // i_k = i0 + gc·(v − vd), linearized about the same junction voltage as the conduction current.
    stampChargeBranch(
      t,
      ctx,
      this.ref,
      this.chargeBranch,
      ja,
      ca,
      vd,
      this.chargeAt(vd).c,
      (v) => this.chargeAt(v).q,
    );
  }
}

// ── Bipolar junction transistor ─────────────────────────────────────────────────────────────────────

/** Parameters of the Gummel-Poon BJT. Names follow the SPICE `.model NPN/PNP` card. */
export interface BjtParams {
  /** IS — transport saturation current, A. */
  is?: number;
  /** BF — ideal maximum forward beta. */
  bf?: number;
  /** BR — ideal maximum reverse beta. Typically 1–10; this is what makes saturation lossy. */
  br?: number;
  /** NF, NR — forward/reverse emission coefficients. */
  nf?: number;
  nr?: number;
  /** VAF, VAR — forward/reverse Early voltages. Infinity means no base-width modulation. */
  vaf?: number;
  var?: number;
  /** IKF, IKR — high-injection knee currents. Infinity means no beta rolloff at high current. */
  ikf?: number;
  ikr?: number;
  /** ISE/NE, ISC/NC — base-emitter and base-collector leakage (recombination) current. */
  ise?: number;
  ne?: number;
  isc?: number;
  nc?: number;
  /** RB, RC, RE — ohmic terminal resistances, Ω. Each nonzero one adds an internal node. */
  rb?: number;
  rc?: number;
  re?: number;
  /**
   * CJE/VJE/MJE — base-emitter depletion capacitance, its junction potential and grading coefficient.
   * CJE = 0 (the default) means the junction stores no depletion charge.
   */
  cje?: number;
  vje?: number;
  mje?: number;
  /** CJC/VJC/MJC — base-collector depletion capacitance. */
  cjc?: number;
  vjc?: number;
  mjc?: number;
  /**
   * XCJC — the fraction of CJC that sits on the INTERNAL base node, behind RB. The remainder sits
   * between the EXTERNAL base and the internal collector, which is a different node pair and a
   * different Miller path. SPICE's default is 1 (all internal). With RB = 0 the two nodes are the same
   * node and XCJC has nothing to split, so it is ignored rather than silently allocating an unknown.
   */
  xcjc?: number;
  /** FC — the forward-bias fraction of VJ at which both depletion formulas switch to their tangent. */
  fc?: number;
  /**
   * TF, TR — forward and reverse transit times, s. TF is what gives the part an fT: the diffusion
   * capacitance is TF·dIf/dVbe, so Cπ ≈ TF·gm and fT ≤ 1/(2π·TF) whatever the depletion terms do.
   */
  tf?: number;
  tr?: number;
  temperatureK?: number;
  gmin?: number;
}

/**
 * A bipolar transistor, Gummel-Poon DC.
 *
 * The one structural idea worth reading: there is ONE transport current I_ct through the base and the
 * base current is what recombines out of it. That is why β is BF and not a fitted ratio — β falls out
 * of I_ct/(I_ct/BF), so the forward-active current gain is exactly the parameter, and any deviation the
 * model shows (Early, high injection, leakage) is a named mechanism rather than a fudge. With VAF, VAR,
 * IKF, IKR at their Infinity defaults and ISE = ISC = 0, this reduces EXACTLY to Ebers-Moll.
 *
 * CHARGE STORAGE IS OPTIONAL AND IT IS THE WHOLE OF THE FREQUENCY ANSWER. With CJE, CJC, TF and TR at
 * their zero defaults this device switches instantly and has infinite fT — which is the honest state
 * for a card that carries no charge parameters, and the reason `netlist-ac.ts` REFUSES to put such a
 * transistor into an AC network rather than reporting a Bode plot that is flat forever.
 */
export class BipolarTransistor implements NonlinearDevice {
  readonly nodes: readonly Index[];
  readonly branches: number;
  readonly nonlinear = true;

  readonly is: number;
  readonly bf: number;
  readonly br: number;
  readonly nf: number;
  readonly nr: number;
  readonly vaf: number;
  readonly var: number;
  readonly ikf: number;
  readonly ikr: number;
  readonly ise: number;
  readonly ne: number;
  readonly isc: number;
  readonly nc: number;
  readonly rb: number;
  readonly rc: number;
  readonly re: number;
  readonly cje: number;
  readonly vje: number;
  readonly mje: number;
  readonly cjc: number;
  readonly vjc: number;
  readonly mjc: number;
  readonly xcjc: number;
  readonly fc: number;
  readonly tf: number;
  readonly tr: number;
  readonly gmin: number;
  readonly vt: number;
  /**
   * True when ANY charge parameter is set, which is what decides whether a charge BRANCH is allocated.
   *
   * IT IS NOT THE TEST A FREQUENCY-DOMAIN CONSUMER WANTS — use {@link chargeModelGap} for that. A card
   * carrying TR and nothing else sets this true and stores no charge whatsoever in forward active,
   * because the reverse diffusion charge TR·Ir is zero while the base-collector junction is reverse
   * biased. Counting parameters is not the same claim as having capacitance, and the difference is a
   * Bode plot that is flat forever.
   */
  readonly storesCharge: boolean;
  /**
   * WHAT THE CHARGE MODEL IS MISSING for a small-signal answer in the forward-active region, or null
   * when it is complete. THIS is the predicate an AC bridge must refuse on.
   *
   * A hybrid-pi has two capacitances and each comes from its own junction, so the model is complete
   * only when BOTH junctions carry charge AT THE BIAS AN AMPLIFIER IS USED AT:
   *
   *   • Cπ needs CJE (depletion) or TF (forward diffusion). Either alone is a real capacitance in
   *     forward active, so either satisfies this half.
   *   • Cµ needs CJC. **TR does not satisfy it.** TR is the REVERSE transit time and its charge is
   *     TR·Ir, which is identically zero while the collector junction is reverse biased — measured:
   *     a 2N3904 card stripped to `TR=239.5n` alone was admitted to the AC network and reported
   *     |Av| = 114.194537 at 1 Hz, at 1 MHz and at 1 THz, to nine significant figures.
   *
   * Half a charge model is the failure this engine exists to refuse, not a smaller version of the
   * right answer: Cµ is Miller-multiplied by the stage gain, so a card with TF and no CJC reports a
   * −3 dB corner 25× optimistic — plausible, unmarked and wrong.
   */
  readonly chargeModelGap: ChargeModelGap | null;
  private readonly sign: number;
  private readonly jeDepletion: DepletionJunction;
  private readonly jcInternal: DepletionJunction;
  private readonly jcExternal: DepletionJunction;
  /** True when XCJC < 1 AND RB > 0, i.e. the split names two distinct nodes. */
  private readonly splitCjc: boolean;
  private readonly storesBe: boolean;
  private readonly storesBc: boolean;

  private bi: Index = GROUND;
  private ci: Index = GROUND;
  private ei: Index = GROUND;
  private kbe: Index = GROUND;
  private kbc: Index = GROUND;
  private kbx: Index = GROUND;
  private vbeLast = Number.NaN;
  private vbcLast = Number.NaN;

  constructor(
    readonly ref: string,
    readonly type: "npn" | "pnp",
    collector: Index,
    base: Index,
    emitter: Index,
    params: BjtParams = {},
  ) {
    this.nodes = [collector, base, emitter];
    this.sign = type === "npn" ? 1 : -1;
    this.is = positive(ref, "is", params.is ?? 1e-16);
    this.bf = positive(ref, "bf", params.bf ?? 100);
    this.br = positive(ref, "br", params.br ?? 1);
    this.nf = positive(ref, "nf", params.nf ?? 1);
    this.nr = positive(ref, "nr", params.nr ?? 1);
    this.vaf = positiveOrInfinite(ref, "vaf", params.vaf ?? Infinity);
    this.var = positiveOrInfinite(ref, "var", params.var ?? Infinity);
    this.ikf = positiveOrInfinite(ref, "ikf", params.ikf ?? Infinity);
    this.ikr = positiveOrInfinite(ref, "ikr", params.ikr ?? Infinity);
    this.ise = nonNegative(ref, "ise", params.ise ?? 0);
    this.ne = positive(ref, "ne", params.ne ?? 1.5);
    this.isc = nonNegative(ref, "isc", params.isc ?? 0);
    this.nc = positive(ref, "nc", params.nc ?? 2);
    this.rb = nonNegative(ref, "rb", params.rb ?? 0);
    this.rc = nonNegative(ref, "rc", params.rc ?? 0);
    this.re = nonNegative(ref, "re", params.re ?? 0);
    this.gmin = nonNegative(ref, "gmin", params.gmin ?? 1e-12);
    this.vt = thermalVoltage(params.temperatureK ?? DEFAULT_TEMPERATURE_K);

    this.cje = nonNegative(ref, "cje", params.cje ?? 0);
    this.vje = positive(ref, "vje", params.vje ?? 0.75);
    this.mje = positive(ref, "mje", params.mje ?? 0.33);
    this.cjc = nonNegative(ref, "cjc", params.cjc ?? 0);
    this.vjc = positive(ref, "vjc", params.vjc ?? 0.75);
    this.mjc = positive(ref, "mjc", params.mjc ?? 0.33);
    this.xcjc = params.xcjc ?? 1;
    if (!(this.xcjc >= 0 && this.xcjc <= 1))
      throw new Error(
        `${ref}: xcjc is the fraction of CJC behind RB and must lie in [0, 1], got ${this.xcjc}`,
      );
    this.fc = params.fc ?? 0.5;
    if (!(this.fc > 0 && this.fc < 1))
      throw new Error(`${ref}: fc must lie strictly between 0 and 1, got ${this.fc}`);
    this.tf = nonNegative(ref, "tf", params.tf ?? 0);
    this.tr = nonNegative(ref, "tr", params.tr ?? 0);

    // With RB = 0 the internal and external base are ONE node, so a split would allocate an unknown
    // for a capacitance in parallel with the one beside it. Fold it instead of pretending.
    this.splitCjc = this.xcjc < 1 && this.cjc > 0 && this.rb > 0;
    const internalFraction = this.splitCjc ? this.xcjc : 1;
    this.jeDepletion = new DepletionJunction(this.cje, this.vje, this.mje, this.fc);
    this.jcInternal = new DepletionJunction(
      this.cjc * internalFraction,
      this.vjc,
      this.mjc,
      this.fc,
    );
    this.jcExternal = new DepletionJunction(
      this.cjc * (1 - internalFraction),
      this.vjc,
      this.mjc,
      this.fc,
    );
    this.storesBe = this.cje > 0 || this.tf > 0;
    this.storesBc = this.cjc * internalFraction > 0 || this.tr > 0;
    this.storesCharge = this.storesBe || this.storesBc || this.splitCjc;
    // The FORWARD-ACTIVE completeness test, which is a different question from "is a branch needed".
    // See {@link chargeModelGap}.
    const hasCpi = this.cje > 0 || this.tf > 0;
    const hasCmu = this.cjc > 0;
    this.chargeModelGap =
      hasCpi && hasCmu
        ? null
        : !hasCpi && !hasCmu
          ? {
              missing: "CJE, CJC, TF and TR",
              effect:
                "neither junction stores charge: Cπ and Cµ are both identically zero and the " +
                "transistor has an infinite fT and switches in zero time. A card carrying TR alone " +
                "does NOT change that — TR is the REVERSE transit time and its charge TR·Ir is zero " +
                "while the collector junction is reverse biased",
            }
          : !hasCpi
            ? {
                missing: "CJE and TF",
                effect:
                  "the base-emitter junction stores no charge and Cπ is identically zero — the " +
                  "transistor has no input pole and no fT at all",
              }
            : {
                missing: "CJC",
                effect:
                  "the base-collector junction stores no charge in forward active and Cµ is zero. " +
                  "TR does not substitute: it is the REVERSE transit time and its charge TR·Ir is " +
                  "zero while the collector junction is reverse biased. Cµ is the term a " +
                  "common-emitter stage Miller-multiplies by its own gain, which is what sets the " +
                  "corner — a card with TF and no CJC reports one 25× optimistic",
              };

    this.branches =
      (this.rb > 0 ? 1 : 0) +
      (this.rc > 0 ? 1 : 0) +
      (this.re > 0 ? 1 : 0) +
      (this.storesBe ? 1 : 0) +
      (this.storesBc ? 1 : 0) +
      (this.splitCjc ? 1 : 0);
  }

  bind(branches: readonly Index[]): void {
    let i = 0;
    const take = (name: string): Index => {
      const v = branches[i++];
      if (v === undefined) throw new Error(`${this.ref}: expected an internal node for ${name}`);
      return v;
    };
    if (this.rb > 0) this.bi = take("rb");
    if (this.rc > 0) this.ci = take("rc");
    if (this.re > 0) this.ei = take("re");
    if (this.storesBe) this.kbe = take("the base-emitter charge current");
    if (this.storesBc) this.kbc = take("the base-collector charge current");
    if (this.splitCjc) this.kbx = take("the external base-collector charge current");
  }

  /** The internal collector node, which is the terminal when RC = 0. */
  private collectorNode(): Index {
    return this.rc > 0 ? this.ci : this.nodes[0]!;
  }
  /** The internal base node, which is the terminal when RB = 0. */
  private baseNode(): Index {
    return this.rb > 0 ? this.bi : this.nodes[1]!;
  }
  /** The internal emitter node, which is the terminal when RE = 0. */
  private emitterNode(): Index {
    return this.re > 0 ? this.ei : this.nodes[2]!;
  }

  /**
   * The three junction voltages at a SOLVED operating point, in the device's own (NPN) frame.
   *
   * Across the JUNCTIONS, not across the terminals — the same rule the diode states and for the same
   * arithmetic. A BJT at 10 mA with RE = 1 Ω drops 10 mV in the emitter and RB = 10 Ω drops another
   * 0.5 mV in the base at 50 µA of base current; 10.5 mV is 40% of an e-fold, so a linearization taken
   * from the terminal voltages returns a transconductance that is smoothly and plausibly wrong.
   *
   * `x` must come from a solve of the circuit THIS device is bound into: the internal-node indices are
   * this build's, and reading them out of another build's vector is not stale, it is meaningless.
   */
  junctionVoltages(x: Float64Array): { vbe: number; vbc: number; vbx: number } {
    const s = this.sign;
    const at = (i: Index) => solutionValue(x, i);
    const b = this.baseNode();
    const c = this.collectorNode();
    return {
      vbe: s * (at(b) - at(this.emitterNode())),
      vbc: s * (at(b) - at(c)),
      vbx: s * (at(this.nodes[1]!) - at(c)),
    };
  }

  /**
   * The stored charges and their slopes at a triple of junction voltages, in the device's own frame.
   *
   * `cbe` is the hybrid-pi Cπ and `cbc` is Cµ — the two numbers an fT and a Miller corner are made of.
   * The forward diffusion charge is TF·If with If the forward transport current, so Cπ = TF·gif + the
   * depletion term; the reverse pair is TR·Ir + XCJC·CJC. `cbx` is the remainder of CJC, between the
   * EXTERNAL base and the internal collector, and is zero unless XCJC < 1 and RB > 0.
   */
  charges(
    vbe: number,
    vbc: number,
    vbx: number,
  ): { qbe: number; cbe: number; qbc: number; cbc: number; qbx: number; cbx: number } {
    const { ifwd, irev, gif, gir, qb, dqbdvbe } = this.transport(vbe, vbc);
    const je = this.jeDepletion.at(vbe);
    const jc = this.jcInternal.at(vbc);
    const jx = this.jcExternal.at(vbx);
    // Qbe = TF·(If/qb): the TRANSPORT current, which is what SPICE stores and what makes Cπ = TF·gm
    // and therefore fT ≤ 1/(2π·TF). See {@link transport} for the measurement that pins this.
    //
    // NOT MODELLED: the cross term ∂Qbe/∂Vbc (SPICE's `geqcb`), a transcapacitance from the base
    // charge's dependence on the collector bias. It is stamped nowhere here, which costs a term of
    // TF·(If/qb)·(dqb/dVbc)/qb — 0.09 pF on a 2N3906 at VCE = 20 V against a Cµ of 1.46 pF, i.e. 6%
    // of the smaller of the two capacitances. A charge that depends on two voltages does not fit the
    // one-pair charge branch every reactive element here uses, and inventing a second stamping path
    // for a 6% term is the wrong trade; it is named so it is not rediscovered as a discrepancy.
    const qbeDiff = ifwd / qb;
    return {
      qbe: this.tf * qbeDiff + je.q,
      cbe: this.tf * (gif / qb - (ifwd / (qb * qb)) * dqbdvbe) + je.c,
      // The REVERSE diffusion charge is TR·Ir undivided, as SPICE has it. TR matters in saturation,
      // where qb is close to 1 anyway, so the asymmetry costs nothing where the term is alive.
      qbc: this.tr * irev + jc.q,
      cbc: this.tr * gir + jc.c,
      qbx: jx.q,
      cbx: jx.c,
    };
  }

  resetState(): void {
    this.vbeLast = Number.NaN;
    this.vbcLast = Number.NaN;
  }

  /**
   * The Gummel-Poon transport core: the two junction currents, the base charge factor and every
   * derivative that depends on them.
   *
   * SHARED BY {@link evaluate} AND {@link charges}, and that sharing is load-bearing rather than
   * tidy. The forward DIFFUSION charge is TF·(If/qb) — the transport current, NOT the raw junction
   * current — so a `charges` that recomputed the exponentials without qb would give Cπ = TF·If, and
   * with it fT = 1/(2π·TF·qb) instead of 1/(2π·TF). That is invisible on a part with a high VAF,
   * because qb ≈ 1 there; on a 2N3906 at VCE = 20 V, VAF = 18.7 V makes qb ≈ 0.53 and fT comes out
   * 1102 MHz against a transit-time ceiling of 888 MHz — a number no transit time can produce, which
   * is how it was caught.
   */
  private transport(
    vbe: number,
    vbc: number,
  ): {
    ifwd: number;
    irev: number;
    gif: number;
    gir: number;
    qb: number;
    dqbdvbe: number;
    dqbdvbc: number;
    ict: number;
    dictdvbe: number;
    dictdvbc: number;
  } {
    const vtf = this.nf * this.vt;
    const vtr = this.nr * this.vt;
    const ef = Math.exp(vbe / vtf);
    const er = Math.exp(vbc / vtr);
    const ifwd = this.is * (ef - 1);
    const irev = this.is * (er - 1);
    const gif = (this.is / vtf) * ef;
    const gir = (this.is / vtr) * er;

    // Base charge factor. q1 is base-width modulation (Early), q2 high injection. Both are 1 and 0
    // respectively at the Infinity defaults, which is what makes the reduction to Ebers-Moll exact
    // rather than approximate.
    const denom = 1 - vbc / this.vaf - vbe / this.var;
    if (!(denom > 0))
      throw new Error(
        `${this.ref}: base-width modulation factor 1 − vbc/VAF − vbe/VAR = ${denom} is not ` +
          `positive; the base has been modulated to zero width and Gummel-Poon has no answer there`,
      );
    const q1 = 1 / denom;
    const dq1dvbc = (q1 * q1) / this.vaf;
    const dq1dvbe = (q1 * q1) / this.var;
    const q2 = ifwd / this.ikf + irev / this.ikr;
    const root = Math.sqrt(1 + 4 * q2);
    const s = (1 + root) / 2;
    const dsdq2 = 1 / root;
    const qb = q1 * s;
    const dqbdvbe = dq1dvbe * s + q1 * dsdq2 * (gif / this.ikf);
    const dqbdvbc = dq1dvbc * s + q1 * dsdq2 * (gir / this.ikr);

    const num = ifwd - irev;
    const ict = num / qb;
    const dictdvbe = gif / qb - (num / (qb * qb)) * dqbdvbe;
    const dictdvbc = -gir / qb - (num / (qb * qb)) * dqbdvbc;
    return { ifwd, irev, gif, gir, qb, dqbdvbe, dqbdvbc, ict, dictdvbe, dictdvbc };
  }

  /**
   * Terminal currents INTO the collector and base, and the four partial derivatives, at a pair of
   * junction voltages in the device's own (NPN) frame.
   */
  evaluate(
    vbe: number,
    vbc: number,
  ): {
    ic: number;
    ib: number;
    gcbe: number;
    gcbc: number;
    gbbe: number;
    gbbc: number;
  } {
    const { ifwd, irev, gif, gir, ict, dictdvbe, dictdvbc } = this.transport(vbe, vbc);
    const vne = this.ne * this.vt;
    const vnc = this.nc * this.vt;
    const ele = this.ise > 0 ? Math.exp(vbe / vne) : 0;
    const elc = this.isc > 0 ? Math.exp(vbc / vnc) : 0;
    const ibe = ifwd / this.bf + this.ise * (ele - 1);
    const ibc = irev / this.br + this.isc * (elc - 1);
    const gbe = gif / this.bf + (this.ise / vne) * ele;
    const gbc = gir / this.br + (this.isc / vnc) * elc;

    return {
      ic: ict - ibc,
      ib: ibe + ibc,
      gcbe: dictdvbe,
      gcbc: dictdvbc - gbc,
      gbbe: gbe,
      gbbc: gbc,
    };
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const [cx, bx, ex] = [this.nodes[0]!, this.nodes[1]!, this.nodes[2]!];
    const c = this.rc > 0 ? this.ci : cx;
    const b = this.rb > 0 ? this.bi : bx;
    const e = this.re > 0 ? this.ei : ex;
    if (this.rc > 0) stampConductance(t, cx, c, 1 / this.rc);
    if (this.rb > 0) stampConductance(t, bx, b, 1 / this.rb);
    if (this.re > 0) stampConductance(t, ex, e, 1 / this.re);

    const s = this.sign;
    const vcritF = junctionCriticalVoltage(this.is, this.nf * this.vt);
    const vcritR = junctionCriticalVoltage(this.is, this.nr * this.vt);
    let vbe: number;
    let vbc: number;
    if (ctx.x === null) {
      vbe = vcritF;
      vbc = 0;
    } else {
      const rawBe = s * (solutionValue(ctx.x, b) - solutionValue(ctx.x, e));
      const rawBc = s * (solutionValue(ctx.x, b) - solutionValue(ctx.x, c));
      vbe = limitJunction(
        rawBe,
        Number.isNaN(this.vbeLast) ? rawBe : this.vbeLast,
        this.nf * this.vt,
        vcritF,
      );
      vbc = limitJunction(
        rawBc,
        Number.isNaN(this.vbcLast) ? rawBc : this.vbcLast,
        this.nr * this.vt,
        vcritR,
      );
    }
    this.vbeLast = vbe;
    this.vbcLast = vbc;

    const { ic, ib, gcbe, gcbc, gbbe, gbbc } = this.evaluate(vbe, vbc);

    // The linearization is in the model's own frame; converting back to circuit voltages costs one
    // sign each way, and the two cancel on every conductance — only the constant terms flip.
    const vbeC = s * vbe; // = v(b) − v(e) at the linearization point
    const vbcC = s * vbc;
    stampVccs(t, c, e, b, e, gcbe);
    stampVccs(t, c, e, b, c, gcbc);
    stampCurrentSource(t, c, e, s * ic - gcbe * vbeC - gcbc * vbcC);
    stampVccs(t, b, e, b, e, gbbe);
    stampVccs(t, b, e, b, c, gbbc);
    stampCurrentSource(t, b, e, s * ib - gbbe * vbeC - gbbc * vbcC);

    // GMIN across both junctions, as SPICE does: it keeps a cut-off transistor's nodes attached to
    // something and is otherwise a few picoamps.
    if (this.gmin > 0) {
      stampConductance(t, b, e, this.gmin);
      stampConductance(t, b, c, this.gmin);
    }

    if (!this.storesCharge) return;
    // The charges, linearized about the SAME junction voltages the conduction currents were. Each
    // charge function takes the CIRCUIT-frame voltage and folds the device sign in both directions, so
    // a PNP's stored charge comes out with the emitter positive without a second stamp path.
    const bxNode = this.nodes[1]!;
    const vbxDev =
      ctx.x === null ? vbc : s * (solutionValue(ctx.x, bxNode) - solutionValue(ctx.x, c));
    const q = this.charges(vbe, vbc, vbxDev);
    if (this.storesBe)
      stampChargeBranch(t, ctx, this.ref, this.kbe, b, e, s * vbe, q.cbe, (v) => {
        return s * this.charges(s * v, vbc, vbxDev).qbe;
      });
    if (this.storesBc)
      stampChargeBranch(t, ctx, this.ref, this.kbc, b, c, s * vbc, q.cbc, (v) => {
        return s * this.charges(vbe, s * v, vbxDev).qbc;
      });
    if (this.splitCjc)
      stampChargeBranch(t, ctx, this.ref, this.kbx, bxNode, c, s * vbxDev, q.cbx, (v) => {
        return s * this.charges(vbe, vbc, s * v).qbx;
      });
  }
}

// ── MOSFET ──────────────────────────────────────────────────────────────────────────────────────────

/** Parameters of the Level-1 (Shichman-Hodges) MOSFET. Names follow the SPICE `.model NMOS/PMOS` card. */
export interface MosfetParams {
  /** W, L — channel width and length, metres. Both required: there is no sensible default geometry. */
  w: number;
  l: number;
  /** VTO — zero-bias threshold, V. Positive for an enhancement NMOS, negative for enhancement PMOS. */
  vto?: number;
  /** KP — transconductance parameter µ·Cox, A/V². */
  kp?: number;
  /** LAMBDA — channel-length modulation, 1/V. */
  lambda?: number;
  /** GAMMA — body-effect coefficient, √V. */
  gamma?: number;
  /** PHI — surface potential, V. */
  phi?: number;
  /** RD, RS — ohmic drain/source resistance, Ω. Each nonzero one adds an internal node. */
  rd?: number;
  rs?: number;
  /**
   * CGSO, CGDO, CGBO — gate OVERLAP capacitance per metre of channel width (CGBO per metre of
   * LENGTH), exactly as a SPICE `.model` card states them. Cgs = CGSO·W, Cgd = CGDO·W, Cgb = CGBO·L.
   *
   * These are CONSTANT capacitances: they are geometry, not bias. They are also the ONLY gate charge
   * this model has — there is no Meyer intrinsic channel term, for the reason the module header gives
   * — so on a datasheet-fitted power part where Ciss and Crss are published as lumps they carry the
   * whole of it, and on an IC-scale device with real W and L they under-report Cgs by the intrinsic
   * 2/3·W·L·Cox.
   *
   * They are attached to the FIXED drain and source terminals and do NOT follow the drain-source
   * terminal swap: an overlap is a property of the layout and does not move when the bias reverses.
   */
  cgso?: number;
  cgdo?: number;
  cgbo?: number;
  /**
   * CBD, CBS — zero-bias bulk-drain and bulk-source junction capacitance, FARADS (SPICE's absolute
   * form, used when CJ/geometry is absent). PB is the junction potential and MJ the grading
   * coefficient, shared by both.
   *
   * THE CAPACITANCE IS HERE AND THE CONDUCTION IS NOT. This Level-1 has no bulk junction DIODES, so a
   * body-diode answer is still outside it; what these add is the charge that makes Coss finite.
   */
  cbd?: number;
  cbs?: number;
  pb?: number;
  mj?: number;
  /** FC — the forward-bias fraction of PB at which the bulk depletion formula switches to its tangent. */
  fc?: number;
  gmin?: number;
  /** Largest change in Vgs or Vds allowed per Newton iteration, V. */
  maxStep?: number;
}

/**
 * A MOSFET, SPICE Level 1.
 *
 * DRAIN AND SOURCE ARE SYMMETRIC and the model enforces it: when Vds goes negative the two terminals
 * swap and the equations are evaluated in the other direction. Skipping that is the classic Level-1
 * bug — the device appears to work perfectly until it is used as a pass gate or in a bridge, where
 * conduction in one direction silently stops.
 *
 * BELOW THRESHOLD THE CURRENT IS EXACTLY ZERO. A real MOSFET conducts subthreshold current falling
 * about a decade per 60–100 mV, so anything about leakage, sub-µA biasing or weak inversion is outside
 * what this model can say — and it will not warn you, it will say zero.
 */
export class Mosfet implements NonlinearDevice {
  readonly nodes: readonly Index[];
  readonly branches: number;
  readonly nonlinear = true;

  readonly w: number;
  readonly l: number;
  readonly vto: number;
  readonly kp: number;
  readonly lambda: number;
  readonly gamma: number;
  readonly phi: number;
  readonly rd: number;
  readonly rs: number;
  /** Cgs, Cgd, Cgb in FARADS — CGSO·W, CGDO·W and CGBO·L, resolved once at construction. */
  readonly cgs: number;
  readonly cgd: number;
  readonly cgb: number;
  readonly cbd: number;
  readonly cbs: number;
  readonly pb: number;
  readonly mj: number;
  readonly fc: number;
  readonly gmin: number;
  readonly maxStep: number;
  readonly beta: number;
  /** True when ANY capacitance is set, which is what decides whether a charge BRANCH is allocated. */
  readonly storesCharge: boolean;
  /**
   * WHAT THE GATE CHARGE MODEL IS MISSING, or null when it is complete. See {@link ChargeModelGap}.
   *
   * A common-source stage's input pole is Cgs + Cgd·(1 + |Av|) and BOTH terms come from the gate
   * overlaps, so the completeness test is about the GATE and not about any capacitance the card
   * happens to set. The bulk junctions do not substitute: on a discrete part the bulk is tied to the
   * source, so CBS is stamped between a node and itself and contributes nothing at all — measured, a
   * card carrying `CBD=250p CBS=250p` and no CGSO/CGDO was admitted with an ENTIRELY OPEN GATE and
   * reported a corner 161× optimistic.
   */
  readonly chargeModelGap: ChargeModelGap | null;
  private readonly sign: number;
  private readonly bdDepletion: DepletionJunction;
  private readonly bsDepletion: DepletionJunction;

  private di: Index = GROUND;
  private si: Index = GROUND;
  private kgs: Index = GROUND;
  private kgd: Index = GROUND;
  private kgb: Index = GROUND;
  private kbd: Index = GROUND;
  private kbs: Index = GROUND;
  private vgsLast = Number.NaN;
  private vdsLast = Number.NaN;

  constructor(
    readonly ref: string,
    readonly type: "nmos" | "pmos",
    drain: Index,
    gate: Index,
    source: Index,
    /** Bulk. Pass the source node for a device whose well is tied to its source. */
    bulk: Index,
    params: MosfetParams,
  ) {
    this.nodes = [drain, gate, source, bulk];
    this.sign = type === "nmos" ? 1 : -1;
    this.w = positive(ref, "w", params.w);
    this.l = positive(ref, "l", params.l);
    this.vto = finite(ref, "vto", params.vto ?? 0);
    this.kp = positive(ref, "kp", params.kp ?? 2e-5);
    this.lambda = nonNegative(ref, "lambda", params.lambda ?? 0);
    this.gamma = nonNegative(ref, "gamma", params.gamma ?? 0);
    this.phi = positive(ref, "phi", params.phi ?? 0.6);
    this.rd = nonNegative(ref, "rd", params.rd ?? 0);
    this.rs = nonNegative(ref, "rs", params.rs ?? 0);
    this.gmin = nonNegative(ref, "gmin", params.gmin ?? 1e-12);
    this.maxStep = positive(ref, "maxStep", params.maxStep ?? 1);
    // VTO is quoted in the device's own frame (negative for a PMOS), so the model works with |VTO|.
    this.beta = (this.kp * this.w) / this.l;

    this.cgs = nonNegative(ref, "cgso", params.cgso ?? 0) * this.w;
    this.cgd = nonNegative(ref, "cgdo", params.cgdo ?? 0) * this.w;
    this.cgb = nonNegative(ref, "cgbo", params.cgbo ?? 0) * this.l;
    this.cbd = nonNegative(ref, "cbd", params.cbd ?? 0);
    this.cbs = nonNegative(ref, "cbs", params.cbs ?? 0);
    this.pb = positive(ref, "pb", params.pb ?? 0.8);
    this.mj = positive(ref, "mj", params.mj ?? 0.5);
    this.fc = params.fc ?? 0.5;
    if (!(this.fc > 0 && this.fc < 1))
      throw new Error(`${ref}: fc must lie strictly between 0 and 1, got ${this.fc}`);
    this.bdDepletion = new DepletionJunction(this.cbd, this.pb, this.mj, this.fc);
    this.bsDepletion = new DepletionJunction(this.cbs, this.pb, this.mj, this.fc);
    this.storesCharge =
      this.cgs > 0 || this.cgd > 0 || this.cgb > 0 || this.cbd > 0 || this.cbs > 0;
    const gateOpen = this.cgs === 0 && this.cgd === 0 && this.cgb === 0;
    this.chargeModelGap =
      this.cgs > 0 && this.cgd > 0
        ? null
        : gateOpen
          ? {
              missing: "CGSO, CGDO and CGBO",
              effect:
                "the gate is an OPEN CIRCUIT at every frequency, so the part needs no gate drive, " +
                "has no Miller plateau and no input pole — a bulk junction capacitance does not " +
                "substitute, because on a discrete part the bulk is tied to the source and CBS is " +
                "then stamped between a node and itself",
            }
          : this.cgd === 0
            ? {
                missing: "CGDO",
                effect:
                  "the gate is not coupled to the drain, Crss is zero and there is no Miller " +
                  "capacitance — the term a common-source stage multiplies by its own gain, which " +
                  "is what sets the corner",
              }
            : {
                missing: "CGSO",
                effect:
                  "the gate is not coupled to the source, Ciss − Crss is zero and the input " +
                  "capacitance is the Miller term alone",
              };

    this.branches =
      (this.rd > 0 ? 1 : 0) +
      (this.rs > 0 ? 1 : 0) +
      (this.cgs > 0 ? 1 : 0) +
      (this.cgd > 0 ? 1 : 0) +
      (this.cgb > 0 ? 1 : 0) +
      (this.cbd > 0 ? 1 : 0) +
      (this.cbs > 0 ? 1 : 0);
  }

  bind(branches: readonly Index[]): void {
    let i = 0;
    const take = (name: string): Index => {
      const v = branches[i++];
      if (v === undefined) throw new Error(`${this.ref}: expected an internal node for ${name}`);
      return v;
    };
    if (this.rd > 0) this.di = take("rd");
    if (this.rs > 0) this.si = take("rs");
    if (this.cgs > 0) this.kgs = take("the gate-source charge current");
    if (this.cgd > 0) this.kgd = take("the gate-drain charge current");
    if (this.cgb > 0) this.kgb = take("the gate-bulk charge current");
    if (this.cbd > 0) this.kbd = take("the bulk-drain charge current");
    if (this.cbs > 0) this.kbs = take("the bulk-source charge current");
  }

  /** The internal drain node, which is the terminal when RD = 0. */
  private drainNode(): Index {
    return this.rd > 0 ? this.di : this.nodes[0]!;
  }
  /** The internal source node, which is the terminal when RS = 0. */
  private sourceNode(): Index {
    return this.rs > 0 ? this.si : this.nodes[2]!;
  }

  /**
   * The linearization at a SOLVED operating point: the three channel conductances, the drain current,
   * the five capacitances, and which node is currently playing drain.
   *
   * Taken at the INTERNAL nodes — behind RD and RS — for the reason the BJT's `junctionVoltages`
   * gives. A power MOSFET passing 17 A through 20 mΩ of RD drops 340 mV, which at a 3 V threshold is
   * 11% of the overdrive and therefore 11% of gm.
   *
   * `reversed` reports the terminal swap: when Vds < 0 the model evaluates in the other direction, and
   * the channel's transconductance is then referred to the DRAIN terminal acting as source. The
   * capacitances do not swap — see {@link MosfetParams.cgso}.
   */
  linearize(x: Float64Array): {
    id: number;
    gm: number;
    gds: number;
    gmb: number;
    /**
     * WHICH REGION THE CHANNEL IS IN, carried out of the linearization because a consumer that needs
     * it cannot re-derive it: `gm`, `gds` and `gmb` alone do not say. Channel THERMAL NOISE is
     * 4kT·(2/3)·gm in saturation and 4kT·gds in triode, and the two differ by a factor of 740 on a
     * MOSFET used as a switch — see `netlist-ac.ts`'s `LinearizedMosfet.noiseSources`, which is the
     * specialised method whose precondition this is.
     */
    region: MosfetRegion;
    reversed: boolean;
    cgs: number;
    cgd: number;
    cgb: number;
    cbd: number;
    cbs: number;
  } {
    const sg = this.sign;
    const at = (i: Index) => solutionValue(x, i);
    const d0 = this.drainNode();
    const s0 = this.sourceNode();
    const vg = at(this.nodes[1]!);
    const vb = at(this.nodes[3]!);
    const vgs = sg * (vg - at(s0));
    const vds = sg * (at(d0) - at(s0));
    const vbs = sg * (vb - at(s0));
    const reversed = vds < 0;
    const { id, gm, gds, gmb, region } = this.evaluate(
      reversed ? vgs - vds : vgs,
      reversed ? -vds : vds,
      reversed ? vbs - vds : vbs,
    );
    return {
      id,
      gm,
      gds,
      gmb,
      region,
      reversed,
      cgs: this.cgs,
      cgd: this.cgd,
      cgb: this.cgb,
      cbd: this.bdDepletion.at(sg * (vb - at(d0))).c,
      cbs: this.bsDepletion.at(vbs).c,
    };
  }

  resetState(): void {
    this.vgsLast = Number.NaN;
    this.vdsLast = Number.NaN;
  }

  /** The threshold including the body effect, in the device's own frame (vbs ≤ 0 for an NMOS). */
  threshold(vbs: number): { vth: number; dvthdvbs: number } {
    const vto = this.sign * this.vto;
    if (this.gamma === 0) return { vth: vto, dvthdvbs: 0 };
    const arg = this.phi - vbs;
    if (!(arg > 0))
      throw new Error(
        `${this.ref}: body-effect term needs PHI − Vbs > 0, got ${arg} — the bulk junction is ` +
          `forward biased past the surface potential and level 1 has no expression there`,
      );
    const r = Math.sqrt(arg);
    return {
      vth: vto + this.gamma * (r - Math.sqrt(this.phi)),
      dvthdvbs: -this.gamma / (2 * r),
    };
  }

  /**
   * Drain current and its three conductances in the device's own frame, with vds ≥ 0 guaranteed by
   * the caller's terminal swap.
   */
  evaluate(
    vgs: number,
    vds: number,
    vbs: number,
  ): { id: number; gm: number; gds: number; gmb: number; region: MosfetRegion } {
    const { vth, dvthdvbs } = this.threshold(vbs);
    const vov = vgs - vth;
    const alpha = -dvthdvbs; // dVov/dVbs
    if (vov <= 0) return { id: 0, gm: 0, gds: 0, gmb: 0, region: "cutoff" };
    const lm = 1 + this.lambda * vds;
    if (vds < vov) {
      const core = vov * vds - 0.5 * vds * vds;
      const gm = this.beta * vds * lm;
      return {
        id: this.beta * core * lm,
        gm,
        gds: this.beta * ((vov - vds) * lm + this.lambda * core),
        gmb: gm * alpha,
        region: "triode",
      };
    }
    const gm = this.beta * vov * lm;
    return {
      id: 0.5 * this.beta * vov * vov * lm,
      gm,
      gds: 0.5 * this.beta * vov * vov * this.lambda,
      gmb: gm * alpha,
      region: "saturation",
    };
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const [dx, gx, sx, bx] = [this.nodes[0]!, this.nodes[1]!, this.nodes[2]!, this.nodes[3]!];
    const d0 = this.rd > 0 ? this.di : dx;
    const s0 = this.rs > 0 ? this.si : sx;
    if (this.rd > 0) stampConductance(t, dx, d0, 1 / this.rd);
    if (this.rs > 0) stampConductance(t, sx, s0, 1 / this.rs);

    const sg = this.sign;
    let vgs: number;
    let vds: number;
    let vbs: number;
    if (ctx.x === null) {
      // No guess: start just above threshold with zero drain bias. Starting at zero would put a
      // depletion device in the wrong region on iteration one for no gain.
      vgs = sg * this.vto + 0.1;
      vds = 0;
      vbs = 0;
    } else {
      const vg = solutionValue(ctx.x, gx);
      const vd = solutionValue(ctx.x, d0);
      const vs = solutionValue(ctx.x, s0);
      const vb = solutionValue(ctx.x, bx);
      const rawGs = sg * (vg - vs);
      const rawDs = sg * (vd - vs);
      vgs = limitStep(rawGs, Number.isNaN(this.vgsLast) ? rawGs : this.vgsLast, this.maxStep);
      vds = limitStep(rawDs, Number.isNaN(this.vdsLast) ? rawDs : this.vdsLast, this.maxStep);
      vbs = sg * (vb - vs);
    }
    this.vgsLast = vgs;
    this.vdsLast = vds;

    // Terminal swap. Everything below is written for a forward device; `dn`/`sn` are the circuit
    // nodes currently playing drain and source, which is all the rest of the stamp needs to know.
    const reversed = vds < 0;
    const dn = reversed ? s0 : d0;
    const sn = reversed ? d0 : s0;
    const vgsE = reversed ? vgs - vds : vgs;
    const vdsE = reversed ? -vds : vds;
    const vbsE = reversed ? vbs - vds : vbs;

    const { id, gm, gds, gmb } = this.evaluate(vgsE, vdsE, vbsE);

    // Current flows dn → sn, controlled by (gate, sn), (dn, sn) and (bulk, sn) in the model frame;
    // the frame's sign cancels on the conductances exactly as it does for the BJT.
    const vgsC = sg * vgsE; // circuit-frame v(gate) − v(sn) at the linearization point
    const vdsC = sg * vdsE;
    const vbsC = sg * vbsE;
    stampVccs(t, dn, sn, gx, sn, gm);
    stampConductance(t, dn, sn, gds + this.gmin);
    if (gmb !== 0) stampVccs(t, dn, sn, bx, sn, gmb);
    // GMIN is a real conductance carrying real current (as in SPICE), so it is deliberately NOT
    // cancelled out of the constant term: an off device leaks gmin·Vds and says so.
    stampCurrentSource(t, dn, sn, sg * id - gm * vgsC - gds * vdsC - gmb * vbsC);

    if (!this.storesCharge) return;
    // The capacitances hang off the FIXED terminals, NOT the swapped ones: an overlap capacitance is
    // geometry and does not move when Vds changes sign. The gate terms are linear, so their charge is
    // C·v with no frame at all; the bulk terms are depletion junctions and fold the device sign in
    // both directions exactly as the BJT's do.
    const at = (i: Index) => solutionValue(ctx.x, i);
    const vgd0 = at(gx) - at(d0);
    const vgs0 = at(gx) - at(s0);
    const vgb0 = at(gx) - at(bx);
    const vbd0 = at(bx) - at(d0);
    const vbs0 = at(bx) - at(s0);
    if (this.cgs > 0)
      stampChargeBranch(t, ctx, this.ref, this.kgs, gx, s0, vgs0, this.cgs, (v) => this.cgs * v);
    if (this.cgd > 0)
      stampChargeBranch(t, ctx, this.ref, this.kgd, gx, d0, vgd0, this.cgd, (v) => this.cgd * v);
    if (this.cgb > 0)
      stampChargeBranch(t, ctx, this.ref, this.kgb, gx, bx, vgb0, this.cgb, (v) => this.cgb * v);
    if (this.cbd > 0)
      stampChargeBranch(
        t,
        ctx,
        this.ref,
        this.kbd,
        bx,
        d0,
        vbd0,
        this.bdDepletion.at(sg * vbd0).c,
        (v) => sg * this.bdDepletion.at(sg * v).q,
      );
    if (this.cbs > 0)
      stampChargeBranch(
        t,
        ctx,
        this.ref,
        this.kbs,
        bx,
        s0,
        vbs0,
        this.bsDepletion.at(sg * vbs0).c,
        (v) => sg * this.bsDepletion.at(sg * v).q,
      );
  }
}

// ── Operational amplifiers ──────────────────────────────────────────────────────────────────────────

/** Parameters of the opamp macromodel. */
export interface OpampParams {
  /** Open-loop differential DC gain, V/V. */
  gain?: number;
  /** Gain-bandwidth product, Hz. The dominant pole sits at gain-bandwidth / gain. */
  gainBandwidthHz?: number;
  /** Open-loop output resistance, Ω. */
  rout?: number;
  /** Differential input resistance, Ω. */
  rin?: number;
  /** Common-mode rejection ratio as a plain ratio (not dB). Infinity means perfect rejection. */
  cmrr?: number;
  /** Positive and negative supply rails, V. */
  vsp?: number;
  vsn?: number;
  /** How far from a rail the output starts compressing, V. */
  railKnee?: number;
}

/**
 * An operational amplifier macromodel: a transconductance input stage into a single-pole gain node,
 * then a rail-limited output stage behind a finite output resistance.
 *
 * ── WHY THE RAIL LIMITER LOOKS LIKE THIS ────────────────────────────────────────────────────────────
 *
 * The obvious smooth clip, `rail·tanh(v/rail)`, is wrong here for a specific and testable reason: its
 * derivative is below 1 EVERYWHERE, so it silently reduces the small-signal gain across the whole
 * linear range. An inverting amplifier built with it would show a gain error of a few parts per
 * thousand that has nothing to do with the amplifier's finite gain — which is precisely the number the
 * test suite anchors on, so the artifact would be indistinguishable from the physics.
 *
 * Instead the transfer is EXACTLY linear until `railKnee` volts from a rail, and approaches the rail
 * exponentially from there: continuous in value and in slope at the switchover, asymptotic but never
 * reaching the rail. That is close to what a real output stage does over its last few hundred
 * millivolts, and it costs one exp().
 *
 * ── WHAT IT CANNOT TELL YOU ─────────────────────────────────────────────────────────────────────────
 *
 * NO SLEW RATE. The output tracks a single-pole response, so a large step comes out as an exponential
 * with the small-signal time constant, where a real part would produce a straight ramp at V/µs. Any
 * large-signal timing answer from this model is optimistic. There is also only ONE pole, so it cannot
 * be unstable: phase margin questions need a second pole this model does not have.
 */
export class OpampMacromodel implements NonlinearDevice {
  readonly nodes: readonly Index[];
  readonly branches = 2;
  readonly nonlinear = true;

  readonly gain: number;
  readonly gainBandwidthHz: number;
  readonly rout: number;
  readonly rin: number;
  readonly cmrr: number;
  readonly vsp: number;
  readonly vsn: number;
  readonly railKnee: number;
  /**
   * Internal transconductance. Only the product gm·R1 is observable; the split is a scale choice.
   *
   * That is exactly why this model declares NO NOISE. A thermal source on R1 would be 4kT/R1 of
   * current noise at the gain node, and referred to the input that is 4kT/(gm²·R1) — a number set by
   * an arbitrary split rather than by the part. `noiseAnalysis`'s `extraSources` is where an opamp's
   * published input-referred noise belongs.
   */
  readonly gm = 1e-3;
  readonly r1: number;
  /** The compensation capacitance that IS the dominant pole: C1 = 1/(2π·(GBW/A0)·R1). */
  readonly c1: number;

  private gainNode: Index = GROUND;
  private capBranch: Index = GROUND;

  constructor(
    readonly ref: string,
    inP: Index,
    inN: Index,
    out: Index,
    params: OpampParams = {},
  ) {
    this.nodes = [inP, inN, out];
    this.gain = positive(ref, "gain", params.gain ?? 1e5);
    this.gainBandwidthHz = positive(ref, "gainBandwidthHz", params.gainBandwidthHz ?? 1e6);
    this.rout = positive(ref, "rout", params.rout ?? 75);
    this.rin = positive(ref, "rin", params.rin ?? 1e12);
    const cmrr = params.cmrr ?? Infinity;
    if (!(cmrr > 0)) throw new Error(`${ref}: cmrr must be a positive ratio, got ${cmrr}`);
    this.cmrr = cmrr;
    this.vsp = finite(ref, "vsp", params.vsp ?? 15);
    this.vsn = finite(ref, "vsn", params.vsn ?? -15);
    this.railKnee = positive(ref, "railKnee", params.railKnee ?? 0.2);
    if (!(this.vsp - this.vsn > 2 * this.railKnee))
      throw new Error(
        `${ref}: supply rails ${this.vsn}..${this.vsp} are closer together than two knees ` +
          `(${2 * this.railKnee} V); there is no linear region between them`,
      );
    this.r1 = this.gain / this.gm;
    const pole = this.gainBandwidthHz / this.gain;
    this.c1 = 1 / (2 * Math.PI * pole * this.r1);
  }

  bind(branches: readonly Index[]): void {
    const [n1, k] = [branches[0], branches[1]];
    if (n1 === undefined || k === undefined)
      throw new Error(`${this.ref}: expected two unknowns (gain node, compensation current)`);
    this.gainNode = n1;
    this.capBranch = k;
  }

  resetState(): void {
    /* the rail clip is a pure function of the current iterate; there is no iterate to forget */
  }

  /**
   * The output stage's small-signal slope at a SOLVED operating point.
   *
   * 1 in the linear region and falling exponentially into a rail. An amplifier whose DC output is
   * pinned has a small-signal gain of very nearly zero, and reporting that is the honest answer: the
   * circuit really has stopped amplifying. `x` must come from a solve of the circuit this device is
   * bound into, because the gain node is an internal unknown of that build.
   */
  outputSlope(x: Float64Array): number {
    return this.clip(solutionValue(x, this.gainNode)).d;
  }

  /** The output stage's transfer and its slope. */
  clip(v: number): { f: number; d: number } {
    const k = this.railKnee;
    const hi = this.vsp - k;
    const lo = this.vsn + k;
    if (v > hi) {
      const e = Math.exp(-(v - hi) / k);
      return { f: this.vsp - k * e, d: e };
    }
    if (v < lo) {
      const e = Math.exp((v - lo) / k);
      return { f: this.vsn + k * e, d: e };
    }
    return { f: v, d: 1 };
  }

  stamp(t: StampTarget, ctx: StampContext): void {
    const [p, n, out] = [this.nodes[0]!, this.nodes[1]!, this.nodes[2]!];
    const n1 = this.gainNode;
    const k = this.capBranch;

    // Input stage: differential transconductance into the gain node, plus the common-mode leak that
    // a finite CMRR IS. Mismatched source impedances turning common mode into differential signal is
    // the whole reason an EEG front-end is hard, and it needs this term to exist to be visible.
    stampVccs(t, GROUND, n1, p, n, this.gm);
    if (Number.isFinite(this.cmrr)) {
      const gcm = this.gm / this.cmrr;
      t.addA(n1, p, -gcm / 2);
      t.addA(n1, n, -gcm / 2);
    }
    stampConductance(t, p, n, 1 / this.rin);
    stampConductance(t, n1, GROUND, 1 / this.r1);

    // The dominant pole, as a capacitor carrying its own current exactly like the discrete one.
    t.addA(n1, k, 1);
    if (ctx.h === 0) {
      t.addA(k, k, 1);
    } else {
      const h = requireStep(this.ref, ctx);
      const xp = requireHistory(this.ref, ctx);
      const vPrev = solutionValue(xp, n1);
      const iPrev = solutionValue(xp, k);
      const vPrev2 = ctx.xPrev2 === null ? vPrev : solutionValue(ctx.xPrev2, n1);
      const { geq, ieq } = capacitorCompanion(this.c1, h, stepMethod(ctx), vPrev, iPrev, vPrev2);
      t.addA(k, k, 1);
      t.addA(k, n1, -geq);
      t.addB(k, -ieq);
    }

    // Output stage: i(into out) = (clip(v1) − v_out)/rout, linearized about the current v1.
    const v10 = solutionValue(ctx.x, n1);
    const { f, d } = this.clip(v10);
    const go = 1 / this.rout;
    stampConductance(t, out, GROUND, go);
    stampVccs(t, GROUND, out, n1, GROUND, d * go);
    stampCurrentSource(t, GROUND, out, (f - d * v10) * go);
  }
}

/**
 * An ideal opamp — a NULLOR. The input pair carries no current and is constrained to zero differential
 * voltage; the output supplies whatever current that requires, from nowhere.
 *
 * "From nowhere" is the honest description and the reason this element exists separately: it does not
 * conserve charge, because its supply pins are not in the circuit. It is the right element for
 * checking that a topology's ideal transfer function is what you think it is, and the wrong one for
 * anything about current draw, rails, bandwidth or stability — all of which are exactly the things
 * {@link OpampMacromodel} adds.
 *
 * It composes: with the input constraint being a row and the output current an unknown, a nullor in a
 * feedback loop is just two more equations, and the loop closes or the matrix is singular. A singular
 * matrix here has a real meaning — the feedback is positive or absent, so no finite solution exists.
 */
export class IdealOpamp implements Device, CurrentSensor {
  readonly nodes: readonly Index[];
  readonly branches = 1;
  private branch: Index = GROUND;

  constructor(
    readonly ref: string,
    inP: Index,
    inN: Index,
    out: Index,
  ) {
    this.nodes = [inP, inN, out];
  }

  bind(branches: readonly Index[]): void {
    const b = branches[0];
    if (b === undefined) throw new Error(`${this.ref}: expected one branch index`);
    this.branch = b;
  }

  /** Index of the unknown holding the output current, positive flowing INTO the output node. */
  currentIndex(): Index {
    if (this.branch === GROUND) throw new Error(`${this.ref}: bind() has not been called`);
    return this.branch;
  }

  stamp(t: StampTarget): void {
    const [p, n, out] = [this.nodes[0]!, this.nodes[1]!, this.nodes[2]!];
    const k = this.currentIndex();
    t.addA(out, k, -1); // the branch current arrives at the output node
    t.addA(k, p, 1);
    t.addA(k, n, -1); // v(p) − v(n) = 0
  }
}
