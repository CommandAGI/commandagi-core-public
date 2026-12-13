// The selector editor's half on the real kernel (ui/model/selector-edit.ts): a fillet's picked edge turned into a
// query chooses that edge; the query edited (its place removed) chooses the four vertical edges, and the rebuild rounds
// all four; a top face picked becomes "facing +Z, farthest along +Z". What the editor counts is what the rebuild uses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import type { ThreeDDocument, TopoRef, TopoSelector } from "@commandagi/3d-core/types";
import { rebuild } from "@commandagi/app-3d-design/ui/model/rebuild";
import { choiceBodies, chosenCount, queryFromPick, withTest } from "@commandagi/app-3d-design/ui/model/selector-edit";
import { serializeDocument } from "@commandagi/3d-core/io";
import { getKernel } from "../src/kernel";
import { choicesOf } from "../src/kernel-ops";

const R = 2;
const edgePick: TopoRef = { kind: "edge", signature: { point: [10, 10, 5], length: 10, dir: [0, 0, 1] } };

function block(edges: unknown[]): ThreeDDocument {
  let doc = newDocument("Block");
  doc = addFeature(doc, { id: "block", name: "Block", type: "box", center: [0, 0, 5], size: [20, 20, 10], operation: "new" } as never);
  return addFeature(doc, { id: "round", name: "Round", type: "fillet", edges, radius: R } as never);
}
const volume = (r: ReturnType<typeof rebuild>) => r.bodies.reduce((v, b) => v + r.occ.getVolume(b.shape), 0);

test("a picked edge becomes a query that chooses it; edited, the query chooses what the rebuild then rounds", { timeout: 180_000 }, async () => {
  const kernel = await getKernel();
  const picked = rebuild(block([edgePick]), kernel);
  assert.deepEqual(picked.errors, {});
  const at = choiceBodies(picked, "round");
  const query = queryFromPick(at, edgePick);
  assert.ok(query && "select" in query);
  assert.deepEqual(query.select.parallel, [0, 0, 1]);
  assert.deepEqual(chosenCount(at, query), { count: 1 }, "the query chooses the picked edge alone");
  assert.deepEqual(chosenCount(at, edgePick), { count: 1 });

  const everyVertical: TopoSelector = { ...query, select: withTest(query.select, "inBox", undefined) };
  assert.deepEqual(chosenCount(at, everyVertical), { count: 4 });
  const queried = rebuild(block([everyVertical]), kernel);
  assert.deepEqual(queried.errors, {});
  const round = (1 - Math.PI / 4) * R * R * 10;
  assert.ok(Math.abs(volume(picked) - (4000 - round)) < 1e-6, `one round: ${volume(picked)}`);
  assert.ok(Math.abs(volume(queried) - (4000 - 4 * round)) < 1e-6, `four rounds: ${volume(queried)}`);

  // A query that chooses nothing says 0, and the feature then fails by name.
  const none: TopoSelector = { kind: "edge", select: { parallel: [0, 0, 1], length: { min: 50 } } };
  assert.deepEqual(chosenCount(at, none), { count: 0 });
  assert.match(rebuild(block([none]), kernel).errors.round ?? "", /not found/);
  // A test a face has and an edge does not is the query's own error, said as the rebuild says it.
  const wrong = chosenCount(at, { kind: "edge", select: { normal: [0, 0, 1] } });
  assert.ok("error" in wrong && /tests a face/.test(wrong.error), JSON.stringify(wrong));

  // The service's `choices` op, as the editor asks it: a pick's count and its query; a query that chooses nothing says
  // 0 though the build then fails.
  const asked = await choicesOf({ docText: serializeDocument(block([edgePick, none])), feature: "round", targets: [edgePick, none] });
  assert.deepEqual(asked.targets.map((a) => ("count" in a ? a.count : a.error)), [1, 0]);
  assert.deepEqual((asked.targets[0] as { query?: TopoSelector }).query, query);
  await assert.rejects(choicesOf({ docText: serializeDocument(block([edgePick])), feature: "nothing", targets: [] }), /no feature "nothing"/);

  const top: TopoRef = { kind: "face", signature: { point: [0, 0, 10], normal: [0, 0, 1] } };
  const topQuery = queryFromPick(at, top);
  assert.deepEqual(topQuery?.select, { normal: [0, 0, 1], farthest: [0, 0, 1] });
  assert.deepEqual(chosenCount(at, topQuery!), { count: 1 });
});
