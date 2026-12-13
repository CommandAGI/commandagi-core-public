import assert from "node:assert/strict";
import test from "node:test";

import { newDocument } from "@commandagi/3d-core/document";
import { NEUTRAL_MACRO_PARAMETERS } from "@commandagi/3d-core/makehuman/macro";
import {
  applyOpGraphEdit,
  create3DFeatureRegistry,
  featureDocToOpGraph,
} from "./opgraph-projection";

import { literals } from "@commandagi/document/graph";
import { wiresInto } from "@commandagi/document/graph";
test("makeHuman is a parameter-only mesh node that round-trips into the feature document", () => {
  const registry = create3DFeatureRegistry();
  const definition = registry.get("makeHuman");
  assert.ok(definition);
  assert.equal(definition.category, "mesh");
  // No inputs at all: a body needs no profile, no seed and no picked face, which is exactly what makes
  // it one of the types the node dock may `addNode` from params alone.
  assert.deepEqual(definition.inputs, []);
  assert.equal(definition.outputs[0]?.type, "mesh");

  // MakeHuman's own neutral, and no preset key. The proxy this replaced defaulted to a NAMED preset
  // (`adult-neutral`) with ratio params behind it; the macro system has no presets, and a `preset`
  // field appearing here again would be the second spelling of a point in the space coming back.
  const params = definition.defaultInputs?.();
  assert.deepEqual(params, { ...NEUTRAL_MACRO_PARAMETERS });
  assert.equal(Object.keys(params ?? {}).includes("preset"), false);

  const document = newDocument("Human form");
  const before = featureDocToOpGraph(document);
  const after = {
    ...before,
    nodes: {
      ...before.nodes,
      human_1: {
        id: "human_1",
        type: "makeHuman",
        label: "Reference body",
        inputs: { ...params, gender: 1, age: 0.75 },
        meta: { x: 0, y: 0 },
      },
    },
    outputs: ["human_1"],
  };
  const next = applyOpGraphEdit(document, before, after);
  const feature = next.features.human_1;
  assert.equal(feature?.type, "makeHuman");
  if (feature?.type !== "makeHuman") return;
  assert.equal(feature.name, "Reference body");
  assert.equal(feature.gender, 1);
  assert.equal(feature.age, 0.75);
  assert.equal(feature.caucasian, NEUTRAL_MACRO_PARAMETERS.caucasian);

  const projected = featureDocToOpGraph(next);
  assert.equal(projected.nodes.human_1?.type, "makeHuman");
  assert.equal(literals(projected.nodes.human_1).gender, 1);
  // The graph's terminal is the OUTPUT TAP, not "the last feature nothing referenced" — the body flows
  // through the stage graph to get there (see ../../model/stage-graph).
  assert.deepEqual(projected.outputs, ["out_viewport"]);
  const group = Object.values(projected.nodes).find((n) => n.type === "group");
  assert.ok(
    wiresInto(group!, "in").some((b) => b.node === "human_1"),
    "the body should be wired into the bundle",
  );
});

test("an out-of-range slider clamps on the way into the document rather than reaching the solver", () => {
  const registry = create3DFeatureRegistry();
  const document = newDocument("Human form");
  const before = featureDocToOpGraph(document);
  void registry;
  const next = applyOpGraphEdit(document, before, {
    ...before,
    nodes: {
      ...before.nodes,
      human_1: {
        id: "human_1",
        type: "makeHuman",
        label: "Body",
        inputs: { ...NEUTRAL_MACRO_PARAMETERS, muscle: 4, weight: -2 },
        meta: { x: 0, y: 0 },
      },
    },
    outputs: ["human_1"],
  });
  const feature = next.features.human_1;
  assert.equal(feature?.type, "makeHuman");
  if (feature?.type !== "makeHuman") return;
  assert.equal(feature.muscle, 1);
  assert.equal(feature.weight, 0);
});
