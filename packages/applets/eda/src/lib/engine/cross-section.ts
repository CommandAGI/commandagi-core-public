/**
 * A BOARD'S CROSS-SECTION, SOLVED — the 2-D quasi-static electric field round the conductors a cut crosses.
 *
 * `parasitics.ts` gives a track's capacitance from closed forms (Hammerstad–Jensen, the narrow stripline, the
 * conformal map for a coupled pair). Each holds inside its own window and for the one shape it was fitted to. A real
 * cut through a board is rarely that shape: a switch node on F.Cu crosses over a bundle of sense lines on In1.Cu,
 * with other copper to the sides. This solves the cut as it is.
 *
 * ── WHAT IT SOLVES ──────────────────────────────────────────────────────────────────────────────────
 *
 *   div(eps0 epsR grad phi) = 0
 *
 * on a tensor grid (nodes at the listed x and y lines), with each conductor's nodes held at its potential and the
 * box's edge held at 0 V (a grounded enclosure far from the copper; make the box large). Permittivity is per cell,
 * from the horizontal slabs of the stack. Edge weights are the usual finite-volume ones: a node-to-node edge carries
 * the permittivity of the cells on either side of it, each weighted by its share of the dual face. The system is
 * symmetric positive definite, solved by Jacobi-preconditioned conjugate gradients in a fixed order, so the same
 * input gives bit-identical output.
 *
 * Capacitance comes from the energy, never from a charge read off a contour: with conductor a at 1 V and every
 * other conductor at 0 V, the energy per metre is W = 1/2 C_aa. The mutual term is the bilinear form of two such
 * solutions, C_ab = sum over edges w (dphi_a)(dphi_b), which is the Maxwell matrix's off-diagonal (negative).
 *
 * ── WHAT IT IS NOT ──────────────────────────────────────────────────────────────────────────────────
 *
 * Quasi-static and 2-D: the cut is taken as uniform along the run, so it holds over the length the copper keeps
 * that shape and for runs shorter than about a tenth of a wavelength. No losses, no radiation, no ends. A grounded
 * box stands for the open space round the board; a box a few times the copper's extent changes C by well under a
 * per cent (the tests hold the microstrip to Hammerstad–Jensen in such a box).
 *
 * PURE: numbers in, numbers out. No DOM, no IO, no clock.
 */

import { EPS0 } from "./parasitics";

/** A conductor of the cut: an axis-aligned rectangle (mm), held at `volts`. A zero-height one is a thin strip. */
export interface SectionConductor {
  id: string;
  /** [x0, y0, x1, y1] in mm, y up. */
  rect: readonly [number, number, number, number];
  volts: number;
}

/** A horizontal slab of dielectric, y0 ≤ y ≤ y1 (mm). Outside every slab the medium is air (epsR 1). */
export interface SectionSlab {
  y0: number;
  y1: number;
  epsR: number;
  name?: string;
}

export interface SectionGeometry {
  /** The grounded box, mm: [x0, y0, x1, y1]. */
  box: readonly [number, number, number, number];
  slabs: readonly SectionSlab[];
  conductors: readonly SectionConductor[];
  /** Finest grid step at a breakpoint (a conductor edge, a slab face), mm. */
  fineMm: number;
  /** Coarsest step far from every breakpoint, mm. */
  coarseMm: number;
  /** How fast the step grows away from a breakpoint (default 1.25). */
  growth?: number;
}

export interface SectionField {
  xs: Float64Array;
  ys: Float64Array;
  /** Node potentials, row-major: phi[j * xs.length + i]. */
  phi: Float64Array;
  /** CG iterations the solve took, and its relative residual. */
  iterations: number;
  residual: number;
}

