/**
 * MODIFIED NODAL ANALYSIS — the linear algebra a circuit simulator is, and the stamp contract every
 * device writes itself through.
 *
 * ── WHY MNA AND NOT NODAL ANALYSIS ──────────────────────────────────────────────────────────────────
 *
 * Plain nodal analysis writes KCL at every node with each element contributing an admittance, and it
 * cannot express a voltage source: an ideal source has infinite admittance, so there is no number to
 * put in the matrix. The same is true of an inductor at DC and of any current-controlled element.
 *
 * MNA fixes it by ADDING UNKNOWNS. Alongside the N node voltages sit one branch current per
 * voltage-defined element, and alongside the N KCL rows sit that element's own constitutive equation
 * (v_a − v_b = V). The matrix stops being symmetric positive-definite and becomes indefinite, which is
 * why the solver below pivots. That trade — symmetry for expressiveness — is the whole design, and it
 * is why "how many extra unknowns does this device need" is part of the device contract rather than an
 * implementation detail.
 *
 * ── GROUND IS NOT AN UNKNOWN ────────────────────────────────────────────────────────────────────────
 *
 * Node index `GROUND` (−1) is the reference and has NO row and NO column. That is not a shortcut: KCL
 * at every node including ground is linearly dependent (the rows sum to zero), so a matrix including
 * ground is singular by construction and no amount of pivoting saves it. Every stamp therefore guards
 * each index, and a circuit with no ground connection is a circuit whose voltages are only defined up
 * to a constant — which {@link solve} reports as singular rather than returning one of the infinitely
 * many answers.
 *
 * ── WHY THE INTEGRATION METHOD LIVES IN THE STAMP ───────────────────────────────────────────────────
 *
 * A capacitor has no DC conductance and cannot be stamped at all in a static system. In transient it is
 * replaced by its COMPANION MODEL — a conductance in parallel with a current source, whose values
 * depend on the integration formula and the step size. Trapezoidal gives g = 2C/h; backward Euler gives
 * C/h; Gear-2 gives 3C/2h. So the numerical method is not a wrapper around the solver, it is inside the
 * element, and a device that ignores this fact is a device that only works with one integrator.
 *
 * ── DENSE, AND WHERE THAT STOPS BEING TRUE ──────────────────────────────────────────────────────────
 *
 * The factorization is dense LU with partial pivoting: O(n³), exact, and no heuristics to be wrong.
 * At 200 unknowns that is ~3 MFLOP — microseconds — and prototyping circuits are that size. It becomes
 * the bottleneck somewhere past ~500 unknowns, where a real sparse LU with Markowitz ordering is the
 * named upgrade; the {@link LinearSystem} interface is what it drops in behind. Stated rather than
 * discovered: a simulator that silently takes a second per timestep on a big board is one nobody
 * profiles until they are already angry.
 *
 * PURE: arithmetic only. No DOM, no IO, no wasm. Deterministic — no `Math.random` anywhere, so the same
 * netlist gives the same numbers on every machine, which is what makes a regression distinguishable
 * from a platform difference.
 */

// ── The limiting signal ─────────────────────────────────────────────────────────────────────────────
//
// A one-bit channel from a device's limiter back to Newton, and it exists because of a FALSE
// CONVERGENCE that returned a plausible operating point for a circuit that was not in one.
//
// Newton's convergence test looks at the SOLUTION VECTOR: it stops when two successive iterates agree.
// A limiter (`pnjlim`, a step clamp) breaks that test's assumption, because the device did not
// linearize about the point the solver produced — it linearized about a clamped one, and is still
// walking toward the real operating point one clamp-width at a time.
//
// The failure is silent and specific. Put a 10 V gate on a MOSFET with a 3 V threshold and a 1 V step
// clamp: the first solve leaves the device off, the clamp then admits 1 V per iteration, the solution
// vector does not move at all because nothing else in the circuit has changed — and Newton declares
// convergence on iteration 2 with the transistor still off. Measured before this existed: a threshold
// of 1.25e8 V and an on-resistance of 5e14 Ω, reported without an error.
//
// A module-level flag rather than a `Device` method, because the limiters are called from expression
// positions throughout the device library and threading a second return value through every call site
// would be a large mechanical change for one boolean. The module is pure and synchronous, so a flag
// set and read within one assembly pass has nothing to interleave with.

