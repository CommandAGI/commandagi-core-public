// TOUCH ON THE SHIPPED BREADBOARD, through the viewport's simulation session (the real host, the 3D document's scene
// module and the engine, in this thread): a resistor placed over row e while editing is a kinematic part, its leads
// free. A press near a lead's tip resolves to that pin end and shows it at once; the part moved down by the session's
// `move` brings its tips to two free sockets (`aligned`); let go, each lead is seated by the session's `seat`, recorded
// with its principal, and the frame shows it in; the seat is written into the placement's `ends`, and the document read
// again holds the leads there. A lead pulled harder than its retention comes out (`pulled-out`) and the edit takes it out
// of `ends`. The press's feedback and the seat are timed, and a frame's connector work is bounded.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/sim/touch.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import RAPIER from "@dimforge/rapier3d-compat";
import { parseMaterialsCsv } from "@commandagi/3d-core/engineering";
import type { ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import { runCodeSource } from "@commandagi/document/code/runner";
import { hostPort } from "@commandagi/adapters/sim-host.js";
import { openSimSession, type SimFrame } from "@commandagi/adapters/sim-session.js";
import type { BodyGeom, CompiledScene, SimSceneInput } from "./compile";
import * as designScene from "./design-scene";
import type { EngineFrame } from "./engine-world";
import { HAND } from "./engine-world";
import { connectorEnds, seatCommand, type ConnectorEnd } from "./connectors";
import { EngineWorld, ensureRapier } from "./engine-world";
import { documentToSimScene } from "./compile";
import { connectorEdit } from "./write-back";
import { bodiesById, documentPorts, documentRods, type PlacedDocument } from "../ui/model/rods";
import { openDeclared } from "../ui/model/data-files";
import { FINGER_PX, resolvePress, socketGrid, socketsNear, type SimSocket, type TouchCandidate } from "@commandagi/world/sim-touch.js";

await ensureRapier();
const REPO = new URL("../../../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, REPO), "utf8");
const tables = [...parseMaterialsCsv(read("working/home+user-commandagi+global/materials/rods.csv"), "rods.csv"), ...parseMaterialsCsv(read("working/home+user-commandagi+global/materials/engineering.csv"), "engineering.csv")];
const file = async (name: string): Promise<ThreeDDocument> => openDeclared(runCodeSource({ path: name, source: read(`assets/electronics/prototyping/${name}`), inputs: {}, files: {} }).graph);
const board = await file("Breadboard 830.3d.tsx"), resistor = await file("Resistor 1-4 W axial.3d.tsx");

/** The bench: the board at the origin, the resistor with its body at `at` and the placement's `ends`. */
function bench(at: Vec3, ends?: Record<string, { to: { port: string } }>) {
  const place = (id: string, fileName: string, position: Vec3) => ({ id, name: id, type: "externalPart", fileName, path: fileName, importer: "3d", placement: { position, quaternion: [0, 0, 0, 1], scale: 1 }, operation: "new" });
  const doc = {
    id: "bench", name: "Bench", units: "mm", planes: {}, parameters: {}, bodyMeta: {}, isAssembly: true,
    features: { bb: place("bb", "Breadboard 830.3d.tsx", [0, 0, 0]), r1: { ...place("r1", "Resistor 1-4 W axial.3d.tsx", at), ...(ends ? { ends } : {}) } },
    dynamics: { activation: { rod: "always" } },
  } as unknown as ThreeDDocument;
  const placed: PlacedDocument[] = [
    { id: "bb", doc: board, placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }, bodyOf: { bb: "bb", board: "bb" } },
    { id: "r1", doc: resistor, placement: { position: at, quaternion: [0, 0, 0, 1], scale: 1 }, bodyOf: { r1: "r1", body: "r1" }, ...(ends ? { ends } : {}) },
  ];
  const ports = documentPorts(doc, placed), { rods, errors } = documentRods(doc, placed, ports, bodiesById(["bb", "r1"]));
  assert.deepEqual(errors, {});
  const box = (id: string, c: Vec3, h: Vec3): BodyGeom => {
    const v: number[] = [];
    for (const sz of [-1, 1]) for (const sy of [-1, 1]) for (const sx of [-1, 1]) v.push(c[0] + sx * h[0], c[1] + sy * h[1], c[2] + sz * h[2]);
    const i = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
    return { featureId: id, bodyId: id, center: c, radius: Math.hypot(...h), vertices: new Float32Array(v), indices: new Uint32Array(i), isMesh: false };
  };
  const input: SimSceneInput = { doc, geoms: [box("bb", [0, 0, 4.25], [82.55, 27.3, 4.25]), box("r1", at, [3.15, 1.25, 1.25])], options: { phase: "edit", rods, ports, materials: tables } };
  return { doc, placed, ports, rods, input };
}

/** The viewport's session of the 3D document's scene module, on the real host in this thread. */
function page() {
  const seen: SimFrame[] = [];
  const port = hostPort({ importModule: async (url) => (url === "rapier" ? { default: RAPIER } : { ...designScene, build: "test", keptStore: () => null }) });
  const session = openSimSession({ port: () => port, rapierUrl: "rapier", moduleUrl: "design-scene", rest: true, principal: () => "person:touch", onFrame: (m) => void seen.push(m) });
  return { session, seen, frame: () => seen.at(-1)!.view as EngineFrame };
}
const until = async (what: string, ok: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw Error(`not within ${ms} ms: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
};
// Row e's columns 11 and 15, 10.16 mm apart as the resistor's leads are.
const mouth = (col: number): Vec3 => [-78.74 + 2.54 * (col - 1), -3.81, 8.5];

test("a finger presses a lead's tip, moves the part over row e, lets go: both leads are seated, recorded, and written to the placement", async () => {
  // The body over columns 11 to 15, the tips 4 mm over the board: free, too far to be aligned.
  const at: Vec3 = [(mouth(11)[0] + mouth(15)[0]) / 2, -3.81, 8.5 + 11 + 4];
  const { doc, ports, rods, input } = bench(at);
  const p = page();
  try {
    let compiled: CompiledScene | null = null;
    await p.session.load<CompiledScene>({ source: input, settle: false, onCompiled: (c) => void (compiled = c) });
    p.session.play();
    await until("a frame", () => p.seen.length > 0, 10000);
    const scene = compiled! as CompiledScene;
    assert.equal((scene.scene.bodies as { id: string; type?: string }[]).find((b) => b.id === scene.bodies.find((m) => m.bodyId === "r1")!.sceneId)!.type, "kinematic", "a part with leads is kinematic while editing: it is moved, not fixed");
    const rodSet = (scene.scene.particles as { kind: string; rod: { sockets: SimSocket[] } }[]).find((q) => q.kind === "rod")!;
    assert.equal(rodSet.rod.sockets.length, 830, "the board's 830 sockets are the rod set's sockets");
    const byRef = new Map(ports.map((q) => [q.ref, q]));
    const ends = () => connectorEnds(scene, p.frame(), byRef);
    assert.deepEqual(ends().map((e) => [e.featureId, e.end, e.state]), [["r1/leg1", "to", "free"], ["r1/leg2", "to", "free"]], "a lead's soldered end is no connector; its tip is free");

    // THE PRESS: a finger 12 px off leg1's tip, the part's body under it too. A top view at 4 px a millimetre.
    const px = (v: readonly number[]): [number, number] => [v[0]! * 4, -v[1]! * 4];
    const pressAt: [number, number] = [px(ends()[0]!.tip)[0] + 12, px(ends()[0]!.tip)[1]];
    const t0 = performance.now();
    const candidates: TouchCandidate[] = [
      ...ends().map((e) => ({ kind: "pin" as const, id: `${e.featureId}:${e.end}`, screen: px(e.tip), depth: 0 })),
      { kind: "part", id: "r1", screen: pressAt, depth: 0 },
      ...ports.map((q) => ({ kind: "port" as const, id: q.ref, screen: px(q.at), depth: 0 })),
    ];
    const target = resolvePress(pressAt, candidates);
    const shown = ends().find((e) => `${e.featureId}:${e.end}` === target?.id);
    const feedbackMs = performance.now() - t0;
    assert.equal(target?.kind, "pin", `a press within ${FINGER_PX} px of a tip takes the pin, over the part and the sockets under it`);
    assert.equal(shown?.state, "free");
    // What the press shows comes from the newest frame on the page's thread: drawn on the frame after the press.
    assert.ok(feedbackMs < 8, `press to first feedback: ${feedbackMs.toFixed(2)} ms, under half a 60 Hz frame`);
    console.log(`press to first feedback: ${feedbackMs.toFixed(2)} ms (${candidates.length} candidates)`);

    // THE DRAG: the part moved 4 mm down by the session (a kinematic part follows the finger): the tips meet the board
    // at the mouths.
    const moved = await p.session.command("move", { body: scene.bodies.find((m) => m.bodyId === "r1")!.sceneId, to: [at[0] / 1000, at[1] / 1000, (at[2] - 4) / 1000] });
    assert.equal(moved.error, undefined);
    await until("both tips aligned with e11 and e15", () => ends().every((e) => e.state === "aligned"), 5000);
    assert.deepEqual(ends().map((e) => e.port!.ref), ["bb/e11", "bb/e15"]);

    // THE RELEASE: each aligned lead seated by the session's `seat`.
    const aligned = ends(), t1 = performance.now();
    const answers = await Promise.all(aligned.map((e) => p.session.command("seat", seatCommand(e, e.port!))));
    assert.deepEqual(answers.map((a) => a.error), [undefined, undefined]);
    await until("the frame shows both leads seated", () => ends().every((e) => e.state === "seated"), 5000);
    const seatedMs = performance.now() - t1;
    assert.ok(seatedMs < 100, `release to seated: ${seatedMs.toFixed(1)} ms`);
    console.log(`release to seated: ${seatedMs.toFixed(1)} ms`);
    assert.deepEqual(p.session.commandLog().map((c) => [c.verb, c.by]), [["move", "person:touch"], ["seat", "person:touch"], ["seat", "person:touch"]], "each is a command with its principal");
    assert.deepEqual(ends().map((e) => e.port?.ref), ["bb/e11", "bb/e15"], "a seated end names the socket it is in");

    // THE CODE: each seat is the placement's `ends`, as a placement dragged into a socket row writes it.
    let next = doc;
    for (const e of ends()) {
      const edit = connectorEdit(next, e.featureId, e.end, e.port!.ref)!;
      next = { ...next, features: { ...next.features, [edit.feature]: { ...next.features[edit.feature]!, ...edit.patch } } } as ThreeDDocument;
    }
    const written = (next.features.r1 as unknown as { ends: unknown }).ends;
    assert.deepEqual(written, { leg1: { to: { port: "bb/e11" } }, leg2: { to: { port: "bb/e15" } } });
    // Read again where the part now is, its leads are held in those sockets.
    const again = bench([at[0], at[1], at[2] - 4], written as never);
    assert.deepEqual(again.rods.filter((r) => r.featureId.startsWith("r1/")).map((r) => [r.featureId, r.to?.port, r.to?.hold]), [["r1/leg1", "bb/e11", "insert"], ["r1/leg2", "bb/e15", "insert"]]);

    // PER FRAME: the engine's connector states against 830 sockets, each tip against the few round it, and the page's
    // naming of them. The engine's on a world of its own (this thread's), its ends where the session's are.
    const grid = socketGrid(rodSet.rod.sockets), board = scene.bodies.find((m) => m.bodyId === "bb")!;
    const near = socketsNear(grid, mouth(11).map((v) => v / 1000), [0, 0, -1], () => ({ p: board.center.map((v) => v / 1000), q: [0, 0, 0, 1] }));
    assert.ok(near.length <= 30, `a tip is tested against ${near.length} sockets, not 830`);
    const own = new EngineWorld(documentToSimScene(input.doc, input.geoms, input.options)), runs = 200, t2 = performance.now();
    for (let i = 0; i < runs; i++) own.engine.connectors();
    const engineMs = (performance.now() - t2) / runs, t3 = performance.now();
    for (let i = 0; i < runs; i++) ends();
    const pageMs = (performance.now() - t3) / runs;
    own.dispose();
    assert.ok(engineMs + pageMs < 0.5, `a frame's connector states: ${engineMs.toFixed(3)} ms in the engine, ${pageMs.toFixed(3)} ms on the page`);
    console.log(`connector states per frame: ${engineMs.toFixed(3)} ms in the engine, ${pageMs.toFixed(3)} ms on the page`);

    // PULLED OUT: leg1 taken a node above the socket and pulled 15 mm up by the hand (at most 10 N against 1 N).
    const leg = ends()[0]!, x = p.frame().sets[leg.sceneId]!, k = leg.inner - 2;
    const from = [x[3 * k]!, x[3 * k + 1]!, x[3 * k + 2]!];
    const grab = await p.session.command("grab", { particles: leg.sceneId, index: k, target: [from[0]! / 1000, from[1]! / 1000, (from[2]! + 15) / 1000], max_force: HAND.maxForce, stiffness: HAND.stiffness });
    assert.equal(grab.error, undefined);
    await until("leg1 pulled out", () => ends()[0]!.state === "pulled-out" || ends()[0]!.state === "free" || ends()[0]!.state === "aligned", 5000);
    assert.equal(ends()[1]!.state, "seated", "leg2 stays in");
    const out = connectorEdit(next, "r1/leg1", "to", null)!;
    assert.deepEqual((out.patch as { ends: unknown }).ends, { leg2: { to: { port: "bb/e15" } } }, "pulled out, it leaves the placement's ends");
  } finally {
    await p.session.close();
  }
});

test("a seat the engine would refuse is refused by name: a tip too far from the socket", async () => {
  const at: Vec3 = [(mouth(11)[0] + mouth(15)[0]) / 2, -3.81, 8.5 + 11 + 6];
  const { ports, rods, input } = bench(at);
  const p = page();
  try {
    let compiled: CompiledScene | null = null;
    await p.session.load<CompiledScene>({ source: input, settle: false, onCompiled: (c) => void (compiled = c) });
    p.session.play();
    await until("a frame", () => p.seen.length > 0, 10000);
    const end: ConnectorEnd = connectorEnds(compiled!, p.frame(), new Map(ports.map((q) => [q.ref, q])))[0]!;
    assert.equal(end.state, "free");
    const r = await p.session.command("seat", seatCommand(end, ports.find((q) => q.ref === "bb/e11")!));
    assert.match(String(r.error), /out of its mouth; it is put in within 2\.5 mm of the mouth/);
    const taken = await p.session.command("seat", { particles: end.sceneId, node: end.node, socket: "bb/nowhere" });
    assert.match(String(taken.error), /has no socket bb\/nowhere/);
  } finally {
    await p.session.close();
  }
});
