// MJCF compiler: valid structure, mm→m unit conversion, a revolute joint with a position actuator, a
// fixed joint → <equality> weld, and the joints MuJoCo composes: cylindrical, planar and screw.

import { test } from "node:test";
import assert from "node:assert/strict";
import { documentToMjcf } from "./mjcf";
import type { ThreeDDocument } from "@commandagi/3d-core/types";

function tetra(center: [number, number, number]) {
  // A tiny tetrahedron mesh (mm) around `center` — 4 vertices, enough for a convex collider.
  const v = [
    center[0],
    center[1],
    center[2] + 10,
    center[0] + 10,
    center[1],
    center[2] - 5,
    center[0] - 5,
    center[1] + 9,
    center[2] - 5,
    center[0] - 5,
    center[1] - 9,
    center[2] - 5,
  ];
  return { vertices: v, indices: [0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2] };
}

test("compiles a two-body hinge mechanism with a position actuator; lengths convert mm→m", () => {
  const base = tetra([0, 0, 0]);
  const arm = tetra([1000, 0, 0]); // 1000 mm = 1.0 m
  const doc: ThreeDDocument = {
    id: "d",
    name: "robot",
    features: {
      base: { id: "base", name: "base", type: "extrude" } as any,
      arm: { id: "arm", name: "arm", type: "extrude" } as any,
    },
    dynamics: {
      gravity: [0, 0, -9.81],
      ground: { enabled: true, z: 0, friction: 1 },
      bindings: [
        { feature: "base", solver: "rigid", fixed: true },
        { feature: "arm", solver: "rigid", mass: 2 },
      ],
      joints: [
        {
          id: "elbow",
          kind: "revolute",
          a: "base",
          b: "arm",
          anchor: [1000, 0, 0],
          axis: [0, 0, 1],
          limits: [-1, 1],
          actuator: { mode: "position", target: 0.5, gain: 30, maxForce: 20 },
        },
      ],
    },
  } as any;
  const xml = documentToMjcf(doc, {
    bodies: [
      {
        featureId: "base",
        bodyId: "base",
        vertices: base.vertices,
        indices: base.indices,
        center: [0, 0, 0],
      },
      {
        featureId: "arm",
        bodyId: "arm",
        vertices: arm.vertices,
        indices: arm.indices,
        center: [1000, 0, 0],
      },
    ],
  });
  assert.match(xml, /<mujoco model="robot">/);
  assert.match(xml, /<option timestep=".*" gravity="0 0 -9.80665"/);
  // Nested articulation: arm body is nested under base; its local pos is (arm.center − base.center)=1000mm → 1 m.
  assert.match(xml, /<body name="body_arm" pos="1 0 0">/);
  // Hinge joint present with its axis + limits.
  assert.match(xml, /<joint name="jnt_elbow" type="hinge"[^>]*axis="0 0 1"[^>]*range="-1 1"/);
  // Position actuator on the hinge.
  assert.match(
    xml,
    /<position name="act_elbow" joint="jnt_elbow"[^>]*kp="30"[^>]*forcerange="-20 20"/,
  );
  // The ground plane exists.
  assert.match(xml, /<geom type="plane" name="ground"/);
  // Base is fixed (no freejoint on it) but arm articulates (no freejoint either — it has the hinge).
  assert.doesNotMatch(xml, /<freejoint\/>/);
});

test("a fixed joint becomes an <equality> weld", () => {
  const a = tetra([0, 0, 0]);
  const b = tetra([50, 0, 0]);
  const doc: ThreeDDocument = {
    id: "d",
    name: "welded",
    features: {
      a: { id: "a", name: "a", type: "extrude" } as any,
      b: { id: "b", name: "b", type: "extrude" } as any,
    },
    dynamics: {
      bindings: [
        { feature: "a", solver: "rigid" },
        { feature: "b", solver: "rigid" },
      ],
      joints: [{ id: "w", kind: "fixed", a: "a", b: "b", anchor: [25, 0, 0] }],
    },
  } as any;
  const xml = documentToMjcf(doc, {
    bodies: [
      { featureId: "a", bodyId: "a", vertices: a.vertices, indices: a.indices, center: [0, 0, 0] },
      { featureId: "b", bodyId: "b", vertices: b.vertices, indices: b.indices, center: [50, 0, 0] },
    ],
  });
  assert.match(xml, /<equality>/);
  assert.match(xml, /<weld name="weld_w" body1="body_a" body2="body_b"\/>/);
});

