// ROOFS AS SEVERAL PLANES — a roof's LiDAR returns fitted as the planes they lie on, then the roof drawn as each
// plane's region (docs/worlds-and-runs.md § buildings filled; docs/research/matrix-photoreal.md § roofs of several
// planes). What one shape a roof cannot draw: a stepped hillside house, a cross-gable, a dormer, a flat roof with a
// penthouse.
//
// 1. Planes by RANSAC: a plane through three near returns, kept where the most returns lie within `PLANE_TOL_M` of it,
//    refitted by least squares, cut to its largest connected patch, then taken out; again until what is left is too
//    few to be a face. A plane steeper than `MAX_FACE_SLOPE_DEG` is a wall or a tree, not a roof.
// 2. Regions: each face owns the part of the footprint where its linear score is the highest. The scores start as the
//    planes' heights turned down (the lowest plane wins: a gable's ridge, a hip's hips and a valley come out where
//    the planes meet) and are then trained on the returns each face holds (a softmax, its offsets held near the start),
//    so a step between two levels comes out between their returns. Each region is convex; together they cover the
//    footprint exactly, and the mesh draws a wall up each step (buildings.ts `buildingMesh`).
//
// Pure: least squares and a seeded random sampler; the same returns give the same roof.

import { minimumRectangle, type RoofFace, type RoofShape, type Vec2 } from "./buildings.js";

/** A return within this distance (m) of a plane is on it: about twice QL1's vertical accuracy on a hard surface. */
export const PLANE_TOL_M = 0.2;
/** A face holds at least this share of the roof's returns, and at least `MIN_FACE_RETURNS`. */
export const MIN_FACE_SHARE = 0.06;
export const MIN_FACE_RETURNS = 10;
/** A roof has at most this many faces. */
export const MAX_FACES = 8;
/** Steeper than this, a plane is a wall, a tree's side or a parapet's face. */
export const MAX_FACE_SLOPE_DEG = 60;
/** Below this pitch a face is level. */
export const LEVEL_DEG = 6;

/** One plane of a roof: z = a + b·x + c·y (the survey's datum, m), and the returns on it. */
export interface FittedPlane {
  a: number;
  b: number;
  c: number;
  /** Indices of the returns on this face (its connected patch). */
  members: number[];
  slopeDeg: number;
  /** Compass degrees the face falls toward (null for a level face). */
  fallDeg: number | null;
}

const zOf = (p: Pick<FittedPlane, "a" | "b" | "c">, x: number, y: number) => p.a + p.b * x + p.c * y;

/** Least squares z = a + b x + c y over the given returns (null when they lie on a line). */
function lsPlane(xs: number[], ys: number[], zs: number[], idx: readonly number[]): { a: number; b: number; c: number } | null {
  const m = idx.length;
  if (m < 3) return null;
  let cx = 0, cy = 0, cz = 0;
  for (const i of idx) (cx += xs[i]!), (cy += ys[i]!), (cz += zs[i]!);
  (cx /= m), (cy /= m), (cz /= m);
  let sxx = 0, sxy = 0, syy = 0, sxz = 0, syz = 0;
  for (const i of idx) {
    const dx = xs[i]! - cx, dy = ys[i]! - cy, dz = zs[i]! - cz;
    (sxx += dx * dx), (sxy += dx * dy), (syy += dy * dy), (sxz += dx * dz), (syz += dy * dz);
  }
  const det = sxx * syy - sxy * sxy;
  if (Math.abs(det) < 1e-9 * Math.max(1, sxx * syy)) return null;
  const b = (syy * sxz - sxy * syz) / det, c = (sxx * syz - sxy * sxz) / det;
  return { a: cz - b * cx - c * cy, b, c };
}

const slopeOf = (b: number, c: number) => (Math.atan(Math.hypot(b, c)) * 180) / Math.PI;
const fallOf = (b: number, c: number) => (Math.hypot(b, c) < 1e-6 ? null : (((Math.atan2(-b, -c) * 180) / Math.PI + 360) % 360));

