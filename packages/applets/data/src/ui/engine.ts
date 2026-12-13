// engine.ts — the data layer for the Data workbench: register the primary file into DuckDB, build a
// browseable schema, run SQL, profile columns, and export results. Everything pushes work down to
// DuckDB (cheap, columnar, vectorized) and only materializes the rows the grid actually shows.

/// <reference path="./lz4js.d.ts" />
// (The reference carries lz4js's types to every package that compiles this file: the sheets app imports it.)
import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { CompressionType, compressionRegistry, tableFromIPC, tableToIPC } from "apache-arrow";
import { decompress as zstdDecompress } from "fzstd";
import { decompress as lz4Decompress } from "lz4js";
import { getDuckDb, runQuery, type ArrowTable } from "./duck";
import { loadSqlite, readSqliteTables, tableCopyStatements, type SqliteSkipped } from "./sqliteImport";

export type DataKind =
  | "parquet"
  | "arrow"
  | "csv"
  | "json"
  | "ndjson"
  | "sqlite"
  | "duckdb"
  | "unknown";

export interface ColumnInfo {
  name: string;
  type: string;
}
export interface TableInfo {
  /** The relation as a person reads it: its name in `main`, else `<schema>.<name>` (a `.duckdb` file's other schemas). */
  name: string;
  /** How SQL names it: quoted, and qualified by its schema when that is not `main`. */
  ref: string;
  /** "BASE TABLE" | "VIEW" | a friendly origin label. */
  kind: string;
  columns: ColumnInfo[];
  rowCount: number | null;
}

export interface QueryResult {
  columns: ColumnInfo[];
  /** Materialized rows (already capped by the caller's LIMIT). */
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  /** Wall-clock ms for the query. */
  ms: number;
  /** True when the result was capped by an auto-applied LIMIT (more rows exist). */
  truncated: boolean;
}

/**
 * Files opened so far in this page. The page has one DuckDB for every editor, so each opened file gets a catalog
 * (`file_<n>`) and a registered name (`file-<n>.<ext>`) of its own. Its relations live in that catalog and its
 * connection uses it: two files with one name, open side by side, do not share a view, and neither lists the other's
 * tables.
 */
let opened = 0;

export function dataKindOf(fileName: string): DataKind {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (ext === "parquet") return "parquet";
  if (ext === "arrow" || ext === "feather") return "arrow";
  if (ext === "csv" || ext === "tsv") return "csv";
  if (ext === "json") return "json";
  if (ext === "ndjson" || ext === "jsonl") return "ndjson";
  if (ext === "sqlite" || ext === "sqlite3" || ext === "db") return "sqlite";
  if (ext === "duckdb") return "duckdb";
  // avro/orc aren't natively readable by duckdb-wasm; treat as unknown (honest degrade in UI).
  return "unknown";
}

/** A handle onto an opened dataset: a DuckDB connection plus the discovered schema. */
export class Workbench {
  private constructor(
    readonly db: AsyncDuckDB,
    readonly conn: AsyncDuckDBConnection,
    readonly kind: DataKind,
    /** The default table/view name to preview first (the registered file or a sqlite table). */
    readonly defaultTable: string | null,
    /** SQLite tables SQLite WASM could not read (a virtual table whose module it lacks), with its reason. */
    readonly skippedTables: SqliteSkipped[] = [],
    /** The catalog that holds this file's relations (null: a kind the page cannot read has none). */
    private readonly catalog: string | null = null,
    /** The name the file is registered under in DuckDB's file system (null: it was not registered). */
    private readonly registered: string | null = null,
  ) {}

  /** Each listed relation's schema and table, by the name the editor shows (`schema()` fills it). */
  private readonly relations = new Map<string, Relation>();

  /** A SQLite file is a copy in DuckDB: nothing done here is written back to the file. */
  get readOnlyCopy(): boolean {
    return this.kind === "sqlite";
  }

