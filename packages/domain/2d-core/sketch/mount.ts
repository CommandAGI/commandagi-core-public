/**
 * THE MOUNT BOUNDARY — what a sketch is drawn ON, and what that hands the 2D solve.
 *
 * Work item S8 of `docs/platform/GEOMETRY_2D_OPS.md` § "The sketch". A sketch's geometry lives in its
 * own 2D coordinates, but the sketch is always drawn on SOMETHING: a plane in a 3D model, an unwrapped
 * surface (an atlas of flattened charts), a board, a page. The mount may DERIVE some of the sketch's
 * geometry — a point pinned to a model's corner, an edge projected from a solid — and that derivation
 * has to happen before the solve and reach it as data, or the solver ends up reaching into a model.
 *
 * So the contract is RESOLVE, THEN SOLVE, as a type:
 *
 *   - A {@link SketchFixer} is one kind of derived geometry. It says whether the sketch DECLARES any
 *     (`declaredIn`), whether it can be resolved on this mount at all (`refuses`), how to write it into
 *     the sketch (`apply`), and which points it placed (`fixedBy`).
 *   - {@link prepareMountedSketch} runs the fixers in order and returns the `fixed` set — exactly
 *     `solveSketch`'s `fixed` option — plus every failure, so a caller can still solve and still report.
 *
 * WHAT IS NOT HERE: every resolver. Flattening a b-rep edge onto a plane, finding a pad on a board —
 * those need the thing the sketch is mounted on, and graphics knows no model. app-3d-design implements
 * its two fixers (pins, projections) against this contract; the solve never learns they exist.
 *
 * ── WHY `declaredIn` IS SEPARATE FROM `fixedBy` ──────────────────────────────────────────────────────
 *
 * A mount that cannot resolve a fixer (a pin projects through ONE plane's frame; an atlas has none)
 * must REFUSE a sketch that declares one and must NOT refuse a sketch that does not — that is what lets
 * a plain sketch sit on an atlas at all. The question "does this sketch declare any?" was answered in
 * app-3d-design's rebuild by reading `feature.sketch.pins`, a field the sketch does not have (pins live
 * on POINTS), so the guard never fired and a pinned sketch on an atlas silently stopped following the
 * model. Asking each fixer, which owns the representation it reads, is what removes that class of slip.
 */

import type { Sketch, SketchId } from "./model.js";

/**
 * What a sketch is drawn on. `Frame` and `Atlas` are the mounting domain's own types — graphics does
 * not know what a 3D frame or an unwrap domain is, only that there are exactly these two shapes: ONE
 * plane (origin, basis, normal), or an ATLAS of charts with no single plane. Every operation that
 * projects through one plane must ask for the `plane` arm rather than be handed a chart's frame.
 */
export type SketchMount<Frame, Atlas> =
  | { kind: "plane"; frame: Frame }
  | { kind: "unwrap"; domain: Atlas };

/**
 * One kind of geometry a mount derives into a sketch before it solves. `S` is the sketch type the
 * fixer reads — a mounting domain's EXTENSION of graphics' `Sketch` (app-3d-design's carries `pin` on a
 * point and `projections` on the sketch), since that is where what it drives is declared.
 */
export interface SketchFixer<Mount, S extends Sketch = Sketch> {
  /** For failure messages: "pins", "projections". */
  readonly name: string;
  /** Whether `sketch` declares anything this fixer drives. */
  declaredIn(sketch: S): boolean;
  /**
   * Why this fixer cannot run on `mount`, as a sentence naming the sketch, or `null` when it can. A
   * refused fixer fails ONLY a sketch that declares something for it.
   */
  refuses(mount: Mount): string | null;
  /** Write the derived geometry into `sketch`. Throws on a reference that no longer resolves. */
  apply(sketch: S, mount: Mount): void;
  /** The points this fixer places — which the solve must hold still. Read AFTER `apply`. */
  fixedBy(sketch: S): Iterable<SketchId>;
}

export interface PreparedSketch {
  /** Everything the fixers placed: pass as `solveSketch`'s `fixed`. */
  fixed: Set<SketchId>;
  /** Every fixer failure, in fixer order. The solve still runs; the caller reports the first. */
  failures: unknown[];
}

/**
 * Run `fixers` over `sketch` on `mount`, in order, and collect the fixed set.
 *
 * A failure does not stop the next fixer or the solve: a sketch with one lost pin should still solve
 * and still be drawn, with the failure reported against it — erasing the sketch because one reference
 * dangled is the worse outcome. Points a fixer claims are held even when its `apply` failed or was
 * refused, so they stay where they were last resolved rather than drifting to wherever the solver
 * finds convenient.
 */
export function prepareMountedSketch<Mount, S extends Sketch>(
  sketch: S,
  mount: Mount,
  fixers: readonly SketchFixer<Mount, S>[],
): PreparedSketch {
  const failures: unknown[] = [];
  for (const fixer of fixers) {
    const why = fixer.refuses(mount);
    if (why !== null) {
      if (fixer.declaredIn(sketch)) failures.push(new Error(why));
      continue;
    }
    try {
      fixer.apply(sketch, mount);
    } catch (err) {
      failures.push(err);
    }
  }
  const fixed = new Set<SketchId>();
  for (const fixer of fixers) for (const id of fixer.fixedBy(sketch)) fixed.add(id);
  return { fixed, failures };
}
