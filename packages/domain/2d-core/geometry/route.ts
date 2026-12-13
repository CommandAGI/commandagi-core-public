/**
 * `route` — 0D → 1D. Connect points under an ANGLE RULE, and emit more geometry than was authored.
 *
 * THE RULE IS A PROPERTY OF THE OP, and that is the whole design. Changing 45° to 90° RE-ROUTES; the
 * user redraws nothing and no authored value changes. This is strictly better than a drawing TOOL that
 * emits constraints as you draw, because a tool-emitted constraint set is only correct at the moment
 * of drawing — reopen the document, change your mind about the rule, and you are editing the residue
 * of a decision instead of the decision.
 *
 * `bias` says which axis the route LEAVES THE START POINT along, and it means the same thing under
 * both rules:
 *
 *     90°, x-first:   a ──────┐            45°, x-first (|dx| > |dy|):  a ────╲
 *                             │                                               ╲ b
 *                             b
 *
 *   - Where a choice exists, the departing leg moves ONLY along the biased axis.
 *   - Where no such leg exists (a 45° route whose minor axis is the biased one), the departing leg is
 *     the diagonal, which still moves along the biased axis.
 *
 * Nothing here knows what the chain is FOR. A duct run, a cable route and a seam want the same three
 * rungs; `scripts/check-graphics-boundary.mjs` is what keeps that true as this file grows.
 */

import type { Vec2 } from "../2d/geometry.js";
import {
  type Chain,
  type ChainSegment,
  type GeometryValue,
  chainValue,
  chainVertices,
} from "./values.js";
import {
  type GeometryImplementation,
  type GeometryOperatorDef,
  type GeometryResult,
  refuse,
} from "./index.js";

export type RoutingRule = "45" | "90" | "any";
export type RouteBias = "x-first" | "y-first";

export interface RouteParams {
  rule: RoutingRule;
  bias?: RouteBias;
}

export const ROUTING_RULES: readonly RoutingRule[] = ["45", "90", "any"];

/**
 * The angular QUANTUM a rule can emit, in radians, or `null` for "any direction".
 *
 * This is what makes a constraint refusable rather than nearest-fitted: a 45° route emits directions
 * that are multiples of π/4 and nothing else, so an `angle` constraint asking for 30° has no
 * satisfying route and the honest answer is a refusal naming both the rule and the constraint.
 */
export function ruleQuantum(rule: RoutingRule): number | null {
  switch (rule) {
    case "45":
      return Math.PI / 4;
    case "90":
      return Math.PI / 2;
    case "any":
      return null;
  }
}

/** Can a route under `rule` emit a segment at `angle` radians? Direction, not orientation. */
export function directionAdmissible(rule: RoutingRule, angle: number): boolean {
  const q = ruleQuantum(rule);
  if (q === null) return true;
  const k = angle / q;
  return Math.abs(k - Math.round(k)) < 1e-9;
}

const EPS = 1e-12;

/**
 * The INTERMEDIATE vertices between `a` and `b` under the rule — the ones the author never placed.
 *
 * Zero of them means the pair is already legal (axis-aligned, or exactly on the diagonal, or the rule
 * is `any`). One of them is the corner that makes the route legal. This is the function that makes
 * `route` emit more geometry than it consumes.
 */
export function cornersFor(rule: RoutingRule, a: Vec2, b: Vec2, bias: RouteBias): Vec2[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  if (adx < EPS || ady < EPS) return []; // already axis-aligned (or degenerate)
  switch (rule) {
    case "any":
      return [];
    case "90":
      return bias === "x-first" ? [{ x: b.x, y: a.y }] : [{ x: a.x, y: b.y }];
    case "45": {
      if (Math.abs(adx - ady) < EPS) return []; // already exactly diagonal
      const sx = Math.sign(dx);
      const sy = Math.sign(dy);
      // The axis-aligned leg runs along the DOMINANT axis and consumes the excess; the diagonal
      // consumes the rest. Which of the two touches `a` is what `bias` decides.
      if (adx > ady) {
        const run = adx - ady;
        return bias === "x-first"
          ? [{ x: a.x + sx * run, y: a.y }] // pure X leg first, then the diagonal
          : [{ x: b.x - sx * run, y: b.y }]; // diagonal first, then the pure X leg
      }
      const run = ady - adx;
      return bias === "y-first"
        ? [{ x: a.x, y: a.y + sy * run }] // pure Y leg first, then the diagonal
        : [{ x: b.x, y: b.y - sy * run }]; // diagonal first, then the pure Y leg
    }
  }
}

/**
 * THE ROUTED LEGS of a point sequence: for each pair of authored points, that leg as its copper (or duct, or seam)
 * lies — its two ends with the corners `cornersFor` puts between them under the rule. Every consumer of a routed run
 * reads this one function (the 2D board, DRC, the Gerber and KiCad writers, and the 3D board through `routePoints`),
 * so what is drawn, checked and fabricated is one shape.
 */
