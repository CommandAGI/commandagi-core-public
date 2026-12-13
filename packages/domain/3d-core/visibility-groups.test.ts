import assert from "node:assert/strict";
import test from "node:test";

import { newDocument } from "./document";
import { deserializeDocument, serializeDocument } from "./io";
import type { TopoRef } from "./types";
import {
  addSemanticGroup,
  applySemanticVisibilityToBodyMeta,
  assignBodyToGroup,
  assignFeatureToGroup,
  assignSemanticTarget,
  descendantGroupIds,
  documentWithVisibilityQuery,
  emptySemanticVisibility,
  filterMeshTriangles,
  removeSemanticGroup,
  resolveHiddenSemanticSelection,
  resolveSemanticVisibilityQuery,
  semanticGroupIdsFromExtras,
  semanticTargetVisible,
  targetAssignedToGroup,
  unassignFeatureFromGroup,
  updateSemanticGroup,
} from "./visibility-groups";

function grouped() {
  let state = emptySemanticVisibility();
  state = addSemanticGroup(state, {
    id: "surface",
    name: "Surface",
    category: "System",
  });
  state = addSemanticGroup(state, {
    id: "hand",
    name: "Hand",
    category: "Region",
  });
  state = addSemanticGroup(state, {
    id: "thumb",
    name: "Right thumb",
    parentId: "hand",
    category: "Region",
  });
  return state;
}

test("groups support stable ids, hierarchy, overlap, updates, and safe removal", () => {
  let state = grouped();
  assert.deepEqual(descendantGroupIds(state, "hand"), ["hand", "thumb"]);
  state = assignFeatureToGroup(state, "surface", "human");
  state = assignFeatureToGroup(state, "hand", "human");
  assert.equal(
    targetAssignedToGroup(state, "surface", { kind: "feature", featureId: "human" }),
    true,
  );
  assert.equal(targetAssignedToGroup(state, "hand", { kind: "feature", featureId: "human" }), true);
  state = unassignFeatureFromGroup(state, "hand", "human");
  assert.equal(
    targetAssignedToGroup(state, "surface", { kind: "feature", featureId: "human" }),
    true,
  );

  state = updateSemanticGroup(state, "hand", {
    name: "Upper limb",
    color: "#ff0000",
  });
  assert.equal(state.groups.hand?.name, "Upper limb");
  // A parent cycle is rejected.
  state = updateSemanticGroup(state, "hand", { parentId: "thumb" });
  assert.equal(state.groups.hand?.parentId, undefined);

  state = removeSemanticGroup(state, "hand");
  assert.equal(state.groups.hand, undefined);
  assert.equal(state.groups.thumb?.parentId, undefined);
  assert.ok(state.groups.surface);
});

test("AND query intersects a whole feature with a real triangle selection", () => {
  let state = grouped();
  state = assignFeatureToGroup(state, "surface", "human");
  state = assignSemanticTarget(state, "thumb", {
    kind: "meshTriangles",
    featureId: "human",
    triangles: [9, 3, 3, -1],
  });
  const result = resolveSemanticVisibilityQuery(state, {
    groupIds: ["surface", "thumb"],
    operator: "and",
  });
  assert.deepEqual(result, {
    featureIds: [],
    bodyIds: [],
    meshTriangles: { human: [3, 9] },
    topology: {},
  });
  assert.equal(
    semanticTargetVisible(state, { bodyId: "mesh_human", featureIds: ["human"] }, true, {
      groupIds: ["surface", "thumb"],
      operator: "and",
    }),
    true,
  );
});

test("OR queries union whole bodies, features, triangle sets, and topology sets", () => {
  const face: TopoRef = {
    feature: "plate",
    kind: "face",
    signature: { point: [0, 0, 0], normal: [0, 0, 1], area: 10 },
  };
  let state = grouped();
  state = assignBodyToGroup(state, "surface", "external-part");
  state = assignSemanticTarget(state, "hand", {
    kind: "meshTriangles",
    featureId: "human",
    triangles: [1, 2],
  });
  state = assignSemanticTarget(state, "thumb", {
    kind: "topology",
    featureId: "plate",
    refs: [face],
  });
  const result = resolveSemanticVisibilityQuery(state, {
    groupIds: ["surface", "hand"],
    operator: "or",
  });
  assert.deepEqual(result.bodyIds, ["external-part"]);
  assert.deepEqual(result.meshTriangles, { human: [1, 2] });
  assert.deepEqual(result.topology, { plate: [face] });
});

