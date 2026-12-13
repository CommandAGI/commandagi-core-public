// SQLite files in the data editor: a real SQLite file (written at test time by node:sqlite, WAL mode, every storage
// class, a view, awkward names, integers past 2^53), read by the same SQLite WASM build the page loads and copied into
// DuckDB (the node build of the same duckdb-wasm), then read back through DuckDB.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  affinityOf,
  duckTypeFor,
  isSqliteFile,
  loadSqlite,
  prepareSqliteBytes,
  readSqliteTables,
  sqlLiteral,
  tableCopyStatements,
} from "./sqliteImport";

const require = createRequire(import.meta.url);

function fixture(): Uint8Array {
  const dir = mkdtempSync(path.join(tmpdir(), "commandagi-sqlite-"));
  try {
    const file = path.join(dir, "shop.db");
    const db = new DatabaseSync(file);
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, price REAL, photo BLOB, big INTEGER);
      INSERT INTO items VALUES (1, 'bolt', 0.25, x'00ff10', 9007199254740993);
      INSERT INTO items VALUES (2, 'it''s a nut', 1.0, NULL, -4);
      INSERT INTO items VALUES (3, NULL, NULL, x'', NULL);
      CREATE TABLE "we""ird name" (anything, "col two" varchar(10));
      INSERT INTO "we""ird name" VALUES (1, 'a'), ('two', 'b'), (x'0a', NULL), (2.5, 'c');
      CREATE TABLE empty_one (n INTEGER, t TEXT);
      CREATE VIEW cheap AS SELECT name, price FROM items WHERE price < 1;
    `);
    db.close();
    return new Uint8Array(readFileSync(file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("types follow the values a column holds, so nothing is lost or nulled", () => {
  assert.equal(affinityOf("varchar(20)"), "TEXT");
  assert.equal(affinityOf("BIGINT"), "INTEGER");
  assert.equal(affinityOf(""), "BLOB");
  assert.equal(affinityOf("DECIMAL(10,2)"), "NUMERIC");
  assert.equal(duckTypeFor("INTEGER", [1, 2n, null]), "BIGINT");
  assert.equal(duckTypeFor("REAL", [1, 2]), "DOUBLE", "a REAL column's whole numbers stay DOUBLE");
  assert.equal(duckTypeFor("", [1, 2.5]), "DOUBLE");
  assert.equal(duckTypeFor("INTEGER", [1, "two"]), "VARCHAR", "a mix is text, not NULLs");
  assert.equal(duckTypeFor("BLOB", [new Uint8Array([1])]), "BLOB");
  assert.equal(duckTypeFor("INTEGER", [null]), "BIGINT", "all NULL: the declared affinity");
  assert.equal(sqlLiteral("it's", "VARCHAR"), "'it''s'");
  assert.equal(sqlLiteral(new Uint8Array([0, 255]), "BLOB"), "unhex('00ff')");
  assert.equal(sqlLiteral(new Uint8Array([10]), "VARCHAR"), "'x''0a'''");
  assert.equal(sqlLiteral(9007199254740993n, "BIGINT"), "9007199254740993");
  assert.equal(sqlLiteral(Number.NaN, "DOUBLE"), "'NaN'::DOUBLE");
  assert.equal(sqlLiteral(3, "DOUBLE"), "3::DOUBLE");
  assert.equal(sqlLiteral(null, "BIGINT"), "NULL");
});

test("copy statements: quoted names, batches, duplicate view columns renamed", () => {
  const out = tableCopyStatements(
    {
      name: 'a"b',
      kind: "view",
      columns: [
        { name: "x", declared: "" },
        { name: "X", declared: "" },
      ],
      rows: [[1, 2], [3, 4], [5, 6]],
    },
    2,
  );
  assert.deepEqual(out, [
    'CREATE TABLE "a""b" ("x" BIGINT, "X_2" BIGINT);',
    'INSERT INTO "a""b" VALUES (1, 2), (3, 4);',
    'INSERT INTO "a""b" VALUES (5, 6);',
  ]);
});

test("a WAL-mode header is set back for an in-memory open; other bytes are untouched and the input is not changed", () => {
  const bytes = fixture();
  assert.ok(isSqliteFile(bytes));
  assert.equal(bytes[18], 2, "node:sqlite wrote a WAL-mode file");
  const prepared = prepareSqliteBytes(bytes);
  assert.equal(prepared[18], 1);
  assert.equal(prepared[19], 1);
  assert.equal(bytes[18], 2);
  assert.deepEqual(prepared.subarray(20), bytes.subarray(20));
  assert.equal(isSqliteFile(new TextEncoder().encode("a,b\n1,2\n".padEnd(200, " "))), false);
});

test("a SQLite file read by SQLite WASM and copied into DuckDB reads back value for value", async () => {
  const sqlite3 = await loadSqlite();
  const { tables, skipped } = readSqliteTables(sqlite3, fixture());
  assert.deepEqual(skipped, []);
  assert.deepEqual(
    tables.map((t) => [t.name, t.kind]),
    [["empty_one", "table"], ["items", "table"], ['we"ird name', "table"], ["cheap", "view"]],
  );
  assert.throws(() => readSqliteTables(sqlite3, new Uint8Array(200)), /not a SQLite database/);

  const duckdb = require("@duckdb/duckdb-wasm/blocking");
  const dist = path.dirname(require.resolve("@duckdb/duckdb-wasm/dist/duckdb-eh.wasm"));
  const db = await duckdb.createDuckDB(
    {
      mvp: { mainModule: path.join(dist, "duckdb-mvp.wasm"), mainWorker: "" },
      eh: { mainModule: path.join(dist, "duckdb-eh.wasm"), mainWorker: "" },
    },
    new duckdb.VoidLogger(),
    duckdb.NODE_RUNTIME,
  );
  await db.instantiate();
  const conn = db.connect();
  try {
    conn.query("ATTACH ':memory:' AS sqlitedb;");
    conn.query("USE sqlitedb;");
    for (const t of tables) for (const s of tableCopyStatements(t)) conn.query(s);
    const rows = (sql: string): Record<string, unknown>[] =>
      conn.query(sql).toArray().map((r: Record<string, unknown>) => JSON.parse(JSON.stringify({ ...r }, (_k, v) =>
        typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Array.from(v) : v)));
    assert.deepEqual(rows("SELECT id, name, price, big, hex(photo) AS photo FROM items ORDER BY id"), [
      { id: "1", name: "bolt", price: 0.25, big: "9007199254740993", photo: "00FF10" },
      { id: "2", name: "it's a nut", price: 1, big: "-4", photo: null },
      { id: "3", name: null, price: null, big: null, photo: "" },
    ]);
    assert.deepEqual(rows(`SELECT typeof(anything) AS t, anything, "col two" AS c FROM "we""ird name"`), [
      { t: "VARCHAR", anything: "1", c: "a" },
      { t: "VARCHAR", anything: "two", c: "b" },
      { t: "VARCHAR", anything: "x'0a'", c: null },
      { t: "VARCHAR", anything: "2.5", c: "c" },
    ]);
    assert.deepEqual(rows("SELECT name, price FROM cheap"), [{ name: "bolt", price: 0.25 }]);
    assert.deepEqual(rows("SELECT count(*)::INT AS n FROM empty_one"), [{ n: 0 }]);
    assert.deepEqual(
      rows("SELECT table_name FROM information_schema.tables WHERE table_catalog = 'sqlitedb' ORDER BY table_name").map((r) => r.table_name),
      ["cheap", "empty_one", "items", 'we"ird name'],
    );
  } finally {
    conn.close();
  }
});
