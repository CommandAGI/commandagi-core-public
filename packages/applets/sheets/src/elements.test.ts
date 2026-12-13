// A SHEET'S CHART, PIVOT TABLE AND FILTER, FROM THE OPERATION THAT MAKES EACH TO THE EXCEL FILE — one workbook goes
// through Insert chart, Filter and Pivot table as their op panels run them, then: what the views compute follows a cell
// edit (the elements hold no result), the filter hides exactly the rows that fail it, and the real XLSX writer's file
// (read back with the same library) holds what `exportLosses` says it holds.
//
// Run:  cd packages/applets/sheets && node --import tsx --test src/elements.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import * as XLSX from "xlsx";
import { blankGrid } from "./document";
import { chartAnchor, chartData, clearFilter, describeLoss, editChart, exportLosses, hiddenRows, insertChart, insertPivot, passes, pivotResult, setFilter } from "./elements";
import { workbookFile } from "./code-source";
import { resolvedLookup } from "./recalc";
import { toXlsx } from "./ui/io";
import type { GridSheet, Workbook } from "./types";

function sales(): Workbook {
  const sheet = blankGrid("Sales");
  const rows: [string, string, number | null][] = [
    ["North", "Apples", 30],
    ["South", "Pears", 10],
    ["North", "Pears", 20],
    ["South", "Apples", 40],
    ["West", "", null],
  ];
  sheet.cells = { A1: { v: "Region" }, B1: { v: "Fruit" }, C1: { v: "Amount" }, D1: { v: "Double" } };
  rows.forEach(([region, fruit, amount], i) => {
    const r = i + 2;
    sheet.cells[`A${r}`] = { v: region };
    if (fruit) sheet.cells[`B${r}`] = { v: fruit };
    if (amount !== null) sheet.cells[`C${r}`] = { v: amount };
    sheet.cells[`D${r}`] = { f: `=C${r}*2` };
  });
  return { format: "workbook", version: 1, sheets: [sheet] };
}
const grid = (wb: Workbook) => wb.sheets[0] as GridSheet;
const setCell = (wb: Workbook, ref: string, v: number): Workbook => ({ ...wb, sheets: [{ ...grid(wb), cells: { ...grid(wb).cells, [ref]: { v } } }] });

test("a chart and a pivot table are computed from the cells each time: an edited cell changes both, and the elements stay as written", () => {
  const charted = insertChart(sales(), { sheet: "sales", range: "a1:d5", kind: "bar", category: "Region", series: ["Amount", "Double"] });
  assert.deepEqual(charted.chart, { id: "chart-1", name: "Chart 1", range: "A1:D5", kind: "bar", category: "Region", series: ["Amount", "Double"] });
  const { workbook, pivot } = insertPivot(charted.workbook, { sheet: "Sales", range: "A1:D5", rows: "Region", columns: "Fruit", value: "Amount", aggregate: "sum" });
  assert.deepEqual(chartData(workbook, grid(workbook), charted.chart), {
    labels: ["North", "South", "North", "South"],
    series: [{ name: "Amount", values: [30, 10, 20, 40] }, { name: "Double", values: [60, 20, 40, 80] }],
  });
  assert.deepEqual(pivotResult(workbook, grid(workbook), pivot), { header: ["Region", "Apples · sum(Amount)", "Pears · sum(Amount)"], body: [["North", 30, 20], ["South", 40, 10]] });

  const edited = setCell(workbook, "C2", 100);
  assert.deepEqual(chartData(edited, grid(edited), charted.chart).series[1], { name: "Double", values: [200, 20, 40, 80] }, "a formula's result is drawn");
  assert.deepEqual(pivotResult(edited, grid(edited), pivot).body[0], ["North", 100, 20]);
  assert.deepEqual(grid(edited).charts, [charted.chart]);

  // Where a chart lies: its `at`, else the cell right of its range, one column clear.
  assert.deepEqual(chartAnchor(charted.chart), { row: 0, col: 5 });
  assert.deepEqual(chartAnchor({ ...charted.chart, at: "B9" }), { row: 8, col: 1 });
  // The refusals name what is wrong, and nothing is made.
  assert.throws(() => insertChart(workbook, { sheet: "Sales", range: "A1:D5", kind: "bar", series: ["Profit"] }), /"Profit" is not a field of A1:D5 \(Region, Fruit, Amount, Double\)/);
  assert.throws(() => insertChart(workbook, { sheet: "Sales", range: "A1:D5", kind: "bar", series: ["Amount"], name: "chart 1" }), /another chart is called chart 1/);
  assert.throws(() => insertPivot(workbook, { sheet: "Sales", range: "A1:D1", rows: "Region", value: "Amount", aggregate: "sum" }), /A1:D1 has no rows under its header/);
  assert.equal(grid(editChart(workbook, "chart-1", null)).charts, undefined, "a sheet whose last chart is removed has none, as one that never had any");
});

