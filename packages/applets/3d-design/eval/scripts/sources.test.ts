// AN ASSEMBLY BUILT BY SEVERAL KERNEL WORKERS, AND KEPT, MEASURES THE SAME AS ONE BUILT BY ONE (src/source-cache.ts).
// The page builds an assembly's placed STEP files in a pool of source workers (each its own kernel) and keeps what they
// built by the file's sha256 and the kernel's build, so a re-open builds nothing. Here, on the real kernel: the engine
// with a pool of a second kernel answers observe and check exactly as the engine alone does; a fresh engine with the
// kept sources builds nothing and answers the same; a changed file, and another kernel build, are built again; a file
// prepared before the observe is built once; a large file built in parts by three kernels is the source one kernel builds;
// a STEP file is read once, to the text OCCT's plain reader makes of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { buildSource, joinedSource, sourcePart, sourceShape, translatedSource, type BuiltSource } from "@commandagi/app-3d-design/ui/model/sources";
import { createEngine } from "../src/engine.js";
import { designCheckReport, exportDocument } from "../src/kernel-ops.js";
import { sourceCounts } from "../src/rebuilds.js";
import { serviceSourcePool } from "../src/source-worker.js";
import { loadOcct } from "../src/occ.js";
import type { SourceStore } from "../src/source-cache.js";

const block = async (size: [number, number, number]) => {
  const doc = addFeature(newDocument("Block"), { id: "block", name: "Block", type: "box", center: [0, 0, size[2] / 2], size, operation: "new" } as never);
  return (await exportDocument({ docText: serializeDocument(doc), format: "step" })).content as string;
};
const turned = (deg: number) => [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)];
const placement = (id: string, file: string, at: number[], q: number[]) => ({
  id, name: id, type: "externalPart", fileName: file, importer: file.endsWith(".step") ? "step" : "3d", operation: "new",
  placement: { position: at, quaternion: q, scale: 1 },
});
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const request = async (doc: ReturnType<typeof newDocument>, parts: Record<string, unknown>) => {
  const text = serializeDocument(doc);
  return { inputs: { doc: { id: sha(text), bytes: Buffer.from(text).toString("base64") } }, params: { parts, digest: "d" } };
};
/** An answer without what differs by when and where it ran: its times and its `ran`. */
const timeless = (body: Record<string, unknown>) =>
  JSON.parse(JSON.stringify(body, (k, v) => (["rebuildMs", "featureMs", "bodyMs", "meshMs", "buildMs", "ran", "cached", "ms"].includes(k) ? undefined : v)));

