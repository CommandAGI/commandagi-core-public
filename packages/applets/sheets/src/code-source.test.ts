// A WORKBOOK IN CODE, EDITED WITH THE GRID'S OWN ACTIONS — golden rewrites of the shipped `Budget.sheet.tsx`
// (working/home+user-commandagi+examples/office/code). Each case runs the file through the sandbox's runner (the SDK reads its JSX), edits the
// workbook with the store's reducer (the actions the grid dispatches), writes the edit back, and checks two things:
// the new text is exactly the old text with the smallest change, and the new text runs to the edited workbook (the
// round trip). The refusals are the named cases: a computed value, a cell made in a loop.
//
// Run:  cd packages/applets/sheets && node --import tsx --test src/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import { adoptSheetIds, emptyWorkbook, savedAsSibling, workbookCode, workbookMeaning, writeBackWorkbook, type DeclaredWorkbook } from "./code-source";
import { reducer, type State, type WorkbookAction } from "./ui/store";
import { clearFilter, editChart, editPivot, insertChart, insertPivot, setFilter } from "./elements";
import type { DataSheet, Workbook } from "./types";

const BUDGET = readFileSync(new URL("../../../../working/home+user-commandagi+examples/office/code/Budget.sheet.tsx", import.meta.url), "utf8");
const PATH = "Budget.sheet.tsx";

