/**
 * SKETCH OPERATIONS — trim, extend, split, offset, mirror, move, patterns, fillet, chamfer, and the
 * construction toggle. Pure 2D, analytic, in place.
 *
 * Work item S9 of `docs/platform/GEOMETRY_2D_OPS.md` § "The sketch", moved down from
 * `app-3d-design/src/ui/model/sketch/ops.ts` (2026-09-11), where it was 1,300 lines of `@ts-nocheck`
 * cad-x code. Every function mutates the `Sketch` it is given; nothing is tessellated — a trim cuts at
 * the exact crossing, because a cut at a sampled near-crossing leaves a sliver the next operation
 * inherits.
 *
 * Typing it surfaced three places where the untyped code did something no one meant, fixed here:
 *
 *   - `mirrorEntities` had its own copier (a fourth, beside the one `copySegment` replaced) that
 *     re-inserted a NURBS spline WITHOUT its `nurbs` — so a mirrored exact curve came back as a
 *     Catmull-Rom through its control polygon — and skipped ellipses entirely. It uses `copySegment`.
 *   - Welding a pattern's coincident points walks EVERY segment in the sketch and fell into
 *     `seg.points.map` for any that was not a line, circle or arc. An ellipse has no `points`, so a
 *     linear pattern of ANYTHING in a sketch that merely contained an ellipse threw. The weld is exhaustive.
 *   - `extendSegment` treated every non-line segment in the sketch as a circle and read an ellipse's
 *     `undefined` centre, so extending ANY line in a sketch that contained an ellipse threw. It intersects
 *     the ellipse, which also makes an ellipse something a line can be extended to.
 *
 * Fillet and chamfer plan their geometry through `planCorner` (`../geometry/corner.ts`), the same math
 * a route's `cornerTreatment` uses.
 */

import type { Vec2 } from "../2d/geometry.js";
import { planCorner } from "../geometry/corner.js";
import type { EllipseFrame } from "../geometry/curves/ellipse.js";
import { closestOnEllipse, ellipseFrame, ellipseParam, ellipsePoint } from "../geometry/curves/ellipse.js";
import type { Sketch, SketchConstraint, SketchId, SketchSegment } from "./model.js";
import { segmentPointIds } from "./model.js";
import {
  deleteEntity,
  insertArc,
  insertCircle,
  insertLine,
  insertNurbs,
  insertPoint,
  insertSpline,
  newSketchId,
} from "./edit.js";

const EPS = 1e-9;
/** Parameter slack for "lies on" tests so endpoints count as on-segment. */
const PARAM_EPS = 1e-7;

/* ── vector helpers ─────────────────────────────────────────────────────────────────────────────── */

const v2 = (x: number, y: number): Vec2 => ({ x, y });
const sub = (a: Vec2, b: Vec2): Vec2 => v2(a.x - b.x, a.y - b.y);
const add = (a: Vec2, b: Vec2): Vec2 => v2(a.x + b.x, a.y + b.y);
const scale = (a: Vec2, s: number): Vec2 => v2(a.x * s, a.y * s);
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const len = (a: Vec2): number => Math.hypot(a.x, a.y);
const normalize = (a: Vec2): Vec2 => {
  const l = len(a) || 1;
  return v2(a.x / l, a.y / l);
};
/** Left-hand (CCW) normal. */
const leftNormal = (a: Vec2): Vec2 => v2(-a.y, a.x);

function ptVec(s: Sketch, id: SketchId): Vec2 | null {
  const p = s.points[id];
  return p ? v2(p.x, p.y) : null;
}

/** Angle of a point about a centre, in [0, 2π). */
function angleOf(center: Vec2, p: Vec2): number {
  let a = Math.atan2(p.y - center.y, p.x - center.x);
  if (a < 0) a += 2 * Math.PI;
  return a;
}

/** CCW angular span from start to end, in (0, 2π]. */
function arcSpan(startAng: number, endAng: number): number {
  let span = endAng - startAng;
  while (span <= 0) span += 2 * Math.PI;
  while (span > 2 * Math.PI) span -= 2 * Math.PI;
  return span;
}

/** Is `ang` within the CCW sweep from `startAng` spanning `span`? */
function angleInArc(ang: number, startAng: number, span: number): boolean {
  let rel = ang - startAng;
  while (rel < 0) rel += 2 * Math.PI;
  while (rel >= 2 * Math.PI) rel -= 2 * Math.PI;
  return rel <= span + PARAM_EPS;
}

/* ── intersection primitives ────────────────────────────────────────────────────────────────────── */

/** Two infinite lines (point + direction): the crossing and each line's parameter, or null if parallel. */
function lineLineIntersect(p1: Vec2, d1: Vec2, p2: Vec2, d2: Vec2): { point: Vec2; t1: number; t2: number } | null {
  const denom = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(denom) < EPS) return null;
  const diff = sub(p2, p1);
  const t1 = (diff.x * d2.y - diff.y * d2.x) / denom;
  const t2 = (diff.x * d1.y - diff.y * d1.x) / denom;
  return { point: v2(p1.x + d1.x * t1, p1.y + d1.y * t1), t1, t2 };
}

/** An infinite line (point + direction) against a circle: 0, 1 or 2 hits with the line parameter. */
function lineCircleIntersect(p: Vec2, d: Vec2, center: Vec2, radius: number): { point: Vec2; t: number }[] {
  const a = dot(d, d);
  if (a < EPS || radius <= 0) return [];
  const f = sub(p, center);
  const b = 2 * dot(f, d);
  const c = dot(f, f) - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < -EPS) return [];
  const sd = Math.sqrt(Math.max(0, disc));
  const ts = disc < EPS ? [-b / (2 * a)] : [(-b - sd) / (2 * a), (-b + sd) / (2 * a)];
  return ts.map((t) => ({ point: v2(p.x + d.x * t, p.y + d.y * t), t }));
}

/** Two circles' crossings (0, 1 or 2). */
function circleCircleIntersect(c0: Vec2, r0: number, c1: Vec2, r1: number): Vec2[] {
  if (r0 <= 0 || r1 <= 0) return [];
  const d = len(sub(c1, c0));
  if (d < EPS) return [];
  if (d > r0 + r1 + EPS || d < Math.abs(r0 - r1) - EPS) return [];
  const a = (r0 * r0 - r1 * r1 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r0 * r0 - a * a));
  const dir = normalize(sub(c1, c0));
  const mid = add(c0, scale(dir, a));
  const perp = v2(-dir.y, dir.x);
  if (h < EPS) return [mid];
  return [add(mid, scale(perp, h)), add(mid, scale(perp, -h))];
}

/**
 * Where a line crosses an ellipse — EXACTLY, as the two roots of a quadratic. In the ellipse's own
 * frame, scaled by its semi-axes, the ellipse is the unit circle; the roots map straight back out.
 */
function lineEllipseIntersect(a: Vec2, dir: Vec2, f: EllipseFrame): Vec2[] {
  const toLocal = (p: Vec2): Vec2 => {
    const dx = p.x - f.center.x;
    const dy = p.y - f.center.y;
    return v2((dx * f.majorDir.x + dy * f.majorDir.y) / f.a, (dx * f.minorDir.x + dy * f.minorDir.y) / f.b);
  };
  const dl = v2((dir.x * f.majorDir.x + dir.y * f.majorDir.y) / f.a, (dir.x * f.minorDir.x + dir.y * f.minorDir.y) / f.b);
  const o = toLocal(a);
  const A = dl.x * dl.x + dl.y * dl.y;
  if (A < EPS) return [];
  const B = 2 * (o.x * dl.x + o.y * dl.y);
  const C = o.x * o.x + o.y * o.y - 1;
  const disc = B * B - 4 * A * C;
  if (disc < 0) return [];
  const sq = Math.sqrt(disc);
  const ts = disc < EPS ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  return ts.map((t) => v2(a.x + dir.x * t, a.y + dir.y * t));
}

