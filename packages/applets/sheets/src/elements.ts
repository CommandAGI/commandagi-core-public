// A grid sheet's elements besides its cells: its charts, its pivot tables and its filter (types.ts). Each is declared
// in the workbook's code (`<chart>`, `<pivot>`, `<filter>`) and holds no result: what a chart draws, what a pivot table
// shows and which rows a filter hides are computed here from the cells, the same in the editor, the api Worker and the
// exports. An operation makes an element (`insertChart`, `setFilter`, `insertPivot`); a view inspects it.
// Pure: no React, no DOM.

import { colIndex, colName, isGrid, parseRef } from "./document";
import { computePivot, type PivotResult } from "./pivot";
import { gridNamed, parseRange, rangeFields, rangeText, rangeValues, type FilterOptions, type InsertChartOptions, type PivotTableOptions, type ReadOptions, type Rect } from "./range-operations";
import type { CellValue, FilterCriterion, FilterTest, GridSheet, SheetChart, SheetPivot, Workbook } from "./types";

/** What a chart draws: a label per point, and each series' value at that point. */
export interface ChartData {
  labels: string[];
  series: { name: string; values: number[] }[];
}

export const CHART_SIZE = { width: 480, height: 300 } as const;

/** The tests that compare a cell with the criterion's value. */
export const VALUE_TESTS: readonly FilterTest[] = ["equals", "notEquals", "contains", "greater", "less"];

const replaceSheet = (wb: Workbook, was: GridSheet, now: GridSheet): Workbook => ({ ...wb, sheets: wb.sheets.map((s) => (s === was ? now : s)) });

/** A range's rows under its header, by field name. */
function table(wb: Workbook, sheet: GridSheet, range: string, opts: ReadOptions): { rect: Rect; fields: string[]; rows: Record<string, CellValue>[] } {
  const rect = parseRange(range);
  const values = rangeValues(wb, sheet, rect, opts);
  const fields = rangeFields(values, rect.c0);
  // Blank rows under a table (a range picked larger than its data) are not points or groups.
  const rows = values
    .slice(1)
    .filter((r) => r.some((v) => v !== null && v !== ""))
    .map((r) => Object.fromEntries(fields.map((f, i) => [f, r[i] ?? null])));
  return { rect, fields, rows };
}

function needFields(fields: string[], wanted: (string | undefined)[], range: string): void {
  for (const f of wanted) if (f !== undefined && !fields.includes(f)) throw new Error(`"${f}" is not a field of ${range} (${fields.join(", ")})`);
}

/**
 * The name of a new chart or pivot table: the one asked for, refused when another has it; else the first of
 * `<what> 1`, `<what> 2` … that is free.
 */
function newName(taken: string[], asked: string | undefined, what: string): string {
  const has = new Set(taken.map((n) => n.toLowerCase()));
  const name = asked?.trim();
  if (name) {
    if (has.has(name.toLowerCase())) throw new Error(`another ${what.toLowerCase()} is called ${name}`);
    return name;
  }
  for (let n = 1; ; n++) if (!has.has(`${what} ${n}`.toLowerCase())) return `${what} ${n}`;
}

/** An id no element of the list has. It lasts while the workbook is open; the code holds none. */
const freshId = (prefix: string, list: readonly { id: string }[]): string => {
  for (let n = list.length + 1; ; n++) if (!list.some((x) => x.id === `${prefix}-${n}`)) return `${prefix}-${n}`;
};

export const chartsOf = (wb: Workbook): { sheet: GridSheet; chart: SheetChart }[] => wb.sheets.filter(isGrid).flatMap((sheet) => (sheet.charts ?? []).map((chart) => ({ sheet, chart })));
export const pivotsOf = (wb: Workbook): { sheet: GridSheet; pivot: SheetPivot }[] => wb.sheets.filter(isGrid).flatMap((sheet) => (sheet.pivots ?? []).map((pivot) => ({ sheet, pivot })));

// ── Charts ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** What `chart` draws now. A range or a field the sheet does not have is an error that says which. */
export function chartData(wb: Workbook, sheet: GridSheet, chart: Pick<SheetChart, "range" | "category" | "series">, opts: ReadOptions = {}): ChartData {
  const { fields, rows } = table(wb, sheet, chart.range, opts);
  needFields(fields, [chart.category, ...chart.series], chart.range);
  return {
    labels: rows.map((r, i) => (chart.category ? String(r[chart.category] ?? "") : String(i + 1))),
    series: chart.series.map((name) => ({ name, values: rows.map((r) => Number(r[name]) || 0) })),
  };
}

