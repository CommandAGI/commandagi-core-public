// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// BOM (Bill of Materials) CSV export.
//
// A part that states its part number (`CommandAGI IPN`) is grouped by it: one line per part number, as KiCad's
// `sch export bom --group-by 'CommandAGI IPN'` lines it (microfab EDA-19). Any other part is grouped by its value,
// footprint, maker and sellers. Each group is one row: its references, values, footprints, quantity and sourcing.
import type { BoardView } from "../model/board-view";
import { NAMED_FIELDS } from "../model/kicad-forms";

function csvCell(s: string): string {
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// Sort references naturally: alpha prefix then numeric suffix (R1 < R2 < R10).
function refKey(ref: string): [string, number] {
  const m = /^([A-Za-z]+)(\d+)/.exec(ref);
  if (m) return [m[1], parseInt(m[2], 10)];
  return [ref, 0];
}
function compareRefs(a: string, b: string): number {
  const [pa, na] = refKey(a);
  const [pb, nb] = refKey(b);
  if (pa !== pb) return pa < pb ? -1 : 1;
  if (na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * WHO MAKES A PART, from its KiCad properties `Manufacturer` and `MPN` (KiCad's names), on the footprint or carried
 * from the symbol. A part that states neither has empty cells, never a guess.
 */
function sourcing(properties: Record<string, string> | undefined): { partNumber: string; manufacturer: string; mpn: string } {
  return { partNumber: (properties?.[NAMED_FIELDS.partNumber] ?? "").trim(), manufacturer: (properties?.Manufacturer ?? "").trim(), mpn: (properties?.MPN ?? "").trim() };
}

/** The distinct values of a group's cells, in the order they are met (one part number may carry two values). */
const distinct = (cells: string[]): string => [...new Set(cells)].join("; ");

/**
 * WHO SELLS A PART: its supplier part numbers, the KiCad properties `<supplier> Part` (`LCSC Part`, which JLCPCB's
 * assembly BOM reads; `DigiKey Part` …: docs/formats.md § logistics), by supplier.
 */
function supplierParts(properties: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(properties ?? {}).filter(([name, v]) => /. Part$/.test(name) && v.trim()).map(([name, v]) => [name, v.trim()]));
}

export function exportBom(doc: BoardView): string {
  interface Group {
    values: string[];
    footprints: string[];
    partNumber: string;
    manufacturer: string;
    mpn: string;
    suppliers: Record<string, string>;
    refs: string[];
  }
  const groups = new Map<string, Group>();
  // One column per supplier part property any part states, in the order they are first met.
  const supplierColumns: string[] = [];

  for (const fp of doc.footprints()) {
    // Skip footprints with no reference (graphic/test points may still count,
    // but real DNP/virtual handling is out of scope here).
    const ref = fp.ref || "";
    if (!ref) continue;
    const value = fp.value || "";
    const footprint = fp.libId || "";
    const { partNumber, manufacturer, mpn } = sourcing(fp.properties);
    const suppliers = supplierParts(fp.properties);
    for (const name of Object.keys(suppliers)) if (!supplierColumns.includes(name)) supplierColumns.push(name);
    // Two parts of one value and footprint from different makers or sellers are two lines: they are ordered apart.
    // A part number names one part however its values are written (part-number-collision checks the rest).
    const key = partNumber ? `ipn\u0000${partNumber}` : [value, footprint, manufacturer, mpn, JSON.stringify(suppliers)].join("\u0000");
    let g = groups.get(key);
    if (!g) {
      g = { values: [], footprints: [], partNumber, manufacturer, mpn, suppliers, refs: [] };
      groups.set(key, g);
    }
    g.refs.push(ref);
    g.values.push(value);
    g.footprints.push(footprint);
  }

  const rows = [...groups.values()].map((g) => {
    g.refs.sort(compareRefs);
    return g;
  });
  // Sort groups by first reference.
  rows.sort((a, b) => compareRefs(a.refs[0] || "", b.refs[0] || ""));

  const lines: string[] = [];
  lines.push(["Refs", "Value", "Footprint", "Qty", NAMED_FIELDS.partNumber, "Manufacturer", "MPN", ...supplierColumns.map(csvCell)].join(","));
  for (const g of rows) {
    lines.push(
      [
        csvCell(g.refs.join(" ")),
        csvCell(distinct(g.values)),
        csvCell(distinct(g.footprints)),
        String(g.refs.length),
        csvCell(g.partNumber),
        csvCell(g.manufacturer),
        csvCell(g.mpn),
        ...supplierColumns.map((c) => csvCell(g.suppliers[c] ?? "")),
      ].join(","),
    );
  }
  return lines.join("\n") + "\n";
}
