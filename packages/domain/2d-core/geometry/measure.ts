/**
 * FAMILY 7 — MEASUREMENT. `length` (1D → scalar), `area` (2D → scalar), `centroid` (2D → 0D) and
 * `bbox` (2D → 2D). All class A, all closed forms: nothing here flattens, iterates or samples.
 *
 * ── `length`, and the reason the centreline is its own value ──────────────────────────────────────
 *
 * A consumer that wanted "how long is this run" from an OUTLINE would have to halve a perimeter and
 * subtract the caps, which is wrong at every corner and hopeless once the chain has arcs. Keeping the
 * centreline as a value makes the question a one-liner and makes it exact.
 *
 * ── `area` / `centroid` / `bbox`, and the ONE shoelace ────────────────────────────────────────────
 *
 * Before this file there were five signed-area loops in the tree that a 2D region passes through —
 * `sketch/regions.ts`, app-eda's `clipper.ts`, `zone-fill.ts`, `geometry.ts` and `board-3d-bridge.ts` —
 * two different algebraic spellings of the same sum, and no two answering "what does a hole mean" the
 * same way (most answered it by not asking). {@link ringSignedArea} is the one now; the others call
 * it. `bbox` does not even get its own arithmetic: it is `2d/geometry.ts`'s `rectFromPoints`, the
 * bounds routine every Scene2D node already uses.
 *
 * ── WHAT A REGION'S AREA MEANS ────────────────────────────────────────────────────────────────────
 *
 * `values.ts`: "Outer and hole loops are distinguished by winding, not by field." So a point is inside
 * a region iff its WINDING NUMBER is non-zero — the nonzero rule, which is also what every polygon
 * kernel here emits. For rings whose boundaries do not cross (nested or disjoint — every well-formed
 * region, and every kernel output), the winding number is constant on each CELL between a ring and its
 * immediate children, and equals the sum of the orientations of the rings enclosing it. So the area is
 * EXACT by construction: `Σ_i |A_i| · (filled_i − filled_parent(i))`.
 *
 * `|Σ signed areas|`, the one-liner, is right only when every outer shares one winding. A region of
 * two disjoint squares wound opposite ways has area 2 under the nonzero rule and 0 under the one-liner;
 * a square with a SAME-wound square inside it is not holed at all (winding 2 is still inside), which an
 * even-odd nesting rule gets wrong the other way. Both are tested against hand-derived answers.
 *
 * Rings that CROSS are refused rather than measured: the cell argument needs them not to, and a
 * self-overlapping boundary's area is a question with more than one reasonable answer.
 */

import { type Vec2, distanceToSegment, rectFromPoints } from "../2d/geometry.js";
import {
  type GeometryValue,
  type Region,
  type Ring,
  chainLength,
  points,
  regionValue,
  scalarValue,
  segmentsProperlyIntersect,
} from "./values.js";
import { type GeometryImplementation, type GeometryOperatorDef, refuse } from "./index.js";

/* ── length ──────────────────────────────────────────────────────────────────────────────────────── */

export const lengthOperator: GeometryOperatorDef = {
  id: "length",
  summary: "The arc length of a chain.",
  consumes: "1D",
  produces: "scalar",
  params: {},
  intrinsicallyDeterministic: true,
};

export const lengthImplementation: GeometryImplementation = {
  id: "graphics/length-exact",
  operator: "length",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  // Closed form: a line's length is its hypotenuse and an arc's is `r·θ`. No flattening, so nothing
  // to calibrate against.
  expectedError: { metric: "exact-closed-form", value: 0 },
  cost: { fixedMs: 0.001, perVertexMs: 0.0002 },
  run(input) {
    if (input.dim !== "1D") return refuse("wrong-rung", `length consumes a 1D chain, got ${input.dim}`);
    return { kind: "value", value: scalarValue(chainLength(input.chain)) as GeometryValue };
  },
};

/* ── the ring primitives ─────────────────────────────────────────────────────────────────────────── */

/**
 * Signed area of one closed ring — positive when counter-clockwise in the atan2 sense (increasing
 * angle), whichever way the containing coordinate system points its Y axis. The ring is implicitly
 * closed; do not repeat the first vertex (a repeat adds a zero term and is harmless).
 *
 * Summed about the FIRST VERTEX rather than the origin: `x_i·y_j − x_j·y_i` about the origin cancels
 * catastrophically for a small ring far from it (a 1 mm pad at 10⁶ units loses about twelve digits),
 * and translation leaves the true area unchanged.
 */
