// THE KERNEL RUNS WHERE THERE IS NO USER TIMING. workerd (the cloud place, the api worker's CadKernel) has
// `performance.now()` and no `performance.measure`; the kernel's measures threw "performance.measure is not a function"
// and the deploy's kernel check (`POST /kernels/3d/v1/check`, scripts/testing/smoke-run-code.mjs) answered 422 on 2026-11-08.
// Here the same box document goes through the same engine route with `performance.measure` removed, as workerd has it,
// and again with it present: both answer 200 with checks, and the present one records the `kernel` measures.
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/no-user-timing.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

test("the kernel check answers 200 with no performance.measure, and records its measures where there is one", async () => {
  const doc = addFeature(newDocument("Box"), { id: "b0", name: "Box", type: "box", center: [0, 0, 0], size: [10, 10, 6], operation: "new" } as never);
  const text = serializeDocument(doc);
  const body = { inputs: { doc: { id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") } }, params: {} };
  const e = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });

  const perf = globalThis.performance as unknown as Record<string, unknown>;
  const measure = perf.measure;
  try {
    perf.measure = undefined;
    const bare = await e.handle("/v1/check", body);
    assert.equal(bare.status, 200, JSON.stringify(bare.body));
    assert.ok(Array.isArray((bare.body as { result?: { checks?: unknown } }).result?.checks), JSON.stringify(bare.body).slice(0, 300));
  } finally {
    perf.measure = measure;
  }
  performance.clearMeasures();
  const timed = await e.handle("/v1/check", body);
  assert.equal(timed.status, 200, JSON.stringify(timed.body));
  assert.ok(performance.getEntriesByType("measure").some((m) => m.name.startsWith("kernel ")), "the kernel's measures are on the timeline");
});
