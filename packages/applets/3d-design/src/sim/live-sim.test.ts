// THE LIVE WORLD SLEEPS WHEN SETTLED (the simulation session with the 3D document as its scene module, what the viewport
// runs): an always-on cloth draped over a fixed shell settles, stops stepping and posts nothing; a force drag wakes it and
// it follows the hand; let go, it sleeps again; a world built again after an edit goes on from where the cloth was and
// sleeps without draping it again. A world that fell asleep is kept at rest: opened again, it starts there asleep; a
// changed document settles anew. The session, its host and the engine are the real ones, in this thread.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/sim/live-sim.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import RAPIER from "@dimforge/rapier3d-compat";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STILL, hostPort } from "@commandagi/adapters/sim-host.js";
import { openSimSession, type SimFrame, type SimLoaded, type SimStatus } from "@commandagi/adapters/sim-session.js";
import { unpackCompiled } from "@commandagi/world/sim-packed.js";
import { documentToSimScene, type BodyGeom, type CompiledScene, type SimSceneInput } from "./compile";
import * as designScene from "./design-scene";
import { EngineWorld, ensureRapier, type EngineFrame, type SettledState } from "./engine-world";
import { LiveSim, type LiveWorld } from "./live-world";
import type { SettledStore } from "./kept-db";

await ensureRapier();

/** A 160 mm sheet of 9 × 9 points at z = 104 mm, pinned at two corners, over a 200 mm block whose top is at z = 100 mm. */
function draped(o: { shell?: boolean } = {}) {
  const { doc, geoms, options } = drapedInput(o);
  return documentToSimScene(doc, geoms, options);
}
/** What `draped` is compiled from. */
function drapedInput({ shell: withShell = true } = {}): SimSceneInput {
  const v: number[] = [], idx: number[] = [], n = 9;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) v.push(-80 + 20 * i, -80 + 20 * j, 104);
  for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) { const a = j * n + i; idx.push(a, a + 1, a + n + 1, a, a + n + 1, a + n); }
  const sheet: BodyGeom = { featureId: "knit", bodyId: "knit", center: [0, 0, 104], radius: 114, vertices: new Float32Array(v), indices: new Uint32Array(idx), isMesh: true };
  const c: number[] = [];
  for (const x of [-100, 100]) for (const y of [-100, 100]) for (const z of [40, 100]) c.push(x, y, z);
  const shell: BodyGeom = { featureId: "shell", bodyId: "shell", center: [0, 0, 70], radius: 145, vertices: new Float32Array(c), indices: new Uint32Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]), isMesh: false };
  const features = { knit: { id: "knit", type: "meshBody" }, shell: { id: "shell", type: "box" } };
  const doc = { name: "drape", features, order: ["knit", "shell"], dynamics: { activation: { cloth: "always" }, bindings: [{ feature: "knit", solver: "cloth", pins: [0, n - 1], collide: ["shell"] }, { feature: "shell", solver: "rigid", fixed: true }] } } as unknown as ThreeDDocument;
  return { doc, geoms: withShell ? [sheet, shell] : [sheet], options: { phase: "edit", clothSubsteps: 16 } };
}