test("hidden parent toggles descendants and derived body metadata remains non-destructive", () => {
  let state = grouped();
  state = assignFeatureToGroup(state, "thumb", "human");
  state = updateSemanticGroup(state, "hand", { visible: false });
  assert.equal(
    semanticTargetVisible(state, { bodyId: "mesh_human", featureIds: ["human"] }),
    false,
  );
  const authored = {
    mesh_human: { name: "Subject" },
    hidden: { name: "Already hidden", visible: false },
  };
  const derived = applySemanticVisibilityToBodyMeta(authored, state, [
    { bodyId: "mesh_human", featureIds: ["human"] },
    { bodyId: "hidden", featureIds: ["other"] },
  ]);
  assert.notEqual(derived, authored);
  assert.equal("visible" in authored.mesh_human, false);
  assert.equal(derived.mesh_human?.visible, false);
  assert.equal(derived.hidden?.visible, false);
});

test("semantic visibility round-trips through JSON and the graph", () => {
  const source = newDocument("Semantic");
  let state = grouped();
  state = assignFeatureToGroup(state, "surface", "feature-a");
  state = assignSemanticTarget(state, "thumb", {
    kind: "meshTriangles",
    featureId: "feature-a",
    triangles: [4, 5],
  });
  state = {
    ...state,
    query: { groupIds: ["surface", "thumb"], operator: "and" },
  };
  const doc = { ...source, semanticVisibility: state };
  assert.deepEqual(deserializeDocument(serializeDocument(doc)).semanticVisibility, state);
  assert.deepEqual(deserializeDocument(serializeDocument(doc)).semanticVisibility, state);

  const queried = documentWithVisibilityQuery(doc, {
    groupIds: ["thumb"],
    operator: "or",
  });
  assert.notEqual(queried, doc);
  assert.deepEqual(doc.semanticVisibility?.query?.groupIds, ["surface", "thumb"]);
  assert.deepEqual(queried.semanticVisibility?.query?.groupIds, ["thumb"]);
});

test("glTF node extras accept Blender JSON-string and native array encodings", () => {
  assert.deepEqual(
    semanticGroupIdsFromExtras({
      cagi_semantic_groups: '["anatomy.external","region.hand","region.hand"]',
    }),
    ["anatomy.external", "region.hand"],
  );
  assert.deepEqual(
    semanticGroupIdsFromExtras({ cagi_semantic_groups: ["pcb.top", 12, "pcb.top"] }),
    ["pcb.top"],
  );
  assert.deepEqual(semanticGroupIdsFromExtras({ cagi_semantic_groups: "bad json" }), []);
});

test("mesh triangle filtering isolates real surfaces and preserves imported material ranges", () => {
  const source = new Uint32Array([0, 1, 2, 2, 3, 0, 4, 5, 6, 6, 7, 4]);
  const filtered = filterMeshTriangles(
    source,
    [3, 1, 1, -1, 99],
    [
      { start: 0, count: 6, materialIndex: 2 },
      { start: 6, count: 6, materialIndex: 5 },
    ],
  );
  assert.deepEqual([...filtered.indices], [2, 3, 0, 6, 7, 4]);
  assert.deepEqual(filtered.materialGroups, [
    { start: 0, count: 3, materialIndex: 2 },
    { start: 3, count: 3, materialIndex: 5 },
  ]);
  assert.deepEqual(filterMeshTriangles(source, []).indices, new Uint32Array());
  assert.deepEqual([...filterMeshTriangles(source, null, [], [1, 3]).indices], [0, 1, 2, 4, 5, 6]);
});

test("hidden groups project partial surface exclusions through hidden ancestors", () => {
  let state = grouped();
  state = assignSemanticTarget(state, "thumb", {
    kind: "meshTriangles",
    featureId: "human",
    triangles: [4, 7],
  });
  state = updateSemanticGroup(state, "hand", { visible: false });
  assert.deepEqual(resolveHiddenSemanticSelection(state), {
    featureIds: [],
    bodyIds: [],
    meshTriangles: { human: [4, 7] },
    topology: {},
  });
});
