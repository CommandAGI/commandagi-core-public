// Sheet document — pure helpers over the Workbook model (no DOM/React): creation, A1 ⇄ (row,col)
// reference math, range expansion, and the dependency-graph primitives the first-party formula engine
// builds on. Kept pure so agents (deployments/platform/cloudflare/api-worker) can read/mutate workbooks server-side and the formula
// engine can be unit-tested without a browser.

import { nanoid } from "nanoid";
import type { Cell, DataSheet, GridSheet, Sheet, SheetId, Workbook } from "./types";

export const sheetId = (): SheetId => `sh_${nanoid(8)}`;

export const DEFAULT_ROWS = 200;
export const DEFAULT_COLS = 26;

export function blankGrid(name = "Sheet 1", rows = DEFAULT_ROWS, cols = DEFAULT_COLS): GridSheet {
  return { id: sheetId(), name, kind: "grid", rows, cols, cells: {} };
}

export function blankWorkbook(): Workbook {
  return { format: "workbook", version: 1, sheets: [blankGrid()] };
}

export function isWorkbook(v: unknown): v is Workbook {
  return (
    !!v &&
    typeof v === "object" &&
    (v as { format?: unknown }).format === "workbook" &&
    Array.isArray((v as { sheets?: unknown }).sheets)
  );
}

// ── A1 reference math ─────────────────────────────────────────────────────────
/** 0-based column index → letters ("A", "Z", "AA", …). */
export function colName(col: number): string {
  let s = "";
  let n = col;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** Letters → 0-based column index. */
export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export const cellRef = (row: number, col: number): string => `${colName(col)}${row + 1}`;

/** Parse an A1 ref into 0-based {row, col}; null if malformed. */
export function parseRef(ref: string): { row: number; col: number } | null {
  const m = /^\$?([A-Za-z]+)\$?(\d+)$/.exec(ref.trim());
  if (!m) return null;
  return { col: colIndex(m[1]!), row: parseInt(m[2]!, 10) - 1 };
}

/** Expand "A1:B3" into the ordered list of A1 refs it covers; null if not a range. */
export function expandRange(range: string): string[] | null {
  const [a, b] = range.split(":");
  if (!a || !b) return null;
  const pa = parseRef(a);
  const pb = parseRef(b);
  if (!pa || !pb) return null;
  const out: string[] = [];
  const [r0, r1] = [Math.min(pa.row, pb.row), Math.max(pa.row, pb.row)];
  const [c0, c1] = [Math.min(pa.col, pb.col), Math.max(pa.col, pb.col)];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(cellRef(r, c));
  return out;
}

export function getCell(sheet: GridSheet, ref: string): Cell | undefined {
  return sheet.cells[ref];
}

export function findSheet(wb: Workbook, id: SheetId): Sheet | undefined {
  return wb.sheets.find((s) => s.id === id);
}

export const isGrid = (s: Sheet): s is GridSheet => s.kind === "grid";
export const isData = (s: Sheet): s is DataSheet => s.kind === "data";
