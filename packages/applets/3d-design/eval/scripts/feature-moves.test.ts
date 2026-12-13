// The features that move a shape (`occ.translate`) build in the image: a through cut, a symmetric extrude and a copied
// body. On 2026-10-11 the `:dev` image built every one of them to an error ("work is not a function"): a private
// method of the kernel took the name of the shape move, and the shipped mounting plate came out without its holes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCodeHeadless } from "@commandagi/code-headless";
import { evalThreeD } from "../src/eval.js";

const NAME = "Mounting plate.3d.tsx";
const PLATE = readFileSync(fileURLToPath(new URL(`../vendor/examples/${NAME}`, import.meta.url)), "utf8");

test("the shipped mounting plate builds with its two holes cut through", { timeout: 120_000 }, async () => {
  const graph = (await runCodeHeadless({ path: NAME, source: PLATE, inputs: {} })).graph;
  const out = await evalThreeD(JSON.stringify(graph));
  assert.deepEqual(out.errors, {});
  const holes = 2 * Math.PI * 3 ** 2 * 6;
  // 60 x 40 x 6 less the two holes, less the 2 mm fillets of the top edges (r²(1 - π/4) over a 200 mm outline, about 172).
  assert.ok(Math.abs(out.measure.volume! - (14400 - holes - 172)) < 20, `volume ${out.measure.volume}`);
  assert.equal(out.meshTris, 692);
});

test("a symmetric extrude and a copied body build where they are placed", { timeout: 120_000 }, async () => {
  const source = `export default () => (
  <part name="Moves">
    <sketch id="s1" name="Square" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="a" x={0} y={0} />
      <point id="b" x={10} y={0} />
      <point id="c" x={10} y={10} />
      <point id="d" x={0} y={10} />
      <line id="l1" a="a" b="b" />
      <line id="l2" a="b" b="c" />
      <line id="l3" a="c" b="d" />
      <line id="l4" a="d" b="a" />
    </sketch>
    <extrude id="e1" name="Block" profile={{ sketch: "s1" }} distance={8} symmetric operation="new" />
    <copyBody id="c1" name="Copies" bodyId="e1" translate={[20, 0, 0]} count={2} consumes={["e1"]} />
  </part>
);`;
  const graph = (await runCodeHeadless({ path: "Moves.3d.tsx", source, inputs: {} })).graph;
  const out = await evalThreeD(JSON.stringify(graph));
  assert.deepEqual(out.errors, {});
  assert.equal(out.bodies, 3);
  assert.ok(Math.abs(out.measure.volume! - 3 * 800) < 1, `volume ${out.measure.volume}`);
  assert.deepEqual(out.measure.boundingBox?.min.map((v: number) => Math.round(v)), [0, 0, -4]);
  assert.deepEqual(out.measure.boundingBox?.max.map((v: number) => Math.round(v)), [50, 10, 4]);
});
