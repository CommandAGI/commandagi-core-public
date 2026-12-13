/**
 * 2D GEOMETRY — paths, transforms, bounds, stroke expansion, hit testing.
 *
 * Every domain in this repo had its own copy of some of this: Draw's `matOf`/`flattenSubpath`, EDA's
 * `pcb-bbox`/coordinate helpers, the node editor's hit testing, Decks' box arithmetic, the 3D viewport's
 * UV mapping. They agreed on nothing, including which way a positive rotation goes.
 *
 * The convention here, stated once: a `Mat2D` is `[a, b, c, d, e, f]` meaning
 *
 *     | a  c  e |
 *     | b  d  f |
 *     | 0  0  1 |
 *
 * — the same order Canvas2D's `setTransform`, SVG's `matrix()` and PDF's `cm` all use, so a matrix
 * crosses every backend boundary without being re-derived. Y grows DOWNWARD and a positive rotation
 * turns from +x toward +y (clockwise on screen), which is what every one of those APIs also does.
 */

import type { PixelRect } from "../image/region.js";

export interface Vec2 {
  x: number;
  y: number;
}

export const vec = (x: number, y: number): Vec2 => ({ x, y });

// ── affine transforms ─────────────────────────────────────────────────────────────────────────────

export type Mat2D = readonly [number, number, number, number, number, number];

export const IDENTITY: Mat2D = [1, 0, 0, 1, 0, 0];

/** `a` then `b` — i.e. `multiply(parent, child)` maps child space into parent space. */
export function multiply(a: Mat2D, b: Mat2D): Mat2D {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

export function invert(m: Mat2D): Mat2D | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!det || !Number.isFinite(det)) return null;
  const id = 1 / det;
  return [
    m[3] * id,
    -m[1] * id,
    -m[2] * id,
    m[0] * id,
    (m[2] * m[5] - m[3] * m[4]) * id,
    (m[1] * m[4] - m[0] * m[5]) * id,
  ];
}

export function applyPoint(m: Mat2D, p: Vec2): Vec2 {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** A direction, not a position — the translation is not applied. */
export function applyVector(m: Mat2D, v: Vec2): Vec2 {
  return { x: m[0] * v.x + m[2] * v.y, y: m[1] * v.x + m[3] * v.y };
}

export const translation = (x: number, y: number): Mat2D => [1, 0, 0, 1, x, y];
export const scaling = (sx: number, sy = sx): Mat2D => [sx, 0, 0, sy, 0, 0];
export function rotation(radians: number): Mat2D {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  return [c, s, -s, c, 0, 0];
}

/** Translate, then rotate, then scale — the order every editor's "transform" fields mean. */
export function fromTRS(t: {
  x?: number;
  y?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
}): Mat2D {
  const r = t.rotation ?? 0;
  const sx = t.scaleX ?? 1;
  const sy = t.scaleY ?? 1;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c * sx, s * sx, -s * sy, c * sy, t.x ?? 0, t.y ?? 0];
}

export interface Decomposed {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
}

/** QR decomposition of the linear part — what a properties panel shows for a transformed object. */
export function decompose(m: Mat2D): Decomposed {
  const [a, b, c, d, e, f] = m;
  const scaleX = Math.hypot(a, b);
  const rot = Math.atan2(b, a);
  const denom = scaleX || 1;
  const skew = (a * c + b * d) / (denom * denom);
  const scaleY = Math.hypot(c - a * skew, d - b * skew);
  return { x: e, y: f, rotation: rot, scaleX, scaleY, skewX: Math.atan(skew) };
}

/** The largest scale factor the matrix applies — what a flattening tolerance must be measured against. */
export function maxScale(m: Mat2D): number {
  return Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));
}

// ── rectangles (float; the integer pixel kind is `image/region`) ──────────────────────────────────

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const EMPTY: Rect = { x: 0, y: 0, width: 0, height: 0 };

export function isEmpty(r: Rect): boolean {
  return !(r.width > 0) || !(r.height > 0);
}

