/**
 * THE DIMENSION TOOL'S DECISION: which dimension the picked entities and the place the label is put make.
 *
 * Pick one or two entities, then click where the dimension goes, as in every CAD sketcher:
 *
 *   a line                 its length; placed off to a side of a slanted line, its horizontal or vertical extent
 *   a circle / an arc      its diameter / its radius
 *   two lines              the angle between them
 *   two points             their distance: horizontal when the label is placed above or below them, vertical when
 *                          placed beside them, aligned when placed square off the line between them
 *   a point and a line     the point's distance from the line, square to it (either order)
 *   an arc, then an end    the arc's length along its circle (an arc alone: its radius)
 *   a point and a circle   the point to the circle's centre (a circle stands for its centre), the same three ways
 *
 * The tool's other kinds (its `mode` option) take their own picks:
 *
 *   ordinate        a datum point, then a point: its x ordinate when the label is placed above or below it, its y
 *                   ordinate when placed beside it. The datum stays picked, so the next point is measured from it too.
 *   angleToAxis     a line: its direction's angle from the sketch's x axis
 *   chamfer         a chamfer's line, then a line it joins: how far along that line the chamfer starts from the corner
 *
 * Pure: no store, no viewport. The viewport keeps the picks and calls this on the placement click.
 */
import type { ConstraintKind, Sketch } from "@commandagi/3d-core/sketch/types";

export type Vec2 = [number, number];
export interface DimensionPick {
  kind: "point" | "segment";
  id: string;
}
/** The Dimension tool's kinds, the first the default. */
export type DimensionMode = "smart" | "ordinate" | "angleToAxis" | "chamfer";

export interface DimensionChoice {
  kind: ConstraintKind;
  entities: string[];
}

/** The point an entity is dimensioned at, when it stands for one point: a point, or a circle's or an arc's centre. */
function pointOf(sketch: Sketch, pick: DimensionPick): string | null {
  if (pick.kind === "point") return sketch.points[pick.id] ? pick.id : null;
  const s = sketch.segments[pick.id];
  return s && (s.type === "circle" || s.type === "arc") ? s.center : null;
}

const segType = (sketch: Sketch, pick: DimensionPick | undefined) =>
  pick?.kind === "segment" ? sketch.segments[pick.id]?.type : undefined;

/**
 * Whether the picks are all a dimension needs, so the next click places it (and never picks a third entity). One
 * point, or one line that may still meet a second line for an angle, is not complete.
 */
export function dimensionPicksComplete(sketch: Sketch, picks: readonly DimensionPick[], mode: DimensionMode = "smart"): boolean {
  if (mode === "angleToAxis") return picks.length >= 1;
  if (picks.length >= 2) return true;
  if (mode !== "smart") return false;
  return segType(sketch, picks[0]) === "circle" || isConic(sketch, picks[0]);
}

/** Whether a pick is a conic (a rational quadratic of three poles), whose dimension is its rho. */
function isConic(sketch: Sketch, pick: DimensionPick | undefined): boolean {
  const s = pick?.kind === "segment" ? sketch.segments[pick.id] : undefined;
  return s?.type === "spline" && s.nurbs?.degree === 2 && s.points.length === 3;
}

/** The end points of a line pick. */
function lineEnds(sketch: Sketch, pick: DimensionPick | undefined): string[] {
  const s = pick?.kind === "segment" ? sketch.segments[pick.id] : undefined;
  return s?.type === "line" ? [s.a, s.b] : [];
}

/** The end points of an arc pick. */
function arcEnds(sketch: Sketch, pick: DimensionPick | undefined): string[] {
  const s = pick?.kind === "segment" ? sketch.segments[pick.id] : undefined;
  return s?.type === "arc" ? [s.start, s.end] : [];
}

/** Whether `pick` may join `picks` as the next pick (a line after a line is an angle; a point needs a partner). */
export function acceptsPick(sketch: Sketch, picks: readonly DimensionPick[], pick: DimensionPick, mode: DimensionMode = "smart"): boolean {
  if (mode === "ordinate") return picks.length < 2 && pointOf(sketch, pick) !== null && !picks.some((p) => pointOf(sketch, p) === pointOf(sketch, pick));
  if (mode === "angleToAxis") return picks.length === 0 && segType(sketch, pick) === "line";
  if (mode === "chamfer") {
    if (segType(sketch, pick) !== "line" || picks.length >= 2) return false;
    if (picks.length === 0) return true;
    const ends = lineEnds(sketch, picks[0]);
    return picks[0]!.id !== pick.id && lineEnds(sketch, pick).some((p) => ends.includes(p));
  }
  if (picks.length === 0) return true;
  if (picks.length >= 2) return false;
  const first = picks[0]!;
  if (first.id === pick.id) return false;
  const a = segType(sketch, first);
  const b = segType(sketch, pick);
  if (a === "arc" && pick.kind === "point" && arcEnds(sketch, first).includes(pick.id)) return true;
  if (a === "line") return b === "line" || (pick.kind === "point" && !lineEnds(sketch, first).includes(pick.id));
  if (first.kind === "point" && b === "line") return !lineEnds(sketch, pick).includes(first.id);
  return pointOf(sketch, first) !== null && pointOf(sketch, pick) !== null;
}

