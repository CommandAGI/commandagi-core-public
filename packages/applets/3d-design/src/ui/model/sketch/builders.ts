/**
 * Ready-made sketches (rectangle, circle, circle grid) — `@commandagi/2d-core/sketch` since
 * 2026-09-11 (S9). Re-exported under the 3D editor's `Sketch` type, which extends graphics' with
 * optional fields only, so a graphics sketch is already a valid one.
 */
import {
  addCircleTo as addCircleTo2D,
  circleGridSketch as circleGridSketch2D,
  circleSketch as circleSketch2D,
  rectangleSketch as rectangleSketch2D,
} from "@commandagi/2d-core/sketch";
import type { Sketch } from "@commandagi/3d-core/sketch/types";

export const rectangleSketch: (width: number, height: number, centered?: boolean) => Sketch = rectangleSketch2D;
export const circleSketch: (cx: number, cy: number, radius: number) => Sketch = circleSketch2D;
export const circleGridSketch: (centers: [number, number][], radius: number) => Sketch = circleGridSketch2D;
export const addCircleTo: (s: Sketch, cx: number, cy: number, radius: number) => void = addCircleTo2D;
