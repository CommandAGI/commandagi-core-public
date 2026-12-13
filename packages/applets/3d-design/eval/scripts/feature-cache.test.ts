// The feature cache (`ui/model/feature-cache.ts`): a rebuild that resumes from it is the full rebuild to the byte, over
// every seed document and a 40-feature bracket. Each is compared by what the service answers (the observation and the
// meshes, timings aside), each body's BRep text and every other field of the result. Between the rebuilds the kept
// bodies are meshed finer than the observe meshes them (as an STL export does), so a triangulation left on a kept
// shape would show. Real kernel; nothing mocked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { relative } from "node:path";
import { runCodeSource } from "@commandagi/document/code/runner";
import { rebuild, type RebuildResult, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { FeatureCache, keyText } from "@commandagi/app-3d-design/ui/model/feature-cache";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import * as THREE from "three";
import { getKernel } from "../src/kernel.js";
import { editAt, fingerprint, repo, seedDocuments, type Kernel } from "./rebuild-fingerprint.js";
import { readThreeD } from "./read-code.js";
import { bracket40 } from "./bracket40.js";

/** Mesh each body finer than the observe does: a triangulation the next rebuild would find on a kept shape. */
function meshFine(kernel: Kernel, result: RebuildResult) {
  for (const b of result.bodies) kernel.occ.mesh(b.shape, 0.05);
}

function compare(kernel: Kernel, cache: FeatureCache<StepEntry>, label: string, doc: ThreeDDocument, expectReused: (r: string[]) => void) {
  const full = fingerprint(kernel, doc, rebuild(doc, kernel as never));
  const cached = rebuild(doc, kernel as never, undefined, { cache });
  expectReused(cached.reused ?? []);
  assert.deepEqual(fingerprint(kernel, doc, cached), full, `${label}: the cached rebuild differs from the full one`);
  meshFine(kernel, cached);
}

test("a rebuild resumed from the feature cache is the full rebuild, byte for byte, over the seed documents", { timeout: 900_000 }, async (t) => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>();
  let compared = 0, edited = 0, resumed = 0;
  const unsteady: string[] = [];
  for (const path of seedDocuments()) {
    const name = relative(repo, path);
    let doc: ThreeDDocument;
    try {
      doc = await readThreeD(path);
      rebuild(doc, kernel as never);
    } catch {
      continue; // a document this process cannot open (a Python or Rust part): the service refuses it before a rebuild
    }
    // A document whose full rebuild is not the same twice has no one result to hold a hit to (OCCT's offset of the
    // Ballast pattern, docs/research/cad-kernels.md § 2026-10-15 third pass).
    const once = fingerprint(kernel, doc, rebuild(doc, kernel as never));
    if (keyText(fingerprint(kernel, doc, rebuild(doc, kernel as never))) !== keyText(once)) {
      unsteady.push(name);
      continue;
    }
    compare(kernel, cache, `${name} cold`, doc, () => {});
    compare(kernel, cache, `${name} warm`, doc, (r) => assert.ok(r.length > 0 || Object.keys(doc.features).length === 0, `${name}: nothing reused`));
    compared++;
    for (const [where, at] of [["last", (ids: string[]) => ids.at(-1)], ["middle", (ids: string[]) => ids[Math.floor(ids.length / 2)]]] as const) {
      const changed = editAt(doc, at);
      if (!changed) continue;
      compare(kernel, cache, `${name} edit of the ${where} feature`, changed, (r) => (resumed += r.length ? 1 : 0));
      edited++;
    }
  }
  t.diagnostic(`compared ${compared} documents, ${edited} edits (${resumed} resumed); full rebuild not the same twice: ${unsteady.join(", ") || "none"}`);
  assert.ok(unsteady.length <= 2, `full rebuilds that differ from themselves: ${unsteady.join(", ")}`);
  assert.ok(compared >= 40, `only ${compared} seed documents were compared`);
  assert.ok(edited >= 40 && resumed >= 20, `edits ${edited}, resumed ${resumed}`);
  assert.ok(cache.size <= cache.bounds.maxEntries && cache.bytes <= cache.bounds.maxBytes);
});

const bracket = (radius: number) => documentOfGraph(runCodeSource({ path: "Bracket.3d.tsx", source: bracket40(radius), inputs: {} }).graph);

test("an edit of the last fillet of a 40-feature bracket reruns that fillet alone, and gives the full rebuild", { timeout: 300_000 }, async () => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>();
  const first = bracket(1);
  assert.equal(Object.keys(first.features).length, 40);
  compare(kernel, cache, "bracket cold", first, (r) => assert.deepEqual(r, []));
  for (const radius of [1.5, 2]) {
    compare(kernel, cache, `bracket, last fillet ${radius} mm`, bracket(radius), (r) => {
      assert.equal(r.length, 39, "the 39 features before the fillet are reused");
      assert.ok(!r.includes("roots"));
    });
  }
  // Back to the first radius: every step is found, the last one too.
  compare(kernel, cache, "bracket, last fillet 1 mm again", bracket(1), (r) => assert.equal(r.length, 40));
  const edited = rebuild(bracket(2.5), kernel as never, undefined, { cache });
  assert.deepEqual(edited.errors, {});
  assert.deepEqual(Object.keys(edited.featureMs ?? {}), ["roots"], "only the edited fillet ran");
});