  /**
   * Open a dataset in a catalog of its own. A columnar or text file is registered into DuckDB and shown as a view
   * named after its stem; an Arrow file is inserted as a table of that name; a SQLite file is opened by SQLite WASM
   * and its tables copied in (sqliteImport.ts); a native DuckDB file is itself the catalog, attached read-only.
   */
  static async open(fileName: string, bytes: Uint8Array): Promise<Workbench> {
    const db = await getDuckDb();
    const kind = dataKindOf(fileName);
    const conn = await db.connect();
    // Nothing to make a relation of: the editor says so.
    if (kind === "unknown") return new Workbench(db, conn, kind, null);

    const n = ++opened;
    const catalog = `file_${n}`;
    // An Arrow file is inserted from its bytes (registerFileBuffer transfers the buffer away), and SQLite WASM reads
    // a SQLite file's bytes itself: neither is registered.
    const registered = kind === "arrow" || kind === "sqlite" ? null : `file-${n}.${fileName.toLowerCase().split(".").pop() ?? "dat"}`;
    // Read the SQLite file before touching DuckDB, so a file SQLite refuses fails with SQLite's reason.
    const copied = kind === "sqlite" ? readSqliteTables(await loadSqlite(process.env.NEXT_PUBLIC_EDITOR_WASM_BASE), bytes) : null;
    if (registered) await db.registerFileBuffer(registered, bytes);
    for (const statement of catalogStatements(kind, catalog, registered)) await conn.query(statement);

    let defaultTable: string | null;
    if (kind === "sqlite" || kind === "duckdb") {
      for (const table of copied?.tables ?? [])
        for (const statement of tableCopyStatements(table)) await conn.query(statement);
      defaultTable = (await runQuery(conn, `${relationsSql(catalog)} LIMIT 1`)).toArray().map((row) => relationOf(row).name)[0] ?? null;
    } else {
      // The file's stem: SQL that names it stays readable.
      defaultTable = sanitizeIdent(stem(fileName)) || "data";
      if (kind === "arrow") await insertArrowIpc(conn, bytes, defaultTable);
      else await conn.query(`CREATE VIEW ${quoteIdent(defaultTable)} AS SELECT * FROM ${readerFor(kind, registered!)};`);
    }
    return new Workbench(db, conn, kind, defaultTable, copied?.skipped ?? [], catalog, registered);
  }

  /** Enumerate tables + views with their columns and row counts (cheap COUNT(*) per relation). */
  async schema(): Promise<TableInfo[]> {
    if (!this.catalog) return [];
    // This file's catalog only: the other files open in the page have theirs.
    const t = await runQuery(this.conn, relationsSql(this.catalog));
    const tables = t.toArray().map(relationOf);
    this.relations.clear();
    for (const tbl of tables) this.relations.set(tbl.name, tbl);

    const out: TableInfo[] = [];
    for (const tbl of tables) {
      const colsT = await runQuery(this.conn, columnsSql(this.catalog, tbl));
      const columns: ColumnInfo[] = colsT.toArray().map((r) => ({
        name: String(r.column_name),
        type: String(r.data_type),
      }));
      let rowCount: number | null = null;
      try {
        const c = await runQuery(this.conn, `SELECT COUNT(*) AS n FROM ${tbl.ref}`);
        rowCount = Number((c.toArray()[0] as { n: unknown })?.n ?? 0);
      } catch {
        rowCount = null;
      }
      out.push({
        name: tbl.name,
        ref: tbl.ref,
        kind: tbl.type === "VIEW" ? "VIEW" : "TABLE",
        columns,
        rowCount,
      });
    }
    return out;
  }

  /** Run arbitrary SQL. Auto-applies a LIMIT to bare SELECTs so the grid never tries to draw millions. */
  async query(sql: string, autoLimit = 5000): Promise<QueryResult> {
    const bounded = boundedQuerySql(sql, autoLimit);
    const wrap = bounded.wrapped;
    const finalSql = bounded.sql;
    const limit = bounded.limit;

    const t0 = performance.now();
    const at = await runQuery(this.conn, finalSql);
    const ms = performance.now() - t0;

    const columns = at.schema.fields.map((f) => ({ name: f.name, type: f.type.toString() }));
    let rows = arrowToRows(at);
    let truncated = false;
    if (wrap && rows.length > limit) {
      rows = rows.slice(0, limit);
      truncated = true;
    }
    return { columns, rows, rowCount: rows.length, ms, truncated };
  }

