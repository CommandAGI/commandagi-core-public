/**
 * THE SHAPES A SKETCH TOOL DRAWS, WITH THE CONSTRAINTS THAT MAKE THEM THAT SHAPE.
 *
 * A slot drawn as four free curves is a slot only until something pulls one end; a hexagon drawn as six free lines is
 * a hexagon only until the solver moves a vertex. Each shape here carries the relations that define it, as a CAD
 * sketcher draws them, so what is left free is exactly the shape's own size, place and turn:
 *
 *   slot      two centres, one radius: 5 degrees of freedom (each end a construction diameter square to the sides,
 *             the arcs equal, a construction centreline between the centres to dimension and to set horizontal)
 *   polygon   a centre, a size and a turn: 4 (every vertex on a construction circle, every side equal)
 *
 * Pure over the sketch; the constraints go through `insertConstraint`, the one writer (./edit.ts).
 */
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import type { Vec2 } from "../../kernel/geom";
import { insertCircle, insertConstraint, insertLine, insertPoint, insertSlot } from "./edit";

export interface SlotShape {
  /** The bottom side, the arc at `b`, the top side, the arc at `a`: the closed boundary. */
  boundary: string[];
  arcs: [string, string];
  centres: [string, string];
  /** The construction line from centre `a` to centre `b`. */
  centreline: string;
}

/** A slot from centre `a` to centre `b`, of radius `r`, held a slot. */
export function insertSlotShape(s: Sketch, a: Vec2, b: Vec2, r: number): SlotShape {
  const boundary = insertSlot(s, a, b, r);
  const [bottom, arcB, , arcA] = boundary as [string, string, string, string];
  const centreOf = (id: string) => (s.segments[id] as { center: string }).center;
  const ca = centreOf(arcA);
  const cb = centreOf(arcB);
  // Each end is a diameter through its centre, square to the sides: the sides are then tangent to the arcs. A
  // tangent constraint says the same and the solver cannot use it here: touching at a shared end point is a double
  // contact, so PlaneGCS reads the four tangencies as redundant and leaves the slot free to bend.
  const ends: string[] = [];
  for (const arc of [arcA, arcB]) {
    const a = s.segments[arc] as { center: string; start: string; end: string };
    const end = insertLine(s, a.start, a.end);
    (s.segments[end] as { construction?: boolean }).construction = true;
    insertConstraint(s, "pointOnLine", [a.center, end]);
    insertConstraint(s, "perpendicular", [end, bottom]);
    ends.push(end);
  }
  insertConstraint(s, "equal", [arcA, arcB]);
  const centreline = insertLine(s, ca, cb);
  (s.segments[centreline] as { construction?: boolean }).construction = true;
  return { boundary, arcs: [arcA, arcB], centres: [ca, cb], centreline };
}

export type PolygonMode = "inscribed" | "circumscribed" | "edge";

export interface PolygonShape {
  centre: string;
  /** The construction circle through every vertex. */
  circle: string;
  vertices: string[];
  sides: string[];
}

/**
 * A regular polygon of `sides` sides, held regular.
 *
 *   inscribed      `c` its centre, `p` a vertex
 *   circumscribed  `c` its centre, `p` the middle of a side (the circle the sides touch passes through it)
 *   edge           `c` and `p` the two ends of one side, the polygon to the left of c→p
 */
export function insertPolygonShape(s: Sketch, c: Vec2, p: Vec2, sides: number, mode: PolygonMode = "inscribed"): PolygonShape | null {
  const n = Math.max(3, Math.round(sides));
  const dx = p[0] - c[0];
  const dy = p[1] - c[1];
  const d = Math.hypot(dx, dy);
  if (d < 1e-6) return null;
  let centre: Vec2;
  let radius: number;
  let a0: number;
  if (mode === "edge") {
    // The side's middle, then the centre an apothem to its left.
    const apothem = d / (2 * Math.tan(Math.PI / n));
    centre = [(c[0] + p[0]) / 2 - (dy / d) * apothem, (c[1] + p[1]) / 2 + (dx / d) * apothem];
    radius = d / (2 * Math.sin(Math.PI / n));
    a0 = Math.atan2(c[1] - centre[1], c[0] - centre[0]);
  } else if (mode === "circumscribed") {
    centre = c;
    radius = d / Math.cos(Math.PI / n);
    a0 = Math.atan2(dy, dx) - Math.PI / n;
  } else {
    centre = c;
    radius = d;
    a0 = Math.atan2(dy, dx);
  }
  const cid = insertPoint(s, centre[0], centre[1]);
  const circle = insertCircle(s, cid, radius);
  (s.segments[circle] as { construction?: boolean }).construction = true;
  const vertices: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + (i / n) * Math.PI * 2;
    vertices.push(insertPoint(s, centre[0] + Math.cos(a) * radius, centre[1] + Math.sin(a) * radius));
  }
  const lines = vertices.map((v, i) => insertLine(s, v, vertices[(i + 1) % n]!));
  for (const v of vertices) insertConstraint(s, "pointOnCircle", [v, circle]);
  for (let i = 1; i < n; i++) insertConstraint(s, "equal", [lines[0]!, lines[i]!]);
  return { centre: cid, circle, vertices, sides: lines };
}