export function rectFromPoints(points: readonly Vec2[]): Rect {
  if (!points.length) return EMPTY;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function unionRects(a: Rect | null, b: Rect | null): Rect | null {
  if (!a || isEmpty(a)) return b;
  if (!b || isEmpty(b)) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

export function intersectRects(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.width, b.x + b.width) - x;
  const h = Math.min(a.y + a.height, b.y + b.height) - y;
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : EMPTY;
}

export function containsPoint(r: Rect, p: Vec2): boolean {
  return p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height;
}

export function inflate(r: Rect, n: number): Rect {
  return { x: r.x - n, y: r.y - n, width: r.width + 2 * n, height: r.height + 2 * n };
}

/** The AABB of a transformed rect (all four corners, not just two — a rotated box needs all of them). */
export function transformRect(m: Mat2D, r: Rect): Rect {
  return rectFromPoints([
    applyPoint(m, { x: r.x, y: r.y }),
    applyPoint(m, { x: r.x + r.width, y: r.y }),
    applyPoint(m, { x: r.x, y: r.y + r.height }),
    applyPoint(m, { x: r.x + r.width, y: r.y + r.height }),
  ]);
}

/** The smallest whole-pixel region containing a float rect — the bridge to `image/region`. */
export function enclosingPixelRect(r: Rect): PixelRect {
  if (isEmpty(r)) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  return {
    x0: Math.floor(r.x),
    y0: Math.floor(r.y),
    x1: Math.ceil(r.x + r.width),
    y1: Math.ceil(r.y + r.height),
  };
}

export function rectFromPixelRect(r: PixelRect): Rect {
  return { x: r.x0, y: r.y0, width: r.x1 - r.x0, height: r.y1 - r.y0 };
}

// ── paths ─────────────────────────────────────────────────────────────────────────────────────────

/** One segment to `to`; a cubic when both handles are present, otherwise a line. */
export interface PathSegment {
  to: Vec2;
  c1?: Vec2;
  c2?: Vec2;
}

export interface SubPath {
  start: Vec2;
  segments: PathSegment[];
  closed?: boolean;
}

export interface Path {
  subpaths: SubPath[];
}

export type FillRule = "nonzero" | "evenodd";

export const emptyPath = (): Path => ({ subpaths: [] });

export function pathFromRect(r: Rect): Path {
  return {
    subpaths: [
      {
        start: { x: r.x, y: r.y },
        segments: [
          { to: { x: r.x + r.width, y: r.y } },
          { to: { x: r.x + r.width, y: r.y + r.height } },
          { to: { x: r.x, y: r.y + r.height } },
        ],
        closed: true,
      },
    ],
  };
}

/** The magic constant that makes four cubics a circle to within 0.02%. */
const KAPPA = 0.5522847498307936;

/**
 * A QUADRATIC segment, as the cubic a `Path` holds — by exact degree elevation, never by sampling.
 *
 * `P +/- 2/3(Q-P)` is the identity, so the two curves are the same curve rather than an approximation
 * of one. Third place this is needed (the SVG path parser and the TrueType glyph reader are the other
 * two) and the first where a domain had written it out by hand: a chart bowing a link toward the
 * centre of a chord diagram is doing exactly what a `Q` command does.
 */
export function quadSegment(from: Vec2, control: Vec2, to: Vec2): PathSegment {
  return {
    c1: { x: from.x + (2 / 3) * (control.x - from.x), y: from.y + (2 / 3) * (control.y - from.y) },
    c2: { x: to.x + (2 / 3) * (control.x - to.x), y: to.y + (2 / 3) * (control.y - to.y) },
    to,
  };
}

/**
 * A CIRCULAR ARC from `a0` to `a1` (signed sweep, radians) as cubic segments, continuing from the
 * point already at `a0` — so the caller has moved or drawn there.
 *
 * Split into at most quarter turns with the standard `k = 4/3 tan(theta/4)` handle length, which holds
 * the error under about 0.02% of the radius. A cubic cannot represent a circle exactly and this is the
 * bound at which that stops mattering for anything a viewer will look at.
 *
 * `pathFromEllipse` draws a WHOLE ellipse and the SVG path parser converts an ENDPOINT-parameterised
 * `A` command; neither serves a caller that has a centre, a radius and two angles, which is every
 * ring, gauge, pie and dial. Each of them was converting to cubics by hand.
 */
export function arcSegments(
  cx: number,
  cy: number,
  r: number,
  a0: number,
  a1: number,
): PathSegment[] {
  const sweep = a1 - a0;
  if (!Number.isFinite(sweep) || sweep === 0) return [];
  const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  const step = sweep / pieces;
  const k = (4 / 3) * Math.tan(step / 4);
  const out: PathSegment[] = [];
  let a = a0;
  for (let i = 0; i < pieces; i++) {
    const b = a + step;
    const p0 = { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
    const p1 = { x: cx + r * Math.cos(b), y: cy + r * Math.sin(b) };
    out.push({
      c1: { x: p0.x - k * r * Math.sin(a), y: p0.y + k * r * Math.cos(a) },
      c2: { x: p1.x + k * r * Math.sin(b), y: p1.y - k * r * Math.cos(b) },
      to: p1,
    });
    a = b;
  }
  return out;
}

export function pathFromEllipse(cx: number, cy: number, rx: number, ry: number): Path {
  const ox = rx * KAPPA;
  const oy = ry * KAPPA;
  return {
    subpaths: [
      {
        start: { x: cx - rx, y: cy },
        segments: [
          { c1: { x: cx - rx, y: cy - oy }, c2: { x: cx - ox, y: cy - ry }, to: { x: cx, y: cy - ry } },
          { c1: { x: cx + ox, y: cy - ry }, c2: { x: cx + rx, y: cy - oy }, to: { x: cx + rx, y: cy } },
          { c1: { x: cx + rx, y: cy + oy }, c2: { x: cx + ox, y: cy + ry }, to: { x: cx, y: cy + ry } },
          { c1: { x: cx - ox, y: cy + ry }, c2: { x: cx - rx, y: cy + oy }, to: { x: cx - rx, y: cy } },
        ],
        closed: true,
      },
    ],
  };
}

export function pathFromRoundRect(r: Rect, radius: number): Path {
  const rad = Math.max(0, Math.min(radius, Math.min(r.width, r.height) / 2));
  if (rad <= 0) return pathFromRect(r);
  const k = rad * KAPPA;
  const { x, y, width: w, height: h } = r;
  return {
    subpaths: [
      {
        start: { x: x + rad, y },
        segments: [
          { to: { x: x + w - rad, y } },
          { c1: { x: x + w - rad + k, y }, c2: { x: x + w, y: y + rad - k }, to: { x: x + w, y: y + rad } },
          { to: { x: x + w, y: y + h - rad } },
          { c1: { x: x + w, y: y + h - rad + k }, c2: { x: x + w - rad + k, y: y + h }, to: { x: x + w - rad, y: y + h } },
          { to: { x: x + rad, y: y + h } },
          { c1: { x: x + rad - k, y: y + h }, c2: { x, y: y + h - rad + k }, to: { x, y: y + h - rad } },
          { to: { x, y: y + rad } },
          { c1: { x, y: y + rad - k }, c2: { x: x + rad - k, y }, to: { x: x + rad, y } },
        ],
        closed: true,
      },
    ],
  };
}

export function pathFromPolygon(points: readonly Vec2[], closed = true): Path {
  if (points.length < 2) return emptyPath();
  return {
    subpaths: [
      { start: points[0]!, segments: points.slice(1).map((to) => ({ to })), closed },
    ],
  };
}

export function transformPath(m: Mat2D, path: Path): Path {
  return {
    subpaths: path.subpaths.map((sp) => ({
      start: applyPoint(m, sp.start),
      closed: sp.closed,
      segments: sp.segments.map((s) => ({
        to: applyPoint(m, s.to),
        ...(s.c1 ? { c1: applyPoint(m, s.c1) } : {}),
        ...(s.c2 ? { c2: applyPoint(m, s.c2) } : {}),
      })),
    })),
  };
}

function cubicAt(p0: Vec2, c1: Vec2, c2: Vec2, p1: Vec2, t: number): Vec2 {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * c1.x + c * c2.x + d * p1.x,
    y: a * p0.y + b * c1.y + c * c2.y + d * p1.y,
  };
}

/**
 * Adaptive flattening: subdivide until the curve is within `tolerance` of its chord. The step count
 * comes from the control polygon's deviation, so a nearly-straight curve costs 1 segment and a tight
 * loop costs as many as it needs — a fixed 12 or 16 steps (what Draw used, twice, with two different
 * constants) is simultaneously too many for the first and too few for the second.
 */
export function flattenSubPath(sp: SubPath, tolerance = 0.25): Vec2[] {
  const out: Vec2[] = [sp.start];
  let prev = sp.start;
  for (const seg of sp.segments) {
    if (seg.c1 && seg.c2) {
      const dev =
        Math.max(
          Math.hypot(seg.c1.x - prev.x, seg.c1.y - prev.y),
          Math.hypot(seg.c2.x - seg.to.x, seg.c2.y - seg.to.y),
        ) + Math.hypot(seg.to.x - prev.x, seg.to.y - prev.y);
      const steps = Math.max(1, Math.min(128, Math.ceil(Math.sqrt(dev / Math.max(1e-6, tolerance)))));
      for (let i = 1; i <= steps; i++) out.push(cubicAt(prev, seg.c1, seg.c2, seg.to, i / steps));
    } else {
      out.push(seg.to);
    }
    prev = seg.to;
  }
  if (sp.closed && out.length > 1) {
    const first = out[0]!;
    const last = out[out.length - 1]!;
    if (first.x !== last.x || first.y !== last.y) out.push(first);
  }
  return out;
}

export function flattenPath(path: Path, tolerance = 0.25): Vec2[][] {
  return path.subpaths.map((sp) => flattenSubPath(sp, tolerance));
}

/** Real cubic extrema, not the control polygon's hull — the difference is visible on any curved shape. */
function cubicExtremaBounds(p0: Vec2, c1: Vec2, c2: Vec2, p1: Vec2): Vec2[] {
  const pts: Vec2[] = [p0, p1];
  for (const axis of ["x", "y"] as const) {
    const a = -p0[axis] + 3 * c1[axis] - 3 * c2[axis] + p1[axis];
    const b = 2 * (p0[axis] - 2 * c1[axis] + c2[axis]);
    const c = c1[axis] - p0[axis];
    const roots: number[] = [];
    if (Math.abs(a) < 1e-12) {
      if (Math.abs(b) > 1e-12) roots.push(-c / b);
    } else {
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const s = Math.sqrt(disc);
        roots.push((-b + s) / (2 * a), (-b - s) / (2 * a));
      }
    }
    for (const t of roots) if (t > 0 && t < 1) pts.push(cubicAt(p0, c1, c2, p1, t));
  }
  return pts;
}

