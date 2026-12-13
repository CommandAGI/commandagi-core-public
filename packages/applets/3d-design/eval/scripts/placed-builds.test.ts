// A PLACED 3D DOCUMENT IS BUILT ONCE (ui/model/placed-builds.ts; docs/formats.md § a placed file draws as it lands).
// Bunker's care unit places eight .3d.tsx files; each edit of the assembly built all of them again, and so did each
// reload of the page. Here, on the page's engine and the real kernel: an edit of the assembly around a placed document
// takes the document's features from the feature cache; a second engine (a page loaded again) reads them from the kept
// builds and builds only a placed file that changed, at any depth; a request cancelled before the kernel starts on it
// builds nothing. The kept builds' store is a Map: IndexedDB is the browser's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import type { PlacedBuild } from "@commandagi/app-3d-design/ui/model/placed-builds";
import { createEngine, type Engine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import type { KeptStore } from "../src/source-cache.js";

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
const engine = async (placed?: KeptStore<PlacedBuild>) => createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test", ...(placed ? { placed } : {}) });
const observe = async (e: Engine, doc: ReturnType<typeof newDocument>, parts: Record<string, unknown>, cancelled?: () => boolean) => {
  const a = await e.handle("/v1/observe", { inputs: { doc: docFile(serializeDocument(doc)) }, params: { digest: "d", parts } }, cancelled);
  return a as { status: number; body: { result: { meshes: unknown[]; observation: { bodies: { id: string; mass: { volume: number }; bounds: { min: number[]; max: number[] }; faces: unknown[] }[]; errors: Record<string, string>; reused?: string[] } } } };
};
const placement = (id: string, file: string, x: number) => ({
  id, name: id, type: "externalPart", fileName: file, importer: "3d", operation: "new",
  placement: { position: [x, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
});
/** A plate with holes and a boss, placing `Pin.3d.tsx`: a placed document that places one of its own. */
const plate = (width: number) => {
  let d = newDocument("Plate");
  d = addFeature(d, { id: "base", name: "Base", type: "box", center: [0, 0, 5], size: [width, 60, 10], operation: "new" } as never);
  d = addFeature(d, { id: "boss", name: "Boss", type: "cylinder", center: [0, 0, 10], axis: [0, 0, 1], radius: 12, height: 15, operation: "add" } as never);
  for (let i = 0; i < 6; i++)
    d = addFeature(d, { id: `hole${i}`, name: `Hole ${i}`, type: "cylinder", center: [-40 + i * 16, 20, -1], axis: [0, 0, 1], radius: 3, height: 12, operation: "cut" } as never);
  return addFeature(d, placement("pin", "Pin.3d.tsx", 30) as never);
};
const pin = (radius: number) =>
  addFeature(newDocument("Pin"), { id: "shaft", name: "Shaft", type: "cylinder", center: [0, 0, 0], axis: [0, 0, 1], radius, height: 40, operation: "new" } as never);
const room = (...extra: object[]) => {
  let d = newDocument("Room");
  for (const f of extra) d = addFeature(d, f as never);
  d = addFeature(d, placement("p1", "Plate.3d.tsx", 0) as never);
  return addFeature(d, placement("p2", "Plate.3d.tsx", 200) as never);
};
/** Each file's text, once per value: a new document has a new id, so its text would differ each time it is made. */
const texts = new Map<string, string>();
const textOf = (name: string, make: () => ReturnType<typeof newDocument>) => texts.get(name) ?? texts.set(name, serializeDocument(make())).get(name)!;
const partsOf = (plateWidth = 120, pinRadius = 4) => ({
  "3d:name:Plate.3d.tsx": { docText: textOf(`plate ${plateWidth}`, () => plate(plateWidth)) },
  "3d:name:Pin.3d.tsx": { docText: textOf(`pin ${pinRadius}`, () => pin(pinRadius)) },
});
// The plate is a placed assembly: its own bodies are one placed document (`Plate.3d.tsx#own`), and its pin is placed in
// the room as `p1/pin` (`@commandagi/3d-core/linked-parts`).
const plateFeatures = ["base", "boss", ...Array.from({ length: 6 }, (_, i) => `hole${i}`)];
/** The same bodies: their ids, volumes, boxes and faces. */
const sameBodies = (a: Awaited<ReturnType<typeof observe>>, b: Awaited<ReturnType<typeof observe>>) => {
  const of = (r: typeof a) => r.body.result.observation.bodies.map((x) => ({ id: x.id, volume: x.mass.volume.toFixed(6), box: [...x.bounds.min, ...x.bounds.max].map((v) => v.toFixed(6)), faces: x.faces.length }));
  assert.deepEqual(of(a), of(b));
};
const memoryStore = () => {
  const kept = new Map<string, PlacedBuild>();
  const puts: string[] = [];
  return { kept, puts, store: { get: async (k: string) => kept.get(k), put: async (k: string, v: PlacedBuild) => void (puts.push(k), kept.set(k, structuredClone(v))) } };
};

test("an edit of an assembly does not build its placed documents again: their features come from the feature cache", async () => {
  const e = await engine();
  const first = await observe(e, room(), partsOf());
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.result.observation.errors, {});
  // A box added before the placements in the evaluation order: every step of the assembly after it has another key.
  const edited = room({ id: "a0", name: "Floor", type: "box", center: [0, 0, -5], size: [400, 100, 2], operation: "new" });
  const second = await observe(e, edited, partsOf());
  const reused = new Set(second.body.result.observation.reused ?? []);
  for (const id of plateFeatures) assert.ok(reused.has(`p1/${id}`), `p1/${id} came from the cache: ${[...reused].join(", ")}`);
  assert.ok(reused.has("p1/pin/shaft"), "and the pin the plate places");
  assert.ok(!reused.has("a0"), "the floor is built");
  // The same bodies as an engine that never built it.
  sameBodies(second, await observe(await engine(), edited, partsOf()));
  // The plate's file changes: its own bodies are built again, not taken from the cache by the step that places them
  // (that step's key named them "unhashed" until 2026-11-06, and the room kept the plate's earlier bodies).
  const wider = await observe(e, edited, partsOf(180));
  assert.ok(!(wider.body.result.observation.reused ?? []).includes("p1/base"), "the plate is built again");
  assert.ok((wider.body.result.observation.reused ?? []).some((id) => id === "p1/pin" || id === "p1/pin/shaft"), "its pin did not change");
  sameBodies(wider, await observe(await engine(), edited, partsOf(180)));
});

test("a page loaded again reads its placed documents' builds from the kept builds, and builds again only a file that changed", async () => {
  const { kept, puts, store } = memoryStore();
  const first = await observe(await engine(store), room(), partsOf());
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(puts.length, 2, "the plate and the pin are kept: each once, though the plate is placed twice");
  assert.ok([...kept.values()].every((b) => b.bodies.every((x) => x.brep.startsWith("DBRep_DrawableShape") || x.brep.includes("CASCADE"))), "each body as BRep text");
  assert.ok([...kept.values()].every((b) => b.bodies.every((x) => x.mesh?.indices.length && x.observation?.faces.length)), "with its triangles and its observation, from the observe that built it");

  // A new engine on a new kernel: the page after a reload.
  const reload = await observe(await engine(store), room(), partsOf());
  const reused = new Set(reload.body.result.observation.reused ?? []);
  // p2 places the same file: within one request it takes p1's build (`placedOnce`), so it is named once.
  for (const id of plateFeatures) assert.ok(reused.has(`p1/${id}`), `${id} from the kept build`);
  assert.ok(reused.has("p1/pin/shaft"), "the pin from the kept build");
  assert.equal(puts.length, 2, "nothing built, so nothing kept again");
  sameBodies(reload, first);
  assert.deepEqual(reload.body.result.meshes, first.body.result.meshes, "the same triangles: the kept ones, moved");

  // The pin changes: it is built again and kept at its new text; the plate's own bodies did not change.
  const pinChanged = await observe(await engine(store), room(), partsOf(120, 6));
  assert.deepEqual(pinChanged.body.result.observation.errors, {});
  const afterPin = new Set(pinChanged.body.result.observation.reused ?? []);
  assert.ok(!afterPin.has("p1/pin/shaft"), "the pin is built again");
  assert.ok(afterPin.has("p1/base"), "the plate is not");
  assert.equal(puts.length, 3);
  sameBodies(pinChanged, await observe(await engine(), room(), partsOf(120, 6)));

  // The plate changes: it is built again.
  const plateChanged = await observe(await engine(store), room(), partsOf(180, 6));
  assert.ok(!(plateChanged.body.result.observation.reused ?? []).includes("p1/base"), "the plate is built again");
  assert.equal(puts.length, 4);
  sameBodies(plateChanged, await observe(await engine(), room(), partsOf(180, 6)));
});

test("a request cancelled before the kernel starts on it builds nothing", async () => {
  const e = await engine();
  const before = e.stats().rebuilds;
  const answer = await observe(e, room(), partsOf(), () => true);
  assert.equal(answer.status, 499);
  assert.deepEqual(answer.body, { error: "cancelled" });
  assert.equal(e.stats().rebuilds, before, "no rebuild ran");
});
