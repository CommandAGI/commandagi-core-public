// THE ASSEMBLY HOUSES' OWN FILES: the BOM and the placement file in the columns each house documents, so an order
// uploads them as they are (docs/eda-engineer.md § the fabrication set).
//
// JLCPCB (jlcpcb.com/help/article/bill-of-materials-for-pcb-assembly and …/pick-place-file-for-pcb-assembly, read
// 2026-11-08, with their sample files Sample-BOM_JLCSMT.xlsx and Sample-CPL_JLCSMT.xlsx):
//   BOM  Comment, Designator, Footprint, JLCPCB Part #（optional）. One row per part kind; its designators joined by
//        commas ("R5,R6"); the part number is LCSC's (C25744), the one JLCPCB's parts library is keyed by.
//   CPL  Designator, Mid X, Mid Y, Layer, Rotation. Millimetres with the unit ("95.0518mm"), Layer "Top" or "Bottom",
//        rotation in degrees, positive counter-clockwise. The positions are KiCad's position file's (`exportPickPlace`
//        is held to `kicad-cli pcb export pos`), which is the file JLCPCB's KiCad instructions rename to these columns.
// PCBWay (pcbway.com/assembly-file-requirements.html and its Sample_BOM_PCBWay.xlsx, read 2026-11-08): Item #, Designator, Qty, Manufacturer, Mfg Part #,
//   Description / Value, Package/Footprint, Type, Your Instructions / Notes. Type is SMD or THT. PCBWay reads KiCad's
//   position file as it is, so it has no placement file of its own here.
//
// A part is assembled when it has a supplier part for the house and is not excluded from the BOM (a test point, a
// mounting hole: KiCad's `exclude_from_bom` and `board_only` attributes). The others are not in either file: the
// engineer's sourcing gate names each one (`packages/domain/world/electronics.js`).
import type { BoardView } from "../model/board-view";
import type { FootprintView } from "../model/types";
import { exportPickPlace } from "./pickplace";

