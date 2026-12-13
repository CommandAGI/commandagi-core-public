import assert from "node:assert/strict";
import { test } from "node:test";
import { minimizePatternSearch, minimizePatternSearchSteps } from "./opt-graph";

test("resumable search preserves the exact bounded synchronous search trajectory", () => {
  const seen: number[][] = [];
  const cost = (x: number[]) => {
    seen.push([...x]);
    return (x[0]! - 7) ** 2 + (x[1]! + 2) ** 2;
  };
  const expected = minimizePatternSearch([1, 1], [-10, -10], [10, 10], cost, {
    maxEvaluations: 33,
  });
  const expectedSeen = [...seen];
  seen.length = 0;
  const steps = minimizePatternSearchSteps([1, 1], [-10, -10], [10, 10], cost, {
    maxEvaluations: 33,
  });
  let step = steps.next();
  let yields = 0;
  while (!step.done) {
    yields++;
    step = steps.next();
  }
  assert.deepEqual(step.value, expected);
  assert.deepEqual(seen, expectedSeen);
  assert.equal(yields, expected.evaluations);
});
