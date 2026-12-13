// THE MECHANICAL ENGINEER'S DESIGNS STAY EDITABLE (docs/mech-engineer.md): each of HeyFabLab's engineered creations
// (hardware/HeyFabLab/*/) takes an edit from the 3D editor in its assembly and in every printed part
// (./editable-design.ts, the gate the step runs).
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/engineered-designs.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { editableDesign } from "./editable-design";

const designs = fileURLToPath(new URL("../../../../../../working/home+org-commandagi+hardware/HeyFabLab/", import.meta.url));
const folders = existsSync(designs) ? readdirSync(designs).filter((d) => existsSync(path.join(designs, d, "proposal.json"))) : [];
for (const name of folders) {
  const dir = path.join(designs, name);
  const stem = readdirSync(dir).find((f) => f.endsWith(".3d.tsx"));
  test(`${name}: its assembly and each printed part take an edit from the 3D editor`, { skip: stem ? false : "not engineered yet" }, () => {
    const { problems, printed } = editableDesign(dir, stem!);
    assert.deepEqual(problems, []);
    assert.ok(printed > 0, `${name} has printed parts`);
  });
}
