import { test } from "node:test";
import assert from "node:assert/strict";
import { describeFile, formatBytes, renderFileDigest } from "./fileDigest.js";

// Each assertion names something an agent has to be able to DECIDE from the digest alone — whether the
// file is worth opening — rather than restating what the function currently emits.

test("a markdown file is identified by its title and section outline", () => {
  const d = describeFile({
    type: "markdown",
    name: "launch.md",
    size: 4300,
    text: "# Launch checklist\n\nsome intro\n\n## Scope\ntext\n\n## Risks\ntext\n\n## Owners\ntext\n",
  });
  assert.equal(d.kindId, "markdown");
  assert.ok(d.facts.includes("titled “Launch checklist”"));
  assert.ok(d.facts.some((f) => f === "sections: Scope, Risks, Owners"));
});

test("a markdown file with no H1 falls back to its opening line rather than claiming a title", () => {
  const d = describeFile({
    type: "markdown",
    name: "notes.md",
    size: 90,
    text: "\n\njust some prose, no headings at all\n",
  });
  assert.ok(d.facts.some((f) => f.startsWith("starts “just some prose")));
  assert.ok(!d.facts.some((f) => f.startsWith("titled")));
});

test("a code file is identified by what it EXPORTS, not by its internal helpers", () => {
  // Opening a module, the question is what it offers other modules. Internal names are noise.
  const d = describeFile({
    type: "code",
    name: "capacity.ts",
    size: 2048,
    text: "function internalHelper() {}\nexport function reserveSlot() {}\nexport const POOL_SIZE = 4\nclass Local {}\n",
  });
  assert.equal(d.kindId, "code");
  assert.ok(d.facts.includes("exports reserveSlot, POOL_SIZE"));
});

test("a code file with no exports still reports what it defines", () => {
  const d = describeFile({
    type: "code",
    name: "script.py",
    size: 300,
    text: "def run():\n    pass\n\ndef helper():\n    pass\n",
  });
  assert.ok(d.facts.includes("defines run, helper"));
});

test("a CSV reports its columns and row count — the shape you need before querying it", () => {
  const d = describeFile({
    type: "csv",
    name: "sales.csv",
    size: 900,
    text: "region,units,revenue\nemea,4,10\napac,7,22\n",
  });
  assert.equal(d.kindId, "csv");
  assert.ok(d.facts.includes("3 columns: region, units, revenue"));
  assert.ok(d.facts.includes("2 rows"));
});

test("a JSON object reports its top-level keys; an array reports its length", () => {
  assert.ok(
    describeFile({ type: "json", name: "a.json", text: '{"alpha":1,"beta":2}' }).facts.includes(
      "keys: alpha, beta",
    ),
  );
  assert.ok(
    describeFile({ type: "json", name: "b.json", text: "[1,2,3]" }).facts.includes(
      "an array of 3 items",
    ),
  );
});

test("a truncated read never asserts a parsed shape", () => {
  // Half a JSON document parses as nothing; guessing its keys from the head would be a digest that lies.
  const d = describeFile({
    type: "json",
    name: "big.json",
    size: 9_000_000,
    text: '{"alpha":1,"beta":',
    truncated: true,
  });
  assert.ok(!d.facts.some((f) => f.startsWith("keys:")));
  // The `+` is the honesty marker: every count derived from a partial read is a floor.
  assert.ok(d.facts.some((f) => /^\d+\+ lines?$/.test(f)));
});

test("a truncated CSV says its row count is a floor, not a total", () => {
  const d = describeFile({
    type: "csv",
    name: "big.csv",
    size: 5_000_000,
    text: "a,b\n1,2\n3,4\n",
    truncated: true,
  });
  assert.ok(d.facts.some((f) => f === "2+ rows (only the head was read)"));
});

test("a binary file still gets an honest digest from kind and size alone", () => {
  // The point of the size fact: reading a 12 MB dataset should be a decision, not an accident.
  const d = describeFile({ type: "dataset", name: "events.parquet", size: 12 * 1024 * 1024 });
  assert.equal(d.kindId, "dataset");
  assert.deepEqual(d.facts, ["12 MB"]);
  assert.equal(renderFileDigest(d), "Dataset · 12 MB");
});

test("an image reports kind and size and invents nothing about its content", () => {
  const d = describeFile({ type: "image", name: "diagram.png", size: 51_200 });
  assert.equal(d.kindId, "image");
  assert.deepEqual(d.facts, ["50 KB"]);
});

test("a notebook reports cell count and language", () => {
  const text = JSON.stringify({
    cells: [{}, {}, {}],
    metadata: { kernelspec: { language: "python" } },
  });
  assert.ok(
    describeFile({ type: "notebook", name: "analysis.ipynb", text }).facts.includes(
      "3 cells · python",
    ),
  );
});

test("one enormous line cannot become the whole digest", () => {
  const d = describeFile({ type: "text", name: "min.txt", size: 5000, text: "x".repeat(4000) });
  for (const fact of d.facts) assert.ok(fact.length <= 100, `fact too long: ${fact.length}`);
});

test("formatBytes stays readable across magnitudes", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(900), "900 B");
  assert.equal(formatBytes(4300), "4.2 KB"); // a decimal only where it carries information
  assert.equal(formatBytes(51_200), "50 KB");
  assert.equal(formatBytes(400_000), "391 KB");
  assert.equal(formatBytes(12 * 1024 * 1024), "12 MB");
  assert.equal(formatBytes(-1), "unknown size");
});

test("renaming a markdown file preserves its structural digest", () => {
  const d = describeFile({ type: "markdown", name: "renamed.bin", text: "# Still Markdown\n" });
  assert.equal(d.kindId, "markdown");
  assert.ok(d.facts.includes("titled “Still Markdown”"));
});
