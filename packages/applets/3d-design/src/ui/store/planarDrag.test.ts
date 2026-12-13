/**
 * THE STORE'S DRAG DOORS — the CALLERS that make W7/W8 clauses 3 and 5 real, tested as callers.
 *
 * The model half (`model/planar-mate.ts`) was mutation-tested from the first commit. The doors in
 * this store were not tested at all: `grep -rn "store/document" --include=*.test.ts src` returned
 * nothing, and MEASURED — mutating `if (planarMateOf(get().doc, bodyId))` and
 * `if (planarMateOf(doc, featureId))` to `if (false)`, i.e. DELETING both drag doors, left the full
 * 1060-test package suite green, twice. The must-fail control the brief names is about a DRAG, and a
 * green tick that means "not examined" was standing in for it.
 *
 * So these tests drive the real zustand store — `useStore.getState().setBodyTransform(...)`,
 * `.movePartLive(...)`, `.dragComponentInPlane(...)` — and assert on the document it commits. There
 * is no kernel here (`scheduleRebuild` returns early without one), which is exactly the point: the
 * pose is derived by the model, so the door's correctness does not depend on OCCT being loaded.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { useStore } from "./document";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { addPlanarMate, planarMateOf, unheldComponents } from "@commandagi/3d-core/planar-mate";
import { documentPads, padId } from "@commandagi/3d-core/terminals";
import type { DatumPlane, ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";

const R1_PAD1 = padId("r1", "F.Cu", "1");

const F_CU_PLANE: DatumPlane = {
  id: "plane_fcu",
  name: "F.Cu",
  origin: [0, 0, 1.6],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

/** One 0805 held at (10, 0) on the F.Cu plane, pads at ∓1 mm in the part frame. */
function heldBoard(): ThreeDDocument {
  let doc = newDocument("store-drag");
  doc = { ...doc, planes: { ...doc.planes, plane_fcu: F_CU_PLANE } };
  const r1: ExternalPartRef = {
    id: "r1",
    name: "R1",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      layers: [{ name: "F.Cu", plane: "plane_fcu" }],
      pads: [
        { terminal: "1", layer: "F.Cu", at: [-1, 0] },
        { terminal: "2", layer: "F.Cu", at: [1, 0] },
      ],
    },
    operation: "new",
  };
  doc = addFeature(doc, r1);
  return addPlanarMate(doc, { id: "pm_r1", component: "r1", plane: "plane_fcu", u: 10, v: 0 });
}

function install(doc: ThreeDDocument): void {
  useStore.setState({ doc, past: [], future: [], lastTag: null });
}

function padAt(doc: ThreeDDocument, id: string): [number, number] {
  const pad = documentPads(doc).find((p) => p.id === id);
  if (!pad) throw new Error(`no pad ${id}`);
  return pad.at;
}

function placementOf(doc: ThreeDDocument, id: string): ExternalPartRef["placement"] {
  const f = doc.features[id];
  if (!f || f.type !== "externalPart") throw new Error(`no component ${id}`);
  return f.placement;
}

test("the store's GIZMO door routes a held component through its mate, and never writes bodyMeta", () => {
  install(heldBoard());
  // What `flushGizmo` hands `setBodyTransform`: the proxy is anchored AT the pivot, so dragging R1
  // 4 mm in +u leaves position = pivot + [4, 0, 0]. Deleting this door writes `bodyMeta.r1.transform`
  // instead — the body moves 4 mm and the pads do not, and it does not snap back.
  useStore.getState().setBodyTransform("r1", {
    position: [14, 0, 1.6],
    quaternion: [0, 0, 0, 1],
    scale: 1,
    pivot: [10, 0, 1.6],
  });

  const doc = useStore.getState().doc;
  assert.equal(planarMateOf(doc, "r1")!.u, 14, "the MATE parameter moved");
  assert.deepEqual(placementOf(doc, "r1").position, [14, 0, 1.6]);
  assert.equal(doc.bodyMeta?.r1?.transform, undefined, "no second pose was written");
  assert.deepEqual(padAt(doc, R1_PAD1), [13, 0], "the pads followed");
  assert.deepEqual(unheldComponents(doc), []);
});

test("the store's gizmo door leaves a FREE component's body transform exactly where it was", () => {
  // The door is for HELD components only; deleting the planar branch would be invisible if the free
  // path had also changed, so this is the control that keeps the mutation above meaningful.
  const doc = heldBoard();
  install({ ...doc, assembly: { ...(doc.assembly ?? { mates: [] }), planar: [] } });
  useStore.getState().setBodyTransform("r1", {
    position: [14, 0, 1.6],
    quaternion: [0, 0, 0, 1],
    scale: 1,
    pivot: [10, 0, 1.6],
  });
  const after = useStore.getState().doc;
  assert.deepEqual(after.bodyMeta?.r1?.transform?.position, [14, 0, 1.6]);
  assert.deepEqual(placementOf(after, "r1").position, [10, 0, 1.6], "and the placement is untouched");
});