test("a pool of kernels and a kept build answer observe and check exactly as one kernel does; a changed file or kernel builds again", async () => {
  const [plate, pin] = [await block([20, 10, 4]), await block([2, 2, 6])];
  let pair = newDocument("Pair");
  pair = addFeature(pair, placement("a", "plate.step", [0, 0, 0], turned(30)) as never);
  pair = addFeature(pair, placement("p", "pin.step", [5, 0, 4], [0, 0, 0, 1]) as never);
  let doc = newDocument("Room");
  doc = addFeature(doc, placement("one", "plate.step", [10, 20, 30], turned(90)) as never);
  doc = addFeature(doc, placement("p1", "Pair.3d.tsx", [0, 100, 0], turned(45)) as never);
  doc = addFeature(doc, placement("p2", "Pair.3d.tsx", [0, -100, 5], [0, 0, 0, 1]) as never);
  doc = { ...doc, checks: [{ id: "clash", kind: "interference" }] } as never;
  const parts = {
    "step:name:plate.step": { format: "step", data: plate, sha256: sha(plate) },
    "step:name:pin.step": { format: "step", data: pin },
    "3d:name:Pair.3d.tsx": { docText: serializeDocument(pair) },
  };
  const gcs = await createNodePlaneGcs();
  const alone = createEngine({ occt: await loadOcct(), gcs, build: "b1" });
  const helper = new OccApiImpl(await loadOcct());
  let built = 0;
  const pool = async (format: "step" | "iges", data: string): Promise<BuiltSource> => (built++, buildSource(helper, format, data));
  const kept = new Map<string, BuiltSource>();
  const store: SourceStore = { get: async (k) => kept.get(k), put: async (k, s) => void kept.set(k, structuredClone(s)) };
  const pooled = createEngine({ occt: await loadOcct(), gcs, build: "b1", sources: { pool, store, poolFromBytes: 0 } });

  const asked = await request(doc, parts);
  const serial = { observe: await alone.handle("/v1/observe", asked), check: await alone.handle("/v1/check", asked) };
  assert.equal(serial.observe.status, 200, JSON.stringify(serial.observe.body).slice(0, 400));
  assert.equal(serial.check.status, 200, JSON.stringify(serial.check.body).slice(0, 400));
  const parallel = { observe: await pooled.handle("/v1/observe", asked), check: await pooled.handle("/v1/check", asked) };
  assert.equal(built, 2, "each placed file built once, by the pool");
  assert.deepEqual(timeless(parallel.observe.body), timeless(serial.observe.body), "observe: the same bodies, faces, edges and triangles");
  assert.deepEqual(timeless(parallel.check.body), timeless(serial.check.body), "check: the same report");
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([...kept.keys()].sort(), [`b1|step:${sha(pin)}`, `b1|step:${sha(plate)}`].sort());

  // A re-open: a fresh kernel with the kept builds builds nothing, and answers the same.
  const reopened = createEngine({ occt: await loadOcct(), gcs, build: "b1", sources: { pool, store, poolFromBytes: 0 } });
  built = 0;
  assert.deepEqual(timeless((await reopened.handle("/v1/observe", asked)).body), timeless(serial.observe.body));
  assert.equal(built, 0, "nothing built again");

  // A changed file misses: its new text is built, the other file is kept.
  const pin2 = await block([2, 2, 7]);
  built = 0;
  const changed = await reopened.handle("/v1/observe", await request(doc, { ...parts, "step:name:pin.step": { format: "step", data: pin2 } }));
  assert.equal(changed.status, 200);
  assert.equal(built, 1, "only the changed file is built");
  // Another kernel build misses every kept source.
  const other = createEngine({ occt: await loadOcct(), gcs, build: "b2", sources: { pool, store, poolFromBytes: 0 } });
  built = 0;
  await other.handle("/v1/observe", asked);
  assert.equal(built, 2, "another kernel builds both files again");

  // Prepared first, as the page sends each placed file once it has read it: the observe waits for that build, builds
  // the file only once, and answers the same.
  const early = createEngine({ occt: await loadOcct(), gcs, build: "b3", sources: { pool, store, poolFromBytes: 0 } });
  built = 0;
  const warmed = await early.handle("/v1/prepare", { params: { parts: { "step:name:plate.step": parts["step:name:plate.step"] } } });
  assert.equal(warmed.status, 202);
  assert.equal(warmed.body.building, 1);
  assert.deepEqual(timeless((await early.handle("/v1/observe", asked)).body), timeless(serial.observe.body));
  assert.equal(built, 2, "the prepared file is not built again");
});

test("a source built in parts by three kernels, as the page's pool builds a large file, is the source one kernel builds", async () => {
  // A block with a hole: faces of several types, circles among its edges.
  let doc = addFeature(newDocument("Holed"), { id: "block", name: "Block", type: "box", center: [0, 0, 5], size: [40, 30, 10], operation: "new" } as never);
  doc = addFeature(doc, { id: "hole", name: "Hole", type: "cylinder", center: [5, 0, 5], radius: 4, height: 20, operation: "cut" } as never);
  const step = (await exportDocument({ docText: serializeDocument(doc), format: "step" })).content as string;
  const [reader, other, third] = [new OccApiImpl(await loadOcct()), new OccApiImpl(await loadOcct()), new OccApiImpl(await loadOcct())];
  const whole = buildSource(new OccApiImpl(await loadOcct()), "step", step);
  const breps = translatedSource(reader, "step", step);
  const parts = {
    mesh: sourcePart(reader, sourceShape(reader, breps), "mesh"),
    mass: sourcePart(other, sourceShape(other, structuredClone(breps)), "mass"),
    topology: sourcePart(third, sourceShape(third, structuredClone(breps)), "topology"),
  };
  const joined = joinedSource(breps, structuredClone(parts));
  assert.ok(whole.observation.faces.length >= 7 && whole.observation.edges.some((e) => e.type === "circle"), "the block has its hole");
  assert.ok(whole.observation.faces.every((f) => typeof f.triStart === "number"), "each face says where its triangles start");
  assert.deepEqual(joined, whole);
});

