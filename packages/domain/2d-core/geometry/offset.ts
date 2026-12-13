/**
 * `offset` — 1D → 2D. Apply a WIDTH to a centreline. An EXTRUSION WITHIN THE PLANE.
 *
 * Applying width is the same KIND of operation as applying thickness, one dimension lower, and keeping
 * them separate is what makes the centreline a first-class value. Fused into a sweep, every consumer
 * that wants the centreline — length matching, pairing, any measurement along the run — re-derives it
 * from the outline, and re-deriving it is how two answers to one question start.
 *
 * ── THREE DIFFERENT OPERATORS THAT SHARE A NAME ────────────────────────────────────────────────────
 *
 *     offset       1D → 2D   apply a width to a chain          ← THIS FILE
 *     offsetCurve  1D → 1D   a single-sided parallel curve     (a CANDIDATE; not written)
 *     inset/outset 2D → 2D   grow or shrink a region           (geometry/inset.ts, class C)
 *
 * They are routinely confused, which is exactly why `GeometryOperatorDef` states its rungs.
 *
 * ── THE CORRECTION THIS FILE RECORDS ──────────────────────────────────────────────────────────────
 *
 * `GEOMETRY_2D_OPS.md` marks `offset` a MOVE — "Draw has a version; it becomes the shared one".
 * MEASURED: Draw's `offset` (`packages/applets/draw/src/graph/ops.ts:595-629`) moves each subpath point along
 * the centroid-normal by a delta. No joins, no self-intersection removal. It is not a polygon offset
 * and it cannot produce a constant-width outline. So `offset` is a SHIP, not a MOVE.
 *
 * What it is NOT is new code. `2d/geometry.ts` already contains exact stroke expansion with miter,
 * round and bevel joins, three cap styles and a miter limit — written for backends with no native
 * stroke, for hit testing, and (its own docblock says) "any boolean operation involving a stroked
 * shape". A constant-width offset of an open chain IS that outline. Writing a second one here would be
 * the six-engines failure inside the package that exists to end it.
 *
 * ── WHERE THE PORTABLE PATH ENDS, HONESTLY ────────────────────────────────────────────────────────
 *
 * `strokeToPath` resolves the self-intersections a TIGHT JOIN makes with the nonzero fill rule, which
 * is exact. It cannot resolve a CENTRELINE that crosses itself: the outline then has a real loop, and
 * removing it needs a polygon boolean. That is not a limitation to paper over — it is precisely the
 * boundary between class A and class C, so the class-A implementation declares `requiresSimple` and
 * `select()` refuses it rather than returning a region with a loop in it.
 */

import { type Path, type Vec2, strokeToPath } from "../2d/geometry.js";
import {
  type Chain,
  type GeometryValue,
  type Region,
  type Ring,
  chainIsSimple,
  flattenChain,
  regionValue,
} from "./values.js";
import {
  type GeometryImplementation,
  type GeometryOperatorDef,
  type GeometryResult,
  refuse,
} from "./index.js";

export type OffsetJoin = "miter" | "round" | "bevel";
export type OffsetCap = "butt" | "round" | "square";

export interface OffsetParams {
  width: number;
  join?: OffsetJoin;
  cap?: OffsetCap;
  miterLimit?: number;
  /**
   * Max deviation of the emitted outline from the true one, in the chain's own units. Default 0.01.
   * A PARAMETER and not a constant because the right number is the DOCUMENT's: EDA holds copper to
   * KiCad's 0.005 mm `maxError`, and an op that can only answer at 0.01 makes every caller either
   * accept twice the error it specified or grow a second offset that honours it — which is how
   * app-eda came to carry its own capsule union beside this op.
   */
  tolerance?: number;
}

/**
 * The tolerance to flatten the CENTRELINE at so that the OUTLINE meets `tolerance` (see
 * `offsetChainToRegion`). Shared by the class-A path and the class-C adapter: a kernel handed a
 * centreline flattened at the caller's number would bust the bound on the outer ring of every arc.
 */
function centrelineTolerance(chain: Chain, width: number, tolerance: number): number {
  const half = width / 2;
  let arcScale = 1;
  for (const s of chain.segments) {
    if (s.kind === "arc" && s.radius > 0) arcScale = Math.min(arcScale, s.radius / (s.radius + half));
  }
  return tolerance * arcScale;
}

/**
 * The outline of a chain with no length — every vertex coincident. A round cap is a DISC and a square
 * cap an axis-aligned square (both what `strokeToPath` draws for a degenerate subpath); a butt cap has
 * no area. KiCad boards carry zero-length segments as copper dots, and returning nothing for one used
 * to turn a dot into no copper at all — measured: app-eda's trace-outline harness, EMPTY where πr² was
 * owed. The disc is a polygon INSCRIBED within `tolerance`, stepped by the same sagitta rule as a cap.
 */
