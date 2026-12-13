// A DOCUMENT'S STATES OF MOTION (dynamics.states, compile.ts compileStates, live-world.ts `setState`): a state's tracks pull
// its features' rigid bodies along their paths with the force drag's spring; the live world starts in the document's
// state, setState moves it to another from wherever its bodies are, a person's stronger drag overpowers a
// track and, let go, the body goes back to it; a track of a feature that is not a rigid body is said, never dropped.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/sim/states.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import RAPIER from "@dimforge/rapier3d-compat";
import { compileStates, documentToSimScene, type BodyGeom, type SimTrackCommand } from "./compile";
import type { DynamicsState } from "@commandagi/3d-core/dynamics";
import { hostPort } from "@commandagi/adapters/sim-host.js";
import { LiveSim, type LiveWorld } from "./live-world";
import * as designScene from "./design-scene";
import { EngineWorld, ensureRapier } from "./engine-world";

await ensureRapier();

/** A 100 mm cube centred at `c` (mm), as the rebuild hands a body to the compiler. */
function cube(id: string, c: [number, number, number]): BodyGeom {
  const v: number[] = [];
  for (const x of [-50, 50]) for (const y of [-50, 50]) for (const z of [-50, 50]) v.push(c[0] + x, c[1] + y, c[2] + z);
  const faces = [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3];
  return { featureId: id, bodyId: id, center: c, radius: 87, vertices: new Float32Array(v), indices: new Uint32Array(faces), isMesh: false };
}

/** A carriage that moves between two stations, in zero gravity so only its track moves it. */
function carriage(state?: string) {
  const features = { carriage: { id: "carriage", type: "box" }, frame: { id: "frame", type: "box" } };
  const doc = {
    name: "stations", features, order: ["carriage", "frame"],
    environment: { gravityMps2: [0, 0, 0] },
    dynamics: {
      activation: { rigid: "always" },
      bindings: [{ feature: "carriage", solver: "rigid" }, { feature: "frame", solver: "rigid", fixed: true }],
      states: {
        home: { tracks: [{ feature: "carriage", path: [{ at: 0.5, by: [0, 0, 0] }] }] },
        dock: { tracks: [{ feature: "carriage", path: [{ at: 1, by: [600, 0, 0] }] }] },
        lift: { tracks: [{ feature: "frame", path: [{ at: 1, by: [0, 0, 300] }] }] },
      },
      ...(state ? { state } : {}),
    },
  };
  return documentToSimScene(doc as never, [cube("carriage", [0, 0, 500]), cube("frame", [0, 0, -500])], { phase: "simulation" });
}
const xOf = (w: EngineWorld) => w.engine.bodies.get(w.compiled.bodies.find((b) => b.featureId === "carriage")!.sceneId)!.rb.translation().x;

test("a document's states compile to the engine's tracks, in metres, on each feature's body; a track of a fixed body is said", () => {
  const c = carriage("home");
  assert.deepEqual(Object.keys(c.states ?? {}), ["home", "dock", "lift"]);
  const [dock] = c.states!.dock! as SimTrackCommand[];
  assert.equal(dock!.verb, "track");
  assert.deepEqual(dock!.path[0]!.to, [0.6, 0, 0.5], "by 600 mm from its rest centre (0, 0, 500 mm), in metres");
  assert.equal(c.state, "home");
  assert.equal(c.states!.lift!.length, 0, "the frame is fixed: no track for it");
  assert.ok(c.unmapped.some((u) => /state lift: frame is not a dynamic rigid body/.test(u)), c.unmapped.join(" / "));
});

