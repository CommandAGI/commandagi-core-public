/**
 * A Matrix tree by its crown shape (docs/worlds-and-runs.md § the Matrix's trees): which shape a tile's tree is, its
 * size, and the colour the orthophoto gives its leaves. No DOM and no three.js here.
 *
 * The viewer draws every tree as a real model of its shape (./treeModels, ./treeImpostors: Poly Haven's scanned trees),
 * scaled by the tree's crown radius across and its height up. Its leaves take the orthophoto's mean over the crown only
 * where that mean reads as vegetation; else they keep the model's own colour, so a shrub over sand is not drawn grey.
 *
 * `crownGeometry` is a crown's volume, not its look: the façade bake (scripts/workbench/matrix-facades.mjs) puts it in a
 * depth buffer as a LiDAR crown that may stand before a wall. Nothing a person sees is drawn from it.
 */
import type { CrownShape, TreeOrigin, TreeTuple } from "@commandagi/geo-core/canopy";

export const CROWN_SHAPES: readonly CrownShape[] = Object.freeze(["round", "conifer", "broadleaf", "palm", "shrub"]);
export const TREE_ORIGINS: readonly TreeOrigin[] = Object.freeze(["derived", "observed", "synthetic"]);

/** Sides of every crown volume's lathe. */
export const CROWN_SIDES = 8;

const ellipsoid = (rows: number): Array<[number, number]> =>
  Array.from({ length: rows + 1 }, (_, j) => {
    const ph = Math.PI * (1 - j / rows);
    // The poles exactly: sin(π) is 1e-16, which would make the bottom point a ring.
    return [0.69 + 0.31 * Math.cos(ph), j === 0 || j === rows ? 0 : Math.sin(ph)];
  });

/**
 * Each shape's silhouette as rings from the bottom: [height as a fraction of h, radius as a fraction of r]. The last
 * ring is the top point. A conifer tapers from a wide skirt, a broadleaf is a wide dome, a palm a flat tuft of fronds
 * on a bare trunk, a shrub a dome from the ground; `round` is an ellipsoid from 0.38·h to h, for a tree no tag names.
 */
export const CROWN_PROFILES: Readonly<Record<CrownShape, ReadonlyArray<readonly [number, number]>>> = Object.freeze({
  round: ellipsoid(4),
  conifer: [[0.12, 0.85], [0.35, 0.65], [0.55, 0.5], [0.78, 0.28], [1, 0]],
  broadleaf: [[0.3, 0.55], [0.45, 0.95], [0.62, 1.1], [0.8, 0.85], [0.95, 0.4], [1, 0]],
  palm: [[0.84, 0.2], [0.9, 1.1], [0.96, 0.85], [1, 0]],
  shrub: [[0, 0.9], [0.4, 1], [0.8, 0.7], [1, 0]],
});

/**
 * The least excess green, (2G − R − B) / (R + G + B) of the sRGB mean, that reads as vegetation, and the most luma.
 * Set on NAIP over the two views (docs/research/matrix-photoreal.md § tree shapes in the viewer): under the Presidio's
 * 614 synthetic shrubs (tile 16/10475/25324) the photo is sand and paths, excess green median 0.013 and 90th percentile
 * 0.036, luma 0.47 to 0.62; Lake Merced's dark blocks (tile 16/10471/25342, the crowns and their shade) have 10th
 * percentile 0.044 and median 0.064. A crown paler than the luma bound is a roof, a road or bare ground.
 */
export const VEGETATION_MIN_EXG = 0.04;
export const VEGETATION_MAX_LUMA = 0.5;

/** Whether an orthophoto's sRGB mean (0–1) reads as vegetation. */
export function vegetationLike([r, g, b]: readonly [number, number, number]): boolean {
  const sum = r + g + b;
  if (!(sum > 0)) return false;
  return (2 * g - r - b) / sum >= VEGETATION_MIN_EXG && 0.2126 * r + 0.7152 * g + 0.0722 * b <= VEGETATION_MAX_LUMA;
}

/** A crown's observed colour (sRGB 0–1): the photo's mean where it reads as vegetation, else null (the model's own leaves). */
export function crownColour(photo: readonly [number, number, number] | null): readonly [number, number, number] | null {
  return photo && vegetationLike(photo) ? photo : null;
}

/** A shape the tile names, or `round` for one this code does not know. */
export const shapeOf = (s: string | undefined): CrownShape => ((CROWN_SHAPES as readonly string[]).includes(s ?? "") ? (s as CrownShape) : "round");

/**
 * The unit crown of a shape as an indexed triangle mesh (counter-clockwise from outside). A profile whose first ring
 * has a radius is closed by a disc under it.
 */
export function crownGeometry(shape: CrownShape, sides = CROWN_SIDES): { positions: Float32Array; index: Uint16Array } {
  const prof = CROWN_PROFILES[shape];
  const pos: number[] = [], idx: number[] = [];
  const ringAt: number[] = [];
  for (const [z, rf] of prof) {
    ringAt.push(pos.length / 3);
    if (rf === 0) pos.push(0, 0, z);
    else for (let i = 0; i < sides; i++) pos.push(rf * Math.cos((i / sides) * 2 * Math.PI), rf * Math.sin((i / sides) * 2 * Math.PI), z);
  }
  const at = (k: number, i: number) => (prof[k]![1] === 0 ? ringAt[k]! : ringAt[k]! + (i % sides));
  if (prof[0]![1] > 0) {
    const c = pos.length / 3;
    pos.push(0, 0, prof[0]![0]);
    for (let i = 0; i < sides; i++) idx.push(c, at(0, i + 1), at(0, i));
  }
  for (let k = 0; k + 1 < prof.length; k++)
    for (let i = 0; i < sides; i++) {
      const a = at(k, i), b = at(k, i + 1), c = at(k + 1, i), d = at(k + 1, i + 1);
      if (prof[k]![1] > 0) idx.push(a, b, c);
      if (prof[k + 1]![1] > 0) idx.push(b, d, c);
    }
  return { positions: Float32Array.from(pos), index: Uint16Array.from(idx) };
}

/** What one tree is drawn as: a model of its shape scaled by (r, r, h), trunk and all (the model's own). */
export interface TreeDraw {
  shape: CrownShape;
  origin: TreeOrigin;
  crownScale: [number, number, number];
}

export function treeDraw(t: TreeTuple): TreeDraw {
  const [, , , h, r] = t;
  return {
    shape: shapeOf(t[5]),
    origin: (TREE_ORIGINS as readonly string[]).includes(t[6] ?? "") ? t[6] : "derived",
    crownScale: [r, r, h],
  };
}

/** A tile's trees grouped by shape, in the tile's order. */
export function treesByShape(trees: readonly TreeTuple[]): Map<CrownShape, Array<{ tree: TreeTuple; draw: TreeDraw }>> {
  const out = new Map<CrownShape, Array<{ tree: TreeTuple; draw: TreeDraw }>>();
  for (const tree of trees) {
    const draw = treeDraw(tree);
    const list = out.get(draw.shape) ?? [];
    list.push({ tree, draw });
    out.set(draw.shape, list);
  }
  return out;
}
