/**
 * Where a georeferenced design meets the Matrix's ground (docs/worlds-and-runs.md § a design on the Matrix's ground).
 * A design lays its pavements level (a yard's slab, a floor, an apron) and the real terrain under them is not level: a
 * slab drawn as it is stands proud of the photo where the ground falls away and is buried where it rises. The ground is
 * draped to the design instead, as a site is graded: under a pavement it stands just below the pavement's top, and
 * round it an embankment of 1 in 3 runs back to the natural ground (./terrainLayer, in the vertex shader).
 *
 * A pavement is a body broad and flat for its thickness, in the design's lowest layer: at least `PAVEMENT_MIN_MM` across
 * and four times as wide as it is thick, its bottom within `PAVEMENT_LAYER_MM` of the design's lowest point. Its faces
 * that look up are the contact. Every other body (a machine, a column, a table's legs) stands where the design puts it,
 * on the natural ground: the ground is not raised to a machine's top. A pavement seen from below (a roof deck) is not in
 * the lowest layer.
 */

/** A body's triangles in the scene's frame (mm, z up). */
export interface ContactBody {
  positions: ArrayLike<number>;
  index: ArrayLike<number> | null;
}

/** A grid over the contact and the band round it: per cell the ground's height (mm), and how far it is from the contact. */
export interface GroundContact {
  /** The grid's corner (mm) and its cell (mm). Cell (i, j) is centred at x0 + (i + 0.5) cell, y0 + (j + 0.5) cell. */
  x0: number;
  y0: number;
  cell: number;
  nx: number;
  ny: number;
  /** The ground's height in each cell (mm): just below the pavement's top inside, the nearest edge's top outside. */
  z: Float32Array;
  /** The distance to the contact (mm): 0 inside it. Infinity where the band does not reach. */
  dist: Float32Array;
}

export const PAVEMENT_MIN_MM = 5000;
export const PAVEMENT_LAYER_MM = 3000;
/** The ground stands this far below a pavement's top: the pavement wins the depth test, and the photo does not show through. */
export const CONTACT_BELOW_MM = 30;
/** The band round the contact the embankment may take (mm): a 1 in 3 slope back to the natural ground at most 10 m away in height. */
export const BAND_MM = 30_000;
const MAX_CELLS = 512;

function bounds(b: ContactBody): [number, number, number, number, number, number] {
  const p = b.positions;
  const box: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3)
    for (let k = 0; k < 3; k++) {
      box[k] = Math.min(box[k]!, p[i + k]!);
      box[k + 3] = Math.max(box[k + 3]!, p[i + k]!);
    }
  return box;
}

/** Whether a body is a pavement: broad and flat for its thickness. */
export function isPavement(box: readonly number[]): boolean {
  const w = box[3]! - box[0]!, d = box[4]! - box[1]!, t = box[5]! - box[2]!;
  const across = Math.min(w, d);
  return across >= PAVEMENT_MIN_MM && across >= 4 * t;
}

/** The ground contact of a design's bodies, or null when it has no pavement. */
export function groundContact(bodies: readonly ContactBody[], cell = 1000): GroundContact | null {
  const boxes = bodies.map(bounds).filter((b) => Number.isFinite(b[0]));
  if (!boxes.length) return null;
  const lowest = Math.min(...boxes.map((b) => b[2]));
  const paved = bodies.filter((b) => {
    const box = bounds(b);
    return Number.isFinite(box[0]) && box[2] <= lowest + PAVEMENT_LAYER_MM && isPavement(box);
  });
  if (!paved.length) return null;
  const area = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of paved.map(bounds)) {
    area[0] = Math.min(area[0]!, b[0]);
    area[1] = Math.min(area[1]!, b[1]);
    area[2] = Math.max(area[2]!, b[3]);
    area[3] = Math.max(area[3]!, b[4]);
  }
  // A large design keeps the grid at MAX_CELLS a side: its cell grows.
  const span = Math.max(area[2]! - area[0]!, area[3]! - area[1]!) + 2 * BAND_MM;
  cell = Math.max(cell, span / MAX_CELLS);
  const x0 = area[0]! - BAND_MM, y0 = area[1]! - BAND_MM;
  const nx = Math.ceil((area[2]! - area[0]! + 2 * BAND_MM) / cell), ny = Math.ceil((area[3]! - area[1]! + 2 * BAND_MM) / cell);
  const tops = contactTops(paved, nx, ny, x0, y0, cell);
  return tops ? finish(tops, nx, ny, x0, y0, cell) : null;
}

