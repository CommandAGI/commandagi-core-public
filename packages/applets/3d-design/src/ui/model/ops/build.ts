// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import { resolveDatumPlanes } from "@commandagi/3d-core/datum-planes";
import type { OccApi, ShapeHandle } from "../../kernel/occ/api";
import {
  V,
  frameFromNormal,
  pointFromPlane,
  type Frame,
  type Vec2,
  type Vec3,
} from "../../kernel/geom";
import type { AxisRef, ThreeDDocument, DatumPlane, PlaneRef } from "@commandagi/3d-core/types";
import type { UnwrapDomain } from "@commandagi/3d-core/unwrap";
import type { SketchMount as SketchMount2D } from "@commandagi/2d-core/sketch";
import type { Loop2D, Region2D } from "../sketch/loops";
import { knotVectorFor } from "../sketch/nurbs";
import { ellipseParam } from "../sketch/ellipse";
import { resolveFacesAcross, type AmbiguousRef } from "../topology";

const fmt = (v: readonly number[]) => `[${v.map((c) => +c.toFixed(3)).join(", ")}]`;
import { curveStartPlane, spaceCurveOf } from "../space-curve";

/**
 * AN UNWRAP PLANE HAS NO FRAME, AND SAYING SO IS THE POINT.
 *
 * `{type:"unwrap"}` names an ATLAS of curved charts flattened into one 2D domain (`model/unwrap/`).
 * There is no single origin/u/v/n that describes it, so every caller that wants "the plane" has to be
 * told rather than handed the nearest thing. Both resolvers below reached their `face` branch for any
 * non-datum ref and would have answered from `ref.ref?.signature` — `undefined` for an unwrap, which
 * is `null` from one of them and a crash from the other. Neither is a report.
 *
 * Geometry on an unwrapped sketch goes through `liftPoint`/`projectPoint`, which are the map this
 * kind exists to introduce.
 */
function refuseUnwrapAsFrame(ref: PlaneRef, fn: string): void {
  if (ref?.type === "unwrap")
    throw new Error(
      `${fn} was handed an UNWRAP sketch plane ("${ref.domain?.id}"). An unwrapped domain is an atlas ` +
        `of curved charts, not a plane: it has no single origin, normal or x-axis, and projecting ` +
        `through any one of its charts' frames would place geometry somewhere nobody drew it. Use ` +
        `model/unwrap's liftPoint/projectPoint instead.`,
    );
}

/**
 * WHAT A SKETCH IS MOUNTED ON — a plane's frame, or an atlas of flattened faces.
 *
 * The two are not variants of "a frame with some extra data": a datum plane has ONE origin, basis
 * and normal, and an unwrapped domain has as many as it has charts. So the sketch's mount is a value
 * with two shapes, and every consumer that needs a single frame has to ASK for one — which is what
 * {@link sketchFrameOf} does, by refusing rather than answering with a chart's.
 *
 * The SHAPE is graphics' `SketchMount` (S8): the 2D half of the contract — plane or atlas, and what a
 * mount hands the solve (`prepareMountedSketch`'s fixed set) — lives with the sketch; the 3D resolvers
 * that fill it in (pins, projections) stay here.
 */
export type SketchMount = SketchMount2D<Frame, UnwrapDomain>;

/**
 * Resolve a sketch's plane reference to its MOUNT.
 *
 * `resolvePlaneFrame` still refuses an unwrap by name and is still what every plane-only caller uses;
 * this is the one place that is allowed to see both, because the rebuild has to evaluate a sketch on
 * an unwrapped domain — PlaneGCS is a pure 2D solver and an unwrapped surface is a 2D domain, so the
 * SOLVE was never the obstacle. What an unwrapped sketch cannot have is anything that projects
 * through a single plane, and those are refused where they are used rather than here.
 */
export function resolveSketchMount(
  doc: ThreeDDocument,
  ref: PlaneRef,
  occ: OccApi,
  bodies: ShapeHandle[],
  datumOverrides?: Record<string, DatumPlane>,
): SketchMount | null {
  if (ref?.type === "unwrap") {
    if (!ref.domain)
      throw new Error(
        "an unwrap sketch plane carries no domain — the atlas is the only account of where its " +
          "geometry lies, and a sketch mounted on nothing has no coordinates at all",
      );
    return { kind: "unwrap", domain: ref.domain };
  }
  const frame = resolvePlaneFrame(doc, ref, occ, bodies, datumOverrides);
  return frame ? { kind: "plane", frame } : null;
}