let limitedThisPass = false;

/** Called by the solver before assembling, to clear the record. */
export function beginStampPass(): void {
  limitedThisPass = false;
}

/** Called by a device's limiter when it actually clamps. */
export function noteLimited(): void {
  limitedThisPass = true;
}

/** Did any device clamp its own iterate during the assembly just performed? */
export function wasLimited(): boolean {
  return limitedThisPass;
}

/** The reference node. Has no row and no column; every stamp skips it. */
export const GROUND = -1;

/** A node or branch index into the unknown vector, or {@link GROUND}. */
export type Index = number;

/**
 * What a device writes into. Deliberately narrow: a device may ADD to the matrix and the right-hand
 * side and may do nothing else — it cannot read the matrix, resize it, or reorder anything.
 *
 * Additive rather than assigning, because stamping is superposition: two resistors on one node pair
 * both contribute, and an element that SET its entry would silently delete its neighbour.
 */
export interface StampTarget {
  /** A[row][col] += value. Rows/cols equal to {@link GROUND} are dropped. */
  addA(row: Index, col: Index, value: number): void;
  /** b[row] += value. A row equal to {@link GROUND} is dropped. */
  addB(row: Index, value: number): void;
}

/** A square linear system A·x = b that can be stamped into and solved. */
export interface LinearSystem extends StampTarget {
  readonly size: number;
  /** Zero the matrix and right-hand side, keeping the allocation. */
  reset(): void;
  /**
   * Solve in place. Returns the solution, or `null` when the matrix is SINGULAR — which is a real
   * statement about the circuit (a floating node, a shorted voltage source, no ground) and not a
   * numerical hiccup to be papered over with a pseudo-inverse.
   */
  solve(): Float64Array | null;
  /** The last solve's estimated reciprocal condition; small means the answer is not trustworthy. */
  readonly lastPivotRatio: number;
}

/** Dense LU with partial pivoting. See the header on when this stops being the right choice. */
export class DenseSystem implements LinearSystem {
  readonly size: number;
  private a: Float64Array;
  private b: Float64Array;
  private lu: Float64Array;
  private piv: Int32Array;
  private _pivotRatio = 0;

  constructor(size: number) {
    if (!Number.isInteger(size) || size < 0)
      throw new Error(`MNA system size must be a whole number, got ${size}`);
    this.size = size;
    this.a = new Float64Array(size * size);
    this.b = new Float64Array(size);
    this.lu = new Float64Array(size * size);
    this.piv = new Int32Array(size);
  }

  get lastPivotRatio(): number {
    return this._pivotRatio;
  }

  reset(): void {
    this.a.fill(0);
    this.b.fill(0);
  }

  addA(row: Index, col: Index, value: number): void {
    if (row < 0 || col < 0) return; // ground has no row and no column — see the header
    this.a[row * this.size + col]! += value;
  }

  addB(row: Index, value: number): void {
    if (row < 0) return;
    this.b[row]! += value;
  }

  /** Read one matrix entry. For tests and for diagnostics; the stamp path never reads. */
  peekA(row: number, col: number): number {
    return this.a[row * this.size + col]!;
  }
  peekB(row: number): number {
    return this.b[row]!;
  }

