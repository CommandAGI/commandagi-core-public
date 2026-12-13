// Recalc correctness — the isomorphic formula engine is the floor the sheets-eval service stands on, so
// it earns REAL formula fixtures (arithmetic, precedence, ranges + aggregates, lookups, conditionals,
// cross-sheet refs, error propagation, cycle detection, and the XLSX neutral round-trip). Run with:
//   node --import tsx --test packages/applets/sheets/src/recalc.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { recalcWorkbook, resolvedLookup } from "./recalc";
import { workbookToNeutral, neutralToWorkbook } from "./xlsx";
import type { GridSheet, Workbook, Cell } from "./types";

function grid(id: string, name: string, cells: Record<string, Cell>): GridSheet {
  return { id, name, kind: "grid", rows: 100, cols: 26, cells };
}
function wbOf(...sheets: GridSheet[]): Workbook {
  return { format: "workbook", version: 1, sheets };
}
/** Convenience: recompute and read a single formula cell's resolved value. */
function val(wb: Workbook, sheet: string, ref: string): unknown {
  const r = recalcWorkbook(wb, { now: () => new Date(Date.UTC(2026, 0, 2)) });
  const s = r.sheets.find((x) => x.name === sheet)!;
  return s.values[ref]?.value;
}

test("arithmetic + operator precedence + parentheses", () => {
  const wb = wbOf(
    grid("s1", "Sheet1", {
      A1: { v: 2 },
      A2: { v: 3 },
      B1: { f: "=A1+A2*2" }, // 2 + 6 = 8
      B2: { f: "=(A1+A2)*2" }, // 10
      B3: { f: "=2^3^2" }, // right-assoc → 2^9 = 512
      B4: { f: "=-A1^2" }, // Excel: -(A1^2)?? engine parses unary before ^: (-A1)^2 -> 4
      B5: { f: "=10/4" },
    }),
  );
  assert.equal(val(wb, "Sheet1", "B1"), 8);
  assert.equal(val(wb, "Sheet1", "B2"), 10);
  assert.equal(val(wb, "Sheet1", "B3"), 512);
  assert.equal(val(wb, "Sheet1", "B5"), 2.5);
});

test("range aggregates: SUM / AVERAGE / MIN / MAX / COUNT", () => {
  const wb = wbOf(
    grid("s1", "Sheet1", {
      A1: { v: 10 },
      A2: { v: 20 },
      A3: { v: 30 },
      A4: { v: "text" },
      B1: { f: "=SUM(A1:A4)" }, // text ignored → 60
      B2: { f: "=AVERAGE(A1:A3)" }, // 20
      B3: { f: "=MIN(A1:A3)" }, // 10
      B4: { f: "=MAX(A1:A3)" }, // 30
      B5: { f: "=COUNT(A1:A4)" }, // 3 numbers
    }),
  );
  assert.equal(val(wb, "Sheet1", "B1"), 60);
  assert.equal(val(wb, "Sheet1", "B2"), 20);
  assert.equal(val(wb, "Sheet1", "B3"), 10);
  assert.equal(val(wb, "Sheet1", "B4"), 30);
  assert.equal(val(wb, "Sheet1", "B5"), 3);
});

test("chained formula dependencies resolve in order", () => {
  const wb = wbOf(
    grid("s1", "Sheet1", {
      A1: { v: 5 },
      A2: { f: "=A1*2" }, // 10
      A3: { f: "=A2+A1" }, // 15
      A4: { f: "=A3*A2" }, // 150
    }),
  );
  assert.equal(val(wb, "Sheet1", "A2"), 10);
  assert.equal(val(wb, "Sheet1", "A3"), 15);
  assert.equal(val(wb, "Sheet1", "A4"), 150);
});

test("IF / logical / text functions", () => {
  const wb = wbOf(
    grid("s1", "Sheet1", {
      A1: { v: 7 },
      B1: { f: '=IF(A1>5,"big","small")' },
      B2: { f: "=AND(A1>0,A1<10)" },
      B3: { f: '=CONCAT("x=",A1)' },
      B4: { f: '=UPPER("abc")' },
      B5: { f: '=LEN("hello")' },
      B6: { f: "=ROUND(3.14159,2)" },
    }),
  );
  assert.equal(val(wb, "Sheet1", "B1"), "big");
  assert.equal(val(wb, "Sheet1", "B2"), true);
  assert.equal(val(wb, "Sheet1", "B3"), "x=7");
  assert.equal(val(wb, "Sheet1", "B4"), "ABC");
  assert.equal(val(wb, "Sheet1", "B5"), 5);
  assert.equal(val(wb, "Sheet1", "B6"), 3.14);
});