  /** Profile one relation's columns with a single pushdown aggregate query per column class. */
  async profile(relation: string, limit = 40): Promise<ColumnProfile[]> {
    const rel = this.relations.get(relation) ?? relationOf({ table_schema: "main", table_name: relation, table_type: "" });
    const colsT = await runQuery(this.conn, `${columnsSql(this.catalog ?? "", rel)} LIMIT ${limit}`);
    const cols = colsT
      .toArray()
      .map((r) => ({ name: String(r.column_name), type: String(r.data_type) }));
    if (cols.length === 0) return [];

    const total = Number(
      (await runQuery(this.conn, `SELECT COUNT(*) AS n FROM ${rel.ref}`)).toArray()[0]
        ?.n ?? 0,
    );

    const profiles: ColumnProfile[] = [];
    for (const c of cols) {
      const id = quoteIdent(c.name);
      const numeric = isNumeric(c.type);
      const aggs = [
        `COUNT(*) - COUNT(${id}) AS nulls`,
        `COUNT(DISTINCT ${id}) AS distinct_n`,
        numeric ? `MIN(${id})::DOUBLE AS min_v` : `MIN(${id}::VARCHAR) AS min_v`,
        numeric ? `MAX(${id})::DOUBLE AS max_v` : `MAX(${id}::VARCHAR) AS max_v`,
        numeric ? `AVG(${id})::DOUBLE AS mean_v` : `NULL AS mean_v`,
      ].join(", ");
      let stats: Record<string, unknown> = {};
      try {
        stats =
          (await runQuery(this.conn, `SELECT ${aggs} FROM ${rel.ref}`)).toArray()[0] ??
          {};
      } catch {
        stats = {};
      }
      // Top values (cheap GROUP BY … ORDER BY count). Skip for very wide/blob types.
      let top: Array<{ value: string; count: number }> = [];
      try {
        const topT = await runQuery(
          this.conn,
          `SELECT ${id} AS v, COUNT(*) AS c FROM ${rel.ref}
            WHERE ${id} IS NOT NULL GROUP BY 1 ORDER BY c DESC LIMIT 5`,
        );
        top = topT.toArray().map((r) => ({ value: fmtCell(r.v), count: Number(r.c) }));
      } catch {
        top = [];
      }
      const nulls = Number(stats.nulls ?? 0);
      profiles.push({
        name: c.name,
        type: c.type,
        numeric,
        total,
        nulls,
        nullPct: total ? nulls / total : 0,
        distinct: Number(stats.distinct_n ?? 0),
        min: stats.min_v ?? null,
        max: stats.max_v ?? null,
        mean: numeric ? ((stats.mean_v as number | null) ?? null) : null,
        top,
      });
    }
    return profiles;
  }

  /** Export a query's full result (no auto-limit) as CSV or Parquet bytes via DuckDB COPY. */
  async exportResult(sql: string, format: "csv" | "parquet"): Promise<Uint8Array> {
    const trimmed = sql.trim().replace(/;+\s*$/, "");
    const outName = `export_${Date.now()}.${format}`;
    const opts = format === "csv" ? "(FORMAT CSV, HEADER)" : "(FORMAT PARQUET)";
    await this.conn.query(`COPY (${trimmed}) TO '${outName}' ${opts};`);
    const buf = await this.db.copyFileToBuffer(outName);
    await this.db.dropFile(outName).catch(() => {});
    return buf;
  }

  /** Close the connection, then remove the file's catalog and its registered bytes: nothing of it stays in the page's DuckDB. */
  async close() {
    await this.conn.close().catch(() => {});
    if (this.catalog) {
      const conn = await this.db.connect();
      await conn.query(`DETACH ${this.catalog};`).catch(() => {});
      await conn.close().catch(() => {});
    }
    if (this.registered) await this.db.dropFile(this.registered).catch(() => {});
  }
}

/** The first rows of a file, as the editor's grid would show them: its column names and up to `limit` rows. */
export interface Peek {
  /** The table or view shown (a database's first table; a file's stem). */
  table: string;
  columns: string[];
  rows: unknown[][];
}

/**
 * The first `limit` rows of the relation the editor opens a data file on: the file opened as the editor opens it
 * (`Workbench.open`, in a catalog of its own), read and closed. A SQLite file is read by SQLite WASM alone, `limit`
 * rows of each table: the editor copies every row into DuckDB, which a picture must not. null: a kind the page cannot
 * read, or a database with no relation.
 */
