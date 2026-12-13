import assert from "node:assert/strict";
import test from "node:test";

import { newDocument, addFeature, BASE_PLANE_IDS } from "@commandagi/3d-core/document";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import { rebuild, sketchFrame } from "./rebuild";

/** A solver stub. `fail` throws from the one call the sketch path makes first. */
function gcsThat(fail: boolean) {
  return {
    createGroup: () => {
      if (fail) throw new Error("planegcs went away mid-session");
      return {};
    },
    addPoint2d: () => 1,
    addLine2d: () => 2,
    addCircle2d: () => 3,
    addArc2d: () => 4,
    solve: () => ({ status: "ok", dof: 0, conflicting: [], redundant: [] }),
    freeGroup: () => {},
    destroyGroup: () => {},
    getPoint2d: () => null,
  } as never;
}

function docWithOneSketch() {
  const base = newDocument("solver failure");
  return addFeature(base, {
    id: "feat_sketch",
    name: "Sketch1",
    type: "sketch",
    plane: { type: "datum", plane: BASE_PLANE_IDS.XY },
    sketch: emptySketch(),
  } as never);
}

test("a sketch is present in the rebuild whether or not the solver ran", () => {
  const doc = docWithOneSketch();

  const ok = rebuild(doc, { gcs: gcsThat(false) } as never);
  assert.deepEqual(ok.errors, {}, "control: a working solver reports nothing");
  assert.ok(ok.sketches.get("feat_sketch" as never), "control: the sketch is registered");

  // The claim: absent from `sketches` means "there is no such sketch", which is a different and much
  // worse statement than "this sketch failed to solve" — the viewport reads that map for the plane it
  // projects the cursor onto, so an omitted entry silently disables drawing with nothing on screen.
  const failed = rebuild(doc, { gcs: gcsThat(true) } as never);
  const entry = failed.sketches.get("feat_sketch" as never);
  assert.ok(entry, "a solver throw must not remove the sketch from the rebuild");
  assert.equal(entry!.feature, "feat_sketch");
  assert.deepEqual(
    sketchFrame(entry!).origin,
    [0, 0, 0],
    "the plane is the document's, not the solver's",
  );
  assert.deepEqual(sketchFrame(entry!).n, [0, 0, 1]);

  // …and it is still a FAILURE. Registering the entry must not swallow the error, or a broken solver
  // would look like a healthy document.
  assert.match(
    failed.errors["feat_sketch" as never] ?? "",
    /planegcs went away mid-session/,
    "the solver error is still reported against the feature",
  );
});
