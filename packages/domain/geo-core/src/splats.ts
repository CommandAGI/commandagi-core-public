// CAPTURED PLACES AS GAUSSIAN SPLATS — the pure parts of the Matrix's splat layer (docs/worlds-and-runs.md § the
// Matrix's captured places): a capture's file format, its georeference to the world's ENU frame, its tiles, its levels
// of detail and which level a viewer draws within a budget, the licence gate a capture passes before anything draws
// it, and a capture as a document declares it (`<capture src at>`): where its `src` is read, the scene transform of its
// geo pose, and the tiles and levels one `.ply` or `.spz` file makes in memory.
//
// A capture is a folder: `capture.json` (this file's `SplatCapture`) and one `.spz` file per tile and level,
// `<level>/<tile key>.spz`. Positions are metres in the capture's own ENU frame at `origin` (x east, y north, z up).
// The file is Niantic's `.spz` (github.com/nianticlabs/spz, version 2): gzip over a 16-byte header and the splats'
// columns, positions as 24-bit fixed point, scales as log bytes, rotations as three bytes, opacity and the degree-0
// colour as bytes, then the spherical harmonics of degree 1 to 3 (view-dependent colour) as bytes. Its axes are the
// capture's ENU, not the RUB (right, up, back) of Niantic's own tools: `capture.json` says so (`axes`). This file
// writes the payload (`encodeSpz`); the 3D app's `io/splatCompressed.ts` `parseSpzRaw` reads it, as it reads any `.spz`.
//
// Pure: arithmetic over typed arrays. The capture pipeline (`scripts/workbench/matrix-capture.mjs`) and the 3D app's
// viewer (`ui/ui/splatCaptures.ts`) both call these, so a capture is cut and drawn by the same rules.

import { enuBasis, geodeticToEnu, type Geodetic } from "./geodesy.js";
import type { GroundProvenance } from "./ground-sources.js";

export type Vec3 = [number, number, number];
/** A 3 × 3 matrix, row-major. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

/**
 * Splats as columns: n positions (m), scales (standard deviations, m), rotations (unit quaternions w, x, y, z), RGBA
 * 0–1 (RGB the degree-0 colour, 0.5 + C0 · DC), and the higher spherical-harmonic coefficients: `shRest(shDegree)` of
 * them a splat, each R G B, coefficient-major (gsplat's real basis, as the trainer wrote them).
 */
export interface SplatCloud {
  count: number;
  positions: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
  colors: Float32Array;
  shDegree: number;
  sh: Float32Array;
}

/** The SH coefficients a splat carries beyond the degree-0 colour: (degree + 1)² − 1. */
export const shRest = (degree: number): number => (degree + 1) * (degree + 1) - 1;

export function emptyCloud(n: number, shDegree = 0): SplatCloud {
  return { count: n, positions: new Float32Array(n * 3), scales: new Float32Array(n * 3), rotations: new Float32Array(n * 4), colors: new Float32Array(n * 4), shDegree, sh: new Float32Array(n * shRest(shDegree) * 3) };
}

// ── the .spz file (Niantic's version 2, the payload before its gzip) ───────────────────────────────────────────

const SPZ_MAGIC = 0x5053474e; // "NGSP"
const SPZ_VERSION = 2;
/** Positions to 1/4096 m (a quarter millimetre), within ±2 km of the capture's origin. */
const SPZ_FRACTIONAL_BITS = 12;
const SPZ_COLOR_SCALE = 0.15;
const SH_C0 = 0.28209479177387814;

const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

/**
 * A cloud as a `.spz` payload, not yet gzipped (the caller gzips: Node's zlib in the pipeline). The layout, every
 * column over all splats in turn: positions 3 × int24 at SPZ_FRACTIONAL_BITS, alphas u8, colours 3 × u8 ((DC · 0.15 +
 * 0.5) · 255), scales 3 × u8 ((ln s + 10) · 16), rotations 3 × u8 (x y z · 127.5 + 127.5, w ≥ 0 implied), SH u8
 * (coefficient · 128 + 128). The header: magic, version, count (u32 each), degree, fractional bits, flags, 0.
 */
export function encodeSpz(c: SplatCloud): Uint8Array {
  const n = c.count, rest = shRest(c.shDegree);
  const out = new Uint8Array(16 + n * (9 + 1 + 3 + 3 + 3 + rest * 3));
  const view = new DataView(out.buffer);
  view.setUint32(0, SPZ_MAGIC, true);
  view.setUint32(4, SPZ_VERSION, true);
  view.setUint32(8, n, true);
  out[12] = c.shDegree;
  out[13] = SPZ_FRACTIONAL_BITS;
  out[14] = 0;
  out[15] = 0;
  const lim = 2 ** 23 - 1;
  let o = 16;
  for (let i = 0; i < n * 3; i++) {
    const v = Math.max(-lim, Math.min(lim, Math.round(c.positions[i]! * (1 << SPZ_FRACTIONAL_BITS)))) & 0xffffff;
    out[o++] = v & 0xff, out[o++] = (v >> 8) & 0xff, out[o++] = (v >> 16) & 0xff;
  }
  for (let i = 0; i < n; i++) out[o++] = byte(c.colors[i * 4 + 3]! * 255);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) out[o++] = byte((((c.colors[i * 4 + k]! - 0.5) / SH_C0) * SPZ_COLOR_SCALE + 0.5) * 255);
  for (let i = 0; i < n * 3; i++) out[o++] = byte((Math.log(Math.max(c.scales[i]!, 1e-30)) + 10) * 16);
  for (let i = 0; i < n; i++) {
    const q = normalisedQuat(c.rotations, i);
    for (let k = 1; k < 4; k++) out[o++] = byte(q[k]! * 127.5 + 127.5);
  }
  for (let i = 0; i < n * rest * 3; i++) out[o++] = byte(c.sh[i]! * 128 + 128);
  return out;
}

