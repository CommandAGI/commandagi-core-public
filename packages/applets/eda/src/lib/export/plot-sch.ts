// Vector (SVG) plot of a SchDocument, in millimetre user units.
//
// This file used to be a 213-line SVG string builder that carried a THIRD copy of `placePoint` and
// `pinTip` — the lib-local (y-up) to sheet (y-down) transform that `lib/render/sch-render.ts` also
// defines and that `lib/engine/connectivity.ts` must agree with EXACTLY, or the netlist connects pins
// the picture does not. It also had its own schematic colour table, which had already diverged from
// the editor's on label colours.
//
// It is now the page POLICY (white background, the whole sheet) over the one compiler in
// `lib/render/sch-scene.ts`, rendered by the shared SVG backend. Symbols, pins, nets, buses, sheets,
// ERC and the SPICE export are untouched: what a schematic MEANS never lived here.

import { SchDocument } from "../model/sch-doc";
import { renderSchSvg, SCH_COLORS, type SchSceneOptions } from "../render/sch-scene";
import type { SheetInstance } from "../engine/hierarchy";
import type { RenderReport } from "@commandagi/2d-core/2d/runtime";

export interface PlotSchOptions {
  /** Hierarchical sheets to include. They are resolved by `lib/engine/hierarchy`, not by the document. */
  sheets?: SheetInstance[];
}

/** A complete, self-contained SVG string, plus the render's own account of what it could not do. */
export function plotSch(doc: SchDocument, opts: PlotSchOptions = {}): { svg: string; report: RenderReport } {
  const scene: SchSceneOptions = {
    background: SCH_COLORS.background,
    sheets: opts.sheets,
  };
  const { svg, report, compiled } = renderSchSvg(doc, scene);
  return { svg: withPhysicalMillimetres(svg, compiled.scene.bounds), report };
}

/** The historical entry point: the SVG string alone. */
export function plotSchSvg(doc: SchDocument, opts: PlotSchOptions = {}): string {
  return plotSch(doc, opts).svg;
}

/**
 * Re-tag the root with PHYSICAL millimetres — see the identical note in `plot-pcb.ts`. The SVG backend
 * writes unitless width/height; `Scene2D.unit` already carries the fact and the backend does not use
 * it yet. Reported upstream; this rewrites two attributes on a string this module just produced.
 */
function withPhysicalMillimetres(svg: string, bounds: { width: number; height: number }): string {
  const n = (v: number): string =>
    Number.isInteger(v) ? String(v) : v.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return svg.replace(
    /^(<svg[^>]*?)\swidth="[^"]*"\sheight="[^"]*"/,
    `$1 width="${n(bounds.width)}mm" height="${n(bounds.height)}mm"`,
  );
}
