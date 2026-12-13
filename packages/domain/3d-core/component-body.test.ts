/**
 * A PLACED COMPONENT IS ONE THING WITH TWO KINDS OF FEATURE, and until this file existed the second
 * kind was held by nothing.
 *
 * MEASURED on `packages/applets/eda/src/__fixtures__/interf_u.kicad_pcb` before the repair: the
 * projection emits 47 `externalPart` features — 24 placements carrying pads and 23 linked MODEL
 * bodies carrying none — and `holdFootprintsOnLayerPlanes` passed over all 23 with a silent
 * `continue`. Moving C1's mate 5 mm moved its PAD from [83.185, −83.82] to [88.185, −83.82] and left
 * its BODY at [83.185, −83.82, 1.6002], while `unheldComponents` returned `[]`. That is exactly the
 * "copper and model disagree" failure W7/W8's must-fail control is named after, on the only input
 * production can produce, with the guard the acceptance bar leans on saying nothing.
 *
 * Every number below is a closed form off the DECLARED fixture — a 5 mm move is 5 mm, a 90° spin of a
 * body 3 mm out along +X puts it 3 mm out along +Y — never a reading of this code's output.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { addFeature, newDocument } from "./document";
import type { ExternalPartRef, Placement, ThreeDDocument } from "./types";
import {
  addPlanarMate,
  applyPlanarMates,
  dropPlanarMates,
  setPlanarMateParams,
  unheldComponents,
} from "./planar-mate";
import { placementCompose, placementInverse } from "./placement";
import { documentPads } from "./terminals";
import { bandedFeatureList } from "./feature-graph";
import { withPcbBands } from "./pcb-bands";

const FLAT: Placement = { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 };
/** 90° about +Z, CCW. `sin 45° = cos 45° = √½`. */
const SPIN_90: Placement = {
  position: [0, 0, 0],
  quaternion: [0, 0, Math.SQRT1_2, Math.SQRT1_2],
  scale: 1,
};

/** A board with one plane at z = 1.5, a placement carrying two pads, and its model body 3 mm out. */
function board(bodyLocal: Placement = { position: [3, 0, 0.1], quaternion: [0, 0, 0, 1], scale: 1 }) {
  let doc = newDocument("component-body");
  doc = {
    ...doc,
    planes: {
      ...doc.planes,
      plane_fcu: {
        id: "plane_fcu",
        name: "F.Cu",
        origin: [0, 0, 1.5],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
      },
    },
  };
  const placement: ExternalPartRef = {
    id: "c1_placement",
    name: "C1 placement",
    type: "externalPart",
    placement: { position: [10, 4, 1.5], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      libId: "Capacitor_SMD:C_0805_2012Metric",
      layers: [{ name: "F.Cu", plane: "plane_fcu" }],
      pads: [
        { terminal: "1", layer: "F.Cu", at: [-1, 0] },
        { terminal: "2", layer: "F.Cu", at: [1, 0] },
      ],
    },
    operation: "new",
  };
  const body: ExternalPartRef = {
    id: "c1_model",
    name: "C1 · C_0805.wrl",
    type: "externalPart",
    fileName: "C_0805.wrl",
    importer: "wrl",
    component: "c1_placement",
    localPlacement: bodyLocal,
    placement: placementCompose(placement.placement, bodyLocal),
    operation: "new",
  };
  doc = addFeature(doc, placement as never);
  doc = addFeature(doc, body as never);
  return addPlanarMate(doc, {
    id: "pm_c1",
    component: "c1_placement",
    plane: "plane_fcu",
    u: 10,
    v: 4,
  });
}

const at = (doc: ThreeDDocument, id: string): readonly number[] =>
  (doc.features[id] as ExternalPartRef).placement.position;

const padAt = (doc: ThreeDDocument, terminal: string): [number, number] => {
  const pad = documentPads(doc).find((p) => p.terminal === terminal);
  assert.ok(pad, `no pad ${terminal}`);
  return pad.at;
};

