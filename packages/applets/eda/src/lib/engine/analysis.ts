/**
 * THE ANALYSES — DC operating point, and transient with error-controlled stepping.
 *
 * ── WHY A DC OPERATING POINT IS HARD AND EVERYTHING ELSE DEPENDS ON IT ──────────────────────────────
 *
 * A linear circuit is one matrix solve. A circuit containing a single diode is a nonlinear algebraic
 * system that Newton must find a root of, and the honest description of that problem is: an exponential
 * with a scale factor of 1e-14, driven from an initial guess of all zeros, in a system whose Jacobian
 * changes by twenty orders of magnitude across the solution space. Naive Newton does not converge on
 * that. It does not "converge slowly" — it overflows to Infinity on the first iteration.
 *
 * So most of what a real simulator's DC analysis IS, is convergence aids, and this implements the three
 * that matter:
 *
 *   • DEVICE-LEVEL LIMITING (in the device: see devices.ts `pnjlim`). The junction voltage step is
 *     clamped so the exponential cannot run away. This is the first and most important line of defence
 *     and it belongs in the device because only the device knows what its state variable means.
 *   • GMIN STEPPING. A conductance to ground is added at every node, large enough to make the system
 *     trivially solvable, then reduced geometrically toward zero with each solution seeding the next.
 *     A circuit that cannot be solved directly is almost always solvable when shunted.
 *   • SOURCE STEPPING. Every independent source is scaled from 0 to 1, so the circuit is walked from
 *     the state where the answer is known (everything off, all voltages zero) to the state that was
 *     asked for. Slower than gmin stepping, and it rescues cases gmin cannot.
 *
 * They are tried in that order because that is increasing cost, and a solver that reached for the
 * expensive one first would be slow on every circuit to be robust on a few.
 *
 * ── WHY NON-CONVERGENCE IS AN ERROR AND NOT A RESULT ────────────────────────────────────────────────
 *
 * When all three fail, {@link operatingPoint} THROWS. It does not return its last iterate. A last
 * iterate looks exactly like a solution — it is a vector of plausible node voltages — and nothing
 * downstream can tell the difference. That is the single most dangerous thing this file could do, and
 * it is the reason the convergence report is part of the result rather than something to be inferred.
 *
 * ── TRANSIENT: THE STEP SIZE IS THE ANSWER ──────────────────────────────────────────────────────────
 *
 * A fixed-step transient analysis is not a simulation, it is a sampling of one. The step must shrink
 * where the circuit is moving and grow where it is not, and the criterion is LOCAL TRUNCATION ERROR:
 * the difference between the second-order integration formula and a lower-order predictor over the same
 * step. That is a computable quantity, not a heuristic, and it is what lets a run resolve a 1 ns edge
 * and then take microsecond steps through the flat part without being told where either is.
 *
 * Two things follow that are easy to get wrong and are handled here. A rejected step must be RETRIED
 * from the same state with a smaller h, never accepted-and-apologised-for. And the FIRST step has no
 * history, so a two-step formula cannot start — backward Euler runs until there is enough history,
 * which is also the correct response to any discontinuity.
 *
 * PURE: arithmetic only. No DOM, no IO, no wasm. Deterministic — no `Math.random`, so the same netlist
 * produces the same waveform on every machine.
 */

import { SparseSystem } from "./sparse";
import {
  DenseSystem,
  GROUND,
  beginStampPass,
  allocate,
  stampConductance,
  wasLimited,
  type Device,
  type Index,
  type IntegrationMethod,
  type LinearSystem,
  type StampContext,
} from "./mna";

/**
 * A circuit ready to analyse: devices plus how many non-ground nodes they reference.
 *
 * ── DEVICES ARE STATEFUL, SO A CIRCUIT IS NOT REUSABLE ACROSS ANALYSES ─────────────────────────────
 *
 * A reactive device carries history — a capacitor's terminal current at the start of the step, an
 * `Inductor`'s branch value, a step-error estimator's running peak. `commit()` advances it. So running
 * two analyses over ONE `Circuit` object starts the second from wherever the first finished, and the
 * second run's answer is quietly conditioned on the first.
 *
 * It is not a hypothetical: a test comparing the dense and sparse solvers built one circuit and ran it
 * twice, and the two "solvers" produced 70,559 and 19,518 steps — a difference that looked exactly
 * like a numerical disagreement between them and was entirely the reused state. Build a fresh
 * `Circuit` per analysis.
 */
