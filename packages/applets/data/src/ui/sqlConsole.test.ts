import assert from "node:assert/strict";
import { test } from "node:test";

import { exportableQueryStatement, isRunQueryShortcut, queryExportName } from "./sqlConsole";

test("SQL runs on Cmd/Ctrl+Enter without hijacking plain Enter", () => {
  assert.equal(isRunQueryShortcut({ key: "Enter", metaKey: true, ctrlKey: false }), true);
  assert.equal(isRunQueryShortcut({ key: "Enter", metaKey: false, ctrlKey: true }), true);
  assert.equal(isRunQueryShortcut({ key: "Enter", metaKey: false, ctrlKey: false }), false);
  assert.equal(isRunQueryShortcut({ key: "r", metaKey: true, ctrlKey: false }), false);
});

test("query exports receive a consumer-readable source-derived name", () => {
  assert.equal(queryExportName("warehouse.duckdb"), "warehouse-query");
  assert.equal(queryExportName("/datasets/events.parquet"), "events-query");
  assert.equal(queryExportName(""), "data-query");
});

test("exports use only the last successful tabular statement", () => {
  assert.equal(exportableQueryStatement(" SELECT * FROM orders ", 3), "SELECT * FROM orders");
  assert.equal(exportableQueryStatement("UPDATE orders SET done = true", 0), null);
  assert.equal(exportableQueryStatement(null, 3), null);
});
