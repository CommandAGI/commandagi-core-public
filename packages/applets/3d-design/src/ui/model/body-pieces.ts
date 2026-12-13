/**
 * THE COMMON OF A SHAPE AND A BODY OF MANY FACES, FROM THE BODY'S PIECES NEAR IT.
 *
 * A boolean costs about in proportion to the faces of both shapes, so a small probe against a plate with a field of
 * holes pays for every hole (a fastener's shank against a 939-face deck: 130 ms each, 42 s of a 206-body check). A
 * body of more than PIECE_FACES faces is cut into the cells of a grid over its box, each cell once and only when a
 * shape first reaches it; a shape is then intersected with the pieces of the cells its box meets. The pieces
 * partition the body (the cells share only their walls), so the common is the compound of the pieces' commons: the
 * same volume and box (docs/research/cad-kernels.md § 2026-10-21).
 */
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import type { Vec3 } from "../kernel/geom";

type Box = { min: Vec3; max: Vec3 };

/** A body with more faces than this is cut into pieces of about this many. */
const PIECE_FACES = 100;

interface Grid {
  /** The cell walls along each axis: cells[k] has walls[k].length - 1 cells. */
  walls: [number[], number[], number[]];
  pieces: Map<string, ShapeHandle | null>;
}

/** Walls along one axis: n cells over [lo, hi], the outer walls 1 mm outside the body, the inner ones off round numbers. */
function wallsOf(lo: number, hi: number, n: number): number[] {
  const step = (hi - lo) / n;
  return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? lo - 1 : i === n ? hi + 1 : lo + (i + 0.0137) * step));
}

/** The cells a box meets along one axis: [first, last]. */
function span(walls: number[], lo: number, hi: number): [number, number] {
  let a = 0, b = walls.length - 2;
  while (a < b && walls[a + 1]! < lo) a++;
  while (b > a && walls[b]! > hi) b--;
  return [a, b];
}

/**
 * `common(a, b, boxes?)`: the common of `a` and `b` (as `occ.intersect`), from the pieces of the one of many faces when
 * the other's box meets fewer than half of its cells. `boxes`: the two shapes' boxes, when the caller has them. One per
 * check run: the pieces live as long as the shapes they were cut from.
 */
export function bodyPieces(occ: OccApi, sliceable?: ReadonlySet<ShapeHandle>): { common(a: ShapeHandle, b: ShapeHandle, boxes?: [Box, Box]): ShapeHandle } {
  const grids = new Map<ShapeHandle, Grid | null>();
  function gridOf(b: ShapeHandle, knownBox?: Box): Grid | null {
    if (sliceable && !sliceable.has(b)) return null;
    if (grids.has(b)) return grids.get(b)!;
    const faces = occ.getFaces(b).length;
    let grid: Grid | null = null;
    if (faces > PIECE_FACES) {
      const box = knownBox ?? occ.getBoundingBox(b);
      const size = [0, 1, 2].map((k) => Math.max(box.max[k]! - box.min[k]!, 1e-6));
      // The cell edge that makes about faces / PIECE_FACES cells, the box's thin directions left whole.
      const want = Math.ceil(faces / PIECE_FACES);
      let edge = Math.max(...size);
      const count = (e: number) => size.map((d) => Math.max(1, Math.round(d / e)));
      while (count(edge).reduce((p, n) => p * n, 1) < want) edge *= 0.9;
      const n = count(edge);
      grid = { walls: [0, 1, 2].map((k) => wallsOf(box.min[k]!, box.max[k]!, n[k]!)) as Grid["walls"], pieces: new Map() };
    }
    grids.set(b, grid);
    return grid;
  }
  function piece(b: ShapeHandle, grid: Grid, i: number, j: number, l: number): ShapeHandle | null {
    const key = `${i},${j},${l}`;
    if (grid.pieces.has(key)) return grid.pieces.get(key)!;
    const [x, y, z] = grid.walls;
    const lo: Vec3 = [x[i]!, y[j]!, z[l]!], hi: Vec3 = [x[i + 1]!, y[j + 1]!, z[l + 1]!];
    const cell = occ.makeBox([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]]);
    const cut = occ.intersect(b, cell);
    const kept = occ.getSolids(cut).length ? cut : null;
    grid.pieces.set(key, kept);
    return kept;
  }
  return {
    common(a0, b0, boxes) {
      const gridB = gridOf(b0, boxes?.[1]);
      const gridA = gridB ? null : gridOf(a0, boxes?.[0]);
      const swap = !gridB && !!gridA;
      const [a, b] = swap ? [b0, a0] : [a0, b0];
      const grid = swap ? gridA : gridB;
      if (!grid) return occ.intersect(a0, b0);
      const box = (boxes ? boxes[swap ? 1 : 0] : undefined) ?? occ.getBoundingBox(a);
      const [i0, i1] = span(grid.walls[0], box.min[0], box.max[0]);
      const [j0, j1] = span(grid.walls[1], box.min[1], box.max[1]);
      const [l0, l1] = span(grid.walls[2], box.min[2], box.max[2]);
      const met = (i1 - i0 + 1) * (j1 - j0 + 1) * (l1 - l0 + 1);
      const cells = grid.walls.reduce((p, w) => p * (w.length - 1), 1);
      if (2 * met > cells) return occ.intersect(a, b);
      const parts: ShapeHandle[] = [];
      for (let i = i0; i <= i1; i++)
        for (let j = j0; j <= j1; j++)
          for (let l = l0; l <= l1; l++) {
            const p = piece(b, grid, i, j, l);
            if (!p) continue;
            const shared = occ.intersect(a, p);
            if (occ.getSolids(shared).length) parts.push(shared);
          }
      return parts.length === 1 ? parts[0]! : occ.makeCompound(parts);
    },
  };
}
