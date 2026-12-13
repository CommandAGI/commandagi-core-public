// The triangles of a planar face from its boundary's points: the face's rings chained from its edges' polylines, the
// Delaunay triangles of their points, each ring segment put in by edge flips, the triangles outside the face dropped,
// and the rest made constrained-Delaunay by edge flips. No point is added, so a face whose edge polylines are its
// neighbours' mesh edges meets them vertex to vertex (watertight).
//
// Why not OpenCascade's mesher: it is quadratic in a planar face's boundary points. A 1200 x 600 plate with 1136
// holes spent 14 s in each of its two holed faces (docs/research/cad-kernels.md § 2026-10-21, CORE-23). Why not
// earcut, which did it until 2026-11-08: it bridges each hole to the outer ring by a walk along that ring, so it grows
// as holes x points: 23 s for each face of a 5000-hole plate (§ 2026-11-08).
import Delaunator from "delaunator";
import type { Vec3 } from "../geom";

/** Faces triangulated here, and faces refused (they go to OpenCascade's mesher: right, and slow). */
export const planarFaceCounts = { triangulated: 0, refused: 0 };

export interface PlanarFaceMesh {
  /** xyz per vertex: the edge polylines' own points, unchanged. */
  positions: Float32Array;
  /** Three vertex indices per triangle, counter-clockwise seen from the side `normal` points to. */
  indices: Uint32Array;
}

/**
 * Triangulate a planar face. `edges`: each boundary edge's polyline (xyz, at least two points), in any order and
 * direction; edges meet where their end points are equal. `normal`: the face's outward unit normal. Throws when the
 * edges do not close into rings, or when the triangles do not cover each boundary point exactly once.
 */