/** The EXACT bounding box of a path (bezier extrema, not a flattening approximation). */
export function pathBounds(path: Path): Rect | null {
  const pts: Vec2[] = [];
  for (const sp of path.subpaths) {
    pts.push(sp.start);
    let prev = sp.start;
    for (const seg of sp.segments) {
      if (seg.c1 && seg.c2) pts.push(...cubicExtremaBounds(prev, seg.c1, seg.c2, seg.to));
      else pts.push(seg.to);
      prev = seg.to;
    }
  }
  return pts.length ? rectFromPoints(pts) : null;
}

// ── hit testing ───────────────────────────────────────────────────────────────────────────────────

/** Is `p` inside the path's fill, under `rule`? Winding number for nonzero, crossing parity for evenodd. */
export function hitTestFill(path: Path, p: Vec2, rule: FillRule = "nonzero", tolerance = 0.25): boolean {
  let winding = 0;
  let crossings = 0;
  for (const poly of flattenPath(path, tolerance)) {
    for (let i = 0; i + 1 < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[i + 1]!;
      if (a.y <= p.y) {
        if (b.y > p.y && cross(a, b, p) > 0) {
          winding++;
          crossings++;
        }
      } else if (b.y <= p.y && cross(a, b, p) < 0) {
        winding--;
        crossings++;
      }
    }
    // An unclosed subpath is treated as closed for hit testing, which is what every renderer does.
    const first = poly[0];
    const last = poly[poly.length - 1];
    if (first && last && (first.x !== last.x || first.y !== last.y)) {
      if (last.y <= p.y) {
        if (first.y > p.y && cross(last, first, p) > 0) {
          winding++;
          crossings++;
        }
      } else if (first.y <= p.y && cross(last, first, p) < 0) {
        winding--;
        crossings++;
      }
    }
  }
  return rule === "evenodd" ? crossings % 2 === 1 : winding !== 0;
}

