/**
 * THE CONSTRAINT PALETTE'S TWO QUESTIONS, answered from the kind declarations.
 *
 * A palette asks (1) which constraints can this SELECTION take, with its entities in the order the kind
 * names them, and (2) what value would a new DIMENSION have if imposed on the geometry as it stands.
 * Both answers follow mechanically from `CONSTRAINT_KINDS` (typed operands, the tangent/equal pair
 * lists) and from the model, so they are here once rather than in each surface that draws buttons.
 * Before 2026-09-11 the only palette was app-3d-design's `constraint-defs.ts`, sixteen hand-written
 * operand pickers in a `@ts-nocheck` file; Draw became the second surface and would have written the
 * second copy.
 *
 * Nothing here solves. A proposal is what a constraint WOULD be; whether the sketch then solves is
 * `solveSketch`'s answer, and whether a surface may write it at all is that surface's rule (app-3d-design
 * checks its solve chain first).
 */

import { CONSTRAINT_KINDS, constraintKind, operandAccepts, segmentPairAccepted } from "../geometry/constraints.js";
import type { ConstraintKind } from "../geometry/constraints.js";
import type { Sketch, SketchId, SketchSegmentType } from "./model.js";

export interface ConstraintProposal {
  kind: ConstraintKind;
  /** In the order the kind's `operands` declare. */
  entities: SketchId[];
  /** For a dimensional kind: the value the geometry has now ({@link measureConstraint}). */
  value?: number;
}

function entityOf(sketch: Sketch, id: SketchId): { point: true } | { segment: SketchSegmentType } | null {
  if (sketch.points[id]) return { point: true };
  const seg = sketch.segments[id];
  return seg ? { segment: seg.type } : null;
}

/** Every ordering of up to three ids, the given order first. */
function orderings(ids: readonly SketchId[]): SketchId[][] {
  if (ids.length <= 1) return [[...ids]];
  const out: SketchId[][] = [];
  ids.forEach((head, i) => {
    for (const rest of orderings([...ids.slice(0, i), ...ids.slice(i + 1)])) out.push([head, ...rest]);
  });
  return out;
}

/**
 * The operands `kind` takes from this selection, in its declared order, or `null` when the selection
 * does not fit it. ORDER-FREE: a line then a point proposes `pointOnLine(point, line)`; the selection
 * order is kept wherever the kind allows it (two lines for `angle` measure from the first picked).
 *
 * One convenience, the one every sketcher has: a single LINE selected for a point-to-point dimension
 * (`distance`, `horizontalDistance`, `verticalDistance`) dimensions its two endpoints.
 */
export function constraintOperandsFor(
  sketch: Sketch,
  kind: ConstraintKind,
  selection: readonly SketchId[],
): SketchId[] | null {
  const def = constraintKind(kind);
  if (!def) return null;
  let sel = [...new Set(selection)];
  // Dimensions only: `coincident` also takes two points, and coinciding a line's own endpoints is a
  // degenerate line, not a convenience.
  if (sel.length === 1 && def.value !== null && def.arity === 2 && def.operands.every((o) => o === "point")) {
    const seg = sketch.segments[sel[0]!];
    if (seg?.type === "line" && seg.a !== seg.b) sel = [seg.a, seg.b];
  }
  if (sel.length !== def.arity) return null;
  for (const order of orderings(sel)) {
    const fits = def.operands.every((operand, i) => {
      const e = entityOf(sketch, order[i]!);
      return !!e && operandAccepts(operand, e);
    });
    if (!fits) continue;
    if (def.pairs && order.length === 2) {
      const x = sketch.segments[order[0]!];
      const y = sketch.segments[order[1]!];
      if (x && y && !segmentPairAccepted(def, x.type, y.type)) continue;
    }
    return order;
  }
  return null;
}

/**
 * Every constraint this selection can take, in declaration order, each with its operands and — for a
 * dimension — the value it would be seeded with. A dimensional kind whose value cannot be measured
 * (degenerate geometry) is left out rather than proposed with a guess.
 */
