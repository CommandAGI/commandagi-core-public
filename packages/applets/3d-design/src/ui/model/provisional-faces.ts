/**
 * AN EDIT OF A FILLET'S RADIUS, A CHAMFER'S DISTANCE OR A DRAFT'S ANGLE, DRAWN FROM THE LAST BUILD'S TRIANGLES. These
 * features change only their own faces and the edges where those faces meet their neighbours, so the preview moves
 * those vertices and leaves every other one where the last build put it (`./provisional.ts`, behind
 * `3d.predictedPreview`):
 *
 *   a fillet   every point of a rolling-ball blend is `E + r · g(n)`: its sharp edge, and a direction its normal fixes.
 *              A face whose vertices, moved by r against their normal (or along it, for a concave blend), fall on a
 *              curve (the ball's centre line) is the fillet's, and each vertex moves by `(r' − r)(u + s·n)`, where
 *              `u · nₖ = −s` for the faces it blends (read from the vertices with the same centre);
 *   a chamfer  each vertex lies on the face it cut back, `d` from the sharp edge: it moves `(d' − d)` along that face,
 *              away from the edge. A face is the chamfer's when the edge found from each of its two sides is one edge;
 *   a draft    a drafted face turns about where it meets the neutral plane: a vertex at height h along the pull moves
 *              across by `−h (tan a' − tan a)`, and its normal turns with it. Exact for planar and conical faces.
 *
 * A vertex the next face shares (the same point) moves with it, so no seam opens. What these draws cannot know (a
 * blend at a corner of three faces drawn as two, a later feature that read the old edge) stays a provisional result:
 * it is never served to an exact consumer, and the build replaces it. `docs/research/3d-performance.md` § wider
 * previews holds how far each is from the exact build.
 */
import type { MeshData } from "../kernel/occ/api";

