// The picture of a data file (docs/suggestions.md § previews): its first rows as the data editor's grid shows
// them, the column names as the header row. The rows are read by the editor's own readers (`peekRows`: DuckDB for
// Parquet, Arrow, DuckDB, CSV and JSON lines; SQLite WASM for a SQLite file's first table), at most PEEK rows.
import type { Picture, PreviewContext, PreviewFile } from "../../../appkit/workbench/picture.js";
import { drawGrid, palette, surface } from "../../../appkit/workbench/picture.js";
import { fmtCell, peekRows } from "./ui/engine";

/** More rows than a tile shows, and few enough to read at once. */
const PEEK = 20;

export async function preview(file: PreviewFile, ctx: PreviewContext): Promise<Picture> {
  const peek = await peekRows(file.name, new Uint8Array(file.bytes), PEEK);
  if (!peek || !peek.columns.length) return null;
  const numeric = peek.columns.map((_, i) => peek.rows.some((r) => typeof r[i] === "number") && peek.rows.every((r) => r[i] === null || r[i] === undefined || typeof r[i] === "number"));
  const rows = [
    peek.columns.map((c) => ({ text: c, bold: true })),
    ...peek.rows.map((r) => r.map((v, i) => ({ text: fmtCell(v), align: numeric[i] ? ("right" as const) : ("left" as const) }))),
  ];
  return drawGrid(surface(ctx.width, ctx.height), rows, { colors: palette(ctx.theme), header: true }).canvas;
}