export function routeLegs(pts: readonly Vec2[], params: RouteParams): Vec2[][] {
  const bias = params.bias ?? "x-first";
  const legs: Vec2[][] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    legs.push([a, ...cornersFor(params.rule, a, b, bias), b]);
  }
  return legs;
}

/** Route a point sequence into a 1D centreline. */
export function routePoints(pts: readonly Vec2[], params: RouteParams): Chain {
  const segments: ChainSegment[] = [];
  for (const leg of routeLegs(pts, params))
    for (let i = 0; i + 1 < leg.length; i++) segments.push({ kind: "line", from: leg[i]!, to: leg[i + 1]! });
  return { segments, closed: false };
}

/**
 * THE PIECE this input sits in — the combinatorial branch `cornersFor` took for every pair.
 *
 * `route` is PIECEWISE AFFINE in its input points: within one piece every output vertex is an affine
 * function of the inputs, and at a piece boundary the number or the structure of the corners changes.
 * Naming the piece is what lets `preview` know, without re-running anything, whether the cheap
 * transform it is about to show is still the truth.
 *
 * ── THE PARTITION IS PER-RULE, BECAUSE `cornersFor` IS ──
 *
 * The first version partitioned by `sign(dx)`, `sign(dy)` AND dominance for every rule, which
 * over-partitioned two of the three and refused work that was never piecewise at all. MEASURED: under
 * rule `any`, `cornersFor` returns `[]` unconditionally and the segment count is invariant, so the map
 * is one global affine piece — yet moving a vertex from (10,4) to (4,10) was refused with
 * "satisfying this constraint changes the SHAPE of the route (any|x-first|11x → any|x-first|11y)"
 * when nothing about the shape had changed, and `previewRoute` returned `null` for every drag across
 * the 45° diagonal. A refusal that names something which did not fail is worse than no refusal.
 *
 * So each rule declares only the distinctions IT makes:
 *
 *   any   none. One piece, globally affine.
 *   90    whether the pair is axis-aligned (no corner) or an elbow. The corner is `(b.x, a.y)` or
 *         `(a.x, b.y)` — affine in `a` and `b` for every sign and every dominance.
 *   45    sign(dx), sign(dy) AND dominance, all three of which really do change the formula, plus the
 *         exactly-diagonal and axis-aligned degeneracies where the corner disappears.
 */
export function routePiece(pts: readonly Vec2[], params: RouteParams): string {
  const rule = params.rule;
  const bias = params.bias ?? "x-first";
  const parts: string[] = [rule, bias];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);
    const axis = adx < EPS || ady < EPS;
    switch (rule) {
      case "any":
        parts.push("free");
        break;
      case "90":
        parts.push(axis ? "axis" : "elbow");
        break;
      case "45":
        parts.push(
          axis ? "axis" : Math.abs(adx - ady) < EPS ? "diag" : `${Math.sign(dx)}${Math.sign(dy)}${adx > ady ? "x" : "y"}`,
        );
        break;
    }
  }
  return parts.join("|");
}

/** The routed vertices as a flat `[x0, y0, x1, y1, …]` vector. The function the Jacobian is of. */
export function routeVerticesFlat(pts: readonly Vec2[], params: RouteParams): number[] {
  const out: number[] = [];
  for (const v of chainVertices(routePoints(pts, params))) {
    out.push(v.x, v.y);
  }
  return out;
}

function scaleOf(pts: readonly Vec2[]): number {
  let s = 1;
  for (const p of pts) s = Math.max(s, Math.abs(p.x), Math.abs(p.y));
  return s;
}

/**
 * ∂(routed vertices) / ∂(input points) — a `2V × 2n` matrix, or `null` where it does not exist.
 *
 * Computed by CENTRAL DIFFERENCES on `route` itself rather than by hand-deriving one Jacobian per rule
 * per bias per dominance case. That is not laziness: the map is exactly affine inside a piece, so a
 * central difference is EXACT there rather than approximate, and a rule added later inherits a correct
 * derivative instead of a forgotten one.
 *
 * `null` is returned — never a guess — when the perturbation changes the vertex COUNT or when the
 * second difference is non-zero, either of which means the base point is on a piece boundary and the
 * derivative genuinely does not exist. Back-propagation refuses there; it does not pick a side.
 */
