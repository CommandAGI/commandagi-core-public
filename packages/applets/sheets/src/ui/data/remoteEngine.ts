import { remoteDataFileName } from "./transport/remoteDataFormat";
// Remote QueryEngine adapter — for `DataSourceRef { kind: "remote", engine: "http" }`. A user-given
// URL returning CSV / JSON / NDJSON / Parquet is fetched THROUGH our server route (GET
// /api/sheet/remote?url= — see app/api/sheet/remote), which side-steps CORS + guards SSRF; the bytes
// are then loaded into the SHARED DuckDB `Workbench` (the exact path the file source uses), so the
// result is fully SQL-queryable / pivotable / chartable. Workers can't open raw TCP DB sockets, so
// `http` is the only remote engine — there is no postgres/mysql/bigquery/… here (see types.ts).

import type { DataFormat, RemoteEngine as RemoteEngineId } from "@commandagi/app-sheets/types";
import { Workbench } from "@commandagi/app-data/ui/engine";
import type { QueryEngine, QueryResult, ColumnProfile, TableInfo } from "./QueryEngine";

const REMOTE_ENDPOINT = "/api/sheet/remote";

export interface RemoteConfig {
  engine: RemoteEngineId; // always "http"
  url?: string;
  table?: string;
  format?: DataFormat;
}

export class RemoteEngine implements QueryEngine {
  readonly supportsSql = true;
  readonly label: string;
  readonly defaultTable: string | null;

  private wb: Workbench | null = null;

  constructor(private readonly cfg: RemoteConfig) {
    this.label = `HTTP${cfg.table ? ` · ${cfg.table}` : cfg.url ? ` · ${hostOf(cfg.url)}` : ""}`;
    this.defaultTable = cfg.table ?? null;
  }

  private async ensure(): Promise<Workbench> {
    if (this.wb) return this.wb;
    if (!this.cfg.url) throw new Error("This remote source has no URL configured.");
    const proxied = `${REMOTE_ENDPOINT}?url=${encodeURIComponent(this.cfg.url)}`;
    const res = await fetch(proxied, { credentials: "same-origin" }).catch(() => null);
    if (!res || !res.ok) {
      const msg = await readError(res);
      throw new Error(msg ?? `Couldn't load the remote URL (${res?.status ?? "network error"}).`);
    }
    const contentType =
      res.headers.get("x-cagi-remote-content-type") ?? res.headers.get("content-type") ?? "";
    const bytes = new Uint8Array(await res.arrayBuffer());
    const name = remoteDataFileName(this.cfg.url, this.cfg.format, contentType);
    this.wb = await Workbench.open(name, bytes);
    return this.wb;
  }

  async schema(): Promise<TableInfo[]> {
    const wb = await this.ensure();
    return wb.schema();
  }
  async query(sql: string): Promise<QueryResult> {
    const wb = await this.ensure();
    const table = this.cfg.table ?? wb.defaultTable;
    const text =
      sql.trim() || (table ? `SELECT * FROM ${quoteIdent(table)} LIMIT 200` : "SELECT 1");
    return wb.query(text);
  }
  async profile(relation: string): Promise<ColumnProfile[]> {
    const wb = await this.ensure();
    const rel = relation || this.cfg.table || wb.defaultTable;
    return rel ? wb.profile(rel) : [];
  }
  async exportResult(sql: string, format: "csv" | "parquet"): Promise<Uint8Array> {
    const wb = await this.ensure();
    return wb.exportResult(sql, format);
  }
  async close(): Promise<void> {
    await this.wb?.close();
    this.wb = null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
function quoteIdent(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}
async function readError(res: Response | null): Promise<string | null> {
  if (!res) return null;
  try {
    const j = (await res.json()) as { message?: string; error?: string };
    return j.message ?? j.error ?? null;
  } catch {
    return null;
  }
}