export interface Circuit {
  devices: readonly Device[];
  /** Number of NON-GROUND nodes. Node indices run 0..nodeCount-1; {@link GROUND} is outside. */
  nodeCount: number;
  /** Human names per node index, for readable results. Optional. */
  nodeNames?: readonly string[];
}

export interface ConvergenceOptions {
  /** Absolute voltage tolerance (V). SPICE's VNTOL default is 1 µV. */
  vabstol: number;
  /** Absolute current tolerance (A). SPICE's ABSTOL default is 1 pA. */
  iabstol: number;
  /** Relative tolerance. SPICE's RELTOL default is 1e-3. */
  reltol: number;
  /** Newton iteration cap per solve. SPICE's ITL1 is 100. */
  maxIterations: number;
  /** Conductance added to every node during gmin stepping, before it is annealed away. */
  gminStart: number;
  /**
   * Force a solver rather than choosing by size. Both are exact; see {@link SPARSE_THRESHOLD}.
   *
   * `undefined` — the default — picks by size. This exists for benchmarks and for the test that
   * asserts the two agree, not as a knob anyone should need.
   */
  /** The gmin the circuit is finally solved at. Never exactly zero — see {@link GMIN_FLOOR}. */
  gmin: number;
  /**
   * Force a solver rather than choosing by size. Both are exact; see {@link SPARSE_THRESHOLD}.
   *
   * `undefined` — the default — picks by size. This exists for benchmarks and for the test asserting
   * the two agree, not as a knob anyone should need.
   */
  solver?: "dense" | "sparse";
}

/**
 * A tiny conductance to ground remains at EVERY node even in the final solve.
 *
 * This is not a convergence trick left switched on; it is what makes a floating node well-posed. A
 * node connected only to capacitors has no DC path anywhere and its voltage is genuinely undefined —
 * the matrix is singular and the honest answers are "singular" or "1e-12 S to ground". SPICE has
 * always chosen the latter under the same name, and the error it introduces (a picoamp) is below every
 * tolerance in this file. Choosing "singular" instead would refuse a large fraction of real,
 * perfectly-buildable circuits.
 */
export const GMIN_FLOOR = 1e-12;

/**
 * Step-controller safety factor: aim for this fraction of tolerance rather than exactly all of it.
 *
 * 0.9 is the standard value across ODE integrators and the reason is arithmetic rather than taste. A
 * step sized to land EXACTLY at tolerance is a coin flip, and half of those flips cost a full rejected
 * solve. Backing off ten percent turns a 50% rejection rate into a few percent.
 */
export const SAFETY = 0.9;

export const DEFAULT_CONVERGENCE: ConvergenceOptions = {
  vabstol: 1e-6,
  iabstol: 1e-12,
  reltol: 1e-3,
  maxIterations: 100,
  gminStart: 1e-3,
  gmin: GMIN_FLOOR,
};

/**
 * Above this many unknowns the analyses use the SPARSE solver instead of the dense one.
 *
 * Both are exact, so this can never change an answer — only how long it takes to get. That is the
 * reason it is a plain number rather than a flag or a heuristic: there is no correctness question
 * here to get wrong, and `analysis.test.ts` asserts the two agree on the same circuit.
 *
 * 200 sits between two MEASURED crossovers that are far apart. In the inner loop — reset, re-stamp,
 * solve, once per Newton iteration — sparse wins from about n=50, because its symbolic analysis
 * amortizes over thousands of refactorizations. For a ONE-SHOT solve it does not pay until about
 * n=350 on a chain and n=1500 on a mesh, since the analysis amortizes against nothing. A DC operating
 * point is somewhere between the two: Newton iterates, but only a handful of times.
 *
 * A caller who knows better passes {@link ConvergenceOptions.solver} and overrides it.
 */
export const SPARSE_THRESHOLD = 200;

/** Build the linear system an analysis will use. Exported so a test can force either one. */
export function makeSystem(size: number, prefer?: "dense" | "sparse"): LinearSystem {
  const useSparse = prefer === undefined ? size > SPARSE_THRESHOLD : prefer === "sparse";
  return useSparse ? new SparseSystem(size) : new DenseSystem(size);
}

export interface OperatingPoint {
  /** The solution vector: node voltages then branch currents. */
  x: Float64Array;
  /** Newton iterations the FINAL solve took. */
  iterations: number;
  /** Which aid got there, for the report. `direct` means none was needed. */
  method: "direct" | "gmin-stepping" | "source-stepping";
  /** Smallest pivot ratio seen — a warning sign, not a verdict. See `DenseSystem.lastPivotRatio`. */
  pivotRatio: number;
}