function run(text: string): DeclaredWorkbook {
  if (!text.trim()) return emptyWorkbook("Budget");
  const out = runCodeSource({ path: PATH, source: text, inputs: {} });
  assert.ok(out.document, "the file declares a document");
  return { wb: out.document.document as unknown as Workbook, sources: out.document.sources };
}
/** The workbook after the grid's actions. */
function act(wb: Workbook, ...actions: WorkbookAction[]): Workbook {
  let s: State = { wb, activeSheetId: wb.sheets[0]!.id, selection: { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } }, past: [], future: [], dirty: false };
  for (const a of actions) s = reducer(s, a);
  return s.wb;
}
/** Write the actions back into `text`; the result must run to the edited workbook. → the new text. */
function written(text: string, ...actions: WorkbookAction[]): string {
  const before = run(text);
  const after = act(before.wb, ...actions);
  const r = writeBackWorkbook(text, before, after, "Budget");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(workbookMeaning(adoptSheetIds(run(r.text), after).wb), workbookMeaning(after), "the written file declares the edited workbook");
  return r.text;
}
function refused(text: string, ...actions: WorkbookAction[]): string {
  const before = run(text);
  const r = writeBackWorkbook(text, before, act(before.wb, ...actions), "Budget");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const S = "sheet-1";

test("typing a value into a cell rewrites that literal and nothing else", () => {
  assert.equal(written(BUDGET, { type: "setCell", sheetId: S, ref: "B3", patch: { v: 720 } }), replaced(BUDGET, `<cell at="B3" value={650}`, `<cell at="B3" value={720}`));
  assert.equal(written(BUDGET, { type: "setCell", sheetId: S, ref: "A2", patch: { v: "Rent & power" } }), replaced(BUDGET, `value="Rent"`, `value={"Rent & power"}`), "a text with & is written in braces (JSX reads an entity in quotes)");
});

test("a formula typed over a value swaps the attribute; a format adds or removes one", () => {
  assert.equal(
    written(BUDGET, { type: "setCell", sheetId: S, ref: "B3", patch: { f: "=B2/3" } }),
    replaced(BUDGET, `<cell at="B3" value={650} numFmt`, `<cell at="B3" formula="=B2/3" numFmt`),
  );
  assert.equal(written(BUDGET, { type: "format", sheetId: S, refs: ["A2"], fmt: { italic: true } }), replaced(BUDGET, `<cell at="A2" value="Rent" />`, `<cell at="A2" value="Rent" italic />`));
  assert.equal(written(BUDGET, { type: "format", sheetId: S, refs: ["A4"], fmt: { bold: false } }), replaced(BUDGET, `<cell at="A4" value="Total" bold />`, `<cell at="A4" value="Total" />`));
});

test("a new cell goes in reading order; a cleared one loses its line; a column width is its literal", () => {
  assert.equal(
    written(BUDGET, { type: "setCell", sheetId: S, ref: "B4", patch: { f: "=SUM(B2:B3)" } }),
    replaced(BUDGET, `      <cell at="C4"`, `      <cell at="B4" formula="=SUM(B2:B3)" />\n      <cell at="C4"`),
  );
  assert.equal(written(BUDGET, { type: "setCell", sheetId: S, ref: "D9", patch: { v: "note" } }), replaced(BUDGET, ` bold />\n    </sheet>`, ` bold />\n      <cell at="D9" value="note" />\n    </sheet>`));
  assert.equal(written(BUDGET, { type: "setCell", sheetId: S, ref: "A3", patch: null }), replaced(BUDGET, `      <cell at="A3" value="Parts" />\n`, ""));
  assert.equal(written(BUDGET, { type: "resize", sheetId: S, dim: "col", index: 0, size: 220 }), replaced(BUDGET, `width={180}`, `width={220}`));
  assert.equal(
    written(BUDGET, { type: "resize", sheetId: S, dim: "col", index: 2, size: 120 }),
    replaced(BUDGET, `      <cell at="A1"`, `      <column at="C" width={120} />\n      <cell at="A1"`),
  );
});

test("a renamed sheet rewrites its name; a new sheet is a new element; a deleted one is removed", () => {
  assert.equal(written(BUDGET, { type: "renameSheet", sheetId: S, name: "Spring" }), replaced(BUDGET, `name="Q1"`, `name="Spring"`));
  const added = written(BUDGET, { type: "addSheet" });
  assert.equal(added, replaced(BUDGET, `    </sheet>\n`, `    </sheet>\n    <sheet name="Sheet 2" />\n`));
  // The new sheet's first cell opens it.
  const run2 = run(added);
  const second = run2.wb.sheets[1]!.id;
  const r = writeBackWorkbook(added, run2, act(run2.wb, { type: "setCell", sheetId: second, ref: "A1", patch: { v: 1 } }));
  assert.equal(r.kind === "ok" && r.text, replaced(added, `<sheet name="Sheet 2" />`, `<sheet name="Sheet 2">\n      <cell at="A1" value={1} />\n    </sheet>`));
  assert.equal(written(added, { type: "deleteSheet", sheetId: second }), BUDGET);
});

test("undo writes the file back as it was", () => {
  const before = run(BUDGET);
  let s: State = { wb: before.wb, activeSheetId: S, selection: { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } }, past: [], future: [], dirty: false };
  s = reducer(s, { type: "setCell", sheetId: S, ref: "B2", patch: { v: 2000 } });
  const edited = writeBackWorkbook(BUDGET, before, s.wb);
  assert.ok(edited.kind === "ok" && edited.text !== BUDGET);
  s = reducer(s, { type: "undo" });
  const declared = edited.kind === "ok" ? adoptSheetIds(run(edited.text), s.wb) : before;
  const undone = writeBackWorkbook(edited.kind === "ok" ? edited.text : BUDGET, declared, s.wb);
  assert.equal(undone.kind === "ok" && undone.text, BUDGET);
});

test("an empty file is written whole by its first edit, and runs to it", () => {
  const text = written("", { type: "setCell", sheetId: S, ref: "A1", patch: { v: "Item" } }, { type: "setCell", sheetId: S, ref: "B1", patch: { f: "=2*21" } });
  assert.match(text, /^\/\/ Budget: a workbook in code\./);
  // A workbook has no title until its code gives it one (as an imported workbook may have none): the file's name is not written.
  assert.match(text, /<workbook>\n {4}<sheet name="Sheet 1">\n {6}<cell at="A1" value="Item" \/>\n {6}<cell at="B1" formula="=2\*21" \/>\n {4}<\/sheet>/);
});

test("refused, by name: a computed value, a cell made in a loop", () => {
  const computed = replaced(BUDGET, `value={650}`, `value={1300 / 2}`);
  assert.equal(refused(computed, { type: "setCell", sheetId: S, ref: "B3", patch: { v: 700 } }), "B3 of Q1's value is computed by `1300 / 2` in line 19; change it in the code");
  const loop = replaced(BUDGET, `      <cell at="A4" value="Total" bold />`, `      {["A5", "A6"].map((at) => <cell at={at} value="-" />)}\n      <cell at="A4" value="Total" bold />`);
  assert.match(refused(loop, { type: "setCell", sheetId: S, ref: "A5", patch: { v: "x" } }), /^A5 of Q1 comes from the <cell> in line 22, which runs 2 times \(a loop\)/);
});

