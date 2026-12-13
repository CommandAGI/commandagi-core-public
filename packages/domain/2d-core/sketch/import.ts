/**
 * DXF AND SVG INTO A SKETCH — the readers that put a drawing from another tool into a constrained sketch.
 *
 * `sketchToDxf` (./dxf.ts) writes a sketch for a machine; this reads the two 2D interchange formats a person
 * brings back: a DXF from any CAD or CAM program, and an SVG from a drawing app or a laser workflow.
 *
 * EXACT CURVES, NOT CHORDS. Every entity becomes the sketch segment that IS the same curve: LINE → line,
 * CIRCLE → circle, ARC and a polyline's bulge → arc, ELLIPSE → ellipse or ellipseArc (the centre + focus +
 * minor radius form of ./model.ts), SPLINE → a spline with its own degree, knots and weights. In SVG a
 * cubic Bézier is a one-span degree-3 NURBS, a quadratic is raised to one exactly, and an elliptical arc
 * stays an arc. A transform (a block's insertion, an SVG `transform`, the unit scale and SVG's y-down
 * flip) is affine, so it is applied to the curve's own description: a circle under a similarity is still a
 * circle, under a skew it is an ellipse, and a mirror turns an arc's direction round.
 *
 * ONE POINT AT A SHARED END. Two curves that end within the tolerance of each other share one sketch
 * point, so an outline drawn as separate entities is a closed profile the region detector finds and an
 * extrude uses. Centres and control points are never merged.
 *
 * UNITS ARE DECLARED OR ASSUMED, AND AN ASSUMPTION IS SAID. A DXF says its unit in `$INSUNITS`; with none
 * (or 0, unitless) it is read as millimetres and `units.assumed` is true. An SVG with an absolute unit on
 * its `width` and a `viewBox` is scaled exactly; one without is in CSS pixels at 96 dpi, which is an
 * assumption about what its author meant, so it is reported the same way.
 *
 * WHAT IS NOT READ IS LISTED in `skipped`, by entity and reason (TEXT, HATCH, a 3D polyline, an SVG
 * `<use>` …). Nothing is guessed silently. Constraints do not travel: neither format has them.
 *
 * Pure and dependency-free, like everything in `packages/domain/2d-core`: no DOM (the SVG reader is a
 * small tag scanner).
 */

import type { Vec2 } from "../2d/geometry.js";
import { nurbsProblem, type NurbsSpec } from "../geometry/curves/nurbs.js";
import { emptySketch, type Sketch, type SketchId } from "./model.js";
import { insertArc, insertCircle, insertLine, insertPoint, newSketchId } from "./edit.js";

/** A sketch's length unit. */
export type ImportUnit = "mm" | "cm" | "m" | "in" | "ft";

const MM_PER: Record<ImportUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

export interface DrawingImportOptions {
  /** The sketch's unit, which every coordinate is scaled into. Default `mm`. */
  unit?: ImportUnit;
  /** Two ends closer than this (in the sketch's unit) are one point. Default 1e-6 of the drawing's size, at least 1e-9. */
  tolerance?: number;
}

export interface DrawingImport {
  sketch: Sketch;
  /** Segments added to the sketch. */
  segments: number;
  /** The unit the file was in, and whether that was assumed rather than declared. */
  units: { from: string; assumed: boolean };
  /** What was not read, each with its reason. */
  skipped: { entity: string; reason: string }[];
  /** What was read with a stated approximation (a DXF spline given only by fit points). */
  notes: string[];
}

/* ── the shared middle: curves in drawing coordinates, an affine transform, and the sketch they make ── */

/** x' = a x + c y + e, y' = b x + d y + f (SVG's matrix order). */
type Affine = [number, number, number, number, number, number];
const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

const compose = (m: Affine, n: Affine): Affine => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m: Affine, p: Vec2): Vec2 => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
const applyLinear = (m: Affine, v: Vec2): Vec2 => ({ x: m[0] * v.x + m[2] * v.y, y: m[1] * v.x + m[3] * v.y });
const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
const scaling = (sx: number, sy = sx): Affine => [sx, 0, 0, sy, 0, 0];
const rotation = (rad: number): Affine => [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 0, 0];

/**
 * One curve as the file describes it. An elliptical arc (circles included) is `c + u cos t + v sin t` for t
 * from `t0` up to `t1`; `full` is the whole closed curve. A NURBS carries a flat knot vector.
 */
type Curve =
  | { kind: "line"; a: Vec2; b: Vec2; construction?: boolean }
  | { kind: "conic"; c: Vec2; u: Vec2; v: Vec2; t0: number; t1: number; full: boolean; construction?: boolean }
  | { kind: "nurbs"; degree: number; poles: Vec2[]; weights: number[] | null; flat: number[]; periodic: boolean; construction?: boolean }
  | { kind: "fit"; points: Vec2[]; closed: boolean; construction?: boolean }
  | { kind: "point"; p: Vec2 };

function transformCurve(m: Affine, c: Curve): Curve {
  switch (c.kind) {
    case "line":
      return { ...c, a: apply(m, c.a), b: apply(m, c.b) };
    case "conic":
      return { ...c, c: apply(m, c.c), u: applyLinear(m, c.u), v: applyLinear(m, c.v) };
    case "nurbs":
      return { ...c, poles: c.poles.map((p) => apply(m, p)) };
    case "fit":
      return { ...c, points: c.points.map((p) => apply(m, p)) };
    case "point":
      return { kind: "point", p: apply(m, c.p) };
  }
}

