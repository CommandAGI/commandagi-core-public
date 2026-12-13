// Sheet I/O — open foreign formats into a Workbook (the honesty rule: an import saves as a new `.sheet.tsx`) and
// export back. `.xlsx/.xls/.ods` use the EXISTING `xlsx` dep (values +
// basic formats → GridSheets); `.csv/.tsv` parse to a GridSheet. Columnar/DB formats (parquet/arrow/
// ndjson/json/sqlite/duckdb) DON'T load here — they open as a DataSheet (data mode) over the Drive
// file. Pure aside from `xlsx`; no DOM.

import * as XLSX from "xlsx";
import { blankGrid, blankWorkbook, cellRef } from "@commandagi/app-sheets/document";
import type { Cell, DataFormat, GridSheet, Workbook } from "@commandagi/app-sheets/types";
import { workbookToNeutral, type ResolvedLookup } from "@commandagi/app-sheets/xlsx";

export type ImportedKind =
  | { kind: "grid"; wb: Workbook; from: string } // xlsx/csv → grid sheets (import banner)
  | { kind: "data"; format: DataFormat }; // big-data / db → open as a DataSheet over the Drive file

const DATA_EXTS: Record<string, DataFormat> = {
  parquet: "parquet",
  arrow: "arrow",
  feather: "feather",
  ndjson: "ndjson",
  jsonl: "ndjson",
  avro: "avro",
  orc: "orc",
  sqlite: "sqlite",
  sqlite3: "sqlite",
  db: "sqlite",
  duckdb: "duckdb",
};

// CSVs can be enormous; over this byte threshold we open them as a queryable DataSheet instead of a
// fully-materialized grid (documented behavior).
const CSV_GRID_MAX_BYTES = 5_000_000;

export function extOf(fileName: string): string {
  return fileName.toLowerCase().split(".").pop() ?? "";
}

/** Decide how to open `fileName` given its bytes. The caller (SheetEditor) fetches the bytes. */
export async function openFile(fileName: string, bytes: ArrayBuffer): Promise<ImportedKind> {
  const ext = extOf(fileName);

  // A JSON array or object opens as a DataSheet (DuckDB read_json).
  if (ext === "json") return { kind: "data", format: "json" };

  if (ext === "xlsx" || ext === "xls" || ext === "ods" || ext === "xlsm") {
    return { kind: "grid", wb: workbookFromXlsx(bytes, fileName), from: ext.toUpperCase() };
  }

  if (ext === "csv" || ext === "tsv") {
    if (bytes.byteLength > CSV_GRID_MAX_BYTES) {
      return { kind: "data", format: ext === "tsv" ? "tsv" : "csv" };
    }
    const text = new TextDecoder().decode(bytes);
    return {
      kind: "grid",
      wb: workbookFromDelimited(text, ext === "tsv" ? "\t" : ",", fileName),
      from: ext.toUpperCase(),
    };
  }

  if (DATA_EXTS[ext]) return { kind: "data", format: DATA_EXTS[ext]! };

  // Unknown → an empty grid (an honest blank canvas); saving it writes a new `.sheet.tsx`.
  return { kind: "grid", wb: blankWorkbook(), from: ext.toUpperCase() };
}

