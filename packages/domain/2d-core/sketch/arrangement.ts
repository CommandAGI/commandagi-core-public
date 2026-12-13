/**
 * A PLANAR ARRANGEMENT of a sketch's curves: every line, arc and circle cut at its crossings with the others, and the
 * faces the pieces enclose. `closedRegions` (`./regions.ts`) takes its regions from these faces wherever segments cross
 * or branch, so two lines that cross inside a rectangle make four regions.
 *
 * Pure geometry: curves in, pieces and faces out. A curve's ends are named by keys (a sketch's point ids), so two curves
 * that name one point meet there exactly, whatever their floats say. A crossing is found within `tol`:
 *   - a crossing within `tol` of a curve's end is at that end (a T meets the side it stands on);
 *   - two crossings within `tol` of each other are one point (three lines through one point; a tangent's two roots);
 *   - a line within `tol` of a circle's distance from its centre touches it once, at the foot (a tangent);
 *   - two collinear lines, or two arcs of one circle, cut each other at each other's ends, and the pieces they then
 *     share are one piece: the one of the curve listed first.
 * A `fixed` curve (an ellipse arc, an open spline) joins others at its ends and is neither cut nor cuts.
 *
 * Faces: each piece is two half-edges; at each vertex the half-edges leave in counter-clockwise order of their tangent
 * (a tie, a line tangent to an arc, broken by curvature), and a face is walked by turning, at each vertex, to the next
 * half-edge clockwise from the one it came in on. Bounded faces wind counter-clockwise; each connected piece of the
 * drawing has one clockwise face, its outer boundary. A piece whose two half-edges are on one face (a spur, a dangling
 * end, a bridge between two loops) encloses nothing: it is taken out and the faces are walked again.
 */
import type { Vec2 } from "../2d/geometry.js";

export type Curve =
  | { kind: "line"; a: Vec2; b: Vec2; ends: [string, string] }
  /** Counter-clockwise from `start` to `end` about `center`, on the radius of `start`; `start` = `end` is a full turn. */
  | { kind: "arc"; center: Vec2; start: Vec2; end: Vec2; ends: [string, string] }
  | { kind: "circle"; center: Vec2; radius: number }
  /** A curve joined at its ends only, as its polyline from the first end to the second. */
  | { kind: "fixed"; pts: Vec2[]; ends: [string, string] };

export type PieceShape =
  | { kind: "line"; a: Vec2; b: Vec2 }
  | { kind: "arc"; center: Vec2; start: Vec2; end: Vec2 }
  /** A circle cut at one point only, or never: the whole circle. */
  | { kind: "circle"; center: Vec2; radius: number }
  | { kind: "fixed" };

/** A piece of a curve between two vertices; `index` counts the curve's pieces from its start (a circle's from angle 0). */
export interface Piece {
  curve: number;
  index: number;
  from: number;
  to: number;
  shape: PieceShape;
  /** From `from` to `to`, both included. */
  poly: Vec2[];
}

export interface HalfEdge {
  piece: number;
  /** Walked from the piece's `to` to its `from`. */
  reversed: boolean;
}

export interface Face {
  edges: HalfEdge[];
  /** The face's boundary as a polygon, counter-clockwise. */
  poly: Vec2[];
  area: number;
  /** The connected piece of the drawing the face is in. */
  group: number;
}

export interface Arrangement {
  pieces: Piece[];
  /** The bounded faces. */
  faces: Face[];
  /** Each group's outer boundary, turned to wind counter-clockwise: what a face around the group has as its hole. */
  outer: Map<number, Face>;
  /** Per curve: whether its component is a single loop that nothing cuts, so its loop is the curve chain itself. */
  plain: boolean[];
  /** Per curve: whether it was cut into more than one piece. */
  cut: boolean[];
}

const TAU = Math.PI * 2;
const mod = (a: number, m: number) => ((a % m) + m) % m;
const dist = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);
const cross = (ax: number, ay: number, bx: number, by: number) => ax * by - ay * bx;

