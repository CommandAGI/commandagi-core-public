/**
 * Parametric op-graph optimizer — the pure core (no kernel, no DOM). A user declares a set of tunable
 * PARAMETERS (numeric fields on features) and a set of OBJECTIVES (measurable outputs of the rebuilt
 * model — volume, mass, bbox extents, surface area, or a formula) each with a desired value + a
 * comparator (=, ≤, ≥) + a weight. The optimizer tunes the parameters to satisfy the objectives by
 * minimizing Σ (weight · normalized residual)².
 *
 * This module owns the persisted SPEC types (so they round-trip on the document and agents can read
 * them) and a derivative-free bounded minimizer (Hooke–Jeeves pattern search — deterministic, robust,
 * frugal with evaluations, which matters because each evaluation is a full kernel rebuild). The actual
 * measurement (rebuild → measure) is INJECTED as a cost closure by the editor/agent layer, keeping this
 * file pure and testable.
 */

export type OptComparator = "eq" | "lte" | "gte";

export type OptObjectiveKind =
  | "volume"
  | "mass"
  | "bboxX"
  | "bboxY"
  | "bboxZ"
  | "surfaceArea"
  | "expr";

export interface OptObjective {
  id: string;
  label?: string;
  kind: OptObjectiveKind;
  /** For kind "expr": a formula over measurement vars (volume, mass, bboxX/Y/Z, surfaceArea) + params. */
  expr?: string;
  /** For kind "mass": density in g/cm³ used to weigh the volume. */
  density?: number;
  comparator: OptComparator;
  target: number;
  weight: number;
  /** Absolute satisfaction tolerance (defaults to 0.5% of |target|). */
  tolerance?: number;
}

/** A tunable numeric field on a feature, addressed by feature id + a dot path ("distance","size.2"). */
export interface OptParam {
  featureId: string;
  field: string;
  label?: string;
  min?: number;
  max?: number;
}

export interface OptSpec {
  params: OptParam[];
  objectives: OptObjective[];
  /** Re-run automatically when a non-optimized input (any other feature field) changes. */
  auto?: boolean;
}

export interface OptResidual {
  id: string;
  label: string;
  achieved: number;
  target: number;
  comparator: OptComparator;
  satisfied: boolean;
}

export interface OptResult {
  values: number[];
  residuals: OptResidual[];
  iterations: number;
  evaluations: number;
  converged: boolean;
  cost: number;
}

export function emptyOptSpec(): OptSpec {
  return { params: [], objectives: [], auto: false };
}

/** Signed-to-penalty residual: eq penalizes any deviation; lte only above; gte only below. */
export function residual(comparator: OptComparator, achieved: number, target: number): number {
  switch (comparator) {
    case "eq":
      return achieved - target;
    case "lte":
      return Math.max(0, achieved - target);
    case "gte":
      return Math.max(0, target - achieved);
  }
}

export function isSatisfied(obj: OptObjective, achieved: number): boolean {
  const tol = obj.tolerance ?? Math.max(Math.abs(obj.target) * 0.005, 1e-6);
  const r = residual(obj.comparator, achieved, obj.target);
  return Math.abs(r) <= tol;
}

/** Weighted sum of squared, target-normalized residuals — the scalar the optimizer minimizes. */
export function costOf(objectives: OptObjective[], achieved: number[]): number {
  let c = 0;
  for (let i = 0; i < objectives.length; i++) {
    const obj = objectives[i]!;
    const scale = Math.max(Math.abs(obj.target), 1e-6);
    const r = residual(obj.comparator, achieved[i]!, obj.target) / scale;
    c += obj.weight * r * r;
  }
  return c;
}

export interface MinimizeOptions {
  maxEvaluations?: number;
  /** Relative step floor for convergence (fraction of the parameter range). */
  tol?: number;
  /**
   * The search ends as soon as this says the point is good enough: a step floor alone stops while the caller's own
   * objective tolerance is still unmet, because its size is unrelated to the step (a 1000 mm³ target lives within
   * 5 mm³, which one halving of a 49 mm range does not reach). Called on the best point of each round, whose cost is
   * already measured, so it adds no evaluation.
   */
  stopWhen?: (x: number[]) => boolean;
}

