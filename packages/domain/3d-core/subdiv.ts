// Pure Catmull-Clark subdivision-surface modeling — the kernel-free heart of the 3D editor's
// **sculpt** mode. The OCC B-rep kernel has no native subdivision, so this is a genuine (if basic)
// subdivision modeler in plain TypeScript: a control cage (quad/poly mesh) is refined N times by the
// Catmull-Clark rules, then triangulated for display / export. No DOM, no three, no kernel — usable
// server-side (agent tools) and in the browser editor alike.

import type { Vec3 } from "./kernel/geom";

/** A polygon mesh: vertices + faces (each face a CCW list of vertex indices). */
export interface PolyMesh {
  points: Vec3[];
  faces: number[][];
}

/** A triangle mesh ready to hand to a BufferGeometry (flat arrays). */
export interface TriMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

/**
 * One Catmull-Clark refinement step. Each face → a face point (centroid); each edge → an edge point;
 * original vertices move toward the average of touching face/edge points. Produces an all-quad mesh.
 */
export function catmullClarkStep(mesh: PolyMesh): PolyMesh {
  const { points, faces } = mesh;
  const n = points.length;

  // Face points (centroid of each face).
  const facePoints: Vec3[] = faces.map((f) => {
    let c: Vec3 = [0, 0, 0];
    for (const vi of f) c = add(c, points[vi]!);
    return scale(c, 1 / f.length);
  });

  // Edge → adjacent faces + endpoints.
  interface EdgeRec {
    a: number;
    b: number;
    faces: number[];
  }
  const edges = new Map<string, EdgeRec>();
  faces.forEach((f, fi) => {
    for (let i = 0; i < f.length; i++) {
      const a = f[i]!;
      const b = f[(i + 1) % f.length]!;
      const k = edgeKey(a, b);
      let rec = edges.get(k);
      if (!rec) {
        rec = { a, b, faces: [] };
        edges.set(k, rec);
      }
      rec.faces.push(fi);
    }
  });

  // Edge points: average of the two endpoints + the two adjacent face points (boundary → midpoint).
  const edgePointIndex = new Map<string, number>();
  const edgePoints: Vec3[] = [];
  for (const [k, rec] of edges) {
    const mid = scale(add(points[rec.a]!, points[rec.b]!), 0.5);
    let ep: Vec3;
    if (rec.faces.length === 2) {
      const fp = scale(add(facePoints[rec.faces[0]!]!, facePoints[rec.faces[1]!]!), 0.5);
      ep = scale(add(mid, fp), 0.5);
    } else {
      ep = mid; // boundary edge
    }
    edgePointIndex.set(k, n + faces.length + edgePoints.length);
    edgePoints.push(ep);
  }

  // Updated original vertex positions.
  // Gather, per vertex: touching face points, touching edge midpoints, and boundary status.
  const vertFaces: number[][] = points.map(() => []);
  faces.forEach((f, fi) => {
    for (const vi of f) vertFaces[vi]!.push(fi);
  });
  const vertEdges: string[][] = points.map(() => []);
  const vertBoundary = new Array<boolean>(n).fill(false);
  for (const [k, rec] of edges) {
    vertEdges[rec.a]!.push(k);
    vertEdges[rec.b]!.push(k);
    if (rec.faces.length < 2) {
      vertBoundary[rec.a] = true;
      vertBoundary[rec.b] = true;
    }
  }

  const newVerts: Vec3[] = points.map((p, vi) => {
    if (vertBoundary[vi]) {
      // Boundary vertex: average with its boundary-edge midpoints (keeps the silhouette crisp).
      let acc: Vec3 = scale(p, 0.5);
      let cnt = 0;
      let mids: Vec3 = [0, 0, 0];
      for (const k of vertEdges[vi]!) {
        const rec = edges.get(k)!;
        if (rec.faces.length < 2) {
          const other = rec.a === vi ? rec.b : rec.a;
          mids = add(mids, scale(add(p, points[other]!), 0.5));
          cnt++;
        }
      }
      if (cnt > 0) acc = add(acc, scale(mids, 0.5 / cnt));
      else acc = p;
      return acc;
    }
    const valence = vertFaces[vi]!.length;
    if (valence === 0) return p;
    // F = avg of touching face points; R = avg of touching edge midpoints.
    let F: Vec3 = [0, 0, 0];
    for (const fi of vertFaces[vi]!) F = add(F, facePoints[fi]!);
    F = scale(F, 1 / valence);
    let R: Vec3 = [0, 0, 0];
    const ve = vertEdges[vi]!;
    for (const k of ve) {
      const rec = edges.get(k)!;
      const other = rec.a === vi ? rec.b : rec.a;
      R = add(R, scale(add(p, points[other]!), 0.5));
    }
    R = scale(R, 1 / ve.length);
    // new = (F + 2R + (valence-3)P) / valence
    const np = scale(add(add(F, scale(R, 2)), scale(p, valence - 3)), 1 / valence);
    return np;
  });

  // Assemble new mesh: indices — orig verts [0..n), face points [n..n+F), edge points after.
  const outPoints: Vec3[] = [...newVerts, ...facePoints, ...edgePoints];
  const outFaces: number[][] = [];
  faces.forEach((f, fi) => {
    const fpIdx = n + fi;
    for (let i = 0; i < f.length; i++) {
      const cur = f[i]!;
      const next = f[(i + 1) % f.length]!;
      const prev = f[(i - 1 + f.length) % f.length]!;
      const e1 = edgePointIndex.get(edgeKey(cur, next))!;
      const e0 = edgePointIndex.get(edgeKey(prev, cur))!;
      // Quad: vertex, next-edge point, face point, prev-edge point.
      const quad = [cur, e1, fpIdx, e0];
      // A quad patch has a consistent two-dimensional orientation. Its four children start at
      // the corresponding grid corner, not always at the old control vertex. This matters when
      // nonplanar output quads are triangulated: cyclic rotations choose different diagonals.
      // Preserve that grid orientation across every refinement (as OpenSubdiv/Blender does).
      const start = f.length === 4 ? (4 - i) % 4 : 0;
      outFaces.push([...quad.slice(start), ...quad.slice(0, start)]);
    }
  });

  return { points: outPoints, faces: outFaces };
}

