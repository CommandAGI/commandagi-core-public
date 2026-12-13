import { bodyPlacementMatrix } from "./body-placement";
/** Portable mesh operations over authored topology, before render atlas splitting. */
import { Triangle, Vector3 } from "three";
import { subdivide, polyMeshToTriMesh, type PolyMesh } from "./subdiv";

export type MeshModifierSpec =
  | { kind: "displace"; distance: number; normalWeighting?: "area" | "angle" }
  | { kind: "smooth"; iterations: number; factor: number; preserveBoundary?: boolean }
  | { kind: "subdivide"; levels: number; limitSurface?: boolean }
  | { kind: "solidify"; thickness: number; normalWeighting?: "area" | "angle" }
  | { kind: "shrinkwrap"; offset: number };

export interface ModifierMesh {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  /** Original convex polygon cage; indices must be its canonical fan triangulation. */
  polygons?: number[][];
}
export interface ModifiedMesh {
  positions: Float32Array;
  indices: Uint32Array;
  normals: Float32Array;
  topologyChanged: boolean;
  polygons: number[][];
}
const MAX_VERTICES = 100_000;
const MAX_TRIANGLES = 300_000;
const MAX_PROJECTIONS = 20_000_000;

function checked(input: ModifierMesh): { points: PolyMesh["points"]; faces: number[][] } {
  if (
    !input ||
    !input.positions ||
    !input.indices ||
    input.positions.length < 9 ||
    input.positions.length % 3 ||
    input.positions.length / 3 > MAX_VERTICES ||
    input.indices.length < 3 ||
    input.indices.length % 3 ||
    input.indices.length / 3 > MAX_TRIANGLES
  ) {
    throw new Error("mesh modifier: invalid or oversized mesh");
  }
  const points: PolyMesh["points"] = [];
  for (let i = 0; i < input.positions.length; i += 3) {
    const point: [number, number, number] = [
      input.positions[i]!,
      input.positions[i + 1]!,
      input.positions[i + 2]!,
    ];
    if (!point.every(Number.isFinite)) throw new Error("mesh modifier: nonfinite position");
    points.push(point);
  }
  const faces: number[][] = [];
  for (let i = 0; i < input.indices.length; i += 3) {
    const face = [input.indices[i]!, input.indices[i + 1]!, input.indices[i + 2]!];
    if (
      !face.every((index) => Number.isSafeInteger(index) && index >= 0 && index < points.length) ||
      new Set(face).size !== 3
    ) {
      throw new Error("mesh modifier: invalid triangle indices");
    }
    const a = points[face[0]!]!,
      b = points[face[1]!]!,
      c = points[face[2]!]!;
    const u = b.map((v, j) => v - a[j]!),
      v = c.map((v, j) => v - a[j]!);
    if (
      Math.hypot(
        u[1]! * v[2]! - u[2]! * v[1]!,
        u[2]! * v[0]! - u[0]! * v[2]!,
        u[0]! * v[1]! - u[1]! * v[0]!,
      ) === 0
    ) {
      throw new Error("mesh modifier: degenerate triangle");
    }
    faces.push(face);
  }
  if (input.polygons !== undefined) {
    if (
      !Array.isArray(input.polygons) ||
      !input.polygons.length ||
      input.polygons.length > MAX_TRIANGLES
    )
      throw new Error("mesh modifier: invalid polygon topology");
    let cursor = 0;
    for (const polygon of input.polygons) {
      if (
        !Array.isArray(polygon) ||
        polygon.length < 3 ||
        polygon.length > 256 ||
        new Set(polygon).size !== polygon.length ||
        !polygon.every(
          (index) => Number.isSafeInteger(index) && index >= 0 && index < points.length,
        )
      )
        throw new Error("mesh modifier: invalid polygon topology");
      for (let i = 1; i < polygon.length - 1; i++)
        for (const index of [polygon[0]!, polygon[i]!, polygon[i + 1]!]) {
          if (input.indices[cursor++] !== index)
            throw new Error("mesh modifier: polygon topology differs from display triangles");
        }
    }
    if (cursor !== input.indices.length)
      throw new Error("mesh modifier: polygon topology differs from display triangles");
    return { points, faces: input.polygons.map((face) => [...face]) };
  }
  return { points, faces };
}
function finite(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`mesh modifier: invalid ${name}`);
  return value;
}
function integer(value: unknown, name: string, min: number, max: number): number {
  const n = finite(value, name);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new Error(`mesh modifier: ${name} must be ${min}..${max}`);
  return n;
}
function edges(mesh: PolyMesh) {
  const result = new Map<string, { a: number; b: number; count: number; direction: number }>();
  for (const face of mesh.faces)
    for (let i = 0; i < face.length; i++) {
      const a = face[i]!,
        b = face[(i + 1) % face.length]!,
        key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const edge = result.get(key);
      if (edge) {
        edge.count++;
        edge.direction += a < b ? 1 : -1;
      } else result.set(key, { a, b, count: 1, direction: a < b ? 1 : -1 });
    }
  return result;
}

