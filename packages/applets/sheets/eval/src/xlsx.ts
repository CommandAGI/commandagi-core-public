// xlsx.ts — the headless sheets-eval XLSX adapter: the RUNTIME-SPECIFIC half of the workbook ⇄ XLSX
// round-trip. The workbook cell model ⇄ neutral-grid mapping is the shared isomorphic core
// (@commandagi/app-sheets's workbookToNeutral / neutralToWorkbook); this file only does what's
// exceljs-specific: read an XLSX buffer into that neutral shape, and write the neutral shape back out
// to a real XLSX (styles + cached formula results). exceljs is a pure-JS reader/writer — no native
// addon — but it's the mature, spec-faithful engine for XLSX I/O at scale (streaming-capable), which is
// exactly the native tail the in-Worker SheetJS path doesn't cover.

import ExcelJS from "exceljs";
import {
  workbookToNeutral,
  neutralToWorkbook,
  resolvedLookup,
  type NeutralBook,
  type NeutralCell,
  type CellValue,
} from "@commandagi/app-sheets";
import type { Workbook } from "@commandagi/app-sheets";

// ── export: Workbook → XLSX bytes ─────────────────────────────────────
/**
 * Is this a formula-result error placeholder like "#DIV/0!" / "#N/A" / "#NAME?"?
 *
 * Takes `undefined` too, because a neutral cell's `value` is optional (a formula cell that has never
 * been recalculated has no cached result) and an ABSENT value is simply not an error code — the
 * `typeof v === "string"` guard already says so. Widening the parameter is what lets the call site
 * stay a single expression under `strictNullChecks`.
 */
function isErrorCode(v: CellValue | undefined): v is string {
  return typeof v === "string" && /^#([A-Z0-9/]+[!?]|N\/A)$/.test(v);
}

/**
 * Serialize a workbook to XLSX bytes. Grid sheets export (data sheets are query views, not a
 * materialized grid). Formulas are written as real XLSX formulas with a CACHED result (from the shared
 * recalc engine) so the file shows values immediately in any spreadsheet app; number formats + basic
 * font/alignment carry through. A filter is its range and hidden rows, a pivot table a sheet of its values, and
 * charts are left out (`workbookToNeutral`).
 */
export async function exportXlsx(workbook: Workbook, opts: { now?: string } = {}): Promise<Buffer> {
  const nowDate = opts.now ? new Date(opts.now) : undefined;
  const resolved = resolvedLookup(workbook, nowDate ? { now: () => nowDate } : {});
  const neutral: NeutralBook = workbookToNeutral(workbook, resolved);

  const wb = new ExcelJS.Workbook();
  wb.creator = "commandagi-sheets-eval";
  wb.created = new Date();
  if (neutral.title) wb.title = neutral.title;

  for (const ns of neutral.sheets) {
    // exceljs rejects some characters + a 31-char limit in sheet names; sanitize like the browser export.
    const ws = wb.addWorksheet(sanitizeSheetName(ns.name), { properties: {} });
    for (const nc of ns.cells) {
      const cell = ws.getCell(nc.row + 1, nc.col + 1); // exceljs is 1-based
      if (nc.formula) {
        const result = nc.value;
        cell.value = {
          formula: nc.formula,
          result: isErrorCode(result) ? { error: result } : (result ?? 0),
        } as ExcelJS.CellValue;
      } else if (nc.value !== undefined && nc.value !== null) {
        cell.value = nc.value as ExcelJS.CellValue;
      }
      if (nc.numFmt) cell.numFmt = nc.numFmt;
      if (nc.bold || nc.italic)
        cell.font = { ...(nc.bold ? { bold: true } : {}), ...(nc.italic ? { italic: true } : {}) };
      if (nc.align) cell.alignment = { horizontal: nc.align };
    }
    // A sheet's filter: the range Excel shows the filter buttons on, and the rows it hides now. Its tests are not
    // written (the neutral book holds none): Excel shows the same rows, and offers the filter to set again.
    if (ns.autoFilter) ws.autoFilter = ns.autoFilter;
    for (const r of ns.hiddenRows ?? []) ws.getRow(r + 1).hidden = true;
  }
  // exceljs must have at least one worksheet.
  if (wb.worksheets.length === 0) wb.addWorksheet("Sheet1");
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

function sanitizeSheetName(name: string): string {
  const clean = (name || "Sheet").replace(/[\\/?*[\]:]/g, " ").trim() || "Sheet";
  return clean.slice(0, 31);
}

// ── import: XLSX bytes → Workbook ─────────────────────────────────────
/** Coerce an exceljs cell value to the neutral CellValue scalar (+ optional formula). */
function readCell(value: ExcelJS.CellValue): { value?: CellValue; formula?: string } {
  if (value === null || value === undefined) return {};
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "string")
    return { value };
  if (value instanceof Date) return { value: value.toISOString().slice(0, 10) };
  const obj = value as unknown as Record<string, unknown>;
  // formula / shared-formula cell → keep formula + its cached result as the display value.
  if (typeof obj.formula === "string" || typeof obj.sharedFormula === "string") {
    const formula = (obj.formula ?? obj.sharedFormula) as string;
    const res = obj.result;
    return { formula, value: coerceResult(res) };
  }
  if (obj.error) return { value: String(obj.error) };
  if (Array.isArray(obj.richText))
    return { value: (obj.richText as { text?: string }[]).map((r) => r.text ?? "").join("") };
  if (typeof obj.text === "string") return { value: obj.text }; // hyperlink { text, hyperlink }
  if (typeof obj.result !== "undefined") return { value: coerceResult(obj.result) };
  return {};
}
function coerceResult(res: unknown): CellValue {
  if (res === null || res === undefined) return null;
  if (typeof res === "number" || typeof res === "boolean" || typeof res === "string") return res;
  if (res instanceof Date) return res.toISOString().slice(0, 10);
  const obj = res as Record<string, unknown>;
  if (obj.error) return String(obj.error);
  return null;
}

/** Parse XLSX bytes into a Workbook (grid sheets), preserving formulas, values, number
 *  formats, and basic font/alignment. */
export async function importXlsx(bytes: ArrayBuffer | Buffer): Promise<Workbook> {
  const wb = new ExcelJS.Workbook();
  const buf = bytes instanceof Buffer ? bytes : Buffer.from(bytes as ArrayBuffer);
  await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);

  const neutral: NeutralBook = {
    sheets: [],
    title: typeof wb.title === "string" ? wb.title : undefined,
  };
  wb.eachSheet((ws) => {
    const cells: NeutralCell[] = [];
    let maxR = 0;
    let maxC = 0;
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        const r = rowNumber - 1;
        const c = colNumber - 1;
        const parsed = readCell(cell.value);
        if (parsed.value === undefined && !parsed.formula) return;
        const nc: NeutralCell = { row: r, col: c };
        if (parsed.formula) nc.formula = parsed.formula;
        if (parsed.value !== undefined) nc.value = parsed.value;
        const numFmt = cell.numFmt;
        if (numFmt && numFmt !== "General") nc.numFmt = numFmt;
        const font = cell.font;
        if (font?.bold) nc.bold = true;
        if (font?.italic) nc.italic = true;
        const horiz = cell.alignment?.horizontal;
        if (horiz === "left" || horiz === "center" || horiz === "right") nc.align = horiz;
        cells.push(nc);
        maxR = Math.max(maxR, r);
        maxC = Math.max(maxC, c);
      });
    });
    neutral.sheets.push({ name: ws.name, rows: maxR + 1, cols: maxC + 1, cells });
  });

  return neutralToWorkbook(neutral);
}