/** A viewport's session of this document's scene module, on the real host in this thread. */
function page(store?: SettledStore<SettledState>) {
  const seen: SimFrame[] = [], status: SimStatus[] = [], loaded: SimLoaded[] = [], compiled: CompiledScene[] = [], failures: string[] = [];
  const scene = { ...designScene, build: "test", keptStore: () => store ?? null };
  const port = hostPort({ importModule: async (url) => (url === "rapier" ? { default: RAPIER } : scene) });
  const session = openSimSession({
    port: () => port, rapierUrl: "rapier", moduleUrl: "design-scene", rest: true, principal: () => "person:test",
    onFrame: (m) => void seen.push(m), onStatus: (m) => void status.push(m), onFail: (e) => void failures.push(e.message),
  });
  const load = (o: { compiled?: CompiledScene; source?: SimSceneInput; settle: boolean }) =>
    session.load<CompiledScene>({ ...o, onLoaded: (m) => void loaded.push(m), onCompiled: (c) => void compiled.push(c) });
  /** The clock at `speed` times real time: the test waits less for the scene time it needs. */
  const clock = (speed: number) => { session.speed(speed); session.play(); };
  const view = (m: SimFrame) => m.view as EngineFrame;
  return { session, load, clock, view, seen, status, loaded, compiled, failures, state: () => port.host.state() };
}
const until = async (what: string, ok: () => boolean, ms: number, state?: () => unknown) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw Error(`not within ${ms} ms: ${what}${state ? ` (${JSON.stringify(state())})` : ""}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a settled cloth stops stepping and posts nothing; a drag wakes it, it follows the hand, and let go it sleeps again", async () => {
  const compiled = draped();
  const sceneId = compiled.bodies.find((b) => b.kind === "cloth")!.sceneId;
  const p = page();
  try {
    await p.load({ compiled, settle: true });
    p.clock(4);
    assert.equal(p.loaded[0]!.settling, true, "a cloth that starts anew settles first");
    assert.equal(p.session.capabilities()!.rest, true);
    // Settled out of sight, then stepped at the clock until it has been still for half a second: asleep.
    await until("the cloth sleeps", () => p.state().asleep && p.seen.at(-1)?.asleep === true, 90000, p.state);
    const last = p.seen.at(-1)!;
    // It rests on the shell's top: its middle point 100 mm up plus the cloth's thickness, not fallen through.
    const middle = (40 * 3) + 2, x = p.view(last).sets[sceneId]!;
    assert.ok(x[middle]! > 99 && x[middle]! < 106, `the middle rests on the top: z = ${x[middle]} mm`);

    const steps = p.state().steps, posted = p.seen.length;
    await pause(400);
    assert.equal(p.state().steps, steps, "asleep, it takes no step");
    assert.equal(p.seen.length, posted, "asleep, it posts no frame");
    assert.equal(p.state().scheduled, false, "asleep, nothing is scheduled");

    // A corner's neighbour pulled 30 mm up by the hand: the world wakes and the point follows.
    const i = 10, from = [x[3 * i]!, x[3 * i + 1]!, x[3 * i + 2]!];
    const grabbed = await p.session.command("grab", { particles: sceneId, index: i, target: [from[0]! / 1000, from[1]! / 1000, (from[2]! + 30) / 1000], max_force: 10, stiffness: 1000 });
    assert.equal(grabbed.error, undefined);
    assert.equal(p.state().asleep, false, "a grab wakes it");
    await until("the point follows the hand", () => p.view(p.seen.at(-1)!).sets[sceneId]![3 * i + 2]! > from[2]! + 15, 10000);
    assert.ok(p.state().steps > steps, "awake, it steps");
    assert.equal(p.seen.at(-1)!.asleep, false);
    // Held, it does not sleep, still or not.
    await pause(800);
    assert.equal(p.state().asleep, false, "held by the hand, it does not sleep");

    const released = await p.session.command("release", {}, { read: { particle: { sceneId, index: i }, rod: "knit" } });
    assert.ok((released.read as { at: unknown }).at, "a release answers where the point is, in the instant it took effect");
    assert.deepEqual(p.session.commandLog().map((c) => [c.verb, c.by]), [["grab", "person:test"], ["release", "person:test"]], "each command is kept with its principal");
    await until("let go, it sleeps again", () => p.state().asleep, 90000, p.state);

    // The document edited: a world built again goes on from the cloth where it is (no settle), and sleeps again.
    await until("the sleeping frame arrives", () => p.seen.at(-1)!.asleep, 5000);
    const before = p.view(p.seen.at(-1)!).sets[sceneId]!.slice();
    p.session.unload();
    await p.load({ compiled, settle: true });
    const built = p.loaded.at(-1)!;
    assert.equal(built.settling, false, "the cloth goes on where it was");
    await until("the world built again sends its frame at once", () => p.seen.some((f) => f.epoch === built.epoch), 5000);
    const first = p.seen.find((f) => f.epoch === built.epoch)!;
    assert.ok(Math.max(...Array.from(p.view(first).sets[sceneId]!, (z, k) => Math.abs(z - before[k]!))) < 0.01, "from where the cloth was");
    await until("the world built again sleeps", () => p.state().asleep && p.state().epoch === built.epoch, 90000, p.state);
  } finally {
    await p.session.close();
  }
});

test("a cloth built before what it rests on is there starts anew when it comes: it rests on it, not where it fell", async () => {
  // The viewport builds a world as soon as the document is drawn, and again when each placed file arrives (a GLB bed
  // and mannequin come seconds later). The first world has no shell, so the sheet falls to the ground; the world built
  // with the shell must not go on from the ground, inside the shell (bunker's care unit, 2026-11-05: the top sheet lay
  // under the bed).
  const bare = draped({ shell: false }), compiled = draped();
  const sceneId = compiled.bodies.find((b) => b.kind === "cloth")!.sceneId;
  const p = page();
  try {
    await p.load({ compiled: bare, settle: true });
    p.clock(4);
    await until("the bare sheet sleeps", () => p.seen.at(-1)?.asleep === true, 90000, p.state);
    const fell = p.view(p.seen.at(-1)!).sets[bare.bodies.find((b) => b.kind === "cloth")!.sceneId]!;
    assert.ok(fell[40 * 3 + 2]! < 40, `with nothing under it the sheet fell below the shell's top: z = ${fell[40 * 3 + 2]} mm`);

    p.session.unload();
    await p.load({ compiled, settle: true });
    const built = p.loaded.at(-1)!;
    assert.equal(built.settling, true, "what the cloth collides with changed: it starts anew from the document");
    await until("the sheet sleeps on the shell", () => p.seen.at(-1)?.epoch === built.epoch && p.seen.at(-1)!.asleep, 90000, p.state);
    const x = p.view(p.seen.at(-1)!).sets[sceneId]!;
    // Within 6 mm above the top (z = 100): its contact radius and its sag between the two pinned corners.
    assert.ok(x[40 * 3 + 2]! > 99 && x[40 * 3 + 2]! < 106, `the middle rests on the shell's top: z = ${x[40 * 3 + 2]} mm`);
  } finally {
    await p.session.close();
  }
});