export function ringSignedArea(ring: Ring): number {
  const n = ring.length;
  if (n < 3) return 0;
  const o = ring[0]!;
  let twice = 0;
  for (let i = 1; i + 1 < n; i++) {
    const p = ring[i]!;
    const q = ring[i + 1]!;
    twice += (p.x - o.x) * (q.y - o.y) - (q.x - o.x) * (p.y - o.y);
  }
  return twice / 2;
}

/** Unsigned area of one closed ring. */
export function ringArea(ring: Ring): number {
  return Math.abs(ringSignedArea(ring));
}

/** Area and first moments of one ring, both SIGNED by its winding. Centroid = (mx, my) / area. */
function ringMoments(ring: Ring): { area: number; mx: number; my: number } {
  const n = ring.length;
  if (n < 3) return { area: 0, mx: 0, my: 0 };
  const o = ring[0]!;
  let twice = 0;
  let sx = 0;
  let sy = 0;
  // Fan triangulation about the first vertex: each triangle (o, p, q) has signed area c/2 and centroid
  // (o + p + q)/3, so relative to o its moment is c/2 · (p + q)/3.
  for (let i = 1; i + 1 < n; i++) {
    const px = ring[i]!.x - o.x;
    const py = ring[i]!.y - o.y;
    const qx = ring[i + 1]!.x - o.x;
    const qy = ring[i + 1]!.y - o.y;
    const c = px * qy - qx * py;
    twice += c;
    sx += c * (px + qx);
    sy += c * (py + qy);
  }
  const area = twice / 2;
  return { area, mx: sx / 6 + o.x * area, my: sy / 6 + o.y * area };
}

/** Point-in-ring by crossing number. Boundary points are handled by the caller, never guessed here. */
function insideRing(p: Vec2, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function onBoundary(p: Vec2, ring: Ring, eps: number): boolean {
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if (distanceToSegment(p, ring[j]!, ring[i]!) <= eps) return true;
  }
  return false;
}

/** Does any edge of the region properly cross any other (its own ring's included)? Sweep over min-x. */
function regionCrosses(region: Region): boolean {
  type Edge = { a: Vec2; b: Vec2; x0: number; x1: number; y0: number; y1: number };
  const edges: Edge[] = [];
  for (const ring of region.rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      edges.push({
        a,
        b,
        x0: Math.min(a.x, b.x),
        x1: Math.max(a.x, b.x),
        y0: Math.min(a.y, b.y),
        y1: Math.max(a.y, b.y),
      });
    }
  }
  edges.sort((e, f) => e.x0 - f.x0);
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!;
    for (let j = i + 1; j < edges.length && edges[j]!.x0 <= e.x1; j++) {
      const f = edges[j]!;
      if (f.y0 > e.y1 || f.y1 < e.y0) continue;
      if (segmentsProperlyIntersect(e.a, e.b, f.a, f.b)) return true;
    }
  }
  return false;
}

/**
 * Area and first moments of a region under the nonzero rule, exact for non-crossing rings.
 * `null` when two boundaries cross — the caller refuses; nothing here guesses.
 */
function regionMoments(region: Region): { area: number; mx: number; my: number } | null {
  if (regionCrosses(region)) return null;
  const rings = region.rings.filter((r) => r.length >= 3);
  const m = rings.map(ringMoments);
  const all = rings.flat();
  const r = rectFromPoints(all);
  const eps = 1e-9 * Math.max(Math.hypot(r.width, r.height), Number.MIN_VALUE);
  // Largest first, so every candidate parent of a ring has already been placed.
  const order = rings.map((_, i) => i).filter((i) => m[i]!.area !== 0);
  order.sort((i, j) => Math.abs(m[j]!.area) - Math.abs(m[i]!.area));
  const winding = new Map<number, number>();
  const filled = (i: number | undefined): number => (i === undefined ? 0 : winding.get(i)! !== 0 ? 1 : 0);
  let area = 0;
  let mx = 0;
  let my = 0;
  for (let k = 0; k < order.length; k++) {
    const i = order[k]!;
    const ring = rings[i]!;
    // The IMMEDIATE parent is the smallest already-placed ring containing this one. A vertex lying on
    // the candidate's boundary says nothing either way, so the first vertex clear of it decides.
    let parent: number | undefined;
    for (let c = k - 1; c >= 0 && parent === undefined; c--) {
      const j = order[c]!;
      const probe = ring.find((p) => !onBoundary(p, rings[j]!, eps));
      if (probe && insideRing(probe, rings[j]!)) parent = j;
    }
    const w = (parent === undefined ? 0 : winding.get(parent)!) + Math.sign(m[i]!.area);
    winding.set(i, w);
    const delta = filled(i) - filled(parent);
    if (delta === 0) continue;
    const s = Math.sign(m[i]!.area);
    area += delta * s * m[i]!.area;
    mx += delta * s * m[i]!.mx;
    my += delta * s * m[i]!.my;
  }
  return { area, mx, my };
}