// ── xlsx → Workbook ─────────────────────────────────────────────────────────
function workbookFromXlsx(bytes: ArrayBuffer, fileName: string): Workbook {
  const book = XLSX.read(bytes, { type: "array", cellStyles: false, cellDates: true });
  const sheets: GridSheet[] = [];
  for (const name of book.SheetNames) {
    const ws = book.Sheets[name];
    if (!ws) continue;
    const grid = blankGrid(name);
    const ref = ws["!ref"];
    let maxRow = 0;
    let maxCol = 0;
    if (ref) {
      const range = XLSX.utils.decode_range(ref);
      maxRow = range.e.r;
      maxCol = range.e.c;
      for (let r = range.s.r; r <= range.e.r; r++) {
        for (let c = range.s.c; c <= range.e.c; c++) {
          const addr = XLSX.utils.encode_cell({ r, c });
          const cell = ws[addr] as XLSX.CellObject | undefined;
          if (!cell || cell.v === undefined || cell.v === null) continue;
          const out: Cell = {};
          if (typeof cell.f === "string" && cell.f.length) {
            out.f = "=" + cell.f;
          } else if (cell.t === "n") {
            out.v = typeof cell.v === "number" ? cell.v : Number(cell.v);
          } else if (cell.t === "b") {
            out.v = !!cell.v;
          } else if (cell.t === "d" && cell.v instanceof Date) {
            out.v = cell.v.toISOString().slice(0, 10);
          } else {
            out.v = String(cell.v);
          }
          // very basic number-format passthrough
          if (cell.z && typeof cell.z === "string") out.fmt = { numFmt: cell.z };
          grid.cells[cellRef(r, c)] = out;
        }
      }
    }
    grid.rows = Math.max(grid.rows, maxRow + 5);
    grid.cols = Math.max(grid.cols, maxCol + 2);
    sheets.push(grid);
  }
  if (!sheets.length) sheets.push(blankGrid(stem(fileName)));
  return { format: "workbook", version: 1, sheets, meta: { title: stem(fileName) } };
}

// ── delimited text → Workbook ──────────────────────────────────────────────
function workbookFromDelimited(text: string, delim: string, fileName: string): Workbook {
  const rows = parseDelimited(text, delim);
  const grid = blankGrid(stem(fileName));
  let maxCols = 0;
  rows.forEach((cols, r) => {
    maxCols = Math.max(maxCols, cols.length);
    cols.forEach((raw, c) => {
      if (raw === "") return;
      const num = Number(raw);
      const isNum = raw.trim() !== "" && !Number.isNaN(num);
      grid.cells[cellRef(r, c)] = isNum ? { v: num } : { v: raw };
    });
  });
  grid.rows = Math.max(grid.rows, rows.length + 5);
  grid.cols = Math.max(grid.cols, maxCols + 2);
  return { format: "workbook", version: 1, sheets: [grid], meta: { title: stem(fileName) } };
}

/** RFC-4180-ish delimited parser (handles quoted fields + embedded delimiters/newlines). */
export function parseDelimited(text: string, delim: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const t = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (t[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// ── export ────────────────────────────────────────────────────────────────
/**
 * Export a workbook to an .xlsx ArrayBuffer with the xlsx writer, from the neutral book the headless export writes
 * too (`workbookToNeutral`): formulas with their results, number formats, a filter as its range and hidden rows, a
 * pivot table as a sheet of values.
 */
export function toXlsx(wb: Workbook, resolved?: ResolvedLookup): ArrayBuffer {
  const book = XLSX.utils.book_new();
  for (const ns of workbookToNeutral(wb, resolved).sheets) {
    const ws: XLSX.WorkSheet = {};
    let maxR = 0;
    let maxC = 0;
    for (const nc of ns.cells) {
      maxR = Math.max(maxR, nc.row);
      maxC = Math.max(maxC, nc.col);
      const addr = XLSX.utils.encode_cell({ r: nc.row, c: nc.col });
      const v = nc.value;
      if (nc.formula !== undefined) ws[addr] = { t: typeof v === "boolean" ? "b" : typeof v === "string" ? "s" : "n", v: v ?? 0, f: nc.formula };
      else if (typeof v === "number") ws[addr] = { t: "n", v };
      else if (typeof v === "boolean") ws[addr] = { t: "b", v };
      else if (v != null) ws[addr] = { t: "s", v: String(v) };
      if (ws[addr] && nc.numFmt) (ws[addr] as XLSX.CellObject).z = nc.numFmt;
    }
    ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
    if (ns.autoFilter) ws["!autofilter"] = { ref: ns.autoFilter };
    if (ns.hiddenRows?.length) {
      const rows: XLSX.RowInfo[] = [];
      for (const r of ns.hiddenRows) rows[r] = { hidden: true };
      ws["!rows"] = rows;
    }
    XLSX.utils.book_append_sheet(book, ws, ns.name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31));
  }
  if (!book.SheetNames.length)
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[""]]), "Sheet1");
  return XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
}

function stem(name: string): string {
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  return base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base || "Sheet";
}
