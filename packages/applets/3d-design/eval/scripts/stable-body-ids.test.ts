// A body placed by a joint stays placed when a body is added before it in the timeline. The placement is written into
// the .3d.tsx under the body's id, and the rebuild names a body by the feature that made it, so the key still means the
// same body after the edit. When the rebuild counted bodies (`body_N`), the inserted box took `body_0`, the arm became
// `body_2`, and the arm's placement moved the base. Real kernel, the file written and read back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { solveAssembly } from "@commandagi/3d-core/assembly";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph, writeBackThreeD } from "@commandagi/app-3d-design/ui/model/code-source";
import { assemblyBodies } from "@commandagi/app-3d-design/ui/model/joint-pick";
import { getKernel } from "../src/kernel.js";

const SOURCE = `export default () => (
  <part name="Hinge">
    <box id="base" center={[0, 0, -5]} size={[40, 40, 10]} operation="new" />
    <box id="arm" center={[50, 0, 5]} size={[100, 10, 10]} operation="new" />
  </part>
);
`;
const run = (source: string) => {
  const graph = runCodeSource({ path: "Hinge.3d.tsx", source, inputs: {} }).graph;
  return { graph, doc: documentOfGraph(graph) };
};
const round = (v: readonly number[]) => v.map((x) => Math.round(x * 1000) / 1000 + 0);

test("a placement written by a joint stays on its body when a body is inserted before it", { timeout: 120_000 }, async () => {
  const kernel = await getKernel();
  const { graph, doc } = run(SOURCE);
  const first = rebuild(doc, kernel as never);
  assert.deepEqual(first.bodies.map((b) => b.id), ["base", "arm"], "a body is named by the feature that made it");

  // The arm turns a quarter turn about +Z round the origin: it then points along +Y.
  const jointed = { ...doc, dynamics: { joints: [{ id: "hinge", kind: "revolute" as const, a: "arm", b: "base", anchor: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], home: Math.PI / 2 }] } };
  const solved = solveAssembly(jointed, { bodies: assemblyBodies(first) });
  assert.equal(solved.refused, undefined);
  assert.deepEqual(Object.keys(solved.doc.bodyMeta ?? {}).filter((k) => solved.doc.bodyMeta![k]!.transform), ["arm"]);
  const written = writeBackThreeD(SOURCE, graph, doc, solved.doc, "Hinge");
  if (written.kind !== "ok") assert.fail(written.reason);
  assert.match(written.text, /<body\b[^>]*id="arm"[^>]*transform=\{\{/s, written.text);

  // A person adds a box at the top of the timeline, before both.
  const edited = written.text.replace(`<part name="Hinge">`, `<part name="Hinge">\n    <box id="spacer" center={[0, 0, -40]} size={[10, 10, 10]} operation="new" />`);
  const back = run(edited).doc;
  assert.deepEqual(Object.keys(back.bodyMeta ?? {}).filter((k) => back.bodyMeta![k]!.transform), ["arm"], "the code still places the arm");

  const built = rebuild(back, kernel as never);
  assert.deepEqual(built.errors, {});
  assert.deepEqual(built.bodies.map((b) => b.id), ["spacer", "base", "arm"]);
  const box = (id: string) => {
    const bb = kernel.occ.getBoundingBox(built.bodies.find((b) => b.id === id)!.shape as never);
    return [round(bb.min), round(bb.max)];
  };
  assert.deepEqual(box("arm"), [[-5, 0, 0], [5, 100, 10]], "the arm is turned to +Y");
  assert.deepEqual(box("base"), [[-20, -20, -10], [20, 20, 0]], "the base stays as drawn");
  assert.deepEqual(box("spacer"), [[-5, -5, -45], [5, 5, -35]], "the inserted box stays as drawn");

  // The next solve finds the arm where it is and writes nothing new.
  const again = solveAssembly({ ...back, dynamics: jointed.dynamics }, { bodies: assemblyBodies(built) });
  assert.deepEqual(again.doc.bodyMeta?.arm?.transform, back.bodyMeta?.arm?.transform);
});
