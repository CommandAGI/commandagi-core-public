/**
 * LIVE PROJECTIONS — model edges that keep following the model.
 *
 * The sketch ribbon's **Project** button used to copy a body's edges in as 2D geometry and write the
 * generated points `fixed: true`, with a comment saying they were "driven by the source body". They
 * were not: nothing re-derived them, so a projected circle sat frozen wherever the hole happened to be
 * at the moment the button was pressed — unable to follow the model AND unable to be dragged back.
 * The full argument, and the branch not taken, is in
 * docs/records/decisions/2026-08-18-projected-geometry-must-be-driven-or-not-frozen.md.
 *
 * This is the mechanism that makes the comment true, and it is the pin mechanism one level up: the
 * same RESOLVE-then-SOLVE split (model/sketch/external.ts), applied to whole entities instead of a
 * single point. PlaneGCS still never learns that geometry exists.
 *
 * ## Regeneration, and why the ids are computed rather than minted
 *
 * Each rebuild REPLACES a projection's output rather than patching it — patching would need to decide
 * what "the same entity" means across a topology change, and regeneration does not.
 *
 * But regeneration with fresh `newId()`s would silently destroy the feature's whole purpose. The point
 * of projected geometry is that you CONSTRAIN to it — dimension from that edge, make your circle
 * concentric with that hole — and a constraint references entities by id. Minting new ids every
 * rebuild would leave every one of those constraints pointing at entities that no longer exist, on the
 * very next rebuild, forever. So ids are derived from `(projectionId, role, index)`: stable as long as
 * the projection produces the same shape, which is the case that matters.
 *
 * When the source edge changes KIND — a line becomes an arc because someone filleted it — the roles
 * change and the old ids do not come back. Constraints referencing them are left in place rather than
 * pruned: `solveSketch` skips a constraint whose entities it cannot resolve (and lists it in the
 * result's `unresolved`), so the sketch still solves, and deleting a user's constraints as a side effect of a rebuild is a worse failure than
 * carrying a few inert ones. They become live again if the edge returns to its previous kind.
 */
import { V, pointToPlane, type Frame, type Vec2, type Vec3 } from "../../kernel/geom";
import type { EdgeGeometryData, OccApi } from "../../kernel/occ/api";
import type { Id } from "@commandagi/3d-core/ids";
import type { Sketch, SketchProjection, SketchSegment } from "@commandagi/3d-core/sketch/types";
import { resolveEdge, resolveFaceIndex } from "../topology";
import { SketchPinError, type PinBody } from "./external";
import { focusFor } from "./ellipse";
import type { SketchFixer } from "@commandagi/2d-core/sketch";
import type { SketchMount } from "../ops/build";

/**
 * PROJECTIONS AS A MOUNT FIXER (graphics' `SketchFixer`, S8). On a plane it always runs — even with
 * no projection left, because the sweep that removes a deleted projection's entities lives in
 * {@link resolveSketchProjections}. On an atlas it refuses a sketch that declares any: a projection
 * resolves through one plane's frame, and an atlas has none. The points it generates are the ones it
 * fixes.
 */
export function sketchProjectionFixer(
  sketchLabel: string,
  occ: OccApi,
  bodies: readonly PinBody[],
): SketchFixer<SketchMount, Sketch> {
  return {
    name: "projections",
    declaredIn: (sketch) => Object.keys(sketch.projections ?? {}).length > 0,
    refuses: (mount) =>
      mount.kind === "plane"
        ? null
        : `${sketchLabel} is mounted on the unwrapped domain "${mount.domain.id}" and declares ` +
          `projected geometry. A projection resolves through ONE plane's frame, and an atlas of ` +
          `curved charts has none`,
    apply: (sketch, mount) => {
      if (mount.kind === "plane") resolveSketchProjections(sketch, mount.frame, occ, bodies);
    },
    fixedBy: (sketch) => {
      const live = new Set(Object.keys(sketch.projections ?? {}));
      return sketch.pointOrder.filter((id) => {
        const from = sketch.points[id]?.from;
        return from !== undefined && live.has(from);
      });
    },
  };
}

/** How finely a skew or non-analytic curve is flattened. */
const CURVE_SAMPLES = 48;

/** Tolerance for "this circle's plane is parallel to the sketch plane", so it stays a circle. */
const COPLANAR_TOL = 1e-4;

/**
 * Deterministic entity ids, `<projection>.p<i>` and `<projection>.s<i>`. `newId` never puts a `.` in an id, so a
 * generated id can never collide with an authored one, and the prefix makes a generated entity identifiable in a
 * serialized document without consulting the projection table. The `.` is one the code writer takes in an id.
 */