test("the store's LIVE ASSEMBLY DRAG writes the mate, not the placement, and the pads follow", () => {
  install(heldBoard());
  // `movePartLive` is the live drag path and wrote `feature.placement` directly. For a held part that
  // write is discarded on the next `applyPlanarMates` — the drag appears to work and then undoes
  // itself — so the door projects it onto the plane and writes the mate instead. The 40 mm of Z asked
  // for here is the out-of-plane component the constraint discards.
  useStore.getState().movePartLive("r1", {
    position: [24, 7, 40],
    quaternion: [0, 0, 0, 1],
    scale: 1,
  });

  const doc = useStore.getState().doc;
  const mate = planarMateOf(doc, "r1")!;
  assert.equal(mate.u, 24);
  assert.equal(mate.v, 7);
  assert.deepEqual(placementOf(doc, "r1").position, [24, 7, 1.6], "held to the plane, not to z = 40");
  assert.deepEqual(padAt(doc, R1_PAD1), [23, 7]);
  assert.deepEqual(unheldComponents(doc), [], "nothing was written behind the mate's back");
});

test("the store's live drag still moves a FREE component by its placement, off the plane and all", () => {
  const doc = heldBoard();
  install({ ...doc, assembly: { ...(doc.assembly ?? { mates: [] }), planar: [] } });
  useStore.getState().movePartLive("r1", {
    position: [24, 7, 40],
    quaternion: [0, 0, 0, 1],
    scale: 1,
  });
  assert.deepEqual(placementOf(useStore.getState().doc, "r1").position, [24, 7, 40]);
});

test("the store's PARAMETER doors write (u, v, θ) and refuse a component nothing holds", () => {
  install(heldBoard());
  useStore.getState().dragComponentInPlane("r1", { u: 3, v: -2, rotationDeg: 90 });
  let doc = useStore.getState().doc;
  assert.deepEqual(placementOf(doc, "r1").position, [3, -2, 1.6]);
  // W3b's independently measured figure: an 0805 rotated 90° has its pads at ±1 mm in V, not in U.
  assert.deepEqual(padAt(doc, R1_PAD1), [3, -3]);

  useStore.getState().dragComponentInPlaneBy("r1", { translation: [1, 1, 0] });
  doc = useStore.getState().doc;
  assert.deepEqual(placementOf(doc, "r1").position, [4, -1, 1.6]);

  // A component no planar mate holds has no plane to drag in: the doors return without writing
  // anything rather than inventing one.
  const free = { ...doc, assembly: { ...(doc.assembly ?? { mates: [] }), planar: [] } };
  install(free);
  useStore.getState().dragComponentInPlane("r1", { u: 99, v: 99 });
  useStore.getState().dragComponentInPlaneBy("r1", { translation: [99, 99, 0] });
  assert.equal(useStore.getState().doc, free, "the document is returned untouched, by reference");
});

test("a drag is ONE undo step, and undo restores the pose the mate held before it", () => {
  const start = heldBoard();
  install(start);
  const store = useStore.getState();
  // A gesture is many ticks with one tag; `commitDoc` coalesces them so undo jumps the whole drag.
  store.dragComponentInPlane("r1", { u: 11, v: 0 });
  store.dragComponentInPlane("r1", { u: 12, v: 0 });
  store.dragComponentInPlane("r1", { u: 13, v: 0 });
  assert.equal(planarMateOf(useStore.getState().doc, "r1")!.u, 13);
  assert.equal(useStore.getState().past.length, 1, "three ticks, one undo entry");
  useStore.getState().undo();
  assert.equal(planarMateOf(useStore.getState().doc, "r1")!.u, 10);
});

