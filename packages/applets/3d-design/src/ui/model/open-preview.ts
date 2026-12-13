/**
 * THE OPEN'S FIRST FEATURE, DRAWN AT ONCE. A small document's open drew nothing until its whole build landed: the
 * page's kernel worker starts in most of that time, and the build itself is 40 to 200 ms (the bracket's and the
 * branches' `open:first-visible` was their `open:complete`; docs/research/3d-performance.md § realtime CAD in the
 * browser). The document's first solid is drawn on the page before any kernel answers: a box, a cylinder, a cone or a
 * sphere as its feature states it, or an extrude of a sketch the page has solved (the draft's, `rebuildBeforeServer`),
 * meshed here in plain arithmetic. The draft holds it, so it is marked a draft (`draftOf`) and never serves an exact
 * consumer; the build's first body replaces it.
 *
 * Null when the document's first solid is none of these (a revolve, a placed file, a sweep …): that open waits for its
 * build, as before.
 */
import { ShapeUtils, Vector2 } from "three";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import type { BodyObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import type { Id } from "@commandagi/3d-core/ids";
import { boundDocument } from "@commandagi/3d-core/parameters";
import { operandOf, type OperandContext } from "./mesh-boolean-operands";
import type { PlaneFrame, Region } from "./mesh-boolean";
import type { SolvedSketchInfo } from "./rebuild";

type V3 = readonly number[];
const SEGMENTS = 64;

/** Flat triangles as they are added: three points each, with the triangle's own normal. */
class Tris {
  p: number[] = [];
  n: number[] = [];
  add(a: V3, b: V3, c: V3) {
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const l = Math.hypot(n[0]!, n[1]!, n[2]!);
    if (!(l > 1e-12)) return;
    for (const q of [a, b, c]) this.p.push(q[0]!, q[1]!, q[2]!), this.n.push(n[0]! / l, n[1]! / l, n[2]! / l);
  }
  quad(a: V3, b: V3, c: V3, d: V3) {
    this.add(a, b, c);
    this.add(a, c, d);
  }
}

const unit = (a: V3) => {
  const l = Math.hypot(a[0]!, a[1]!, a[2]!) || 1;
  return [a[0]! / l, a[1]! / l, a[2]! / l];
};
const cross = (a: V3, b: V3) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
/** Two unit axes square to `n`. */
function basis(n: V3): [number[], number[]] {
  const u = unit(cross(Math.abs(n[2]!) < 0.9 ? [0, 0, 1] : [1, 0, 0], n));
  return [u, cross(n, u)];
}
const at = (o: V3, u: V3, v: V3, n: V3, x: number, y: number, z: number) => [0, 1, 2].map((i) => o[i]! + u[i]! * x + v[i]! * y + n[i]! * z);

/** A frustum from `base` along `axis` (a cylinder where the radii are equal), its ends closed. */
function frustum(t: Tris, base: V3, axis: V3, r1: number, r2: number, h: number) {
  const n = unit(axis), [u, v] = basis(n);
  const ring = (r: number, z: number) => Array.from({ length: SEGMENTS }, (_, i) => at(base, u, v, n, r * Math.cos((2 * Math.PI * i) / SEGMENTS), r * Math.sin((2 * Math.PI * i) / SEGMENTS), z));
  const lo = ring(r1, 0), hi = ring(r2, h), c0 = at(base, u, v, n, 0, 0, 0), c1 = at(base, u, v, n, 0, 0, h);
  for (let i = 0; i < SEGMENTS; i++) {
    const j = (i + 1) % SEGMENTS;
    if (r1 > 0 && r2 > 0) t.quad(lo[i]!, lo[j]!, hi[j]!, hi[i]!);
    else if (r1 > 0) t.add(lo[i]!, lo[j]!, c1);
    else t.add(c0, hi[j]!, hi[i]!);
    if (r1 > 0) t.add(c0, lo[j]!, lo[i]!);
    if (r2 > 0) t.add(c1, hi[i]!, hi[j]!);
  }
}

/** The regions of a sketch moved along the frame's normal from `lo` to `hi`. */
function prism(t: Tris, f: PlaneFrame, regions: readonly Region[], lo: number, hi: number) {
  const signed = (pts: readonly (readonly number[])[]) => pts.reduce((a, p, i) => a + p[0]! * pts[(i + 1) % pts.length]![1]! - pts[(i + 1) % pts.length]![0]! * p[1]!, 0) / 2;
  for (const r of regions) {
    // Counter-clockwise outside, clockwise holes: each wall's normal then points out of the solid.
    const outer = signed(r.outer) < 0 ? [...r.outer].reverse() : [...r.outer];
    const holes = r.holes.map((h) => (signed(h) > 0 ? [...h].reverse() : [...h]));
    const all = [outer, ...holes].flat();
    const P = (q: readonly number[], z: number) => at(f.origin, f.u, f.v, f.n, q[0]!, q[1]!, z);
    for (const [a, b, c] of ShapeUtils.triangulateShape(outer.map((q) => new Vector2(q[0]!, q[1]!)), holes.map((h) => h.map((q) => new Vector2(q[0]!, q[1]!))))) {
      t.add(P(all[a!]!, hi), P(all[b!]!, hi), P(all[c!]!, hi));
      t.add(P(all[c!]!, lo), P(all[b!]!, lo), P(all[a!]!, lo));
    }
    for (const loop of [outer, ...holes])
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
        t.quad(P(a, lo), P(b, lo), P(b, hi), P(a, hi));
      }
  }
}

