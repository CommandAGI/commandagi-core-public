// THE COMPILE BOUNDARY — the broadphase proxy, and the two fallbacks that used to hide behind it.
//
// `boundingSphere` feeds the `radius` every registry solver (particles, cloth, fluid) tests against. It
// is not a collider, but it decides whether those solvers can see a body at all — which is why a wrong
// value here is invisible in the rigid solver and catastrophic everywhere else.

import { test } from "node:test";
import assert from "node:assert/strict";
import { boundingSphere, documentToSimScene, sceneRobotDevices, weldVertices, type BodyGeom, type SimScene } from "./compile";
import { EngineWorld } from "./engine-world";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import RAPIER from "@dimforge/rapier3d-compat";
import { validateSim } from "@commandagi/world/sim.js";
import { SimEngine } from "@commandagi/adapters/sim-engine.js";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "../ui/model/code-source";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { ExternalPartRef } from "@commandagi/3d-core/types";
import { resolveLinkedModel } from "../ui/model/linkedAsset";
import { rebuild } from "../ui/model/rebuild";
import { renderMeshes } from "../ui/model/render-meshes";
import { parseMaterialsCsv } from "@commandagi/3d-core/engineering";
import { readFileSync } from "node:fs";

test("the bounding sphere is the mesh's own, computed the way three.js computes it", () => {
  // A unit cube from -1 to +1: centre at the origin, radius the corner distance √3. Both numbers come
  // from the geometry, not from this implementation.
  const cube = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1];
  const { center, radius } = boundingSphere(cube);
  assert.deepEqual(center, [0, 0, 0]);
  assert.ok(Math.abs(radius - Math.sqrt(3)) < 1e-12, `expected √3, got ${radius}`);
});

test("an off-centre mesh gets its bounding-BOX centre, not the world origin", () => {
  // The distinction matters for a body 30 m from the origin: centring on the origin would report a 30 m
  // proxy for a 10 cm part, and every solver would think it touches everything.
  const box = [100, 200, 300, 110, 210, 310];
  const { center, radius } = boundingSphere(box);
  assert.deepEqual(center, [105, 205, 305]);
  assert.ok(Math.abs(radius - Math.hypot(5, 5, 5)) < 1e-12);
});

test("a sub-millimetre part gets a sub-millimetre proxy — the 1 mm floor is gone", () => {
  // THE FIRST REMOVED FALLBACK. The radius was `Math.max(…, 1)`, so a 0.4 mm feature reported a proxy
  // LARGER than the feature — the same defect `proxyRadius`'s floor had, and it also made this
  // function's own "mirrors three.js" claim false, since three.js floors nothing.
  const tiny = [-0.2, -0.2, -0.2, 0.2, 0.2, 0.2];
  const { radius } = boundingSphere(tiny);
  const expected = Math.hypot(0.2, 0.2, 0.2); // ≈ 0.346 mm
  assert.ok(Math.abs(radius - expected) < 1e-12, `expected ${expected}, got ${radius}`);
  assert.ok(radius < 1, "a floor of 1 would make this fail — which is the point");
});

test("an EMPTY mesh throws, naming the geometry kernel rather than the symptom", () => {
  // THE SECOND REMOVED FALLBACK, and the one that mattered more: an empty position array returned
  // `radius: 1` at the world ORIGIN. A body whose tessellation failed became a phantom millimetre sphere
  // somewhere else entirely. Downstream it did eventually throw — as "this body has no collider" — which
  // names the symptom two layers away from the cause.
  assert.throws(() => boundingSphere([]), /no vertices/);
  assert.throws(() => boundingSphere([]), /geometry kernel produced nothing/);
  assert.throws(() => boundingSphere(new Float32Array(0)), /no vertices/);
});

test("a single vertex is a legitimate degenerate: a zero-radius sphere at that point", () => {
  // Not an error. One point is a real answer — the proxy is a point — and conflating it with "no
  // geometry" would refuse a valid single-vertex feature.
  const { center, radius } = boundingSphere([7, 8, 9]);
  assert.deepEqual(center, [7, 8, 9]);
  assert.equal(radius, 0);
});

// ── THE ONE FORMAT: a document compiles to a .sim.json scene the one engine runs ─────────────────────

const cube = (c: [number, number, number], h: number): Float32Array => {
  const v: number[] = [];
  for (const x of [-h, h]) for (const y of [-h, h]) for (const z of [-h, h]) v.push(c[0] + x, c[1] + y, c[2] + z);
  return new Float32Array(v);
};
const doc = (extra: Partial<ThreeDDocument> = {}): ThreeDDocument => ({ name: "t", features: {}, order: [], ...extra }) as unknown as ThreeDDocument;
const geom = (id: string, c: [number, number, number], h: number, extra: Partial<BodyGeom> = {}): BodyGeom => ({ featureId: id, bodyId: id, center: c, radius: h * Math.sqrt(3), vertices: cube(c, h), isMesh: false, ...extra });

test("a solid compiles to a hull body at its centre, in metres, on a floor, and the scene validates and falls", async () => {
  await RAPIER.init();
  const { scene, bodies, unmapped } = documentToSimScene(doc(), [geom("box", [0, 0, 500], 50)]);
  validateSim(scene);
  assert.deepEqual(unmapped, []);
  assert.deepEqual(bodies.map((b) => [b.bodyId, b.kind]), [["box", "rigid"]]);
  const body = (scene.bodies as { id: string; at: number[]; shape: { type: string } }[]).find((b) => b.id === "box")!;
  assert.deepEqual(body.at, [0, 0, 0.5]);
  assert.equal(body.shape.type, "hull");
  const e = new SimEngine(scene, { rapier: RAPIER });
  e.run(240);
  const z = e.bodies.get("box")!.rb.translation().z;
  assert.ok(z < 0.1, `fell to the floor: z ${z}`);
  e.dispose();
});