function cross(a: Vec2, b: Vec2, p: Vec2): number {
  return (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
}

/** Distance from a point to the nearest point on a segment. */
export function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Is `p` within `width/2` (plus `slop`) of the path's outline? */
export function hitTestStroke(path: Path, p: Vec2, width: number, slop = 0, tolerance = 0.25): boolean {
  const limit = width / 2 + slop;
  for (const poly of flattenPath(path, tolerance))
    for (let i = 0; i + 1 < poly.length; i++)
      if (distanceToSegment(p, poly[i]!, poly[i + 1]!) <= limit) return true;
  return false;
}

export function pathLength(path: Path, tolerance = 0.25): number {
  let total = 0;
  for (const poly of flattenPath(path, tolerance))
    for (let i = 0; i + 1 < poly.length; i++)
      total += Math.hypot(poly[i + 1]!.x - poly[i]!.x, poly[i + 1]!.y - poly[i]!.y);
  return total;
}

// ── stroke expansion ──────────────────────────────────────────────────────────────────────────────

export type LineCap = "butt" | "round" | "square";
export type LineJoin = "miter" | "round" | "bevel";

export interface StrokeGeometry {
  width: number;
  cap?: LineCap;
  join?: LineJoin;
  miterLimit?: number;
  /** Dash pattern in path units; an empty or absent array is a solid stroke. */
  dash?: number[];
  dashOffset?: number;
}

/**
 * Convert a stroke into a FILLED outline.
 *
 * Needed in three places that would otherwise each grow their own: a backend with no native stroke
 * (PPTX freeform shapes), an exact hit test on a thick stroke, and any boolean operation involving a
 * stroked shape. The result is a nonzero-fill path — self-intersections at tight joins are resolved by
 * the fill rule rather than by a full boolean, which is the standard approach and is exact for the
 * nonzero rule.
 */
export function strokeToPath(path: Path, stroke: StrokeGeometry, tolerance = 0.25): Path {
  const half = Math.max(1e-6, stroke.width / 2);
  const cap = stroke.cap ?? "butt";
  const join = stroke.join ?? "miter";
  const miterLimit = stroke.miterLimit ?? 4;
  const out: SubPath[] = [];

  const polys: Array<{ pts: Vec2[]; closed: boolean }> = [];
  for (const sp of path.subpaths) {
    const flat = dedupe(flattenSubPath(sp, tolerance));
    if (flat.length < 2) {
      // A degenerate subpath still draws a dot under a round or square cap.
      if (flat.length === 1 && cap !== "butt") {
        const p = flat[0]!;
        out.push(
          ...(cap === "round"
            ? pathFromEllipse(p.x, p.y, half, half).subpaths
            : pathFromRect({ x: p.x - half, y: p.y - half, width: 2 * half, height: 2 * half }).subpaths),
        );
      }
      continue;
    }
    polys.push({ pts: flat, closed: !!sp.closed });
  }

  for (const poly of polys) {
    for (const piece of applyDash(poly, stroke)) {
      const sides = offsetPolyline(piece.pts, half, join, miterLimit, piece.closed, tolerance);
      if (piece.closed) {
        // Two rings, and the inner one must be REVERSED. Both wound the same way, a nonzero fill sees
        // winding 2 across the interior and fills the whole shape — a stroked circle comes out as a
        // solid disc. Reversing the inner ring makes the windings cancel inside and leaves the annulus
        // the stroke actually is. Caught by the cross-backend conformance test, which rendered a
        // stroked ellipse and found its centre painted in the stroke colour.
        out.push({ start: sides.left[0]!, segments: sides.left.slice(1).map((to) => ({ to })), closed: true });
        const inner = sides.right.slice().reverse();
        out.push({
          start: inner[0]!,
          segments: inner.slice(1).map((to) => ({ to })),
          closed: true,
        });
      } else {
        const ring = [...sides.left, ...capPoints(piece.pts, sides, half, cap, "end", tolerance), ...sides.right.slice().reverse(), ...capPoints(piece.pts, sides, half, cap, "start", tolerance)];
        out.push({ start: ring[0]!, segments: ring.slice(1).map((to) => ({ to })), closed: true });
      }
    }
  }
  return { subpaths: out };
}

function dedupe(pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 1e-9 && Math.abs(last.y - p.y) < 1e-9) continue;
    out.push(p);
  }
  return out;
}