/**
 * Has Newton converged?
 *
 * The test is per-unknown and MIXED absolute/relative, which matters: a pure relative test never
 * converges on a node sitting at zero volts, and a pure absolute test demands picovolt precision on a
 * node at 100 V. Every simulator uses the mixed form and the reason is that both degenerate cases are
 * ordinary rather than exotic.
 */
function converged(
  x: Float64Array,
  xPrev: Float64Array,
  nodeCount: number,
  o: ConvergenceOptions,
): boolean {
  for (let i = 0; i < x.length; i++) {
    const a = x[i]!;
    const b = xPrev[i]!;
    const abstol = i < nodeCount ? o.vabstol : o.iabstol;
    if (Math.abs(a - b) > abstol + o.reltol * Math.max(Math.abs(a), Math.abs(b))) return false;
  }
  return true;
}

function assemble(
  sys: LinearSystem,
  circuit: Circuit,
  ctx: StampContext,
  gmin: number,
  sourceScale: number,
): void {
  sys.reset();
  for (const d of circuit.devices) {
    const scaled = sourceScale !== 1 && isIndependentSource(d);
    if (scaled) (d as ScalableSource).setScale(sourceScale);
    d.stamp(sys, ctx);
    if (scaled) (d as ScalableSource).setScale(1);
  }
  if (gmin > 0) {
    for (let n = 0; n < circuit.nodeCount; n++) stampConductance(sys, n, GROUND, gmin);
  }
}

/**
 * A source that can be scaled for source stepping.
 *
 * Declared here rather than in the device contract because it is an ANALYSIS concern: nothing about
 * being a voltage source implies being scalable, and a device that does not implement it is simply not
 * walked — which is correct for a controlled source, whose value is already a consequence of the
 * circuit state that IS being walked.
 */
export interface ScalableSource extends Device {
  setScale(k: number): void;
}

function isIndependentSource(d: Device): d is ScalableSource {
  return typeof (d as Partial<ScalableSource>).setScale === "function";
}

/** One Newton solve at a fixed gmin and source scale. Returns null if it did not converge. */
function newton(
  sys: LinearSystem,
  circuit: Circuit,
  ctx: StampContext,
  gmin: number,
  sourceScale: number,
  seed: Float64Array | null,
  o: ConvergenceOptions,
): { x: Float64Array; iterations: number } | null {
  const size = sys.size;
  let x: Float64Array = seed ? Float64Array.from(seed) : new Float64Array(size);
  const anyNonlinear = circuit.devices.some((d) => d.nonlinear);

  for (let it = 1; it <= o.maxIterations; it++) {
    const stepCtx: StampContext = { ...ctx, x };
    beginStampPass();
    assemble(sys, circuit, stepCtx, gmin, sourceScale);
    const next = sys.solve();
    if (!next) return null; // singular — a structural fact, not a convergence failure
    if (!anyNonlinear) return { x: next, iterations: it };
    if (!next.every(Number.isFinite)) return null; // the exponential ran away despite limiting
    // A device that CLAMPED its own iterate is still walking toward its operating point, and the
    // solution vector cannot show it — see the limiting-signal block in mna.ts. Converging here
    // returns a plausible operating point for a circuit that is not in one.
    const done = converged(next, x, circuit.nodeCount, o) && !wasLimited();
    x = next;
    if (done) return { x, iterations: it };
  }
  return null;
}

/**
 * WHICH CIRCUIT EACH SOLUTION VECTOR IS A SOLUTION OF.
 *
 * An operating-point vector is indexed by the unknowns ONE circuit object allocated: a BJT's internal
 * base node exists only because that build allocated it, so reading index 4 of another build's vector
 * is not stale, it is meaningless — the junction linearizes at 0 V into an 18 MΩ open. Nothing in the
 * VALUE of a `Float64Array` records where it came from, and two builds of one netlist are
 * index-identical, so a length check cannot tell them apart either.
 *
 * So the association is recorded here, at the one place an operating point is produced, and
 * {@link isOperatingPointOf} is what a consumer asks. A WeakMap because the key is the vector: when
 * the vector is collected the entry goes with it, and nothing is retained.
 */
const SOLUTION_OF = new WeakMap<Float64Array, Circuit>();

