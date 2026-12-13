// Isomorphic workbook recalc — evaluate every formula cell of a Workbook to a resolved value
// (+ error code) over the shared first-party formula engine (./formula). This is the ONE recalc entry
// point: the browser Sheet editor renders these values and the headless sheets-eval service returns them
// so agents (and XLSX export) get the SAME computed answers everywhere — no diverging dialect.
//
// The output is intentionally NON-DESTRUCTIVE: the Workbook's cells keep their `f` (formula) source;
// resolved values are returned as a parallel per-sheet map keyed by A1 ref. That keeps the workbook's code the
// source of truth (formulas, not baked values) while giving every consumer the computed grid.

import type { CellValue, SheetId, Workbook } from "./types";
import { isGrid } from "./document";
import { computeWorkbook, cellKey, type ComputeOptions } from "./formula/engine";

/** One resolved cell: the computed value, plus the Excel error code when the formula errored. */
export interface CellComputation {
  value: CellValue;
  error?: string;
}

/** Resolved formula cells for one grid sheet, keyed by A1 ref ("A1", "B12", …). */
export interface SheetRecalc {
  id: SheetId;
  name: string;
  /** Every formula cell of the sheet → its resolved value/error. Literal cells are omitted (unchanged). */
  values: Record<string, CellComputation>;
}

export interface WorkbookRecalc {
  sheets: SheetRecalc[];
  /** total formula cells evaluated. */
  computed: number;
  /** how many of those resolved to an error code. */
  errors: number;
}

/**
 * Recompute every formula cell across all grid sheets. Returns the resolved values per sheet plus
 * totals. Deterministic when `opts.now` is supplied (TODAY/NOW). Data-source sheets are skipped (their
 * values come from the query engine, not the formula graph).
 */
export function recalcWorkbook(wb: Workbook, opts: ComputeOptions = {}): WorkbookRecalc {
  const computedMap = computeWorkbook(wb, opts);
  const sheets: SheetRecalc[] = [];
  let computed = 0;
  let errors = 0;
  for (const sheet of wb.sheets) {
    if (!isGrid(sheet)) continue;
    const values: Record<string, CellComputation> = {};
    for (const ref of Object.keys(sheet.cells)) {
      const cell = sheet.cells[ref]!;
      if (!(cell.f && cell.f.startsWith("="))) continue;
      const c = computedMap.get(cellKey(sheet.name, ref));
      const out: CellComputation = { value: c ? c.value : null };
      if (c?.error) {
        out.error = c.error;
        errors++;
      }
      values[ref] = out;
      computed++;
    }
    sheets.push({ id: sheet.id, name: sheet.name, values });
  }
  return { sheets, computed, errors };
}

/**
 * A resolved-value lookup `(sheetName, ref) → value` over a precomputed recalc — the shape the XLSX
 * exporter needs so it can write a formula cell's cached value alongside its `f`. Falls back to the
 * cell's literal `v` for non-formula cells.
 */
export function resolvedLookup(
  wb: Workbook,
  opts: ComputeOptions = {},
): (sheetName: string, ref: string) => CellValue {
  const computedMap = computeWorkbook(wb, opts);
  const grids = new Map<string, Workbook["sheets"][number]>();
  for (const s of wb.sheets) grids.set(s.name.toLowerCase(), s);
  return (sheetName, ref) => {
    const c = computedMap.get(cellKey(sheetName, ref));
    if (c) return c.value;
    const sheet = grids.get(sheetName.toLowerCase());
    if (sheet && isGrid(sheet)) {
      const cell = sheet.cells[ref.replace(/\$/g, "")];
      if (cell && cell.v !== undefined) return cell.v;
    }
    return null;
  };
}