function normalOf(a: Vec2, b: Vec2): Vec2 {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: -dy / len, y: dx / len };
}

/**
 * The angular STEP that keeps a polygonal approximation of a circle of radius `r` within `tolerance`
 * of it. One chord of angle t deviates by r(1 - cos(t/2)) at its midpoint, so t = 2 acos(1 - tol/r).
 *
 * This exists because the round join and the round cap used to be discretised by CONSTANTS — a 0.4
 * radian step and a hardcoded 8 steps for the half-turn — which makes the error PROPORTIONAL TO THE
 * RADIUS and independent of the tolerance argument the caller passed. Measured on the round cap of a
 * width-200 stroke: 1.92 units of deviation against a declared bound of 0.01, at every tolerance from
 * 1e-8 to 5. `geometry/offset.ts` declares an `expectedError` that `GeometryOperatorRegistry.select()`
 * RANKS ON, so an unmet bound is not cosmetic: it wins the comparator on a number nobody measured.
 *
 * The old constants are kept as a CEILING, never a floor, so nothing in the tree gets coarser than it
 * was — this only ever adds points, and only where the tolerance demands them.
 */
function arcStepFor(radius: number, tolerance: number, coarsest: number): number {
  if (!(radius > 0) || !(tolerance > 0)) return coarsest;
  const ratio = 1 - tolerance / radius;
  if (ratio <= -1) return coarsest;
  return Math.min(coarsest, 2 * Math.acos(Math.max(-1, ratio)));
}