test("a room's floor slab (fixed, its top on the ground plane) is a sensor: the ground holds what stands there, and a block above it stays solid", async () => {
  await RAPIER.init();
  // Two coplanar floors under one foot threw a person who stepped on both (the slab and the compiled ground).
  const fixed = { dynamics: { bindings: [{ feature: "floor-1", solver: "rigid", fixed: true }, { feature: "step", solver: "rigid", fixed: true }] } } as unknown as Partial<ThreeDDocument>;
  const { scene } = documentToSimScene(doc(fixed), [geom("floor-1", [0, 0, -100], 100), geom("step", [1000, 0, 50], 50), geom("box", [0, 0, 300], 50)]);
  validateSim(scene);
  const byId = new Map((scene.bodies as { id: string; type?: string; sensor?: boolean }[]).map((b) => [b.id, b]));
  assert.equal(byId.get("floor-1")?.sensor, true, "the slab is a sensor");
  assert.equal(byId.get("step")?.sensor, undefined, "a fixed block above the ground stays solid");
  const e = new SimEngine(scene, { rapier: RAPIER });
  e.run(480);
  const z = e.bodies.get("box")!.rb.translation().z;
  assert.ok(Math.abs(z - 0.05) < 0.01, `the box rests on the ground through the slab: z ${z}`);
  e.dispose();
});

