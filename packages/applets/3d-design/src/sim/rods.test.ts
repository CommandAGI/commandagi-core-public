// A 3D DOCUMENT'S RODS, FROM THE CODE TO THE SCENE AND BACK (docs/formats.md § a 3D document's rods): a `.3d.tsx` with
// a row of sockets and a jumper wire between two of them compiles to a rod set whose ends are inserted in those
// sockets, which the engine steps with the wire resting above the board; a bend past yield made by a force drag writes
// the wire's points back into the code, and the file read again has them; a drag that springs back writes nothing.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/sim/rods.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateSim } from "@commandagi/world/sim.js";
import { parseMaterialsCsv } from "@commandagi/3d-core/engineering";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentToSimScene, type BodyGeom } from "./compile";
import { EngineWorld, ensureRapier } from "./engine-world";
import { rodBendEdit, rodPinEdit } from "./write-back";
import { objPolylines } from "@commandagi/3d-core/rod";
import { newDocument } from "@commandagi/3d-core/document";
import { bodiesById, documentPorts, documentRods } from "../ui/model/rods";
import { openDeclared, writeThreeD } from "../ui/model/data-files";
import { createDocumentStore } from "../ui/store/document";

await ensureRapier();
const REPO = new URL("../../../../../", import.meta.url);
const tables = [
  ...parseMaterialsCsv(readFileSync(new URL("working/home+user-commandagi+global/materials/rods.csv", REPO), "utf8"), "rods.csv"),
  ...parseMaterialsCsv(readFileSync(new URL("working/home+user-commandagi+global/materials/engineering.csv", REPO), "utf8"), "engineering.csv"),
];

const SOURCE = `export default () => (
  <part name="Strip">
    <box id="board" name="Board" center={[0, 0, 4.25]} size={[60, 20, 8.5]} operation="new" />
    <port id="a" body="board" at={[-25.4, 0, 8.5]} axis={[0, 0, -1]} hold="insert" depth={6} retention={1} count={21} pitch={2.54} />
    <rod id="j1" name="Jumper" material="WIRE-22AWG-SOLID-PVC" from={{ port: "a3" }} to={{ port: "a12" }} slack={0.3} />
    <slot name="dynamics" value={{ activation: { rod: "always" } }} />
  </part>
);
`;

async function opened(source = SOURCE) {
  const graph = runCodeSource({ path: "Strip.3d.tsx", source, inputs: {}, files: {}, trace: true }).graph;
  return { graph, doc: await openDeclared(graph) };
}
/** The board as the viewport hands it to the compiler: its box's triangles (mm). */
const board: BodyGeom = (() => {
  const [hx, hy] = [30, 10], z0 = 0, z1 = 8.5;
  const v = [-hx, -hy, z0, hx, -hy, z0, hx, hy, z0, -hx, hy, z0, -hx, -hy, z1, hx, -hy, z1, hx, hy, z1, -hx, hy, z1];
  const i = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  return { featureId: "board", bodyId: "board", center: [0, 0, 4.25], radius: Math.hypot(30, 10, 4.25), vertices: new Float32Array(v), indices: new Uint32Array(i), isMesh: false };
})();
function compiled(doc: ThreeDDocument) {
  const ports = documentPorts(doc, []);
  const { rods, errors } = documentRods(doc, [], ports, bodiesById(["board"]));
  assert.deepEqual(errors, {});
  return { rods, compiled: documentToSimScene(doc, [board], { phase: "edit", rods, materials: tables }) };
}