function csvCell(s: string): string {
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}
function refKey(ref: string): [string, number] {
  const m = /^([A-Za-z]+)(\d+)/.exec(ref);
  return m ? [m[1]!, parseInt(m[2]!, 10)] : [ref, 0];
}
function compareRefs(a: string, b: string): number {
  const [pa, na] = refKey(a);
  const [pb, nb] = refKey(b);
  if (pa !== pb) return pa < pb ? -1 : 1;
  if (na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The documented headers, exactly as each house's sample file has them. */
export const JLCPCB_BOM_HEADER = ["Comment", "Designator", "Footprint", "JLCPCB Part #（optional）"] as const;
export const JLCPCB_CPL_HEADER = ["Designator", "Mid X", "Mid Y", "Layer", "Rotation"] as const;
export const PCBWAY_BOM_HEADER = ["Item #", "Designator", "Qty", "Manufacturer", "Mfg Part #", "Description / Value", "Package/Footprint", "Type", "Your Instructions / Notes"] as const;

/** Not placed by an assembler: KiCad's attributes that keep a footprint out of the BOM. */
export function excludedFromAssembly(fp: Pick<FootprintView, "attr" | "properties">): boolean {
  const attr = fp.attr ?? [];
  if (attr.includes("exclude_from_bom") || attr.includes("board_only")) return true;
  const dnp = (fp.properties?.DNP ?? "").trim().toLowerCase();
  return dnp === "yes" || dnp === "true" || dnp === "1";
}

/** The footprint's name without its library nickname: the package an assembler reads (`R_0402_1005Metric`). */
const packageOf = (libId: string) => libId.slice(libId.indexOf(":") + 1);

/** The parts an assembler places with `supplierField` (`LCSC Part`), and the rest by reason. */
export function assembledParts(doc: BoardView, supplierField: string): { placed: FootprintView[]; unsourced: string[]; excluded: string[] } {
  const placed: FootprintView[] = [], unsourced: string[] = [], excluded: string[] = [];
  for (const fp of doc.footprints()) {
    if (!fp.ref) continue;
    if (excludedFromAssembly(fp)) excluded.push(fp.ref);
    else if ((fp.properties?.[supplierField] ?? "").trim()) placed.push(fp);
    else unsourced.push(fp.ref);
  }
  return { placed, unsourced: unsourced.sort(compareRefs), excluded: excluded.sort(compareRefs) };
}

/** JLCPCB's BOM: one row per LCSC part, its designators joined by commas. */
export function exportJlcpcbBom(doc: BoardView): string {
  const groups = new Map<string, { value: string; footprint: string; lcsc: string; refs: string[] }>();
  for (const fp of assembledParts(doc, "LCSC Part").placed) {
    const lcsc = fp.properties!["LCSC Part"]!.trim();
    const g = groups.get(lcsc) ?? { value: fp.value || "", footprint: packageOf(fp.libId || ""), lcsc, refs: [] };
    g.refs.push(fp.ref);
    groups.set(lcsc, g);
  }
  const rows = [...groups.values()].map((g) => ({ ...g, refs: g.refs.sort(compareRefs) })).sort((a, b) => compareRefs(a.refs[0]!, b.refs[0]!));
  return [JLCPCB_BOM_HEADER.join(","), ...rows.map((g) => [g.value, g.refs.join(","), g.footprint, g.lcsc].map(csvCell).join(","))].join("\n") + "\n";
}

/** JLCPCB's CPL: KiCad's position file of the assembled parts, in JLCPCB's columns and units. */
export function exportJlcpcbCpl(doc: BoardView): string {
  const placed = new Set(assembledParts(doc, "LCSC Part").placed.map((fp) => fp.ref));
  const lines = exportPickPlace(doc).trim().split("\n").slice(1);
  const out: string[] = [JLCPCB_CPL_HEADER.join(",")];
  for (const line of lines) {
    // Ref, Value, X(mm), Y(mm), Rot(deg), Side: the value may be quoted, so the numbers are read from the end.
    const cells = line.split(",");
    const side = cells.pop()!, rot = cells.pop()!, y = cells.pop()!, x = cells.pop()!;
    const ref = cells[0]!.replace(/^"|"$/g, "");
    if (!placed.has(ref)) continue;
    out.push([csvCell(ref), `${x}mm`, `${y}mm`, side === "bottom" ? "Bottom" : "Top", String(Number(rot))].join(","));
  }
  return out.join("\n") + "\n";
}

/** PCBWay's BOM: one row per part kind, by manufacturer and MPN, its type SMD or THT. */
export function exportPcbwayBom(doc: BoardView): string {
  const groups = new Map<string, { refs: string[]; manufacturer: string; mpn: string; value: string; pkg: string; type: string; note: string }>();
  for (const fp of doc.footprints()) {
    if (!fp.ref || excludedFromAssembly(fp)) continue;
    const manufacturer = (fp.properties?.Manufacturer ?? "").trim(), mpn = (fp.properties?.MPN ?? "").trim();
    const type = (fp.attr ?? []).includes("through_hole") || fp.pads.some((p) => p.padType === "thru_hole") ? "THT" : "SMD";
    const lcsc = (fp.properties?.["LCSC Part"] ?? "").trim();
    const key = [manufacturer, mpn, fp.value, fp.libId, lcsc].join("\u0000");
    const g = groups.get(key) ?? { refs: [], manufacturer, mpn, value: fp.value || "", pkg: packageOf(fp.libId || ""), type, note: lcsc ? `LCSC ${lcsc}` : "" };
    g.refs.push(fp.ref);
    groups.set(key, g);
  }
  const rows = [...groups.values()].map((g) => ({ ...g, refs: g.refs.sort(compareRefs) })).sort((a, b) => compareRefs(a.refs[0]!, b.refs[0]!));
  return [
    PCBWAY_BOM_HEADER.join(","),
    ...rows.map((g, i) => [String(i + 1), g.refs.join(","), String(g.refs.length), g.manufacturer, g.mpn, g.value, g.pkg, g.type, g.note].map(csvCell).join(",")),
  ].join("\n") + "\n";
}