const pointId = (projection: Id, index: number): Id => `${projection}.p${index}`;
const segmentId = (projection: Id, index: number): Id => `${projection}.s${index}`;

/**
 * Regenerate every live projection's 2D geometry from the current model. Mutates `sketch`.
 * Returns the number of segments produced.
 *
 * Throws {@link SketchPinError} when a projection's source edge can no longer be found — a projection
 * that has lost its edge is claiming to follow something that is gone, and holding the last copy would
 * reintroduce exactly the frozen-stale-geometry defect this exists to remove.
 */
export function resolveSketchProjections(
  sketch: Sketch,
  frame: Frame,
  occ: OccApi,
  bodies: readonly PinBody[],
): number {
  const order = sketch.projectionOrder ?? [];
  if (order.length === 0) {
    // Nothing to regenerate — but a document whose last projection was just deleted still has its
    // entities, so the sweep runs regardless of whether any projection remains.
    dropGenerated(sketch, () => true);
    return 0;
  }
  const live = new Set<Id>();
  const failures: string[] = [];
  let produced = 0;
  for (const projectionId of order) {
    const projection = sketch.projections?.[projectionId];
    if (!projection) continue;
    const counter = { point: 0, segment: 0 };
    if (projection.section) {
      try {
        for (const [geom, polyline] of sectionCurves(occ, bodies, projection, frame)) {
          produced += emit(sketch, frame, projection, geom, polyline, live, counter);
        }
      } catch (err) {
        failures.push(err instanceof Error ? err.message : String(err));
      }
      continue;
    }
    let geom: EdgeGeometryData | null = null;
    let polyline: Vec3[] | null = null;
    try {
      const found = findEdge(occ, bodies, projection);
      geom = occ.getEdgeGeometryData(found);
      polyline = geom.type === "line" ? null : occ.discretizeEdge(found, CURVE_SAMPLES);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
      continue;
    }
    produced += emit(sketch, frame, projection, geom, polyline, live, counter);
  }
  // Anything previously generated that this pass did not re-emit is gone: its projection was deleted,
  // or its source edge changed shape and now needs fewer entities.
  dropGenerated(sketch, (id) => !live.has(id));
  if (failures.length) throw new SketchPinError(failures.join("; "));
  return produced;
}

/**
 * Find the edge a projection follows.
 *
 * SEARCHED WITHIN THE PROJECTION'S OWN BODY FIRST, identified by feature lineage. An edge can only be
 * named by a geometric signature — unlike a body, it has no lineage of its own — so the match is a
 * nearest-signature search, and narrowing it to the body the projection came from is what stops a
 * moved solid's projection from silently binding to a similar edge on a DIFFERENT solid. Binding to
 * the wrong edge is far worse than not binding: it produces geometry that looks right.
 *
 * The remaining limitation is inherited, not introduced: `TopoRef` matching is distance-bounded
 * (`MATCH_THRESHOLD` in model/topology.ts), so a body that moves further than that in one edit loses
 * its projections — exactly as it loses its fillets and its "extrude up to face" today. It fails
 * loudly, which is the property that matters.
 */
function findEdge(occ: OccApi, bodies: readonly PinBody[], projection: SketchProjection): number {
  const ref = projection.ref;
  if (!ref) throw new SketchPinError(`projection${projection.label ? ` (${projection.label})` : ""} names no edge`);
  const own = projection.feature
    ? bodies.filter((b) => b.featureIds.includes(projection.feature!))
    : [];
  for (const group of [own, bodies]) {
    for (const b of group) {
      const e = resolveEdge(occ, b.shape, ref);
      if (e != null) return e;
    }
  }
  throw new SketchPinError(
    `projected edge${projection.label ? ` (${projection.label})` : ""} not found on any body — ` +
      `it moved further than a topology reference can follow, or the feature that built it is gone`,
  );
}

/**
 * The curves where the body that `projection.feature` built crosses the sketch plane, cut from the model now. Each
 * edge's geometry is read and its shape released before the next rebuild could see it.
 */
