// Moved here from old commandagi's sim-core field.ts (deleted in wave G finish, sim): the shape of a sampled 3-D
// field a view shades (a thermal map over a board, a field over a scene) and its trilinear sampler. The solvers
// that produced such volumes are gone; the one engine's fields are world/sim.js grids.

export interface FieldVolume {
  dims: [number, number, number];
  origin: [number, number, number];
  spacing: [number, number, number];
  data: Float32Array;
  /** The vector field alongside the scalar one — 3 per cell, same `dims` — for a field that has a direction. */
  vec?: Float32Array;
}

/**
 * Build a trilinear sampler over a field volume: `(x,y,z) mm → scalar`, clamped at the domain walls. Feed
 * straight into 3D field shading — the shader normalizes over the sampled range.
 */
export function makeGridSampler(f: FieldVolume): (x: number, y: number, z: number) => number {
  const [nx, ny, nz] = f.dims;
  const [ox, oy, oz] = f.origin;
  const [hx, hy, hz] = f.spacing;
  const d = f.data;
  const at = (i: number, j: number, k: number) => d[i + nx * (j + ny * k)]!;
  return (x, y, z) => {
    let fx = (x - ox) / hx,
      fy = (y - oy) / hy,
      fz = (z - oz) / hz;
    fx = Math.min(nx - 1, Math.max(0, fx));
    fy = Math.min(ny - 1, Math.max(0, fy));
    fz = Math.min(nz - 1, Math.max(0, fz));
    const i0 = Math.floor(fx),
      j0 = Math.floor(fy),
      k0 = Math.floor(fz);
    const i1 = Math.min(nx - 1, i0 + 1),
      j1 = Math.min(ny - 1, j0 + 1),
      k1 = Math.min(nz - 1, k0 + 1);
    const tx = fx - i0,
      ty = fy - j0,
      tz = fz - k0;
    const c00 = at(i0, j0, k0) * (1 - tx) + at(i1, j0, k0) * tx;
    const c10 = at(i0, j1, k0) * (1 - tx) + at(i1, j1, k0) * tx;
    const c01 = at(i0, j0, k1) * (1 - tx) + at(i1, j0, k1) * tx;
    const c11 = at(i0, j1, k1) * (1 - tx) + at(i1, j1, k1) * tx;
    const c0 = c00 * (1 - ty) + c10 * ty;
    const c1 = c01 * (1 - ty) + c11 * ty;
    return c0 * (1 - tz) + c1 * tz;
  };
}
