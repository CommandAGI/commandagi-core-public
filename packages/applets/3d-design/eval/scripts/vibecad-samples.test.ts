// VibeCAD's samples (working/home+user-commandagi+examples/vibecad/*.3d.tsx, the cards of the studio's start page) rebuild on the exact kernel:
// every feature builds, with no error, into one solid of the size the sample says. A sample that stops building would
// open as a broken model in front of a new visitor.
//
// Run:  cd packages/applets/3d-design/eval && npx tsx --test scripts/vibecad-samples.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serializeDocument } from "@commandagi/3d-core/io";
import { observeThreeD } from "../src/observe.js";
import { observeResult } from "../src/observe-core.js";
import { readThreeD } from "./read-code.js";

const DIR = fileURLToPath(new URL("../../../../../working/home+user-commandagi+examples/vibecad/", import.meta.url));
/** Each sample's outer size (x, y, z) in millimetres, as its comment describes the part. */
const SIZE: Record<string, [number, number, number]> = {
  "Mounting plate.3d.tsx": [80, 50, 5],
  "Angle bracket.3d.tsx": [50, 30, 40],
  "Enclosure.3d.tsx": [90, 60, 30],
  "Bolted flange.3d.tsx": [120, 120, 30],
};

test("the samples are the ones this test sizes", () => {
  assert.deepEqual(readdirSync(DIR).filter((f) => f.endsWith(".3d.tsx")).sort(), Object.keys(SIZE).sort());
});

for (const [file, size] of Object.entries(SIZE)) {
  test(`the sample ${file} rebuilds every feature into one solid of ${size.join(" × ")} mm`, async () => {
    const doc = await readThreeD(DIR + file);
    const result = observeResult(await observeThreeD(serializeDocument(doc), file, {}, [], {})) as any;
    const o = result.observation;
    assert.deepEqual(o.errors ?? {}, {}, `${file}: ${JSON.stringify(o.errors)}`);
    assert.equal(o.bodies.length, 1, `${file}: ${o.bodies.length} bodies`);
    const body = o.bodies[0];
    assert.ok(body.mass.volume > 0, `${file}: volume ${body.mass.volume}`);
    const box = body.bbox ?? body.bounds;
    const got = [0, 1, 2].map((k) => box.max[k] - box.min[k]);
    got.forEach((v, k) => assert.ok(Math.abs(v - size[k]!) < 0.05, `${file}: size ${got.map((n) => n.toFixed(2)).join(" × ")}`));
  });
}