/** A small seeded generator (Park–Miller): the same returns give the same planes. */
function sampler(seed: number) {
  let s = Math.floor(Math.abs(seed)) % 2147483646 + 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** The largest connected patch of `idx` (returns within `linkM` of each other, by 1 m cells and their neighbours). */
function largestPatch(xs: number[], ys: number[], idx: number[], linkM = 1.5): number[] {
  const cell = linkM;
  const cells = new Map<string, number[]>();
  const key = (i: number) => `${Math.floor(xs[i]! / cell)},${Math.floor(ys[i]! / cell)}`;
  for (const i of idx) {
    const k = key(i);
    const l = cells.get(k);
    if (l) l.push(i);
    else cells.set(k, [i]);
  }
  const seen = new Set<string>();
  let best: number[] = [];
  for (const start of cells.keys()) {
    if (seen.has(start)) continue;
    const patch: number[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const k = stack.pop()!;
      patch.push(...cells.get(k)!);
      const [a, b] = k.split(",").map(Number) as [number, number];
      for (let da = -1; da <= 1; da++)
        for (let db = -1; db <= 1; db++) {
          const n = `${a + da},${b + db}`;
          if (!seen.has(n) && cells.has(n)) seen.add(n), stack.push(n);
        }
    }
    if (patch.length > best.length) best = patch;
  }
  return best;
}

/**
 * The planes a roof's returns lie on (`points` as x, y, z triples in a planar frame of ground metres), largest
 * first, by RANSAC: each a connected patch of at least `MIN_FACE_SHARE` of the returns.
 */
export function ransacPlanes(points: number[], { tolM = PLANE_TOL_M, iterations = 160 }: { tolM?: number; iterations?: number } = {}): FittedPlane[] {
  const n = points.length / 3;
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(points[i * 3]!), ys.push(points[i * 3 + 1]!), zs.push(points[i * 3 + 2]!);
  const minFace = Math.max(MIN_FACE_RETURNS, Math.ceil(MIN_FACE_SHARE * n));
  const rnd = sampler(n * 7919 + Math.round((xs[0] ?? 0) * 1000) + Math.round((zs[0] ?? 0) * 100));
  // Neighbours for the sample's second and third returns: 3 m cells.
  const C = 3;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const k = `${Math.floor(xs[i]! / C)},${Math.floor(ys[i]! / C)}`;
    const l = grid.get(k);
    if (l) l.push(i);
    else grid.set(k, [i]);
  }
  const maxGrad = Math.tan((MAX_FACE_SLOPE_DEG * Math.PI) / 180);
  let left = new Set(Array.from({ length: n }, (_, i) => i));
  const planes: FittedPlane[] = [];
  const onPlane = (p: { a: number; b: number; c: number }, pool: Iterable<number>) => {
    const out: number[] = [];
    for (const i of pool) if (Math.abs(zs[i]! - zOf(p, xs[i]!, ys[i]!)) <= tolM) out.push(i);
    return out;
  };
  while (planes.length < MAX_FACES && left.size >= minFace) {
    const pool = [...left];
    let best: { a: number; b: number; c: number } | null = null, bestCount = 0;
    for (let it = 0; it < iterations; it++) {
      const i = pool[Math.floor(rnd() * pool.length)]!;
      const gx = Math.floor(xs[i]! / C), gy = Math.floor(ys[i]! / C);
      const near: number[] = [];
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const j of grid.get(`${gx + a},${gy + b}`) ?? []) if (j !== i && left.has(j)) near.push(j);
      if (near.length < 2) continue;
      const j = near[Math.floor(rnd() * near.length)]!, k = near[Math.floor(rnd() * near.length)]!;
      if (j === k) continue;
      const p = lsPlane(xs, ys, zs, [i, j, k]);
      if (!p || Math.hypot(p.b, p.c) > maxGrad) continue;
      let count = 0;
      for (const q of pool) if (Math.abs(zs[q]! - zOf(p, xs[q]!, ys[q]!)) <= tolM) count++;
      if (count > bestCount) (best = p), (bestCount = count);
    }
    if (!best || bestCount < minFace) break;
    // Refit on the inliers, twice, then keep the largest connected patch of them and refit on it.
    let p = best;
    let members = onPlane(p, pool);
    for (let r = 0; r < 2; r++) {
      const q = lsPlane(xs, ys, zs, members);
      if (!q || Math.hypot(q.b, q.c) > maxGrad) break;
      p = q;
      members = onPlane(p, pool);
    }
    members = largestPatch(xs, ys, members);
    const q = lsPlane(xs, ys, zs, members);
    if (q && Math.hypot(q.b, q.c) <= maxGrad) p = q;
    if (members.length < minFace) break;
    planes.push({ ...p, members, slopeDeg: slopeOf(p.b, p.c), fallDeg: fallOf(p.b, p.c) });
    const taken = new Set(members);
    left = new Set(pool.filter((i) => !taken.has(i)));
  }
  return planes;
}

/** Each face's score, s0 + s·q, highest where it is the roof: the planes' heights turned down, then trained. */
const SCORE_PER_M = 2;

/**
 * Scores for the faces (in the planes' frame) such that each face is the highest score over the returns it holds:
 * started from −SCORE_PER_M × its height (the lowest plane wins, so faces that meet do so where their planes meet),
 * then a softmax trained on the returns by gradient steps, its change from the start held small (L2), so a boundary
 * the data does not move stays where the planes meet.
 */
