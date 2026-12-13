// PHASE 2 — CONFORMAL FLATTENING: solve on the mesh, STORE on the b-rep.
//
// Phase 1 answers every DEVELOPABLE surface exactly, in closed form, with no mesh and no solve. This
// file is for the ones a theorem says cannot be answered that way — a moulded shell, a filleted boss,
// anything with K ≠ 0 — and it follows the hybrid `docs/records/decisions/2026-09-02-the-unwrap-is-brep-
// defined-and-the-reverse-map-replaces-plane-selection.md` settled on:
//
//   > Tessellation is a numerical SCAFFOLD, not the stored result. … What is STORED is a map on the
//   > BREP's own (u,v) domain, fitted from that solution. … Distortion is evaluated analytically from
//   > the first fundamental form, not sampled at vertices.
//
// and it settled on that for a reason that is not accuracy:
//
//   > a mesh solution makes the FEATURE DEPEND ON A DISPLAY SETTING. Re-tessellate at a different
//   > tolerance and the seam moves, the trace moves, and the manufactured part changes because someone
//   > turned up render quality.
//
// So the pipeline is: build a scaffold over the chart's OWN parameter rectangle → solve LSCM on it →
// fit a tensor-product Bernstein map `(u,v) → (x,y)` to that solution → **throw the scaffold away**.
// What survives into the document is `scaffold` (the density it was solved at, an AUTHORED number),
// the coefficients, and the residual. Re-tessellating for DISPLAY reads none of them.
//
// ── LSCM, and why the pin points are not arbitrary ─────────────────────────────────────────────────
//
// Least-Squares Conformal Maps (Lévy, Petitjean, Ray & Maillot, SIGGRAPH 2002) minimises the
// discrete conformal energy over a triangulation, and its solution is determined only up to a
// SIMILARITY — you must pin two vertices. Pinning them at their ANALYTIC `chartLocal` positions is
// what makes the fitted map comparable with the closed-form one instead of living in some arbitrary
// frame: on a developable patch, where an isometry exists, the solve then reproduces it, which is the
// test that says the solver is right rather than merely convergent.
//
// ── WHAT CONFORMAL BUYS, AND WHAT IT CANNOT ────────────────────────────────────────────────────────
//
// A conformal map preserves ANGLES (dilatation 1) and pays for it in AREA. An equal-area map does the
// reverse. On a doubly-curved surface you may have either and never both — that is Theorema Egregium
// once more, and it is why the result ships WITH a distortion field rather than instead of one.

import type { Vec2, Vec3 } from "../kernel/geom";
import type { FittedChartMap, UnwrapChart } from "./chart";
import { bernstein, chartLocal } from "./chart";
import { surfacePoint, v3 } from "./surface";

/** One vertex of the numerical scaffold. It exists for the duration of a solve and is never stored. */
export interface ScaffoldVertex {
  uv: Vec2;
  position: Vec3;
}

export interface Scaffold {
  vertices: ScaffoldVertex[];
  /** Triangle corner indices, three per face. */
  triangles: number[];
  /** Grid resolution the scaffold was built at, in cells per side. */
  cells: number;
}

/** Tessellate a chart's parameter rectangle into a triangle grid — the SCAFFOLD, not the answer. */
export function buildScaffold(chart: UnwrapChart, cells: number): Scaffold {
  const n = Math.max(2, Math.floor(cells));
  const r = chart.rect;
  const vertices: ScaffoldVertex[] = [];
  for (let i = 0; i <= n; i++) {
    const u = r.uMin + ((r.uMax - r.uMin) * i) / n;
    for (let j = 0; j <= n; j++) {
      const v = r.vMin + ((r.vMax - r.vMin) * j) / n;
      vertices.push({ uv: [u, v], position: surfacePoint(chart.surface, u, v) });
    }
  }
  const triangles: number[] = [];
  const at = (i: number, j: number) => i * (n + 1) + j;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      triangles.push(at(i, j), at(i + 1, j), at(i + 1, j + 1));
      triangles.push(at(i, j), at(i + 1, j + 1), at(i, j + 1));
    }
  return { vertices, triangles, cells: n };
}

/** Solve `A x = b` for a small dense symmetric system by Gaussian elimination with partial pivoting. */
function solveDense(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++)
      if (Math.abs(M[row]![col]!) > Math.abs(M[pivot]![col]!)) pivot = row;
    if (Math.abs(M[pivot]![col]!) < 1e-14)
      throw new Error(
        `the conformal system is singular at column ${col}: the scaffold has a degenerate triangle ` +
          `or the two pinned vertices coincide, so the solution is not determined even up to a ` +
          `similarity`,
      );
    [M[col], M[pivot]] = [M[pivot]!, M[col]!];
    const p = M[col]![col]!;
    for (let row = col + 1; row < n; row++) {
      const f = M[row]![col]! / p;
      if (f === 0) continue;
      for (let k = col; k <= n; k++) M[row]![k]! -= f * M[col]![k]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let row = n - 1; row >= 0; row--) {
    let s = M[row]![n]!;
    for (let k = row + 1; k < n; k++) s -= M[row]![k]! * x[k]!;
    x[row] = s / M[row]![row]!;
  }
  return x;
}