/**
 * Hooke–Jeeves pattern search over a bounded box. `cost` is any scalar objective (here: the weighted
 * residual sum from a rebuild+measure). Deterministic; returns the best point found.
 */
export function minimizePatternSearch(
  x0: number[],
  lo: number[],
  hi: number[],
  cost: (x: number[]) => number,
  opts: MinimizeOptions = {},
): { x: number[]; cost: number; evaluations: number; converged: boolean } {
  const steps = minimizePatternSearchSteps(x0, lo, hi, cost, opts);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/** Yields after each completed cost callback, so native scopes never span a suspension. */
export function* minimizePatternSearchSteps(
  x0: number[],
  lo: number[],
  hi: number[],
  cost: (x: number[]) => number,
  opts: MinimizeOptions = {},
): Generator<void, { x: number[]; cost: number; evaluations: number; converged: boolean }, void> {
  const n = x0.length;
  const maxEval = Math.max(1, Math.floor(opts.maxEvaluations ?? 200));
  const tol = opts.tol ?? 1e-3;
  const clamp = (x: number[]) => x.map((v, i) => Math.min(hi[i]!, Math.max(lo[i]!, v)));

  let evals = 0;
  // Set by the point the caller accepts: the search stops at it instead of shrinking steps past the target.
  let accepted: number[] | null = null;
  const evalAt = function* (x: number[]): Generator<void, number, void> {
    // An evaluation can rebuild a complete CAD model. The budget is a callback-work ceiling,
    // including a partially completed coordinate sweep, not merely a loop-entry check.
    if (evals >= maxEval) return Infinity;
    evals++;
    const at = clamp(x);
    const value = cost(at);
    if (!accepted && opts.stopWhen?.(at)) accepted = at;
    yield;
    return value;
  };

  let base = clamp(x0.slice());
  let baseCost = yield* evalAt(base);
  if (accepted) return { x: accepted, cost: baseCost, evaluations: evals, converged: true };
  // Per-dimension step = 25% of the range (or 25% of |x| when unbounded-ish).
  const step = x0.map((v, i) => {
    const range =
      isFinite(hi[i]!) && isFinite(lo[i]!) ? hi[i]! - lo[i]! : Math.max(Math.abs(v), 1) * 2;
    return Math.max(range * 0.25, 1e-6);
  });

  const explore = function* (
    start: number[],
    stepv: number[],
  ): Generator<void, { point: number[]; cost: number }, void> {
    let point = start.slice();
    let c = yield* evalAt(point);
    if (accepted) return { point: accepted, cost: c };
    for (let i = 0; i < n && evals < maxEval; i++) {
      for (const dir of [1, -1]) {
        if (evals >= maxEval) break;
        const trial = point.slice();
        trial[i] = point[i]! + dir * stepv[i]!;
        const tc = yield* evalAt(trial);
        if (accepted) return { point: accepted, cost: tc };
        if (tc < c) {
          point = clamp(trial);
          c = tc;
          break; // accept the first improving direction on this axis
        }
      }
    }
    return { point, cost: c };
  };

  while (evals < maxEval) {
    const explored = yield* explore(base, step);
    if (accepted) return { x: accepted, cost: explored.cost, evaluations: evals, converged: true };
    if (explored.cost < baseCost - 1e-12) {
      // Pattern move: extrapolate through the improvement, then re-explore around it.
      const pattern = explored.point.map((v, i) => clamp0(v + (v - base[i]!), lo[i]!, hi[i]!));
      const patternExplored = yield* explore(pattern, step);
      if (accepted) return { x: accepted, cost: patternExplored.cost, evaluations: evals, converged: true };
      if (patternExplored.cost < explored.cost) {
        base = patternExplored.point;
        baseCost = patternExplored.cost;
      } else {
        base = explored.point;
        baseCost = explored.cost;
      }
    } else {
      // No improvement — shrink the steps; stop when they fall below the tolerance.
      let maxRel = 0;
      for (let i = 0; i < n; i++) {
        step[i]! *= 0.5;
        const range =
          isFinite(hi[i]!) && isFinite(lo[i]!) ? hi[i]! - lo[i]! : Math.max(Math.abs(base[i]!), 1);
        maxRel = Math.max(maxRel, step[i]! / Math.max(range, 1e-9));
      }
      if (maxRel < tol) return { x: base, cost: baseCost, evaluations: evals, converged: true };
    }
  }
  return { x: base, cost: baseCost, evaluations: evals, converged: false };
}

function clamp0(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Evaluate a small arithmetic formula over named variables. Supports + - * / ^ , parentheses, unary
 * minus, and the measurement/param variables passed in `vars`. Pure, no eval() — a tiny shunting-yard
 * parser so an "expr" objective (e.g. "volume / bboxZ") is safe to run client + server.
 */
export function evalExpr(src: string, vars: Record<string, number>): number {
  const tokens = tokenize(src);
  const rpn = toRpn(tokens);
  return evalRpn(rpn, vars);
}

type Tok =
  | { t: "num"; v: number }
  | { t: "var"; v: string }
  | { t: "op"; v: string }
  | { t: "paren"; v: "(" | ")" };

function tokenize(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if ("+-*/^".includes(ch)) {
      out.push({ t: "op", v: ch });
      i++;
    } else if (ch === "(" || ch === ")") {
      out.push({ t: "paren", v: ch });
      i++;
    } else if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < s.length && /[0-9.eE]/.test(s[j]!)) j++;
      out.push({ t: "num", v: parseFloat(s.slice(i, j)) });
      i = j;
    } else if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < s.length && /[A-Za-z0-9_]/.test(s[j]!)) j++;
      out.push({ t: "var", v: s.slice(i, j) });
      i = j;
    } else {
      throw new Error(`bad char '${ch}' in expression`);
    }
  }
  return out;
}

