import { inferAxisConstraint, segmentPointIds } from "@commandagi/2d-core/sketch";
import { insertConstraint } from "./edit";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import { immovableConstraint } from "@commandagi/3d-core/solve-chain";

/**
 * Auto-constraint inference: when a line is drawn nearly axis-aligned, attach a horizontal/vertical
 * constraint so the solver snaps it exactly — "infer as you draw". WHICH constraint a line suggests is
 * graphics' `inferAxisConstraint` (S9); whether it may be WRITTEN is this editor's solve chain.
 * Coincidence is already structural (the draw tools reuse a snapped point's id).
 */
export function inferLineConstraints(s: Sketch, segId: string, tolRad = (4 * Math.PI) / 180): void {
  const kind = inferAxisConstraint(s, segId, tolRad);
  if (!kind) return;
  // A segment whose BOTH ends are placed by the model (a run between two pads) has nothing the 2D
  // solve may move, so a horizontal/vertical on it is the 2D→3D reverse edge — `insertConstraint`
  // would throw, mid-drag, on a constraint the user never asked for. Declining to SUGGEST one is not
  // the same act as refusing one that was requested, so this asks the predicate and stays quiet.
  if (immovableConstraint(s, { id: "auto", kind, entities: [segId] })) return;
  insertConstraint(s, kind, [segId]);
}

/**
 * AutoConstrain, once, over a whole sketch (or the selected entities): every line drawn nearly level or upright that
 * holds no horizontal or vertical yet gets one, and two points drawn in one place become coincident. What it adds is
 * what "infer as you draw" would have, for geometry drawn with it off, imported or pasted. → how many it added.
 */
export function autoConstrainSketch(s: Sketch, only?: ReadonlySet<string>, tol = 1e-6): number {
  const before = s.constraintOrder.length;
  const held = new Set(
    s.constraintOrder.flatMap((id) => {
      const c = s.constraints[id];
      return c && (c.kind === "horizontal" || c.kind === "vertical") ? [c.entities[0]!] : [];
    }),
  );
  for (const id of [...s.segmentOrder]) {
    if (only && !only.has(id)) continue;
    if (s.segments[id]?.type === "line" && !held.has(id)) inferLineConstraints(s, id);
  }
  const joined = new Set(
    s.constraintOrder.flatMap((id) => (s.constraints[id]?.kind === "coincident" ? [s.constraints[id]!.entities.join("|")] : [])),
  );
  const named = only ? new Set([...only].flatMap((id) => (s.segments[id] ? segmentPointIds(s.segments[id]!) : [id]))) : null;
  const pts = s.pointOrder.filter((id) => !named || named.has(id));
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) {
      const a = s.points[pts[i]!]!;
      const b = s.points[pts[j]!]!;
      if (Math.hypot(a.x - b.x, a.y - b.y) > tol || joined.has(`${a.id}|${b.id}`) || joined.has(`${b.id}|${a.id}`)) continue;
      if (immovableConstraint(s, { id: "auto", kind: "coincident", entities: [a.id, b.id] })) continue;
      insertConstraint(s, "coincident", [a.id, b.id]);
    }
  return s.constraintOrder.length - before;
}