/**
 * Per cell, the lowest of the pavements' tops (a floor on a yard is on the yard). A body's top over a cell is the highest
 * of its faces that look up or down there, whatever their winding: a solid's top is above its bottom. Null: no cell.
 */
function contactTops(paved: readonly ContactBody[], nx: number, ny: number, x0: number, y0: number, cell: number): Float32Array | null {
  const z = new Float32Array(nx * ny).fill(Infinity);
  let any = false;
  for (const b of paved) {
    const own = new Float32Array(nx * ny).fill(-Infinity);
    const p = b.positions, idx = b.index;
    const n = idx ? idx.length : p.length / 3;
    for (let t = 0; t + 2 < n; t += 3) {
      const a = (idx ? idx[t]! : t) * 3, c = (idx ? idx[t + 1]! : t + 1) * 3, e = (idx ? idx[t + 2]! : t + 2) * 3;
      const ax = p[a]!, ay = p[a + 1]!, az = p[a + 2]!;
      const ux = p[c]! - ax, uy = p[c + 1]! - ay, uz = p[c + 2]! - az;
      const vx = p[e]! - ax, vy = p[e + 1]! - ay, vz = p[e + 2]! - az;
      const nzv = ux * vy - uy * vx, len = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, nzv);
      if (!(len > 0) || Math.abs(nzv) / len < 0.5) continue;
      const det = nzv;
      const i0 = Math.max(0, Math.floor((Math.min(ax, ax + ux, ax + vx) - x0) / cell));
      const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, ax + ux, ax + vx) - x0) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(ay, ay + uy, ay + vy) - y0) / cell));
      const j1 = Math.min(ny - 1, Math.floor((Math.max(ay, ay + uy, ay + vy) - y0) / cell));
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const px = x0 + (i + 0.5) * cell - ax, py = y0 + (j + 0.5) * cell - ay;
          const s = (px * vy - py * vx) / det, r = (ux * py - uy * px) / det;
          if (s < -1e-6 || r < -1e-6 || s + r > 1 + 1e-6) continue;
          const k = j * nx + i;
          own[k] = Math.max(own[k]!, az + s * uz + r * vz);
        }
    }
    for (let k = 0; k < own.length; k++)
      if (own[k]! > -Infinity && own[k]! < z[k]!) {
        z[k] = own[k]!;
        any = true;
      }
  }
  return any ? z : null;
}

/** The band round the contact: each cell takes its nearest contact cell's height, and its distance (two-pass chamfer). */
function finish(top: Float32Array, nx: number, ny: number, x0: number, y0: number, cell: number): GroundContact {
  const z = new Float32Array(nx * ny), dist = new Float32Array(nx * ny).fill(Infinity);
  for (let k = 0; k < top.length; k++)
    if (Number.isFinite(top[k]!)) {
      z[k] = top[k]! - CONTACT_BELOW_MM;
      dist[k] = 0;
    }
  const d1 = cell, d2 = cell * Math.SQRT2;
  const relax = (k: number, from: number, step: number) => {
    if (dist[from]! + step < dist[k]!) {
      dist[k] = dist[from]! + step;
      z[k] = z[from]!;
    }
  };
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (i > 0) relax(k, k - 1, d1);
      if (j > 0) relax(k, k - nx, d1);
      if (i > 0 && j > 0) relax(k, k - nx - 1, d2);
      if (i < nx - 1 && j > 0) relax(k, k - nx + 1, d2);
    }
  for (let j = ny - 1; j >= 0; j--)
    for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i;
      if (i < nx - 1) relax(k, k + 1, d1);
      if (j < ny - 1) relax(k, k + nx, d1);
      if (i < nx - 1 && j < ny - 1) relax(k, k + nx + 1, d2);
      if (i > 0 && j < ny - 1) relax(k, k + nx - 1, d2);
    }
  for (let k = 0; k < dist.length; k++) if (dist[k]! > BAND_MM) dist[k] = Infinity;
  return { x0, y0, cell, nx, ny, z, dist };
}
