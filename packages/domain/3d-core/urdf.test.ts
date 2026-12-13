import assert from "node:assert/strict";
import { test } from "node:test";
import { designUrdf } from "./urdf";
import type { DynamicsJoint } from "./types";

const bodies = [
  { id: "base", name: "Base", mesh: "meshes/Base.stl", mass: { kg: 0.5, centre: [0, 0, 5] as [number, number, number], size: [60, 40, 10] as [number, number, number] } },
  { id: "arm", name: "Arm", mesh: "meshes/Arm.stl" },
];
const hinge: DynamicsJoint = { id: "hinge", kind: "revolute", a: "arm", b: "base", anchor: [30, 0, 10], axis: [0, 0, 2] };

test("a two-part design with a hinge is a URDF tree: the arm's frame at the hinge, its mesh drawn back by it", () => {
  const urdf = designUrdf("Two parts", bodies, [hinge]);
  assert.match(urdf, /<robot name="Two_parts">/);
  // The base is fixed to the root at the origin; the arm turns about +Z at (30, 0, 10) mm, with no limits: continuous.
  assert.match(urdf, /<joint name="Base_fixed" type="fixed">\s*<parent link="base_link"\/><child link="Base"\/>\s*<origin xyz="0 0 0"/);
  assert.match(urdf, /<joint name="hinge" type="continuous">\s*<parent link="Base"\/><child link="Arm"\/>\s*<origin xyz="0.03 0 0.01" rpy="0 0 0"\/>\s*<axis xyz="0 0 1"\/>/);
  assert.match(urdf, /<link name="Arm">\s*<visual><origin xyz="-0.03 0 -0.01" rpy="0 0 0"\/><geometry><mesh filename="meshes\/Arm.stl" scale="0.001 0.001 0.001"\/>/);
  assert.match(urdf, /<mass value="5.000000e-1"\/>/);
  // A hinge with limits is revolute, in radians.
  assert.match(designUrdf("r", bodies, [{ ...hinge, limits: [-1, 1] }]), /type="revolute">[\s\S]*<limit lower="-1" upper="1"/);
});

test("what URDF cannot hold is refused by name", () => {
  assert.throws(() => designUrdf("r", bodies, [{ ...hinge, kind: "spherical" }]), /hinge is spherical/);
  assert.throws(() => designUrdf("r", bodies, [hinge, { ...hinge, id: "other" }]), /Arm is moved by two joints/);
  assert.throws(() => designUrdf("r", bodies, [hinge, { id: "back", kind: "revolute", a: "base", b: "arm", anchor: [0, 0, 0] }]), /loop/);
  assert.throws(() => designUrdf("r", bodies, [{ ...hinge, kind: "prismatic" }]), /slides with no limits/);
});
