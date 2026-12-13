/**
 * DERIVED CONSTRAINT TARGETS, AND THE BACK-PROPAGATION FROM ONE TO THE INPUT POINTS.
 *
 * This is the genuinely new thinking in the whole ladder, and it is the hard half.
 *
 * A routed chain has entities the author never placed: the corner vertices the RULE emitted, the
 * MIDPOINT of every segment, and the two EDGES at ±w/2 that applying a width produces. All of them are
 * things a person wants to constrain — "that midpoint sits on this line", "that edge is 0.3 from
 * that one" — and NONE of them may be stored, because storing them means the author is now editing the
 * residue of a route instead of the route. Store them and every rule change orphans a constraint.
 *
 * So they are COMPUTED, and a constraint on one is answered by moving the INPUT POINTS that produce
 * it. That is the back-propagation, and it is what makes the whole thing parametric rather than a
 * geometry library with a nice vocabulary.
 *
 *   ── DERIVED GEOMETRY RESOLVES BEFORE THE SOLVE ──
 *
 * The 2D constraint solver never reaches into geometry to ask what a derived entity is; the derived
 * entities are resolved to positions first, and the solver sees points. That is `SketchPin`'s existing
 * discipline in app-3d-design — `external.ts` resolves pins, and only then does `solver.ts` call
 * `gcs.solve` — and it is load-bearing rather than tidy: a solver that could call back into geometry
 * would make every geometry op part of the solver's dependency closure, and the class-C solve is
 * exactly the thing that must not drag the class-A ops across a kernel boundary with it.
 *
 * Nothing in this file knows what the width is FOR.
 */

import type { Vec2 } from "../2d/geometry.js";
import { type Chain, type ChainSegment, arcSweep, chainVertices } from "./values.js";
import {
  type RouteBias,
  type RouteParams,
  type RoutingRule,
  directionAdmissible,
  routePiece,
  routePoints,
  ruleQuantum,
} from "./route.js";
import { type GeometryRefusal, refuse } from "./index.js";

/**
 * WHAT can be constrained on a routed chain.
 *
 * `vertex` includes the corner vertices the rule emitted, which is the point: a corner nobody placed is
 * still a thing you can pin.
 */
export type DerivedTargetKind = "vertex" | "midpoint" | "edgeLeft" | "edgeRight";

export interface DerivedTargetRef {
  kind: DerivedTargetKind;
  /** Vertex index for `vertex`; segment index for the other three. */
  index: number;
}

export interface DerivedTarget {
  ref: DerivedTargetRef;
  /** Where it is right now. Recomputed on every read; never written anywhere. */
  point: Vec2;
  /** The unit direction of the segment it belongs to; absent for a `vertex`. */
  direction?: Vec2;
}

const EPS = 1e-12;

/**
 * The MIDPOINT of a segment and the unit TANGENT there — exact for an arc, not its chord.
 *
 * L4, A SPECIALISED METHOD MUST PROVE ITS PRECONDITION, and this is where the first version broke it.
 * It applied the straight-segment closed forms — chord midpoint, chord normal — to every segment with
 * no `kind` check, so every derived target on an arc was silently off the geometry. MEASURED: route
 * (0,0)→(10,10) under rule 90 and `treatCorners({mode:"fillet", size:2})` gives an arc of centre (8,2)
 * and radius 2; the chord formula answered (9, 1.0), which is 0.586 units off the curve and sits at
 * radius 1.414 where r = 2. The true midpoint is (9.4142, 0.5858). `edgeLeft`/`edgeRight` were then
 * placed along the CHORD normal, so neither was on the offset outline either — and `backPropagate`,
 * `targetJacobian` and `constrainRoute` all solved against a phantom point that is not on the drawing.
 *
 * `corner.ts` already refuses `corner-adjacent-to-arc`, and `values.ts` carries arcs EXACTLY so that
 * `length` can be right over them. Degrading them to chords here was the one place that undid both.
 */
function segmentFrame(s: ChainSegment): { mid: Vec2; tangent: Vec2 } | null {
  if (s.kind === "line") {
    const dx = s.to.x - s.from.x;
    const dy = s.to.y - s.from.y;
    const len = Math.hypot(dx, dy);
    if (len < EPS) return null;
    return { mid: { x: (s.from.x + s.to.x) / 2, y: (s.from.y + s.to.y) / 2 }, tangent: { x: dx / len, y: dy / len } };
  }
  if (!(s.radius > EPS)) return null;
  const dir = s.ccw ? 1 : -1;
  const a0 = Math.atan2(s.from.y - s.center.y, s.from.x - s.center.x);
  const am = a0 + (dir * arcSweep(s)) / 2;
  return {
    mid: { x: s.center.x + s.radius * Math.cos(am), y: s.center.y + s.radius * Math.sin(am) },
    tangent: { x: -dir * Math.sin(am), y: dir * Math.cos(am) },
  };
}