/** A store of worlds at rest in memory, as the kept builds' database is in the page's worker. */
function memoryStore() {
  const kept = new Map<string, SettledState>();
  return { kept, store: { get: async (k: string) => kept.get(k), put: async (k: string, s: SettledState) => void kept.set(k, s) } };
}

test("a world that fell asleep is kept at rest: opened again it starts there asleep and takes no step; a changed document settles anew", async () => {
  const { kept, store } = memoryStore();
  const compiled = draped(), sceneId = compiled.bodies.find((b) => b.kind === "cloth")!.sceneId;
  const first = page(store);
  let rest: Float32Array;
  try {
    await first.load({ compiled, settle: true });
    first.clock(4);
    await until("the cloth sleeps", () => first.seen.at(-1)?.asleep === true, 90000, first.state);
    await until("its rest is kept", () => kept.size === 1, 5000);
    rest = first.view(first.seen.at(-1)!).sets[sceneId]!;
  } finally {
    await first.session.close();
  }
  // Opened again (a new host, the same scene): asleep at once, where it was, no step taken.
  const again = page(store);
  try {
    await again.load({ compiled: draped(), settle: true });
    again.clock(4);
    await until("it starts at rest", () => again.status.some((m) => m.type === "kept"), 5000);
    assert.equal(again.status.find((m) => m.type === "kept")!.kept, true);
    await until("its frame arrives", () => again.seen.length > 0, 5000);
    const f = again.seen.at(-1)!;
    assert.equal(f.asleep, true, "it starts asleep");
    assert.ok(Math.max(...Array.from(again.view(f).sets[sceneId]!, (z, i) => Math.abs(z - rest[i]!))) < 1e-6, "where it was kept");
    await pause(300);
    assert.equal(again.state().steps, 0, "it takes no step");
  } finally {
    await again.session.close();
  }
  // The document changed (its cloth's friction): another key; it settles again.
  const changed = draped();
  ((changed.scene.particles as Record<string, unknown>[]).find((p) => p.kind === "cloth")!).friction = 0.2;
  const third = page(store);
  try {
    await third.load({ compiled: changed, settle: true });
    await until("it looked", () => third.status.some((m) => m.type === "kept"), 5000);
    assert.equal(third.status.find((m) => m.type === "kept")!.kept, false);
    await until("it settles", () => third.state().steps > 0, 5000);
  } finally {
    await third.session.close();
  }
});

/**
 * A knit cap as a sphere's top is drawn: 96 points a ring, 18 rings from the pole, so the triangles at the crown are
 * needles (0.5 mm by 5 mm); its rest 40 % smaller around and 10 % along, its hem pinned, over a 170 mm ball.
 */
