// CONTENT HASHING — the value-identity primitive the evaluate memo is built on. These tests pin the
// two properties that make it safe to cache against, and they are asymmetric on purpose:
//
//   • EQUAL VALUES HASH EQUAL — the property that produces sharing. A miss here costs performance.
//   • DIFFERENT VALUES HASH DIFFERENT — the property that produces CORRECTNESS. A miss here serves a
//     stale value, and a stale mesh reads as a modelling bug rather than a cache bug. So every
//     distinctness case below is a must-fail control, not a nicety.
//   • ANYTHING UNSEEABLE IS REFUSED — never guessed. `UNHASHABLE` is a real answer.
//
// Run:  cd packages/domain/document && node --import tsx --test graph/hash.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { UNHASHABLE, canonical, hashOutputMap, hashString, hashValue } from "./hash.js";

// ── equal values hash equal ────────────────────────────────────────────────────────────────────────

test("structurally equal values hash equal, regardless of key order or identity", () => {
  assert.equal(hashValue({ a: 1, b: 2 }), hashValue({ b: 2, a: 1 }));
  assert.equal(hashValue([1, [2, 3]]), hashValue([1, [2, 3]]));
  assert.equal(hashValue(new Date(1234)), hashValue(new Date(1234)));
  assert.equal(hashValue(/ab+c/gi), hashValue(/ab+c/gi));
  // Maps and Sets are insertion-ordered; identity is not.
  assert.equal(
    hashValue(
      new Map([
        ["a", 1],
        ["b", 2],
      ]),
    ),
    hashValue(
      new Map([
        ["b", 2],
        ["a", 1],
      ]),
    ),
  );
  assert.equal(hashValue(new Set([1, 2, 3])), hashValue(new Set([3, 2, 1])));
});

test("typed arrays hash by their BYTES, and separate instances agree", () => {
  assert.equal(
    hashValue(new Float32Array([1, 2, 3])),
    hashValue(new Float32Array([1, 2, 3])),
    "same element type + same bytes",
  );
});

test("a value that declares its own contentHash/digest is trusted and used directly", () => {
  // This is the cheap path a mesh takes: identity without walking megabytes.
  const a = { contentHash: "sha-abc", vertices: new Float32Array(1024) };
  const b = { contentHash: "sha-abc", vertices: new Float32Array(1024).fill(9) };
  assert.equal(hashValue(a), hashValue(b), "the declared identity governs — that is the contract");
  assert.notEqual(hashValue(a), hashValue({ digest: "sha-different" }));
});

// ── different values hash different (the must-fail controls) ───────────────────────────────────────

test("MUST-FAIL CONTROL: differing values do NOT collide", () => {
  const distinct: unknown[] = [
    0,
    1,
    -1,
    "1",
    true,
    false,
    null,
    undefined,
    [],
    {},
    [1],
    [1, 2],
    { a: 1 },
    { a: 2 },
    { a: 1, b: undefined },
    new Date(0),
    new Date(1),
    new Set([1]),
    new Set([1, 2]),
    new Map([["a", 1]]),
    10n,
    11n,
  ];
  const hashes = distinct.map(hashValue);
  assert.equal(
    new Set(hashes).size,
    distinct.length,
    "every distinct value must land on a distinct hash",
  );
});

test("MUST-FAIL CONTROL: same bytes under a DIFFERENT element type are different values", () => {
  // A Float32Array and a Uint8Array over the same buffer mean different things to every op.
  const buf = new ArrayBuffer(8);
  assert.notEqual(hashValue(new Float32Array(buf)), hashValue(new Uint8Array(buf)));
});

test("MUST-FAIL CONTROL: a string cannot impersonate the hash of a number", () => {
  assert.notEqual(hashValue(1), hashValue("1"));
  assert.notEqual(hashValue([1, 2]), hashValue(["1", "2"]));
});

test("MUST-FAIL CONTROL: nesting is not flattened away", () => {
  assert.notEqual(hashValue([1, [2]]), hashValue([[1], 2]));
  assert.notEqual(hashValue({ a: { b: 1 } }), hashValue({ "a.b": 1 }));
});