/** The cell a chart's top left corner is at: its `at`, else the cell right of its range, one column clear. */
export function chartAnchor(chart: Pick<SheetChart, "range" | "at">): { row: number; col: number } {
  const at = chart.at ? parseRef(chart.at) : null;
  if (at) return at;
  try {
    const r = parseRange(chart.range);
    return { row: r.r0, col: r.c1 + 2 };
  } catch {
    return { row: 0, col: 0 };
  }
}

/** A chart's fields from a selection: the first text field labels the points, the numeric fields are the series. */
export function chartDefaults(wb: Workbook, sheet: string, range: string): Partial<InsertChartOptions> {
  try {
    const t = table(wb, gridNamed(wb, sheet), range, {});
    const numeric = t.fields.filter((f) => t.rows.some((r) => typeof r[f] === "number"));
    const category = t.fields.find((f) => !numeric.includes(f));
    return { ...(category ? { category } : {}), ...(numeric.length ? { series: numeric } : {}) };
  } catch {
    return {};
  }
}

/** The workbook with a new chart on the sheet its range is in, and that chart. */
export function insertChart(wb: Workbook, o: InsertChartOptions, opts: ReadOptions = {}): { workbook: Workbook; sheet: GridSheet; chart: SheetChart } {
  const sheet = gridNamed(wb, o.sheet);
  const rect = parseRange(o.range);
  if (o.at !== undefined && !parseRef(o.at)) throw new Error(`"${o.at}" is not a cell (E2)`);
  chartData(wb, sheet, o, opts);
  const chart: SheetChart = {
    id: freshId("chart", sheet.charts ?? []),
    name: newName(chartsOf(wb).map((c) => c.chart.name), o.name, "Chart"),
    range: rangeText(rect),
    kind: o.kind,
    ...(o.category ? { category: o.category } : {}),
    series: o.series,
    ...(o.title?.trim() ? { title: o.title.trim() } : {}),
    ...(o.at ? { at: o.at.toUpperCase() } : {}),
  };
  const next = { ...sheet, charts: [...(sheet.charts ?? []), chart] };
  return { workbook: replaceSheet(wb, sheet, next), sheet: next, chart };
}

/** The workbook with one chart changed (`patch`), or removed (`null`). A name another chart has is refused. */
export function editChart(wb: Workbook, id: string, patch: Partial<Omit<SheetChart, "id">> | null): Workbook {
  const found = chartsOf(wb).find((c) => c.chart.id === id);
  if (!found) return wb;
  const { sheet, chart } = found;
  if (patch?.name !== undefined && chartsOf(wb).some((c) => c.chart !== chart && c.chart.name.toLowerCase() === patch.name!.trim().toLowerCase())) throw new Error(`another chart is called ${patch.name.trim()}`);
  const charts = (sheet.charts ?? []).flatMap((c) => (c !== chart ? [c] : patch ? [dropAbsent({ ...c, ...patch })] : []));
  return replaceSheet(wb, sheet, withList(sheet, "charts", charts));
}

// ── Pivot tables ───────────────────────────────────────────────────────────────────────────────────────────────

/** What `pivot` shows now: a header row and one row per group. */
export function pivotResult(wb: Workbook, sheet: GridSheet, pivot: Pick<SheetPivot, "range" | "rows" | "columns" | "value" | "aggregate">, opts: ReadOptions = {}): PivotResult {
  const { fields, rows } = table(wb, sheet, pivot.range, opts);
  if (!rows.length) throw new Error(`${pivot.range} has no rows under its header`);
  needFields(fields, [pivot.rows, pivot.value, pivot.columns], pivot.range);
  return computePivot(rows, { rows: [pivot.rows], cols: pivot.columns ? [pivot.columns] : [], values: [{ field: pivot.value, agg: pivot.aggregate }] });
}

/** Defaults that follow the selection: the first field as rows, the last numeric field as the value. */
export function pivotDefaults(wb: Workbook, sheet: string, range: string): Partial<PivotTableOptions> {
  try {
    const t = table(wb, gridNamed(wb, sheet), range, {});
    const numeric = t.fields.filter((f) => t.rows.some((r) => typeof r[f] === "number"));
    return { ...(t.fields[0] ? { rows: t.fields[0] } : {}), ...(numeric.length ? { value: numeric[numeric.length - 1]! } : {}) };
  } catch {
    return {};
  }
}

/** The workbook with a new pivot table on the sheet its range is in, and that pivot table. */
export function insertPivot(wb: Workbook, o: PivotTableOptions, opts: ReadOptions = {}): { workbook: Workbook; sheet: GridSheet; pivot: SheetPivot; result: PivotResult } {
  const sheet = gridNamed(wb, o.sheet);
  const rect = parseRange(o.range);
  const result = pivotResult(wb, sheet, o, opts);
  const pivot: SheetPivot = {
    id: freshId("pivot", sheet.pivots ?? []),
    name: newName(pivotsOf(wb).map((p) => p.pivot.name), o.name, "Pivot"),
    range: rangeText(rect),
    rows: o.rows,
    ...(o.columns ? { columns: o.columns } : {}),
    value: o.value,
    aggregate: o.aggregate,
  };
  const next = { ...sheet, pivots: [...(sheet.pivots ?? []), pivot] };
  return { workbook: replaceSheet(wb, sheet, next), sheet: next, pivot, result };
}

