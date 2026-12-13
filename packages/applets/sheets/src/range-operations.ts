// The workbook's one-shot operations (docs/operations-and-tools.md): sort a range, insert a chart, filter, make a
// pivot table, export. Each options type below is the one declaration of what the operation takes (an operation that
// writes an element takes that element's fields, types.ts): scripts/workbench/schemas.mjs generates
// `range-operations.schemas.json` from it, and the op panel, the agent tool (`sheet_<id>`) and the Worker's handler
// read that schema. Pure: no React, no DOM; the editor and the api Worker run the same functions.

import { cellRef, colIndex, colName, isGrid, parseRef } from "./document";
import { cellKey, computeWorkbook, type ComputedMap, type ComputeOptions } from "./formula/engine";
import type { AggFn, Cell, CellValue, ChartElement, FilterTest, GridSheet, PivotElement, Workbook } from "./types";

export type { AggFn };

/** Sort the rows of a range by one of its columns. */
export interface SortRangeOptions {
  /**
   * The sheet whose cells are sorted, by its name.
   * @pick sheet
   */
  sheet: string;
  /**
   * The cells to sort, as an A1 range (`A1:C20`). The rows of the range move together.
   * @pick range
   */
  range: string;
  /**
   * The column whose values set the order, by its letter (`B`). It is a column of the range.
   * @pick column
   */
  by: string;
  /**
   * Largest first (Z to A).
   * @default false
   */
  descending: boolean;
  /**
   * The first row of the range is a header and stays in place.
   * @default true
   */
  header: boolean;
}

/** Insert a chart of a range: a `<chart>` in the sheet's code, shown by the Chart view. */
export type InsertChartOptions = {
  /**
   * The sheet whose cells the chart reads, by its name.
   * @pick sheet
   */
  sheet: string;
} & Omit<ChartElement, "name" | "width" | "height"> & {
    /** The chart's name; no other chart of the workbook has it. Absent: "Chart 1", or the next number that is free. */
    name?: string;
  };

/** Filter a sheet by one column: a `<filter>` in the sheet's code; the rows that fail are hidden. */
export interface FilterOptions {
  /**
   * The sheet that is filtered, by its name.
   * @pick sheet
   */
  sheet: string;
  /**
   * The filtered cells, as an A1 range whose first row is the header. The header row is never hidden.
   * @pick range
   */
  range: string;
  /**
   * The column the test reads, by its letter (`B`). Its earlier test, if it has one, is replaced.
   * @pick column
   */
  column: string;
  /**
   * What a row's cell must do to stay shown. Text compares without case; greater and less compare numbers.
   * @default "equals"
   */
  test: FilterTest;
  /**
   * What the cell is compared with.
   * @default ""
   * @showIf {"test": ["equals", "notEquals", "contains", "greater", "less"]}
   */
  value: string;
}

/** A pivot table of a range: a `<pivot>` in the sheet's code, computed by the Pivot view. */
export type PivotTableOptions = {
  /**
   * The sheet of the source cells, by its name.
   * @pick sheet
   */
  sheet: string;
} & Omit<PivotElement, "name"> & {
    /** The pivot table's name; no other one of the workbook has it. Absent: "Pivot 1", or the next number that is free. */
    name?: string;
  };

/** Export the workbook to a file. */
export interface ExportOptions {
  /**
   * The file format: an Excel workbook (every grid sheet, formulas kept) or CSV (the values of one sheet).
   * @default "xlsx"
   */
  format: "xlsx" | "csv";
  /**
   * The sheet a CSV holds, by its name.
   * @pick sheet
   * @showIf {"format": "csv"}
   */
  sheet?: string;
}

