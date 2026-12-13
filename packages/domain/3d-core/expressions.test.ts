// A parameter's expression: arithmetic of other parameters with units, read by its grammar.
// Run: node --import tsx --test packages/domain/3d-core/expressions.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateExpression, expressionNames, isPlainNumber, resolveExpressions } from "./expressions";

test("arithmetic, units, functions and names, in stored units", () => {
  const v = { width: 80, "plate.t": 8 };
  assert.equal(evaluateExpression("width / 2 + 3 mm", v), 43);
  assert.equal(evaluateExpression("2 in", v), 50.8);
  assert.ok(Math.abs(evaluateExpression("45 deg", v) - Math.PI / 4) < 1e-12);
  assert.equal(evaluateExpression("max(plate.t, 10) - -2", v), 12);
  assert.equal(evaluateExpression("2 ^ 3 ^ 2", v), 512);
  assert.equal(evaluateExpression("(width - 20) cm", v), 600);
  assert.deepEqual(expressionNames("2 * pi * r + width"), ["r", "width"]);
});

test("a mistake is named in words", () => {
  assert.throws(() => evaluateExpression("width +", {}), /ends too soon/);
  assert.throws(() => evaluateExpression("depth * 2", {}), /no parameter depth/);
  assert.throws(() => evaluateExpression("1 / 0", {}), /not a finite number/);
  assert.throws(() => evaluateExpression("foo(2)", {}), /foo is not a function/);
  assert.throws(() => evaluateExpression("3 $", {}), /"\$" is not read/);
});

test("plain numbers are told from expressions", () => {
  for (const t of ["12", "-4.5", "10 mm", "1e3", "30 deg"]) assert.ok(isPlainNumber(t), t);
  for (const t of ["width", "2*3", "w mm", "sin(1)"]) assert.ok(!isPlainNumber(t), t);
});

test("parameters resolve in the order they read each other; a loop is refused and keeps the stored value", () => {
  const { values, problems } = resolveExpressions({
    hole: { value: 0, expression: "bolt + 0.4" },
    bolt: { value: 4 },
    a: { value: 1, expression: "b + 1" },
    b: { value: 2, expression: "a + 1" },
  });
  assert.equal(values.hole, 4.4);
  assert.match(problems.b ?? problems.a ?? "", /loop/);
});