function cap() {
  const R = 90, segs = 96, rings = 18, v: number[] = [0, 0, R], uv: number[] = [0.5, 1], idx: number[] = [];
  for (let k = 1; k <= rings; k++) {
    const a = (Math.PI / 2) * (k / rings);
    for (let j = 0; j < segs; j++) {
      const b = (2 * Math.PI * j) / segs;
      v.push(R * Math.sin(a) * Math.cos(b), R * Math.sin(a) * Math.sin(b), R * Math.cos(a));
      uv.push(j / segs, 1 - k / rings);
    }
  }
  const at = (k: number, j: number) => 1 + (k - 1) * segs + (j % segs);
  for (let j = 0; j < segs; j++) idx.push(0, at(1, j), at(1, j + 1));
  for (let k = 1; k < rings; k++) for (let j = 0; j < segs; j++) idx.push(at(k, j), at(k + 1, j), at(k + 1, j + 1), at(k, j), at(k + 1, j + 1), at(k, j + 1));
  const hem = Array.from({ length: segs }, (_, j) => at(rings, j));
  const knit: BodyGeom = { featureId: "knit", bodyId: "knit", center: [0, 0, R / 2], radius: R, vertices: new Float32Array(v), indices: new Uint32Array(idx), uv: new Float32Array(uv), isMesh: true };
  const b: number[] = [], bi: number[] = [], r = 85, n = 24;
  for (let k = 0; k <= n; k++) for (let j = 0; j < n; j++) { const a = (Math.PI * k) / n, c = (2 * Math.PI * j) / n; b.push(r * Math.sin(a) * Math.cos(c), r * Math.sin(a) * Math.sin(c), r * Math.cos(a)); }
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) { const p = k * n + j, q = k * n + ((j + 1) % n); bi.push(p, p + n, q + n, p, q + n, q); }
  const ball: BodyGeom = { featureId: "ball", bodyId: "ball", center: [0, 0, 0], radius: r, vertices: new Float32Array(b), indices: new Uint32Array(bi), isMesh: false };
  const features = { knit: { id: "knit", type: "meshBody" }, ball: { id: "ball", type: "sphere" } };
  const doc = { name: "cap", features, order: ["knit", "ball"], dynamics: { activation: { cloth: "always" }, bindings: [{ feature: "knit", solver: "cloth", pins: hem, collide: ["ball"], restScale: [0.6, 0.9], friction: 0.6 }, { feature: "ball", solver: "rigid", fixed: true }] } } as unknown as ThreeDDocument;
  return documentToSimScene(doc, [knit, ball], { phase: "edit", clothSubsteps: 16 });
}

test("a knit cap whose crown is a fan of needles comes to rest over a ball: the compiler joins its points nearer than its radius", () => {
  const compiled = cap(), cloth = (compiled.scene.particles as Record<string, unknown>[]).find((p) => p.kind === "cloth") as unknown as { radius: number; cloth: { mesh: { vertices: number[]; indices: number[] } } };
  const meta = compiled.bodies.find((b) => b.kind === "cloth")!, joined = cloth.cloth.mesh.vertices.length / 3;
  assert.ok(joined < 1 + 96 * 18, `the crown's points are joined: ${joined} particles for ${1 + 96 * 18} points`);
  assert.equal(meta.vertexMap?.length, 1 + 96 * 18, "every drawn point has its particle");
  assert.ok(cloth.radius > 0);
  // Stepped: within 2 s of scene time it is still (the sleep test: under 2 mm/s), and it lies over the ball.
  const world = new EngineWorld(compiled);
  try {
    let still = 0;
    for (let k = 0; k < 480 && still < 0.5; k++) {
      world.engine.step();
      still = world.motion() < STILL ? still + world.engine.dt : 0;
    }
    assert.ok(still >= 0.5, `still for half a second within 2 s (now ${(world.motion() * 1000).toFixed(1)} mm/s)`);
    const x = world.frame().points.knit!;
    for (let i = 0; i < x.length; i += 3) assert.ok(Math.hypot(x[i]!, x[i + 1]!, x[i + 2]!) > 85, "over the ball, not through it");
  } finally {
    world.dispose();
  }
});

