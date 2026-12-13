/**
 * THE POLYGON KERNEL — `clipper-lib` behind `@commandagi/2d-core`' class-C geometry ports.
 *
 * `packages/domain/2d-core` DECLARES `boolean`, `inset`/`outset` and the self-crossing case of `offset`, and
 * refuses them in any build that has not injected a kernel, because taking a polygon library into
 * graphics would cost the one-dependency property that lets one build run in the browser, the api
 * Worker under its 10 MiB gzip ceiling, a Lambda and the agent tools
 * (docs/records/decisions/2026-09-09-the-2d-boolean-is-class-c-and-graphics-keeps-its-one-dependency.md).
 * This package is the kernel a build that CAN afford it injects:
 *
 *     const registry = registerClipperKernel(builtinGeometryOperators());
 *
 * ── WHY A PACKAGE AND NOT A FILE IN app-eda ───────────────────────────────────────────────────────
 *
 * The clipper wrapper lived in `app-eda/src/lib/core/clipper.ts`, and app-eda is one of several
 * domains that evaluate a polygon boolean (Draw's `clip` is another). An applet importing an applet for
 * a geometry kernel is the layering REPO_LAYOUT.md forbids, and a second wrapper in the second domain
 * is the six-engines failure. So the wrapper is here, and app-eda evaluates its booleans THROUGH the
 * registry this populates — one boolean path in the tree, not a registered one beside a direct one.
 *
 * ── WHAT CLIPPER IS, AND WHAT THAT COSTS ──────────────────────────────────────────────────────────
 *
 * Vatti clipping on an INTEGER grid (the algorithm KiCad uses). Coordinates are scaled by `scale`
 * (default 1e6 — a micro-unit grid, which for millimetre documents is KiCad's nanometre) and rounded,
 * so every output vertex is on that grid. Nonzero fill for subject and clip alike, matching the
 * winding rule `@commandagi/2d-core/geometry/values` gives a region. None of this is DOMAIN
 * knowledge: nothing here knows what the polygons are of.
 */

import ClipperLib from "clipper-lib";
import type { Vec2 } from "@commandagi/2d-core/2d/geometry";
import type { GeometryOperatorRegistry } from "@commandagi/2d-core/geometry";
import type { Ring } from "@commandagi/2d-core/geometry/values";
import { type PolygonBooleanAdapter, externalBooleanImplementation } from "@commandagi/2d-core/geometry/boolean";
import {
  type RegionOffsetAdapter,
  type RegionJoin,
  externalRegionOffsetImplementation,
} from "@commandagi/2d-core/geometry/inset";
import {
  type ChainOffsetAdapter,
  type ChainOffsetStyle,
  externalOffsetImplementation,
} from "@commandagi/2d-core/geometry/offset";

/** clipper-lib's version, which is what an implementation's `version` should track. */
const VERSION = "clipper-lib@6.4.2";
const REQUIRES = ["clipper-lib"] as const;

export interface ClipperKernelOptions {
  /**
   * Integer grid steps per coordinate unit. Every output vertex is rounded to 1/scale, and inputs whose
   * coordinates exceed ~4.5e15/scale overflow clipper's integer range. Default 1e6.
   */
  scale?: number;
}

type IntPath = ClipperLib.IntPoint[];

/**
 * ClipperOffset's `ArcTolerance` is NOT a bound it keeps. It derives a nominal step angle from the
 * tolerance, then ROUNDS (not ceils) the step count per join — so a join can be drawn in as few as
 * 2/3 of the steps the tolerance needs, each up to 1.5× the nominal angle, and a sagitta grows with
 * the square of the angle: up to 2.25× the requested tolerance. Measured, not argued: a 2 mm square
 * outset by 0.1 mm at a requested 0.005 came out 0.00345 mm² short, past the 0.00314 the tolerance
 * allows. Asking for tolerance/2.25 makes the requested number the bound. (1 − cos is sub-quadratic
 * on [0, π/2], so 2.25 is exact, not a fudge.)
 */
const ARC_ROUNDING = 2.25;