test("a document's declared scene joins what its features compile to: one scene, one namespace, a clash refused by name", async () => {
  await RAPIER.init();
  // A pendulum declared in the scene format (<slot name="scene">), as a simulation world held it.
  const pendulum = {
    hz: 120, gravity: [0, 0, -9.81],
    bodies: [{ id: "pivot", type: "fixed", at: [0, 0, 1], shape: { type: "sphere", r: 0.01 } }, { id: "bob", at: [0.3, 0, 1], shape: { type: "sphere", r: 0.05 }, mass: 1 }],
    constraints: [{ id: "rod", type: "revolute", a: "pivot", b: "bob", anchor_a: [0, 0, 0], anchor_b: [-0.3, 0, 0], axis: [0, 1, 0] }],
  };
  // A document of no features steps its declared scene unchanged, so it steps the frames the world's scene stepped.
  const only = documentToSimScene(doc({ name: "pendulum", scene: pendulum } as Partial<ThreeDDocument>), []).scene;
  assert.deepEqual(only, { name: "pendulum", ...pendulum });
  const step = (s: Record<string, unknown>) => { const e = new SimEngine(validateSim(s as SimScene), { rapier: RAPIER }); e.run(120); const p = e.bodies.get("bob")!.rb.translation(); e.dispose(); return [p.x, p.y, p.z]; };
  assert.deepEqual(step(only), step({ name: "pendulum", ...pendulum }));
  // With a body of its own: the lists join, and the declared settings stand over the compiled defaults.
  const both = documentToSimScene(doc({ name: "cell", scene: pendulum } as Partial<ThreeDDocument>), [geom("box", [0, 0, 500], 50)]).scene;
  validateSim(both);
  const ids = (both.bodies as { id: string }[]).map((b) => b.id);
  assert.ok(["box", "pivot", "bob"].every((id) => ids.includes(id)), `the bodies of both: ${ids}`);
  assert.equal(both.hz, 120);
  assert.deepEqual((both.constraints as { id: string }[]).map((c) => c.id), ["rod"]);
  // A declared floor stands over the compiled one, as a declared hz does.
  const floored = documentToSimScene(doc({ scene: { ...pendulum, bodies: [...pendulum.bodies, { id: "ground", type: "fixed", at: [0, 0, -0.1], shape: { type: "box", hx: 2, hy: 2, hz: 0.1 } }] } } as Partial<ThreeDDocument>), [geom("box", [0, 0, 500], 50)]).scene;
  assert.deepEqual((floored.bodies as { id: string; shape: { hx?: number } }[]).filter((b) => b.id === "ground").map((b) => b.shape.hx), [2]);
  // A declared body named as another compiled body is refused, naming it (a body of a feature's id is that feature's: below).
  assert.throws(() => documentToSimScene(doc({ scene: { ...pendulum, bodies: [{ id: "box", type: "fixed", at: [0, 0, 0], shape: { type: "sphere", r: 0.01 } }] } } as Partial<ThreeDDocument>), [geom("box", [0, 0, 500], 50, { featureId: "box-feature" })]), /declared scene's bodies box: the id is already one of the bodies/);
});

test("a declared body of a feature's id is that feature's body: one body, the feature drawn where it is; a <unit> the scene's policies drive is placed as its robot", async () => {
  await RAPIER.init();
  // The logistics hall (2026-11-21): each placed pallet compiled to a body of its own beside the body the floor's
  // policies carry, and the forklifts the policies drive were not in the scene ("contact forklift-1-forks: a must name a body").
  const MIR = "cloud://home/user-commandagi/global/devices/mir-100/definition.tsx";
  const crate = { id: "crate", at: [1, 0, 0.05], rot: [0, 0, Math.SQRT1_2, Math.SQRT1_2], shape: { type: "box", hx: 0.05, hy: 0.05, hz: 0.05 }, mass: 1 };
  const d = doc({
    placements: [{ id: "amr-1", name: "amr 1", device: MIR, position: [1000, 2000, 0], rotation: 1.5708 }, { id: "parked", name: "parked", device: MIR, position: [0, 0, 0] }],
    scene: { bodies: [crate], policies: [{ id: "amr-1-drive", kind: "vehicle", unit: "amr-1" }] },
  } as unknown as Partial<ThreeDDocument>);
  const out = documentToSimScene(d, [geom("crate", [1000, 0, 50], 50, { bodyId: "mesh-crate" })]);
  const bodies = out.scene.bodies as { id: string }[];
  assert.deepEqual(bodies.filter((b) => b.id.includes("crate")).map((b) => b.id), ["crate"], "one body: the declared one");
  assert.deepEqual(out.bodies.map((m) => [m.bodyId, m.sceneId, m.pivot, m.rest]), [["mesh-crate", "crate", [1000, 0, 50], crate.rot]]);
  assert.deepEqual((out.scene.robots as { id: string; device: string; at: number[]; yaw?: number }[]).map((r) => [r.id, r.device, r.at, r.yaw]), [["amr-1", MIR, [1, 2, 0], 1.5708]], "the driven unit, not the parked one");
  assert.deepEqual(sceneRobotDevices(d), [MIR]);
  // Drawn where its body is: at rest where it was placed; turned a quarter more, the feature turns a quarter.
  const still = documentToSimScene(doc({ scene: { bodies: [crate] } } as Partial<ThreeDDocument>), [geom("crate", [1000, 0, 50], 50, { bodyId: "mesh-crate" })]);
  const engine = new SimEngine(validateSim(still.scene), { rapier: RAPIER }), world = new EngineWorld(still, engine);
  engine.run(24);
  const near = (a: number[], b: number[], tol = 1e-3) => a.every((x, i) => Math.abs(x - b[i]!) < tol);
  const rest = world.frame().rigid["mesh-crate"]!;
  assert.ok(near(rest.q, [0, 0, 0, 1]) && near(rest.dp, [0, 0, 0], 1), `at rest: ${JSON.stringify(rest)}`);
  const rb = engine.bodies.get("crate")!.rb as unknown as { setRotation(q: object, wake: boolean): void; setTranslation(p: object, wake: boolean): void };
  rb.setRotation({ x: 0, y: 0, z: 1, w: 0 }, true);
  rb.setTranslation({ x: 1, y: 0.5, z: 0.05 }, true);
  const turned = world.frame().rigid["mesh-crate"]!;
  assert.ok(near(turned.q.map(Math.abs), [0, 0, Math.SQRT1_2, Math.SQRT1_2]) && near(turned.dp, [0, 500, 0], 1), `a quarter turn on, 0.5 m along y: ${JSON.stringify(turned)}`);
  engine.dispose();
});

test("a declared body of a placed file's id is the body of every feature of that file: no tube of a cart is a body of its own", () => {
  // Factory C's kit cart (2026-11-21): its tubes, deck and castors each compiled to a fixed body beside the cart's
  // declared body, and the AMR that drives under the cart stood stuck against them.
  const cart = { id: "kit-cart-1", at: [-13, -24.2, 0], shape: { type: "box", hx: 0.6, hy: 0.4, hz: 0.02 }, mass: 45 };
  const d = doc({ scene: { bodies: [cart] }, dynamics: { bindings: [{ feature: "*", solver: "rigid", fixed: true }] } } as unknown as Partial<ThreeDDocument>);
  const out = documentToSimScene(d, [geom("leg1", [-12425, -23825, 400], 400, { featureLineage: ["kit-cart-1", "leg1"] }), geom("deck", [-13000, -24200, 860], 600, { featureLineage: ["kit-cart-1", "deck"] })]);
  const bodies = (out.scene.bodies as { id: string }[]).map((b) => b.id).filter((id) => id !== "ground" && !id.startsWith("floor"));
  assert.deepEqual(bodies, ["kit-cart-1"], "one body: the declared one");
  assert.deepEqual(out.bodies.map((m) => m.sceneId), ["kit-cart-1", "kit-cart-1"], "each feature drawn where it is");
});

test("a body's grade gives its scene body the grade's density, friction and restitution; nearer statements win; a grade no table has is said", () => {
  // The shipped table of rooms and furniture, as the search path reads it (docs/engineering.md § a material is a grade).
  const rows = parseMaterialsCsv(readFileSync(new URL("../../../../../working/home+user-commandagi+global/materials/building.csv", import.meta.url), "utf8"), "building.csv");
  const oak = rows.find((r) => r.id === "OAK-WHITE")!;
  assert.equal(oak.friction, 0.48);
  const table = [...rows, { id: "BOUNCY", densityGCm3: 1.1, friction: 0.9, restitution: 0.8, source: "a test row" }];
  // Closed cubes (their 12 triangles, outward), so the volume is the solid's own.
  const faces = new Uint32Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]);
  const solid = (id: string, c: [number, number, number]) => geom(id, c, 50, { indices: faces });
  const d = doc({ bodyMeta: { block: { engineering: { material: "OAK-WHITE" } }, ball: { engineering: { material: "BOUNCY" } }, held: { engineering: { material: "BOUNCY" } }, odd: { engineering: { material: "UNOBTAINIUM" } }, own: { engineering: { material: "BOUNCY" } } }, dynamics: { bindings: [{ feature: "held", solver: "rigid", friction: 0.1 }, { feature: "own", solver: "rigid", friction: 0.2 }] } } as never);
  const { scene, unmapped } = documentToSimScene(d, [solid("block", [0, 0, 500]), solid("ball", [300, 0, 500]), { ...solid("held", [600, 0, 500]), bodyId: "held-body" }, solid("odd", [900, 0, 500]), solid("own", [1200, 0, 500])], { materials: table });
  validateSim(scene);
  const of = (id: string) => (scene.bodies as { id: string; mass?: number; friction?: number; restitution?: number; grade?: string }[]).find((b) => b.id === id)!;
  // A 100 mm cube of white oak (0.77 g/cm³) is 0.77 kg; its friction is the oak-on-oak sliding coefficient.
  assert.ok(Math.abs(of("block").mass! - 0.77) < 0.01, `mass ${of("block").mass}`);
  assert.equal(of("block").friction, 0.48);
  assert.equal(of("block").grade, "OAK-WHITE");
  assert.equal(of("block").restitution, 0.399, "the row's measured restitution (a Leeb rebound on oak)");
  assert.equal(of("ball").restitution, 0.8);
  assert.equal(of("held-body").friction, 0.9, "the grade stands over a binding of its feature");
  assert.equal(of("own").friction, 0.2, "a binding naming the body itself stands over its grade");
  // A grade no table has: the engine's density, and the compile says so.
  assert.ok(Math.abs(of("odd").mass! - 1) < 0.01, `water's density, the engine's: ${of("odd").mass}`);
  assert.ok(unmapped.some((u) => /odd: no materials table has the grade UNOBTAINIUM/.test(u)), unmapped.join("; "));
  // A declared scene body names its grade too: what it leaves out follows from the row; a grade no table has is refused.
  const declared = (b: Record<string, unknown>) => documentToSimScene(doc({ scene: { bodies: [{ id: "plank", at: [0, 0, 1], shape: { type: "box", hx: 0.5, hy: 0.1, hz: 0.01 }, ...b }] } } as Partial<ThreeDDocument>), [geom("box", [0, 0, 500], 50)], { materials: table }).scene;
  const plank = (declared({ grade: "OAK-WHITE" }).bodies as { id: string; density?: number; friction?: number }[]).find((b) => b.id === "plank")!;
  assert.equal(plank.density, 770);
  assert.equal(plank.friction, 0.48);
  const stated = (declared({ grade: "OAK-WHITE", mass: 2, friction: 0.2 }).bodies as { id: string; density?: number; friction?: number }[]).find((b) => b.id === "plank")!;
  assert.equal(stated.density, undefined, "a stated mass stands for the density");
  assert.equal(stated.friction, 0.2);
  const board = (declared({ grade: "PLASTERBOARD" }).bodies as { id: string; restitution?: number }[]).find((b) => b.id === "plank")!;
  assert.equal(board.restitution, undefined, "a row that states no restitution: the engine's stands");
  assert.throws(() => declared({ grade: "UNOBTAINIUM" }), /body plank: no materials table has the grade UNOBTAINIUM/);
  validateSim(declared({ grade: "OAK-WHITE" }));
});