const TAU = Math.PI * 2;
const at = (c: Extract<Curve, { kind: "conic" }>, t: number): Vec2 => ({
  x: c.c.x + c.u.x * Math.cos(t) + c.v.x * Math.sin(t),
  y: c.c.y + c.u.y * Math.cos(t) + c.v.y * Math.sin(t),
});

/** The principal axes of `c + u cos t + v sin t`: the semi-axes a ≥ b and the major direction. */
function principal(u: Vec2, v: Vec2): { a: number; b: number; dir: Vec2 } {
  const uu = u.x * u.x + u.y * u.y;
  const vv = v.x * v.x + v.y * v.y;
  const uv = u.x * v.x + u.y * v.y;
  const s = 0.5 * Math.atan2(2 * uv, uu - vv);
  const A = { x: u.x * Math.cos(s) + v.x * Math.sin(s), y: u.y * Math.cos(s) + v.y * Math.sin(s) };
  const B = { x: -u.x * Math.sin(s) + v.x * Math.cos(s), y: -u.y * Math.sin(s) + v.y * Math.cos(s) };
  const la = Math.hypot(A.x, A.y);
  const lb = Math.hypot(B.x, B.y);
  if (la >= lb) return { a: la, b: lb, dir: { x: A.x / la, y: A.y / la } };
  return { a: lb, b: la, dir: { x: B.x / lb, y: B.y / lb } };
}

/** A flat knot vector as distinct values and multiplicities. */
function distinct(flat: readonly number[]): { knots: number[]; mults: number[] } {
  const knots: number[] = [];
  const mults: number[] = [];
  const eps = 1e-12 * Math.max(1, Math.abs(flat[flat.length - 1] ?? 1));
  for (const k of flat) {
    if (knots.length && Math.abs(k - knots[knots.length - 1]!) <= eps) mults[mults.length - 1]!++;
    else {
      knots.push(k);
      mults.push(1);
    }
  }
  return { knots, mults };
}

/**
 * A NURBS as the sketch holds it. A periodic curve arrives unwrapped (its first `degree` poles repeated, the
 * knot vector a period longer at each end, as DXF and ./dxf.ts write it) and is folded back to the stored
 * periodic form when that is exactly what it is; otherwise it stays an explicit-knot curve, which is the
 * same curve.
 */
function sketchNurbs(c: Extract<Curve, { kind: "nurbs" }>): { poles: Vec2[]; nurbs: NurbsSpec } | string {
  const d = c.degree;
  const rational = !!c.weights && c.weights.some((w) => Math.abs(w - c.weights![0]!) > 1e-12);
  if (c.periodic && c.poles.length > 2 * d) {
    const n = c.poles.length - d;
    const repeats = c.poles.slice(n).every((p, i) => Math.hypot(p.x - c.poles[i]!.x, p.y - c.poles[i]!.y) < 1e-9);
    if (repeats && c.flat.length === c.poles.length + d + 1) {
      const kv = distinct(c.flat.slice(d, c.flat.length - d));
      const nurbs: NurbsSpec = { degree: d, knots: kv.knots, mults: kv.mults, periodic: true, ...(rational ? { weights: c.weights!.slice(0, n) } : {}) };
      if (!nurbsProblem(nurbs, n)) return { poles: c.poles.slice(0, n), nurbs };
    }
  }
  const kv = distinct(c.flat);
  const nurbs: NurbsSpec = { degree: d, knots: kv.knots, mults: kv.mults, ...(rational ? { weights: [...c.weights!] } : {}) };
  const problem = nurbsProblem(nurbs, c.poles.length);
  return problem ?? { poles: c.poles, nurbs };
}