/** Graded grid lines through every breakpoint: fine at each, growing by `growth` up to `coarse` between them. */
export function gradedLines(lo: number, hi: number, breaks: readonly number[], fine: number, coarse: number, growth = 1.25): Float64Array {
  const pts = [...new Set([lo, hi, ...breaks.filter((b) => b > lo && b < hi)].map((v) => Math.round(v * 1e9) / 1e9))].sort((a, b) => a - b);
  const out: number[] = [pts[0]!];
  for (let k = 0; k + 1 < pts.length; k++) {
    const a = pts[k]!, b = pts[k + 1]!, len = b - a;
    // Steps from each end: fine, fine*g, … capped at coarse, meeting in the middle.
    const half: number[] = [];
    let s = fine, run = 0;
    while (run + s < len / 2) {
      half.push(s);
      run += s;
      s = Math.min(coarse, s * growth);
    }
    const rest = len - 2 * run;
    // The middle gap: as few equal pieces as keep each no longer than the next step would be.
    const mid = Math.max(1, Math.ceil(rest / s - 1e-9));
    let x = a;
    for (const st of half) out.push((x += st));
    for (let m = 1; m <= mid; m++) out.push(x + (rest * m) / mid);
    x += rest;
    for (const st of [...half].reverse()) out.push((x += st));
    out[out.length - 1] = b;
  }
  return Float64Array.from(out);
}

const epsAt = (slabs: readonly SectionSlab[], y: number) => {
  for (const s of slabs) if (y >= s.y0 && y <= s.y1) return s.epsR;
  return 1;
};

interface Assembled {
  xs: Float64Array;
  ys: Float64Array;
  /** Edge weights (F/m): east of node k (to k+1) and north of node k (to k+nx). */
  we: Float64Array;
  wn: Float64Array;
  /** -1 for a free node, else the index of the conductor holding it; -2 for the grounded box. */
  owner: Int32Array;
}

function assemble(g: SectionGeometry): Assembled {
  const growth = g.growth ?? 1.25;
  const [bx0, by0, bx1, by1] = g.box;
  const xb: number[] = [], yb: number[] = [];
  for (const c of g.conductors) {
    xb.push(c.rect[0], c.rect[2]);
    yb.push(c.rect[1], c.rect[3]);
  }
  for (const s of g.slabs) yb.push(s.y0, s.y1);
  const xs = gradedLines(bx0, bx1, xb, g.fineMm, g.coarseMm, growth);
  const ys = gradedLines(by0, by1, yb, g.fineMm, g.coarseMm, growth);
  const nx = xs.length, ny = ys.length, n = nx * ny;
  // Cell (i, j) spans xs[i]..xs[i+1], ys[j]..ys[j+1]; its permittivity from its centre's height.
  const cellEps = new Float64Array((nx - 1) * (ny - 1));
  for (let j = 0; j < ny - 1; j++) {
    const e = epsAt(g.slabs, (ys[j]! + ys[j + 1]!) / 2);
    for (let i = 0; i < nx - 1; i++) cellEps[j * (nx - 1) + i] = e;
  }
  const ce = (i: number, j: number) => (i < 0 || j < 0 || i >= nx - 1 || j >= ny - 1 ? 0 : cellEps[j * (nx - 1) + i]!);
  const we = new Float64Array(n), wn = new Float64Array(n);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (i < nx - 1) {
        // East edge, length dx; its dual face spans half of the cell below and half of the cell above.
        const dx = xs[i + 1]! - xs[i]!, below = j > 0 ? ys[j]! - ys[j - 1]! : 0, above = j < ny - 1 ? ys[j + 1]! - ys[j]! : 0;
        we[k] = (EPS0 * (ce(i, j - 1) * below + ce(i, j) * above)) / 2 / dx;
      }
      if (j < ny - 1) {
        const dy = ys[j + 1]! - ys[j]!, left = i > 0 ? xs[i]! - xs[i - 1]! : 0, right = i < nx - 1 ? xs[i + 1]! - xs[i]! : 0;
        wn[k] = (EPS0 * (ce(i - 1, j) * left + ce(i, j) * right)) / 2 / dy;
      }
    }
  const owner = new Int32Array(n).fill(-1);
  const tol = 1e-9;
  g.conductors.forEach((c, ci) => {
    const [x0, y0, x1, y1] = c.rect;
    for (let j = 0; j < ny; j++) {
      if (ys[j]! < Math.min(y0, y1) - tol || ys[j]! > Math.max(y0, y1) + tol) continue;
      for (let i = 0; i < nx; i++) {
        if (xs[i]! < Math.min(x0, x1) - tol || xs[i]! > Math.max(x0, x1) + tol) continue;
        owner[j * nx + i] = ci;
      }
    }
  });
  for (let i = 0; i < nx; i++) {
    owner[i] = -2;
    owner[(ny - 1) * nx + i] = -2;
  }
  for (let j = 0; j < ny; j++) {
    owner[j * nx] = -2;
    owner[j * nx + nx - 1] = -2;
  }
  return { xs, ys, we, wn, owner };
}

