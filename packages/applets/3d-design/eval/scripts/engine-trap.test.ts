// THE PAGE'S AND THE DURABLE OBJECT'S ENGINE AFTER A TRAP (src/engine.ts, src/kernel-trap.ts). The engine runs on a
// kernel whose memory is capped a little over the module's initial 16 MiB, as a Durable Object's is capped at its share,
// and a plate with 300 bosses runs it out of memory. The trap reaches the engine only as a boss's failure ("fuse:
// unreachable"): before 2026-11-13 the engine answered it as the document's fault and went on with the damaged heap,
// and its `check` had no bill of materials without the build, which the service got in 68eee7ff366. Now:
// - `check` answers the report with no build: the build an error with the kernel's words, the cost check priced over
//   what the code states of its parts, and `restart`, so the host starts a fresh kernel;
// - `observe` answers 503 `restart`, not a build that blames a boss;
// - the engine answers nothing more, and a Durable Object falls to the next place (503 `kernel_unavailable`).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { serializeDocument } from "@commandagi/3d-core/io";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import { KernelObject } from "../src/kernel-object.js";

const docFile = (text: string) => {
  const bytes = Buffer.from(text, "utf8");
  return { id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") };
};
/** The kernel's memory: 17 MiB at most. */
const smallKernel = () => loadOcct({ memory: new WebAssembly.Memory({ initial: 256, maximum: 272 }) });
/** A plate with `n` bosses joined one by one, priced by a cost check. */
const bossed = (n: number) => {
  let d = addFeature(newDocument("Bossed"), { id: "base", name: "Base", type: "box", center: [0, 0, 5], size: [400, 400, 10], operation: "new" } as never);
  for (let i = 0; i < n; i++)
    d = addFeature(d, { id: `boss${String(i).padStart(4, "0")}`, name: `Boss ${i}`, type: "cylinder", center: [-180 + (i % 30) * 12, -180 + Math.floor(i / 30) * 12, 10], axis: [0, 0, 1], radius: 4 + (i % 3), height: 8 + (i % 5), operation: "add" } as never);
  const bodyMeta = { base: { name: "Plate", engineering: { partNumber: "PN-PLATE", process: "purchased", suppliers: [{ name: "Shop", currency: "USD", priceBreaks: [{ unitPrice: 7 }] }] } } };
  return serializeDocument({ ...d, bodyMeta: { ...d.bodyMeta, ...bodyMeta }, checks: [{ id: "cost", kind: "cost", options: { quantities: [1, 10] } }] } as never);
};
const box = serializeDocument(addFeature(newDocument("Box"), { id: "b", name: "Box", type: "box", center: [0, 0, 0], size: [10, 20, 30], operation: "new" } as never));

test("a check that runs the engine's kernel out of memory still prices its parts, and the engine asks for a fresh kernel", { timeout: 600_000 }, async () => {
  const engine = createEngine({ occt: await smallKernel(), gcs: await createNodePlaneGcs(), build: "test" });
  const fine = await engine.handle("/v1/check", { inputs: { doc: docFile(box) }, params: {} });
  assert.equal(fine.status, 200, JSON.stringify(fine.body).slice(0, 400));

  const r = await engine.handle("/v1/check", { inputs: { doc: docFile(bossed(300)) }, params: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
  const report = r.body.result as any;
  assert.deepEqual(report.checks.map((c: { id: string; status: string }) => `${c.id}:${c.status}`), ["build:failed", "cost:passed"]);
  assert.match(report.findings[0].message, /unreachable|memory access out of bounds|bad_alloc|out of memory/);
  assert.match(report.findings[0].message, /\(the 3D kernel ran out of memory\)/);
  assert.deepEqual(report.logistics.lines.map((l: { partNumber: string; qty: number }) => `${l.partNumber} × ${l.qty}`), ["PN-PLATE × 1"]);
  assert.ok(report.problems >= 1, "a design the kernel could not build does not pass");
  assert.equal(r.body.restart, true, "the host starts a fresh kernel");

  // The damaged kernel answers nothing more.
  const after = await engine.handle("/v1/observe", { inputs: { doc: docFile(box) }, params: {} });
  assert.equal(after.status, 503);
  assert.equal(after.body.restart, true);
});

test("an observe that runs the kernel out of memory is a restart, not a boss that failed; a Durable Object falls to the next place", { timeout: 600_000 }, async () => {
  const engine = createEngine({ occt: await smallKernel(), gcs: await createNodePlaneGcs(), build: "test" });
  const r = await engine.handle("/v1/observe", { inputs: { doc: docFile(bossed(300)) }, params: {} });
  assert.equal(r.status, 503, JSON.stringify(r.body).slice(0, 400));
  assert.equal(r.body.error, "kernel_unavailable");
  assert.equal(r.body.restart, true);
  assert.match(String(r.body.reason), /the page's kernel stopped: .*(unreachable|memory access out of bounds|bad_alloc|out of memory)/);

  const stored = new Map<string, unknown>();
  const object = new KernelObject(
    { get: async <T>(k: string) => stored.get(k) as T | undefined, put: async (k, v) => void stored.set(k, v) },
    { load: async () => ({ occt: await smallKernel(), gcs: await createNodePlaneGcs(), gcsMemoryBytes: () => 0 }), build: "test", maxMemoryBytes: 2 ** 40 },
  );
  const checked = await object.fetch(new Request("https://cad-kernel/v1/check", { method: "POST", body: JSON.stringify({ inputs: { doc: docFile(bossed(300)) }, params: {} }) }));
  const body = (await checked.json()) as any;
  assert.equal(checked.status, 503, JSON.stringify(body).slice(0, 400));
  assert.equal(body.error, "kernel_unavailable");
  assert.ok(stored.get("over"), "the object records that its kernel stopped");
});
