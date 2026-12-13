// query.ts — the headless data-eval adapter: the RUNTIME-SPECIFIC half of running SQL over data
// sources on native DuckDB. The query orchestration + result shaping is shared with the browser Data
// workbench (deployments/platform/cloudflare/web-app-worker/src/editors/data, DuckDB-wasm) via @commandagi/app-sheets/query's
// `runQueryOn` — this file only does what's node-specific: open an in-memory native db, write each
// source's bytes to a temp file, register it as a view (read_csv/read_parquet/…), then delegate.
//
// Uses the classic `duckdb` Node binding (a prebuilt native addon downloaded on install). The modern
// alternative is `@duckdb/node-api`; we take the classic API for its stable callback surface. A fresh
// :memory: db per call keeps requests fully isolated (a rogue CREATE/ATTACH can't leak to the next).

import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// eslint-disable-next-line import/default -- classic duckdb is CommonJS; the default export carries Database.
import duckdb from "duckdb";
import { runQueryOn, MAX_ROWS } from "@commandagi/app-sheets/query";
import type { DuckConn, QueryResult } from "@commandagi/app-sheets/query";

export { MAX_ROWS };
export type { QueryResult };

export type SourceFormat = "csv" | "parquet" | "json" | "ndjson" | "arrow";

/** A file-backed source: raw bytes of one data file, base64-encoded. Registered via read_* over a temp file. */
export interface BytesSource {
  name: string;
  format: SourceFormat;
  bytesBase64: string;
}
/** An inline-rows source: small data passed directly (columns + row arrays). Materialized via JSON. */
export interface RowsSource {
  name: string;
  columns: { name: string; type?: string }[];
  rows: unknown[][];
}
export type QuerySource = BytesSource | RowsSource;

export interface RunQueryInput {
  sql: string;
  sources?: QuerySource[];
  /** Row cap (defaults to MAX_ROWS). */
  maxRows?: number;
}

const isRowsSource = (s: QuerySource): s is RowsSource => Array.isArray((s as RowsSource).rows);

/** DuckDB view-name safety: a source `name` becomes a SQL identifier, so restrict it hard. */
function safeName(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`invalid source name '${name}' (must match [A-Za-z_][A-Za-z0-9_]*)`);
  }
  return name;
}

/** The read_* table function + args for a given file format, over an already-written temp path. */
function readExpr(format: SourceFormat, path: string): string {
  const p = `'${path.replace(/'/g, "''")}'`;
  switch (format) {
    case "csv":
      return `read_csv_auto(${p})`;
    case "parquet":
      return `read_parquet(${p})`;
    case "json":
      return `read_json_auto(${p})`;
    case "ndjson":
      return `read_json_auto(${p}, format='newline_delimited')`;
    case "arrow":
      // Arrow IPC files are read via the native scanner. Available in recent DuckDB; if a build lacks
      // it the query fails loudly (better than a silent wrong answer).
      return `read_arrow(${p})`;
    default:
      throw new Error(`unsupported source format '${format as string}'`);
  }
}

// ── Promisified classic-duckdb surface ──────────────────────────────────────
type Db = InstanceType<typeof duckdb.Database>;
type Conn = ReturnType<Db["connect"]>;

function connRun(conn: Conn, sql: string): Promise<void> {
  return new Promise((resolve, reject) => {
    conn.run(sql, (err: Error | null) => (err ? reject(err) : resolve()));
  });
}
function connAll(conn: Conn, sql: string): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    conn.all(sql, (err: Error | null, rows: Record<string, unknown>[]) =>
      err ? reject(err) : resolve(rows ?? []),
    );
  });
}
function dbClose(db: Db): Promise<void> {
  return new Promise((resolve) => db.close(() => resolve()));
}

/**
 * Run `sql` over the given named sources in a fresh in-memory DuckDB. Each source becomes a view the
 * SQL can select `FROM <name>`; then the shared isomorphic shaper (`runQueryOn`) runs + shapes the
 * result. Temp files are always cleaned up.
 */
export async function runQuery(input: RunQueryInput): Promise<QueryResult> {
  const sql = (input.sql || "").trim();
  if (!sql) throw new Error("missing sql");
  const sources = input.sources ?? [];

  const tempDir = await mkdtemp(join(tmpdir(), "data-eval-"));
  const db: Db = new duckdb.Database(":memory:");
  const conn: Conn = db.connect();

  try {
    // Register every source as a named view over a temp file. Inline-rows sources are materialized to
    // a JSON file and read the same way, so both forms share one code path.
    for (const src of sources) {
      const view = safeName(src.name);
      let path: string;
      let expr: string;
      if (isRowsSource(src)) {
        // Reshape row-arrays → array-of-objects so read_json_auto infers columns (key order preserved).
        const cols = src.columns.map((c) => c.name);
        const objects = src.rows.map((row) => {
          const o: Record<string, unknown> = {};
          cols.forEach((name, i) => {
            o[name] = row[i] ?? null;
          });
          return o;
        });
        path = join(tempDir, `${view}.json`);
        await writeFile(path, JSON.stringify(objects));
        expr = readExpr("json", path);
      } else {
        path = join(tempDir, `${view}.${src.format === "arrow" ? "arrow" : src.format}`);
        await writeFile(path, Buffer.from(src.bytesBase64, "base64"));
        expr = readExpr(src.format, path);
      }
      await connRun(conn, `CREATE VIEW ${view} AS SELECT * FROM ${expr}`);
    }

    // Adapt the native connection to the shared minimal DuckConn interface, then delegate.
    const shared: DuckConn = { all: (q: string) => connAll(conn, q) };
    return await runQueryOn(shared, sql, { rowCap: input.maxRows ?? MAX_ROWS });
  } finally {
    await dbClose(db).catch(() => {});
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}