/** A curve read for intersection: a segment, or a circle with the range of its arc. */
type Geo =
  | { kind: "line"; a: Vec2; b: Vec2; len: number; box: Box }
  | { kind: "circ"; c: Vec2; r: number; a0: number; sweep: number; full: boolean; box: Box }
  | { kind: "fixed"; box: Box };
type Box = { x0: number; y0: number; x1: number; y1: number };

function geoOf(c: Curve, angTol: (r: number) => number): Geo {
  switch (c.kind) {
    case "line":
      return { kind: "line", a: c.a, b: c.b, len: dist(c.a, c.b), box: boxOf([c.a, c.b], 0) };
    case "circle":
      return { kind: "circ", c: c.center, r: c.radius, a0: 0, sweep: TAU, full: true, box: boxOf([c.center], c.radius) };
    case "arc": {
      const r = dist(c.start, c.center);
      const a0 = Math.atan2(c.start.y - c.center.y, c.start.x - c.center.x);
      let sweep = mod(Math.atan2(c.end.y - c.center.y, c.end.x - c.center.x) - a0, TAU);
      if (sweep <= angTol(r)) sweep = TAU;
      return { kind: "circ", c: c.center, r, a0, sweep, full: false, box: boxOf([c.center], r) };
    }
    case "fixed":
      return { kind: "fixed", box: boxOf(c.pts, 0) };
  }
}

function boxOf(pts: readonly Vec2[], pad: number): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of pts) {
    b.x0 = Math.min(b.x0, p.x - pad);
    b.y0 = Math.min(b.y0, p.y - pad);
    b.x1 = Math.max(b.x1, p.x + pad);
    b.y1 = Math.max(b.y1, p.y + pad);
  }
  return b;
}

const boxesMeet = (a: Box, b: Box, tol: number) => a.x0 <= b.x1 + tol && b.x0 <= a.x1 + tol && a.y0 <= b.y1 + tol && b.y0 <= a.y1 + tol;

/** Where on a circle's arc a point is, from the arc's start; null when it is off the arc. */
function relOn(g: Extract<Geo, { kind: "circ" }>, p: Vec2, angTol: number): number | null {
  let rel = mod(Math.atan2(p.y - g.c.y, p.x - g.c.x) - g.a0, TAU);
  if (g.full) return rel;
  if (rel > TAU - angTol) rel = 0;
  return rel <= g.sweep + angTol ? Math.min(rel, g.sweep) : null;
}

/** The points where two curves meet, each with its place on each curve: a line's 0 … 1, an arc's angle from its start. */
function meet(g: Geo, h: Geo, tol: number): { p: Vec2; s: number; t: number }[] {
  if (g.kind === "fixed" || h.kind === "fixed") return [];
  if (g.kind === "line" && h.kind === "line") return lineLine(g, h, tol);
  if (g.kind === "line" && h.kind === "circ") return lineCirc(g, h, tol);
  if (g.kind === "circ" && h.kind === "line") return lineCirc(h, g, tol).map((m) => ({ p: m.p, s: m.t, t: m.s }));
  return circCirc(g as Extract<Geo, { kind: "circ" }>, h as Extract<Geo, { kind: "circ" }>, tol);
}

function lineLine(g: Extract<Geo, { kind: "line" }>, h: Extract<Geo, { kind: "line" }>, tol: number) {
  const dx = g.b.x - g.a.x, dy = g.b.y - g.a.y, ex = h.b.x - h.a.x, ey = h.b.y - h.a.y;
  if (!(g.len > tol) || !(h.len > tol)) return [];
  const denom = cross(dx, dy, ex, ey);
  const fx = h.a.x - g.a.x, fy = h.a.y - g.a.y;
  if (Math.abs(denom) <= (tol / Math.max(g.len, h.len)) * g.len * h.len) {
    // Parallel: collinear when h's start is on g's line; then each cuts the other at the ends that fall inside it.
    if (Math.abs(cross(dx, dy, fx, fy)) / g.len > tol) return [];
    const along = (p: Vec2, q: Extract<Geo, { kind: "line" }>) => ((p.x - q.a.x) * (q.b.x - q.a.x) + (p.y - q.a.y) * (q.b.y - q.a.y)) / (q.len * q.len);
    const out: { p: Vec2; s: number; t: number }[] = [];
    for (const p of [h.a, h.b]) {
      const s = along(p, g);
      if (s >= -tol / g.len && s <= 1 + tol / g.len) out.push({ p, s, t: along(p, h) });
    }
    for (const p of [g.a, g.b]) {
      const t = along(p, h);
      if (t >= -tol / h.len && t <= 1 + tol / h.len) out.push({ p, s: along(p, g), t });
    }
    return out;
  }
  const s = cross(fx, fy, ex, ey) / denom;
  const t = cross(fx, fy, dx, dy) / denom;
  if (s < -tol / g.len || s > 1 + tol / g.len || t < -tol / h.len || t > 1 + tol / h.len) return [];
  return [{ p: { x: g.a.x + dx * s, y: g.a.y + dy * s }, s, t }];
}

