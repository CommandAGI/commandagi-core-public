// The rollback marker: the part built up to a feature, the features after it left out of the build but not changed in
// the file, the marker saved in the file, and a feature added there going in after it. Run: node --import tsx --test src/ui/model/rollback.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { featureList, newDocument } from "@commandagi/3d-core/document";
import type { Feature } from "@commandagi/3d-core/types";
import { createDocumentStore } from "../store/document";
import { rollbackOf, rolledBackDocument } from "./rollback";
import { entities } from "./code-source";

const box = (id: string): Feature => ({ id, name: id, type: "box", size: [10, 10, 10], operation: "new" }) as unknown as Feature;

test("rolling back builds up to the marker, keeps the file, and inserts after the marker", () => {
  const store = createDocumentStore();
  store.getState().commitDoc(newDocument("Roll"));
  for (const id of ["a", "b", "c"]) store.getState().addAndRebuild(box(id));
  store.getState().toggleSuppress("c");
  const doc = store.getState().doc;

  store.getState().rollTo("a");
  assert.equal(rollbackOf(store.getState().doc), "a");
  const built = rolledBackDocument(doc, "a");
  assert.deepEqual(featureList(built).map((f) => [f.id, !!f.suppressed]), [["a", false], ["b", true], ["c", true]]);
  assert.equal(store.getState().doc.features, doc.features, "the features are not changed by the marker");
  assert.equal(entities(store.getState().doc).get("root")?.attrs.rollback, "a", "the marker is written as the root's rollback");

  store.getState().addAndRebuild(box("d"));
  assert.deepEqual(featureList(store.getState().doc).map((f) => f.id), ["a", "d", "b", "c"], "a feature added at the marker goes after it");
  assert.equal(rollbackOf(store.getState().doc), "d", "the marker moves to the feature added");

  store.getState().rollTo("c");
  assert.equal(rollbackOf(store.getState().doc), null, "the marker at the last feature is the end");
  assert.equal(store.getState().doc.presentation?.rollback, undefined, "and the file holds none");
  assert.equal(store.getState().doc.features.c?.suppressed, true, "the person's own suppression stays");
});