/* ── resolved geometry: a segment described analytically ──────────────────────────────────────── */

type ResolvedLine = { kind: "line"; a: Vec2; b: Vec2; dir: Vec2 };
type ResolvedCircle = { kind: "circle"; center: Vec2; radius: number };
type ResolvedArc = { kind: "arc"; center: Vec2; radius: number; startAng: number; span: number };
/**
 * An ellipse or elliptical arc. `startParam`/`span` are in the ellipse's OWN parameter, not polar angle —
 * the two coincide only on the axes, and the polar angle trims somewhere other than where it was clicked.
 */
type ResolvedEllipse = { kind: "ellipse"; frame: EllipseFrame; startParam: number | null; span: number };
type Resolved = ResolvedLine | ResolvedCircle | ResolvedArc | ResolvedEllipse;

function resolve(s: Sketch, segId: SketchId): Resolved | null {
  const seg = s.segments[segId];
  if (!seg) return null;
  switch (seg.type) {
    case "line": {
      const a = ptVec(s, seg.a);
      const b = ptVec(s, seg.b);
      return a && b ? { kind: "line", a, b, dir: sub(b, a) } : null;
    }
    case "circle": {
      const c = ptVec(s, seg.center);
      return c ? { kind: "circle", center: c, radius: seg.radius } : null;
    }
    case "arc": {
      const c = ptVec(s, seg.center);
      const start = ptVec(s, seg.start);
      const end = ptVec(s, seg.end);
      if (!c || !start || !end) return null;
      const startAng = angleOf(c, start);
      return { kind: "arc", center: c, radius: seg.radius, startAng, span: arcSpan(startAng, angleOf(c, end)) };
    }
    case "ellipse":
    case "ellipseArc": {
      const c = ptVec(s, seg.center);
      const f = ptVec(s, seg.focus);
      if (!c || !f) return null;
      const frame = ellipseFrame(c, f, seg.minorRadius);
      if (seg.type === "ellipse") return { kind: "ellipse", frame, startParam: null, span: 2 * Math.PI };
      const start = ptVec(s, seg.start);
      const end = ptVec(s, seg.end);
      if (!start || !end) return null;
      const t0 = ellipseParam(frame, start);
      return { kind: "ellipse", frame, startParam: t0, span: arcSpan(t0, ellipseParam(frame, end)) };
    }
    case "spline":
      return null; // not supported by these ops
  }
}

/** Parameter along `r` of `pt`: line 0..1 over a→b; circle/arc/ellipse 0..1 over the CCW sweep. */
function paramOf(r: Resolved, pt: Vec2): number {
  switch (r.kind) {
    case "line":
      return dot(sub(pt, r.a), r.dir) / (dot(r.dir, r.dir) || 1);
    case "ellipse": {
      const t = ellipseParam(r.frame, pt);
      if (r.startParam === null) {
        let rel = t;
        while (rel < 0) rel += 2 * Math.PI;
        return rel / (2 * Math.PI);
      }
      let rel = t - r.startParam;
      while (rel < 0) rel += 2 * Math.PI;
      return r.span > EPS ? rel / r.span : 0;
    }
    case "circle":
      return angleOf(r.center, pt) / (2 * Math.PI);
    case "arc": {
      let rel = angleOf(r.center, pt) - r.startAng;
      while (rel < 0) rel += 2 * Math.PI;
      return r.span > EPS ? rel / r.span : 0;
    }
  }
}

/** Does `pt` lie on the BOUNDED segment `r` (within tolerance)? */
function onSegment(r: Resolved, pt: Vec2): boolean {
  switch (r.kind) {
    case "line": {
      const t = paramOf(r, pt);
      return t >= -PARAM_EPS && t <= 1 + PARAM_EPS;
    }
    case "circle":
      return true;
    case "ellipse":
      return r.startParam === null || angleInArc(ellipseParam(r.frame, pt), r.startParam, r.span);
    case "arc":
      return angleInArc(angleOf(r.center, pt), r.startAng, r.span);
  }
}

/**
 * Every crossing of two resolved primitives: unbounded math, then filtered to both bounds.
 * Conic against conic (ellipse × circle, ellipse × ellipse) is a quartic and is NOT solved: it returns
 * no crossings rather than an approximate set, for the sliver reason in the header.
 */
function resolvedIntersections(r1: Resolved, r2: Resolved): Vec2[] {
  let raw: Vec2[] = [];
  const round = (r: Resolved): r is ResolvedCircle | ResolvedArc => r.kind === "circle" || r.kind === "arc";
  if (r1.kind === "line" && r2.kind === "line") {
    const hit = lineLineIntersect(r1.a, r1.dir, r2.a, r2.dir);
    if (hit) raw = [hit.point];
  } else if (r1.kind === "line" && round(r2)) {
    raw = lineCircleIntersect(r1.a, r1.dir, r2.center, r2.radius).map((h) => h.point);
  } else if (round(r1) && r2.kind === "line") {
    raw = lineCircleIntersect(r2.a, r2.dir, r1.center, r1.radius).map((h) => h.point);
  } else if (round(r1) && round(r2)) {
    raw = circleCircleIntersect(r1.center, r1.radius, r2.center, r2.radius);
  } else if (r1.kind === "line" && r2.kind === "ellipse") {
    raw = lineEllipseIntersect(r1.a, r1.dir, r2.frame);
  } else if (r1.kind === "ellipse" && r2.kind === "line") {
    raw = lineEllipseIntersect(r2.a, r2.dir, r1.frame);
  }
  return raw.filter((p) => onSegment(r1, p) && onSegment(r2, p));
}

/** Crossings of `segId` with every OTHER segment, sorted by the parameter along `segId`. */
function segmentIntersections(s: Sketch, segId: SketchId): { point: Vec2; t: number }[] {
  const r = resolve(s, segId);
  if (!r) return [];
  const out: { point: Vec2; t: number }[] = [];
  for (const otherId of s.segmentOrder) {
    if (otherId === segId) continue;
    const o = resolve(s, otherId);
    if (!o) continue;
    for (const p of resolvedIntersections(r, o)) out.push({ point: p, t: paramOf(r, p) });
  }
  out.sort((u, v) => u.t - v.t);
  return out;
}

/* ── offset ─────────────────────────────────────────────────────────────────────────────────────── */

/**
 * A parallel copy of each line, circle and arc at signed `distance` (lines move along their left normal;
 * curves grow). Splines and ellipses are skipped: the offset of an ellipse is not an ellipse — it has no
 * conic representation — so there is nothing to insert that would be the answer.
 */