test("the engine world moves between states from wherever the body is, and a stronger drag overpowers the track", () => {
  const w = new EngineWorld(carriage());
  try {
    w.setState("dock");
    for (let i = 0; i < 240 * 1.5; i++) w.engine.step();
    assert.ok(Math.abs(xOf(w) - 0.6) < 0.03, `at the dock: x = ${xOf(w).toFixed(3)} m`);
    w.setState("home");
    assert.equal(w.engine.tracks.size, 1, "the dock's track ended; home's began");
    for (let i = 0; i < 60; i++) w.engine.step();
    const half = xOf(w);
    assert.ok(half > 0.05 && half < 0.6, `on its way home from where it was: x = ${half.toFixed(3)} m`);
    for (let i = 0; i < 240; i++) w.engine.step();
    assert.ok(Math.abs(xOf(w)) < 0.03, `home: x = ${xOf(w).toFixed(3)} m`);
    w.engine.apply({ verb: "grab", body: w.compiled.bodies.find((b) => b.featureId === "carriage")!.sceneId, local: [0, 0, 0], target: [-0.5, 0, 0.5], stiffness: 20000, max_force: 500 });
    for (let i = 0; i < 480; i++) w.engine.step();
    assert.ok(xOf(w) < -0.3, `the stiffer drag wins (two springs balance where their stiffnesses say): x = ${xOf(w).toFixed(3)} m`);
    w.engine.apply({ verb: "release" });
    for (let i = 0; i < 720; i++) w.engine.step();
    assert.ok(Math.abs(xOf(w)) < 0.05, `let go, home again: x = ${xOf(w).toFixed(3)} m`);
    assert.throws(() => w.setState("nowhere"), /no state nowhere/);
  } finally { w.engine.dispose(); }
});

test("the live world starts in the document's state, and setState moves it to another, kept through a rebuild", async () => {
  // The viewport's own session on the real host, in this thread; the world's source compiles to the carriage scene.
  const port = hostPort({ importModule: async (url) => (url === "rapier" ? { default: RAPIER } : { ...designScene, keptStore: () => null, compile: (name: string) => carriage(name) }) });
  const live = LiveSim.start(() => port)!;
  const stated: (string | null)[] = [];
  live.onStated = (name) => void stated.push(name);
  const build = () => new Promise<LiveWorld>((resolve) => { let w: LiveWorld; live.build("home" as never, false, (world) => { w = world; }, () => resolve(w)); });
  const settled = () => new Promise((r) => setTimeout(r, 20));
  try {
    const first = await build();
    await settled();
    assert.deepEqual(stated, ["home"], "it starts in the document's state");
    assert.equal(first.state, "home");
    live.setState("dock");
    assert.deepEqual(stated, ["home", "dock"]);
    await build();
    await settled();
    assert.deepEqual(stated.at(-1), "dock", "a rebuild after an edit keeps the state the viewport chose");
    live.setState(null);
    assert.equal(stated.at(-1), null, "no state: no track pulls");
    await settled();
    assert.equal(port.host.state().steps >= 0, true);
    assert.equal(first.error, null);
  } finally {
    live.terminate();
  }
});

test("bodies of one group are one rigid body that a group's track moves, each drawn where the group puts it; contacts: false rides through a wall", () => {
  const features = { a: { id: "a", type: "box" }, b: { id: "b", type: "box" }, wall: { id: "wall", type: "box" } };
  const doc = (contacts: boolean) => ({
    name: "group", features, order: ["a", "b", "wall"], environment: { gravityMps2: [0, 0, 0] },
    dynamics: {
      activation: { rigid: "always" },
      bindings: [{ feature: "a", solver: "rigid", group: "head", contacts }, { feature: "b", solver: "rigid", group: "head", contacts }, { feature: "wall", solver: "rigid", fixed: true }],
      states: { go: { tracks: [{ feature: "head", path: [{ at: 1, by: [800, 0, 0] }] }] } },
      state: "go",
    },
  });
  const geoms = () => [cube("a", [0, 0, 0]), cube("b", [0, 0, 200]), cube("wall", [400, 0, 100])];
  const c = documentToSimScene(doc(false) as never, geoms(), { phase: "simulation" });
  assert.equal((c.scene.bodies as { id: string }[]).filter((b) => b.id.startsWith("group-")).length, 1, "the two bodies are one rigid body");
  assert.equal(c.bodies.filter((m) => m.sceneId === "group-head").length, 2, "each member names it");
  assert.equal(c.states!.go!.length, 1, "the group's track");
  const w = new EngineWorld(c);
  try {
    w.setState("go");
    for (let i = 0; i < 240 * 2; i++) w.engine.step();
    const f = w.frame();
    assert.ok(Math.abs(f.rigid.a!.dp[0] - 800) < 30 && Math.abs(f.rigid.b!.dp[0] - 800) < 30, `both members moved 800 mm through the wall: ${f.rigid.a!.dp[0].toFixed(0)}, ${f.rigid.b!.dp[0].toFixed(0)}`);
    assert.ok(Math.abs(f.rigid.a!.dp[2]) < 5 && Math.abs(f.rigid.b!.dp[2]) < 5, "they keep their places in the group");
  } finally { w.engine.dispose(); }
  const solid = new EngineWorld(documentToSimScene(doc(true) as never, geoms(), { phase: "simulation" }));
  try {
    solid.setState("go");
    for (let i = 0; i < 240 * 2; i++) solid.engine.step();
    assert.ok(solid.frame().rigid.a!.dp[0] < 400, `with contacts the wall stops the group: ${solid.frame().rigid.a!.dp[0].toFixed(0)} mm`);
  } finally { solid.engine.dispose(); }
});

