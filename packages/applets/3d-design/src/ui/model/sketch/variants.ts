/**
 * THE SKETCH TOOLS' OTHER WAYS TO DRAW: a rectangle from its centre or by three points, a circle through two or three
 * points, an arc tangent to the line it continues. Each is a mode of its tool (`SKETCH_TOOLS` in operations.ts), and
 * each draws its shape with the constraints that make it that shape, as ./shapes.ts does:
 *
 *   centre rectangle   a construction diagonal with the centre point at its middle: 4 free (centre, width, height)
 *   3-point rectangle  sides square and opposite sides parallel, at any angle: 5 free (a corner, a turn, two sizes)
 *   tangent arc        its radius to the line's end square to the line, so it leaves the line smoothly
 *
 * Pure over the sketch; constraints through `insertConstraint` (./edit.ts).
 */
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import type { Vec2 } from "../../kernel/geom";
import { inferLineConstraints } from "./auto";
import { insertArc, insertCircle, insertConstraint, insertLine, insertPoint } from "./edit";

const construction = (s: Sketch, id: string): string => {
  (s.segments[id] as { construction?: boolean }).construction = true;
  return id;
};

/** Four sides from corner `a` to corner `b`, bottom then right then top then left, each horizontal or vertical. */
function axisRectangle(s: Sketch, a: Vec2, b: Vec2): { corners: string[]; sides: string[] } {
  const corners = [insertPoint(s, a[0], a[1]), insertPoint(s, b[0], a[1]), insertPoint(s, b[0], b[1]), insertPoint(s, a[0], b[1])];
  const sides = corners.map((p, i) => insertLine(s, p, corners[(i + 1) % 4]!));
  sides.forEach((id, i) => insertConstraint(s, i % 2 === 0 ? "horizontal" : "vertical", [id]));
  return { corners, sides };
}

/** A rectangle centred on `c` with a corner at `corner`; its centre a point to dimension. */
export function insertCenterRectangle(s: Sketch, c: Vec2, corner: Vec2): { centre: string; sides: string[] } | null {
  if (Math.abs(corner[0] - c[0]) < 1e-6 || Math.abs(corner[1] - c[1]) < 1e-6) return null;
  const r = axisRectangle(s, [2 * c[0] - corner[0], 2 * c[1] - corner[1]], corner);
  const centre = insertPoint(s, c[0], c[1]);
  const diagonal = construction(s, insertLine(s, r.corners[0]!, r.corners[2]!));
  insertConstraint(s, "midpoint", [centre, diagonal]);
  return { centre, sides: r.sides };
}

/** A rectangle with one side from `a` to `b` and its opposite side through the side of `c`, at any angle. */
export function insertThreePointRectangle(s: Sketch, a: Vec2, b: Vec2, c: Vec2): { sides: string[] } | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  const n: Vec2 = [-dy / len, dx / len];
  const h = (c[0] - a[0]) * n[0] + (c[1] - a[1]) * n[1];
  if (Math.abs(h) < 1e-6) return null;
  const ids = [
    insertPoint(s, a[0], a[1]),
    insertPoint(s, b[0], b[1]),
    insertPoint(s, b[0] + n[0] * h, b[1] + n[1] * h),
    insertPoint(s, a[0] + n[0] * h, a[1] + n[1] * h),
  ];
  const sides = ids.map((p, i) => insertLine(s, p, ids[(i + 1) % 4]!));
  // A side drawn level is held level, as any line the tool draws; the rest follows from the right angles.
  inferLineConstraints(s, sides[0]!);
  insertConstraint(s, "perpendicular", [sides[0]!, sides[1]!]);
  insertConstraint(s, "parallel", [sides[0]!, sides[2]!]);
  insertConstraint(s, "parallel", [sides[1]!, sides[3]!]);
  return { sides };
}

/** The circle through `a` and `b`, a diameter apart. */
export function insertTwoPointCircle(s: Sketch, a: Vec2, b: Vec2): string | null {
  const r = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
  if (r < 1e-6) return null;
  return insertCircle(s, insertPoint(s, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2), r);
}

/** The centre of the circle through three points, or null when they lie on one line. */
export function circumcentre(a: Vec2, b: Vec2, c: Vec2): Vec2 | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] ** 2 + a[1] ** 2;
  const b2 = b[0] ** 2 + b[1] ** 2;
  const c2 = c[0] ** 2 + c[1] ** 2;
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
}

/** The circle through three points. */
export function insertThreePointCircle(s: Sketch, a: Vec2, b: Vec2, c: Vec2): string | null {
  const o = circumcentre(a, b, c);
  if (!o) return null;
  return insertCircle(s, insertPoint(s, o[0], o[1]), Math.hypot(a[0] - o[0], a[1] - o[1]));
}

/**
 * The arc that leaves line `lineId` at its end point `pointId` along the line's direction and ends at `end`. Its
 * radius to that point is a construction line held square to the line. Null when the point is not an end of the line
 * or `end` lies on the line's own direction (a straight continuation is a line, not an arc).
 */
export function tangentArcGeometry(s: Sketch, lineId: string, pointId: string, end: Vec2): { centre: Vec2; ccw: boolean; radius: number } | null {
  const line = s.segments[lineId];
  if (line?.type !== "line" || (line.a !== pointId && line.b !== pointId)) return null;
  const p = s.points[pointId]!;
  const q = s.points[line.a === pointId ? line.b : line.a]!;
  const tl = Math.hypot(p.x - q.x, p.y - q.y);
  if (tl < 1e-9) return null;
  const t: Vec2 = [(p.x - q.x) / tl, (p.y - q.y) / tl];
  const left: Vec2 = [-t[1], t[0]];
  const d: Vec2 = [end[0] - p.x, end[1] - p.y];
  const side = d[0] * left[0] + d[1] * left[1];
  if (Math.abs(side) < 1e-9) return null;
  const radius = (d[0] ** 2 + d[1] ** 2) / (2 * Math.abs(side));
  const n: Vec2 = side > 0 ? left : [-left[0], -left[1]];
  return { centre: [p.x + n[0] * radius, p.y + n[1] * radius], ccw: side > 0, radius };
}

export function insertTangentArc(s: Sketch, lineId: string, pointId: string, end: Vec2): { arc: string; end: string } | null {
  const g = tangentArcGeometry(s, lineId, pointId, end);
  if (!g) return null;
  const c = insertPoint(s, g.centre[0], g.centre[1]);
  const e = insertPoint(s, end[0], end[1]);
  // An arc runs counter-clockwise from its start: turning left it starts at the line, turning right it ends there.
  const arc = g.ccw ? insertArc(s, c, pointId, e, g.radius) : insertArc(s, c, e, pointId, g.radius);
  const radius = construction(s, insertLine(s, c, pointId));
  insertConstraint(s, "perpendicular", [lineId, radius]);
  return { arc, end: e };
}
