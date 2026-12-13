// The picture of a workbook (docs/suggestions.md § previews): the first cells of its first grid sheet, as the grid
// shows them. A workbook in code runs in the sandbox (`workbookCode`); an .xlsx, .xls, .ods, .csv or .tsv is read by
// the editor's own importer (ui/io.ts `openFile`). Formulas are computed by the editor's engine (`computeWorkbook`) and
// each cell is displayed by the grid's pipeline (`displayValue`, then `applyFormat` for its number format).
import { runInWorker } from "@commandagi/document/code";
import { workbookCode } from "./code-source";
import { cellRef, isGrid } from "./document";
import { openFile } from "./ui/io";
import { cellKey, computeWorkbook, displayValue } from "./formula/engine";
import { applyFormat } from "./ui/format";
import type { CellValue, Workbook } from "./types";
import { drawGrid, palette, surface, type GridCell, type Picture, type PreviewContext, type PreviewFile } from "../../../appkit/workbench/picture.js";

const CODE = /\.sheet\.(tsx|jsx|py|rs)$/i;
/** The grid's columns at a tile's scale: the editor's widths (px) at its 13 px text, drawn at 11 px. */
const SCALE = 11 / 13;
const ROWS = 14, COLS = 10;

async function workbookOf(file: PreviewFile): Promise<Workbook | null> {
  if (CODE.test(file.name)) {
    const text = new TextDecoder().decode(file.bytes);
    const adapter = workbookCode(file.name.replace(CODE, "") || "Workbook", file.name);
    return adapter.declared(text.trim() ? await runInWorker({ path: file.name, source: text, inputs: {} }) : null).wb;
  }
  const opened = await openFile(file.name, file.bytes);
  return opened.kind === "grid" ? opened.wb : null;
}

export async function preview(file: PreviewFile, ctx: PreviewContext): Promise<Picture> {
  const wb = await workbookOf(file);
  const sheet = wb?.sheets.find(isGrid);
  if (!wb || !sheet) return null;
  // A fixed clock, so TODAY() and NOW() draw the same picture each time.
  const computed = computeWorkbook(wb, { now: () => new Date(Date.UTC(2026, 0, 1)) });
  const rows: GridCell[][] = [];
  for (let r = 0; r < ROWS; r++) {
    const row: GridCell[] = [];
    for (let c = 0; c < COLS; c++) {
      const ref = cellRef(r, c), cell = sheet.cells[ref];
      const comp = cell?.f ? computed.get(cellKey(sheet.name, ref)) : undefined;
      const raw: CellValue = cell?.v ?? null;
      let text = displayValue(raw, comp);
      if (cell?.fmt) text = applyFormat(text, comp ? (comp.value as CellValue) : raw, cell.fmt);
      const align = cell?.fmt?.align ?? (typeof (comp?.value ?? raw) === "number" ? "right" : "left");
      row.push({ text, ...(cell?.fmt?.bold ? { bold: true } : {}), align });
    }
    rows.push(row);
  }
  const widths = Array.from({ length: COLS }, (_, c) => (sheet.colWidths?.[c] !== undefined ? Math.round(sheet.colWidths[c]! * SCALE) : undefined));
  const s = surface(ctx.width, ctx.height);
  drawGrid(s, rows, { colors: palette(ctx.theme), widths: widths as number[], frozenRows: sheet.frozen?.rows ?? 0 });
  return s.canvas;
}