export function faceScores(planes: readonly FittedPlane[], points: number[]): Array<{ s0: number; s: Vec2 }> {
  const K = planes.length;
  const base = planes.map((p) => ({ s0: -SCORE_PER_M * p.a, s: [-SCORE_PER_M * p.b, -SCORE_PER_M * p.c] as Vec2 }));
  if (K < 2) return base;
  // The training returns: each face's members, at most 400 a face, in normalized coordinates.
  const xs: number[] = [], ys: number[] = [], lab: number[] = [];
  planes.forEach((p, k) => {
    const step = Math.max(1, Math.floor(p.members.length / 400));
    for (let m = 0; m < p.members.length; m += step) {
      const i = p.members[m]!;
      xs.push(points[i * 3]!), ys.push(points[i * 3 + 1]!), lab.push(k);
    }
  });
  const N = lab.length;
  let cx = 0, cy = 0;
  for (let i = 0; i < N; i++) (cx += xs[i]!), (cy += ys[i]!);
  (cx /= N), (cy /= N);
  let S = 1e-6;
  for (let i = 0; i < N; i++) S = Math.max(S, Math.abs(xs[i]! - cx), Math.abs(ys[i]! - cy));
  const u = xs.map((x) => (x - cx) / S), v = ys.map((y) => (y - cy) / S);
  // The start in normalized coordinates: s_k = A_k + B_k u + C_k v.
  const A0 = base.map((b) => b.s0 + b.s[0] * cx + b.s[1] * cy), B0 = base.map((b) => b.s[0] * S), C0 = base.map((b) => b.s[1] * S);
  const d = planes.map(() => [0, 0, 0]);
  const vel = planes.map(() => [0, 0, 0]);
  const lambda = 0.001, rate = 1.5, momentum = 0.8;
  const sc = new Float64Array(K);
  for (let it = 0; it < 300; it++) {
    const g = planes.map(() => [0, 0, 0]);
    for (let i = 0; i < N; i++) {
      let mx = -Infinity;
      for (let k = 0; k < K; k++) {
        sc[k] = A0[k]! + d[k]![0]! + (B0[k]! + d[k]![1]!) * u[i]! + (C0[k]! + d[k]![2]!) * v[i]!;
        mx = Math.max(mx, sc[k]!);
      }
      let z = 0;
      for (let k = 0; k < K; k++) z += sc[k] = Math.exp(sc[k]! - mx);
      for (let k = 0; k < K; k++) {
        const r = sc[k]! / z - (lab[i] === k ? 1 : 0);
        if (r === 0) continue;
        g[k]![0]! += r;
        g[k]![1]! += r * u[i]!;
        g[k]![2]! += r * v[i]!;
      }
    }
    for (let k = 0; k < K; k++)
      for (let j = 0; j < 3; j++) {
        const grad = g[k]![j]! / N + lambda * d[k]![j]!;
        vel[k]![j] = momentum * vel[k]![j]! - rate * grad;
        d[k]![j]! += vel[k]![j]!;
      }
  }
  // Back to the planes' frame: s = A + B (x − cx)/S + C (y − cy)/S.
  return planes.map((_, k) => {
    const A = A0[k]! + d[k]![0]!, B = (B0[k]! + d[k]![1]!) / S, C = (C0[k]! + d[k]![2]!) / S;
    return { s0: A - B * cx - C * cy, s: [B, C] as Vec2 };
  });
}

/** The face whose score is highest at q. */
export function faceAt(faces: ReadonlyArray<{ s0: number; s: Vec2 }>, q: Vec2): number {
  let best = 0, bs = -Infinity;
  faces.forEach((f, k) => {
    const s = f.s0 + f.s[0] * q[0] + f.s[1] * q[1];
    if (s > bs) (bs = s), (best = k);
  });
  return best;
}

/** A roof fitted as several planes, in the frame of the points (`frame` is the footprint in it). */
export interface PlanesFit {
  planes: FittedPlane[];
  /** Each face: its plane (m above `eaveZ`) and its score, in the points' frame. */
  faces: RoofFace[];
  eaveZ: number;
  topZ: number;
  /** The rms of the returns within 3 robust σ (at least 0.4 m) of the drawn roof, and how many those are. */
  rmsM: number;
  inliers: number;
  n: number;
  /** The share of all the returns within `support` metres of the drawn roof. */
  support: number;
  /** The shape the faces read as: what a `roof:shape` tag would say. */
  shape: RoofShape;
  /** How the faces read: "2 faces falling opposite ways", "3 levels"… */
  reading: string;
}

const pct = (v: number[], q: number) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]! : 0;
};