function dotRegion(at: Vec2, params: OffsetParams, tolerance: number): Region {
  const half = params.width / 2;
  const cap = params.cap ?? "butt";
  if (cap === "butt") return { rings: [] };
  if (cap === "square") {
    return {
      rings: [
        [
          { x: at.x - half, y: at.y - half },
          { x: at.x + half, y: at.y - half },
          { x: at.x + half, y: at.y + half },
          { x: at.x - half, y: at.y + half },
        ],
      ],
    };
  }
  // Never COARSER than the 32-gon app-eda's capsule code drew a dot with — the same rule `arcStepFor`
  // keeps for joins and caps (an old constant survives as a ceiling on the step, never a floor), so a
  // small dot is no worse than it was and a large one meets `tolerance`.
  const ratio = Math.min(1, Math.max(-1, 1 - tolerance / half));
  const n = Math.max(32, Math.ceil((2 * Math.PI) / Math.max(2 * Math.acos(ratio), 1e-6)));
  const ring: Vec2[] = [];
  for (let k = 0; k < n; k++) {
    const a = (2 * Math.PI * k) / n;
    ring.push({ x: at.x + half * Math.cos(a), y: at.y + half * Math.sin(a) });
  }
  return { rings: [ring] };
}

/**
 * A 1D chain as a `Path`, flattened ONCE at a tolerance the caller controls.
 *
 * The first version emitted arcs as CUBICS via `arcSegments`, on the reasoning that carrying a curve
 * is better than pre-flattening it. It is — but not here, because `strokeToPath` flattens whatever it
 * is handed as its very first act, so the cubic bought nothing and cost a SECOND uncontrolled
 * approximation stacked under the first: `arcSegments` splits at 90° per cubic whatever the tolerance,
 * and a 90° cubic arc approximation deviates by ~2.7e-4·r, which passes 0.01 at r = 37 and keeps
 * going. Two approximations, one of them answering to no tolerance at all, under a declared bound of
 * 0.01.
 *
 * So the arc is flattened here, by `flattenChain` — the package's ONE arc-flattening routine, whose
 * step solves the sagitta r(1 − cos(t/2)) ≤ tolerance exactly. Writing a second one inside this file
 * would be the six-engines failure at the scale of ten lines.
 */
export function chainToPath(chain: Chain, tolerance = 0.01): Path {
  const flat = flattenChain(chain, tolerance);
  if (flat.length < 2) return { subpaths: [] };
  return {
    subpaths: [{ start: flat[0]!, segments: flat.slice(1).map((to) => ({ to })), closed: chain.closed }],
  };
}

/** A stroked `Path` as a `Region`. `strokeToPath` emits polylines, so every ring is exact. */
function pathToRegion(path: Path): Region {
  const rings: Ring[] = [];
  for (const sp of path.subpaths) {
    const ring: Vec2[] = [sp.start];
    for (const seg of sp.segments) ring.push(seg.to);
    if (ring.length >= 3) rings.push(ring);
  }
  return { rings };
}

/**
 * The constant-width outline of a chain — the 1D→2D rung, within `tolerance` of the true outline.
 *
 * ── WHY THE ARC TOLERANCE IS NOT THE CALLER'S TOLERANCE ───────────────────────────────────────────
 *
 * Flattening happens on the CENTRELINE and the error is then measured on the OUTLINE, one half-width
 * further out. A chord of angle t across a centreline arc of radius r deviates by r(1 − cos(t/2))
 * there and by (r + w/2)(1 − cos(t/2)) on the outer offset ring — bigger by exactly (r + w/2)/r, and
 * that same factor bounds the miter overshoot at the chord junctions from above. So the centreline is
 * flattened to `tolerance · r/(r + w/2)`, taking the tightest arc in the chain, and the OUTLINE then
 * meets `tolerance`. Passing the caller's number straight through would declare a bound measured in
 * the wrong place, which for a w = 200 stroke is a factor of a hundred.
 *
 * The joins and caps are `strokeToPath`'s and take the tolerance directly: their radius IS w/2.
 */
