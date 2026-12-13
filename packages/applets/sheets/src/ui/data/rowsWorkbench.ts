// rowsWorkbench — load an in-memory { columns, rows } payload (from a surface or an HTTP-JSON remote)
// into the SHARED DuckDB `Workbench` as a real, named relation, so SQL / pivot / chart / profile all
// work over it exactly like a file source. We serialize to newline-delimited JSON and register it with
// DuckDB's `read_json_auto` — the same reader the file source uses for .ndjson — keeping ONE code path.
// To pin column ORDER + correct types even for all-null columns, we re-project with explicit casts.

import { Workbench } from "@commandagi/app-data/ui/engine";
import type { ColumnType, SurfacePayload } from "./surfaceShape";

/** Map our wire ColumnType → a DuckDB cast target. */
function castType(t: ColumnType): string {
  switch (t) {
    case "BIGINT":
      return "BIGINT";
    case "DOUBLE":
      return "DOUBLE";
    case "BOOLEAN":
      return "BOOLEAN";
    case "TIMESTAMP":
      return "TIMESTAMP";
    case "VARCHAR":
    default:
      return "VARCHAR";
  }
}

function quoteIdent(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * Build a Workbench whose default relation is `relationName`, populated from `payload`. The raw rows
 * land in a hidden `_<relation>_raw` view (auto-typed JSON), then we CREATE a typed VIEW that casts
 * each column to its declared type and orders columns as the payload declared them.
 */
export async function loadRowsWorkbench(
  relationName: string,
  payload: SurfacePayload,
): Promise<Workbench> {
  // read_json_auto needs at least one object to infer columns — for an empty payload, emit a single
  // all-null row matching the declared columns, then filter it out via WHERE 1=0 in the typed view.
  const sample =
    payload.rows.length > 0
      ? payload.rows
      : [Object.fromEntries(payload.columns.map((c) => [c.name, null]))];

  const ndjson = sample.map((r) => JSON.stringify(r)).join("\n");
  const bytes = new TextEncoder().encode(ndjson);

  // Open via the shared loader (registers under a stable view derived from the file stem).
  const wb = await Workbench.open(`${sanitize(relationName)}_raw.ndjson`, bytes);
  const rawView = wb.defaultTable;
  if (!rawView) return wb;

  // Re-project into the public relation with explicit casts + declared column order.
  const projection = payload.columns
    .map((c) => `CAST(${quoteIdent(c.name)} AS ${castType(c.type)}) AS ${quoteIdent(c.name)}`)
    .join(", ");
  const wherePopulated = payload.rows.length > 0 ? "" : " WHERE 1 = 0"; // drop the synthetic null row
  await wb.conn.query(
    `CREATE OR REPLACE VIEW ${quoteIdent(relationName)} AS SELECT ${projection} FROM ${quoteIdent(rawView)}${wherePopulated};`,
  );
  // Hide the raw view from the schema browser by dropping it (the typed view supersedes it).
  if (rawView !== relationName) {
    await wb.conn.query(`DROP VIEW IF EXISTS ${quoteIdent(rawView)};`).catch(() => {});
  }
  return wb;
}

function sanitize(s: string): string {
  return s.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1") || "data";
}