test("VLOOKUP + conditional aggregates (SUMIF / COUNTIF)", () => {
  const wb = wbOf(
    grid("s1", "Sheet1", {
      A1: { v: "apple" },
      B1: { v: 3 },
      A2: { v: "banana" },
      B2: { v: 5 },
      A3: { v: "cherry" },
      B3: { v: 8 },
      D1: { f: '=VLOOKUP("banana",A1:B3,2,FALSE)' }, // 5
      D2: { f: '=SUMIF(B1:B3,">4")' }, // 5+8 = 13
      D3: { f: '=COUNTIF(A1:A3,"cherry")' }, // 1
    }),
  );
  assert.equal(val(wb, "Sheet1", "D1"), 5);
  assert.equal(val(wb, "Sheet1", "D2"), 13);
  assert.equal(val(wb, "Sheet1", "D3"), 1);
});

test("cross-sheet references", () => {
  const wb = wbOf(
    grid("s1", "Sheet1", { A1: { v: 100 } }),
    grid("s2", "Data", { A1: { v: 40 }, B1: { f: "=Sheet1!A1+A1" } }), // 140
  );
  assert.equal(val(wb, "Data", "B1"), 140);
});

test("error propagation: #DIV/0! and #NAME?", () => {
  const wb = wbOf(
    grid("s1", "Sheet1", {
      A1: { v: 0 },
      B1: { f: "=1/A1" },
      B2: { f: "=NOTAFUNC(1)" },
      B3: { f: "=IFERROR(1/A1,-1)" }, // caught → -1
    }),
  );
  const r = recalcWorkbook(wb);
  const s = r.sheets[0]!;
  assert.equal(s.values.B1!.value, "#DIV/0!");
  assert.equal(s.values.B1!.error, "#DIV/0!");
  assert.equal(s.values.B2!.value, "#NAME?");
  assert.equal(s.values.B3!.value, -1);
  assert.equal(r.errors, 2); // B1 + B2
  assert.equal(r.computed, 3);
});

test("cycle detection yields #CYCLE!", () => {
  const wb = wbOf(grid("s1", "Sheet1", { A1: { f: "=B1" }, B1: { f: "=A1" } }));
  const r = recalcWorkbook(wb);
  const s = r.sheets[0]!;
  assert.ok(s.values.A1!.value === "#CYCLE!" || s.values.B1!.value === "#CYCLE!");
});

test("resolvedLookup returns computed formula values and literals", () => {
  const wb = wbOf(grid("s1", "Sheet1", { A1: { v: 4 }, A2: { f: "=A1*3" } }));
  const look = resolvedLookup(wb);
  assert.equal(look("Sheet1", "A2"), 12);
  assert.equal(look("Sheet1", "A1"), 4);
});

test("XLSX neutral mapping: workbook → neutral → workbook round-trip keeps formulas + values", () => {
  const wb = wbOf(
    grid("s1", "Budget", {
      A1: { v: "Item" },
      B1: { v: "Cost" },
      A2: { v: "Rent" },
      B2: { v: 1200 },
      A3: { v: "Food" },
      B3: { v: 400 },
      B4: { f: "=SUM(B2:B3)", fmt: { numFmt: "$#,##0" } },
    }),
  );
  const neutral = workbookToNeutral(wb, resolvedLookup(wb));
  const b4 = neutral.sheets[0]!.cells.find((c) => c.row === 3 && c.col === 1)!;
  assert.equal(b4.formula, "SUM(B2:B3)");
  assert.equal(b4.value, 1600); // cached resolved value present for the XLSX
  assert.equal(b4.numFmt, "$#,##0");

  const back = neutralToWorkbook(neutral);
  const sheet = back.sheets[0] as GridSheet;
  assert.equal(sheet.cells.B4!.f, "=SUM(B2:B3)");
  assert.equal(sheet.cells.B2!.v, 1200);
  assert.equal(sheet.cells.A2!.v, "Rent");
});