function solve(a: Assembled, volts: readonly number[], maxIterations: number, tolerance: number): SectionField {
  const { xs, ys, we, wn, owner } = a;
  const nx = xs.length, n = owner.length;
  const phi = new Float64Array(n);
  for (let k = 0; k < n; k++) phi[k] = owner[k]! >= 0 ? volts[owner[k]!]! : 0;
  const free = (k: number) => owner[k] === -1;
  const diag = new Float64Array(n), rhs = new Float64Array(n);
  const nbr = (k: number, s: number): [number, number] => {
    // west, east, south, north
    if (s === 0) return [k - 1, we[k - 1]!];
    if (s === 1) return [k + 1, we[k]!];
    if (s === 2) return [k - nx, wn[k - nx]!];
    return [k + nx, wn[k]!];
  };
  for (let k = 0; k < n; k++) {
    if (!free(k)) continue;
    let d = 0, b = 0;
    for (let s = 0; s < 4; s++) {
      const [o, w] = nbr(k, s);
      d += w;
      if (!free(o)) b += w * phi[o]!;
    }
    diag[k] = d;
    rhs[k] = b;
  }
  const apply = (x: Float64Array, out: Float64Array) => {
    for (let k = 0; k < n; k++) {
      if (!free(k)) {
        out[k] = 0;
        continue;
      }
      let v = diag[k]! * x[k]!;
      for (let s = 0; s < 4; s++) {
        const [o, w] = nbr(k, s);
        if (free(o)) v -= w * x[o]!;
      }
      out[k] = v;
    }
  };
  // Start from zero on free nodes: the answer is then a function of the geometry alone.
  const x = new Float64Array(n), r = new Float64Array(n), z = new Float64Array(n), p = new Float64Array(n), q = new Float64Array(n);
  let rz = 0, bn = 0;
  for (let k = 0; k < n; k++) {
    if (!free(k)) continue;
    r[k] = rhs[k]!;
    z[k] = r[k]! / diag[k]!;
    p[k] = z[k]!;
    rz += r[k]! * z[k]!;
    bn += rhs[k]! * rhs[k]!;
  }
  const stop = tolerance * Math.sqrt(bn || 1);
  let it = 0, rn = Math.sqrt(bn);
  for (; it < maxIterations && rn > stop; it++) {
    apply(p, q);
    let pq = 0;
    for (let k = 0; k < n; k++) pq += p[k]! * q[k]!;
    if (!(pq > 0)) break;
    const alpha = rz / pq;
    let rz2 = 0, r2 = 0;
    for (let k = 0; k < n; k++) {
      if (!free(k)) continue;
      x[k] = x[k]! + alpha * p[k]!;
      r[k] = r[k]! - alpha * q[k]!;
      z[k] = r[k]! / diag[k]!;
      rz2 += r[k]! * z[k]!;
      r2 += r[k]! * r[k]!;
    }
    rn = Math.sqrt(r2);
    const beta = rz2 / rz;
    rz = rz2;
    for (let k = 0; k < n; k++) if (free(k)) p[k] = z[k]! + beta * p[k]!;
  }
  for (let k = 0; k < n; k++) if (free(k)) phi[k] = x[k]!;
  return { xs, ys, phi, iterations: it, residual: rn / Math.sqrt(bn || 1) };
}

/** Σ over edges of w · dφa · dφb (F/m): the energy's bilinear form. With a = b it is C_aa (twice the energy). */
function bilinear(a: Assembled, pa: Float64Array, pb: Float64Array): number {
  const nx = a.xs.length, ny = a.ys.length;
  let s = 0;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (i < nx - 1) s += a.we[k]! * (pa[k + 1]! - pa[k]!) * (pb[k + 1]! - pb[k]!);
      if (j < ny - 1) s += a.wn[k]! * (pa[k + nx]! - pa[k]!) * (pb[k + nx]! - pb[k]!);
    }
  return s;
}

