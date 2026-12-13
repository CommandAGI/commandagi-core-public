/**
 * (a) — WHAT THE SCHEMATIC TAB SHOWS, as a value rather than as a closure.
 *
 * ── THE GAP THIS CLOSES ─────────────────────────────────────────────────────────────────────────────
 *
 * W13 built the native sheet — `model/schematic/{sheet,bind,commands,scene,host}.ts`, a net relation
 * AUTHORED on the one circuit op-graph with no coincidence test anywhere on the connectivity path —
 * and **nothing in `src/ui` ever consumed it.** Measured 2026-09-03: `grep -r sheetScene src/ui`
 * returned nothing, and the editor's `sch` tab renders `SchEditor` from `loaded.schText`, which is
 * `exportKicadSch(graph)`, which returns the ATTACHED `.kicad_sch` verbatim and `null` when there is
 * none. So a document whose schematic was authored natively had NO schematic surface at all, and the
 * only boards that could show one were the ones that came in from KiCad.
 *
 * ── AND WHY IT IS A MODULE RATHER THAN A `useMemo` ──────────────────────────────────────────────────
 *
 * The same reason `ratsnest-view.ts` and `pcb-mode-view.ts` are: a React component in this package
 * cannot be driven by a test here, so a claim about what reaches the user has to be a claim about
 * something a test can CALL. What is left in the component is JSX and a `dangerouslySetInnerHTML`.
 *
 * ── WHAT IT REPORTS ─────────────────────────────────────────────────────────────────────────────────
 *
 * The picture, AND the two things the picture cannot show:
 *
 *   • a DANGLING wire end — its binding names something that is gone, so there is no honest place to
 *     draw either end and `sheetScene` draws nothing. A line to a guessed coordinate is exactly the
 *     "looks connected" picture this mode exists to make impossible, so the count is reported instead;
 *   • an OFF-GRID pin — it binds fine here, because connectivity is structural, and it cannot be wired
 *     on the pitch by any other tool. A drawing defect rather than an electrical one, and named.
 *
 * A `RenderReport`'s degradations ride along too: a degradation that is not reported is a lie.
 */

import type { Scene2D } from "@commandagi/2d-core/2d/scene";
import type { RenderReport } from "@commandagi/2d-core/2d/runtime";
import type { OpGraph } from "@commandagi/document/graph";
import { partIndex } from "../../model/schematic/bind";
import { sheetScene } from "../../model/schematic/scene";
import {
  hasSheet,
  readPlacements,
  sheetGridReport,
  sheetNets,
  sheetTopology,
  type SheetNet,
} from "../../model/schematic/sheet";
import { renderSheetSvg } from "../render/sheet-svg";

import { literals } from "@commandagi/document/graph";
/** Everything surface (a) draws or says for one render of one document. */
export interface SheetView {
  /** The sheet as SVG, sized to fill its container. */
  svg: string;
  /** Same scene as the SVG, with document provenance for visual selection. */
  scene: Scene2D;
  /** The nets the sheet's own bindings imply — the same list `documentNetlist` reads. */
  nets: readonly SheetNet[];
  /** Wire and label ends whose binding names something that is gone, with the sentence for each. */
  dangling: readonly { node: string; reason: string }[];
  /** Pins and junctions off the 1.27 mm pitch, with the sentence for each. */
  offGrid: readonly string[];
  /** What the 2D backend could not do. */
  report: RenderReport;
  /** Placements whose part has no declared graphical body. */
  placeholderParts: readonly string[];
}

/**
 * The sheet, or `null` when this document has none.
 *
 * `null` and an EMPTY sheet are different answers: a document with no sheet was imported and keeps its
 * drawing as an attachment (the KiCad surface renders that), while a sheet with nothing on it is one
 * nobody has drawn yet. Collapsing them would put the imported case behind an empty canvas.
 */
export function sheetView(
  graph: OpGraph,
  opts: { background?: string; allowEmpty?: boolean } = {},
): SheetView | null {
  if (!hasSheet(graph) && !opts.allowEmpty) return null;
  const parts = partIndex(graph);
  const topology = sheetTopology(graph, parts);
  const scene = sheetScene(graph, parts, opts);
  const { svg, report } = renderSheetSvg(scene);
  return {
    svg,
    scene,
    nets: sheetNets(topology),
    dangling: topology.dangling.map((d) => ({ node: d.wire, reason: d.reason })),
    offGrid: sheetGridReport(graph, parts).map((v) => v.detail),
    report,
    placeholderParts: readPlacements(graph, parts)
      .filter((p) => p.part && p.part.params.symbolArtwork === undefined)
      .map((p) => p.node.id),
  };
}