test("a moved sheet is cut and written where it now is, comments and all", () => {
  const two = written(BUDGET, { type: "addSheet" });
  const [first] = run(two).wb.sheets;
  const order = (text: string) => [...text.matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]);
  const moved = written(two, { type: "reorderSheet", sheetId: first!.id, toIndex: 1 });
  assert.deepEqual(order(moved), ["Sheet 2", "Q1"]);
  assert.match(moved, /<sheet name="Q1"[^>]*>[\s\S]*\{\/\* Costs \*\/\}[\s\S]*<\/sheet>/);
  // The cut carries edits and source comments together when the moved sheet also changes.
  const renamed = written(
    two,
    { type: "reorderSheet", sheetId: first!.id, toIndex: 1 },
    { type: "renameSheet", sheetId: first!.id, name: "Spring" },
    { type: "setCell", sheetId: first!.id, ref: "B3", patch: { v: 700 } },
  );
  assert.deepEqual(order(renamed), ["Sheet 2", "Spring"]);
  assert.match(renamed, /<sheet name="Spring"[^>]*>[\s\S]*\{\/\* Costs \*\/\}[\s\S]*<cell at="B3" value=\{700\}/);
});

// A second sheet with a comment inside it: a sheet that only moved is written as the file had it.
const Q2 = `    <sheet name="Q2">\n      {/* the second quarter */}\n      <cell at="A1" value="Sales" />\n    </sheet>\n`;
const TWO_SHEETS = replaced(BUDGET, `    </sheet>\n  </workbook>`, `    </sheet>\n${Q2}  </workbook>`);

test("a moved sheet is cut and written where it now is, and moving it back restores the file", () => {
  const before = run(TWO_SHEETS);
  const moved = written(TWO_SHEETS, { type: "reorderSheet", sheetId: before.wb.sheets[1]!.id, toIndex: 0 });
  assert.equal(moved, replaced(replaced(TWO_SHEETS, `\n${Q2}`, "\n"), `    <sheet name="Q1"`, `${Q2}    <sheet name="Q1"`));
  // Q2 is first now (`run` names the sheets by place): moving Q1 back above it writes the file as it was.
  const after = run(moved);
  assert.deepEqual(after.wb.sheets.map((s) => s.name), ["Q2", "Q1"]);
  assert.equal(written(moved, { type: "reorderSheet", sheetId: after.wb.sheets[1]!.id, toIndex: 0 }), TWO_SHEETS);
});

test("a sheet added and then moved keeps its written element", () => {
  const added = written(BUDGET, { type: "addSheet" });
  const r = run(added);
  assert.deepEqual(r.wb.sheets.map((s) => s.name), ["Q1", "Sheet 2"]);
  const moved = written(added, { type: "reorderSheet", sheetId: r.wb.sheets[1]!.id, toIndex: 0 });
  assert.equal(moved, replaced(replaced(added, `    <sheet name="Sheet 2" />\n`, ""), `    <sheet name="Q1"`, `    <sheet name="Sheet 2" />\n    <sheet name="Q1"`));
});

// ── A sheet's chart, pivot table and filter (elements.ts): what the operations and the views' inspectors write ──

/** Write what `change` makes of the workbook `text` declares; the result must run to it. → the new text. */
function elementsWritten(text: string, change: (wb: Workbook) => Workbook): string {
  const before = run(text);
  const after = change(before.wb);
  const r = writeBackWorkbook(text, before, after, "Budget");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(workbookMeaning(adoptSheetIds(run(r.text), after).wb), workbookMeaning(after), "the written file declares the edited workbook");
  return r.text;
}
const afterLastCell = (text: string, lines: string) => replaced(text, `      <cell at="C4" formula="=SUM(C2:C3)" numFmt="$#,##0" bold />\n`, `      <cell at="C4" formula="=SUM(C2:C3)" numFmt="$#,##0" bold />\n${lines}`);
const CHART = `      <chart name="Chart 1" range="A1:C3" kind="bar" category="Item" series={["Monthly", "Quarter"]} />\n`;

