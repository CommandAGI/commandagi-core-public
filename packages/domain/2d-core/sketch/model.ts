/**
 * THE SKETCH DOCUMENT — a constrained 2D drawing, defined in the substrate.
 *
 * Decided 2026-09-11 (notes/decisions/2026-09-11-a-sketch-is-a-graphics-document-and-only-the-solver-
 * numerics-are-a-port.md; `docs/platform/GEOMETRY_2D_OPS.md` § "The sketch", work item S3). Until then
 * the sketch lived entirely in `app-3d-design`, so no other 2D surface could hold a constrained drawing.
 *
 * Geometry lives in the sketch's own plane coordinates. POINTS are the only positional degrees of
 * freedom; segments reference points by id; circle/arc radii and an ellipse's minor radius are the
 * only scalar unknowns. A solver (`./solve.ts`, through an injected `ConstraintBackend`) moves points
 * and those radii to satisfy constraints, and writes the result back into this same object.
 *
 * THE FIELD NAMES ARE THE 3D DOCUMENT'S VOCABULARY: a `.3d.tsx` writes a sketch's points, segments and
 * constraints with exactly these names (`3d-core/sketchInGraphics.test.ts` holds that on seed documents).
 * Rename one and every saved sketch changes meaning.
 *
 * WHAT IS NOT HERE, ON PURPOSE. A pin (a point derived from a 3D solid) and a projection (a 3D edge
 * flattened into the plane) are 3D facts: they name b-rep topology. app-3d-design EXTENDS these types
 * with them, resolves them BEFORE a solve, and hands the result to `solveSketch` as its `fixed` set.
 */

import type { ConstraintKind } from "../geometry/constraints.js";
import { constraintKind, operandAccepts, segmentPairAccepted } from "../geometry/constraints.js";
import type { NurbsSpec } from "../geometry/curves/nurbs.js";
import { nurbsProblem } from "../geometry/curves/nurbs.js";

export type { ConstraintKind } from "../geometry/constraints.js";

/** An entity id, unique within its sketch. */
export type SketchId = string;

export interface SketchPoint {
  id: SketchId;
  x: number;
  y: number;
  /** Construction point (not part of profile geometry). */
  construction?: boolean;
  /** Held in place by the solver. */
  fixed?: boolean;
  /**
   * Set when this point was GENERATED from something outside the sketch (in app-3d-design, a
   * projection of a model edge). How a regenerator finds its own previous output to replace, and how a
   * UI tells "you drew this" from "the model did". Absent on everything the user authored.
   */
  from?: SketchId;
}

/** See {@link SketchPoint.from}. Carried by segments as well as points. */
export type DerivedFrom = {
  from?: SketchId;
  /** The segment this one is a piece of, when a split cut it from that segment: a region's reference keeps naming the source. */
  of?: SketchId;
};

/** The NURBS half of a spline segment. See `NurbsSpec` in `../geometry/curves/nurbs.ts`. */
export type SketchNurbs = NurbsSpec;

export type SketchSegment =
  | ({ id: SketchId; type: "line"; a: SketchId; b: SketchId; construction?: boolean } & DerivedFrom)
  | ({
      id: SketchId;
      type: "circle";
      center: SketchId;
      radius: number;
      construction?: boolean;
    } & DerivedFrom)
  | ({
      id: SketchId;
      type: "arc";
      center: SketchId;
      start: SketchId;
      end: SketchId;
      /** radius is a solver variable seeded from the points. */
      radius: number;
      construction?: boolean;
    } & DerivedFrom)
  | ({
      id: SketchId;
      type: "spline";
      /**
       * The curve's points. WHAT they are depends on `nurbs`: without it they are points the curve
       * passes THROUGH (interpolated with Catmull-Rom, `../geometry/curves/spline.ts`); with it they are
       * the control polygon, and a clamped NURBS touches only the first and the last of them.
       */
      points: SketchId[];
      closed?: boolean;
      construction?: boolean;
      /**
       * A TRUE NURBS definition. Absent means the historical Catmull-Rom interpolant — which has no
       * degree, no knot vector and no weights, so it can approximate a conic and never be one.
       */
      nurbs?: SketchNurbs;
    } & DerivedFrom)
  | ({
      id: SketchId;
      type: "ellipse";
      center: SketchId;
      /**
       * The first FOCUS, as a real sketch point.
       *
       * This is the FreeCAD/PlaneGCS parameterization and it is used here so the model and the solver
       * spell the ellipse the same way. The alternative — storing major radius and a rotation angle —
       * reads more naturally and cannot be constrained: the solver's degrees of freedom are points, so
       * an angle stored outside the point set is a variable nothing can put a constraint on, and it
       * has to be decomposed back into a focus on every solve anyway.
       *
       * Everything else is derived (`ellipseFrame` in `../geometry/curves/ellipse.ts`). A focus at the
       * centre is a circle, which is exactly what the geometry says.
       */
      focus: SketchId;
      /** Minor radius — the one scalar degree of freedom, like a circle's radius. */
      minorRadius: number;
      construction?: boolean;
    } & DerivedFrom)
  | ({
      id: SketchId;
      type: "ellipseArc";
      center: SketchId;
      /** See the `ellipse` member. */
      focus: SketchId;
      minorRadius: number;
      /** Endpoints, CCW from `start` to `end`, exactly as an `arc` names them. */
      start: SketchId;
      end: SketchId;
      construction?: boolean;
    } & DerivedFrom);

export type SketchSegmentType = SketchSegment["type"];

/**
 * A constraint references entities by id. `entities` holds point/segment ids in the order the kind's
 * `operands` declare (`../geometry/constraints.ts`); `value` holds the dimension for dimensional kinds
 * (distance in the sketch's length unit, angle in radians, radius in the length unit).
 */
