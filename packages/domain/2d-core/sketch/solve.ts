/**
 * THE SOLVE MAPPING — the ONE place a sketch becomes solver primitives. The numerics are a PORT.
 *
 * Decided 2026-09-11 (notes/decisions/2026-09-11-a-sketch-is-a-graphics-document-and-only-the-solver-
 * numerics-are-a-port.md; work item S4). This is the typed port of app-3d-design's
 * `ui/model/sketch/solver.ts`, which was `@ts-nocheck` and was the only thing that decided what a
 * constraint MEANS in solver terms — which entities, which primitive, what unit. Left in a 3D applet,
 * a second 2D consumer would have written a second mapping.
 *
 * ── THE BACKEND IS INJECTED, EXACTLY AS `geometry/boolean.ts` INJECTS A POLYGON KERNEL ─────────────
 *
 * `ConstraintBackend` is a primitive interface: points, lines, circles, arcs, ellipses, the constraint
 * primitives, `solve`, and read-back. FreeCAD's PlaneGCS implements it OUTSIDE this package
 * (`app-3d-design/src/ui/kernel/gcs/impl.ts`), as a WASM build that `packages/domain/2d-core` must never
 * import — its one runtime dependency is what lets one build run in the browser, the api Worker, a
 * Lambda and the agent tools (`scripts/check-graphics-boundary.mjs` names `planegcs` a violation).
 * No backend, no solve. There is deliberately NO portable second solver: the route-scoped Gauss–Newton
 * in `../geometry/derived.ts` stays route-scoped, because two general solvers disagree about
 * convergence and degenerate cases, and the disagreement shows up as a sketch that solves in one place
 * and not another.
 *
 * ── BEHAVIOUR IS TODAY'S, WITH ONE ADDITION: WHAT WAS SKIPPED IS NOW SAID ─────────────────────────
 *
 * The primitives sent, their order, the fixed flags and the write-back are exactly what solver.ts did,
 * so a solve's OUTCOME is unchanged. Where solver.ts silently skipped something — an order id with no
 * record, a segment naming a missing point, a constraint whose operand does not resolve or whose
 * dimension is missing — the same thing is still skipped and is now listed in `unresolved`, so a
 * sketch cannot claim a constraint it does not have without anyone being able to tell. A backend that
 * THROWS (PlaneGCS does, on an operand pair it cannot express) still throws, as before.
 *
 * Two things are intentionally NOT sent:
 *   - SPLINES. A spline's points are ordinary free points; the curve itself is not constrained
 *     (PlaneGCS constrains a B-spline only at its knots, which the model does not expose). Listed in
 *     `unconstrainedSplines`, and the constraint palette refuses them as operands.
 *   - REFERENCE constraints (driven dimensions). Listed in `driven`.
 */

import { constraintKind } from "../geometry/constraints.js";
import type { Sketch, SketchConstraint, SketchId, SketchSegment, SketchSolveStatus } from "./model.js";
import { segmentPointIds } from "./model.js";
import { chamferDimensionCorner } from "./palette.js";

export type BackendGroup = number;
export type BackendEntity = number;
export type BackendConstraint = number;

export interface BackendSolveResult {
  status: SketchSolveStatus;
  /** Remaining degrees of freedom; negative when over-constrained. */
  dof: number;
  /**
   * The constraints the solver's diagnosis found CONFLICTING — mutually unsatisfiable — as the handles
   * this backend returned from `add*`. A backend lists every member of each conflicting set (PlaneGCS
   * does), so removing any one of them may resolve it. Empty when there is none.
   */
  conflicting: BackendConstraint[];
  /** Constraints that are satisfied and REDUNDANT: implied by the others, so removing one changes nothing. */
  redundant: BackendConstraint[];
}

/**
 * What a 2D constraint solver must provide. A plain object; nothing in `packages/domain/2d-core` imports one.
 * Handles are opaque numbers the backend hands out and takes back.
 */
export interface ConstraintBackend {
  /** Create a new constraint group — one solve's worth of entities and constraints. */
  createGroup(): BackendGroup;
  /** Free a constraint group. Called once per `solveSketch`, even when the solve throws. */
  freeGroup(group: BackendGroup): void;