/** The LEFT normal of a unit tangent, in the same convention `2d/geometry.ts` stroking uses. */
const leftOf = (t: Vec2): Vec2 => ({ x: -t.y, y: t.x });

/** Where a single derived target is, or `null` when the chain has no such entity. */
export function targetPoint(chain: Chain, width: number, ref: DerivedTargetRef): Vec2 | null {
  if (ref.kind === "vertex") {
    const vs = chainVertices(chain);
    return vs[ref.index] ?? null;
  }
  const s = chain.segments[ref.index];
  if (!s) return null;
  const frame = segmentFrame(s);
  if (!frame) return null;
  if (ref.kind === "midpoint") return frame.mid;
  const n = leftOf(frame.tangent);
  const sign = ref.kind === "edgeLeft" ? 1 : -1;
  return { x: frame.mid.x + sign * n.x * (width / 2), y: frame.mid.y + sign * n.y * (width / 2) };
}

/**
 * EVERY derived target of a chain at a given width — computed, never stored.
 *
 * The count is the interesting part: an n-segment chain has n+1 vertices and 3n segment-derived
 * entities, so a two-point 45° route already offers 3 vertices and 6 segment targets from 2 authored
 * points. Declaring those per segment, as data, is what this replaces.
 */
export function deriveTargets(chain: Chain, width: number): DerivedTarget[] {
  const out: DerivedTarget[] = [];
  const vs = chainVertices(chain);
  for (let i = 0; i < vs.length; i++) out.push({ ref: { kind: "vertex", index: i }, point: vs[i]! });
  for (let i = 0; i < chain.segments.length; i++) {
    const frame = segmentFrame(chain.segments[i]!);
    const direction = frame ? frame.tangent : undefined;
    for (const kind of ["midpoint", "edgeLeft", "edgeRight"] as const) {
      const p = targetPoint(chain, width, { kind, index: i });
      if (p) out.push({ ref: { kind, index: i }, point: p, direction });
    }
  }
  return out;
}

/* ── back-propagation ──────────────────────────────────────────────────────────────────────────── */

/**
 * ∂(target position) / ∂(input points) — a `2 × 2n` matrix, or `null` at a topology change.
 *
 * Note what is NOT asserted here that `routeJacobian` does assert: affinity. A vertex or a midpoint IS
 * an affine function of the input points, but an EDGE target is not — it divides by a segment length,
 * so its derivative varies. Applying the affine check here would refuse every edge constraint, and
 * widening `routeJacobian`'s check to accommodate it would have removed the piece-boundary detection
 * that the preview path depends on. Two checks, because they are checking two different claims: this
 * one only refuses when the routed vertex COUNT changes, and the iteration below is what handles the
 * curvature.
 */
export function targetJacobian(
  pts: readonly Vec2[],
  params: RouteParams,
  width: number,
  ref: DerivedTargetRef,
): number[][] | null {
  const at = (p: readonly Vec2[]): Vec2 | null => targetPoint(routePoints(p, params), width, ref);
  const base = at(pts);
  if (!base) return null;
  const baseCount = routePoints(pts, params).segments.length;
  let scale = 1;
  for (const p of pts) scale = Math.max(scale, Math.abs(p.x), Math.abs(p.y), Math.abs(width));
  const h = 1e-6 * scale;
  const n = pts.length * 2;
  const jac: number[][] = [new Array<number>(n).fill(0), new Array<number>(n).fill(0)];
  for (let j = 0; j < n; j++) {
    const bump = (sign: number): Vec2[] =>
      pts.map((p, i) => {
        if (i !== Math.floor(j / 2)) return { x: p.x, y: p.y };
        return j % 2 === 0 ? { x: p.x + sign * h, y: p.y } : { x: p.x, y: p.y + sign * h };
      });
    const up = bump(1);
    const dn = bump(-1);
    if (routePoints(up, params).segments.length !== baseCount) return null;
    if (routePoints(dn, params).segments.length !== baseCount) return null;
    const a = at(up);
    const b = at(dn);
    if (!a || !b) return null;
    jac[0]![j] = (a.x - b.x) / (2 * h);
    jac[1]![j] = (a.y - b.y) / (2 * h);
  }
  return jac;
}