/** The solid `f` makes on its own, meshed here, or false where this page cannot mesh it without a kernel. */
function meshed(f: Feature, ctx: OperandContext): Tris | false {
  const t = new Tris();
  const g = f as unknown as Record<string, unknown> & { center?: number[]; axis?: number[] };
  switch (f.type) {
    case "box": {
      const c = g.center ?? [0, 0, 0], s = (g.size as number[]) ?? [10, 10, 10];
      const x = [c[0]! - s[0]! / 2, c[0]! + s[0]! / 2], y = [c[1]! - s[1]! / 2, c[1]! + s[1]! / 2], z = [c[2]! - s[2]! / 2, c[2]! + s[2]! / 2];
      const p = (i: number, j: number, k: number) => [x[i]!, y[j]!, z[k]!];
      t.quad(p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0));
      t.quad(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1));
      t.quad(p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1));
      t.quad(p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0));
      t.quad(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0));
      t.quad(p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1));
      return t;
    }
    case "cylinder":
      frustum(t, g.center ?? [0, 0, 0], g.axis ?? [0, 0, 1], g.radius as number, g.radius as number, g.height as number);
      return t;
    case "cone":
      frustum(t, g.center ?? [0, 0, 0], g.axis ?? [0, 0, 1], g.radius1 as number, g.radius2 as number, g.height as number);
      return t;
    case "sphere": {
      const c = g.center ?? [0, 0, 0], r = g.radius as number, rows = SEGMENTS / 2;
      const p = (i: number, j: number) => {
        const th = (Math.PI * i) / rows, ph = (2 * Math.PI * j) / SEGMENTS;
        return [c[0]! + r * Math.sin(th) * Math.cos(ph), c[1]! + r * Math.sin(th) * Math.sin(ph), c[2]! + r * Math.cos(th)];
      };
      for (let i = 0; i < rows; i++) for (let j = 0; j < SEGMENTS; j++) t.quad(p(i, j), p(i + 1, j), p(i + 1, j + 1), p(i, j + 1));
      return t;
    }
    case "extrude": {
      const made = operandOf(f, ctx, null);
      if (made?.operand.kind !== "prism" || made.operand.draft) return false;
      prism(t, made.operand.frame, made.operand.regions, made.operand.lo, made.operand.hi);
      return t;
    }
    default:
      return false;
  }
}

/** What a first solid is: a feature that makes a body of its own with nothing before it. */
const SOLIDS = new Set(["box", "cylinder", "cone", "sphere", "extrude", "revolve", "loft", "sweep", "import", "externalPart", "meshBody", "pipe", "thicken"]);

/**
 * The first solid of `doc` as the open draws it before its build: its body's observation (no faces: it is a mesh,
 * marked a draft) and its triangles. `sketches`: the sketches the page solved (the draft's).
 */
export function openPreview(doc: ThreeDDocument, sketches: ReadonlyMap<Id, SolvedSketchInfo>): { body: BodyObservation; mesh: BodyMeshTransfer } | null {
  let now: ThreeDDocument;
  try {
    now = boundDocument(doc);
  } catch {
    return null;
  }
  const first = (Object.values(now.features) as Feature[]).find((f) => !f.suppressed && SOLIDS.has(f.type));
  if (!first || ((first as { operation?: string }).operation ?? "new") !== "new") return null;
  const ctx: OperandContext = { doc: now, before: now, sketches, holes: [], gcs: null, resolved: new Map() };
  let t: Tris | false;
  try {
    t = meshed(first, ctx);
  } catch {
    return null;
  }
  if (!t || !t.p.length) return null;
  const positions = new Float32Array(t.p), normals = new Float32Array(t.n), indices = Uint32Array.from({ length: t.p.length / 3 }, (_, i) => i);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let volume = 0, area = 0;
  const centre = [0, 0, 0];
  for (let i = 0; i < t.p.length; i += 9) {
    const a = t.p.slice(i, i + 3), b = t.p.slice(i + 3, i + 6), c = t.p.slice(i + 6, i + 9);
    for (const q of [a, b, c]) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, q[k]!)), (max[k] = Math.max(max[k]!, q[k]!));
    const v = (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    volume += v;
    for (let k = 0; k < 3; k++) centre[k]! += (v * (a[k]! + b[k]! + c[k]!)) / 4;
    area += Math.hypot(...cross([b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!])) / 2;
  }
  const body: BodyObservation = {
    id: first.id,
    featureIds: [first.id],
    bounds: { min: min as [number, number, number], max: max as [number, number, number] },
    mass: { volume, surfaceArea: area, centerOfMass: (volume > 0 ? centre.map((x) => x / volume) : centre) as [number, number, number], inertia: null, noInertia: "a draft drawn before its build" },
    faces: [],
    edges: [],
    vertices: [],
  };
  return { body, mesh: { id: first.id, positions, normals, indices } as BodyMeshTransfer };
}