export function constraintProposals(sketch: Sketch, selection: readonly SketchId[]): ConstraintProposal[] {
  const out: ConstraintProposal[] = [];
  for (const def of CONSTRAINT_KINDS) {
    const entities = constraintOperandsFor(sketch, def.kind, selection);
    if (!entities) continue;
    if (def.value === null) {
      out.push({ kind: def.kind, entities });
      continue;
    }
    const value = measureConstraint(sketch, def.kind, entities);
    if (value !== null) out.push({ kind: def.kind, entities, value });
  }
  return out;
}

/**
 * The value a DIMENSIONAL constraint has on the geometry as it stands — what a new dimension is seeded
 * with (so applying it moves nothing) and what a REFERENCE (driven) dimension displays. In the units the
 * model stores: lengths in sketch units, angles in RADIANS.
 *
 * Signed exactly where the solve's primitive is: horizontal and vertical distance are `p1 - p2`, the first
 * point's offset from the second (the PlaneGCS backend's `difference`, and what every saved sketch means; this
 * read `p2 - p1` until 2026-11-19, so a new horizontal dimension flipped its geometry), and an angle is measured from the first line's direction to the
 * second's, in (-π, π]. Seeding either with its absolute value would make the solver flip the geometry
 * to satisfy a sign nobody chose. `null` for a geometric kind or when an entity is missing or degenerate.
 */
export function measureConstraint(sketch: Sketch, kind: ConstraintKind, entities: readonly SketchId[]): number | null {
  const pt = (i: number) => {
    const id = entities[i];
    return id === undefined ? undefined : sketch.points[id];
  };
  const line = (i: number) => {
    const id = entities[i];
    const s = id === undefined ? undefined : sketch.segments[id];
    if (s?.type !== "line") return null;
    const a = sketch.points[s.a];
    const b = sketch.points[s.b];
    return a && b ? { x: b.x - a.x, y: b.y - a.y } : null;
  };
  switch (kind) {
    case "distance":
    case "horizontalDistance":
    case "verticalDistance": {
      const a = pt(0);
      const b = pt(1);
      if (!a || !b) return null;
      if (kind === "distance") return Math.hypot(b.x - a.x, b.y - a.y);
      return kind === "horizontalDistance" ? a.x - b.x : a.y - b.y;
    }
    case "angle": {
      const u = line(0);
      const v = line(1);
      if (!u || !v || Math.hypot(u.x, u.y) < 1e-12 || Math.hypot(v.x, v.y) < 1e-12) return null;
      let d = Math.atan2(v.y, v.x) - Math.atan2(u.y, u.x);
      while (d <= -Math.PI) d += 2 * Math.PI;
      while (d > Math.PI) d -= 2 * Math.PI;
      return d;
    }
    case "radius":
    case "diameter": {
      const id = entities[0];
      const s = id === undefined ? undefined : sketch.segments[id];
      const k = kind === "diameter" ? 2 : 1;
      if (s?.type === "circle") return s.radius * k;
      if (s?.type === "arc") {
        const c = sketch.points[s.center];
        const a = sketch.points[s.start];
        return c && a ? Math.hypot(a.x - c.x, a.y - c.y) * k : null;
      }
      return null;
    }
    case "pointLineDistance": {
      const p = pt(0);
      const id = entities[1];
      const s = id === undefined ? undefined : sketch.segments[id];
      const a = s?.type === "line" ? sketch.points[s.a] : undefined;
      const b = s?.type === "line" ? sketch.points[s.b] : undefined;
      if (!p || !a || !b) return null;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1e-12) return null;
      return Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len;
    }
    case "arcLength": {
      const id = entities[0];
      const s = id === undefined ? undefined : sketch.segments[id];
      return s?.type === "arc" ? arcLengthOf(sketch, s) : null;
    }
    case "ordinateX":
    case "ordinateY": {
      const p = pt(0);
      const d = pt(1);
      if (!p || !d) return null;
      return kind === "ordinateX" ? p.x - d.x : p.y - d.y;
    }
    case "axisAngle": {
      const u = line(0);
      return u && Math.hypot(u.x, u.y) >= 1e-12 ? Math.atan2(u.y, u.x) : null;
    }
    case "chamferDistance": {
      const c = chamferDimensionCorner(sketch, entities[0], entities[1]);
      return c ? Math.hypot(c.start.x - c.corner.x, c.start.y - c.corner.y) : null;
    }
    case "conicRho": {
      const id = entities[0];
      const s = id === undefined ? undefined : sketch.segments[id];
      const w = s?.type === "spline" && s.nurbs?.degree === 2 && s.points.length === 3 ? s.nurbs.weights?.[1] ?? 1 : null;
      return w === null ? null : w / (1 + w);
    }
    default:
      return null;
  }
}