/** The workbook with one pivot table changed (`patch`), or removed (`null`). A name another one has is refused. */
export function editPivot(wb: Workbook, id: string, patch: Partial<Omit<SheetPivot, "id">> | null): Workbook {
  const found = pivotsOf(wb).find((p) => p.pivot.id === id);
  if (!found) return wb;
  const { sheet, pivot } = found;
  if (patch?.name !== undefined && pivotsOf(wb).some((p) => p.pivot !== pivot && p.pivot.name.toLowerCase() === patch.name!.trim().toLowerCase())) throw new Error(`another pivot table is called ${patch.name.trim()}`);
  const pivots = (sheet.pivots ?? []).flatMap((p) => (p !== pivot ? [p] : patch ? [dropAbsent({ ...p, ...patch })] : []));
  return replaceSheet(wb, sheet, withList(sheet, "pivots", pivots));
}

const dropAbsent = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as T;

/** The sheet with its list of charts or pivot tables; an empty list is left out, as a sheet that never had one. */
function withList<K extends "charts" | "pivots">(sheet: GridSheet, key: K, list: NonNullable<GridSheet[K]>): GridSheet {
  const { [key]: _was, ...rest } = sheet;
  return (list.length ? { ...rest, [key]: list } : rest) as GridSheet;
}

// ── The filter ─────────────────────────────────────────────────────────────────────────────────────────────────

const blank = (v: CellValue) => v === null || v === "";

/** Whether a cell's shown value passes a criterion. */
export function passes(v: CellValue, c: Pick<FilterCriterion, "test" | "value">): boolean {
  const text = (x: unknown) => String(x ?? "").trim().toLowerCase();
  switch (c.test) {
    case "blank":
      return blank(v);
    case "notBlank":
      return !blank(v);
    case "contains":
      return text(v).includes(text(c.value));
    case "greater":
    case "less": {
      const want = typeof c.value === "number" ? c.value : c.value === undefined || String(c.value).trim() === "" ? NaN : Number(c.value);
      if (typeof v !== "number" || Number.isNaN(want)) return false;
      return c.test === "greater" ? v > want : v < want;
    }
    case "equals":
    case "notEquals": {
      const numeric = typeof v === "number" && c.value !== undefined && String(c.value).trim() !== "" && !Number.isNaN(Number(c.value));
      const same = numeric ? v === Number(c.value) : text(v) === text(c.value);
      return c.test === "equals" ? same : !same;
    }
  }
}

/**
 * The rows (0-based) a sheet's filter hides now. A filter whose range is not an A1 range hides nothing; a criterion on
 * a column outside the range tests nothing.
 */
export function hiddenRows(wb: Workbook, sheet: GridSheet, opts: ReadOptions = {}): Set<number> {
  const hidden = new Set<number>();
  const f = sheet.filter;
  if (!f?.criteria.length) return hidden;
  let rect: Rect;
  try {
    rect = parseRange(f.range);
  } catch {
    return hidden;
  }
  const tests = f.criteria.map((c) => ({ c, col: colIndex(c.column) })).filter(({ col }) => col >= rect.c0 && col <= rect.c1);
  if (!tests.length || rect.r1 <= rect.r0) return hidden;
  const values = rangeValues(wb, sheet, { ...rect, r0: rect.r0 + 1 }, opts);
  values.forEach((row, i) => {
    if (tests.some(({ c, col }) => !passes(row[col - rect.c0] ?? null, c))) hidden.add(rect.r0 + 1 + i);
  });
  return hidden;
}

/** A criterion's value as the code holds it: a number for a number test or numeric text, else the text. */
function criterionValue(test: FilterTest, value: string): string | number | undefined {
  if (!VALUE_TESTS.includes(test)) return undefined;
  const t = value.trim();
  const n = t === "" ? NaN : Number(t);
  if (test === "greater" || test === "less") {
    if (Number.isNaN(n)) throw new Error(`"${value}" is not a number: ${test} compares numbers`);
    return n;
  }
  if (test === "contains" && t === "") throw new Error("contains needs a text to look for");
  return test !== "contains" && !Number.isNaN(n) ? n : value;
}

