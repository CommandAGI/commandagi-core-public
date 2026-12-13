// The service keeps four rebuilds; the shapes of every other rebuild are released, so the kernel's shape count stays
// bounded across many distinct documents, and a request that holds an evicted result still reads it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { getKernel } from "../src/kernel.js";
import { holdingRequest, rebuildDocument } from "../src/rebuilds.js";

const documentOf = (i: number) =>
  serializeDocument(addFeature(newDocument(`Rebuild ${i}`), { id: "box", name: "Box", type: "box", center: [0, 0, 0], size: [10 + i, 20, 30], operation: "new" }));

test("many distinct rebuilds keep the kernel's shape count bounded", async () => {
  const { occ } = await getKernel();
  const counts: number[] = [];
  for (let i = 0; i < 40; i++) {
    await rebuildDocument(documentOf(i));
    counts.push(occ.shapeCount());
  }
  const settled = counts.slice(10);
  assert.ok(Math.max(...settled) <= Math.max(...counts.slice(0, 10)) + 1, `shape counts grew: ${counts.join(",")}`);
});

test("a request holding an evicted result still reads it; the shapes go when it ends", async () => {
  const { occ } = await getKernel();
  await rebuildDocument(documentOf(100)); // settle
  let during = 0;
  await holdingRequest(async () => {
    const held = await rebuildDocument(documentOf(101));
    for (let i = 0; i < 8; i++) await rebuildDocument(documentOf(102 + i)); // evicts 101
    during = occ.shapeCount();
    const volume = occ.getVolume(held.result.bodies[0]!.shape);
    assert.ok(Math.abs(volume - 111 * 20 * 30) < 1e-6, "the evicted result's body still measures");
  });
  assert.ok(occ.shapeCount() < during, `shapes freed once the request ended (${during} -> ${occ.shapeCount()})`);
});
