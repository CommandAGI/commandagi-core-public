// A SPLIT BUILD (src/split-build.ts): a document's ready groups built on two kernels (two OCCT instances, as two workers
// load them), placed by the kernel scheduler, handing their steps over through the frontier. Every step's shapes read
// back as themselves (our occt-wasm reads binary BRep exactly), so the join reads both branches from their binary BRep,
// a fused cylinder's too, and builds only itself. Every body is the uninterrupted rebuild's, to the byte, as binary BRep.
// Real kernels; nothing mocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { readyGroups } from "@commandagi/app-3d-design/ui/model/ready-groups";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { createKernelScheduler } from "@commandagi/world/kernel-scheduler.js";
import { getKernel, type NodeKernel } from "../src/kernel.js";
import { loadOcct } from "../src/occ.js";
import { splitBuild, type SplitExecutor } from "../src/split-build.js";

const docOf = (lines: string[]) =>
  documentOfGraph(runCodeSource({ path: "Split.3d.tsx", inputs: {}, source: `export default () => (\n  <part name="split">\n${lines.map((l) => `    ${l}`).join("\n")}\n  </part>\n);\n` }).graph);

/** Two branches and their join. `hub`: B is a block fused with a cylinder, whose binary BRep stock OCCT read back changed. */
const branches = (hub: boolean) =>
  docOf([
    `<box id="a1" center={[-20, 0, 5]} size={[40, 30, 10]} operation="new" />`,
    `<box id="a2" center={[-20, 0, 8]} size={[10, 40, 6]} operation="cut" consumes={["a1"]} />`,
    `<box id="b1" center={[15, 0, 5]} size={[30, 30, 10]} operation="new" />`,
    hub
      ? `<cylinder id="b2" center={[30, 0, 0]} axis={[0, 0, 1]} radius={8} height={10} operation="add" consumes={["b1"]} />`
      : `<box id="b2" center={[15, 0, 8]} size={[40, 10, 6]} operation="cut" consumes={["b1"]} />`,
    `<combine id="join" operation="union" consumes={["a1", "b1"]} />`,
    `<box id="slot" center={[0, 0, 10]} size={[6, 50, 4]} operation="cut" consumes={["join"]} />`,
  ]);

async function secondKernel(): Promise<NodeKernel> {
  const [gcs, occt] = await Promise.all([createNodePlaneGcs(), loadOcct()]);
  return { occ: new OccApiImpl(occt), gcs } as NodeKernel;
}

const hex = (b: Uint8Array | null | undefined) => (b ? Buffer.from(b).toString("hex") : "");
const brepsOf = (k: NodeKernel, doc: ReturnType<typeof branches>) => {
  const r = rebuild(doc, k as never);
  return Object.fromEntries(r.bodies.map((b) => [b.featureIds[0]!, hex(k.occ.exportBREPBinary?.(b.shape))]));
};
const splitBreps = (bodies: { made: string; bytes: Uint8Array | null }[]) => Object.fromEntries(bodies.map((x) => [x.made, hex(x.bytes)]));

test("the branches of a document are its ready groups, and the join reads both", () => {
  assert.deepEqual(readyGroups(branches(false)), [
    { id: "g0", features: ["a1", "a2"], reads: [] },
    { id: "g1", features: ["b1", "b2"], reads: [] },
    { id: "g2", features: ["join", "slot"], reads: ["g0", "g1"] },
  ]);
});

test("a split build over two kernels is the uninterrupted rebuild, every step carried as binary BRep", async () => {
  const a = await getKernel();
  const b = await secondKernel();
  const executors: SplitExecutor[] = [
    { id: "w1", place: "page", kernel: a, priorMsPerUnit: 10 },
    { id: "w2", place: "page", kernel: b, priorMsPerUnit: 10 },
  ];
  // Boxes: both branches run at once, one on each kernel; the join reads both from the frontier and builds itself.
  const boxes = branches(false);
  const split = await splitBuild(boxes, executors, createKernelScheduler());
  assert.deepEqual(split.errors, {});
  const [ga, gb, join] = split.groups;
  assert.notEqual(ga!.executor, gb!.executor, "the two branches ran on two kernels");
  assert.ok(ga!.settled && gb!.settled);
  assert.deepEqual(join!.carried.sort(), ["a1", "a2", "b1", "b2"]);
  assert.deepEqual(join!.built, ["join", "slot"]);
  const whole = brepsOf(a, boxes);
  assert.deepEqual(splitBreps(split.bodies), whole);
  assert.deepEqual(brepsOf(b, boxes), whole, "the uninterrupted rebuild is one binary BRep in either kernel");

  // A fused cylinder (a stock OCCT read normalised its axes, and the cylinder was built again where the join ran): it
  // settles, and the join builds only itself.
  const hub = branches(true);
  const replay = await splitBuild(hub, executors, createKernelScheduler());
  assert.deepEqual(replay.errors, {});
  const [ra, rb, rj] = replay.groups;
  assert.ok(ra!.settled && rb!.settled);
  assert.deepEqual(rj!.carried.sort(), ["a1", "a2", "b1", "b2"]);
  assert.deepEqual(rj!.built, ["join", "slot"]);
  assert.deepEqual(splitBreps(replay.bodies), brepsOf(a, hub));
});