/** Resolve a plane reference to an orthonormal frame in world space. */
export function resolvePlaneFrame(
  doc: ThreeDDocument,
  ref: PlaneRef,
  occ: OccApi,
  bodies: ShapeHandle[],
  datumOverrides?: Record<string, DatumPlane>,
): Frame | null {
  refuseUnwrapAsFrame(ref, "resolvePlaneFrame");
  if (ref.type === "datum") {
    const plane = datumOverrides?.[ref.plane] ?? doc.planes[ref.plane];
    if (!plane) return null;
    const n = V.normalize(plane.normal);
    const u = V.normalize(plane.xAxis);
    const v = V.normalize(V.cross(n, u));
    return { origin: plane.origin, u, v, n };
  }
  // Sketch placed on an existing planar face.
  const refused: AmbiguousRef[] = [];
  const matches = resolveFacesAcross(occ, bodies, [ref.ref], refused);
  for (const [, faces] of matches) {
    if (faces.length > 0) {
      const f = faces[0];
      return frameFromNormal(occ.faceCenter(f), occ.faceNormal(f));
    }
  }
  // Two faces match the pick about equally. When they lie in one plane, the plane is still known: the sketch takes the
  // pick's point on it. Faces in two planes give two frames, and choosing one would place the sketch where nobody put it.
  if (refused.length) {
    const [a, b] = refused[0]!.matches.map((m) => ({ c: occ.faceCenter(m.entity as ShapeHandle), n: V.normalize(occ.faceNormal(m.entity as ShapeHandle)) }));
    const coplanar = V.dot(a!.n, b!.n) > 1 - 1e-9 && Math.abs(V.dot(V.sub(b!.c, a!.c), a!.n)) < 1e-6;
    if (coplanar) return frameFromNormal(ref.ref.signature.point, a!.n);
    const at = ref.ref.signature.point.map((c) => +Number(c).toFixed(3)).join(", ");
    throw new Error(
      `the sketch's face pick at (${at}) is ambiguous: two faces in different planes match it about equally ` +
        `(normals ${fmt(a!.n)} and ${fmt(b!.n)}); give the normal it faces, or name the face with a selector`,
    );
  }
  // Fall back to the stored signature so sketches still place if rebuild drifts.
  return frameFromNormal(ref.ref.signature.point, ref.ref.signature.normal ?? [0, 0, 1]);
}

/**
 * THE SAME FRAME, WITHOUT A KERNEL AND WITHOUT A REBUILD — what makes sketching live immediately.
 *
 * Sketch interaction (`Viewport.setSketchContext`) needs one thing from the world: the plane to project
 * the cursor onto. It used to take that from the REBUILD's `sketches` entry, and that entry is produced
 * by a pass which, since OCCT left the browser, can be a network round trip away — 0.3 s against a warm
 * CAD service, ~60 s against a cold one. In the window between `startSketch()` committing the feature
 * and that pass landing, the viewport had no frame for the new sketch, so `active` was false and every
 * click was dropped on the floor with nothing said. "I pick the line tool and click and nothing
 * happens" is exactly what that looks like from the outside.
 *
 * None of that wait is necessary. A datum-plane sketch — every sketch started from the tree, from the
 * Sketch button, or on one of the three base planes — is fully determined by the DOCUMENT: an origin,
 * a normal and an x-axis, already stored. A face-mounted sketch carries the face's captured signature,
 * which is what {@link resolvePlaneFrame} itself falls back to when the topology has drifted. So this
 * answers from the document alone.
 *
 * It is a SOURCE, not a fallback: where the rebuild has an entry that entry wins, because for a
 * face-mounted sketch it is the exact live face rather than the signature captured when it was placed.
 * This one is what the editor draws on until then. It returns null only when the reference names a
 * plane the document does not contain, which is a broken document and must stay loud.
 */