type Solve = { kind: "delta"; delta: number[] } | { kind: "unreachable"; direction: Vec2 };

/**
 * The MINIMUM-NORM point motion that moves the target by `r` — `Δ = Jᵀ(JJᵀ)⁻¹ r`.
 *
 * Minimum-norm because the system is under-determined (2 equations, 2n unknowns) and "move everything
 * a little" is the answer a person expects from dragging one derived entity; a least-squares solve with
 * an arbitrary regulariser would answer a different question quietly.
 *
 * `JJᵀ` is 2×2, so its eigen-decomposition is closed-form — which matters, because RANK DEFICIENCY is
 * a real answer here rather than a numerical nuisance. Pin every input point and the target cannot move
 * at all; pin all but one and it may move along a line and no further. In both cases the honest reply
 * is a refusal naming the direction it cannot go, not a least-squares shrug that lands somewhere near.
 */
function minimumNormSolve(jac: number[][], r: Vec2): Solve {
  const j0 = jac[0]!;
  const j1 = jac[1]!;
  let a = 0;
  let b = 0;
  let c = 0;
  for (let k = 0; k < j0.length; k++) {
    a += j0[k]! * j0[k]!;
    b += j0[k]! * j1[k]!;
    c += j1[k]! * j1[k]!;
  }
  const tr = a + c;
  const disc = Math.sqrt(Math.max(0, ((a - c) / 2) ** 2 + b * b));
  const lMax = tr / 2 + disc;
  const lMin = tr / 2 - disc;
  const rn = Math.hypot(r.x, r.y);
  if (lMax <= 1e-18) return { kind: "unreachable", direction: { x: r.x / (rn || 1), y: r.y / (rn || 1) } };

  const applyT = (y: Vec2): number[] => {
    const out = new Array<number>(j0.length).fill(0);
    for (let k = 0; k < j0.length; k++) out[k] = j0[k]! * y.x + j1[k]! * y.y;
    return out;
  };

  if (lMin < 1e-9 * lMax) {
    // Rank 1: the target moves along ONE direction. Split the residual and refuse the part that is
    // not in the row space rather than absorbing it.
    let v: Vec2 = Math.abs(b) > 1e-18 ? { x: b, y: lMax - a } : a >= c ? { x: 1, y: 0 } : { x: 0, y: 1 };
    const vn = Math.hypot(v.x, v.y) || 1;
    v = { x: v.x / vn, y: v.y / vn };
    const along = r.x * v.x + r.y * v.y;
    const perp = { x: r.x - along * v.x, y: r.y - along * v.y };
    if (Math.hypot(perp.x, perp.y) > 1e-9 * Math.max(1, rn)) {
      const pn = Math.hypot(perp.x, perp.y);
      return { kind: "unreachable", direction: { x: perp.x / pn, y: perp.y / pn } };
    }
    return { kind: "delta", delta: applyT({ x: (along * v.x) / lMax, y: (along * v.y) / lMax }) };
  }

  const det = a * c - b * b;
  const y: Vec2 = { x: (c * r.x - b * r.y) / det, y: (a * r.y - b * r.x) / det };
  return { kind: "delta", delta: applyT(y) };
}

export interface BackPropagationRequest {
  points: readonly Vec2[];
  route: RouteParams;
  width: number;
  target: DerivedTargetRef;
  /** Where the constraint wants the derived target to be. */
  to: Vec2;
  /** Input point indices the solve may NOT move — an anchored end, a pad, a wall. */
  pinned?: readonly number[];
  tolerance?: number;
  maxIterations?: number;
}

export type BackPropagationResult =
  | { kind: "points"; points: Vec2[]; iterations: number; residual: number }
  | GeometryRefusal;

/**
 * Move the INPUT POINTS so that a DERIVED target lands where a constraint wants it.
 *
 * Gauss–Newton over the route: linearise, take the minimum-norm step, re-route, repeat. For a vertex
 * or midpoint target the map is affine and this converges in one step; for an edge target it is not
 * (the ±w/2 offset divides by a segment length) and it takes a few.
 *
 * Every exit that is not a solution is a NAMED refusal. There is no nearest fit here: a target that
 * cannot reach its requested position leaves the points alone and says which direction it could not go.
 */