test("a document's wind is its scene's air: the environment the Matrix's weather stream writes reaches an aircraft's solver", () => {
  // The weather stream's write (api-worker data/matrix.ts): the 10 m wind as ENU bulk flow, the air's temperature and
  // surface pressure, and where it came from.
  const environment = { bulkFlowMps: [6.011, -1.953, 0], dryBulbTemperatureK: 286.15, absolutePressurePa: 91380, provenance: { source: "weather 37.9235,-122.5965", method: "numerical weather model nowcast", validation: "estimated" } };
  const { scene } = documentToSimScene(doc({ environment } as unknown as Partial<ThreeDDocument>), [geom("box", [0, 0, 500], 50)]);
  validateSim(scene);
  assert.deepEqual(scene.air, { wind: [6.011, -1.953, 0], temperature_k: 286.15, pressure_pa: 91380, source: "weather 37.9235,-122.5965" });
  assert.equal(documentToSimScene(doc(), [geom("box", [0, 0, 500], 50)]).scene.air, undefined, "a document that states no wind gives its scene no air");
});

test("a binding's material reaches the body, found through the feature LINEAGE when the body id is opaque", () => {
  const d = doc({ dynamics: { bindings: [{ feature: "bracket", solver: "rigid", fixed: true, friction: 0.9 }] } } as never);
  const { scene } = documentToSimScene(d, [geom("body_0", [0, 0, 100], 10, { featureLineage: ["bracket"] })]);
  const body = (scene.bodies as { id: string; type?: string; friction?: number }[]).find((b) => b.id === "body-0")!;
  assert.equal(body.type, "fixed");
  assert.equal(body.friction, 0.9);
  const control = documentToSimScene(d, [geom("body_0", [0, 0, 100], 10)]).scene.bodies as { id: string; type?: string }[];
  assert.equal(control.find((b) => b.id === "body-0")!.type, undefined, "without the lineage the binding matches nothing");
});

test("a joint naming FEATURES compiles to a constraint naming the bodies that exist, at the anchor relative to each", () => {
  const d = doc({ dynamics: { joints: [{ id: "j1", kind: "revolute", a: "link-a", b: "link-b", anchor: [0, 0, 200], axis: [0, 1, 0], limits: [-1, 1], actuator: { mode: "position", target: 0.5, gain: 40 } }] } } as never);
  const { scene } = documentToSimScene(d, [geom("body_0", [0, 0, 100], 10, { featureLineage: ["link-a"] }), geom("body_1", [0, 0, 300], 10, { featureLineage: ["link-b"] })]);
  validateSim(scene);
  const c = (scene.constraints as Record<string, unknown>[])[0]!;
  // The scene's `a` is the body the joint is relative to (the document's `b`), its `b` the body that moves.
  assert.deepEqual([c.type, c.a, c.b, c.anchor_a, c.anchor_b, c.limits], ["revolute", "body-1", "body-0", [0, 0, -0.1], [0, 0, 0.1], [-1, 1]]);
  assert.deepEqual(c.motor, { target: 0.5, stiffness: 40, damping: 4 });
});

test("a joint placed at its home counts its limits and its position target from home, where the scene starts it", () => {
  const at = { a: "link-a", b: "link-b", anchor: [0, 0, 200], axis: [0, 1, 0] };
  const joints = [
    { id: "r", kind: "revolute", ...at, limits: [-1, 1], home: 0.25, actuator: { mode: "position", target: 0.5, gain: 40 } },
    { id: "p", kind: "prismatic", ...at, limits: [0, 50], home: 20 },
    { id: "c", kind: "cylindrical", ...at, limits: [-1, 1], home: 0.5, travel: [0, 10], homeTravel: 4 },
  ];
  const { scene } = documentToSimScene(doc({ dynamics: { joints } } as never), [geom("body_0", [0, 0, 100], 10, { featureLineage: ["link-a"] }), geom("body_1", [0, 0, 300], 10, { featureLineage: ["link-b"] })]);
  const [r, p, c] = scene.constraints as { limits?: number[]; travel?: number[]; motor?: { target?: number } }[];
  assert.deepEqual([r!.limits, r!.motor?.target], [[-1.25, 0.75], 0.25]);
  assert.deepEqual(p!.limits!.map((x) => Number(x.toFixed(6))), [-0.02, 0.03]);
  assert.deepEqual([c!.limits, c!.travel!.map((x) => Number(x.toFixed(6)))], [[-1.5, 0.5], [-0.004, 0.006]]);
});

