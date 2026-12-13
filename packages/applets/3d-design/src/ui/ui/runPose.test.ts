import { test } from "node:test";
import assert from "node:assert/strict";
import { simEncoding } from "../../../../../domain/world/sim.js";
import { runPoseAt, type RunDesign } from "./runPose";
import { parseSimCommands, simSeconds } from "./simCommands";

// The layout is the one a launch records (world/sim.js simLayout), so a change to the stream's columns fails here.
const scene = { name: "rest", hz: 240, bodies: [{ id: "ground" }, { id: "jaw" }, { id: "stray" }] };
const fields: string[] = simEncoding(scene).fields;
/** A design of rigid bodies only, its scene ids to its bodies, each centred at the origin. */
const rigidOnly = (ids: Record<string, string>): RunDesign => ({
  bodies: Object.fromEntries(Object.entries(ids).map(([scene, bodyId]) => [scene, { bodyId, kind: "rigid" as const, center: [0, 0, 0] as [number, number, number] }])),
});
const row = (t: number, at: Record<string, number[]>) => {
  const f = new Array<number>(fields.length).fill(0);
  f[0] = t;
  for (const id of ["ground", "jaw", "stray"]) f[fields.indexOf(`body.${id}.qw`)] = 1;
  for (const [id, [x, y, z, qz, qw]] of Object.entries(at)) {
    f[fields.indexOf(`body.${id}.x`)] = x!;
    f[fields.indexOf(`body.${id}.y`)] = y!;
    f[fields.indexOf(`body.${id}.z`)] = z!;
    f[fields.indexOf(`body.${id}.qz`)] = qz!;
    f[fields.indexOf(`body.${id}.qw`)] = qw!;
  }
  return f;
};

test("a frame of a run poses each body by its movement since the first frame, in mm", () => {
  const frames = [
    row(0, { jaw: [0.5, 0, 1, 0, 1], stray: [2, 2, 2, 0, 1] }),
    row(1, { jaw: [0.5, 0, 0.75, 0.7071, 0.7071], stray: [2, 2, 2, 0, 1] }),
  ];
  const idOf = rigidOnly({ jaw: "body-jaw" });
  const first = runPoseAt(fields, frames, 0, idOf);
  assert.deepEqual(first.pose, [{ bodyId: "body-jaw", position: [0, 0, 0], quaternion: [0, 0, 0, 1] }]);
  const last = runPoseAt(fields, frames, 1, idOf);
  assert.equal(last.t, 1);
  assert.equal(last.pose.length, 1);
  assert.equal(last.pose[0]!.bodyId, "body-jaw");
  assert.ok(Math.abs(last.pose[0]!.position[2] + 250) < 1e-9, "a fall of 0.25 m is -250 mm");
  assert.deepEqual(last.pose[0]!.quaternion, [0, 0, 0.7071, 0.7071]);
  // The bodies the design has no body for are named, never dropped silently.
  assert.deepEqual(last.unmapped.sort(), ["ground", "stray"]);
});

test("a frame index outside the run is held at its ends", () => {
  const frames = [row(0, { jaw: [0, 0, 1, 0, 1] }), row(2, { jaw: [0, 0, 0.5, 0, 1] })];
  const idOf = rigidOnly({ jaw: "j" });
  assert.equal(runPoseAt(fields, frames, 99, idOf).t, 2);
  assert.equal(runPoseAt(fields, frames, -3, idOf).t, 0);
  assert.deepEqual(runPoseAt(fields, [], 0, idOf), { pose: [], unmapped: [], t: 0, joints: [] });
});

test("the frames the real engine records pose a falling body down and a command takes effect", async () => {
  const { SimEngine } = await import("../../../../../runtime/adapters/sim-engine.js");
  const RAPIER = (await import("@dimforge/rapier3d-compat")).default as unknown as { init(): Promise<void> };
  await RAPIER.init();
  const live = {
    name: "fall",
    hz: 240,
    record_hz: 30,
    gravity: [0, 0, -9.81],
    bodies: [{ id: "ball", shape: { type: "sphere", r: 0.1 }, at: [0, 0, 2], mass: 1 }],
  };
  const engine = new SimEngine(live, { rapier: RAPIER });
  const recorded = [Array.from(engine.frame() as ArrayLike<number>)];
  for (const f of engine.run(120, { record: true }) as ArrayLike<number>[]) recorded.push(Array.from(f));
  assert.throws(() => engine.apply({ verb: "motor", constraint: "none", target: 0 } as never), /no constraint none/, "a refused command says why");
  const layout = (simEncoding(live) as { fields: string[] }).fields;
  const last = runPoseAt(layout, recorded, recorded.length - 1, rigidOnly({ ball: "ball-body" }));
  assert.equal(last.pose[0]!.bodyId, "ball-body");
  // Half a second of free fall: 0.5 g t^2 = 1.226 m.
  assert.ok(Math.abs(last.pose[0]!.position[2] + 1226) < 60, `fell ${last.pose[0]!.position[2]} mm`);
  assert.ok(last.t > 0.45 && last.t < 0.55, `the last frame is at ${last.t} s`);
});