export function offsetEntities(s: Sketch, ids: readonly SketchId[], distance: number): void {
  for (const id of ids) {
    const seg = s.segments[id];
    if (!seg) continue;
    if (seg.type === "line") {
      const a = ptVec(s, seg.a);
      const b = ptVec(s, seg.b);
      if (!a || !b) continue;
      const n = scale(normalize(leftNormal(sub(b, a))), distance);
      const a2 = add(a, n);
      const b2 = add(b, n);
      insertLine(s, insertPoint(s, a2.x, a2.y), insertPoint(s, b2.x, b2.y));
    } else if (seg.type === "circle") {
      const newR = seg.radius + distance;
      const c = ptVec(s, seg.center);
      if (newR <= 0 || !c) continue;
      insertCircle(s, insertPoint(s, c.x, c.y), newR);
    } else if (seg.type === "arc") {
      const newR = seg.radius + distance;
      const c = ptVec(s, seg.center);
      const start = ptVec(s, seg.start);
      const end = ptVec(s, seg.end);
      if (newR <= 0 || !c || !start || !end) continue;
      const ns = add(c, scale(normalize(sub(start, c)), newR));
      const ne = add(c, scale(normalize(sub(end, c)), newR));
      const pc = insertPoint(s, c.x, c.y);
      const ps = insertPoint(s, ns.x, ns.y);
      const pe = insertPoint(s, ne.x, ne.y);
      insertArc(s, pc, ps, pe, newR);
    }
  }
}

/* ── copying under a transform: ONE copier for reflect, translate and rotate ───────────────────── */

type Transform = (p: Vec2) => Vec2;

/**
 * Duplicate `seg` with every point it references passed through `xf`. `reversesOrientation` (a
 * reflection) swaps an arc's endpoints to keep the CCW convention. A segment whose points cannot all be
 * resolved copies NOTHING, rather than a partial segment.
 */
function copySegment(s: Sketch, seg: SketchSegment, xf: Transform, reversesOrientation = false): void {
  const mk = (id: SketchId): SketchId | null => {
    const p = s.points[id];
    if (!p) return null;
    const np = xf(v2(p.x, p.y));
    return insertPoint(s, np.x, np.y);
  };
  switch (seg.type) {
    case "line": {
      const a = mk(seg.a);
      const b = mk(seg.b);
      if (a && b) insertLine(s, a, b);
      return;
    }
    case "circle": {
      const c = mk(seg.center);
      if (c) insertCircle(s, c, seg.radius);
      return;
    }
    case "arc": {
      const c = mk(seg.center);
      const st = mk(seg.start);
      const en = mk(seg.end);
      if (c && st && en) insertArc(s, c, reversesOrientation ? en : st, reversesOrientation ? st : en, seg.radius);
      return;
    }
    case "spline": {
      const pts: SketchId[] = [];
      for (const pid of seg.points) {
        const np = mk(pid);
        if (!np) return;
        pts.push(np);
      }
      if (pts.length < 2) return;
      // The NURBS rides along untouched: poles are points and were transformed with every other point;
      // degree, knots and weights are affine-invariant, and re-fitting would lose the exact weights.
      if (seg.nurbs) insertNurbs(s, pts, seg.nurbs, seg.closed);
      else insertSpline(s, pts, seg.closed);
      return;
    }
    case "ellipse": {
      const c = mk(seg.center);
      const f = mk(seg.focus);
      if (!c || !f) return;
      // The focus is a point, so the axis and the major radius follow the transform; the minor radius
      // is preserved by every rigid transform these ops apply.
      const copy: SketchSegment = { ...seg, id: newSketchId("seg"), center: c, focus: f };
      s.segments[copy.id] = copy;
      s.segmentOrder.push(copy.id);
      return;
    }
    case "ellipseArc": {
      const c = mk(seg.center);
      const f = mk(seg.focus);
      const st = mk(seg.start);
      const en = mk(seg.end);
      if (!c || !f || !st || !en) return;
      const copy: SketchSegment = {
        ...seg,
        id: newSketchId("seg"),
        center: c,
        focus: f,
        start: reversesOrientation ? en : st,
        end: reversesOrientation ? st : en,
      };
      s.segments[copy.id] = copy;
      s.segmentOrder.push(copy.id);
      return;
    }
  }
}

/** Apply `xf` to every point `ids` reference (segments' points, and listed points), each ONCE. */
function transformInPlace(s: Sketch, ids: readonly SketchId[], xf: Transform): void {
  const toMove = new Set<SketchId>();
  for (const id of ids) {
    const seg = s.segments[id];
    if (seg) for (const pid of segmentPointIds(seg)) toMove.add(pid);
    else if (s.points[id]) toMove.add(id);
  }
  for (const pid of toMove) {
    const p = s.points[pid];
    if (!p) continue;
    const np = xf(v2(p.x, p.y));
    p.x = np.x;
    p.y = np.y;
  }
}

/** Copy every listed segment, and every listed standalone point, through `xf`. */
function copyThrough(s: Sketch, ids: readonly SketchId[], xf: Transform, reversesOrientation = false): void {
  for (const id of ids) {
    const seg = s.segments[id];
    if (seg) {
      copySegment(s, seg, xf, reversesOrientation);
      continue;
    }
    const p = s.points[id];
    if (p) {
      const np = xf(v2(p.x, p.y));
      insertPoint(s, np.x, np.y);
    }
  }
}

/* ── mirror ─────────────────────────────────────────────────────────────────────────────────────── */

export type MirrorAxis = "x" | "y" | { p1: SketchId; p2: SketchId };

function makeReflector(s: Sketch, axis: MirrorAxis): Transform | null {
  if (axis === "x") return (p) => v2(p.x, -p.y);
  if (axis === "y") return (p) => v2(-p.x, p.y);
  const a = ptVec(s, axis.p1);
  const b = ptVec(s, axis.p2);
  if (!a || !b) return null;
  const d = sub(b, a);
  if (len(d) < EPS) return null;
  const u = normalize(d);
  // p' = a + 2·proj_u(p − a) − (p − a)
  return (p) => {
    const rel = sub(p, a);
    return add(a, sub(scale(scale(u, dot(rel, u)), 2), rel));
  };
}

/** Mirrored copies of the listed SEGMENTS across an axis (the sketch x/y axis, or two points). */
export function mirrorEntities(s: Sketch, ids: readonly SketchId[], axis: MirrorAxis): void {
  const reflect = makeReflector(s, axis);
  if (!reflect) return;
  for (const id of ids) {
    const seg = s.segments[id];
    if (seg) copySegment(s, seg, reflect, true);
  }
}

/**
 * Mirror the listed entities across the line through `lineSegId`'s endpoints: copies when `copy`,
 * otherwise the referenced points move in place. No-op unless `lineSegId` is a line.
 */
export function mirrorAboutLine(s: Sketch, ids: readonly SketchId[], lineSegId: SketchId, copy = true): void {
  const axisSeg = s.segments[lineSegId];
  if (!axisSeg || axisSeg.type !== "line") return;
  const reflect = makeReflector(s, { p1: axisSeg.a, p2: axisSeg.b });
  if (!reflect) return;
  if (copy) copyThrough(s, ids, reflect, true);
  else transformInPlace(s, ids, reflect);
}

/* ── move, and patterns ─────────────────────────────────────────────────────────────────────────── */

export function moveEntities(s: Sketch, ids: readonly SketchId[], dx: number, dy: number, copy: boolean): void {
  const translate: Transform = (p) => v2(p.x + dx, p.y + dy);
  if (copy) copyThrough(s, ids, translate);
  else transformInPlace(s, ids, translate);
}

/**
 * A rectangular pattern: `countX` × `countY` cells (the originals are cell (0,0); counts clamp to
 * integers ≥ 1), stepping `dx` and `dy`. Each cell copies the ORIGINALS and then welds the copies' own
 * coincident points, so a copied closed loop stays closed.
 */