/** The workbook with the sheet filtered by one column's test: it replaces that column's earlier test. */
export function setFilter(wb: Workbook, o: FilterOptions): Workbook {
  const sheet = gridNamed(wb, o.sheet);
  const rect = parseRange(o.range);
  if (rect.r1 <= rect.r0) throw new Error(`${rangeText(rect)} has no rows under its header`);
  if (!/^[A-Za-z]{1,3}$/.test(o.column.trim())) throw new Error(`"${o.column}" is not a column letter`);
  const col = colIndex(o.column.trim());
  if (col < rect.c0 || col > rect.c1) throw new Error(`column ${o.column.toUpperCase()} is not in ${rangeText(rect)}`);
  const value = criterionValue(o.test, o.value ?? "");
  const criterion: FilterCriterion = { column: colName(col), test: o.test, ...(value !== undefined ? { value } : {}) };
  // The criteria of the columns still in the range stay where they are; this column's is replaced in place, else last.
  const kept = (sheet.filter?.criteria ?? []).filter((c) => colIndex(c.column) >= rect.c0 && colIndex(c.column) <= rect.c1);
  const criteria = kept.some((c) => c.column === criterion.column) ? kept.map((c) => (c.column === criterion.column ? criterion : c)) : [...kept, criterion];
  return replaceSheet(wb, sheet, { ...sheet, filter: { range: rangeText(rect), criteria } });
}

/** The workbook with the sheet's filter removed (every row shown), or with one column's test removed. */
export function clearFilter(wb: Workbook, sheetName: string, column?: string): Workbook {
  const sheet = gridNamed(wb, sheetName);
  if (!sheet.filter) return wb;
  const criteria = column === undefined ? [] : sheet.filter.criteria.filter((c) => c.column !== column.toUpperCase());
  const { filter: _was, ...rest } = sheet;
  return replaceSheet(wb, sheet, criteria.length ? { ...rest, filter: { ...sheet.filter, criteria } } : rest);
}

// ── What an export keeps ───────────────────────────────────────────────────────────────────────────────────────

/** What a file format cannot hold of this workbook, so an export says it before it is made. */
export type ExportLoss =
  | { code: "charts"; count: number }
  | { code: "pivots"; count: number }
  | { code: "filterCriteria"; count: number }
  | { code: "dataSheets"; count: number }
  | { code: "csvOneSheet"; count: number }
  | { code: "csvValues"; count: number }
  | { code: "csvFilter"; count: number };

/** The losses of an export of `wb` as `format` (`sheet`: the one a CSV holds), most important first. */
export function exportLosses(wb: Workbook, format: "xlsx" | "csv", sheet?: string): ExportLoss[] {
  const grids = wb.sheets.filter(isGrid);
  const out: ExportLoss[] = [];
  const add = (code: ExportLoss["code"], count: number) => count > 0 && out.push({ code, count });
  if (format === "xlsx") {
    add("charts", chartsOf(wb).length);
    add("pivots", pivotsOf(wb).length);
    add("filterCriteria", grids.filter((g) => g.filter?.criteria.length).length);
    add("dataSheets", wb.sheets.length - grids.length);
    return out;
  }
  const one = grids.find((g) => g.name === sheet) ?? grids[0];
  add("csvOneSheet", wb.sheets.length - 1);
  if (one) {
    add("csvValues", Object.values(one.cells).filter((c) => c.f || c.fmt).length);
    add("csvFilter", one.filter?.criteria.length ? 1 : 0);
    add("charts", (one.charts ?? []).length);
    add("pivots", (one.pivots ?? []).length);
  }
  return out;
}

const LOSS_TEXT: Record<ExportLoss["code"], (n: number) => string> = {
  charts: (n) => `${n} chart${n === 1 ? " is" : "s are"} not in the file`,
  pivots: (n) => `${n} pivot table${n === 1 ? " is" : "s are"} written as a sheet of values`,
  filterCriteria: (n) => `the filter of ${n} sheet${n === 1 ? "" : "s"} keeps its range and its hidden rows, not its tests`,
  dataSheets: (n) => `${n} data sheet${n === 1 ? " is" : "s are"} not in the file`,
  csvOneSheet: (n) => `${n} other sheet${n === 1 ? " is" : "s are"} not in the file`,
  csvValues: (n) => `${n} cell${n === 1 ? "" : "s"} lose a formula or a format: the file holds values`,
  csvFilter: () => "the file holds every row: the filter is not applied",
};

/** A loss as an English sentence, for an agent's tool result (the editor says it in the viewer's language). */
export const describeLoss = (l: ExportLoss): string => LOSS_TEXT[l.code](l.count);

/** A pivot table as the cells of a sheet of values (an Excel export holds it so). */
export function pivotCells(result: PivotResult): CellValue[][] {
  return [result.header, ...result.body];
}