test("a jumper between two sockets in code compiles to a rod set inserted in them, and rests above the board", async () => {
  const { doc } = await opened();
  const { rods, compiled: c } = compiled(doc);
  assert.deepEqual(c.unmapped, []);
  validateSim(c.scene as never);
  const set = (c.scene.particles as Record<string, any>[]).find((p) => p.kind === "rod")!;
  // Its section is the wire row's two layers (metres); its ends are in sockets a3 and a12 of the board.
  assert.deepEqual(set.rod.section.layers.map((l: { d: number }) => l.d), [0.000644, 0.00145]);
  const ends = set.rod.attach as { hold: string; body: string; at: number[]; axis: number[]; depth: number; retention: number }[];
  assert.deepEqual(ends.map((e) => [e.hold, e.body, e.depth, e.retention]), [["insert", "board", 0.006, 1], ["insert", "board", 0.006, 1]]);
  const mouth = (k: number) => [(-25.4 + 2.54 * (k - 1)) / 1000, 0, (8.5 - 4.25) / 1000];
  for (const [e, k] of [[ends[0]!, 3], [ends[1]!, 12]] as const) e.at.forEach((x, d) => assert.ok(Math.abs(x - mouth(k)[d]!) < 1e-9, `the end at socket a${k}`));
  // Laid with 30 % slack over the 22.86 mm between the sockets, plus 0.8 of each socket's depth.
  const L = rods[0]!.strands[0]!.slice(1).reduce((s, p, i) => s + Math.hypot(...p.map((x, d) => x - rods[0]!.strands[0]![i]![d]!) as [number, number, number]), 0);
  assert.ok(Math.abs(L - (1.3 * 22.86 + 2 * 4.8)) < 0.05, `the wire's length: ${L} mm`);
  const world = new EngineWorld(c);
  for (let i = 0; i < 240; i++) world.engine.step();
  const strand = world.frame().rods.j1!.strands[0]!, r = 0.725;
  for (let i = 0; i < strand.length; i += 3) {
    const x = strand[i]!, z = strand[i + 2]!;
    // Inside a socket's hole it is below the top; everywhere else it is above it by its radius.
    const inHole = [3, 12].some((k) => Math.abs(x - (-25.4 + 2.54 * (k - 1))) < 0.8);
    if (!inHole) assert.ok(z >= 8.5 + r - 0.05, `node ${i / 3} at z ${z} mm rests above the board`);
  }
  assert.ok(world.rodSpeed() < 0.02, `the wire has settled: ${world.rodSpeed()} m/s`);
});