export function patternEntities(
  s: Sketch,
  ids: readonly SketchId[],
  dx: number,
  dy: number,
  countX: number,
  countY: number,
): void {
  const nx = Math.max(1, Math.floor(countX));
  const ny = Math.max(1, Math.floor(countY));
  if (ids.length === 0 || nx * ny <= 1) return;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      if (i === 0 && j === 0) continue;
      const before = new Set(s.pointOrder);
      moveEntities(s, ids, i * dx, j * dy, true);
      weldCoincidentPoints(
        s,
        s.pointOrder.filter((pid) => !before.has(pid)),
      );
    }
  }
}

/**
 * Merge the points in `pointIds` that share a location (within EPS), rerouting every reference to one
 * canonical id and removing the rest. Copying segments duplicates each one's endpoints independently,
 * so a copied loop has split corners; this restitches them.
 */
function weldCoincidentPoints(s: Sketch, pointIds: readonly SketchId[]): void {
  const canonical: { x: number; y: number; id: SketchId }[] = [];
  const remap = new Map<SketchId, SketchId>();
  for (const pid of pointIds) {
    const p = s.points[pid];
    if (!p) continue;
    const hit = canonical.find((c) => Math.abs(c.x - p.x) < EPS && Math.abs(c.y - p.y) < EPS);
    if (hit) remap.set(pid, hit.id);
    else canonical.push({ x: p.x, y: p.y, id: pid });
  }
  if (remap.size === 0) return;
  const map = (id: SketchId): SketchId => remap.get(id) ?? id;
  for (const segId of s.segmentOrder) {
    const seg = s.segments[segId];
    if (!seg) continue;
    switch (seg.type) {
      case "line":
        seg.a = map(seg.a);
        seg.b = map(seg.b);
        break;
      case "circle":
        seg.center = map(seg.center);
        break;
      case "arc":
        seg.center = map(seg.center);
        seg.start = map(seg.start);
        seg.end = map(seg.end);
        break;
      case "spline":
        seg.points = seg.points.map(map);
        break;
      case "ellipse":
        seg.center = map(seg.center);
        seg.focus = map(seg.focus);
        break;
      case "ellipseArc":
        seg.center = map(seg.center);
        seg.focus = map(seg.focus);
        seg.start = map(seg.start);
        seg.end = map(seg.end);
        break;
    }
  }
  for (const pid of remap.keys()) delete s.points[pid];
  s.pointOrder = s.pointOrder.filter((pid) => !remap.has(pid));
}

/**
 * A polar pattern: `count` instances INCLUDING the original (clamped to an integer ≥ 1) about `center`,
 * over `totalAngle` radians. A full turn steps `totalAngle / count`; a partial sweep steps
 * `totalAngle / (count − 1)` so the first and last instance land on the sweep's ends.
 */
export function circularPatternEntities(
  s: Sketch,
  ids: readonly SketchId[],
  center: Vec2,
  count: number,
  totalAngle = 2 * Math.PI,
): void {
  const n = Math.max(1, Math.floor(count));
  if (ids.length === 0 || n <= 1) return;
  const step = Math.abs(totalAngle - 2 * Math.PI) < 1e-9 ? totalAngle / n : totalAngle / (n - 1);
  for (let i = 1; i < n; i++) {
    const ca = Math.cos(step * i);
    const sa = Math.sin(step * i);
    copyThrough(s, ids, (p) => {
      const dx = p.x - center.x;
      const dy = p.y - center.y;
      return v2(center.x + dx * ca - dy * sa, center.y + dx * sa + dy * ca);
    });
  }
}

/* ── split ──────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Insert an elliptical arc from EXISTING centre/focus points. Re-cutting a conic must not mint a second
 * focus, or the two halves are free to drift apart under the solver.
 */
function insertEllipseArcRaw(
  s: Sketch,
  center: SketchId,
  focus: SketchId,
  minorRadius: number,
  start: SketchId,
  end: SketchId,
): SketchId {
  const id = newSketchId("seg");
  s.segments[id] = { id, type: "ellipseArc", center, focus, minorRadius, start, end };
  s.segmentOrder.push(id);
  return id;
}

/** A piece of a split keeps the id of the segment it was cut from, so a region built on it keeps its reference. */
function piece(s: Sketch, source: SketchId, id: SketchId): void {
  s.segments[id]!.of = source;
}

/**
 * Split a line, arc or elliptical arc in two at the point nearest `at`; a full ellipse becomes one arc
 * starting and ending at the cut. Circles and splines are left alone.
 */
export function splitSegmentAt(s: Sketch, segId: SketchId, at: Vec2): void {
  const seg = s.segments[segId];
  if (!seg) return;
  const source = seg.of ?? segId;
  switch (seg.type) {
    case "line": {
      const a = ptVec(s, seg.a);
      const b = ptVec(s, seg.b);
      if (!a || !b) return;
      const dir = sub(b, a);
      const dd = dot(dir, dir);
      if (dd < EPS) return;
      const t = Math.max(0, Math.min(1, dot(sub(at, a), dir) / dd));
      const { a: aId, b: bId } = seg;
      const pId = insertPoint(s, a.x + dir.x * t, a.y + dir.y * t);
      deleteEntity(s, segId);
      piece(s, source, insertLine(s, aId, pId));
      piece(s, source, insertLine(s, pId, bId));
      return;
    }
    case "arc": {
      const c = ptVec(s, seg.center);
      if (!c) return;
      const ang = angleOf(c, at);
      const { center, start, end, radius } = seg;
      const pId = insertPoint(s, c.x + Math.cos(ang) * radius, c.y + Math.sin(ang) * radius);
      deleteEntity(s, segId);
      piece(s, source, insertArc(s, center, start, pId, radius));
      piece(s, source, insertArc(s, center, pId, end, radius));
      return;
    }
    case "ellipseArc": {
      const r = resolve(s, segId);
      if (r?.kind !== "ellipse" || r.startParam === null) return;
      const split = closestOnEllipse(r.frame, at);
      const { center, focus, minorRadius, start, end } = seg;
      const pId = insertPoint(s, split.x, split.y);
      deleteEntity(s, segId);
      piece(s, source, insertEllipseArcRaw(s, center, focus, minorRadius, start, pId));
      piece(s, source, insertEllipseArcRaw(s, center, focus, minorRadius, pId, end));
      return;
    }
    case "ellipse": {
      const r = resolve(s, segId);
      if (r?.kind !== "ellipse") return;
      const split = closestOnEllipse(r.frame, at);
      const { center, focus, minorRadius } = seg;
      const pId = insertPoint(s, split.x, split.y);
      deleteEntity(s, segId);
      piece(s, source, insertEllipseArcRaw(s, center, focus, minorRadius, pId, pId));
      return;
    }
    case "circle":
    case "spline":
      return;
  }
}

/* ── trim ───────────────────────────────────────────────────────────────────────────────────────── */

/** The crossings bracketing parameter `atT` strictly inside (0, 1). */
function bracket(hits: readonly { t: number }[], atT: number): { lo: number | null; hi: number | null } {
  let lo: number | null = null;
  let hi: number | null = null;
  for (const { t } of hits) {
    if (t <= PARAM_EPS || t >= 1 - PARAM_EPS) continue;
    if (t <= atT && (lo === null || t > lo)) lo = t;
    if (t >= atT && (hi === null || t < hi)) hi = t;
  }
  return { lo, hi };
}

/**
 * Remove the piece of `segId` between the crossings that bracket `at`. A segment that crosses nothing
 * is deleted; a full circle or ellipse needs two crossings and becomes the complementary arc.
 */
