/**
 * A BODY PLACED AS AN INSTANCE: the same shape moved rigidly (a placed STEP file, a body of a placed 3D document). An
 * assembly places one file many times (the exocortex helmet: 63 files as 417 bodies), and every copy has the same
 * triangles and the same faces, edges and vertices, moved. So a rebuild records each such body's source shape and its
 * rigid motion (`instance`), and the triangles and the observation are made once per source and moved for each body
 * (`./rebuild.ts` meshes, `./observe.ts`). A body whose shape changed after it was placed (a boolean, a gizmo move) no
 * longer is its instance (`instance.placed` is not its shape) and is meshed and observed itself.
 */
import type { BodyObservation, EdgeObservation } from "@commandagi/3d-core/observation";
import type { MeshData, ShapeHandle } from "../kernel/occ/api";
import type { BuiltSource } from "./sources";

type Vec3 = [number, number, number];

/** A rigid motion, row-major 3 × 4: rotation columns 0..2, translation column 3. */
export type Rigid = readonly number[];

export interface BodyInstance {
  /** The shape before the motion. */
  source: ShapeHandle;
  matrix: Rigid;
  /** The body's shape as placed: the instance holds while the body's shape is this one. */
  placed: ShapeHandle;
  /** The source as built already (`./sources.ts`): its triangles and observation, made by any kernel worker. */
  built?: BuiltSource;
}

/** The motion of a placement (`applyBodyTransform` with scale 1 and no pivot): rotate by the quaternion, then move. */
export function rigidOf(position: readonly number[], quaternion: readonly number[]): Rigid {
  const [x0, y0, z0, w0] = quaternion as [number, number, number, number];
  const n = Math.hypot(x0, y0, z0, w0) || 1;
  const [x, y, z, w] = [x0 / n, y0 / n, z0 / n, w0 / n];
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), position[0]!,
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), position[1]!,
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), position[2]!,
  ];
}

/** `a` after `b`: a point moved by `b`, then by `a`. */
export function composeRigid(a: Rigid, b: Rigid): Rigid {
  const out: number[] = [];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 4; c++)
      out.push(a[r * 4]! * b[c]! + a[r * 4 + 1]! * b[4 + c]! + a[r * 4 + 2]! * b[8 + c]! + (c === 3 ? a[r * 4 + 3]! : 0));
  return out;
}

const point = (m: Rigid, p: readonly number[]): Vec3 => [
  m[0]! * p[0]! + m[1]! * p[1]! + m[2]! * p[2]! + m[3]!,
  m[4]! * p[0]! + m[5]! * p[1]! + m[6]! * p[2]! + m[7]!,
  m[8]! * p[0]! + m[9]! * p[1]! + m[10]! * p[2]! + m[11]!,
];
const direction = (m: Rigid, d: readonly number[]): Vec3 => [
  m[0]! * d[0]! + m[1]! * d[1]! + m[2]! * d[2]!,
  m[4]! * d[0]! + m[5]! * d[1]! + m[6]! * d[2]!,
  m[8]! * d[0]! + m[9]! * d[1]! + m[10]! * d[2]!,
];

/**
 * The box of a shape moved by `m` when `m` only translates it: the source's box, moved. The kernel's box is the tight box
 * of the exact shape plus its tolerance, and a translation moves both, so this is the box the kernel would compute of the
 * moved shape (a turned box is not the box of the turned shape: then null). The exocortex helmet's shell parts are placed
 * so, and the kernel's box of each took 2.5 s.
 */
export function translatedBounds(bounds: BodyObservation["bounds"], m: Rigid): BodyObservation["bounds"] | null {
  const turned = m[0] !== 1 || m[1] !== 0 || m[2] !== 0 || m[4] !== 0 || m[5] !== 1 || m[6] !== 0 || m[8] !== 0 || m[9] !== 0 || m[10] !== 1;
  if (turned) return null;
  const t = [m[3]!, m[7]!, m[11]!];
  return { min: bounds.min.map((v, i) => v + t[i]!) as Vec3, max: bounds.max.map((v, i) => v + t[i]!) as Vec3 };
}

/** The source's triangles, moved: the same indices, face groups and UVs. */
export function movedMesh(mesh: MeshData, m: Rigid): MeshData {
  const positions = new Float32Array(mesh.positions.length), normals = new Float32Array(mesh.normals.length);
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const p = point(m, [mesh.positions[i]!, mesh.positions[i + 1]!, mesh.positions[i + 2]!]);
    positions[i] = p[0]; positions[i + 1] = p[1]; positions[i + 2] = p[2];
  }
  for (let i = 0; i < mesh.normals.length; i += 3) {
    const d = direction(m, [mesh.normals[i]!, mesh.normals[i + 1]!, mesh.normals[i + 2]!]);
    normals[i] = d[0]; normals[i + 1] = d[1]; normals[i + 2] = d[2];
  }
  return { ...mesh, positions, normals };
}