function normalisedQuat(r: Float32Array, i: number): [number, number, number, number] {
  const w = r[i * 4]!, x = r[i * 4 + 1]!, y = r[i * 4 + 2]!, z = r[i * 4 + 3]!;
  const m = Math.hypot(w, x, y, z) || 1;
  // q and −q are one rotation; the file keeps w ≥ 0 so a byte's sign is never lost to rounding at w ≈ 0.
  const s = w < 0 ? -1 / m : 1 / m;
  return [w * s, x * s, y * s, z * s];
}

// ── rotations and covariances ───────────────────────────────────────────────────────────────────────────────────

export function quatToMat([w, x, y, z]: readonly number[]): Mat3 {
  return [
    1 - 2 * (y! * y! + z! * z!), 2 * (x! * y! - w! * z!), 2 * (x! * z! + w! * y!),
    2 * (x! * y! + w! * z!), 1 - 2 * (x! * x! + z! * z!), 2 * (y! * z! - w! * x!),
    2 * (x! * z! - w! * y!), 2 * (y! * z! + w! * x!), 1 - 2 * (x! * x! + y! * y!),
  ];
}

/** The unit quaternion (w, x, y, z, w ≥ 0) of a rotation matrix (Shepperd's method). */
export function matToQuat(m: Mat3): [number, number, number, number] {
  const [a, b, c, d, e, f, g, h, k] = m;
  const t = a + e + k;
  let q: [number, number, number, number];
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [s / 4, (h - f) / s, (c - g) / s, (d - b) / s];
  } else if (a > e && a > k) {
    const s = Math.sqrt(1 + a - e - k) * 2;
    q = [(h - f) / s, s / 4, (b + d) / s, (c + g) / s];
  } else if (e > k) {
    const s = Math.sqrt(1 + e - a - k) * 2;
    q = [(c - g) / s, (b + d) / s, s / 4, (f + h) / s];
  } else {
    const s = Math.sqrt(1 + k - a - e) * 2;
    q = [(d - b) / s, (c + g) / s, (f + h) / s, s / 4];
  }
  const n = Math.hypot(...q) * (q[0] < 0 ? -1 : 1);
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

export function mulMat(a: Mat3, b: Mat3): Mat3 {
  const o = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[i * 3 + j] = o[i * 3 + j]! + a[i * 3 + k]! * b[k * 3 + j]!;
  return o;
}

export function mulVec(m: Mat3, v: readonly number[]): Vec3 {
  return [m[0] * v[0]! + m[1] * v[1]! + m[2] * v[2]!, m[3] * v[0]! + m[4] * v[1]! + m[5] * v[2]!, m[6] * v[0]! + m[7] * v[1]! + m[8] * v[2]!];
}

export function transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

/** A splat's covariance Σ = R diag(s²) Rᵀ as its six entries [xx, xy, xz, yy, yz, zz]. */
export function covarianceOf(c: SplatCloud, i: number): [number, number, number, number, number, number] {
  const R = quatToMat(normalisedQuat(c.rotations, i));
  const d = [c.scales[i * 3]! ** 2, c.scales[i * 3 + 1]! ** 2, c.scales[i * 3 + 2]! ** 2];
  const e = (r: number, s: number) => R[r * 3]! * R[s * 3]! * d[0]! + R[r * 3 + 1]! * R[s * 3 + 1]! * d[1]! + R[r * 3 + 2]! * R[s * 3 + 2]! * d[2]!;
  return [e(0, 0), e(0, 1), e(0, 2), e(1, 1), e(1, 2), e(2, 2)];
}

/**
 * The eigen-decomposition of a symmetric 3 × 3 matrix by Jacobi rotations: eigenvalues and the matrix whose columns
 * are their unit eigenvectors (a proper rotation: determinant +1).
 */
export function symmetricEigen3([xx, xy, xz, yy, yz, zz]: readonly number[]): { values: Vec3; vectors: Mat3 } {
  const a = [[xx!, xy!, xz!], [xy!, yy!, yz!], [xz!, yz!, zz!]];
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 32; sweep++) {
    const off = a[0]![1]! ** 2 + a[0]![2]! ** 2 + a[1]![2]! ** 2;
    if (off < 1e-30 * (a[0]![0]! ** 2 + a[1]![1]! ** 2 + a[2]![2]! ** 2 + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      const apq = a[p]![q]!;
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
      for (let k = 0; k < 3; k++) {
        const akp = a[k]![p]!, akq = a[k]![q]!;
        a[k]![p] = cs * akp - sn * akq;
        a[k]![q] = sn * akp + cs * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[p]![k]!, aqk = a[q]![k]!;
        a[p]![k] = cs * apk - sn * aqk;
        a[q]![k] = sn * apk + cs * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[k]![p]!, vkq = v[k]![q]!;
        v[k]![p] = cs * vkp - sn * vkq;
        v[k]![q] = sn * vkp + cs * vkq;
      }
    }
  }
  const m = [v[0]![0]!, v[0]![1]!, v[0]![2]!, v[1]![0]!, v[1]![1]!, v[1]![2]!, v[2]![0]!, v[2]![1]!, v[2]![2]!] as Mat3;
  if (det(m) < 0) for (const r of [2, 5, 8]) m[r] = -m[r]!;
  return { values: [a[0]![0]!, a[1]![1]!, a[2]![2]!], vectors: m };
}

export function det(m: Mat3): number {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}

/** Scales and rotation of the Gaussian whose covariance is `cov` (the inverse of `covarianceOf`). */
export function fromCovariance(cov: readonly number[]): { scale: Vec3; quat: [number, number, number, number] } {
  const { values, vectors } = symmetricEigen3(cov);
  return { scale: values.map((x) => Math.sqrt(Math.max(x, 1e-12))) as Vec3, quat: matToQuat(vectors) };
}

// ── the georeference ────────────────────────────────────────────────────────────────────────────────────────────

/** p ↦ scale · R p + t: a structure-from-motion frame taken to the capture's ENU metres. */
export interface Similarity {
  scale: number;
  rotation: Mat3;
  translation: Vec3;
}

