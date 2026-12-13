/**
 * WHERE A CONSTRUCTION FEATURE IS: a `datumPlane`, `datumAxis` or `datumPoint` placed by its method
 * (`types.ts` DatumPlaneMethod, DatumAxisMethod, DatumPointMethod) from what it goes through.
 *
 * What it goes through is read by a {@link ConstructionReader}. The rebuild's reader reads the live bodies (an edge's
 * own line or circle, a face's own surface); `signatureReader` reads only what the document holds (planes, points
 * given as coordinates, a corner's captured position), and answers null for an edge or a face, whose shape only the
 * bodies know. A feature whose input its reader cannot answer is refused by name, never placed near where it might be.
 */
import { add, asDatumPlane, linePerpendicularTo, linePlaneMeet, lineThroughPoints, midplane, offsetPlane, planeAlongPath, planeOf, planePerpendicularThroughLine, planesMeet, planeThroughLineAndPoint, planeThroughLines, planeThroughPoints, scale, sub, tangentPlane, threePlanesMeet, turnAbout, unit, type Line, type Plane, type RoundSurface } from "./construction";
import type { Id } from "./ids";
import type { AxisRef, DatumAxisFeature, DatumPlane, DatumPlaneFeature, DatumPointFeature, PlaneRef, PointRef, TopoRef, Vec3 } from "./types";

/** An edge as the reader sees it: its line when it is straight, its circle when it is round, and a point along it. */
export interface EdgeShape {
  line?: Line;
  circle?: { center: Vec3; normal: Vec3; radius: number };
  /** The point at fraction `t` of its length from its start, and its direction there. */
  at(t: number): { point: Vec3; tangent: Vec3 };
}

/** A face as the reader sees it: its plane when it is flat, its round surface when it is one. */
export interface FaceShape {
  plane?: Plane;
  round?: RoundSurface;
}

/** What a construction feature reads. Null: the reader cannot answer (it is refused by name). */
export interface ConstructionReader {
  /** A plane by id: a base plane, a plane of the document, a construction plane already placed. */
  datum(id: Id): Plane | null;
  /** A construction axis already placed, by its feature's id. */
  axis(id: Id): Line | null;
  /** A construction point already placed, by its feature's id. */
  point(id: Id): Vec3 | null;
  edge(ref: TopoRef): EdgeShape | null;
  face(ref: TopoRef): FaceShape | null;
  vertex(ref: TopoRef): Vec3 | null;
  /** A sketch's line, in model coordinates (an axis may be one). */
  sketchLine?(sketch: Id, segment: Id): Line | null;
}

/** A reference its reader cannot answer, or that names nothing: the feature cannot be placed. */
export class ConstructionUnresolved extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConstructionUnresolved";
  }
}

const need = <T,>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new ConstructionUnresolved(what);
  return value;
};
const refName = (ref: TopoRef | undefined) => ref?.label ?? (ref ? `the ${ref.kind} at (${ref.signature.point.map((v) => Math.round(v * 100) / 100).join(", ")})` : "");

export function readPoint(r: ConstructionReader, ref: PointRef | undefined, what: string): Vec3 {
  if (!ref) throw new ConstructionUnresolved(`${what} is not given`);
  if (ref.type === "at") return ref.at;
  if (ref.type === "datum") return need(r.point(ref.point), `${what}: the construction point "${ref.point}" is not placed`);
  return need(r.vertex(ref.ref), `${what}: ${refName(ref.ref)} is not a corner of the bodies`);
}

export function readPlane(r: ConstructionReader, ref: PlaneRef | undefined, what: string): Plane {
  if (!ref) throw new ConstructionUnresolved(`${what} is not given`);
  if (ref.type === "datum") return need(r.datum(ref.plane), `${what}: the plane "${ref.plane}" is not placed`);
  if (ref.type === "face") {
    const face = need(r.face(ref.ref), `${what}: ${refName(ref.ref)} is not a face of the bodies`);
    return need(face.plane, `${what}: ${refName(ref.ref)} is not flat`);
  }
  throw new ConstructionUnresolved(`${what}: an unwrapped surface is not a plane`);
}

export function readAxis(r: ConstructionReader, ref: AxisRef | undefined, what: string): Line {
  if (!ref) throw new ConstructionUnresolved(`${what} is not given`);
  switch (ref.type) {
    case "datumAxis":
      return { origin: [0, 0, 0], dir: ref.axis === "X" ? [1, 0, 0] : ref.axis === "Y" ? [0, 1, 0] : [0, 0, 1] };
    case "datum":
      return need(r.axis(ref.axis), `${what}: the construction axis "${ref.axis}" is not placed`);
    case "points":
      return lineThroughPoints(ref.a, ref.b);
    case "sketchLine":
      return need(r.sketchLine?.(ref.sketch, ref.segment), `${what}: the line ${ref.segment} of sketch ${ref.sketch} is not solved`);
    case "edge":
      return straight(r, ref.ref, what);
  }
}

function edgeOf(r: ConstructionReader, ref: TopoRef | undefined, what: string): EdgeShape {
  if (!ref) throw new ConstructionUnresolved(`${what} is not given`);
  return need(r.edge(ref), `${what}: ${refName(ref)} is not an edge of the bodies`);
}
function straight(r: ConstructionReader, ref: TopoRef | undefined, what: string): Line {
  return need(edgeOf(r, ref, what).line, `${what}: ${refName(ref)} is not straight`);
}
function faceOf(r: ConstructionReader, ref: TopoRef | undefined, what: string): FaceShape {
  if (!ref) throw new ConstructionUnresolved(`${what} is not given`);
  return need(r.face(ref), `${what}: ${refName(ref)} is not a face of the bodies`);
}