function kernel(scale: number) {
  const toInt = (ring: readonly Vec2[]): IntPath =>
    ring.map((p) => ({ X: Math.round(p.x * scale), Y: Math.round(p.y * scale) }));
  const fromInt = (paths: ClipperLib.Paths): Ring[] =>
    paths.map((path) => path.map((p) => ({ x: p.X / scale, y: p.Y / scale })));

  const clip = (type: ClipperLib.ClipType, subject: readonly Ring[], clipRings: readonly Ring[]): Ring[] => {
    const c = new ClipperLib.Clipper();
    c.AddPaths(subject.map(toInt), ClipperLib.PolyType.ptSubject, true);
    if (clipRings.length) c.AddPaths(clipRings.map(toInt), ClipperLib.PolyType.ptClip, true);
    const solution: ClipperLib.Paths = [];
    c.Execute(type, solution, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
    return fromInt(solution);
  };

  const boolean: PolygonBooleanAdapter = {
    id: "polygon-core/clipper-boolean",
    version: VERSION,
    requires: REQUIRES,
    union: (s, c) => clip(ClipperLib.ClipType.ctUnion, s, c),
    difference: (s, c) => clip(ClipperLib.ClipType.ctDifference, s, c),
    intersect: (s, c) => clip(ClipperLib.ClipType.ctIntersection, s, c),
    xor: (s, c) => clip(ClipperLib.ClipType.ctXor, s, c),
  };

  const JOIN: Record<RegionJoin, ClipperLib.JoinType> = {
    round: ClipperLib.JoinType.jtRound,
    miter: ClipperLib.JoinType.jtMiter,
    square: ClipperLib.JoinType.jtSquare,
  };

  const regionOffset: RegionOffsetAdapter = {
    id: "polygon-core/clipper-region-offset",
    version: VERSION,
    requires: REQUIRES,
    // ClipperOffset treats any miter limit below 2 as 2. A request for 1.5 would get a DIFFERENT corner
    // and nothing would say so, so the range is declared and `select` refuses outside it.
    paramRanges: { miterLimit: [2, Number.POSITIVE_INFINITY] },
    offsetRegion(rings, delta, style) {
      const co = new ClipperLib.ClipperOffset(style.miterLimit, (style.tolerance / ARC_ROUNDING) * scale);
      co.AddPaths(rings.map(toInt), JOIN[style.join], ClipperLib.EndType.etClosedPolygon);
      const solution: ClipperLib.Paths = [];
      co.Execute(solution, delta * scale);
      return fromInt(solution);
    },
  };

  const CAP = {
    butt: ClipperLib.EndType.etOpenButt,
    round: ClipperLib.EndType.etOpenRound,
    square: ClipperLib.EndType.etOpenSquare,
  } as const;

  const chainOffset: ChainOffsetAdapter = {
    id: "polygon-core/clipper-chain-offset",
    version: VERSION,
    requires: REQUIRES,
    // jtSquare cuts a corner at the offset distance, which is NOT a bevel (a bevel joins the two
    // offset edges' ends). So bevel is not claimed, and `offset` refuses it here rather than drawing
    // a square corner under that name.
    joins: ["miter", "round"],
    caps: ["butt", "round", "square"],
    paramRanges: { miterLimit: [2, Number.POSITIVE_INFINITY] },
    strokeToRegion(polyline, width, style: ChainOffsetStyle) {
      const co = new ClipperLib.ClipperOffset(style.miterLimit, (style.tolerance / ARC_ROUNDING) * scale);
      const join = style.join === "round" ? ClipperLib.JoinType.jtRound : ClipperLib.JoinType.jtMiter;
      const end = style.closed ? ClipperLib.EndType.etClosedLine : CAP[style.cap];
      co.AddPath(toInt(polyline), join, end);
      const solution: ClipperLib.Paths = [];
      co.Execute(solution, (width / 2) * scale);
      return fromInt(solution);
    },
  };

  return { boolean, regionOffset, chainOffset };
}

/**
 * Register the clipper kernel as the class-C implementation of `boolean`, `inset`, `outset` and
 * `offset` on `registry` (which must already DEFINE them — `builtinGeometryOperators()` does). Returns
 * the registry. Evaluating those ops still needs a policy with `allowNonPortable: true`; registering a
 * kernel is not permission to use it.
 */
export function registerClipperKernel(
  registry: GeometryOperatorRegistry,
  options: ClipperKernelOptions = {},
): GeometryOperatorRegistry {
  const scale = options.scale ?? 1e6;
  if (!(scale > 0) || !Number.isFinite(scale)) throw new Error(`clipper kernel scale must be positive and finite, got ${scale}`);
  const k = kernel(scale);
  registry.register(externalBooleanImplementation(k.boolean));
  registry.register(externalRegionOffsetImplementation(k.regionOffset, "inset"));
  registry.register(externalRegionOffsetImplementation(k.regionOffset, "outset"));
  registry.register(externalOffsetImplementation(k.chainOffset));
  return registry;
}