/**
 * The dimension the picks make when the label is placed at `at` (sketch coordinates), or null when they make none
 * (a lone point, two picks of different kinds, two points in one place).
 */
export function dimensionFor(sketch: Sketch, picks: readonly DimensionPick[], at: Vec2, mode: DimensionMode = "smart"): DimensionChoice | null {
  if (mode === "ordinate") {
    const datum = picks[0] ? pointOf(sketch, picks[0]) : null;
    const point = picks[1] ? pointOf(sketch, picks[1]) : null;
    const p = point ? sketch.points[point] : undefined;
    if (!datum || !point || !p || datum === point) return null;
    // Placed above or below the point, its leader runs up or down: the x ordinate. Placed beside it: the y.
    const kind = Math.abs(at[0] - p.x) <= Math.abs(at[1] - p.y) ? "ordinateX" : "ordinateY";
    return { kind, entities: [point, datum] };
  }
  if (mode === "angleToAxis") return picks.length === 1 && segType(sketch, picks[0]) === "line" ? { kind: "axisAngle", entities: [picks[0]!.id] } : null;
  if (mode === "chamfer") return picks.length === 2 && segType(sketch, picks[0]) === "line" && segType(sketch, picks[1]) === "line" ? { kind: "chamferDistance", entities: [picks[0]!.id, picks[1]!.id] } : null;
  if (picks.length === 1) {
    const pick = picks[0]!;
    const seg = pick.kind === "segment" ? sketch.segments[pick.id] : undefined;
    if (seg?.type === "circle") return { kind: "diameter", entities: [pick.id] };
    if (isConic(sketch, pick)) return { kind: "conicRho", entities: [pick.id] };
    if (seg?.type === "arc") return { kind: "radius", entities: [pick.id] };
    if (seg?.type === "line") return betweenPoints(sketch, seg.a, seg.b, at);
    return null;
  }
  if (picks.length !== 2) return null;
  const [p, q] = picks as [DimensionPick, DimensionPick];
  if (segType(sketch, p) === "line" && segType(sketch, q) === "line") return { kind: "angle", entities: [p.id, q.id] };
  if (segType(sketch, p) === "arc" && q.kind === "point" && arcEnds(sketch, p).includes(q.id)) return { kind: "arcLength", entities: [p.id] };
  if (p.kind === "point" && segType(sketch, q) === "line") return { kind: "pointLineDistance", entities: [p.id, q.id] };
  if (q.kind === "point" && segType(sketch, p) === "line") return { kind: "pointLineDistance", entities: [q.id, p.id] };
  const a = pointOf(sketch, p);
  const b = pointOf(sketch, q);
  return a && b ? betweenPoints(sketch, a, b, at) : null;
}

/** Horizontal, vertical or aligned, whichever direction the placement lies off the two points. */
function betweenPoints(sketch: Sketch, a: string, b: string, at: Vec2): DimensionChoice | null {
  const pa = sketch.points[a];
  const pb = sketch.points[b];
  if (!pa || !pb || a === b) return null;
  const dx = pb.x - pa.x;
  const dy = pb.y - pa.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return null;
  const eps = 1e-9 * Math.max(1, len);
  if (Math.abs(dy) <= eps) return { kind: "horizontalDistance", entities: [a, b] };
  if (Math.abs(dx) <= eps) return { kind: "verticalDistance", entities: [a, b] };
  const ox = at[0] - (pa.x + pb.x) / 2;
  const oy = at[1] - (pa.y + pb.y) / 2;
  if (Math.hypot(ox, oy) < 1e-12) return { kind: "distance", entities: [a, b] };
  // The angle (mod 180°) between the offset and each direction a label of that kind is pushed off in.
  const off = Math.atan2(oy, ox);
  const gap = (dir: number) => {
    const d = Math.abs(((off - dir) % Math.PI) + Math.PI) % Math.PI;
    return Math.min(d, Math.PI - d);
  };
  const aligned = gap(Math.atan2(dy, dx) + Math.PI / 2);
  const horizontal = gap(Math.PI / 2); // placed above or below: a horizontal extent
  const vertical = gap(0); // placed beside: a vertical extent
  const best = Math.min(aligned, horizontal, vertical);
  if (best === aligned) return { kind: "distance", entities: [a, b] };
  return { kind: best === horizontal ? "horizontalDistance" : "verticalDistance", entities: [a, b] };
}
