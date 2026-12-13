/**
 * WHAT ACTUALLY RUNS — the cross-check behind the Graph pane's most important claim.
 *
 * A compiled stage plan says what a trial is made of. It does NOT say what steps: a `solver` node is a
 * routing declaration, and whether anything advances it depends on a solver factory being registered in
 * `@commandagi/sim-core/solver`. Drawing a declared stage identically to a stepped one is the failure
 * this whole area invites — a diagram that reads like a running simulation because the boxes have the
 * right names on them.
 *
 * A studio therefore states which families it steps (`StudioStageGraph.executes`). That statement is
 * hand-written, so on its own it is a second source of truth that WILL drift from the registry. This
 * module makes the drift impossible to hide: the registry is consulted for every stage, and a studio
 * that claims a family with no registered factory is reported as a BUG IN THAT STUDIO rather than
 * rendered as running.
 *
 * Why the declaration still exists at all: the registry is a process-wide singleton populated by
 * side-effect imports, so a family another surface loaded is "registered" here without this studio ever
 * stepping it. Registration is therefore necessary and not sufficient — a stage executes when the studio
 * steps it AND a factory exists.
 *
 * Pure: no React, no imports from the 3D package. The panel supplies the registry contents.
 */

export type StageExecutionState =
  /** The studio steps this family and a solver factory is registered for it. */
  | "executing"
  /** Declared routing that nothing advances — honest, and the common case. */
  | "not-executing"
  /** The studio claims to step this family, but NO factory is registered. The studio is wrong. */
  | "unsupported-claim"
  /** The stage's own node failed to compile, so there is no stage to run in the first place. */
  | "unsatisfiable";

export interface StageExecutionFact {
  /** The stage node's id — the plan's own identity for it. */
  id: string;
  solver: string;
  state: StageExecutionState;
  /**
   * Present only when `state` is `"not-executing"` — whether a solver factory exists for this family
   * elsewhere, even though this studio does not step it. The panel's tooltip text differs on this.
   */
  registered?: boolean;
  /** Present only when `state` is `"unsatisfiable"` — the plan compiler's own error text. */
  error?: string;
}

export interface StageExecutionInputs {
  /** Solver families the studio declares it steps. */
  declared: Iterable<string>;
  /** Solver kinds with a registered factory right now — `listSolvers()`. */
  registered: Iterable<string>;
  /** The plan's per-node compile errors, keyed by node id. */
  errors: Readonly<Record<string, string>>;
}

/** Classify every stage in a compiled plan against the live solver registry. */
export function stageExecutions(
  stages: readonly { id: string; solver: string }[],
  inputs: StageExecutionInputs,
): StageExecutionFact[] {
  const declared = new Set(inputs.declared);
  const registered = new Set(inputs.registered);
  return stages.map((stage) => {
    const { id, solver } = stage;
    // A node that could not compile never reaches the runtime, so its execution state is not a question
    // worth asking — the error is the answer, and it outranks everything below.
    const error = inputs.errors[id];
    if (error !== undefined) {
      return { id, solver, state: "unsatisfiable" as const, error };
    }
    const isDeclared = declared.has(solver);
    const isRegistered = registered.has(solver);
    if (isDeclared && !isRegistered) {
      return { id, solver, state: "unsupported-claim" as const };
    }
    if (isDeclared) {
      return { id, solver, state: "executing" as const };
    }
    return { id, solver, state: "not-executing" as const, registered: isRegistered };
  });
}

export interface StageExecutionCounts {
  executing: number;
  notExecuting: number;
  unsupportedClaims: number;
  unsatisfiable: number;
}

/** Roll the per-stage facts up into the counts the pane's header strip states outright. */
export function stageExecutionCounts(facts: readonly StageExecutionFact[]): StageExecutionCounts {
  const counts: StageExecutionCounts = {
    executing: 0,
    notExecuting: 0,
    unsupportedClaims: 0,
    unsatisfiable: 0,
  };
  for (const f of facts) {
    switch (f.state) {
      case "executing":
        counts.executing += 1;
        break;
      case "not-executing":
        counts.notExecuting += 1;
        break;
      case "unsupported-claim":
        counts.unsupportedClaims += 1;
        break;
      case "unsatisfiable":
        counts.unsatisfiable += 1;
        break;
    }
  }
  return counts;
}

/**
 * Declared families the registry has never heard of AND no compiled stage names.
 *
 * A family named by a stage already reports itself as an `unsupported-claim` row, so it is excluded here
 * rather than counted twice. What remains is the case no stage row can ever show: a declaration pointing
 * at a family this plan does not route, whose solver module was never imported — evidence the studio's
 * declaration has rotted, and the only place it would otherwise stay invisible.
 */
export function unregisteredDeclarations(
  inputs: Pick<StageExecutionInputs, "declared" | "registered"> & {
    /** Families the stage rows already account for. */
    staged: Iterable<string>;
  },
): string[] {
  const registered = new Set(inputs.registered);
  const staged = new Set(inputs.staged);
  return [...new Set(inputs.declared)]
    .filter((solver) => !registered.has(solver) && !staged.has(solver))
    .sort();
}