export function trimSegment(s: Sketch, segId: SketchId, at: Vec2): void {
  const seg = s.segments[segId];
  const r = resolve(s, segId);
  if (!seg || !r) return;
  const hits = segmentIntersections(s, segId);
  if (hits.length === 0) {
    deleteEntity(s, segId);
    return;
  }
  if (r.kind === "line" && seg.type === "line") trimLine(s, seg, r, at, hits);
  else if (r.kind === "arc" && seg.type === "arc") trimArc(s, seg, r, at, hits);
  else if (r.kind === "circle" && seg.type === "circle") trimCircle(s, seg, r, at, hits);
  else if (r.kind === "ellipse" && (seg.type === "ellipse" || seg.type === "ellipseArc")) {
    trimEllipse(s, seg, r, at, hits);
  }
}

type Hit = { point: Vec2; t: number };

function trimLine(s: Sketch, seg: Extract<SketchSegment, { type: "line" }>, r: ResolvedLine, at: Vec2, hits: Hit[]): void {
  const { lo, hi } = bracket(hits, paramOf(r, at));
  const pointAt = (t: number): Vec2 => v2(r.a.x + r.dir.x * t, r.a.y + r.dir.y * t);
  const { id, a: aId, b: bId } = seg;
  deleteEntity(s, id);
  if (lo !== null) {
    const p = pointAt(lo);
    insertLine(s, aId, insertPoint(s, p.x, p.y));
  }
  if (hi !== null) {
    const p = pointAt(hi);
    insertLine(s, insertPoint(s, p.x, p.y), bId);
  }
}

const pointOnCircleAt = (center: Vec2, radius: number, ang: number): Vec2 =>
  v2(center.x + Math.cos(ang) * radius, center.y + Math.sin(ang) * radius);

function trimArc(s: Sketch, seg: Extract<SketchSegment, { type: "arc" }>, r: ResolvedArc, at: Vec2, hits: Hit[]): void {
  const { lo, hi } = bracket(hits, paramOf(r, at));
  const { id, center, start, end, radius } = seg;
  const angAt = (t: number) => r.startAng + r.span * t;
  deleteEntity(s, id);
  if (lo !== null) {
    const p = pointOnCircleAt(r.center, radius, angAt(lo));
    insertArc(s, center, start, insertPoint(s, p.x, p.y), radius);
  }
  if (hi !== null) {
    const p = pointOnCircleAt(r.center, radius, angAt(hi));
    insertArc(s, center, insertPoint(s, p.x, p.y), end, radius);
  }
}

/**
 * The gap between consecutive (sorted, wrapping) crossing angles that contains `atAng`: the piece a
 * trim of a closed curve removes. Returned as [removeStart, removeEnd]; the kept arc runs from
 * removeEnd CCW to removeStart.
 */
function removedGap(sorted: readonly number[], atAng: number): [number, number] {
  for (let i = 0; i < sorted.length; i++) {
    const a0 = sorted[i]!;
    const a1 = sorted[(i + 1) % sorted.length]!;
    if (angleInArc(atAng, a0, arcSpan(a0, a1))) return [a0, a1];
  }
  return [sorted[sorted.length - 1]!, sorted[0]!];
}

function trimCircle(s: Sketch, seg: Extract<SketchSegment, { type: "circle" }>, r: ResolvedCircle, at: Vec2, hits: Hit[]): void {
  if (hits.length < 2) {
    deleteEntity(s, seg.id);
    return;
  }
  const angs = hits.map((h) => angleOf(r.center, h.point)).sort((a, b) => a - b);
  const [removeStart, removeEnd] = removedGap(angs, angleOf(r.center, at));
  const { id, center, radius } = seg;
  const keepStart = pointOnCircleAt(r.center, radius, removeEnd);
  const keepEnd = pointOnCircleAt(r.center, radius, removeStart);
  deleteEntity(s, id);
  const ps = insertPoint(s, keepStart.x, keepStart.y);
  const pe = insertPoint(s, keepEnd.x, keepEnd.y);
  insertArc(s, center, ps, pe, radius);
}

/**
 * Trim an ellipse or elliptical arc between the crossings bracketing the click: a closed conic becomes
 * the complementary arc; an arc loses its bracketed middle and keeps up to two stubs.
 */
function trimEllipse(
  s: Sketch,
  seg: Extract<SketchSegment, { type: "ellipse" | "ellipseArc" }>,
  r: ResolvedEllipse,
  at: Vec2,
  hits: Hit[],
): void {
  const { id, center, focus, minorRadius } = seg;
  if (r.startParam === null || seg.type === "ellipse") {
    if (hits.length < 2) {
      deleteEntity(s, id);
      return;
    }
    const params = hits.map((h) => ellipseParam(r.frame, h.point)).sort((a, b) => a - b);
    const [removeStart, removeEnd] = removedGap(params, ellipseParam(r.frame, at));
    const keepStart = ellipsePoint(r.frame, removeEnd);
    const keepEnd = ellipsePoint(r.frame, removeStart);
    deleteEntity(s, id);
    const ps = insertPoint(s, keepStart.x, keepStart.y);
    const pe = insertPoint(s, keepEnd.x, keepEnd.y);
    insertEllipseArcRaw(s, center, focus, minorRadius, ps, pe);
    return;
  }
  const { lo, hi } = bracket(hits, paramOf(r, at));
  if (lo === null && hi === null) {
    deleteEntity(s, id);
    return;
  }
  const startParam = r.startParam;
  const pointAtParam = (t: number): Vec2 => ellipsePoint(r.frame, startParam + r.span * t);
  const { start, end } = seg;
  deleteEntity(s, id);
  if (lo !== null) {
    const p = pointAtParam(lo);
    insertEllipseArcRaw(s, center, focus, minorRadius, start, insertPoint(s, p.x, p.y));
  }
  if (hi !== null) {
    const p = pointAtParam(hi);
    insertEllipseArcRaw(s, center, focus, minorRadius, insertPoint(s, p.x, p.y), end);
  }
}

/* ── extend ─────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Extend the end of line `segId` nearest `at` to the first segment it would reach — a line, a circle
 * or arc, or an ellipse or elliptical arc — beyond its current end. No-op if it reaches nothing.
 */
export function extendSegment(s: Sketch, segId: SketchId, at: Vec2): void {
  const seg = s.segments[segId];
  if (!seg || seg.type !== "line") return;
  const a = ptVec(s, seg.a);
  const b = ptVec(s, seg.b);
  if (!a || !b) return;
  const nearA = len(sub(at, a)) < len(sub(at, b));
  const movingId = nearA ? seg.a : seg.b;
  const fixedPt = nearA ? b : a;
  const movingPt = nearA ? a : b;
  const dir = normalize(sub(movingPt, fixedPt));
  if (len(dir) < EPS) return;
  const startParam = dot(sub(movingPt, fixedPt), dir);

  let bestT = Infinity;
  let bestPoint: Vec2 | null = null;
  for (const otherId of s.segmentOrder) {
    if (otherId === segId) continue;
    const o = resolve(s, otherId);
    if (!o) continue;
    let cands: Vec2[];
    switch (o.kind) {
      case "line": {
        const hit = lineLineIntersect(fixedPt, dir, o.a, o.dir);
        cands = hit ? [hit.point] : [];
        break;
      }
      case "circle":
      case "arc":
        cands = lineCircleIntersect(fixedPt, dir, o.center, o.radius).map((h) => h.point);
        break;
      case "ellipse":
        cands = lineEllipseIntersect(fixedPt, dir, o.frame);
        break;
    }
    for (const p of cands) {
      if (!onSegment(o, p)) continue;
      const t = dot(sub(p, fixedPt), dir);
      if (t > startParam + PARAM_EPS && t < bestT) {
        bestT = t;
        bestPoint = p;
      }
    }
  }
  const mp = s.points[movingId];
  if (bestPoint && mp) {
    mp.x = bestPoint.x;
    mp.y = bestPoint.y;
  }
}