test("a screw joint is in the scene with its pitch in metres; one with no pitch is left out and named; cylindrical and planar joints are in the scene on their axis", () => {
  const at = { a: "link-a", b: "link-b", anchor: [0, 0, 200] };
  const joints = [
    { id: "z", kind: "screw", ...at, axis: [0, 0, 1], pitch: 2 },
    { id: "c", kind: "cylindrical", ...at, axis: [0, 0, 1], limits: [-0.5, 0.5], travel: [0, 10] },
    { id: "p", kind: "planar", ...at, axis: [1, 0, 0], limits: [-1, 1] },
    { id: "s", kind: "spherical", ...at },
  ];
  const { scene, unmapped } = documentToSimScene(doc({ dynamics: { joints } } as never), [geom("body_0", [0, 0, 100], 10, { featureLineage: ["link-a"] }), geom("body_1", [0, 0, 300], 10, { featureLineage: ["link-b"] })]);
  validateSim(scene);
  const cs = scene.constraints as { type: string; axis?: number[]; limits?: number[]; travel?: number[] }[];
  assert.deepEqual(cs.map((c) => [c.type, c.axis ?? null]), [["screw", [0, 0, 1]], ["cylindrical", [0, 0, 1]], ["planar", [1, 0, 0]], ["spherical", null]]);
  // The document states a turn in radians and a slide in millimetres; the scene's slide is metres.
  assert.equal((cs[0] as { pitch?: number }).pitch, 0.002);
  assert.deepEqual(cs[1]!.limits, [-0.5, 0.5]);
  assert.deepEqual(cs[1]!.travel, [0, 0.01]);
  assert.deepEqual(cs[2]!.limits, [-1, 1]);
  assert.deepEqual(unmapped, []);
});

test("a .3d.tsx screw's turn limits (counted from home) and back-drive efficiency reach the scene, and the screw stops at its limit", async () => {
  // A nut of 4 mm pitch on a lead screw from the world: it may make 3 turns up from home and 1 turn down; a ball screw.
  const source = `export default () => (
  <part name="Lift">
    <box id="nut" name="nut" center={[0, 0, 200]} size={[40, 40, 40]} operation="new" />
    <joint id="lift" kind="screw" a="nut" anchor={[0, 0, 200]} axis={[0, 0, 1]} pitch={4} limits={[-6.2832, 18.8496]} home={6.2832} efficiency={0.9} />
  </part>
);
`;
  const joint = documentOfGraph(runCodeSource({ path: "Lift.3d.tsx", source, inputs: {} }).graph).dynamics?.joints?.[0];
  assert.deepEqual([joint?.kind, joint?.pitch, joint?.limits, joint?.efficiency], ["screw", 4, [-6.2832, 18.8496], 0.9]);
  const { scene, unmapped } = documentToSimScene(doc({ dynamics: { joints: [joint!] } } as never), [geom("nut", [0, 0, 200], 20)]);
  validateSim(scene);
  assert.deepEqual(unmapped, []);
  const c = (scene.constraints as { id: string; type: string; pitch?: number; limits?: number[]; efficiency?: number }[])[0]!;
  assert.deepEqual([c.type, c.pitch, c.efficiency], ["screw", 0.004, 0.9]);
  assert.deepEqual(c.limits!.map((x) => Number(x.toFixed(4))), [-12.5664, 12.5664]);
  // The nut's weight back-drives the ball screw down to its lower limit, two turns under home, and it holds there.
  await RAPIER.init();
  const e = new SimEngine(scene, { rapier: RAPIER });
  const nut = e.bodies.get("nut")!.rb, z0 = nut.translation().z;
  for (let i = 0; i < Number(scene.hz) * 3; i++) e.step();
  const z = nut.translation().z - z0;
  e.dispose();
  assert.ok(Math.abs(z - 0.004 * -2) < 1e-6, `two turns down: ${z} m`);
});

test("a universal joint compiles to a universal constraint on its axis, and a torque actuator to a torque motor clamped by maxForce", () => {
  const joints = [
    { id: "u", kind: "universal", a: "link-a", b: "link-b", anchor: [0, 0, 200], axis: [0, 0, 1] },
    { id: "w", kind: "revolute", a: "link-a", b: "link-b", anchor: [0, 0, 200], axis: [0, 1, 0], actuator: { mode: "torque", target: 0.3, maxForce: 0.2 } },
  ];
  const { scene, unmapped } = documentToSimScene(doc({ dynamics: { joints } } as never), [geom("body_0", [0, 0, 100], 10, { featureLineage: ["link-a"] }), geom("body_1", [0, 0, 300], 10, { featureLineage: ["link-b"] })]);
  validateSim(scene);
  const [u, w] = scene.constraints as Record<string, unknown>[];
  assert.deepEqual([u!.type, u!.axis], ["universal", [0, 0, 1]]);
  assert.deepEqual(w!.motor, { torque: 0.3, max: 0.2 });
  assert.deepEqual(unmapped, []);
});

