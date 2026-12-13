import assert from "node:assert/strict";
import test from "node:test";
import { selectSceneRebuildErrors } from "./sceneSelectors";

test("embedded-scene empty rebuild snapshot is referentially stable", () => {
  const state = { rebuildResult: null };
  assert.equal(selectSceneRebuildErrors(state), selectSceneRebuildErrors(state));
});