export function routeJacobian(pts: readonly Vec2[], params: RouteParams): number[][] | null {
  const base = routeVerticesFlat(pts, params);
  const m = base.length;
  const n = pts.length * 2;
  const scale = scaleOf(pts);
  const h = 1e-6 * scale;
  const affineTol = 1e-9 * scale;
  const jac: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(0));
  for (let j = 0; j < n; j++) {
    const bump = (sign: number): Vec2[] =>
      pts.map((p, i) => {
        if (i !== Math.floor(j / 2)) return { x: p.x, y: p.y };
        return j % 2 === 0 ? { x: p.x + sign * h, y: p.y } : { x: p.x, y: p.y + sign * h };
      });
    const plus = routeVerticesFlat(bump(1), params);
    const minus = routeVerticesFlat(bump(-1), params);
    if (plus.length !== m || minus.length !== m) return null;
    for (let r = 0; r < m; r++) {
      const second = plus[r]! + minus[r]! - 2 * base[r]!;
      if (Math.abs(second) > affineTol) return null;
      jac[r]![j] = (plus[r]! - minus[r]!) / (2 * h);
    }
  }
  return jac;
}

/**
 * The preview of a drag: the previous chain's vertices moved by `J · Δp`, with NO re-evaluation.
 *
 * Returns `null` when the drag crosses a piece boundary — the one case where the affine transform
 * would show geometry that is not what a commit produces. A UI that gets `null` keeps showing the last
 * committed chain until the drag ends. That is the whole "interaction previews, commit evaluates"
 * split, and it is worth having wherever the op runs.
 */
export function previewRoute(
  previous: Chain,
  from: readonly Vec2[],
  to: readonly Vec2[],
  params: RouteParams,
): Chain | null {
  if (from.length !== to.length) return null;
  if (routePiece(from, params) !== routePiece(to, params)) return null;
  const jac = routeJacobian(from, params);
  if (!jac) return null;
  const prior = chainVertices(previous);
  if (prior.length * 2 !== jac.length) return null;
  const delta: number[] = [];
  for (let i = 0; i < from.length; i++) {
    delta.push(to[i]!.x - from[i]!.x, to[i]!.y - from[i]!.y);
  }
  const moved: Vec2[] = [];
  for (let v = 0; v < prior.length; v++) {
    let dx = 0;
    let dy = 0;
    const rowX = jac[v * 2]!;
    const rowY = jac[v * 2 + 1]!;
    for (let j = 0; j < delta.length; j++) {
      dx += rowX[j]! * delta[j]!;
      dy += rowY[j]! * delta[j]!;
    }
    moved.push({ x: prior[v]!.x + dx, y: prior[v]!.y + dy });
  }
  const segments: ChainSegment[] = [];
  for (let i = 0; i + 1 < moved.length; i++) segments.push({ kind: "line", from: moved[i]!, to: moved[i + 1]! });
  return { segments, closed: previous.closed };
}

/* ── the operator ──────────────────────────────────────────────────────────────────────────────── */

export const routeOperator: GeometryOperatorDef = {
  id: "route",
  summary: "Connect points into a centreline under an angle rule.",
  consumes: "0D",
  produces: "1D",
  params: { rule: "enum", bias: "enum" },
  intrinsicallyDeterministic: true,
};

function readParams(params: Record<string, unknown>): RouteParams | GeometryResult {
  const rule = params.rule;
  if (typeof rule !== "string" || !ROUTING_RULES.includes(rule as RoutingRule)) {
    return refuse("invalid-parameter", `route.rule must be one of ${ROUTING_RULES.join(", ")}, got ${String(rule)}`);
  }
  const bias = params.bias ?? "x-first";
  if (bias !== "x-first" && bias !== "y-first") {
    return refuse("invalid-parameter", `route.bias must be "x-first" or "y-first", got ${String(bias)}`);
  }
  return { rule: rule as RoutingRule, bias };
}

export const routeImplementation: GeometryImplementation = {
  id: "graphics/route-angle-rule",
  operator: "route",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  // A CONSTRUCTION operator has no separate reference to be wrong against — this implementation IS
  // the definition of `route`, so the only honest error figure is zero, and it is stated as a metric
  // rather than left `null` so that `select()` does not read a definition as "not calibrated".
  expectedError: { metric: "exact-construction", value: 0 },
  cost: { fixedMs: 0.002, perVertexMs: 0.001 },
  run(input, params) {
    if (input.dim !== "0D") return refuse("wrong-rung", `route consumes 0D points, got ${input.dim}`);
    const p = readParams(params);
    if ("kind" in p) return p;
    if (input.points.length < 2) {
      return refuse("too-few-points", `route needs at least 2 points, got ${input.points.length}`);
    }
    return { kind: "value", value: chainValue(routePoints(input.points, p)) };
  },
  preview(previous, from, to) {
    if (previous.dim !== "1D" || from.input.dim !== "0D" || to.input.dim !== "0D") return null;
    const pf = readParams(from.params);
    const pt = readParams(to.params);
    if ("kind" in pf || "kind" in pt) return null;
    // A RULE change is a different route, not a transform of this one. Refusing to preview it is the
    // correct answer: the whole value of the rule being a property is that switching it re-routes.
    if (pf.rule !== pt.rule || pf.bias !== pt.bias) return null;
    const chain = previewRoute(previous.chain, from.input.points, to.input.points, pt);
    return chain ? (chainValue(chain) as GeometryValue) : null;
  },
};