  /** Add a 2D point. `fixed` pins it so the solver cannot move it. */
  addPoint2d(group: BackendGroup, x: number, y: number, fixed?: boolean): BackendEntity;
  /** The solved position of a point. */
  getPoint2d(point: BackendEntity): { x: number; y: number };

  addLine2d(group: BackendGroup, p1: BackendEntity, p2: BackendEntity): BackendEntity;
  addCircle2d(group: BackendGroup, center: BackendEntity, radius: number): BackendEntity;
  addArc2d(
    group: BackendGroup,
    center: BackendEntity,
    start: BackendEntity,
    end: BackendEntity,
  ): BackendEntity;
  /**
   * An ellipse as centre + FIRST FOCUS + minor radius — the sketch's own parameterization, so nothing
   * is decomposed on the way in. The major radius is derived: a = sqrt(|focus - centre|^2 + b^2).
   */
  addEllipse2d(
    group: BackendGroup,
    center: BackendEntity,
    focus: BackendEntity,
    minorRadius: number,
  ): BackendEntity;
  /** {@link addEllipse2d} plus CCW endpoints. */
  addArcOfEllipse2d(
    group: BackendGroup,
    center: BackendEntity,
    focus: BackendEntity,
    minorRadius: number,
    start: BackendEntity,
    end: BackendEntity,
  ): BackendEntity;

  addCoincident(group: BackendGroup, p1: BackendEntity, p2: BackendEntity): BackendConstraint;
  addHorizontal(group: BackendGroup, line: BackendEntity): BackendConstraint;
  addVertical(group: BackendGroup, line: BackendEntity): BackendConstraint;
  addParallel(group: BackendGroup, l1: BackendEntity, l2: BackendEntity): BackendConstraint;
  addPerpendicular(group: BackendGroup, l1: BackendEntity, l2: BackendEntity): BackendConstraint;
  /** Tangency between two curves. A backend that cannot express a pair must throw, not no-op. */
  addTangent(group: BackendGroup, e1: BackendEntity, e2: BackendEntity): BackendConstraint;
  /** Equal length (lines) or equal radius (curves). Unsupported pairs throw. */
  addEqual(group: BackendGroup, e1: BackendEntity, e2: BackendEntity): BackendConstraint;
  addPointOnLine(group: BackendGroup, pt: BackendEntity, line: BackendEntity): BackendConstraint;
  addMidpoint(group: BackendGroup, pt: BackendEntity, line: BackendEntity): BackendConstraint;
  addPointOnCircle(group: BackendGroup, pt: BackendEntity, circle: BackendEntity): BackendConstraint;
  /** Two points mirror across a line. */
  addSymmetric(
    group: BackendGroup,
    p1: BackendEntity,
    p2: BackendEntity,
    line: BackendEntity,
  ): BackendConstraint;
  addDistance(group: BackendGroup, p1: BackendEntity, p2: BackendEntity, distance: number): BackendConstraint;
  addHorizontalDistance(
    group: BackendGroup,
    p1: BackendEntity,
    p2: BackendEntity,
    distance: number,
  ): BackendConstraint;
  addVerticalDistance(
    group: BackendGroup,
    p1: BackendEntity,
    p2: BackendEntity,
    distance: number,
  ): BackendConstraint;
  /** Angle between two lines, in RADIANS (a backend converts if it wants degrees). */
  addAngle(group: BackendGroup, l1: BackendEntity, l2: BackendEntity, angleRad: number): BackendConstraint;
  /** A point's distance from a line's infinite extension (unsigned). */
  addPointLineDistance(group: BackendGroup, pt: BackendEntity, line: BackendEntity, distance: number): BackendConstraint;
  /** An arc's length along its circle. */
  addArcLength(group: BackendGroup, arc: BackendEntity, length: number): BackendConstraint;
  /** A line's direction, from its first point to its second, at an angle from the x axis, in RADIANS. */
  addLineAngle(group: BackendGroup, line: BackendEntity, angleRad: number): BackendConstraint;
  /** A circle's or an ARC's radius. Both are `circleLike`; a backend must accept either. */
  addRadius(group: BackendGroup, circle: BackendEntity, radius: number): BackendConstraint;
  /**
   * An ellipse's (or elliptical arc's) minor radius. No constraint kind sends it today; it is how
   * {@link sketchFreedom} HOLDS an ellipse's one scalar, exactly as it holds a circle's with `addRadius`.
   */
  addMinorRadius(group: BackendGroup, ellipse: BackendEntity, minorRadius: number): BackendConstraint;