test("a world with a rod kept at rest starts there: the arrays a rod's step makes when it first needs them are made from the kept ones", () => {
  // A 100 mm cord pinned at both ends (the exocortex helmet's ribbons and hair are rods; its kept rest never started
  // while a fresh world lacked the work arrays a step had made).
  const strand = Array.from({ length: 11 }, (_, i) => [i * 0.01, 0, 0.5]);
  const scene = { name: "cord", hz: 240, particles: [{ id: "cord", kind: "rod", rod: { strands: [strand], section: { d: 0.001 }, law: { density: 0.001, stretch: 100, bend: 1e-6, twist: 1e-6 }, attach: [{ node: 0, hold: "pin", at: strand[0] }, { node: 10, hold: "pin", at: strand[10] }] } }] };
  const compiled = { scene, bodies: [], joints: [], contacts: [], colliders: [], rods: [], unmapped: [] } as never;
  const a = new EngineWorld(compiled), b = new EngineWorld(compiled);
  try {
    for (let i = 0; i < 24; i++) a.engine.step();
    assert.equal(b.startSettled(a.settledState()), true, "the fresh world takes the kept state");
    const xa = a.engine.particles[0]!.set.x, xb = b.engine.particles[0]!.set.x;
    assert.deepEqual(Array.from(xb.subarray(0, 33)), Array.from(xa.subarray(0, 33)), "where it was kept");
  } finally {
    a.dispose();
    b.dispose();
  }
});

test("a world built from what it is compiled from is compiled in the host: the page gets the compiler's scene, and a newer build replaces one not yet compiled", async () => {
  const p = page();
  try {
    // Two builds sent at once, as the page sends one per rebuild of a large design: only the newer is compiled.
    const older = p.load({ source: drapedInput({ shell: false }), settle: true });
    const newer = p.load({ source: drapedInput(), settle: true });
    assert.equal(await older, null, "the older load is replaced");
    assert.equal(await newer, p.session);
    assert.equal(p.compiled.length, 1, "the older build was never compiled");
    assert.deepEqual(unpackCompiled(p.compiled[0]), draped(), "the scene is the compiler's own");
    assert.equal(p.loaded.length, 1, "the page has the scene, then the world");
    // Let go before it compiles: nothing is built.
    void p.load({ source: drapedInput(), settle: true });
    p.session.unload();
    await pause(50);
    assert.equal(p.compiled.length, 1, "a build let go before its compile is not compiled");
  } finally {
    await p.session.close();
  }
});

test("the page's compiled scene holds each hull's points packed, off its JS heap; a world loaded again from that copy is the compiler's", async () => {
  // Factory D's hulls as small arrays were 590 MB of the page's heap, and the page ran out of memory on Play (2026-11-30).
  const c: number[] = [];
  for (const x of [-100, 100]) for (const y of [-100, 100]) for (const z of [40, 100]) c.push(x, y, z);
  const block: BodyGeom = { featureId: "block", bodyId: "block", center: [0, 0, 70], radius: 145, vertices: new Float32Array(c), indices: new Uint32Array([0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3]), isMesh: false };
  const doc = { name: "block", features: { block: { id: "block", type: "box" } }, order: ["block"], dynamics: { bindings: [{ feature: "block", solver: "rigid" }] } } as unknown as ThreeDDocument;
  const input: SimSceneInput = { doc, geoms: [block], options: { phase: "simulation" } };
  const p = page(), again = page();
  try {
    assert.equal(await p.load({ source: input, settle: false }), p.session);
    const hull = (p.compiled[0]!.scene.bodies as { shape: { type: string; points?: unknown; packed?: unknown } }[]).find((b) => b.shape.type === "hull")!;
    assert.ok(hull.shape.packed instanceof Float64Array && hull.shape.points === undefined, "the page's hull is packed");
    assert.deepEqual(unpackCompiled(p.compiled[0]), documentToSimScene(doc, [block], { phase: "simulation" }), "unpacked, it is the compiler's to the last digit");
    // A page that moves its world (a server place) or comes back to it loads the world from its copy.
    assert.equal(await again.load({ compiled: p.compiled[0]!, settle: false }), again.session);
    assert.deepEqual(again.failures, []);
    assert.equal(again.loaded.length, 1);
  } finally {
    await p.session.close();
    await again.session.close();
  }
});

