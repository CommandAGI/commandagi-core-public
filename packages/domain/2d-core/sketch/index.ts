/**
 * THE SKETCH — a constrained 2D document, and the one mapping from it to a solver.
 *
 * `./model.ts` is the document; `./solve.ts` is `solveSketch` and the `ConstraintBackend` port a
 * solver implements from outside this package; `./regions.ts` its closed profiles; `./mount.ts` what it
 * is drawn on; `./edit.ts`, `./ops.ts` and `./snap.ts` the editing a sketch surface does; `./scene.ts` how it is drawn; `./dxf.ts` how it is written for a machine. See `docs/platform/GEOMETRY_2D_OPS.md` § "The sketch".
 */
export * from "./model.js";
export * from "./solve.js";
export * from "./regions.js";
export * from "./mount.js";
export * from "./edit.js";
export * from "./ops.js";
export * from "./snap.js";
export * from "./scene.js";
export * from "./palette.js";
export * from "./dxf.js";
export * from "./import.js";
