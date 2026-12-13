/**
 * Screen overlays — what an agent draws on a connected computer's (or phone's) screen: a highlight on the target, a
 * label, an arrow, "what I am about to click" (docs/computer-use.md § the overlay).
 *
 * An overlay is CODE, never pixels: the agent sends a drawing — the op graph a `<drawing>` of the SDK declares
 * (`commandagi/design` twod.ts, a `.draw.tsx`) — or the `.draw.tsx` source itself. The api worker compiles the source
 * in its code sandbox, checks the graph and renders it once as SVG (packages/domain/world/protocols/drawing-overlay.js
 * `drawingToSvg`); the host `control` action `overlay` carries `{ drawing, svg, ttlMs }`. A host that runs the shared
 * module (the local host) renders the drawing itself onto its own frame; a renderer that cannot (the managed VM, the
 * phone) shows the SVG with {@link overlayPage}, a page that runs no script. An image in a drawing is turned into
 * drawing nodes before it reaches a screen (drawing-overlay.js `vectorizeBitmaps`); no overlay path takes a bitmap
 * or canvas code.
 *
 * The overlay lands on the real display, so the ordinary frame stream carries it to viewers and to the agent's own
 * screenshots. It is purely visual: input falls through to the UI beneath it.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";


/** The largest `.draw.tsx` source an overlay takes. */
export const MAX_OVERLAY_CODE = 64_000;

/** One node of a drawing's op graph (the SDK's IR). The drawing module checks each type and input by name. */
export const OverlayNode = lazySchema(() => z
  .object({ id: z.string(), type: z.string(), inputs: z.record(z.unknown()) })
  .passthrough());

/** A drawing: the op graph a `<drawing>` declares — `{ id, nodes, outputs, meta: { width, height } }`. */
export const OverlayDrawing = lazySchema(() => z
  .object({
    id: z.string().optional(),
    nodes: z.record(OverlayNode),
    outputs: z.array(z.string()).optional(),
    meta: z.record(z.unknown()).optional(),
  })
  .passthrough());
export type OverlayDrawing = z.infer<typeof OverlayDrawing>;

/**
 * A complete overlay program. An agent sends `drawing` or `code` (not both) and an optional `ttlMs`; an empty program
 * clears the overlay. `svg` is what the api worker rendered from the drawing: set only by the worker, never taken from
 * an agent (http/display.ts compiles every overlay and replaces it).
 */
export const OverlayProgram = lazySchema(() => z
  .object({
    /** The drawing's op graph. */
    drawing: OverlayDrawing.optional(),
    /** Or the drawing's `.draw.tsx` source (a `<drawing>`); compiled to `drawing` by the worker. */
    code: z.string().max(MAX_OVERLAY_CODE).optional(),
    /** The drawing rendered as SVG by the worker (renderers that cannot run the drawing module show this). */
    svg: z.string().max(2_000_000).optional(),
    /** Clear the overlay this many ms after it is shown (omit: until it is replaced). */
    ttlMs: z.number().int().min(0).max(600_000).optional(),
  })
  .strict()
  .refine((p) => !(p.drawing && p.code), { message: "an overlay is a drawing or its code, not both" }));
export type OverlayProgram = z.infer<typeof OverlayProgram>;

/**
 * The page a web view shows an overlay's SVG in: transparent, the SVG stretched over the whole screen, and a policy
 * that runs no script and loads nothing. `%SVG%` is replaced by {@link overlayPage}. The managed VM's runtime gets
 * this string generated into Python (deployments/workloads/machines/desktop-vm-runtime/scripts/gen-web-assets.mjs).
 */
export const OVERLAY_PAGE_HTML =
  '<!doctype html><html><head><meta charset="utf-8">' +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">" +
  "<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:%BG%}" +
  "svg{position:fixed;left:0;top:0;width:100vw;height:100vh}</style></head><body>%SVG%</body></html>";

/** The page that shows `svg` (an empty overlay when none) over a `background` (transparent by default). */
export function overlayPage(svg: string | undefined, background = "transparent"): string {
  const bg = /^(#[0-9a-f]{3,8}|[a-z]{3,20}|transparent)$/i.test(background) ? background : "transparent";
  // A function replacement: `$&` and friends in the SVG's text stay text.
  return OVERLAY_PAGE_HTML.replace("%BG%", bg).replace("%SVG%", () => (svg && svg.startsWith("<svg") ? svg : ""));
}
