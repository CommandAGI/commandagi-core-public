// Shared wire shape for the surface + remote tabularizer routes (server-safe — no DOM/React). The
// route handlers (deployments/platform/cloudflare/web-app-worker/src/app/api/sheet/**) produce a SurfacePayload; the client engines consume
// it. ColumnType is a DuckDB-ish type tag so the grid + DuckDB get correct typing when rows are loaded.

export type ColumnType = "VARCHAR" | "BIGINT" | "DOUBLE" | "BOOLEAN" | "TIMESTAMP";

export interface SurfaceColumn {
  name: string;
  type: ColumnType;
}

export type SurfaceCell = string | number | boolean | null;

export interface SurfacePayload {
  columns: SurfaceColumn[];
  rows: Record<string, SurfaceCell>[];
}
