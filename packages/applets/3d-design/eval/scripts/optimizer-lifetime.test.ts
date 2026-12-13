import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { measure, runOptimization } from "@commandagi/app-3d-design/ui/model/targets/opt-run";
import { getKernel } from "../src/kernel.js";

function fixture() {
  return addFeature(newDocument("Optimizer lifetime"), {
    id: "box",
    name: "Box",
    type: "box",
    center: [0, 0, 0],
    size: [10, 20, 30],
    operation: "new",
  });
}

const OBJECTIVE = {
  params: [{ featureId: "box", field: "size.0", min: 5, max: 25 }],
  objectives: [{ id: "volume", kind: "volume" as const, target: 12000, comparator: "eq" as const, weight: 1, tolerance: 0.001 }],
};

test("actual repeated optimizer rebuilds release their shapes and preserve existing geometry", async () => {
  const kernel = await getKernel();
  const persistent = kernel.occ.makeBox([0, 0, 0], [2, 3, 4]);
  const baseline = kernel.occ.shapeCount();
  let made = 0;
  const originalScope = kernel.occ.withTemporaryShapes;
  kernel.occ.withTemporaryShapes = function (operation) {
    return originalScope.call(this, () => {
      const before = kernel.occ.shapeCount();
      const result = operation();
      made += kernel.occ.shapeCount() - before;
      return result;
    });
  };
  try {
    for (let i = 0; i < 3; i++) {
      const result = await runOptimization(fixture(), kernel, OBJECTIVE, 24);
      // The target sits on the search's own grid (size.0 10 → 20 in 5 mm steps), so the run ends as soon as the
      // objective holds rather than shrinking steps past it; `made` below is what counts the rebuilds.
      assert.ok(result.evaluations > 1, `the optimizer rebuilt the model ${result.evaluations} times`);
      assert.ok(Math.abs(result.residuals[0]!.achieved - 12000) < 50);
      assert.equal(kernel.occ.shapeCount(), baseline, "optimizer trial shapes must not accumulate");
      assert.ok(Math.abs(kernel.occ.getVolume(persistent) - 24) < 1e-8);
    }
  } finally {
    kernel.occ.withTemporaryShapes = originalScope;
  }
  // Every trial built its box and read its faces inside its scope.
  assert.ok(made > 10, `trials made ${made} shapes`);
  kernel.occ.freeShape(persistent);
});

test("freeShape releases its shape and remains idempotent", async () => {
  const { occ } = await getKernel();
  const before = occ.shapeCount();
  const shape = occ.makeBox([0, 0, 0], [2, 3, 4]);
  assert.equal(occ.shapeCount(), before + 1);
  occ.freeShape(shape);
  assert.equal(occ.shapeCount(), before);
  occ.freeShape(shape);
  assert.equal(occ.shapeCount(), before);
});

test("nested scopes clean errors without freeing prior bodies", async () => {
  const { occ } = await getKernel();
  const persistent = occ.makeBox([0, 0, 0], [2, 3, 4]);
  const baseline = occ.shapeCount();
  let temporary = 0;
  const failure = new Error("after topology allocation");
  assert.throws(
    () =>
      occ.withTemporaryShapes(() => {
        temporary = occ.makeSphere([0, 0, 0], 2);
        occ.withTemporaryShapes(() => {
          occ.getTopLevelShapes(persistent);
          occ.getFaces(temporary);
        });
        assert.ok(Math.abs(occ.getVolume(temporary) - (4 / 3) * Math.PI * 8) < 1e-7);
        throw failure;
      }),
    (error) => error === failure,
  );
  assert.equal(occ.shapeCount(), baseline);
  assert.ok(Math.abs(occ.getVolume(persistent) - 24) < 1e-8);
  assert.throws(() => occ.getVolume(temporary), "a released shape is gone");
  occ.freeShape(persistent);
});

test("actual optimizer cancellation after native allocation releases the trial and propagates the reason", async () => {
  const kernel = await getKernel();
  const baseline = kernel.occ.shapeCount();
  const controller = new AbortController();
  const reason = new Error("cancel optimization");
  const original = kernel.occ.makeBox;
  kernel.occ.makeBox = function (...args) {
    const result = original.apply(this, args);
    controller.abort(reason);
    return result;
  };
  try {
    await assert.rejects(
      () => runOptimization(fixture(), kernel, OBJECTIVE, 24, controller.signal),
      (error) => error === reason,
    );
    assert.equal(kernel.occ.shapeCount(), baseline);
  } finally {
    kernel.occ.makeBox = original;
  }
  assert.ok(Math.abs(measure(fixture(), kernel).volume! - 6000) < 1e-7);
});

test("scoped exact curves, booleans and tessellation survive repeated release", async () => {
  const { occ } = await getKernel();
  const baseline = occ.shapeCount();
  for (let i = 0; i < 20; i++)
    occ.withTemporaryShapes(() => {
      const wire = occ.makeNurbsWire({
        poles: [
          [0, 0, 0],
          [3, 1, 0],
          [6, 0, 0],
        ],
        knots: [0, 1],
        multiplicities: [3, 3],
        degree: 2,
      });
      assert.ok(occ.measureLength(wire) > 6);
      const a = occ.makeBox([0, 0, 0], [10, 10, 10]);
      const b = occ.makeBox([5, 0, 0], [10, 10, 10]);
      const fused = occ.fuse(a, b);
      assert.ok(Math.abs(occ.getVolume(fused) - 1500) < 1e-6);
      assert.ok(occ.mesh(fused, 0.2).indices.length > 0);
    });
  assert.equal(occ.shapeCount(), baseline);
});