export function backPropagate(req: BackPropagationRequest): BackPropagationResult {
  const tol = req.tolerance ?? 1e-9;
  const maxIterations = req.maxIterations ?? 24;
  const pinned = new Set(req.pinned ?? []);
  if (req.points.length < 2) {
    return refuse("too-few-points", `back-propagation needs at least 2 input points, got ${req.points.length}`);
  }
  if (pinned.size >= req.points.length) {
    return refuse(
      "every-input-point-is-pinned",
      `all ${req.points.length} input points are pinned, so no motion of the inputs can move ${req.target.kind}:${req.target.index}`,
    );
  }

  let cur: Vec2[] = req.points.map((p) => ({ x: p.x, y: p.y }));
  let residual = Number.POSITIVE_INFINITY;
  for (let it = 1; it <= maxIterations; it++) {
    const chain = routePoints(cur, req.route);
    const here = targetPoint(chain, req.width, req.target);
    if (!here) {
      return refuse(
        "derived-target-does-not-exist",
        `this route has no ${req.target.kind}:${req.target.index} — it has ${chainVertices(chain).length} vertices and ${chain.segments.length} segments`,
      );
    }
    const r: Vec2 = { x: req.to.x - here.x, y: req.to.y - here.y };
    residual = Math.hypot(r.x, r.y);
    if (residual <= tol) return { kind: "points", points: cur, iterations: it, residual };

    const jac = targetJacobian(cur, req.route, req.width, req.target);
    if (!jac) {
      return refuse(
        "derived-target-not-differentiable",
        `${req.target.kind}:${req.target.index} sits on a routing piece boundary under rule "${req.route.rule}" — the route's topology changes under an arbitrarily small move of the input points, so there is no derivative to propagate through. Move an input point off the boundary first.`,
      );
    }
    for (const i of pinned) {
      jac[0]![i * 2] = 0;
      jac[0]![i * 2 + 1] = 0;
      jac[1]![i * 2] = 0;
      jac[1]![i * 2 + 1] = 0;
    }
    const step = minimumNormSolve(jac, r);
    if (step.kind === "unreachable") {
      return refuse(
        "target-unreachable",
        `no motion of the unpinned input points moves ${req.target.kind}:${req.target.index} along (${step.direction.x.toFixed(4)}, ${step.direction.y.toFixed(4)}) under rule "${req.route.rule}"${pinned.size ? ` with ${pinned.size} point(s) pinned` : ""}`,
      );
    }
    const next = cur.map((p, i) => ({
      x: p.x + (step.delta[i * 2] ?? 0),
      y: p.y + (step.delta[i * 2 + 1] ?? 0),
    }));
    // A step that crosses a piece boundary would linearise across a discontinuity. Refusing is right:
    // the constraint is asking for a route with a different SHAPE, which is an authoring decision.
    if (routePiece(next, req.route) !== routePiece(cur, req.route)) {
      return refuse(
        "constraint-crosses-a-routing-piece",
        `satisfying this constraint changes the SHAPE of the route under rule "${req.route.rule}" (${routePiece(cur, req.route)} → ${routePiece(next, req.route)}), not just its dimensions`,
      );
    }
    cur = next;
  }
  return refuse(
    "back-propagation-did-not-converge",
    `${maxIterations} iterations left ${req.target.kind}:${req.target.index} ${residual.toExponential(3)} away from its constrained position`,
  );
}

/* ── constraints, and the refusal that names BOTH ──────────────────────────────────────────────── */

/** A positional constraint on a derived entity, or a directional one on a routed segment. */
export type RouteConstraint =
  | { kind: "coincident"; target: DerivedTargetRef; to: Vec2 }
  | { kind: "horizontal" | "vertical"; segment: number }
  | { kind: "angle"; segment: number; value: number };

export interface ConstrainRouteRequest {
  points: readonly Vec2[];
  route: RouteParams;
  width: number;
  constraint: RouteConstraint;
  pinned?: readonly number[];
  tolerance?: number;
  maxIterations?: number;
}

const DEG = 180 / Math.PI;

/** The direction of a straight segment as an angle, and its length. `null` when it has no direction. */
function segmentHeading(seg: ChainSegment): { angle: number; length: number } | null {
  const dx = seg.to.x - seg.from.x;
  const dy = seg.to.y - seg.from.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return null;
  return { angle: Math.atan2(dy, dx), length };
}