type V3 = number[];
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0]! + b[0]!, a[1]! + b[1]!, a[2]! + b[2]!];
const scale = (a: readonly number[], k: number): V3 => [a[0]! * k, a[1]! * k, a[2]! * k];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const len = (a: readonly number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
const unit = (a: readonly number[]): V3 => scale(a, 1 / (len(a) || 1));

/** A cell's number: three integer coordinates hashed (two cells may share one; callers compare what they find). */
const cellOf = (x: number, y: number, z: number) => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;

/** What changed: a fillet's radius, a chamfer's distance, or a draft's angle about its neutral plane. */
export type FaceEdit =
  | { kind: "fillet"; from: number; to: number }
  | { kind: "chamfer"; from: number; to: number }
  | { kind: "draft"; from: number; to: number; pull: readonly number[]; neutral: readonly number[] | "bounds" };

/** The mesh as faces: each face's vertices, and every vertex's coincident twins on other faces. */
interface Faces {
  faceOf: Int32Array;
  verts: number[][];
  /** Each vertex's group: the vertices at the same point. */
  group: Int32Array;
  groups: number[][];
}

const P = (m: MeshData, i: number): V3 => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
const N = (m: MeshData, i: number): V3 => [m.normals[i * 3]!, m.normals[i * 3 + 1]!, m.normals[i * 3 + 2]!];

function facesOf(m: MeshData): Faces | null {
  const groups = m.faceGroups;
  if (!groups?.length || m.normals.length !== m.positions.length) return null;
  const count = m.positions.length / 3;
  const faceOf = new Int32Array(count).fill(-1);
  const verts: number[][] = groups.map(() => []);
  groups.forEach((g, f) => {
    for (let k = g.start; k < g.start + g.count; k++) {
      const v = m.indices[k]!;
      if (faceOf[v] === -1) (faceOf[v] = f), verts[f]!.push(v);
    }
  });
  // The same point on two faces: the kernel writes a shared edge's points once, so they are equal to the bit, up to
  // the float32 the mesh is held in.
  let lo = Infinity, hi = -Infinity;
  for (const x of m.positions) (lo = Math.min(lo, x)), (hi = Math.max(hi, x));
  const q = Math.max(1e-6, (hi - lo) * 2e-7);
  const byKey = new Map<number, number[]>();
  const group = new Int32Array(count);
  const out: number[][] = [];
  const cellsOf = new Int32Array(count * 3);
  for (let v = 0; v < count; v++) {
    const x = Math.round(m.positions[v * 3]! / q), y = Math.round(m.positions[v * 3 + 1]! / q), z = Math.round(m.positions[v * 3 + 2]! / q);
    (cellsOf[v * 3] = x), (cellsOf[v * 3 + 1] = y), (cellsOf[v * 3 + 2] = z);
    const k = cellOf(x, y, z);
    const there = byKey.get(k) ?? [];
    let g = there.find((h) => { const w = out[h]![0]!; return cellsOf[w * 3] === x && cellsOf[w * 3 + 1] === y && cellsOf[w * 3 + 2] === z; });
    if (g === undefined) {
      g = out.length;
      out.push([]);
      there.push(g);
      byKey.set(k, there);
    }
    group[v] = g;
    out[g]!.push(v);
  }
  return { faceOf, verts, group, groups: out };
}

/** The min-norm `u` with `u · nₖ = bₖ` for each k (two or three directions). */
function solveMinNorm(ns: V3[], b: number[]): V3 {
  const k = ns.length;
  const g = ns.map((a) => ns.map((c) => dot(a, c)));
  // Gaussian elimination on the k × k Gram matrix, with a small ridge for directions near parallel.
  const a = g.map((row, i) => [...row.map((x, j) => x + (i === j ? 1e-9 : 0)), b[i]!]);
  for (let i = 0; i < k; i++) {
    let p = i;
    for (let r = i + 1; r < k; r++) if (Math.abs(a[r]![i]!) > Math.abs(a[p]![i]!)) p = r;
    [a[i], a[p]] = [a[p]!, a[i]!];
    for (let r = 0; r < k; r++) {
      if (r === i) continue;
      const f = a[r]![i]! / a[i]![i]!;
      for (let c = i; c <= k; c++) a[r]![c]! -= f * a[i]![c]!;
    }
  }
  const alpha = a.map((row, i) => row[k]! / row[i]!);
  return ns.reduce((u, n, i) => add(u, scale(n, alpha[i]!)), [0, 0, 0]);
}

/** The directions among `normals` that bound them: the two farthest apart, and a third far off their plane. */
function boundingNormals(normals: V3[]): V3[] {
  let best = [0, 0], bestDot = 2;
  for (let i = 0; i < normals.length; i++)
    for (let j = i + 1; j < normals.length; j++) {
      const d = dot(normals[i]!, normals[j]!);
      if (d < bestDot) (bestDot = d), (best = [i, j]);
    }
  const a = normals[best[0]!]!, b = normals[best[1]!]!;
  const out = [a, b];
  const off = unit(cross(a, b));
  let far = -1, farDist = 0.2;
  normals.forEach((n, i) => {
    const d = Math.abs(dot(n, off));
    if (d > farDist) (farDist = d), (far = i);
  });
  if (far >= 0) out.push(normals[far]!);
  return out;
}

/** Twice the area of triangle a b c. */
const area = (a: V3, b: V3, c: V3) => len(cross(sub(b, a), sub(c, a)));

/**
 * The fillet's faces among `faces` (each a curved face whose vertices, moved by r along or against their normal, fall
 * on one curve, and that meets a neighbour tangentially), and each vertex's move for the radius `to`.
 */
/** A fillet face drawn anew from its sections: its strip's triangles, which take the place of the face's own. */
interface Strip {
  face: number;
  positions: number[];
  normals: number[];
  indices: number[];
}

/** Spherical interpolation between two unit normals. */
function slerp(a: V3, b: V3, t: number): V3 {
  const c = Math.max(-1, Math.min(1, dot(a, b))), w = Math.acos(c);
  if (w < 1e-9) return a;
  const sa = Math.sin((1 - t) * w) / Math.sin(w), sb = Math.sin(t * w) / Math.sin(w);
  return unit(add(scale(a, sa), scale(b, sb)));
}

/**
 * A fillet face along a curved edge, drawn anew from its sections (the tessellation does not cut it in sections): its
 * two seams, where it meets its neighbours tangentially, are walked from its boundary; each seam point's ball centre
 * (moved by r against its normal) is matched to the other seam's centre line, which must hold it (a rolling ball's two
 * contacts share one centre); the other seam's normal there is interpolated. Each section is then the new radius's
 * ball between the two neighbours' normals, as `filletMoves` moves a whole section; the strip is triangulated between
 * the sections, and each seam point moves to its new contact (its neighbour's points with it). Null when the face is not
 * two seams (a blend that ends in a corner), or a seam point's centre is not on the other seam's centre line.
 */
function resampleFillet(m: MeshData, F: Faces, f: number, r: number, to: number, s: number, out: Map<number, V3>): Strip | null {
  const g = m.faceGroups![f]!;
  const centre = (v: number) => sub(P(m, v), scale(N(m, v), s * r));
  // The face's boundary: the edges of one of its triangles only, walked into loops.
  const uses = new Map<string, number>();
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  for (let k = g.start; k < g.start + g.count; k += 3)
    for (let e = 0; e < 3; e++) {
      const a = m.indices[k + e]!, b = m.indices[k + ((e + 1) % 3)]!;
      uses.set(key(a, b), (uses.get(key(a, b)) ?? 0) + 1);
    }
  const next = new Map<number, number[]>();
  for (const [k, n] of uses) {
    if (n !== 1) continue;
    const [a, b] = k.split(",").map(Number) as [number, number];
    next.set(a, [...(next.get(a) ?? []), b]);
    next.set(b, [...(next.get(b) ?? []), a]);
  }
  if ([...next.values()].some((l) => l.length !== 2)) return null;
  const loops: number[][] = [];
  const seen = new Set<number>();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [start];
    seen.add(start);
    let prev = start, at = next.get(start)![0]!;
    while (at !== start) {
      loop.push(at);
      seen.add(at);
      const [x, y] = next.get(at)!;
      [prev, at] = [at, x === prev ? y! : x!];
    }
    loops.push(loop);
  }
  const tangent = (v: number) => F.groups[F.group[v]!]!.some((w) => F.faceOf[w] !== f && dot(N(m, w), N(m, v)) > Math.cos((3 * Math.PI) / 180));
  // The seams: the runs of tangent points along the boundary (a whole loop when the blend closes on itself).
  const seams: { pts: number[]; closed: boolean }[] = [];
  for (const loop of loops) {
    const t = loop.map(tangent);
    if (t.every(Boolean)) {
      seams.push({ pts: loop, closed: true });
      continue;
    }
    const from = t.indexOf(false);
    let run: number[] = [];
    for (let i = 1; i <= loop.length; i++) {
      const j = (from + i) % loop.length;
      if (t[j]) run.push(loop[j]!);
      else {
        if (run.length >= 2) seams.push({ pts: run, closed: false });
        run = [];
      }
    }
  }
  if (seams.length !== 2 || seams[0]!.closed !== seams[1]!.closed) return null;
  const [A, B] = seams as [{ pts: number[]; closed: boolean }, { pts: number[]; closed: boolean }];
  const closed = A.closed;
  // The centre line of seam A, by length along it.
  const cA = A.pts.map(centre), nA = A.pts.map((v) => N(m, v));
  const cB = B.pts.map(centre), nB = B.pts.map((v) => N(m, v));
  const along = (cs: V3[]) => {
    const l = [0];
    for (let i = 1; i < cs.length; i++) l.push(l[i - 1]! + len(sub(cs[i]!, cs[i - 1]!)));
    return { l, total: l[l.length - 1]! + (closed ? len(sub(cs[0]!, cs[cs.length - 1]!)) : 0) };
  };
  /** The nearest point of a centre line to `c`: its length along the line, how far, and its normal there. */
  const project = (cs: V3[], ns: V3[], c: V3) => {
    const { l } = along(cs);
    let best = { t: 0, d: Infinity, n: ns[0]! };
    const segs = closed ? cs.length : cs.length - 1;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % cs.length, a = cs[i]!, b = cs[j]!, ab = sub(b, a), ll = dot(ab, ab);
      const u = ll > 0 ? Math.max(0, Math.min(1, dot(sub(c, a), ab) / ll)) : 0;
      const d = len(sub(c, add(a, scale(ab, u))));
      if (d < best.d) best = { t: l[i]! + u * Math.sqrt(ll), d, n: slerp(ns[i]!, ns[j]!, u) };
    }
    return best;
  };
  let spacing = 0;
  for (let i = 1; i < cA.length; i++) spacing = Math.max(spacing, len(sub(cA[i]!, cA[i - 1]!)));
  const tol = 0.02 * r + 0.01 * spacing + 1e-4;
  const sections: { t: number; c: V3; n1: V3; n2: V3; from?: { v: number; side: 0 | 1 } }[] = [];
  const lA = along(cA).l;
  for (let i = 0; i < A.pts.length; i++) {
    const p = project(cB, nB, cA[i]!);
    if (p.d > tol) return null;
    sections.push({ t: lA[i]!, c: cA[i]!, n1: nA[i]!, n2: p.n, from: { v: A.pts[i]!, side: 0 } });
  }
  for (let j = 0; j < B.pts.length; j++) {
    const p = project(cA, nA, cB[j]!);
    if (p.d > tol) return null;
    sections.push({ t: p.t, c: cB[j]!, n1: p.n, n2: nB[j]!, from: { v: B.pts[j]!, side: 1 } });
  }
  sections.sort((x, y) => x.t - y.t);
  // Each section anew: the ball's centre moved as the faces it blends require, the arc between the two contacts.
  const arcSteps = Math.max(2, Math.ceil(Math.acos(Math.max(-1, Math.min(1, dot(sections[0]!.n1, sections[0]!.n2)))) / (Math.PI / 16)));
  const strip: Strip = { face: f, positions: [], normals: [], indices: [] };
  for (const x of sections) {
    const u = solveMinNorm([x.n1, x.n2], [-s, -s]);
    const c = add(x.c, scale(u, to - r));
    for (let k = 0; k <= arcSteps; k++) {
      const n = slerp(x.n1, x.n2, k / arcSteps);
      const p = add(c, scale(n, s * to));
      strip.positions.push(...p);
      strip.normals.push(...n);
      if (x.from && k === (x.from.side === 0 ? 0 : arcSteps)) out.set(x.from.v, sub(p, P(m, x.from.v)));
    }
  }
  const row = arcSteps + 1, rows = sections.length;
  for (let i = 0; i < (closed ? rows : rows - 1); i++) {
    const a = i * row, b = ((i + 1) % rows) * row;
    for (let k = 0; k < arcSteps; k++) {
      // Wound as the old face's first triangle faces: out of the material.
      strip.indices.push(a + k, b + k, b + k + 1, a + k, b + k + 1, a + k + 1);
    }
  }
  // The winding: the first triangle's normal against the section's normal there.
  const p0 = strip.positions.slice(0, 3), p1 = strip.positions.slice(row * 3, row * 3 + 3), p2 = strip.positions.slice(row * 3 + 3, row * 3 + 6);
  const nn = cross(sub(p1, p0), sub(p2, p0));
  if (dot(nn, strip.normals.slice(0, 3)) < 0) for (let i = 0; i < strip.indices.length; i += 3) [strip.indices[i + 1], strip.indices[i + 2]] = [strip.indices[i + 2]!, strip.indices[i + 1]!];
  return strip;
}