/* ── fillet and chamfer: two lines meeting at a point, through `planCorner` ───────────────────── */

/** The two lines that meet at `pointId`, and their far ends — or null unless there are exactly two. */
function cornerLines(s: Sketch, pointId: SketchId) {
  const lines = s.segmentOrder
    .map((id) => s.segments[id])
    .filter(
      (seg): seg is Extract<SketchSegment, { type: "line" }> =>
        !!seg && seg.type === "line" && (seg.a === pointId || seg.b === pointId),
    );
  if (lines.length !== 2) return null;
  const [l1, l2] = lines as [Extract<SketchSegment, { type: "line" }>, Extract<SketchSegment, { type: "line" }>];
  const v = ptVec(s, pointId);
  const far1 = ptVec(s, l1.a === pointId ? l1.b : l1.a);
  const far2 = ptVec(s, l2.a === pointId ? l2.b : l2.a);
  if (!v || !far1 || !far2) return null;
  return { l1, l2, v, far1, far2 };
}

/** The corner point moves to `p0` on the first line; a fresh point at `p1` ends the second. */
function cutCorner(s: Sketch, pointId: SketchId, l2: Extract<SketchSegment, { type: "line" }>, p0: Vec2, p1: Vec2): SketchId {
  const corner = s.points[pointId]!;
  corner.x = p0.x;
  corner.y = p0.y;
  const p1Id = insertPoint(s, p1.x, p1.y);
  if (l2.a === pointId) l2.a = p1Id;
  else l2.b = p1Id;
  return p1Id;
}

/** Angle below which (or within which of a U-turn) two lines at a point have no corner to treat. */
const CORNER_ANGLE_TOL = 1e-4;

/**
 * Round the corner at `pointId` — shared by exactly two lines — with a tangent arc of `radius`: the lines
 * are cut back to the tangent points and the arc inserted between them. Returns the arc's id, or null
 * when the point is not a clean two-line corner or the radius does not fit.
 */
export function filletCorner(s: Sketch, pointId: SketchId, radius: number): SketchId | null {
  if (radius <= 0) return null;
  const c = cornerLines(s, pointId);
  if (!c) return null;
  const planned = planCorner(c.far1, c.v, c.far2, "fillet", radius, { angleTol: CORNER_ANGLE_TOL });
  if (planned.kind !== "plan" || !planned.plan.arc) return null;
  const { back, p0, p1, arc } = planned.plan;
  if (back >= len(sub(c.far1, c.v)) - EPS || back >= len(sub(c.far2, c.v)) - EPS) return null;
  // What held the corner and its two lines (a regular polygon's vertex on its circle, its sides equal) now holds a
  // VIRTUAL SHARP: a construction point where the corner was, on two construction lines along the old sides. Left on the
  // cut lines and the tangent point, those constraints pulled the fillet out of shape (a polygon's rounded corner came
  // out at radius 2.95, not the 3 asked for). The cut lines lie along the construction lines.
  const holds = (id: SketchId) => s.constraintOrder.some((cid) => s.constraints[cid]?.entities.includes(id));
  const sharp = holds(pointId) || holds(c.l1.id) || holds(c.l2.id) ? virtualSharp(s, pointId, c) : null;
  const p1Id = cutCorner(s, pointId, c.l2, p0, p1);
  const centerId = insertPoint(s, arc.center.x, arc.center.y);
  // An arc runs CCW from start to end, so a left turn goes p0 → p1 and a right turn p1 → p0.
  const arcId = arc.ccw ? insertArc(s, centerId, pointId, p1Id, radius) : insertArc(s, centerId, p1Id, pointId, radius);
  if (sharp) {
    addConstraint(s, "pointOnLine", [pointId, sharp.side1]);
    addConstraint(s, "pointOnLine", [p1Id, sharp.side2]);
  }
  // The fillet is what was asked for: tangent to both lines, at its radius. Tangency is held as each line square to a
  // construction radius to its end: a line-to-arc tangent through a point the two share is a double root, which the
  // solve's diagnosis reads as redundant and which holds nothing.
  for (const [line, end] of [[c.l1.id, pointId], [c.l2.id, p1Id]] as const) {
    const spoke = insertLine(s, centerId, end);
    (s.segments[spoke] as { construction?: boolean }).construction = true;
    addConstraint(s, "perpendicular", [line, spoke]);
  }
  addConstraint(s, "radius", [arcId], radius);
  return arcId;
}

/** A constraint added as a tool adds one. */
function addConstraint(s: Sketch, kind: SketchConstraint["kind"], entities: SketchId[], value?: number): SketchId {
  const id = newSketchId("c");
  s.constraints[id] = { id, kind, entities, ...(value === undefined ? {} : { value }) };
  s.constraintOrder.push(id);
  return id;
}

/**
 * The corner at `pointId` kept as construction: a point there and a construction line along each old side, which take
 * over every constraint on the corner and on the two lines. Before the corner is cut.
 */
function virtualSharp(s: Sketch, pointId: SketchId, c: NonNullable<ReturnType<typeof cornerLines>>): { point: SketchId; side1: SketchId; side2: SketchId } {
  const at = s.points[pointId]!;
  const point = insertPoint(s, at.x, at.y);
  s.points[point]!.construction = true;
  const far = (l: Extract<SketchSegment, { type: "line" }>) => (l.a === pointId ? l.b : l.a);
  const side1 = insertLine(s, far(c.l1), point);
  const side2 = insertLine(s, point, far(c.l2));
  for (const id of [side1, side2]) (s.segments[id] as { construction?: boolean }).construction = true;
  const moved: Record<SketchId, SketchId> = { [pointId]: point, [c.l1.id]: side1, [c.l2.id]: side2 };
  for (const cid of s.constraintOrder) {
    const k = s.constraints[cid];
    if (k && k.entities.some((e) => e in moved)) k.entities = k.entities.map((e) => moved[e] ?? e);
  }
  return { point, side1, side2 };
}

/**
 * Chamfer the corner at `pointId` — shared by exactly two lines — cutting the first line back by
 * `distance1` and the second by `distance2`, joined by a straight segment. Returns the new segment's id,
 * or null when it is not a clean two-line corner or a distance does not fit.
 */
export function chamferCorner(s: Sketch, pointId: SketchId, distance1: number, distance2: number = distance1): SketchId | null {
  if (distance1 <= 0 || distance2 <= 0) return null;
  const c = cornerLines(s, pointId);
  if (!c) return null;
  const planned = planCorner(c.far1, c.v, c.far2, "chamfer", distance1, {
    size2: distance2,
    angleTol: CORNER_ANGLE_TOL,
  });
  if (planned.kind !== "plan") return null;
  if (distance1 >= len(sub(c.far1, c.v)) - EPS || distance2 >= len(sub(c.far2, c.v)) - EPS) return null;
  const p1Id = cutCorner(s, pointId, c.l2, planned.plan.p0, planned.plan.p1);
  return insertLine(s, pointId, p1Id);
}

/* ── construction toggle ────────────────────────────────────────────────────────────────────────── */

/**
 * Flip the listed segments between profile and construction (reference) geometry. A mixed selection
 * goes to the majority's opposite, so the action is predictable.
 */