/** The curves, already in the sketch's unit, written into a new sketch with shared ends merged. */
function buildSketch(curves: readonly Curve[], tolerance: number | undefined, skipped: DrawingImport["skipped"]): { sketch: Sketch; segments: number } {
  const sketch = emptySketch();
  // The drawing's size sets the default tolerance.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (p: Vec2) => {
    x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
  };
  for (const c of curves) {
    if (c.kind === "line") { grow(c.a); grow(c.b); }
    else if (c.kind === "conic") { grow(c.c); grow({ x: c.c.x + Math.hypot(c.u.x, c.v.x), y: c.c.y + Math.hypot(c.u.y, c.v.y) }); grow({ x: c.c.x - Math.hypot(c.u.x, c.v.x), y: c.c.y - Math.hypot(c.u.y, c.v.y) }); }
    else if (c.kind === "nurbs") c.poles.forEach(grow);
    else if (c.kind === "fit") c.points.forEach(grow);
    else grow(c.p);
  }
  const size = Number.isFinite(x0) ? Math.max(x1 - x0, y1 - y0) : 1;
  const tol = tolerance ?? Math.max(1e-9, size * 1e-6);
  const cell = tol * 4;
  const grid = new Map<string, SketchId[]>();
  /** The end point at `p`: an existing one within the tolerance, else a new one. */
  const end = (p: Vec2): SketchId => {
    const gx = Math.floor(p.x / cell);
    const gy = Math.floor(p.y / cell);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const id of grid.get(`${gx + i},${gy + j}`) ?? []) {
          const q = sketch.points[id]!;
          if (Math.hypot(q.x - p.x, q.y - p.y) <= tol) return id;
        }
    const id = insertPoint(sketch, p.x, p.y);
    const key = `${gx},${gy}`;
    grid.set(key, [...(grid.get(key) ?? []), id]);
    return id;
  };
  const free = (p: Vec2): SketchId => insertPoint(sketch, p.x, p.y);
  let segments = 0;
  const mark = (id: SketchId, construction?: boolean) => {
    if (construction) (sketch.segments[id] as { construction?: boolean }).construction = true;
    segments++;
  };

  for (const c of curves) {
    switch (c.kind) {
      case "point":
        free(c.p);
        break;
      case "line": {
        if (Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y) <= tol) {
          skipped.push({ entity: "line", reason: "its two ends are one point" });
          break;
        }
        const a = end(c.a);
        const b = end(c.b);
        if (a === b) {
          skipped.push({ entity: "line", reason: "its two ends are one point" });
          break;
        }
        mark(insertLine(sketch, a, b), c.construction);
        break;
      }
      case "conic": {
        const ccw = c.u.x * c.v.y - c.u.y * c.v.x > 0;
        const { a, b, dir } = principal(c.u, c.v);
        if (a <= tol) {
          skipped.push({ entity: "arc", reason: "it has no size" });
          break;
        }
        const circular = Math.abs(a - b) <= 1e-9 * a;
        if (c.full) {
          const centre = free(c.c);
          if (circular) mark(insertCircle(sketch, centre, a), c.construction);
          else {
            const f = Math.sqrt(Math.max(0, a * a - b * b));
            const focus = free({ x: c.c.x + dir.x * f, y: c.c.y + dir.y * f });
            const id = newSketchId("seg");
            sketch.segments[id] = { id, type: "ellipse", center: centre, focus, minorRadius: b };
            sketch.segmentOrder.push(id);
            mark(id, c.construction);
          }
          break;
        }
        // Sketch arcs run counter-clockwise from start to end; a mirrored parameterization runs the other way.
        const p0 = at(c, c.t0);
        const p1 = at(c, c.t1);
        const [ps, pe] = ccw ? [p0, p1] : [p1, p0];
        const centre = free(c.c);
        const s = end(ps);
        const e = end(pe);
        if (circular) mark(insertArc(sketch, centre, s, e, a), c.construction);
        else {
          const f = Math.sqrt(Math.max(0, a * a - b * b));
          const focus = free({ x: c.c.x + dir.x * f, y: c.c.y + dir.y * f });
          const id = newSketchId("seg");
          sketch.segments[id] = { id, type: "ellipseArc", center: centre, focus, minorRadius: b, start: s, end: e };
          sketch.segmentOrder.push(id);
          mark(id, c.construction);
        }
        break;
      }
      case "nurbs": {
        const made = sketchNurbs(c);
        if (typeof made === "string") {
          skipped.push({ entity: "spline", reason: made });
          break;
        }
        const clampedEnds = !made.nurbs.periodic;
        const ids = made.poles.map((p, i) => (clampedEnds && (i === 0 || i === made.poles.length - 1) ? end(p) : free(p)));
        const id = newSketchId("seg");
        sketch.segments[id] = { id, type: "spline", points: ids, closed: !!made.nurbs.periodic, nurbs: made.nurbs };
        sketch.segmentOrder.push(id);
        mark(id, c.construction);
        break;
      }
      case "fit": {
        if (c.points.length < 2) {
          skipped.push({ entity: "spline", reason: "fewer than two points" });
          break;
        }
        const ids = c.points.map((p, i) => (!c.closed && (i === 0 || i === c.points.length - 1) ? end(p) : free(p)));
        const id = newSketchId("seg");
        sketch.segments[id] = { id, type: "spline", points: ids, closed: c.closed };
        sketch.segmentOrder.push(id);
        mark(id, c.construction);
        break;
      }
    }
  }
  return { sketch, segments };
}

/* ── DXF ──────────────────────────────────────────────────────────────────────────────────────── */

/** `$INSUNITS` codes, in millimetres. */
const INSUNITS_MM: Record<number, [string, number]> = {
  1: ["in", 25.4], 2: ["ft", 304.8], 3: ["mi", 1609344], 4: ["mm", 1], 5: ["cm", 10], 6: ["m", 1000], 7: ["km", 1e6],
  8: ["µin", 25.4e-6], 9: ["mil", 0.0254], 10: ["yd", 914.4], 11: ["Å", 1e-7], 12: ["nm", 1e-6], 13: ["µm", 1e-3], 14: ["dm", 100],
};

type Group = [number, string];
interface DxfEntity {
  type: string;
  groups: Group[];
}

function dxfPairs(text: string): Group[] {
  const lines = text.split(/\r\n|\r|\n/);
  const out: Group[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    if (!Number.isFinite(code)) throw new Error(`DXF: line ${i + 1} is not a group code ("${lines[i]!.trim()}")`);
    out.push([code, lines[i + 1]!.trim()]);
  }
  return out;
}

const num = (e: DxfEntity, code: number, fallback = 0): number => {
  const g = e.groups.find(([c]) => c === code);
  const v = g ? Number.parseFloat(g[1]) : NaN;
  return Number.isFinite(v) ? v : fallback;
};
const str = (e: DxfEntity, code: number): string | undefined => e.groups.find(([c]) => c === code)?.[1];
const all = (e: DxfEntity, code: number): number[] => e.groups.filter(([c]) => c === code).map(([, v]) => Number.parseFloat(v));

/**
 * A drawing read from a DXF file. `$INSUNITS` scales it into `options.unit`; unitless or absent is read as
 * millimetres and reported as assumed. Blocks placed by INSERT are expanded with their insertion point,
 * scales and rotation.
 */
