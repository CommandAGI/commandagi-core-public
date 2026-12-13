// Vector (SVG) plot of a BoardView, in millimetre user units.
//
// This file used to be a 283-line SVG string builder with its OWN copy of the KiCad layer-colour
// table, its own pad geometry, its own arc flattening and its own text convention — a second renderer
// beside `ui/render/pcb-render.ts`, disagreeing with it about `monospace` vs `sans-serif`, about a
// circular pad's radius, and about the order things are drawn in. There was no mechanism that would
// ever have told us the two had drifted.
//
// It is now the layer POLICY for a fab plot (which layers, and on what background) over the one
// compiler in `lib/render/pcb-scene.ts`, rendered by the shared SVG backend. Everything electrical --
// what a layer is, which layers a board has, which of them a fab wants -- stays here; nothing about
// what a pad looks like does.
//
// KiCad PCB coordinates are Y-down, which matches SVG's Y-down, so NO flip is applied.

import type { BoardView } from "../model/board-view";
import { plotPcbScene } from "../render/pcb-scene";
import type { RenderReport } from "@commandagi/2d-core/2d/runtime";

const DEFAULT_LAYERS = [
  "B.Cu",
  "In4.Cu",
  "In3.Cu",
  "In2.Cu",
  "In1.Cu",
  "F.Cu",
  "B.SilkS",
  "F.SilkS",
  "Edge.Cuts",
];

export interface PlotPcbOptions {
  layers?: string[];
  dark?: boolean;
}

/** The layers a plot draws: the caller's list, or every copper/silk/edge layer the board declares. */
export function plotLayers(doc: BoardView, requested?: string[]): Set<string> {
  if (requested && requested.length) return new Set(requested);
  const present = new Set(doc.layers().map((l) => l.name));
  const out = new Set<string>();
  for (const l of doc.layers())
    if (l.name.endsWith(".Cu") || l.name.endsWith(".SilkS") || l.name === "Edge.Cuts") out.add(l.name);
  // Ensure the defaults exist even when the `layers` section is sparse.
  for (const dl of DEFAULT_LAYERS) if (present.has(dl) || dl === "Edge.Cuts") out.add(dl);
  return out;
}

/** A complete, self-contained SVG string, plus the render's own account of what it could not do. */
export function plotPcb(doc: BoardView, opts: PlotPcbOptions = {}): { svg: string; report: RenderReport } {
  const dark = opts.dark !== false; // default dark
  const { svg, report, compiled } = plotPcbScene(doc, {
    visibleLayers: plotLayers(doc, opts.layers),
    background: dark ? "#1B1B1B" : "#FFFFFF",
    showFootprints: true,
    showZones: true,
    showText: true,
    // A plot has no selection, no router and no ratsnest; the stroke width below is only the
    // (unused) selection outline, and text is never culled because there is no zoom to cull for.
    highlightWidth: 0.15,
    margin: 2,
  });
  return { svg: withPhysicalMillimetres(svg, compiled.scene.bounds), report };
}

/** The historical entry point: the SVG string alone. */
export function plotPcbSvg(doc: BoardView, opts: PlotPcbOptions = {}): string {
  return plotPcb(doc, opts).svg;
}

/**
 * Re-tag the root with PHYSICAL millimetres.
 *
 * The SVG backend writes `width`/`height` as unitless user units; a board plot must say `mm` or a fab
 * viewer prints it at the wrong size. `Scene2D` already carries `unit: "mm-pcb"`, so the substrate has
 * the fact and simply does not use it yet — the fix belongs in `renderSceneToSvg` (honour `scene.unit`
 * / `scene.dpi` on the root) and is reported upstream. Until then this rewrites two attributes on a
 * string this module just produced; it interprets nothing.
 */
function withPhysicalMillimetres(svg: string, bounds: { width: number; height: number }): string {
  const n = (v: number): string =>
    Number.isInteger(v) ? String(v) : v.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return svg.replace(
    /^(<svg[^>]*?)\swidth="[^"]*"\sheight="[^"]*"/,
    `$1 width="${n(bounds.width)}mm" height="${n(bounds.height)}mm"`,
  );
}