/**
 * The corner a chamfer cuts off: `chamfer` is the chamfer's line, `line` one of the two lines it joins. `start` is the
 * point the chamfer and `line` share, `end` the chamfer's other end, `other` the line (not these two) at `end`, and
 * `corner` where `line` and `other` would meet, extended. Null when the lines do not join so, or `line` and `other` are
 * parallel (no corner).
 */
export function chamferDimensionCorner(
  sketch: Sketch,
  chamfer: SketchId | undefined,
  line: SketchId | undefined,
): { start: { x: number; y: number }; startId: SketchId; endId: SketchId; other: SketchId; corner: { x: number; y: number } } | null {
  const c = chamfer === undefined ? undefined : sketch.segments[chamfer];
  const l = line === undefined ? undefined : sketch.segments[line];
  if (c?.type !== "line" || l?.type !== "line" || chamfer === line) return null;
  const startId = c.a === l.a || c.a === l.b ? c.a : c.b === l.a || c.b === l.b ? c.b : null;
  if (startId === null) return null;
  const endId = startId === c.a ? c.b : c.a;
  const other = sketch.segmentOrder.find((id) => {
    const s = sketch.segments[id];
    return id !== chamfer && id !== line && s?.type === "line" && !s.construction && (s.a === endId || s.b === endId);
  });
  const o = other === undefined ? undefined : sketch.segments[other];
  if (o?.type !== "line") return null;
  const p = sketch.points[l.a], q = sketch.points[l.b], r = sketch.points[o.a], t = sketch.points[o.b];
  const start = sketch.points[startId];
  if (!p || !q || !r || !t || !start) return null;
  const ux = q.x - p.x, uy = q.y - p.y, vx = t.x - r.x, vy = t.y - r.y;
  const den = ux * vy - uy * vx;
  if (Math.abs(den) < 1e-12 * Math.max(1, Math.hypot(ux, uy) * Math.hypot(vx, vy))) return null;
  const k = ((r.x - p.x) * vy - (r.y - p.y) * vx) / den;
  return { start: { x: start.x, y: start.y }, startId, endId, other: other!, corner: { x: p.x + ux * k, y: p.y + uy * k } };
}

/** An arc's length along its circle, counter-clockwise from its start to its end. */
export function arcLengthOf(sketch: Sketch, s: { center: SketchId; start: SketchId; end: SketchId }): number | null {
  const c = sketch.points[s.center];
  const a = sketch.points[s.start];
  const b = sketch.points[s.end];
  if (!c || !a || !b) return null;
  const r = Math.hypot(a.x - c.x, a.y - c.y);
  let sweep = Math.atan2(b.y - c.y, b.x - c.x) - Math.atan2(a.y - c.y, a.x - c.x);
  while (sweep <= 0) sweep += 2 * Math.PI;
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
  return r * sweep;
}

/**
 * Re-measure every REFERENCE (driven) dimension on the geometry as it now stands. A driven dimension is
 * never sent to the solver (`solveSketch` lists it in `driven`), so after a solve moves the geometry its
 * stored value is the previous one until something measures it again — this is that something. Mutates
 * `sketch`; returns the ids whose value changed.
 */
export function refreshDrivenDimensions(sketch: Sketch): SketchId[] {
  const changed: SketchId[] = [];
  for (const id of sketch.constraintOrder) {
    const c = sketch.constraints[id];
    if (!c?.reference) continue;
    const v = measureConstraint(sketch, c.kind, c.entities);
    if (v !== null && v !== c.value) {
      c.value = v;
      changed.push(id);
    }
  }
  return changed;
}
