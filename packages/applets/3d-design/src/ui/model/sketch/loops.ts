/**
 * Closed-region detection, over the kernel's `[x, y]` tuples.
 *
 * THE ALGORITHM IS `closedRegions` IN `@commandagi/2d-core/sketch` (moved 2026-09-11, S6 of
 * `docs/architecture/platform/GEOMETRY_2D_OPS.md` § "The sketch"): loop chaining by shared point id, standalone
 * circles/ellipses/self-closing splines, containment nesting, and the exact NURBS/ellipse pass-through
 * the kernel builds from. This file was that algorithm under `@ts-nocheck`; it is now the tuple adapter
 * for the kernel-side callers (`rebuild.ts`, `ops/build.ts`, `wrap.ts`, `path.ts`), which are unchanged.
 */
import {
  closedRegions,
  profileEdgePolyline,
  regionAt,
  type ProfileEdge,
  type ProfileRegion,
} from "@commandagi/2d-core/sketch";
import type { Vec2 } from "../../kernel/geom";
import type { Sketch, SketchNurbs } from "@commandagi/3d-core/sketch/types";
import type { EllipseFrame } from "./ellipse";
import { fromXY, toXY } from "./curve-adapter";

export type Edge2D =
  | { type: "line"; a: Vec2; b: Vec2 }
  | { type: "arc"; center: Vec2; start: Vec2; end: Vec2 }
  | { type: "circle"; center: Vec2; radius: number }
  /** See graphics' `ProfileEdge`: `pts` is the tessellation, `nurbs` the exact curve it samples. */
  | { type: "spline"; pts: Vec2[]; nurbs?: { poles: Vec2[]; spec: SketchNurbs } }
  | { type: "ellipse"; frame: EllipseFrame }
  | { type: "ellipseArc"; frame: EllipseFrame; start: Vec2; end: Vec2 };

export type Loop2D = Edge2D[];

export interface Region2D {
  outer: Loop2D;
  holes: Loop2D[];
  /** The region's stable name, from the ids of its outer loop's segments (2d-core `regionRef`). */
  ref: string;
  /**
   * The outer loop and each hole as polygons, walked round the loop. An edge keeps its own direction (an arc runs
   * counter-clockwise), so joining the edges' polylines in order is no polygon when one runs against the walk.
   */
  outline?: Vec2[];
  holeOutlines?: Vec2[][];
}

type Frame2D = Extract<ProfileEdge, { type: "ellipse" }>["frame"];

const frameFromXY = (f: Frame2D): EllipseFrame => ({
  center: fromXY(f.center),
  majorDir: fromXY(f.majorDir),
  minorDir: fromXY(f.minorDir),
  a: f.a,
  b: f.b,
  rotation: f.rotation,
});
const frameToXY = (f: EllipseFrame): Frame2D => ({
  center: toXY(f.center),
  majorDir: toXY(f.majorDir),
  minorDir: toXY(f.minorDir),
  a: f.a,
  b: f.b,
  rotation: f.rotation,
});

function edgeFromProfile(e: ProfileEdge): Edge2D {
  switch (e.type) {
    case "line":
      return { type: "line", a: fromXY(e.a), b: fromXY(e.b) };
    case "arc":
      return { type: "arc", center: fromXY(e.center), start: fromXY(e.start), end: fromXY(e.end) };
    case "circle":
      return { type: "circle", center: fromXY(e.center), radius: e.radius };
    case "spline":
      return e.nurbs
        ? {
            type: "spline",
            pts: e.pts.map(fromXY),
            nurbs: { poles: e.nurbs.poles.map(fromXY), spec: e.nurbs.spec },
          }
        : { type: "spline", pts: e.pts.map(fromXY) };
    case "ellipse":
      return { type: "ellipse", frame: frameFromXY(e.frame) };
    case "ellipseArc":
      return { type: "ellipseArc", frame: frameFromXY(e.frame), start: fromXY(e.start), end: fromXY(e.end) };
  }
}

function edgeToProfile(e: Edge2D): ProfileEdge {
  switch (e.type) {
    case "line":
      return { type: "line", a: toXY(e.a), b: toXY(e.b) };
    case "arc":
      return { type: "arc", center: toXY(e.center), start: toXY(e.start), end: toXY(e.end) };
    case "circle":
      return { type: "circle", center: toXY(e.center), radius: e.radius };
    case "spline":
      return e.nurbs
        ? { type: "spline", pts: e.pts.map(toXY), nurbs: { poles: e.nurbs.poles.map(toXY), spec: e.nurbs.spec } }
        : { type: "spline", pts: e.pts.map(toXY) };
    case "ellipse":
      return { type: "ellipse", frame: frameToXY(e.frame) };
    case "ellipseArc":
      return { type: "ellipseArc", frame: frameToXY(e.frame), start: toXY(e.start), end: toXY(e.end) };
  }
}

const regionFromProfile = (r: ProfileRegion): Region2D => ({
  outer: r.outer.map(edgeFromProfile),
  holes: r.holes.map((h) => h.map(edgeFromProfile)),
  ref: r.ref,
  outline: r.outline.map(fromXY),
  holeOutlines: r.holeOutlines.map((h) => h.map(fromXY)),
});

/** The reference of the smallest region of the sketch that holds the point (sketch coordinates), or null. */
export function regionRefAt(sketch: Sketch, x: number, y: number): string | null {
  const regions = closedRegions(sketch, { islands: true });
  return regions[regionAt(regions, { x, y })]?.ref ?? null;
}

/**
 * The regions a profile names, in the profile's order. A number is an index, a string a region's reference, which
 * keeps naming the region after an unrelated edit; a reference that names no region is an error, not a gap.
 */
export function profileRegions(
  info: { regions: readonly Region2D[]; primary: number },
  named: readonly (number | string)[] | undefined,
): Region2D[] {
  if (!named || named.length === 0) return info.regions.slice(0, info.primary);
  return named.flatMap((n) => {
    if (typeof n === "number") return info.regions[n] ? [info.regions[n]!] : [];
    const found = info.regions.find((r) => r.ref === n);
    if (!found) throw new Error(`the profile names the sketch region "${n}", and the sketch has none by that reference`);
    return [found];
  });
}

/** The polyline for any 2D edge, both endpoints included. graphics' `profileEdgePolyline`. */
export function edgePolyline2D(e: Edge2D): Vec2[] {
  return profileEdgePolyline(edgeToProfile(e)).map(fromXY);
}

/** Every closed profile region of a solved sketch. graphics' `closedRegions`. */
export function detectRegions(sketch: Sketch): Region2D[] {
  return closedRegions(sketch).map(regionFromProfile);
}

/**
 * A sketch's regions as a profile names them: the regions of {@link detectRegions} first (`primary` of
 * them: what a profile with no `regions` takes), then each hole as a region of its own, so a picked
 * index can name the circle inside a rectangle.
 */
export function sketchRegions(sketch: Sketch): { regions: Region2D[]; primary: number } {
  const primary = closedRegions(sketch).length;
  return { regions: closedRegions(sketch, { islands: true }).map(regionFromProfile), primary };
}
