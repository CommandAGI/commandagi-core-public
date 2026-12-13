// One convention for "front": the viewport's camera presets, the nav cube's faces, a drawing sheet's views and the
// built-in planes' names all say the same side of the model (Z up; the front view stands on the −Y side).
import { test } from "node:test";
import assert from "node:assert/strict";
import { VIEW_FRAMES, viewBasis } from "@commandagi/3d-core/drawing-render";
import { basePlanes } from "@commandagi/3d-core/document";
import { CUBE_FACES, VIEW_PRESETS, orbitOffset } from "./standardViews";

const near = (a: readonly number[], b: readonly number[], tol: number) => a.every((x, i) => Math.abs(x - b[i]!) < tol);

test("the viewport, the nav cube and a drawing sheet stand on the same side of the model for each view", () => {
  for (const [view, { theta, phi }] of Object.entries(VIEW_PRESETS)) {
    const frame = VIEW_FRAMES[view as keyof typeof VIEW_FRAMES];
    const camera = orbitOffset(1, theta, phi);
    // Top and bottom tilt 0.01 rad off the pole so the orbit keeps a heading; iso is the same octant.
    if (view === "iso") assert.ok(camera.every((c, k) => Math.sign(c) === Math.sign(frame.toViewer[k]!)), `${view}: camera ${camera}`);
    else assert.ok(near(camera, frame.toViewer, 0.02), `${view}: camera ${camera}, sheet ${frame.toViewer}`);
  }
  for (const face of CUBE_FACES) assert.deepEqual(face.dir, VIEW_FRAMES[face.view].toViewer, face.view);
});

test("each sheet view reads as the shop expects: X right in front and top, Z up in the elevations", () => {
  const b = (v: Parameters<typeof viewBasis>[0]) => viewBasis(v);
  assert.ok(near(b("front").right, [1, 0, 0], 1e-12) && near(b("front").up, [0, 0, 1], 1e-12));
  assert.ok(near(b("top").right, [1, 0, 0], 1e-12) && near(b("top").up, [0, 1, 0], 1e-12));
  assert.ok(near(b("right").right, [0, 1, 0], 1e-12) && near(b("right").up, [0, 0, 1], 1e-12));
  assert.ok(near(b("bottom").right, [1, 0, 0], 1e-12) && near(b("bottom").up, [0, -1, 0], 1e-12));
});

test("the built-in planes are named for the view that looks at them", () => {
  for (const plane of Object.values(basePlanes())) {
    const view = ({ "Top (XY)": "top", "Front (XZ)": "front", "Right (YZ)": "right" } as const)[plane.name as "Top (XY)"];
    assert.ok(view, `${plane.name} names no view`);
    const n = VIEW_FRAMES[view].toViewer;
    assert.equal(Math.abs(plane.normal[0] * n[0] + plane.normal[1] * n[1] + plane.normal[2] * n[2]), 1, plane.name);
  }
});

test("a design's view camera (its `view` slot, as the simulation editor reads it) opens the viewport where it says", async () => {
  const { viewOrbit } = await import("./standardViews");
  // Inside an office at eye height: 6 m from a target 1.3 m up, a little above it, looking from the south-west.
  const view = { camera: { yaw: -2.4, pitch: 0.05, distance: 6000, target: [1000, 500, 1300] } };
  const o = viewOrbit(view)!;
  assert.deepEqual(o.target, [1000, 500, 1300]);
  const eye = orbitOffset(o.radius, o.theta, o.phi).map((v, i) => v + o.target[i]!);
  // The simulation editor's eye (scene.js eyeOf): target + distance·(cos p cos y, cos p sin y, sin p).
  const want = [1000 + 6000 * Math.cos(0.05) * Math.cos(-2.4), 500 + 6000 * Math.cos(0.05) * Math.sin(-2.4), 1300 + 6000 * Math.sin(0.05)];
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(eye[i]! - want[i]!) < 1e-6, `axis ${i}: ${eye[i]} vs ${want[i]}`);
  // A view that leaves the distance to the fit, or has no camera, opens on the fit.
  assert.equal(viewOrbit({ camera: { yaw: 0, pitch: 0.3, fit: true } }), null);
  assert.equal(viewOrbit(undefined), null);
});
