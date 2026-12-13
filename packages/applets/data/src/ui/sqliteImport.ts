// sqliteImport.ts — SQLite files in the data editor.
//
// DuckDB-WASM's `sqlite` extension cannot open a file handed to the page: its SQLite reads only Emscripten's own
// in-memory file system, never the files registered with DuckDB (duckdb/duckdb-wasm#1972). So a SQLite file is opened
// by SQLite itself — the official SQLite WASM build (`@sqlite.org/sqlite-wasm`, pinned), in memory from the file's
// bytes, read-only — and every table and view is copied into DuckDB, where the editor's browse, profile, SQL and export
// work as for any other file. It is a copy: nothing done in the editor is written back to the file.
//
// The functions below are split so the copy is testable without a browser: `readSqliteTables` (SQLite → plain rows)
// and `tableCopyStatements` (plain rows → DuckDB SQL) are pure over their inputs.

/** A value as SQLite WASM returns it: its five storage classes. */
export type SqliteValue = null | number | bigint | string | Uint8Array;

export interface SqliteColumn {
  name: string;
  /** The declared type (`INTEGER`, `varchar(20)`, or "" when none). */
  declared: string;
}

export interface SqliteTableDump {
  name: string;
  kind: "table" | "view";
  columns: SqliteColumn[];
  rows: SqliteValue[][];
}

export interface SqliteSkipped {
  name: string;
  reason: string;
}

/** The part of SQLite WASM's `sqlite3` object this module uses (typed loosely: its own d.ts omits init's options). */
export interface Sqlite3Like {
  oo1: { DB: new () => SqliteDbLike };
  wasm: { allocFromTypedArray: (bytes: Uint8Array) => unknown };
  capi: {
    sqlite3_deserialize: (db: unknown, schema: string, data: unknown, dbSize: number, bufferSize: number, flags: number) => number;
    SQLITE_DESERIALIZE_FREEONCLOSE: number;
    SQLITE_DESERIALIZE_READONLY: number;
  };
}

interface SqliteDbLike {
  pointer: unknown;
  checkRc: (rc: number) => unknown;
  exec: (opts: { sql: string; bind?: unknown[]; rowMode: "array"; returnValue: "resultRows" }) => unknown[][];
  close: () => void;
}

let modulePromise: Promise<Sqlite3Like> | null = null;

/**
 * SQLite WASM, loaded once. `wasmBase` is where its `sqlite3.wasm` is served (the CommandAGI workbench copies it to
 * `dist-apps/sqlite/`); without one the package finds the file beside its own module.
 */
export function loadSqlite(wasmBase?: string): Promise<Sqlite3Like> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const mod = await import("@sqlite.org/sqlite-wasm");
      const init = mod.default as unknown as (opts?: { locateFile?: (file: string) => string }) => Promise<Sqlite3Like>;
      return init(wasmBase ? { locateFile: (file) => `${wasmBase}/sqlite/${file}` } : undefined);
    })().catch((err) => {
      modulePromise = null;
      throw err;
    });
  }
  return modulePromise;
}

/**
 * The file's bytes as SQLite can deserialize them: a copy (SQLite owns and frees it), with a WAL-mode header
 * (bytes 18–19 = 2) set back to the rollback journal, which an in-memory database needs. The content is unchanged.
 */
export function prepareSqliteBytes(bytes: Uint8Array): Uint8Array {
  const copy = new Uint8Array(bytes);
  if (copy.length >= 20 && copy[18] === 2 && copy[19] === 2) {
    copy[18] = 1;
    copy[19] = 1;
  }
  return copy;
}

const HEADER = "SQLite format 3\u0000";

