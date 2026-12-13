/** Analytic circle construction through three ordered points. No domain or persisted geometry. */
import type { Vec2 } from "../2d/geometry.js";
import {
  refuse,
  type GeometryRefusal,
  type GeometryOperatorDef,
  type GeometryImplementation,
} from "./index.js";
import { chainValue, type Chain } from "./values.js";

/** The middle point is a chain vertex, so consumers can attach there without flattening the arc.
 * Translation and normalization keep the circumcircle determinant independent of coordinate origin
 * and units. Collinearity within floating-point conditioning is refused, never replaced by chords.
 */
export function arcThroughThreePoints(points: readonly Vec2[]): Chain | GeometryRefusal {
  if (points.length !== 3)
    return refuse("arc-needs-three-points", "A circular arc needs exactly three ordered points.");
  if (!points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))
    return refuse("arc-points-not-finite", "Circular arc coordinates must be finite.");
  const [a, b, c] = points as readonly [Vec2, Vec2, Vec2];
  const bx = b.x - a.x,
    by = b.y - a.y,
    cx = c.x - a.x,
    cy = c.y - a.y;
  const scale = Math.max(Math.abs(bx), Math.abs(by), Math.abs(cx), Math.abs(cy));
  if (!(scale > 0) || !Number.isFinite(scale))
    return refuse("arc-degenerate", "The three points do not define a finite circle.");
  const x = bx / scale,
    y = by / scale,
    u = cx / scale,
    v = cy / scale;
  const cross = x * v - y * u;
  if (
    Math.abs(cross) <= 64 * Number.EPSILON * Math.hypot(x, y) * Math.hypot(u, v) ||
    Math.hypot(x - u, y - v) === 0
  )
    return refuse(
      "arc-degenerate",
      "Coincident or collinear points do not define a stable circular arc.",
    );
  const bb = x * x + y * y,
    cc = u * u + v * v;
  const ox = (bb * v - cc * y) / (2 * cross),
    oy = (x * cc - u * bb) / (2 * cross);
  const center = { x: a.x + ox * scale, y: a.y + oy * scale };
  const radius = Math.hypot(ox, oy) * scale;
  if (![center.x, center.y, radius].every(Number.isFinite) || !(radius > 0))
    return refuse("arc-degenerate", "The three points do not define a finite circle.");
  const ccw = cross > 0;
  return {
    closed: false,
    segments: [
      { kind: "arc", from: a, to: b, center, radius, ccw },
      { kind: "arc", from: b, to: c, center, radius, ccw },
    ],
  };
}

export const arcThroughThreePointsOperator: GeometryOperatorDef = {
  id: "arcThroughThreePoints",
  summary: "Construct a circular arc through three ordered points.",
  consumes: "0D",
  produces: "1D",
  params: {},
  intrinsicallyDeterministic: true,
};
export const arcThroughThreePointsImplementation: GeometryImplementation = {
  id: "graphics/arc-through-three-points",
  operator: "arcThroughThreePoints",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  expectedError: { metric: "exact-construction", value: 0 },
  cost: { fixedMs: 0.003, perVertexMs: 0 },
  run(input) {
    if (input.dim !== "0D")
      return refuse("wrong-rung", `arcThroughThreePoints consumes 0D, got ${input.dim}`);
    const arc = arcThroughThreePoints(input.points);
    return "kind" in arc ? arc : { kind: "value", value: chainValue(arc) };
  },
};
