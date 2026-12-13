/**
 * THE FAB NOTES: what the fabrication package orders, as a page a fab house and a person read (`<stem>-fab.md`,
 * docs/formats.md § logistics). The board's own facts first (its copper layers, finished thickness and copper), then
 * each field of its `<fab>`: the house and its terms, the finish, mask and silk, the capabilities the board was held
 * to, the assembly, the test, compliance and shipping. A board with no `<fab>` writes no notes.
 *
 * Pure: the board in, text out.
 */
import { fabOf } from "../../model/logistics";
import { stackOf } from "../../model/circuit";
import type { DocumentBoard } from "../model/board-view";

const line = (k: string, v: unknown) => (v === undefined || v === null || v === "" ? [] : [`- ${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`]);

export function exportFabNotes(board: DocumentBoard): string | null {
  const fab = fabOf(board.graph) as Record<string, any> | null;
  if (!fab) return null;
  const stack = stackOf(board.graph);
  const copper = (stack?.layers ?? []).filter((l) => (l as { role?: string }).role === "conductor") as { name: string; thickness?: number; copperWeightOz?: number }[];
  const out = ["# Fabrication notes", "", "## The board", ...line("copper layers", board.copperLayers().length), ...line("layers", board.copperLayers()), ...line("finished thickness (mm)", board.thickness)];
  for (const l of copper) out.push(...line(`copper ${l.name}`, l.copperWeightOz !== undefined ? `${l.copperWeightOz} oz` : l.thickness !== undefined ? `${l.thickness} mm` : undefined));
  const s = fab.suppliers?.[0];
  out.push("", "## The order");
  if (s) {
    out.push(...line("fab house", s.name), ...line("its part number", s.sku), ...line("terms read from", s.source), ...line("read on", s.date), ...line("lead time (days)", s.leadTimeDays));
    if (s.priceBreaks?.length) out.push(...line(`price per board (${s.currency ?? "no currency stated"})`, s.priceBreaks.map((b: { quantity: number; unitPrice: number }) => `${b.quantity}+: ${b.unitPrice}`)));
  }
  for (const other of (fab.suppliers ?? []).slice(1)) out.push(...line("also quoted", `${other.name}${other.source ? ` (${other.source})` : ""}`));
  out.push(...line("surface finish", fab.finish), ...line("solder mask", fab.mask), ...line("silkscreen", fab.silk));
  out.push("", "## Held to the house's capabilities");
  out.push(...line("min track (mm)", fab.minTrack), ...line("min space (mm)", fab.minSpace), ...line("min drill (mm)", fab.minDrill), ...line("min annular ring (mm)", fab.minAnnularRing), ...line("max layers", fab.maxLayers), ...line("thicknesses offered (mm)", fab.thicknesses));
  if (fab.assembly) out.push("", "## Assembly", ...line("house", fab.assembly.house), ...line("sides", fab.assembly.sides));
  if (fab.inspection) out.push("", "## Test", ...line("electrical", fab.inspection.electrical), ...line("procedure", fab.inspection.procedure), ...line("acceptance", fab.inspection.acceptance), ...line("sampling", fab.inspection.sampling));
  if (fab.compliance) out.push("", "## Compliance", ...Object.entries(fab.compliance).flatMap(([k, v]) => line(k, v)));
  if (fab.shipping) out.push("", "## Shipping", ...Object.entries(fab.shipping).flatMap(([k, v]) => line(k, v)));
  return out.join("\n") + "\n";
}