export function applySimilarity(s: Similarity, p: readonly number[]): Vec3 {
  const r = mulVec(s.rotation, p);
  return [s.scale * r[0] + s.translation[0], s.scale * r[1] + s.translation[1], s.scale * r[2] + s.translation[2]];
}

/** The rotation taking unit direction a to unit direction b (Rodrigues; a half turn about a perpendicular when opposite). */
export function rotationBetween(a: readonly number[], b: readonly number[]): Mat3 {
  const u = unit(a), w = unit(b);
  const v = cross(u, w);
  const c = u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
  if (c < -1 + 1e-12) {
    const p = unit(Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]));
    return [2 * p[0] * p[0] - 1, 2 * p[0] * p[1], 2 * p[0] * p[2], 2 * p[1] * p[0], 2 * p[1] * p[1] - 1, 2 * p[1] * p[2], 2 * p[2] * p[0], 2 * p[2] * p[1], 2 * p[2] * p[2] - 1];
  }
  const k = 1 / (1 + c);
  return [
    1 - k * (v[1] * v[1] + v[2] * v[2]), k * v[0] * v[1] - v[2], k * v[0] * v[2] + v[1],
    k * v[0] * v[1] + v[2], 1 - k * (v[0] * v[0] + v[2] * v[2]), k * v[1] * v[2] - v[0],
    k * v[0] * v[2] - v[1], k * v[1] * v[2] + v[0], 1 - k * (v[0] * v[0] + v[1] * v[1]),
  ];
}

const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
function unit(a: readonly number[]): Vec3 {
  const m = Math.hypot(a[0]!, a[1]!, a[2]!) || 1;
  return [a[0]! / m, a[1]! / m, a[2]! / m];
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN;
};

/**
 * The similarity from a structure-from-motion frame to ENU, fitted to camera centres whose places are known (a phone's
 * GPS, east and north; the ground's height plus the camera's height above it, up), with `up`, the frame's vertical
 * (the mean of the cameras' up directions: a camera in a car or a hand is held level, give or take its roll).
 *
 * A street capture's cameras lie near one line, which leaves its roll about that line free in a plain 3D fit; taking
 * up from the cameras fixes it. So: rotate `up` to +z, fit scale, heading and the east–north offset in the plane
 * (Umeyama's least squares in 2D), take the up offset as the median, then refit without the cameras whose residual is
 * more than `outlierFactor` × the median residual (a GPS fix that jumped), and last take out the tilt the cameras'
 * up carries (below). Residuals are horizontal metres.
 */
export function fitUprightSimilarity(
  src: readonly Vec3[],
  dst: readonly Vec3[],
  up: readonly number[],
  opts: { outlierFactor?: number; rounds?: number; tiltRidgeM?: number } = {},
): { similarity: Similarity; residualsM: number[]; inliers: boolean[]; rmsM: number; tiltDeg: number } {
  if (src.length !== dst.length || src.length < 3) throw new Error(`a georeference needs three or more cameras with places, not ${src.length}`);
  const level = rotationBetween(up, [0, 0, 1]);
  const lifted = src.map((p) => mulVec(level, p));
  let inliers = src.map(() => true);
  let sim: Similarity = { scale: 1, rotation: level, translation: [0, 0, 0] };
  let residualsM: number[] = [];
  const rounds = opts.rounds ?? 3, factor = opts.outlierFactor ?? 3;
  for (let round = 0; round < rounds; round++) {
    const idx = inliers.flatMap((ok, i) => (ok ? [i] : []));
    if (idx.length < 3) break;
    const mx = mean2(idx.map((i) => lifted[i]!)), my = mean2(idx.map((i) => dst[i]!));
    let sxx = 0, sxy = 0, syx = 0, syy = 0, varX = 0;
    for (const i of idx) {
      const ax = lifted[i]![0] - mx[0], ay = lifted[i]![1] - mx[1];
      const bx = dst[i]![0] - my[0], by = dst[i]![1] - my[1];
      sxx += bx * ax, sxy += bx * ay, syx += by * ax, syy += by * ay;
      varX += ax * ax + ay * ay;
    }
    // The 2D rotation maximising the trace of Rᵀ·Σ(b aᵀ), and the scale that goes with it (Umeyama 1991, eq. 40–42).
    const theta = Math.atan2(syx - sxy, sxx + syy);
    const c = Math.cos(theta), s = Math.sin(theta);
    const scale = ((sxx + syy) * c + (syx - sxy) * s) / varX;
    const yaw: Mat3 = [c, -s, 0, s, c, 0, 0, 0, 1];
    const rotation = mulMat(yaw, level);
    const tx = my[0] - scale * (c * mx[0] - s * mx[1]), ty = my[1] - scale * (s * mx[0] + c * mx[1]);
    const tz = median(idx.map((i) => dst[i]![2] - scale * lifted[i]![2]));
    sim = { scale, rotation, translation: [tx, ty, tz] };
    residualsM = src.map((p, i) => {
      const q = applySimilarity(sim, p);
      return Math.hypot(q[0] - dst[i]![0], q[1] - dst[i]![1]);
    });
    const cut = factor * Math.max(median(idx.map((i) => residualsM[i]!)), 1e-9);
    const next = residualsM.map((r) => r <= cut);
    if (next.every((v, i) => v === inliers[i])) break;
    inliers = next;
  }
  // The cameras' up has the mount's pitch in it (a phone on a dashboard looks a few degrees down), which tilts a street
  // capture along the street: 8° over 100 m is 14 m of height. The cameras' heights (the ground's, plus the camera's
  // own) fix that tilt: fit dz ≈ a·x + b·y + k over the inliers, with a ridge of `tiltRidgeM`² a camera on each slope
  // so that a direction the cameras do not span (across one straight street) keeps the cameras' up, and turn by it.
  const ridge = (opts.tiltRidgeM ?? 5) ** 2;
  let tiltRad = 0;
  for (let it = 0; it < 4; it++) {
    const idx = inliers.flatMap((ok, i) => (ok ? [i] : []));
    const q = idx.map((i) => applySimilarity(sim, src[i]!));
    const c: Vec3 = [0, 1, 2].map((k) => q.reduce((a, p) => a + p[k]!, 0) / q.length) as Vec3;
    let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sz = 0, sxz = 0, syz = 0;
    q.forEach((p, n) => {
      const x = p[0] - c[0], y = p[1] - c[1], dz = dst[idx[n]!]![2] - p[2];
      sxx += x * x, sxy += x * y, syy += y * y, sx += x, sy += y, sz += dz, sxz += x * dz, syz += y * dz;
    });
    const lam = ridge * q.length;
    const [a, b, k] = solve3([sxx + lam, sxy, sx, sxy, syy + lam, sy, sx, sy, q.length], [sxz, syz, sz]);
    // A small turn about the centroid: its z change at (x, y) is ω_x·y − ω_y·x, so ω = (b, −a, 0).
    const w = Math.hypot(a, b);
    const turn = w > 1e-12 ? quatToMat([Math.cos(w / 2), (b / w) * Math.sin(w / 2), (-a / w) * Math.sin(w / 2), 0]) : quatToMat([1, 0, 0, 0]);
    const moved = mulVec(turn, [sim.translation[0] - c[0], sim.translation[1] - c[1], sim.translation[2] - c[2]]);
    sim = { scale: sim.scale, rotation: mulMat(turn, sim.rotation), translation: [moved[0] + c[0], moved[1] + c[1], moved[2] + c[2] + k] };
    tiltRad += w;
    if (w < 1e-6) break;
  }
  residualsM = src.map((p, i) => {
    const q = applySimilarity(sim, p);
    return Math.hypot(q[0] - dst[i]![0], q[1] - dst[i]![1]);
  });
  const kept = residualsM.filter((_, i) => inliers[i]);
  return { similarity: sim, residualsM, inliers, rmsM: Math.sqrt(kept.reduce((a, r) => a + r * r, 0) / Math.max(1, kept.length)), tiltDeg: (tiltRad * 180) / Math.PI };
}