export function dxfToSketch(text: string, options: DrawingImportOptions = {}): DrawingImport {
  const pairs = dxfPairs(text);
  const skipped: DrawingImport["skipped"] = [];
  const notes: string[] = [];
  let insunits = 0;
  const entities: DxfEntity[] = [];
  const blocks = new Map<string, { base: Vec2; entities: DxfEntity[] }>();

  // Sections → entity lists. An entity runs from its `0` group to the next `0` group.
  let section = "";
  let current: DxfEntity | null = null;
  let block: { name: string; base: Vec2; entities: DxfEntity[] } | null = null;
  const flush = () => {
    if (!current) return;
    if (section === "ENTITIES") entities.push(current);
    else if (section === "BLOCKS") {
      if (current.type === "BLOCK") {
        block = { name: str(current, 2) ?? "", base: { x: num(current, 10), y: num(current, 20) }, entities: [] };
      } else if (current.type === "ENDBLK") {
        if (block) blocks.set(block.name, { base: block.base, entities: block.entities });
        block = null;
      } else block?.entities.push(current);
    }
    current = null;
  };
  for (let i = 0; i < pairs.length; i++) {
    const [code, value] = pairs[i]!;
    if (code === 0) {
      flush();
      if (value === "SECTION") {
        section = pairs[i + 1]?.[0] === 2 ? pairs[i + 1]![1] : "";
        i++;
        continue;
      }
      if (value === "ENDSEC") {
        section = "";
        continue;
      }
      if (value === "EOF") break;
      current = { type: value, groups: [] };
      continue;
    }
    if (section === "HEADER" && code === 9 && value === "$INSUNITS") {
      const next = pairs[i + 1];
      if (next && next[0] === 70) insunits = Number.parseInt(next[1], 10) || 0;
    }
    current?.groups.push([code, value]);
  }
  flush();

  const declared = INSUNITS_MM[insunits];
  const target = options.unit ?? "mm";
  const scale = (declared ? declared[1] : 1) / MM_PER[target];
  const curves: Curve[] = [];
  readDxfEntities(entities, scaling(scale), blocks, curves, skipped, notes, 0);
  const built = buildSketch(curves, options.tolerance, skipped);
  return { ...built, units: { from: declared ? declared[0] : "mm", assumed: !declared }, skipped, notes };
}

/** An OCS whose normal is −z mirrors x (the arbitrary axis algorithm for N = (0, 0, −1)). */
const ocs = (e: DxfEntity): Affine => (num(e, 230, 1) < 0 ? [-1, 0, 0, 1, 0, 0] : IDENTITY);