function lineCirc(g: Extract<Geo, { kind: "line" }>, h: Extract<Geo, { kind: "circ" }>, tol: number) {
  if (!(g.len > tol)) return [];
  const dx = (g.b.x - g.a.x) / g.len, dy = (g.b.y - g.a.y) / g.len;
  const foot = (h.c.x - g.a.x) * dx + (h.c.y - g.a.y) * dy;
  const off = cross(dx, dy, h.c.x - g.a.x, h.c.y - g.a.y);
  const gap = Math.abs(off) - h.r;
  if (gap > tol) return [];
  // A tangent within tol touches once, at the foot of the perpendicular.
  const half = gap >= -tol ? [0] : [-Math.sqrt(h.r * h.r - off * off), Math.sqrt(h.r * h.r - off * off)];
  const out: { p: Vec2; s: number; t: number }[] = [];
  for (const w of half) {
    const along = foot + w;
    if (along < -tol || along > g.len + tol) continue;
    const p = { x: g.a.x + dx * along, y: g.a.y + dy * along };
    const t = relOn(h, p, tol / h.r);
    if (t !== null) out.push({ p, s: along / g.len, t });
  }
  return out;
}

function circCirc(g: Extract<Geo, { kind: "circ" }>, h: Extract<Geo, { kind: "circ" }>, tol: number) {
  const d = dist(g.c, h.c);
  const out: { p: Vec2; s: number; t: number }[] = [];
  const on = (p: Vec2) => {
    const s = relOn(g, p, tol / g.r);
    const t = relOn(h, p, tol / h.r);
    if (s !== null && t !== null) out.push({ p, s, t });
  };
  if (d <= tol) {
    // One circle: two arcs of it cut each other at each other's ends. Concentric circles never meet.
    if (Math.abs(g.r - h.r) > tol) return [];
    const endsOf = (k: Extract<Geo, { kind: "circ" }>) =>
      k.full ? [] : [k.a0, k.a0 + k.sweep].map((a) => ({ x: k.c.x + Math.cos(a) * k.r, y: k.c.y + Math.sin(a) * k.r }));
    for (const p of [...endsOf(g), ...endsOf(h)]) on(p);
    return out;
  }
  if (d > g.r + h.r + tol || d < Math.abs(g.r - h.r) - tol) return [];
  const ux = (h.c.x - g.c.x) / d, uy = (h.c.y - g.c.y) / d;
  const a = (d * d + g.r * g.r - h.r * h.r) / (2 * d);
  const tangent = Math.abs(d - (g.r + h.r)) <= tol || Math.abs(d - Math.abs(g.r - h.r)) <= tol;
  if (tangent) {
    const side = Math.sign(a) || 1;
    on({ x: g.c.x + ux * g.r * side, y: g.c.y + uy * g.r * side });
    return out;
  }
  const w = Math.sqrt(Math.max(0, g.r * g.r - a * a));
  for (const k of [-1, 1]) on({ x: g.c.x + ux * a - uy * w * k, y: g.c.y + uy * a + ux * w * k });
  return out;
}