test("a wire bent past yield by a force drag writes its bent rest shape into the code; one that springs back writes nothing", async () => {
  const o = await opened();
  const { compiled: c } = compiled(o.doc);
  const world = new EngineWorld(c);
  for (let i = 0; i < 120; i++) world.engine.step();
  const built = world.rodRest("j1")!;
  // A small push that the wire springs back from: 0.02 N at its top, let go.
  const meta = c.rods.find((r) => r.featureId === "j1")!, [first, n] = meta.strands[0]!, mid = first + Math.floor(n / 2);
  const top = world.particleAt(meta.sceneId, mid)!;
  world.grabParticle(meta.sceneId, mid, [top[0], top[1], top[2] - 0.3], 0.002, 50);
  for (let i = 0; i < 60; i++) world.engine.step();
  world.releaseParticle(false);
  for (let i = 0; i < 120; i++) world.engine.step();
  assert.equal(rodBendEdit(world, "j1", built), null, "a deformation that springs back is not written");
  // Pull its top 12 mm sideways: copper past yield keeps the bend.
  world.grabParticle(meta.sceneId, mid, [top[0], top[1] + 12, top[2]]);
  for (let i = 0; i < 240; i++) world.engine.step();
  world.releaseParticle(false);
  for (let i = 0; i < 240; i++) world.engine.step();
  const edit = rodBendEdit(world, "j1", built) as { points: [number, number, number][] } | null;
  assert.ok(edit && edit.points.length >= 3, "the bend is written as the rod's points");
  const sideways = Math.max(...edit!.points.map((p) => Math.abs(p[1])));
  assert.ok(sideways > 4, `the written points keep the bend: ${sideways} mm off the board's centre line`);
  // The editor's own action and save: the code has the points, and reads back to them.
  const store = createDocumentStore();
  store.setState({ doc: structuredClone(o.doc), past: [], future: [], lastTag: null });
  store.getState().updateFeature("j1", edit as never);
  const w = writeThreeD(SOURCE, o.graph, o.doc, store.getState().doc, "Strip");
  assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
  const text = (w as { text: string }).text;
  assert.match(text, /<rod id="j1"[^>]*points=\{\[\[/, "the <rod> element has its points");
  const again = await openDeclared(runCodeSource({ path: "Strip.3d.tsx", source: text, inputs: {}, files: {} }).graph);
  assert.deepEqual((again.features.j1 as { points?: unknown }).points, edit!.points);
});

test("a rod's middle pinned where a force drag let it go with Shift is written as its pins, and the code holds it there", async () => {
  const o = await opened();
  const { compiled: c } = compiled(o.doc);
  const world = new EngineWorld(c);
  for (let i = 0; i < 120; i++) world.engine.step();
  const meta = c.rods.find((r) => r.featureId === "j1")!, [first, n] = meta.strands[0]!, mid = first + Math.floor(n / 2);
  const top = world.particleAt(meta.sceneId, mid)!;
  // Lifted 4 mm and let go with Shift: the point stays where it was let go.
  world.grabParticle(meta.sceneId, mid, [top[0], top[1], top[2] + 4]);
  for (let i = 0; i < 240; i++) world.engine.step();
  world.releaseParticle(true);
  const held = world.particleAt(meta.sceneId, mid)!;
  const edit = rodPinEdit(world, o.doc, "j1", mid) as { pins: { along: number; at: [number, number, number] }[] };
  assert.equal(edit.pins.length, 1);
  assert.ok(edit.pins[0]!.at.every((x, d) => Math.abs(x - held[d]!) < 0.01), "the pin is where the point was let go");
  assert.ok(held[2] > top[2] + 2, `the point was lifted: ${held[2]} mm`);
  // Written to the code and read back, the rod's node at that distance along it is held there from the start.
  const store = createDocumentStore();
  store.setState({ doc: structuredClone(o.doc), past: [], future: [], lastTag: null });
  store.getState().updateFeature("j1", edit as never);
  const w = writeThreeD(SOURCE, o.graph, o.doc, store.getState().doc, "Strip");
  assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
  const text = (w as { text: string }).text;
  assert.match(text, /<rod id="j1"[^>]*pins=\{\[\{/, "the <rod> element has its pins");
  const again = await openDeclared(runCodeSource({ path: "Strip.3d.tsx", source: text, inputs: {}, files: {} }).graph);
  const c2 = compiled(again).compiled;
  validateSim(c2.scene as never);
  const w2 = new EngineWorld(c2);
  for (let i = 0; i < 240; i++) w2.engine.step();
  const m2 = c2.rods.find((r) => r.featureId === "j1")!;
  const nodes = w2.frame().rods.j1!.strands[0]!;
  let nearest = Infinity;
  for (let i = 0; i < nodes.length; i += 3) nearest = Math.min(nearest, Math.hypot(nodes[i]! - held[0], nodes[i + 1]! - held[1], nodes[i + 2]! - held[2]));
  assert.ok(nearest < 0.01, `a node of the rebuilt wire is held at the pin: ${nearest} mm`);
  assert.equal(m2.strands[0]![1], n, "the same nodes");
});

test("<rod file> reads an OBJ's polylines as its strands, root first, and holds each root on its body", () => {
  const obj = "# two strands\nv 0 0 10\nv 0 0 20\nv 0 2 29\nv 5 0 10\nv 5 0 20\nv 5 2 29\nf 1 2 3\nl 1 2 3\nl 4 5 -1\n";
  const strands = objPolylines(obj);
  assert.deepEqual(strands, [[[0, 0, 10], [0, 0, 20], [0, 2, 29]], [[5, 0, 10], [5, 0, 20], [5, 2, 29]]]);
  assert.throws(() => objPolylines("v 0 0 0\nl 1 2\n"), /vertex 2/);
  const doc = {
    ...newDocument("Head"),
    features: { hair: { id: "hair", type: "rod", name: "Hair", file: "hair.obj", section: { d: 0.07 }, from: { body: "board", hold: "solder" } } },
  } as unknown as ThreeDDocument;
  const unread = documentRods(doc, [], [], bodiesById(["board"]));
  assert.match(unread.errors.hair!, /hair\.obj, which is not read yet/);
  const { rods, errors } = documentRods(doc, [], [], bodiesById(["board"]), undefined, (f) => (f.file === "hair.obj" ? strands : null));
  assert.deepEqual(errors, {});
  assert.deepEqual(rods[0]!.strands, strands);
  assert.deepEqual([rods[0]!.from!.hold, rods[0]!.from!.body, rods[0]!.from!.at], ["solder", "board", [0, 0, 10]]);
});

test("guide strands (`guides`, a head of hair) are stepped at their own points, pass through each other, one sub-step a step", () => {
  const strands: [number, number, number][][] = [0, 1, 2].map((k) => [0, 1, 2, 3].map((i) => [k * 0.05, 0, 10 + 10 * i] as [number, number, number]));
  const doc = { ...newDocument("Head"), features: { hair: { id: "hair", type: "rod", name: "Hair", strands, material: "PA12", section: { d: 0.07 }, from: { body: "scalp", hold: "solder" }, guides: true } } } as unknown as ThreeDDocument;
  const { rods } = documentRods(doc, [], [], bodiesById(["scalp"]));
  const c = documentToSimScene({ ...doc, dynamics: { activation: { rod: "always" } } }, [], { phase: "edit", rods, materials: tables });
  validateSim(c.scene as never);
  const set = (c.scene.particles as Record<string, any>[]).find((p) => p.kind === "rod")!;
  assert.deepEqual(set.rod.strands.map((s: unknown[]) => s.length), [4, 4, 4], "each strand at its own four points");
  assert.equal(set.rod.strand_contact, false);
  assert.equal(set.rod.substeps, 1);
  assert.equal(set.iterations, 1);
  // Each strand is held where it grows (its own first point), not at the first strand's.
  assert.deepEqual(set.rod.attach.map((a: { node: number; at: number[] }) => [a.node, a.at.map((x) => Math.round(x * 1e5) / 1e5)]), [0, 1, 2].map((k) => [4 * k, [k * 0.00005, 0, 0.01]]));
  // 0.05 mm apart (closer than their 0.07 mm), they stay so: they do not push each other apart.
  const world = new EngineWorld(c);
  for (let i = 0; i < 24; i++) world.engine.step();
  const s = world.frame().rods.hair!.strands;
  assert.ok(Math.abs(s[1]![0]! - s[0]![0]!) < 0.06, `guides pass through each other: ${s[1]![0]! - s[0]![0]!} mm apart`);
});

test("an end held on the feature that placed a body (`scalp`) is held on the body the rebuild made of it (`mesh_scalp`)", () => {
  const strands: [number, number, number][][] = [[[0, 0, 10], [0, 0, 20], [0, 0, 30]]];
  const doc = { ...newDocument("Head"), features: { hair: { id: "hair", type: "rod", name: "Hair", strands, section: { d: 0.07 }, from: { body: "scalp", hold: "solder" } } } } as unknown as ThreeDDocument;
  const { rods, errors } = documentRods(doc, [], [], bodiesById([{ id: "mesh_scalp", featureIds: ["scalp"] }]));
  assert.deepEqual(errors, {});
  assert.equal(rods[0]!.from!.body, "mesh_scalp");
  // A body's own id still names it.
  assert.equal(documentRods(doc, [], [], bodiesById(["scalp"])).rods[0]!.from!.body, "scalp");
});

/** Ribbon cables (one material and section) laid each with its own `up`, and a head of hair; each binding names what it meets. */
function cablesAndHair(collide: boolean) {
  const ribbon = (y: number, up: [number, number, number]) => ({ type: "rod", section: { w: 6.5, h: 0.15 }, material: "PA12", strands: [[[-20, y, 30], [0, y, 30], [20, y, 30]]], up });
  const hair: [number, number, number][][] = [0, 1].map((k) => [0, 1, 2].map((i) => [k, 40, 10 + 5 * i] as [number, number, number]));
  const features: Record<string, unknown> = {
    c1: { id: "c1", name: "c1", ...ribbon(0, [0, 0, 1]) },
    c2: { id: "c2", name: "c2", ...ribbon(10, [0, 1, 0]) },
    c3: { id: "c3", name: "c3", ...ribbon(20, [0, 0, 1]) },
    hair: { id: "hair", type: "rod", name: "Hair", strands: hair, material: "PA12", section: { d: 0.07 }, guides: true },
  };
  const bindings = collide ? [...["c1", "c2", "c3"].map((f) => ({ feature: f, solver: "rod", collide: ["board", "c1", "c2", "c3"] })), { feature: "hair", solver: "rod", collide: ["board"] }] : [];
  const doc = { ...newDocument("Head"), features, dynamics: { activation: { rod: "always" }, bindings } } as unknown as ThreeDDocument;
  const { rods, errors } = documentRods(doc, [], [], bodiesById(["board"]));
  assert.deepEqual(errors, {});
  return documentToSimScene(doc, [board], { phase: "edit", rods, materials: tables });
}

test("ribbons of one kind laid each with its own `up` are one rod set, each strand with its up; a rod binding's collide leaves out the rods it does not name", () => {
  const c = cablesAndHair(true);
  validateSim(c.scene as never);
  const sets = (c.scene.particles as Record<string, any>[]).filter((p) => p.kind === "rod");
  const cables = sets.find((s) => s.rod.strands.length === 3)!, hair = sets.find((s) => s !== cables)!;
  assert.equal(sets.length, 2, "the three ribbons are one set, the hair another");
  assert.deepEqual(cables.rod.up, [[0, 0, 1], [0, 1, 0], [0, 0, 1]], "each strand keeps its own up");
  // Each strand's first edge has its own d1: the rotation of x by its frame, along its up.
  const world = new EngineWorld(c);
  const set = world.engine.particles.find((p) => p.spec.id === cables.id)!.set as unknown as { rod: { q: Float64Array; start: Int32Array } };
  const d1 = (e: number) => {
    const [x, y, z, w] = Array.from(set.rod.q.subarray(4 * e, 4 * e + 4)) as [number, number, number, number];
    return [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)].map((v) => Math.round(v * 1e6) / 1e6 + 0);
  };
  const firstEdge = (s: number) => set.rod.start[s]! - s;
  assert.deepEqual([0, 1, 2].map((s) => d1(firstEdge(s))), [[0, 0, 1], [0, 1, 0], [0, 0, 1]]);
  // The cables meet each other (one set) and the board; the hair only the board: neither tests the other.
  assert.ok(!(cables.collide as string[]).includes(hair.id), `the cables do not test the hair: ${cables.collide}`);
  assert.ok(!(hair.collide as string[]).includes(cables.id), `the hair does not test the cables: ${hair.collide}`);
  // With no binding naming them, every rod set meets every other (as before).
  const open = (cablesAndHair(false).scene.particles as Record<string, any>[]).filter((p) => p.kind === "rod");
  assert.equal(open.length, 2);
  for (const s of open) assert.ok((s.collide as string[]).some((id) => open.some((o) => o !== s && o.id === id)), "unnamed, a set meets the others");
  for (let i = 0; i < 24; i++) world.engine.step();
  for (const s of Object.values(world.frame().rods)) for (const a of s.strands) assert.ok(a.every(Number.isFinite), "finite");
});

test("a cloth whose binding names the bodies it collides with meets the rod sets too, after those bodies", () => {
  const v: number[] = [], idx: number[] = [], n = 5;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) v.push(-20 + 10 * i, -20 + 10 * j, 40);
  for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) { const a = j * n + i; idx.push(a, a + 1, a + n + 1, a, a + n + 1, a + n); }
  const sheet: BodyGeom = { featureId: "knit", bodyId: "knit", center: [0, 0, 40], radius: 30, vertices: new Float32Array(v), indices: new Uint32Array(idx), isMesh: true };
  const features: Record<string, unknown> = {
    knit: { id: "knit", type: "meshBody" },
    c1: { id: "c1", name: "c1", type: "rod", section: { w: 6.5, h: 0.15 }, material: "PA12", strands: [[[-20, 0, 30], [0, 0, 30], [20, 0, 30]]], up: [0, 0, 1] },
  };
  const bindings = [{ feature: "knit", solver: "cloth", collide: ["board"] }, { feature: "c1", solver: "rod", collide: ["board"] }];
  const doc = { ...newDocument("Knit"), features, dynamics: { activation: { cloth: "always", rod: "always" }, bindings } } as unknown as ThreeDDocument;
  const { rods, errors } = documentRods(doc, [], [], bodiesById(["board"]));
  assert.deepEqual(errors, {});
  const c = documentToSimScene(doc, [sheet, board], { phase: "edit", rods, materials: tables });
  const parts = c.scene.particles as Record<string, any>[], cloth = parts.find((p) => p.kind === "cloth")!, rod = parts.find((p) => p.kind === "rod")!;
  const boardId = c.bodies.find((b) => b.bodyId === "board")!.sceneId;
  assert.deepEqual(cloth.collide, [boardId, rod.id], "the board it names, then the rod set");
});

test("a long ribbon's default segment is a length cap, and a segment longer than the bend at a held end is said", () => {
  // 365 mm of ribbon: 0.5 rad steps round a 4 mm radius quarter turn at its held start, then straight away.
  const path: number[][] = [];
  for (let a = 0; a <= Math.PI / 2 + 1e-9; a += 0.5) path.push([4 * Math.sin(a), 0, 4 - 4 * Math.cos(a)]);
  const bend = path.at(-1)!;
  for (let x = bend[0]! + 5; x <= 365; x += 5) path.push([x, 0, bend[2]!]);
  const build = (segment?: number) => {
    const features: Record<string, unknown> = {
      r1: { id: "r1", name: "r1", type: "rod", section: { w: 6.5, h: 0.15 }, material: "PA12", strands: [path], up: [0, 1, 0], ...(segment ? { segment } : {}) },
    };
    const doc = { ...newDocument("Flex"), features, dynamics: { activation: { rod: "always" }, bindings: [{ feature: "r1", solver: "rod", collide: ["board"] }] } } as unknown as ThreeDDocument;
    const { rods, errors } = documentRods(doc, [], [], bodiesById(["board"]));
    assert.deepEqual(errors, {});
    const held = rods.map((r) => ({ ...r, from: { body: "board", hold: "pin" as const, at: path[0]! } }));
    return documentToSimScene(doc, [board], { phase: "edit", rods: held as never, materials: tables });
  };
  const byDefault = build();
  const nodes = (byDefault.scene.particles as Record<string, any>[]).find((p) => p.kind === "rod")!.rod.strands[0].length;
  assert.equal(byDefault.rods[0]!.segment, 2, "a ribbon of 365 mm is laid at the cap, not at 365 / 24 = 15.2 mm");
  assert.ok(nodes > 180 && nodes < 190, `${nodes} nodes`);
  assert.deepEqual(byDefault.unmapped.filter((u) => u.startsWith("rod r1")), [], "the cap follows a 4 mm bend");
  const coarse = build(15.2).unmapped.filter((u) => u.startsWith("rod r1"));
  assert.equal(coarse.length, 1);
  assert.match(coarse[0]!, /segment \(15\.2 mm\) is longer than its bend radius \(3\.\d+ mm\) near its held start/);
});
