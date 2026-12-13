/**
 * @commandagi/2d-core/color — the shared colour math every 2D path sits on.
 *
 * Moved out of `@commandagi/document` (which is a DOCUMENT package and was accumulating graphics by
 * proximity, not by design — see notes/decisions/2026-08-28-one-2d-graphics-substrate-below-every-
 * authoring-app.md). Nothing here knows about buffers, alpha compositing or a document: they are pure
 * functions of numbers, so a float compositor, a byte compositor, a PDF backend and a PPTX backend all
 * build on the same verified arithmetic instead of each re-deriving it.
 */
export * from "./srgb.js";
export * from "./hsl.js";
export * from "./blend.js";
export * from "./space.js";
export * from "./css.js";
export { CSS_NAMED_COLORS } from "./named.js";