test("a filter hides the rows of its range that fail any criterion, never its header; each test reads the shown value", () => {
  const hidden = (wb: Workbook) => [...hiddenRows(wb, grid(wb))].map((r) => r + 1).sort((a, b) => a - b);
  const by = (column: string, test: Parameters<typeof setFilter>[1]["test"], value = "") => setFilter(sales(), { sheet: "Sales", range: "A1:D6", column, test, value });
  assert.deepEqual(hidden(by("a", "equals", "north")), [3, 5, 6], "text compares without case");
  assert.deepEqual(hidden(by("A", "notEquals", "North")), [2, 4]);
  assert.deepEqual(hidden(by("B", "contains", "ear")), [2, 5, 6]);
  assert.deepEqual(hidden(by("C", "greater", "15")), [3, 6], "a cell that is not a number fails a number test");
  assert.deepEqual(hidden(by("D", "less", "50")), [2, 5], "a formula's result is tested; the blank row's formula gives 0");
  assert.deepEqual(hidden(by("C", "equals", "30")), [3, 4, 5, 6], "a number equals its text");
  assert.deepEqual(hidden(by("B", "blank")), [2, 3, 4, 5]);
  assert.deepEqual(hidden(by("B", "notBlank")), [6]);

  // Two columns: both must pass. The same column again replaces its test in place.
  const two = setFilter(by("A", "equals", "North"), { sheet: "Sales", range: "A1:D6", column: "C", test: "greater", value: "25" });
  assert.deepEqual(grid(two).filter, { range: "A1:D6", criteria: [{ column: "A", test: "equals", value: "North" }, { column: "C", test: "greater", value: 25 }] });
  assert.deepEqual(hidden(two), [3, 4, 5, 6]);
  const replaced = setFilter(two, { sheet: "Sales", range: "A1:D6", column: "A", test: "notBlank", value: "ignored" });
  assert.deepEqual(grid(replaced).filter!.criteria, [{ column: "A", test: "notBlank" }, { column: "C", test: "greater", value: 25 }]);
  assert.deepEqual(hidden(clearFilter(two, "Sales", "A")), [3, 4, 6]);
  assert.equal(grid(clearFilter(two, "Sales")).filter, undefined);

  assert.throws(() => by("C", "greater", "many"), /"many" is not a number: greater compares numbers/);
  assert.throws(() => by("F", "blank"), /column F is not in A1:D6/);
  // A filter written by hand with a range that is none hides nothing instead of breaking the grid.
  const broken: Workbook = { ...sales(), sheets: [{ ...grid(sales()), filter: { range: "nowhere", criteria: [{ column: "A", test: "blank" }] } }] };
  assert.deepEqual(hidden(broken), []);
  assert.equal(passes(null, { test: "equals", value: undefined }), true, "equals nothing is blank");
});

test("the Excel file holds what the export says: the filter's range and hidden rows, each pivot table as values, no chart", () => {
  let wb = insertChart(sales(), { sheet: "Sales", range: "A1:D5", kind: "line", series: ["Amount"] }).workbook;
  wb = insertPivot(wb, { sheet: "Sales", range: "A1:D5", rows: "Region", value: "Amount", aggregate: "avg", name: "By region" }).workbook;
  wb = setFilter(wb, { sheet: "Sales", range: "A1:D6", column: "A", test: "equals", value: "South" });
  assert.deepEqual(exportLosses(wb, "xlsx").map(describeLoss), [
    "1 chart is not in the file",
    "1 pivot table is written as a sheet of values",
    "the filter of 1 sheet keeps its range and its hidden rows, not its tests",
  ]);
  assert.deepEqual(exportLosses(wb, "csv", "Sales").map((l) => l.code), ["csvValues", "csvFilter", "charts", "pivots"]);
  assert.deepEqual(exportLosses(sales(), "xlsx"), []);

  const book = XLSX.read(toXlsx(wb, resolvedLookup(wb)), { type: "array", cellStyles: true });
  assert.deepEqual(book.SheetNames, ["Sales", "By region"]);
  const ws = book.Sheets.Sales!;
  assert.equal(ws["!autofilter"]?.ref, "A1:D6");
  assert.deepEqual((ws["!rows"] ?? []).flatMap((r, i) => (r?.hidden ? [i + 1] : [])), [2, 4, 6], "the rows the filter hides are hidden in the file");
  assert.equal(ws.D3?.f, "C3*2");
  assert.equal(ws.D3?.v, 20, "a formula keeps its result");
  assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets["By region"]!, { header: 1 }), [["Region", "avg(Amount)"], ["North", 25], ["South", 25]]);
});

test("a column with no header is named by its letter in the file, so one workbook reads the same in every language", () => {
  // B1 is blank: its field is "B". An English word here would be written into the code of a workbook that a person
  // reads in Arabic, German or Chinese, and the panel could never show it translated (docs/formats.md § a sheet's
  // chart, pivot table and filter).
  const sheet = blankGrid("Sales");
  sheet.cells = { A1: { v: "Region" }, A2: { v: "North" }, B2: { v: 30 }, C1: { v: "Amount" }, C2: { v: 40 } };
  const wb: Workbook = { format: "workbook", version: 1, sheets: [sheet] };

  const { workbook, chart } = insertChart(wb, { sheet: "Sales", range: "A1:C2", kind: "bar", category: "B", series: ["Amount"] });
  assert.equal(chart.category, "B");
  assert.deepEqual(chartData(workbook, grid(workbook), chart).labels, ["30"], "the placed column's own values label the points");

  const pivoted = insertPivot(workbook, { sheet: "Sales", range: "A1:C2", rows: "B", value: "Amount", aggregate: "sum" });
  assert.equal(pivoted.pivot.rows, "B");
  assert.deepEqual(pivoted.result.body, [["30", 40]], "the placed column groups the rows it has");

  const code = workbookFile(pivoted.workbook, "Sales");
  assert.match(code, /category="B"/);
  assert.match(code, /rows="B"/);
  assert.doesNotMatch(code, /Column /, "no English word stands in the file for a field's name");
});