test("a STEP file is read once, and its roots' BRep text is what OCCT's plain reader makes of it", async () => {
  // The plain reader answers one shape: a file of several roots is a compound of them, and so is a file whose one root is
  // a compound. Its roots were told apart by a second, XCAF read of the whole file; the one XCAF read gives the same text.
  const occt = await loadOcct();
  const plain = (text: string): string[] => {
    const shape = occt.importStep(text);
    if (occt.getShapeType(shape) !== "compound") return [occt.toBREP(shape)];
    const doc = occt.importXCAFFromSTEP(text);
    try {
      const roots = doc.getRoots().flatMap((l) => {
        const root = doc.getLabelInfo(l).shapeHandle;
        return root === null ? [] : [root];
      });
      return roots.length > 1 ? roots.map((r) => occt.toBREP(r)) : [occt.toBREP(shape)];
    } finally {
      doc.close();
    }
  };
  const written = occt.createXCAFDocument();
  const roots = [occt.makeBox(10, 20, 30), occt.makeCylinder(4, 12), occt.makeCompound([occt.makeBox(2, 2, 2), occt.translate(occt.makeBox(1, 1, 1), 5, 0, 0)])];
  roots.forEach((shape, i) => written.addShape(occt.translate(shape, 40 * i, 0, 0)));
  const files: Record<string, string> = { "three roots": written.exportSTEP() };
  written.close();
  const nist = new URL("../../../../domain/3d-core/fixtures/step-pmi/nist/", import.meta.url);
  for (const name of ["nist_ctc_01_asme1_ap242-e1.stp", "nist_ctc_05_asme1_ap242-e1.stp"]) files[name] = readFileSync(new URL(name, nist), "utf8");
  for (const [name, text] of Object.entries(files)) assert.deepEqual(translatedSource(new OccApiImpl(await loadOcct()), "step", text), plain(text), name);
  assert.equal(translatedSource(new OccApiImpl(await loadOcct()), "step", files["three roots"]!).length, 3, "each root its own BRep text");
});

// The 3D service builds a request's placed files as the page does (src/source-worker.ts, src/rebuilds.ts): the page's
// pool over worker_threads, and a provider that keeps each file's source by its sha256. The roll-ups of the exocortex
// helmet's two plans translated its 122 files again, one after another, in the service's one kernel.
const NIST = ["nist_ctc_01_asme1_ap242-e1.stp", "nist_ctc_03_asme1_ap242-e2.stp", "nist_ctc_05_asme1_ap242-e1.stp"].map((name) =>
  readFileSync(new URL(`../../../../domain/3d-core/fixtures/step-pmi/nist/${name}`, import.meta.url), "utf8"));

test("the service's source workers build a STEP file, whole and in parts, as one kernel builds it", async () => {
  const one = buildSource(new OccApiImpl(await loadOcct()), "step", NIST[0]!);
  assert.deepEqual(await serviceSourcePool({ size: 2 })("step", NIST[0]!), one, "whole, in a worker");
  assert.deepEqual(await serviceSourcePool({ size: 3, splitBytes: 1 })("step", NIST[0]!), one, "in parts, by three workers");
});

test("the service checks a document of placed STEP files as one kernel does, and a second document reuses their sources", async () => {
  let doc = newDocument("Bench");
  NIST.forEach((_, i) => (doc = addFeature(doc, placement(`n${i}`, `n${i}.step`, [300 * i, 0, 0], turned(30 * i)) as never)));
  const parts = Object.fromEntries(NIST.map((data, i) => [`step:name:n${i}.step`, { format: "step" as const, data }]));
  const alone = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "b1" });
  const page = await alone.handle("/v1/check", await request(doc, parts));
  assert.equal(page.status, 200, JSON.stringify(page.body).slice(0, 400));
  const untimed = (r: any) => ({ ...r, buildMs: 0, checks: r.checks.map((c: any) => ({ ...c, ms: 0 })) });
  const before = sourceCounts();
  const service = await designCheckReport({ docText: serializeDocument(doc), parts });
  assert.deepEqual(untimed(service), untimed((page.body as any).result));
  assert.equal(sourceCounts().built - before.built, 3, "each file built once");
  // Another document placing the same files (a second plan's design): nothing is translated again.
  const moved = addFeature(doc, placement("again", "n0.step", [0, 400, 0], [0, 0, 0, 1]) as never);
  const between = sourceCounts();
  assert.equal((await designCheckReport({ docText: serializeDocument(moved), parts })).checks.length, service.checks.length);
  assert.deepEqual([sourceCounts().built - between.built, sourceCounts().memory - between.memory], [0, 3]);
});
