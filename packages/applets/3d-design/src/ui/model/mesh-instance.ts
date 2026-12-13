/**
 * A PLACED MODEL DRAWN AS AN INSTANCE OF ITS FILE. An office places 20 files 86 times; each placement held its own
 * moved copy of its file's vertices and normals (about 180 MB of the 1970s office's arrays on the page, owner
 * 2026-11-21). A placement that moves its file rigidly and scales it uniformly is now its file's one set of arrays
 * (the split of the file's shared atlas, `rebuild.ts` `sharedSplit`) and its placement's matrix: the viewport draws
 * one geometry with one set of materials for every placement of a file, each as an object with its own matrix, and a
 * pick, an outline, a pose and the simulation read the matrix with the arrays.
 *
 * `positions` and `normals` of such a body still answer where the body is (in the document's frame), made from the
 * file's arrays when read, and kept only while their reader holds them: a reader that wants the drawn form reads
 * `instance` and does not make them (the viewport, the provisional draw of an edit, the simulation's compile).
 */
import type { MeshBodyData } from "./rebuild";

/** A body's file arrays and where its placement puts them. */
export interface MeshInstance {
  /** The file's vertices (mm, the file's frame), shared by every placement of it. */
  positions: Float32Array;
  /** The file's normals, shared likewise. */
  normals: Float32Array;
  /** The file's frame in the document's: column-major 4 × 4 (three.js `Matrix4.elements`), a rotation, a uniform scale and a move. */
  matrix: readonly number[];
}

/** A placement's matrix (column-major) from its position, its quaternion and its uniform scale. */
export function placementMatrix(position: readonly number[], quaternion: readonly number[], scale: number): number[] {
  const [x0, y0, z0, w0] = quaternion as [number, number, number, number];
  const n = Math.hypot(x0, y0, z0, w0) || 1;
  const [x, y, z, w] = [x0 / n, y0 / n, z0 / n, w0 / n];
  const s = scale || 1;
  // As `transformMesh` (rebuild.ts) moves a vertex: scale, then turn by the quaternion, then move.
  return [
    (1 - 2 * (y * y + z * z)) * s, 2 * (x * y + z * w) * s, 2 * (x * z - y * w) * s, 0,
    2 * (x * y - z * w) * s, (1 - 2 * (x * x + z * z)) * s, 2 * (y * z + x * w) * s, 0,
    2 * (x * z + y * w) * s, 2 * (y * z - x * w) * s, (1 - 2 * (x * x + y * y)) * s, 0,
    position[0]!, position[1]!, position[2]!, 1,
  ];
}

/** `m` applied to the points `p` (xyz triples), into a new array. */
export function transformPoints(p: ArrayLike<number>, m: readonly number[]): Float32Array {
  const out = new Float32Array(p.length);
  for (let i = 0; i + 2 < p.length; i += 3) {
    const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
    out[i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    out[i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    out[i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  }
  return out;
}

/** The directions `d` turned by `m` (its scale is uniform: the turn is its normal matrix), normalised. */
export function transformNormals(d: ArrayLike<number>, m: readonly number[]): Float32Array {
  const out = new Float32Array(d.length);
  for (let i = 0; i + 2 < d.length; i += 3) {
    const x = d[i]!, y = d[i + 1]!, z = d[i + 2]!;
    const nx = m[0]! * x + m[4]! * y + m[8]! * z, ny = m[1]! * x + m[5]! * y + m[9]! * z, nz = m[2]! * x + m[6]! * y + m[10]! * z;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    out[i] = nx / len;
    out[i + 1] = ny / len;
    out[i + 2] = nz / len;
  }
  return out;
}

/** `a` after `b`: column-major 4 × 4 product a·b. */
export function composeMatrices(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r]! * b[c * 4]! + a[4 + r]! * b[c * 4 + 1]! + a[8 + r]! * b[c * 4 + 2]! + a[12 + r]! * b[c * 4 + 3]!;
  return out;
}

/** The arrays read of a body, while a reader holds them. */
const madeWorld = new WeakMap<object, { positions?: WeakRef<Float32Array>; normals?: WeakRef<Float32Array> }>();

function worldArray(body: object, instance: MeshInstance, which: "positions" | "normals"): Float32Array {
  const kept = madeWorld.get(body) ?? madeWorld.set(body, {}).get(body)!;
  const had = kept[which]?.deref();
  if (had) return had;
  const made = which === "positions" ? transformPoints(instance.positions, instance.matrix) : transformNormals(instance.normals, instance.matrix);
  kept[which] = new WeakRef(made);
  return made;
}

/**
 * A mesh body drawn as an instance of its file's arrays: `body` without its own vertices, and `instance`. Its
 * `positions` and `normals` are made when read (see the header).
 */
export function instancedMeshBody(body: Omit<MeshBodyData, "positions" | "normals" | "instance">, instance: MeshInstance): MeshBodyData {
  const out = { ...body, instance } as MeshBodyData;
  Object.defineProperties(out, {
    positions: { enumerable: true, configurable: true, get: () => worldArray(out, instance, "positions") },
    normals: { enumerable: true, configurable: true, get: () => worldArray(out, instance, "normals") },
  });
  return out;
}

/** The same body where `matrix` puts its file (a placement moved): its arrays are still its file's. */
export function movedInstance(body: MeshBodyData, matrix: readonly number[]): MeshBodyData {
  const { instance } = body;
  if (!instance) throw new Error(`${body.id} is not drawn as an instance`);
  const rest = Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(body)).filter(([k, d]) => k !== "positions" && k !== "normals" && k !== "instance" && "value" in d).map(([k, d]) => [k, d.value]));
  return instancedMeshBody(rest as Omit<MeshBodyData, "positions" | "normals" | "instance">, { ...instance, matrix: [...matrix] });
}

/** The vertices of a mesh body's drawn arrays (its file's, for an instance) and the matrix that places them (null: none). */
export function drawnArrays(body: MeshBodyData): { positions: Float32Array; normals: Float32Array; matrix: readonly number[] | null } {
  return body.instance ? { positions: body.instance.positions, normals: body.instance.normals, matrix: body.instance.matrix } : { positions: body.positions, normals: body.normals, matrix: null };
}
