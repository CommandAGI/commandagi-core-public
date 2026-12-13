// THE INDEPENDENT VALIDITY CHECK: a kernel's own "valid" is not evidence (docs/research/cad-kernels.md, experiments
// point 2). This reads only the triangles a kernel gives for a body and decides, by itself, whether they bound a
// solid: closed (no edge with one triangle), consistently oriented (each edge walked as often each way), with a
// positive enclosed volume that agrees with the kernel's exact volume within the tessellation's own error, and with
// no two triangles that cross or lie over one another by more than that same error. Edges with more than two
// triangles are counted (a non-manifold result can be the right one).
import type { Tessellation } from "../../src/ui/model/geometry";

export interface MeshVerdict {
  valid: boolean;
  /** Why not, in words; empty when valid. */
  problems: string[];
  triangles: number;
  welded: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  misorientedEdges: number;
  /** Pairs of triangles that share no vertex and still pass through each other. */
  selfIntersections: number;
  meshVolume: number;
  meshArea: number;
}

/** Points closer than `eps` become one vertex. A grid of cell `eps`, searched with its 26 neighbours. */
function weld(positions: ArrayLike<number>, eps: number): { ids: Uint32Array; kept: number[] } {
  const n = positions.length / 3;
  const ids = new Uint32Array(n);
  const cells = new Map<string, number[]>();
  const kept: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = positions[3 * i], y = positions[3 * i + 1], z = positions[3 * i + 2];
    const cx = Math.round(x / eps), cy = Math.round(y / eps), cz = Math.round(z / eps);
    let found = -1;
    search: for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const list = cells.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!list) continue;
          for (const j of list) {
            const k = kept[j];
            if (Math.abs(positions[3 * k] - x) <= eps && Math.abs(positions[3 * k + 1] - y) <= eps && Math.abs(positions[3 * k + 2] - z) <= eps) {
              found = j;
              break search;
            }
          }
        }
    if (found < 0) {
      found = kept.length;
      kept.push(i);
      const key = `${cx},${cy},${cz}`;
      const list = cells.get(key);
      if (list) list.push(found);
      else cells.set(key, [found]);
    }
    ids[i] = found;
  }
  return { ids, kept };
}

// ── self-intersection: two triangles that share no vertex and still pass through each other ─────────────────

type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);

/** One triangle's three corners, its unit normal, its box, and the welded ids that tell a shared edge from a crossing. */
interface Tri {
  v: [V3, V3, V3];
  n: V3;
  ids: [number, number, number];
  min: V3;
  max: V3;
  c: V3;
}

/** A node of the box hierarchy: a leaf's triangles, or two children whose boxes are tested before their contents. */
interface Node {
  min: V3;
  max: V3;
  tris?: number[];
  a?: Node;
  b?: Node;
}

function buildTris(p: ArrayLike<number>, t: ArrayLike<number>, ids: Uint32Array): Tri[] {
  const out: Tri[] = [];
  for (let i = 0; i + 2 < t.length; i += 3) {
    const k = [t[i], t[i + 1], t[i + 2]];
    // The same sliver the mesh is counted without: two of its corners are one welded vertex.
    if (ids[k[0]] === ids[k[1]] || ids[k[1]] === ids[k[2]] || ids[k[0]] === ids[k[2]]) continue;
    const v: [V3, V3, V3] = [
      [p[3 * k[0]], p[3 * k[0] + 1], p[3 * k[0] + 2]],
      [p[3 * k[1]], p[3 * k[1] + 1], p[3 * k[1] + 2]],
      [p[3 * k[2]], p[3 * k[2] + 1], p[3 * k[2] + 2]],
    ];
    const min: V3 = [Math.min(v[0][0], v[1][0], v[2][0]), Math.min(v[0][1], v[1][1], v[2][1]), Math.min(v[0][2], v[1][2], v[2][2])];
    const max: V3 = [Math.max(v[0][0], v[1][0], v[2][0]), Math.max(v[0][1], v[1][1], v[2][1]), Math.max(v[0][2], v[1][2], v[2][2])];
    // One normal per triangle: every pair test needs each of them, and computing them per pair dominated the search.
    const raw = cross(sub(v[1], v[0]), sub(v[2], v[0]));
    const l = len(raw);
    const n: V3 = l === 0 ? [0, 0, 0] : [raw[0] / l, raw[1] / l, raw[2] / l];
    out.push({ v, n, ids: [ids[k[0]], ids[k[1]], ids[k[2]]], min, max, c: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] });
  }
  return out;
}

