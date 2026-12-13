/**
 * Catmull-Rom sampling, over the kernel's `[x, y]` tuples.
 *
 * THE MATH IS `sampleSpline` IN `@commandagi/2d-core/geometry/curves` (moved 2026-09-11, S2). This is
 * the tuple adapter the kernel-side callers (loops, edit, the viewport) use, so they are unchanged.
 */
import { sampleSpline as sampleSpline2D } from "@commandagi/2d-core/geometry/curves";
import type { Vec2 } from "../../kernel/geom";
import { fromXY, toXY } from "./curve-adapter";

export function sampleSpline(control: Vec2[], closed = false, perSeg = 16): Vec2[] {
  return sampleSpline2D(control.map(toXY), closed, perSeg).map(fromXY);
}
