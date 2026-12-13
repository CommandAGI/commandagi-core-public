/**
 * PLACEMENT AND REPETITION — Family 5 of `docs/platform/GEOMETRY_2D_OPS.md`: the affine math every 2D
 * surface's `transform`, `mirror` and `array` need, once.
 *
 * Draw's three nodes carried their own: a transform "composed" onto a shape by ADDING rotations and
 * translations and MULTIPLYING scales field by field, which is right only for a shape with no transform
 * of its own. A mirror of a rotated shape, or a transform node over a path that already carries one,
 * landed in the wrong place (measured in `packages/applets/draw/src/graph/placement.test.ts`: a mirror across
 * x = 100 of a shape translated by 10 put it 20 px from where the reflection is). The fix is not a
 * better field-by-field rule; it is matrices — `multiply` in `../2d/geometry.ts` — and the two things
 * matrices need to be usable by an editor that stores transforms as fields: a reflection and a pattern
 * as matrices, and a way back from a matrix to fields that says when there is none (shear).
 *
 * NOT REGISTRY OPERATORS, and deliberately. The geometry registry's operators are single-rung
 * (`consumes`/`produces` one `Dim`), and placement PRESERVES whatever rung it is handed — a transform of
 * points is points, of a region a region — so it is not an operator on the ladder but the matrices every
 * operator's host places things with. Draw applies them to its styled Bézier shapes, which are not
 * geometry values at all. A `GeometryValue` form (arcs refusing a non-uniform scale, since a stretched
 * circle is an ellipse the 1D rung cannot carry) is the obvious next function and is not written here
 * until something calls it.
 */

import type { Mat2D, Vec2 } from "../2d/geometry.js";

/** A matrix as editor fields: translate, then rotate, then scale (`fromTRS`'s order). */
export interface TRS {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

/**
 * The fields a matrix is, or `null` when it has none — a SHEARED matrix (a non-uniform scale composed
 * with a rotation) cannot be written as translate∘rotate∘scale. A reflection can: it comes back as a
 * negative `scaleY`. `fromTRS(toTRS(m))` reproduces `m` to `tolerance` whenever this is not `null`.
 *
 * The `null` is the point. graphics' `decompose` exists for a properties panel and reports a shear as
 * `skewX` with both scales positive, which silently drops a reflection; an editor that wrote those
 * fields back would un-mirror the shape.
 */
export function toTRS(m: Mat2D, tolerance = 1e-9): TRS | null {
  const [a, b, c, d, e, f] = m;
  const sx = Math.hypot(a, b);
  if (sx < 1e-15) return null;
  const rotation = Math.atan2(b, a);
  const sy = (a * d - b * c) / sx;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const scale = Math.max(1, sx, Math.abs(sy));
  if (Math.abs(c + sin * sy) > tolerance * scale || Math.abs(d - cos * sy) > tolerance * scale) return null;
  // A reflection has two exact field forms: (r, sx, −sy) and (r ± π, −sx, sy). Keep the rotation in
  // (−π/2, π/2], so a horizontal flip reads as `scaleX: −1` rather than as a half turn with `scaleY: −1`.
  if (sy < 0 && Math.abs(rotation) > Math.PI / 2) {
    return { x: e, y: f, rotation: rotation > 0 ? rotation - Math.PI : rotation + Math.PI, scaleX: -sx, scaleY: -sy };
  }
  return { x: e, y: f, rotation, scaleX: sx, scaleY: sy };
}

/** Reflection across the line through `point` along `direction`. */
export function mirrorMatrix(point: Vec2, direction: Vec2): Mat2D {
  const len = Math.hypot(direction.x, direction.y);
  if (!(len > 0)) throw new Error("a mirror axis needs a non-zero direction");
  const ux = direction.x / len;
  const uy = direction.y / len;
  // R = 2uuᵀ − I, about the axis point: p' = R(p − P) + P.
  const a = 2 * ux * ux - 1;
  const b = 2 * ux * uy;
  const d = 2 * uy * uy - 1;
  return [a, b, b, d, point.x - (a * point.x + b * point.y), point.y - (b * point.x + d * point.y)];
}

/**
 * The axis vocabulary a drawing app's mirror uses: `"x"` flips left↔right across the vertical line
 * x = `at`; `"y"` flips top↔bottom across the horizontal line y = `at`.
 */
export function mirrorAcross(axis: "x" | "y", at: number): Mat2D {
  return axis === "x"
    ? mirrorMatrix({ x: at, y: 0 }, { x: 0, y: 1 })
    : mirrorMatrix({ x: 0, y: at }, { x: 1, y: 0 });
}

const count = (n: number, what: string): number => {
  if (!Number.isInteger(n) || n < 1) throw new Error(`${what} must be a whole number of at least 1, got ${n}`);
  return n;
};

/**
 * `countX × countY` copies on a grid, row by row: copy (i, j) is translated by (i·dx, j·dy), so the
 * first copy is the original's place.
 */
export function linearArray(spec: { countX: number; countY?: number; dx: number; dy: number }): Mat2D[] {
  const nx = count(spec.countX, "countX");
  const ny = count(spec.countY ?? 1, "countY");
  const out: Mat2D[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out.push([1, 0, 0, 1, i * spec.dx, j * spec.dy]);
  return out;
}

/**
 * `count` copies turned about `center`, the first being the original. A FULL turn (the default) spaces
 * them `sweep / count` apart, so the last does not land on the first; a partial sweep spaces them
 * `sweep / (count − 1)`, so the last lands on the sweep's end — a bolt circle and a fan both mean what
 * their authors expect. Angles are radians in the plane's own orientation (on a Y-down page a positive
 * angle turns clockwise).
 */
export function circularArray(spec: { count: number; center: Vec2; sweep?: number }): Mat2D[] {
  const n = count(spec.count, "count");
  const sweep = spec.sweep ?? 2 * Math.PI;
  const full = Math.abs(Math.abs(sweep) - 2 * Math.PI) < 1e-9;
  const step = n === 1 ? 0 : sweep / (full ? n : n - 1);
  const { x: cx, y: cy } = spec.center;
  const out: Mat2D[] = [];
  for (let k = 0; k < n; k++) {
    const t = k * step;
    const c = Math.cos(t);
    const s = Math.sin(t);
    out.push([c, s, -s, c, cx - c * cx + s * cy, cy - s * cx - c * cy]);
  }
  return out;
}
