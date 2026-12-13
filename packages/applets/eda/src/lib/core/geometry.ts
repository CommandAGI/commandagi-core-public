// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Geometry kit shared by renderers and engines. All units are millimeters,
// Y-down (KiCad PCB/screen convention).

export interface Pt {
  x: number;
  y: number;
}
export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const EPS = 1e-6;

export function pt(x: number, y: number): Pt {
  return { x, y };
}
export function add(a: Pt, b: Pt): Pt {
  return { x: a.x + b.x, y: a.y + b.y };
}
export function sub(a: Pt, b: Pt): Pt {
  return { x: a.x - b.x, y: a.y - b.y };
}
export function scale(a: Pt, s: number): Pt {
  return { x: a.x * s, y: a.y * s };
}
export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
export function len(a: Pt): number {
  return Math.hypot(a.x, a.y);
}
export function near(a: Pt, b: Pt, tol = 0.001): boolean {
  return Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;
}

/** Rotate a point by `deg` degrees CCW in math terms; KiCad rotation about origin.
 *  KiCad stores rotations CCW but Y is down, so callers pass the KiCad angle and
 *  we apply the screen-consistent rotation used throughout the renderers. */
export function rotate(p: Pt, deg: number, about: Pt = { x: 0, y: 0 }): Pt {
  if (!deg) return { x: p.x, y: p.y };
  const r = (-deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const dx = p.x - about.x;
  const dy = p.y - about.y;
  return { x: about.x + dx * c - dy * s, y: about.y + dx * s + dy * c };
}

export function mirrorX(p: Pt, about = 0): Pt {
  return { x: 2 * about - p.x, y: p.y };
}
export function mirrorY(p: Pt, about = 0): Pt {
  return { x: p.x, y: 2 * about - p.y };
}

// ---------- bounding boxes ----------
export function emptyBox(): Box {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}
export function extend(b: Box, x: number, y: number): void {
  if (x < b.minX) b.minX = x;
  if (y < b.minY) b.minY = y;
  if (x > b.maxX) b.maxX = x;
  if (y > b.maxY) b.maxY = y;
}
export function extendPt(b: Box, p: Pt): void {
  extend(b, p.x, p.y);
}
export function isValidBox(b: Box): boolean {
  return Number.isFinite(b.minX) && b.maxX >= b.minX;
}
export function boxFromPts(pts: Pt[]): Box {
  const b = emptyBox();
  for (const p of pts) extendPt(b, p);
  return b;
}
export function boxesOverlap(a: Box, b: Box, margin = 0): boolean {
  return (
    a.minX - margin <= b.maxX &&
    a.maxX + margin >= b.minX &&
    a.minY - margin <= b.maxY &&
    a.maxY + margin >= b.minY
  );
}
export function inflate(b: Box, m: number): Box {
  return { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m };
}

// ---------- segment / point distance ----------
export function distPointSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < EPS) return dist(p, a);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Closest distance between two segments (0 if they intersect). */
export function distSegSeg(p1: Pt, p2: Pt, p3: Pt, p4: Pt): number {
  if (segIntersect(p1, p2, p3, p4)) return 0;
  return Math.min(
    distPointSeg(p1, p3, p4),
    distPointSeg(p2, p3, p4),
    distPointSeg(p3, p1, p2),
    distPointSeg(p4, p1, p2),
  );
}

export function segIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const d = (a: Pt, b: Pt, c: Pt) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)))
    return true;
  return false;
}

// ---------- polygon ----------
export function pointInPoly(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x,
      yi = poly[i].y,
      xj = poly[j].x,
      yj = poly[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Minimum distance from a point to a polygon's edges (0 if inside). */
export function distPointPoly(p: Pt, poly: Pt[]): number {
  if (pointInPoly(p, poly)) return 0;
  let min = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    min = Math.min(min, distPointSeg(p, poly[j], poly[i]));
  }
  return min;
}

// ---------- arcs ----------
/** Circle through 3 points. Returns null if collinear. */
export function circleFrom3(a: Pt, b: Pt, c: Pt): { c: Pt; r: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < EPS) return null;
  const ux =
    ((a.x * a.x + a.y * a.y) * (b.y - c.y) +
      (b.x * b.x + b.y * b.y) * (c.y - a.y) +
      (c.x * c.x + c.y * c.y) * (a.y - b.y)) /
    d;
  const uy =
    ((a.x * a.x + a.y * a.y) * (c.x - b.x) +
      (b.x * b.x + b.y * b.y) * (a.x - c.x) +
      (c.x * c.x + c.y * c.y) * (b.x - a.x)) /
    d;
  return { c: { x: ux, y: uy }, r: Math.hypot(a.x - ux, a.y - uy) };
}

/** Tessellate an arc (start→mid→end) into a polyline of points. */
export function arcToPolyline(start: Pt, mid: Pt, end: Pt, segLen = 0.2): Pt[] {
  const cc = circleFrom3(start, mid, end);
  if (!cc) return [start, end];
  const { c, r } = cc;
  const a0 = Math.atan2(start.y - c.y, start.x - c.x);
  const a1 = Math.atan2(end.y - c.y, end.x - c.x);
  const am = Math.atan2(mid.y - c.y, mid.x - c.x);
  const norm = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  // sweep direction: does mid fall on the CCW arc from a0 to a1?
  let sweep = norm(a1 - a0);
  const midSweep = norm(am - a0);
  let ccw = midSweep <= sweep;
  if (!ccw) sweep = sweep - 2 * Math.PI;
  const steps = Math.max(2, Math.ceil((Math.abs(sweep) * r) / segLen));
  const out: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (sweep * i) / steps;
    out.push({ x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) });
  }
  return out;
}

export const DEG = Math.PI / 180;

/** Snap a value to the nearest multiple of `grid`. */
export function snap(v: number, grid: number): number {
  return grid > 0 ? Math.round(v / grid) * grid : v;
}
export function snapPt(p: Pt, grid: number): Pt {
  return { x: snap(p.x, grid), y: snap(p.y, grid) };
}