/** A range, read: its corners (0-based, inclusive). */
export interface Rect {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export function parseRange(range: string): Rect {
  const [a, b = a] = range.trim().split(":");
  const pa = a ? parseRef(a) : null;
  const pb = b ? parseRef(b) : null;
  if (!pa || !pb) throw new Error(`"${range}" is not an A1 range (A1:C20)`);
  return { r0: Math.min(pa.row, pb.row), c0: Math.min(pa.col, pb.col), r1: Math.max(pa.row, pb.row), c1: Math.max(pa.col, pb.col) };
}

export const rangeText = (r: Rect): string => (r.r0 === r.r1 && r.c0 === r.c1 ? cellRef(r.r0, r.c0) : `${cellRef(r.r0, r.c0)}:${cellRef(r.r1, r.c1)}`);

export function gridNamed(wb: Workbook, name: string): GridSheet {
  const s = wb.sheets.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  if (!s) throw new Error(`no sheet is named "${name}" (${wb.sheets.map((x) => x.name).join(", ")})`);
  if (!isGrid(s)) throw new Error(`"${name}" is a data sheet; this operation works on a grid sheet`);
  return s;
}

/** The used area of a grid: from A1 to the last cell with content; null when it is empty. */
export function usedRange(sheet: GridSheet): Rect | null {
  let r1 = -1;
  let c1 = -1;
  for (const ref of Object.keys(sheet.cells)) {
    const p = parseRef(ref);
    const c = sheet.cells[ref]!;
    if (!p || (c.v === undefined && c.f === undefined)) continue;
    r1 = Math.max(r1, p.row);
    c1 = Math.max(c1, p.col);
  }
  return r1 < 0 ? null : { r0: 0, c0: 0, r1, c1 };
}

/** How cells are read: the engine's options, or the results already computed for this workbook (the editor has them). */
export type ReadOptions = ComputeOptions & { computed?: ComputedMap };

/** The shown value of every cell of a rectangle: a formula's result, else its literal. */
export function rangeValues(wb: Workbook, sheet: GridSheet, rect: Rect, opts: ReadOptions = {}): CellValue[][] {
  const computed = opts.computed ?? computeWorkbook(wb, opts);
  const out: CellValue[][] = [];
  for (let r = rect.r0; r <= rect.r1; r++) {
    const row: CellValue[] = [];
    for (let c = rect.c0; c <= rect.c1; c++) {
      const ref = cellRef(r, c);
      const cell = sheet.cells[ref];
      row.push(cell?.f ? (computed.get(cellKey(sheet.name, ref))?.value ?? null) : (cell?.v ?? null));
    }
    out.push(row);
  }
  return out;
}

/**
 * A field of a range: the name the document holds, and whether a header cell named it.
 *
 * The name is what a document stores (a chart's `category`, a pivot's `rows`), so it is the header's own text or,
 * for a blank header, the column's letter: a document says the same thing in every interface language. How a person
 * reads that name is `fieldLabel` in `ui/field-labels.ts`, which turns a placed column's letter into words.
 */
export interface RangeField {
  name: string;
  /** The first row of the column holds text, which is the field's name (else the name is its column's letter). */
  headed: boolean;
}

/** The fields of a range: its first row, a blank header named by its column's letter. */
export function rangeFieldList(values: CellValue[][], c0: number): RangeField[] {
  return (values[0] ?? []).map((h, i) => {
    const blank = h === null || h === "";
    return { name: blank ? colName(c0 + i) : String(h), headed: !blank };
  });
}

/** The field names of a range, what an element's code holds. */
export function rangeFields(values: CellValue[][], c0: number): string[] {
  return rangeFieldList(values, c0).map((f) => f.name);
}

// A relative row reference in a formula, outside string literals: moved with its row, as a sort moves it.
const REF_IN_FORMULA = /("(?:[^"]|"")*")|((?:'[^']+'|[A-Za-z_][A-Za-z0-9_]*)!)?(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/g;

/** A formula as it reads after its cell moved `delta` rows: relative rows shift, `$` rows and strings stay. */
export function shiftFormulaRows(formula: string, delta: number): string {
  if (!delta) return formula;
  return formula.replace(REF_IN_FORMULA, (all, str: string | undefined, sheet = "", colAbs: string, col: string, rowAbs: string, row: string) => {
    if (str) return str;
    const n = rowAbs ? Number(row) : Math.max(1, Number(row) + delta);
    return `${sheet}${colAbs}${col}${rowAbs}${n}`;
  });
}

function compare(a: CellValue, b: CellValue): number {
  const blank = (v: CellValue) => v === null || v === "";
  if (blank(a) || blank(b)) return blank(a) ? (blank(b) ? 0 : 1) : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** The workbook with the range's rows in order. Blanks go last either way; equal rows keep their order. */
export function sortRange(wb: Workbook, o: SortRangeOptions, opts: ComputeOptions = {}): Workbook {
  const sheet = gridNamed(wb, o.sheet);
  const rect = parseRange(o.range);
  if (!/^[A-Za-z]{1,3}$/.test(o.by.trim())) throw new Error(`"${o.by}" is not a column letter`);
  const by = colIndex(o.by.trim());
  if (by < rect.c0 || by > rect.c1) throw new Error(`column ${o.by.toUpperCase()} is not in ${rangeText(rect)}`);
  const first = o.header ? rect.r0 + 1 : rect.r0;
  if (first >= rect.r1) return wb;
  const values = rangeValues(wb, sheet, { ...rect, r0: first });
  const order = values.map((row, i) => ({ i, key: row[by - rect.c0] ?? null }));
  order.sort((x, y) => (o.descending ? -1 : 1) * compare(x.key, y.key) || x.i - y.i);
  const cells: Record<string, Cell> = { ...sheet.cells };
  order.forEach(({ i }, to) => {
    for (let c = rect.c0; c <= rect.c1; c++) {
      const fromRef = cellRef(first + i, c);
      const toRef = cellRef(first + to, c);
      const cell = sheet.cells[fromRef];
      if (!cell) delete cells[toRef];
      else cells[toRef] = cell.f ? { ...cell, f: shiftFormulaRows(cell.f, to - i) } : cell;
    }
  });
  return { ...wb, sheets: wb.sheets.map((s) => (s === sheet ? { ...sheet, cells } : s)) };
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A grid sheet's used area as CSV (formula cells as their results). */
export function gridCsv(wb: Workbook, name: string, opts: ComputeOptions = {}): string {
  const sheet = gridNamed(wb, name);
  const used = usedRange(sheet);
  if (!used) return "";
  return rangeValues(wb, sheet, used, opts)
    .map((row) => row.map(csvCell).join(","))
    .join("\n");
}

export { csvCell };