/** x of the 3 × 3 system M x = r (Cramer's rule; the systems here are small and well posed by their ridge). */
function solve3(m: readonly number[], r: readonly number[]): Vec3 {
  const d = det(m as Mat3);
  const col = (k: number) => det(m.map((v, i) => (i % 3 === k ? r[Math.floor(i / 3)]! : v)) as Mat3) / d;
  return [col(0), col(1), col(2)];
}

const mean2 = (ps: readonly (readonly number[])[]): [number, number] => [ps.reduce((a, p) => a + p[0]!, 0) / ps.length, ps.reduce((a, p) => a + p[1]!, 0) / ps.length];

/**
 * The cloud moved by a similarity: positions mapped, scales multiplied, rotations composed, and the view-dependent
 * colour turned with the frame (`shRotation`), so a splat looks the same from the same place after the move.
 */
export function transformCloud(c: SplatCloud, s: Similarity): SplatCloud {
  const out = emptyCloud(c.count, c.shDegree);
  const q = matToQuat(s.rotation);
  const bands = shRotation(s.rotation, c.shDegree);
  const rest = shRest(c.shDegree);
  for (let i = 0; i < c.count; i++) {
    const p = applySimilarity(s, [c.positions[i * 3]!, c.positions[i * 3 + 1]!, c.positions[i * 3 + 2]!]);
    out.positions.set(p, i * 3);
    for (let k = 0; k < 3; k++) out.scales[i * 3 + k] = c.scales[i * 3 + k]! * s.scale;
    out.rotations.set(mulQuat(q, normalisedQuat(c.rotations, i)), i * 4);
    out.colors.set(c.colors.subarray(i * 4, i * 4 + 4), i * 4);
    let first = 0;
    for (const M of bands) {
      const m = Math.sqrt(M.length);
      for (let ch = 0; ch < 3; ch++)
        for (let j = 0; j < m; j++) {
          let v = 0;
          for (let k = 0; k < m; k++) v += M[j * m + k]! * c.sh[(i * rest + first + k) * 3 + ch]!;
          out.sh[(i * rest + first + j) * 3 + ch] = v;
        }
      first += m;
    }
  }
  return out;
}

// ── spherical harmonics ─────────────────────────────────────────────────────────────────────────────────────────

/** gsplat's real SH basis of degrees 1–3 at a unit direction (its constants and signs, `spherical_harmonics.cuh`). */
export function shBasis(d: readonly number[], degree: number): number[] {
  const [x, y, z] = d as [number, number, number];
  const out: number[] = [];
  if (degree >= 1) out.push(-0.4886025119029199 * y, 0.4886025119029199 * z, -0.4886025119029199 * x);
  if (degree >= 2) {
    const xx = x * x, yy = y * y, zz = z * z;
    out.push(1.0925484305920792 * x * y, -1.0925484305920792 * y * z, 0.31539156525252005 * (2 * zz - xx - yy), -1.0925484305920792 * x * z, 0.5462742152960396 * (xx - yy));
  }
  if (degree >= 3) {
    const xx = x * x, yy = y * y, zz = z * z;
    out.push(
      -0.5900435899266435 * y * (3 * xx - yy), 2.890611442640554 * x * y * z, -0.4570457994644658 * y * (4 * zz - xx - yy),
      0.3731763325901154 * z * (2 * zz - 3 * xx - 3 * yy), -0.4570457994644658 * x * (4 * zz - xx - yy), 1.445305721320277 * z * (xx - yy),
      -0.5900435899266435 * x * (xx - 3 * yy),
    );
  }
  return out;
}

/**
 * The matrices that turn each SH band's coefficients with a rotation R of the frame, one (2l+1)² row-major matrix per
 * band 1..degree: c′ = M c gives f′(R d) = f(d) for every direction d. Each band is closed under rotation, so M is
 * exact; it is solved here by least squares over directions (no Wigner recurrences to get the signs of): on a set of
 * directions d, Y(d) · M c = Y(Rᵀ d) · c, band by band.
 */