export async function peekRows(fileName: string, bytes: Uint8Array, limit = 20): Promise<Peek | null> {
  if (dataKindOf(fileName) === "sqlite") {
    const { tables } = readSqliteTables(await loadSqlite(process.env.NEXT_PUBLIC_EDITOR_WASM_BASE), bytes, { limit });
    // The editor's first relation: a copied SQLite view is a table in DuckDB too, so the first by name.
    const first = [...tables].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))[0];
    return first ? { table: first.name, columns: first.columns.map((c) => c.name), rows: first.rows.map((r) => r.map((v) => coerce(v))) } : null;
  }
  const wb = await Workbench.open(fileName, bytes);
  try {
    if (!wb.defaultTable) return null;
    const t = await runQuery(wb.conn, `SELECT * FROM ${quoteIdent(wb.defaultTable)} LIMIT ${limit}`);
    const columns = t.schema.fields.map((f) => f.name);
    return { table: wb.defaultTable, columns, rows: arrowToRows(t).map((r) => columns.map((c) => r[c])) };
  } finally {
    await wb.close();
  }
}

export interface ColumnProfile {
  name: string;
  type: string;
  numeric: boolean;
  total: number;
  nulls: number;
  nullPct: number;
  distinct: number;
  min: unknown;
  max: unknown;
  mean: number | null;
  top: Array<{ value: string; count: number }>;
}

// An Arrow file's record batches may be compressed: PyArrow writes Feather v2 with LZ4 frames unless told otherwise,
// and ZSTD is the other codec the format names. Apache Arrow's reader takes the codecs it is given.
compressionRegistry.set(CompressionType.LZ4_FRAME, { decode: (data) => Uint8Array.from(lz4Decompress(data)) });
compressionRegistry.set(CompressionType.ZSTD, { decode: (data) => zstdDecompress(data) });

/**
 * Native Arrow/Feather ingestion kept as a small seam so the advertised format path is testable without booting a
 * browser Worker. An `.arrow` or `.feather` file is usually the IPC FILE container (magic, batches, footer);
 * DuckDB-WASM takes the IPC STREAM container, and read a file as an empty table. Apache Arrow reads either (and
 * decompresses its batches) and writes an uncompressed stream, as DuckDB-WASM's own `insertArrowTable` does.
 */
export async function insertArrowIpc(
  conn: Pick<AsyncDuckDBConnection, "insertArrowFromIPCStream">,
  bytes: Uint8Array,
  tableName: string,
): Promise<void> {
  await conn.insertArrowFromIPCStream(tableToIPC(tableFromIPC(bytes), "stream"), { name: tableName, create: true });
}

/**
 * The statements that make `catalog` and make it the connection's own. A native DuckDB file is the catalog, attached
 * read-only. Every other kind gets an empty in-memory catalog for its view, its Arrow table or its copied SQLite
 * tables (DuckDB-WASM's sqlite extension cannot read the file: duckdb/duckdb-wasm#1972, so it is never loaded).
 */
export function catalogStatements(kind: DataKind, catalog: string, registered: string | null): string[] {
  const what = kind === "duckdb" ? `'${escapeLit(registered ?? "")}' AS ${catalog} (READ_ONLY)` : `':memory:' AS ${catalog}`;
  return [`ATTACH ${what};`, `USE ${catalog};`];
}

/** The relations of `catalog` in the order the editor lists them: views, then tables; `main` first, then by name. */
const relationsSql = (catalog: string) =>
  `SELECT table_schema, table_name, table_type
     FROM information_schema.tables
    WHERE table_catalog = '${catalog}'
      AND table_schema NOT IN ('information_schema','pg_catalog')
    ORDER BY table_type DESC, table_schema <> 'main', table_schema, table_name`;

/** A relation of a file's catalog: its schema and table, the name the editor shows, how SQL names it. */
export interface Relation {
  schema: string;
  table: string;
  name: string;
  ref: string;
  type: string;
}

/**
 * A row of `relationsSql` as a relation. A table in `main` is named and referred to by its name alone (the catalog is
 * the connection's own); one in another schema (a `.duckdb` file's) by `<schema>.<name>`, so its rows are read.
 */
export function relationOf(row: { table_schema?: unknown; table_name?: unknown; table_type?: unknown }): Relation {
  const schema = String(row.table_schema ?? "main"), table = String(row.table_name);
  const own = schema === "main";
  return {
    schema,
    table,
    name: own ? table : `${schema}.${table}`,
    ref: own ? quoteIdent(table) : `${quoteIdent(schema)}.${quoteIdent(table)}`,
    type: String(row.table_type ?? ""),
  };
}