function buildNode(tris: Tri[], order: number[]): Node {
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const i of order)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], tris[i].min[k]);
      max[k] = Math.max(max[k], tris[i].max[k]);
    }
  if (order.length <= 8) return { min, max, tris: order };
  // Split at the median centroid along the longest side of the box: balanced and cheap.
  const axis = max.map((m, k) => m - min[k]).reduce((best, e, k, all) => (e > all[best] ? k : best), 0);
  const sorted = [...order].sort((x, y) => tris[x].c[axis] - tris[y].c[axis]);
  const half = sorted.length >> 1;
  return { min, max, a: buildNode(tris, sorted.slice(0, half)), b: buildNode(tris, sorted.slice(half)) };
}

function boxesMeet(a: Node, b: Node, eps: number): boolean {
  for (let k = 0; k < 3; k++) if (a.min[k] - eps > b.max[k] || b.min[k] - eps > a.max[k]) return false;
  return true;
}

/** The same test for two triangles: a leaf's pairs are cheap to reject and the pair test is not. */
function triBoxesMeet(a: Tri, b: Tri, eps: number): boolean {
  for (let k = 0; k < 3; k++) if (a.min[k] - eps > b.max[k] || b.min[k] - eps > a.max[k]) return false;
  return true;
}

/** Signed distance from `q` to `tri`'s plane (zero on the plane; the sign follows the winding). */
function planeDistance(tri: Tri, q: V3): number {
  return dot(tri.n, sub(q, tri.v[0]));
}

/** The points where `tri` meets the other's plane, projected on the planes' intersection direction (also the points). */
function section(tri: Tri, d: [number, number, number], eps: number): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    if (Math.abs(d[i]) <= eps) out.push(tri.v[i]);
    if ((d[i] > eps && d[j] < -eps) || (d[i] < -eps && d[j] > eps)) {
      const s = d[i] / (d[i] - d[j]);
      out.push([
        tri.v[i][0] + s * (tri.v[j][0] - tri.v[i][0]),
        tri.v[i][1] + s * (tri.v[j][1] - tri.v[i][1]),
        tri.v[i][2] + s * (tri.v[j][2] - tri.v[i][2]),
      ]);
    }
  }
  return out;
}

function nearSegment(q: V3, a: V3, b: V3, eps: number): boolean {
  const ab = sub(b, a), aq = sub(q, a);
  const l2 = dot(ab, ab);
  const s = l2 === 0 ? 0 : Math.max(0, Math.min(1, dot(aq, ab) / l2));
  return Math.hypot(aq[0] - s * ab[0], aq[1] - s * ab[1], aq[2] - s * ab[2]) <= eps;
}

/** Whether the whole segment p0–p1 lies along one of `tri`'s edges: the shape two faces take when they merely touch. */
function alongEdge(tri: Tri, p0: V3, p1: V3, eps: number): boolean {
  for (let i = 0; i < 3; i++) if (nearSegment(p0, tri.v[i], tri.v[(i + 1) % 3], eps) && nearSegment(p1, tri.v[i], tri.v[(i + 1) % 3], eps)) return true;
  return false;
}

