/**
 * A SHAPE LAYER — Photoshop's Rectangle, Ellipse, Polygon and Line tools: a layer that is vector geometry with a fill
 * and a stroke, drawn sharp at any zoom, and moved or cropped by its numbers.
 *
 * In the code a shape layer is its shape's tag in the stack, its geometry and paints as attributes:
 *
 *   <rect name="Rectangle 1" x={120} y={80} w={400} h={240} fill={[0.9, 0.3, 0.2, 1]} stroke={[0, 0, 0, 1]} strokeWidth={4} />
 *   <ellipse name="Ellipse 1" x={…} y={…} w={…} h={…} fill={…} />          the ellipse that fills its box
 *   <polygon name="Polygon 1" x={…} y={…} w={…} h={…} sides={6} fill={…} />  a regular polygon in its box, a vertex up
 *   <line name="Line 1" from={[x, y]} to={[x, y]} stroke={…} strokeWidth={6} />
 *
 * The node is one `paint.shape`, its `shape` input the tag. Colours are straight RGBA 0..1, as everywhere in a
 * painting; an absent `fill` or `stroke` is none.
 */

import { pathFromEllipse, pathFromPolygon, pathFromRect, type Path } from "@commandagi/2d-core/2d/geometry";
import { pathNode, type Scene2D } from "@commandagi/2d-core/2d/scene";

export const SHAPE_KINDS = ["rect", "ellipse", "polygon", "line"] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

type Rgba = [number, number, number, number];

export interface ShapeParams {
  shape: ShapeKind;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  sides?: number;
  from?: [number, number];
  to?: [number, number];
  fill?: Rgba | null;
  stroke?: Rgba | null;
  strokeWidth?: number;
  /** A dashed stroke's pattern, in pixels (dash, gap): on then off, as 2d-core's stroke reads it. */
  dash?: number[];
}

export const isShapeKind = (v: unknown): v is ShapeKind => (SHAPE_KINDS as readonly unknown[]).includes(v);

/** A box from two corners, whichever way it was dragged. */
export function boxOf(a: { x: number; y: number }, b: { x: number; y: number }) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

export function shapePath(p: ShapeParams): Path {
  const x = p.x ?? 0, y = p.y ?? 0, w = p.w ?? 0, h = p.h ?? 0;
  switch (p.shape) {
    case "rect":
      return pathFromRect({ x, y, width: w, height: h });
    case "ellipse":
      return pathFromEllipse(x + w / 2, y + h / 2, w / 2, h / 2);
    case "polygon": {
      const n = Math.max(3, Math.round(p.sides ?? 5));
      const pts = Array.from({ length: n }, (_, k) => {
        const a = -Math.PI / 2 + (2 * Math.PI * k) / n;
        return { x: x + w / 2 + (w / 2) * Math.cos(a), y: y + h / 2 + (h / 2) * Math.sin(a) };
      });
      return pathFromPolygon(pts, true);
    }
    case "line": {
      const [fx, fy] = p.from ?? [0, 0], [tx, ty] = p.to ?? [0, 0];
      return pathFromPolygon([{ x: fx, y: fy }, { x: tx, y: ty }], false);
    }
  }
}

/** The shape as a scene the composition rasterises at the render's own scale. */
export function shapeScene(id: string, p: ShapeParams, doc: { width: number; height: number }): Scene2D {
  const line = p.shape === "line";
  const fill = !line && p.fill ? p.fill : null;
  const stroke = p.stroke ?? (line ? p.fill ?? null : null);
  const width = p.strokeWidth ?? (line ? 4 : 0);
  return {
    bounds: { x: 0, y: 0, width: doc.width, height: doc.height },
    unit: "px",
    nodes: [
      pathNode(`${id}:path`, shapePath(p), {
        ...(fill ? { fill: { kind: "solid", color: fill } } : {}),
        ...(stroke && width > 0
          ? {
              stroke: {
                paint: { kind: "solid", color: stroke },
                width,
                join: "miter",
                cap: line ? "round" : "butt",
                ...(p.dash?.length ? { dash: p.dash } : {}),
              },
            }
          : {}),
      }),
    ],
  };
}

/** The shape moved by (dx, dy) document pixels. */
export function shiftShape(p: ShapeParams, dx: number, dy: number): Partial<ShapeParams> {
  if (p.shape === "line") {
    const [fx, fy] = p.from ?? [0, 0], [tx, ty] = p.to ?? [0, 0];
    return { from: [fx + dx, fy + dy], to: [tx + dx, ty + dy] };
  }
  return { x: (p.x ?? 0) + dx, y: (p.y ?? 0) + dy };
}

/** Does a document point fall on the shape (its box, or near its line)? The Move tool's Auto-Select asks. */
export function hitsShape(p: ShapeParams, x: number, y: number): boolean {
  if (p.shape === "line") {
    const [fx, fy] = p.from ?? [0, 0], [tx, ty] = p.to ?? [0, 0];
    const vx = tx - fx, vy = ty - fy, len2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((x - fx) * vx + (y - fy) * vy) / len2));
    return Math.hypot(x - (fx + t * vx), y - (fy + t * vy)) <= Math.max(4, (p.strokeWidth ?? 4) / 2 + 2);
  }
  const x0 = p.x ?? 0, y0 = p.y ?? 0;
  return x >= x0 && y >= y0 && x <= x0 + (p.w ?? 0) && y <= y0 + (p.h ?? 0);
}
