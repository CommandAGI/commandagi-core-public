// An assembly check of many filleted sketch parts in one kernel (bunker's unit, CommandAGI's products as op trees of
// curve sketches): 6 placed assemblies of 8 boards, each a sketch of a rounded outline and 12 rounded slots (about
// 1,300 arcs), extruded, its top edges rounded. Until 2026-11-04 the sketch solver ran out of its 16 MB after a few
// dozen such sketches (packages/kernels/gcs-core/src/heap.test.ts). Here the build is whole, the check passes, the OCCT
// heap stays small, and each body's exact box is read once: it was read twice (the bodies' facts and the interference
// check each read it), and it was most of the check's time (about 240 ms a board).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { filletedAssembly } from "./filleted-assembly.js";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { designCheckReport, exportDocument } from "../src/kernel-ops.js";
import { getKernel } from "../src/kernel.js";

test("an assembly of 48 filleted sketch boards builds whole and checks, each body's box read once", { timeout: 600_000 }, async () => {
  const a = filletedAssembly({ groups: 6, parts: 8, slots: 12 });
  const { occ } = await getKernel();
  const boxOf = occ.getBoundingBox.bind(occ);
  let boxes = 0;
  occ.getBoundingBox = (shape) => (boxes++, boxOf(shape));
  try {
    const report = await designCheckReport({ docText: a.docText, parts: a.parts });
    assert.deepEqual(report.checks.map((c) => `${c.id}:${c.status}`), ["interference:passed"]);
    assert.ok(boxes <= a.boards, `${boxes} exact boxes for ${a.boards} bodies`);
    // 48 boards are about 40 MB here; the heap's cap is 4 GB.
    assert.ok(occ.memoryBytes() < 256 * 1024 * 1024, `the OCCT heap is ${Math.round(occ.memoryBytes() / 1048576)} MB`);
  } finally {
    occ.getBoundingBox = boxOf;
  }
});

// AN ASSEMBLY THAT PLACES A FEW FILES MANY TIMES (exocortex, 2026-11-13: the helmet's 288 placed parts, 66 tiles of 6
// STEP files each). The feature cache twinned every body after every step, so its shapes grew with the square of the
// placements, and the check stopped in the kernel with std::bad_alloc at the 35th tile: the bill of materials was
// never built. Here 300 placements of three STEP files of 40, 30 and 20 solids: the build keeps one twin per placed
// body, each placement a location over its file's shapes, and the cost check prices every placement. With the kernel
// out of memory the same roll-up still comes, the failure an error of its own.

/** A STEP file of `n` separate blocks in a row: a file of many solids, as a board's components are. */
const blocks = async (name: string, n: number) => {
  let doc = newDocument(name);
  for (let i = 0; i < n; i++) doc = addFeature(doc, { id: `b${i}`, name: `b${i}`, type: "box", center: [i * 3, 0, 1], size: [2, 2, 2], operation: "new" } as never);
  return (await exportDocument({ docText: serializeDocument(doc), format: "step" })).content as string;
};

async function manyPlacements(count: number) {
  const files = { "a.step": 40, "b.step": 30, "c.step": 20 } as const;
  const parts: Record<string, { format: "step"; data: string }> = {};
  for (const [file, n] of Object.entries(files)) parts[`step:name:${file}`] = { format: "step", data: await blocks(file, n) };
  let doc = newDocument("Many");
  const names = Object.keys(files);
  const bodyMeta: Record<string, unknown> = {};
  for (let i = 0; i < count; i++) {
    const file = names[i % names.length]!, id = `p${i}`;
    const turn = (i * 7) % 360, q = [0, 0, Math.sin((turn * Math.PI) / 360), Math.cos((turn * Math.PI) / 360)];
    doc = addFeature(doc, { id, name: id, type: "externalPart", fileName: file, importer: "step", operation: "new", placement: { position: [(i % 20) * 150, Math.floor(i / 20) * 150, 0], quaternion: q, scale: 1 } } as never);
    bodyMeta[id] = { name: id, engineering: { partNumber: `PN-${file}`, process: "purchased", suppliers: [{ name: "Shop", currency: "USD", priceBreaks: [{ unitPrice: 2 }] }] } };
  }
  const docText = serializeDocument({ ...doc, bodyMeta: { ...doc.bodyMeta, ...bodyMeta }, checks: [{ id: "cost", kind: "cost", options: { quantities: [1, 10] } }] } as never);
  return { docText, parts };
}

const linesOf = (report: Awaited<ReturnType<typeof designCheckReport>>) =>
  report.logistics?.lines.map((l) => `${l.partNumber} × ${l.qty}`).sort();

