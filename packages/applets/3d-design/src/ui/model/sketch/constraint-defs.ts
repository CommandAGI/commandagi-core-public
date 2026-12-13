// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { ConstraintKind, Sketch } from "@commandagi/3d-core/sketch/types";
import { constraintKind, segmentPairAccepted } from "@commandagi/2d-core/geometry/constraints";

/**
 * Single source of truth for the sketch constraint palette: what each
 * constraint needs from the current selection, and the order the solver expects
 * its operands in (point-first for point/curve kinds, etc.). Both the store
 * (applying a constraint) and the HUD (enabling buttons) consume this.
 */

export interface ClassifiedSelection {
  pts: string[];
  segs: string[];
  lines: string[];
  curves: string[]; // circles + arcs — the two kinds that HAVE a radius
  /** The segment type of every id in `segs`, so a pair rule can be checked without the sketch. */
  segType: Record<string, string>;
  /** Each selected line's two end points, so a rule about lines that join can be checked without the sketch. */
  lineEnds: Record<string, [string, string]>;
  /**
   * Segments the solver can put a tangency or an equality on: line, circle, arc, ellipse.
   *
   * A SPLINE is not one of them — PlaneGCS constrains a B-spline only at its knots, which this sketch
   * model does not expose — and it used to reach the solver anyway, where it matched no branch and the
   * constraint was silently dropped. The palette now refuses it, so the failure is a disabled button
   * rather than a constraint the sketch says it has and does not.
   */
  constrainable: string[];
}

export interface ConstraintDef {
  kind: ConstraintKind;
  label: string;
  /** Unit for dimensional constraints; absent ⇒ geometric. */
  value?: "mm" | "deg" | "ratio";
  hint: string;
  /** Returns the ordered operand ids, or null if the selection doesn't fit. */
  operands: (s: ClassifiedSelection) => string[] | null;
}

export const CONSTRAINT_DEFS: ConstraintDef[] = [
  {
    kind: "coincident",
    label: "Coincident",
    hint: "2 points",
    operands: (s) => (s.pts.length >= 2 ? [s.pts[0], s.pts[1]] : null),
  },
  {
    kind: "horizontal",
    label: "Horizontal",
    hint: "1 line",
    operands: (s) => (s.lines.length >= 1 ? [s.lines[0]] : null),
  },
  {
    kind: "vertical",
    label: "Vertical",
    hint: "1 line",
    operands: (s) => (s.lines.length >= 1 ? [s.lines[0]] : null),
  },
  {
    kind: "parallel",
    label: "Parallel",
    hint: "2 lines",
    operands: (s) => (s.lines.length >= 2 ? [s.lines[0], s.lines[1]] : null),
  },
  {
    kind: "perpendicular",
    label: "Perpendicular",
    hint: "2 lines",
    operands: (s) => (s.lines.length >= 2 ? [s.lines[0], s.lines[1]] : null),
  },
  {
    kind: "tangent",
    label: "Tangent",
    hint: "line+curve or 2 curves",
    operands: (s) => admissiblePair("tangent", s),
  },
  {
    kind: "equal",
    label: "Equal",
    hint: "2 lines or 2 circles",
    operands: (s) => admissiblePair("equal", s),
  },
  {
    kind: "midpoint",
    label: "Midpoint",
    hint: "point + line",
    operands: (s) => (s.pts.length >= 1 && s.lines.length >= 1 ? [s.pts[0], s.lines[0]] : null),
  },
  {
    kind: "pointOnLine",
    label: "Point on line",
    hint: "point + line",
    operands: (s) => (s.pts.length >= 1 && s.lines.length >= 1 ? [s.pts[0], s.lines[0]] : null),
  },
  {
    kind: "pointOnCircle",
    label: "Point on circle",
    hint: "point + circle/arc",
    operands: (s) => (s.pts.length >= 1 && s.curves.length >= 1 ? [s.pts[0], s.curves[0]] : null),
  },
  {
    kind: "symmetric",
    label: "Symmetric",
    hint: "2 points + line",
    operands: (s) =>
      s.pts.length >= 2 && s.lines.length >= 1 ? [s.pts[0], s.pts[1], s.lines[0]] : null,
  },
  {
    kind: "distance",
    label: "Distance",
    value: "mm",
    hint: "2 points",
    operands: (s) => (s.pts.length >= 2 ? [s.pts[0], s.pts[1]] : null),
  },
  {
    kind: "horizontalDistance",
    label: "Horiz dist",
    value: "mm",
    hint: "2 points",
    operands: (s) => (s.pts.length >= 2 ? [s.pts[0], s.pts[1]] : null),
  },
  {
    kind: "verticalDistance",
    label: "Vert dist",
    value: "mm",
    hint: "2 points",
    operands: (s) => (s.pts.length >= 2 ? [s.pts[0], s.pts[1]] : null),
  },
  {
    kind: "angle",
    label: "Angle",
    value: "deg",
    hint: "2 lines",
    operands: (s) => (s.lines.length >= 2 ? [s.lines[0], s.lines[1]] : null),
  },
  {
    kind: "radius",
    label: "Radius",
    value: "mm",
    hint: "1 circle/arc",
    operands: (s) => (s.curves.length >= 1 ? [s.curves[0]] : null),
  },
  {
    kind: "diameter",
    label: "Diameter",
    value: "mm",
    hint: "1 circle/arc",
    operands: (s) => (s.curves.length >= 1 ? [s.curves[0]] : null),
  },
  {
    kind: "concentric",
    label: "Concentric",
    hint: "2 circles/arcs",
    operands: (s) => (s.curves.length >= 2 ? [s.curves[0], s.curves[1]] : null),
  },
  {
    kind: "collinear",
    label: "Collinear",
    hint: "2 lines",
    operands: (s) => (s.lines.length >= 2 ? [s.lines[0], s.lines[1]] : null),
  },
  {
    kind: "pointLineDistance",
    label: "Point to line",
    value: "mm",
    hint: "point + line",
    operands: (s) => (s.pts.length >= 1 && s.lines.length >= 1 ? [s.pts[0], s.lines[0]] : null),
  },
  {
    kind: "arcLength",
    label: "Arc length",
    value: "mm",
    hint: "1 arc",
    operands: (s) => {
      const arc = s.curves.find((id) => s.segType[id] === "arc");
      return arc ? [arc] : null;
    },
  },
  {
    kind: "conicRho",
    label: "Conic rho",
    value: "ratio",
    hint: "1 conic",
    operands: (s) => {
      const spline = s.segs.find((id) => s.segType[id] === "spline");
      return spline ? [spline] : null;
    },
  },
  {
    // The datum picked first, the point measured from it second: stored point first (graphics' ordinate operands).
    kind: "ordinateX",
    label: "Ordinate X",
    value: "mm",
    hint: "datum point, then a point",
    operands: (s) => (s.pts.length >= 2 ? [s.pts[1], s.pts[0]] : null),
  },
  {
    kind: "ordinateY",
    label: "Ordinate Y",
    value: "mm",
    hint: "datum point, then a point",
    operands: (s) => (s.pts.length >= 2 ? [s.pts[1], s.pts[0]] : null),
  },
  {
    kind: "axisAngle",
    label: "Angle to axis",
    value: "deg",
    hint: "1 line",
    operands: (s) => (s.lines.length >= 1 ? [s.lines[0]] : null),
  },
  {
    // The chamfer line, then a line it joins (they share a point); the solve finds the line at the chamfer's other end.
    kind: "chamferDistance",
    label: "Chamfer distance",
    value: "mm",
    hint: "chamfer + a line it joins",
    operands: (s) => {
      if (s.lines.length < 2) return null;
      const [c, l] = s.lines;
      const ends = (id) => s.lineEnds[id] ?? [];
      return ends(c).some((p) => ends(l).includes(p)) ? [c, l] : null;
    },
  },
];

