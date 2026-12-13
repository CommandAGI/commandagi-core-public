// CONTACT PAIRS FROM CODE TO A RUN (docs/formats.md § contacts): a `.3d.tsx` declares `<contact>` elements, the SDK reads
// them as the three SDKs do (one golden, held whole by each), the editor writes an edit of one back as one attribute,
// and the compiled scene's engine makes each pair touch as it says and records what it reports.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/sim/contacts.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import RAPIER from "@dimforge/rapier3d-compat";
import { runCodeSource } from "@commandagi/document/code/runner";
import { simLayout } from "@commandagi/world/sim.js";
import { SimEngine } from "@commandagi/adapters/sim-engine.js";
import type { DynamicsContact, ThreeDDocument } from "@commandagi/3d-core/types";
import { documentOfGraph, writeBackThreeD } from "../ui/model/code-source";
import { documentToSimScene, type BodyGeom } from "./compile";

await RAPIER.init();
const REPO = new URL("../../../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, REPO), "utf8");
const PATH = "Pad on a table.3d.tsx", TEXT = read(`tests/workbench/fixtures/contacts/${PATH}`);
const GOLDEN = read("tests/workbench/fixtures/contacts/contacts.json");
const open = (text: string) => {
  const graph = runCodeSource({ path: PATH, source: text, inputs: {}, files: {} }).graph;
  return { graph, doc: documentOfGraph(graph) };
};
type V3 = [number, number, number];
/** The document's boxes as the rebuild gives them to the compiler. */
const geomsOf = (doc: ThreeDDocument): BodyGeom[] =>
  Object.values(doc.features).map((f) => {
    const b = f as unknown as { id: string; center: V3; size: V3 };
    return { featureId: b.id, bodyId: b.id, center: b.center, radius: Math.hypot(...b.size) / 2, isMesh: false, shape: { type: "box" as const, half: b.size.map((x) => x / 2) as V3 } };
  });
function simulate(doc: ThreeDDocument, seconds: number, gravity: V3) {
  const compiled = documentToSimScene(doc, geomsOf(doc));
  const scene = { ...compiled.scene, gravity };
  const e = new SimEngine(scene, { rapier: RAPIER }), frames = [Array.from(e.frame() as ArrayLike<number>)];
  for (const f of e.run(Math.round(seconds * scene.hz), { record: true }) as ArrayLike<number>[]) frames.push(Array.from(f));
  const fields = simLayout(scene).fields, body = (id: string) => compiled.bodies.find((b) => b.bodyId === id)!.sceneId;
  const contact = (id: string) => compiled.contacts.find((c) => c.contactId === id)!.sceneId;
  return { compiled, frames, at: (f: number[], name: string) => f[fields.indexOf(name)]!, fields, body, contact };
}

test("a .3d.tsx declares its contacts, read as the golden the three SDKs hold, and the editor writes one edit as one attribute", () => {
  const { graph, doc } = open(TEXT);
  const golden = JSON.parse(GOLDEN) as { contacts: DynamicsContact[] };
  assert.deepEqual(doc.dynamics?.contacts, golden.contacts);
  for (const copy of ["sdk/typescript/src/design/contacts.golden.json", "sdk/python/tests/contacts.json", "sdk/rust/tests/contacts.json"])
    assert.equal(read(copy), GOLDEN, `${copy} is the golden whole`);
  const edited = { ...doc, dynamics: { ...doc.dynamics, contacts: doc.dynamics!.contacts!.map((c) => (c.id === "grip" ? { ...c, friction: 0.2 } : c)) } };
  const r = writeBackThreeD(TEXT, graph, doc, edited, "Pad on a table");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(r.text, TEXT.replace(`friction={0.9}`, `friction={0.2}`));
  assert.deepEqual(open(r.text).doc.dynamics?.contacts?.[0], { ...golden.contacts[0], friction: 0.2 });
  // A new contact is a new element after the joints' place, and the file reads back to it.
  const added = { ...doc, dynamics: { ...doc.dynamics, contacts: [...doc.dynamics!.contacts!, { id: "rest", a: "Table", restitution: 0 }] } };
  const w = writeBackThreeD(TEXT, graph, doc, added, "Pad on a table");
  if (w.kind !== "ok") assert.fail(w.reason);
  assert.ok(w.text.includes(`<contact id="rest" a="Table" restitution={0} />`), w.text);
  assert.deepEqual(open(w.text).doc.dynamics?.contacts?.at(-1), { id: "rest", a: "Table", restitution: 0 });
  // The SDK refuses a contact its schema refuses, with the field.
  assert.throws(() => open(TEXT.replace("friction={0.9}", "friction={-1}")), /friction/);
});

test("the compiled scene names each side's bodies, the floor for no b, and says what it cannot pair", () => {
  const { doc } = open(TEXT);
  const { compiled } = simulate(doc, 0, [0, 0, -9.81]);
  assert.deepEqual(compiled.contacts.map((c) => [c.contactId, c.a, c.b]), [["grip", ["pad"], ["table"]], ["bounce", ["ball"], []], ["pass", ["phantom"], ["table"]]]);
  const scene = compiled.scene.contacts as Record<string, unknown>[];
  assert.deepEqual(scene[1], { id: compiled.contacts[1]!.sceneId, a: ["ball"], b: ["ground"], restitution: 0.9 });
  const bad = { ...doc, dynamics: { ...doc.dynamics, contacts: [{ id: "x", a: "Nothing*" }, { id: "y", a: "Pad", b: "Pad" }] } };
  assert.deepEqual(documentToSimScene(bad, geomsOf(bad)).unmapped, ["contact x: Nothing* names no rigid body of the scene; the contact is not in the scene", "contact y: pad is on both sides; the contact is not in the scene"]);
});

test("the run touches as the code says: the pad holds where the bodies' own friction lets it slide, the ball bounces, the phantom passes through", () => {
  const { doc } = open(TEXT);
  // The table tilted 30° (gravity turned instead): tan 30° = 0.58, above the bodies' own 0.5 and below the grip's 0.9.
  const th = (30 * Math.PI) / 180, tilted: V3 = [9.81 * Math.sin(th), 0, -9.81 * Math.cos(th)];
  const slope = simulate(doc, 1, tilted), moved = (r: typeof slope, id: string) => r.at(r.frames.at(-1)!, `body.${r.body(id)}.x`) - r.at(r.frames[0]!, `body.${r.body(id)}.x`);
  assert.ok(Math.abs(moved(slope, "pad")) < 0.002, `the grip holds the pad: it moved ${moved(slope, "pad")} m`);
  const loose = simulate({ ...doc, dynamics: { ...doc.dynamics, contacts: [] } }, 1, tilted);
  assert.ok(moved(loose, "pad") > 0.1, `without the pair it slides ${moved(loose, "pad")} m`);
  // What the grip reports: its normal force and its slip, nothing else.
  const grip = slope.contact("grip"), mass = (60 * 60 * 50 * 1e-6) as number;
  assert.deepEqual(slope.fields.filter((f) => f.startsWith(`contact.${grip}.`)), [`contact.${grip}.normal`, `contact.${grip}.slip`]);
  const last = slope.frames.at(-1)!, normal = slope.at(last, `contact.${grip}.normal`);
  assert.ok(Math.abs(normal - mass * 9.81 * Math.cos(th)) < 0.05 * mass * 9.81, `normal ${normal} N against m g cos 30° = ${mass * 9.81 * Math.cos(th)} N`);
  assert.ok(slope.at(last, `contact.${grip}.slip`) < 0.002, "it sticks");
  assert.ok(!slope.fields.some((f) => f.startsWith(`contact.${slope.contact("pass")}.`)), "report [] records nothing");
  const level = simulate(doc, 1.5, [0, 0, -9.81]), z = (id: string) => level.frames.map((f) => level.at(f, `body.${level.body(id)}.z`));
  const after = z("ball").slice(Math.floor(level.frames.length / 3));
  assert.ok(Math.max(...after) > 0.1, `restitution 0.9 bounces the ball back to ${Math.max(...after)} m`);
  assert.ok(Math.min(...z("phantom")) < 0.05, `the phantom falls through the table (top at 0.1 m) to ${Math.min(...z("phantom"))} m`);
});