test("300 placements of three files build in a small heap, and the roll-up does not wait for the kernel", { timeout: 600_000 }, async () => {
  const { docText, parts } = await manyPlacements(300);
  const { occ } = await getKernel();
  const shapesBefore = occ.shapeCount();
  const report = await designCheckReport({ docText, parts });
  assert.deepEqual(report.checks.map((c) => `${c.id}:${c.status}`), ["cost:passed"], JSON.stringify(report.findings.filter((f) => f.severity === "error")));
  assert.deepEqual(linesOf(report), ["PN-a.step × 100", "PN-b.step × 100", "PN-c.step × 100"]);
  // One twin of each placed body for the feature cache, one location of each: about 3 shapes a placement, not one per
  // body per step (45,000 twins of 30 solids each).
  const made = occ.shapeCount() - shapesBefore;
  assert.ok(made < 10 * 300, `${made} shapes for 300 placements`);
  assert.ok(occ.memoryBytes() < 512 * 1024 * 1024, `the OCCT heap is ${Math.round(occ.memoryBytes() / 1048576)} MB`);

  // The kernel out of memory (the edge this test cannot afford to reach): the same lines, priced, and the build an error.
  const { docText: other } = await manyPlacements(299);
  const importStep = occ.importSTEP.bind(occ), located = occ.located?.bind(occ);
  occ.importSTEP = () => { throw new Error("std::bad_alloc"); };
  occ.located = () => { throw new Error("std::bad_alloc"); };
  try {
    const failed = await designCheckReport({ docText: other, parts });
    assert.deepEqual(failed.checks.map((c) => `${c.id}:${c.status}`), ["build:failed", "cost:passed"]);
    assert.match(failed.findings[0]!.message, /std::bad_alloc \(the 3D kernel ran out of memory\)/);
    assert.deepEqual(linesOf(failed), ["PN-a.step × 100", "PN-b.step × 100", "PN-c.step × 99"]);
    assert.ok(failed.problems >= 1, "a design the kernel could not build does not pass");
  } finally {
    occ.importSTEP = importStep;
    occ.located = located;
  }
});

// A DOCUMENT OF MANY BODIES, EACH MADE OF A FEW FEATURES (the selective pallet rack, 2026-11-22: at six bays 132 bodies
// of frames, beams, decks and fixings in 695 steps). The feature cache twinned every body after every step that reads
// the bodies, so its twins grew with the square of the bodies: 27,057 at three bays, and the six-bay rack filled the
// kernel's 4 GiB alone (248, 611, 1,187 and 4,069 MB for 1, 2, 3 and 6 bays; now 33, 48 and 69 MB for 1, 3 and 6). A body is twinned once, and again only after a kernel call
// takes its shape. Here 240 bodies, each a block with a rod added and a hole cut: about 1,000 twins and 28 MB (58,320 twins and 611 MB before).
test("240 bodies of three features each build with one twin of each body after each change", { timeout: 600_000 }, async () => {
  let doc = newDocument("Bodies");
  for (let i = 0; i < 240; i++) {
    const x = (i % 20) * 60, y = Math.floor(i / 20) * 60;
    doc = addFeature(doc, { id: `b${i}`, name: `b${i}`, type: "box", center: [x, y, 10], size: [40, 40, 20], operation: "new" } as never);
    doc = addFeature(doc, { id: `r${i}`, name: `r${i}`, type: "cylinder", center: [x, y, 20], axis: [0, 0, 1], radius: 6, height: 30, operation: "add", consumes: [`b${i}`] } as never);
    doc = addFeature(doc, { id: `h${i}`, name: `h${i}`, type: "cylinder", center: [x + 12, y + 12, 0], axis: [0, 0, 1], radius: 3, height: 40, operation: "cut", consumes: [`b${i}`] } as never);
  }
  const { createEngine } = await import("../src/engine.js");
  const { loadOcct } = await import("../src/occ.js");
  const { createNodePlaneGcs } = await import("@commandagi/gcs-core/node");
  const occt = await loadOcct(), raw = occt.getRawKernel() as unknown as { twin: (h: number) => number };
  let twins = 0;
  const twin = raw.twin.bind(raw);
  raw.twin = (h) => (twins++, twin(h));
  const engine = createEngine({ occt, gcs: await createNodePlaneGcs(), build: "test" });
  const text = serializeDocument(doc), digest = createHash("sha256").update(text).digest("hex");
  const a = await engine.handle("/v1/observe", { inputs: { doc: { id: digest, bytes: Buffer.from(text).toString("base64") } }, params: { digest, materials: [], form: "binary" } });
  assert.equal(a.status, 200, JSON.stringify(a.body).slice(0, 2000));
  const { memoryBytes } = engine.stats();
  assert.ok(twins < 5 * 240, `${twins} twins for 240 bodies`);
  assert.ok(memoryBytes < 128 * 1024 * 1024, `the OCCT heap is ${Math.round(memoryBytes / 1048576)} MB`);
});