function offsetPolyline(
  pts: Vec2[],
  half: number,
  join: LineJoin,
  miterLimit: number,
  closed: boolean,
  tolerance: number,
): { left: Vec2[]; right: Vec2[] } {
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  const n = pts.length;
  const count = closed ? n - (sameAsFirst(pts) ? 1 : 0) : n;
  for (let i = 0; i < count; i++) {
    const prev = pts[(i - 1 + count) % count]!;
    const cur = pts[i % count]!;
    const next = pts[(i + 1) % count]!;
    const hasPrev = closed || i > 0;
    const hasNext = closed || i < count - 1;
    const nIn = hasPrev ? normalOf(prev, cur) : normalOf(cur, next);
    const nOut = hasNext ? normalOf(cur, next) : normalOf(prev, cur);
    const bisector = { x: nIn.x + nOut.x, y: nIn.y + nOut.y };
    const blen = Math.hypot(bisector.x, bisector.y);
    if (blen < 1e-9) {
      // A 180-degree reversal: the bisector vanishes, so fall back to the incoming normal.
      left.push({ x: cur.x + nIn.x * half, y: cur.y + nIn.y * half });
      if (join === "round") {
        // A ROUND join at a reversal is a half-disc beyond the turning point, and this branch used to
        // emit none: the stroke stopped flat at the vertex, short by πr²/2. Measured on a trace that
        // doubles back (app-eda's trace-outline harness): 150 µm inside the true outline at w = 0.3.
        // `arcBetween` cannot draw it — at exactly π its (−π, π] normalisation picks a side by the sign
        // of a rounding error — so the half-turn is swept explicitly through the incoming direction
        // on the LEFT, and the RIGHT pivots through the vertex. Pivoting the inner side keeps every
        // piece of the outline positively wound, so the nonzero fill is still the exact union.
        // The incoming direction is nIn rotated by −90°, so the sweep from nIn through it is CLOCKWISE.
        const a0 = Math.atan2(nIn.y, nIn.x);
        const steps = Math.max(2, Math.ceil(Math.PI / arcStepFor(half, tolerance, 0.4)));
        for (let k = 1; k < steps; k++) {
          const a = a0 - (Math.PI * k) / steps;
          left.push({ x: cur.x + Math.cos(a) * half, y: cur.y + Math.sin(a) * half });
        }
        left.push({ x: cur.x - nIn.x * half, y: cur.y - nIn.y * half });
        right.push({ x: cur.x - nIn.x * half, y: cur.y - nIn.y * half }, { x: cur.x, y: cur.y }, { x: cur.x + nIn.x * half, y: cur.y + nIn.y * half });
        continue;
      }
      right.push({ x: cur.x - nIn.x * half, y: cur.y - nIn.y * half });
      continue;
    }
    const bx = bisector.x / blen;
    const by = bisector.y / blen;
    const cosHalf = bx * nIn.x + by * nIn.y;
    const miterScale = cosHalf > 1e-6 ? 1 / cosHalf : miterLimit;
    const useMiter = join === "miter" && miterScale <= miterLimit;
    const scale = useMiter ? miterScale : 1;
    if (useMiter) {
      left.push({ x: cur.x + bx * half * scale, y: cur.y + by * half * scale });
      right.push({ x: cur.x - bx * half * scale, y: cur.y - by * half * scale });
    } else {
      // Bevel (and round, approximated by a bevel plus the arc points below): emit BOTH offsets so the
      // corner is filled rather than notched.
      left.push({ x: cur.x + nIn.x * half, y: cur.y + nIn.y * half });
      if (join === "round") left.push(...arcBetween(cur, nIn, nOut, half, 1, tolerance));
      left.push({ x: cur.x + nOut.x * half, y: cur.y + nOut.y * half });
      right.push({ x: cur.x - nIn.x * half, y: cur.y - nIn.y * half });
      if (join === "round") right.push(...arcBetween(cur, nIn, nOut, half, -1, tolerance));
      right.push({ x: cur.x - nOut.x * half, y: cur.y - nOut.y * half });
    }
  }
  return { left, right };
}

function sameAsFirst(pts: Vec2[]): boolean {
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  return Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
}

