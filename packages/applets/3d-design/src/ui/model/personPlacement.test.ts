// A PERSON DROPPED FROM THE LIBRARY (docs/formats.md § a person in the scene): the human avatar's definition is told a
// person by what it declares (its base floats, its dynamics have a look), an arm's is not; the drop writes the person
// into the file's code as people-at-work declares its people (a robot of the scene slot and its humanoid routine), in a
// blank file, in a file with features, and twice with two ids; the written file reads back to the same scene, and
// compiling it yields a person of bodies, its policy and the floor it stands on, its feet where it was dropped.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/personPlacement.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { OpGraph } from "@commandagi/document/graph";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { validateSim } from "@commandagi/world/sim.js";
import { documentOfGraph, emptyThreeD, writeBackThreeD } from "./code-source";
import { isPerson, placePerson } from "./personPlacement";
import { documentToSimScene } from "../../sim/compile";

const ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url));
const AVATAR = "cloud://home/user-commandagi/global/devices/human-avatar/definition.tsx";
const { readOntology } = (await import(path.join(ROOT, "packages/runtime/local-host/ontology.mjs"))) as { readOntology(name: string, text: string): Promise<unknown> };
const definition = async (id: string) => {
  const file = path.join(ROOT, "working/home+user-commandagi+global/devices", id, "definition.tsx");
  return readOntology(file, readFileSync(file, "utf8"));
};
const avatar = await definition("human-avatar");
const PLATE = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/mechanical/code/Mounting plate.3d.tsx", import.meta.url), "utf8");

const run = (text: string, name: string): { graph: OpGraph; doc: ThreeDDocument } => {
  if (!text.trim()) return { graph: { id: "", nodes: {} } as OpGraph, doc: emptyThreeD(name) };
  const graph = runCodeSource({ path: `${name}.3d.tsx`, source: text, inputs: {} }).graph;
  return { graph, doc: documentOfGraph(graph) };
};
/** A drop as the Library panel commits it, written into the file: → the new text and the person's id. */
function dropped(text: string, name: string, at: [number, number, number], yaw: number): { text: string; id: string } {
  const { graph, doc } = run(text, name);
  const placed = placePerson(structuredClone(doc), { device: AVATAR, at, yaw });
  const r = writeBackThreeD(text, graph, doc, placed.doc, name);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.deepEqual(run(r.text, name).doc.scene, placed.doc.scene, "the written file declares the placed scene");
  return { text: r.text, id: placed.id };
}

test("a person is told by its definition: the avatar's base floats and has a look, an arm's does not", async () => {
  assert.equal(isPerson(avatar), true);
  assert.equal(isPerson(await definition("abb-irb-120")), false);
  assert.equal(isPerson(null), false);
});

test("a drop into a blank file writes the person and its routine into the scene slot, and compiling it yields a person that stands where it was dropped", async () => {
  const { text, id } = dropped("", "Blank", [0.4, -1.2, 0], Math.PI / 2);
  assert.equal(id, "person");
  assert.match(text, /<slot\s+name="scene"\s+value=\{\{ robots: \[/);
  assert.match(text, /device: "cloud:\/\/home\/user-commandagi\/global\/devices\/human-avatar\/definition\.tsx"/);
  assert.doesNotMatch(text, /externalPart|look:/, "a person, not its still model, and no look: one is given by its id");
  const doc = run(text, "Blank").doc;
  const scene = doc.scene as { robots: Record<string, unknown>[]; policies: Record<string, unknown>[] };
  assert.deepEqual(scene.robots, [{ id: "person", device: AVATAR, at: [0.4, -1.2, 0], yaw: 1.5708 }]);
  assert.deepEqual(scene.policies, [{
    id: "person-routine", kind: "humanoid", unit: "person", repeat: true,
    routine: [{ do: "idle", activity: "look", seconds: 4 }, { do: "walk", route: [[0.4, 0.3]] }, { do: "turn", heading: 4.7124 }, { do: "walk", route: [[0.4, -1.2]] }],
  }]);
  const compiled = documentToSimScene(doc, [], { devices: { [AVATAR]: avatar } });
  validateSim(compiled.scene);
  assert.deepEqual(compiled.people?.map((p) => [p.id, p.device, p.at, p.yaw]), [["person", AVATAR, [0.4, -1.2, 0], 1.5708]]);
  assert.ok(compiled.people?.[0]?.look, "it is given a look");
  const bodies = (compiled.scene.bodies ?? []) as { id: string; unit?: string; at: number[]; type?: string }[];
  const own = bodies.filter((b) => b.unit === "person");
  assert.ok(own.length > 10, "the person is its bodies");
  assert.ok(Math.min(...own.map((b) => b.at[2]!)) > 0 && Math.min(...own.map((b) => b.at[2]!)) < 0.2, "its lowest body is just above its feet, on the drop point");
  assert.ok(bodies.some((b) => b.type === "fixed" && b.at[2]! < 0), "a blank file's person stands on the floor the compile adds");
  assert.ok(((compiled.scene as { policies?: { kind: string; unit: string }[] }).policies ?? []).some((p) => p.kind === "humanoid" && p.unit === "person"));
});

test("a drop into a file with features keeps them, and a second drop is a second person with its own id", () => {
  const first = dropped(PLATE, "Mounting plate", [0, 0, 0.012], 0);
  const second = dropped(first.text, "Mounting plate", [1, 2, 0], 3);
  assert.equal(second.id, "person-2");
  const doc = run(second.text, "Mounting plate").doc;
  assert.equal(Object.keys(doc.features).length, Object.keys(run(PLATE, "Mounting plate").doc.features).length, "the plate's features are kept");
  const scene = doc.scene as { robots: { id: string; at: number[] }[]; policies: { id: string; unit: string }[] };
  assert.deepEqual(scene.robots.map((r) => [r.id, r.at]), [["person", [0, 0, 0.012]], ["person-2", [1, 2, 0]]]);
  assert.deepEqual(scene.policies.map((p) => [p.id, p.unit]), [["person-routine", "person"], ["person-2-routine", "person-2"]]);
});