test("the store can HOLD a free component on a plane, and holding it moves nothing", () => {
  // The gesture that ESTABLISHES the plane of reference. Until it existed nothing in this editor
  // could create a mate, so every door above was unreachable from a surface: `planarMateOf` was null
  // on every document the product could produce and both branches were dead code.
  let doc = newDocument("store-hold");
  doc = { ...doc, planes: { ...doc.planes, plane_fcu: F_CU_PLANE } };
  const r1: ExternalPartRef = {
    id: "r1",
    name: "R1",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    // 7 mm along u, 3 mm along v, and 5 mm ABOVE the plane — the out-of-plane part the constraint
    // discards when it takes hold.
    placement: { position: [7, 3, 6.6], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      layers: [{ name: "F.Cu", plane: "plane_fcu" }],
      pads: [
        { terminal: "1", layer: "F.Cu", at: [-1, 0] },
        { terminal: "2", layer: "F.Cu", at: [1, 0] },
      ],
    },
    operation: "new",
  };
  install(addFeature(doc, r1));

  useStore.getState().holdComponentOnPlane("r1", "plane_fcu");
  const held = useStore.getState().doc;
  const mate = planarMateOf(held, "r1");
  assert.ok(mate, "a mate exists");
  assert.equal(mate!.plane, "plane_fcu");
  assert.equal(mate!.u, 7, "the parameters are READ OFF the pose, not zeroed");
  assert.equal(mate!.v, 3);
  assert.deepEqual(placementOf(held, "r1").position, [7, 3, 1.6], "snapped ONTO the plane");
  assert.deepEqual(unheldComponents(held), []);

  // …and the gizmo door, unreachable a moment ago, now routes through the mate it just created.
  useStore.getState().setBodyTransform("r1", {
    position: [9, 3, 1.6],
    quaternion: [0, 0, 0, 1],
    scale: 1,
    pivot: [7, 3, 1.6],
  });
  assert.equal(planarMateOf(useStore.getState().doc, "r1")!.u, 9);

  useStore.getState().releaseComponent("r1");
  const free = useStore.getState().doc;
  assert.equal(planarMateOf(free, "r1"), null, "released");
  assert.deepEqual(
    placementOf(free, "r1").position,
    [9, 3, 1.6],
    "and it stayed where the mate last put it — a release is not a move",
  );
});

test("holding on a plane the document does not carry writes nothing", () => {
  install(heldBoard());
  const before = useStore.getState().doc;
  useStore.getState().holdComponentOnPlane("mount1", "plane_that_is_not_there");
  assert.equal(useStore.getState().doc, before, "returned untouched, by reference");
});

test("the hold door resolves a datum-plane FEATURE that has never been through a rebuild", () => {
  // The seam `model/datum-planes.ts` exists to close, asked from the store: `doc.planes` is a
  // MATERIALISATION of the plane features, and only a kernel rebuild ever filled it. A board whose
  // layer planes have been generated but not rebuilt must still be holdable.
  let doc = newDocument("store-hold-feature");
  doc = addFeature(doc, {
    id: "fcu",
    name: "F.Cu",
    type: "datumPlane",
    base: "plane_xy",
    offset: 1.6,
  });
  const r1: ExternalPartRef = {
    id: "r1",
    name: "R1",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [2, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    operation: "new",
  };
  install(addFeature(doc, r1));
  assert.equal(useStore.getState().doc.planes?.fcu, undefined, "not materialised");

  useStore.getState().holdComponentOnPlane("r1", "fcu");
  const held = useStore.getState().doc;
  assert.equal(planarMateOf(held, "r1")!.plane, "fcu");
  assert.deepEqual(placementOf(held, "r1").position, [2, 0, 1.6], "the FEATURE's own elevation");
});

test("EVERY commit re-derives a held pose — a placement written behind the mate's back snaps back", () => {
  // THE MUST-FAIL CONTROL, at the door every write in this editor passes through. Before this, the
  // snap-back was a property of `applyPlanarMates` and nothing in the editor called it: a placement
  // written by an agent patch, an import, or an undo to a state authored before the mate existed
  // persisted indefinitely — the body sat where it was written and the pads followed the mate.
  install(heldBoard());
  const stray = useStore.getState().doc;
  const r1 = stray.features.r1;
  assert.ok(r1 && r1.type === "externalPart");

  // `setDoc` is the generic write — the same one `updateFeature` and the agent's patch reach.
  useStore.getState().setDoc((doc) => ({
    ...doc,
    features: {
      ...doc.features,
      r1: { ...r1, placement: { ...r1.placement, position: [25, 7, 9] } },
    },
  }));

  const after = useStore.getState().doc;
  assert.deepEqual(
    placementOf(after, "r1").position,
    [10, 0, 1.6],
    "the pose the mate holds, not the one that was written",
  );
  assert.deepEqual(padAt(after, R1_PAD1), [9, 0], "and the pads never left");
  assert.deepEqual(unheldComponents(after), []);
});

test("a commit that DANGLES a mate is taken as written, and the guard names it rather than the commit throwing", () => {
  // Deleting the plane a mate names is a real gesture. `applyPlanarMates` refuses that document by
  // name — correctly, there is no pose to derive — but refusing the COMMIT would make the delete
  // unperformable. So the document is committed as written and `unheldComponents` reports it.
  install(heldBoard());
  useStore.getState().setDoc((doc) => ({ ...doc, planes: {} }));
  const after = useStore.getState().doc;
  assert.equal(planarMateOf(after, "r1")!.plane, "plane_fcu", "the mate is still there");
  const unheld = unheldComponents(after);
  assert.equal(unheld.length, 1);
  assert.equal(unheld[0]!.kind, "dangling");
});
