// Isomorphic SQL-query orchestration for the Sheet data model — the ONE place that runs a query and
// shapes its result, shared by BOTH DuckDB runtimes: DuckDB-wasm in the browser Data workbench
// (deployments/platform/cloudflare/web-app-worker/src/editors/data) and native DuckDB in the headless service (packages/applets/data/eval). Pure:
// no fs, no node/browser globals beyond `btoa` (universal since Node 16) — everything runtime-specific
// (opening a db, writing source bytes to temp files, read_csv/read_parquet registration) stays in the
// caller/adapter. This module only prepares → runs → shapes → caps, so both runtimes return an
// identical, JSON-safe { columns, rows, rowCount, truncated }.

/** One result row as DuckDB returns it: a plain object keyed by column name. */
export type QueryRow = Record<string, unknown>;

/**
 * The minimal DuckDB-connection surface this module needs — the smallest interface both `duckdb`
 * (node) and `@duckdb/duckdb-wasm` connections can satisfy via a thin wrapper. `all(sql)` runs a
 * statement and returns every row as an object. Source registration is NOT here (it's runtime-specific
 * fs work); the adapter registers sources as views/tables before calling `runQueryOn`.
 */
export interface DuckConn {
  all(sql: string): Promise<QueryRow[]>;
}

export interface QueryColumn {
  name: string;
  type: string;
}

export interface QueryResult {
  columns: QueryColumn[];
  rows: unknown[][];
  rowCount: number;
  truncated: boolean;
}

export interface RunQueryOpts {
  /** Row cap; one extra row is fetched to detect truncation. Defaults to MAX_ROWS. */
  rowCap?: number;
}

export const MAX_ROWS = 10000;

/** Portable byte→base64 (no node Buffer): keeps the shaper runnable in the browser too. */
function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

/** Make a DuckDB/native value JSON-safe: BigInt → number|string, Date → ISO, bytes → base64. */
export function sanitizeValue(v: unknown): unknown {
  if (typeof v === "bigint") {
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(v)
      : v.toString();
  }
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return bytesToBase64(v);
  return v;
}

/**
 * Run `sql` on an already-prepared connection (all referenced sources registered as views/tables) and
 * shape the result: typed columns from DuckDB's `DESCRIBE`, rows as arrays aligned to those columns,
 * capped at `rowCap` with a `truncated` flag. This is the isomorphic core — identical output whether
 * the connection is wasm-backed (browser) or native (service).
 */
export async function runQueryOn(
  conn: DuckConn,
  sql: string,
  opts: RunQueryOpts = {},
): Promise<QueryResult> {
  const clean = (sql || "").trim();
  if (!clean) throw new Error("missing sql");
  const cap = Math.max(1, Math.min(opts.rowCap ?? MAX_ROWS, MAX_ROWS));

  // Column names + DuckDB types, without materializing data (DESCRIBE plans but doesn't run the body).
  const described = await conn.all(`DESCRIBE (${clean})`);
  const columns: QueryColumn[] = described.map((r) => ({
    name: String(r.column_name ?? r.name ?? ""),
    type: String(r.column_type ?? r.type ?? ""),
  }));

  // Fetch cap+1 rows to detect truncation, then slice back to the cap.
  const raw = await conn.all(`SELECT * FROM (${clean}) AS __data_eval LIMIT ${cap + 1}`);
  const truncated = raw.length > cap;
  const kept = truncated ? raw.slice(0, cap) : raw;

  // Row arrays follow DESCRIBE's projection order; fall back to first-row keys if DESCRIBE was empty.
  const order = columns.length ? columns.map((c) => c.name) : Object.keys(kept[0] ?? {});
  if (!columns.length && kept[0]) {
    for (const name of order) columns.push({ name, type: "" });
  }
  const rows = kept.map((r) => order.map((name) => sanitizeValue(r[name])));

  return { columns, rows, rowCount: rows.length, truncated };
}