// OCCT's fuse raises the tolerances of its first argument's edges in place: a kept body that the next step fused was
// no longer the body that step had found, and a rebuild resumed from it differed (Pengu's flipper, 2026-11-08).
const paddle = (tipRadius: number) => documentOfGraph(runCodeSource({ path: "Paddle.3d.tsx", inputs: {}, source: `export default () => (
  <part name="paddle">
    <box id="hub" center={[7, 0, 1.5]} size={[30, 16, 3]} operation="new" />
    <cylinder id="end" center={[-8, 0, 0]} axis={[0, 0, 1]} radius={8} height={3} operation="add" consumes={["hub"]} />
    <box id="blade" center={[26, 0, 1.5]} size={[38, 22, 3]} operation="add" consumes={["end"]} />
    <cylinder id="tip" center={[45, 0, 0]} axis={[0, 0, 1]} radius={${tipRadius}} height={3} operation="add" consumes={["blade"]} />
  </part>
);` }).graph);

test("a kept body is the one its step left, after a later boolean of the rebuild that kept it", { timeout: 300_000 }, async () => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>();
  compare(kernel, cache, "paddle cold", paddle(11), (r) => assert.deepEqual(r, []));
  compare(kernel, cache, "paddle, tip radius changed", paddle(11.55), (r) => assert.deepEqual(r, ["hub", "end", "blade"]));
});

test("the cache holds its bounds by evicting the least recent steps, and a rebuild after an eviction is still whole", { timeout: 300_000 }, async () => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>({ maxEntries: 30, maxBytes: 64 * 1024 * 1024 });
  compare(kernel, cache, "bracket in a small cache", bracket(1), () => {});
  assert.equal(cache.size, 30, "the first 10 steps were evicted");
  assert.ok(cache.evicted >= 10);
  // An edit of the last fillet finds the 29 steps before it that are kept, and runs the 10 evicted ones.
  compare(kernel, cache, "bracket edit after eviction", bracket(2), (r) => assert.equal(r.length, 29));
  // An edit of the first feature finds nothing before it and rebuilds all.
  const moved = bracket(1);
  moved.features.plate = { ...moved.features.plate!, size: [161, 100, 10] } as never;
  compare(kernel, cache, "bracket edit of the first feature", moved, (r) => assert.deepEqual(r, []));
  const byBytes = new FeatureCache<StepEntry>({ maxEntries: 1000, maxBytes: 4096 });
  rebuild(bracket(1), kernel as never, undefined, { cache: byBytes });
  assert.ok(byBytes.bytes <= 4096 && byBytes.size < 40, `bytes ${byBytes.bytes}, entries ${byBytes.size}`);
});

// The 1970s office (owner, 2026-11-21): a room of box features, each a body of its own, ordered by id. Removing the
// ceiling ran every feature after `ceiling-1` again. A feature that only adds a body of its own is kept by its own key.
const room = (without: string[] = [], moved: Record<string, number> = {}) => documentOfGraph(runCodeSource({ path: "Room.3d.tsx", inputs: {}, source: `export default () => (
  <part name="room">
${["floor-1", "ceiling-1", ...Array.from({ length: 12 }, (_, i) => `wall-${i + 1}`)].map((id, i) => [id, i] as const).filter(([id]) => !without.includes(id)).map(([id, i]) => `    <box id="${id}" center={[${moved[id] ?? i * 100}, 0, 0]} size={[80, 40, 30]} operation="new" />\n    <body id="${id}" name="${id}" material={{ color: "#a0a0a0" }} />`).join("\n")}
    <box id="window-cut" center={[200, 0, 0]} size={[20, 60, 10]} operation="cut" consumes={["wall-2"]} />
  </part>
);` }).graph);

test("removing a body nothing reads runs no feature again; moving one runs it alone", { timeout: 300_000 }, async () => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>();
  compare(kernel, cache, "room cold", room(), (r) => assert.deepEqual(r, []));
  const ran = (doc: ThreeDDocument) => Object.keys(rebuild(doc, kernel as never, undefined, { cache }).featureMs ?? {});
  compare(kernel, cache, "room without its ceiling", room(["ceiling-1"]), (r) => assert.equal(r.length, 14, "the floor, the twelve walls and the cut of one wall"));
  assert.deepEqual(ran(room(["ceiling-1", "wall-7"])), [], "the cut reads the wall it names alone");
  assert.deepEqual(ran(room([], { "wall-5": 5000 })), ["wall-5"], "the moved wall alone: the cut names another");
  compare(kernel, cache, "room with a moved wall", room([], { "wall-5": 5000 }), () => {});
});

