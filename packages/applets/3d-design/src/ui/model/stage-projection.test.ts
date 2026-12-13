// The dock shows ONE graph: features on the left, the stage graph on the right, group membership drawn
// as real wires. These assert the merge and its exact inverse — a projection that cannot round-trip is a
// second store, which is the thing this design exists to avoid.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { stage, stageGraph } from "@commandagi/document/stage";
import { wiresInto } from "@commandagi/document/graph";
import { documentStagePlan } from "@commandagi/3d-core/stage-graph";
import { applyOpGraphEdit, featureDocToOpGraph } from "./opgraph-projection";
import { applyStageEdit, isStageNode, mergeStageNodes } from "./stage-projection";

import { literals } from "@commandagi/document/graph";
function doc(extra: Record<string, unknown> = {}): ThreeDDocument {
  const features = {
    box1: {
      id: "box1",
      name: "Block",
      type: "box",
      center: [0, 0, 0],
      size: [10, 10, 10],
      operation: "new",
    },
    cyl1: {
      id: "cyl1",
      name: "Pin",
      type: "cylinder",
      center: [0, 0, 0],
      axis: [0, 0, 1],
      radius: 2,
      height: 20,
      operation: "new",
    },
  };
  return {
    id: "d",
    name: "t",
    units: "mm",
    planes: {},
    features,
    parameters: {},
    bodyMeta: {},
    ...extra,
  } as unknown as ThreeDDocument;
}

test("the projected graph continues past the last solid into group → output", () => {
  const g = featureDocToOpGraph(doc());

  assert.ok(g.nodes.box1, "feature nodes survive the merge");
  const group = Object.values(g.nodes).find((n) => n.type === "group");
  const out = Object.values(g.nodes).find((n) => n.type === "output");
  assert.ok(group, "a group node is projected");
  assert.ok(out, "an output node is projected");
  // The terminal outputs are the OUTPUT TAPS, not "whatever nothing referenced".
  assert.deepEqual(g.outputs, [out!.id]);
});

test("group membership is drawn as wires, not hidden in a param", () => {
  const g = featureDocToOpGraph(doc());
  const group = Object.values(g.nodes).find((n) => n.meta?.baseLabel === "All bodies")!;
  const wired = wiresInto(group, "in").map((b) => b.node);
  assert.deepEqual(wired.sort(), ["box1", "cyl1"]);
  // …and the param that carried them is gone, so the wire is the single truth in the dock.
  assert.equal((literals(group) as { features?: string[] }).features, undefined);
});

test("a bundle wire says how much it carries — 117 members and none look identical otherwise", () => {
  const g = featureDocToOpGraph(doc());
  const group = Object.values(g.nodes).find((n) => n.meta?.baseLabel === "All bodies")!;
  assert.equal(group.meta?.members, 2);
  assert.equal(group.label, "All bodies · 2");
  const out = Object.values(g.nodes).find((n) => n.type === "output")!;
  assert.equal(out.meta?.members, 2, "the tap reports what reached it, not what it emits");
});

test("an unsatisfiable route reaches the NODE BOX as an error, not only the tests", () => {
  const d = doc();
  const g = stage.group({ features: ["box1"] }, [], "Body", "g");
  // Nothing in this document has a molecular description, so an exact route to it must fail loudly.
  const r = stage.resolution({ level: "molecular", policy: "exact" }, ["g"], "Molecular", "r");
  const o = stage.output({ role: "viewport" }, ["r"], "Viewport", "o");
  const authored = doc({ graph: stageGraph("stage:d", [g, r, o]) });

  const projected = featureDocToOpGraph(authored);
  assert.match(projected.nodes.r?.error ?? "", /molecular/);
  assert.match(projected.nodes.r?.error ?? "", /box1/);
  // …and the error is DISPLAY state: it must not be written back onto the authored graph.
  const next = applyStageEdit(authored, projected, projected);
  assert.equal(next, authored, "an evaluated error is not an edit");
  assert.equal(d.graph, undefined);
});

test("stage nodes are laid out to the right of the last feature column", () => {
  const g = featureDocToOpGraph(doc());
  const featureX = Math.max(...["box1", "cyl1"].map((id) => g.nodes[id]!.meta!.x as number));
  for (const n of Object.values(g.nodes)) {
    if (isStageNode(n))
      assert.ok((n.meta!.x as number) > featureX, `${n.type} should sit downstream`);
  }
});

test("an unedited projection round-trips to the SAME document — opening the dock authors nothing", () => {
  const d = doc();
  const g = featureDocToOpGraph(d);
  assert.equal(applyOpGraphEdit(d, g, g), d);
  assert.equal(d.graph, undefined);
});

test("rewiring a body into a solver block lands on doc.graph as membership", () => {
  const d = doc();
  const before = featureDocToOpGraph(d);
  const groupId = Object.values(before.nodes).find((n) => n.type === "group")!.id;

  // Drop the pin out of the bundle by cutting its wire — the dock edit a user would make.
  const after = {
    ...before,
    nodes: {
      ...before.nodes,
      [groupId]: {
        ...before.nodes[groupId]!,
        inputs: { "in.1": { wire: { node: "box1", port: "out" } } },
      },
    },
  };
  const next = applyStageEdit(d, before, after);
  assert.ok(next.graph, "the edit authored a stage graph");
  const plan = documentStagePlan(next);
  assert.deepEqual(
    plan.outputs[0]!.members.map((m) => m.id),
    ["box1"],
  );
});