export function toggleConstruction(s: Sketch, ids: readonly SketchId[]): void {
  const segs = ids.map((id) => s.segments[id]).filter((x): x is SketchSegment => !!x);
  if (segs.length === 0) return;
  const makeConstruction = segs.filter((sg) => sg.construction).length <= segs.length / 2;
  for (const sg of segs) sg.construction = makeConstruction;
}

/**
 * Fix the points of `ids` where they stand (the solver holds a fixed point), or free them when every one is already
 * fixed. A segment stands for its own points. A point the model places (`from`) is the projection's, and is left alone.
 */
export function toggleFixed(s: Sketch, ids: readonly SketchId[]): void {
  const pts = new Set<SketchId>();
  for (const id of ids) {
    if (s.points[id]) pts.add(id);
    const sg = s.segments[id];
    if (sg) for (const p of segmentPointIds(sg)) pts.add(p);
  }
  const own = [...pts].map((id) => s.points[id]!).filter((p) => p && p.from == null);
  if (own.length === 0) return;
  const fix = !own.every((p) => p.fixed);
  for (const p of own) {
    if (fix) p.fixed = true;
    else delete p.fixed;
  }
}

/* ── break, divide, scale ───────────────────────────────────────────────────────────────────────── */

/** The points where `segId` crosses another curve, strictly inside it, one per place. */
function interiorCrossings(s: Sketch, segId: SketchId): Vec2[] {
  const out: Vec2[] = [];
  // A closed curve has no ends: every crossing counts.
  const closed = s.segments[segId]?.type === "circle" || s.segments[segId]?.type === "ellipse";
  for (const h of segmentIntersections(s, segId)) {
    if (!closed && (h.t <= PARAM_EPS || h.t >= 1 - PARAM_EPS)) continue;
    if (out.some((p) => len(sub(p, h.point)) < 1e-6)) continue;
    out.push(h.point);
  }
  return out;
}

/**
 * Cut a segment at points along it, the last first, so each cut lands on the piece still holding the points before
 * it (`splitSegmentAt` puts the earlier piece first). Returns the pieces, in order along the segment.
 */
function splitAtPoints(s: Sketch, segId: SketchId, points: readonly Vec2[]): SketchId[] {
  const r = resolve(s, segId);
  if (!r || points.length === 0) return [segId];
  const ordered = [...points].sort((p, q) => paramOf(r, p) - paramOf(r, q));
  const pieces: SketchId[] = [];
  let current = segId;
  for (let i = ordered.length - 1; i >= 0; i--) {
    const before = s.segmentOrder.length;
    splitSegmentAt(s, current, ordered[i]!);
    if (s.segmentOrder.length < before + 1 || s.segments[current]) break;
    const n = s.segmentOrder.length;
    pieces.unshift(s.segmentOrder[n - 1]!);
    current = s.segmentOrder[n - 2]!;
  }
  pieces.unshift(current);
  return pieces;
}

/** A full circle cut into arcs at the angles given (at least two), counter-clockwise; the circle is removed. */
function circleIntoArcs(s: Sketch, segId: SketchId, angles: readonly number[]): SketchId[] {
  const seg = s.segments[segId];
  if (seg?.type !== "circle" || angles.length < 2) return [segId];
  const c = ptVec(s, seg.center);
  if (!c) return [segId];
  const sorted = [...angles].map((a) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)).sort((a, b) => a - b);
  const { center, radius, construction } = seg;
  const source = seg.of ?? segId;
  const pts = sorted.map((a) => insertPoint(s, c.x + Math.cos(a) * radius, c.y + Math.sin(a) * radius));
  deleteEntity(s, segId);
  return pts.map((p, i) => {
    const id = insertArc(s, center, p, pts[(i + 1) % pts.length]!, radius);
    piece(s, source, id);
    if (construction) s.segments[id]!.construction = true;
    return id;
  });
}

/**
 * BREAK a curve at every place another curve crosses it, keeping every piece (a trim that removes nothing). A line,
 * an arc and an elliptical arc are cut where they are crossed; a full circle needs two crossings and becomes arcs.
 * Returns the pieces, or the segment alone when nothing crosses it.
 */
export function breakAtCrossings(s: Sketch, segId: SketchId): SketchId[] {
  const seg = s.segments[segId];
  if (!seg) return [];
  const at = interiorCrossings(s, segId);
  if (seg.type === "circle") {
    const c = ptVec(s, seg.center);
    return c ? circleIntoArcs(s, segId, at.map((p) => angleOf(c, p))) : [segId];
  }
  if (seg.type !== "line" && seg.type !== "arc" && seg.type !== "ellipseArc") return [segId];
  return splitAtPoints(s, segId, at);
}

/**
 * DIVIDE a curve into `count` equal pieces (equal length along a line or a circle's arc, equal parameter along an
 * elliptical arc). A full circle becomes `count` equal arcs. Splines are not divided (they have no length a sketch
 * point can be put at exactly): the segment comes back alone.
 */
export function divideSegment(s: Sketch, segId: SketchId, count: number): SketchId[] {
  const seg = s.segments[segId];
  const r = resolve(s, segId);
  const n = Math.max(2, Math.round(count));
  if (!seg || !r) return [];
  if (seg.type === "circle" && r.kind === "circle") {
    return circleIntoArcs(s, segId, Array.from({ length: n }, (_, i) => (i / n) * 2 * Math.PI));
  }
  const at: Vec2[] = [];
  for (let i = 1; i < n; i++) {
    const f = i / n;
    if (r.kind === "line") at.push(add(r.a, scale(r.dir, f)));
    else if (r.kind === "arc") {
      const a = r.startAng + r.span * f;
      at.push(v2(r.center.x + Math.cos(a) * r.radius, r.center.y + Math.sin(a) * r.radius));
    } else if (r.kind === "ellipse" && r.startParam !== null) at.push(ellipsePoint(r.frame, r.startParam + r.span * f));
  }
  if (!at.length) return [segId];
  return splitAtPoints(s, segId, at);
}

/** The constraint kinds whose value is a length: a sketch scaled by k has them k times. */
const LENGTH_KINDS = new Set(["distance", "horizontalDistance", "verticalDistance", "radius", "diameter", "pointLineDistance", "arcLength", "ordinateX", "ordinateY", "chamferDistance"]);

/**
 * SCALE the listed geometry about `center` by `factor` (a segment stands for its points; radii scale too), or a scaled
 * copy of it. A dimension that lies wholly within what is scaled scales with it, so the sketch keeps solving to the
 * scaled shape; one that reaches outside is left for the person to change. Returns the ids now scaled.
 */
export function scaleEntities(s: Sketch, ids: readonly SketchId[], factor: number, center: Vec2, copy = false): SketchId[] {
  if (!(factor > 0) || !Number.isFinite(factor)) return [];
  let targets = ids.filter((id) => s.points[id] || s.segments[id]);
  if (copy) {
    const pts = new Set(s.pointOrder);
    const segs = new Set(s.segmentOrder);
    moveEntities(s, targets, 0, 0, true);
    targets = [...s.pointOrder.filter((id) => !pts.has(id)), ...s.segmentOrder.filter((id) => !segs.has(id))];
  }
  const pts = new Set<SketchId>();
  const segs = new Set<SketchId>();
  for (const id of targets) {
    if (s.points[id]) pts.add(id);
    const sg = s.segments[id];
    if (sg) {
      segs.add(id);
      for (const p of segmentPointIds(sg)) pts.add(p);
    }
  }
  for (const id of pts) {
    const p = s.points[id]!;
    if (p.from != null) continue;
    p.x = center.x + (p.x - center.x) * factor;
    p.y = center.y + (p.y - center.y) * factor;
  }
  for (const id of segs) {
    const sg = s.segments[id]!;
    if (sg.type === "circle" || sg.type === "arc") sg.radius *= factor;
    else if (sg.type === "ellipse" || sg.type === "ellipseArc") sg.minorRadius *= factor;
  }
  if (!copy) {
    const inside = (e: SketchId) => {
      if (s.points[e]) return pts.has(e);
      const sg = s.segments[e];
      return !!sg && segmentPointIds(sg).every((p) => pts.has(p));
    };
    for (const cid of s.constraintOrder) {
      const c = s.constraints[cid];
      if (c && c.value != null && LENGTH_KINDS.has(c.kind) && c.entities.every(inside)) c.value *= factor;
    }
  }
  return [...pts, ...segs];
}

