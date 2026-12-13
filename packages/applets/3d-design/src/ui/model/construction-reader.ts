/**
 * THE BODIES' READER OF A CONSTRUCTION FEATURE (`@commandagi/3d-core/construction-features`): an edge's own line or
 * circle, a face's own plane or round surface, a corner's position, matched on the bodies by the reference's
 * signature (`./topology.ts`), as a fillet's edges are.
 *
 * The bodies it reads are the rebuild's, as they stand when the feature runs. A pass that builds none (the page's
 * thin pass over the service's observation) hands the observed bodies instead: their edges carry their curves, their
 * faces their centre and normal, so a cylinder's axis is read off its round edges there.
 */
import type { ConstructionReader, EdgeShape, FaceShape } from "@commandagi/3d-core/construction-features";
import type { Line, Plane } from "@commandagi/3d-core/construction";
import { planeOf } from "@commandagi/3d-core/construction";
import type { Id } from "@commandagi/3d-core/ids";
import type { DatumPlane, TopoRef, Vec3 } from "@commandagi/3d-core/types";
import type { EdgeHandle, FaceHandle, OccApi, ShapeHandle } from "../kernel/occ/api";
import { V } from "../kernel/geom";
import { resolveEdgesAcross, resolveFacesAcross, resolveVertexAcross } from "./topology";

const first = <H,>(m: Map<ShapeHandle, H[]>): H | null => {
  for (const hs of m.values()) if (hs.length) return hs[0]!;
  return null;
};

/** A point along a polyline at fraction `t` of its length, and the direction there. */
function alongPolyline(pts: Vec3[], t: number): { point: Vec3; tangent: Vec3 } {
  const lens = pts.slice(1).map((p, i) => V.len(V.sub(p, pts[i]!)));
  const total = lens.reduce((a, b) => a + b, 0);
  let left = t * total;
  for (let i = 0; i < lens.length; i++) {
    if (left <= lens[i]! || i === lens.length - 1) {
      const k = lens[i]! > 0 ? Math.min(1, left / lens[i]!) : 0;
      const a = pts[i]!, b = pts[i + 1]!;
      return { point: V.add(a, V.scale(V.sub(b, a), k)), tangent: V.normalize(V.sub(b, a)) };
    }
    left -= lens[i]!;
  }
  return { point: pts[0]!, tangent: V.normalize(V.sub(pts[1]!, pts[0]!)) };
}

/** An edge's shape: its line or circle from its curve, and points along it from its own samples. */
export function edgeShape(occ: OccApi, edge: EdgeHandle): EdgeShape {
  const data = occ.getEdgeGeometryData(edge) as { type: string; start?: Vec3; end?: Vec3; direction?: Vec3; center?: Vec3; normal?: Vec3; radius?: number };
  if (data.type === "line") {
    const start = data.start!, end = data.end!;
    const dir = V.normalize(V.sub(end, start));
    return { line: { origin: start, dir }, at: (t) => ({ point: V.add(start, V.scale(V.sub(end, start), t)), tangent: dir }) };
  }
  const circle = (data.type === "circle" || data.type === "arc") && data.center && data.normal && data.radius ? { center: data.center, normal: V.normalize(data.normal), radius: data.radius } : undefined;
  const pts = occ.discretizeEdge(edge, 128);
  return { ...(circle ? { circle } : {}), at: (t) => alongPolyline(pts, t) };
}

/** A face's shape: its plane when flat; a cylinder's, cone's or torus's axis, or a sphere; else nothing round. */
export function faceShape(occ: OccApi, face: FaceHandle): FaceShape {
  const type = String(occ.getFaceType(face));
  if (type === "plane") return { plane: planeOf(occ.faceCenter(face), occ.faceNormal(face)) };
  type Round = { type: string; axisPoint?: Vec3; axisDirection?: Vec3; radius?: number; apex?: Vec3; center?: Vec3; majorRadius?: number };
  let data = null as Round | null;
  try {
    data = occ.getFaceGeometryData(face) as unknown as Round;
  } catch {
    // A pass with no kernel knows a face's type, centre and normal only: a round face's axis is read off its round
    // edges (a cylinder's rims), below.
  }
  if (data?.type === "cylinder") return { round: { kind: "revolved", axis: { origin: data.axisPoint!, dir: V.normalize(data.axisDirection!) }, radius: data.radius! } };
  if (data?.type === "cone") return { round: { kind: "revolved", axis: { origin: data.apex!, dir: V.normalize(data.axisDirection!) }, radius: 0 } };
  if (data?.type === "torus") return { round: { kind: "revolved", axis: { origin: data.center!, dir: V.normalize(data.axisDirection!) }, radius: data.majorRadius! } };
  if (data?.type === "sphere") return { round: { kind: "sphere", center: data.center!, radius: data.radius! } };
  if (!data && (type === "cylinder" || type === "cone" || type === "torus")) {
    for (const e of occ.getEdges(face)) {
      const c = edgeShape(occ, e).circle;
      if (c) return { round: { kind: "revolved", axis: { origin: c.center, dir: c.normal }, radius: type === "cylinder" ? c.radius : 0 } };
    }
  }
  return {};
}

/** The reader of the bodies `bodies()` names now, with the planes, axes and points placed so far. */
export function bodiesReader(
  occ: OccApi,
  bodies: () => ShapeHandle[],
  datums: (id: Id) => DatumPlane | null,
  axes: Record<string, Line>,
  points: Record<string, Vec3>,
  sketchLine?: (sketch: Id, segment: Id) => Line | null,
): ConstructionReader {
  return {
    datum: (id) => {
      const d = datums(id);
      return d ? ({ origin: d.origin, normal: V.normalize(d.normal), xAxis: V.normalize(d.xAxis) } satisfies Plane) : null;
    },
    axis: (id) => axes[id] ?? null,
    point: (id) => points[id] ?? null,
    edge: (ref: TopoRef) => {
      const e = first(resolveEdgesAcross(occ, bodies(), [ref]));
      return e == null ? null : edgeShape(occ, e);
    },
    face: (ref: TopoRef) => {
      const f = first(resolveFacesAcross(occ, bodies(), [ref]));
      return f == null ? null : faceShape(occ, f);
    },
    vertex: (ref: TopoRef) => {
      const v = resolveVertexAcross(occ, bodies(), ref);
      return v ? occ.vertexPosition(v.vertex) : null;
    },
    ...(sketchLine ? { sketchLine } : {}),
  };
}
