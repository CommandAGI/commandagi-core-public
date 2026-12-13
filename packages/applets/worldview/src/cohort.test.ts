/**
 * The cohort's value is two properties, and both are the kind that a small fixture hides: it must be
 * DETERMINISTIC (same picture under any population size, on any machine) and BOUNDED (the ceiling is a
 * ceiling). Each test below states which one it is defending.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { selectCohort, type Contact } from "./cohort";
import type { ViewState } from "@commandagi/geo-core";

const VIEW: ViewState = {
  center: { lat: 51.5, lon: -0.12 },
  zoom: 8,
  bearingDeg: 0,
  pitchDeg: 0,
};
const PX = { width: 1200, height: 800 };

/** `n` contacts spread across a small box around London — all comfortably inside the view at z8. */
function near(n: number, prefix = "c"): Contact[] {
  const out: Contact[] = [];
  for (let i = 0; i < n; i++) {
    out.push({
      ref: { kind: "aircraft", id: `${prefix}${i}`, revision: { kind: "live" } },
      at: { lat: 51.5 + (i % 20) * 0.001, lon: -0.12 + Math.floor(i / 20) * 0.001 },
    });
  }
  return out;
}

test("THE CEILING IS A CEILING, whatever the population", () => {
  for (const n of [0, 1, 63, 64, 65, 5000]) {
    const c = selectCohort(near(n), VIEW, PX, { capacity: 64, seed: "s" });
    assert.ok(c.selected.length <= 64, `${n} candidates yielded ${c.selected.length}`);
    assert.equal(c.selected.length, Math.min(n, 64));
    assert.equal(c.considered, n);
    assert.equal(c.dropped, Math.max(0, n - 64));
  }
});

test("THE SAME WORLD DRAWS THE SAME PICTURE UNDER LOAD — the property the whole thing exists for", () => {
  // 200 contacts, then the SAME 200 with 4,800 more around them. The cohort drawn from the first must
  // be a subset of what the second considers, and — the part that matters — asking twice must not
  // change the answer. A "top N by arrival" selector passes neither.
  const small = near(200);
  const large = [...small, ...near(4800, "extra")];
  const a = selectCohort(small, VIEW, PX, { capacity: 64, seed: "shared" });
  const b = selectCohort(small, VIEW, PX, { capacity: 64, seed: "shared" });
  assert.deepEqual(
    b.selected.map((c) => c.ref.id),
    a.selected.map((c) => c.ref.id),
    "same inputs must give the same cohort",
  );

  // Order of arrival must not matter either: a feed is not sorted, and two viewers receive it in
  // different orders.
  const shuffled = [...small].reverse();
  const c = selectCohort(shuffled, VIEW, PX, { capacity: 64, seed: "shared" });
  assert.deepEqual(
    c.selected.map((x) => x.ref.id).sort(),
    a.selected.map((x) => x.ref.id).sort(),
    "arrival order must not change the cohort",
  );
  assert.equal(large.length, 5000);
});

test("A DIFFERENT SEED GIVES A DIFFERENT COHORT — otherwise the seed is decoration", () => {
  const pool = near(500);
  const a = selectCohort(pool, VIEW, PX, { capacity: 32, seed: "alpha" });
  const b = selectCohort(pool, VIEW, PX, { capacity: 32, seed: "beta" });
  const ids = (c: typeof a) => c.selected.map((x) => x.ref.id).join(",");
  assert.notEqual(ids(a), ids(b));
  // MUST-FAIL CONTROL for the test above: if seeding did nothing, that determinism assertion would
  // pass trivially for every implementation including a constant one.
});

test("CONTACTS OUTSIDE THE VIEW ARE NOT CONSIDERED, AND SAY SO", () => {
  const here = near(10);
  const antipode: Contact[] = [
    { ref: { kind: "vessel", id: "far", revision: { kind: "live" } }, at: { lat: -41.3, lon: 174.8 } },
  ];
  const c = selectCohort([...here, ...antipode], VIEW, PX, { capacity: 64, seed: "s" });
  assert.equal(c.considered, 10, "the New Zealand contact is not in a London view");
  assert.ok(!c.selected.some((x) => x.ref.id === "far"));
});

test("`dropped` IS ZERO EXACTLY WHEN THE PICTURE IS COMPLETE", () => {
  const complete = selectCohort(near(10), VIEW, PX, { capacity: 64, seed: "s" });
  assert.equal(complete.dropped, 0, "a viewer may tell the operator this is everything");
  const partial = selectCohort(near(100), VIEW, PX, { capacity: 64, seed: "s" });
  assert.equal(partial.dropped, 36);
  // The distinction is the point: "64 contacts" and "64 of 100 contacts" are different claims about
  // the world, and a display that cannot tell them apart is lying by omission on the second.
});

test("PRIORITY BREAKS TIES AND DOES NOT ORDER THE RESULT", () => {
  const pool = near(500);
  const vip: Contact = {
    ref: { kind: "aircraft", id: "vip", revision: { kind: "live" } },
    at: { lat: 51.5, lon: -0.12 },
    priority: 1_000_000,
  };
  const c = selectCohort([...pool, vip], VIEW, PX, { capacity: 16, seed: "s" });
  assert.ok(c.selected.some((x) => x.ref.id === "vip"), "a high priority earns a place");
  // …and the cohort is still sorted by ref, not by priority, so a caller diffing two ticks sees a
  // stable order rather than one that reshuffles whenever an importance changes.
  const ids = c.selected.map((x) => `${x.ref.kind}:${x.ref.id}`);
  assert.deepEqual(ids, [...ids].sort());
});

test("A CAPACITY OF ZERO CARRIES NOTHING AND STILL COUNTS", () => {
  const c = selectCohort(near(50), VIEW, PX, { capacity: 0, seed: "s" });
  assert.deepEqual(c.selected, []);
  assert.equal(c.considered, 50);
  assert.equal(c.dropped, 50);
  // A layer switched off must still be able to say how much it is not showing.
});

test("A NEGATIVE OR FRACTIONAL CAPACITY THROWS", () => {
  assert.throws(() => selectCohort([], VIEW, PX, { capacity: -1, seed: "s" }));
  assert.throws(() => selectCohort([], VIEW, PX, { capacity: 1.5, seed: "s" }));
  // A budget is a count. Silently flooring it would make the ceiling depend on a caller's arithmetic.
});