const columnsSql = (catalog: string, rel: Relation) =>
  `SELECT column_name, data_type FROM information_schema.columns
    WHERE table_catalog = '${escapeLit(catalog)}' AND table_schema = '${escapeLit(rel.schema)}' AND table_name = '${escapeLit(rel.table)}'
    ORDER BY ordinal_position`;

// ── reader expressions ───────────────────────────────────────────────────────
function readerFor(kind: DataKind, file: string): string {
  const f = `'${escapeLit(file)}'`;
  switch (kind) {
    case "parquet":
      return `read_parquet(${f})`;
    case "arrow":
      throw new Error("an Arrow file is inserted as a table, not read through a view");
    case "csv":
      return `read_csv_auto(${f}, SAMPLE_SIZE=-1)`;
    case "json":
      return `read_json_auto(${f})`;
    case "ndjson":
      return `read_json_auto(${f}, format='newline_delimited')`;
    case "sqlite":
    case "duckdb":
      throw new Error(`${kind} databases must be attached before querying`);
    default:
      return `read_csv_auto(${f})`;
  }
}

// ── arrow materialization ─────────────────────────────────────────────────────
/** Convert an Arrow Table to plain JS row objects, coercing BigInt → number for display/JSON. */
export function arrowToRows(t: ArrowTable): Array<Record<string, unknown>> {
  return t.toArray().map((row) => {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(row)) out[k] = coerce((row as Record<string, unknown>)[k]);
    return out;
  });
}

function coerce(v: unknown): unknown {
  // Preserve exact identifiers/counters outside JS's safe integer range. The grid can render the string
  // and JSON/export callers do not silently receive a rounded value.
  if (typeof v === "bigint") {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : v.toString();
  }
  return v;
}

// ── formatting + SQL safety ───────────────────────────────────────────────────
/** Render any cell value to a short display string. */
export function fmtCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : trimFloat(v);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

function trimFloat(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const s = n.toPrecision(6);
  return s.includes(".") ? s.replace(/\.?0+$/, "") : s;
}

function isNumeric(type: string): boolean {
  return /int|decimal|numeric|float|double|real|hugeint/i.test(type);
}

/**
 * Produce the SQL the workbench will execute. Read queries without a top-level LIMIT fetch one extra
 * row so `query()` can report truncation; DDL/DML and explicitly-bounded reads pass through unchanged.
 */
export function boundedQuerySql(
  sql: string,
  autoLimit = 5000,
): { sql: string; wrapped: boolean; limit: number } {
  const trimmed = sql.trim().replace(/;+\s*$/, "");
  const limit = Number.isFinite(autoLimit) ? Math.max(1, Math.floor(autoLimit)) : 5000;
  const wrapped = shouldAutoLimit(trimmed);
  return {
    sql: wrapped ? `SELECT * FROM (${trimmed}) AS _q LIMIT ${limit + 1}` : trimmed,
    wrapped,
    limit,
  };
}

function shouldAutoLimit(sql: string): boolean {
  const lower = sql.toLowerCase();
  if (!/^(select|with|table|from)\b/.test(lower)) return false; // DDL/DML — don't wrap
  if (/\blimit\b/.test(topLevelSql(lower))) return false; // user bounded the outer result
  return true;
}

/**
 * Mask string literals, comments, and nested parenthesized expressions while retaining top-level SQL.
 * A quoted "limit" or a LIMIT inside a CTE must not disable the workbench's outer safety cap.
 */
function topLevelSql(sql: string): string {
  let out = "";
  let depth = 0;
  let quote: "'" | '"' | "`" | null = null;
  let lineComment = false;
  let blockComment = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i]!;
    const next = sql[i + 1];
    if (lineComment) {
      if (ch === "\n") {
        lineComment = false;
        if (depth === 0) out += " ";
      }
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === quote) {
        if (next === quote) {
          i++; // SQL escaped quote: '' / ""
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "-" && next === "-") {
      lineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      if (depth === 0) out += " ";
      continue;
    }
    if (ch === "(") {
      depth++;
      if (depth === 1) out += " ";
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) out += " ";
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}

function stem(name: string): string {
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  return base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base;
}
function sanitizeIdent(s: string): string {
  return s.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1");
}
function quoteIdent(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}
function escapeLit(s: string): string {
  return s.replace(/'/g, "''");
}