export function documentPlaneFrame(doc: ThreeDDocument, ref: PlaneRef): Frame | null {
  refuseUnwrapAsFrame(ref, "documentPlaneFrame");
  if (ref.type !== "datum") {
    // A face reference with no rebuilt topology to match against: the captured signature is the only
    // statement of where that face was, and it is the same one resolvePlaneFrame ends on.
    const sig = ref.ref?.signature;
    if (!sig) return null;
    return frameFromNormal(sig.point, sig.normal ?? [0, 0, 1]);
  }
  const base = doc.planes[ref.plane];
  if (base) return datumPlaneToFrame(base);
  // A CURVE'S START PLANE (normal to it where it starts): kernel-free too (`space-curve.ts`), and the rebuild's
  // datum under the curve's id is the same plane. A curve the rebuild would refuse has no plane.
  const curve = doc.features[ref.plane];
  if (curve?.type === "curve") {
    try {
      return datumPlaneToFrame(curveStartPlane(spaceCurveOf(curve), curve.xAxis) as DatumPlane);
    } catch {
      return null;
    }
  }
  // A datum PLANE FEATURE, placed from the document alone (`@commandagi/3d-core/datum-planes` resolveConstruction): an
  // offset, an angle, a midplane, or a plane through points. One through the bodies' edges waits for the rebuild.
  if (doc.features[ref.plane]?.type === "datumPlane") {
    try {
      const placed = resolveDatumPlanes(doc).get(ref.plane);
      if (placed) return datumPlaneToFrame(placed);
    } catch {
      // A base that is missing or a loop: the rebuild says so on the feature.
    }
  }
  return null;
}

export function datumPlaneToFrame(plane: DatumPlane): Frame {
  const n = V.normalize(plane.normal);
  const u = V.normalize(plane.xAxis);
  const v = V.normalize(V.cross(n, u));
  return { origin: plane.origin, u, v, n };
}

/** Build a wire (closed) from a 2D loop mapped onto a plane frame. */
export function buildWire(occ: OccApi, frame: Frame, loop: Loop2D): ShapeHandle {
  if (loop.length === 1 && loop[0].type === "circle") {
    const c = loop[0];
    const center = pointFromPlane(frame, c.center);
    return occ.makeCircleWire(center, frame.n, c.radius);
  }
  if (loop.length === 1 && loop[0].type === "ellipse") {
    const el = loop[0];
    return occ.makeEllipseWire(
      pointFromPlane(frame, el.frame.center),
      frame.n,
      planeDir(frame, el.frame.majorDir),
      el.frame.a,
      el.frame.b,
    );
  }
  const edges: ShapeHandle[] = [];
  for (const e of loop) {
    if (e.type === "line") {
      edges.push(occ.makeLineEdge(p3(frame, e.a), p3(frame, e.b)));
    } else if (e.type === "arc") {
      edges.push(
        occ.makeArcEdge(p3(frame, e.center), p3(frame, e.start), p3(frame, e.end), frame.n),
      );
    } else if (e.type === "ellipse") {
      // A closed conic inside a multi-edge loop — its own edge, exactly as a circle would be.
      edges.push(
        occ.makeEllipseEdge(
          p3(frame, e.frame.center),
          frame.n,
          planeDir(frame, e.frame.majorDir),
          e.frame.a,
          e.frame.b,
        ),
      );
    } else if (e.type === "ellipseArc") {
      // ONE EXACT CONIC ARC. The parameters are the ellipse's own, so the arc starts and ends exactly
      // where the sketch says rather than at the nearest tessellation vertex.
      const t0 = ellipseParam(e.frame, e.start);
      let t1 = ellipseParam(e.frame, e.end);
      if (t1 <= t0) t1 += Math.PI * 2;
      edges.push(
        occ.makeEllipseEdge(
          p3(frame, e.frame.center),
          frame.n,
          planeDir(frame, e.frame.majorDir),
          e.frame.a,
          e.frame.b,
          t0,
          t1,
        ),
      );
    } else if (e.type === "spline" && e.nurbs) {
      // AN AUTHORED NURBS GOES THROUGH AS ITSELF.
      //
      // The fitting path below reproduces what the user drew, which is right for a Catmull-Rom sketch
      // spline — its control points are not the curve's poles, so fitting through them would draw a
      // different curve. But a segment that already carries poles, knots and weights IS a NURBS, and
      // re-fitting it through its own samples is a lossy round trip that throws away exactly the
      // thing that made it exact: no non-rational fit reproduces a rational conic.
      const { poles, spec } = e.nurbs;
      const kv = knotVectorFor(spec, poles.length);
      edges.push(
        occ.makeNurbsEdge({
          poles: poles.map((pt) => p3(frame, pt)),
          weights: spec.weights,
          knots: kv.knots,
          multiplicities: kv.mults,
          degree: spec.degree,
          periodic: spec.periodic,
        }),
      );
    } else if (e.type === "spline") {
      // ONE B-SPLINE EDGE, not a chain of chords.
      //
      // This used to emit a `makeLineEdge` per tessellation step, so a spline profile became a
      // faceted polygon in the b-rep and every downstream operation inherited the facets — the side
      // wall of an extruded spline was N planar faces, a fillet on it followed the facets, and a STEP
      // export shipped them to whoever opened the file. Measured on the real kernel: a half-disc of
      // radius 20 came out at area 624.2890 against a true 628.3185, 0.64% low, as 18 faces; through
      // `makeBSplineEdge` it is 628.3186 and 4 faces.
      //
      // The curve is fitted through the tessellated polyline rather than through the sketch's control
      // points, deliberately: the sketch's own curve is a Catmull-Rom interpolant, and fitting a
      // B-spline through ITS control points would produce a visibly different curve from the one
      // drawn on screen. Fitting through the polyline reproduces what the user drew.
      edges.push(occ.makeBSplineEdge(e.pts.map((pt) => p3(frame, pt))));
    } else {
      // A circle inside a multi-edge loop is unusual; treat as its own wire.
      edges.push(occ.makeCircleWire(p3(frame, e.center), frame.n, e.radius));
    }
  }
  return occ.makeWire(edges);
}

