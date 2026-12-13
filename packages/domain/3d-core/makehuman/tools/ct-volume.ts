/**
 * CT VOLUMES FOR THE THORAX BAKE — NIfTI-1 decoding, the torso mask, and the skin surface.
 *
 * Node-only and offline, like `stage-corpus.ts`: nothing in `../` imports it, and the engine never reads
 * a file. It exists so `bake-thorax-ribs.ts` can measure real anatomy out of TotalSegmentator's archive.
 *
 * WHY THE SKIN COMES OUT OF THE CT RATHER THAN OUT OF A MODEL. TotalSegmentator's `body` task
 * (`body`, `body_trunc`, `body_extremities`, `skin`) is Apache-2.0 and would predict this surface, but the
 * archive that carries the CC-BY-4.0 rib labels also carries `ct.nii.gz` — and at the air/tissue boundary
 * the segmentation is a threshold, not an inference. Computing it directly rather than running a network
 * removes a dependency, removes a model's error bar, and keeps the pairing exact: the skin and the ribs
 * are then two readings of the SAME voxel grid of the SAME subject, which is the entire reason this data
 * can calibrate anything.
 */

import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

/** The air/soft-tissue boundary in Hounsfield units. Air is −1000, lung −800, fat −100, muscle +40. */
export const AIR_HU = -300;

export interface Volume {
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  /** Voxel size in millimetres, from the sform's diagonal. */
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  /** RAS millimetres of voxel (0,0,0). */
  readonly ox: number;
  readonly oy: number;
  readonly oz: number;
  readonly data: Int16Array | Uint8Array | Uint16Array | Int32Array | Float32Array;
}

const DATATYPE_BYTES: Record<number, number> = { 2: 1, 4: 2, 8: 4, 16: 4, 512: 2 };

/**
 * Read a gzipped NIfTI-1 volume.
 *
 * The sform is required to be axis-aligned (zero off-diagonals). Every TotalSegmentator volume is —
 * they ship resampled to 1.5 mm isotropic in RAS — and a rotated sform would silently shear every
 * distance measured below, so it throws instead of applying a general affine this file does not use.
 */
export function readNifti(path: string): Volume {
  const raw = gunzipSync(readFileSync(path));
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  let le = true;
  if (dv.getInt32(0, true) !== 348) {
    le = false;
    if (dv.getInt32(0, false) !== 348) throw new Error(`${path}: not a NIfTI-1 header`);
  }
  const i16 = (o: number): number => dv.getInt16(o, le);
  const f32 = (o: number): number => dv.getFloat32(o, le);
  const nx = i16(42);
  const ny = i16(44);
  const nz = i16(46);
  const datatype = i16(70);
  const bytes = DATATYPE_BYTES[datatype];
  if (bytes === undefined) throw new Error(`${path}: unsupported NIfTI datatype ${datatype}`);
  const srow: number[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) srow.push(f32(280 + r * 16 + c * 4));
  for (const [r, c] of [
    [0, 1],
    [0, 2],
    [1, 0],
    [1, 2],
    [2, 0],
    [2, 1],
  ] as const)
    if (srow[r * 4 + c] !== 0)
      throw new Error(
        `${path}: sform has a nonzero off-diagonal at (${r},${c}) — this reader only handles the ` +
          `axis-aligned grids TotalSegmentator ships, and a rotated one would shear every distance`,
      );
  const offset = Math.round(f32(108));
  const count = nx * ny * nz;
  const slice = raw.buffer.slice(raw.byteOffset + offset, raw.byteOffset + offset + count * bytes);
  const data =
    datatype === 2
      ? new Uint8Array(slice)
      : datatype === 4
        ? new Int16Array(slice)
        : datatype === 8
          ? new Int32Array(slice)
          : datatype === 16
            ? new Float32Array(slice)
            : new Uint16Array(slice);
  if (data.length !== count) throw new Error(`${path}: ${data.length} voxels, expected ${count}`);
  return {
    nx,
    ny,
    nz,
    sx: srow[0]!,
    sy: srow[5]!,
    sz: srow[10]!,
    ox: srow[3]!,
    oy: srow[7]!,
    oz: srow[11]!,
    data,
  };
}

/**
 * The torso, per axial slice: flood the air in from the slice border, then keep the largest remaining
 * connected component.
 *
 * PER SLICE rather than in 3D, and that is the load-bearing choice. A 3D flood of everything below
 * −300 HU enters the trachea wherever the field of view cuts it, and from there fills both lungs — so
 * the "body" would become a shell. In-plane, the trachea and the lungs are interior and unreachable
 * from the slice border, so they stay inside the mask without any hole-filling pass. The largest
 * component then separates the torso from the scanner table (which the flood surrounds) and from the
 * arms, which is what we want: an arm is not the chest wall.
 */
