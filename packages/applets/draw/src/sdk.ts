// THE DRAW OP BUILDERS — a Draw op graph built in TypeScript, typed by the engine's own input specs.
//
//     import { rect, ellipse, blur, drawingGraph } from "@commandagi/app-draw";
//     import { m, cm } from "@commandagi/units";
//
//     const backdrop = rect({ w: 1.2 * m, h: 80 * cm, fill: "#111827" });
//     const badge    = blur(ellipse({ rx: 40, ry: 40 }), { radius: 6 });
//     const graph    = drawingGraph([backdrop, badge]);
//
// A drawing as a file is code (`.draw.tsx`, the SDK's `commandagi/design` twod elements); these builders make the
// graph a program evaluates or inspects.
//
// ## Every function here is one line, and that is the point
//
// Each is `defineOp(type, SPEC)` over the SAME spec object the engine's `OpDef` declares
// (`./graph/input-spec`). There is no generated file: types come from the spec at the type level, so
// `rect({ wdith: 5 })` is a compile error and `text({ align: "middle" })` is too, without anything
// having been emitted, reviewed, or left to go stale. If the engine changes an input, this changes with
// it or fails to compile — the two cannot drift.
//
// ## Ops are lazy; documents are made at the end
//
// `rect(...)` adds a node and computes nothing. That is what keeps the DESIGN — a drawing is a graph,
// and an eagerly-rendered raster would be an export rather than a document you can reopen and edit.
// `execute()` (from `@commandagi/document`) forces a value when you actually want one, and reuses the
// content-addressed memo so nothing is computed twice.

import { defineModifier, defineOp, graphOf, type Input, type NodeHandle } from "@commandagi/document/authoring";
import type { OpGraph } from "@commandagi/document/graph/types";
import * as P from "./graph/input-spec.js";

// ─── Sources ──────────────────────────────────────────────────────────────────

export const rect = defineOp("rect", P.RECT);
export const ellipse = defineOp("ellipse", P.ELLIPSE);
export const polygon = defineOp("polygon", P.POLYGON);
export const path = defineOp("path", P.PATH);
export const text = defineOp("text", P.TEXT);
export const image = defineOp("image", P.IMAGE);
/** A constrained sketch — a `@commandagi/2d-core` `Sketch` placed on the page. Solve it where a
 *  `ConstraintBackend` exists (`solveSketchNode` in `@commandagi/app-draw/graph`). */
export const sketch = defineOp("sketch", P.SKETCH);

// ─── Shape operations ─────────────────────────────────────────────────────────
// Modifiers take their input FIRST, because that is how they read: `blur(shape, { radius })`.

export const transform = defineModifier("transform", P.TRANSFORM, "in");
export const offset = defineModifier("offset", P.OFFSET, "in");
export const mirror = defineModifier("mirror", P.MIRROR, "in");
export const stroke = defineModifier("stroke", P.STROKE, "in");
export const fill = defineModifier("fill", P.FILL, "in");
export const clip = defineModifier("clip", P.CLIP, "in");

/** A compound shape — unite / minus / intersect / exclude, kept live. Fan-in, so it takes a LIST, back first. */
export function compound(
  children: readonly NodeHandle[],
  params?: Parameters<typeof compoundOp>[0],
): NodeHandle {
  return compoundOp(params, { children });
}
const compoundOp = defineOp("compound", P.COMPOUND);

// ─── Raster ───────────────────────────────────────────────────────────────────

export const blur = defineModifier("blur", P.BLUR, "in");
export const levels = defineModifier("levels", P.LEVELS, "in");
export const threshold = defineModifier("threshold", P.THRESHOLD, "in");
export const adjust = defineModifier("adjust", P.ADJUST, "in");
export const crop = defineModifier("crop", P.CROP, "in");

// ─── Assembly ─────────────────────────────────────────────────────────────────

/** A named, blendable stack of layers. Fan-in on `children`. */
export function group(
  children: readonly NodeHandle[],
  params?: Parameters<typeof groupOp>[0],
): NodeHandle {
  return groupOp(params, { children });
}
const groupOp = defineOp("group", P.GROUP);

/** Flatten layers to one image. Bottom of the list is the bottom of the stack. */
export function composite(
  layers: readonly NodeHandle[],
  params?: Parameters<typeof compositeOp>[0],
): NodeHandle {
  return compositeOp(params, { layers });
}
const compositeOp = defineOp("composite", P.COMPOSITE);

// ─── The graph ───────────────────────────────────────────────────────────────

/** The raw {@link OpGraph} behind some layers, for a program that evaluates or inspects it. */
export function drawingGraph(layers: Input): OpGraph {
  return graphOf(layers, "drawing");
}

export type { NodeHandle } from "@commandagi/document/authoring";
export * as inputSpecs from "./graph/input-spec.js";