export function shRotation(R: Mat3, degree: number): number[][] {
  const dirs: Vec3[] = [];
  // 64 directions spread over the sphere (a Fibonacci lattice): more than the 7 a degree-3 band needs.
  for (let i = 0; i < 64; i++) {
    const zz = 1 - (2 * i + 1) / 64, r = Math.sqrt(1 - zz * zz), a = i * 2.399963229728653;
    dirs.push([r * Math.cos(a), r * Math.sin(a), zz]);
  }
  const RT = transpose(R);
  const A = dirs.map((d) => shBasis(d, degree)), B = dirs.map((d) => shBasis(mulVec(RT, d), degree));
  const out: number[][] = [];
  let first = 0;
  for (let l = 1; l <= degree; l++) {
    const m = 2 * l + 1;
    // A c′ = B c on the directions, so c′ = M c with (AᵀA) M = AᵀB over this band's columns.
    const AtA = Array.from({ length: m }, () => new Array(m).fill(0)), AtB = Array.from({ length: m }, () => new Array(m).fill(0));
    for (let s = 0; s < dirs.length; s++)
      for (let j = 0; j < m; j++)
        for (let k = 0; k < m; k++) {
          AtA[j]![k] += A[s]![first + j]! * A[s]![first + k]!;
          AtB[j]![k] += A[s]![first + j]! * B[s]![first + k]!;
        }
    const X = solve(AtA, AtB);
    const M = new Array(m * m);
    for (let j = 0; j < m; j++) for (let k = 0; k < m; k++) M[j * m + k] = X[j]![k]!;
    out.push(M);
    first += m;
  }
  return out;
}

/** A X = B for a small square A (Gauss–Jordan with partial pivoting). */
function solve(A: number[][], B: number[][]): number[][] {
  const n = A.length, a = A.map((r, i) => [...r, ...B[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[p]![c]!)) p = r;
    [a[c], a[p]] = [a[p]!, a[c]!];
    const d = a[c]![c]!;
    for (let k = c; k < a[c]!.length; k++) a[c]![k]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = a[r]![c]!;
      if (f) for (let k = c; k < a[r]!.length; k++) a[r]![k]! -= f * a[c]![k]!;
    }
  }
  return a.map((r) => r.slice(n));
}

export function mulQuat(a: readonly number[], b: readonly number[]): [number, number, number, number] {
  const [aw, ax, ay, az] = a as [number, number, number, number], [bw, bx, by, bz] = b as [number, number, number, number];
  return [aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw];
}

// ── tiles and levels of detail ──────────────────────────────────────────────────────────────────────────────────

/** A capture's tiles are squares of `tileM` on its own east–north grid; a tile's key is `<tx>_<ty>`. */
export function splatTileKey(tx: number, ty: number): string {
  return `${tx}_${ty}`;
}

export function subsetCloud(c: SplatCloud, idx: ArrayLike<number>): SplatCloud {
  const out = emptyCloud(idx.length, c.shDegree);
  const r3 = shRest(c.shDegree) * 3;
  for (let j = 0; j < idx.length; j++) {
    const i = idx[j]!;
    out.positions.set(c.positions.subarray(i * 3, i * 3 + 3), j * 3);
    out.scales.set(c.scales.subarray(i * 3, i * 3 + 3), j * 3);
    out.rotations.set(c.rotations.subarray(i * 4, i * 4 + 4), j * 4);
    out.colors.set(c.colors.subarray(i * 4, i * 4 + 4), j * 4);
    out.sh.set(c.sh.subarray(i * r3, i * r3 + r3), j * r3);
  }
  return out;
}

/** Several clouds as one (the same SH degree): what the viewer sorts and draws as one, so tiles blend in order at seams. */
export function concatClouds(cs: readonly SplatCloud[]): SplatCloud {
  const deg = cs[0]?.shDegree ?? 0;
  if (cs.some((c) => c.shDegree !== deg)) throw new Error("clouds of different SH degrees are not joined");
  const out = emptyCloud(cs.reduce((n, c) => n + c.count, 0), deg);
  let n = 0;
  const r3 = shRest(deg) * 3;
  for (const c of cs) {
    out.positions.set(c.positions, n * 3), out.scales.set(c.scales, n * 3), out.rotations.set(c.rotations, n * 4), out.colors.set(c.colors, n * 4), out.sh.set(c.sh, n * r3);
    n += c.count;
  }
  return out;
}

/** The cloud cut into tiles by each splat's centre: every splat in exactly one tile. */
export function tileCloud(c: SplatCloud, tileM: number): Array<{ key: string; tx: number; ty: number; cloud: SplatCloud; min: Vec3; max: Vec3 }> {
  const groups = new Map<string, { tx: number; ty: number; idx: number[] }>();
  for (let i = 0; i < c.count; i++) {
    const tx = Math.floor(c.positions[i * 3]! / tileM), ty = Math.floor(c.positions[i * 3 + 1]! / tileM);
    const k = splatTileKey(tx, ty);
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { tx, ty, idx: [] }));
    g.idx.push(i);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, g]) => {
      const cloud = subsetCloud(c, g.idx);
      return { key, tx: g.tx, ty: g.ty, cloud, ...boundsOf(cloud) };
    });
}

/** The box around every splat's centre grown by three of its largest standard deviations (where its weight ends). */
export function boundsOf(c: SplatCloud): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < c.count; i++) {
    const g = 3 * Math.max(c.scales[i * 3]!, c.scales[i * 3 + 1]!, c.scales[i * 3 + 2]!);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, c.positions[i * 3 + k]! - g);
      max[k] = Math.max(max[k]!, c.positions[i * 3 + k]! + g);
    }
  }
  return { min, max };
}

/**
 * A coarser level of a cloud: the splats in each cube of `cellM` merged into one Gaussian by moment matching (the
 * weighted mean, and the weighted covariance of the members about it), as hierarchical 3D Gaussian splatting builds
 * its interior nodes (Kerbl et al. 2024). A member weighs its opacity times its cross-section (π (det Σ)^⅓, the area
 * of the sphere of its volume); the merged opacity keeps the members' summed weight over the merged cross-section,
 * at most 1. Colour, the view-dependent part too, is the weighted mean. A cell of one splat keeps it as it is.
 */