/** A manifold edge count alone misses two sheets touching at a single vertex. */
function requireManifoldVertices(mesh: PolyMesh): void {
  const fans = mesh.points.map(() => new Map<number, Set<number>>());
  for (const face of mesh.faces)
    for (let i = 0; i < face.length; i++) {
      const fan = fans[face[i]!]!,
        a = face[(i + 1) % face.length]!,
        b = face[(i + face.length - 1) % face.length]!;
      if (!fan.has(a)) fan.set(a, new Set());
      if (!fan.has(b)) fan.set(b, new Set());
      fan.get(a)!.add(b);
      fan.get(b)!.add(a);
    }
  for (const fan of fans) {
    if (!fan.size) continue;
    const pending = [fan.keys().next().value!],
      visited = new Set<number>();
    while (pending.length) {
      const vertex = pending.pop()!;
      if (visited.has(vertex)) continue;
      visited.add(vertex);
      for (const next of fan.get(vertex)!) if (!visited.has(next)) pending.push(next);
    }
    if (visited.size !== fan.size || [...fan.values()].some((neighbors) => neighbors.size > 2))
      throw new Error("mesh modifier: disconnected or nonmanifold vertex fan");
  }
}

/** Catmull-Clark limit position on the refined quad cage (including cubic boundary curves). */
function limitSurface(mesh: PolyMesh): PolyMesh {
  const links = mesh.points.map(() => new Set<number>()),
    boundary = mesh.points.map(() => new Set<number>()),
    opposites = mesh.points.map(() => [] as number[]);
  for (const edge of edges(mesh).values()) {
    links[edge.a]!.add(edge.b);
    links[edge.b]!.add(edge.a);
    if (edge.count === 1) {
      boundary[edge.a]!.add(edge.b);
      boundary[edge.b]!.add(edge.a);
    }
  }
  for (const face of mesh.faces) {
    if (face.length !== 4)
      throw new Error("mesh modifier: limit surface requires a refined quad cage");
    for (let i = 0; i < 4; i++) opposites[face[i]!]!.push(face[(i + 2) % 4]!);
  }
  return {
    ...mesh,
    points: mesh.points.map((point, i) => {
      const border = [...boundary[i]!],
        neighbors = [...links[i]!];
      if (!neighbors.length) return point;
      if (border.length && border.length !== 2)
        throw new Error("mesh modifier: nonmanifold limit boundary");
      return point.map((value, j) => {
        if (border.length)
          return (4 * value + mesh.points[border[0]!]![j]! + mesh.points[border[1]!]![j]!) / 6;
        const n = neighbors.length;
        if (opposites[i]!.length !== n) throw new Error("mesh modifier: invalid limit vertex fan");
        return (
          (n * n * value +
            4 * neighbors.reduce((sum, k) => sum + mesh.points[k]![j]!, 0) +
            opposites[i]!.reduce((sum, k) => sum + mesh.points[k]![j]!, 0)) /
          (n * (n + 5))
        );
      }) as [number, number, number];
    }),
  };
}