/** Build a face (with holes) for a region on a plane frame. */
export function buildRegionFace(occ: OccApi, frame: Frame, region: Region2D): ShapeHandle {
  const outer = buildWire(occ, frame, region.outer);
  if (region.holes.length === 0) return occ.makeFace(outer);
  const inner = region.holes.map((h) => buildWire(occ, frame, h));
  return occ.makeFaceWithHoles(outer, inner);
}

function p3(frame: Frame, p: Vec2): Vec3 {
  return pointFromPlane(frame, p);
}

/** A sketch-plane DIRECTION in world space — the frame's basis applied without its origin. */
function planeDir(frame: Frame, d: Vec2): Vec3 {
  return [
    frame.u[0] * d[0] + frame.v[0] * d[1],
    frame.u[1] * d[0] + frame.v[1] * d[1],
    frame.u[2] * d[0] + frame.v[2] * d[1],
  ];
}

/** Resolve an axis reference to an (origin, direction) pair in world space. */
export function resolveAxis(
  doc: ThreeDDocument,
  ref: AxisRef,
  occ: OccApi,
  bodies: ShapeHandle[],
  sketchFrame?: Frame,
  sketchSegmentEndpoints?: (segmentId: string) => [Vec3, Vec3] | null,
): { origin: Vec3; dir: Vec3 } | null {
  switch (ref.type) {
    case "datumAxis": {
      const dir: Vec3 = ref.axis === "X" ? [1, 0, 0] : ref.axis === "Y" ? [0, 1, 0] : [0, 0, 1];
      return { origin: [0, 0, 0], dir };
    }
    case "points":
      return { origin: ref.a, dir: V.normalize(V.sub(ref.b, ref.a)) };
    case "sketchLine": {
      if (!sketchSegmentEndpoints) return null;
      const pts = sketchSegmentEndpoints(ref.segment);
      if (!pts) return null;
      return { origin: pts[0], dir: V.normalize(V.sub(pts[1], pts[0])) };
    }
    case "edge": {
      // Use the edge signature: midpoint as origin, dir as direction.
      const sig = ref.ref.signature;
      return { origin: sig.point, dir: V.normalize(sig.dir ?? [0, 0, 1]) };
    }
  }
}
