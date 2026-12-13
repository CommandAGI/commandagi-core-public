/**
 * `inset` / `outset` — 2D → 2D. Shrink or grow a REGION by a distance. CLASS C.
 *
 *     offset       1D → 2D   apply a width to a chain          (geometry/offset.ts)
 *     offsetCurve  1D → 1D   a single-sided parallel curve     (a CANDIDATE; not written)
 *     inset/outset 2D → 2D   grow or shrink a region           ← THIS FILE
 *
 * Two operators rather than one with a signed distance, because the sign is the whole meaning and a
 * sign is the easiest thing in a parameter list to get backwards: "clear 0.25 around this" and "keep
 * 0.25 inside that" are both a single call, and neither should depend on remembering which way is
 * positive. Both take a NON-NEGATIVE `distance`.
 *
 * ── WHAT THE JOINS MEAN ───────────────────────────────────────────────────────────────────────────
 *
 *   round    the canonical one, and the default: `outset(R, d)` is the Minkowski sum of R with a disk
 *            of radius d, `inset(R, d)` the erosion by it. Every boundary point moves exactly d.
 *   miter    edges pushed out d and extended to meet; a vertex whose miter would exceed
 *            `miterLimit · d` is squared off at that length.
 *   square   the corner is cut square at distance d from the original vertex.
 *
 * ── WHY CLASS C ───────────────────────────────────────────────────────────────────────────────────
 *
 * Offsetting a region is not moving its vertices: an inset can split one region into several, an
 * outset can merge two, and a reflex corner makes the naive offset cross itself. Resolving any of that
 * IS a polygon boolean, and graphics does not carry one (`boolean.ts` says why). So the DECLARATION is
 * here and the SOLVE is injected — `packages/kernels/polygon-core` registers clipper's `ClipperOffset` — and a
 * build with no kernel REFUSES, naming what it needs. It never falls back to moving vertices along
 * normals, which is exactly the defect `offset.ts` records in Draw's old `offset` node.
 */

import type { Ring } from "./values.js";
import { type GeometryValue, regionValue } from "./values.js";
import {
  type GeometryImplementation,
  type GeometryOperatorDef,
  refuse,
} from "./index.js";

export type RegionJoin = "round" | "miter" | "square";

/** The resolved style of a region offset. A kernel is never handed a default to guess at. */
export interface RegionOffsetStyle {
  join: RegionJoin;
  /** Miter length cap, in multiples of the distance. Meaningful for `miter` only. */
  miterLimit: number;
  /** Max deviation of a round join from the true arc, in the region's own units. */
  tolerance: number;
}

const KERNEL =
  "an injected polygon kernel — register externalRegionOffsetImplementation(<a RegionOffsetAdapter>, …), e.g. @commandagi/polygon-core's registerClipperKernel";

const params = {
  distance: "number",
  join: "enum",
  miterLimit: "number",
  tolerance: "number",
} as const;

export const insetOperator: GeometryOperatorDef = {
  id: "inset",
  summary: "Shrink a region: every boundary moves inward by a distance.",
  consumes: "2D",
  produces: "2D",
  params: { ...params },
  intrinsicallyDeterministic: true,
  kernel: KERNEL,
};

export const outsetOperator: GeometryOperatorDef = {
  id: "outset",
  summary: "Grow a region: every boundary moves outward by a distance.",
  consumes: "2D",
  produces: "2D",
  params: { ...params },
  intrinsicallyDeterministic: true,
  kernel: KERNEL,
};

/** What an external region-offset kernel must provide. A plain object; nothing here imports one. */
export interface RegionOffsetAdapter {
  id: string;
  version: string;
  /** What it needs that graphics does not carry, e.g. `["clipper-lib"]`. Must be non-empty. */
  requires: readonly string[];
  /**
   * Offset `rings` by `delta` — POSITIVE grows, NEGATIVE shrinks. Signed at the adapter because that
   * is how every kernel spells it; the operators above are where the sign stops being the caller's
   * problem.
   */
  offsetRegion(rings: readonly Ring[], delta: number, style: RegionOffsetStyle): Ring[];
  /** Parameter ranges the kernel can honour, e.g. a miter limit it clamps below 2. Checked by `select`. */
  paramRanges?: Record<string, [number, number]>;
}

/** Resolve and validate `inset`/`outset` params, or refuse naming the bad one. */
function readRegionOffsetParams(
  op: "inset" | "outset",
  p: Record<string, unknown>,
): { distance: number; style: RegionOffsetStyle } | ReturnType<typeof refuse> {
  const distance = p.distance;
  if (typeof distance !== "number" || !Number.isFinite(distance) || distance < 0) {
    return refuse(
      "invalid-parameter",
      `${op}.distance must be a finite number ≥ 0, got ${String(distance)} — the direction is the operator's, not the sign's`,
    );
  }
  const join = p.join ?? "round";
  if (join !== "round" && join !== "miter" && join !== "square") {
    return refuse("invalid-parameter", `${op}.join must be round, miter or square, got ${String(join)}`);
  }
  const miterLimit = p.miterLimit ?? 2;
  if (typeof miterLimit !== "number" || !Number.isFinite(miterLimit) || miterLimit < 1) {
    return refuse("invalid-parameter", `${op}.miterLimit must be a finite number ≥ 1, got ${String(miterLimit)}`);
  }
  const tolerance = p.tolerance ?? 0.01;
  if (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance <= 0) {
    return refuse("invalid-parameter", `${op}.tolerance must be a positive finite number, got ${String(tolerance)}`);
  }
  return { distance, style: { join, miterLimit, tolerance } };
}

/** Register an external region-offset kernel as the class-C implementation of `inset` or `outset`. */
export function externalRegionOffsetImplementation(
  adapter: RegionOffsetAdapter,
  operator: "inset" | "outset",
): GeometryImplementation {
  return {
    id: `${adapter.id}#${operator}`,
    operator,
    version: adapter.version,
    class: "C",
    requires: adapter.requires,
    deterministic: true,
    dataLocality: "local",
    // NOT CALIBRATED. An integer-grid kernel quantises every output vertex, and the round join is
    // flattened by the kernel's own rule; nobody has measured the combined bound for an adapter.
    expectedError: null,
    validity: adapter.paramRanges ? { paramRanges: adapter.paramRanges } : undefined,
    cost: { fixedMs: 1, perVertexMs: 0.05 },
    run(input, params) {
      if (input.dim !== "2D") return refuse("wrong-rung", `${operator} consumes a 2D region, got ${input.dim}`);
      const r = readRegionOffsetParams(operator, params);
      if ("kind" in r) return r;
      // A range the kernel cannot honour is refused HERE as well as in `select`, because a caller may
      // hold the implementation directly — and a clamped miter limit is a silently different corner.
      for (const [key, [lo, hi]] of Object.entries(adapter.paramRanges ?? {})) {
        const v = key === "distance" ? r.distance : (r.style as unknown as Record<string, unknown>)[key];
        if (typeof v === "number" && (v < lo || v > hi)) {
          return refuse("outside-kernel-range", `${adapter.id} honours ${key} in [${lo}, ${hi}], was handed ${v}`);
        }
      }
      if (input.region.rings.length === 0) return { kind: "value", value: regionValue({ rings: [] }) };
      const delta = operator === "outset" ? r.distance : -r.distance;
      const rings = adapter.offsetRegion(input.region.rings, delta, r.style);
      return { kind: "value", value: regionValue({ rings }) as GeometryValue };
    },
  };
}
