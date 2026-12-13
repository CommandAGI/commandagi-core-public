// A long editing session on one kernel: many STEP files read and written, then modelling goes on. The kernel runs its
// STEP reads and writes itself, so a held kernel (the optimizer's, or a document with many imports) must stay sound.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { Feature } from "@commandagi/3d-core/types";
import { getKernel } from "../src/kernel.js";
import { observeThreeD } from "../src/observe.js";

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../../../../tests/workbench/fixtures/previews/${name}`, import.meta.url)), "utf8");
const board = fixture("ecc83-pp.step");
const plate = fixture("mounting-plate.iges");
// Each read names another file, so no read is answered from the translated-file cache.
const another = (i: number) => board.replace("FILE_NAME('ecc83-pp.step'", `FILE_NAME('ecc83-pp ${i}.step'`);
const size = (b: { min: number[]; max: number[] }) => b.max.map((v, i) => Math.round((v - b.min[i]!) * 100) / 100);
const BOARD = [52.07, 46.36, 1.51];
const PLATE = [60, 40, 6];

test("one kernel reads and writes STEP forty times each, reads and writes IGES, and still models", async () => {
  const { occ } = await getKernel();
  const box = occ.makeBox([0, 0, 0], [10, 20, 30]);
  for (let i = 0; i < 40; i++) {
    const read = occ.importSTEP(another(i));
    assert.equal(read.length, 1, `read ${i}`);
    assert.deepEqual(size(occ.getBoundingBox(read[0]!)), BOARD, `read ${i}`);
    occ.freeShape(read[0]!);
    const written = occ.exportSTEP([box]);
    assert.match(written ?? "", /^ISO-10303-21;/, `write ${i}`);
    if (i % 10 === 0) {
      const [back] = occ.importSTEP(written!);
      assert.ok(Math.abs(occ.getVolume(back!) - 6000) < 1e-6, `write ${i} reads back as the box`);
      const [igs] = occ.importIGES(plate);
      assert.deepEqual(size(occ.getBoundingBox(igs!)), PLATE, `IGES ${i}`);
      assert.match(occ.exportIGES([box]) ?? "", /T\s*\d+\s*$/, `IGES write ${i}`);
    }
  }
  // Modelling after the session: a box with a hole through it.
  const holed = occ.cut(occ.makeBox([0, 0, 0], [10, 10, 10]), occ.makeCylinder([0, 0, -10], [0, 0, 1], 2, 20));
  assert.ok(Math.abs(occ.getVolume(holed) - (1000 - Math.PI * 4 * 10)) < 1e-6);
});

test("ten observations of a document that imports a STEP file each import the board", async () => {
  for (let i = 0; i < 10; i++) {
    // A new document each time, so the observation cache does not answer; the same file, so its translation is kept.
    const doc = addFeature(newDocument(`board ${i}`), { id: "f0", name: "board", type: "import", format: "step", data: board, operation: "new" } as Feature);
    const { observation } = await observeThreeD(serializeDocument(doc), `d${i}`);
    assert.deepEqual(observation.errors, {}, `read ${i}`);
    assert.equal(observation.bodies.length, 1, `read ${i}`);
  }
});
