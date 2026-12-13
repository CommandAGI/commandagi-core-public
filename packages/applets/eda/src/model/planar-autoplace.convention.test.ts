/**
 * THE ONE CLAIM THIS FILE PINS: the autoplacer's decision variables ARE the mate parameters, in the
 * same coordinates and with the same HANDEDNESS, so `optimizePlanarPlacement` writes the placer's
 * result through `setPlanarMateParams` with one stated adapter (`rot = −θ`, planar-autoplace.ts).
 *
 * That claim was once argued rather than measured — and argued from the WRONG function.
 * `planar-autoplace.ts` cited `halfExtents`, which computes `(w·|cos θ| + h·|sin θ|)/2`: the AABB of a
 * rotated rectangle. The absolute values make it invariant under θ → −θ, so it fixes no handedness at
 * all and could not have supported the claim. A verifier found that, and it was right.
 *
 * The anchor here is NOT this code. It is the closed form the mate's own definition states —
 * `planarPlacement` puts the component origin at `origin + u·U + v·V` and its local X along
 * `cos θ·U + sin θ·V` — evaluated independently below and compared against what `documentPads`
 * actually reports. A sign error is visible because θ = +90° and θ = −90° send the same pad to
 * opposite sides of the plane's V axis.
 *
 * The plane is deliberately NOT world XY: its U axis is +Y and its V axis is −X, so a test that had
 * quietly assumed world coordinates could not pass.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { addPlanarMate, setPlanarMateParams } from "@commandagi/3d-core/planar-mate";
import { documentPads, padId } from "@commandagi/3d-core/terminals";
import type {
  CopperLayerRef,
  DatumPlane,
  ExternalPartRef,
  ThreeDDocument,
} from "@commandagi/3d-core/types";

type Id = string;
import { optimizePlanarPlacement, planarAutoplaceProblem, planarLayout } from "./planar-autoplace";
import { padsAt } from "../lib/layout/geometry";

/** U = +Y, V = N x U = −X. Nothing here is world XY. */
const PLANE: DatumPlane = {
  id: "plane_fcu",
  name: "F.Cu",
  origin: [0, 0, 1.6],
  normal: [0, 0, 1],
  xAxis: [0, 1, 0],
};
const F_CU: CopperLayerRef = { name: "F.Cu", plane: "plane_fcu" };

/** A DELIBERATELY ASYMMETRIC footprint: a pad off both axes, so no coordinate can stand in for another. */
const PADS: { terminal: string; layer: string; at: [number, number] }[] = [
  { terminal: "1", layer: "F.Cu", at: [3, 0] },
  { terminal: "2", layer: "F.Cu", at: [0, 2] },
];

function held(u: number, v: number, rotationDeg: number, id: Id = "r1"): ThreeDDocument {
  let doc = newDocument("board");
  doc = { ...doc, planes: { ...doc.planes, plane_fcu: PLANE } };
  const part: ExternalPartRef = {
    id,
    name: id.toUpperCase(),
    type: "externalPart",
    fileName: `${id}.3d.tsx`,
    placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
    footprint: { libId: "Test:Part", layers: [F_CU], pads: PADS },
    operation: "new",
  };
  doc = addFeature(doc, part as never);
  doc = addPlanarMate(doc, { id: `m_${id}`, component: id, plane: "plane_fcu" });
  return setPlanarMateParams(doc, id, { u, v, rotationDeg });
}

/** The mate's OWN definition, written out here rather than read from the module under test. */
function expectedPadUv(
  u: number,
  v: number,
  rotationDeg: number,
  at: readonly [number, number],
): [number, number] {
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [u + at[0] * c - at[1] * s, v + at[0] * s + at[1] * c];
}

function uvOf(doc: ThreeDDocument, component: Id, terminal: string): [number, number] {
  const pad = documentPads(doc).find((p) => p.id === padId(component, "F.Cu", terminal));
  assert.ok(pad, `no pad ${terminal} on ${component}`);
  assert.equal(pad.plane, "plane_fcu");
  return [pad.at[0], pad.at[1]];
}