test("Insert chart writes one <chart> after the sheet's cells; an edit rewrites one attribute; removing it writes the file back", () => {
  const chart = { sheet: "Q1", range: "A1:C3", kind: "bar" as const, category: "Item", series: ["Monthly", "Quarter"] };
  const inserted = elementsWritten(BUDGET, (wb) => insertChart(wb, chart).workbook);
  assert.equal(inserted, afterLastCell(BUDGET, CHART));
  const id = run(inserted).wb.sheets[0]!.kind === "grid" ? (run(inserted).wb.sheets[0] as { charts: { id: string }[] }).charts[0]!.id : "";
  assert.equal(elementsWritten(inserted, (wb) => editChart(wb, id, { kind: "line", title: "Costs" })), replaced(inserted, `kind="bar" category="Item" series={["Monthly", "Quarter"]}`, `kind="line" category="Item" series={["Monthly", "Quarter"]} title="Costs"`));
  assert.equal(elementsWritten(inserted, (wb) => editChart(wb, id, { series: ["Quarter"], category: undefined })), replaced(inserted, ` category="Item" series={["Monthly", "Quarter"]}`, ` series={["Quarter"]}`));
  assert.equal(elementsWritten(inserted, (wb) => editChart(wb, id, null)), BUDGET);
  // A second chart takes a name of its own and the next line.
  const two = elementsWritten(inserted, (wb) => insertChart(wb, { ...chart, kind: "pie", series: ["Quarter"] }).workbook);
  assert.equal(two, replaced(inserted, CHART, `${CHART}      <chart name="Chart 2" range="A1:C3" kind="pie" category="Item" series={["Quarter"]} />\n`));
  // The first one removed: the second stays as written.
  assert.equal(elementsWritten(two, (wb) => editChart(wb, id, null)), replaced(two, CHART, ""));
});

test("Pivot table writes one <pivot>; the Pivot view's edit rewrites its attributes", () => {
  const inserted = elementsWritten(BUDGET, (wb) => insertPivot(wb, { sheet: "Q1", range: "A1:C3", rows: "Item", value: "Quarter", aggregate: "sum" }).workbook);
  const PIVOT = `      <pivot name="Pivot 1" range="A1:C3" rows="Item" value="Quarter" aggregate="sum" />\n`;
  assert.equal(inserted, afterLastCell(BUDGET, PIVOT));
  const id = (run(inserted).wb.sheets[0] as { pivots: { id: string }[] }).pivots[0]!.id;
  assert.equal(elementsWritten(inserted, (wb) => editPivot(wb, id, { aggregate: "max", name: "Largest" })), replaced(inserted, `name="Pivot 1" range="A1:C3" rows="Item" value="Quarter" aggregate="sum"`, `name="Largest" range="A1:C3" rows="Item" value="Quarter" aggregate="max"`));
  assert.equal(elementsWritten(inserted, (wb) => editPivot(wb, id, null)), BUDGET);
});

test("Filter writes one <filter> with a <criterion> per column; a second test joins it, a changed one rewrites it, clearing removes it", () => {
  const one = elementsWritten(BUDGET, (wb) => setFilter(wb, { sheet: "Q1", range: "A1:C3", column: "B", test: "greater", value: "1000" }));
  const FILTER = `      <filter range="A1:C3">\n        <criterion column="B" test="greater" value={1000} />\n      </filter>\n`;
  assert.equal(one, afterLastCell(BUDGET, FILTER));
  const two = elementsWritten(one, (wb) => setFilter(wb, { sheet: "Q1", range: "A1:C3", column: "A", test: "contains", value: "ren" }));
  assert.equal(two, replaced(one, `        <criterion column="B" test="greater" value={1000} />\n`, `        <criterion column="B" test="greater" value={1000} />\n        <criterion column="A" test="contains" value="ren" />\n`));
  assert.equal(elementsWritten(two, (wb) => setFilter(wb, { sheet: "Q1", range: "A1:C3", column: "B", test: "notBlank", value: "" })), replaced(two, `<criterion column="B" test="greater" value={1000} />`, `<criterion column="B" test="notBlank" />`));
  assert.equal(elementsWritten(two, (wb) => clearFilter(wb, "Q1", "A")), one);
  assert.equal(elementsWritten(two, (wb) => clearFilter(wb, "Q1")), BUDGET);
});