function readDxfEntities(
  list: readonly DxfEntity[],
  m: Affine,
  blocks: ReadonlyMap<string, { base: Vec2; entities: DxfEntity[] }>,
  out: Curve[],
  skipped: DrawingImport["skipped"],
  notes: string[],
  depth: number,
): void {
  /** `inOcs`: the entity's coordinates are in its object coordinate system (circles, arcs, polylines). */
  const push = (c: Curve, e: DxfEntity, inOcs = true) => {
    const construction = str(e, 8)?.toUpperCase() === "CONSTRUCTION";
    const t = transformCurve(inOcs ? compose(m, ocs(e)) : m, c);
    out.push(construction && t.kind !== "point" ? { ...t, construction: true } : t);
  };
  for (let i = 0; i < list.length; i++) {
    const e = list[i]!;
    const deg = Math.PI / 180;
    switch (e.type) {
      case "LINE":
        out.push(transformCurve(m, { kind: "line", a: { x: num(e, 10), y: num(e, 20) }, b: { x: num(e, 11), y: num(e, 21) }, ...(str(e, 8)?.toUpperCase() === "CONSTRUCTION" ? { construction: true } : {}) }));
        break;
      case "POINT":
        out.push(transformCurve(m, { kind: "point", p: { x: num(e, 10), y: num(e, 20) } }));
        break;
      case "CIRCLE": {
        const r = num(e, 40);
        push({ kind: "conic", c: { x: num(e, 10), y: num(e, 20) }, u: { x: r, y: 0 }, v: { x: 0, y: r }, t0: 0, t1: TAU, full: true }, e);
        break;
      }
      case "ARC": {
        const r = num(e, 40);
        const a0 = num(e, 50) * deg;
        let a1 = num(e, 51) * deg;
        while (a1 <= a0) a1 += TAU;
        push({ kind: "conic", c: { x: num(e, 10), y: num(e, 20) }, u: { x: r, y: 0 }, v: { x: 0, y: r }, t0: a0, t1: a1, full: false }, e);
        break;
      }
      case "ELLIPSE": {
        const u = { x: num(e, 11), y: num(e, 21) };
        const ratio = num(e, 40, 1);
        // ELLIPSE is in world coordinates; its minor axis is N × major, so a −z normal turns it round.
        const nz = num(e, 230, 1) < 0 ? -1 : 1;
        const v = { x: -u.y * ratio * nz, y: u.x * ratio * nz };
        const t0 = num(e, 41, 0);
        let t1 = num(e, 42, TAU);
        while (t1 <= t0) t1 += TAU;
        push({ kind: "conic", c: { x: num(e, 10), y: num(e, 20) }, u, v, t0, t1, full: Math.abs(t1 - t0 - TAU) < 1e-9 }, e, false);
        break;
      }
      case "LWPOLYLINE": {
        const verts: { p: Vec2; bulge: number }[] = [];
        for (const [code, value] of e.groups) {
          const v = Number.parseFloat(value);
          if (code === 10) verts.push({ p: { x: v, y: 0 }, bulge: 0 });
          else if (code === 20 && verts.length) verts[verts.length - 1]!.p.y = v;
          else if (code === 42 && verts.length) verts[verts.length - 1]!.bulge = v;
        }
        polyline(verts, (num(e, 70) & 1) === 1, (c) => push(c, e));
        break;
      }
      case "POLYLINE": {
        const flags = num(e, 70);
        const verts: { p: Vec2; bulge: number }[] = [];
        let j = i + 1;
        for (; j < list.length && list[j]!.type === "VERTEX"; j++) {
          const v = list[j]!;
          if (num(v, 70) & 16) continue; // a spline frame's control point, not on the curve
          verts.push({ p: { x: num(v, 10), y: num(v, 20) }, bulge: num(v, 42) });
        }
        if (list[j]?.type === "SEQEND") j++;
        i = j - 1;
        if (flags & (8 | 16 | 64)) {
          skipped.push({ entity: "POLYLINE", reason: flags & 8 ? "a 3D polyline is not flat" : "a polygon mesh or polyface is a surface" });
          break;
        }
        polyline(verts, (flags & 1) === 1, (c) => push(c, e));
        break;
      }
      case "SPLINE": {
        const flags = num(e, 70);
        const degree = num(e, 71, 3);
        const knots = all(e, 40);
        const weights = all(e, 41);
        const xs = all(e, 10);
        const ys = all(e, 20);
        const poles = xs.map((x, k) => ({ x, y: ys[k] ?? 0 }));
        if (poles.length) {
          push({ kind: "nurbs", degree, poles, weights: weights.length === poles.length ? weights : null, flat: knots, periodic: (flags & 2) === 2 }, e, false);
        } else {
          const fx = all(e, 11);
          const fy = all(e, 21);
          const fit = fx.map((x, k) => ({ x, y: fy[k] ?? 0 }));
          if (fit.length < 2) {
            skipped.push({ entity: "SPLINE", reason: "it has neither control points nor fit points" });
            break;
          }
          notes.push(`A spline given only by ${fit.length} fit points was drawn through them; its tangents may differ slightly from the file's.`);
          push({ kind: "fit", points: fit, closed: (flags & 1) === 1 }, e, false);
        }
        break;
      }
      case "INSERT": {
        const name = str(e, 2) ?? "";
        const def = blocks.get(name);
        if (!def) {
          skipped.push({ entity: "INSERT", reason: `block "${name}" is not defined` });
          break;
        }
        if (depth > 8) {
          skipped.push({ entity: "INSERT", reason: `block "${name}" is nested more than 8 deep` });
          break;
        }
        if (num(e, 70, 1) > 1 || num(e, 71, 1) > 1) notes.push(`Block "${name}" is placed as an array; only its first copy was read.`);
        const place = compose(
          compose(compose(translate(num(e, 10), num(e, 20)), rotation(num(e, 50) * deg)), scaling(num(e, 41, 1), num(e, 42, 1))),
          translate(-def.base.x, -def.base.y),
        );
        readDxfEntities(def.entities, compose(compose(m, ocs(e)), place), blocks, out, skipped, notes, depth + 1);
        break;
      }
      case "VERTEX":
      case "SEQEND":
      case "ATTRIB":
      case "ATTDEF":
        break;
      default:
        skipped.push({ entity: e.type, reason: "not a curve of a sketch" });
    }
  }
}

/** A polyline's vertices as lines and, where a vertex has a bulge, the exact arc it stands for. */
function polyline(verts: { p: Vec2; bulge: number }[], closed: boolean, push: (c: Curve) => void): void {
  const n = verts.length;
  const spans = closed ? n : n - 1;
  for (let k = 0; k < spans; k++) {
    const { p: p1, bulge } = verts[k]!;
    const p2 = verts[(k + 1) % n]!.p;
    if (Math.abs(bulge) < 1e-12) {
      push({ kind: "line", a: p1, b: p2 });
      continue;
    }
    // Bulge = tan(θ/4), positive counter-clockwise. The sagitta is bulge · chord / 2; the centre lies off the
    // chord's middle along its left normal by ((d/2)² − s²) / 2s, signed.
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const d = Math.hypot(dx, dy);
    if (d < 1e-12) continue;
    const s = (bulge * d) / 2;
    const off = ((d / 2) ** 2 - s * s) / (2 * s);
    const c = { x: (p1.x + p2.x) / 2 - (dy / d) * off, y: (p1.y + p2.y) / 2 + (dx / d) * off };
    const r = Math.hypot(p1.x - c.x, p1.y - c.y);
    const [from, to] = bulge > 0 ? [p1, p2] : [p2, p1];
    const t0 = Math.atan2(from.y - c.y, from.x - c.x);
    let t1 = Math.atan2(to.y - c.y, to.x - c.x);
    while (t1 <= t0) t1 += TAU;
    push({ kind: "conic", c, u: { x: r, y: 0 }, v: { x: 0, y: r }, t0, t1, full: false });
  }
}

/* ── SVG ──────────────────────────────────────────────────────────────────────────────────────── */

const PX_MM = 25.4 / 96;
const SVG_UNIT_MM: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: PX_MM, q: 0.25 };

/** A length attribute: its number and, when it has one, its unit in mm. */
function svgLength(raw: string | undefined): { value: number; mm: number | null } | null {
  if (!raw) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)\s*$/i.exec(raw);
  if (!m) return null;
  const unit = m[2]!.toLowerCase();
  if (unit === "%") return null;
  return { value: Number.parseFloat(m[1]!), mm: unit ? (SVG_UNIT_MM[unit] ?? null) : null };
}