/** Union–find over integers. */
class Roots {
  private up: number[] = [];
  add(): number {
    this.up.push(this.up.length);
    return this.up.length - 1;
  }
  find(i: number): number {
    while (this.up[i] !== i) i = this.up[i] = this.up[this.up[i]!]!;
    return i;
  }
  join(a: number, b: number): boolean {
    const ra = this.find(a), rb = this.find(b);
    if (ra === rb) return false;
    this.up[Math.max(ra, rb)] = Math.min(ra, rb);
    return true;
  }
}

/** Cut the curves at their crossings and find the faces they enclose. */
export function arrange(curves: readonly Curve[], tol: number): Arrangement {
  const angTol = (r: number) => tol / Math.max(r, tol);
  const geos = curves.map((c) => geoOf(c, angTol));
  const verts = new Roots();
  const pos: Vec2[] = [];
  const byKey = new Map<string, number>();
  const vertex = (p: Vec2): number => {
    pos.push(p);
    return verts.add();
  };
  const keyVertex = (key: string, p: Vec2) => byKey.get(key) ?? byKey.set(key, vertex(p)).get(key)!;
  const ends: ([number, number] | null)[] = curves.map((c) => {
    if (c.kind === "circle") return null;
    const [p, q] = c.kind === "line" ? [c.a, c.b] : c.kind === "arc" ? [c.start, c.end] : [c.pts[0]!, c.pts[c.pts.length - 1]!];
    return [keyVertex(c.ends[0], p), keyVertex(c.ends[1], q)];
  });
  const linked = new Roots();
  for (const _ of curves) linked.add();
  for (const [i, e] of ends.entries()) for (const [j, f] of ends.entries()) if (j > i && e && f && e.some((v) => f.includes(v))) linked.join(i, j);

  // Each curve's cuts: a place along it and the vertex there.
  const cuts: { at: number; v: number }[][] = curves.map(() => []);
  const crossings: number[] = [];
  const near = (p: Vec2): number | undefined => {
    for (const v of crossings) if (dist(pos[v]!, p) <= tol) return v;
    for (const v of byKey.values()) if (dist(pos[v]!, p) <= tol) return v;
    return undefined;
  };
  for (let i = 0; i < curves.length; i++) {
    for (let j = i + 1; j < curves.length; j++) {
      if (!boxesMeet(geos[i]!.box, geos[j]!.box, tol)) continue;
      const found = meet(geos[i]!, geos[j]!, tol);
      if (found.length) linked.join(i, j);
      for (const m of found) {
        // An end of either curve within tol is the point itself; then any other point there; else a new one.
        const at = [i, j].flatMap((k) => (ends[k] ?? []).filter((v) => dist(pos[v]!, m.p) <= tol));
        let v = at[0] ?? near(m.p);
        if (v === undefined) crossings.push((v = vertex(m.p)));
        for (const w of at) verts.join(v, w);
        for (const [k, place] of [[i, m.s], [j, m.t]] as const) if (!(ends[k] ?? []).some((w) => dist(pos[w]!, m.p) <= tol)) cuts[k]!.push({ at: place, v });
      }
    }
  }
  // Ends that two keys name at one place were joined by a crossing: they are one vertex now.
  const rootPos = (v: number) => pos[verts.find(v)]!;

  const pieces: Piece[] = [];
  const cut: boolean[] = curves.map(() => false);
  const mids: Vec2[] = [];
  // A piece another curve already laid (a collinear overlap, an arc of the same circle) is that piece.
  const keep = (curve: number, from: number, to: number, shape: PieceShape, poly: Vec2[], mid: Vec2) => {
    const twin = pieces.some(
      (p, k) =>
        (p.shape.kind === "line") === (shape.kind === "line") &&
        ((p.from === from && p.to === to) || (p.from === to && p.to === from)) &&
        dist(mids[k]!, mid) <= tol * 10,
    );
    if (twin) return;
    pieces.push({ curve, index: 0, from, to, shape, poly });
    mids.push(mid);
  };
  for (const [i, c] of curves.entries()) {
    const g = geos[i]!;
    const own = cuts[i]!.map((x) => ({ at: x.at, v: verts.find(x.v) })).sort((x, y) => x.at - y.at);
    const before = pieces.length;
    if (c.kind === "fixed") {
      const [a, b] = ends[i]!;
      keep(i, verts.find(a), verts.find(b), { kind: "fixed" }, c.pts, c.pts[Math.floor(c.pts.length / 2)]!);
    } else if (g.kind === "line") {
      const [a, b] = ends[i]!;
      const stops = [{ at: 0, v: verts.find(a) }, ...own, { at: 1, v: verts.find(b) }];
      for (let k = 0; k + 1 < stops.length; k++) {
        const from = stops[k]!.v, to = stops[k + 1]!.v;
        if (from === to) continue;
        const pa = rootPos(from), pb = rootPos(to);
        keep(i, from, to, { kind: "line", a: pa, b: pb }, [pa, pb], { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 });
      }
    } else if (g.kind === "circ") {
      const stops = g.full
        ? own.length
          ? [...own, { at: own[0]!.at + TAU, v: own[0]!.v }]
          : []
        : [{ at: 0, v: verts.find(ends[i]![0]) }, ...own, { at: g.sweep, v: verts.find(ends[i]![1]) }];
      if (!stops.length) keep(i, -1, -1, { kind: "circle", center: g.c, radius: g.r }, sampleArc(g.c, g.r, 0, TAU), { x: g.c.x + g.r, y: g.c.y });
      for (let k = 0; k + 1 < stops.length; k++) {
        const s = stops[k]!, e = stops[k + 1]!;
        const span = e.at - s.at;
        // One vertex at both ends is a full turn, or nothing.
        if (s.v === e.v && span < TAU - angTol(g.r)) continue;
        const a0 = g.a0 + s.at;
        const poly = sampleArc(g.c, g.r, a0, span);
        poly[0] = rootPos(s.v);
        poly[poly.length - 1] = rootPos(e.v);
        const mid = { x: g.c.x + Math.cos(a0 + span / 2) * g.r, y: g.c.y + Math.sin(a0 + span / 2) * g.r };
        const shape: PieceShape = s.v === e.v ? { kind: "circle", center: g.c, radius: g.r } : { kind: "arc", center: g.c, start: rootPos(s.v), end: rootPos(e.v) };
        keep(i, s.v, e.v, shape, poly, mid);
      }
    }
    for (let k = before; k < pieces.length; k++) pieces[k]!.index = k - before;
    cut[i] = pieces.length - before > 1 || own.length > 0;
  }

  // A component of curves is plain when nothing cuts it, its keys are its vertices, and it is one loop: a lone circle,
  // or curves whose every key two of them name, as many keys as curves.
  const plain = curves.map(() => false);
  const comps = new Map<number, number[]>();
  for (let i = 0; i < curves.length; i++) (comps.get(linked.find(i)) ?? comps.set(linked.find(i), []).get(linked.find(i))!).push(i);
  for (const members of comps.values()) {
    if (members.some((i) => cut[i])) continue;
    const lone = members.length === 1 && curves[members[0]!]!.kind === "circle";
    const degree = new Map<number, number>();
    for (const i of members) for (const v of ends[i] ?? []) degree.set(v, (degree.get(v) ?? 0) + 1);
    const roots = new Set([...degree.keys()].map((v) => verts.find(v)));
    const loop = !members.some((i) => curves[i]!.kind === "circle") && roots.size === degree.size && degree.size === members.length && [...degree.values()].every((d) => d === 2);
    if (lone || loop) for (const i of members) plain[i] = true;
  }

  const { faces, outer } = facesOf(pieces, tol);
  return { pieces, faces, outer, plain, cut };
}