  solve(): Float64Array | null {
    const n = this.size;
    if (n === 0) return new Float64Array(0);
    const lu = this.lu;
    lu.set(this.a);
    const piv = this.piv;
    for (let i = 0; i < n; i++) piv[i] = i;

    let maxPivot = 0;
    let minPivot = Infinity;

    for (let k = 0; k < n; k++) {
      // Partial pivoting. MNA matrices are indefinite and routinely have a zero on the diagonal — a
      // voltage source's own row has no diagonal entry at all — so pivoting is required for
      // correctness here, not merely for stability.
      let p = k;
      let best = Math.abs(lu[k * n + k]!);
      for (let i = k + 1; i < n; i++) {
        const v = Math.abs(lu[i * n + k]!);
        if (v > best) {
          best = v;
          p = i;
        }
      }
      if (best === 0) {
        this._pivotRatio = 0;
        return null; // structurally singular: a floating subcircuit, a source loop, or no ground
      }
      if (p !== k) {
        for (let j = 0; j < n; j++) {
          const t = lu[k * n + j]!;
          lu[k * n + j] = lu[p * n + j]!;
          lu[p * n + j] = t;
        }
        const t = piv[k]!;
        piv[k] = piv[p]!;
        piv[p] = t;
      }
      const pivot = lu[k * n + k]!;
      maxPivot = Math.max(maxPivot, Math.abs(pivot));
      minPivot = Math.min(minPivot, Math.abs(pivot));
      for (let i = k + 1; i < n; i++) {
        const f = lu[i * n + k]! / pivot;
        lu[i * n + k] = f;
        if (f === 0) continue;
        for (let j = k + 1; j < n; j++) lu[i * n + j]! -= f * lu[k * n + j]!;
      }
    }

    // A pivot ratio is not a condition number, and calling it one would overstate it. It is a cheap
    // lower-bound signal: a tiny ratio means the answer is not trustworthy, a healthy one means only
    // that this particular failure did not occur.
    this._pivotRatio = maxPivot > 0 ? minPivot / maxPivot : 0;

    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = this.b[piv[i]!]!;
    for (let i = 1; i < n; i++) {
      let s = x[i]!;
      for (let j = 0; j < i; j++) s -= lu[i * n + j]! * x[j]!;
      x[i] = s;
    }
    for (let i = n - 1; i >= 0; i--) {
      let s = x[i]!;
      for (let j = i + 1; j < n; j++) s -= lu[i * n + j]! * x[j]!;
      x[i] = s / lu[i * n + i]!;
    }
    return x;
  }
}

// ── Elementary stamps ───────────────────────────────────────────────────────────────────────────────
//
// Every device is built from these four. They are separate exported functions rather than methods
// because they are the PHYSICS — KCL and the constitutive relations — and a device should be readable
// as a statement about what it is, not as a matrix manipulation.

/** A conductance `g` between two nodes. The KCL contribution of any two-terminal admittance. */
export function stampConductance(t: StampTarget, a: Index, b: Index, g: number): void {
  t.addA(a, a, g);
  t.addA(b, b, g);
  t.addA(a, b, -g);
  t.addA(b, a, -g);
}

/**
 * A current source of `i` amps flowing INTO node `b` and OUT OF node `a`.
 *
 * The sign convention is the one that matters and the one that is always got wrong: `i` is the current
 * the element PUSHES, so it leaves `a` and arrives at `b`. In KCL form, the sum of currents leaving a
 * node is zero, so a source pushing current out of `a` appears on the right-hand side of `a` with a
 * MINUS. Every companion model below depends on this being stated once and not re-derived.
 */
export function stampCurrentSource(t: StampTarget, a: Index, b: Index, i: number): void {
  t.addB(a, -i);
  t.addB(b, i);
}

/**
 * A voltage source of `v` volts, `a` positive relative to `b`, using extra unknown `branch` for its
 * current.
 *
 * Two things happen: the branch current enters the KCL rows of both nodes (it leaves `a`, enters `b`),
 * and the source's own row asserts its constitutive equation v_a − v_b = v. Those are the two halves
 * of what "adding an unknown" bought.
 */
export function stampVoltageSource(
  t: StampTarget,
  a: Index,
  b: Index,
  branch: Index,
  v: number,
): void {
  t.addA(a, branch, 1);
  t.addA(b, branch, -1);
  t.addA(branch, a, 1);
  t.addA(branch, b, -1);
  t.addB(branch, v);
}

/** A voltage-controlled current source: `gm` amps into (a,b) per volt across (c,d). */
export function stampVccs(
  t: StampTarget,
  a: Index,
  b: Index,
  c: Index,
  d: Index,
  gm: number,
): void {
  t.addA(a, c, gm);
  t.addA(a, d, -gm);
  t.addA(b, c, -gm);
  t.addA(b, d, gm);
}

// ── Companion models ────────────────────────────────────────────────────────────────────────────────