// The office's placed models arrive one by one as it opens, each arrival a rebuild of its own; the page's engine keeps
// the shapes of two rebuilds (`keepGenerations`). What a placed mesh added holds no shape, so no rebuild's eviction drops
// it: before, deleting the ceiling after the open ran every placement again.
// And its arrays are held by the placement's own cache: counted in the state after the last step, 86 placed models made
// that state weigh more than the cache's bound, and keeping it evicted what each placement had added.
test("what a placed mesh added outlives the rebuilds whose shapes are released, and the bytes of its arrays", { timeout: 300_000 }, async () => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>();
  const ball = new THREE.SphereGeometry(10, 24, 24);
  const box = { kind: "mesh" as const, positions: ball.getAttribute("position").array as Float32Array, normals: ball.getAttribute("normal").array as Float32Array, indices: Uint32Array.from(ball.getIndex()!.array) };
  const office = (placed: number, withCeiling = true) => documentOfGraph(runCodeSource({ path: "Office.3d.tsx", inputs: {}, source: `export default () => (
  <part name="office">
    <box id="floor-1" center={[0, 0, 0]} size={[80, 40, 30]} operation="new" />
${withCeiling ? `    <box id="ceiling-1" center={[0, 0, 300]} size={[80, 40, 30]} operation="new" />\n` : ""}${Array.from({ length: placed }, (_, i) => `    <externalPart id="desk-${i + 1}" fileName="desk${i}.glb" importer="glb" placement={{ position: [${i * 100}, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`).join("\n")}
  </part>
);` }).graph);
  // Each placement's file, as the page has decoded it, by the key the rebuild reads it under.
  const files = (doc: ThreeDDocument) => Object.values(doc.features).filter((f) => f.type === "externalPart").map((f) => linkedModelCacheKey(f as never));
  const build = (doc: ThreeDDocument) => {
    cache.generation++;
    const keys = files(doc);
    const r = rebuild(doc, kernel as never, new Map(keys.map((k) => [k, box])), { cache, partDigests: new Map(keys.map((k) => [k, `mesh:${k}`])) });
    cache.keepGenerations(2);
    return Object.keys(r.featureMs ?? {});
  };
  for (let n = 1; n <= 4; n++) build(office(n));
  const arrays = 4 * (box.positions.byteLength + box.normals.byteLength);
  assert.ok(cache.bytes < arrays / 2, `the placed meshes' arrays are not the cache's: ${cache.bytes} bytes kept, ${arrays} in the placements`);
  assert.deepEqual(build(office(4, false)), [], "nothing runs again when the ceiling goes");
});

// The router's 30 fastener stacks were seated again on every rebuild: 1.5 s of an edit that ran one feature. A seat is
// kept by the stack and the versions and places of the bodies it may bear on (`seatKeeper` in `ui/model/rebuild.ts`).
const bolted = (plateZ: number, farX: number) => documentOfGraph(runCodeSource({ path: "Bolted.3d.tsx", inputs: {}, source: `export default () => (
  <part name="bolted">
    <box id="base" center={[0, 0, -5]} size={[40, 40, 10]} operation="new" />
    <body id="base" name="Base" />
    <box id="plate" center={[0, 0, ${plateZ}]} size={[30, 30, 6]} operation="new" />
    <body id="plate" name="Plate" />
    <cylinder id="hole" center={[0, 0, -20]} axis={[0, 0, 1]} radius={2.2} height={40} operation="cut" consumes={["plate", "base"]} />
    <box id="far" center={[${farX}, 0, 0]} size={[10, 10, 10]} operation="new" />
    <fastener id="f1" part="iso-4762-m4" length={12} at={[0, 0, 6]} axis={[0, 0, -1]} clamped={["Plate"]} receiver="Base" />
  </part>
);` }).graph);

test("a fastener is seated again only when a body it may bear on changes", { timeout: 300_000 }, async () => {
  const kernel = await getKernel();
  const cache = new FeatureCache<StepEntry>();
  const occ = kernel.occ as unknown as { measureDistance: (...a: unknown[]) => unknown };
  const measure = occ.measureDistance.bind(occ);
  let measured = 0;
  occ.measureDistance = (...a: unknown[]) => (measured++, measure(...a));
  try {
    const seats = (doc: ThreeDDocument, label: string) => {
      measured = 0;
      compare(kernel, cache, label, doc, () => {});
      // compare's full rebuild seats it once with no cache; the rest is the cached rebuild's.
      const full = measured;
      measured = 0;
      rebuild(doc, kernel as never);
      return full - measured;
    };
    assert.ok(seats(bolted(3, 60), "bolted cold") > 0, "the first rebuild seats the stack");
    assert.equal(seats(bolted(3, 70), "bolted, the far box moved"), 0, "a body the stack does not bear on moved: the seat is kept");
    assert.ok(seats(bolted(4, 70), "bolted, the plate moved") > 0, "the plate it bears on moved: it is seated again");
  } finally {
    occ.measureDistance = measure;
  }
});