/* ── area / centroid / bbox ──────────────────────────────────────────────────────────────────────── */

export const areaOperator: GeometryOperatorDef = {
  id: "area",
  summary: "The area a region covers, holes excluded.",
  consumes: "2D",
  produces: "scalar",
  params: {},
  intrinsicallyDeterministic: true,
};

export const centroidOperator: GeometryOperatorDef = {
  id: "centroid",
  summary: "The centre of area of a region, holes excluded.",
  consumes: "2D",
  produces: "0D",
  params: {},
  intrinsicallyDeterministic: true,
};

export const bboxOperator: GeometryOperatorDef = {
  id: "bbox",
  summary: "The axis-aligned rectangle enclosing a region.",
  consumes: "2D",
  // A RECTANGLE REGION, not two points: a bounds that stays on the 2D rung composes with `boolean`
  // and `outset` (a keep-out around a selection is `outset(bbox(x), d)`), where a min/max pair would
  // need converting back first.
  produces: "2D",
  params: {},
  intrinsicallyDeterministic: true,
};

const CROSSING =
  "two of this region's boundaries cross, so its cells — and therefore which parts are inside — are not defined by winding alone. Resolve it with `boolean` (union) first";

export const areaImplementation: GeometryImplementation = {
  id: "graphics/area-exact",
  operator: "area",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  // Closed form over straight rings (a region's rings are polylines), exact up to floating point.
  expectedError: { metric: "exact-closed-form", value: 0 },
  cost: { fixedMs: 0.001, perVertexMs: 0.001 },
  run(input) {
    if (input.dim !== "2D") return refuse("wrong-rung", `area consumes a 2D region, got ${input.dim}`);
    const m = regionMoments(input.region);
    if (!m) return refuse("region-crosses-itself", CROSSING);
    return { kind: "value", value: scalarValue(m.area) as GeometryValue };
  },
};

export const centroidImplementation: GeometryImplementation = {
  id: "graphics/centroid-exact",
  operator: "centroid",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  expectedError: { metric: "exact-closed-form", value: 0 },
  cost: { fixedMs: 0.001, perVertexMs: 0.001 },
  run(input) {
    if (input.dim !== "2D") return refuse("wrong-rung", `centroid consumes a 2D region, got ${input.dim}`);
    const m = regionMoments(input.region);
    if (!m) return refuse("region-crosses-itself", CROSSING);
    if (!(m.area > 0)) {
      return refuse("zero-area", "a region that covers no area has no centre of area — not the origin, not its first vertex");
    }
    return { kind: "value", value: points([{ x: m.mx / m.area, y: m.my / m.area }]) as GeometryValue };
  },
};

export const bboxImplementation: GeometryImplementation = {
  id: "graphics/bbox-exact",
  operator: "bbox",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  expectedError: { metric: "exact-closed-form", value: 0 },
  cost: { fixedMs: 0.001, perVertexMs: 0.0002 },
  run(input) {
    if (input.dim !== "2D") return refuse("wrong-rung", `bbox consumes a 2D region, got ${input.dim}`);
    const all = input.region.rings.flat();
    if (all.length === 0) return refuse("empty-region", "an empty region has no bounds — not a zero rectangle at the origin");
    const r = rectFromPoints(all);
    const ring: Vec2[] = [
      { x: r.x, y: r.y },
      { x: r.x + r.width, y: r.y },
      { x: r.x + r.width, y: r.y + r.height },
      { x: r.x, y: r.y + r.height },
    ];
    return { kind: "value", value: regionValue({ rings: [ring] }) as GeometryValue };
  },
};
