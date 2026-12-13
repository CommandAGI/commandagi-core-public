/**
 * EXACT CURVES — the curve math a sketch (and anything else in the plane) evaluates.
 *
 * Catmull-Rom interpolants, NURBS and ellipses in the centre/focus/minor-radius form. Pure functions
 * over `{x, y}` points; no solver, no kernel. See `docs/platform/GEOMETRY_2D_OPS.md` § "The sketch".
 */
export * from "./spline.js";
export * from "./nurbs.js";
export * from "./ellipse.js";
