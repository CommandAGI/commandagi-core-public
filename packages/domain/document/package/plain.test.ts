// The values a document holds beside it: the relative paths it names, and the numbers too large to
// inline (an exact `.f64` sibling, NaN kept).
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileBytes, numbersFromJson, numbersToJson, referencedPaths } from "./plain.js";

test("referencedPaths finds every $file once, in document order", () => {
  const document = {
    body: {
      nodes: {
        a: { inputs: { src: { $file: "a.png", mime: "image/png" } } },
        b: { inputs: { src: { $file: "b.png" } } },
        c: { inputs: { copy: { $file: "a.png" } } },
        d: { inputs: { points: [1, 2, 3] } },
      },
    },
  };
  assert.deepEqual(referencedPaths(document), ["a.png", "b.png"]);
});

test("fileBytes reads a string or byte file by its relative path", () => {
  const files = { "a.png": new Uint8Array([1, 2]), "note.txt": "hi" };
  assert.deepEqual([...fileBytes({ document: {} as never, files }, "a.png")!], [1, 2]);
  assert.deepEqual([...fileBytes({ document: {} as never, files }, { $file: "note.txt" })!], [104, 105]);
  assert.equal(fileBytes({ document: {} as never, files }, "gone.png"), undefined);
});

test("numbers are inline JSON when small, a .f64 sibling otherwise — exact both ways, NaN kept", () => {
  const files: Record<string, Uint8Array | string> = {};
  const small = numbersToJson([0.1, 2, -3], "small.f64", files);
  assert.deepEqual(small, [0.1, 2, -3]);
  const big = Array.from({ length: 10 }, (_, i) => i / 3);
  const ref = numbersToJson(big, "big.f64", files, 4);
  assert.equal((ref as { $file: string }).$file, "big.f64");
  const withNaN = numbersToJson([1, Number.NaN, -Infinity], "nan.f64", files);
  assert.deepEqual(withNaN, [1, "NaN", "-Infinity"], "an unknown stays unknown, never null");
  const input = { document: { format: "commandagi-document" as const, kind: "x", body: null }, files };
  assert.deepEqual([...numbersFromJson(ref, input, "big")], big);
  assert.ok(Number.isNaN(numbersFromJson(withNaN, input, "nan")[1]!));
  assert.equal(numbersFromJson(withNaN, input, "nan")[2], -Infinity);
  assert.throws(() => numbersFromJson({ $file: "gone.f64" }, input, "gone"), /missing/);
});