  /** The solved radius of a circle or arc. */
  getRadius(entity: BackendEntity): number;
  /** The solved minor radius of an ellipse or elliptical arc. */
  getMinorRadius(entity: BackendEntity): number;

  solve(group: BackendGroup): BackendSolveResult;
}

/** Something `solveSketch` skipped, and why. Skipping is today's behaviour; saying so is new. */
export interface UnresolvedSketchEntity {
  id: SketchId;
  entity: "point" | "segment" | "constraint";
  reason: string;
}

export interface SketchSolveResult {
  status: SketchSolveStatus;
  dof: number;
  /** True if anything actually changed (positions/radii). */
  changed: boolean;
  /** What was not sent to the backend because it did not resolve. Empty on a well-formed sketch. */
  unresolved: UnresolvedSketchEntity[];
  /** Reference (driven) constraints: measured, never solved. */
  driven: SketchId[];
  /** Spline segments, whose curves the solver does not constrain (their points are still solved). */
  unconstrainedSplines: SketchId[];
  /**
   * Constraint ids the backend's diagnosis found CONFLICTING: no position satisfies them all. Every
   * member of each conflicting set is listed, so deleting (or making `reference`) any one may resolve it.
   */
  conflicting: SketchId[];
  /** Constraint ids that are REDUNDANT: implied by the rest, so deleting one changes no geometry. */
  redundant: SketchId[];
}

export interface SolveSketchOptions {
  /**
   * Points the solver must hold still IN ADDITION to those marked `fixed` — the typed form of "a pin
   * resolves before the solve". app-3d-design passes its pinned points here, so the backend never
   * learns that a 3D model exists.
   */
  fixed?: ReadonlySet<SketchId>;
}

/**
 * Solve a sketch in place. Reads the current point positions and radii as the seed, applies every
 * driving constraint, then writes the solved values back onto `sketch` (points, radii, minor radii,
 * `solveStatus`, `dof`). Mutates `sketch`.
 */
export function solveSketch(
  sketch: Sketch,
  backend: ConstraintBackend,
  options: SolveSketchOptions = {},
): SketchSolveResult {
  const group = backend.createGroup();
  try {
    const built = buildProblem(sketch, backend, group, options.fixed, NO_HOLD);
    const res = backend.solve(group);

    let changed = false;
    for (const [id, h] of built.ptHandle) {
      const p = sketch.points[id];
      if (!p) continue;
      const sol = backend.getPoint2d(h);
      if (Math.abs(sol.x - p.x) > 1e-9 || Math.abs(sol.y - p.y) > 1e-9) changed = true;
      p.x = sol.x;
      p.y = sol.y;
    }
    for (const [id, h] of built.segHandle) {
      const s = sketch.segments[id];
      if (!s) continue;
      if (s.type === "circle" || s.type === "arc") {
        const r = backend.getRadius(h);
        if (Number.isFinite(r) && s.radius !== r) {
          s.radius = r;
          changed = true;
        }
      } else if (s.type === "ellipse" || s.type === "ellipseArc") {
        // Only the minor radius comes back as a scalar. The major radius and the rotation are not
        // written back because they are not STORED — they derive from the centre and the focus, which
        // are points and were written back above.
        const r = backend.getMinorRadius(h);
        if (Number.isFinite(r) && s.minorRadius !== r) {
          s.minorRadius = r;
          changed = true;
        }
      }
    }

    sketch.solveStatus = res.status;
    sketch.dof = res.dof;
    return {
      status: res.status,
      dof: res.dof,
      changed,
      unresolved: built.unresolved,
      driven: built.driven,
      unconstrainedSplines: built.unconstrainedSplines,
      conflicting: idsOf(res.conflicting, built.constraintId),
      redundant: idsOf(res.redundant, built.constraintId),
    };
  } finally {
    backend.freeGroup(group);
  }
}