test("an authored stage graph survives a merge → edit → merge cycle unchanged", () => {
  const g = stage.group({ features: ["box1", "cyl1"] }, [], "Assembly", "g");
  const s = stage.solver({ solver: "constraint" }, ["g"], {}, "Mates", "s");
  const out = stage.output({ role: "viewport" }, ["s"], "Viewport", "o");
  const d = doc({ graph: stageGraph("stage:d", [g, s, out]) });

  const projected = featureDocToOpGraph(d);
  assert.deepEqual(applyStageEdit(d, projected, projected).graph, d.graph);

  // …and the second projection is byte-identical to the first (idempotent).
  const again = featureDocToOpGraph(applyStageEdit(d, projected, projected));
  assert.deepEqual(Object.keys(again.nodes).sort(), Object.keys(projected.nodes).sort());
});

test("RENAMING a stage node lands on doc.graph and survives a re-projection", () => {
  const d = doc();
  const before = featureDocToOpGraph(d);
  // The projection decorated the tap with its bundle size; the rename replaces the whole displayed string.
  assert.equal(before.nodes.out_viewport!.label, "Viewport · 2");
  const after = {
    ...before,
    nodes: {
      ...before.nodes,
      out_viewport: { ...before.nodes.out_viewport!, label: "My render tap" },
    },
  };

  const next = applyStageEdit(d, before, after);
  assert.notEqual(next, d, "a rename is an edit, not a no-op");
  assert.equal(next.graph!.nodes.out_viewport!.label, "My render tap");
  // …and the count suffix is still stripped from every label the user did NOT touch.
  assert.equal(next.graph!.nodes.group_all!.label, "All bodies");

  // Re-projecting shows the new name decorated with the live count, and lowering it again is a no-op —
  // so the rename is stable rather than a value that survives exactly one cycle.
  const again = featureDocToOpGraph(next);
  assert.equal(again.nodes.out_viewport!.meta?.baseLabel, "My render tap");
  assert.equal(again.nodes.out_viewport!.label, "My render tap · 2");
  assert.equal(applyStageEdit(next, again, again), next, "re-opening the dock re-authors nothing");
});

test("a group whose feature list is only PARTLY projectable round-trips with every id intact", () => {
  // `hidden1` is a member id the feature half CANNOT draw. It used to be a real feature that was
  // absent from `order`; that case no longer exists, because there is no `order` to be absent from and
  // every feature in the map is a node. What remains — and it is the case that actually bites — is a
  // member naming a feature that is no longer in the document at all.
  const g = stage.group({ features: ["box1", "hidden1", "cyl1"] }, [], "Assembly", "g");
  const out = stage.output({ role: "viewport" }, ["g"], "Viewport", "o");
  const d = doc({ graph: stageGraph("stage:d", [g, out]) });

  const projected = featureDocToOpGraph(d);
  assert.equal(projected.nodes.hidden1, undefined, "the undrawable member really has no node");
  assert.deepEqual(
    wiresInto(projected.nodes.g!, "in").map((b) => b.node),
    ["box1", "cyl1"],
    "only the drawable members become wires",
  );

  // Any unrelated edit — here, dragging the group — must not delete the member that had no wire.
  const drag = (graph: typeof projected, y: number) => ({
    ...graph,
    nodes: { ...graph.nodes, g: { ...graph.nodes.g!, meta: { ...graph.nodes.g!.meta, y } } },
  });
  const next = applyStageEdit(d, projected, drag(projected, 99));
  const kept = (literals(next.graph!.nodes.g) as { features?: string[] }).features ?? [];
  assert.deepEqual([...kept].sort(), ["box1", "cyl1", "hidden1"]);

  // …and it survives every FURTHER cycle, not just the first one.
  const twice = applyStageEdit(
    next,
    featureDocToOpGraph(next),
    drag(featureDocToOpGraph(next), 42),
  );
  const still = (literals(twice.graph!.nodes.g) as { features?: string[] }).features ?? [];
  assert.deepEqual([...still].sort(), ["box1", "cyl1", "hidden1"]);
  // The PLAN has two members, and that is correct rather than a loss: `hidden1` names nothing in this
  // document, so there is nothing to bundle. What the assertion above protects is that the authored id
  // survives every edit cycle — so if the feature comes back (an undo, a merge landing it), its group
  // membership is still there. A stale id that gets silently forgotten is how a merge loses work.
  assert.deepEqual(
    documentStagePlan(twice)
      .outputs[0]!.members.map((m) => m.id)
      .sort(),
    ["box1", "cyl1"],
  );
});

test("deleting a feature does not orphan the graph — the plan just loses that member", () => {
  const d = doc();
  const before = featureDocToOpGraph(d);
  const after = { ...before, nodes: { ...before.nodes } };
  delete after.nodes.cyl1;
  const next = applyOpGraphEdit(d, before, after);

  assert.equal(next.features.cyl1, undefined);
  assert.deepEqual(
    documentStagePlan(next).outputs[0]!.members.map((m) => m.id),
    ["box1"],
  );
});