/** An angle reduced to (−π, π]. */
function wrapPi(a: number): number {
  let d = (a + Math.PI) % (2 * Math.PI);
  if (d < 0) d += 2 * Math.PI;
  return d - Math.PI;
}

/** Signed difference between two directions, reduced to (−π/2, π/2]: a LINE has no arrowhead. */
function angleDeltaModPi(from: number, to: number): number {
  let d = (to - from) % Math.PI;
  if (d > Math.PI / 2) d -= Math.PI;
  if (d <= -Math.PI / 2) d += Math.PI;
  return d;
}

const fmtDeg = (a: number): string => `${(a * DEG).toFixed(4)}°`;

/**
 * Apply one constraint to a routed chain by moving the input points.
 *
 * A CONSTRAINT THE ROUTING RULE CANNOT SATISFY IS REFUSED, NAMING BOTH — and there are TWO ways a rule
 * cannot satisfy a direction, where the first version only saw one.
 *
 *   (a) THE ANGLE IS NOT ONE THE RULE EMITS. Under a 45° rule the only directions are multiples of
 *       45°; an `angle` constraint asking for 30° is not "close to 45" and must never be
 *       nearest-fitted to it.
 *   (b) THE ANGLE IS ADMISSIBLE, BUT NOT FOR THIS SEGMENT. Under rule 90 with `y-first` bias, segment
 *       0 is the vertical leg for every input in its piece — 0° is a direction the rule emits, and
 *       never one THAT segment can have. Under a quantized rule a segment's direction is FIXED by the
 *       rule inside its routing piece (the points choose only its LENGTH), so such a constraint is
 *       decidable exactly: it is already true, or it is impossible.
 *
 * MEASURED, and this is why (b) is here: the first version tested convergence as
 * `|(from + len·(cos θ, sin θ)) − seg.to| ≤ tol`, which as `len → 0` is satisfied for EVERY θ. So it
 * "satisfied" (b) by ANNIHILATING the segment — rule 90 / y-first / `horizontal` on segment 0 of
 * (5.54,13.74)→(−3.85,18.12) returned `{kind:"points", residual:0}` with the author's point silently
 * relocated and the segment left 2.5e-12 long and still vertical. Over a 20,000-case randomized sweep,
 * 1,540 of 4,785 successes (32%) left the constrained segment more than 1e-6 rad from the ask,
 * routinely by 45°, 90° or 135°. A nearest fit by annihilation, reported as success with residual 0,
 * is the exact alarm case this package exists to refuse.
 *
 * Two further exits are named rather than smoothed: a segment whose length has collapsed (the residual
 * measure is only a direction test while `len > 0` — L4 again), and loop exhaustion, which now really
 * does refuse. It used to `return last` — the previous inner `backPropagate` result, whose `residual`
 * and `iterations` describe the inner VERTEX sub-problem and not the constraint the caller asked
 * about — and `last` is non-null whenever any iteration produced points, so the "did not converge"
 * refusal was unreachable.
 */
