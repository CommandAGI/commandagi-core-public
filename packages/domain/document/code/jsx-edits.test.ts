// applyEdits keeps its order rules and stays linear: a routed board is a 600 KB file with thousands of edits, and the
// headless code run (10 s limit) spent most of its time copying the text once per edit (task upperbody-pcb-speed).
//
// Run:  cd packages/domain/document && node --import tsx --test code/jsx-edits.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { applyEdits, keptLiteralText, literal } from "./jsx-source.js";

test("edits apply by position; equal positions keep their order; an insertion at a removal's start goes before it", () => {
  assert.equal(applyEdits("abcdef", [{ start: 4, end: 5, text: "X" }, { start: 1, end: 3, text: "" }]), "adXf");
  assert.equal(applyEdits("abc", [{ start: 1, end: 1, text: "1" }, { start: 1, end: 1, text: "2" }]), "a12bc");
  assert.equal(applyEdits("abc", [{ start: 1, end: 2, text: "R" }, { start: 1, end: 1, text: "I" }]), "aIRc");
  assert.equal(applyEdits("abc", [{ start: 1, end: 2, text: "R" }, { start: 2, end: 2, text: "I" }]), "aRIc");
  assert.throws(() => applyEdits("abcdef", [{ start: 0, end: 4, text: "" }, { start: 3, end: 5, text: "" }]), /overlap/);
});

test("fifty thousand edits on a large text take well under a second", () => {
  const source = "0123456789".repeat(60_000);
  const edits = Array.from({ length: 50_000 }, (_, i) => ({ start: i * 10, end: i * 10, text: "-" }));
  const t = Date.now();
  const out = applyEdits(source, edits);
  assert.equal(out.length, source.length + 50_000);
  assert.ok(Date.now() - t < 1000, `took ${Date.now() - t} ms`);
});

test("an edit inside a literal changes only what differs: its lines, spacing and quotes stay; a key added on one line goes before the brace, on several lines one line each", () => {
  const raw = `{\n  links: [\n    { joint: 'elbow', origin_mm: [-112.57, -28, 0], axis: "z" },\n    { joint: "wrist", origin_mm: [-134.9, 5.2, 0] },\n  ],\n  tip_mm: [1.0, 0, -98],\n}`;
  const now = { links: [{ joint: "elbow", origin_mm: [-140, -28, 0], axis: "z", run: "r.json" }, { joint: "wrist", origin_mm: [-134.9, 5.2, 0] }], tip_mm: [1, 0, -98] };
  assert.equal(keptLiteralText(raw, now), raw.replace(`[-112.57, -28, 0], axis: "z" }`, `[-140, -28, 0], axis: "z", run: "r.json" }`));
  assert.deepEqual(literal(keptLiteralText(raw, now)!), { ok: true, value: now });
  // An array of another length, or keys that change otherwise, are written whole.
  assert.equal(keptLiteralText("[1,  2]", [1, 2, 3]), "[1, 2, 3]");
  assert.equal(keptLiteralText("{ b: 1, a: 2 }", { a: 2, b: 1 }), "{ a: 2, b: 1 }");
  // An object on several lines gains each key on a line of its own, at its entries' indent, in its comma style.
  assert.equal(keptLiteralText("{\n  a: 1,\n}", { a: 1, b: 2, c: [3] }), "{\n  a: 1,\n  b: 2,\n  c: [3],\n}");
  assert.equal(keptLiteralText("{\n    a: 1\n  }", { a: 1, b: 2 }), "{\n    a: 1,\n    b: 2\n  }");
  assert.equal(keptLiteralText("x + 1", 2), null);
});
