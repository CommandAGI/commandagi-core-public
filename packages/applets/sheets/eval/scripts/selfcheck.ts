// selfcheck — a REAL end-to-end exercise of the service's three capabilities (no HTTP, direct calls):
//   1. recalc: build a workbook with dependent formulas + aggregates → assert the resolved values.
//   2. export: serialize it to XLSX → assert the bytes are a valid XLSX zip (PK header + [Content_Types]).
//   3. round-trip: import that XLSX back → assert the formulas + values survived.
// Run after `pnpm prepare-engine`:  pnpm --filter commandagi-sheets-eval selfcheck   (or: tsx scripts/selfcheck.ts)
import assert from "node:assert/strict";
import { parseWorkbook, recalc } from "../src/recalc.js";
import { exportXlsx, importXlsx } from "../src/xlsx.js";
import { isWorkbook } from "@commandagi/app-sheets";

const NOW = "2026-01-02T00:00:00.000Z";

function sample() {
  return {
    format: "workbook",
    version: 1,
    meta: { title: "Selfcheck Budget" },
    sheets: [
      {
        id: "s1",
        name: "Budget",
        kind: "grid",
        rows: 50,
        cols: 10,
        cells: {
          A1: { v: "Item" },
          B1: { v: "Qty" },
          C1: { v: "Unit" },
          D1: { v: "Total" },
          A2: { v: "Widget" },
          B2: { v: 3 },
          C2: { v: 4 },
          D2: { f: "=B2*C2" }, // 12
          A3: { v: "Gadget" },
          B3: { v: 5 },
          C3: { v: 2 },
          D3: { f: "=B3*C3" }, // 10
          A4: { v: "TOTAL" },
          D4: { f: "=SUM(D2:D3)", fmt: { numFmt: "$#,##0", bold: true } }, // 22
          D5: { f: '=IF(D4>20,"over","ok")' }, // over
          D6: { f: "=AVERAGE(D2:D3)" }, // 11
        },
      },
    ],
  };
}

async function main() {
  // 1. recalc
  const r = recalc(sample(), { now: NOW });
  const budget = r.sheets.find((s) => s.name === "Budget");
  assert.ok(budget, "Budget sheet present in recalc output");
  assert.equal(budget!.values.D2!.value, 12, "D2 = B2*C2");
  assert.equal(budget!.values.D3!.value, 10, "D3 = B3*C3");
  assert.equal(budget!.values.D4!.value, 22, "D4 = SUM(D2:D3)");
  assert.equal(budget!.values.D5!.value, "over", "D5 = IF(D4>20,…)");
  assert.equal(budget!.values.D6!.value, 11, "D6 = AVERAGE(D2:D3)");
  assert.equal(r.errors, 0, "no formula errors");
  assert.equal(r.computed, 5, "5 formula cells evaluated");
  console.log(`recalc OK — ${r.computed} formulas, ${r.errors} errors`);

  // 2. export → valid XLSX zip
  const bytes = await exportXlsx(parseWorkbook(sample()), { now: NOW });
  assert.ok(bytes.byteLength > 0, "XLSX has bytes");
  // XLSX is a ZIP: local-file-header magic "PK\x03\x04".
  assert.equal(bytes[0], 0x50, "zip magic P");
  assert.equal(bytes[1], 0x4b, "zip magic K");
  assert.equal(bytes[2], 0x03, "zip magic 0x03");
  assert.equal(bytes[3], 0x04, "zip magic 0x04");
  // The OOXML content-types part must be somewhere in the zip stream.
  assert.ok(
    bytes.includes(Buffer.from("[Content_Types].xml")),
    "XLSX contains [Content_Types].xml",
  );
  console.log(`export OK — ${bytes.byteLength} bytes, valid XLSX zip`);

  // 3. round-trip import
  const back = await importXlsx(bytes);
  assert.ok(isWorkbook(back), "import produced a Workbook");
  const sheet = back.sheets.find((s) => s.name === "Budget");
  assert.ok(sheet && sheet.kind === "grid", "imported Budget grid sheet");
  const cells = (sheet as { cells: Record<string, { v?: unknown; f?: string }> }).cells;
  assert.equal(cells.A2!.v, "Widget", "text value survived");
  assert.equal(cells.B2!.v, 3, "number value survived");
  assert.equal(cells.D2!.f, "=B2*C2", "formula survived import");
  assert.equal(cells.D4!.f, "=SUM(D2:D3)", "aggregate formula survived import");
  // A re-recalc of the imported workbook must reproduce the same totals.
  const r2 = recalc(back, { now: NOW });
  const b2 = r2.sheets.find((s) => s.name === "Budget")!;
  assert.equal(b2.values.D4!.value, 22, "re-recalc of imported workbook still totals 22");
  console.log("round-trip OK — formulas + values preserved, re-recalc matches");

  console.log("\nsheet-eval selfcheck: ALL PASS");
}

main().catch((e) => {
  console.error("sheets-eval selfcheck FAILED:", e);
  process.exit(1);
});