function filletMoves(m: MeshData, F: Faces, r: number, to: number, out: Map<number, V3>, strips: Strip[] = []): number {
  let found = 0, aborted = false;
  m.faceGroups!.forEach((g, f) => {
    const vs = F.verts[f]!;
    if (vs.length < 3) return;
    const normals = vs.map((v) => N(m, v));
    if (Math.min(...normals.map((n) => dot(n, normals[0]!))) > Math.cos((5 * Math.PI) / 180)) return; // flat
    // Tangent to a neighbour: some vertex shares its point and its normal with a vertex of another face.
    const tangent = vs.some((v) => F.groups[F.group[v]!]!.some((w) => F.faceOf[w] !== f && dot(N(m, w), N(m, v)) > Math.cos((3 * Math.PI) / 180)));
    if (!tangent) return;
    for (const s of [1, -1]) {
      const centre = (v: number) => sub(P(m, v), scale(N(m, v), s * r));
      // The collapse, on a few triangles first (most faces fail at once), then on all of them.
      const collapses = (step: number) => {
        let pa = 0, ca = 0;
        for (let k = g.start; k < g.start + g.count; k += 3 * step) {
          const [a, b, c] = [m.indices[k]!, m.indices[k + 1]!, m.indices[k + 2]!];
          pa += area(P(m, a), P(m, b), P(m, c));
          ca += area(centre(a), centre(b), centre(c));
        }
        return pa > 0 && ca / pa <= 0.02;
      };
      if (!collapses(Math.max(1, Math.floor(g.count / 3 / 16))) || !collapses(1)) continue;
      // The vertices of one section share the ball's centre: their normals span the faces it blends.
      const q = r * 1e-3 + 1e-6;
      const sections = new Map<string, number[]>();
      const keyOf = (v: number) => { const c = centre(v); return `${Math.round(c[0]! / q)},${Math.round(c[1]! / q)},${Math.round(c[2]! / q)}`; };
      for (const v of vs) {
        const k = keyOf(v);
        if (!sections.has(k)) sections.set(k, []);
        sections.get(k)!.push(v);
      }
      const solved: { c: V3; u: V3 }[] = [];
      const own = new Map<number, V3>();
      for (const members of sections.values()) {
        if (members.length < 2) continue;
        const ns = boundingNormals(members.map((v) => N(m, v)));
        if (dot(ns[0]!, ns[1]!) > Math.cos((10 * Math.PI) / 180)) continue;
        const u = solveMinNorm(ns, ns.map(() => -s));
        solved.push({ c: centre(members[0]!), u });
        for (const v of members) own.set(v, u);
      }
      // Most vertices must stand in a section whose whole arc the mesh holds; else the blend runs along a curve the
      // tessellation does not cut in sections, and the faces it blends are not known here: the edit waits for its
      // build. A blend whose normals all lie in one plane (along a straight edge between two planes) has the face's
      // own bounding normals in every section.
      if (own.size < 0.8 * vs.length) {
        const ns = boundingNormals(normals);
        const axis = unit(cross(ns[0]!, ns[1]!));
        if (ns.length > 2 || normals.some((n) => Math.abs(dot(n, axis)) > 1e-3)) {
          // Along a curved edge: drawn anew from its sections, or the edit waits.
          const strip = resampleFillet(m, F, f, r, to, s, out);
          if (!strip) aborted = true;
          else (strips.push(strip), found++);
          return;
        }
        solved.length = 0;
        own.clear();
        solved.push({ c: centre(vs[0]!), u: solveMinNorm(ns, ns.map(() => -s)) });
      }
      // Each vertex takes the faces of the nearest section with its whole arc: a grid of cells r wide finds it.
      const cell = Math.max(r, 1e-6);
      const cellKey = (c: V3) => cellOf(Math.floor(c[0]! / cell), Math.floor(c[1]! / cell), Math.floor(c[2]! / cell));
      const grid = new Map<number, { c: V3; u: V3 }[]>();
      for (const x of solved) {
        const k = cellKey(x.c);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k)!.push(x);
      }
      for (const v of vs) {
        const mine = own.get(v);
        if (mine) {
          out.set(v, scale(add(mine, scale(N(m, v), s)), to - r));
          continue;
        }
        const c = centre(v);
        const at = c.map((x) => Math.floor(x / cell));
        let u: V3 | null = null, d = Infinity;
        for (let ring = 1; !u && ring <= 4; ring++)
          for (let i = -ring; i <= ring; i++)
            for (let j = -ring; j <= ring; j++)
              for (let k = -ring; k <= ring; k++)
                for (const x of grid.get(cellOf(at[0]! + i, at[1]! + j, at[2]! + k)) ?? []) {
                  const e = len(sub(x.c, c));
                  if (e < d) (d = e), (u = x.u);
                }
        out.set(v, scale(add(u ?? solved[0]!.u, scale(N(m, v), s)), to - r));
      }
      found++;
      return;
    }
  });
  return aborted ? 0 : found;
}