test("the component's BODY follows its mate — the copper and the model move together", () => {
  const doc = board();
  assert.deepEqual(padAt(doc, "1"), [9, 4]);
  assert.deepEqual(at(doc, "c1_model"), [13, 4, 1.6]);

  // The one write the brief allows: a mate parameter. +5 in u.
  const moved = setPlanarMateParams(doc, "c1_placement", { u: 15 });
  assert.deepEqual(padAt(moved, "1"), [14, 4]);
  // …and the BODY moved by the same 5 mm. Before the `component`/`localPlacement` relation it stayed
  // at [13, 4, 1.6] and `unheldComponents(moved)` was `[]`.
  assert.deepEqual(at(moved, "c1_model"), [18, 4, 1.6]);
  assert.deepEqual(unheldComponents(moved), []);
});

test("a ROTATED component carries its body around its own origin, not the board's", () => {
  const doc = board();
  const spun = setPlanarMateParams(doc, "c1_placement", { rotationDeg: 90 });
  // The placement did not move; only its spin changed. A body 3 mm out along the part's +X is now
  // 3 mm out along +Y — a closed form off the declared local offset, not a reading of the output.
  assert.deepEqual(at(spun, "c1_placement"), [10, 4, 1.5]);
  const body = at(spun, "c1_model");
  assert.ok(Math.abs(body[0]! - 10) < 1e-9, `x ${body[0]}`);
  assert.ok(Math.abs(body[1]! - 7) < 1e-9, `y ${body[1]}`);
  assert.ok(Math.abs(body[2]! - 1.6) < 1e-9, `z ${body[2]}`);
  // The pads spun about the same origin, so copper and model agree: pad 1 at (−1,0) local → (10,3).
  const pad = padAt(spun, "1");
  assert.ok(Math.abs(pad[0] - 10) < 1e-9 && Math.abs(pad[1] - 3) < 1e-9, JSON.stringify(pad));
});

test("writing a BODY's placement behind its component's back is NAMED, and it snaps back", () => {
  const doc = board();
  const detached: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      c1_model: {
        ...(doc.features.c1_model as ExternalPartRef),
        placement: { position: [40, 4, 1.6], quaternion: [0, 0, 0, 1], scale: 1 },
      },
    },
  };
  const unheld = unheldComponents(detached);
  assert.equal(unheld.length, 1);
  assert.equal(unheld[0]!.kind, "body-detached");
  assert.equal(unheld[0]!.component, "c1_model");
  // 27 mm from [13,4,1.6] to [40,4,1.6].
  assert.ok(Math.abs(unheld[0]!.driftMm - 27) < 1e-9, `${unheld[0]!.driftMm}`);
  assert.match(unheld[0]!.detail, /body of component "c1_placement"/);

  assert.deepEqual(at(applyPlanarMates(detached), "c1_model"), [13, 4, 1.6]);
  assert.deepEqual(unheldComponents(applyPlanarMates(detached)), []);
});

test("a HALF-declared body is refused by name, never derived from a guess", () => {
  const doc = board();
  const half: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      c1_model: (() => {
        const { localPlacement: _dropped, ...rest } = doc.features.c1_model as ExternalPartRef;
        return rest;
      })() as never,
    },
  };
  const unheld = unheldComponents(half);
  assert.equal(unheld.length, 1);
  assert.equal(unheld[0]!.kind, "dangling-body");
  assert.match(unheld[0]!.detail, /states no localPlacement/);
  // And it is left exactly where it is rather than being moved to its component's origin.
  assert.deepEqual(at(applyPlanarMates(half), "c1_model"), [13, 4, 1.6]);

  // A body naming a component that is not in the document is the other half of the same refusal.
  const orphan: ThreeDDocument = {
    ...doc,
    features: {
      ...doc.features,
      c1_model: { ...(doc.features.c1_model as ExternalPartRef), component: "nobody" } as never,
    },
  };
  const orphaned = unheldComponents(orphan);
  assert.equal(orphaned.length, 1);
  assert.equal(orphaned[0]!.kind, "dangling-body");
  assert.match(orphaned[0]!.detail, /is not a feature in this document/);
});

