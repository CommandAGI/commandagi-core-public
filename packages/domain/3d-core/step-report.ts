// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): the degradation report a computation step returns (it was @commandagi/simulation/report).
/**
 * WHAT A UNIT OF EXECUTION COULD NOT DO.
 *
 * This vocabulary lived at `../report.ts` while `sim-core` was still a 3D engine with a name that
 * claimed more. Every word in it — clamped, not converged, skipped, dropped — is about EXECUTION, and
 * a market, a circuit and a brain graph need all of them exactly as much as a falling box does. So it
 * is here, in the domain-neutral layer, and `../report.ts` re-exports it.
 *
 * ── The rule it enforces: A DEGRADATION THAT IS NOT REPORTED IS A LIE ───────────────────────────────
 *
 * The simulation counterpart of `@commandagi/2d-core`'s `RenderReport`.
 *
 * The 2D substrate has one rule that carried more weight than any other: **a degradation that is not
 * reported is a lie.** Simulation had no equivalent, and the consequences were not hypothetical —
 * `SimWorld.solveReport()` existed, returning `{ sweeps, residual, converged }`, and was DEAD CODE: its
 * only consumers in the entire repository were five assertions in one test file. It was not on
 * `SimStateFrame`, not in the `"SIMF"` wire format, not in a recorded frame. A step whose constraint solve
 * failed to converge streamed to a viewer and landed in a run indistinguishable from one that
 * converged.
 *
 * It was not alone. Measured across the kernels before this file existed:
 *
 *   - `fluid` and `particles` clamp `dt` to 1/20 s and discard the remainder. A caller asking for 0.1 s
 *     gets 0.05 s of physics and no signal. `PhysicsStudio` asks for FOUR seconds per tick — sixteen
 *     times the clamp — so its speed control does almost nothing above the smallest setting, and
 *     nothing anywhere says so.
 *   - `field` caps at 40 explicit substeps and silently advances less than asked. One caller
 *     (`app-physics`) re-derived that bound from outside the kernel to compensate; no other caller knew
 *     to.
 *   - `world.ts` clamps a reaction impulse to `m · REACTION_MAX_DV` and reports nothing.
 *
 * Every one of those is a step that did less than it was asked to and said nothing. This is the channel
 * that makes them say it.
 *
 * ## Named, not narrated
 *
 * The codes below are a closed vocabulary for the same reason `RenderReport`'s are: a consumer reacts to
 * a CLASS, and prose cannot be reacted to. A free-text `semantics` string already exists on
 * `SolverObservation` and answers a different question — what this model MEANS and where it is valid —
 * which is a property of the kernel, not of this step.
 */

/** How much the outcome was affected. `refused` means nothing ran; `dropped` means part of it did not. */
export type StepDegradationSeverity = "info" | "approximation" | "clamped" | "dropped" | "refused";

export interface StepDegradation {
  /** A stable code from the vocabulary below — never free prose. */
  code: StepDegradationCode;
  /** Human detail, including the numbers. Read by a person, never matched on by a consumer. */
  detail: string;
  severity: StepDegradationSeverity;
  /** The solver family responsible, when one is. */
  solver?: string;
  /** The stage, when the step came through a plan. */
  stageId?: string;
}

/**
 * THE CLOSED VOCABULARY. Adding a code is a deliberate act — it is what a consumer can branch on.
 */
export type StepDegradationCode =
  /** The step advanced LESS simulated time than it was asked for. `detail` carries both numbers. */
  | "step-clamped"
  /** The kernel needed more substeps than its budget allowed and coarsened rather than refusing. */
  | "substep-budget-exceeded"
  /** A constraint solve hit its sweep bound without reaching tolerance. */
  | "solve-not-converged"
  /** A reaction impulse was limited before being applied. */
  | "reaction-impulse-clamped"
  /** A contact was detected and not resolved. */
  | "contact-dropped"
  /** A stage in the plan did not execute. Mirrors `StageSkipReason`, which answers this per BUILD. */
  | "stage-skipped"
  /** A coupling between two stages was not carried. */
  | "coupling-dropped"
  /** A kernel ran outside the step range it declares itself valid for. */
  | "outside-declared-dt-range"
  /** A family was enabled and no kernel was available for it. */
  | "no-factory"
  /**
   * Two or more stages need each other's CURRENT value and were run one after another.
   *
   * A single Gauss-Seidel sweep, not a solve: the answer depends on the order the plan happened to put
   * the stages in. The honest fix is the `solve` protocol over the whole group; until then this says so
   * rather than letting an order-dependent number pass as a converged one.
   */
  | "zero-lag-cycle-swept"
  /**
   * A duration in the schedule is not a whole number of clock ticks.
   *
   * The world runs on a rational timebase in which the step and every declared rate are integers, so
   * firing times cannot drift. A rate with no small rational nearby, or a substep count that does not
   * divide a stage's step, is rounded — and this is what says so, because the alternative is a schedule
   * that quietly stops being the one the document asked for.
   */
  | "rate-off-the-clock"
  /**
   * A DISCRETISATION DID NOT REACH THE RESOLUTION IT WAS ASKED FOR, or published its answer at a
   * coarser one than it computed at.
   *
   * Distinct from `solve-not-converged`, and the distinction is the whole reason it exists: an
   * iteration that stops short reports a residual, while a grid that cannot represent the geometry
   * converges beautifully to the wrong problem. `field.ts`'s graded EQS mesh is the first case — it
   * refines around the conductors and answers at the fine cell, while `field()` publishes a
   * volume-weighted restriction onto the base grid, and a viewer looking at a 1 mm field over a 62.5 µm
   * solve has to be told which of the two it is holding.
   */
  | "resolution-not-reached"
  /**
   * THE COMPUTATION RAN A COARSER MODEL THAN THE QUESTION'S OWN — a plate for a solid, two dimensions for three.
   * `detail` says which, and what the coarser model leaves out. (Wave G: the board's temperature, once a 3-D voxel
   * solve, is a plate on the one engine.)
   */
  | "model-simplified";

/**
 * ONE STEP'S RECORD.
 *
 * `requested` and `advanced` are the two numbers that make a clamp visible, and they are separate
 * fields rather than a boolean because "how much did I lose" is the question a caller actually has.
 */
export interface StepReport {
  /** Simulated seconds the caller asked for. */
  requested: number;
  /** Simulated seconds actually advanced. Less than `requested` iff something clamped. */
  advanced: number;
  /** Solver families that stepped. */
  solvers: string[];
  /** False as soon as ANY kernel that ran declares itself non-deterministic. */
  deterministic: boolean;
  degradations: StepDegradation[];
}

/** A fresh, empty report for one step. */
export function emptyStepReport(requested: number): StepReport {
  return { requested, advanced: 0, solvers: [], deterministic: true, degradations: [] };
}

/**
 * The sink a kernel is handed. A function rather than the report itself, so a kernel cannot read or
 * rewrite what other kernels reported — it can only add its own.
 */
export type StepNote = (d: StepDegradation) => void;