// ── A data sheet: a grid's sibling, declaring what it reads instead of cells (docs/formats.md § a workbook in code) ──

/** A file at `path`, as the run that declared it. */
function runAt(path: string, text: string) {
  const out = runCodeSource({ path, source: text, inputs: {} });
  assert.ok(out.document, "the file declares a document");
  return out;
}
/** A file at `path` as the workbook it declares. */
const wbAt = (path: string, text: string): Workbook => runAt(path, text).document!.document as unknown as Workbook;

const SALES = `export default () => (
  <workbook>
    <sheet name="Sales" source="sales.parquet" format="parquet" query="select * from sales" />
  </workbook>
);
`;

test("a parquet file opened in the sheets editor saves as a data sheet in code, naming the file beside it", () => {
  const opened: Workbook = { format: "workbook", version: 1, sheets: [{ id: "sheet-1", name: "sales", kind: "data", source: { kind: "file", ref: "self", format: "parquet" } }] };
  const saved = savedAsSibling(opened, "sales.parquet");
  const code = workbookCode("sales");
  const r = code.writeBack("", code.declared(null), saved);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(r.text.includes(`<sheet name="sales" source="sales.parquet" format="parquet" />`), true, "the file is named beside the workbook, with its format");
  assert.equal(workbookMeaning(code.declared(runAt("sales.sheet.tsx", r.text)).wb), workbookMeaning(saved), "the written file declares the opened data sheet");
});

test("a data sheet in code reads back; an edit to its query rewrites that literal and nothing else", () => {
  const before = run(SALES);
  assert.equal(workbookMeaning(before.wb), workbookMeaning({ format: "workbook", version: 1, sheets: [{ id: "sheet-1", name: "Sales", kind: "data", source: { kind: "file", ref: "sales.parquet", format: "parquet" }, query: "select * from sales" }] }));
  const edited = { ...before.wb, sheets: before.wb.sheets.map((s) => (s.kind === "data" ? { ...s, query: "select * from sales where amount > 100" } : s)) };
  const r = writeBackWorkbook(SALES, before, edited);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(r.text, replaced(SALES, `query="select * from sales"`, `query="select * from sales where amount > 100"`), "the query's literal is the only change");
  assert.equal(workbookMeaning(run(r.text).wb), workbookMeaning(edited), "the written file declares the edited data sheet");
});

test("a data sheet's URL and surface sources are written; a surface with parameters is refused by name", () => {
  const wb = (source: DataSheet["source"]): Workbook => ({ format: "workbook", version: 1, sheets: [{ id: "sheet-1", name: "Devices", kind: "data", source }] });
  const code = workbookCode("Devices");
  const written = (source: DataSheet["source"]) => {
    const r = code.writeBack("", code.declared(null), wb(source));
    return r.kind === "ok" ? r.text : r.reason;
  };
  assert.equal(written({ kind: "remote", engine: "http", url: "https://example.test/prices.csv", format: "csv" }).includes(`<sheet name="Devices" source="https://example.test/prices.csv" format="csv" />`), true);
  const surface = written({ kind: "surface", surface: "devices" });
  assert.equal(surface.includes(`<sheet name="Devices" source="surface:devices" />`), true);
  assert.equal(workbookMeaning(wbAt("Devices.sheet.tsx", surface)), workbookMeaning(wb({ kind: "surface", surface: "devices" })));
  assert.match(written({ kind: "surface", surface: "devices", params: { days: 7 } }), /^Devices's data source is not written into code yet/);
});

test("saving a new workbook without an edit writes the empty workbook's code, which opens again as the same workbook", () => {
  const before = run("");
  const r = writeBackWorkbook("", before, before.wb, "Budget");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.ok(r.text.trim().length > 0, "the file is not empty");
  assert.equal(workbookMeaning(run(r.text).wb), workbookMeaning(before.wb));
});