test("an authored heightfield becomes a fixed heightfield body, and a source the format cannot hold is listed, not dropped", () => {
  const d = doc({ dynamics: { sources: [{ id: "h", kind: "heat", at: [0, 0, 0] }] } } as never);
  const terrain = geom("dem", [0, 0, 0], 100, { shape: { type: "heightfield", nx: 3, ny: 3, heights: [0, 1, 0, 1, 2, 1, 0, 1, 0], sizeX: 200, sizeY: 200 } });
  const { scene, unmapped } = documentToSimScene(d, [terrain]);
  validateSim(scene);
  const body = (scene.bodies as { id: string; type?: string; shape: { type: string; nx: number; sx: number; heights: number[] } }[]).find((b) => b.id === "dem")!;
  assert.equal(body.type, "fixed");
  assert.equal(body.shape.type, "heightfield");
  assert.deepEqual([body.shape.nx, body.shape.sx, body.shape.heights[4]], [3, 0.2, 0.002], "metres, the grid's own order");
  assert.ok(unmapped.some((u) => /source h \(heat\)/.test(u)));
});

test("at the edit phase (Collision not live) a body is held where it is drawn; at simulation it is free", () => {
  const edit = documentToSimScene(doc(), [geom("box", [0, 0, 500], 50)], { phase: "edit" }).scene.bodies as { id: string; type?: string }[];
  const sim = documentToSimScene(doc(), [geom("box", [0, 0, 500], 50)], { phase: "simulation" }).scene.bodies as { id: string; type?: string }[];
  assert.equal(edit.find((b) => b.id === "box")!.type, "fixed");
  assert.equal(sim.find((b) => b.id === "box")!.type, undefined);
});

test("an authored trimesh carries WORLD-space vertices; the scene holds them relative to the body's centre", () => {
  // A fixed ramp whose body centre is at z = 100 mm and whose triangle sits at z = 100 mm in world space.
  const ramp = geom("ramp", [0, 0, 100], 10, { shape: { type: "trimesh", vertices: [0, 0, 100, 1000, 0, 100, 0, 1000, 100], indices: [0, 1, 2] } });
  const body = (documentToSimScene(doc(), [ramp]).scene.bodies as { id: string; at: number[]; shape: { vertices: number[] } }[]).find((b) => b.id === "ramp")!;
  assert.deepEqual(body.at, [0, 0, 0.1]);
  assert.deepEqual(body.shape.vertices, [0, 0, 0, 1, 0, 0, 0, 1, 0]);
});

// A cloth over a shell: its fabric from a materials row, its collision group from its binding (or the bodies near it),
// a fixed body it rests on as its own triangles, and a unitless parameter said, not read.
test("a cloth compiles with its fabric in SI from its material's row, colliding with the bodies its binding names, on their triangles", async () => {
  await RAPIER.init();
  const sheet = (): BodyGeom => {
    const v: number[] = [], idx: number[] = [], n = 6;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) v.push(-50 + 20 * i, -50 + 20 * j, 150);
    for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) { const a = j * n + i; idx.push(a, a + 1, a + n + 1, a, a + n + 1, a + n); }
    return { featureId: "knit", bodyId: "knit", center: [0, 0, 150], radius: 71, vertices: new Float32Array(v), indices: new Uint32Array(idx), isMesh: true };
  };
  const solid = (id: string, c: [number, number, number]) => geom(id, c, 40, { indices: new Uint32Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]) });
  const rows = [{ id: "ACRYLIC-RIB-KNIT", densityGCm3: 0.12, arealDensityGM2: 300, tensionUNm: "0.1:6 0.3:30", tensionVNm: "0.1:15 0.3:80", shearNM: 3, bendingNM: 2e-5, source: "test" }];
  const features = Object.fromEntries([["knit", "meshBody"], ["shell", "box"], ["bench", "box"], ["far", "box"]].map(([id, type]) => [id, { id, type }]));
  const d = (binding: Record<string, unknown>) => doc({ features, order: Object.keys(features), dynamics: { activation: { cloth: "always" }, bindings: [{ feature: "knit", solver: "cloth", pins: [0], ...binding }, { feature: "shell", solver: "rigid", fixed: true }, { feature: "bench", solver: "rigid", fixed: true }] } } as never);
  const geoms = [sheet(), solid("shell", [0, 0, 60]), solid("bench", [0, 0, 60]), solid("far", [5000, 0, 60])];
  const named = documentToSimScene(d({ material: "ACRYLIC-RIB-KNIT", collide: ["shell"], params: { bend: 0.2 } }), geoms, { materials: rows });
  validateSim(named.scene);
  const cloth = (named.scene.particles as { collide?: string[]; cloth: { fabric: Record<string, unknown>; forces: unknown } }[])[0]!;
  assert.deepEqual(cloth.collide, ["shell"], "the binding's collision group, by scene id");
  assert.deepEqual(cloth.cloth.fabric, { density: 0.3, stretch: [[[0.1, 6], [0.3, 30]], [[0.1, 15], [0.3, 80]]], shear: 3, bend: 2e-5 });
  assert.equal(cloth.cloth.forces, true);
  const shapeOf = (s: typeof named.scene, id: string) => (s.bodies as { id: string; shape: { type: string } }[]).find((b) => b.id === id)!.shape.type;
  assert.equal(shapeOf(named.scene, "shell"), "mesh", "a fixed body a cloth rests on is its triangles");
  assert.equal(shapeOf(named.scene, "bench"), "hull", "a body outside the group keeps its hull");
  assert.ok(named.unmapped.some((u) => /params\.bend is unitless/.test(u)));
  // No collision group: the rigid bodies near the cloth, not the far one.
  const near = documentToSimScene(d({}), geoms, { materials: rows });
  assert.deepEqual((near.scene.particles as { collide?: string[] }[])[0]!.collide, ["shell", "bench"]);
  // A grade no table has is said; the cloth is then plain-woven cotton.
  const unknown = documentToSimScene(d({ material: "NO-SUCH-KNIT" }), geoms);
  assert.ok(unknown.unmapped.some((u) => /no materials table has NO-SUCH-KNIT/.test(u)));
  const e = new SimEngine(named.scene, { rapier: RAPIER });
  try {
    e.run(24);
  } finally {
    e.dispose();
  }
});