function attributes(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) out[m[1]!] = decode(m[2] ?? m[3] ?? "");
  // Presentation properties given in `style` count as attributes.
  for (const decl of (out.style ?? "").split(";")) {
    const k = decl.indexOf(":");
    if (k > 0) out[decl.slice(0, k).trim()] ??= decl.slice(k + 1).trim();
  }
  return out;
}
const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

const numbers = (s: string | undefined): number[] => (s?.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) ?? []).map(Number);

/** An SVG `transform` list as one affine. */
function svgTransform(spec: string | undefined): Affine {
  let m = IDENTITY;
  if (!spec) return m;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let t: RegExpExecArray | null;
  while ((t = re.exec(spec))) {
    const a = numbers(t[2]);
    const deg = Math.PI / 180;
    let n: Affine = IDENTITY;
    switch (t[1]) {
      case "matrix":
        if (a.length === 6) n = a as Affine;
        break;
      case "translate":
        n = translate(a[0] ?? 0, a[1] ?? 0);
        break;
      case "scale":
        n = scaling(a[0] ?? 1, a[1] ?? a[0] ?? 1);
        break;
      case "rotate":
        n = rotation((a[0] ?? 0) * deg);
        if (a.length >= 3) n = compose(compose(translate(a[1]!, a[2]!), n), translate(-a[1]!, -a[2]!));
        break;
      case "skewX":
        n = [1, 0, Math.tan((a[0] ?? 0) * deg), 1, 0, 0];
        break;
      case "skewY":
        n = [1, Math.tan((a[0] ?? 0) * deg), 0, 1, 0, 0];
        break;
    }
    m = compose(m, n);
  }
  return m;
}

/** The elements whose contents are never drawn where they stand. */
const NOT_DRAWN = new Set(["defs", "clipPath", "mask", "symbol", "marker", "pattern", "metadata", "title", "desc", "style", "script", "linearGradient", "radialGradient", "filter"]);
const SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);
const CONTAINERS = new Set(["svg", "g", "a", "switch"]);

/**
 * A drawing read from an SVG file. Its `width`/`height` and `viewBox` give the unit; with no absolute unit
 * it is CSS pixels at 96 dpi, reported as assumed. Y is flipped so the drawing reads the same way up, with
 * its viewBox's bottom-left corner at the sketch's origin.
 */
export function svgToSketch(text: string, options: DrawingImportOptions = {}): DrawingImport {
  const skipped: DrawingImport["skipped"] = [];
  const target = options.unit ?? "mm";
  const curves: Curve[] = [];
  const body = text.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[\s\S]*?>/gi, "");
  const tagRe = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  const stack: { name: string; m: Affine; hidden: boolean }[] = [];
  let units: DrawingImport["units"] = { from: "px", assumed: true };
  let root: Affine | null = null;
  let t: RegExpExecArray | null;
  while ((t = tagRe.exec(body))) {
    const closing = t[1] === "/";
    const name = t[2]!.replace(/^svg:/, "");
    const selfClosing = t[4] === "/";
    if (closing) {
      for (let k = stack.length - 1; k >= 0; k--)
        if (stack[k]!.name === name) {
          stack.length = k;
          break;
        }
      continue;
    }
    const at = attributes(t[3] ?? "");
    const parent = stack[stack.length - 1];
    let m = parent?.m ?? IDENTITY;
    let hidden = !!parent?.hidden || at.display === "none" || NOT_DRAWN.has(name);
    if (name === "svg" && !root) {
      const r = svgRoot(at);
      root = r.m;
      units = r.units;
      m = compose(scaling(1 / MM_PER[target]), root);
    } else if (name === "svg") {
      m = compose(m, translate(Number.parseFloat(at.x ?? "0") || 0, Number.parseFloat(at.y ?? "0") || 0));
    }
    m = compose(m, svgTransform(at.transform));
    if (!hidden && SHAPES.has(name)) {
      for (const c of svgShape(name, at, skipped)) curves.push(transformCurve(m, c));
    } else if (!hidden && !CONTAINERS.has(name) && !selfClosing && name !== "svg") {
      if (["text", "image", "use", "foreignObject"].includes(name)) {
        skipped.push({ entity: `<${name}>`, reason: name === "text" ? "text is not outlines (convert it to paths first)" : name === "use" ? "a reference to another element is not expanded" : "not a curve" });
        hidden = true;
      }
    } else if (!hidden && selfClosing && ["image", "use"].includes(name)) {
      skipped.push({ entity: `<${name}>`, reason: name === "use" ? "a reference to another element is not expanded" : "not a curve" });
    }
    if (!selfClosing && !SHAPES.has(name)) stack.push({ name, m, hidden });
  }
  if (!root) throw new Error("SVG: no <svg> element");
  const built = buildSketch(curves, options.tolerance, skipped);
  return { ...built, units, skipped, notes: [] };
}