test("a scene's declared bodies come with the engine's frame: the page poses its cube by it, and it moves in the view as it falls", async () => {
  // 2026-11-26: a view frame carried the engine's frame only for a scene with people, so the relay's cubes and the cube
  // scene's cube stood where they started in the 3D view while their world played (ui/sceneShapes.ts poses by it).
  const doc = { name: "drop", features: {}, order: [], scene: { hz: 240, bodies: [{ id: "floor", shape: { type: "box", hx: 1, hy: 1, hz: 0.05 }, at: [0, 0, -0.05], type: "fixed" }, { id: "cube", shape: { type: "box", hx: 0.02, hy: 0.02, hz: 0.02 }, at: [0, 0, 0.5], mass: 0.1 }] } } as unknown as ThreeDDocument;
  const p = page();
  try {
    await p.load({ source: { doc, geoms: [], options: { phase: "edit" } }, settle: false });
    p.clock(1);
    await until("a frame of the falling cube", () => p.seen.some((f) => f.frame), 10000, p.state);
    const layout = (p.loaded.at(-1) as unknown as { layout: { bodies: { id: string; at: number }[] } }).layout;
    const at = layout.bodies.find((b) => b.id === "cube")!.at, z = (f: SimFrame) => (f.frame as Float64Array)[at + 2]!;
    await until("the cube falls in the frames the page gets", () => p.seen.filter((f) => f.frame).some((f) => z(f) < 0.45), 10000, p.state);
    assert.ok(p.seen.filter((f) => f.view).every((f) => f.frame), "every view frame carries the engine's frame");
  } finally {
    await p.session.close();
  }
});

test("the viewport's live world gives its host the robots' definitions and the policies' files: a G1 named by a relative ref, as by an address, stands on its walking policy", async () => {
  // Factory C (2026-11-21): the compile placed the G1s as their bodies, but the host's engine was given no definition and
  // no walking policy, so both G1s' locomotion stopped ("no definition of g1-kitting was given"), whatever the ref.
  const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
  const { declared } = (await import(path.join(ROOT, "tests/workbench/ontology-files.mjs"))) as { declared(file: string): Promise<unknown> };
  const g1 = await declared(path.join(ROOT, "working/home+user-commandagi+global/devices/unitree-g1-dex3/definition.tsx"));
  const walk = readFileSync(path.join(ROOT, "working/home+user-commandagi+global/devices/unitree-g1/policies/walk.onnx"));
  for (const ref of ["../../devices/unitree-g1-dex3/definition.tsx", "cloud://home/user-commandagi/global/devices/unitree-g1-dex3/definition.tsx"]) {
    const model = "../../devices/unitree-g1/policies/walk.onnx";
    const doc = { name: "g1", features: {}, order: [], dynamics: {}, scene: {
      hz: 500, bodies: [{ id: "floor", type: "fixed", shape: { type: "box", hx: 5, hy: 5, hz: 0.05 }, at: [0, 0, -0.05], friction: 1 }],
      robots: [{ id: "g1", device: ref, at: [0, 0, 0] }],
      policies: [{ id: "g1-loco", kind: "locomotion", unit: "g1", model, mode: "stand" }],
    } } as unknown as ThreeDDocument;
    const port = hostPort({ importModule: async (url) => (url === "rapier" ? { default: RAPIER } : { ...designScene, build: "test", keptStore: () => null }) });
    const sim = LiveSim.start(() => port)!;
    try {
      let world: LiveWorld | null = null;
      // As the viewport builds it (Viewport.tsx buildSimWorld): the definitions it read by the scene's refs, and the files its policies name.
      sim.build({ doc, geoms: [], options: { devices: { [ref]: g1 } } }, false, (w) => void (world = w), () => {}, { [model]: new Uint8Array(walk) });
      sim.clock(4);
      await until(`${ref}: the G1's locomotion decides`, () => !!world && (world.phases.has("g1-loco") || world.stopped.size > 0), 60000);
      assert.deepEqual(Object.fromEntries(world!.stopped), {}, `${ref}: no policy stops`);
      assert.ok(world!.phases.get("g1-loco"), `${ref}: its locomotion says its phase`);
    } finally {
      sim.terminate();
    }
  }
});

