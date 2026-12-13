import assert from "node:assert/strict";
import test from "node:test";
import { remoteDataFileName } from "./remoteDataFormat";

test("HTTP import uses an explicit configured codec before URL and headers", () => {
  assert.equal(
    remoteDataFileName("https://example.com/table.json", "parquet", "text/csv"),
    "remote.parquet",
  );
});
test("HTTP import recognizes payload URL formats and media headers", () => {
  assert.equal(
    remoteDataFileName("https://example.com/table.ndjson", "auto", "application/json"),
    "remote.ndjson",
  );
  assert.equal(
    remoteDataFileName("https://example.com/export", "auto", "application/vnd.apache.parquet"),
    "remote.parquet",
  );
  assert.equal(
    remoteDataFileName("https://example.com/export", "auto", "application/x-ndjson"),
    "remote.ndjson",
  );
});
