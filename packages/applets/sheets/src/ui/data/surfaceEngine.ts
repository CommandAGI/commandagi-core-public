// Surface QueryEngine adapter — for `DataSourceRef { kind: "surface" }`: a LIVE platform surface
// (threads / devices / snapshots / drive / notifications / marketplace / credits) tabularized as a
// queryable relation. "Surfaces of other data." The client fetches a typed { columns, rows } page from
// the per-surface route (GET /api/sheet/surface/:surface — see app/api/sheet/surface), then loads the
// rows into the SHARED DuckDB Workbench so SQL, pivot, and chart all work over a surface exactly like a
// file source. The route is the source of truth for the projection; this engine is a thin loader.

import type { PlatformSurface } from "@commandagi/app-sheets/types";
import { Workbench } from "@commandagi/app-data/ui/engine";
import type { QueryEngine, QueryResult, ColumnProfile, TableInfo } from "./QueryEngine";
import { loadRowsWorkbench } from "./rowsWorkbench";
import type { SurfacePayload } from "./surfaceShape";

const SURFACE_ENDPOINT = (s: string) => `/api/sheet/surface/${encodeURIComponent(s)}`;

export class SurfaceEngine implements QueryEngine {
  // Surfaces are fully queryable once loaded into DuckDB — SQL/pivot/chart all work.
  readonly supportsSql = true;
  readonly label: string;
  readonly defaultTable: string;

  private wb: Workbench | null = null;

  constructor(
    private readonly surface: PlatformSurface,
    private readonly params?: Record<string, unknown>,
  ) {
    this.label = `Surface · ${surface}`;
    this.defaultTable = surface;
  }

  private async ensure(): Promise<Workbench> {
    if (this.wb) return this.wb;
    const url = new URL(SURFACE_ENDPOINT(this.surface), window.location.origin);
    for (const [k, v] of Object.entries(this.params ?? {})) url.searchParams.set(k, String(v));
    const res = await fetch(url.toString(), { credentials: "same-origin" }).catch(() => null);
    if (!res || !res.ok) {
      const msg = await readError(res);
      throw new Error(
        msg ?? `Couldn't load the "${this.surface}" surface (${res?.status ?? "network error"}).`,
      );
    }
    const payload = (await res.json()) as SurfacePayload;
    this.wb = await loadRowsWorkbench(this.surface, payload);
    return this.wb;
  }

  async schema(): Promise<TableInfo[]> {
    const wb = await this.ensure();
    return wb.schema();
  }
  async query(sql: string): Promise<QueryResult> {
    const wb = await this.ensure();
    const text = sql.trim() || `SELECT * FROM ${quoteIdent(this.defaultTable)}`;
    return wb.query(text);
  }
  async profile(relation: string): Promise<ColumnProfile[]> {
    const wb = await this.ensure();
    return wb.profile(relation || this.defaultTable);
  }
  async exportResult(sql: string, format: "csv" | "parquet"): Promise<Uint8Array> {
    const wb = await this.ensure();
    return wb.exportResult(sql.trim() || `SELECT * FROM ${quoteIdent(this.defaultTable)}`, format);
  }
  async close(): Promise<void> {
    await this.wb?.close();
    this.wb = null;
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
