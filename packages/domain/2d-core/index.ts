/**
 * @commandagi/2d-core — ONE 2D graphics substrate, under every authoring app.
 *
 * The apps stay different: Draw owns vector and diagram authoring, Paint owns brush-centric stroke
 * history, Photo owns adjustment layers and high-precision imagery, Decks owns slides and masters,
 * Video owns time, EDA owns electrical topology, 3D owns geometry and UV projection. A common
 * graphics runtime is NOT a common document schema.
 *
 * What they share is the machine underneath, and the boundary that makes it possible:
 *
 *     domain document  !=  Scene2D  !=  CompositionPlan2D  !=  output surface
 *
 * A domain document states what the author made. A `Scene2D` is the backend-independent visual result.
 * A `CompositionPlan2D` is the ordered blending program. A backend turns that into pixels, vectors,
 * PDF primitives, PPTX shapes or a hit map — and ALWAYS returns a report naming what it could not do.
 *
 * Read `notes/decisions/2026-08-28-one-2d-graphics-substrate-below-every-authoring-app.md` for the
 * forks taken and, more usefully, the ones rejected.
 */

export * from "./digest.js";
export * from "./color/index.js";
export * from "./image/index.js";
export * from "./text/index.js";
export * from "./2d/geometry.js";
export * from "./2d/scene.js";
export * from "./2d/composition.js";
export * from "./2d/paint.js";
export * from "./2d/view.js";
export * from "./2d/runtime.js";
export * from "./2d/backends/index.js";
export * from "./operators/index.js";
export {
  builtinOperators,
  operatorResolver,
  operatorResolvers,
} from "./operators/builtin.js";

export * from "./geometry/index.js";
export * from "./geometry/values.js";
export * from "./geometry/constraints.js";
export * from "./geometry/route.js";
export * from "./geometry/offset.js";
export * from "./geometry/corner.js";
export * from "./geometry/boolean.js";
export * from "./geometry/measure.js";
export * from "./geometry/derived.js";
export * from "./geometry/curves/index.js";
export * from "./sketch/index.js";
export { builtinGeometryOperators, defineCoreGeometryOperators, PORTABLE_ONLY } from "./geometry/builtin.js";