test("the commands setting reads one JSON object per line, in time order, and names the lines it cannot read", () => {
  const { commands, problems } = parseSimCommands([
    '{"at": 2, "verb": "release"}',
    '{"at": 0.5, "verb": "motor", "constraint": "hinge", "target": 0.4}',
    "",
    "not json",
    '{"verb": "grab"}',
    '{"at": 1, "verb": 4}',
    "[1]",
  ]);
  assert.deepEqual(commands.map((c) => c.verb), ["motor", "release"]);
  assert.deepEqual(problems.map((p) => p.split(":")[0]), ["4", "5", "6", "7"]);
  assert.deepEqual(parseSimCommands(undefined), { commands: [], problems: [] });
});

test("the simulation length stays inside the setting's bounds", () => {
  assert.equal(simSeconds(5, 2), 5);
  assert.equal(simSeconds("x", 2), 2);
  assert.equal(simSeconds(0, 2), 0.1);
  assert.equal(simSeconds(1e9, 2), 120);
});

// ── a two-joint arm and a soft body, replayed from the frames the real engine records ─────────────────────────────
async function engineOf(scene: Record<string, unknown> & { name: string; hz: number }) {
  const { SimEngine } = await import("../../../../../runtime/adapters/sim-engine.js");
  const RAPIER = (await import("@dimforge/rapier3d-compat")).default as unknown as { init(): Promise<void> };
  await RAPIER.init();
  return new SimEngine(scene, { rapier: RAPIER }) as unknown as {
    frame(): ArrayLike<number>;
    run(n: number, o: { record: true }): ArrayLike<number>[];
    apply(c: Record<string, unknown>): unknown;
  };
}
type V3 = [number, number, number];
type Quat = [number, number, number, number];
const turnZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];
const rotZ = (a: number, [x, y, z]: V3): V3 => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), z];
const sameTurn = (got: Quat, want: Quat, within = 1e-6) => Math.abs(got.reduce((s, c, i) => s + c * want[i]!, 0)) > 1 - within;

