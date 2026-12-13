/**
 * VALUE BOXES WHILE DRAWING: once a shape's first point is down, typing gives its size.
 *
 * Each draw tool names its boxes (a rectangle's width and height, a circle's diameter, a line's length and angle…). The
 * cursor still gives what is not typed: the side a rectangle opens to, the direction a circle's edge lies in. A typed
 * box that is a size becomes a dimension of the shape once it is placed, so what was typed stays what it is.
 *
 * Pure: the viewport keeps the boxes' text, reads them through the document's expressions, and asks this module where
 * the typed values put the shape's second point and which dimensions then hold them.
 */
import type { ConstraintKind, Sketch } from "@commandagi/3d-core/sketch/types";
import type { Vec2 } from "../../kernel/geom";

export type TypedTool = "line" | "rectangle" | "circle" | "polygon" | "slot";

export interface TypedBox {
  key: string;
  /** Its words, a key of `editors.3d-design.viewport.typed`. */
  label: string;
  /** An angle (typed in degrees) rather than a length. */
  angle?: boolean;
  /** A count (a polygon's sides): a value only, never a dimension. */
  count?: boolean;
}

const BOXES: Record<TypedTool, TypedBox[]> = {
  line: [{ key: "length", label: "length" }, { key: "angle", label: "angle", angle: true }],
  rectangle: [{ key: "width", label: "width" }, { key: "height", label: "height" }],
  circle: [{ key: "diameter", label: "diameter" }],
  polygon: [{ key: "diameter", label: "diameter" }, { key: "sides", label: "sides", count: true }],
  slot: [{ key: "length", label: "length" }, { key: "width", label: "width" }],
};

export const isTypedTool = (tool: string): tool is TypedTool => tool in BOXES;
export const typedBoxes = (tool: TypedTool): readonly TypedBox[] => BOXES[tool];

export type TypedValues = Partial<Record<string, number>>;

/**
 * Where the typed values put the shape's second point, from its first point `start` and the cursor `cursor`: a
 * rectangle's far corner, a circle's or a polygon's point on its circle, a line's or a slot's other end. Angles are in
 * radians here.
 */
export function typedEnd(tool: TypedTool, start: Vec2, cursor: Vec2, v: TypedValues): Vec2 {
  const dx = cursor[0] - start[0];
  const dy = cursor[1] - start[1];
  const dist = Math.hypot(dx, dy);
  const dir: Vec2 = dist > 1e-12 ? [dx / dist, dy / dist] : [1, 0];
  switch (tool) {
    case "rectangle": {
      const w = v.width ?? Math.abs(dx);
      const h = v.height ?? Math.abs(dy);
      return [start[0] + (dx < 0 ? -w : w), start[1] + (dy < 0 ? -h : h)];
    }
    case "circle":
    case "polygon": {
      const r = v.diameter != null ? v.diameter / 2 : dist;
      return [start[0] + dir[0] * r, start[1] + dir[1] * r];
    }
    case "line": {
      const len = v.length ?? dist;
      const a = v.angle ?? Math.atan2(dir[1], dir[0]);
      return [start[0] + Math.cos(a) * len, start[1] + Math.sin(a) * len];
    }
    case "slot": {
      const len = v.length ?? dist;
      return [start[0] + dir[0] * len, start[1] + dir[1] * len];
    }
  }
}

export interface TypedDimension {
  /** The box it holds. */
  box: string;
  kind: ConstraintKind;
  entities: string[];
  /** The value as typed, in stored units. */
  value: number;
}

/**
 * The dimensions that hold the typed sizes of the shape just placed. `added` is what placing it added to `sketch`
 * (segment ids in the order the tool inserts them). Entities are ordered so a signed distance reads positive, so the
 * typed (positive) value holds the shape where it was drawn instead of flipping it.
 */
export function typedDimensions(tool: TypedTool, sketch: Sketch, added: readonly string[], v: TypedValues): TypedDimension[] {
  const seg = (id: string | undefined) => (id ? sketch.segments[id] : undefined);
  const out: TypedDimension[] = [];
  const ordered = (a: string, b: string, axis: "x" | "y"): [string, string] => {
    const pa = sketch.points[a]!;
    const pb = sketch.points[b]!;
    // A signed distance is p1 - p2: the higher point first reads positive.
    return pa[axis] >= pb[axis] ? [a, b] : [b, a];
  };
  switch (tool) {
    case "rectangle": {
      const bottom = seg(added[0]);
      const side = seg(added[1]);
      if (v.width != null && bottom?.type === "line") out.push({ box: "width", kind: "horizontalDistance", entities: ordered(bottom.a, bottom.b, "x"), value: v.width });
      if (v.height != null && side?.type === "line") out.push({ box: "height", kind: "verticalDistance", entities: ordered(side.a, side.b, "y"), value: v.height });
      break;
    }
    case "circle": {
      const c = added.find((id) => seg(id)?.type === "circle");
      if (v.diameter != null && c) out.push({ box: "diameter", kind: "diameter", entities: [c], value: v.diameter });
      break;
    }
    case "polygon": {
      // The construction circle through the vertices: the polygon's across-corners size.
      const c = added.find((id) => seg(id)?.type === "circle");
      if (v.diameter != null && c) out.push({ box: "diameter", kind: "diameter", entities: [c], value: v.diameter });
      break;
    }
    case "line": {
      const l = seg(added.find((id) => seg(id)?.type === "line"));
      if (v.length != null && l?.type === "line") out.push({ box: "length", kind: "distance", entities: [l.a, l.b], value: v.length });
      break;
    }
    case "slot": {
      const arcs = added.filter((id) => seg(id)?.type === "arc");
      const centreline = added.find((id) => {
        const s = seg(id);
        return s?.type === "line" && s.construction && arcs.some((a) => (seg(a) as { center: string }).center === s.a);
      });
      const cl = seg(centreline);
      if (v.length != null && cl?.type === "line") out.push({ box: "length", kind: "distance", entities: [cl.a, cl.b], value: v.length });
      if (v.width != null && arcs[0]) out.push({ box: "width", kind: "diameter", entities: [arcs[0]], value: v.width });
      break;
    }
  }
  return out;
}

/** A line's typed angle as a constraint of its own: 0° or 180° is horizontal, ±90° vertical; any other is a value only. */
export function typedAxis(angle: number | undefined): "horizontal" | "vertical" | null {
  if (angle == null) return null;
  const turns = (((angle / Math.PI) % 1) + 1) % 1;
  if (Math.abs(turns) < 1e-9 || Math.abs(turns - 1) < 1e-9) return "horizontal";
  if (Math.abs(turns - 0.5) < 1e-9) return "vertical";
  return null;
}
