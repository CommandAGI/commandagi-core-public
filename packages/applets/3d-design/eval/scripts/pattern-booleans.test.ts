// A pattern's instances are combined in one boolean, and the operations asked about one document share one rebuild.
// On 2026-10-13 a 300 x 300 x 8 plate with an 11 x 11 pattern of holes took 12 s to rebuild on this machine and 28 s on
// the hosted service: one cut per hole, each against a plate that had every hole before it. Then each export or
// measure of the same document rebuilt it again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeHeadless } from "@commandagi/code-headless";
import { evalThreeD } from "../src/eval.js";
import { getKernel } from "../src/kernel.js";
import { observeThreeD } from "../src/observe.js";
import { exportDocument, tessellateAt } from "../src/kernel-ops.js";
import { rebuildCounts } from "../src/rebuilds.js";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";

const graphOf = async (name: string, source: string) => JSON.stringify((await runCodeHeadless({ path: name, source, inputs: {} })).graph);

const PLATE = `export default () => (
  <part name="Deck">
    <box id="plate" center={[0, 0, 4]} size={[300, 300, 8]} operation="new" />
    <cylinder id="hole" center={[-125, -125, -1]} axis={[0, 0, 1]} radius={3.3} height={10} operation="cut" consumes={["plate"]} />
    <linearPattern id="grid" seedFeature="hole" direction={[1, 0, 0]} spacing={25} count={11} direction2={[0, 1, 0]} spacing2={25} count2={11} consumes={["hole"]} />
  </part>
);`;

/** How many times each boolean of the kernel ran during `work`. */
async function booleans<T>(work: () => Promise<T>): Promise<{ out: T; calls: Record<string, number> }> {
  const { occ } = await getKernel();
  const slots = occ as never as Record<string, (...a: unknown[]) => unknown>;
  const names = ["cut", "cutMultiple", "fuse", "fuseMultiple"];
  const calls: Record<string, number> = {};
  const own = names.map((n) => [n, slots[n]!] as const);
  for (const [n, f] of own) slots[n] = (...a: unknown[]) => ((calls[n] = (calls[n] ?? 0) + 1), f.apply(occ, a));
  try {
    return { out: await work(), calls };
  } finally {
    for (const [n] of own) delete slots[n];
  }
}

test("an 11 x 11 pattern of holes is two cuts, and the plate has its volume", { timeout: 300_000 }, async () => {
  const docText = await graphOf("Deck.3d.tsx", PLATE);
  const { out, calls } = await booleans(() => evalThreeD(docText));
  assert.deepEqual(out.errors, {});
  assert.equal(out.bodies, 1);
  const volume = 300 * 300 * 8 - 121 * Math.PI * 3.3 ** 2 * 8;
  assert.ok(Math.abs(out.measure.volume! - volume) < 1, `volume ${out.measure.volume}, not ${volume}`);
  // The seed's own cut, then one cut of the 120 instances.
  assert.deepEqual(calls, { cut: 1, cutMultiple: 1 });
});

test("a pattern of additions that overlap is one union with the volume of the union", { timeout: 300_000 }, async () => {
  const docText = await graphOf(
    "Ridge.3d.tsx",
    `export default () => (
  <part name="Ridge">
    <box id="base" center={[30, 0, -5]} size={[100, 40, 10]} operation="new" />
    <cylinder id="post" center={[0, 0, 0]} axis={[0, 0, 1]} radius={10} height={6} operation="add" consumes={["base"]} />
    <linearPattern id="row" seedFeature="post" direction={[1, 0, 0]} spacing={15} count={5} consumes={["post"]} />
  </part>
);`,
  );
  const { out, calls } = await booleans(() => evalThreeD(docText));
  assert.deepEqual(out.errors, {});
  assert.equal(out.bodies, 1);
  // Five discs of radius 10, 15 apart: each neighbouring pair shares a lens.
  const r = 10;
  const d = 15;
  const lens = 2 * r * r * Math.acos(d / (2 * r)) - (d / 2) * Math.sqrt(4 * r * r - d * d);
  const volume = 100 * 40 * 10 + 6 * (5 * Math.PI * r * r - 4 * lens);
  assert.ok(Math.abs(out.measure.volume! - volume) < 1, `volume ${out.measure.volume}, not ${volume}`);
  assert.deepEqual(calls, { fuse: 1, fuseMultiple: 1 });
});

test("observe, export and tessellate of one document are one rebuild", { timeout: 300_000 }, async () => {
  const docText = await graphOf("Deck.3d.tsx", PLATE.replace("radius={3.3}", "radius={3.4}"));
  const before = { ...rebuildCounts };
  const seen = await observeThreeD(docText, "");
  assert.equal(seen.observation.bodies.length, 1);
  const step = (await exportDocument({ docText, format: "step" })).content;
  assert.match(step, /^ISO-10303-21/);
  assert.equal((await tessellateAt({ docText, deflection: 0.5 })).length, 1);
  assert.deepEqual(
    { built: rebuildCounts.built - before.built, kept: rebuildCounts.kept - before.kept },
    { built: 1, kept: 2 },
  );
});

test("121 separate primitive cuts build in one boolean with the plate's exact volume", { timeout: 300_000 }, async () => {
  const cuts = Array.from({ length: 121 }, (_, i) =>
    `<cylinder id="cut${i}" center={[${-125 + (i % 11) * 25}, ${-125 + Math.floor(i / 11) * 25}, -1]} axis={[0, 0, 1]} radius={3} height={10} operation="cut" />`,
  ).join("\n");
  const docText = await graphOf("Separate cuts.3d.tsx", `export default () => <part name="Separate cuts">
    <box id="plate" center={[0, 0, 4]} size={[300, 300, 8]} operation="new" />
    ${cuts}
  </part>;`);
  const { out, calls } = await booleans(() => evalThreeD(docText));
  assert.deepEqual(out.errors, {});
  assert.equal(out.bodies, 1);
  assert.ok(Math.abs(out.measure.volume! - (300 * 300 * 8 - 121 * Math.PI * 9 * 8)) < 1);
  assert.deepEqual(calls, { cutMultiple: 1 });
});

test("a refused cut in a batch reports its own feature and keeps the other cuts", async () => {
  let doc = addFeature(newDocument("Refused cut"), {
    id: "plate", name: "Plate", type: "box", center: [0, 0, 4], size: [60, 40, 8], operation: "new",
  });
  for (let i = 0; i < 3; i++) doc = addFeature(doc, {
    id: `cut${i}`, name: `Cut ${i}`, type: "cylinder", center: [-20 + i * 20, 0, -1], axis: [0, 0, 1],
    radius: i === 1 ? -3 : 3, height: 10, operation: "cut",
  });
  const kernel = await getKernel();
  const out = rebuild(doc, kernel);
  assert.deepEqual(Object.keys(out.errors), ["cut1"]);
  assert.equal(out.bodies.length, 1);
  const volume = kernel.occ.getVolume(out.bodies[0]!.shape);
  assert.ok(Math.abs(volume - (60 * 40 * 8 - 2 * Math.PI * 9 * 8)) < 0.01, `volume ${volume}`);
});
