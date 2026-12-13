// QueryEngine — the source-agnostic interface the data/pivot/chart modes query through. The grid is
// fed by ANY source, all loaded into the shared DuckDB Workbench so SQL/pivot/chart work uniformly:
// local DuckDB over a Drive file, an HTTP/API URL fetched server-side (/api/sheet/remote), or a live
// platform surface tabularized by the API (/api/sheet/surface/:surface). One interface, three sources.

import type {
  ColumnInfo,
  QueryResult,
  ColumnProfile,
  TableInfo,
} from "@commandagi/app-data/ui/engine";

export type { ColumnInfo, QueryResult, ColumnProfile, TableInfo };

export interface QueryEngine {
  /** Human label of the backing source (shown in the UI). */
  readonly label: string;
  /** Whether this engine speaks SQL (so the SQL editor is offered) vs. a fixed projection. */
  readonly supportsSql: boolean;
  /** Default relation/table to preview first. */
  readonly defaultTable: string | null;
  /** Enumerate browseable relations (tables/views) with columns + row counts. */
  schema(): Promise<TableInfo[]>;
  /** Run a query (SQL for sql-capable engines; an ignored hint otherwise) → rows. */
  query(sql: string): Promise<QueryResult>;
  /** Column profiler over a relation (best-effort; may return [] if unsupported). */
  profile(relation: string): Promise<ColumnProfile[]>;
  /** Export the full (un-capped) result of a query as bytes. */
  exportResult?(sql: string, format: "csv" | "parquet"): Promise<Uint8Array>;
  close(): Promise<void>;
}