/* ── blend, conic ───────────────────────────────────────────────────────────────────────────────── */

/**
 * The direction a curve LEAVES through its end point `pointId`, continuing past it: along a line away from its other
 * end, along an arc's tangent, along a spline's last leg. Null when the point is not an end of the segment.
 */
export function endTangent(s: Sketch, segId: SketchId, pointId: SketchId): Vec2 | null {
  const seg = s.segments[segId];
  const p = ptVec(s, pointId);
  if (!seg || !p) return null;
  if (seg.type === "line") {
    if (seg.a !== pointId && seg.b !== pointId) return null;
    const q = ptVec(s, seg.a === pointId ? seg.b : seg.a);
    return q ? normalize(sub(p, q)) : null;
  }
  if (seg.type === "arc") {
    const c = ptVec(s, seg.center);
    if (!c) return null;
    const radial = normalize(sub(p, c));
    // CCW from start to end: leaving through the end goes on CCW, leaving back through the start goes CW.
    if (seg.end === pointId) return v2(-radial.y, radial.x);
    if (seg.start === pointId) return v2(radial.y, -radial.x);
    return null;
  }
  if (seg.type === "spline") {
    const i = seg.points.indexOf(pointId);
    if (i !== 0 && i !== seg.points.length - 1) return null;
    const q = ptVec(s, seg.points[i === 0 ? 1 : seg.points.length - 2]!);
    return q ? normalize(sub(p, q)) : null;
  }
  return null;
}

/** A constraint written straight into the sketch (the 3D editor's `insertConstraint` checks its solve chain). */
function constrain(s: Sketch, kind: SketchConstraint["kind"], entities: SketchId[], value?: number): SketchId {
  const id = newSketchId("c");
  s.constraints[id] = { id, kind, entities, ...(value !== undefined ? { value } : {}) };
  s.constraintOrder.push(id);
  return id;
}

/**
 * The constraint that holds a blend's handle `handle` (a construction line from the end `pointId` along the blend)
 * tangent to the curve `segId` it leaves there: parallel to a line, square to an arc's radius, parallel to a NURBS
 * spline's last leg. Each is a constraint the solver keeps, so the blend stays tangent when the curves move.
 */
function holdTangent(s: Sketch, segId: SketchId, pointId: SketchId, handle: SketchId): void {
  const seg = s.segments[segId];
  const helper = (a: SketchId, b: SketchId) => {
    const id = insertLine(s, a, b);
    s.segments[id]!.construction = true;
    return id;
  };
  if (seg?.type === "line") constrain(s, "parallel", [handle, segId]);
  else if (seg?.type === "arc") constrain(s, "perpendicular", [handle, helper(seg.center, pointId)]);
  else if (seg?.type === "spline" && seg.nurbs) {
    const i = seg.points.indexOf(pointId);
    const next = seg.points[i === 0 ? 1 : seg.points.length - 2];
    if (next) constrain(s, "parallel", [handle, helper(pointId, next)]);
  }
}

/**
 * A BLEND CURVE: the cubic that leaves one curve's end and arrives at another's, tangent to both (G1), as a degree-3
 * NURBS through the two end points with its handles along the end directions, each a third of the gap long. The end
 * points are shared, so the blend is joined to both curves; each handle is a construction line held tangent to its curve
 * (`holdTangent`), so the solver keeps the tangency, and a handle's length stays free to drag. Null when either pick is
 * not a curve's end.
 */
export function insertBlendCurve(
  s: Sketch,
  from: { segment: SketchId; point: SketchId },
  to: { segment: SketchId; point: SketchId },
): SketchId | null {
  const t0 = endTangent(s, from.segment, from.point);
  const t1 = endTangent(s, to.segment, to.point);
  const p0 = ptVec(s, from.point);
  const p3 = ptVec(s, to.point);
  if (!t0 || !t1 || !p0 || !p3 || from.point === to.point) return null;
  const k = len(sub(p3, p0)) / 3;
  if (k < EPS) return null;
  const h0 = add(p0, scale(t0, k));
  const h1 = add(p3, scale(t1, k));
  const a = insertPoint(s, h0.x, h0.y);
  const b = insertPoint(s, h1.x, h1.y);
  for (const id of [a, b]) s.points[id]!.construction = true;
  const blend = insertNurbs(s, [from.point, a, b, to.point], { degree: 3, knots: [0, 1], mults: [4, 4] });
  for (const [end, handle, seg] of [[from.point, a, from.segment], [to.point, b, to.segment]] as const) {
    const line = insertLine(s, end, handle);
    s.segments[line]!.construction = true;
    holdTangent(s, seg, end, line);
  }
  return blend;
}

/**
 * A CONIC from `start` to `end` whose tangents there meet at `apex`, of shape `rho` in (0, 1): the exact rational
 * quadratic (weights 1, rho / (1 - rho), 1). rho 0.5 is a parabola, less an ellipse's arc, more a hyperbola's; the curve
 * passes the chord's middle at rho of the way to the apex; rho is held by a `conicRho` dimension. Returns the segment id,
 * or null for a degenerate pick.
 */
export function insertConic(s: Sketch, start: Vec2, end: Vec2, apex: Vec2, rho: number): SketchId | null {
  if (!(rho > 0 && rho < 1)) return null;
  const chord = sub(end, start);
  const cross = chord.x * (apex.y - start.y) - chord.y * (apex.x - start.x);
  if (len(chord) < EPS || Math.abs(cross) < EPS * Math.max(1, dot(chord, chord))) return null;
  const ids = [insertPoint(s, start.x, start.y), insertPoint(s, apex.x, apex.y), insertPoint(s, end.x, end.y)];
  s.points[ids[1]!]!.construction = true;
  const conic = insertNurbs(s, ids, { degree: 2, weights: [1, rho / (1 - rho), 1], knots: [0, 1], mults: [3, 3] });
  // Its shape held as a dimension the solve keeps and a person can type again.
  constrain(s, "conicRho", [conic], rho);
  return conic;
}

/**
 * The second distance of a DISTANCE-AND-ANGLE chamfer at `pointId`: the cut leaves the first line `distance` from the
 * corner at `angle` (radians) to that line, and meets the second line this far from the corner (the sine rule in the
 * triangle the cut makes). Null when the corner is not two lines or the cut never meets the second line.
 */
export function chamferSecondDistance(s: Sketch, pointId: SketchId, distance: number, angle: number): number | null {
  const c = cornerLines(s, pointId);
  if (!c || !(distance > 0) || !(angle > 0 && angle < Math.PI)) return null;
  const u1 = normalize(sub(c.far1, c.v));
  const u2 = normalize(sub(c.far2, c.v));
  const corner = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))));
  const far = Math.sin(angle + corner);
  if (far <= EPS) return null;
  return (distance * Math.sin(angle)) / far;
}
