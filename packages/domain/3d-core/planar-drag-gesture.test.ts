/**
 * THE DRAG'S GEOMETRY — and the one design decision in it, made falsifiable.
 *
 * `ui/ui/Viewport.tsx` is 6.5k lines of three.js that no test here can run, so the gesture's
 * arithmetic lives in `model/planar-drag-gesture.ts` and this file drives it directly. Nothing below
 * reads a number back out of the module under test: every expected value is a closed form written
 * here, and the load-bearing claim (the drag plane must be the component's OWN plane) is stated as a
 * COMPARISON against the alternative rather than as an assertion about the chosen one.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { planarDragTranslation, rayPlanePoint } from "./planar-drag-gesture";
import { projectPoseOntoPlane } from "./planar-mate";
import type { DatumPlane, Vec3 } from "./types";

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (v: Vec3): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};

/** A copper layer plane at z = 1.51 — the elevation `interf_u.kicad_pcb`'s F.Cu actually generates. */
const F_CU: DatumPlane = {
  id: "plane_fcu",
  name: "F.Cu",
  origin: [0, 0, 1.51],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

/** A deliberately oblique plane, so nothing below can pass by axis alignment alone. */
const TILTED: DatumPlane = {
  id: "plane_tilted",
  name: "tilted",
  origin: [3, -2, 5],
  normal: norm([0.3, -0.5, 0.81]),
  xAxis: norm([0.81, 0, -0.3]),
};

/**
 * `origin + t·direction` is two roundings, so the answer is one ulp off the decimal closed form —
 * MEASURED: 1.5099999999999998 against 1.51 for the straight-down ray. The claim is stated at 1e-12
 * because that is where the limit actually is, not to widen a window around a wrong number.
 */
const near = (a: readonly number[], b: readonly number[], what: string): void => {
  for (let i = 0; i < b.length; i++)
    assert.ok(Math.abs(a[i]! - b[i]!) < 1e-12, `${what}[${i}]: ${a[i]} vs ${b[i]}`);
};

test("a ray meets a plane at the closed-form point, and an unnormalised direction changes nothing", () => {
  // From (0, 0, 10) straight down: z goes 10 → 1.51 with no x/y motion.
  const straight = rayPlanePoint([0, 0, 10], [0, 0, -1], F_CU.origin, F_CU.normal);
  assert.ok(straight);
  near(straight, [0, 0, 1.51], "straight");

  // From (0, 0, 10) at 45° in +x: it falls 8.49 mm, so it travels 8.49 mm in x. Written out here.
  const oblique = rayPlanePoint([0, 0, 10], [1, 0, -1], F_CU.origin, F_CU.normal);
  assert.ok(oblique);
  near(oblique, [8.49, 0, 1.51], "oblique");

  // The direction is a DIRECTION: scaling it scales the parameter and not the point.
  const scaled = rayPlanePoint([0, 0, 10], [7, 0, -7], F_CU.origin, F_CU.normal);
  assert.ok(scaled);
  near(scaled, oblique, "scaled");
});

test("a ray that never meets the plane starts NO drag — parallel, and behind the eye", () => {
  // Parallel: the camera edge-on to the board. A clamp here would teleport the part to the horizon.
  assert.equal(rayPlanePoint([0, 0, 10], [1, 0, 0], F_CU.origin, F_CU.normal), null);
  // Pointing AWAY: the plane is behind the camera. `t < 0` is a point nobody is looking at.
  assert.equal(rayPlanePoint([0, 0, 10], [0, 0, 1], F_CU.origin, F_CU.normal), null);
  // A non-finite ray (a degenerate camera) is refused rather than propagated as NaN into a mate.
  assert.equal(rayPlanePoint([0, 0, NaN], [0, 0, -1], F_CU.origin, F_CU.normal), null);

  // POSITIVE CONTROL: the same origin with a direction that DOES meet it answers, so the three
  // refusals above are about the rays and not about an inert function.
  assert.ok(rayPlanePoint([0, 0, 10], [0, 0, -1], F_CU.origin, F_CU.normal));
});

test("THE TRANSLATION LIES IN THE PLANE — the identity the whole write rests on", () => {
  // Two arbitrary rays onto the OBLIQUE plane. Both points are on it, so their difference is a
  // vector IN it: the component along the normal is zero, not small.
  const grabbed = rayPlanePoint([1, 2, 30], [0.1, -0.2, -1], TILTED.origin, TILTED.normal);
  const cursor = rayPlanePoint([1, 2, 30], [0.6, 0.4, -1], TILTED.origin, TILTED.normal);
  assert.ok(grabbed && cursor);
  const translation = planarDragTranslation(grabbed, cursor);
  assert.ok(Math.hypot(...translation) > 1, "the two rays must actually differ");
  assert.ok(
    Math.abs(dot(translation, TILTED.normal)) < 1e-12,
    `${dot(translation, TILTED.normal)}`,
  );
});

/**
 * AND THIS IS WHY THE DRAG PLANE IS THE COMPONENT'S OWN.
 *
 * `beginSourceDrag` — the emitter handle in the same viewport — drags on a CAMERA-FACING plane, and
 * copying it here would have looked right. It is not: the planar constraint discards the normal
 * component of whatever pose it is handed, so a camera-facing drag hands the mate a residual it
 * silently throws away and the part slides by an amount nobody asked for.
 *
 * Both are measured below through `projectPoseOntoPlane`, which is the function that does the
 * discarding. The chosen plane's residual is ZERO; the alternative's is 5.6 mm on one gesture.
 */
test("a camera-facing drag plane would hand the constraint a residual it discards; the mate's plane does not", () => {
  const eye: Vec3 = [40, -30, 60];
  const at = (direction: Vec3, plane: DatumPlane): Vec3 => {
    const point = rayPlanePoint(eye, direction, plane.origin, plane.normal);
    assert.ok(point);
    return point;
  };
  const pose = (position: Vec3) => ({
    position,
    quaternion: [0, 0, 0, 1] as [number, number, number, number],
  });
  const start: Vec3 = [10, -4, F_CU.origin[2]];

  // (a) the drag taken on the COMPONENT'S plane
  const held = planarDragTranslation(at([-0.4, 0.3, -1], F_CU), at([-0.1, 0.45, -1], F_CU));
  const heldResidual = projectPoseOntoPlane(
    F_CU,
    pose([start[0] + held[0], start[1] + held[1], start[2] + held[2]]),
  );
  assert.ok(Math.abs(heldResidual.offPlaneMm) < 1e-12, `${heldResidual.offPlaneMm}`);

  // (b) the same two rays taken on a plane FACING THE CAMERA through the same grab point
  const facing: DatumPlane = {
    id: "camera",
    name: "camera",
    origin: at([-0.4, 0.3, -1], F_CU),
    normal: norm([-eye[0], -eye[1], -eye[2]]),
    xAxis: [1, 0, 0],
  };
  const cameraFacing = planarDragTranslation(
    at([-0.4, 0.3, -1], facing),
    at([-0.1, 0.45, -1], facing),
  );
  const discarded = projectPoseOntoPlane(
    F_CU,
    pose([start[0] + cameraFacing[0], start[1] + cameraFacing[1], start[2] + cameraFacing[2]]),
  );
  assert.ok(
    Math.abs(discarded.offPlaneMm) > 1,
    `a camera-facing drag must produce a real residual; got ${discarded.offPlaneMm}`,
  );
  // …and the in-plane answer it produces is a DIFFERENT place, which is the user-visible half: the
  // part does not end up where the cursor is.
  assert.ok(
    Math.hypot(cameraFacing[0] - held[0], cameraFacing[1] - held[1]) > 0.5,
    "the two planes must disagree about where the part goes, or this control proves nothing",
  );
});

test("a drag that has not moved produces the zero translation, exactly", () => {
  const point = rayPlanePoint([0, 0, 10], [0.2, 0.1, -1], F_CU.origin, F_CU.normal);
  assert.ok(point);
  assert.deepEqual(planarDragTranslation(point, point), [0, 0, 0]);
});