function sectionCurves(
  occ: OccApi,
  bodies: readonly PinBody[],
  projection: SketchProjection,
  frame: Frame,
): [EdgeGeometryData, Vec3[] | null][] {
  const own = projection.feature ? bodies.filter((b) => b.featureIds.includes(projection.feature!)) : [];
  if (own.length === 0) {
    throw new SketchPinError(
      `intersection${projection.label ? ` (${projection.label})` : ""} has no body: the feature that built it is gone`,
    );
  }
  // A face picked: only that face is cut, on the body that holds it (the first of the feature's bodies that does).
  const faceAt = projection.ref
    ? own.map((body) => ({ body, index: resolveFaceIndex(occ, body.shape, projection.ref!) })).find((b) => b.index !== null)
    : undefined;
  if (projection.ref && !faceAt) {
    throw new SketchPinError(
      `intersected face${projection.label ? ` (${projection.label})` : ""} not found — it moved further than a topology reference can follow, or the feature that built it is gone`,
    );
  }
  const read = (): [EdgeGeometryData, Vec3[] | null][] => {
    const out: [EdgeGeometryData, Vec3[] | null][] = [];
    for (const body of faceAt ? [faceAt.body] : own) {
      const cut = faceAt ? occ.getFaces(body.shape)[faceAt.index!]! : body.shape;
      const edges = occ.sectionEdges(cut, frame.origin, frame.n);
      try {
        for (const e of edges) {
          const geom = occ.getEdgeGeometryData(e);
          out.push([geom, geom.type === "line" ? null : occ.discretizeEdge(e, CURVE_SAMPLES)]);
        }
      } finally {
        // A kernel's section edges are shapes of its store; an observation's are handles of its table, which frees
        // nothing (its `freeShape` refuses by name).
        if (!occ.withTemporaryShapes)
          for (const e of edges)
            try {
              occ.freeShape(e);
            } catch {
              /* an observation's handle */
            }
      }
    }
    return out;
  };
  return occ.withTemporaryShapes ? occ.withTemporaryShapes(read) : read();
}

/**
 * Write one model curve's entities into the sketch under stable ids, recording which ids it owns. `counter` runs on
 * across the curves of one projection (a section emits many), so each id stays `(projection, index)`.
 */
function emit(
  sketch: Sketch,
  frame: Frame,
  projection: SketchProjection,
  geom: EdgeGeometryData,
  polyline: Vec3[] | null,
  live: Set<Id>,
  counter: { point: number; segment: number },
): number {
  const construction = projection.construction;

  const putPoint = (uv: Vec2): Id => {
    const id = pointId(projection.id, counter.point++);
    const existing = sketch.points[id];
    if (existing) {
      existing.x = uv[0];
      existing.y = uv[1];
      existing.construction = construction;
    } else {
      sketch.points[id] = {
        id,
        x: uv[0],
        y: uv[1],
        // Fixed AND `from`: the model places it, and the drag path refuses to move it rather than
        // letting it follow the cursor and snap back (the behaviour pins already fixed).
        fixed: true,
        construction,
        from: projection.id,
      };
      sketch.pointOrder.push(id);
    }
    live.add(id);
    return id;
  };

  const putSegment = (make: (id: Id) => SketchSegment): void => {
    const id = segmentId(projection.id, counter.segment++);
    const seg = make(id);
    if (!sketch.segments[id]) sketch.segmentOrder.push(id);
    sketch.segments[id] = seg;
    live.add(id);
  };

  const project = (p: Vec3): Vec2 => pointToPlane(frame, p);
  const parallelToPlane = (normal: Vec3): boolean =>
    Math.abs(Math.abs(V.dot(V.normalize(normal), frame.n)) - 1) <= COPLANAR_TOL;

  const flatten = (): number => {
    if (!polyline || polyline.length < 2) return 0;
    // A skew curve has no analytic 2D form on this plane, so it becomes a polyline — one spline
    // through the projected samples rather than N line segments, which keeps the entity count (and
    // therefore the id set) stable as the sampling resolution changes.
    const ids = polyline.map((p) => putPoint(project(p)));
    putSegment((id) => ({ id, type: "spline", points: ids, construction, from: projection.id }));
    return 1;
  };

  switch (geom.type) {
    case "line": {
      const a = putPoint(project(geom.start));
      const b = putPoint(project(geom.end));
      if (a === b) return 0;
      putSegment((id) => ({ id, type: "line", a, b, construction, from: projection.id }));
      return 1;
    }
    case "circle": {
      if (!parallelToPlane(geom.normal)) return flatten();
      const center = putPoint(project(geom.center));
      putSegment((id) => ({
        id,
        type: "circle",
        center,
        radius: geom.radius,
        construction,
        from: projection.id,
      }));
      return 1;
    }
    case "arc": {
      if (!parallelToPlane(geom.normal)) return flatten();
      const center = putPoint(project(geom.center));
      const start = putPoint(project(geom.start));
      const end = putPoint(project(geom.end));
      putSegment((id) => ({
        id,
        type: "arc",
        center,
        start,
        end,
        radius: geom.radius,
        construction,
        from: projection.id,
      }));
      return 1;
    }
    case "ellipse": {
      if (!parallelToPlane(geom.normal)) return flatten();
      // EXACT, not flattened. The kernel reports a conic; turning it into a polyline here would make a
      // projected hole in an angled boss a 65-sided polygon that the next extrude would inherit.
      const c2 = project(geom.center);
      const major2 = project(V.add(geom.center, V.scale(geom.majorAxis, geom.majorRadius)));
      const rotation = Math.atan2(major2[1] - c2[1], major2[0] - c2[0]);
      const focus2 = focusFor(c2, geom.majorRadius, geom.minorRadius, rotation);
      const center = putPoint(c2);
      const focus = putPoint(focus2);
      if (geom.closed) {
        putSegment((id) => ({
          id,
          type: "ellipse",
          center,
          focus,
          minorRadius: geom.minorRadius,
          construction,
          from: projection.id,
        }));
        return 1;
      }
      const start = putPoint(project(geom.start));
      const end = putPoint(project(geom.end));
      putSegment((id) => ({
        id,
        type: "ellipseArc",
        center,
        focus,
        minorRadius: geom.minorRadius,
        start,
        end,
        construction,
        from: projection.id,
      }));
      return 1;
    }
    case "spline": {
      // A planar NURBS projects EXACTLY: its poles lie in its own plane, so flattening them onto a
      // parallel sketch plane is an isometry, and degree/knots/weights are unchanged by it. That makes
      // this the one path by which an imported STEP curve reaches a sketch as the curve it is rather
      // than as a sample of it — which is only possible because `getEdgeGeometryData` now reports the
      // knots and the weights at all.
      if (!polesAreCoplanar(geom.poles, frame)) return flatten();
      const ids = geom.poles.map((pole) => putPoint(project(pole)));
      putSegment((id) => ({
        id,
        type: "spline",
        points: ids,
        closed: geom.closed,
        nurbs: {
          degree: geom.degree,
          weights: geom.weights,
          knots: geom.knots,
          mults: geom.multiplicities,
          periodic: geom.periodic,
        },
        construction,
        from: projection.id,
      }));
      return 1;
    }
    default:
      return flatten();
  }
}