function arcBetween(
  center: Vec2,
  from: Vec2,
  to: Vec2,
  radius: number,
  sign: number,
  tolerance: number,
): Vec2[] {
  const a0 = Math.atan2(from.y * sign, from.x * sign);
  const a1 = Math.atan2(to.y * sign, to.x * sign);
  let delta = a1 - a0;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;
  // 0.4 rad was the whole rule here, so a round join on a radius-100 stroke deviated by 2 units
  // whatever tolerance was asked for. It is the CEILING now, and the tolerance sets the rest.
  const steps = Math.max(1, Math.ceil(Math.abs(delta) / arcStepFor(radius, tolerance, 0.4)));
  const out: Vec2[] = [];
  for (let i = 1; i < steps; i++) {
    const a = a0 + (delta * i) / steps;
    // NO `* sign` HERE, and the `* sign` that used to be here put the RIGHT-hand round join on the
    // LEFT-hand side of the stroke. `a0`/`a1` are already measured on the SIGNED normals
    // (`atan2(from.y * sign, from.x * sign)`), so `(cos a, sin a)` is the emitted direction; applying
    // `sign` a second time cancels it and reflects the fan through the centre. Measured on a 90° left
    // turn stroked with `join: "round"`: the outer fan, whose endpoints `offsetPolyline` had already
    // pushed at −90° and 0°, came back at 90°…180° — so the convex corner was CHAMFERED by the chord
    // between its two endpoints while a spurious fan was drawn inside the concave side, where the
    // nonzero fill rule swallowed it and nothing looked wrong. Found by the offset bound test, which
    // probes points at half ± 1.5·tolerance from the centreline: one at 0.985 from a corner of a
    // width-2 stroke was outside a region that must contain everything closer than 1.
    out.push({ x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius });
  }
  return out;
}

function capPoints(
  pts: Vec2[],
  sides: { left: Vec2[]; right: Vec2[] },
  half: number,
  cap: LineCap,
  which: "start" | "end",
  tolerance: number,
): Vec2[] {
  if (cap === "butt") return [];
  const p = which === "end" ? pts[pts.length - 1]! : pts[0]!;
  const other = which === "end" ? pts[pts.length - 2]! : pts[1]!;
  const dx = p.x - other.x;
  const dy = p.y - other.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  if (cap === "square") {
    // ONE order for both ends, for the reason the round cap below gives: `u` already points outward at
    // either end, so `n` is already on the side the ring arrives from. The start branch used to swap
    // the two corners, which crossed the ring into a bow-tie whose two lobes cancel under nonzero:
    // measured on a 5 × 0.4 stroke, the start cap contributed NOTHING and the outline was 2.08 where
    // 2r(L + 2r) = 2.16 (app-eda's trace-outline harness). The same one-branch-right shape as the cap
    // defect recorded below, and for the same reason nothing caught it: nothing measured the area.
    return [
      { x: p.x + nx * half + ux * half, y: p.y + ny * half + uy * half },
      { x: p.x - nx * half + ux * half, y: p.y - ny * half + uy * half },
    ];
  }
  // The sweep direction is ALREADY encoded in `other`: at the end it is the previous point and at the
  // start it is the next one, so `u` points outward in both cases and `a0` starts on the correct side.
  // Reversing it AGAIN for the end cap turned that semicircle inside out — measured on a
  // `strokeToPath([{0,0},{10,0}], width 2, cap "round")`, whose outline reached only x = 10.000 with a
  // concave bite back to x = 9.617, where a round cap must bulge to x = 11. The start cap, which took
  // the other branch, was correct all along, which is why nothing caught it: the two ends of a round-
  // capped stroke disagreed and only one of them was right.
  const out: Vec2[] = [];
  // `const steps = 8` was the whole rule, i.e. a chord angle of pi/8 and a sagitta of
  // half x (1 - cos(pi/16)) = 0.0192147 x half — LINEAR IN THE WIDTH and independent of `tolerance`,
  // so a width-200 round cap sat 1.92 units off the true outline while the class-A `offset`
  // implementation declared a bound of 0.01. Eight is the FLOOR now; the tolerance sets the rest.
  const steps = Math.max(8, Math.ceil(Math.PI / arcStepFor(half, tolerance, Math.PI / 8)));
  const a0 = Math.atan2(ny, nx);
  for (let i = 0; i <= steps; i++) {
    const a = a0 - Math.PI * (i / steps);
    out.push({ x: p.x + Math.cos(a) * half, y: p.y + Math.sin(a) * half });
  }
  void sides;
  return out;
}

