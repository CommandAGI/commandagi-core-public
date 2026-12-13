// A WORKBOOK IN PYTHON AND IN RUST, EDITED WITH THE GRID'S OWN ACTIONS — golden rewrites of the shipped
// `Budget.sheet.py` and `Budget.sheet.rs` (working/home+user-commandagi+examples/office/code) through the one write-back the TSX uses. Each case
// runs the file as the sandbox does (Pyodide; the local host's Rust compile), edits the workbook with the store's
// reducer, writes the edit back in the file's language, and checks that the new text is the old one with the smallest
// change and that it runs to the edited workbook (the round trip). The refusal is the named case: a computed value.
//
// Run:  cd packages/applets/sheets && node --import tsx --test src/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { adoptSheetIds, workbookCode, workbookMeaning, type DeclaredWorkbook } from "./code-source";
import { reducer, type State, type WorkbookAction } from "./ui/store";
import { clearFilter, editChart, insertChart, insertPivot, setFilter } from "./elements";
import type { Workbook } from "./types";

after(closeLanguages);

const LANGUAGES = [
  { lang: "py" as const, file: "Budget.sheet.py", skip: skipPython },
  { lang: "rs" as const, file: "Budget.sheet.rs", skip: skipRust },
];
const S = "sheet-1";

function act(wb: Workbook, ...actions: WorkbookAction[]): Workbook {
  let s: State = { wb, activeSheetId: wb.sheets[0]!.id, selection: { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } }, past: [], future: [], dirty: false };
  for (const a of actions) s = reducer(s, a);
  return s.wb;
}
const replaced = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
};

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/office/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const BUDGET = skip ? "" : readFileSync(path, "utf8");
  const code = workbookCode("Budget", file);
  const run = async (text: string): Promise<DeclaredWorkbook> => code.declared(text.trim() ? await runCode(file, text) : null);
  const written = async (text: string, ...actions: WorkbookAction[]): Promise<string> => {
    const before = await run(text);
    const next = act(before.wb, ...actions);
    const r = code.writeBack(text, before, next);
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(workbookMeaning(adoptSheetIds(await run(r.text), next).wb), workbookMeaning(next), "the written file declares the edited workbook");
    return r.text;
  };
  const py = lang === "py";
  const attr = (k: string, v: string) => (py ? `${k}=${v}` : `.${k}(${v})`);
  /** An attribute or element the engine writes: Rust's generic `attr`, which compiles for any name. */
  const engineAttr = (k: string, v: string) => (py ? `${k}=${v}` : `.attr("${k}", ${v})`);

  test(`${file}: typing a value rewrites that literal; a formula over a value swaps the attribute`, { skip }, async () => {
    assert.equal(await written(BUDGET, { type: "setCell", sheetId: S, ref: "B3", patch: { v: 720 } }), replaced(BUDGET, attr("value", "650"), attr("value", "720")));
    assert.equal(await written(BUDGET, { type: "setCell", sheetId: S, ref: "B3", patch: { f: "=B2/3" } }), replaced(BUDGET, attr("value", "650"), attr("formula", `"=B2/3"`)));
    assert.equal(
      await written(BUDGET, { type: "format", sheetId: S, refs: ["A4"], fmt: { bold: false } }),
      replaced(BUDGET, py ? `cell(at="A4", value="Total", bold=True)` : `cell().at("A4").value("Total").bold(true)`, py ? `cell(at="A4", value="Total")` : `cell().at("A4").value("Total")`),
    );
  });

  test(`${file}: a new cell goes in reading order; a row's height is a new element, its name imported; a cleared cell loses its line`, { skip }, async () => {
    const ind = py ? "        " : "            ";
    const b4 = py ? `cell(at="B4", formula="=SUM(B2:B3)")` : `cell().at("B4").formula("=SUM(B2:B3)")`;
    assert.equal(await written(BUDGET, { type: "setCell", sheetId: S, ref: "B4", patch: { f: "=SUM(B2:B3)" } }), replaced(BUDGET, `${ind}cell${py ? `(at="C4"` : `().at("C4")`}`, `${ind}${b4},\n${ind}cell${py ? `(at="C4"` : `().at("C4")`}`));
    const row = await written(BUDGET, { type: "resize", sheetId: S, dim: "row", index: 2, size: 40 });
    const rowEl = py ? `row(at=3, height=40)` : `row().at(3).attr("height", 40)`;
    let want = replaced(BUDGET, `${ind}cell${py ? `(at="A1"` : `().at("A1")`}`, `${ind}${rowEl},\n${ind}cell${py ? `(at="A1"` : `().at("A1")`}`);
    // Python imports each name it calls; Rust's `use …::office::*` has them all.
    if (py) want = replaced(want, "import cell, column, sheet, workbook", "import cell, column, row, sheet, workbook");
    assert.equal(row, want);
    const cleared = await written(BUDGET, { type: "setCell", sheetId: S, ref: "A3", patch: null });
    assert.equal(cleared, replaced(BUDGET, `${ind}cell${py ? `(at="A3", value="Parts")` : `().at("A3").value("Parts")`},\n`, ""));
  });

  test(`${file}: a new sheet is a new element after the last; deleting it writes the file back as it was`, { skip }, async () => {
    const added = await written(BUDGET, { type: "addSheet" });
    assert.match(added, py ? /\n {8}frozen_rows=1,\n {4}\),\n {4}sheet\(name="Sheet 2"\),\n {4}title=/ : /\.frozen_rows\(1\),\n {8}sheet\(\[\]\)\.name\("Sheet 2"\),\n {4}\]\)/);
    const before = await run(added);
    const second = before.wb.sheets[1]!.id;
    assert.equal(await written(added, { type: "deleteSheet", sheetId: second }), BUDGET);
  });

  test(`${file}: an empty file is written whole by its first edit, and runs to it`, { skip }, async () => {
    const text = await written("", { type: "setCell", sheetId: S, ref: "A1", patch: { v: "Item" } }, { type: "setCell", sheetId: S, ref: "B1", patch: { f: "=2*21" } });
    assert.match(text, py ? /^# Budget: a workbook in code\./ : /^\/\/ Budget: a workbook in code\./);
    // The workbook and its sheet hold elements: one per line, so each cell typed later takes a line of its own.
    const more = await written(text, { type: "setCell", sheetId: S, ref: "A2", patch: { v: "Rent" } });
    const lines = more.split("\n").map((l) => l.trim());
    for (const at of ["A1", "B1", "A2"]) assert.ok(lines.some((l) => l.startsWith(py ? `cell(at="${at}"` : `cell().attr("at", "${at}")`)), `${at} starts a line:\n${more}`);
  });

  test(`${file}: a chart, a pivot table and a filter are elements after the cells; an edit rewrites one attribute; removing them writes the file back`, { skip }, async () => {
    /** Write what `change` makes of the workbook the text declares; the result must run to it. */
    const changed = async (text: string, change: (wb: Workbook) => Workbook): Promise<string> => {
      const before = await run(text);
      const next = change(before.wb);
      const r = code.writeBack(text, before, next);
      if (r.kind !== "ok") assert.fail(r.reason);
      assert.equal(workbookMeaning(adoptSheetIds(await run(r.text), next).wb), workbookMeaning(next), "the written file declares the edited workbook");
      return r.text;
    };
    const charted = await changed(BUDGET, (wb) => insertChart(wb, { sheet: "Q1", range: "A1:C3", kind: "bar", category: "Item", series: ["Monthly", "Quarter"] }).workbook);
    // A long element takes a line per attribute, so the text is compared without its line breaks.
    const flat = (t: string) => t.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/,? \)/g, ")").replace(/ \./g, ".");
    const chart = py
      ? `chart(name="Chart 1", range="A1:C3", kind="bar", category="Item", series=["Monthly", "Quarter"])`
      : `chart().name("Chart 1").attr("range", "A1:C3").attr("kind", "bar").attr("category", "Item").attr("series", ["Monthly", "Quarter"])`;
    assert.ok(flat(charted).includes(chart), `the chart is one element:\n${charted}`);
    const id = (await run(charted)).wb.sheets[0]!.kind === "grid" ? ((await run(charted)).wb.sheets[0] as { charts: { id: string }[] }).charts[0]!.id : "";
    assert.equal(await changed(charted, (wb) => editChart(wb, id, { kind: "line" })), replaced(charted, engineAttr("kind", `"bar"`), engineAttr("kind", `"line"`)));
    assert.equal(await changed(charted, (wb) => editChart(wb, id, null)), py ? replaced(BUDGET, "import cell, column, sheet, workbook", "import cell, chart, column, sheet, workbook") : BUDGET);

    const pivoted = await changed(BUDGET, (wb) => insertPivot(wb, { sheet: "Q1", range: "A1:C3", rows: "Item", value: "Quarter", aggregate: "sum" }).workbook);
    assert.ok(flat(pivoted).includes(py ? `pivot(name="Pivot 1", range="A1:C3", rows="Item", value="Quarter", aggregate="sum")` : `pivot().name("Pivot 1").attr("range", "A1:C3").attr("rows", "Item").value("Quarter").attr("aggregate", "sum")`), pivoted);

    const filtered = await changed(BUDGET, (wb) => setFilter(wb, { sheet: "Q1", range: "A1:C3", column: "B", test: "greater", value: "1000" }));
    assert.ok(flat(filtered).includes(py ? `criterion(column="B", test="greater", value=1000)` : `criterion().attr("column", "B").attr("test", "greater").value(1000)`), filtered);
    const two = await changed(filtered, (wb) => setFilter(wb, { sheet: "Q1", range: "A1:C3", column: "A", test: "notBlank", value: "" }));
    assert.ok(flat(two).includes(py ? `criterion(column="A", test="notBlank")` : `criterion().attr("column", "A").attr("test", "notBlank")`), two);
    assert.equal(await changed(two, (wb) => clearFilter(wb, "Q1", "A")), filtered);
  });

  test(`${file}: a computed value is refused by name`, { skip }, async () => {
    const computed = replaced(BUDGET, attr("value", "650"), attr("value", "1300 / 2"));
    const before = await run(computed);
    const r = code.writeBack(computed, before, act(before.wb, { type: "setCell", sheetId: S, ref: "B3", patch: { v: 700 } }));
    assert.equal(r.kind === "refused" && r.reason, `B3 of Q1's value is computed by \`1300 / 2\` in line ${py ? 20 : 21}; change it in the code`);
  });
}