test("-0 and 0 agree; NaN is stable and distinct", () => {
  assert.equal(hashValue(-0), hashValue(0), "no op distinguishes them");
  assert.equal(hashValue(NaN), hashValue(NaN), "stable");
  assert.notEqual(hashValue(NaN), hashValue(0));
});

// ── refusal ────────────────────────────────────────────────────────────────────────────────────────

test("values that cannot be seen into are REFUSED, never guessed", () => {
  assert.equal(hashValue(() => 1), UNHASHABLE, "a function/live handle");
  assert.equal(hashValue(Symbol("s")), UNHASHABLE);
  class Opaque {
    private readonly x = 1;
  }
  assert.equal(hashValue(new Opaque()), UNHASHABLE, "a class instance with no declared identity");
});

test("refusal is TOTAL — a container holding one unhashable member is unhashable", () => {
  // The alternative (skip the member) would claim two different containers are the same value.
  assert.equal(hashValue({ ok: 1, bad: () => 1 }), UNHASHABLE);
  assert.equal(hashValue([1, 2, () => 1]), UNHASHABLE);
  assert.equal(hashValue(new Set([1, () => 1])), UNHASHABLE);
  assert.equal(hashValue(new Map([["k", () => 1]])), UNHASHABLE);
});

test("a null-prototype bag is a plain object, not an opaque instance", () => {
  const bag = Object.create(null) as Record<string, unknown>;
  bag.a = 1;
  assert.notEqual(hashValue(bag), UNHASHABLE);
  assert.equal(hashValue(bag), hashValue({ a: 1 }));
});

// ── robustness ─────────────────────────────────────────────────────────────────────────────────────

test("a cyclic value terminates instead of overflowing the stack", () => {
  const a: Record<string, unknown> = { name: "a" };
  a.self = a;
  let h: unknown;
  assert.doesNotThrow(() => {
    h = hashValue(a);
  });
  assert.notEqual(h, UNHASHABLE);
  const b: Record<string, unknown> = { name: "a" };
  b.self = b;
  assert.equal(hashValue(b), h, "two structurally identical cyclic values agree");
});

test("very deep nesting is refused rather than overflowing", () => {
  let deep: unknown = 1;
  for (let i = 0; i < 500; i++) deep = { deep };
  assert.equal(hashValue(deep), UNHASHABLE);
});

test("a huge buffer hashes without scanning all of it, and length participates", () => {
  const big = new Uint8Array(1 << 20); // 1 MiB, well past the scan cap
  const same = new Uint8Array(1 << 20);
  assert.equal(hashValue(big), hashValue(same));
  const longer = new Uint8Array((1 << 20) + 1);
  assert.notEqual(hashValue(big), hashValue(longer), "byte length always participates");
  // A change at the very end is caught even beyond the sampling stride.
  const tailChanged = new Uint8Array(1 << 20);
  tailChanged[tailChanged.length - 1] = 7;
  assert.notEqual(hashValue(big), hashValue(tailChanged));
});

// ── the output-map wrapper ─────────────────────────────────────────────────────────────────────────

test("hashOutputMap is port-order-insensitive and refuses when any port resists", () => {
  assert.equal(hashOutputMap({ a: 1, b: 2 }), hashOutputMap({ b: 2, a: 1 }));
  assert.notEqual(hashOutputMap({ a: 1 }), hashOutputMap({ b: 1 }), "the PORT NAME participates");
  assert.equal(hashOutputMap({ a: 1, h: () => 1 }), UNHASHABLE);
});

// ── the exported helpers ───────────────────────────────────────────────────────────────────────────

test("canonical is stable under key order and distinguishes shapes", () => {
  assert.equal(canonical({ a: 1, b: [2, 3] }), canonical({ b: [2, 3], a: 1 }));
  assert.notEqual(canonical({ a: 1 }), canonical({ a: "1" }));
});

test("hashString is deterministic and length-sensitive", () => {
  assert.equal(hashString("abc"), hashString("abc"));
  assert.notEqual(hashString("abc"), hashString("abd"));
  assert.notEqual(hashString("abc"), hashString("abcabc"));
});