test("ONE dangling mate no longer turns the snap-back off for every other component", () => {
  // TWO held components; one mate's plane is deleted. `ui/model/rebuild.ts` used to read
  // `if (danglingPlanar.length === 0) heldDoc = applyPlanarMates(doc0)`, so this state silently
  // disabled the acceptance bar's must-fail control BOARD-WIDE — a placement written behind any
  // other mate's back then persisted indefinitely, with only the dangling one reported.
  let doc = board();
  doc = addFeature(doc, {
    id: "c2_placement",
    name: "C2 placement",
    type: "externalPart",
    placement: { position: [30, 0, 1.5], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: {
      libId: "Capacitor_SMD:C_0805_2012Metric",
      layers: [{ name: "F.Cu", plane: "plane_fcu" }],
      pads: [{ terminal: "1", layer: "F.Cu", at: [-1, 0] }],
    },
    operation: "new",
  } as never);
  doc = addPlanarMate(doc, {
    id: "pm_c2",
    component: "c2_placement",
    plane: "plane_fcu",
    u: 30,
    v: 0,
  });
  // C2's mate now names a plane that is gone, exactly as deleting a datum plane leaves it.
  const dangled: ThreeDDocument = {
    ...doc,
    assembly: {
      ...doc.assembly!,
      planar: doc.assembly!.planar!.map((m) =>
        m.id === "pm_c2" ? { ...m, plane: "plane_deleted" } : m,
      ),
    },
  };
  // C1's placement is written behind its mate's back.
  const strayed: ThreeDDocument = {
    ...dangled,
    features: {
      ...dangled.features,
      c1_placement: {
        ...(dangled.features.c1_placement as ExternalPartRef),
        placement: { position: [99, 4, 1.5], quaternion: [0, 0, 0, 1], scale: 1 },
      },
    },
  };
  const dangling = unheldComponents(strayed).filter((u) => u.kind === "dangling");
  assert.equal(dangling.length, 1);
  assert.equal(dangling[0]!.mate, "pm_c2");

  // The whole document still refuses — that refusal is what a caller who has not looked deserves.
  assert.throws(() => applyPlanarMates(strayed), /plane_deleted/);

  // The rebuild's route: drop the dangling mate, hold everything else. C1 snaps back.
  const held = applyPlanarMates(
    dropPlanarMates(strayed, new Set(dangling.map((u) => u.mate))),
  );
  assert.deepEqual(at(held, "c1_placement"), [10, 4, 1.5]);
  // …and C2 is left where it was, reported rather than guessed at.
  assert.deepEqual(at(held, "c2_placement"), [30, 0, 1.5]);
});

test("a frame that SCALES is refused rather than sheared", () => {
  assert.throws(
    () => placementCompose({ ...FLAT, scale: 2 }, FLAT),
    /A frame other things are expressed IN must be rigid/,
  );
  assert.throws(() => placementInverse({ ...FLAT, scaleXYZ: [1, 2, 1] }), /must be rigid/);
  // Inverse composed with itself is the identity — the arithmetic the projection states a body's
  // local pose with.
  const parent: Placement = { position: [10, 4, 1.5], quaternion: SPIN_90.quaternion, scale: 1 };
  const world: Placement = { position: [10, 7, 1.6], quaternion: SPIN_90.quaternion, scale: 1 };
  const local = placementCompose(placementInverse(parent), world);
  const round = placementCompose(parent, local);
  for (const i of [0, 1, 2])
    assert.ok(Math.abs(round.position[i]! - world.position[i]!) < 1e-9, `axis ${i}`);
});

test("the four bands come back as RUNS a feature list can draw headers from", () => {
  const doc = withPcbBands(board());
  const bands = bandedFeatureList(doc);
  const names = bands.map((b) => b.group?.name ?? null);
  // Two terminal producers (the placement) and its model body, which is a base object.
  assert.ok(names.includes("Terminal producers"), JSON.stringify(names));
  assert.ok(names.includes("Base objects"), JSON.stringify(names));
  // Every feature appears exactly once across the runs, in `featureList` order.
  const flat = bands.flatMap((b) => b.features.map((f) => f.id));
  assert.equal(new Set(flat).size, flat.length);
  assert.equal(flat.length, Object.keys(doc.features).length);
  // No run is empty, and no two ADJACENT runs share a group (that would be a header repeated for
  // nothing).
  for (const [i, band] of bands.entries()) {
    assert.ok(band.features.length > 0);
    if (i > 0) assert.notEqual(bands[i - 1]!.group, band.group);
  }

  // A document with NO groups is one run with no header — which is what makes the old fixed
  // "Features" label the right thing to keep for a plain part.
  const plain = bandedFeatureList(board());
  assert.equal(plain.length, 1);
  assert.equal(plain[0]!.group, null);
});
