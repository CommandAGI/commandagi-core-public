// Neutral grid mapping — the isomorphic bridge between a Workbook and a runtime XLSX library
// (the sheets-eval service drives `exceljs` over this; the browser could drive `xlsx`/SheetJS over the
// same shape). This module is PURE (no exceljs, no fs): it only translates the Workbook cell model to
// and from a flat, library-agnostic `NeutralBook` (rows/cols + typed cells) that an adapter reads and
// writes. Keeping the mapping here means both runtimes agree on how a formula/value/format maps to a
// worksheet cell — the XLSX round-trip stays lossless in one place.

import type { Cell, CellValue, GridSheet, Workbook } from "./types";
import { cellRef, colIndex, isGrid, blankGrid } from "./document";
import { hiddenRows, pivotCells, pivotResult } from "./elements";

/** A single worksheet cell, coordinates 0-based. `formula` is the source WITHOUT the leading "=". */
export interface NeutralCell {
  row: number;
  col: number;
  /** Literal value (for non-formula cells) or a formula's cached/resolved value (for display). */
  value?: CellValue;
  /** Formula source without the leading "=" (e.g. "SUM(A1:A3)"). */
  formula?: string;
  numFmt?: string;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
}

export interface NeutralSheet {
  name: string;
  /** 1-based extents (max used row/col), for sizing the worksheet. */
  rows: number;
  cols: number;
  cells: NeutralCell[];
  /** The sheet's filter as XLSX holds it here: its range (an autoFilter) and the rows it hides now (0-based). */
  autoFilter?: string;
  hiddenRows?: number[];
}

export interface NeutralBook {
  sheets: NeutralSheet[];
  title?: string;
}

/** Resolved-value lookup for formula cells (see recalc.resolvedLookup). Optional — without it, formula
 *  cells are written with their last literal `v` (or 0) as the cached value. */
export type ResolvedLookup = (sheetName: string, ref: string) => CellValue;

/** Map a Workbook → the neutral book an XLSX writer consumes. Only GRID sheets export (data
 *  sheets are query views, not a materialized grid). Formula cells carry both `formula` and a cached
 *  `value` (from `resolved`, else the stored literal) so the XLSX has a value even before recalc.
 *  A sheet's filter is its range and its hidden rows; each pivot table is a sheet of its values, after the
 *  grid sheets; charts are left out (`exportLosses`, elements.ts, says all three before an export). */
export function workbookToNeutral(wb: Workbook, resolved?: ResolvedLookup): NeutralBook {
  const sheets: NeutralSheet[] = [];
  for (const sheet of wb.sheets) {
    if (!isGrid(sheet)) continue;
    const cells: NeutralCell[] = [];
    let maxR = 0;
    let maxC = 0;
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      const m = /^([A-Za-z]+)(\d+)$/.exec(ref);
      if (!m) continue;
      const col = colIndex(m[1]!);
      const row = parseInt(m[2]!, 10) - 1;
      if (row < 0 || col < 0) continue;
      maxR = Math.max(maxR, row);
      maxC = Math.max(maxC, col);
      const nc: NeutralCell = { row, col };
      if (cell.f && cell.f.startsWith("=")) {
        nc.formula = cell.f.slice(1);
        const cached = resolved ? resolved(sheet.name, ref) : (cell.v ?? null);
        nc.value = cached ?? null;
      } else if (cell.v !== undefined) {
        nc.value = cell.v;
      }
      if (cell.fmt?.numFmt) nc.numFmt = cell.fmt.numFmt;
      if (cell.fmt?.bold) nc.bold = true;
      if (cell.fmt?.italic) nc.italic = true;
      if (cell.fmt?.align) nc.align = cell.fmt.align;
      cells.push(nc);
    }
    const hidden = sheet.filter ? [...hiddenRows(wb, sheet)].sort((a, b) => a - b) : [];
    sheets.push({
      name: sheet.name,
      rows: Math.max(sheet.rows, maxR + 1),
      cols: Math.max(sheet.cols, maxC + 1),
      cells,
      ...(sheet.filter ? { autoFilter: sheet.filter.range } : {}),
      ...(hidden.length ? { hiddenRows: hidden } : {}),
    });
  }
  const taken = new Set(sheets.map((s) => s.name.toLowerCase()));
  for (const sheet of wb.sheets) {
    if (!isGrid(sheet)) continue;
    for (const pivot of sheet.pivots ?? []) {
      let lines: CellValue[][];
      try {
        lines = pivotCells(pivotResult(wb, sheet, pivot));
      } catch {
        // A pivot table that cannot be computed (its range lost a field) has no values to write.
        continue;
      }
      let name = pivot.name;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${pivot.name} ${n}`;
      taken.add(name.toLowerCase());
      const cells: NeutralCell[] = lines.flatMap((line, row) => line.map((value, col): NeutralCell => ({ row, col, value, ...(row === 0 ? { bold: true } : {}) })));
      sheets.push({ name, rows: lines.length, cols: lines[0]?.length ?? 1, cells });
    }
  }
  return { sheets, title: wb.meta?.title };
}

/** Map a neutral book (produced by an XLSX reader) → a Workbook of grid sheets. Formula cells
 *  keep their formula (prefixed with "="); everything else lands as a literal value. */
export function neutralToWorkbook(book: NeutralBook): Workbook {
  const sheets: GridSheet[] = [];
  for (const ns of book.sheets) {
    const grid = blankGrid(ns.name || "Sheet 1", Math.max(ns.rows, 1), Math.max(ns.cols, 1));
    let maxR = 0;
    let maxC = 0;
    for (const nc of ns.cells) {
      if (nc.row < 0 || nc.col < 0) continue;
      const cell: Cell = {};
      if (nc.formula) {
        cell.f = nc.formula.startsWith("=") ? nc.formula : "=" + nc.formula;
        if (nc.value !== undefined && nc.value !== null) cell.v = nc.value;
      } else if (nc.value !== undefined && nc.value !== null) {
        cell.v = nc.value;
      } else {
        continue; // truly empty cell — skip (keep the map sparse)
      }
      const fmt: NonNullable<Cell["fmt"]> = {};
      if (nc.numFmt) fmt.numFmt = nc.numFmt;
      if (nc.bold) fmt.bold = true;
      if (nc.italic) fmt.italic = true;
      if (nc.align) fmt.align = nc.align;
      if (Object.keys(fmt).length) cell.fmt = fmt;
      grid.cells[cellRef(nc.row, nc.col)] = cell;
      maxR = Math.max(maxR, nc.row);
      maxC = Math.max(maxC, nc.col);
    }
    grid.rows = Math.max(grid.rows, maxR + 5);
    grid.cols = Math.max(grid.cols, maxC + 2);
    sheets.push(grid);
  }
  if (!sheets.length) sheets.push(blankGrid());
  return {
    format: "workbook",
    version: 1,
    sheets,
    meta: { title: book.title, updatedAt: Date.now() },
  };
}