/**
 * True when `x` is a solution vector THIS circuit object produced.
 *
 * The honest answer to "may I linearize about this bias" — and it is a runtime question, not a type
 * one. `AcBuildOptions.bias` is `{ circuit, x }`, which makes the pair travel together and makes
 * NOTHING check that they belong together: `{ circuit: a.dc, x: b.bias }` is one line, type-correct,
 * and returns a silently wrong Bode plot.
 */
export function isOperatingPointOf(circuit: Circuit, x: Float64Array): boolean {
  return SOLUTION_OF.get(x) === circuit;
}

/**
 * Solve the DC operating point, escalating through the convergence aids and THROWING if none works.
 */
export function operatingPoint(
  circuit: Circuit,
  options: Partial<ConvergenceOptions> = {},
): OperatingPoint {
  const result = solveOperatingPoint(circuit, options);
  SOLUTION_OF.set(result.x, circuit);
  return result;
}

function solveOperatingPoint(
  circuit: Circuit,
  options: Partial<ConvergenceOptions>,
): OperatingPoint {
  const o = { ...DEFAULT_CONVERGENCE, ...options };
  const size = allocate(circuit.devices, circuit.nodeCount);
  const sys = makeSystem(size, o.solver);
  const ctx: StampContext = {
    time: 0,
    h: 0,
    method: "backward-euler",
    x: null,
    xPrev: null,
    xPrev2: null,
    hPrev: 0,
  };

  const direct = newton(sys, circuit, ctx, o.gmin, 1, null, o);
  if (direct) {
    return {
      x: direct.x,
      iterations: direct.iterations,
      method: "direct",
      pivotRatio: sys.lastPivotRatio,
    };
  }

  // GMIN STEPPING: shunt every node hard, then anneal the shunt away, each solution seeding the next.
  {
    let seed: Float64Array | null = null;
    let ok = true;
    let iterations = 0;
    let g = o.gminStart;
    while (g > o.gmin) {
      const r = newton(sys, circuit, ctx, g, 1, seed, o);
      if (!r) {
        ok = false;
        break;
      }
      seed = r.x;
      iterations += r.iterations;
      g /= 10;
    }
    if (ok) {
      const fin = newton(sys, circuit, ctx, o.gmin, 1, seed, o);
      if (fin) {
        return {
          x: fin.x,
          iterations: iterations + fin.iterations,
          method: "gmin-stepping",
          pivotRatio: sys.lastPivotRatio,
        };
      }
    }
  }

  // SOURCE STEPPING: walk from the circuit with everything switched off, whose answer is exactly zero.
  {
    let seed: Float64Array | null = null;
    let iterations = 0;
    let ok = true;
    for (let step = 1; step <= 10; step++) {
      const r = newton(sys, circuit, ctx, o.gmin, step / 10, seed, o);
      if (!r) {
        ok = false;
        break;
      }
      seed = r.x;
      iterations += r.iterations;
    }
    if (ok && seed) {
      return { x: seed, iterations, method: "source-stepping", pivotRatio: sys.lastPivotRatio };
    }
  }

  throw new Error(
    `DC operating point did not converge after direct solve, gmin stepping and source stepping. ` +
      `This is reported rather than returning the last iterate, which would be a vector of plausible ` +
      `node voltages that nothing downstream could distinguish from a solution. Check for a floating ` +
      `node, a voltage-source loop, or a device driven far outside its model's valid range.`,
  );
}

// ── Transient ───────────────────────────────────────────────────────────────────────────────────────

export interface TransientOptions extends Partial<ConvergenceOptions> {
  /** Stop time, seconds. */
  stop: number;
  /** Start recording at this time; the run always starts at 0. */
  start?: number;
  /** Initial step. Also the largest step ever taken unless `maxStep` says otherwise. */
  step: number;
  /** Hard ceiling on the step size. Defaults to `step`. */
  maxStep?: number;
  /** Floor. A run that needs a smaller step has failed and says so. */
  minStep?: number;
  method?: IntegrationMethod;
  /** Skip the DC operating point and start from zero — SPICE's UIC. */
  useInitialConditions?: boolean;
  /** Local-truncation-error tolerance scale. SPICE's TRTOL is 7; larger means looser stepping. */
  trtol?: number;
}

export interface TransientPoint {
  time: number;
  x: Float64Array;
}

export interface TransientResult {
  points: TransientPoint[];
  /** Steps attempted and rejected by the error controller. Reported: it is the cost of the accuracy. */
  rejectedSteps: number;
  /** Smallest step actually taken. */
  minStepUsed: number;
  method: IntegrationMethod;
}

