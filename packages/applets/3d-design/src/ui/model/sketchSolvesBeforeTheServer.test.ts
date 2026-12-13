// On a document with solids, a sketch commit used to show its solved result only after the server's
// `/observe` round trip (~0.3 s warm, ~70 s cold). `solveSketchesLocally` is what the store publishes
// BEFORE that call. These pin its one rule: a sketch is published early only if it evaluated cleanly —
// otherwise the previous entry must survive, not be replaced by an answer computed without the model.
//
// Run: cd packages/applets/3d-design && node --import tsx --test src/ui/model/sketchSolvesBeforeTheServer.test.ts
import assert from "node:assert/strict";
import test from "node:test";

import { newDocument, addFeature, BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { solveSketchesLocally } from "./rebuild-thin";

/** A solver stub that records whether it was asked to solve. */
function gcs(fail = false) {
  const calls = { solve: 0 };
  const api = {
    createGroup: () => {
      if (fail) throw new Error("planegcs went away mid-session");
      return {};
    },
    addPoint2d: () => 1,
    addLine2d: () => 2,
    addCircle2d: () => 3,
    addArc2d: () => 4,
    solve: () => {
      calls.solve++;
      return { status: "ok", dof: 0, conflicting: [], redundant: [] };
    },
    freeGroup: () => {},
    destroyGroup: () => {},
    getPoint2d: () => null,
  } as never;
  return { api, calls };
}

function docWithDatumSketch() {
  return addFeature(newDocument("sketch before server"), {
    id: "feat_sketch",
    name: "Sketch1",
    type: "sketch",
    plane: { type: "datum", plane: BASE_PLANE_IDS.XY },
    sketch: emptySketch(),
  } as never);
}

test("a datum-plane sketch is solved and published with no server at all", () => {
  const out = solveSketchesLocally(docWithDatumSketch(), gcs().api);
  const entry = out.get("feat_sketch" as never);
  assert.ok(entry, "the sketch must be available before the round trip");
  assert.equal(entry!.feature, "feat_sketch");
});

test("a sketch that did NOT evaluate cleanly is withheld, so the caller keeps its previous entry", () => {
  // rebuild() registers a failed sketch anyway (so the viewport keeps its plane) — which is right for a
  // full rebuild and wrong here: publishing it early would REPLACE a good previous answer with one the
  // solver never produced.
  const out = solveSketchesLocally(docWithDatumSketch(), gcs(true).api);
  assert.equal(out.has("feat_sketch" as never), false);
});

test("a sketch whose plane is a solid's face is withheld — its frame needs the model", () => {
  const doc = addFeature(newDocument("face sketch"), {
    id: "feat_face_sketch",
    name: "Sketch on face",
    type: "sketch",
    plane: { type: "face", face: { feature: "feat_missing", index: 0 } },
    sketch: emptySketch(),
  } as never);
  const out = solveSketchesLocally(doc, gcs().api);
  assert.equal(out.has("feat_face_sketch" as never), false);
});