/** The chamfer's faces (each vertex `d` back from one sharp edge on both sides), and each vertex's move for `to`. */
function chamferMoves(m: MeshData, F: Faces, d: number, to: number, out: Map<number, V3>): number {
  let found = 0;
  m.faceGroups!.forEach((_g, f) => {
    const vs = F.verts[f]!;
    if (vs.length < 3) return;
    // Each vertex's cut-back face: of the faces it is shared with at an angle, the one whose normal is nearest its own.
    const side = new Map<number, { n: V3; face: number }>();
    for (const v of vs) {
      const n = N(m, v);
      let best: { n: V3; face: number } | null = null, bestDot = -2;
      for (const w of F.groups[F.group[v]!]!) {
        if (F.faceOf[w] === f) continue;
        const nw = N(m, w), c = dot(nw, n);
        if (c < Math.cos((5 * Math.PI) / 180) && c > bestDot) (bestDot = c), (best = { n: nw, face: F.faceOf[w]! });
      }
      if (!best) return;
      side.set(v, best);
    }
    const moves = new Map<number, V3>();
    // The vertices in cells 2d wide: a vertex's partner on the other side is about d·√2 away.
    const cell = Math.max(2 * d, 1e-6);
    const grid = new Map<number, number[]>();
    for (const w of vs) {
      const p = P(m, w), k = cellOf(Math.floor(p[0]! / cell), Math.floor(p[1]! / cell), Math.floor(p[2]! / cell));
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k)!.push(w);
    }
    const order = [...vs.filter((_, i) => i % Math.max(1, Math.floor(vs.length / 8)) === 0), ...vs];
    for (const v of order) {
      if (moves.has(v)) continue;
      const { n: na, face } = side.get(v)!;
      const e = unit(cross(na, N(m, v)));
      // The nearest vertex on the other side: the chamfer runs from this vertex toward it.
      let q: number | null = null, qd = Infinity;
      const at = P(m, v).map((x) => Math.floor(x / cell));
      for (let i = -1; i <= 1; i++)
        for (let j = -1; j <= 1; j++)
          for (let k = -1; k <= 1; k++)
            for (const w of grid.get(cellOf(at[0]! + i, at[1]! + j, at[2]! + k)) ?? []) {
              if (side.get(w)!.face === face) continue;
              const dist = len(sub(P(m, w), P(m, v)));
              if (dist < qd) (qd = dist), (q = w);
            }
      if (q === null) return;
      let t = unit(cross(e, na));
      if (dot(t, sub(P(m, q), P(m, v))) > 0) t = scale(t, -1);
      const sharp = sub(P(m, v), scale(t, d));
      // Its partner's sharp edge must be the same edge.
      const nq = side.get(q)!.n, eq = unit(cross(nq, N(m, q)));
      let tq = unit(cross(eq, nq));
      if (dot(tq, sub(P(m, v), P(m, q))) > 0) tq = scale(tq, -1);
      const sharpQ = sub(P(m, q), scale(tq, d));
      const gap = sub(sharpQ, sharp);
      const off = len(sub(gap, scale(e, dot(gap, e))));
      if (off > 0.05 * d + 1e-4) return;
      moves.set(v, scale(t, to - d));
    }
    for (const [v, mv] of moves) out.set(v, mv);
    found++;
  });
  return found;
}