function movedEdge(e: EdgeObservation, m: Rigid): EdgeObservation {
  const polyline: number[] = [];
  for (let i = 0; i < e.polyline.length; i += 3) polyline.push(...point(m, e.polyline.slice(i, i + 3)));
  const c = e.curve;
  const curve = !c ? undefined
    : c.type === "line" ? { ...c, start: point(m, c.start), end: point(m, c.end), direction: direction(m, c.direction) }
      : c.type === "circle" ? { ...c, center: point(m, c.center), normal: direction(m, c.normal) }
        : { ...c, center: point(m, c.center), normal: direction(m, c.normal), start: point(m, c.start), end: point(m, c.end) };
  return { ...e, midpoint: point(m, e.midpoint), polyline, ...(e.center ? { center: point(m, e.center) } : {}), ...(curve ? { curve } : {}) };
}

/** A matrix of inertia (row-major 3 × 3) turned by the motion's rotation R: R I Rᵀ (a move leaves it as it is). */
function turned(m: Rigid, I: readonly number[]): number[] {
  const R = (r: number, c: number) => m[r * 4 + c]!;
  const RI = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => R(r, 0) * I[c]! + R(r, 1) * I[3 + c]! + R(r, 2) * I[6 + c]!));
  return [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => RI[r * 3]! * R(c, 0) + RI[r * 3 + 1]! * R(c, 1) + RI[r * 3 + 2]! * R(c, 2)));
}

/** The source's mass, moved: its centre moved and its inertia turned (a rigid motion keeps the volume and the mass). */
export function movedMass(o: BodyObservation, m: Rigid): BodyObservation["mass"] {
  return { ...o.mass, centerOfMass: point(m, o.mass.centerOfMass), inertia: o.mass.inertia && turned(m, o.mass.inertia) };
}

/**
 * The body an answer gives as an instance (`BodyObservation.instance`), whole: its source's faces, edges and vertices
 * moved. Made once per body object.
 */
export function expandedBody(body: BodyObservation, sources: Readonly<Record<string, BodyObservation>> | undefined): BodyObservation {
  const i = body.instance;
  if (!i) return body;
  const had = expanded.get(body);
  if (had) return had;
  const source = sources?.[i.source];
  if (!source) throw new Error(`body ${body.id} is an instance of ${i.source}, which the answer does not hold`);
  // The body's own box, mass, name and ids; the source's faces, edges and vertices, moved.
  const { instance: _instance, faces: _f, edges: _e, vertices: _v, ...own } = body;
  const moved = movedObservation(source, i.matrix, body.id, body.featureIds, body.bounds);
  const made: BodyObservation = { ...moved, ...own };
  expanded.set(body, made);
  return made;
}
const expanded = new WeakMap<BodyObservation, BodyObservation>();

/**
 * The source's observation, moved, for the body `id` of `featureIds`: lengths, areas and the volume do not change under a
 * rigid motion; `bounds` is the placed shape's own box (a rotated box is not the box of the rotated shape).
 */
export function movedObservation(o: BodyObservation, m: Rigid, id: string, featureIds: string[], bounds: BodyObservation["bounds"]): BodyObservation {
  return {
    ...o,
    id,
    featureIds,
    bounds,
    mass: { ...o.mass, centerOfMass: point(m, o.mass.centerOfMass), inertia: o.mass.inertia && turned(m, o.mass.inertia) },
    faces: o.faces.map((f) => ({ ...f, center: point(m, f.center), normal: direction(m, f.normal) })),
    edges: o.edges.map((e) => movedEdge(e, m)),
    vertices: o.vertices.map((v) => ({ ...v, position: point(m, v.position) })),
  };
}

/**
 * A solid drawn as a copy of its source's triangles (`DrawnInstance`): what the page holds of a body the answer gives as
 * an instance. Its `mesh` (its own triangles, moved) is made when read and kept while its reader holds it; the viewport
 * reads `drawn` and draws the source's geometry with the motion.
 */
export interface DrawnInstance {
  /** The source's key in the answer: every copy of one source has it. */
  source: string;
  /** The source's triangles (its own frame), shared by its copies. */
  mesh: MeshData;
  matrix: Rigid;
}

export function instanceMeshOf(id: string, shape: ShapeHandle, featureIds: string[], source: string, mesh: MeshData, matrix: Rigid): { id: string; shape: ShapeHandle; featureIds: string[]; mesh: MeshData; drawn: DrawnInstance } {
  let held: WeakRef<MeshData> | null = null;
  return {
    id,
    shape,
    featureIds,
    drawn: { source, mesh, matrix },
    get mesh(): MeshData {
      const had = held?.deref();
      if (had) return had;
      const made = movedMesh(mesh, matrix);
      held = new WeakRef(made);
      return made;
    },
  };
}
