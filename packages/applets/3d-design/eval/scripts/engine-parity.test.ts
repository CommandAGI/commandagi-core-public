// The page's engine (src/engine.ts) and the service answer `observe` alike: the same occt-wasm binary, two instances in
// this process, real documents from examples. Volumes to the bit, face and edge counts, every mesh byte
// (docs/local-platform.md § kernels, the place `page`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { serializeDocument } from "@commandagi/3d-core/io";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { observeThreeD } from "../src/observe.js";
import { observeResult } from "../src/observe-core.js";
import { createEngine } from "../src/engine.js";
import { designCheckReport, exportDocument, interferenceReport, tessellateAt } from "../src/kernel-ops.js";
import { loadOcct } from "../src/occ.js";
import { KernelObject } from "../src/kernel-object.js";
import { readThreeD } from "./read-code.js";
import { runCodeSource } from "@commandagi/document/code/runner";
import { openDeclared } from "@commandagi/app-3d-design/ui/model/data-files";

const EXAMPLES = ["template-library/cad/mounting-bracket.3d.tsx", "mechanical/code/Mounting plate.3d.tsx", "mechanical/code/Deck plate.3d.tsx"];
const at = (rel: string) => fileURLToPath(new URL(`../../../../../working/home+user-commandagi+examples/${rel}`, import.meta.url));
const docFile = (text: string) => {
  const bytes = Buffer.from(text, "utf8");
  return { id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") };
};
const engine = (async () => createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" }))();
const observe = async (text: string, params: Record<string, unknown> = {}) => (await engine).handle("/v1/observe", { inputs: { doc: docFile(text) }, params });
/** The answer without the wall-clock time each rebuild took. */
// The times of a rebuild (its own, each feature's, each body's facts and mesh) are not part of what it is, nor which
// features it took from a cache (`reused`).
const timeless = (r: any) => {
  const { featureMs: _f, bodyMs: _b, meshMs: _m, reused: _u, ...observation } = r.observation;
  return { ...r, observation: { ...observation, rebuildMs: 0 } };
};
const fingerprint = (r: any) => ({
  volumes: r.observation.bodies.map((b: any) => Buffer.from(new Float64Array([b.mass.volume]).buffer).toString("hex")),
  faces: r.observation.bodies.map((b: any) => b.faces.length),
  edges: r.observation.bodies.map((b: any) => b.edges.length),
  meshes: createHash("sha256").update(JSON.stringify(r.meshes)).digest("hex"),
});

for (const rel of EXAMPLES) {
  test(`the page's engine observes ${rel} as the service does`, async () => {
    const text = serializeDocument(await readThreeD(at(rel)));
    const service = observeResult(await observeThreeD(text, "d1"));
    const page = await observe(text, { digest: "d1" });
    assert.equal(page.status, 200);
    assert.deepEqual(page.body.ran, { kernel: "3d", build: "test", place: "page" });
    const result = page.body.result as any;
    assert.ok(result.observation.bodies.length > 0, "a document with solids");
    assert.deepEqual(fingerprint(result), fingerprint(service));
    assert.deepEqual(timeless(result), timeless(service));
  });
}

// An assembly of placed files: a dock (a base and a plate, each its own file) placed twice. The page is sent the files
// as the service is (`parts`), and builds the docks' parts as bodies with their files' part data and masses.
const FILES: Record<string, string> = {
  "Base.3d.tsx": `export default () => (<part name="Base"><box id="base" name="Base" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" /><body id="base" name="Base" engineering={{ partNumber: "T-BASE", material: "6061-T6", process: "cnc-milling" }} /></part>);`,
  "Plate.3d.tsx": `export default () => (<part name="Plate"><box id="plate" name="Plate" center={[0, 0, 3]} size={[60, 40, 6]} operation="new" /><body id="plate" name="Plate" engineering={{ partNumber: "T-PLATE", material: "304", process: "purchased" }} /></part>);`,
  "Dock.3d.tsx": `export default () => (<assembly name="Dock"><externalPart id="base" name="Base" fileName="Base.3d.tsx" importer="3d" operation="new" /><externalPart id="plate" name="Plate" fileName="Plate.3d.tsx" importer="3d" operation="new" placement={{ position: [0, 0, 10], quaternion: [0, 0, 0, 1], scale: 1 }} /></assembly>);`,
  "Bay.3d.tsx": `export default () => (<assembly name="Bay"><externalPart id="a" name="Dock A" fileName="Dock.3d.tsx" importer="3d" operation="new" /><externalPart id="b" name="Dock B" fileName="Dock.3d.tsx" importer="3d" operation="new" placement={{ position: [100, 0, 0], quaternion: [0, 0, 0.7071068, 0.7071068], scale: 1 }} /></assembly>);`,
};
const graphOf = async (name: string) => serializeDocument(await openDeclared(runCodeSource({ path: name, source: FILES[name]!, inputs: {} }).graph, async () => null));

test("the page's engine observes an assembly of placed files as the service does: its members, their part data and mass", async () => {
  const parts = Object.fromEntries(await Promise.all(["Base.3d.tsx", "Plate.3d.tsx", "Dock.3d.tsx"].map(async (f) => [`3d:name:${f}`, { docText: await graphOf(f) }])));
  const text = await graphOf("Bay.3d.tsx");
  const service = observeResult(await observeThreeD(text, "d1", {}, [], parts));
  const page = await observe(text, { digest: "d1", parts });
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const result = page.body.result as any;
  assert.deepEqual(result.observation.bodies.map((b: any) => b.id).sort(), ["a/base", "a/plate", "b/base", "b/plate"]);
  const plate = result.observation.bodies.find((b: any) => b.id === "b/plate");
  assert.ok(Math.abs(plate.mass.grams - (60 * 40 * 6 * 8.0) / 1000) < 1e-6, `${plate.mass.grams} g`);
  assert.deepEqual(timeless(result), timeless(service));
});

// A sub-assembly's own checks run where it is placed (docs/formats.md § design checks): a dock whose plate sits 2 mm
// into its base declares its own interference check; the cell that places it checks only its loose plate. The planted
// clash fails the dock's check, named `a/clash` by the placement, and nothing else: on the page as on the service.
const SUB: Record<string, string> = {
  "ClashDock.3d.tsx": `export default () => (<assembly name="Clash dock"><externalPart id="base" name="Base" fileName="Base.3d.tsx" importer="3d" operation="new" /><externalPart id="plate" name="Plate" fileName="Plate.3d.tsx" importer="3d" operation="new" placement={{ position: [0, 0, 8], quaternion: [0, 0, 0, 1], scale: 1 }} /><check id="clash" kind="interference" /></assembly>);`,
  "Cell.3d.tsx": `export default () => (<assembly name="Cell"><externalPart id="a" name="Dock A" fileName="ClashDock.3d.tsx" importer="3d" operation="new" /><externalPart id="p" name="Loose plate" fileName="Plate.3d.tsx" importer="3d" operation="new" placement={{ position: [200, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} /><check id="loose" kind="interference" bodies={["p"]} /></assembly>);`,
};
const subGraph = async (name: string) => serializeDocument(await openDeclared(runCodeSource({ path: name, source: (SUB[name] ?? FILES[name])!, inputs: {} }).graph, async () => null));

test("the page's engine runs a placed sub-assembly's own check as the service does: its planted clash fails only that check", async () => {
  const parts = Object.fromEntries(await Promise.all(["Base.3d.tsx", "Plate.3d.tsx", "ClashDock.3d.tsx"].map(async (f) => [`3d:name:${f}`, { docText: await subGraph(f) }])));
  const text = await subGraph("Cell.3d.tsx");
  const service = await designCheckReport({ docText: text, parts });
  const page = await (await engine).handle("/v1/check", { inputs: { doc: docFile(text) }, params: { parts } });
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const result = page.body.result as any;
  assert.deepEqual(untimed(result), untimed(service));
  assert.deepEqual(result.checks.map((c: any) => [c.id, c.status]), [["loose", "passed"], ["a/clash", "failed"]]);
  assert.deepEqual(result.findings.map((f: any) => [f.check, f.rule, [f.body?.id, f.other?.id].sort()]), [["a/clash", "clash", ["a/base", "a/plate"]]]);
  // `--only` chooses it by that id, and runs nothing else.
  const only = await (await engine).handle("/v1/check", { inputs: { doc: docFile(text) }, params: { parts, only: ["a/clash"] } });
  assert.deepEqual((only.body.result as any).checks.map((c: any) => c.id), ["a/clash"]);
});

test("the engine keeps the shapes of two rebuilds at most (its feature cache), and the next answer is the same", async () => {
  const [a, b, c] = await Promise.all(EXAMPLES.slice(0, 3).map(async (rel) => serializeDocument(await readThreeD(at(rel)))));
  const first = await observe(a);
  await observe(b);
  const two = (await engine).stats();
  assert.equal(two.rebuilds, 2);
  // Each of the two answered from the cache again: no shape is added.
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(timeless((await observe(a)).body.result), timeless(first.body.result));
    await observe(b);
  }
  assert.equal((await engine).stats().shapes, two.shapes, "an answer from the cache keeps no new shape");
  // A third document: the least recently used rebuild (a's) is released, and a is rebuilt from nothing the same.
  await observe(c);
  assert.equal((await engine).stats().rebuilds, 2, "the kernel holds the shapes of two rebuilds, not three");
  assert.deepEqual(timeless((await observe(a)).body.result), timeless(first.body.result));
  assert.equal((await engine).stats().rebuilds, 2);
});

test("what the page does not answer falls to the next place: other ops, a GLB, a Python or Rust part", async () => {
  const text = serializeDocument(await readThreeD(at(EXAMPLES[0])));
  const e = await engine;
  assert.equal((await e.handle("/v1/drawing", { inputs: { doc: docFile(text) }, params: {} })).status, 404);
  const glb = await observe(text, { glb: true });
  assert.deepEqual([glb.status, glb.body.error], [503, "kernel_unavailable"]);
  const doc = addFeature(newDocument("Python part"), { id: "part", name: "Plate", type: "code", source: "plate.py" } as never);
  const python = await observe(serializeDocument(doc));
  assert.deepEqual([python.status, python.body.error], [503, "kernel_unavailable"]);
  assert.match(String(python.body.reason), /plate\.py/);
  // A request that is wrong is an answer, never sent on.
  assert.equal((await e.handle("/v1/observe", { inputs: { doc: { ...docFile(text), id: "0".repeat(64) } } })).status, 400);
  assert.deepEqual(await e.handle("/v1/health", null), { status: 200, body: { kernel: "3d", build: "test" } });
});

// The declared checks on the page (docs/engineering.md § design checks): the same report as the service's `check`, the
// faces each finding names included, so the editor checks and draws its findings with no service.
const CHECKS = ["holes-defect.3d.tsx", "fasteners-defect.3d.tsx", "edges-defect.3d.tsx", "accept-clean.3d.tsx"];
/** A report without the wall-clock time each check and the build took. */
const untimed = (r: any) => ({ ...r, buildMs: 0, checks: r.checks.map((c: any) => ({ ...c, ms: 0 })) });
for (const name of CHECKS) {
  test(`the page's engine checks design-checks/3d/${name} as the service does`, async () => {
    const text = serializeDocument(await readThreeD(at(`design-checks/3d/${name}`)));
    const service = await designCheckReport({ docText: text });
    const page = await (await engine).handle("/v1/check", { inputs: { doc: docFile(text) }, params: {} });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.deepEqual(page.body.ran, { kernel: "3d", build: "test", place: "page" });
    assert.deepEqual(untimed(page.body.result), untimed(service));
    // The faces a finding names are the observation's (what the viewport fills): a hole's are round, an edge's flat.
    const bodies = new Map(((await observe(text)).body.result as any).observation.bodies.map((b: any) => [b.id, b]));
    for (const f of (page.body.result as any).findings.filter((x: any) => x.data?.faces)) {
      const body = bodies.get(f.body.rebuildId ?? f.body.id) as any;
      const types = f.data.faces.map((i: number) => body.faces[i]?.type);
      assert.ok(types.every((t: string) => t === (f.kind === "edges" ? "plane" : "cylinder")), `${f.rule}: ${types}`);
    }
  });
}

// The Durable Object (src/kernel-object.ts) answers `check` through the same engine: its report equals the service's
// and the page's, the declared checks' faces included; a repeated call is kept, not rebuilt, and `observe` of the
// same text is not answered from a `check`'s kept answer.
for (const name of CHECKS) {
  test(`the Durable Object checks design-checks/3d/${name} as the service and the page do`, async () => {
    const text = serializeDocument(await readThreeD(at(`design-checks/3d/${name}`)));
    const object = new KernelObject(
      { get: async () => undefined, put: async () => {} },
      { load: async () => ({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), gcsMemoryBytes: () => 0 }), build: "test", maxMemoryBytes: 2 ** 40 },
    );
    const file = docFile(text);
    const ask = async (op: string, params: Record<string, unknown> = {}) => {
      const r = await object.fetch(new Request(`https://cad-kernel/v1/${op}`, { method: "POST", body: JSON.stringify({ inputs: { doc: file }, params }) }));
      return { status: r.status, body: (await r.json()) as any };
    };
    const service = await designCheckReport({ docText: text });
    const page = await (await engine).handle("/v1/check", { inputs: { doc: docFile(text) }, params: {} });
    const first = await ask("check");
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.ran, { kernel: "3d", build: "test", place: "cloud" });
    // The object answers over HTTP: its JSON has no negative zero.
    const wire = (r: unknown) => JSON.parse(JSON.stringify(untimed(r)));
    assert.deepEqual(untimed(first.body.result), wire(service));
    assert.deepEqual(untimed(first.body.result), wire(page.body.result));
    const again = await ask("check");
    assert.deepEqual(again.body, first.body);
    const observed = await ask("observe");
    assert.equal(observed.status, 200);
    assert.ok(observed.body.result.observation, "an observe is not a check's kept answer");
    const stats = (await (await object.fetch(new Request("https://cad-kernel/stats"))).json()) as any;
    assert.deepEqual([stats.built, stats.kept], [2, 1]);
    assert.equal((await ask("export")).status, 404);
  });
}