/** The drafted faces (each vertex's tilt from the pull is `tan a`), each vertex's move and its turned normal. */
function draftMoves(
  m: MeshData,
  F: Faces,
  edit: Extract<FaceEdit, { kind: "draft" }>,
  out: Map<number, { across: V3; by: number }>,
  normals: Map<number, V3>,
): number {
  const pull = unit(edit.pull);
  let neutral: readonly number[];
  if (edit.neutral === "bounds") {
    let lo = Infinity, hi = -Infinity;
    for (let v = 0; v < m.positions.length / 3; v++) {
      const h = dot(P(m, v), pull);
      (lo = Math.min(lo, h)), (hi = Math.max(hi, h));
    }
    neutral = scale(pull, (lo + hi) / 2);
  } else neutral = edit.neutral;
  const t0 = Math.tan(Math.abs(edit.from)), t1 = Math.tan(Math.abs(edit.to)) * Math.sign(edit.to * edit.from || 1);
  let found = 0;
  m.faceGroups!.forEach((_g, f) => {
    const vs = F.verts[f]!;
    if (!vs.length) return;
    const tilt = (v: number) => {
      const n = N(m, v), np = dot(n, pull), nh = len(sub(n, scale(pull, np)));
      return nh > 1e-6 ? np / nh : Infinity;
    };
    if (!vs.every((v) => Math.abs(Math.abs(tilt(v)) - t0) < 1e-3 * Math.max(1, t0))) return;
    for (const v of vs) {
      const n = N(m, v), t = tilt(v), across = unit(sub(n, scale(pull, dot(n, pull))));
      const tNew = Math.sign(t) * t1;
      const h = dot(sub(P(m, v), neutral), pull);
      out.set(v, { across, by: -(tNew - t) * h });
      normals.set(v, unit(add(across, scale(pull, tNew))));
    }
    found++;
  });
  return found;
}