/** The root's user unit in mm and the flip: x right, y up, the viewBox's bottom-left at the origin. */
function svgRoot(at: Record<string, string>): { m: Affine; units: DrawingImport["units"] } {
  const vb = numbers(at.viewBox);
  const w = svgLength(at.width);
  const h = svgLength(at.height);
  let sx = PX_MM;
  let sy = PX_MM;
  let units: DrawingImport["units"] = { from: "px", assumed: true };
  const absolute = (l: { value: number; mm: number | null } | null) => (l && l.mm !== null ? l : null);
  if (vb.length === 4 && vb[2]! > 0 && vb[3]! > 0) {
    // A length with no unit is px; a missing one is the viewBox itself in px.
    const wmm = w ? w.value * (w.mm ?? PX_MM) : null;
    const hmm = h ? h.value * (h.mm ?? PX_MM) : null;
    sx = wmm !== null ? wmm / vb[2]! : hmm !== null ? hmm / vb[3]! : PX_MM;
    sy = hmm !== null ? hmm / vb[3]! : sx;
    // preserveAspectRatio's default fits the viewBox uniformly; the smaller scale is the one that fits.
    const s = Math.min(sx, sy);
    sx = sy = s;
    const abs = absolute(w) ?? absolute(h);
    units = abs ? { from: unitName(abs === absolute(w) ? at.width! : at.height!), assumed: false } : { from: "px", assumed: true };
    return { m: [sx, 0, 0, -sy, -vb[0]! * sx, (vb[1]! + vb[3]!) * sy], units };
  }
  const hh = h ? h.value * (h.mm ?? PX_MM) : null;
  // No viewBox: one user unit is one CSS pixel, whatever unit the width is in.
  if (absolute(w) || absolute(h)) units = { from: "px", assumed: false };
  return { m: [sx, 0, 0, -sy, 0, hh ?? 0], units };
}
const unitName = (raw: string) => /([a-z]+)\s*$/i.exec(raw)?.[1]?.toLowerCase() ?? "px";

function svgShape(name: string, at: Record<string, string>, skipped: DrawingImport["skipped"]): Curve[] {
  const f = (k: string, d = 0) => {
    const v = Number.parseFloat(at[k] ?? "");
    return Number.isFinite(v) ? v : d;
  };
  switch (name) {
    case "line":
      return [{ kind: "line", a: { x: f("x1"), y: f("y1") }, b: { x: f("x2"), y: f("y2") } }];
    case "circle": {
      const r = f("r");
      return r > 0 ? [{ kind: "conic", c: { x: f("cx"), y: f("cy") }, u: { x: r, y: 0 }, v: { x: 0, y: r }, t0: 0, t1: TAU, full: true }] : [];
    }
    case "ellipse": {
      const rx = f("rx");
      const ry = f("ry");
      return rx > 0 && ry > 0 ? [{ kind: "conic", c: { x: f("cx"), y: f("cy") }, u: { x: rx, y: 0 }, v: { x: 0, y: ry }, t0: 0, t1: TAU, full: true }] : [];
    }
    case "rect": {
      const x = f("x");
      const y = f("y");
      const w = f("width");
      const h = f("height");
      if (!(w > 0 && h > 0)) return [];
      let rx = at.rx !== undefined ? f("rx") : at.ry !== undefined ? f("ry") : 0;
      let ry = at.ry !== undefined ? f("ry") : rx;
      rx = Math.min(Math.max(rx, 0), w / 2);
      ry = Math.min(Math.max(ry, 0), h / 2);
      const P = (px: number, py: number): Vec2 => ({ x: px, y: py });
      if (rx <= 0 || ry <= 0) {
        const c = [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)];
        return c.map((a, i) => ({ kind: "line" as const, a, b: c[(i + 1) % 4]! }));
      }
      const out: Curve[] = [];
      const corner = (cx: number, cy: number, t0: number): Curve => ({ kind: "conic", c: P(cx, cy), u: { x: rx, y: 0 }, v: { x: 0, y: ry }, t0, t1: t0 + Math.PI / 2, full: false });
      if (w > 2 * rx) out.push({ kind: "line", a: P(x + rx, y), b: P(x + w - rx, y) });
      out.push(corner(x + w - rx, y + ry, -Math.PI / 2));
      if (h > 2 * ry) out.push({ kind: "line", a: P(x + w, y + ry), b: P(x + w, y + h - ry) });
      out.push(corner(x + w - rx, y + h - ry, 0));
      if (w > 2 * rx) out.push({ kind: "line", a: P(x + w - rx, y + h), b: P(x + rx, y + h) });
      out.push(corner(x + rx, y + h - ry, Math.PI / 2));
      if (h > 2 * ry) out.push({ kind: "line", a: P(x, y + h - ry), b: P(x, y + ry) });
      out.push(corner(x + rx, y + ry, Math.PI));
      return out;
    }
    case "polyline":
    case "polygon": {
      const n = numbers(at.points);
      const pts: Vec2[] = [];
      for (let i = 0; i + 1 < n.length; i += 2) pts.push({ x: n[i]!, y: n[i + 1]! });
      const out: Curve[] = [];
      for (let i = 0; i + 1 < pts.length; i++) out.push({ kind: "line", a: pts[i]!, b: pts[i + 1]! });
      if (name === "polygon" && pts.length > 2) out.push({ kind: "line", a: pts[pts.length - 1]!, b: pts[0]! });
      return out;
    }
    case "path":
      return svgPathCurves(at.d ?? "", skipped);
  }
  return [];
}

/** A cubic Bézier as a one-span clamped degree-3 NURBS: the same curve. */
const cubic = (p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2): Curve => ({ kind: "nurbs", degree: 3, poles: [p0, p1, p2, p3], weights: null, flat: [0, 0, 0, 0, 1, 1, 1, 1], periodic: false });

