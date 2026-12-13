import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { tableFromIPC } from "apache-arrow";
import {
  arrowToRows,
  boundedQuerySql,
  catalogStatements,
  dataKindOf,
  fmtCell,
  insertArrowIpc,
} from "./engine";
import type { ArrowTable } from "./duck";
import type { AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";

test("classifies every format and alias the workbench advertises", () => {
  assert.equal(dataKindOf("sales.PARQUET"), "parquet");
  assert.equal(dataKindOf("/exports/part.FEATHER"), "arrow");
  assert.equal(dataKindOf("events.jsonl"), "ndjson");
  assert.equal(dataKindOf("events.ndjson"), "ndjson");
  assert.equal(dataKindOf("book.tsv"), "csv");
  assert.equal(dataKindOf("warehouse.sqlite3"), "sqlite");
  assert.equal(dataKindOf("warehouse.duckdb"), "duckdb");
  assert.equal(dataKindOf("unsupported.orc"), "unknown");
});

// Two files open in one page each get a catalog (browser_data_files.mjs drives that); the rules of what a catalog is:
test("a native DuckDB file is its own read-only catalog; every other kind gets an empty in-memory one", () => {
  assert.deepEqual(catalogStatements("duckdb", "file_3", "file-3.duckdb"), ["ATTACH 'file-3.duckdb' AS file_3 (READ_ONLY);", "USE file_3;"]);
  // DuckDB-WASM's sqlite extension cannot read a registered file (duckdb/duckdb-wasm#1972): the file is never attached.
  for (const [kind, registered] of [["sqlite", null], ["arrow", null], ["parquet", "file-4.parquet"], ["ndjson", "file-4.ndjson"]] as const)
    assert.deepEqual(catalogStatements(kind, "file_4", registered), ["ATTACH ':memory:' AS file_4;", "USE file_4;"], kind);
});

test("auto-bounds bare reads but leaves explicit outer limits and mutations alone", () => {
  assert.deepEqual(boundedQuerySql(" SELECT * FROM events; ", 25), {
    sql: "SELECT * FROM (SELECT * FROM events) AS _q LIMIT 26",
    wrapped: true,
    limit: 25,
  });
  assert.equal(boundedQuerySql("SELECT * FROM events LIMIT 10").wrapped, false);
  assert.equal(boundedQuerySql("CREATE TABLE result AS SELECT * FROM events").wrapped, false);
  assert.equal(boundedQuerySql("DELETE FROM events").wrapped, false);
});

test("only a top-level LIMIT disables the safety cap", () => {
  assert.equal(
    boundedQuerySql("SELECT 'there is no limit here' AS note FROM events").wrapped,
    true,
  );
  assert.equal(boundedQuerySql("SELECT * FROM events -- limit is discussed here").wrapped, true);
  assert.equal(
    boundedQuerySql("WITH sample AS (SELECT * FROM events LIMIT 5) SELECT * FROM sample").wrapped,
    true,
  );
  assert.equal(
    boundedQuerySql("WITH sample AS (SELECT * FROM events LIMIT 5) SELECT * FROM sample LIMIT 2")
      .wrapped,
    false,
  );
});

test("normalizes unsafe limits and display values without corrupting large integers", () => {
  assert.equal(boundedQuerySql("SELECT 1", 0).limit, 1);
  assert.equal(boundedQuerySql("SELECT 1", Number.NaN).limit, 5000);
  assert.equal(fmtCell(null), "");
  assert.equal(fmtCell(12.5), "12.5");
  assert.equal(fmtCell(new Date("2026-01-02T03:04:05.000Z")), "2026-01-02T03:04:05.000Z");
  assert.equal(fmtCell({ ok: true }), '{"ok":true}');

  const fake = {
    toArray: () => [{ safe: 42n, exactId: 9_007_199_254_740_993n }],
  } as unknown as ArrowTable;
  assert.deepEqual(arrowToRows(fake), [{ safe: 42, exactId: "9007199254740993" }]);
});

test("an Arrow IPC file (.arrow, Feather v2, LZ4-compressed) reaches DuckDB's native ingestion as an IPC stream with its rows", async () => {
  // PyArrow wrote these (scripts/drive/accounts/stage-mock-binaries.mjs): the IPC FILE container, which DuckDB-WASM read
  // as an empty table when it was given as it is; the Feather file's batches are LZ4 frames (PyArrow's default).
  for (const [name, rows] of [["telemetry.arrow", 6], ["runs.feather", 4]] as const) {
    const file = new Uint8Array(await readFile(new URL(`../../../../../tests/workbench/fixtures/drives/user-mock-linus/data/${name}`, import.meta.url)));
    const calls: Array<{ bytes: Uint8Array; options: unknown }> = [];
    const conn = {
      insertArrowFromIPCStream: async (bytes: Uint8Array, options: unknown) => {
        calls.push({ bytes, options });
      },
    } as unknown as Pick<AsyncDuckDBConnection, "insertArrowFromIPCStream">;
    await insertArrowIpc(conn, file, "events");
    assert.equal(calls.length, 1, name);
    assert.deepEqual(calls[0]!.options, { name: "events", create: true });
    assert.notEqual(new TextDecoder().decode(calls[0]!.bytes.subarray(0, 6)), "ARROW1", `${name}: a stream, not the file container`);
    const sent = tableFromIPC(calls[0]!.bytes);
    assert.equal(sent.numRows, rows, name);
    assert.ok(sent.schema.fields.length >= 5, name);
  }
});
