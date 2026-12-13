// A sketch placed by a face pick that two faces match about equally (`ops/build.ts` resolvePlaneFrame). Faces in one
// plane give one plane: the sketch is placed on it at the pick's point. Faces in two planes give two frames: the sketch
// is refused by name, never placed at the pick's point facing +z. Real kernel; nothing mocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { getKernel } from "../src/kernel.js";

const docOf = (lines: string[]) =>
  documentOfGraph(runCodeSource({ path: "Pick.3d.tsx", inputs: {}, source: `export default () => (\n  <part name="pick">\n${lines.map((l) => `    ${l}`).join("\n")}\n  </part>\n);\n` }).graph);

const padOn = (point: number[]) => [
  `<sketch id="pad" plane={{ type: "face", ref: { kind: "face", signature: { point: [${point.join(", ")}] } } }}>`,
  ...[[-2, -2], [2, -2], [2, 2], [-2, 2]].map(([x, y], i) => `  <point id="p${i}" x={${x}} y={${y}} />`),
  ...[0, 1, 2, 3].map((i) => `  <line id="l${i}" a="p${i}" b="p${(i + 1) % 4}" />`),
  `</sketch>`,
  `<extrude id="boss" profile={{ sketch: "pad" }} distance={5} operation="new" />`,
];

test("a pick between two coplanar faces places the sketch on their plane; one on an edge is refused", async () => {
  const kernel = await getKernel();
  // Two overlapping blocks (two bodies) whose tops are one plane (z = 10), and a pick in the overlap, 2 mm from every
  // side: both tops match it equally.
  const coplanar = rebuild(
    docOf([
      `<box id="left" center={[-9, 0, 5]} size={[22, 20, 10]} operation="new" />`,
      `<box id="right" center={[9, 0, 5]} size={[22, 20, 10]} operation="new" />`,
      ...padOn([0, 0, 10]),
    ]),
    kernel as never,
  );
  assert.deepEqual(coplanar.errors, {});
  const frame = (coplanar.sketches.get("pad")!.mount as { kind: "plane"; frame: { origin: number[]; n: number[] } }).frame;
  assert.deepEqual(frame.origin, [0, 0, 10]);
  assert.deepEqual(frame.n.map((c) => Math.round(c * 1e9) / 1e9 + 0), [0, 0, 1]);
  const boss = coplanar.bodies.find((b) => b.featureIds.includes("boss"))!;
  assert.ok(Math.abs(kernel.occ.getVolume(boss.shape) - 4 * 4 * 5) < 1e-6);

  // A pick on the top edge of one block: its top (normal +z) and its side (normal +y) match it equally.
  const edge = rebuild(docOf([`<box id="block" center={[0, 0, 5]} size={[20, 20, 10]} operation="new" />`, ...padOn([0, 10, 10])]), kernel as never);
  assert.match(edge.errors.pad ?? "", /face pick at \(0, 10, 10\) is ambiguous: two faces in different planes .*normals \[0, 0, 1\] and \[0, 1, 0\]|normals \[0, 1, 0\] and \[0, 0, 1\]/);
  assert.equal(edge.bodies.some((b) => b.featureIds.includes("boss")), false);
});