/** The integration formula a reactive element is discretized with. */
export type IntegrationMethod = "backward-euler" | "trapezoidal" | "gear2";

/**
 * The companion model of a reactive element for one timestep: an equivalent conductance in parallel
 * with an equivalent current source.
 *
 * ── WHY THREE METHODS AND WHICH TO USE ──────────────────────────────────────────────────────────────
 *
 * TRAPEZOIDAL is second-order accurate and is SPICE's default, and it has one famous failure: it is
 * only marginally stable, so a step into a stiff circuit produces a numerical oscillation at the step
 * frequency that looks exactly like real ringing. An engineer chasing that artifact is the reason this
 * enum exists.
 *
 * GEAR-2 (BDF2) is also second-order and is L-stable, so it damps that artifact — at the cost of
 * damping REAL high-Q ringing too, which is the opposite error and just as misleading on an LC tank.
 *
 * BACKWARD EULER is first-order and heavily damped. It is what to fall back to on the first step (no
 * history exists for a two-step formula) and after a discontinuity.
 *
 * There is no right answer, which is why this is a parameter and not a constant. The default is
 * trapezoidal because matching SPICE matters more than avoiding its known artifact, and because the
 * artifact is visible while Gear's over-damping is not.
 */
export interface Companion {
  /** Equivalent parallel conductance, siemens. */
  geq: number;
  /**
   * Equivalent parallel current source, amps, in the convention `i_element(a→b) = geq·v_ab − ieq`.
   *
   * ── THE SIGN, STATED ONCE, BECAUSE IT IS OFF BY ONE FROM THE OTHER ONE ──────────────────────────
   *
   * To stamp this, call `stampCurrentSource(t, a, b, −ieq)` — note the MINUS. The earlier wording here
   * said "in the stampCurrentSource convention", which reads as though `+ieq` were correct and is
   * wrong by a sign. The formulas were right; the sentence was not, which is the worse of the two
   * because a reader trusts it over re-deriving.
   *
   * There genuinely are two conventions one sign apart in this file, and conflating them is the error
   * to watch for:
   *   • A COMPANION MODEL of a reactive element uses `i = geq·v − ieq` (this field), so it stamps −ieq.
   *   • A LINEARIZED NONLINEAR device uses `ieq = I(v0) − geq·v0`, which IS what `stampCurrentSource`
   *     takes directly, so it stamps +ieq.
   * They differ because one is history and the other is an operating-point offset.
   */
  ieq: number;
}

/**
 * A capacitor's companion model. `v` is the voltage across it at the START of the step and `i` the
 * current through it then; both are ignored by backward Euler, which is why it needs no history.
 */
export function capacitorCompanion(
  c: number,
  h: number,
  method: IntegrationMethod,
  v: number,
  i: number,
  vPrev2?: number,
): Companion {
  if (!(c > 0)) throw new Error(`capacitance must be positive, got ${c}`);
  if (!(h > 0)) throw new Error(`timestep must be positive, got ${h}`);
  if (method === "gear2" && vPrev2 === undefined) {
    // REQUIRED, not defaulted. This parameter used to default to `v`, which looks harmless and is not:
    // Gear-2 then applies its 3C/2h coefficient to a one-step difference, producing a step that is 50%
    // too stiff with an O(h) local error — so the whole run silently drops to FIRST order while
    // reporting that it is running a second-order method. The header already says backward Euler is
    // what to use before the history exists; a default that quietly does something else contradicts it.
    throw new Error(
      `gear2 needs the voltage from TWO steps back. There is none on the first step — use ` +
        `"backward-euler" there, which is what the caller's step loop should already be doing.`,
    );
  }
  switch (method) {
    case "backward-euler": {
      const geq = c / h;
      return { geq, ieq: geq * v };
    }
    case "trapezoidal": {
      const geq = (2 * c) / h;
      return { geq, ieq: geq * v + i };
    }
    case "gear2": {
      const geq = (3 * c) / (2 * h);
      return { geq, ieq: (c / h) * (2 * v - 0.5 * vPrev2!) };
    }
  }
}