export function mergeCloud(c: SplatCloud, cellM: number): SplatCloud {
  const r3 = shRest(c.shDegree) * 3;
  const cells = new Map<string, number[]>();
  for (let i = 0; i < c.count; i++) {
    const k = `${Math.floor(c.positions[i * 3]! / cellM)},${Math.floor(c.positions[i * 3 + 1]! / cellM)},${Math.floor(c.positions[i * 3 + 2]! / cellM)}`;
    let a = cells.get(k);
    if (!a) cells.set(k, (a = []));
    a.push(i);
  }
  const out = emptyCloud(cells.size, c.shDegree);
  let j = 0;
  for (const idx of [...cells.keys()].sort().map((k) => cells.get(k)!)) {
    if (idx.length === 1) {
      const one = subsetCloud(c, idx);
      out.positions.set(one.positions, j * 3), out.scales.set(one.scales, j * 3), out.rotations.set(one.rotations, j * 4), out.colors.set(one.colors, j * 4), out.sh.set(one.sh, j * r3);
      j++;
      continue;
    }
    const covs = idx.map((i) => covarianceOf(c, i));
    const w = idx.map((i, n) => c.colors[i * 4 + 3]! * crossSection(covs[n]!));
    const W = w.reduce((a, b) => a + b, 0) || 1e-30;
    const m: Vec3 = [0, 0, 0];
    const col = [0, 0, 0];
    idx.forEach((i, n) => {
      for (let k = 0; k < 3; k++) m[k] = m[k]! + (w[n]! / W) * c.positions[i * 3 + k]!, col[k] = col[k]! + (w[n]! / W) * c.colors[i * 4 + k]!;
      for (let k = 0; k < r3; k++) out.sh[j * r3 + k] = out.sh[j * r3 + k]! + (w[n]! / W) * c.sh[i * r3 + k]!;
    });
    const cov = [0, 0, 0, 0, 0, 0];
    idx.forEach((i, n) => {
      const d = [c.positions[i * 3]! - m[0], c.positions[i * 3 + 1]! - m[1], c.positions[i * 3 + 2]! - m[2]];
      const s = covs[n]!, f = w[n]! / W;
      cov[0]! += f * (s[0] + d[0]! * d[0]!), cov[1]! += f * (s[1] + d[0]! * d[1]!), cov[2]! += f * (s[2] + d[0]! * d[2]!);
      cov[3]! += f * (s[3] + d[1]! * d[1]!), cov[4]! += f * (s[4] + d[1]! * d[2]!), cov[5]! += f * (s[5] + d[2]! * d[2]!);
    });
    const { scale, quat } = fromCovariance(cov);
    out.positions.set(m, j * 3);
    out.scales.set(scale, j * 3);
    out.rotations.set(quat, j * 4);
    out.colors.set([col[0]!, col[1]!, col[2]!, Math.min(1, W / crossSection(cov))], j * 4);
    j++;
  }
  return out;
}

function crossSection([xx, xy, xz, yy, yz, zz]: readonly number[]): number {
  const d = xx! * (yy! * zz! - yz! * yz!) - xy! * (xy! * zz! - yz! * xz!) + xz! * (xy! * yz! - yy! * xz!);
  return Math.PI * Math.cbrt(Math.max(d, 1e-36));
}

/** The nearest distance from a point to a box (0 inside it). */
export function distanceToBox(p: readonly number[], min: readonly number[], max: readonly number[]): number {
  let s = 0;
  for (let k = 0; k < 3; k++) {
    const d = Math.max(min[k]! - p[k]!, 0, p[k]! - max[k]!);
    s += d * d;
  }
  return Math.sqrt(s);
}

/**
 * Which level a viewer draws for a tile `distanceM` away: the coarsest level whose merge cell, seen from there,
 * spans at most `maxErrorPx` pixels at a focal length of `focalPx`. Levels are listed finest first; the finest
 * (cell 0, the trained splats) is drawn when no coarser one is fine enough. Null past `rangeM`: not drawn.
 */
export function splatLevelFor(levels: readonly { cellM: number }[], distanceM: number, focalPx: number, opts: { maxErrorPx?: number; rangeM?: number } = {}): number | null {
  if (distanceM > (opts.rangeM ?? Infinity)) return null;
  const maxErr = opts.maxErrorPx ?? 1.5;
  let pick = 0;
  for (let l = 0; l < levels.length; l++) if ((levels[l]!.cellM * focalPx) / Math.max(distanceM, 1e-6) <= maxErr) pick = l;
  return pick;
}

// ── the capture and its licence ─────────────────────────────────────────────────────────────────────────────────

/**
 * Licences of the imagery a capture was trained from that let us draw, cache and serve the capture commercially, each
 * with what it asks of the capture. A capture of any other licence is never drawn (`mayDrawCapture`).
 */
export const CAPTURE_LICENCES: Readonly<Record<string, string>> = Object.freeze({
  "public-domain": "no conditions",
  "CC0-1.0": "no conditions",
  "CC-BY-4.0": "credit the photographers",
  "CC-BY-SA-4.0": "credit the photographers; the capture, an adaptation, is shared under CC BY-SA 4.0 too",
  "own-capture": "ours: the photos were taken by our own devices",
});

export interface SplatLevel {
  /** The merge cell of this level (m); 0 for the trained splats. */
  cellM: number;
}

export interface SplatTile {
  key: string;
  /** The tile's box in the capture's ENU metres. */
  min: Vec3;
  max: Vec3;
  /** Splats in each level's file. */
  counts: number[];
}

