// PUT THE PARTS THE SCHEMATIC ADDED ON THE BOARD.
//
// The schematic and the board are one document, so a reference, a value or a net needs no copying
// from one to the other. What a new schematic part lacks is a place on the board and the pads of its
// footprint. This gives every unplaced part that names a footprint both, in a row from `origin`.
import type { DocumentBoard } from "../../../lib/model/board-view";
import { readParts } from "../../../model/circuit";
import { footprintPart } from "../../../model/kicad-import";
import { instantiateFootprint } from "../../../lib/model/footprint-lib";

/** A footprint library id ("lib:Name") as `.kicad_mod` text, or null when no library has it. */
export type FootprintResolver = (footprintId: string) => string | null;

export interface PlaceReport {
  placed: { ref: string; footprint: string }[];
  /** Parts with no footprint id, or one no library resolved. They stay unplaced. */
  unresolved: { ref: string; footprint: string }[];
}

/** The footprint ids the unplaced parts name — what a resolver must fetch first. */
export function unplacedFootprintIds(board: DocumentBoard): string[] {
  return readParts(board.graph)
    .filter((p) => !p.params.powerSymbol && !p.params.placement && p.params.footprint)
    .map((p) => p.params.footprint!);
}

export function placeUnplacedParts(
  board: DocumentBoard,
  resolver: FootprintResolver,
  origin: { x: number; y: number } = { x: 0, y: 0 },
): PlaceReport {
  const report: PlaceReport = { placed: [], unresolved: [] };
  for (const part of readParts(board.graph)) {
    const { ref, value, footprint = "", placement, powerSymbol } = part.params;
    if (powerSymbol || placement) continue;
    const mod = footprint ? resolver(footprint) : null;
    if (!mod) {
      report.unresolved.push({ ref, footprint });
      continue;
    }
    const at = { x: origin.x + report.placed.length * 2.54, y: origin.y };
    const form = instantiateFootprint(mod, { ref, ...(value ? { value } : {}), at, layer: "F.Cu" });
    board.placePart(part.node.id, footprintPart(form, board.layers()), at);
    report.placed.push({ ref, footprint });
  }
  return report;
}