/** An inductor's companion model, in the same parallel form. `i` is its current at the step start. */
export function inductorCompanion(
  l: number,
  h: number,
  method: IntegrationMethod,
  i: number,
  v: number,
  iPrev2?: number,
): Companion {
  if (!(l > 0)) throw new Error(`inductance must be positive, got ${l}`);
  if (!(h > 0)) throw new Error(`timestep must be positive, got ${h}`);
  if (method === "gear2" && iPrev2 === undefined) {
    throw new Error(
      `gear2 needs the current from TWO steps back. There is none on the first step — use ` +
        `"backward-euler" there. See capacitorCompanion for why this is not defaulted.`,
    );
  }
  switch (method) {
    case "backward-euler": {
      const geq = h / l;
      return { geq, ieq: -i };
    }
    case "trapezoidal": {
      const geq = h / (2 * l);
      return { geq, ieq: -(i + geq * v) };
    }
    case "gear2": {
      const geq = (2 * h) / (3 * l);
      return { geq, ieq: -((4 / 3) * i - (1 / 3) * iPrev2!) };
    }
  }
}

// ── The device contract ─────────────────────────────────────────────────────────────────────────────

/** What a device is told about the step it is being stamped for. */
export interface StampContext {
  /** Simulated time at the END of this step (seconds). DC analysis passes 0. */
  time: number;
  /** Step size (seconds). Zero for DC — a device needing h must refuse rather than divide by it. */
  h: number;
  method: IntegrationMethod;
  /**
   * The previous NEWTON ITERATE within the current timestep — not the previous timestep's solution,
   * which is {@link StampContext.xPrev}. `null` on the very first assembly of a step, which a device
   * may read as SPICE's INIT_JCT signal: no operating point exists yet, so a junction should start
   * from its own default bias rather than from zero.
   *
   * A NONLINEAR device reads its own terminal voltages from here and linearizes about them. A linear
   * device ignores it entirely, which is exactly what makes "is this device nonlinear" a property of
   * the device rather than a flag the caller sets.
   *
   * ── REAL LAYOUT. A DC SOLUTION AND AN AC SOLUTION SHARE AN INDEX SPACE, NOT A LAYOUT ─────────────
   *
   * This vector is ONE DOUBLE PER UNKNOWN: `x[i]` is unknown `i`. The complex system in ./ac.ts uses
   * the same unknown NUMBERING — `allocate` assigns indices once so all three analyses agree — but
   * stores each unknown as an interleaved (re, im) PAIR, so its unknown `i` lives at `[2i, 2i+1]`.
   *
   * The two are therefore never interchangeable, and getting it wrong is SILENT: reading a DC vector
   * with the complex accessor returns the neighbouring unknown's value, which is a real number of the
   * right order of magnitude. It cost a real defect during development — every AC diode read its bias
   * off the wrong slot and stamped itself as an open circuit, and every magnitude response still looked
   * plausible. A device that consumes an operating point must read it with a REAL accessor and must
   * check the vector's length, because the wrong layout does not announce itself.
   */
  x: Float64Array | null;
  /** Solution at the start of this step — the history a companion model needs. */
  xPrev: Float64Array | null;
  /** Solution one step before that. Only Gear-2 needs it. */
  xPrev2: Float64Array | null;
  /** Step size of the PREVIOUS step, for variable-step formulas. */
  hPrev: number;
}

/**
 * One circuit element.
 *
 * `branches` is how many extra unknowns it needs; the assembler allocates them and hands back the
 * indices through {@link bind}. A resistor needs none, a voltage source one, an ideal transformer two.
 */