/**
 * Least-Squares Conformal Map over the scaffold, with two vertices pinned.
 *
 * Returns one `[x,y]` per scaffold vertex, in the same units and frame as the pins.
 */
export function solveLscm(
  scaffold: Scaffold,
  pins: { index: number; at: Vec2 }[],
): Vec2[] {
  if (pins.length !== 2)
    throw new Error(
      `LSCM is determined only up to a SIMILARITY, so it needs exactly two pinned vertices; ` +
        `${pins.length} were given`,
    );
  const nVerts = scaffold.vertices.length;
  const pinned = new Map(pins.map((p) => [p.index, p.at]));
  const free: number[] = [];
  const slot = new Map<number, number>();
  for (let i = 0; i < nVerts; i++)
    if (!pinned.has(i)) {
      slot.set(i, free.length);
      free.push(i);
    }
  const nFree = free.length;
  const nTri = scaffold.triangles.length / 3;

  // Two real rows per triangle (the real and imaginary halves of Σ W_j U_j = 0).
  const rows = 2 * nTri;
  const cols = 2 * nFree;
  const A: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  const rhs = new Array<number>(rows).fill(0);

  for (let t = 0; t < nTri; t++) {
    const idx = [
      scaffold.triangles[t * 3]!,
      scaffold.triangles[t * 3 + 1]!,
      scaffold.triangles[t * 3 + 2]!,
    ];
    const p1 = scaffold.vertices[idx[0]!]!.position;
    const p2 = scaffold.vertices[idx[1]!]!.position;
    const p3 = scaffold.vertices[idx[2]!]!.position;
    // The triangle's OWN isometric 2D coordinates — a triangle is always flat, which is what makes
    // this discretisation exact per face and approximate only in how the faces are stitched.
    const e1 = v3.sub(p2, p1);
    const e2 = v3.sub(p3, p1);
    const len1 = v3.len(e1);
    if (!(len1 > 0)) throw new Error(`scaffold triangle ${t} is degenerate`);
    const ex = v3.scale(e1, 1 / len1);
    const x3 = v3.dot(e2, ex);
    const y3 = v3.len(v3.sub(e2, v3.scale(ex, x3)));
    const local: Vec2[] = [
      [0, 0],
      [len1, 0],
      [x3, y3],
    ];
    const dT = local[1]![0] * local[2]![1] - local[1]![1] * local[2]![0];
    if (!(Math.abs(dT) > 1e-18)) throw new Error(`scaffold triangle ${t} has zero area`);
    const s = Math.sqrt(Math.abs(dT));
    const W: Vec2[] = [
      [(local[2]![0] - local[1]![0]) / s, (local[2]![1] - local[1]![1]) / s],
      [(local[0]![0] - local[2]![0]) / s, (local[0]![1] - local[2]![1]) / s],
      [(local[1]![0] - local[0]![0]) / s, (local[1]![1] - local[0]![1]) / s],
    ];
    for (let c = 0; c < 3; c++) {
      const vertex = idx[c]!;
      const [wr, wi] = W[c]!;
      const fixed = pinned.get(vertex);
      if (fixed) {
        // Re: wr·x − wi·y ; Im: wi·x + wr·y — moved to the right-hand side.
        rhs[t * 2]! -= wr! * fixed[0] - wi! * fixed[1];
        rhs[t * 2 + 1]! -= wi! * fixed[0] + wr! * fixed[1];
        continue;
      }
      const k = slot.get(vertex)!;
      A[t * 2]![k * 2]! += wr!;
      A[t * 2]![k * 2 + 1]! += -wi!;
      A[t * 2 + 1]![k * 2]! += wi!;
      A[t * 2 + 1]![k * 2 + 1]! += wr!;
    }
  }

  // Normal equations. The system is tall and thin (2·triangles rows, 2·free columns) and small enough
  // that a dense solve is cheaper than any sparse machinery would be to maintain.
  const N: number[][] = Array.from({ length: cols }, () => new Array<number>(cols).fill(0));
  const g = new Array<number>(cols).fill(0);
  for (let r = 0; r < rows; r++) {
    const row = A[r]!;
    for (let i = 0; i < cols; i++) {
      const ai = row[i]!;
      if (ai === 0) continue;
      for (let j = i; j < cols; j++) N[i]![j]! += ai * row[j]!;
      g[i]! += ai * rhs[r]!;
    }
  }
  for (let i = 0; i < cols; i++) for (let j = 0; j < i; j++) N[i]![j] = N[j]![i]!;

  const x = solveDense(N, g);
  const out: Vec2[] = new Array(nVerts);
  for (let i = 0; i < nVerts; i++) {
    const fixed = pinned.get(i);
    if (fixed) {
      out[i] = fixed;
      continue;
    }
    const k = slot.get(i)!;
    out[i] = [x[k * 2]!, x[k * 2 + 1]!];
  }
  return out;
}

