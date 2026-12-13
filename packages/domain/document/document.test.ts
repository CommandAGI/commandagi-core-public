// THE DOCUMENT MODEL + the source seam. These tests pin what the two modules exist to guarantee:
//
//   • one document shape, `{ format, kind, title?, meta?, body }` — `kind` decides what `body` is;
//   • toDocumentFiles / fromDocument ROUND-TRIP every kind through the declared shape;
//   • a document is complete WITHOUT ever touching a store — the property the in-memory path rests on;
//   • absent capabilities on a source are REAL STATES, not thrown errors.
//
// Run:  cd packages/domain/document && node --import tsx --test document.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { Document, documentGraph, hasGraph } from "./document.js";
import {
  bytesDocumentSource,
  hasNeighbourhood,
  isWritable,
  memoryDocumentSource,
  type DocumentBytes,
} from "./documentSource.js";
import type { OpGraph } from "./graph/types.js";
import { documentRefFrom, registerResolver, resolveSourceBundle } from "./references.js";
import type { NodeType } from "@commandagi/node-kinds";

const g = (id = "g"): OpGraph => ({
  id,
  nodes: { a: { id: "a", type: "const", inputs: { v: 1 } } },
});

// ── one shape ──────────────────────────────────────────────────────────────────────────────────────

test("a document is constructible with no store, no path and no id", () => {
  const docs: Document[] = [
    new Document({ kind: "drawing", body: g() }),
    new Document({ kind: "task", body: { title: "ship it" } }),
  ];
  for (const d of docs) {
    assert.ok(!("fileId" in d), "a document names no address");
    assert.ok(!("path" in d), "a document names no address");
    assert.ok(!("version" in d), "a document carries no version field");
  }
});

test("hasGraph / documentGraph say yes exactly when the body is an op-graph", () => {
  assert.equal(hasGraph(new Document({ kind: "drawing", body: g() })), true);
  assert.equal(hasGraph(new Document({ kind: "task", body: { title: "t" } })), false);
  assert.equal(hasGraph(new Document({ kind: "task", body: null })), false);
  assert.equal(documentGraph(new Document({ kind: "task", body: {} })), undefined);
  assert.equal(documentGraph(new Document({ kind: "drawing", body: g("x") }))!.id, "x");
});

// ── toDocumentFiles / fromDocument, through the declared shape ────────────────────────────────────

test("a graph document round-trips through its declared shape, nodes intact", () => {
  const before = new Document({ kind: "drawing", body: g(), meta: { author: "x" } });
  const after = Document.fromDocument(before.toDocumentFiles());
  assert.deepEqual(documentGraph(after), before.body, "the nodes were read back");
  assert.deepEqual(after.meta, { author: "x" });
  assert.equal(after.kind, "drawing");
});

test("the declared shape is format, kind, title, meta, body — nothing else", () => {
  const { document } = new Document({ kind: "drawing", title: "T", meta: { m: 1 }, body: g() }).toDocumentFiles();
  assert.deepEqual(Object.keys(document), ["format", "kind", "title", "meta", "body"]);
  assert.equal(document.format, "commandagi-document");
  assert.deepEqual((document.body as OpGraph).nodes.a, g().nodes.a, "the node is inline, not a separate file");
});

test("a non-graph body round-trips as the value it is", () => {
  const after = Document.fromDocument(
    new Document({ kind: "task", body: { title: "ship it" } }).toDocumentFiles(),
  );
  assert.deepEqual(after.body, { title: "ship it" });
  assert.equal(after.kind, "task");
});

test("the declared shape is DETERMINISTIC for the same document", () => {
  const d = new Document({ kind: "3d", body: { id: "p", nodes: { a: { id: "a", type: "box", inputs: {} } }, meta: { name: "P" } } });
  assert.deepEqual(d.toDocumentFiles(), d.toDocumentFiles());
});

test("withBody is PURE — the original is never mutated", () => {
  const gd = new Document({ kind: "drawing", body: g("one"), title: "T" });
  const swapped = gd.withBody(g("two"));
  assert.equal(gd.body.id, "one");
  assert.equal(swapped.body.id, "two");
  assert.equal(swapped.kind, "drawing");
  assert.equal(swapped.title, "T");
});

// ── the source seam ────────────────────────────────────────────────────────────────────────────────

const enc = (s: string): DocumentBytes => new TextEncoder().encode(s);
const dec = (b: DocumentBytes): string => new TextDecoder().decode(b);

