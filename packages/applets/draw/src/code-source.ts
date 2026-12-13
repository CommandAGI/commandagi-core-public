/**
 * A DRAWING WHOSE SOURCE OF TRUTH IS CODE — a `.draw.tsx` (docs/formats.md § code as the source of truth).
 *
 * The file runs in the sandbox and declares the draw editor's own graph (the SDK's `twod.ts`): the `composite`, one
 * `group` per layer, the shapes and modifiers inside them, each node carrying the element it came from in
 * `meta.source`. The editor edits that graph with its own tools. This file says how the graph is written as code —
 * `drawTree`: one element per node, its attributes the node's inputs — and the shared tree write-back
 * (`@commandagi/document/code/write-back`) turns each edit into the smallest text edit: a move rewrites `x`/`y` (`cx`/`cy`,
 * a path's `d`), a new shape is a new element in its layer, grouping moves the elements into a new `<group>`.
 *
 * Pixels are never code: a placed `<image>` and a `<raster-layer>` name their image file beside the code (`src`, the
 * node's `__asset`), and one whose pixels are in no file is refused by name.
 *
 * The drawing is its first artboard; every further page is an `<artboard name width height background>` after the
 * drawing's layers, holding its own layers (its `composite`).
 *
 * A link to another drawing is a `<link src>` (`graph/link.ts`): the file it names, by its path from this file's
 * folder or by an address; nothing of that drawing is written here.
 *
 * A CONSTRAINED SKETCH is a `<sketch>` element at the top level or in a layer: its geometry is its `sketch` attribute,
 * graphics' `Sketch` object as plain data, so an edit to one point rewrites that object. A drawing's direct children are
 * its layers and any drawable written straight on it (the composite's `layers`, as the agent tools append them).
 *
 * Refused, by name: what the vocabulary has no tag for yet (a connector), an image linked by Drive id, pixels in no
 * file, an input wired in the graph (code writes literals), and what the tree write-back refuses (an expression, a
 * spread, a loop).
 *
 * PURE: graphs and text in, a tree, text or a refusal out.
 */

import { renameNodes, treeIdMap, treeMeaning, writeBackTree, type CodeFile, type CodeTree, type WriteBack } from "@commandagi/document/code/write-back";
import type { OpGraph } from "@commandagi/document/graph";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import { createDrawGraph, type DrawPage } from "./graph/document.js";
import { drawTree as drawTreeOf, pathData } from "../../../domain/world/draw-code.js";

export { pathData };

/** A drawing as the elements its code writes: the world's one reading of an op graph (`draw-code.js`). */
export const drawTree = (graph: OpGraph): CodeTree => drawTreeOf(graph as never) as CodeTree;

/** What a drawing means as code, as one comparable value (ids left out). */
export function drawingMeaning(graph: OpGraph): string {
  return treeMeaning(drawTree(graph));
}

/**
 * What an empty `.draw.tsx` shows: a page and nothing on it (the editor adds its first layer when it draws). It has
 * no name of its own: a drawing is named only when its code says so.
 */
export function emptyDrawing(name: string): OpGraph {
  const g = createDrawGraph({ id: `draw:${name}` });
  const { pages: _pages, name: _name, ...meta } = g.meta ?? {};
  return { ...g, meta };
}

/** The file's text with the edit `before` → `after` written into it, or why it cannot be. */
export function writeBackDrawing(text: string, before: OpGraph, after: OpGraph, name: string, file: CodeFile = {}): WriteBack {
  return writeBackTree(text, drawTree(before), drawTree(after), {
    language: file.language,
    map: file.map ?? before.meta?.sourceMap,
    signatures: SIGNATURES.twod,
    module: "twod",
    comment: [`${name}: a drawing in code. The draw editor writes each edit to this file; edit it here as well.`],
  });
}

/** The file's run with the ids of the edited graph's nodes in the same places, so the view keeps its selection. */
export function adoptDrawingIds(evaluated: OpGraph, edited: OpGraph): OpGraph {
  const map = treeIdMap(drawTree(evaluated), drawTree(edited));
  const renamed = renameNodes(evaluated, map);
  const pages = (renamed.meta as { pages?: DrawPage[] } | undefined)?.pages;
  if (!pages) return renamed;
  // A page names its composite by id; it follows the rename (one that renameNodes skipped stays).
  const id = (c: string) => (map.has(c) && renamed.nodes[map.get(c)!] && !renamed.nodes[c] ? map.get(c)! : c);
  return { ...renamed, meta: { ...renamed.meta, pages: pages.map((p) => ({ ...p, compositeId: id(p.compositeId) })) } };
}
