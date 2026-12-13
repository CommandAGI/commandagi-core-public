/**
 * THE MATRIX'S TREE MODELS (docs/worlds-and-runs.md § the Matrix's trees): each tree the ground places is drawn from a
 * real model of the Library (Poly Haven's photo-scanned trees, CC0), never from a lathe. No DOM and no three.js here:
 * the viewer's layer is ./treeImpostors, the baker scripts/workbench/matrix-trees.mjs, and both read this file.
 *
 * A model is baked once into a picture of itself from every direction of the upper hemisphere (an octahedral impostor):
 * `frames` × `frames` orthographic views of its unit form (crown radius 1, height 1, standing on z = 0, as an instance
 * scales it by the tree's own crown radius and height), each `framePx` square, in three opaque pictures:
 *
 *   albedo  the surface's base colour times its coverage (linear light, stored sRGB): the model's own textures;
 *   normal  the surface's normal in the model's frame (x east, y north, z up), toward the view;
 *   aux     R the coverage, G the share of the sky the point sees (from the model's own depth in every frame), B the
 *           share that is leaf (the orthophoto's colour tints leaves, never bark).
 *
 * The viewer lights it with the scene's own sun and sky each frame: the bake holds no light. The directions are a
 * hemi-octahedral grid, and each view's picture plane is the least rotation of the level plane that faces it, which
 * has no pole in the upper hemisphere: a view straight down blends its four neighbours without a twist.
 */
import type { CrownShape } from "@commandagi/geo-core/canopy";

/** The radius of the sphere that holds the unit form (a cylinder of radius 1 from z = 0 to 1), about its centre. */
export const UNIT_CENTRE_Z = 0.5;
export const UNIT_RADIUS = Math.sqrt(1 + UNIT_CENTRE_Z * UNIT_CENTRE_Z);

export type Vec3 = [number, number, number];

/** The view direction (unit, from the model toward the eye, z ≥ 0) of a point of the hemi-octahedral square, u and v in 0..1. */
export function hemiOctDecode(u: number, v: number): Vec3 {
  const ex = u * 2 - 1, ey = v * 2 - 1;
  const px = (ex + ey) / 2, py = (ex - ey) / 2;
  const z = Math.max(0, 1 - Math.abs(px) - Math.abs(py));
  const l = Math.hypot(px, py, z) || 1;
  return [px / l, py / l, z / l];
}

/** Where a direction falls in the hemi-octahedral square (u, v in 0..1); a direction under the horizon is taken at it. */
export function hemiOctEncode(d: readonly [number, number, number]): [number, number] {
  const z = Math.max(d[2], 0);
  const s = Math.abs(d[0]) + Math.abs(d[1]) + z || 1;
  const px = d[0] / s, py = d[1] / s;
  return [(px + py) / 2 + 0.5, (px - py) / 2 + 0.5];
}

/** The direction of frame (i, j) of an n × n grid: the grid's points span the square edge to edge, its rim the horizon. */
export const frameDirection = (i: number, j: number, n: number): Vec3 => hemiOctDecode(i / (n - 1), j / (n - 1));

/**
 * A view's picture plane: `right` and `up` for the direction `d` (unit, z > −1), the level x and y axes turned by the
 * least rotation that takes z to d (Duff et al. 2017, "Building an orthonormal basis, revisited").
 */
export function viewBasis(d: readonly [number, number, number]): { right: Vec3; up: Vec3 } {
  const a = 1 / (1 + d[2]), b = -d[0] * d[1] * a;
  return { right: [1 - d[0] * d[0] * a, b, -d[0]], up: [b, 1 - d[1] * d[1] * a, -d[1]] };
}