export function offsetChainToRegion(
  chain: Chain,
  params: OffsetParams,
  tolerance = params.tolerance ?? 0.01,
): Region {
  const path = chainToPath(chain, centrelineTolerance(chain, params.width, tolerance));
  if (path.subpaths.length === 0) {
    const at = chain.segments[0]?.from;
    return at ? dotRegion(at, params, tolerance) : { rings: [] };
  }
  return pathToRegion(
    strokeToPath(
      path,
      {
        width: params.width,
        join: params.join ?? "miter",
        cap: params.cap ?? "butt",
        miterLimit: params.miterLimit ?? 4,
      },
      tolerance,
    ),
  );
}

export const offsetOperator: GeometryOperatorDef = {
  id: "offset",
  summary: "Apply a width to a centreline, producing a planar region.",
  consumes: "1D",
  produces: "2D",
  params: { width: "number", join: "enum", cap: "enum", miterLimit: "number", tolerance: "number" },
  intrinsicallyDeterministic: true,
};

function readOffsetParams(params: Record<string, unknown>): OffsetParams | GeometryResult {
  const width = params.width;
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) {
    return refuse("invalid-parameter", `offset.width must be a positive finite number, got ${String(width)}`);
  }
  const join = params.join ?? "miter";
  if (join !== "miter" && join !== "round" && join !== "bevel") {
    return refuse("invalid-parameter", `offset.join must be miter, round or bevel, got ${String(join)}`);
  }
  const cap = params.cap ?? "butt";
  if (cap !== "butt" && cap !== "round" && cap !== "square") {
    return refuse("invalid-parameter", `offset.cap must be butt, round or square, got ${String(cap)}`);
  }
  const miterLimit = params.miterLimit;
  if (miterLimit !== undefined && (typeof miterLimit !== "number" || miterLimit < 1)) {
    return refuse("invalid-parameter", `offset.miterLimit must be at least 1, got ${String(miterLimit)}`);
  }
  const tolerance = params.tolerance ?? 0.01;
  if (typeof tolerance !== "number" || !Number.isFinite(tolerance) || tolerance <= 0) {
    return refuse("invalid-parameter", `offset.tolerance must be a positive finite number, got ${String(tolerance)}`);
  }
  return { width, join, cap, miterLimit: typeof miterLimit === "number" ? miterLimit : undefined, tolerance };
}

export const offsetImplementation: GeometryImplementation = {
  id: "graphics/offset-constant-width",
  operator: "offset",
  version: "1",
  class: "A",
  requires: [],
  deterministic: true,
  dataLocality: "local",
  // The bound is the `tolerance` PARAMETER (default 0.01, which is what the metric names); the test
  // below sweeps it from 0.01 to 1e-5. MEASURED, not asserted: `offset.test.ts`'s "the declared expectedError is a BOUND that holds"
  // sweeps straight runs, corners and filleted arcs at widths 2 / 20 / 200 and round, miter and bevel
  // joins, and compares every emitted ring vertex against the exact distance-to-centreline — a closed
  // form that is not this code. The declared figure is what `GeometryOperatorRegistry.select()` RANKS
  // ON (geometry/index.ts, calibrated before uncalibrated, then by value within a metric), so it
  // decides which implementation runs against an injected class-C kernel. It was WRONG when this
  // shipped, by 1.9x at width 2 and 192x at width 200, because the round cap and the round join were
  // discretised by constants that ignored both tolerance and radius; the fix is in `2d/geometry.ts`
  // (`arcStepFor`) and in `offsetChainToRegion`'s arc budget above. A declared bound nobody measured
  // is worse than `null`: `null` says NOT CALIBRATED and sorts last, while a false number wins.
  expectedError: { metric: "max-deviation-from-true-outline-at-tolerance-0.01", value: 0.01 },
  validity: { requiresSimple: true },
  cost: { fixedMs: 0.01, perVertexMs: 0.004 },
  run(input, params) {
    if (input.dim !== "1D") return refuse("wrong-rung", `offset consumes a 1D chain, got ${input.dim}`);
    const p = readOffsetParams(params);
    if ("kind" in p) return p;
    if (input.chain.segments.length === 0) {
      return refuse("empty-chain", "offset needs a chain with at least one segment");
    }
    // Checked HERE as well as in `select`, because a caller may hold an implementation directly and a
    // region with a loop in it is silently wrong rather than loudly wrong.
    if (!chainIsSimple(input.chain)) {
      return refuse(
        "chain-crosses-itself",
        `this centreline crosses itself, so its constant-width outline has a real loop. Resolving it needs a polygon boolean, which is a class-C implementation this build does not have — register one, or split the chain.`,
      );
    }
    return { kind: "value", value: regionValue(offsetChainToRegion(input.chain, p, p.tolerance)) as GeometryValue };
  },
};