/**
 * Do all of a curve's poles lie in the sketch plane?
 *
 * A B-spline carries no plane of its own, so this is the only way to know whether flattening it is an
 * isometry or a genuine projection that would change its shape. Checked on the POLES rather than on
 * samples because the convex-hull property makes it equivalent and exact: a curve lies in a plane iff
 * its control points do.
 */
function polesAreCoplanar(poles: Vec3[], frame: Frame): boolean {
  return poles.every((p) => Math.abs(V.dot(V.sub(p, frame.origin), frame.n)) <= COPLANAR_TOL);
}

/** Remove generated entities matching `stale`. Authored geometry is never touched. */
function dropGenerated(sketch: Sketch, stale0: (id: Id) => boolean): void {
  // What an equation curve or a text made is theirs to make again (./makers.ts), never a projection's to drop.
  const record = (from: string | undefined) => from != null && !!(sketch.equations?.[from] || sketch.texts?.[from]);
  const stale = (id: Id) => !record(sketch.points[id]?.from ?? sketch.segments[id]?.from) && stale0(id);
  const goneSegments = sketch.segmentOrder.filter(
    (id) => sketch.segments[id]?.from != null && stale(id),
  );
  for (const id of goneSegments) delete sketch.segments[id];
  if (goneSegments.length) {
    const gone = new Set(goneSegments);
    sketch.segmentOrder = sketch.segmentOrder.filter((id) => !gone.has(id));
  }
  const gonePoints = sketch.pointOrder.filter((id) => sketch.points[id]?.from != null && stale(id));
  for (const id of gonePoints) delete sketch.points[id];
  if (gonePoints.length) {
    const gone = new Set(gonePoints);
    sketch.pointOrder = sketch.pointOrder.filter((id) => !gone.has(id));
  }
}

/** The feature ids a sketch's projections follow — the timeline dependency, alongside pins'. */
export function sketchProjectionDependencies(sketch: Sketch): Id[] {
  const out = new Set<Id>();
  for (const id of sketch.projectionOrder ?? []) {
    const feature = sketch.projections?.[id]?.feature;
    if (feature) out.add(feature);
  }
  return [...out];
}