export interface SplatCapture {
  id: string;
  name: string;
  /** The ENU frame's origin: positions are metres east, north and up of it (heights ellipsoidal, as geodesy.ts). */
  origin: Geodetic;
  tileM: number;
  levels: SplatLevel[];
  tiles: SplatTile[];
  provenance: GroundProvenance & {
    /** The cameras that took the photos. */
    devices: string[];
    /** The day the photos were taken (ISO). */
    captured: string;
    /** Where the photos came from, and the page whose terms were read. */
    imagery: string;
    terms: string;
    photos: number;
  };
  /** `walls`: the fit of its wall splats onto the OSM footprints after the GPS fit (facades.ts `fitToWalls`), its residual `rmsM`. */
  georeference: { method: string; rmsM: number; cameras: number; inliers: number; walls?: { rmsM: number; pairs: number; points: number; dxM: number; dyM: number; yawDeg: number } };
  /** The tiles' axes: the capture's ENU (x east, y north, z up), not the `.spz` tools' RUB. */
  axes: "ENU";
  /** The spherical-harmonic degree of every tile (0: view-independent colour). */
  shDegree: number;
  /** How its colours meet the ground's light (`captureLight`); absent, a renderer draws the photos' colours as they are. */
  exposure?: CaptureExposure;
  /** A ref, from this file, to the run that made it. */
  run: string;
}

/**
 * A capture's colours are the photos': sRGB, at the phones' own exposure. `albedoGain` (per channel, linear) takes
 * them to the orthophoto's, fitted where the capture's road lies on the orthophoto's road; a renderer then lights a
 * splat as it lights the ground under it: linear colour × gain × E / π, E the light on level ground (sun and sky, linear
 * sRGB) at the view's instant, then the same exposure and tone curve as the ground.
 */
export interface CaptureExposure {
  albedoGain: Vec3;
  /** Splat–orthophoto pairs the gain rests on, and their spread (the 16th to 84th percentile of the ratio, green). */
  pairs: number;
  spread: [number, number];
  orthophoto: string;
  method: string;
}

/** The per-channel factor a renderer multiplies a splat's linear colour by: gain × E / π (E linear sRGB, in its light unit). */
export function captureLight(e: Pick<CaptureExposure, "albedoGain">, groundIlluminanceRgb: readonly number[]): Vec3 {
  return [0, 1, 2].map((k) => (e.albedoGain[k]! * groundIlluminanceRgb[k]!) / Math.PI) as Vec3;
}

/** Whether a capture may be drawn: its licence is one we may serve, and it says where its photos came from. */
export function mayDrawCapture(c: Pick<SplatCapture, "provenance">): { ok: true } | { ok: false; reason: string } {
  const p = c.provenance;
  if (!p || !(p.licence in CAPTURE_LICENCES)) return { ok: false, reason: `licence ${p?.licence ?? "(none)"} is not one we may serve` };
  if (!p.attribution || !p.imagery || !p.terms) return { ok: false, reason: "the capture does not say whose photos it was trained from" };
  if (!p.devices?.length || !p.captured) return { ok: false, reason: "the capture does not say which devices took it, or when" };
  return { ok: true };
}

/** Whether a place (capture ENU metres, east and north) is inside a tile of the capture: where the capture replaces a modelled building. */
export function captureCovers(c: Pick<SplatCapture, "tiles" | "tileM">, x: number, y: number, minSplats = 1): boolean {
  const key = splatTileKey(Math.floor(x / c.tileM), Math.floor(y / c.tileM));
  const t = c.tiles.find((u) => u.key === key);
  return !!t && (t.counts[0] ?? 0) >= minSplats;
}

/** The file of a tile at a level, relative to the capture's folder: a gzipped `.spz` (`encodeSpz`). */
export function splatTileFile(level: number, key: string): string {
  return `${level}/${key}.spz`;
}

// ── a capture placed by a document ─────────────────────────────────────────────────────────────────────────────

/**
 * Where a capture's frame stands on the Earth: its origin (heights ellipsoidal, as geodesy.ts) and the heading of its
 * +y axis, degrees clockwise from true north (0: the file's axes are east, north, up).
 */
export interface CaptureGeoPose {
  latDeg: number;
  lonDeg: number;
  heightM: number;
  headingDeg?: number;
}

/**
 * A captured place as a 3D document declares it (`<capture>`, 3d-core `PlacedCapture`): a ref to a capture folder's
 * `capture.json`, or to one splat file (a standard 3DGS `.ply`, or a `.spz`, in metres with z up), and where it stands.
 * One file carries no provenance of its own, so the element states it, and the licence gate reads it as a folder's.
 */
export interface PlacedCaptureRef {
  id: string;
  src: string;
  at?: CaptureGeoPose;
  captured?: string;
  source?: string;
  licence?: string;
  credit?: string;
  terms?: string;
  devices?: string[];
}

/** The levels a viewer makes in memory for one splat file, finest first (as a pipeline's `capture.json` lists them). */
export const FILE_CAPTURE_LEVELS: readonly SplatLevel[] = Object.freeze([{ cellM: 0 }, { cellM: 0.25 }, { cellM: 1 }, { cellM: 4 }]);
/** One file's tiles, as the pipeline cuts a folder's (m). */
export const FILE_CAPTURE_TILE_M = 32;

/** CommandAGI's capture folders, which the ground door (`splats`) serves by their folder's name, here and hosted. */
export const CAPTURES_FOLDER = "cloud://home/user-commandagi/assets/matrix/captures/";

/**
 * How a viewer reads a `<capture src>`: a `capture.json` in CommandAGI's capture folders goes through the ground door by
 * the folder's name (`door`); any other `capture.json` is a folder read by refs (`folder`, its tiles by paths from it);
 * a `.ply` or `.spz` is one file (`file`). Null: not a capture.
 */
export function captureSourceOf(src: string): { kind: "door"; id: string } | { kind: "folder"; dir: string } | { kind: "file"; format: "ply" | "spz" } | null {
  if (src.startsWith(CAPTURES_FOLDER)) {
    const m = /^([a-z0-9][a-z0-9-]*)\/capture\.json$/.exec(src.slice(CAPTURES_FOLDER.length));
    return m ? { kind: "door", id: m[1]! } : null;
  }
  if (/(^|\/)capture\.json$/.test(src)) return { kind: "folder", dir: src.slice(0, src.length - "capture.json".length) };
  const ext = /\.(ply|spz)$/i.exec(src)?.[1]?.toLowerCase();
  return ext === "ply" || ext === "spz" ? { kind: "file", format: ext } : null;
}

