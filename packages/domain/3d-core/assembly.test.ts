// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
// Assembly constraint-relaxation invariants: a known mate set CONVERGES (residual → 0), a coincident +
// parallel pair reaches the correct pose, and the solve never explodes. Joints place their bodies in the same solve
// (`solveAssembly`), and an over-constrained chain is refused by its joint.

import { test } from "node:test";
import assert from "node:assert/strict";
import { relaxAssembly, solveAssembly, type MateSolveState } from "./assembly";
import { newDocument } from "./document";
import type { Mate } from "./types";

type V3 = [number, number, number];
type Quat = [number, number, number, number];

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function qRotate(q: Quat, v: V3): V3 {
  const u: V3 = [q[0], q[1], q[2]];
  const t: V3 = [
    2 * (u[1] * v[2] - u[2] * v[1]),
    2 * (u[2] * v[0] - u[0] * v[2]),
    2 * (u[0] * v[1] - u[1] * v[0]),
  ];
  return [
    v[0] + q[3] * t[0] + (u[1] * t[2] - u[2] * t[1]),
    v[1] + q[3] * t[1] + (u[2] * t[0] - u[0] * t[2]),
    v[2] + q[3] * t[2] + (u[0] * t[1] - u[1] * t[0]),
  ];
}
const axisOf = (q: Quat, a: "X" | "Y" | "Z"): V3 =>
  qRotate(q, a === "X" ? [1, 0, 0] : a === "Y" ? [0, 1, 0] : [0, 0, 1]);

test("coincident + parallel mate set converges (residual → ~0) and reaches the correct pose", () => {
  // A (reference, fixed since it is only ever a mate's `a`) at the origin, identity.
  // B (dependent) starts displaced along +Z and tilted. Mates:
  //   coincident on Z → drive (pB−pA)·Ẑ_A to 0 (B onto A's XY plane).
  //   parallel on X   → align B's local X axis with A's local X axis.
  const states = new Map<string, MateSolveState>([
    ["A", { p: [0, 0, 0], q: [0, 0, 0, 1] }],
    ["B", { p: [12, 7, 50], q: [0.2, 0.1, 0.05, 0.97] }],
  ]);
  const mates: Mate[] = [
    { id: "m1", kind: "coincident", a: "A", b: "B", axis: "Z" },
    { id: "m2", kind: "parallel", a: "A", b: "B", axis: "X" },
  ];
  const unsat = relaxAssembly(states, mates, { iterations: 200, stiffness: 0.4 });
  assert.equal(unsat.length, 0, "a satisfiable mate set was reported unsatisfiable");

  const A = states.get("A")!;
  const B = states.get("B")!;
  // Residual 1: coincident along A's Z → (pB−pA)·Ẑ_A ≈ 0.
  const zA = axisOf(A.q, "Z");
  const coincidentResidual = Math.abs(dot([B.p[0] - A.p[0], B.p[1] - A.p[1], B.p[2] - A.p[2]], zA));
  assert.ok(
    coincidentResidual < 1e-2,
    `coincident residual ${coincidentResidual} did not converge`,
  );
  // Residual 2: parallel → angle between the X axes ≈ 0.
  const xA = axisOf(A.q, "X");
  const xB = axisOf(B.q, "X");
  const cos = Math.max(-1, Math.min(1, dot(xA, xB)));
  const angle = Math.acos(cos);
  assert.ok(angle < 1e-2, `parallel residual (angle ${angle} rad) did not converge`);
  // Sanity: nothing exploded.
  for (const s of [A, B]) for (const c of [...s.p, ...s.q]) assert.ok(Number.isFinite(c));
});

test("distance mate converges to the target separation", () => {
  const states = new Map<string, MateSolveState>([
    ["A", { p: [0, 0, 0], q: [0, 0, 0, 1] }],
    ["B", { p: [100, 0, 0], q: [0, 0, 0, 1] }],
  ]);
  const mates: Mate[] = [{ id: "d", kind: "distance", a: "A", b: "B", axis: "X", distance: 40 }];
  relaxAssembly(states, mates, { iterations: 150, stiffness: 0.5 });
  const A = states.get("A")!,
    B = states.get("B")!;
  const sep = Math.hypot(B.p[0] - A.p[0], B.p[1] - A.p[1], B.p[2] - A.p[2]);
  assert.ok(Math.abs(sep - 40) < 0.1, `distance mate settled at ${sep.toFixed(3)}, expected 40`);
});

test("perpendicular mate drives the axes to 90°", () => {
  const states = new Map<string, MateSolveState>([
    ["A", { p: [0, 0, 0], q: [0, 0, 0, 1] }],
    ["B", { p: [0, 0, 0], q: [0, 0, 0, 1] }], // starts parallel; must rotate to perpendicular
  ]);
  const mates: Mate[] = [{ id: "p", kind: "perpendicular", a: "A", b: "B", axis: "X" }];
  relaxAssembly(states, mates, { iterations: 300, stiffness: 0.4 });
  const A = states.get("A")!,
    B = states.get("B")!;
  const cos = Math.max(-1, Math.min(1, dot(axisOf(A.q, "X"), axisOf(B.q, "X"))));
  const angle = Math.acos(cos);
  assert.ok(
    Math.abs(angle - Math.PI / 2) < 2e-2,
    `perpendicular settled at ${((angle * 180) / Math.PI).toFixed(1)}°`,
  );
});