/** The same two functions for a shader (the vertex stage of ./treeImpostors and of its depth pass). */
export const IMPOSTOR_GLSL = `
vec2 treeHemiOct(vec3 d) {
  d.z = max(d.z, 0.0);
  vec2 p = d.xy / (abs(d.x) + abs(d.y) + d.z);
  return vec2(p.x + p.y, p.x - p.y) * 0.5 + 0.5;
}
void treeBasis(vec3 d, out vec3 right, out vec3 up) {
  float a = 1.0 / (1.0 + d.z), b = -d.x * d.y * a;
  right = vec3(1.0 - d.x * d.x * a, b, -d.x);
  up = vec3(b, 1.0 - d.y * d.y * a, -d.y);
}`;

/** One baked model, as the manifest (`trees.json`) lists it. */
export interface TreeModel {
  id: string;
  /** The crown shapes it stands for (a tile's tree names one, geo-core `CrownShape`). */
  shapes: CrownShape[];
  /** The model's own height and crown radius (m) before it was brought to the unit form. */
  heightM: number;
  radiusM: number;
  frames: number;
  framePx: number;
  /** The pictures, by a path from the manifest's folder. */
  albedo: string;
  normal: string;
  aux: string;
  /** The leaves' mean base colour (linear light, 0–1): what an observed crown colour is measured against. */
  leafAlbedo: Vec3;
  /** The source model: where it came from, under what licence, and who made it. */
  source: { name: string; url: string; licence: string; authors: string[]; asset: string; variant: string; triangles: number };
}

export interface TreeManifest {
  format: "commandagi-matrix-trees";
  /** When the pictures were baked, and by what. */
  bakedAt: string;
  baker: string;
  models: TreeModel[];
}

/** Where the manifest ships: a file of `cloud://home/user-commandagi/global`. */
export const TREE_MANIFEST_PATH = "matrix/trees/trees.json";

/**
 * The model a tree is drawn as: among the models of its shape, one by the tree's own number (its place in the tile's
 * order, hashed), so a wood is not one model repeated. A shape no model stands for takes `round`'s.
 */
export function modelFor(models: readonly TreeModel[], shape: CrownShape, n: number): TreeModel | null {
  let of = models.filter((m) => m.shapes.includes(shape));
  if (!of.length) of = models.filter((m) => m.shapes.includes("round"));
  if (!of.length) return models[0] ?? null;
  return of[((Math.imul(n | 0, 2654435761) >>> 0) % 9973) % of.length]!;
}

/**
 * The radius a tree is drawn at (m): between the tile's crown radius and the radius the model has at the tree's height,
 * their geometric mean. The tile's radius is an allometric rule for the LiDAR's trees (geo-core `crownRadiusM`, 0.8 +
 * 0.13·h), not a measurement, and it would stretch a broad model four times up; the height is measured, so it is kept.
 */
export function drawnRadius(model: Pick<TreeModel, "heightM" | "radiusM">, radiusM: number, heightM: number): number {
  return Math.sqrt(radiusM * ((heightM * model.radiusM) / model.heightM));
}

/**
 * How far an observed crown colour may move a model's leaves from their own colour: the leaves' brightness by a factor
 * within `TINT_RANGE`, and each channel against that brightness within `TINT_HUE`. The photo gives the season and the
 * stand's cast, the model the leaves: a crown in deep shade in the photo is not drawn black, and a crown whose photo is
 * the dry grass round it (a 10 m mosaic's pixel is wider than a crown) is not drawn as straw.
 */
export const TINT_RANGE: readonly [number, number] = [0.6, 1.5];
export const TINT_HUE: readonly [number, number] = [0.75, 1.3];

const luma = (c: readonly [number, number, number]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const within = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

/** The factor on a model's leaf colour for an observed crown albedo (linear light), or 1 for a crown with none. */
export function leafTint(observed: readonly [number, number, number] | null, model: Pick<TreeModel, "leafAlbedo">): Vec3 {
  if (!observed) return [1, 1, 1];
  const bright = luma(observed) / Math.max(luma(model.leafAlbedo), 1e-3), k = within(bright, TINT_RANGE);
  return observed.map((c, i) => k * within(c / Math.max(model.leafAlbedo[i]!, 1e-3) / Math.max(bright, 1e-3), TINT_HUE)) as Vec3;
}