test("a binding that ends in * binds the bodies whose ids start with it, the longest first, after a body's or a feature's own", () => {
  const features = { "arm/beam_a": { id: "arm/beam_a", type: "box" }, "arm/beam_b": { id: "arm/beam_b", type: "box" }, "arm/rail": { id: "arm/rail", type: "box" }, sheet: { id: "sheet", type: "box" } };
  const doc = {
    name: "glob", features, order: Object.keys(features), environment: { gravityMps2: [0, 0, -9.81] },
    dynamics: { activation: { rigid: "always" }, bindings: [{ feature: "*", solver: "rigid", fixed: true }, { feature: "arm/beam*", solver: "rigid", group: "beam", contacts: false }, { feature: "sheet", solver: "rigid", mass: 2 }] },
  };
  const c = documentToSimScene(doc as never, [cube("arm/beam_a", [0, 0, 0]), cube("arm/beam_b", [200, 0, 0]), cube("arm/rail", [0, 300, 0]), cube("sheet", [0, 600, 0])], { phase: "simulation" });
  const body = (id: string) => (c.scene.bodies as { id: string; type?: string; mass?: number; sensor?: boolean }[]).find((b) => b.id === c.bodies.find((m) => m.bodyId === id)!.sceneId)!;
  assert.equal(body("arm/rail").type, "fixed", "* holds what nothing else binds");
  assert.equal(body("arm/beam_a"), body("arm/beam_b"), "the longer arm/beam* makes the beams one group");
  assert.equal(body("arm/beam_a").sensor, true);
  assert.notEqual(body("sheet").type, "fixed", "a feature's own binding comes before *");
});

test("a body that takes no contacts is given no collider of its own, so no decomposition is made of it", () => {
  const features = { part: { id: "part", type: "box" } };
  const doc = { name: "cheap", features, order: ["part"], dynamics: { activation: { rigid: "always" }, bindings: [{ feature: "part", solver: "rigid", fixed: true, contacts: false }] } };
  const c = documentToSimScene(doc as never, [cube("part", [0, 0, 0])], { phase: "simulation" });
  const b = (c.scene.bodies as { id: string; shape: { type: string }; sensor?: boolean; type?: string }[]).find((x) => x.id === c.bodies[0]!.sceneId)!;
  assert.deepEqual([b.shape.type, b.sensor, b.type], ["sphere", true, "fixed"]);
});