/** The area of `a` inside `b`, both coplanar and projected by dropping the axis the normal favours. */
function coplanarOverlap(a: Tri, b: Tri, n: V3, eps: number): number {
  const drop = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
  const uv = (q: V3): [number, number] => (drop === 0 ? [q[1], q[2]] : drop === 1 ? [q[0], q[2]] : [q[0], q[1]]);
  let poly: [number, number][] = a.v.map(uv);
  const clip = b.v.map(uv);
  const area2 = (poly: [number, number][]) => {
    let sum = 0;
    for (let i = 0; i < poly.length; i++) {
      const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
      sum += x0 * y1 - x1 * y0;
    }
    return Math.abs(sum) / 2;
  };
  // Half-plane of each edge of `b`, taken in one winding so "inside" is the same side for all three.
  const winding = Math.sign(
    (clip[1][0] - clip[0][0]) * (clip[2][1] - clip[0][1]) - (clip[2][0] - clip[0][0]) * (clip[1][1] - clip[0][1]),
  ) || 1;
  for (let i = 0; i < 3 && poly.length; i++) {
    const [ax, ay] = clip[i], [bx, by] = clip[(i + 1) % 3];
    const side = (q: [number, number]) => winding * ((bx - ax) * (q[1] - ay) - (by - ay) * (q[0] - ax));
    const next: [number, number][] = [];
    for (let j = 0; j < poly.length; j++) {
      const cur = poly[j], prev = poly[(j + poly.length - 1) % poly.length];
      const dc = side(cur), dp = side(prev);
      if (dc >= -eps) next.push(cur);
      if ((dc > eps && dp < -eps) || (dc < -eps && dp > eps)) {
        const s = dp / (dp - dc);
        next.push([prev[0] + s * (cur[0] - prev[0]), prev[1] + s * (cur[1] - prev[1])]);
      }
    }
    poly = next;
  }
  return poly.length < 3 ? 0 : area2(poly);
}

/**
 * Whether two triangles that share no vertex cross by more than a triangle's own tessellation error (`tolerance`).
 * The planes' intersection line cuts each triangle in a segment; the triangles cross when those segments overlap, and
 * the overlap reaches into both of them by more than `tolerance` (a shallow overlap is the chordal error of two faces
 * that meet at a shallow angle: their facets cut each other by about the deflection, and the true surfaces do not
 * cross). An overlap that lies along an edge of BOTH is contact: two faces tessellated with their cut points at
 * different places touch that way. Coplanar triangles cross when the area they share is more than the tolerance
 * squared.
 */
function triCross(a: Tri, b: Tri, eps: number, tolerance: number): boolean {
  const nA = a.n, nB = b.n;
  if (len(nA) === 0 || len(nB) === 0) return false; // a triangle with no area
  const dA = a.v.map((q) => planeDistance(b, q)), dB = b.v.map((q) => planeDistance(a, q));
  const oneSide = (d: number[]) => d.every((x) => x > eps) || d.every((x) => x < -eps);
  if (oneSide(dA) || oneSide(dB)) return false;
  if (dA.every((x) => Math.abs(x) <= eps) && dB.every((x) => Math.abs(x) <= eps))
    return coplanarOverlap(a, b, nA, eps) > Math.max(4 * eps * eps, tolerance * tolerance);
  const dir = cross(nA, nB);
  const l = len(dir);
  if (l <= 1e-12) return false; // parallel planes, and not coplanar: they never meet
  const D: V3 = [dir[0] / l, dir[1] / l, dir[2] / l];
  const sa = section(a, dA as [number, number, number], eps), sb = section(b, dB as [number, number, number], eps);
  if (sa.length < 2 || sb.length < 2) return false;
  const along = (q: V3) => dot(D, q);
  const ta = sa.map(along), tb = sb.map(along);
  const lo = Math.max(Math.min(...ta), Math.min(...tb)), hi = Math.min(Math.max(...ta), Math.max(...tb));
  if (!(hi - lo > eps)) return false; // they touch at a point, or along a face's own edge
  // How deep the two cut the one another: the overlap's reach times the sine of the angle between the planes.
  const depth = (hi - lo) * l; // |nA × nB| is sin(angle) for unit normals
  const at = (s: number): V3 => [sa[0][0] + (s - ta[0]) * D[0], sa[0][1] + (s - ta[0]) * D[1], sa[0][2] + (s - ta[0]) * D[2]];
  const p0 = at(lo), p1 = at(hi);
  // Two faces whose cut points differ on a shared edge touch along that edge: the segment is on an edge of both.
  return depth > tolerance && !(alongEdge(a, p0, p1, eps) && alongEdge(b, p0, p1, eps));
}