/** A capture folder's own pose: its origin, with the heading and the origin a document's `at` gives instead. */
export function capturePose(c: Pick<SplatCapture, "origin">, at?: CaptureGeoPose): CaptureGeoPose {
  return at ?? { ...c.origin, headingDeg: 0 };
}

/**
 * The scene transform of a capture: a 4 × 4 matrix, column-major (three.js `Matrix4.elements`), from the capture's
 * frame (metres east, north, up of `pose`, turned by its heading) into the world's ENU frame at `world` (metres). The
 * two tangent planes differ by the arc between the origins (0.05° over 5 km), so the capture is turned by it too.
 * Rigid: across a capture's few hundred metres the Earth's curve inside it is under a centimetre.
 */
export function capturePlacement(pose: CaptureGeoPose, world: Geodetic): number[] {
  const at = geodeticToEnu({ latDeg: pose.latDeg, lonDeg: pose.lonDeg, heightM: pose.heightM }, world);
  const w = enuBasis(world.latDeg, world.lonDeg), c = enuBasis(pose.latDeg, pose.lonDeg);
  const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  // The capture's axes in its own ENU: +y at the heading (clockwise from north), +x a quarter turn clockwise of it, z up.
  const h = ((pose.headingDeg ?? 0) * Math.PI) / 180;
  const ax = [Math.cos(h), -Math.sin(h), 0], ay = [Math.sin(h), Math.cos(h), 0];
  const inEcef = (v: readonly number[]) => [0, 1, 2].map((k) => v[0]! * c.east[k]! + v[1]! * c.north[k]! + v[2]! * c.up[k]!);
  const cols = [inEcef(ax), inEcef(ay), [c.up[0], c.up[1], c.up[2]]];
  const m = new Array<number>(16).fill(0);
  for (let j = 0; j < 3; j++) {
    m[j * 4] = dot(w.east, cols[j]!);
    m[j * 4 + 1] = dot(w.north, cols[j]!);
    m[j * 4 + 2] = dot(w.up, cols[j]!);
  }
  m[12] = at[0]!;
  m[13] = at[1]!;
  m[14] = at[2]!;
  m[15] = 1;
  return m;
}

/**
 * The capture one splat file makes: the element's pose as its origin, the element's provenance as the capture's, and
 * the cloud cut into tiles (`tileCloud`) with each level of `FILE_CAPTURE_LEVELS` merged in memory (`mergeCloud`), so
 * it streams by distance as a pipeline's folder does. `clouds[level].get(key)` is tile `key`'s cloud at that level.
 */
export function fileCapture(el: PlacedCaptureRef, cloud: SplatCloud): { capture: SplatCapture; clouds: Map<string, SplatCloud>[] } {
  if (!el.at) throw new Error(`<capture id="${el.id}">: one splat file does not say where it stands: give at={{ latDeg, lonDeg, heightM, headingDeg }}`);
  const tiles = tileCloud(cloud, FILE_CAPTURE_TILE_M);
  const clouds = FILE_CAPTURE_LEVELS.map((l) => new Map(tiles.map((t) => [t.key, l.cellM ? mergeCloud(t.cloud, l.cellM) : t.cloud] as const)));
  const capture: SplatCapture = {
    id: el.id,
    name: el.source ?? el.src,
    origin: { latDeg: el.at.latDeg, lonDeg: el.at.lonDeg, heightM: el.at.heightM },
    tileM: FILE_CAPTURE_TILE_M,
    levels: FILE_CAPTURE_LEVELS.map((l) => ({ ...l })),
    tiles: tiles.map((t) => ({ key: t.key, min: t.min, max: t.max, counts: clouds.map((m) => m.get(t.key)!.count) })),
    provenance: {
      kind: "derived",
      source: el.source ?? "",
      licence: el.licence ?? "",
      attribution: el.credit ?? "",
      devices: el.devices ?? [],
      captured: el.captured ?? "",
      imagery: el.source ?? "",
      terms: el.terms ?? "",
      photos: 0,
    },
    georeference: { method: `placed by its document (<capture id="${el.id}" at>)`, rmsM: NaN, cameras: 0, inliers: 0 },
    axes: "ENU",
    shDegree: cloud.shDegree,
    run: "",
  };
  return { capture, clouds };
}

/**
 * The levels a viewer draws within a GPU budget: each tile's wanted level (`splatLevelFor`; null: not drawn), the tiles
 * listed nearest first, coarsened from the farthest tile inward until the splats drawn are at most `budget`. A tile
 * already at its coarsest level is dropped. Near tiles keep their detail longest: they cover the most pixels.
 */
export function levelsWithinBudget(tiles: readonly { want: number | null; counts: readonly number[] }[], budget: number): (number | null)[] {
  const out = tiles.map((t) => t.want);
  let total = out.reduce<number>((n, l, i) => n + (l === null ? 0 : (tiles[i]!.counts[l] ?? 0)), 0);
  for (let i = tiles.length - 1; i >= 0 && total > budget; ) {
    const l = out[i];
    if (l === null || l === undefined) {
      i--;
      continue;
    }
    const counts = tiles[i]!.counts;
    const next = l + 1 < counts.length ? l + 1 : null;
    total += (next === null ? 0 : counts[next]!) - counts[l]!;
    out[i] = next;
    if (next === null) i--;
  }
  return out;
}

/** The words a viewer shows beside a capture: what it is, when and from what, and that it is never live. */
export function captureLabel(c: Pick<SplatCapture, "provenance">): string {
  const p = c.provenance;
  return `Captured ${p.captured} from ${p.source} (${p.licence}): a Gaussian splat, not live`;
}