// The ops on a finished build (src/built-ops.ts) answer on the page as on the service: a signed-out page (VibeCAD's
// studio) exports, measures and checks interference with no door (packages/appkit/workbench/page-kernel.js
// `PAGE_FALLBACK_OPS`). One copy of each op, so the answers are the service's to the byte.
test("the page's engine answers export, tessellate, measure and interference as the service does", async () => {
  const text = await graphOf("Dock.3d.tsx");
  const parts = Object.fromEntries(await Promise.all(["Base.3d.tsx", "Plate.3d.tsx"].map(async (f) => [`3d:name:${f}`, { docText: await graphOf(f) }])));
  const ask = async (op: string, params: Record<string, unknown>) => {
    const r = await (await engine).handle(`/v1/${op}`, { inputs: { doc: docFile(text) }, params: { parts, ...params } });
    assert.equal(r.status, 200, `${op}: ${JSON.stringify(r.body)}`);
    return r.body.result as any;
  };
  const step = await ask("export", { format: "step" });
  const service = await exportDocument({ docText: text, parts, format: "step" });
  // A STEP file names the time it was written; the rest is the same.
  const timeless = (s: string) => s.replace(/FILE_NAME\([^;]*;/, "");
  assert.equal(timeless(step.content), timeless(service.content));
  assert.deepEqual(step.products, service.products);
  assert.ok((await ask("export", { format: "iges" })).content.length > 100);
  const mesh = await ask("tessellate", { deflection: 0.5 });
  assert.deepEqual(mesh.bodies, await tessellateAt({ docText: text, parts, deflection: 0.5 }));
  // The base's edges are 60, 40 and 10 mm long; the plate sits on it.
  const lengths = await ask("measure", { measures: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((index) => ({ quantity: "length", a: { body: "base", kind: "edge", index } })) });
  assert.deepEqual([...new Set(lengths.results.map((r: any) => Math.round(r.value * 1e6) / 1e6))].sort((a: any, b: any) => a - b), [10, 40, 60]);
  const clash = await ask("interference", { clearance: 1 });
  assert.deepEqual(clash, await interferenceReport({ docText: text, parts, clearance: 1 }));
  const bad = await (await engine).handle("/v1/tessellate", { inputs: { doc: docFile(text) }, params: { deflection: 0 } });
  assert.equal(bad.status, 400);
});