/**
 * Run a transient analysis with error-controlled stepping.
 *
 * The step controller is the substance here. After each accepted step the devices report their own
 * local truncation error (see `Device.localError`), and the next step is scaled by the classical
 * order-2 formula `h·(tol/err)^(1/3)`, clamped to a factor of 2 growth so a quiet stretch cannot
 * launch the step past a feature it has not seen yet. A step whose error exceeds tolerance is REJECTED
 * and retried from the same state — never accepted with a note.
 */
export function transient(circuit: Circuit, options: TransientOptions): TransientResult {
  const o = { ...DEFAULT_CONVERGENCE, ...options };
  const method = options.method ?? "trapezoidal";
  const maxStep = options.maxStep ?? options.step;
  // 1e-6 of the initial step, not 1e-9. The smaller floor let the controller shrink through nine orders
  // of magnitude before the failure path could fire, which is long enough to look like a hang rather
  // than a refusal. A step a millionth of the requested one already means the run is not working.
  const minStep = options.minStep ?? options.step * 1e-6;
  const trtol = options.trtol ?? 7;
  if (!(options.stop > 0))
    throw new Error(`transient stop time must be positive, got ${options.stop}`);
  if (!(options.step > 0)) throw new Error(`transient step must be positive, got ${options.step}`);

  const size = allocate(circuit.devices, circuit.nodeCount);
  const sys = makeSystem(size, o.solver);

  // The initial state. Without UIC this is the DC operating point, which is the physically right
  // starting condition: a circuit that has been powered for a while IS at its operating point, and
  // starting from zero instead simulates a power-on transient nobody asked for.
  let xPrev: Float64Array;
  if (options.useInitialConditions) {
    xPrev = new Float64Array(size);
  } else {
    const op = operatingPoint(circuit, o);
    xPrev = op.x;
  }
  let xPrev2: Float64Array | null = null;

  const points: TransientPoint[] = [{ time: 0, x: Float64Array.from(xPrev) }];
  const start = options.start ?? 0;
  let t = 0;
  let h = Math.min(options.step, maxStep);
  let hPrev = h;
  let rejected = 0;
  let minUsed = Infinity;
  /** Suppresses growth on the step after a rejection. See the growth block below. */
  let justRejected = false;

  // A transient loop must be able to say "this is not converging" rather than running forever. Two
  // things can stall it and both are silent: a step that shrinks below the floating-point resolution of
  // `t` (so `t += h` does not move) and a step controller that rejects indefinitely. The first showed up
  // as an out-of-memory rather than as a hang, because every stalled iteration still appended a point.
  // A FIXED bound, deliberately. The first version derived it from `stop / minStep`, which is the
  // theoretical maximum number of steps and is routinely 1e12 — a budget that large bounds nothing, and
  // the run still exhausted memory appending points. No legitimate prototyping run takes two million
  // steps; one that wants to is one whose tolerances or minimum step are wrong, and saying so is more
  // useful than running it.
  const stepBudget = 2_000_000;
  let taken = 0;

  while (t < options.stop) {
    if (++taken > stepBudget) {
      throw new Error(
        `transient exceeded its step budget (${stepBudget}) at t=${t.toExponential(3)}s of ` +
          `${options.stop.toExponential(3)}s. Reported rather than run on: a stalled controller is a ` +
          `fact about the circuit or the tolerances, and an unbounded loop hides it.`,
      );
    }
    if (t + h > options.stop) h = options.stop - t;
    if (!(h > 0) || t + h <= t) {
      // The step has shrunk below the resolution of `t` itself, so time cannot advance. This is the
      // stall that presents as a hang; it is a hard stop, not something to nudge past.
      throw new Error(
        `transient stalled at t=${t.toExponential(6)}s: step ${h.toExponential(3)}s is below the ` +
          `floating-point resolution of the current time, so time cannot advance.`,
      );
    }

    // THE FIRST STEP HAS NO HISTORY, and that is true of trapezoidal as well as Gear-2 — which the
    // first version of this line got wrong by special-casing gear2 alone.
    //
    // Gear-2's need is obvious: it is a two-step formula and there is no x_{n-2}. Trapezoidal's is
    // subtler and bit harder. Its companion model needs the element's CURRENT at the start of the
    // step, and at t=0 a capacitor's current is whatever the sources impose — not zero. Fed a zero it
    // integrates the first step with half the true slope, so an RC step response comes out at exactly
    // HALF its analytic value on the first sample and tracks correctly thereafter, which reads like a
    // plotting offset rather than an integration error.
    //
    // Backward Euler is the only formula that CAN start, because it needs no history at all. It is
    // first-order, so the first step is less accurate than the rest — that is the honest trade, and it
    // is the right response to any discontinuity for the same reason.
    const stepMethod: IntegrationMethod =
      xPrev2 === null && method !== "backward-euler" ? "backward-euler" : method;
    const ctx: StampContext = {
      time: t + h,
      h,
      method: stepMethod,
      x: null,
      xPrev,
      xPrev2,
      hPrev,
    };

    const r = newton(sys, circuit, ctx, o.gmin, 1, xPrev, o);
    if (!r) {
      // Newton failed. Halving the step is the standard and correct response: a smaller step is a
      // better-conditioned problem AND a closer starting guess, so the failure is usually the step
      // rather than the circuit.
      rejected++;
      h /= 2;
      if (h < minStep) {
        throw new Error(
          `transient failed at t=${t.toExponential(3)}s: Newton did not converge even at the minimum ` +
            `step ${minStep.toExponential(3)}s. The circuit has a discontinuity or a device is far ` +
            `outside its model's range — this is reported rather than stepping over it.`,
        );
      }
      continue;
    }

    // The step controller. Devices that have no opinion (resistors, sources) return undefined and are
    // simply not consulted — which is why a purely resistive circuit takes maximum steps throughout.
    let err = 0;
    const accepted: StampContext = { ...ctx, x: r.x };
    for (const d of circuit.devices) {
      const e = d.localError?.(accepted);
      if (e !== undefined && e > err) err = e;
    }

    const tol = o.reltol * trtol;
    if (err > tol && h > minStep) {
      rejected++;
      justRejected = true;
      // Order-2 formula with a SAFETY FACTOR, floored so a wild error estimate cannot collapse the
      // step to nothing in one move — an error estimate is itself an estimate and deserves less than
      // total authority.
      h = Math.max(minStep, h * Math.max(0.1, SAFETY * Math.pow(tol / err, 1 / 3)));
      continue;
    }

    // The step is accepted from here on, so devices may advance their internal history — and ONLY
    // here, because every path above this line either retries or throws.
    for (const d of circuit.devices) d.commit?.(accepted);

    t += h;
    minUsed = Math.min(minUsed, h);
    if (t >= start) points.push({ time: t, x: Float64Array.from(r.x) });
    xPrev2 = xPrev;
    xPrev = r.x;
    hPrev = h;

    // ── GROWTH, and the two rules that stop it oscillating ────────────────────────────────────────
    //
    // Without them this controller THRASHED: 631,158 rejected steps against 3,297 accepted on a plain
    // RC transient — a 191:1 ratio, doing two hundred times the necessary work while producing the
    // right answer. The mechanism is a limit cycle. An accepted step grows h by up to 2x, which lands
    // the next one just over tolerance, which rejects and shrinks it back to where it already was.
    //
    // SAFETY FACTOR: aim for 90% of tolerance rather than exactly 100%. A step sized to land exactly
    // at the limit is a coin flip, and half of those flips cost a full rejected solve.
    //
    // NO GROWTH IMMEDIATELY AFTER A REJECTION: the step that has just been shrunk to fit is not
    // evidence that a bigger one would work — it is evidence that the previous bigger one did not.
    // Growing again on the very next step is what closes the cycle.
    //
    // Both are standard and neither is tuning: they change how the tolerance is APPROACHED, never what
    // it is, so the accuracy the run delivers is unchanged.
    const grow = err > 0 ? Math.min(2, SAFETY * Math.pow(tol / err, 1 / 3)) : 2;
    h = justRejected ? h : Math.min(maxStep, h * Math.max(1, grow));
    justRejected = false;
  }

  return {
    points,
    rejectedSteps: rejected,
    minStepUsed: minUsed === Infinity ? 0 : minUsed,
    method,
  };
}

/** Pull one node's waveform out of a transient result. */
export function waveform(result: TransientResult, node: Index): { t: number[]; v: number[] } {
  if (node < 0) return { t: result.points.map((p) => p.time), v: result.points.map(() => 0) };
  return {
    t: result.points.map((p) => p.time),
    v: result.points.map((p) => p.x[node] ?? 0),
  };
}