/**
 * The number of triangle pairs that pass through each other by more than `tolerance` (at most `limit`, since one is
 * enough to refuse a body). Adjacent triangles share a welded vertex and are not tested. The boxes prune the pairs,
 * so a fine tessellation costs about what its faces cost.
 */
export function selfIntersections(p: ArrayLike<number>, t: ArrayLike<number>, ids: Uint32Array, eps: number, tolerance = eps, limit = 8): number {
  const tris = buildTris(p, t, ids);
  if (tris.length < 2) return 0;
  const root = buildNode(tris, tris.map((_, i) => i));
  const shares = (a: Tri, b: Tri) => a.ids.some((x) => b.ids.includes(x));
  let found = 0;
  const test = (i: number, j: number) => {
    if (found >= limit || i === j) return;
    const a = tris[i], b = tris[j];
    if (shares(a, b) || !triBoxesMeet(a, b, eps)) return;
    if (triCross(a, b, eps, tolerance)) found++;
  };
  const cross2 = (x: Node, y: Node) => {
    if (found >= limit || !boxesMeet(x, y, eps)) return;
    if (x.tris && y.tris) {
      for (const i of x.tris) for (const j of y.tris) test(i, j);
      return;
    }
    if (!x.tris && (!y.tris || volume(x) >= volume(y))) {
      cross2(x.a!, y);
      cross2(x.b!, y);
    } else {
      cross2(x, y.a!);
      cross2(x, y.b!);
    }
  };
  const self2 = (x: Node) => {
    if (found >= limit) return;
    if (x.tris) {
      for (let i = 0; i < x.tris.length; i++) for (let j = i + 1; j < x.tris.length; j++) test(x.tris[i], x.tris[j]);
      return;
    }
    self2(x.a!);
    self2(x.b!);
    cross2(x.a!, x.b!);
  };
  self2(root);
  return found;
}

function volume(n: Node): number {
  return (n.max[0] - n.min[0]) * (n.max[1] - n.min[1]) * (n.max[2] - n.min[2]);
}

/**
 * Non-manifold edges (four triangles on one edge) are counted, not refused: a boolean whose operands touch along a
 * line (a cylinder tangent to a box face) has exactly that boundary as its right answer.
 */