/** Split a polyline into dash pieces. A solid stroke returns the input unchanged. */
function applyDash(
  poly: { pts: Vec2[]; closed: boolean },
  stroke: StrokeGeometry,
): Array<{ pts: Vec2[]; closed: boolean }> {
  const pattern = (stroke.dash ?? []).filter((d) => d >= 0);
  if (!pattern.length || pattern.every((d) => d === 0)) return [poly];
  const cycle = pattern.length % 2 === 1 ? [...pattern, ...pattern] : pattern;
  const total = cycle.reduce((a, b) => a + b, 0);
  if (total <= 0) return [poly];

  const out: Array<{ pts: Vec2[]; closed: boolean }> = [];
  let idx = 0;
  let remaining = cycle[0]!;
  let on = true;
  let offset = ((stroke.dashOffset ?? 0) % total + total) % total;
  while (offset > 0) {
    const step = Math.min(offset, remaining);
    remaining -= step;
    offset -= step;
    if (remaining <= 1e-9) {
      idx = (idx + 1) % cycle.length;
      remaining = cycle[idx]!;
      on = !on;
    }
  }
  let current: Vec2[] = on ? [poly.pts[0]!] : [];
  for (let i = 0; i + 1 < poly.pts.length; i++) {
    let a = poly.pts[i]!;
    const b = poly.pts[i + 1]!;
    let segLen = Math.hypot(b.x - a.x, b.y - a.y);
    while (segLen > 1e-9) {
      const step = Math.min(segLen, remaining);
      const t = step / segLen;
      const next = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      if (on) current.push(next);
      remaining -= step;
      segLen -= step;
      a = next;
      if (remaining <= 1e-9) {
        if (on && current.length > 1) out.push({ pts: current, closed: false });
        idx = (idx + 1) % cycle.length;
        remaining = cycle[idx]!;
        on = !on;
        current = on ? [a] : [];
      }
    }
  }
  if (on && current.length > 1) out.push({ pts: current, closed: false });
  return out;
}

// ── spatial index ─────────────────────────────────────────────────────────────────────────────────

/**
 * A uniform-grid spatial index over labelled rects. What hit testing, box selection and dirty-region
 * queries need once a document has more than a few hundred items — EDA boards have tens of thousands,
 * and a linear scan per mouse-move is what makes a canvas feel slow.
 */
/** Closed-interval overlap: two rects that merely touch, or a point on an edge, count as meeting. */
function touches(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    b.x <= a.x + a.width &&
    a.y <= b.y + b.height &&
    b.y <= a.y + a.height
  );
}

export class SpatialIndex<T> {
  private readonly cells = new Map<string, Array<{ rect: Rect; value: T }>>();

  constructor(private readonly cellSize = 256) {}

  private keysFor(r: Rect): string[] {
    const x0 = Math.floor(r.x / this.cellSize);
    const y0 = Math.floor(r.y / this.cellSize);
    const x1 = Math.floor((r.x + r.width) / this.cellSize);
    const y1 = Math.floor((r.y + r.height) / this.cellSize);
    const out: string[] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push(`${x}:${y}`);
    return out;
  }

  insert(rect: Rect, value: T): void {
    for (const k of this.keysFor(rect)) {
      const bucket = this.cells.get(k);
      if (bucket) bucket.push({ rect, value });
      else this.cells.set(k, [{ rect, value }]);
    }
  }

  /**
   * Everything whose rect INTERSECTS OR TOUCHES `query`, de-duplicated across cells.
   *
   * Touching counts, and that is not pedantry. A snap point is a zero-area entry and a click is a
   * zero-area query; `intersectRects` requires strictly positive extents, so under a strict-overlap
   * test a point never matches anything and `at()` — the whole reason a spatial index exists in an
   * editor — silently returns nothing. EDA hit a version of this and worked around it by inflating
   * both sides by a micron, which is a fix in the wrong place.
   */
  query(query: Rect): T[] {
    const seen = new Set<T>();
    const out: T[] = [];
    for (const k of this.keysFor(query)) {
      for (const entry of this.cells.get(k) ?? []) {
        if (seen.has(entry.value)) continue;
        if (!touches(entry.rect, query)) continue;
        seen.add(entry.value);
        out.push(entry.value);
      }
    }
    return out;
  }

  /** Everything under a point. A point is a zero-area query — see {@link SpatialIndex.query}. */
  at(p: Vec2): T[] {
    return this.query({ x: p.x, y: p.y, width: 0, height: 0 });
  }

  clear(): void {
    this.cells.clear();
  }
}
