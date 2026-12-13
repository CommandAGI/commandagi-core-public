import assert from "node:assert/strict";
import { test } from "node:test";
import { getKernel } from "../src/kernel.js";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { readThreeD } from "./read-code.js";
import { fileURLToPath } from "node:url";
import { OccGeometry } from "@commandagi/app-3d-design/ui/model/geometry-occ";

test("shell refuses the invalid rounded-box cavity through direct and face-history paths", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const box = occ.makeBox([0, 0, 15], [50, 50, 30]);
    const topEdges = occ.getEdges(box).filter((e) => {
      const bounds = occ.getBoundingBox(e);
      return bounds.min[2] > 29.999 && bounds.max[2] < 30.001;
    });
    assert.equal(topEdges.length, 4);
    const rounded = occ.fillet(box, topEdges, 3);
    const openings = occ.getFaces(rounded).filter((f) => occ.faceCenter(f)[2] > 29.999);
    assert.equal(openings.length, 1);
    assert.throws(() => occ.shell(rounded, openings, 2), /Shell operation failed:.*invalid/);
    assert.throws(() => occ.evolve({ op: "shell", solid: rounded, faces: openings, thickness: 2 }, occ.getFaces(rounded)), /Shell operation failed:.*invalid/);
    assert.ok(occ.checkShape(rounded), "refusing a cavity preserves its input body");
  });
});

test("shell keeps a valid open box and refuses a wall that leaves no cavity in both paths", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const box = occ.makeBox([0, 0, 5], [10, 10, 10]);
    const faces = occ.getFaces(box);
    const openings = faces.filter((f) => occ.faceCenter(f)[2] > 9.999);
    for (const shell of [
      (thickness: number) => occ.shell(box, openings, thickness),
      (thickness: number) => occ.evolve({ op: "shell", solid: box, faces: openings, thickness }, faces).result,
    ]) {
      const result = shell(2);
      assert.ok(occ.checkShape(result));
      assert.ok(Math.abs(occ.getVolume(result) - 712) < 1e-6);
      assert.throws(() => shell(6), /Shell operation failed:/);
    }
  });
});

test("closed shell refuses an offset core in place of cavity walls", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const box = occ.makeBox([0, 0, 5], [10, 10, 10]);
    // A closed 2 mm wall is 1000 − 6³ = 784, never the 216 mm³ offset core.
    for (const shell of [
      () => occ.shell(box, [], 2),
      () => occ.evolve({ op: "shell", solid: box, faces: [], thickness: 2 }, occ.getFaces(box)).result,
    ]) assert.throws(shell, /Shell operation failed: closed shell has no enclosed cavity/);
  });
});

test("seed Camera cowl keeps its open loft shell and downstream geometry", async () => {
  const doc = await readThreeD(fileURLToPath(new URL("../vendor/examples/Camera cowl.3d.tsx", import.meta.url)));
  const kernel = await getKernel();
  kernel.occ.withTemporaryShapes(() => {
    const result = rebuild(doc, kernel as never);
    assert.deepEqual(result.errors, {});
    assert.equal(result.meshes.length, 1);
    assert.ok(result.meshes[0]!.featureIds.includes("cowl/shell"));
    assert.ok(kernel.occ.checkShape(result.meshes[0]!.shape));
    assert.ok(Math.abs(kernel.occ.getVolume(result.meshes[0]!.shape) - 19537.310962699044) < 1e-6);
  });
});

test("Geometry closed shell builds the cavity walls rather than an offset core", async () => {
  const { occ } = await getKernel();
  occ.withTemporaryShapes(() => {
    const geometry = new OccGeometry(occ);
    const box = geometry.run({ op: "box", size: [10, 10, 10], center: [0, 0, 5] }, {});
    assert.ok(!box.refused);
    const shell = geometry.run({ op: "shell", body: "box", thickness: 2, openings: null }, { box: box.body });
    assert.ok(!shell.refused);
    assert.ok(geometry.kernelValid(shell.body));
    assert.ok(Math.abs(geometry.measure(shell.body).volume! - (1000 - 6 ** 3)) < 1e-6);
  });
});
