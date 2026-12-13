/**
 * A cloth drawn as the smooth surface through its particles: its triangles subdivided by Loop's rule (Loop 1987, with
 * the boundary kept as a cubic B-spline curve), so a sheet of 50 mm cells is drawn as a surface of 12.5 mm cells whose
 * normals turn smoothly, not as flat facets with a crease at every hinge. The rule is a fixed set of weights from the
 * coarse points to the fine ones (a stencil), found once for the cloth's triangles and applied to each frame's points.
 * Loop's surface approximates its points (it lies within a few millimetres of them on a draped sheet): it is what is
 * drawn, never what is simulated or written back.
 */

export interface SurfaceStencil {
  /** The coarse points (the cloth's vertices). */
  readonly n: number;
  /** The fine points: for each, its weights over coarse points, as CSR rows (`start`, `of`, `w`). */
  readonly count: number;
  readonly start: Uint32Array;
  readonly of: Uint32Array;
  readonly w: Float32Array;
  /** The fine triangles. */
  readonly indices: Uint32Array;
}

type Rows = Map<number, number>[];

/** One level of Loop subdivision of (n points, triangles) as rows of weights over the level's points. */
function loopLevel(n: number, tris: ArrayLike<number>): { rows: Rows; indices: number[]; count: number } {
  const key = (a: number, b: number) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
  // Each edge: its two ends and the corners opposite it (one on the boundary).
  const edges = new Map<number, { a: number; b: number; opp: number[]; id: number }>();
  const nbr: Set<number>[] = Array.from({ length: n }, () => new Set());
  for (let t = 0; t + 2 < tris.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = tris[t + k]!, b = tris[t + ((k + 1) % 3)]!, c = tris[t + ((k + 2) % 3)]!;
      const e = edges.get(key(a, b));
      if (e) e.opp.push(c);
      else edges.set(key(a, b), { a, b, opp: [c], id: n + edges.size });
      nbr[a]!.add(b);
      nbr[b]!.add(a);
    }
  const boundaryNbr: number[][] = Array.from({ length: n }, () => []);
  for (const e of edges.values())
    if (e.opp.length === 1) {
      boundaryNbr[e.a]!.push(e.b);
      boundaryNbr[e.b]!.push(e.a);
    }
  const rows: Rows = [];
  // The old points, moved toward their neighbours (Warren's β); a boundary point along its boundary only.
  for (let i = 0; i < n; i++) {
    const r = new Map<number, number>(), bn = boundaryNbr[i]!;
    if (bn.length >= 2) {
      r.set(i, 0.75);
      for (const j of bn.slice(0, 2)) r.set(j, (r.get(j) ?? 0) + 0.125);
    } else if (bn.length === 1 || nbr[i]!.size === 0) r.set(i, 1);
    else {
      const k = nbr[i]!.size, beta = k === 3 ? 3 / 16 : 3 / (8 * k);
      r.set(i, 1 - k * beta);
      for (const j of nbr[i]!) r.set(j, beta);
    }
    rows.push(r);
  }
  // A point on each edge: 3/8 of each end and 1/8 of each opposite corner; the boundary's midpoint.
  for (const e of edges.values()) {
    const r = new Map<number, number>();
    if (e.opp.length === 2) {
      r.set(e.a, 0.375);
      r.set(e.b, 0.375);
      r.set(e.opp[0]!, 0.125);
      r.set(e.opp[1]!, (r.get(e.opp[1]!) ?? 0) + 0.125);
    } else {
      r.set(e.a, 0.5);
      r.set(e.b, 0.5);
    }
    rows[e.id] = r;
  }
  const indices: number[] = [];
  for (let t = 0; t + 2 < tris.length; t += 3) {
    const a = tris[t]!, b = tris[t + 1]!, c = tris[t + 2]!;
    const ab = edges.get(key(a, b))!.id, bc = edges.get(key(b, c))!.id, ca = edges.get(key(c, a))!.id;
    indices.push(a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca);
  }
  return { rows, indices, count: n + edges.size };
}

/** The stencil of `levels` levels of Loop subdivision of a cloth's triangles (its vertices 0 … n − 1). */
export function surfaceStencil(n: number, tris: ArrayLike<number>, levels = 2): SurfaceStencil {
  // Rows over the coarse points, composed level by level.
  let rows: Rows = Array.from({ length: n }, (_, i) => new Map([[i, 1]]));
  let cur: ArrayLike<number> = tris, count = n;
  for (let l = 0; l < levels; l++) {
    const lv = loopLevel(count, cur);
    rows = lv.rows.map((r) => {
      const out = new Map<number, number>();
      for (const [j, wj] of r) for (const [k, wk] of rows[j]!) out.set(k, (out.get(k) ?? 0) + wj * wk);
      return out;
    });
    cur = lv.indices;
    count = lv.count;
  }
  const start = new Uint32Array(count + 1);
  let nnz = 0;
  for (let i = 0; i < count; i++) {
    start[i] = nnz;
    nnz += rows[i]!.size;
  }
  start[count] = nnz;
  const of = new Uint32Array(nnz), w = new Float32Array(nnz);
  let k = 0;
  for (const r of rows)
    for (const [j, wj] of r) {
      of[k] = j;
      w[k++] = wj;
    }
  return { n, count, start, of, w, indices: Uint32Array.from(cur) };
}

/** The fine points of a stencil from the coarse points (xyz each), into `out` (3 × count). */
export function applyStencil(s: SurfaceStencil, coarse: ArrayLike<number>, out: Float32Array): Float32Array {
  for (let i = 0; i < s.count; i++) {
    let x = 0, y = 0, z = 0;
    for (let k = s.start[i]!; k < s.start[i + 1]!; k++) {
      const j = 3 * s.of[k]!, wk = s.w[k]!;
      x += wk * coarse[j]!;
      y += wk * coarse[j + 1]!;
      z += wk * coarse[j + 2]!;
    }
    out[3 * i] = x;
    out[3 * i + 1] = y;
    out[3 * i + 2] = z;
  }
  return out;
}