test("a held component's pads land where the MATE's closed form says, on a plane that is not world XY", () => {
  for (const rotationDeg of [0, 30, 90, -30, -90, 210]) {
    const doc = held(7, -4, rotationDeg);
    for (const pad of PADS) {
      const [eu, ev] = expectedPadUv(7, -4, rotationDeg, pad.at);
      const [au, av] = uvOf(doc, "r1", pad.terminal);
      assert.ok(
        Math.abs(au - eu) < 1e-9 && Math.abs(av - ev) < 1e-9,
        `pad ${pad.terminal} at ${rotationDeg}°: expected (${eu}, ${ev}), got (${au}, ${av})`,
      );
    }
  }
});

test("the ROTATION SIGN is load-bearing — +90° and −90° are not the same board", () => {
  // `halfExtents` cannot see this difference, which is why citing it proved nothing. Pad 1 is at
  // (3, 0) in the part frame: a CCW quarter turn sends it to +V, a CW one to −V.
  const plus = uvOf(held(0, 0, 90), "r1", "1");
  const minus = uvOf(held(0, 0, -90), "r1", "1");
  assert.ok(Math.abs(plus[0]) < 1e-9 && Math.abs(plus[1] - 3) < 1e-9, `+90° gave (${plus})`);
  assert.ok(Math.abs(minus[0]) < 1e-9 && Math.abs(minus[1] + 3) < 1e-9, `−90° gave (${minus})`);
});

test("the placer sees each pad where the mate puts it, at +90° and −90°: the adapter's handedness", () => {
  for (const rotationDeg of [90, -90, 30]) {
    const doc = held(7, -4, rotationDeg);
    const [part] = planarLayout(planarAutoplaceProblem(doc, { plane: "plane_fcu", board: { minX: -50, minY: -50, maxX: 50, maxY: 50 }, courtyardClearanceMm: 0.2 })).parts;
    for (const pad of padsAt(part!)) {
      const [au, av] = uvOf(doc, "r1", pad.number);
      assert.ok(Math.abs(au - pad.at.x) < 1e-9 && Math.abs(av - pad.at.y) < 1e-9, `${rotationDeg}°, pad ${pad.number}: the placer has (${pad.at.x}, ${pad.at.y}), the mate (${au}, ${av})`);
    }
  }
});

test("the optimiser's decision variables ARE the mate parameters — read, and written back, unadapted", () => {
  const doc = held(7, -4, 30);
  const board = { minX: -50, minY: -50, maxX: 50, maxY: 50 };

  // READ: the problem takes the three parameters verbatim. Not a projection of the placement.
  const problem = planarAutoplaceProblem(doc, {
    plane: "plane_fcu",
    board,
    courtyardClearanceMm: 0.2,
  });
  assert.equal(problem.footprints.length, 1);
  assert.deepEqual(
    { x: problem.footprints[0]!.x, y: problem.footprints[0]!.y, rot: problem.footprints[0]!.rot },
    { x: 7, y: -4, rot: 30 },
  );

  // WRITE: whatever the optimiser answers, the pads end up at the closed form of THOSE numbers. If a
  // mapping layer were needed and absent, this is where the copper and the objective would part ways.
  const run = optimizePlanarPlacement(doc, {
    plane: "plane_fcu",
    board,
    courtyardClearanceMm: 0.2,
    placer: { seed: 7, movesPerPart: 200 },
  });
  assert.equal(run.moves.length, 1);
  // The placer's own picture of the part where it put it is where the written mate puts the pads.
  const [part] = planarLayout(problem).parts;
  const placed = run.result.placements[0]!;
  for (const pad of padsAt(part!, placed.x, placed.y, placed.rot)) {
    const [au, av] = uvOf(run.doc, "r1", pad.number);
    assert.ok(Math.abs(au - pad.at.x) < 1e-9 && Math.abs(av - pad.at.y) < 1e-9, `pad ${pad.number}: the placer has (${pad.at.x}, ${pad.at.y}), the mate (${au}, ${av})`);
  }
  const to = run.moves[0]!.to;
  for (const pad of PADS) {
    const [eu, ev] = expectedPadUv(to.u, to.v, to.rotationDeg, pad.at);
    const [au, av] = uvOf(run.doc, "r1", pad.terminal);
    assert.ok(
      Math.abs(au - eu) < 1e-9 && Math.abs(av - ev) < 1e-9,
      `after the run, pad ${pad.terminal}: expected (${eu}, ${ev}), got (${au}, ${av})`,
    );
  }
});
