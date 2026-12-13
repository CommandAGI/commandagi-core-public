/**
 * Sketch editing, as the 3D editor calls it.
 *
 * THE EDITING IS `@commandagi/2d-core/sketch` (moved 2026-09-11, S9): inserting every entity kind,
 * moving and deleting, and hit-testing in the sketch's own (u,v). This file was that code under
 * `@ts-nocheck`; what is left here is the one piece that needs the 3D document — writing a CONSTRAINT,
 * which must first pass the solve chain's check — and the tuple adapter for `insertSlot`.
 */
import { insertSlot as insertSlot2D, newSketchId } from "@commandagi/2d-core/sketch";
import type { Id } from "@commandagi/3d-core/ids";
import type { Sketch, ConstraintKind, SketchConstraint } from "@commandagi/3d-core/sketch/types";
import { assertConstraintIsForward } from "@commandagi/3d-core/solve-chain";
import type { Vec2 } from "../../kernel/geom";
import { toXY } from "./curve-adapter";

export {
  deleteEntity,
  insertArc,
  insertCircle,
  insertEllipse,
  insertLine,
  insertNurbs,
  insertPoint,
  insertSpline,
  nearestPoint,
  nearestSegment,
} from "@commandagi/2d-core/sketch";

/** A rounded slot from `a` to `b` of radius `r`; returns its four segment ids. See graphics' `insertSlot`. */
export function insertSlot(s: Sketch, a: Vec2, b: Vec2, r: number): Id[] {
  return insertSlot2D(s, toXY(a), toXY(b), r);
}

/**
 * WRITE A CONSTRAINT, OR REFUSE — and this is the ONE writer of `sketch.constraints` in the package,
 * which is what makes the refusal real rather than described.
 *
 * The check used to live only in `model/solve-chain.ts`'s `addSketchConstraint`, whose docstring
 * claimed "the one door — there is no variant that skips the check". Nothing in the product called
 * it: the store's action, `Viewport.tsx`'s two dimension gestures and the auto-constrainer all came
 * here instead, so a `distance` between two pad-pinned points was inserted, the solve reported `ok`,
 * and the constraint silently became decoration. Putting the assertion where the WRITE is means the
 * only way to add a constraint without it is to stop calling this function.
 *
 * It THROWS {@link SolveChainCycleError}. Callers on a user gesture catch it and show the message;
 * the auto-constrainer asks the predicate first, because declining to SUGGEST a constraint is not the
 * same act as refusing one the user asked for.
 */
export function insertConstraint(
  s: Sketch,
  kind: ConstraintKind,
  entities: Id[],
  value?: number,
  id: Id = newSketchId("c"),
): Id {
  const constraint: SketchConstraint = { id, kind, entities, value };
  assertConstraintIsForward(s, constraint);
  s.constraints[id] = constraint;
  s.constraintOrder.push(id);
  return id;
}

/**
 * The points of a chain being drawn in `before`, found in `after`, or null when one is not there. A part of calls runs
 * again after each line, and its run names the points again (`../sketch-calls.ts`), so the line tool follows its chain by
 * where its points are: the point at the same place, else the one at the same place in the drawing order when it is
 * near. The file holds what was drawn and the editor's sketch what its solve made of it (AutoConstrain held the line
 * upright, and moved its end a little): matched by place only, the chain was lost then, and the next click drew nothing.
 */
export function followChain(chain: readonly string[], before: Sketch, after: Sketch): string[] | null {
  // How far a solve may have moved a point: a hundredth of the sketch's size.
  const xs = after.pointOrder.map((id) => after.points[id]!).filter(Boolean);
  const size = xs.length ? Math.hypot(Math.max(...xs.map((p) => p.x)) - Math.min(...xs.map((p) => p.x)), Math.max(...xs.map((p) => p.y)) - Math.min(...xs.map((p) => p.y))) : 0;
  const near = Math.max(1e-6, size * 0.01);
  const out: string[] = [];
  for (const id of chain) {
    const p = before.points[id];
    if (!p) return null;
    const same = (q: { x: number; y: number } | undefined) => !!q && Math.abs(q.x - p.x) < 1e-9 && Math.abs(q.y - p.y) < 1e-9;
    let found = same(after.points[id]) ? id : after.pointOrder.find((q) => same(after.points[q]));
    if (!found) {
      const at = after.pointOrder[before.pointOrder.indexOf(id)];
      const q = at === undefined ? undefined : after.points[at];
      if (q && Math.hypot(q.x - p.x, q.y - p.y) < near && !out.includes(at!)) found = at;
    }
    if (!found) return null;
    out.push(found);
  }
  return out;
}
