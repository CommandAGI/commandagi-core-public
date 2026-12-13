// Parsing a unified patch into HUNKS — the structure a review comment anchors to.
//
// The anchor is git's own unified-diff output, and the patches below are written by hand in that format
// rather than produced by `unifiedDiff` and read back. That distinction is the whole value of the file:
// a parser tested only against the writer it ships with will happily agree with a writer that is wrong,
// and this parser's entire job is to be correct about a format git defines and other tools emit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHunks } from "./compare";
import { unifiedDiff } from "./diff";

/** Real `git diff` output, typed out by hand. */
const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "index 83db48f..bf269f4 100644",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,6 +1,7 @@ export function main() {",
  " import { boot } from './boot';",
  " ",
  "-const PORT = 3000;",
  "+const PORT = Number(process.env.PORT ?? 3000);",
  "+const HOST = '0.0.0.0';",
  " ",
  " boot(PORT);",
  " ",
  "@@ -20,3 +21,3 @@",
  " tail one",
  "-tail two",
  "+tail TWO",
  " tail three",
].join("\n");

test("line numbers advance on the correct side — this is what an anchor points at", () => {
  const hunks = parseHunks(PATCH);
  assert.equal(hunks.length, 2);

  const [first] = hunks;
  assert.deepEqual(
    {
      oldStart: first!.oldStart,
      oldLines: first!.oldLines,
      newStart: first!.newStart,
      newLines: first!.newLines,
    },
    { oldStart: 1, oldLines: 6, newStart: 1, newLines: 7 },
  );
  assert.equal(first!.heading, "export function main() {", "the @@ trailer is kept");

  // The deleted line exists on the OLD side only; the two added lines on the NEW side only. Getting
  // this wrong is how a comment lands on a line the reviewer was not looking at.
  const del = first!.lines.find((l) => l.kind === "del")!;
  assert.equal(del.oldLine, 3);
  assert.equal(del.newLine, null);

  const adds = first!.lines.filter((l) => l.kind === "add");
  assert.deepEqual(
    adds.map((l) => l.newLine),
    [3, 4],
  );
  assert.deepEqual(
    adds.map((l) => l.oldLine),
    [null, null],
  );

  // Context after the change is offset by one on the new side — the sides have diverged by +1.
  const lastContext = first!.lines.at(-1)!;
  assert.equal(lastContext.kind, "context");
  assert.equal(lastContext.oldLine, 6);
  assert.equal(lastContext.newLine, 7);
});

test("a second hunk restarts from its own @@ header", () => {
  const second = parseHunks(PATCH)[1]!;
  assert.equal(second.oldStart, 20);
  assert.equal(second.newStart, 21);
  assert.equal(second.lines[0]!.oldLine, 20);
  assert.equal(second.lines[0]!.newLine, 21);
});

test("the preamble is skipped — a full `git show` body parses like a bare patch", () => {
  const withHeader = `commit abc\nAuthor: A\n\n    message\n\n${PATCH}`;
  assert.equal(parseHunks(withHeader).length, 2);
});

test("a one-line hunk omits its count, and that means 1", () => {
  // `@@ -5 +5 @@` is git's shorthand. Defaulting to 0 would make the hunk look empty.
  const h = parseHunks("@@ -5 +5 @@\n-old\n+new\n")[0]!;
  assert.equal(h.oldLines, 1);
  assert.equal(h.newLines, 1);
  assert.equal(h.lines[0]!.oldLine, 5);
  assert.equal(h.lines[1]!.newLine, 5);
});

test("`\\ No newline at end of file` consumes no line number", () => {
  // It annotates the line above it. Counting it would shift every subsequent anchor by one.
  const h = parseHunks(
    ["@@ -1,2 +1,2 @@", " keep", "-old", "\\ No newline at end of file", "+new"].join("\n"),
  )[0]!;
  assert.deepEqual(
    h.lines.map((l) => [l.kind, l.oldLine, l.newLine]),
    [
      ["context", 1, 1],
      ["del", 2, null],
      ["add", null, 2],
    ],
  );
});

test("a context line stripped of its leading space still parses", () => {
  // Editors and mail strip trailing whitespace, so a blank context line arrives as "". Treating it as
  // hunk-terminating would silently truncate every patch that has a blank line in it.
  const h = parseHunks(["@@ -1,3 +1,3 @@", " a", "", "-b", "+B"].join("\n"))[0]!;
  assert.equal(h.lines.length, 4);
  assert.equal(h.lines[1]!.kind, "context");
});

test("text is returned WITHOUT its marker", () => {
  const h = parseHunks("@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;\n")[0]!;
  assert.equal(h.lines[0]!.text, "const a = 1;");
  assert.equal(h.lines[1]!.text, "const a = 2;");
});

test("no hunks in, no hunks out — an empty patch is not an error", () => {
  assert.deepEqual(parseHunks(""), []);
  assert.deepEqual(parseHunks("diff --git a/x b/x\nindex 1..2\n"), []);
});

test("and it agrees with the differ it ships beside", () => {
  // The hand-written cases above are the real check; this one pins that the pair COMPOSE, because a
  // parser that is right about git and wrong about our own writer would still break every PR view.
  const before = "one\ntwo\nthree\nfour\nfive\n";
  const after = "one\n2\nthree\nfour\nfive\nsix\n";
  const d = unifiedDiff(before, after, "f.txt", "modified");
  const hunks = parseHunks(d.patch);
  assert.ok(hunks.length >= 1);
  const added = hunks.flatMap((h) => h.lines).filter((l) => l.kind === "add");
  const removed = hunks.flatMap((h) => h.lines).filter((l) => l.kind === "del");
  assert.equal(
    added.length,
    d.added,
    "every added line the differ counted appears as an `add` line",
  );
  assert.equal(removed.length, d.removed);
  // Every line carries a number on the side it exists on, which is the invariant an anchor relies on.
  for (const l of hunks.flatMap((h) => h.lines)) {
    if (l.kind !== "add") assert.equal(typeof l.oldLine, "number");
    if (l.kind !== "del") assert.equal(typeof l.newLine, "number");
  }
});