export interface CrossSectionResult {
  /** The field with each conductor at its own `volts` (the picture: the aggressor driven, the rest at 0 V). */
  field: SectionField;
  /**
   * The Maxwell capacitance matrix per metre (F/m), in conductor order: C[a][a] > 0 is a conductor's capacitance to
   * everything else held at 0 V; C[a][b] < 0 is minus the mutual capacitance between a and b.
   */
  capacitancePerM: number[][];
  ids: string[];
  nodes: number;
}

export interface CrossSectionOptions {
  /** Which conductors get a row of the matrix (default: all). Each costs one solve. */
  matrixFor?: readonly string[];
  maxIterations?: number;
  tolerance?: number;
}

/**
 * Solve a cut. One solve with the conductors at their own potentials (the field to draw), and one per conductor named
 * in `matrixFor` at 1 V with every other at 0 V (the matrix rows between them).
 */
export function solveCrossSection(g: SectionGeometry, opts: CrossSectionOptions = {}): CrossSectionResult {
  if (!(g.fineMm > 0) || !(g.coarseMm >= g.fineMm)) throw new Error("cross-section: 0 < fineMm ≤ coarseMm");
  const [bx0, by0, bx1, by1] = g.box;
  for (const c of g.conductors) {
    const [x0, y0, x1, y1] = c.rect;
    if (Math.min(x0, x1) <= bx0 || Math.max(x0, x1) >= bx1 || Math.min(y0, y1) <= by0 || Math.max(y0, y1) >= by1)
      throw new Error(`cross-section: conductor ${c.id} touches or leaves the box`);
  }
  const a = assemble(g);
  const maxIt = opts.maxIterations ?? 20000, tol = opts.tolerance ?? 1e-10;
  const field = solve(a, g.conductors.map((c) => c.volts), maxIt, tol);
  const ids = g.conductors.map((c) => c.id);
  const want = (opts.matrixFor ?? ids).map((id) => {
    const k = ids.indexOf(id);
    if (k < 0) throw new Error(`cross-section: no conductor ${id}`);
    return k;
  });
  const unit = want.map((k) => solve(a, ids.map((_, m) => (m === k ? 1 : 0)), maxIt, tol).phi);
  const capacitancePerM = want.map((_, r) => want.map((__, c) => bilinear(a, unit[r]!, unit[c]!)));
  return { field, capacitancePerM, ids: want.map((k) => ids[k]!), nodes: a.owner.length };
}

/** E = -grad φ (V/m) at the centre of cell (i, j) of a solved field. */
export function cellField(f: SectionField, i: number, j: number): [number, number] {
  const nx = f.xs.length;
  const dx = (f.xs[i + 1]! - f.xs[i]!) * 1e-3, dy = (f.ys[j + 1]! - f.ys[j]!) * 1e-3;
  const p00 = f.phi[j * nx + i]!, p10 = f.phi[j * nx + i + 1]!, p01 = f.phi[(j + 1) * nx + i]!, p11 = f.phi[(j + 1) * nx + i + 1]!;
  return [-((p10 + p11) - (p00 + p01)) / (2 * dx), -((p01 + p11) - (p00 + p10)) / (2 * dy)];
}

/** Bilinear potential at (x, y) mm inside the grid; NaN outside. */
export function potentialAt(f: SectionField, x: number, y: number): number {
  const { xs, ys, phi } = f;
  const nx = xs.length;
  if (x < xs[0]! || x > xs[nx - 1]! || y < ys[0]! || y > ys[ys.length - 1]!) return NaN;
  let i = 0, j = 0;
  { let lo = 0, hi = nx - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m]! <= x) lo = m; else hi = m; } i = lo; }
  { let lo = 0, hi = ys.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ys[m]! <= y) lo = m; else hi = m; } j = lo; }
  const tx = (x - xs[i]!) / (xs[i + 1]! - xs[i]!), ty = (y - ys[j]!) / (ys[j + 1]! - ys[j]!);
  const p = (a: number, b: number) => phi[(j + b) * nx + i + a]!;
  return (1 - tx) * (1 - ty) * p(0, 0) + tx * (1 - ty) * p(1, 0) + (1 - tx) * ty * p(0, 1) + tx * ty * p(1, 1);
}

/** The cross-section solver's method, as `model/methods.ts` lists it. */
export const CROSS_SECTION_METHOD = "2-D quasi-static Laplace, finite volumes on a graded tensor grid, Jacobi-PCG";