/** Angle-weighted ORIGINAL polygon normals. Render fan diagonals are not authored edges. */
function angleNormals(mesh: PolyMesh): Float64Array {
  const sums = mesh.points.map(() => new Vector3());
  for (const face of mesh.faces) {
    const normal = new Vector3();
    for (let i = 0; i < face.length; i++) {
      const a = mesh.points[face[i]!]!,
        b = mesh.points[face[(i + 1) % face.length]!]!;
      normal.x += (a[1] - b[1]) * (a[2] + b[2]);
      normal.y += (a[2] - b[2]) * (a[0] + b[0]);
      normal.z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    if (!Number.isFinite(normal.length()) || !normal.length())
      throw new Error("mesh modifier: undefined polygon normal");
    normal.normalize();
    for (let i = 0; i < face.length; i++) {
      const point = new Vector3(...mesh.points[face[i]!]!);
      const before = new Vector3(...mesh.points[face[(i + face.length - 1) % face.length]!]!).sub(
        point,
      );
      const after = new Vector3(...mesh.points[face[(i + 1) % face.length]!]!).sub(point);
      if (!before.length() || !after.length())
        throw new Error("mesh modifier: repeated polygon corner");
      const cross = before.clone().cross(after);
      let angle = Math.atan2(cross.length(), before.dot(after));
      if (cross.dot(normal) > 0) angle = 2 * Math.PI - angle;
      sums[face[i]!]!.addScaledVector(normal, angle);
    }
  }
  return new Float64Array(
    sums.flatMap((sum) => {
      if (!Number.isFinite(sum.length()) || !sum.length())
        throw new Error("mesh modifier: undefined vertex normal");
      return sum.normalize().toArray();
    }),
  );
}

/** Evaluate one declared operation; unsupported settings and bounds are errors, never approximations. */
export function modifyMesh(
  input: ModifierMesh,
  modifier: MeshModifierSpec,
  target?: ModifierMesh,
): ModifiedMesh {
  let mesh = checked(input);
  const before = polyMeshToTriMesh(mesh);
  let direction: ArrayLike<number> = before.normals;
  if (modifier?.kind === "displace" || modifier?.kind === "solidify") {
    if (
      modifier.normalWeighting !== undefined &&
      modifier.normalWeighting !== "area" &&
      modifier.normalWeighting !== "angle"
    )
      throw new Error("mesh modifier: invalid normal weighting");
    if (modifier.normalWeighting === "angle") direction = angleNormals(mesh);
  }
  let topologyChanged = false;
  switch (modifier?.kind) {
    case "displace": {
      const distance = finite(modifier.distance, "distance");
      mesh.points = mesh.points.map(
        (point, i) =>
          point.map((value, j) => value + direction[i * 3 + j]! * distance) as [
            number,
            number,
            number,
          ],
      );
      break;
    }
    case "smooth": {
      const iterations = integer(modifier.iterations, "iterations", 0, 100),
        factor = finite(modifier.factor, "factor");
      if (modifier.preserveBoundary !== undefined && typeof modifier.preserveBoundary !== "boolean")
        throw new Error("mesh modifier: invalid boundary policy");
      if (iterations * mesh.faces.reduce((sum, face) => sum + face.length, 0) * 2 > MAX_PROJECTIONS)
        throw new Error("mesh modifier: smoothing work exceeds limits");
      if (factor < 0 || factor > 1) throw new Error("mesh modifier: smooth factor must be 0..1");
      const links = mesh.points.map(() => new Set<number>()),
        boundary = new Set<number>();
      for (const edge of edges(mesh).values()) {
        links[edge.a]!.add(edge.b);
        links[edge.b]!.add(edge.a);
        if (edge.count === 1) {
          boundary.add(edge.a);
          boundary.add(edge.b);
        }
      }
      for (let pass = 0; pass < iterations; pass++)
        mesh.points = mesh.points.map((point, i) => {
          if (!links[i]!.size || (modifier.preserveBoundary !== false && boundary.has(i)))
            return point;
          return point.map((value, j) => {
            let sum = 0;
            for (const neighbor of links[i]!) sum += mesh.points[neighbor]![j]!;
            return value + (sum / links[i]!.size - value) * factor;
          }) as [number, number, number];
        });
      break;
    }
    case "subdivide": {
      const levels = integer(modifier.levels, "levels", 0, 4);
      if (modifier.limitSurface !== undefined && typeof modifier.limitSurface !== "boolean")
        throw new Error("mesh modifier: invalid limit-surface policy");
      let faceCount = mesh.faces.length,
        corners = mesh.faces.reduce((sum, face) => sum + face.length, 0),
        vertices = mesh.points.length;
      for (let pass = 0; pass < levels; pass++) {
        vertices += faceCount + corners;
        faceCount = corners;
        corners = faceCount * 4;
        if (vertices > MAX_VERTICES || faceCount * 2 > MAX_TRIANGLES)
          throw new Error("mesh modifier: subdivision output exceeds limits");
      }
      if (
        [...edges(mesh).values()].some(
          (edge) => edge.count > 2 || (edge.count === 2 && edge.direction !== 0),
        )
      ) {
        throw new Error("mesh modifier: subdivision requires consistently oriented manifold edges");
      }
      requireManifoldVertices(mesh);
      mesh = subdivide(mesh, levels);
      if (levels > 0 && modifier.limitSurface) mesh = limitSurface(mesh);
      topologyChanged = levels > 0;
      break;
    }
    case "solidify": {
      const thickness = finite(modifier.thickness, "thickness");
      if (thickness <= 0) throw new Error("mesh modifier: thickness must be positive");
      const boundary = [...edges(mesh).values()];
      if (boundary.some((edge) => edge.count > 2 || (edge.count === 2 && edge.direction !== 0))) {
        throw new Error("mesh modifier: solidify requires consistently oriented manifold edges");
      }
      requireManifoldVertices(mesh);
      const n = mesh.points.length;
      if (
        n * 2 > MAX_VERTICES ||
        (input.indices.length / 3) * 2 + boundary.filter((edge) => edge.count === 1).length * 2 >
          MAX_TRIANGLES
      ) {
        throw new Error("mesh modifier: solidify output exceeds limits");
      }
      const top = mesh.points.map(
        (point, i) =>
          point.map((value, j) => value + (direction[i * 3 + j]! * thickness) / 2) as [
            number,
            number,
            number,
          ],
      );
      const bottom = mesh.points.map(
        (point, i) =>
          point.map((value, j) => value - (direction[i * 3 + j]! * thickness) / 2) as [
            number,
            number,
            number,
          ],
      );
      const faces = mesh.faces.map((face) => [...face]);
      faces.push(
        ...mesh.faces.map((face) =>
          [face[0]!, ...face.slice(1).reverse()].map((index) => index + n),
        ),
      );
      for (const edge of boundary)
        if (edge.count === 1) faces.push([edge.b, edge.a, edge.a + n, edge.b + n]);
      mesh = { points: [...top, ...bottom], faces };
      topologyChanged = true;
      break;
    }
    case "shrinkwrap": {
      if (!target) throw new Error("mesh modifier: shrinkwrap target is missing");
      const onto = checked(target),
        offset = finite(modifier.offset, "offset");
      const triangles = onto.faces.flatMap((face) =>
        face.slice(1, -1).map((v, i) => [face[0]!, v, face[i + 2]!]),
      );
      if (mesh.points.length * triangles.length > MAX_PROJECTIONS)
        throw new Error("mesh modifier: shrinkwrap work exceeds limits");
      const point = new Vector3(),
        nearest = new Vector3(),
        candidate = new Vector3(),
        normal = new Vector3(),
        winningNormal = new Vector3();
      const triangle = new Triangle();
      mesh.points = mesh.points.map((position) => {
        point.fromArray(position);
        let best = Infinity;
        for (const face of triangles) {
          triangle.a.fromArray(onto.points[face[0]!]!);
          triangle.b.fromArray(onto.points[face[1]!]!);
          triangle.c.fromArray(onto.points[face[2]!]!);
          triangle.closestPointToPoint(point, candidate);
          const distance = candidate.distanceToSquared(point);
          if (distance < best) {
            best = distance;
            nearest.copy(candidate);
            triangle.getNormal(normal);
            winningNormal.copy(normal);
          }
        }
        return nearest.addScaledVector(winningNormal, offset).toArray() as [number, number, number];
      });
      break;
    }
    default:
      throw new Error("mesh modifier: unsupported operator");
  }
  const output = polyMeshToTriMesh(mesh);
  if (!output.positions.every(Number.isFinite) || !output.normals.every(Number.isFinite))
    throw new Error("mesh modifier: output positions or normals exceed finite range");
  return { ...output, topologyChanged, polygons: mesh.faces.map((face) => [...face]) };
}

/** Express a target in the input's local coordinates using the same pivot placement as the viewport. */
export function meshInModifierSpace(
  input: ModifierMesh,
  source?: import("./materials").BodyTransform,
  destination?: import("./materials").BodyTransform,
): ModifierMesh {
  const matrix = bodyPlacementMatrix(destination).invert().multiply(bodyPlacementMatrix(source));
  const mesh = checked(input),
    point = new Vector3();
  return {
    positions: mesh.points.flatMap((value) =>
      point.fromArray(value).applyMatrix4(matrix).toArray(),
    ),
    indices: input.indices,
  };
}