function toRpn(tokens: Tok[]): Tok[] {
  const out: Tok[] = [];
  const ops: Tok[] = [];
  const prec: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2, "^": 3 };
  const rightAssoc = (o: string) => o === "^";
  for (let k = 0; k < tokens.length; k++) {
    const tk = tokens[k]!;
    if (tk.t === "num" || tk.t === "var") out.push(tk);
    else if (tk.t === "op") {
      // Unary minus → 0 - x.
      const prev = tokens[k - 1];
      if (tk.v === "-" && (!prev || prev.t === "op" || (prev.t === "paren" && prev.v === "(")))
        out.push({ t: "num", v: 0 });
      while (ops.length) {
        const top = ops[ops.length - 1]!;
        if (
          top.t === "op" &&
          (prec[top.v]! > prec[tk.v]! || (prec[top.v]! === prec[tk.v]! && !rightAssoc(tk.v)))
        )
          out.push(ops.pop()!);
        else break;
      }
      ops.push(tk);
    } else if (tk.v === "(") ops.push(tk);
    else {
      while (ops.length && !(ops[ops.length - 1]!.t === "paren")) out.push(ops.pop()!);
      ops.pop(); // discard "("
    }
  }
  while (ops.length) out.push(ops.pop()!);
  return out;
}

function evalRpn(rpn: Tok[], vars: Record<string, number>): number {
  const st: number[] = [];
  for (const tk of rpn) {
    if (tk.t === "num") st.push(tk.v);
    else if (tk.t === "var") st.push(vars[tk.v] ?? 0);
    else if (tk.t === "op") {
      const b = st.pop() ?? 0;
      const a = st.pop() ?? 0;
      st.push(
        tk.v === "+"
          ? a + b
          : tk.v === "-"
            ? a - b
            : tk.v === "*"
              ? a * b
              : tk.v === "/"
                ? a / (b || 1e-9)
                : Math.pow(a, b),
      );
    }
  }
  return st.pop() ?? 0;
}