export function constrainRoute(req: ConstrainRouteRequest): BackPropagationResult {
  const rule: RoutingRule = req.route.rule;
  const bias: RouteBias = req.route.bias ?? "x-first";
  const c = req.constraint;

  if (c.kind === "coincident") {
    return backPropagate({
      points: req.points,
      route: req.route,
      width: req.width,
      target: c.target,
      to: c.to,
      pinned: req.pinned,
      tolerance: req.tolerance,
      maxIterations: req.maxIterations,
    });
  }

  let wanted: number;
  switch (c.kind) {
    case "horizontal":
      wanted = 0;
      break;
    case "vertical":
      wanted = Math.PI / 2;
      break;
    case "angle":
      wanted = c.value;
      break;
  }
  if (!Number.isFinite(wanted)) {
    return refuse("invalid-parameter", `an "angle" constraint needs a finite value in radians, got ${String(wanted)}`);
  }
  if (!directionAdmissible(rule, wanted)) {
    const q = ruleQuantum(rule)!;
    return refuse(
      "rule-cannot-satisfy-constraint",
      `routing rule "${rule}" emits only directions that are multiples of ${(q * DEG).toFixed(0)}°; the "${c.kind}" constraint on segment ${c.segment} asks for ${(wanted * DEG).toFixed(4)}°. No route under this rule satisfies it — change the rule, or change the constraint.`,
    );
  }

  let cur: Vec2[] = req.points.map((p) => ({ x: p.x, y: p.y }));
  const tol = req.tolerance ?? 1e-9;
  const maxIterations = req.maxIterations ?? 24;
  let scale = 1;
  for (const p of req.points) scale = Math.max(scale, Math.abs(p.x), Math.abs(p.y));
  /** A direction is met when the segment is within this of the ask. Radians, not a length. */
  const angleTol = 1e-9;

  /** The segment as the route currently produces it, or the refusal that says why there is none. */
  const headingOf = (
    pts: readonly Vec2[],
  ): { angle: number; length: number } | GeometryRefusal => {
    const chain = routePoints(pts, { rule, bias });
    const seg = chain.segments[c.segment];
    if (!seg) {
      return refuse(
        "derived-target-does-not-exist",
        `this route has ${chain.segments.length} segment(s); the "${c.kind}" constraint names segment ${c.segment}`,
      );
    }
    const h = segmentHeading(seg);
    if (!h || h.length <= 1e-9 * scale) {
      return refuse(
        "segment-has-collapsed",
        `segment ${c.segment} is ${h ? h.length.toExponential(3) : "0"} long, so it has no direction to constrain. A zero-length segment satisfies EVERY direction, which is why this is a refusal and not a solution.`,
      );
    }
    return h;
  };

  const here = headingOf(cur);
  if ("kind" in here) return here;

  // (b) — under a quantized rule the direction of a segment is the RULE's choice, not the points'.
  if (ruleQuantum(rule) !== null) {
    const off = angleDeltaModPi(here.angle, wanted);
    if (Math.abs(off) <= angleTol) return { kind: "points", points: cur, iterations: 1, residual: 0 };
    return refuse(
      "rule-cannot-satisfy-constraint",
      `routing rule "${rule}" with bias "${bias}" pins segment ${c.segment} at ${fmtDeg(here.angle)}; the "${c.kind}" constraint asks for ${fmtDeg(wanted)}. Under this rule the input points choose that segment's LENGTH and the rule chooses its DIRECTION, so no motion of the points satisfies it — change the rule, the bias, or the constraint.`,
    );
  }

  // Rule `any` — the direction really is a function of the points, so solve for it. A directional
  // constraint becomes a POSITIONAL one, re-derived on every iteration: hold the segment's start, keep
  // its length, and require its end to sit where the wanted direction puts it. That reuses one solver
  // rather than growing a second residual form. `wanted` is taken modulo π because a LINE has no
  // arrowhead: asking a segment pointing at 200° to be `horizontal` must not spin it through 180°.
  const oriented = Math.abs(wrapPi(here.angle - wanted)) <= Math.PI / 2 ? wanted : wanted + Math.PI;
  let residual = Number.POSITIVE_INFINITY;
  for (let it = 1; it <= maxIterations; it++) {
    const h = headingOf(cur);
    if ("kind" in h) return h;
    const chain = routePoints(cur, { rule, bias });
    const seg = chain.segments[c.segment]!;
    const to: Vec2 = {
      x: seg.from.x + h.length * Math.cos(oriented),
      y: seg.from.y + h.length * Math.sin(oriented),
    };
    residual = Math.hypot(to.x - seg.to.x, to.y - seg.to.y);
    if (residual <= tol) {
      // VERIFY, do not assume: the residual above is a proxy and its precondition is `length > 0`.
      const done = headingOf(cur);
      if ("kind" in done) return done;
      const off = angleDeltaModPi(done.angle, wanted);
      if (Math.abs(off) > angleTol) {
        return refuse(
          "constraint-not-satisfied",
          `the solve converged but left segment ${c.segment} at ${fmtDeg(done.angle)} against the "${c.kind}" ask of ${fmtDeg(wanted)} (off by ${fmtDeg(off)}). Reporting that as a solution would be a nearest fit.`,
        );
      }
      return { kind: "points", points: cur, iterations: it, residual: 0 };
    }
    const step = backPropagate({
      points: cur,
      route: { rule, bias },
      width: req.width,
      target: { kind: "vertex", index: c.segment + 1 },
      to,
      pinned: req.pinned,
      tolerance: tol,
      maxIterations: req.maxIterations,
    });
    if (step.kind !== "points") return step;
    cur = step.points;
  }
  return refuse(
    "back-propagation-did-not-converge",
    `${maxIterations} iteration(s) did not satisfy the "${c.kind}" constraint on segment ${c.segment}${
      Number.isFinite(residual) ? `; it is still ${residual.toExponential(3)} away from its direction` : ""
    }. Returning the last iterate here would report an unsatisfied constraint as a solution.`,
  );
}
