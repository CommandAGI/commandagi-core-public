import assert from "node:assert/strict";
import { test } from "node:test";
import { minimizePatternSearch } from "./opt-graph";

test("a hard objective evaluation budget bounds real callback work, even mid-sweep", () => {
  for (const budget of [1, 2, 7, 13]) {
    let calls = 0;
    const result = minimizePatternSearch(
      [0, 0, 0],
      [-10, -10, -10],
      [10, 10, 10],
      (v) => {
        calls++;
        return (v[0]! - 7) ** 2 + (v[1]! + 3) ** 2 + (v[2]! - 2) ** 2;
      },
      { maxEvaluations: budget },
    );
    assert.ok(calls <= budget, `${calls} callback evaluations exceeded budget ${budget}`);
    assert.equal(result.evaluations, calls);
    assert.ok(Number.isFinite(result.cost));
  }
});

test("the caller's own tolerance ends the search, before the step floor would", () => {
  // A step floor of 1e-3 of the range stops this run at 991 of 1000 (0.9% off) with no further try; the caller's
  // "within 5" ends it at the first point that meets the target.
  const result = minimizePatternSearch(
    [20],
    [1],
    [50],
    ([s]) => ((s! * s! * 400 - 1000) / 1000) ** 2,
    { maxEvaluations: 120, tol: 1e-5, stopWhen: ([s]) => Math.abs(s! * s! * 400 - 1000) <= 5 },
  );
  assert.ok(Math.abs(result.x[0]! * result.x[0]! * 400 - 1000) <= 5, `achieved ${result.x[0]! * result.x[0]! * 400}`);
  assert.equal(result.converged, true);
  assert.ok(result.evaluations < 120, `the target ended it, not the budget (${result.evaluations} evals)`);
});

test("bounded search still solves an analytic independent quadratic", () => {
  const result = minimizePatternSearch(
    [0, 0],
    [-10, -10],
    [10, 10],
    ([x, y]) => (x! - 3) ** 2 + (y! + 2) ** 2,
    { maxEvaluations: 256, tol: 1e-7 },
  );
  assert.ok(Math.abs(result.x[0]! - 3) < 1e-4);
  assert.ok(Math.abs(result.x[1]! + 2) < 1e-4);
});