test("a live scene robot stepped by its joints poses its UnitLayer meshes via unitPoseInRun and resets cleanly", async () => {
  // 2026-11-27: Play in the 3D app previously only posed body-driven robots (setLiveBodies looked up body.<id>.x) and
  // skipped joint-driven scene.robots, leaving the relay's three arms frozen while the cubes moved.
  const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
  const { declared } = (await import(path.join(ROOT, "tests/workbench/ontology-files.mjs"))) as { declared(file: string): Promise<Record<string, unknown>> };
  const { UnitLayer, unitNodeMatrices } = await import("../ui/ui/unitLayer");
  const { framePoser } = await import("@commandagi/world/sim-mesh.js");
  const ref = "../../devices/so101-follower-arm/definition.tsx";
  const so101 = await declared(path.join(ROOT, "working/home+user-commandagi+global/devices/so101-follower-arm/definition.tsx"));
  const links = (so101.links ?? []) as { node: string }[];
  const tri = (name: string) => ({ name, positions: Float32Array.of(0, 0, 0, 10, 0, 0, 0, 10, 0) });
  const doc = {
    name: "so101-live",
    features: {},
    order: [],
    dynamics: {},
    scene: {
      hz: 240,
      robots: [{ id: "arm", device: ref, at: [0, 0, 0], joints: { shoulder_pan: 0, shoulder_lift: 0, elbow_flex: 0, wrist_flex: 0, wrist_roll: 0, gripper: 0 } }],
    },
  } as unknown as ThreeDDocument;
  const host = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  const layer = new UnitLayer(host, {
    model: async () => ({ meshes: links.map((l) => tri(l.node)), links: so101.links as never, channels: so101.channels as never }),
  });
  const unit = { key: "arm", id: "arm", device: ref, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const };
  layer.setUnits([{ ...unit, matrix: [...unit.matrix] }]);
  await pause(10);

  const port = hostPort({ importModule: async (url) => (url === "rapier" ? { default: RAPIER } : { ...designScene, build: "test", keptStore: () => null }) });
  const sim = LiveSim.start(() => port)!;
  try {
    let world: LiveWorld | null = null;
    sim.build({ doc, geoms: [], options: { devices: { [ref]: so101 } } }, false, (w) => void (world = w), () => {});
    await until("live world built", () => !!world && !!sim.sim.layout, 10000);
    await sim.sim.command("ctrl", { robotId: "arm", targets: { shoulder_pan: 1.0, elbow_flex: 0.7 } });
    await world!.step(0.6);
    await until("live frame received", () => !!world!.raw, 10000);

    const layout = sim.sim.layout!;
    const raw = world!.raw!;
    const { poseOf } = framePoser(layout, raw);
    const tipNode = links.at(-1)!.node;
    const beforeRoot = layer.drawnRoot("arm", tipNode)!;
    const posed = layer.setLiveBodies(poseOf, () => null, new Set(["arm"]), { fields: layout.fields, row: raw });
    assert.deepEqual(posed, ["arm"], "the joint-driven robot is reported as posed");
    const afterRoot = layer.drawnRoot("arm", tipNode)!;
    const moved = Math.hypot(afterRoot[0]! - beforeRoot[0]!, afterRoot[1]! - beforeRoot[1]!, afterRoot[2]! - beforeRoot[2]!);
    assert.ok(moved > 20, `the tip link moved in the live view (${moved.toFixed(1)} mm)`);

    // Must match the exact matrix that replay's unitNodeMatrices / unitPoseInRun computes for the same frame.
    const expected = unitNodeMatrices({ ...unit, matrix: [...unit.matrix] }, { links: so101.links as never, channels: so101.channels as never }, { fields: layout.fields, row: Array.from(raw), reality: "simulation" }).get(tipNode)!;
    assert.ok(Math.hypot(afterRoot[0]! - expected[12]!, afterRoot[1]! - expected[13]!, afterRoot[2]! - expected[14]!) < 1e-3, "live pose matches replay's unitPoseInRun");

    // Resetting clears the live pose back to placed pose.
    layer.setLiveBodies(null, () => null, new Set());
    const resetRoot = layer.drawnRoot("arm", tipNode)!;
    assert.ok(Math.hypot(resetRoot[0]! - beforeRoot[0]!, resetRoot[1]! - beforeRoot[1]!, resetRoot[2]! - beforeRoot[2]!) < 1e-3, "reset restores the placed pose");
  } finally {
    sim.terminate();
    layer.dispose();
  }
});