function sampleArc(c: Vec2, r: number, a0: number, sweep: number): Vec2[] {
  const n = Math.max(4, Math.ceil((sweep / TAU) * 48));
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r });
  }
  return out;
}

/** The direction a half-edge leaves its vertex in, and how it turns (positive: to the left). */
function departure(p: Piece, reversed: boolean): { angle: number; bend: number } {
  const s = p.shape;
  if (s.kind === "arc" || s.kind === "circle") {
    const r = s.kind === "arc" ? dist(s.start, s.center) : s.radius;
    const at = reversed ? p.poly[p.poly.length - 1]! : p.poly[0]!;
    const c = s.center;
    const tx = -(at.y - c.y), ty = at.x - c.x;
    return reversed ? { angle: Math.atan2(-ty, -tx), bend: -1 / r } : { angle: Math.atan2(ty, tx), bend: 1 / r };
  }
  const pts = reversed ? [...p.poly].reverse() : p.poly;
  const o = pts[0]!;
  const q = pts.find((x) => x.x !== o.x || x.y !== o.y) ?? o;
  return { angle: Math.atan2(q.y - o.y, q.x - o.x), bend: 0 };
}

function signedArea(poly: readonly Vec2[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function facesOf(pieces: Piece[], tol: number): { faces: Face[]; outer: Map<number, Face> } {
  const live = pieces.map((p) => p.from >= 0);
  const angTie = 1e-9;
  for (;;) {
    // Half-edge h = 2 * piece + (reversed ? 1 : 0); its twin is h ^ 1.
    const origin = (h: number) => (h & 1 ? pieces[h >> 1]!.to : pieces[h >> 1]!.from);
    const leaving = new Map<number, { h: number; angle: number; bend: number }[]>();
    for (const [i, p] of pieces.entries()) {
      if (!live[i]) continue;
      for (const h of [2 * i, 2 * i + 1]) {
        const d = departure(p, (h & 1) === 1);
        // Due west is π or -π by the sign of a zero: one that turns right lies just under π, one that turns left
        // (or not at all) just over -π.
        const angle = Math.PI - Math.abs(d.angle) < angTie ? (d.bend < 0 ? Math.PI : -Math.PI) : d.angle;
        (leaving.get(origin(h)) ?? leaving.set(origin(h), []).get(origin(h))!).push({ h, angle, bend: d.bend });
      }
    }
    const place = new Map<number, number>();
    for (const list of leaving.values()) {
      list.sort((x, y) => (Math.abs(x.angle - y.angle) > angTie ? x.angle - y.angle : x.bend - y.bend));
      list.forEach((x, k) => place.set(x.h, k));
    }
    const next = (h: number) => {
      const twin = h ^ 1;
      const list = leaving.get(origin(twin))!;
      return list[(place.get(twin)! - 1 + list.length) % list.length]!.h;
    };
    const faceOf = new Map<number, number>();
    const walks: number[][] = [];
    for (const h of place.keys()) {
      if (faceOf.has(h)) continue;
      const walk: number[] = [];
      for (let e = h, guard = 0; !faceOf.has(e) && guard <= place.size; e = next(e), guard++) {
        faceOf.set(e, walks.length);
        walk.push(e);
      }
      walks.push(walk);
    }
    let removed = false;
    for (const [i] of pieces.entries()) {
      if (live[i] && faceOf.get(2 * i) === faceOf.get(2 * i + 1)) {
        live[i] = false;
        removed = true;
      }
    }
    if (removed) continue;

    const groups = new Roots();
    const vg = new Map<number, number>();
    const g = (v: number) => vg.get(v) ?? vg.set(v, groups.add()).get(v)!;
    for (const [i, p] of pieces.entries()) if (live[i]) groups.join(g(p.from), g(p.to));
    const faces: Face[] = [];
    const outer = new Map<number, Face>();
    for (const walk of walks) {
      const edges = walk.map((h) => ({ piece: h >> 1, reversed: (h & 1) === 1 }));
      const poly = polyOf(pieces, edges);
      const area = signedArea(poly);
      const group = groups.find(g(origin(walk[0]!)));
      if (area > tol * tol) faces.push({ edges, poly, area, group });
      else if (area < -tol * tol && !((outer.get(group)?.area ?? 0) > -area)) {
        const turned = [...edges].reverse().map((e) => ({ piece: e.piece, reversed: !e.reversed }));
        outer.set(group, { edges: turned, poly: polyOf(pieces, turned), area: -area, group });
      }
    }
    return { faces, outer };
  }
}

function polyOf(pieces: Piece[], edges: HalfEdge[]): Vec2[] {
  const out: Vec2[] = [];
  for (const e of edges) {
    const pts = pieces[e.piece]!.poly;
    out.push(...(e.reversed ? [...pts].reverse() : pts).slice(0, -1));
  }
  return out;
}