export function checkMesh(mesh: Tessellation, { deflection = 0 }: { deflection?: number } = {}): MeshVerdict {
  const p = mesh.positions;
  const t = mesh.triangles;
  const problems: string[] = [];
  let min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[i + k]);
      max[k] = Math.max(max[k], p[i + k]);
    }
  const diag = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  // Float32 positions carry about 6e-8 of relative error; a weld well above it and well below any feature.
  const eps = Math.max(diag * 1e-6, 1e-12);
  const { ids, kept } = weld(p, eps);
  const directed = new Map<string, number>();
  let triangles = 0, meshVolume = 0, meshArea = 0;
  for (let i = 0; i + 2 < t.length; i += 3) {
    const a = ids[t[i]], b = ids[t[i + 1]], c = ids[t[i + 2]];
    if (a === b || b === c || c === a) continue; // a sliver below the weld distance
    triangles++;
    for (const [u, v] of [[a, b], [b, c], [c, a]]) directed.set(`${u},${v}`, (directed.get(`${u},${v}`) ?? 0) + 1);
    const ax = p[3 * t[i]], ay = p[3 * t[i] + 1], az = p[3 * t[i] + 2];
    const bx = p[3 * t[i + 1]], by = p[3 * t[i + 1] + 1], bz = p[3 * t[i + 1] + 2];
    const cx = p[3 * t[i + 2]], cy = p[3 * t[i + 2] + 1], cz = p[3 * t[i + 2] + 2];
    meshVolume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    meshArea += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  let nonManifoldEdges = 0, misorientedEdges = 0;
  const open: [number, number][] = [];
  const seen = new Set<string>();
  for (const [key, n] of directed) {
    const [u, v] = key.split(",").map(Number);
    const undirected = u < v ? `${u},${v}` : `${v},${u}`;
    if (seen.has(undirected)) continue;
    seen.add(undirected);
    const back = directed.get(`${v},${u}`) ?? 0;
    const total = n + back;
    if (total === 1) open.push([u, v]);
    else if (total > 2) nonManifoldEdges++;
    else if (n !== 1 || back !== 1) misorientedEdges++;
  }
  // A T-junction (one face's triangles meet another's along an edge cut at other points) leaves open edges that lie
  // on other open edges with no gap between them: a tessellation artefact, not an open boundary. An open edge
  // counts only when its midpoint lies on no other open edge.
  const at = (k: number) => {
    const i = kept[k];
    return [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
  };
  const onSegment = (q: number[], a: number[], b: number[]) => {
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
    const s = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((q[0] - a[0]) * ab[0] + (q[1] - a[1]) * ab[1] + (q[2] - a[2]) * ab[2]) / len2));
    return Math.hypot(q[0] - a[0] - s * ab[0], q[1] - a[1] - s * ab[1], q[2] - a[2] - s * ab[2]) <= eps * 10;
  };
  let boundaryEdges = 0;
  if (open.length <= 4000) {
    for (const [u, v] of open) {
      const a = at(u), b = at(v);
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      const covered = open.some(([x, y]) => !(x === u && y === v) && onSegment(mid, at(x), at(y)));
      if (!covered) boundaryEdges++;
    }
  } else boundaryEdges = open.length;
  if (triangles === 0) problems.push("no triangles");
  if (boundaryEdges) problems.push(`${boundaryEdges} open edges (not closed)`);
  if (misorientedEdges) problems.push(`${misorientedEdges} edges walked the same way twice (inconsistent orientation)`);
  if (!(meshVolume > 0)) problems.push(`enclosed volume ${meshVolume.toPrecision(6)} is not positive (empty or inside out)`);
  // Read only on a boundary that is otherwise sound: an open or misoriented one already says the body is broken, and
  // the pair search is the most expensive part of the check.
  // A facet sits up to the deflection off its own surface, and near a feature smaller than that (a thread's groove
  // root) the angular deflection adds to it, so two faces that meet there cut each other deeply: the bar is ten
  // deflections, and a crossing deeper than that is the body, not the tessellation. Measured on the suite's corpus:
  // a thread groove's facets cut each other by 5.8 deflections, and no other fixture by more than two.
  const crossings = problems.length ? 0 : selfIntersections(p, t, ids, eps, Math.max(eps, 10 * deflection));
  if (crossings) problems.push(`${crossings}${crossings >= 8 ? "+" : ""} places where the boundary passes through itself`);
  return {
    valid: problems.length === 0,
    problems,
    triangles,
    welded: new Set(ids).size,
    boundaryEdges,
    nonManifoldEdges,
    misorientedEdges,
    selfIntersections: crossings,
    meshVolume,
    meshArea,
  };
}

/**
 * Whether a kernel's exact volume agrees with the volume its own triangles enclose. Chordal error of a deflection
 * `d` moves the volume by at most about area × d; anything beyond twice that is a body whose numbers and boundary
 * disagree.
 */
export function volumeAgrees(exact: number, verdict: MeshVerdict, deflection: number): { ok: boolean; bound: number; diff: number } {
  const bound = 2 * verdict.meshArea * deflection + 1e-9 * Math.abs(exact);
  const diff = Math.abs(exact - verdict.meshVolume);
  return { ok: diff <= bound, bound, diff };
}