/* ── what "fully defined" means ─────────────────────────────────────────────────────────────────── */

export interface SketchFreedom {
  /** The sketch's own solve status and total remaining degrees of freedom. */
  status: SketchSolveStatus;
  dof: number;
  /**
   * Free degrees of freedom of each requested entity: how many independent ways ITS parameters (a
   * point's x and y; a segment's points plus its radius or minor radius) can still move while every
   * constraint holds. `0` is "fully defined". Absent when the sketch is inconsistent or
   * over-constrained, where a count of free directions has no meaning — `conflicting` is the answer.
   */
  free: Map<SketchId, number>;
  /** Constraint ids the diagnosis found conflicting (see {@link SketchSolveResult.conflicting}). */
  conflicting: SketchId[];
  redundant: SketchId[];
}

export interface SketchFreedomOptions extends SolveSketchOptions {
  /** Point and segment ids to measure. Default: every point and every segment, in order. */
  entities?: readonly SketchId[];
}

/**
 * WHAT "FULLY DEFINED" MEANS, per entity. Does not mutate `sketch`; run it on a SOLVED sketch.
 *
 * An entity's free DOF is `dof(sketch) - dof(sketch with that entity's parameters held where they
 * are)`: the dimension of the directions the solution can still move in, projected onto that entity.
 * It needs nothing from the backend beyond `dof` — which a rank-based solver reports correctly in the
 * presence of redundancy, because holding an already-determined parameter adds a redundant equation
 * and removes no freedom. That is why this is the definition rather than "count the constraints that
 * touch it", which is wrong for every entity fixed indirectly (a point at the end of a dimensioned,
 * horizontal line from a fixed point touches no constraint of its own and has zero freedom).
 *
 * Cost: one backend build and solve per entity, plus one. The editor asks for its SELECTION, not the
 * whole sketch, on every change.
 */
export function sketchFreedom(
  sketch: Sketch,
  backend: ConstraintBackend,
  options: SketchFreedomOptions = {},
): SketchFreedom {
  const base = diagnose(sketch, backend, options.fixed, NO_HOLD);
  const free = new Map<SketchId, number>();
  const out: SketchFreedom = {
    status: base.status,
    dof: base.dof,
    free,
    conflicting: base.conflicting,
    redundant: base.redundant,
  };
  if (base.status === "inconsistent" || base.status === "over" || base.dof < 0) return out;
  const ids = options.entities ?? [...sketch.pointOrder, ...sketch.segmentOrder];
  for (const id of ids) {
    const hold = holdFor(sketch, id);
    if (!hold) continue;
    // A sketch with no freedom at all has none anywhere; skip the solves.
    if (base.dof === 0) {
      free.set(id, 0);
      continue;
    }
    const held = diagnose(sketch, backend, options.fixed, hold);
    free.set(id, Math.max(0, base.dof - held.dof));
  }
  return out;
}

/** What holding one entity means: its points, and the one scalar it stores. `null` for an unknown id. */
function holdFor(sketch: Sketch, id: SketchId): Hold | null {
  if (sketch.points[id]) return { points: new Set([id]), scalars: new Set() };
  const seg = sketch.segments[id];
  if (!seg) return null;
  const scalars = new Set<SketchId>();
  if (seg.type === "circle" || seg.type === "arc" || seg.type === "ellipse" || seg.type === "ellipseArc") {
    scalars.add(id);
  }
  return { points: new Set(segmentPointIds(seg)), scalars };
}

function diagnose(
  sketch: Sketch,
  backend: ConstraintBackend,
  fixed: ReadonlySet<SketchId> | undefined,
  hold: Hold,
): { status: SketchSolveStatus; dof: number; conflicting: SketchId[]; redundant: SketchId[] } {
  const group = backend.createGroup();
  try {
    const built = buildProblem(sketch, backend, group, fixed, hold);
    const res = backend.solve(group);
    return {
      status: res.status,
      dof: res.dof,
      conflicting: idsOf(res.conflicting, built.constraintId),
      redundant: idsOf(res.redundant, built.constraintId),
    };
  } finally {
    backend.freeGroup(group);
  }
}