test("a memory source reads, writes and resolves neighbours with no store behind it", () => {
  const store = new Map<string, DocumentBytes>([
    ["board.edax", enc("BOARD")],
    ["sheet.edax", enc("SHEET")],
  ]);
  const src = memoryDocumentSource("board.edax", store);
  assert.equal(isWritable(src), true);
  assert.equal(hasNeighbourhood(src), true);
  return (async () => {
    assert.equal(dec(await src.read()), "BOARD");
    await src.write!(enc("BOARD v2"));
    assert.equal(dec(await src.read()), "BOARD v2", "the write is visible to the next read");
    const sibling = await src.resolve!({ role: "schematic", name: "sheet.edax" });
    assert.equal(dec(await sibling!.read()), "SHEET", "neighbours resolve by ROLE + NAME, not by path");
    assert.equal(
      await src.resolve!({ role: "schematic", name: "absent.edax" }),
      null,
      "an unresolved reference is null, not a throw — an optional reference is ordinary",
    );
  })();
});

test("a MISSING document throws rather than reading as empty bytes", async () => {
  // An editor handed zero bytes renders an empty canvas, which reads as "your work is gone". The
  // distinction between absent and empty must survive the seam.
  const src = memoryDocumentSource("nope", new Map());
  await assert.rejects(() => src.read(), /no document named/);
});

test("absent capabilities are REAL STATES declared by omission, never thrown errors", () => {
  const ro = bytesDocumentSource("upload:1", enc("bytes"), "preview.3d.tsx");
  assert.equal(isWritable(ro), false, "read-only says so before anyone calls write");
  assert.equal(hasNeighbourhood(ro), false, "and it has no neighbourhood to search");
  assert.equal(ro.write, undefined);
  assert.equal(ro.resolve, undefined);
});

test("a source's identity does not leak a store's addressing scheme", () => {
  const src = memoryDocumentSource("x.draw.tsx", new Map([["x.draw.tsx", enc("d")]]));
  assert.equal(src.id, "memory:x.draw.tsx");
  assert.equal(src.name, "x.draw.tsx", "a NAME is the document's own; it is not a path");
});

// ── references resolved over a SOURCE, with no addresses anywhere ──────────────────────────────────

test("a document's references resolve through a source — the in-memory path reaches the ref system", async () => {
  // The gap this closes: every RefLocator is a PLACE in one store, so a script holding a board and its
  // schematic in memory could not use the reference system at all. The resolver registry is shared, so
  // the same resolver that works over Drive works here.
  registerResolver({
    kinds: ["eda" as NodeType],
    references: () => [
      { role: "schematic", locator: { by: "stem", ext: "sch" }, kind: "eda" as NodeType },
      { role: "datasheet", locator: { by: "name", name: "part.pdf" }, optional: true },
      { role: "row", locator: { by: "glob", glob: "rows/*.json" } },
    ],
  });
  const store = new Map<string, Uint8Array>([
    ["board.eda", new TextEncoder().encode("BOARD")],
    ["board.sch", new TextEncoder().encode("SCH")],
  ]);
  const bundle = await resolveSourceBundle(
    memoryDocumentSource("board.eda", store),
    "eda" as NodeType,
    async () => "text",
    { maxDepth: 1 },
  );
  assert.equal(bundle.primary.source.name, "board.eda");
  assert.deepEqual(
    bundle.documents.map((d) => d.source.name),
    ["board.eda", "board.sch"],
    "the same-stem sibling resolved with no path involved",
  );
  assert.deepEqual(Object.keys(bundle.byRole).sort(), ["primary", "schematic"]);
  assert.equal(bundle.unresolved.length, 2, "the absent datasheet AND the store-only id ref");
  assert.ok(
    bundle.unresolved.some((r) => r.locator.by === "glob"),
    "a reference naming a database row is UNRESOLVED here, not silently guessed at",
  );
});

test("documentRefFrom reduces the address-free locators and REFUSES the store-bound ones", () => {
  assert.deepEqual(documentRefFrom({ role: "r", locator: { by: "name", name: "a.sch" } }), {
    role: "r",
    name: "a.sch",
  });
  assert.deepEqual(documentRefFrom({ role: "r", locator: { by: "stem", ext: "sch" } }, "b.pcb"), {
    role: "r",
    name: "b.sch",
  });
  assert.equal(
    documentRefFrom({ role: "r", locator: { by: "stem", ext: "sch" } }),
    null,
    "a stem locator with no referrer name has nothing to build from — null, not a guess",
  );
  assert.deepEqual(
    documentRefFrom({ role: "r", locator: { by: "relative", path: "../parts/a.3d.tsx" } }),
    { role: "r", name: "../parts/a.3d.tsx" },
  );
  assert.equal(documentRefFrom({ role: "r", locator: { by: "glob", glob: "*.mod" } }), null);
});

test("a document's TITLE survives the round trip", () => {
  for (const body of [g(), {}, null]) {
    assert.equal(Document.fromDocument(new Document({ kind: "task", body, title: "Poster" }).toDocumentFiles()).title, "Poster");
  }
  assert.equal(
    Document.fromDocument(new Document({ kind: "task", body: {} }).toDocumentFiles()).title,
    undefined,
    "and an untitled document stays untitled rather than gaining an empty one",
  );
});