/**
 * Path data as exact curves: lines, Béziers as NURBS, and each `A` as the elliptical arc it is (SVG 1.1
 * F.6.5, endpoint to centre). `Z` returns to the subpath's start, so a relative command after it is
 * relative to the start.
 */
function svgPathCurves(d: string, skipped: DrawingImport["skipped"] = []): Curve[] {
  const out: Curve[] = [];
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) ?? [];
  let i = 0;
  let cur: Vec2 = { x: 0, y: 0 };
  let start: Vec2 = { x: 0, y: 0 };
  let prevCubic: Vec2 | null = null;
  let prevQuad: Vec2 | null = null;
  let cmd = "";
  const isCmd = (s: string | undefined) => !!s && /^[A-Za-z]$/.test(s);
  const next = (): number => {
    const v = tokens[i++];
    if (v === undefined || isCmd(v)) throw new Error(`SVG path: a number was expected at token ${i}`);
    return Number(v);
  };
  /** An arc flag: one digit, which compact path data writes with no separator ("a5 5 0 01 10 0"). */
  const flag = (): number => {
    const v = tokens[i]!;
    if (v === "0" || v === "1") {
      i++;
      return Number(v);
    }
    if (/^[01]/.test(v)) {
      tokens[i] = v.slice(1);
      return Number(v[0]);
    }
    throw new Error(`SVG path: an arc flag was expected at token ${i}`);
  };
  const line = (b: Vec2) => {
    if (Math.hypot(b.x - cur.x, b.y - cur.y) > 0) out.push({ kind: "line", a: cur, b });
    cur = b;
  };
  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++]!;
    else if (!cmd) throw new Error("SVG path: it does not start with a command");
    const rel = cmd === cmd.toLowerCase();
    const P = (x: number, y: number): Vec2 => (rel ? { x: cur.x + x, y: cur.y + y } : { x, y });
    const C = cmd.toUpperCase();
    if (C !== "C" && C !== "S") prevCubic = null;
    if (C !== "Q" && C !== "T") prevQuad = null;
    switch (C) {
      case "M": {
        const p = P(next(), next());
        cur = start = p;
        cmd = rel ? "l" : "L";
        break;
      }
      case "L":
        line(P(next(), next()));
        break;
      case "H": {
        const x = next();
        line({ x: rel ? cur.x + x : x, y: cur.y });
        break;
      }
      case "V": {
        const y = next();
        line({ x: cur.x, y: rel ? cur.y + y : y });
        break;
      }
      case "C": {
        const c1 = P(next(), next());
        const c2 = P(next(), next());
        const e = P(next(), next());
        out.push(cubic(cur, c1, c2, e));
        prevCubic = c2;
        cur = e;
        break;
      }
      case "S": {
        const c1 = prevCubic ? { x: 2 * cur.x - prevCubic.x, y: 2 * cur.y - prevCubic.y } : cur;
        const c2 = P(next(), next());
        const e = P(next(), next());
        out.push(cubic(cur, c1, c2, e));
        prevCubic = c2;
        cur = e;
        break;
      }
      case "Q":
      case "T": {
        const q: Vec2 = C === "Q" ? P(next(), next()) : prevQuad ? { x: 2 * cur.x - prevQuad.x, y: 2 * cur.y - prevQuad.y } : cur;
        const e = P(next(), next());
        // Exact degree elevation: C1 = P0 + 2/3 (Q − P0), C2 = P2 + 2/3 (Q − P2).
        out.push(cubic(cur, { x: cur.x + (2 / 3) * (q.x - cur.x), y: cur.y + (2 / 3) * (q.y - cur.y) }, { x: e.x + (2 / 3) * (q.x - e.x), y: e.y + (2 / 3) * (q.y - e.y) }, e));
        prevQuad = q;
        cur = e;
        break;
      }
      case "A": {
        let rx = Math.abs(next());
        let ry = Math.abs(next());
        const phi = (next() * Math.PI) / 180;
        const large = flag();
        const sweep = flag();
        const e = P(next(), next());
        if (Math.hypot(e.x - cur.x, e.y - cur.y) === 0) break;
        if (rx === 0 || ry === 0) {
          line(e);
          break;
        }
        const cos = Math.cos(phi);
        const sin = Math.sin(phi);
        const dx = (cur.x - e.x) / 2;
        const dy = (cur.y - e.y) / 2;
        const x1 = cos * dx + sin * dy;
        const y1 = -sin * dx + cos * dy;
        const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
        if (lambda > 1) {
          rx *= Math.sqrt(lambda);
          ry *= Math.sqrt(lambda);
        }
        const num2 = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
        const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
        const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num2 / den));
        const cx1 = (k * rx * y1) / ry;
        const cy1 = (-k * ry * x1) / rx;
        const c = { x: cos * cx1 - sin * cy1 + (cur.x + e.x) / 2, y: sin * cx1 + cos * cy1 + (cur.y + e.y) / 2 };
        const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
        const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
        let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
        if (!sweep && dt > 0) dt -= TAU;
        else if (sweep && dt < 0) dt += TAU;
        const u = { x: rx * cos, y: rx * sin };
        const v = { x: -ry * sin, y: ry * cos };
        const [t0, tEnd] = dt >= 0 ? [t1, t1 + dt] : [t1 + dt, t1];
        out.push({ kind: "conic", c, u, v, t0, t1: tEnd, full: false });
        cur = e;
        break;
      }
      case "Z":
        line(start);
        cur = start;
        break;
      default:
        skipped.push({ entity: "path", reason: `unknown command "${cmd}"` });
        return out;
    }
  }
  return out;
}