test("a cloth drawn as loose triangles (or with a uv seam) is welded into one piece, each mesh vertex kept to its particle", () => {
  // Two triangles of a square, each with its own three corners: four points, six vertices.
  const v = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 0, 0, 10, 10, 0, 0, 10, 0];
  const w = weldVertices(v, [0, 1, 2, 3, 4, 5]);
  assert.equal(w.vertices.length / 3, 4);
  assert.deepEqual([...w.map], [0, 1, 2, 0, 2, 3]);
  assert.deepEqual(w.indices, [0, 1, 2, 0, 2, 3]);
  assert.equal(w.welded, true);
});

/** A GLB of one mesh: POSITION, TEXCOORD_0 and its triangles (glTF 2.0, written by hand: no exporter to trust). */
function glb(positions: number[], uv: number[], indices: number[]): ArrayBuffer {
  const p = new Float32Array(positions), t = new Float32Array(uv), i = new Uint32Array(indices);
  const bin = new Uint8Array(p.byteLength + t.byteLength + i.byteLength);
  bin.set(new Uint8Array(p.buffer), 0);
  bin.set(new Uint8Array(t.buffer), p.byteLength);
  bin.set(new Uint8Array(i.buffer), p.byteLength + t.byteLength);
  const lo = [0, 1, 2].map((k) => Math.min(...positions.filter((_, n) => n % 3 === k))), hi = [0, 1, 2].map((k) => Math.max(...positions.filter((_, n) => n % 3 === k)));
  const json = JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2 }] }],
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: p.byteLength }, { buffer: 0, byteOffset: p.byteLength, byteLength: t.byteLength }, { buffer: 0, byteOffset: p.byteLength + t.byteLength, byteLength: i.byteLength }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: p.length / 3, type: "VEC3", min: lo, max: hi },
      { bufferView: 1, componentType: 5126, count: t.length / 2, type: "VEC2" },
      { bufferView: 2, componentType: 5125, count: i.length, type: "SCALAR" },
    ],
  });
  const pad = (n: number) => (n + 3) & ~3, jsonBytes = new TextEncoder().encode(json.padEnd(pad(json.length), " "));
  const out = new Uint8Array(12 + 8 + jsonBytes.length + 8 + pad(bin.length)), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); dv.setUint32(4, 2, true); dv.setUint32(8, out.length, true);
  dv.setUint32(12, jsonBytes.length, true); dv.setUint32(16, 0x4e4f534a, true); out.set(jsonBytes, 20);
  const b = 20 + jsonBytes.length;
  dv.setUint32(b, pad(bin.length), true); dv.setUint32(b + 4, 0x004e4942, true); out.set(bin, b + 8);
  return out.buffer;
}

/**
 * A hemisphere of 100 mm as a GLB (a beanie's map: two uv islands, the seams' points drawn once per island, the crown's
 * centre once per triangle), placed as a placement is (resolveLinkedModel → rebuild), and its geometry as the editor and
 * the service give it to the compiler. `rim`: the file's vertices of its rim.
 */
async function placedDome() {
  const N = 24, M = 6, R = 0.1, positions: number[] = [], uv: number[] = [], indices: number[] = [], rim: number[] = [];
  for (const half of [0, 1]) {
    const first = positions.length / 3, cols = N / 2 + 1, at = (i: number, j: number) => first + j * cols + i;
    for (let j = 0; j < M; j++)
      for (let i = 0; i < cols; i++) {
        const th = (Math.PI / 2) * (1 - j / M), ph = (2 * Math.PI * (half * (N / 2) + i)) / N;
        if (j === 0) rim.push(positions.length / 3);
        positions.push(R * Math.sin(th) * Math.cos(ph), R * Math.cos(th), -R * Math.sin(th) * Math.sin(ph));
        uv.push((half * (N / 2) + i) / N, (half + j / M) / 2);
      }
    for (let i = 0; i + 1 < cols; i++) positions.push(0, R, 0), uv.push((half * (N / 2) + i + 0.5) / N, (half + 1) / 2);
    for (let j = 0; j + 1 < M; j++) for (let i = 0; i + 1 < cols; i++) indices.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
    for (let i = 0; i + 1 < cols; i++) indices.push(at(i, M - 1), at(i + 1, M - 1), at(0, M) + i);
  }
  const ref = { id: "dome", name: "dome", type: "externalPart", operation: "new", fileName: "dome.glb", importer: "glb", placement: { position: [0, 0, 300], quaternion: [0, 0, 0, 1], scale: 1 } } as ExternalPartRef;
  const resolved = await resolveLinkedModel(glb(positions, uv, indices), ref);
  const result = rebuild(addFeature(newDocument("Drape"), ref), null, new Map([[linkedModelCacheKey(ref), resolved.geometry]]));
  assert.deepEqual(result.errors, {});
  // The editor's and the service's geometry: a mesh body's own uv map (sourceUv; uv is the paint atlas) is its uv, and
  // each of its vertices' index in the file (sourceVertex) what a pin names.
  const geoms = (keepUv: boolean): BodyGeom[] => renderMeshes(result).map((body) => {
    const { center, radius } = boundingSphere(body.mesh.positions), sourceUv = "sourceUv" in body.mesh ? body.mesh.sourceUv : undefined, sourceVertex = "sourceVertex" in body.mesh ? body.mesh.sourceVertex : undefined;
    return { featureId: body.featureIds[0]!, bodyId: body.id, center, radius, vertices: new Float32Array(body.mesh.positions), indices: new Uint32Array(body.mesh.indices), isMesh: true, ...(keepUv && sourceUv ? { uv: sourceUv } : {}), ...(sourceVertex ? { sourceVertex } : {}) };
  });
  return { N, M, R, rim, result, geoms };
}