/* ── building one backend problem ──────────────────────────────────────────────────────────────── */

interface Hold {
  /** Points added as fixed. */
  points: ReadonlySet<SketchId>;
  /** Segments whose radius / minor radius is held at its current value. */
  scalars: ReadonlySet<SketchId>;
}

const NO_HOLD: Hold = { points: new Set(), scalars: new Set() };

interface BuiltProblem {
  ptHandle: Map<SketchId, BackendEntity>;
  segHandle: Map<SketchId, BackendEntity>;
  /** Backend constraint handle → the sketch constraint it came from. Holds are not in it. */
  constraintId: Map<BackendConstraint, SketchId>;
  unresolved: UnresolvedSketchEntity[];
  driven: SketchId[];
  unconstrainedSplines: SketchId[];
}

function idsOf(handles: readonly BackendConstraint[], byHandle: ReadonlyMap<BackendConstraint, SketchId>): SketchId[] {
  const out: SketchId[] = [];
  for (const h of handles) {
    const id = byHandle.get(h);
    if (id !== undefined && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Send a whole sketch to `group`: every point (fixed if marked, in `fixed`, or held), every segment,
 * every driving constraint, then the holds. The one sequence both {@link solveSketch} and
 * {@link sketchFreedom} use, so the two can never disagree about what the sketch IS.
 */
function buildProblem(
  sketch: Sketch,
  backend: ConstraintBackend,
  group: BackendGroup,
  fixedSet: ReadonlySet<SketchId> | undefined,
  hold: Hold,
): BuiltProblem {
  const unresolved: UnresolvedSketchEntity[] = [];
  const driven: SketchId[] = [];
  const unconstrainedSplines: SketchId[] = [];
  const ptHandle = new Map<SketchId, BackendEntity>();
  const segHandle = new Map<SketchId, BackendEntity>();
  const constraintId = new Map<BackendConstraint, SketchId>();

  for (const id of sketch.pointOrder) {
    const p = sketch.points[id];
    if (!p) {
      unresolved.push({ id, entity: "point", reason: "listed in pointOrder but has no record" });
      continue;
    }
    ptHandle.set(id, backend.addPoint2d(group, p.x, p.y, !!p.fixed || !!fixedSet?.has(id) || hold.points.has(id)));
  }

  const missing = (segId: SketchId, ids: readonly SketchId[]): boolean => {
    const absent = ids.filter((pid) => !ptHandle.has(pid));
    if (absent.length === 0) return false;
    unresolved.push({
      id: segId,
      entity: "segment",
      reason: `references point(s) the solver does not have: ${absent.join(", ")}`,
    });
    return true;
  };

  for (const id of sketch.segmentOrder) {
    const s = sketch.segments[id];
    if (!s) {
      unresolved.push({ id, entity: "segment", reason: "listed in segmentOrder but has no record" });
      continue;
    }
    switch (s.type) {
      case "line": {
        if (missing(id, [s.a, s.b])) break;
        segHandle.set(id, backend.addLine2d(group, ptHandle.get(s.a)!, ptHandle.get(s.b)!));
        break;
      }
      case "circle": {
        if (missing(id, [s.center])) break;
        segHandle.set(id, backend.addCircle2d(group, ptHandle.get(s.center)!, s.radius));
        break;
      }
      case "arc": {
        if (missing(id, [s.center, s.start, s.end])) break;
        segHandle.set(
          id,
          backend.addArc2d(group, ptHandle.get(s.center)!, ptHandle.get(s.start)!, ptHandle.get(s.end)!),
        );
        break;
      }
      case "ellipse": {
        // The FOCUS is an ordinary sketch point, so it is already a handle and is constrainable like
        // any other — the reason the model stores an ellipse this way rather than as a radius + angle.
        if (missing(id, [s.center, s.focus])) break;
        segHandle.set(
          id,
          backend.addEllipse2d(group, ptHandle.get(s.center)!, ptHandle.get(s.focus)!, s.minorRadius),
        );
        break;
      }
      case "ellipseArc": {
        if (missing(id, [s.center, s.focus, s.start, s.end])) break;
        segHandle.set(
          id,
          backend.addArcOfEllipse2d(
            group,
            ptHandle.get(s.center)!,
            ptHandle.get(s.focus)!,
            s.minorRadius,
            ptHandle.get(s.start)!,
            ptHandle.get(s.end)!,
          ),
        );
        break;
      }
      case "spline":
        // Control points are free points (already added); the curve is not constrained.
        unconstrainedSplines.push(id);
        break;
    }
  }

  for (const id of sketch.constraintOrder) {
    const c = sketch.constraints[id];
    if (!c) {
      unresolved.push({ id, entity: "constraint", reason: "listed in constraintOrder but has no record" });
      continue;
    }
    if (c.reference) {
      driven.push(id);
      continue;
    }
    const sent = applyConstraint(backend, group, c, ptHandle, segHandle, sketch);
    if (typeof sent === "string") unresolved.push({ id, entity: "constraint", reason: sent });
    else for (const h of Array.isArray(sent) ? sent : [sent]) constraintId.set(h, id);
  }

  for (const id of hold.scalars) {
    const s = sketch.segments[id];
    const h = segHandle.get(id);
    if (!s || h === undefined) continue;
    if (s.type === "circle" || s.type === "arc") backend.addRadius(group, h, currentRadius(sketch, s));
    else if (s.type === "ellipse" || s.type === "ellipseArc") backend.addMinorRadius(group, h, s.minorRadius);
  }

  return { ptHandle, segHandle, constraintId, unresolved, driven, unconstrainedSplines };
}

/**
 * The radius a hold pins a circle or arc at. An arc's radius IS |start - centre| (the stored `radius`
 * is a seed the solver overwrites), so an arc is held where it is drawn.
 */
function currentRadius(sketch: Sketch, s: Extract<SketchSegment, { type: "circle" | "arc" }>): number {
  if (s.type === "circle") return s.radius;
  const c = sketch.points[s.center];
  const a = sketch.points[s.start];
  return c && a ? Math.hypot(a.x - c.x, a.y - c.y) : s.radius;
}

/**
 * Send one constraint to the backend. Returns the backend's handle, or why it was NOT sent.
 *
 * Operand positions resolve by the kind's declared operand types (`point` → a point handle, anything
 * else → a segment handle), which is exactly the point/segment split solver.ts's switch spelled out by
 * hand. The segment SUBTYPE is not checked here: a mismatch reaches the backend, which throws, as it
 * always did — `sketchProblems` is where a mismatch is reported without a solver.
 */
function applyConstraint(
  backend: ConstraintBackend,
  group: BackendGroup,
  c: SketchConstraint,
  pt: ReadonlyMap<SketchId, BackendEntity>,
  seg: ReadonlyMap<SketchId, BackendEntity>,
  sketch: Sketch,
): BackendConstraint | BackendConstraint[] | string {
  const def = constraintKind(c.kind);
  if (!def) return `unknown constraint kind "${String(c.kind)}"`;
  // A conic's rho is its middle pole's weight, which no backend moves: it is held by writing it, and nothing is sent.
  if (c.kind === "conicRho") {
    const g = sketch.segments[c.entities[0]!];
    if (g?.type !== "spline" || g.nurbs?.degree !== 2 || g.points.length !== 3) return "rho is a conic's: a rational quadratic spline of three poles";
    const v = c.value;
    if (v == null || !(v > 0 && v < 1)) return "rho is between 0 and 1";
    g.nurbs = { ...g.nurbs, weights: [1, v / (1 - v), 1] };
    return [];
  }
  const handles: BackendEntity[] = [];
  for (let i = 0; i < def.operands.length; i++) {
    const id = c.entities[i];
    const isPoint = def.operands[i] === "point";
    const h = id === undefined ? undefined : (isPoint ? pt : seg).get(id);
    if (h === undefined) {
      return id === undefined
        ? `operand ${i + 1} (${def.operands[i]}) is missing`
        : `operand ${i + 1} (${def.operands[i]}) "${id}" is not a ${isPoint ? "point" : "segment"} the solver has`;
    }
    handles.push(h);
  }
  if (def.value !== null && c.value == null) return `dimensional constraint has no value`;
  const [a, b, d] = handles as [BackendEntity, BackendEntity, BackendEntity];
  const v = c.value!;
  switch (c.kind) {
    case "coincident":
      return backend.addCoincident(group, a, b);
    case "horizontal":
      return backend.addHorizontal(group, a);
    case "vertical":
      return backend.addVertical(group, a);
    case "parallel":
      return backend.addParallel(group, a, b);
    case "perpendicular":
      return backend.addPerpendicular(group, a, b);
    case "tangent":
      return backend.addTangent(group, a, b);
    case "equal":
      return backend.addEqual(group, a, b);
    case "pointOnLine":
      return backend.addPointOnLine(group, a, b);
    case "midpoint":
      return backend.addMidpoint(group, a, b);
    case "pointOnCircle":
      return backend.addPointOnCircle(group, a, b);
    case "symmetric":
      return backend.addSymmetric(group, a, b, d);
    case "distance":
      return backend.addDistance(group, a, b, v);
    case "horizontalDistance":
      return backend.addHorizontalDistance(group, a, b, v);
    case "verticalDistance":
      return backend.addVerticalDistance(group, a, b, v);
    case "angle":
      return backend.addAngle(group, a, b, v);
    case "radius":
      return backend.addRadius(group, a, v);
    // The three below are compositions of the primitives above, so no backend learns a new primitive. Each
    // backend handle maps back to the one constraint, so a conflict in either half names it.
    case "diameter":
      return backend.addRadius(group, a, v / 2);
    case "pointLineDistance":
      return backend.addPointLineDistance(group, a, b, Math.abs(v));
    case "arcLength":
      return backend.addArcLength(group, a, v);
    case "ordinateX":
      return backend.addHorizontalDistance(group, a, b, v);
    case "ordinateY":
      return backend.addVerticalDistance(group, a, b, v);
    case "axisAngle":
      return backend.addLineAngle(group, a, v);
    case "chamferDistance": {
      // The corner the chamfer cut off is no point of the sketch: a point of the solve's own, held on both lines beside
      // the chamfer, the stated distance from where the chamfer starts (net one freedom taken, as any dimension).
      const at = chamferDimensionCorner(sketch, c.entities[0], c.entities[1]);
      if (!at) return "a chamfer dimension takes a chamfer's line and a line it joins, with a line at its other end that is not parallel to it";
      const start = pt.get(at.startId);
      const other = seg.get(at.other);
      if (start === undefined || other === undefined) return "the chamfer's corner lines are not segments the solver has";
      const corner = backend.addPoint2d(group, at.corner.x, at.corner.y);
      return [backend.addPointOnLine(group, corner, b), backend.addPointOnLine(group, corner, other), backend.addDistance(group, start, corner, v)];
    }
    case "concentric": {
      const ca = centreOf(sketch, c.entities[0]!);
      const cb = centreOf(sketch, c.entities[1]!);
      const ha = ca === null ? undefined : pt.get(ca);
      const hb = cb === null ? undefined : pt.get(cb);
      if (ha === undefined || hb === undefined) return "a circle's centre is not a point the solver has";
      return backend.addCoincident(group, ha, hb);
    }
    case "collinear": {
      const other = sketch.segments[c.entities[1]!];
      const p = other?.type === "line" ? pt.get(other.a) : undefined;
      if (p === undefined) return "the second line's start is not a point the solver has";
      return [backend.addParallel(group, a, b), backend.addPointOnLine(group, p, a)];
    }
  }
}

function centreOf(sketch: Sketch, id: SketchId): SketchId | null {
  const s = sketch.segments[id];
  return s && (s.type === "circle" || s.type === "arc") ? s.center : null;
}
