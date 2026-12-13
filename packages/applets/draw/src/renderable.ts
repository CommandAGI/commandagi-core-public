/**
 * A DRAWING'S ARTBOARD AS A LIVE REFERENCE — the enabler for cross-app composition.
 *
 * A deck slide instances a Draw artboard. A video track animates the same artboard. A 3D material
 * uses it as a decal. An EDA report instances a schematic projection. **None of them copies it.** The
 * consumer stores a `RenderableRef` — a locator, a content digest, a view id — and the source stays a
 * live, editable drawing (`.draw.tsx`).
 *
 * That is the whole difference between a reference and an import. An imported artboard is a snapshot
 * that silently goes stale; a referenced one invalidates every consumer's cache through its digest the
 * moment it changes, and rewrites none of them.
 *
 * This file is Draw's half of the contract: given the drawing's graph (what its code declares, run by the consumer
 * in its sandbox), produce the `Scene2D` a consumer's backend draws inline. The consumer's half is storing the ref,
 * running the code, and calling this.
 */

import type { OpGraph } from "@commandagi/document/graph/types";
import { listPages } from "./graph/document.js";
import { digest } from "@commandagi/2d-core";
import type { RenderableRef, Scene2D } from "@commandagi/2d-core/2d/scene";
import type { CompileSceneOptions } from "./scene.js";
import { scenePage } from "./ui/render.js";
import type { RasterValue } from "./graph/values.js";

/** How a consumer gets the drawing behind a locator: the graph its code declares. Injected, because Draw names no
 *  address and runs no code. */
export type DrawingLoader = (locator: string) => OpGraph | null;

export interface DrawRenderableOptions extends CompileSceneOptions {
  /** Decoded pixels for the source's raster-source nodes, keyed by `<locator>#<nodeId>`. */
  rasters?: Record<string, RasterValue>;
}

/**
 * Resolve a `RenderableRef` pointing at a drawing into the scene a backend can draw.
 *
 * `ref.view` selects the artboard: a page id, or a decimal index. Absent means the first page — which
 * is what a single-page document means and what a consumer that did not choose gets.
 *
 * Returns `null` when the drawing is unavailable or the view does not exist. NOT a blank scene: a
 * consumer must be able to tell "the reference is broken" from "the artboard is empty", and a
 * backend turns the null into a `renderable-unresolved` degradation rather than a silent gap.
 */
export function resolveDrawRenderable(
  ref: RenderableRef,
  load: DrawingLoader,
  options: DrawRenderableOptions = {},
): Scene2D | null {
  const graph = load(ref.locator);
  if (!graph) return null;

  const pages = listPages(graph);
  if (!pages.length) return null;
  const page =
    ref.view == null
      ? pages[0]
      : (pages.find((p) => p.id === ref.view || p.compositeId === ref.view) ??
        pages[Number.parseInt(ref.view, 10)]);
  if (!page) return null;

  // The referenced document's own raster-source pixels, namespaced by locator so two references to
  // different files cannot collide in one consumer's store.
  const rasters: Record<string, RasterValue> = {};
  for (const node of Object.values(graph.nodes)) {
    if (node.type !== "image" && node.type !== "raster-layer") continue;
    const supplied = options.rasters?.[`${ref.locator}#${node.id}`];
    if (supplied) rasters[node.id] = supplied;
  }

  const { scene } = scenePage(graph, page.compositeId, rasters, undefined, options);
  scene.source = { domain: "draw", document: ref.locator, node: page.compositeId };
  return scene;
}

/**
 * The content digest a consumer stores with its reference: of the drawing's code, as the file holds it.
 *
 * It is the SOURCE's identity, not the render's: changing the artboard changes this, which invalidates
 * every consumer's cached render without any consumer being rewritten. That separation is the point —
 * see `docs/architecture/platform/GRAPHICS_2D.md`, "Cross-app composition".
 */
export function drawRenderableDigest(bytes: Uint8Array): string {
  return digest(bytes);
}

/** Every artboard a drawing offers a consumer, for a "which page?" picker. */
export function listRenderableViews(graph: OpGraph): Array<{ id: string; name: string; width: number; height: number }> {
  return listPages(graph).map((p) => ({ id: p.id, name: p.name, width: p.width, height: p.height }));
}