test("a run of a two-joint arm poses each link from the joints' recorded values, where the engine put it, at three times", async () => {
  const { documentToSimScene } = await import("../../sim/compile");
  const { newDocument } = await import("@commandagi/3d-core/document");
  // A base on the ground, a shoulder turning link1 about Z on it, an elbow turning link2 about Z at link1's tip.
  const box = (id: string, center: V3, size: V3) => ({ id, name: id, type: "box", center, size, operation: "new" });
  const parts = { base: box("base", [0, 0, 10], [40, 40, 20]), link1: box("link1", [50, 0, 26], [100, 10, 10]), link2: box("link2", [150, 0, 26], [100, 10, 10]) };
  const servo = (target: number) => ({ mode: "position", target, gain: 2 });
  const blank = newDocument("Arm");
  const doc = {
    ...blank,
    features: { ...blank.features, ...parts },
    dynamics: {
      bindings: [{ feature: "base", solver: "rigid", fixed: true }],
      joints: [
        { id: "shoulder", kind: "revolute", a: "link1", b: "base", anchor: [0, 0, 26], axis: [0, 0, 1], limits: [-2, 2], actuator: servo(0.6) },
        { id: "elbow", kind: "revolute", a: "link2", b: "link1", anchor: [100, 0, 26], axis: [0, 0, 1], actuator: servo(-0.9) },
      ],
    },
  } as never;
  const geoms = Object.values(parts).map((p) => ({ featureId: p.id, bodyId: p.id, center: p.center as V3, radius: 60, isMesh: false, shape: { type: "box" as const, half: p.size.map((x) => x / 2) as V3 } }));
  const compiled = documentToSimScene(doc, geoms);
  const engine = await engineOf({ ...compiled.scene, gravity: [0, 0, 0] });
  const frames: number[][] = [Array.from(engine.frame())];
  const step = (n: number) => frames.push(...engine.run(n, { record: true }).map((f) => Array.from(f)));
  step(240);
  // At 1 s the shoulder is told to turn the other way.
  const shoulder = compiled.joints.find((j) => j.jointId === "shoulder")!.sceneId;
  engine.apply({ verb: "motor", constraint: shoulder, target: -0.4 });
  step(240);
  const layout: string[] = simEncoding(compiled.scene).fields;
  const design: RunDesign = {
    bodies: Object.fromEntries(compiled.bodies.map((b) => [b.sceneId, { bodyId: b.bodyId, kind: b.kind, center: b.center }])),
    joints: Object.fromEntries(compiled.joints.map((j) => [j.sceneId, { jointId: j.jointId, bodyId: j.bodyId, ...(j.relativeTo ? { relativeTo: j.relativeTo } : {}) }])),
    doc,
    assembly: Object.values(parts).map((p) => ({ id: p.id, featureIds: [p.id], centre: p.center as V3 })),
  };
  const sceneOf = (bodyId: string) => compiled.bodies.find((b) => b.bodyId === bodyId)!.sceneId;
  const col = (name: string) => layout.indexOf(name);
  for (const t of [0, 0.9, 1.9]) {
    const index = frames.findIndex((f) => f[0]! >= t - 1e-9);
    const { pose, refused, joints } = runPoseAt(layout, frames, index, design);
    assert.equal(refused, undefined);
    const f = frames[index]!;
    // The joints' values as the frame recorded them: each servo near its target once it has had time to settle.
    const [q1, q2] = compiled.joints.map((j) => f[col(`joint.${j.sceneId}.q`)]!);
    assert.deepEqual(joints, [{ jointId: "shoulder", value: q1, unit: "rad" }, { jointId: "elbow", value: q2, unit: "rad" }], "the replay says each joint's value");
    if (t === 0) assert.deepEqual([q1, q2], [0, 0], "the joints start at home");
    if (t === 0.9) assert.ok(Math.abs(q1! - 0.6) < 0.05 && Math.abs(q2! + 0.9) < 0.05, `held at 0.6 and -0.9: ${q1}, ${q2}`);
    if (t === 1.9) assert.ok(Math.abs(q1! + 0.4) < 0.05 && Math.abs(q2! + 0.9) < 0.05, `the command turned the shoulder to -0.4: ${q1}, ${q2}`);
    const by = new Map(pose.map((p) => [p.bodyId, p]));
    // The base is fixed: the run records it once, not per frame, so it is not posed and stays where it is drawn.
    assert.equal(by.get("base"), undefined, "the base stays where it is drawn");
    // Each link where the joint values place it: link1 turned q1 about the shoulder, link2 q1 + q2 about the elbow.
    const elbow = rotZ(q1!, [100, 0, 0]);
    const reach = rotZ(q1! + q2!, [50, 0, 0]);
    const want: Record<string, { centre: V3; turn: number; drawn: V3 }> = {
      link1: { centre: rotZ(q1!, [50, 0, 0]), turn: q1!, drawn: [50, 0, 0] },
      link2: { centre: [elbow[0] + reach[0], elbow[1] + reach[1], 0], turn: q1! + q2!, drawn: [150, 0, 0] },
    };
    for (const [id, w] of Object.entries(want)) {
      const p = by.get(id)!;
      const at = p.position.map((d, i) => d + w.drawn[i]!);
      assert.ok(at.every((c, i) => Math.abs(c - w.centre[i]!) < 1e-6), `${id} at ${t} s stands at ${at}, the joints say ${w.centre}`);
      assert.ok(sameTurn(p.quaternion, turnZ(w.turn)), `${id} at ${t} s is turned ${p.quaternion}`);
      // The same place the engine's own columns put the body (to within the joints' play).
      const s = sceneOf(id), x = ["x", "y", "z"].map((k) => (f[col(`body.${s}.${k}`)]! - frames[0]![col(`body.${s}.${k}`)]!) * 1000);
      assert.ok(x.every((c, i) => Math.abs(c - p.position[i]!) < 0.5), `${id} at ${t} s: the engine moved it ${x}, the replay ${p.position}`);
      const q = ["qx", "qy", "qz", "qw"].map((k) => f[col(`body.${s}.${k}`)]!) as Quat;
      assert.ok(sameTurn(p.quaternion, q, 1e-4), `${id} at ${t} s: the engine turned it ${q}, the replay ${p.quaternion}`);
    }
  }
});