test("damped relaxation is stable — an over-constrained tug-of-war does not blow up", () => {
  // Two conflicting distance mates on the same pair (10 vs 90). It cannot satisfy both; it must settle to a
  // finite compromise, never diverge.
  const states = new Map<string, MateSolveState>([
    ["A", { p: [0, 0, 0], q: [0, 0, 0, 1] }],
    ["B", { p: [50, 0, 0], q: [0, 0, 0, 1] }],
  ]);
  const mates: Mate[] = [
    { id: "d1", kind: "distance", a: "A", b: "B", axis: "X", distance: 10 },
    { id: "d2", kind: "distance", a: "A", b: "B", axis: "X", distance: 90 },
  ];
  relaxAssembly(states, mates, { iterations: 500, stiffness: 0.25 });
  const B = states.get("B")!;
  for (const c of [...B.p, ...B.q])
    assert.ok(Number.isFinite(c) && Math.abs(c) < 1e4, "over-constrained solve diverged");
});

// ── joints ──────────────────────────────────────────────────────────────────────────────────────────
// Three boxes drawn where a blank document draws them (overlapping at the origin): a base and two links 100 mm long
// on +X. Only the joints say where the links go.
const box = (id: string, size: V3) => ({ id, name: id, type: "box", center: [size[0] / 2, 0, size[2] / 2], size, operation: "new" });
function armDocument(joints) {
  const doc = newDocument("Arm");
  const features = { base: box("base", [20, 20, 10]), link1: box("link1", [100, 10, 10]), link2: box("link2", [100, 10, 10]) };
  return { ...doc, features: { ...doc.features, ...features }, dynamics: { joints } };
}
// A rebuild names each body by the feature that made it.
const BODIES = [
  { id: "base", featureIds: ["base"] },
  { id: "link1", featureIds: ["link1"] },
  { id: "link2", featureIds: ["link2"] },
];
/** A point of a body as drawn, where the solved document puts it. */
function placed(doc, bodyId: string, x: V3): V3 {
  const t = doc.bodyMeta?.[bodyId]?.transform;
  if (!t) return x;
  const r = qRotate(t.quaternion, [t.scale * (x[0] - t.pivot[0]), t.scale * (x[1] - t.pivot[1]), t.scale * (x[2] - t.pivot[2])]);
  return [r[0] + t.position[0], r[1] + t.position[1], r[2] + t.position[2]];
}
const near = (got: V3, want: V3, what: string) =>
  assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 1e-6), `${what}: ${got.map((v) => v.toFixed(4))}, expected ${want}`);
const face = (point: V3, direction: V3) => ({ kind: "face", point, direction });

test("a two-link arm is placed from its joints alone: each picked face meets the face it is jointed to, at home", () => {
  const doc = armDocument([
    // The shoulder: link1's bottom face at its root on the base's top face, turned a quarter turn.
    { id: "shoulder", kind: "revolute", a: "link1", b: "base", anchor: [0, 0, 0], refA: face([0, 0, 0], [0, 0, -1]), refB: face([0, 0, 10], [0, 0, 1]), home: Math.PI / 2, limits: [-Math.PI, Math.PI] },
    // The elbow: link2's root on link1's top face at its tip, turned back a quarter turn.
    { id: "elbow", kind: "revolute", a: "link2", b: "link1", anchor: [0, 0, 0], refA: face([0, 0, 0], [0, 0, -1]), refB: face([100, 0, 10], [0, 0, 1]), home: -Math.PI / 2 },
  ]);
  const { doc: out, unsatisfied, refused } = solveAssembly(doc, { bodies: BODIES });
  assert.equal(refused, undefined);
  assert.deepEqual(unsatisfied, []);
  assert.equal(out.bodyMeta?.base?.transform, undefined, "the base is the chain's root and stays as drawn");
  near(placed(out, "link1", [0, 0, 0]), [0, 0, 10], "link1's root stands on the base");
  near(placed(out, "link1", [100, 0, 0]), [0, 100, 10], "link1 points along +Y after a quarter turn");
  near(placed(out, "link2", [0, 0, 0]), [0, 100, 20], "link2's root stands on link1's tip");
  near(placed(out, "link2", [100, 0, 0]), [100, 100, 20], "link2 turned back to +X");
  const [shoulder, elbow] = out.dynamics.joints;
  near(shoulder.anchor, [0, 0, 10], "the shoulder's anchor is where its faces meet");
  near(elbow.anchor, [0, 100, 20], "the elbow's anchor moved with link1");
  near(elbow.axis, [0, 0, 1], "the elbow's axis");
  // A second solve of the placed arm moves nothing.
  const again = solveAssembly(out, { bodies: BODIES });
  near(placed(again.doc, "link2", [100, 0, 0]), [100, 100, 20], "a second solve is a fixed point");
});