test("a state's track of a robot names its joint targets: it drives the robot a scene places, and is said where the scene places none", () => {
  const states: Record<string, DynamicsState> = { pick: { tracks: [{ robot: "irb", path: [{ at: 1, targets: { rax_1: 0.5, rax_2: 0.2 } }, { at: 2, targets: { rax_1: -0.5 } }] }] } };
  const unmapped: string[] = [];
  assert.deepEqual(compileStates(states, [], unmapped).pick, [], "no robot irb in the scene: no track");
  assert.ok(unmapped.some((u) => /state pick: robot irb is not placed in this document's simulation/.test(u)), unmapped.join(" / "));
  const placed = compileStates(states, [], [], new Set(), new Set(["irb"])).pick!;
  assert.deepEqual(placed, [{ verb: "track", id: "pick:irb", robot: "irb", path: [{ at: 1, targets: { rax_1: 0.5, rax_2: 0.2 } }, { at: 2, targets: { rax_1: -0.5 } }] }]);
});

test("a robot track that names a <unit> places the unit's definition in the simulation, where the unit stands, from the track's first targets", () => {
  const device = "cloud://home/user-commandagi/global/devices/abb-irb-120/definition.tsx";
  const start = { rax_1: 0, rax_2: 0, rax_3: 0, rax_4: 0, rax_5: 0.5236, rax_6: 0 };
  const states: Record<string, DynamicsState> = {
    other: { tracks: [{ robot: "irb", path: [{ at: 0, targets: { ...start, rax_1: 1 } }] }] },
    pick: { tracks: [{ robot: "irb", path: [{ at: 0, targets: start }, { at: 1, targets: { ...start, rax_1: 0.5 } }] }, { robot: "tilted", path: [{ at: 0, targets: start }] }, { robot: "bare", path: [{ at: 0 }] }, { robot: "cube", path: [{ at: 0, targets: start }] }] },
  };
  const placements = [
    { id: "irb", name: "IRB 120", device, position: [400, -200, 50], rotation: 1.5 },
    { id: "tilted", name: "tilted", device, position: [0, 0, 0], rotation: 0, tilt_deg: 10 },
    { id: "bare", name: "bare", device, position: [0, 0, 0], rotation: 0 },
    { id: "cube", name: "cube", device, position: [0, 0, 0], rotation: 0 },
  ];
  const doc = { name: "cell", features: {}, order: [], placements, scene: { bodies: [{ id: "cube", shape: { type: "box", hx: 0.01, hy: 0.01, hz: 0.01 }, at: [0, 0, 0.5], mass: 0.1 }] }, dynamics: { state: "pick", states } };
  const c = documentToSimScene(doc as never, [], { phase: "simulation" });
  const robots = (c.scene as { robots?: unknown[] }).robots;
  assert.deepEqual(robots, [
    { id: "irb", device, at: [0.4, -0.2, 0.05], yaw: 1.5, joints: start },
    { id: "tilted", device, at: [0, 0, 0], tilt: (10 * Math.PI) / 180, joints: start },
  ], "the starting state's track gives the starting angles; a tilted unit's robot is tilted as the unit");
  assert.deepEqual(c.states?.pick?.map((x) => (x as { robot?: string }).robot), ["irb", "tilted"]);
  for (const why of [/unit bare: the first waypoint of its track of state pick gives no joint targets/, /unit cube: the scene already has an element of that id/])
    assert.ok(c.unmapped.some((u) => why.test(u)), `${why} in ${c.unmapped.join(" / ")}`);
  const declared = documentToSimScene({ ...doc, scene: { robots: [{ id: "irb", device, at: [0, 0, 0], joints: start }] } } as never, [], { phase: "simulation" });
  assert.deepEqual(((declared.scene as { robots?: { id: string; at: number[] }[] }).robots ?? []).filter((r) => r.id === "irb").map((r) => r.at), [[0, 0, 0]], "a robot the scene declares with the unit's id is that unit: not placed twice");
});

test("a group of more members than a body has hull pieces (64) builds: contactless, one hull; with contacts, at most 64", () => {
  const ids = Array.from({ length: 70 }, (_, i) => `m${i}`);
  const features = Object.fromEntries(ids.map((id) => [id, { id, type: "box" }]));
  const doc = (contacts: boolean) => ({ name: "many", features, order: ids, dynamics: { activation: { rigid: "always" }, bindings: [{ feature: "m*", solver: "rigid", group: "all", contacts }] } });
  for (const contacts of [false, true]) {
    const c = documentToSimScene(doc(contacts) as never, ids.map((id, i) => cube(id, [i * 120, 0, 0])), { phase: "simulation" });
    const g = (c.scene.bodies as { id: string; shape: { type: string; pieces?: unknown[] } }[]).find((b) => b.id === "group-all")!;
    assert.ok(g.shape.pieces!.length >= 1 && g.shape.pieces!.length <= 64, `${g.shape.pieces!.length} pieces`);
    if (!contacts) assert.equal(g.shape.pieces!.length, 1);
    const w = new EngineWorld(c);
    w.engine.dispose();
  }
});