test("a soft body's vertices are posed from the particles a run recorded", async () => {
  const points: V3[] = [];
  for (const x of [0, 0.02]) for (const y of [0, 0.02]) for (const z of [0.5, 0.52]) points.push([x, y, z]);
  const scene = { name: "jelly", hz: 240, record_hz: 30, gravity: [0, 0, -9.81], particles: [{ id: "jelly", kind: "soft", radius: 0.004, init: { points } }] };
  const engine = await engineOf(scene);
  const frames: number[][] = [Array.from(engine.frame()), ...engine.run(60, { record: true }).map((f) => Array.from(f))];
  const vertices = points.flat().map((c) => c * 1000);
  const design: RunDesign = { bodies: { jelly: { bodyId: "jelly-body", kind: "soft", center: [10, 10, 510], vertices } } };
  const layout: string[] = simEncoding(scene).fields;
  const { pose, unmapped } = runPoseAt(layout, frames, frames.length - 1, design);
  assert.deepEqual(unmapped, []);
  assert.equal(pose[0]!.bodyId, "jelly-body");
  const pts = pose[0]!.points!;
  assert.equal(pts.length, vertices.length, "one position per vertex, in the mesh's order");
  // A quarter second of fall: about 0.5 g t^2 = 306 mm, every vertex.
  for (let i = 0; i < points.length; i++) assert.ok(Math.abs(pts[3 * i + 2]! - vertices[3 * i + 2]! + 306) < 40, `vertex ${i} fell ${vertices[3 * i + 2]! - pts[3 * i + 2]!} mm`);
  assert.deepEqual(Array.from(runPoseAt(layout, frames, 0, design).pose[0]!.points!), vertices.map((v) => Math.fround(v)), "the first frame is the mesh at rest");
});

/**
 * A bar jointed to a fixed post at the post's side, run in the real engine and replayed at three times: at each the
 * replay must put the bar where the engine did. The two stand 200 mm up, so the bar (its far end 120 mm from the joint)
 * swings clear of the floor the compiler adds at z = 0. → the turn the joint's value reached, and the run.
 */
async function barRun(joint: Record<string, unknown>, tune: (scene: Record<string, unknown> & { name: string; hz: number }) => void = () => {}) {
  const { documentToSimScene } = await import("../../sim/compile");
  const { newDocument } = await import("@commandagi/3d-core/document");
  const box = (id: string, center: V3, size: V3) => ({ id, name: id, type: "box", center, size, operation: "new" });
  const parts = { post: box("post", [0, 0, 200], [20, 20, 20]), bar: box("bar", [80, 0, 200], [100, 10, 10]) };
  const blank = newDocument("Pendulum");
  const doc = {
    ...blank,
    features: { ...blank.features, ...parts },
    dynamics: {
      bindings: [{ feature: "post", solver: "rigid", fixed: true }],
      joints: [{ id: "j", a: "bar", b: "post", anchor: [10, 0, 200], ...joint }],
    },
  } as never;
  const geoms = Object.values(parts).map((p) => ({ featureId: p.id, bodyId: p.id, center: p.center as V3, radius: 60, isMesh: false, shape: { type: "box" as const, half: p.size.map((x) => x / 2) as V3 } }));
  const compiled = documentToSimScene(doc, geoms);
  const scene = { ...compiled.scene, gravity: [0, 0, -9.81] } as Record<string, unknown> & { name: string; hz: number };
  tune(scene);
  const engine = await engineOf(scene);
  const frames: number[][] = [Array.from(engine.frame())];
  frames.push(...engine.run(480, { record: true }).map((f) => Array.from(f)));
  const layout: string[] = simEncoding(scene).fields;
  const design: RunDesign = {
    bodies: Object.fromEntries(compiled.bodies.map((b) => [b.sceneId, { bodyId: b.bodyId, kind: b.kind, center: b.center }])),
    joints: Object.fromEntries(compiled.joints.map((j) => [j.sceneId, { jointId: j.jointId, bodyId: j.bodyId, ...(j.relativeTo ? { relativeTo: j.relativeTo } : {}) }])),
    doc,
    assembly: [],
  };
  const col = (name: string) => layout.indexOf(name);
  const barScene = compiled.bodies.find((b) => b.bodyId === "bar")!.sceneId, jointScene = compiled.joints[0]!.sceneId;
  let turned = 0;
  for (const t of [0, 0.5, 1.5]) {
    const index = frames.findIndex((f) => f[0]! >= t - 1e-9);
    const f = frames[index]!;
    const { pose, joints } = runPoseAt(layout, frames, index, design);
    const bar = pose.find((p) => p.bodyId === "bar")!;
    const x = ["x", "y", "z"].map((k) => (f[col(`body.${barScene}.${k}`)]! - frames[0]![col(`body.${barScene}.${k}`)]!) * 1000);
    assert.ok(x.every((c, i) => Math.abs(c - bar.position[i]!) < 1), `bar at ${t} s: the engine moved it ${x}, the replay ${bar.position}`);
    const e = ["qx", "qy", "qz", "qw"].map((k) => f[col(`body.${barScene}.${k}`)]!) as Quat;
    assert.ok(sameTurn(bar.quaternion, e, 1e-4), `bar at ${t} s: the engine turned it ${e}, the replay ${bar.quaternion}`);
    if (t === 0) assert.deepEqual(bar.quaternion, [0, 0, 0, 1]);
    assert.equal(joints.length, 1);
    turned = Math.max(turned, Math.abs(joints[0]!.value));
  }
  return { turned, frames, col, jointScene, barScene, pose: (index: number) => runPoseAt(layout, frames, index, design) };
}