test("each joint kind holds its free degree at home: prismatic, cylindrical, screw and fixed", () => {
  const solveOne = (joint) => solveAssembly(armDocument([{ id: "j", a: "link1", b: "base", anchor: [0, 0, 0], axis: [0, 0, 1], ...joint }]), { bodies: BODIES });
  const at = (joint, x: V3) => placed(solveOne(joint).doc, "link1", x);
  near(at({ kind: "prismatic", home: 7 }, [100, 0, 0]), [100, 0, 7], "a prismatic joint slides home along its axis");
  near(at({ kind: "cylindrical", home: Math.PI, homeTravel: 3 }, [100, 0, 0]), [-100, 0, 3], "a cylindrical joint turns and slides");
  near(at({ kind: "screw", pitch: 1.5, home: 4 * Math.PI }, [100, 0, 0]), [100, 0, 3], "a screw advances pitch × turns");
  near(at({ kind: "screw", pitch: 2, home: Math.PI / 2 }, [100, 0, 0]), [0, 100, 0.5], "a quarter turn of a screw is a quarter pitch");
  near(at({ kind: "fixed", home: 1 }, [100, 0, 0]), [100, 0, 0], "a fixed joint has no free degree");
  assert.match(solveOne({ kind: "screw", home: 1 }).refused?.message ?? "", /"j" is a screw with no pitch/);
  assert.match(solveOne({ kind: "revolute", home: 2, limits: [-1, 1] }).refused?.message ?? "", /"j" has its home 2 outside its limits/);
});

test("an over-constrained chain is refused, the document unchanged, and the refusal names the joint", () => {
  const shoulder = { id: "shoulder", kind: "revolute", a: "link1", b: "base", anchor: [0, 0, 0] };
  const cases = [
    { joints: [shoulder, { id: "brace", kind: "fixed", a: "link1", b: "link2", anchor: [0, 0, 0] }], joint: "brace", says: /already places it/ },
    {
      joints: [
        { id: "j1", kind: "revolute", a: "link1", b: "link2", anchor: [0, 0, 0] },
        { id: "j2", kind: "revolute", a: "link2", b: "link1", anchor: [0, 0, 0] },
      ],
      joint: "j1",
      says: /closed loop: "j1" → "j2" → "j1"/,
    },
    { joints: [{ ...shoulder, a: "base", b: "base" }], joint: "shoulder", says: /relative to itself/ },
  ];
  for (const c of cases) {
    const doc = armDocument(c.joints);
    const r = solveAssembly(doc, { bodies: BODIES });
    assert.equal(r.refused?.joint, c.joint, JSON.stringify(r.refused));
    assert.match(r.refused.message, c.says);
    assert.equal(r.doc, doc, "nothing is placed");
  }
  // A mate on the body a joint moves: two answers for one pose.
  const part = (id: string, position: V3) => ({ id, name: id, type: "externalPart", importer: "3d", placement: { position, quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" });
  const doc = armDocument([{ ...shoulder, a: "p2", b: "p1" }]);
  const parts = {
    ...doc,
    features: { ...doc.features, p1: part("p1", [0, 0, 0]), p2: part("p2", [5, 0, 0]) },
    assembly: { mates: [{ id: "m", kind: "coincident", a: "p1", b: "p2", axis: "Z" }] },
  };
  const r = solveAssembly(parts);
  assert.equal(r.refused?.joint, "shoulder");
  assert.match(r.refused.message, /mate "m" also moves it/);
});

test("a joint between linked parts moves the part's placement, and mates and joints solve together", () => {
  const part = (id: string, position: V3) => ({ id, name: id, type: "externalPart", importer: "3d", placement: { position, quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" });
  const doc = newDocument("Parts");
  const withParts = {
    ...doc,
    features: { ...doc.features, frame: part("frame", [0, 0, 0]), carriage: part("carriage", [3, 4, 50]), arm: part("arm", [9, 9, 9]) },
    assembly: { mates: [{ id: "seat", kind: "offset", a: "frame", b: "carriage", axis: "Z", offset: 20 }] },
    // The arm hangs off the carriage: wherever the mate puts the carriage, the joint puts the arm.
    dynamics: { joints: [{ id: "hang", kind: "prismatic", a: "arm", b: "carriage", anchor: [0, 0, 0], axis: [1, 0, 0], home: 15 }] },
  };
  const { doc: out, refused, unsatisfied } = solveAssembly(withParts, { iterations: 200 });
  assert.equal(refused, undefined);
  assert.deepEqual(unsatisfied, []);
  const carriage = out.features.carriage.placement.position;
  const arm = out.features.arm.placement.position;
  assert.ok(Math.abs(carriage[2] - 20) < 1e-3, `the mate seats the carriage at z 20: ${carriage}`);
  near(arm, [carriage[0] + 15, carriage[1], carriage[2]], "the arm sits 15 mm along the joint's axis from the carriage");
});
