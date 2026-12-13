// A page worker started again continues a document from the frontier it kept (`src/engine.ts`, `ui/model/frontier.ts`).
// Two engines, each with its own OCCT instance, share one store as two workers share IndexedDB: the first builds a
// 40-feature bracket and writes its frontier once idle; the second, cold, observes an edit of the last fillet and runs
// only the steps the frontier does not hold. Its answer is a cold engine's answer without a frontier, timings aside.
// Real kernels; the store is a map that copies what it keeps, as IndexedDB does.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import type { FrontierBlob } from "@commandagi/app-3d-design/ui/model/frontier";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import type { KeptStore } from "../src/source-cache.js";
import { runCodeSource } from "@commandagi/document/code/runner";
import { bracket40 } from "./bracket40.js";

/** The bracket as the page sends it: the op graph its code makes, as JSON. */
const bracket = (radius: number) => JSON.stringify(runCodeSource({ path: "Bracket.3d.tsx", source: bracket40(radius), inputs: {} }).graph);

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
const engine = async (frontier?: KeptStore<FrontierBlob>) => createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test", ...(frontier ? { frontier } : {}) });
type Observation = Record<string, unknown> & { featureMs?: Record<string, number> };
async function observe(e: Awaited<ReturnType<typeof engine>>, text: string): Promise<Observation> {
  const answer = await e.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: {} });
  assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300));
  return (answer.body as { result: { observation: Observation } }).result.observation;
}
const stated = ({ rebuildMs: _r, featureMs: _f, bodyMs: _b, meshMs: _m, reused: _u, ...rest }: Observation) => rest;

test("a cold engine continues a document from the frontier another engine wrote", { timeout: 300_000 }, async () => {
  const kept = new Map<string, FrontierBlob>();
  let writes = 0;
  const store: KeptStore<FrontierBlob> = {
    get: async (k) => (kept.has(k) ? structuredClone(kept.get(k)) : undefined),
    put: async (k, v) => void (writes++, kept.set(k, structuredClone(v))),
  };
  const first = await engine(store);
  await observe(first, bracket(1));
  assert.equal(writes, 0, "the frontier is written once the engine idles, not on the edit's path");
  await new Promise((r) => setTimeout(r, 1700));
  assert.equal(writes, 1);
  const blob = [...kept.values()][0]!;
  assert.ok(blob.entries.length > 0);

  const second = await engine(store);
  const continued = await observe(second, bracket(2));
  const ran = Object.keys(continued.featureMs ?? {});
  assert.ok(ran.includes("roots"), `the edited fillet ran: ${ran.join(", ")}`);
  assert.ok(ran.length <= 1 + 40 - blob.entries.length, `ran ${ran.length} features with ${blob.entries.length} steps kept`);
  const cold = await observe(await engine(), bracket(2));
  assert.equal(Object.keys(cold.featureMs ?? {}).length, 40);
  assert.deepEqual(stated(continued), stated(cold));
});
