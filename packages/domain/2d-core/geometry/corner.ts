/**
 * `cornerTreatment` — 1D → 1D. Fillet or chamfer AT A VERTEX, in the plane.
 *
 * NOTHING IN THE TREE PROVIDED THIS. 3D's `fillet` and `chamfer` are SOLID features that operate over
 * faces and edges and are executed by OCCT; they are a different operator that happens to share two
 * words. Draw has no corner op at all. A 45° route needs this — every corner a routing rule emits is a
 * hard vertex, and a hard vertex is not what anyone actually wants at the end.
 *
 * `size` is the RADIUS for a fillet and the LEG LENGTH for a chamfer. Both consume the same tangent
 * distance `t` from each adjacent segment, but they compute it differently, so one number with a
 * stated meaning per mode beats two half-used fields.
 *
 * ── IT FITS OR IT IS REFUSED ──────────────────────────────────────────────────────────────────────
 *
 * A fillet at a sharp corner between two short segments does not fit, and the tempting thing is to
 * clamp the radius down to what does. That is exactly the "nearest fit" this substrate refuses: the
 * drawing would then disagree with the number the author typed, silently, and the first time anyone
 * measured it they would find a radius nobody asked for. The refusal names the vertex, the tangent
 * length required and the length available.
 */

import type { Vec2 } from "../2d/geometry.js";
import { type Chain, type ChainSegment, type GeometryValue, chainValue, chainVertices } from "./values.js";
import {
  type GeometryImplementation,
  type GeometryOperatorDef,
  type GeometryResult,
  refuse,
} from "./index.js";

export type CornerMode = "fillet" | "chamfer";

export interface CornerParams {
  mode: CornerMode;
  /** Fillet: the arc radius. Chamfer: the length cut from each adjacent segment. */
  size: number;
  /** Which interior vertices to treat. Absent means all of them. */
  vertices?: readonly number[];
}

const EPS = 1e-12;

const unit = (from: Vec2, to: Vec2): Vec2 | null => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  return len < EPS ? null : { x: dx / len, y: dy / len };
};

export type CornerResult = { kind: "chain"; chain: Chain } | ReturnType<typeof refuse>;

/**
 * THE CORNER MATH, ONCE: the cut-back points and (for a fillet) the tangent arc where a path through
 * `prev → v → next` turns at `v`. Both {@link treatCorners} (a chain) and the sketch's `filletCorner` /
 * `chamferCorner` (two lines sharing a point, `../sketch/ops.ts`) plan through this, so a fillet in a
 * route and a fillet in a sketch are the same fillet — before 2026-09-11 (S9) they were two
 * derivations of one tangent-length formula.
 *
 *   fillet   `size` is the radius; both cut-backs are `size · tan(turn / 2)`.
 *   chamfer  `size` is the cut-back toward `prev`, `size2` (default `size`) the one toward `next`.
 *
 * `angleTol` decides when a turn is too small to be a corner (collinear) or too close to a U-turn to
 * have one (reversal). Whether the cut-backs FIT in the adjacent segments is the caller's question —
 * a chain checks shared segments across several corners, a sketch checks one pair of lines.
 */
export interface CornerPlan {
  /** Cut-back along the segment toward `prev`, and along the one toward `next`. */
  back: number;
  forward: number;
  /** Where the treatment starts (on the `prev` side) and ends (on the `next` side). */
  p0: Vec2;
  p1: Vec2;
  /** The fillet arc from `p0` to `p1`; `ccw` is a LEFT turn in the atan2 sense. Null for a chamfer. */
  arc: { center: Vec2; radius: number; ccw: boolean } | null;
}

export type CornerPlanResult =
  | { kind: "plan"; plan: CornerPlan }
  | { kind: "collinear" }
  | { kind: "reversal"; turn: number }
  | { kind: "degenerate" };

export function planCorner(
  prev: Vec2,
  v: Vec2,
  next: Vec2,
  mode: CornerMode,
  size: number,
  options: { size2?: number; angleTol?: number } = {},
): CornerPlanResult {
  const tol = options.angleTol ?? 1e-9;
  const u = unit(prev, v);
  const w = unit(v, next);
  if (!u || !w) return { kind: "degenerate" };
  const dot = Math.min(1, Math.max(-1, u.x * w.x + u.y * w.y));
  const phi = Math.acos(dot);
  if (phi < tol) return { kind: "collinear" };
  if (Math.PI - phi < tol) return { kind: "reversal", turn: phi };
  const back = mode === "fillet" ? size * Math.tan(phi / 2) : size;
  const forward = mode === "fillet" ? back : (options.size2 ?? size);
  const p0: Vec2 = { x: v.x - u.x * back, y: v.y - u.y * back };
  const p1: Vec2 = { x: v.x + w.x * forward, y: v.y + w.y * forward };
  let arc: CornerPlan["arc"] = null;
  if (mode === "fillet") {
    const bx = w.x - u.x;
    const by = w.y - u.y;
    const bl = Math.hypot(bx, by);
    const cosHalf = Math.sqrt(Math.max(EPS, (1 + dot) / 2));
    const d = size / cosHalf;
    arc = {
      center: { x: v.x + (bx / bl) * d, y: v.y + (by / bl) * d },
      radius: size,
      ccw: u.x * w.y - u.y * w.x > 0,
    };
  }
  return { kind: "plan", plan: { back, forward, p0, p1, arc } };
}