export function torsoMask(ct: Volume): Uint8Array {
  const { nx, ny, nz, data } = ct;
  const plane = nx * ny;
  const mask = new Uint8Array(plane * nz);
  const stack = new Int32Array(plane);
  const air = new Uint8Array(plane);
  const label = new Int32Array(plane);
  for (let k = 0; k < nz; k++) {
    const base = k * plane;
    air.fill(0);
    let top = 0;
    const push = (i: number, j: number): void => {
      const p = j * nx + i;
      if (air[p] || data[base + p]! >= AIR_HU) return;
      air[p] = 1;
      stack[top++] = p;
    };
    for (let i = 0; i < nx; i++) {
      push(i, 0);
      push(i, ny - 1);
    }
    for (let j = 0; j < ny; j++) {
      push(0, j);
      push(nx - 1, j);
    }
    while (top > 0) {
      const p = stack[--top]!;
      const i = p % nx;
      const j = (p / nx) | 0;
      if (i > 0) push(i - 1, j);
      if (i < nx - 1) push(i + 1, j);
      if (j > 0) push(i, j - 1);
      if (j < ny - 1) push(i, j + 1);
    }
    label.fill(0);
    let best = 0;
    let bestSize = 0;
    let next = 0;
    for (let seed = 0; seed < plane; seed++) {
      if (air[seed] || label[seed]) continue;
      next++;
      let size = 0;
      top = 0;
      label[seed] = next;
      stack[top++] = seed;
      while (top > 0) {
        const p = stack[--top]!;
        size++;
        const i = p % nx;
        const j = (p / nx) | 0;
        if (i > 0 && !air[p - 1] && !label[p - 1]) ((label[p - 1] = next), (stack[top++] = p - 1));
        if (i < nx - 1 && !air[p + 1] && !label[p + 1])
          ((label[p + 1] = next), (stack[top++] = p + 1));
        if (j > 0 && !air[p - nx] && !label[p - nx])
          ((label[p - nx] = next), (stack[top++] = p - nx));
        if (j < ny - 1 && !air[p + nx] && !label[p + nx])
          ((label[p + nx] = next), (stack[top++] = p + nx));
      }
      if (size > bestSize) {
        bestSize = size;
        best = next;
      }
    }
    for (let p = 0; p < plane; p++) if (label[p] === best) mask[base + p] = 1;
  }
  return mask;
}

export interface SkinCloud {
  /** Interleaved xyz, RAS millimetres, on the −300 HU iso-surface. */
  readonly xyz: Float64Array;
  /** Interleaved outward unit normals, from the CT's own intensity gradient. */
  readonly normal: Float64Array;
  readonly count: number;
}

/**
 * The torso's outer surface as a point cloud, sub-voxel refined onto the {@link AIR_HU} iso-surface.
 *
 * The normal is the NEGATIVE intensity gradient — Hounsfield units rise inward across the skin, so
 * −∇HU points out of the body. Taking it from the CT rather than from the mask's staircase is what makes
 * a sub-voxel offset meaningful: a mask boundary is quantised to 1.5 mm, and the relief being measured
 * here is a fraction of a millimetre.
 */
export function skinCloud(ct: Volume, mask: Uint8Array): SkinCloud {
  const { nx, ny, nz, sx, sy, sz, ox, oy, oz, data } = ct;
  const plane = nx * ny;
  const at = (i: number, j: number, k: number): number => data[(k * ny + j) * nx + i]!;
  const xs: number[] = [];
  const ns: number[] = [];
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const p = (k * ny + j) * nx + i;
        if (!mask[p]) continue;
        if (
          mask[p - 1] &&
          mask[p + 1] &&
          mask[p - nx] &&
          mask[p + nx] &&
          mask[p - plane] &&
          mask[p + plane]
        )
          continue;
        const gx = (at(i + 1, j, k) - at(i - 1, j, k)) / (2 * sx);
        const gy = (at(i, j + 1, k) - at(i, j - 1, k)) / (2 * sy);
        const gz = (at(i, j, k + 1) - at(i, j, k - 1)) / (2 * sz);
        const g = Math.hypot(gx, gy, gz);
        // A boundary voxel whose neighbourhood is flat locates no iso-surface — there is no correct
        // position or normal to invent for it, so it is dropped rather than given a made-up one.
        if (!(g > 1)) continue;
        const ux = -gx / g;
        const uy = -gy / g;
        const uz = -gz / g;
        const step = (at(i, j, k) - AIR_HU) / g;
        // A first-order step of more than two voxels means the gradient is not describing this
        // boundary; extrapolating it would place a point in the wrong tissue.
        if (!Number.isFinite(step) || Math.abs(step) > 2 * sx) continue;
        xs.push(ox + i * sx + ux * step, oy + j * sy + uy * step, oz + k * sz + uz * step);
        ns.push(ux, uy, uz);
      }
  return { xyz: Float64Array.from(xs), normal: Float64Array.from(ns), count: xs.length / 3 };
}