test("a placed file's cloth is pinned at the vertices its binding names in the file: the dome's rim, though the page draws each triangle's corners apart", async () => {
  // The exocortex beanie's binding pins its hem by its GLB's vertices (3491 to 3587); the page's mesh of it had 20,448
  // points (a triangle's corners each), so its pins held 34 points near the crown and the hem hung free.
  const { N, R, rim, result, geoms } = await placedDome();
  const d = { ...result.doc, dynamics: { activation: { cloth: "always" }, bindings: [{ feature: "dome", solver: "cloth", pins: rim }] } } as unknown as ThreeDDocument;
  const compiled = documentToSimScene(d, geoms(true));
  const spec = (compiled.scene.particles as { cloth: { pin: number[]; mesh: { vertices: number[] } } }[])[0]!, V = spec.cloth.mesh.vertices, pin = spec.cloth.pin;
  assert.equal(pin.length, N, "every point of the rim, once: its seam's two copies are one particle");
  const c = [0, 1, 2].map((k) => pin.reduce((a, i) => a + V[3 * i + k]!, 0) / pin.length);
  for (const i of pin) assert.ok(Math.abs(Math.hypot(V[3 * i]! - c[0]!, V[3 * i + 1]! - c[1]!, V[3 * i + 2]! - c[2]!) - R) < 1e-5, `pinned point ${i} is on the rim (${R * 1000} mm from its centre)`);
});

test("a knit dome's uv map gives its course around it, seam and crown included: under restScale [0.6, 1] it contracts around, not along the meridians", async () => {
  // A hemisphere of 100 mm as a GLB, u around it and v from the rim to the crown, unwrapped as two islands: the front
  // half at u 0 to 0.5, v 0 to 0.5, the back half at u 0.5 to 1, v 0.5 to 1. Its points on the two seams (u = 0 against
  // u = 1, and u = 0.5) are drawn once per island, and the crown's centre once per triangle with that triangle's u: a
  // beanie's map. Placed through the path a placement takes (resolveLinkedModel → rebuild → the one compiler), its
  // points are welded, so a seam particle has two uv and the crown's has N. Each triangle's u comes from its own
  // corners, so the knit's rest, 0.6 of the drawn length around and 1 along, settles (no gravity, no pins) where the
  // rings are 0.6 of their drawn length and the meridians as drawn.
  await RAPIER.init();
  const { N, M, result, geoms } = await placedDome();
  const d = { ...result.doc, dynamics: { activation: { cloth: "always" }, bindings: [{ feature: "dome", solver: "cloth", restScale: [0.6, 1] }] } } as unknown as ThreeDDocument;
  const settle = (keepUv: boolean) => {
    const compiled = documentToSimScene(d, geoms(keepUv));
    validateSim(compiled.scene);
    const spec = (compiled.scene.particles as { damping?: number; cloth: { mesh: { vertices: number[]; indices: number[]; uv?: number[] } } }[])[0]!;
    spec.damping = 20;
    const e = new SimEngine({ ...compiled.scene, gravity: [0, 0, 0] }, { rapier: RAPIER });
    try {
      for (let s = 0; s < compiled.scene.hz; s++) e.step();
      const { set } = e.particles[0]!;
      return { compiled, mesh: spec.cloth.mesh, count: set.count, x: Float64Array.from(set.x) };
    } finally {
      e.dispose();
    }
  };
  const knit = settle(true), plain = settle(false), corners = knit.mesh.uv!, tris = knit.mesh.indices;
  assert.equal(corners.length, 2 * tris.length, "a uv per triangle corner");
  /** Each triangle edge by the map drawn (its corners at one v: a ring; at one u: a meridian), its length now over its drawn length. */
  const lengths = (x: ArrayLike<number>) => {
    const len = (P: ArrayLike<number>, a: number, b: number) => Math.hypot(P[3 * a]! - P[3 * b]!, P[3 * a + 1]! - P[3 * b + 1]!, P[3 * a + 2]! - P[3 * b + 2]!);
    const sum: Record<"ring" | "meridian", [number, number]> = { ring: [0, 0], meridian: [0, 0] };
    for (let c = 0; c < tris.length; c++) {
      const e = c - (c % 3) + ((c + 1) % 3), a = tris[c]!, b = tris[e]!;
      const along = Math.abs(corners[2 * c + 1]! - corners[2 * e + 1]!) < 1e-6 ? sum.ring : Math.abs(corners[2 * c]! - corners[2 * e]!) < 1e-6 ? sum.meridian : null;
      if (along) { along[0] += len(x, a, b); along[1] += len(knit.mesh.vertices, a, b); }
    }
    return { ring: sum.ring[0] / sum.ring[1], meridian: sum.meridian[0] / sum.meridian[1] };
  };
  assert.equal(knit.count, M * N + 1, "one particle per point drawn: the seam column and the crown's centre welded");
  assert.ok(knit.compiled.bodies[0]!.vertexMap, "the mesh's repeated points map to their particles");
  // One piece: every triangle reaches every other across shared particles.
  const root = Array.from({ length: knit.count }, (_, i) => i), find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i]!)));
  for (let t = 0; t < tris.length; t += 3) for (const k of [1, 2]) root[find(tris[t + k]!)] = find(tris[t]!);
  assert.equal(new Set(root.map((_, i) => find(i))).size, 1, "the dome is one welded piece");
  const settled = lengths(knit.x);
  assert.ok(Math.abs(settled.ring - 0.6) < 0.01, `the rings settle at 0.6 of their drawn length (hoop strain −40 %): ${settled.ring}`);
  assert.ok(Math.abs(settled.meridian - 1) < 0.01, `the meridians keep their drawn length: ${settled.meridian}`);
  // The same dome with no uv map takes its binding's direction (+x), which is not the course around it.
  assert.equal(plain.mesh.uv, undefined);
  const across = lengths(plain.x);
  assert.ok(Math.abs(across.ring - 0.6) > 0.05 || Math.abs(across.meridian - 1) > 0.05, `with no uv the knit is not oriented around the dome: rings ${across.ring}, meridians ${across.meridian}`);
});
