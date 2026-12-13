/**
 * EDA's polygon calls run through the graphics registry, over the REAL clipper kernel — and nowhere else.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ringArea } from "@commandagi/2d-core/geometry/measure";
import { difference, intersect, offset, rectPoly, union, type Ring } from "./clipper";

const total = (rings: Ring[]): number => {
  // Kernel output marks holes by winding; this fixture has none, so the plain sum is the area.
  return rings.reduce((t, r) => t + ringArea(r), 0);
};
const A = [rectPoly(1, 1, 2, 2)];
const B = [rectPoly(2, 2, 2, 2)];

test("union / intersect / difference of two 2 mm pads overlapping 1 mm² — exact on the nanometre grid", () => {
  assert.equal(total(union(A, B)), 7);
  assert.equal(total(intersect(A, B)), 1);
  assert.equal(total(difference(A, B)), 3);
  // Nothing to subtract is an operand, not a special case: the subject comes back.
  assert.equal(total(difference(A, [])), 4);
  assert.deepEqual(intersect(A, []), []);
  // Self-union merges overlapping rings of ONE operand.
  assert.equal(union([...A, ...B]).length, 1);
});

test("offset: +d grows (outset), −d shrinks (inset), with EDA's miter limit 2", () => {
  assert.equal(total(offset(A, 0.5, "miter")), 9);
  assert.equal(total(offset(A, -0.5, "miter")), 1);
  assert.deepEqual(offset([], 1), []);
});

test("the round outset is within 5 µm of the true Minkowski sum — it was up to d/4 short before", () => {
  // Minkowski sum of a 2 mm square with a disk of radius d: 4 + 8d + πd². A chord-flattened arc lies
  // INSIDE the true one, so the region is short by at most (arc tolerance × arc length); at the old
  // 0.25 mm tolerance (clamped by the kernel to d/4) a 0.5 mm clearance came out 8.5 mm², not 8.785.
  for (const d of [0.1, 0.25, 0.5]) {
    const exact = 4 + 8 * d + Math.PI * d * d;
    const got = total(offset(A, d));
    assert.ok(got <= exact, `d=${d}: ${got} > ${exact}`);
    assert.ok(exact - got <= 0.005 * 2 * Math.PI * d, `d=${d}: ${got} is ${exact - got} mm² short of ${exact}`);
  }
});

test("a refusal is a THROWN, named error — never an empty polygon a zone fill would quietly use", () => {
  assert.throws(() => offset(A, Number.NaN), /geometry (in|out)set refused \(invalid-parameter\)/);
});

test("ONE boolean path: nothing in app-eda imports clipper-lib — the kernel is injected via polygon-core", () => {
  const src = fileURLToPath(new URL("../..", import.meta.url));
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) {
        if (name !== "node_modules") walk(p);
      } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts")) {
        if (/from\s+["']clipper-lib["']|require\(\s*["']clipper-lib["']\s*\)/.test(readFileSync(p, "utf8"))) offenders.push(p);
      }
    }
  };
  walk(src);
  assert.deepEqual(offenders, []);
});