const DEF_BY_KIND = new Map(CONSTRAINT_DEFS.map((d) => [d.kind, d]));

/**
 * The first two selected curves this kind is DEFINED between, or null.
 *
 * `curve, curve` admits a tangent between two lines and an equality between a line and a circle, and
 * PlaneGCS threw on both — failing the whole sketch solve from a button the palette enabled. Graphics'
 * kind declaration lists the pairs each kind means (`segmentPairAccepted`), measured against the real
 * solver; the palette offers exactly those.
 */
function admissiblePair(kind: ConstraintKind, s: ClassifiedSelection): string[] | null {
  const def = constraintKind(kind);
  if (!def || s.constrainable.length < 2) return null;
  const [a, b] = s.constrainable;
  return segmentPairAccepted(def, s.segType[a], s.segType[b]) ? [a, b] : null;
}

export function classifySelection(sketch: Sketch, selection: string[]): ClassifiedSelection {
  const pts = selection.filter((e) => sketch.points[e]);
  const segs = selection.filter((e) => sketch.segments[e]);
  const lines = segs.filter((e) => sketch.segments[e].type === "line");
  const curves = segs.filter(
    (e) => sketch.segments[e].type === "circle" || sketch.segments[e].type === "arc",
  );
  const constrainable = segs.filter((e) =>
    ["line", "circle", "arc", "ellipse", "ellipseArc"].includes(sketch.segments[e].type),
  );
  const segType = Object.fromEntries(segs.map((e) => [e, sketch.segments[e].type]));
  const lineEnds = Object.fromEntries(lines.map((e) => [e, [sketch.segments[e].a, sketch.segments[e].b]]));
  return { pts, segs, lines, curves, constrainable, segType, lineEnds };
}

export function constraintOperands(
  kind: ConstraintKind,
  sel: ClassifiedSelection,
): string[] | null {
  return DEF_BY_KIND.get(kind)?.operands(sel) ?? null;
}
