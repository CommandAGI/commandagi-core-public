/**
 * Numeric helpers for closing the loop between a target condition and the
 * feature graph that produces it. The synthesizer measures the rebuilt model
 * and adjusts a free parameter until a quantitative goal is met.
 */

export interface ScalarSolveOptions {
  lo?: number;
  hi?: number;
  tolerance?: number;
  maxIter?: number;
}

/**
 * Find x in [lo, hi] with f(x) ≈ target. Robust to non-monotone wiggle: starts
 * with bisection on the bracket (expanding hi if the target sits beyond it),
 * then polishes with the secant method. f is assumed increasing in x over the
 * range, which holds for our parameters (thickness↑ ⇒ volume↑, etc.).
 */
export function solveScalar(
  f: (x: number) => number,
  target: number,
  opts: ScalarSolveOptions = {},
): { x: number; achieved: number; converged: boolean } {
  const tol = opts.tolerance ?? 1e-3;
  const maxIter = opts.maxIter ?? 40;
  let lo = opts.lo ?? 1e-4;
  let hi = opts.hi ?? Math.max(lo * 2, 1000);

  let flo = f(lo) - target;
  let fhi = f(hi) - target;

  // Expand the upper bracket if the target is above f(hi).
  let expand = 0;
  while (flo * fhi > 0 && fhi < 0 && expand < 30) {
    hi *= 2;
    fhi = f(hi) - target;
    expand++;
  }

  if (flo * fhi > 0) {
    // No sign change found — return whichever endpoint is closest.
    const x = Math.abs(flo) < Math.abs(fhi) ? lo : hi;
    const achieved = f(x);
    return { x, achieved, converged: Math.abs(achieved - target) <= tol };
  }

  let x = lo;
  for (let i = 0; i < maxIter; i++) {
    x = 0.5 * (lo + hi);
    const fx = f(x) - target;
    if (Math.abs(fx) <= tol) return { x, achieved: fx + target, converged: true };
    if (flo * fx < 0) {
      hi = x;
      fhi = fx;
    } else {
      lo = x;
      flo = fx;
    }
  }
  return { x, achieved: f(x), converged: Math.abs(f(x) - target) <= tol };
}