export interface Device {
  /** Reference designator — R1, C3, V1. Used in errors and in result vectors. */
  readonly ref: string;
  /** Node indices this device touches, for connectivity checks. */
  readonly nodes: readonly Index[];
  /** Extra unknowns needed. Default 0. */
  readonly branches?: number;
  /** True when the device must be linearized each Newton iteration. */
  readonly nonlinear?: boolean;
  /** Receive the branch indices the assembler allocated. Called once, before any stamp. */
  bind?(branches: readonly Index[]): void;
  /** Write this device into the system for the given step. */
  stamp(t: StampTarget, ctx: StampContext): void;
  /**
   * This device's local truncation error over the last accepted step, normalized so 1.0 means "at
   * tolerance". The step controller takes the max over all devices.
   *
   * Returned by the device rather than measured on the solution vector because only the device knows
   * what its state IS: a capacitor's is its voltage, an inductor's its current, and a node voltage is
   * neither. Absent means "I have no opinion about the step size", which is right for a resistor.
   *
   * ── THE DENOMINATOR MUST BE MIXED ABSOLUTE/RELATIVE, AND THIS IS NOT A DETAIL ────────────────────
   *
   * The obvious implementation — change divided by the current state — DIVIDES BY ZERO EVERY TIME AN
   * OSCILLATING STATE CROSSES ZERO. A high-Q LC tank does that twice a period, so the reported error
   * spikes to infinity, every step is rejected, the step size collapses, and the run stalls without
   * ever failing. Measured: an LC tank reached 1 µs of a 795 µs run before the step budget stopped it.
   *
   * The correct form is `|error| / (abstol + reltol · scale)` where `scale` is a magnitude the state
   * ACTUALLY REACHES — a running peak, not the instantaneous value. The absolute floor is the entire
   * point: it is what makes a zero crossing an ordinary sample rather than a singularity.
   *
   * Second: the estimate should be a CURVATURE (a second difference), not a first difference. A smooth
   * fast ramp has a large step-to-step change and almost no truncation error, so a first-difference
   * metric refuses to take large steps through exactly the regions where they are free.
   */
  localError?(ctx: StampContext): number | undefined;
  /**
   * The step was ACCEPTED — update any internal history now.
   *
   * Separate from {@link localError} because they answer different questions and only one of them is
   * allowed to have side effects. A device with internal state (a capacitor's terminal current, which
   * trapezoidal needs at the start of the next step) must latch it exactly once per accepted step, and
   * never on a rejected one — a rejected step is retried from the same state, so a device that already
   * advanced its history integrates the retry from the wrong place.
   *
   * The first draft of this contract had no such hook and devices latched their state inside
   * `localError`, which worked only because the controller happened to call it once per accepted step.
   * That is a coincidence of the caller, not a contract, and it made a method named "error" the place
   * where state advanced.
   */
  commit?(ctx: StampContext): void;
  /**
   * Did the last stamp CLAMP its own internal state rather than using the value the solver handed it?
   *
   * ── WHY THE SOLVER CANNOT SEE THIS, AND WHY THAT CAUSED A FALSE CONVERGENCE ──────────────────────
   *
   * Newton's convergence test looks at the SOLUTION VECTOR: it stops when two successive iterates
   * agree. A limiter (`pnjlim`, a step clamp) breaks that test's assumption, because it means the
   * device did not linearize about the point the solver produced — it linearized about a clamped one,
   * and is still walking toward the real operating point one clamp-width at a time.
   *
   * The failure is silent and specific. Put a 10 V gate on a MOSFET with a 3 V threshold and a 1 V step
   * clamp: the first solve leaves the device off, the clamp then admits 1 V per iteration, the SOLUTION
   * VECTOR does not move at all because nothing else in the circuit has changed — and Newton declares
   * convergence on iteration 2 with the transistor still off. It returns a plausible operating point
   * for a circuit that is not in one. Measured before the fix: a threshold voltage of 1.25e8 V and an
   * on-resistance of 5e14 Ω, reported without an error.
   *
   * So a limiting device votes against convergence, and the solver asks. A device with no limiter does
   * not implement this and pays nothing.
   */
  limiting?(): boolean;
}

/**
 * Assign matrix indices to a device list and report the system size.
 *
 * Separated from the analyses so all three (DC, transient, AC) index identically — a device whose
 * branch lands in a different row depending on which analysis is running is a bug that only appears
 * when someone compares two analyses of one circuit.
 */
export function allocate(devices: readonly Device[], nodeCount: number): number {
  let next = nodeCount;
  for (const d of devices) {
    const n = d.branches ?? 0;
    if (n === 0) continue;
    const idx: Index[] = [];
    for (let i = 0; i < n; i++) idx.push(next++);
    d.bind?.(idx);
  }
  return next;
}