/** Fillet or chamfer the named interior vertices of a chain of straight segments. */
export function treatCorners(chain: Chain, params: CornerParams): CornerResult {
  const verts = chainVertices(chain);
  if (verts.length < 3) return { kind: "chain", chain };
  if (!(params.size > 0) || !Number.isFinite(params.size)) {
    return refuse("invalid-parameter", `cornerTreatment.size must be a positive finite number, got ${String(params.size)}`);
  }
  const interior = Array.from({ length: verts.length - 2 }, (_, k) => k + 1);
  const wanted = params.vertices ? [...new Set(params.vertices)].sort((a, b) => a - b) : interior;
  for (const i of wanted) {
    if (i < 1 || i > verts.length - 2) {
      return refuse(
        "vertex-is-not-interior",
        `vertex ${i} is not an interior vertex of this chain — it has ${verts.length} vertices, so 1..${verts.length - 2} can be treated`,
      );
    }
    const before = chain.segments[i - 1];
    const after = chain.segments[i];
    if (!before || !after || before.kind !== "line" || after.kind !== "line") {
      return refuse(
        "corner-adjacent-to-arc",
        `vertex ${i} is adjacent to an arc; cornerTreatment works on the meeting of two straight segments. Treat the corners before adding arcs, or use a curve-surgery op.`,
      );
    }
  }

  // Pass 1 — the tangent length every treated vertex consumes, and the geometry it implies.
  interface Plan {
    index: number;
    t: number;
    p0: Vec2;
    p1: Vec2;
    arc: { center: Vec2; radius: number; ccw: boolean } | null;
  }
  const plans: Plan[] = [];
  for (const i of wanted) {
    const planned = planCorner(verts[i - 1]!, verts[i]!, verts[i + 1]!, params.mode, params.size);
    if (planned.kind === "degenerate") {
      return refuse("degenerate-segment", `vertex ${i} is adjacent to a zero-length segment`);
    }
    if (planned.kind === "collinear") continue; // there is no corner here to treat
    if (planned.kind === "reversal") {
      return refuse(
        "corner-is-a-reversal",
        `vertex ${i} doubles back on itself (turn ${(planned.turn * 180) / Math.PI}°); no fillet or chamfer is defined there`,
      );
    }
    const { back: t, p0, p1, arc } = planned.plan;
    plans.push({ index: i, t, p0, p1, arc });
  }

  // Pass 2 — does every treated corner fit in the segments it shares? Checked BEFORE anything is
  // built, so a refusal names the whole conflict rather than the first half of it.
  const consumed = new Map<number, number>();
  for (const p of plans) {
    consumed.set(p.index - 1, (consumed.get(p.index - 1) ?? 0) + p.t);
    consumed.set(p.index, (consumed.get(p.index) ?? 0) + p.t);
  }
  for (const [segIndex, need] of consumed) {
    const s = chain.segments[segIndex]!;
    const len = Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y);
    if (need > len + 1e-9) {
      const sharers = plans.filter((p) => p.index - 1 === segIndex || p.index === segIndex).map((p) => p.index);
      return refuse(
        "corner-treatment-does-not-fit",
        `a ${params.mode} of size ${params.size} at vertex ${sharers.join(" and ")} needs ${need.toFixed(6)} of segment ${segIndex}, which is ${len.toFixed(6)} long`,
      );
    }
  }

  // Pass 3 — rebuild.
  const byIndex = new Map(plans.map((p) => [p.index, p]));
  const out: ChainSegment[] = [];
  let cursor = verts[0]!;
  for (let i = 1; i < verts.length; i++) {
    const plan = byIndex.get(i);
    if (!plan) {
      out.push({ kind: "line", from: cursor, to: verts[i]! });
      cursor = verts[i]!;
      continue;
    }
    out.push({ kind: "line", from: cursor, to: plan.p0 });
    out.push(
      plan.arc
        ? { kind: "arc", from: plan.p0, to: plan.p1, center: plan.arc.center, radius: plan.arc.radius, ccw: plan.arc.ccw }
        : { kind: "line", from: plan.p0, to: plan.p1 },
    );
    cursor = plan.p1;
  }
  return { kind: "chain", chain: { segments: out, closed: chain.closed } };
}

export const cornerTreatmentOperator: GeometryOperatorDef = {
  id: "cornerTreatment",
  summary: "Fillet or chamfer a chain at a vertex, in the plane.",
  consumes: "1D",
  produces: "1D",
  params: { mode: "enum", size: "number", vertices: "object" },
  intrinsicallyDeterministic: true,
};

export const cornerTreatmentImplementation: GeometryImplementation = {
  id: "graphics/corner-treatment-planar",
  operator: "cornerTreatment",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  // The arc is carried EXACTLY (centre, radius, sweep), not flattened, so there is no approximation
  // to calibrate: the tangency it produces is the closed form.
  expectedError: { metric: "exact-construction", value: 0 },
  cost: { fixedMs: 0.005, perVertexMs: 0.002 },
  run(input, params): GeometryResult {
    if (input.dim !== "1D") return refuse("wrong-rung", `cornerTreatment consumes a 1D chain, got ${input.dim}`);
    const mode = params.mode;
    if (mode !== "fillet" && mode !== "chamfer") {
      return refuse("invalid-parameter", `cornerTreatment.mode must be "fillet" or "chamfer", got ${String(mode)}`);
    }
    const size = params.size;
    if (typeof size !== "number") {
      return refuse("invalid-parameter", `cornerTreatment.size must be a number, got ${String(size)}`);
    }
    const vertices = params.vertices;
    if (vertices !== undefined && !(Array.isArray(vertices) && vertices.every((v) => typeof v === "number"))) {
      return refuse("invalid-parameter", "cornerTreatment.vertices must be an array of vertex indices");
    }
    const out = treatCorners(input.chain, { mode, size, vertices: vertices as number[] | undefined });
    if (out.kind !== "chain") return out;
    return { kind: "value", value: chainValue(out.chain) as GeometryValue };
  },
};
