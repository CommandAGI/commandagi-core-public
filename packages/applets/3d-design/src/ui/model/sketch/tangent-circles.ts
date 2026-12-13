/**
 * CIRCLES TANGENT TO LINES: the circle tool's 2-tangent and 3-tangent ways to draw.
 *
 *   2-tangent  two lines, then a point: the circle touching both lines whose centre is that point brought onto the
 *              bisector of the angle the point lies in (the side of each line it is on), its radius the centre's
 *              distance to the lines. One freedom is left: how far along the bisector it sits.
 *   3-tangent  three lines: of the circles touching all three (a triangle's incircle and its three excircles), the one
 *              whose touching points lie nearest where the lines were clicked. It has no freedom left of its own.
 *
 * The lines are taken as their infinite lines, as a tangency constraint takes them. Each circle is written with a
 * `tangent` constraint to each line, so it stays tangent when the lines move. Pure over the sketch.
 */
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import type { Vec2 } from "../../kernel/geom";
import { insertCircle, insertConstraint, insertPoint } from "./edit";

/** A line as its unit normal `n` and offset `c`: its signed distance is `n·p − c` (positive to the left of a→b). */
interface Normal {
  n: Vec2;
  c: number;
}

function normalOf(a: Vec2, b: Vec2): Normal | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy);
  if (l < 1e-12) return null;
  const n: Vec2 = [-dy / l, dx / l];
  return { n, c: n[0] * a[0] + n[1] * a[1] };
}

const dist = (l: Normal, p: Vec2) => l.n[0] * p[0] + l.n[1] * p[1] - l.c;

export interface TangentCircle {
  centre: Vec2;
  radius: number;
}

/** The circle tangent to the lines a1–b1 and a2–b2 nearest `p`, centred on the bisector of the angle `p` is in. */
export function twoTangentCircle(l1: [Vec2, Vec2], l2: [Vec2, Vec2], p: Vec2): TangentCircle | null {
  const n1 = normalOf(...l1);
  const n2 = normalOf(...l2);
  if (!n1 || !n2) return null;
  const s1 = Math.sign(dist(n1, p));
  const s2 = Math.sign(dist(n2, p));
  if (!s1 || !s2) return null;
  // The centres equidistant on the point's side of each: (n1/s1 − n2/s2)·C = c1/s1 − c2/s2.
  const g: Vec2 = [n1.n[0] / s1 - n2.n[0] / s2, n1.n[1] / s1 - n2.n[1] / s2];
  const h = n1.c / s1 - n2.c / s2;
  const gg = g[0] ** 2 + g[1] ** 2;
  if (gg < 1e-18) return null;
  const k = (g[0] * p[0] + g[1] * p[1] - h) / gg;
  const centre: Vec2 = [p[0] - g[0] * k, p[1] - g[1] * k];
  const radius = dist(n1, centre) / s1;
  return radius > 1e-9 ? { centre, radius } : null;
}

/** Every circle tangent to all three lines (none when two are parallel and the third does not cross them). */
export function threeTangentCircles(lines: [[Vec2, Vec2], [Vec2, Vec2], [Vec2, Vec2]]): TangentCircle[] {
  const ns = lines.map((l) => normalOf(...l));
  if (ns.some((n) => !n)) return [];
  const [a, b, c] = ns as Normal[];
  const out: TangentCircle[] = [];
  for (const s of [
    [1, 1, 1],
    [1, 1, -1],
    [1, -1, 1],
    [-1, 1, 1],
  ]) {
    // n_i · C − s_i r = c_i, by Cramer's rule (the sign flip of all three is the same circle).
    const m = [
      [a!.n[0], a!.n[1], -s[0]!],
      [b!.n[0], b!.n[1], -s[1]!],
      [c!.n[0], c!.n[1], -s[2]!],
    ];
    const rhs = [a!.c, b!.c, c!.c];
    const det3 = (q: number[][]) =>
      q[0]![0]! * (q[1]![1]! * q[2]![2]! - q[1]![2]! * q[2]![1]!) -
      q[0]![1]! * (q[1]![0]! * q[2]![2]! - q[1]![2]! * q[2]![0]!) +
      q[0]![2]! * (q[1]![0]! * q[2]![1]! - q[1]![1]! * q[2]![0]!);
    const d = det3(m);
    if (Math.abs(d) < 1e-12) continue;
    const col = (j: number) => m.map((row, i) => row.map((v, k) => (k === j ? rhs[i]! : v)));
    const x = det3(col(0)) / d;
    const y = det3(col(1)) / d;
    let r = det3(col(2)) / d;
    if (Math.abs(r) < 1e-9) continue;
    r = Math.abs(r);
    if (!out.some((o) => Math.hypot(o.centre[0] - x, o.centre[1] - y) < 1e-9)) out.push({ centre: [x, y], radius: r });
  }
  return out;
}

/** Of the circles tangent to three lines, the one whose touching points lie nearest the three clicks. */
export function threeTangentCircle(lines: [[Vec2, Vec2], [Vec2, Vec2], [Vec2, Vec2]], clicks: readonly Vec2[]): TangentCircle | null {
  const ns = lines.map((l) => normalOf(...l)!);
  let best: TangentCircle | null = null;
  let bestCost = Infinity;
  for (const circle of threeTangentCircles(lines)) {
    let cost = 0;
    ns.forEach((n, i) => {
      const d = dist(n, circle.centre);
      const foot: Vec2 = [circle.centre[0] - d * n.n[0], circle.centre[1] - d * n.n[1]];
      const click = clicks[i] ?? foot;
      cost += Math.hypot(foot[0] - click[0], foot[1] - click[1]);
    });
    if (cost < bestCost) {
      bestCost = cost;
      best = circle;
    }
  }
  return best;
}

/** The ends of a sketch line, or null. */
export function lineEnds(s: Sketch, id: string): [Vec2, Vec2] | null {
  const g = s.segments[id];
  if (g?.type !== "line") return null;
  const a = s.points[g.a];
  const b = s.points[g.b];
  return a && b ? [[a.x, a.y], [b.x, b.y]] : null;
}

/** The circle written into the sketch, held tangent to each line. */
export function insertTangentCircle(s: Sketch, circle: TangentCircle, lineIds: readonly string[]): string {
  const id = insertCircle(s, insertPoint(s, circle.centre[0], circle.centre[1]), circle.radius);
  for (const line of lineIds) insertConstraint(s, "tangent", [line, id]);
  return id;
}