/** Fit one scalar field over normalized `(s,t) ∈ [0,1]²` with a tensor-product Bernstein polynomial. */
function fitScalar(
  st: Vec2[],
  values: number[],
  degU: number,
  degV: number,
): { coeffs: number[][]; residual: number } {
  const m = (degU + 1) * (degV + 1);
  const N: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const g = new Array<number>(m).fill(0);
  const basis: number[][] = st.map(([s, t]) => {
    const bu = bernstein(degU, s);
    const bv = bernstein(degV, t);
    const row = new Array<number>(m).fill(0);
    for (let i = 0; i <= degU; i++)
      for (let j = 0; j <= degV; j++) row[i * (degV + 1) + j] = bu[i]! * bv[j]!;
    return row;
  });
  for (let k = 0; k < st.length; k++) {
    const row = basis[k]!;
    for (let i = 0; i < m; i++) {
      const ai = row[i]!;
      if (ai === 0) continue;
      for (let j = i; j < m; j++) N[i]![j]! += ai * row[j]!;
      g[i]! += ai * values[k]!;
    }
  }
  for (let i = 0; i < m; i++) for (let j = 0; j < i; j++) N[i]![j] = N[j]![i]!;
  // A gentle ridge: the tensor-product basis is nearly dependent at high degree on a coarse scaffold,
  // and a singular normal-equation solve would report as "degenerate triangle" and send a reader to
  // the wrong place. 1e-12 relative is far below the residual the fit is judged on.
  for (let i = 0; i < m; i++) N[i]![i]! += 1e-12 * (N[i]![i]! || 1);
  const c = solveDense(N, g);
  let residual = 0;
  for (let k = 0; k < st.length; k++) {
    let f = 0;
    const row = basis[k]!;
    for (let i = 0; i < m; i++) f += row[i]! * c[i]!;
    residual = Math.max(residual, Math.abs(f - values[k]!));
  }
  const coeffs: number[][] = [];
  for (let i = 0; i <= degU; i++)
    coeffs.push(c.slice(i * (degV + 1), (i + 1) * (degV + 1)) as number[]);
  return { coeffs, residual };
}

export interface FitOptions {
  /**
   * The scaffold density, in cells per side. AUTHORED and stored on the map: changing it is an edit
   * to the document, never a render setting, which is the whole point of fitting rather than storing
   * the mesh.
   */
  scaffold?: number;
  degreeU?: number;
  degreeV?: number;
}

/**
 * Flatten a chart CONFORMALLY and return the map to store on it.
 *
 * The scaffold is built, solved and discarded inside this call. Nothing that comes out of it is
 * indexed by a vertex.
 */
export function fitConformalMap(chart: UnwrapChart, options: FitOptions = {}): FittedChartMap {
  const cells = Math.max(2, Math.floor(options.scaffold ?? 12));
  const degreeU = options.degreeU ?? 4;
  const degreeV = options.degreeV ?? 4;
  const scaffold = buildScaffold(chart, cells);
  const r = chart.rect;

  // The pins are the rectangle's two opposite corners, held at the positions the ANALYTIC map gives
  // them. That fixes the similarity LSCM cannot determine, and it puts the fitted map in the same
  // frame and scale as the closed-form one — so on a developable patch the solve is checkable against
  // the isometry it should reproduce.
  const last = scaffold.cells;
  const cornerA = 0;
  const cornerB = last * (last + 1) + last;
  const pins = [
    { index: cornerA, at: chartLocal({ ...chart, map: undefined }, r.uMin, r.vMin) },
    { index: cornerB, at: chartLocal({ ...chart, map: undefined }, r.uMax, r.vMax) },
  ];
  const flat = solveLscm(scaffold, pins);

  const st: Vec2[] = scaffold.vertices.map((v) => [
    (v.uv[0] - r.uMin) / (r.uMax - r.uMin),
    (v.uv[1] - r.vMin) / (r.vMax - r.vMin),
  ]);
  const fx = fitScalar(st, flat.map((p) => p[0]), degreeU, degreeV);
  const fy = fitScalar(st, flat.map((p) => p[1]), degreeU, degreeV);
  return {
    kind: "fitted",
    degreeU,
    degreeV,
    x: fx.coeffs,
    y: fy.coeffs,
    scaffold: cells,
    residual: Math.hypot(fx.residual, fy.residual),
  };
}