test("special characters in names are sanitized into safe identifiers (no raw <, >, & leak)", () => {
  const a = tetra([0, 0, 0]);
  const doc: ThreeDDocument = {
    id: "d",
    name: "a & b <x>",
    features: { a: { id: "a", name: "a", type: "extrude" } as any },
    dynamics: { bindings: [{ feature: "a", solver: "rigid" }] },
  } as any;
  const xml = documentToMjcf(doc, {
    bodies: [
      { featureId: "a", bodyId: "a", vertices: a.vertices, indices: a.indices, center: [0, 0, 0] },
    ],
  });
  // safeName maps every non-[A-Za-z0-9_-] char to "_": 'a & b <x>' → 'a___b__x_'.
  assert.match(xml, /<mujoco model="a___b__x_">/);
  // No raw markup metacharacters leaked into the attribute value.
  assert.doesNotMatch(xml, /model="[^"]*[<>&][^"]*"/);
});

test("a cylindrical joint is a turn and a slide on one axis; a screw ties the slide to the turn by its pitch", () => {
  const a = tetra([0, 0, 0]);
  const b = tetra([0, 0, 100]);
  const mechanism = (joint: Record<string, unknown>) =>
    documentToMjcf(
      {
        id: "d",
        name: "axis",
        features: { nut: { id: "nut", name: "nut", type: "extrude" }, rod: { id: "rod", name: "rod", type: "extrude" } },
        dynamics: { bindings: [{ feature: "nut", solver: "rigid", fixed: true }, { feature: "rod", solver: "rigid" }], joints: [{ id: "z", a: "nut", b: "rod", anchor: [0, 0, 0], axis: [0, 0, 1], ...joint }] },
      } as unknown as ThreeDDocument,
      { bodies: [{ featureId: "nut", bodyId: "nut", vertices: a.vertices, indices: a.indices, center: [0, 0, 0] }, { featureId: "rod", bodyId: "rod", vertices: b.vertices, indices: b.indices, center: [0, 0, 100] }] },
    );
  // The turn takes `limits` (rad); the slide takes `travel` (mm → m).
  const cylindrical = mechanism({ kind: "cylindrical", limits: [-3, 3], travel: [0, 50], actuator: { mode: "velocity", target: 1 } });
  assert.match(cylindrical, /<joint name="jnt_z_turn" type="hinge"[^>]*axis="0 0 1"[^>]*range="-3 3"\/><joint name="jnt_z_slide" type="slide"[^>]*axis="0 0 1"[^>]*range="0 0.05"\/>/);
  assert.match(cylindrical, /<velocity name="act_z" joint="jnt_z_turn"/);
  // A 2 mm pitch: the slide advances 0.002 m in 2π rad.
  const screw = mechanism({ kind: "screw", pitch: 2 });
  assert.match(screw, new RegExp(`<joint name="screw_z" joint1="jnt_z_slide" joint2="jnt_z_turn" polycoef="0 ${(0.002 / (2 * Math.PI)).toPrecision(4).slice(0, 8)}`));
  assert.throws(() => mechanism({ kind: "screw" }), { message: "joint z: a screw joint needs its pitch (mm per turn)" });
  // A planar joint: two slides in the plane normal to the axis and a turn about it.
  assert.equal(mechanism({ kind: "planar" }).match(/<joint name="jnt_z_(u|v|turn)"/g)?.length, 3);
  // The bodies are written at the joint's home: `ref` is the joint's value there, the turn's and the slide's.
  const home = mechanism({ kind: "screw", pitch: 2, home: Math.PI });
  assert.match(home, /<joint name="jnt_z_turn" type="hinge"[^>]* ref="3.14159[^"]*"/);
  assert.match(home, /<joint name="jnt_z_slide" type="slide"[^>]* ref="0.001"/);
  assert.doesNotMatch(screw, / ref="/, "a joint at 0 has no ref");
});