/**
 * The mesh `m` as `edit` leaves it, or null when no face of it is the feature's (the edit waits for its build). The
 * indices and face groups are the same arrays.
 */
export function editedFaces(m: MeshData, edit: FaceEdit): MeshData | null {
  if (edit.from === edit.to) return m;
  const F = facesOf(m);
  if (!F) return null;
  const vectors = new Map<number, V3>();
  const across = new Map<number, { across: V3; by: number }>();
  const turned = new Map<number, V3>();
  const strips: Strip[] = [];
  const found =
    edit.kind === "fillet" ? filletMoves(m, F, edit.from, edit.to, vectors, strips)
    : edit.kind === "chamfer" ? chamferMoves(m, F, edit.from, edit.to, vectors)
    : draftMoves(m, F, edit, across, turned);
  if (!found) return null;
  const positions = new Float32Array(m.positions);
  const normals = turned.size ? new Float32Array(m.normals) : m.normals;
  const pull = edit.kind === "draft" ? unit(edit.pull) : null;
  for (const members of F.groups) {
    let move: V3 | null = null;
    const full = members.filter((v) => vectors.has(v));
    if (full.length) {
      move = scale(full.reduce((s, v) => add(s, vectors.get(v)!), [0, 0, 0]), 1 / full.length);
      // A neighbour's point moves with the blend's only along that neighbour: a blend's end that meets a face at a slant
      // (a fillet run into a boss, a chamfer round a rounded corner) would leave that face, and the edit waits.
      const size = len(move);
      if (size > 0 && members.some((w) => !vectors.has(w) && Math.abs(dot(move!, N(m, w))) > 0.05 * size)) return null;
    } else {
      // A draft moves a vertex across each drafted face it is on, and never along the pull: one move for all of them.
      const cons = members.filter((v) => across.has(v)).map((v) => across.get(v)!);
      if (cons.length) {
        const ns: V3[] = [], bs: number[] = [];
        for (const c of cons)
          if (!ns.some((n) => dot(n, c.across) > 1 - 1e-6)) ns.push(c.across), bs.push(c.by);
        ns.push(pull!), bs.push(0);
        move = solveMinNorm(ns, bs);
      }
    }
    if (!move) continue;
    for (const v of members) for (let c = 0; c < 3; c++) positions[v * 3 + c] = m.positions[v * 3 + c]! + move[c]!;
  }
  for (const [v, n] of turned) for (let c = 0; c < 3; c++) normals[v * 3 + c] = n[c]!;
  if (!strips.length) return { ...m, positions, normals };
  // Faces drawn anew: their triangles give way to their strips, appended as faces of their own at the end.
  const gone = new Set(strips.map((x) => x.face));
  const count = positions.length / 3;
  const extra = strips.reduce((n, x) => n + x.positions.length / 3, 0);
  const P2 = new Float32Array((count + extra) * 3), N2 = new Float32Array((count + extra) * 3);
  P2.set(positions);
  N2.set(normals);
  const indices: number[] = [];
  const faceGroups: NonNullable<MeshData["faceGroups"]> = [];
  m.faceGroups!.forEach((g, f) => {
    if (gone.has(f)) return;
    faceGroups.push({ ...g, start: indices.length });
    for (let k = g.start; k < g.start + g.count; k++) indices.push(m.indices[k]!);
  });
  let base = count;
  for (const x of strips) {
    P2.set(x.positions, base * 3);
    N2.set(x.normals, base * 3);
    faceGroups.push({ start: indices.length, count: x.indices.length });
    for (const i of x.indices) indices.push(i + base);
    base += x.positions.length / 3;
  }
  // The points no triangle uses any more (the old faces' own) are left out.
  const keep = new Int32Array(count + extra).fill(-1);
  let kept = 0;
  for (const i of indices) if (keep[i] === -1) keep[i] = -2;
  for (let v = 0; v < keep.length; v++) if (keep[v] === -2) keep[v] = kept++;
  const P3 = new Float32Array(kept * 3), N3 = new Float32Array(kept * 3), uv3 = m.uv ? new Float32Array(kept * 2) : null;
  for (let v = 0; v < keep.length; v++) {
    const k = keep[v]!;
    if (k < 0) continue;
    for (let c = 0; c < 3; c++) (P3[k * 3 + c] = P2[v * 3 + c]!), (N3[k * 3 + c] = N2[v * 3 + c]!);
    if (uv3 && v < count) (uv3[k * 2] = m.uv![v * 2]!), (uv3[k * 2 + 1] = m.uv![v * 2 + 1]!);
  }
  const { uv: _uv, ...rest } = m;
  return { ...rest, positions: P3, normals: N3, indices: Uint32Array.from(indices, (i) => keep[i]!), faceGroups: faceGroups.map(({ start, count }) => ({ start, count })), ...(uv3 ? { uv: uv3 } : {}) };
}