/** Where a construction plane is, by its method; refused by name when what it goes through cannot be read. */
export function placeDatumPlane(feature: DatumPlaneFeature, r: ConstructionReader): DatumPlane {
  const base = (): Plane => need(r.datum(feature.base), `the plane "${feature.base}" is not placed`);
  const method = feature.method ?? "offset";
  let p: Plane;
  switch (method) {
    case "offset": {
      const b = base();
      const n = turnAbout(b.normal, b.xAxis, feature.angle ?? 0);
      p = { origin: b.origin, normal: unit(n), xAxis: b.xAxis };
      break;
    }
    case "midplane":
      p = midplane(base(), need(feature.base2 ? r.datum(feature.base2) : null, `the second plane "${feature.base2 ?? ""}" is not placed`));
      break;
    case "twoEdges":
      p = planeThroughLines(straight(r, feature.edge, "the first edge"), straight(r, feature.edge2, "the second edge"));
      break;
    case "axisPoint":
      p = planeThroughLineAndPoint(readAxis(r, feature.axis, "the axis"), readPoint(r, feature.point, "the point"));
      break;
    case "threePoints":
      p = planeThroughPoints(readPoint(r, feature.point, "the first point"), readPoint(r, feature.point2, "the second point"), readPoint(r, feature.point3, "the third point"));
      break;
    case "tangent": {
      const face = faceOf(r, feature.face, "the face");
      p = tangentPlane(need(face.round, `${refName(feature.face)} is not a cylinder, a cone or a sphere`), base(), feature.angle ?? 0);
      break;
    }
    case "alongPath": {
      const { point, tangent } = edgeOf(r, feature.edge, "the edge").at(Math.min(1, Math.max(0, feature.along ?? 0.5)));
      p = planeAlongPath(point, tangent, r.datum(feature.base)?.xAxis);
      break;
    }
    case "perpendicular":
      p = planePerpendicularThroughLine(straight(r, feature.edge, "the edge"), base());
      break;
    default:
      throw new ConstructionUnresolved(`a plane is placed by ${["offset", "midplane", "twoEdges", "axisPoint", "threePoints", "tangent", "alongPath", "perpendicular"].join(", ")}, not ${String(method)}`);
  }
  return asDatumPlane(feature.id, feature.name, offsetPlane(p, feature.offset ?? 0));
}

/** Where a construction axis is, by its method. */
export function placeDatumAxis(feature: DatumAxisFeature, r: ConstructionReader): Line {
  switch (feature.method) {
    case "edge":
      return straight(r, feature.edge, "the edge");
    case "twoPoints":
      return lineThroughPoints(readPoint(r, feature.point, "the first point"), readPoint(r, feature.point2, "the second point"));
    case "twoPlanes":
      return planesMeet(readPlane(r, feature.plane, "the first plane"), readPlane(r, feature.plane2, "the second plane"));
    case "perpendicular": {
      const face = faceOf(r, feature.face, "the face");
      return linePerpendicularTo(need(face.plane, `${refName(feature.face)} is not flat`), readPoint(r, feature.point, "the point"));
    }
    case "cylinder": {
      const round = need(faceOf(r, feature.face, "the face").round, `${refName(feature.face)} is not a cylinder, a cone or a torus`);
      if (round.kind !== "revolved") throw new ConstructionUnresolved(`${refName(feature.face)} is a sphere: it has no one axis`);
      return round.axis;
    }
    default:
      throw new ConstructionUnresolved(`an axis is placed by cylinder, perpendicular, twoPlanes, twoPoints or edge, not ${String(feature.method)}`);
  }
}

/** Where a construction point is, by its method. */
export function placeDatumPoint(feature: DatumPointFeature, r: ConstructionReader): Vec3 {
  switch (feature.method) {
    case "vertex":
      return readPoint(r, feature.point, "the point");
    case "edgePlane":
      return linePlaneMeet(straight(r, feature.edge, "the edge"), readPlane(r, feature.plane, "the plane"));
    case "threePlanes":
      return threePlanesMeet(readPlane(r, feature.plane, "the first plane"), readPlane(r, feature.plane2, "the second plane"), readPlane(r, feature.plane3, "the third plane"));
    case "center": {
      if (feature.edge) return need(edgeOf(r, feature.edge, "the edge").circle, `${refName(feature.edge)} is not a circle or an arc`).center;
      const round = need(faceOf(r, feature.face, "the face").round, `${refName(feature.face)} is not a sphere`);
      if (round.kind !== "sphere") throw new ConstructionUnresolved(`${refName(feature.face)} is not a sphere: its centre is a line`);
      return round.center;
    }
    default:
      throw new ConstructionUnresolved(`a point is placed by vertex, edgePlane, threePlanes or center, not ${String(feature.method)}`);
  }
}

/**
 * A reader of the document alone: planes by id (`datum`), construction axes and points already placed, a corner's
 * captured position. An edge or a face is the bodies' to say: it answers null for them, and a feature that needs one
 * waits for the rebuild.
 */
export function signatureReader(planes: (id: Id) => Plane | null, axes: (id: Id) => Line | null = () => null, points: (id: Id) => Vec3 | null = () => null): ConstructionReader {
  return {
    datum: planes,
    axis: axes,
    point: points,
    edge: () => null,
    face: () => null,
    vertex: (ref) => ref.signature.point,
  };
}

/** The axis drawn in the view: the segment of the line `half` either side of its origin. */
export const axisSegment = (line: Line, half: number): [Vec3, Vec3] => [sub(line.origin, scale(line.dir, half)), add(line.origin, scale(line.dir, half))];

/** A plane given by its datum plane, as a {@link Plane}. */
export const asPlane = (d: DatumPlane): Plane => planeOf(d.origin, d.normal, d.xAxis);
