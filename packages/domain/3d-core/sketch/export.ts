/**
 * A SKETCH, EXPORTED — the portable half of "export this sketch": SVG (a drawing) and DXF (geometry).
 *
 * Both come from `@commandagi/2d-core/sketch`, which owns the sketch document (docs/records/decisions/
 * 2026-09-11-a-sketch-is-a-graphics-document-and-only-the-solver-numerics-are-a-port.md): the SVG is
 * `sketchToScene2D` rendered through graphics' SVG backend, and the DXF is `sketchToDxf`, which reads
 * the sketch itself so a circle arrives as a CIRCLE rather than as the 48 chords a picture draws it with.
 * What this module adds is the ONE 3D fact the drawing needs and graphics cannot know: which points a
 * mount decides (pinned points get a marker).
 *
 * No React, no DOM, no kernel — the editor's export modal calls it, and so does the agent tool's I/O
 * half in the api worker (`threed_export_sketch`). PDF is the SVG through the browser's svg2pdf path
 * (`ui/ui/svgToPdf.ts`), because a PDF from an SVG needs a DOM this module does not assume.
 */
import { sketchToDxf, sketchToScene2D, type SketchDxfOptions } from "@commandagi/2d-core/sketch";
import { enclosingPixelRect } from "@commandagi/2d-core/2d/geometry";
import { FINAL_POLICY, type Degradation } from "@commandagi/2d-core/2d/runtime";
import { renderSceneToSvg } from "@commandagi/2d-core/2d/backends/svg";
import { defaultDescriptor, withExtent } from "@commandagi/2d-core/image";
import type { Sketch } from "./types";
import { pinnedPointIds } from "./pins";

export type SketchExportFormat = "svg" | "dxf";

export interface SketchExport {
  format: SketchExportFormat;
  /** The file's text. */
  text: string;
  mime: string;
  extension: string;
  /** Everything the sketch holds that the file does not — the builder's and the backend's, together. */
  degradations: Degradation[];
  /** Segments written. */
  segments: number;
}

/**
 * The sketch as an SVG drawing: profile, construction dashed, projected geometry, pinned-point markers,
 * a glyph per geometric constraint and every dimension, in millimetres (the root carries `mm`, so it
 * prints at scale).
 */
export function sketchSvg(sketch: Sketch): SketchExport {
  const { scene, degradations } = sketchToScene2D(sketch, { markPoints: pinnedPointIds(sketch) });
  const { vector, report } = renderSceneToSvg(
    scene,
    {
      region: enclosingPixelRect(scene.bounds),
      scale: 1,
      target: withExtent(defaultDescriptor(0, 0), 0, 0),
      policy: FINAL_POLICY,
    },
    { image: () => null },
  );
  if (!vector) throw new Error("the SVG backend produced no document for this sketch");
  const drawn = scene.nodes.find((n) => n.id === "geometry");
  return {
    format: "svg",
    text: vector,
    mime: "image/svg+xml",
    extension: "svg",
    degradations: [...degradations, ...report.degradations],
    segments: drawn && drawn.kind === "group" ? drawn.children.length : 0,
  };
}

/** The sketch as DXF R2000 — exact entities by default, LWPOLYLINE with `curves: "polyline"`. */
export function sketchDxf(sketch: Sketch, options: SketchDxfOptions = {}): SketchExport {
  const out = sketchToDxf(sketch, options);
  return {
    format: "dxf",
    text: out.dxf,
    mime: "image/vnd.dxf",
    extension: "dxf",
    degradations: out.degradations,
    segments: out.entities,
  };
}