/** The angle (0–180°) between two compass headings. */
const turn = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/**
 * The shape a set of faces reads as. Level faces only: flat (stepped where their levels differ). One sloped face of
 * note: skillion. Sloped faces falling two opposite ways: gabled; falling three or four ways round the footprint: hipped
 * (pyramidal where four meet over a near-square footprint), unless they fall two ways along each of two wings (a
 * cross-gable), which reads gabled.
 */
export function readFaces(planes: readonly FittedPlane[], footprint: Vec2[], n: number): { shape: RoofShape; reading: string } {
  const major = planes.filter((p) => p.members.length >= Math.max(MIN_FACE_RETURNS, 0.08 * n));
  const sloped = major.filter((p) => p.slopeDeg >= LEVEL_DEG);
  const levels = major.length - sloped.length;
  if (!sloped.length) return { shape: "flat", reading: levels > 1 ? `${levels} levels` : "1 level" };
  const share = sloped.reduce((a, p) => a + p.members.length, 0) / Math.max(1, major.reduce((a, p) => a + p.members.length, 0));
  // A flat roof with a sloped face of under a third (an awning, a dormer's cheek) is still flat.
  if (share < 1 / 3) return { shape: "flat", reading: `${levels} level${levels > 1 ? "s" : ""} and ${sloped.length} small sloped face${sloped.length > 1 ? "s" : ""}` };
  if (sloped.length === 1) return { shape: "skillion", reading: `1 sloped face${levels ? ` and ${levels} level${levels > 1 ? "s" : ""}` : ""}` };
  // The directions the sloped faces fall, clustered at 30°.
  const dirs: number[] = [];
  for (const p of sloped) if (p.fallDeg !== null && !dirs.some((d) => turn(d, p.fallDeg!) < 30)) dirs.push(p.fallDeg);
  const opposite = (a: number, b: number) => turn(a, b) > 150;
  const pairs = dirs.filter((a) => dirs.some((b) => opposite(a, b))).length / 2;
  const ways = dirs.length;
  const tail = `${sloped.length} sloped faces falling ${ways} way${ways > 1 ? "s" : ""}${levels ? `, ${levels} level${levels > 1 ? "s" : ""}` : ""}`;
  if (ways === 1) return { shape: "skillion", reading: `${tail} (stepped)` };
  if (ways === 2) return { shape: pairs >= 1 ? "gabled" : "hipped", reading: tail };
  // Three or four ways: a hip falls every way from one ridge, and its faces' members reach the footprint's middle line
  // from both ends; a cross-gable's two wings each fall two ways. Told apart by how many faces fall each way.
  const perWay = dirs.map((d) => sloped.filter((p) => p.fallDeg !== null && turn(d, p.fallDeg) < 30).length);
  if (sloped.length >= 4 && perWay.filter((c) => c >= 2).length >= 2) return { shape: "gabled", reading: `${tail} (cross-gabled)` };
  if (ways >= 4 && sloped.length === 4) {
    const r = minimumRectangle(footprint);
    if (r.halfLength < 1.25 * r.halfWidth) return { shape: "pyramidal", reading: tail };
  }
  return { shape: "hipped", reading: tail };
}

/**
 * A roof's returns fitted as several planes (`ransacPlanes`), each face's region by `faceScores`, the roof between
 * the returns' 2nd and 98th percentile heights. Null where no face is found.
 */
export function fitRoofPlanes(footprint: Vec2[], points: number[], supportM: number): PlanesFit | null {
  const n = points.length / 3;
  const planes = ransacPlanes(points);
  if (!planes.length) return null;
  const scores = faceScores(planes, points);
  const held = planes.flatMap((p) => p.members.map((i) => points[i * 3 + 2]!));
  const eaveZ = pct(held, 0.02), topZ = Math.max(eaveZ, pct(held, 0.98));
  const res: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = points[i * 3]!, y = points[i * 3 + 1]!;
    const k = faceAt(scores, [x, y]);
    const z = Math.min(topZ, Math.max(eaveZ, zOf(planes[k]!, x, y)));
    res.push(points[i * 3 + 2]! - z);
  }
  const sigma = 1.4826 * pct(res.map(Math.abs), 0.5);
  const thr = Math.max(0.4, 3 * sigma);
  const inl = res.filter((v) => Math.abs(v) <= thr);
  const { shape, reading } = readFaces(planes, footprint, n);
  return {
    planes,
    faces: planes.map((p, k) => ({ c0: p.a - eaveZ, c: [p.b, p.c], s0: scores[k]!.s0, s: scores[k]!.s })),
    eaveZ,
    topZ,
    rmsM: Math.sqrt(inl.reduce((a, v) => a + v * v, 0) / Math.max(1, inl.length)),
    inliers: inl.length,
    n,
    support: res.filter((v) => Math.abs(v) <= supportM).length / Math.max(1, n),
    shape,
    reading,
  };
}