/** Subdivide `level` times (clamped 0..5 for sanity). */
export function subdivide(mesh: PolyMesh, level: number): PolyMesh {
  let m = mesh;
  const lv = Math.max(0, Math.min(5, Math.round(level)));
  for (let i = 0; i < lv; i++) m = catmullClarkStep(m);
  return m;
}

/** Triangulate a poly mesh (fan) into a flat TriMesh with smooth (area-weighted) vertex normals. */
export function polyMeshToTriMesh(mesh: PolyMesh): TriMesh {
  const { points, faces } = mesh;
  const idx: number[] = [];
  for (const f of faces) {
    for (let i = 1; i < f.length - 1; i++) {
      idx.push(f[0]!, f[i]!, f[i + 1]!);
    }
  }
  const positions = new Float32Array(points.length * 3);
  points.forEach((p, i) => {
    positions[i * 3] = p[0];
    positions[i * 3 + 1] = p[1];
    positions[i * 3 + 2] = p[2];
  });
  // Accumulate face normals onto vertices.
  const nrm = new Float32Array(points.length * 3);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t]!;
    const b = idx[t + 1]!;
    const c = idx[t + 2]!;
    const nz = cross(sub(points[b]!, points[a]!), sub(points[c]!, points[a]!));
    for (const v of [a, b, c]) {
      nrm[v * 3] = (nrm[v * 3] ?? 0) + nz[0];
      nrm[v * 3 + 1] = (nrm[v * 3 + 1] ?? 0) + nz[1];
      nrm[v * 3 + 2] = (nrm[v * 3 + 2] ?? 0) + nz[2];
    }
  }
  for (let i = 0; i < points.length; i++) {
    const x = nrm[i * 3]!;
    const y = nrm[i * 3 + 1]!;
    const z = nrm[i * 3 + 2]!;
    const len = Math.hypot(x, y, z) || 1;
    nrm[i * 3] = x / len;
    nrm[i * 3 + 1] = y / len;
    nrm[i * 3 + 2] = z / len;
  }
  return { positions, normals: nrm, indices: new Uint32Array(idx) };
}

/** A unit cube control cage centered at the origin, scaled to `size` mm — the default sculpt seed. */
export function cubeCage(size = 20): PolyMesh {
  const h = size / 2;
  const points: Vec3[] = [
    [-h, -h, -h],
    [h, -h, -h],
    [h, h, -h],
    [-h, h, -h],
    [-h, -h, h],
    [h, -h, h],
    [h, h, h],
    [-h, h, h],
  ];
  // CCW quad faces (outward normals).
  const faces: number[][] = [
    [0, 3, 2, 1], // -z
    [4, 5, 6, 7], // +z
    [0, 1, 5, 4], // -y
    [2, 3, 7, 6], // +y
    [1, 2, 6, 5], // +x
    [0, 4, 7, 3], // -x
  ];
  return { points, faces };
}