test("a run of a spherical joint and a granular body poses the swinging link and draws the grains, at three times", async () => {
  // A ball joint at the side of a post; the bar hangs off it sideways and swings down under gravity.
  const grains = { id: "sand", kind: "granular", max: 8, radius: 0.004, record: true, init: { box: [[1, 1, 1], [1.02, 1.02, 1.02]], count: 8 } };
  const r = await barRun({ kind: "spherical" }, (scene) => { scene.particles = [grains]; });
  // Released level, it swings through its lowest point (pi/2) towards level again: it turns more than a radian.
  assert.ok(r.turned > 1, `the bar swung down ${r.turned} rad`);
  let lowest = Infinity;
  for (const t of [0, 0.5, 1.5]) {
    const index = r.frames.findIndex((f) => f[0]! >= t - 1e-9), f = r.frames[index]!;
    const q = ["qx", "qy", "qz", "qw"].map((k) => f[r.col(`joint.${r.jointScene}.${k}`)]!);
    assert.ok(Math.abs(Math.hypot(...q) - 1) < 1e-6, "the joint records a unit rotation");
    const z = Array.from({ length: 8 }, (_, i) => f[r.col(`part.sand.${i}.z`)]! * 1000);
    lowest = Math.min(lowest, ...z);
    assert.equal(f[r.col("part.sand.count")], 8);
  }
  assert.ok(lowest < 1000, `the grains fell from 1020 mm to ${lowest} mm`);
});

test("a universal joint's run swings the bar down about its free bend and passes no twist, and the replay follows it", async () => {
  // The shaft along the bar (X): the bend about Y is free, so the bar swings down as on a ball joint, but a twist
  // about its own length is carried by the shaft and stays out.
  const r = await barRun({ kind: "universal", axis: [1, 0, 0] });
  assert.ok(r.turned > 1, `the bar swung down ${r.turned} rad`);
  for (const f of r.frames) {
    const [qx, , , qw] = ["qx", "qy", "qz", "qw"].map((k) => f[r.col(`body.${r.barScene}.${k}`)]!);
    const twist = 2 * Math.atan2(qx!, qw!);
    assert.ok(Math.abs(twist) < 0.01, `at ${f[0]} s the bar is twisted ${twist} rad about its length`);
  }
});

test("a planar joint's run slides the bar in its plane and turns it about the plane's normal, and the replay follows both", async () => {
  // The plane is XZ (normal Y): the bar falls in it, and spun about Y at the start it turns as it falls.
  const r = await barRun({ kind: "planar", axis: [0, 1, 0] }, (scene) => {
    const bar = (scene.bodies as Record<string, unknown>[]).find((b) => b.id === "bar")!;
    bar.angvel = [0, 2, 0];
  });
  // Before it reaches the floor (the first frame from 0.15 s): it falls 0.5 g t² and turns at 2 rad/s. The anchor, 70 mm
  // from the bar's centre, also swings with the turn (by about 70 sin 0.3 = 21 mm across the fall).
  const end = r.frames.findIndex((f) => f[0]! >= 0.15 - 1e-9), f = r.frames[end]!;
  const slide = ["x", "y", "z"].map((k) => f[r.col(`joint.${r.jointScene}.${k}`)]!), turn = f[r.col(`joint.${r.jointScene}.turn`)]!;
  const t = f[0]!;
  assert.ok(Math.abs(slide[2]! + 0.5 * 9.81 * t * t) < 0.03 && Math.abs(slide[1]!) < 1e-3, `the anchor slid ${slide} m in the plane in ${t} s`);
  assert.ok(Math.abs(Math.abs(turn) - 2 * t) < 0.01, `it turned ${turn} rad about the normal in ${t} s`);
  assert.ok(Math.abs(r.pose(end).joints[0]!.value - turn) < 1e-12, "the joint's value is its turn");
});
