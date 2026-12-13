/**
 * Sketch operations, over the kernel's `[x, y]` tuples.
 *
 * THE OPERATIONS ARE `@commandagi/2d-core/sketch` (moved 2026-09-11, S9 of
 * `docs/architecture/platform/GEOMETRY_2D_OPS.md` § "The sketch"): trim, extend, split, offset, mirror, move,
 * linear and circular patterns, fillet and chamfer (through graphics' `planCorner`, the same corner math
 * a route's `cornerTreatment` uses) and the construction toggle. This file was those 1,300 lines under
 * `@ts-nocheck`; it is now the adapter for the few that take a point, so the viewport and the store are
 * unchanged.
 */
import {
  circularPatternEntities as circularPattern2D,
  extendSegment as extend2D,
  splitSegmentAt as split2D,
  trimSegment as trim2D,
  scaleEntities as scale2D,
} from "@commandagi/2d-core/sketch";
import type { Vec2 } from "../../kernel/geom";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import { toXY } from "./curve-adapter";

export {
  breakAtCrossings,
  chamferCorner,
  chamferSecondDistance,
  divideSegment,
  endTangent,
  filletCorner,
  insertBlendCurve,
  mirrorAboutLine,
  mirrorEntities,
  moveEntities,
  offsetEntities,
  patternEntities,
  toggleConstruction,
  toggleFixed,
} from "@commandagi/2d-core/sketch";

export function splitSegmentAt(s: Sketch, segId: string, at: Vec2): void {
  split2D(s, segId, toXY(at));
}

export function trimSegment(s: Sketch, segId: string, at: Vec2): void {
  trim2D(s, segId, toXY(at));
}

export function extendSegment(s: Sketch, segId: string, at: Vec2): void {
  extend2D(s, segId, toXY(at));
}

export function circularPatternEntities(
  s: Sketch,
  ids: string[],
  center: Vec2,
  count: number,
  totalAngle = 2 * Math.PI,
): void {
  circularPattern2D(s, ids, toXY(center), count, totalAngle);
}

/** Scale the listed geometry about `center` (a tuple), or a scaled copy of it. See graphics' `scaleEntities`. */
export function scaleEntities(s: Sketch, ids: readonly string[], factor: number, center: Vec2, copy = false): string[] {
  return scale2D(s, ids, factor, toXY(center), copy);
}