/**
 * THE CLASS-C SEAM, and the reason `packages/domain/2d-core` does not gain `clipper-lib`.
 *
 * `packages/kernels/polygon-core` holds the only real polygon kernel in the tree — `clipper-lib`, integer nm
 * coordinates, the algorithm KiCad uses — and its `ClipperOffset` resolves the self-intersecting case
 * this file refuses. (app-eda's `strokeToPolys` capsule union, once cited here as that general chain
 * offset, was a second one and a wrong one — its round ends were swept inward — and it is gone: EDA's
 * traces come through this op now. notes/findings/2026-09-11-eda-trace-outlines-were-a-second-chain-
 * offset.md.) Taking clipper down here would cost the one-dependency property that lets ONE build run
 * in the browser, in the api Worker under its 10 MiB gzip ceiling, in a Lambda and in the agent tools.
 *
 * So the DECLARATION lives in the substrate and the SOLVE is injected — exactly what Family 6 already
 * does for PlaneGCS, needing no new mechanism. An adapter is a plain object; nothing here imports
 * anything to obtain one.
 */
export interface ChainOffsetAdapter {
  id: string;
  version: string;
  /** What this adapter needs that graphics does not carry, e.g. `["clipper-lib"]`. */
  requires: readonly string[];
  /**
   * The joins and caps this kernel ACTUALLY implements. Absent means all three of each. A kernel with
   * no bevel join says so here, and `offset` with `join: "bevel"` then REFUSES — the first version of
   * this seam handed the kernel only a width, so a caller that asked for a mitred, butt-capped outline
   * got whatever corner the kernel happened to draw, and nothing said the answer was a different shape.
   */
  joins?: readonly OffsetJoin[];
  caps?: readonly OffsetCap[];
  /** Parameter ranges the kernel honours without clamping (e.g. a miter limit). Checked by `select`. */
  paramRanges?: Record<string, [number, number]>;
  /** Outline of a polyline stroked to `width` in `style`, self-intersections resolved. */
  strokeToRegion(polyline: readonly Vec2[], width: number, style: ChainOffsetStyle): Ring[];
}

/** Everything about the outline that is not its width, resolved — the kernel never sees a default. */
export interface ChainOffsetStyle {
  join: OffsetJoin;
  cap: OffsetCap;
  miterLimit: number;
  /** Max deviation of a round join/cap from the true arc. */
  tolerance: number;
  /** A closed chain is stroked as a loop: no caps, and a join where it closes. */
  closed: boolean;
}

/** Register an external chain-offset kernel as the class-C implementation of `offset`. */
export function externalOffsetImplementation(adapter: ChainOffsetAdapter): GeometryImplementation {
  return {
    id: adapter.id,
    operator: "offset",
    version: adapter.version,
    class: "C",
    requires: adapter.requires,
    deterministic: true,
    dataLocality: "local",
    // NOT CALIBRATED: nobody has measured this adapter's outline against a reference here, and
    // claiming a bound we did not measure is worse than admitting there is none.
    expectedError: null,
    validity: adapter.paramRanges ? { paramRanges: adapter.paramRanges } : undefined,
    cost: { fixedMs: 1, perVertexMs: 0.02 },
    run(input, params) {
      if (input.dim !== "1D") return refuse("wrong-rung", `offset consumes a 1D chain, got ${input.dim}`);
      const p = readOffsetParams(params);
      if ("kind" in p) return p;
      const style: ChainOffsetStyle = {
        join: p.join ?? "miter",
        cap: p.cap ?? "butt",
        miterLimit: p.miterLimit ?? 4,
        tolerance: p.tolerance ?? 0.01,
        closed: input.chain.closed,
      };
      if (adapter.joins && !adapter.joins.includes(style.join)) {
        return refuse(
          "kernel-cannot-do-this-join",
          `${adapter.id} implements ${adapter.joins.join("/")} joins, not ${style.join} — a different corner is a different outline, so it is refused rather than substituted`,
        );
      }
      if (!style.closed && adapter.caps && !adapter.caps.includes(style.cap)) {
        return refuse(
          "kernel-cannot-do-this-cap",
          `${adapter.id} implements ${adapter.caps.join("/")} caps, not ${style.cap}`,
        );
      }
      const rings = adapter.strokeToRegion(
        flattenChain(input.chain, centrelineTolerance(input.chain, p.width, style.tolerance)),
        p.width,
        style,
      );
      if (rings.length === 0) {
        return refuse("kernel-returned-nothing", `${adapter.id} produced no rings for a ${input.chain.segments.length}-segment chain`);
      }
      return { kind: "value", value: regionValue({ rings }) as GeometryValue };
    },
  };
}