export interface SketchConstraint {
  id: SketchId;
  kind: ConstraintKind;
  entities: SketchId[];
  value?: number;
  /**
   * A DRIVEN (reference) dimension: measured from the geometry and shown, never solved. Only a
   * dimensional kind can be one. `solveSketch` does not send it to the backend and lists it in the
   * result's `driven`; absent (the default, and every sketch written before 2026-09-11) means driving.
   */
  reference?: boolean;
}

export type SketchSolveStatus = "ok" | "over" | "under" | "inconsistent";

export interface Sketch {
  points: Record<SketchId, SketchPoint>;
  segments: Record<SketchId, SketchSegment>;
  constraints: Record<SketchId, SketchConstraint>;
  pointOrder: SketchId[];
  segmentOrder: SketchId[];
  constraintOrder: SketchId[];
  /** Last solve result, populated by the solver. */
  solveStatus?: SketchSolveStatus;
  /** Remaining degrees of freedom reported by the last solve. */
  dof?: number;
}

/** A sketch with nothing in it. Key order is the serialized order; keep it. */
export function emptySketch(): Sketch {
  return {
    points: {},
    segments: {},
    constraints: {},
    pointOrder: [],
    segmentOrder: [],
    constraintOrder: [],
  };
}

/** The point ids a segment references, in field order. */
export function segmentPointIds(seg: SketchSegment): SketchId[] {
  switch (seg.type) {
    case "line":
      return [seg.a, seg.b];
    case "circle":
      return [seg.center];
    case "arc":
      return [seg.center, seg.start, seg.end];
    case "spline":
      return [...seg.points];
    case "ellipse":
      return [seg.center, seg.focus];
    case "ellipseArc":
      return [seg.center, seg.focus, seg.start, seg.end];
  }
}

/**
 * Everything structurally wrong with a sketch, as sentences. `[]` means well-formed.
 *
 * STRUCTURE, not solvability: dangling ids, order arrays that disagree with their records, a
 * constraint whose operands do not match its kind's declared operand types, a dimensional constraint
 * without a finite value, a `reference` flag on a kind with nothing to measure, an invalid NURBS. None
 * of these needs a solver to find, and every one of them otherwise reaches a WASM boundary and comes
 * back as a crash or as a constraint the sketch claims and does not hold.
 */
export function sketchProblems(sketch: Sketch): string[] {
  const out: string[] = [];
  const checkOrder = (what: string, order: readonly SketchId[], record: Record<SketchId, { id: SketchId }>) => {
    const seen = new Set<SketchId>();
    for (const id of order) {
      if (seen.has(id)) out.push(`${what}Order lists "${id}" twice`);
      seen.add(id);
      if (!record[id]) out.push(`${what}Order lists "${id}", which has no record`);
    }
    for (const [key, rec] of Object.entries(record)) {
      if (rec.id !== key) out.push(`${what} record "${key}" carries id "${rec.id}"`);
      if (!seen.has(key)) out.push(`${what} "${key}" is missing from ${what}Order`);
    }
  };
  checkOrder("point", sketch.pointOrder, sketch.points);
  checkOrder("segment", sketch.segmentOrder, sketch.segments);
  checkOrder("constraint", sketch.constraintOrder, sketch.constraints);

  for (const seg of Object.values(sketch.segments)) {
    for (const pid of segmentPointIds(seg)) {
      if (!sketch.points[pid]) out.push(`segment "${seg.id}" (${seg.type}) references missing point "${pid}"`);
    }
    if (seg.type === "spline") {
      if (seg.points.length < 2) out.push(`spline "${seg.id}" has ${seg.points.length} point(s); it needs 2`);
      if (seg.nurbs) {
        const why = nurbsProblem(seg.nurbs, seg.points.length);
        if (why) out.push(`spline "${seg.id}": ${why}`);
      }
    }
  }

  for (const c of Object.values(sketch.constraints)) {
    const def = constraintKind(c.kind);
    if (!def) {
      out.push(`constraint "${c.id}" has unknown kind "${String(c.kind)}"`);
      continue;
    }
    if (c.entities.length !== def.arity) {
      out.push(`constraint "${c.id}" (${c.kind}) names ${c.entities.length} entities; it takes ${def.arity}`);
    }
    def.operands.forEach((operand, i) => {
      const id = c.entities[i];
      if (id === undefined) return;
      const pt = sketch.points[id];
      const seg = sketch.segments[id];
      const entity = pt ? ({ point: true } as const) : seg ? { segment: seg.type } : null;
      if (!entity) out.push(`constraint "${c.id}" (${c.kind}) operand ${i + 1} names missing entity "${id}"`);
      else if (!operandAccepts(operand, entity)) {
        const was = pt ? "a point" : `a ${seg!.type}`;
        out.push(`constraint "${c.id}" (${c.kind}) operand ${i + 1} must be ${operand}, and "${id}" is ${was}`);
      }
    });
    if (def.pairs && c.entities.length === 2) {
      const [x, y] = c.entities.map((id) => sketch.segments[id!]);
      if (x && y && !segmentPairAccepted(def, x.type, y.type)) {
        out.push(`constraint "${c.id}" (${c.kind}) is not defined between a ${x.type} and a ${y.type}`);
      }
    }
    if (def.value !== null && !(typeof c.value === "number" && Number.isFinite(c.value))) {
      out.push(`constraint "${c.id}" (${c.kind}) is dimensional and has no finite value`);
    }
    if (c.reference && def.value === null) {
      out.push(`constraint "${c.id}" (${c.kind}) is marked reference, and a geometric kind has nothing to measure`);
    }
  }
  return out;
}