/** Whether the bytes begin with SQLite's file header. */
export function isSqliteFile(bytes: Uint8Array): boolean {
  if (bytes.length < 100) return false;
  for (let i = 0; i < HEADER.length; i++) if (bytes[i] !== HEADER.charCodeAt(i)) return false;
  return true;
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Every user table and view of a SQLite file, with its rows. A table SQLite cannot read (a virtual table whose
 * module this build lacks) is listed in `skipped` with SQLite's reason, never silently dropped. */
export function readSqliteTables(
  sqlite3: Sqlite3Like,
  bytes: Uint8Array,
  { limit }: { limit?: number } = {},
): { tables: SqliteTableDump[]; skipped: SqliteSkipped[] } {
  if (!isSqliteFile(bytes)) throw new Error("not a SQLite database (the file does not start with SQLite's header)");
  const data = prepareSqliteBytes(bytes);
  const db = new sqlite3.oo1.DB();
  try {
    const p = sqlite3.wasm.allocFromTypedArray(data);
    const { capi } = sqlite3;
    db.checkRc(
      capi.sqlite3_deserialize(
        db.pointer,
        "main",
        p,
        data.byteLength,
        data.byteLength,
        capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_READONLY,
      ),
    );
    const listed = db.exec({
      sql: "SELECT name, type FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name",
      rowMode: "array",
      returnValue: "resultRows",
    }) as [string, "table" | "view"][];
    const tables: SqliteTableDump[] = [];
    const skipped: SqliteSkipped[] = [];
    for (const [name, kind] of listed) {
      try {
        const columns = (
          db.exec({
            sql: "SELECT name, type FROM pragma_table_info(?)",
            bind: [name],
            rowMode: "array",
            returnValue: "resultRows",
          }) as [string, string][]
        ).map(([n, declared]) => ({ name: n, declared: declared ?? "" }));
        // `limit`: the first rows only (a preview); the editor copies every row.
        const bounded = limit === undefined ? "" : ` LIMIT ${Math.max(0, Math.floor(limit))}`;
        const rows = db.exec({ sql: `SELECT * FROM ${q(name)}${bounded}`, rowMode: "array", returnValue: "resultRows" }) as SqliteValue[][];
        tables.push({ name, kind, columns, rows });
      } catch (err) {
        skipped.push({ name, reason: err instanceof Error ? err.message : String(err) });
      }
    }
    return { tables, skipped };
  } finally {
    db.close();
  }
}

/** SQLite's type affinity of a declared type (https://sqlite.org/datatype3.html §3.1). */
export function affinityOf(declared: string): "INTEGER" | "TEXT" | "BLOB" | "REAL" | "NUMERIC" {
  const d = declared.toUpperCase();
  if (d.includes("INT")) return "INTEGER";
  if (d.includes("CHAR") || d.includes("CLOB") || d.includes("TEXT")) return "TEXT";
  if (d.includes("BLOB") || d === "") return "BLOB";
  if (d.includes("REAL") || d.includes("FLOA") || d.includes("DOUB")) return "REAL";
  return "NUMERIC";
}

const isBytes = (v: unknown): v is Uint8Array => v instanceof Uint8Array;
const integral = (v: unknown) => typeof v === "bigint" || (typeof v === "number" && Number.isInteger(v));

/**
 * The DuckDB type a column is copied as, from the values it actually holds (SQLite stores any value in any column):
 * all integers → BIGINT (DOUBLE when declared REAL), all numbers → DOUBLE, all text → VARCHAR, all blobs → BLOB, and a
 * mix → VARCHAR, so no value is lost or coerced to NULL. An empty or all-NULL column follows its declared affinity.
 */
export function duckTypeFor(declared: string, values: Iterable<SqliteValue>): "BIGINT" | "DOUBLE" | "VARCHAR" | "BLOB" {
  let numbers = 0, ints = 0, texts = 0, blobs = 0, any = 0;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    any++;
    if (typeof v === "number" || typeof v === "bigint") {
      numbers++;
      if (integral(v)) ints++;
    } else if (typeof v === "string") texts++;
    else if (isBytes(v)) blobs++;
  }
  const affinity = affinityOf(declared);
  if (!any) return affinity === "INTEGER" ? "BIGINT" : affinity === "REAL" || affinity === "NUMERIC" ? "DOUBLE" : "VARCHAR";
  if (numbers === any) return ints === any && affinity !== "REAL" ? "BIGINT" : "DOUBLE";
  if (texts === any) return "VARCHAR";
  if (blobs === any) return "BLOB";
  return "VARCHAR";
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const str = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** One value as a DuckDB literal of the column's type. */
export function sqlLiteral(v: SqliteValue, type: "BIGINT" | "DOUBLE" | "VARCHAR" | "BLOB"): string {
  if (v === null || v === undefined) return "NULL";
  if (type === "BLOB") return `unhex('${hex(v as Uint8Array)}')`;
  if (type === "VARCHAR") return str(isBytes(v) ? `x'${hex(v)}'` : String(v));
  if (typeof v === "bigint") return type === "DOUBLE" ? `${v}::DOUBLE` : String(v);
  const n = v as number;
  if (Number.isNaN(n)) return "'NaN'::DOUBLE";
  if (!Number.isFinite(n)) return n > 0 ? "'Infinity'::DOUBLE" : "'-Infinity'::DOUBLE";
  return type === "DOUBLE" && Number.isInteger(n) ? `${n}::DOUBLE` : String(n);
}

/** Column names as DuckDB will take them: a view's duplicate or empty names get a suffix. */
function columnNames(columns: SqliteColumn[], width: number): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (let i = 0; i < width; i++) {
    const base = columns[i]?.name || `column${i + 1}`;
    const n = seen.get(base.toLowerCase()) ?? 0;
    seen.set(base.toLowerCase(), n + 1);
    out.push(n ? `${base}_${n + 1}` : base);
  }
  return out;
}

/** The DuckDB statements that copy one SQLite table: CREATE TABLE, then INSERTs of `batch` rows each. */
export function tableCopyStatements(dump: SqliteTableDump, batch = 500): string[] {
  const width = Math.max(dump.columns.length, dump.rows[0]?.length ?? 0);
  const names = columnNames(dump.columns, width);
  const types = names.map((_, i) => duckTypeFor(dump.columns[i]?.declared ?? "", dump.rows.map((r) => r[i] ?? null)));
  const out = [`CREATE TABLE ${q(dump.name)} (${names.map((n, i) => `${q(n)} ${types[i]}`).join(", ")});`];
  for (let start = 0; start < dump.rows.length; start += batch) {
    const values = dump.rows
      .slice(start, start + batch)
      .map((r) => `(${types.map((t, i) => sqlLiteral(r[i] ?? null, t)).join(", ")})`)
      .join(", ");
    out.push(`INSERT INTO ${q(dump.name)} VALUES ${values};`);
  }
  return out;
}
