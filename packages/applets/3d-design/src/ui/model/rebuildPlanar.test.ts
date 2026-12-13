/**
 * THE REBUILD IS "THE NEXT REBUILD" — the acceptance bar's must-fail control, asserted against the
 * function the clause actually names.
 *
 * `applyPlanarMates` used to have NO caller outside `model/planar-mate.ts` itself: `rebuild()` never
 * touched it, and neither did any load, commit, undo or codec path. So "the component snaps back on
 * the next rebuild" was true of a function the tests called by hand and false of the product. This
 * file drives `rebuild(doc, null)` — kernel-free, which is the point: the pose is derived by the
 * model, so nothing here needs OCCT to be loaded.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { addPlanarMate, unheldComponents } from "@commandagi/3d-core/planar-mate";
import { documentPads, padId } from "@commandagi/3d-core/terminals";
import type { DatumPlane, ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import { rebuild } from "./rebuild";

const F_CU: DatumPlane = {
  id: "plane_fcu",
  name: "F.Cu",
  origin: [0, 0, 1.6],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

function heldBoard(): ThreeDDocument {
  let doc = newDocument("rebuild-planar");
  doc = { ...doc, planes: { ...doc.planes, plane_fcu: F_CU } };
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
  return addPlanarMate(addFeature(doc, r1), {
    id: "pm_r1",
    component: "r1",
    plane: "plane_fcu",
    u: 10,
    v: 0,
  });
}

test("the REBUILD re-derives a placement written behind the mate's back", () => {
  const held = heldBoard();
  const r1 = held.features.r1;
  assert.ok(r1 && r1.type === "externalPart");
  // Exactly what an agent tool merging a `placement` patch, an import, or an undo to a pre-mate
  // state produces. Before the rebuild called the constraint this persisted forever.
  const stray: ThreeDDocument = {
    ...held,
    features: { ...held.features, r1: { ...r1, placement: { ...r1.placement, position: [25, 7, 9] } } },
  };
  assert.equal(unheldComponents(stray)[0]?.kind, "placement-disagrees", "the document IS wrong");

  const result = rebuild(stray, null);
  const built = result.doc.features.r1;
  assert.ok(built && built.type === "externalPart");
  assert.deepEqual(built.placement.position, [10, 0, 1.6], "the pose the mate holds");
  assert.deepEqual(
    documentPads(result.doc).find((p) => p.id === padId("r1", "F.Cu", "1"))?.at,
    [9, 0],
    "and the pads the same rebuild answers with agree with the body it built",
  );
  assert.deepEqual(unheldComponents(result.doc), []);
});

test("the REBUILD clears a stale gizmo BODY transform on a held component", () => {
  // The failure that does NOT snap back: `rebuild` applies `bodyMeta[id].transform` to the body as a
  // final step and `componentPads` cannot see it, so the part moves and its pads stay behind. Closing
  // the write door does not undo a write that already landed.
  const held = heldBoard();
  const stale: ThreeDDocument = {
    ...held,
    bodyMeta: {
      ...(held.bodyMeta ?? {}),
      r1: { transform: { position: [40, 0, 1.6], quaternion: [0, 0, 0, 1], scale: 1, pivot: [10, 0, 1.6] } },
    },
  };
  assert.equal(unheldComponents(stale)[0]?.kind, "body-transform");

  const result = rebuild(stale, null);
  assert.equal(result.doc.bodyMeta?.r1?.transform, undefined, "the second pose is gone");
  assert.deepEqual(unheldComponents(result.doc), []);
});

test("a DANGLING mate is reported per component, and its refusal wins over the symptom", () => {
  // `applyPlanarMates` refuses the whole document by name; a refusal that stopped the rebuild would
  // take the other forty features down with it. So the guard is asked first and each answer is
  // recorded against its own component in `errors` — the channel this rebuild already uses.
  const dangling: ThreeDDocument = { ...heldBoard(), planes: {} };
  const result = rebuild(dangling, null);
  assert.match(result.errors.r1 ?? "", /planar mate "pm_r1" cannot hold anything/);
  assert.match(result.errors.r1 ?? "", /datum plane "plane_fcu" is not in this document/);
  // …rather than "linked part geometry not loaded yet", which is what the ordinary evaluation says
  // about the same component and is the SYMPTOM.
  assert.doesNotMatch(result.errors.r1 ?? "", /geometry not loaded/);
});

test("a document with NO planar mate is handed to the feature loop untouched, by reference", () => {
  // The control that keeps the three tests above meaningful: the constraint pass must be a no-op
  // where there is no constraint, or "it re-derived" and "it rewrote every document" are the same
  // observation.
  const plain = newDocument("no-mates");
  assert.equal(rebuild(plain, null).doc, plain);
});

test("ONE dangling mate does not disable the snap-back for every OTHER held component", () => {
  // MEASURED defect: this pass read `if (danglingPlanar.length === 0) heldDoc = applyPlanarMates(doc0)`,
  // so a single mate whose plane had been deleted — the state deleting a datum plane leaves — turned
  // the acceptance bar's must-fail control OFF for the whole document. A placement written behind any
  // other mate's back then persisted indefinitely, and only the dangling component appeared in
  // `errors`, while the comment above the line claimed each answer was recorded per component.
  let doc = heldBoard();
  const r2: ExternalPartRef = {
    id: "r2",
    name: "R2",
    type: "externalPart",
    fileName: "R_0805.3d.tsx",
    placement: { position: [30, 0, 1.6], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      layers: [{ name: "F.Cu", plane: "plane_fcu" }],
      pads: [{ terminal: "1", layer: "F.Cu", at: [-1, 0] }],
    },
    operation: "new",
  };
  doc = addPlanarMate(addFeature(doc, r2), {
    id: "pm_r2",
    component: "r2",
    plane: "plane_fcu",
    u: 30,
    v: 0,
  });
  // R2's mate now names a plane that is gone. R1's placement is written behind ITS mate's back.
  const broken: ThreeDDocument = {
    ...doc,
    assembly: {
      ...doc.assembly!,
      planar: doc.assembly!.planar!.map((m) =>
        m.id === "pm_r2" ? { ...m, plane: "plane_deleted" } : m,
      ),
    },
    features: {
      ...doc.features,
      r1: {
        ...(doc.features.r1 as ExternalPartRef),
        placement: { position: [99, 0, 1.6], quaternion: [0, 0, 0, 1], scale: 1 },
      },
    },
  };
  const result = rebuild(broken, null);
  // R1 SNAPS BACK to the pose its mate holds (u = 10 on a plane at z = 1.6) …
  const r1 = result.doc.features.r1 as ExternalPartRef;
  assert.deepEqual(r1.placement.position, [10, 0, 1.6]);
  assert.deepEqual(documentPads(result.doc).find((p) => p.id === padId("r1", "F.Cu", "1"))?.at, [9, 0]);
  // … and R2 is reported by name rather than silently taking R1's correction with it.
  assert.match(result.errors.r2 ?? "", /plane_deleted/);
  // R1's only error is the ordinary kernel-free symptom, never the constraint refusal — the refusal
  // belongs to the component whose mate dangles and to no other.
  assert.doesNotMatch(result.errors.r1 ?? "", /plane_deleted|cannot hold anything/);
});
