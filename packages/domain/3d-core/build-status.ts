/**
 * WHETHER A BUILD IS WHOLE (docs/formats.md § a 3D build that failed).
 *
 * A rebuild keeps going past a feature it cannot make, as a history-based modeller does, so that a person can see the
 * rest and repair the one. What it leaves is PARTIAL geometry: the plate without its counterbores. Partial geometry is
 * something to look at, never something to make. So every answer made from a build says which it is, in data:
 *
 *   • what a person looks at and repairs (the observation, the preview's picture and measure) carries
 *     `status: "failed"` and `failures`, the list below; a build whose only gaps wait for a placed file the caller has
 *     not loaded yet carries `status: "pending"` and `pending`, the same list of those (the caller asks again on arrival);
 *   • what leaves as an artifact or a measurement (STEP, IGES, a drawing, a tessellation, a distance, an interference
 *     report) is refused with the same list ({@link BuildFailedError}). A STEP file has no field that says "two
 *     features are missing", and the shop that receives it cuts what it holds.
 *
 * Pure: no kernel.
 */
import { evaluationOrder } from "./feature-graph";
import type { ThreeDDocument } from "./types";

/** One feature (or one body) the build could not make. */
export interface BuildFailure {
  /** The feature's id, or the body's (`split:2`) when a built body could not be read. */
  feature: string;
  /** The feature's name, when it is a feature of the document. */
  name?: string;
  /** The feature's type (`hole`, `chamfer` …). */
  type?: string;
  /** Why, as the kernel said it. */
  message: string;
}

/**
 * `"pending"`: no feature failed, and some wait for a placed file the caller has not loaded yet (the build's `pending`
 * list). The same document builds whole once the file arrives, so this is not a failure; it is still partial geometry,
 * which every artifact and measurement refuses as it refuses a failed build ({@link assertBuilt}).
 */
export type BuildStatus = "built" | "pending" | "failed";

/**
 * A rebuild's per-feature errors as a list, in the order the features were evaluated (then anything that is not a
 * feature of the document, by id). The order is the order to repair them in: a later failure often follows an earlier one.
 */
export function buildFailures(doc: ThreeDDocument, errors: Record<string, string>): BuildFailure[] {
  const out: BuildFailure[] = [];
  const seen = new Set<string>();
  for (const id of evaluationOrder(doc)) {
    const message = errors[id];
    if (message === undefined) continue;
    seen.add(id);
    const f = doc.features[id]!;
    out.push({ feature: id, ...(f.name && f.name !== id ? { name: f.name } : {}), type: f.type, message });
  }
  for (const id of Object.keys(errors).sort()) if (!seen.has(id)) out.push({ feature: id, message: errors[id]! });
  return out;
}

export const buildStatus = (failures: readonly BuildFailure[], pending: readonly BuildFailure[] = []): BuildStatus =>
  failures.length ? "failed" : pending.length ? "pending" : "built";

/**
 * A rebuild's errors split into the failures and the waits (`RebuildResult.pending`: the ids that wait for a placed file
 * not loaded yet), each as {@link buildFailures} lists them.
 */
export function buildOutcome(doc: ThreeDDocument, errors: Record<string, string>, pending: readonly string[] = []): { status: BuildStatus; failures: BuildFailure[]; pending: BuildFailure[] } {
  const all = buildFailures(doc, errors);
  const waits = new Set(pending);
  const failures = all.filter((f) => !waits.has(f.feature)), waiting = all.filter((f) => waits.has(f.feature));
  return { status: buildStatus(failures, waiting), failures, pending: waiting };
}

/** One sentence that names every failure: what a refusal says, and what a person reads in a dialog. */
export function describeBuildFailures(failures: readonly BuildFailure[]): string {
  const each = failures.map((f) => `${f.name ? `${f.name} (${f.feature})` : f.feature}${f.type ? `, a ${f.type}` : ""}: ${f.message}`);
  const n = failures.length;
  return `the build failed in ${n} feature${n === 1 ? "" : "s"}, so its geometry is not whole: ${each.join("; ")}`;
}

/** The refusal of an artifact or a measurement of a build that is not whole. It carries the list. */
export class BuildFailedError extends Error {
  readonly failures: BuildFailure[];
  constructor(failures: BuildFailure[]) {
    super(describeBuildFailures(failures));
    this.name = "BuildFailedError";
    this.failures = failures;
  }
}

/** Throws {@link BuildFailedError} when the rebuild recorded an error. */
export function assertBuilt(result: { doc: ThreeDDocument; errors: Record<string, string> }): void {
  const failures = buildFailures(result.doc, result.errors);
  if (failures.length) throw new BuildFailedError(failures);
}
