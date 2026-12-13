/**
 * A CSR uniform grid over a flat xyz array — the only spatial index the thorax bake needs.
 *
 * Offline tooling, like everything else in `tools/`. Flat typed arrays and no per-query allocation
 * because the bake runs ~400,000 radius queries against ~120,000 bone voxels; a Map keyed by a string
 * cell id costs more than the arithmetic it saves.
 *
 * THE QUERY IS A CLOSURE OVER THE SAME LOCALS THE BUILD USED, and that is not a style choice. The
 * first version stored `minx`/`nx`/`cell` on the returned object and recomputed the cell index from
 * those fields at query time — two spellings of one rule, in two functions, over values that had to
 * agree exactly. They stopped agreeing and every query on the second grid built in a process returned
 * nothing: `nearest` still worked, because it grows its radius until it scans the whole index, so the
 * failure surfaced as a subject that silently contributed zero samples rather than as an error.
 * Sharing one `cellOf` removes the class of bug rather than the instance: build and query cannot
 * disagree about where a point lives if there is only one function that decides.
 */

export interface PointGrid {
  readonly count: number;
  /** Visit every indexed point within `radius` of (x, y, z), with its squared distance. */
  forEach(x: number, y: number, z: number, radius: number, visit: (index: number, d2: number) => void): void;
}

export function buildGrid(xyz: Float64Array, cell: number): PointGrid {
  const n = xyz.length / 3;
  if (n === 0) throw new Error("cannot index an empty point set");
  let minx = Infinity;
  let miny = Infinity;
  let minz = Infinity;
  let maxx = -Infinity;
  let maxy = -Infinity;
  let maxz = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = xyz[i * 3]!;
    const y = xyz[i * 3 + 1]!;
    const z = xyz[i * 3 + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
      throw new Error(`point ${i} is (${x}, ${y}, ${z}) — a grid cannot index a non-finite coordinate`);
    if (x < minx) minx = x;
    if (x > maxx) maxx = x;
    if (y < miny) miny = y;
    if (y > maxy) maxy = y;
    if (z < minz) minz = z;
    if (z > maxz) maxz = z;
  }
  const nx = Math.max(1, Math.ceil((maxx - minx) / cell) + 1);
  const ny = Math.max(1, Math.ceil((maxy - miny) / cell) + 1);
  const nz = Math.max(1, Math.ceil((maxz - minz) / cell) + 1);
  const cellOf = (v: number, base: number, limit: number): number =>
    Math.min(limit - 1, Math.max(0, Math.floor((v - base) / cell)));
  const indexOf = (x: number, y: number, z: number): number =>
    (cellOf(z, minz, nz) * ny + cellOf(y, miny, ny)) * nx + cellOf(x, minx, nx);

  const cells = nx * ny * nz;
  const counts = new Uint32Array(cells + 1);
  for (let i = 0; i < n; i++) counts[indexOf(xyz[i * 3]!, xyz[i * 3 + 1]!, xyz[i * 3 + 2]!) + 1]!++;
  for (let i = 0; i < cells; i++) counts[i + 1] = counts[i + 1]! + counts[i]!;
  const items = new Uint32Array(n);
  const cursor = counts.slice(0, cells);
  for (let i = 0; i < n; i++)
    items[cursor[indexOf(xyz[i * 3]!, xyz[i * 3 + 1]!, xyz[i * 3 + 2]!)]!++] = i;
  if (counts[cells] !== n) throw new Error(`grid indexed ${counts[cells]} of ${n} points`);

  return {
    count: n,
    forEach(x, y, z, radius, visit) {
      const r2 = radius * radius;
      const a0 = cellOf(x - radius, minx, nx);
      const a1 = cellOf(x + radius, minx, nx);
      const b0 = cellOf(y - radius, miny, ny);
      const b1 = cellOf(y + radius, miny, ny);
      const c0 = cellOf(z - radius, minz, nz);
      const c1 = cellOf(z + radius, minz, nz);
      for (let c = c0; c <= c1; c++)
        for (let b = b0; b <= b1; b++) {
          const row = (c * ny + b) * nx;
          for (let a = a0; a <= a1; a++) {
            const at = row + a;
            for (let p = counts[at]!; p < counts[at + 1]!; p++) {
              const i = items[p]!;
              const dx = xyz[i * 3]! - x;
              const dy = xyz[i * 3 + 1]! - y;
              const dz = xyz[i * 3 + 2]! - z;
              const d2 = dx * dx + dy * dy + dz * dz;
              if (d2 <= r2) visit(i, d2);
            }
          }
        }
    },
  };
}

/**
 * The nearest indexed point, growing the query radius until one is found.
 *
 * Throws rather than returning a sentinel when nothing is within `max`: every caller here is asking
 * "how thick is the tissue over the nearest rib", and a body with no rib within 400 mm of its chest is
 * a registration failure, not a large number.
 */
export function nearest(
  g: PointGrid,
  x: number,
  y: number,
  z: number,
  start = 12,
  max = 400,
): { distance: number; index: number } {
  for (let r = start; ; r *= 2) {
    let best = Infinity;
    let bestIndex = -1;
    g.forEach(x, y, z, r, (i, d2) => {
      if (d2 < best) {
        best = d2;
        bestIndex = i;
      }
    });
    // The extra ring matters: a point just inside the query sphere can still be beaten by one in a
    // diagonal cell that the box query only reaches at the next radius.
    if (bestIndex >= 0 && Math.sqrt(best) <= r) return { distance: Math.sqrt(best), index: bestIndex };
    if (r >= max) {
      if (bestIndex >= 0) return { distance: Math.sqrt(best), index: bestIndex };
      throw new Error(`no indexed point within ${max} mm of (${x}, ${y}, ${z})`);
    }
  }
}