export function triangulatePlanarFace(edges: readonly Float32Array[], normal: Vec3): PlanarFaceMesh {
  const [nx, ny, nz] = normal;
  // A frame (X, Y) with X × Y = normal: counter-clockwise in it is counter-clockwise seen from outside.
  const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
  const seed: Vec3 = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  const d = seed[0] * nx + seed[1] * ny + seed[2] * nz;
  let X: Vec3 = [seed[0] - d * nx, seed[1] - d * ny, seed[2] - d * nz];
  const xl = Math.hypot(X[0], X[1], X[2]);
  X = [X[0] / xl, X[1] / xl, X[2] / xl];
  const Y: Vec3 = [ny * X[2] - nz * X[1], nz * X[0] - nx * X[2], nx * X[1] - ny * X[0]];

  // One vertex per distinct point. Edges meet only at their end points, so only those are looked up; a point inside a
  // polyline that equals another's makes two vertices at one place, which the triangulation refuses.
  const ids = new Map<string, number>();
  const xyz: number[] = [];
  const fresh = (p: Float32Array, i: number): number => {
    xyz.push(p[i]!, p[i + 1]!, p[i + 2]!);
    return xyz.length / 3 - 1;
  };
  const end = (p: Float32Array, i: number): number => {
    const key = `${p[i]},${p[i + 1]},${p[i + 2]}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = fresh(p, i)));
    return id;
  };
  const lines: number[][] = [];
  for (const e of edges) {
    const line: number[] = [];
    const last = e.length - 3 - (e.length % 3);
    for (let i = 0; i <= last; i += 3) {
      const same = i > 0 && e[i] === e[i - 3] && e[i + 1] === e[i - 2] && e[i + 2] === e[i - 1];
      if (i === last && i > 0) {
        // The point before is the same: it was the last vertex made, so it goes.
        if (same && line.length > 1) line.pop(), xyz.splice(-3);
        const v = end(e, i);
        if (line[line.length - 1] !== v) line.push(v);
      } else if (i === 0) line.push(end(e, i));
      else if (!same) line.push(fresh(e, i));
    }
    if (line.length >= 2) lines.push(line);
  }

  // The rings: lines chained end to end.
  const atEnd = new Map<number, number[]>();
  lines.forEach((l, i) => {
    for (const v of [l[0]!, l[l.length - 1]!]) {
      const list = atEnd.get(v);
      if (list) list.push(i);
      else atEnd.set(v, [i]);
    }
  });
  const used = new Uint8Array(lines.length);
  const rings: number[][] = [];
  for (let first = 0; first < lines.length; first++) {
    if (used[first]) continue;
    const ring: number[] = [];
    const start = lines[first]![0]!;
    let at: number | undefined = first, from = start;
    while (at !== undefined) {
      used[at] = 1;
      const l: number[] = lines[at]!;
      const forward = l[0] === from;
      for (let j = 0; j < l.length - 1; j++) ring.push(forward ? l[j]! : l[l.length - 1 - j]!);
      from = forward ? l[l.length - 1]! : l[0]!;
      if (from === start) break;
      at = atEnd.get(from)!.find((n) => !used[n]);
    }
    if (from !== start) throw new Error("planar face: its edges do not close into rings");
    if (ring.length >= 3) rings.push(ring);
  }
  if (!rings.length) throw new Error("planar face: no boundary");

  const n = xyz.length / 3;
  const u = new Float64Array(n), v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = xyz[i * 3]!, y = xyz[i * 3 + 1]!, z = xyz[i * 3 + 2]!;
    u[i] = x * X[0] + y * X[1] + z * X[2];
    v[i] = x * Y[0] + y * Y[1] + z * Y[2];
  }
  const ringArea = (r: number[]) => {
    let a = 0;
    for (let i = 0; i < r.length; i++) {
      const p = r[i]!, q = r[(i + 1) % r.length]!;
      a += u[p]! * v[q]! - u[q]! * v[p]!;
    }
    return a / 2;
  };
  // A planar face has one outer ring: the one of largest area. The others are its holes.
  const areas = rings.map((r) => Math.abs(ringArea(r)));
  let outer = 0;
  for (let i = 1; i < areas.length; i++) if (areas[i]! > areas[outer]!) outer = i;
  const tris = constrainedTriangles(u, v, rings);

  // Every triangle counter-clockwise in (X, Y), and together exactly the polygon: a triangle turned the other way, a
  // ring segment that is not the edge of exactly one triangle, or one point left out refuses the face.
  const m = tris.length / 3;
  const orient = (a: number, b: number, c: number) => (u[b]! - u[a]!) * (v[c]! - v[a]!) - (v[b]! - v[a]!) * (u[c]! - u[a]!);
  let sum = 0;
  for (let t = 0; t < m; t++) sum += orient(tris[t * 3]!, tris[t * 3 + 1]!, tris[t * 3 + 2]!);
  if (sum < 0)
    for (let t = 0; t < m; t++) {
      const s = tris[t * 3 + 1]!;
      tris[t * 3 + 1] = tris[t * 3 + 2]!;
      tris[t * 3 + 2] = s;
    }
  let covered = 0;
  for (let t = 0; t < m; t++) {
    const twice = orient(tris[t * 3]!, tris[t * 3 + 1]!, tris[t * 3 + 2]!);
    if (twice < -1e-12 * areas[outer]!) throw new Error("planar face: a triangle is turned over");
    covered += twice / 2;
  }
  const polygon = areas[outer]! - areas.reduce((s, a, i) => (i === outer ? s : s + a), 0);
  if (!(Math.abs(covered - polygon) <= 1e-9 * areas[outer]!)) throw new Error(`planar face: the triangles cover ${covered}, the polygon is ${polygon}`);
  // A polygon of V boundary points and H holes has V + 2H - 2 triangles when no point is left out.
  const boundary = rings.reduce((s, r) => s + r.length, 0);
  if (m !== boundary + 2 * (rings.length - 1) - 2) throw new Error(`planar face: ${m} triangles for ${boundary} boundary points and ${rings.length - 1} holes`);
  // Watertight: the face's neighbours end at its ring segments, so each must be the edge of exactly one triangle.
  const segments = ringSegments(rings, n);
  const seen = new Int32Array(segments.count);
  for (let h = 0; h < tris.length; h++) {
    const s = segments.index(tris[h]!, tris[h - (h % 3) + ((h + 1) % 3)]!);
    if (s >= 0) seen[s] = seen[s]! + 1;
  }
  for (const r of rings)
    for (let i = 0; i < r.length; i++)
      if (seen[segments.index(r[i]!, r[(i + 1) % r.length]!)] !== 1) throw new Error("planar face: a ring segment is not the edge of exactly one triangle");

  return { positions: new Float32Array(xyz), indices: new Uint32Array(tris) };
}

/**
 * The rings' segments, found from their two ends in constant time: the segment that starts at point a ends at
 * `next[a]`, and a point that starts a segment of a second ring (two rings that touch there) keeps it in `more`.
 * `index` numbers each segment below `count`, or answers -1 for two points that no segment joins.
 */
function ringSegments(rings: readonly number[][], n: number) {
  const next = new Int32Array(n).fill(-1);
  const more = new Map<number, number>();
  for (const r of rings)
    for (let i = 0; i < r.length; i++) {
      const a = r[i]!, b = r[(i + 1) % r.length]!;
      if (next[a] === -1) next[a] = b;
      else more.set(Math.min(a, b) * n + Math.max(a, b), n + more.size);
    }
  return {
    count: n + more.size,
    index(a: number, b: number): number {
      if (next[a] === b) return a;
      if (next[b] === a) return b;
      return more.size ? (more.get(Math.min(a, b) * n + Math.max(a, b)) ?? -1) : -1;
    },
  };
}

/**
 * The triangles of the polygon whose rings are `rings` (vertex ids into `u`, `v`), as vertex ids, three per
 * triangle: the Delaunay triangles of the rings' points, each ring segment that is not an edge of them put in by edge
 * flips (Sloan's method), and the triangles kept that are inside an odd number of rings. Throws when a point lies on a
 * segment it does not end, or when two points are the same.
 */
function constrainedTriangles(u: Float64Array, v: Float64Array, rings: number[][]): number[] {
  const at = new Int32Array(u.length).fill(-1);
  const ids: number[] = [];
  for (const r of rings)
    for (const p of r)
      if (at[p]! < 0) {
        at[p] = ids.length;
        ids.push(p);
      }
  const n = ids.length;
  const coords = new Float64Array(2 * n);
  let scale = 0;
  for (let i = 0; i < n; i++) {
    coords[2 * i] = u[ids[i]!]!;
    coords[2 * i + 1] = v[ids[i]!]!;
    scale = Math.max(scale, Math.abs(coords[2 * i]!), Math.abs(coords[2 * i + 1]!));
  }
  const d = new Delaunator(coords);
  const tris = d.triangles;
  const twin = d.halfedges;
  const next = (h: number) => (h % 3 === 2 ? h - 2 : h + 1);
  const prev = (h: number) => (h % 3 === 0 ? h + 2 : h - 1);
  const x = (p: number) => coords[2 * p]!, y = (p: number) => coords[2 * p + 1]!;
  const orient = (a: number, b: number, c: number) => (x(b) - x(a)) * (y(c) - y(a)) - (y(b) - y(a)) * (x(c) - x(a));
  // A turn smaller than this is a point on the line: the face goes to the mesher rather than be cut by a guess.
  const flat = 1e-14 * scale * scale;
  const side = (a: number, b: number, c: number) => {
    const o = orient(a, b, c);
    return o > flat ? 1 : o < -flat ? -1 : 0;
  };
  /** Whether segments ab and cd cross at a point inside both. */
  const cross = (a: number, b: number, c: number, e: number) => side(a, b, c) * side(a, b, e) < 0 && side(c, e, a) * side(c, e, b) < 0;
  const from = new Int32Array(n).fill(-1); // a half-edge that starts at each point
  for (let h = 0; h < tris.length; h++) from[tris[h]!] = h;
  // Delaunator leaves out a point equal to one before it.
  if (from.includes(-1)) throw new Error("planar face: two boundary points are the same");
  /** Each half-edge that starts at `a`, until `visit` answers true: that half-edge, else -1. */
  const around = (a: number, visit: (h: number) => boolean): number => {
    const start = from[a]!;
    let h = start;
    do {
      if (visit(h)) return h;
      const g = twin[prev(h)]!;
      if (g < 0) break;
      h = g;
    } while (h !== start);
    if (h === start && twin[prev(h)]! >= 0) return -1;
    for (let g = twin[start]!; g >= 0; ) {
      h = next(g);
      if (visit(h)) return h;
      g = twin[h]!;
    }
    return -1;
  };
  /** The half-edge from a to b, or from b to a, or -1. */
  const edge = (a: number, b: number) => {
    const h = around(a, (h) => tris[next(h)] === b || tris[prev(h)] === b);
    return h < 0 ? -1 : tris[next(h)] === b ? h : prev(h);
  };
  /** Turn the edge of half-edge h into the quad's other diagonal (the two triangles keep their turn). */
  const flip = (h: number) => {
    const g = twin[h]!;
    const t = h - (h % 3), s = g - (g % 3), i = h % 3, j = g % 3;
    const a = tris[t + i]!, b = tris[t + ((i + 1) % 3)]!, c = tris[t + ((i + 2) % 3)]!;
    const e = tris[s + ((j + 2) % 3)]!;
    const bc = twin[t + ((i + 1) % 3)]!, ca = twin[t + ((i + 2) % 3)]!;
    const ae = twin[s + ((j + 1) % 3)]!, eb = twin[s + ((j + 2) % 3)]!;
    tris[t] = a, tris[t + 1] = e, tris[t + 2] = c;
    tris[s] = e, tris[s + 1] = b, tris[s + 2] = c;
    const link = (p: number, q: number) => {
      twin[p] = q;
      if (q >= 0) twin[q] = p;
    };
    link(t, ae);
    link(t + 1, s + 2);
    link(t + 2, ca);
    link(s, eb);
    link(s + 1, bc);
    from[a] = t, from[e] = t + 1, from[c] = t + 2, from[b] = s + 1;
  };

  const local = rings.map((r) => r.map((p) => at[p]!));
  const segments = ringSegments(local, n);
  const fixed = (a: number, b: number) => segments.index(a, b) >= 0;
  let budget = 50 * tris.length;
  for (const r of local)
    for (let k = 0; k < r.length; k++) {
      const a = r[k]!, b = r[(k + 1) % r.length]!;
      if (edge(a, b) >= 0) continue;
      // The edges the segment crosses, from a to b.
      const crossed: [number, number][] = [];
      let h = -1;
      around(a, (e) => {
        const p = tris[next(e)]!, q = tris[prev(e)]!;
        if ((side(a, b, p) === 0 && between(a, b, p)) || (side(a, b, q) === 0 && between(a, b, q))) throw new Error("planar face: a point lies on a ring segment");
        if (cross(a, b, p, q)) return (h = next(e)), true;
        return false;
      });
      if (h < 0) throw new Error("planar face: a ring segment leaves the points' hull");
      for (;;) {
        crossed.push([tris[h]!, tris[next(h)]!]);
        const g = twin[h]!;
        if (g < 0) throw new Error("planar face: a ring segment leaves the points' hull");
        const z = tris[prev(g)]!;
        if (z === b) break;
        const s = side(a, b, z);
        if (s === 0) throw new Error("planar face: a point lies on a ring segment");
        // g runs from q to p (p, q: the crossed edge's ends); the next crossed edge is z's edge to the end on the
        // other side of the segment.
        h = s === side(a, b, tris[next(g)]!) ? prev(g) : next(g);
      }
      for (let qi = 0; qi < crossed.length; qi++) {
        if (--budget < 0) throw new Error("planar face: a ring segment did not go in");
        const [p, q] = crossed[qi]!;
        const e = edge(p, q);
        const c = tris[prev(e)]!, f = tris[prev(twin[e]!)]!;
        if (!cross(c, f, p, q)) {
          crossed.push([p, q]); // not a convex quad yet: another flip makes it one
          continue;
        }
        flip(e);
        if (c !== a && c !== b && f !== a && f !== b && cross(a, b, c, f)) crossed.push([c, f]);
      }
    }
  function between(a: number, b: number, p: number) {
    const dot = (x(p) - x(a)) * (x(b) - x(a)) + (y(p) - y(a)) * (y(b) - y(a));
    const len = (x(b) - x(a)) ** 2 + (y(b) - y(a)) ** 2;
    return p !== a && p !== b && dot > 0 && dot < len;
  }

  // Inside: across an odd number of ring segments from outside the hull.
  const m = tris.length / 3;
  const inside = new Int8Array(m).fill(-1);
  const queue: number[] = [];
  for (let h = 0; h < tris.length; h++)
    if (twin[h]! < 0) {
      const t = (h / 3) | 0;
      const state = fixed(tris[h]!, tris[next(h)]!) ? 1 : 0;
      if (inside[t]! < 0) (inside[t] = state), queue.push(t);
    }
  for (let qi = 0; qi < queue.length; qi++) {
    const t = queue[qi]!;
    for (let k = 0; k < 3; k++) {
      const h = 3 * t + k, g = twin[h]!;
      if (g < 0) continue;
      const s = (g / 3) | 0;
      if (inside[s]! >= 0) continue;
      inside[s] = inside[t]! ^ (fixed(tris[h]!, tris[next(h)]!) ? 1 : 0);
      queue.push(s);
    }
  }

  // Lawson's flips inside the face: each edge that is not a ring segment and faces a point inside its triangle's
  // circumcircle is replaced by the quad's other diagonal, until none is left (a constrained Delaunay triangulation).
  // A flip keeps both triangles inside. Cocircular points (a hole's polygon) are left as they are.
  let turn = 0; // Delaunator's triangles all turn one way: which, from one that is not flat
  for (let t = 0; t < m && !turn; t++) turn = side(tris[3 * t]!, tris[3 * t + 1]!, tris[3 * t + 2]!);
  const inCircle = (a: number, b: number, c: number, d: number) => {
    const adx = x(a) - x(d), ady = y(a) - y(d);
    const bdx = x(b) - x(d), bdy = y(b) - y(d);
    const cdx = x(c) - x(d), cdy = y(c) - y(d);
    const al = adx * adx + ady * ady, bl = bdx * bdx + bdy * bdy, cl = cdx * cdx + cdy * cdy;
    const t1 = al * (bdx * cdy - cdx * bdy), t2 = bl * (cdx * ady - adx * cdy), t3 = cl * (adx * bdy - bdx * ady);
    return turn * (t1 + t2 + t3) > 1e-12 * (Math.abs(t1) + Math.abs(t2) + Math.abs(t3));
  };
  const stack: number[] = [];
  for (let h = 0; h < tris.length; h++) if (twin[h]! > h && inside[(h / 3) | 0] === 1 && inside[(twin[h]! / 3) | 0] === 1) stack.push(h);
  budget = 50 * m;
  while (stack.length && budget > 0) {
    const h = stack.pop()!;
    const g = twin[h]!;
    if (g < 0 || inside[(g / 3) | 0] !== 1) continue;
    const a = tris[h]!, b = tris[next(h)]!, c = tris[prev(h)]!, d = tris[prev(g)]!;
    if (fixed(a, b)) continue;
    if (!inCircle(a, b, c, d) || !(turn * orient(a, d, c) > 0) || !(turn * orient(d, b, c) > 0)) continue;
    budget--;
    flip(h);
    const t = h - (h % 3), s = g - (g % 3);
    stack.push(t, t + 2, s, s + 1);
  }

  const out: number[] = [];
  for (let t = 0; t < m; t++) if (inside[t] === 1) out.push(ids[tris[3 * t]!]!, ids[tris[3 * t + 1]!]!, ids[tris[3 * t + 2]!]!);
  return out;
}
