// THE EDIT PATH'S SPANS, RECORDED FOR REAL (`@commandagi/world/spans.js`; docs/research/3d-performance.md § the whole
// edit path measured). The editor's store opens and edits a document on the page's engine (the code page-kernel.js runs
// in its workers) with the real kernel, and the spans it records are read back: the open's first visible result and its
// exact build, an edit's first changed result and its exact build (tagged with its feature, action, revision, executor
// and the cache's hits), the kernel's own span, and a delete drawn from the last build before its build lands. Then the
// 3D service's chunked and focused observe answers are held to its whole answer. Nothing of ours is mocked.
//
//   cd packages/applets/3d-design/eval && npx tsx --test scripts/edit-spans.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createSpans, spans } from "@commandagi/world/spans.js";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { runCodeSource } from "@commandagi/document/code/runner";
import { serializeDocument } from "@commandagi/3d-core/io";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { createDocumentStore } from "@commandagi/app-3d-design/ui/store/document";
import { createThreeDPartHostBridge } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import { observeThreeD } from "../src/observe.js";
import { ObserveCache } from "../src/observe-cache.js";
import { assembleObserveChunks } from "@commandagi/world/observe-chunks.js";
import { observeChunks, observeResult } from "../src/observe-core.js";

const SOURCE = `export default () => (
  <part name="spans">
    <box id="base" center={[0, 0, 5]} size={[40, 30, 10]} operation="new" />
    <cylinder id="hole" center={[0, 0, -1]} axis={[0, 0, 1]} radius={5} height={12} operation="cut" consumes={["base"]} />
    <box id="side" center={[60, 0, 5]} size={[10, 10, 10]} operation="new" />
  </part>
);
`;
const doc0 = () => documentOfGraph(runCodeSource({ path: "Spans.3d.tsx", source: SOURCE, inputs: {} }).graph);

test("off, the recorder keeps nothing and its open span is one shared object", () => {
  const r = createSpans({ capacity: 8 });
  assert.equal(r.begin("a"), r.begin("b"));
  assert.equal(r.begin("a").end(), null);
  assert.equal(r.span("a", 0), null);
  assert.deepEqual(r.records(), []);
});

test("the ring keeps the newest records and counts the ones it overwrote", () => {
  let t = 0;
  const r = createSpans({ capacity: 3, on: true, now: () => t });
  for (let i = 0; i < 5; i++) {
    const s = r.begin(`s${i}`, { feature: `f${i}` });
    t += 2;
    s.end({ executor: "page" });
  }
  assert.deepEqual(r.records().map((x) => [x.span, x.ms, x.feature, x.executor]), [["s2", 2, "f2", "page"], ["s3", 2, "f3", "page"], ["s4", 2, "f4", "page"]]);
  assert.equal(r.dropped, 2);
  assert.equal(r.jsonl().split("\n").filter(Boolean).length, 3);
  assert.equal(r.take().length, 3);
  assert.deepEqual(r.records(), []);
});

test("the store's open and edits on the page's engine record their spans, tagged", { timeout: 120000 }, async () => {
  const gcs = await createNodePlaneGcs();
  const engine = createEngine({ occt: await loadOcct(), gcs, build: "test" });
  // A frame is a turn of the event loop here: the store draws a provisional result only where frames exist.
  const raf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0)) as never;
  spans.enable(512);
  spans.clear();
  spans.probe = () => ({ wasmBytes: engine.stats().memoryBytes, rssBytes: process.memoryUsage().rss });
  const bridge = createThreeDPartHostBridge();
  const store = createDocumentStore(bridge);
  bridge.set({
    observe: async (text, digest) => {
      const doc = { id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") };
      const answer = await engine.handle("/v1/observe", { inputs: { doc }, params: { digest } });
      assert.equal(answer.status, 200, JSON.stringify(answer.body).slice(0, 300));
      const body = answer.body as { result: Record<string, unknown>; ran: unknown };
      return { ...body.result, ran: body.ran } as never;
    },
  } as never);
  /** Waits until the span `name` is recorded (the edit's exact build lands a frame after the commit). */
  const recorded = async (name: string) => {
    for (let i = 0; i < 2000; i++) {
      const found = spans.records().find((r) => r.span === name);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail(`no ${name} span: ${JSON.stringify(spans.records().map((r) => r.span))}`);
  };
  try {
    store.getState().resetForOpen();
    store.setState({ doc: doc0(), kernel: { gcs } as never, kernelStatus: "ready" });
    await store.getState().rebuildNow();
    const visible = await recorded("open:first-visible");
    const complete = await recorded("open:complete");
    assert.equal(complete.executor, "page");
    assert.match(String(complete.rev), /^[0-9a-f]{16}$/);
    assert.ok(visible.at + visible.ms <= complete.at + complete.ms + 0.1);
    const kernel = spans.records().find((r) => r.span === "kernel:observe")!;
    assert.equal(kernel.executor, "page");
    assert.equal(kernel.cache?.hit, 0, "an open of a document the engine never built reuses no feature");
    assert.ok(kernel.cache!.miss >= 3);
    assert.ok((kernel.wasmBytes ?? 0) > 0);
    const memory = spans.records().find((r) => r.span === "open:memory")!;
    assert.ok(memory.wasmBytes! > 0 && memory.rssBytes! > 0);

    // An edit of the hole: its spans carry the feature and the store's action, and the kernel reused the box before it.
    spans.clear();
    store.getState().updateFeature("hole", { radius: 6 } as never);
    const exact = await recorded("edit:exact");
    const first = await recorded("edit:first-frame");
    assert.equal(exact.feature, "hole");
    assert.equal(exact.action, "feat:hole:radius");
    assert.equal(exact.executor, "page");
    assert.ok(Number(exact.reused) >= 1, `the kernel reused the box: ${JSON.stringify(exact)}`);
    assert.ok(first.ms <= exact.ms + 0.1);
    const edited = spans.records().find((r) => r.span === "kernel:observe")!;
    assert.ok(edited.cache!.hit >= 1 && edited.cache!.miss >= 1, JSON.stringify(edited));
    const stage = spans.records().find((r) => r.span === "3d:observe")!;
    assert.equal(stage.feature, "hole", "a stage's span carries its gesture's tags");

    // A delete of a body nothing reads is drawn from the last build at once (`provisional.ts`): its first frame is
    // recorded before the kernel answered.
    spans.clear();
    store.getState().deleteFeature("side");
    const deleted = await recorded("edit:exact");
    const drawn = await recorded("edit:first-frame");
    const answered = spans.records().find((r) => r.span === "kernel:observe")!;
    assert.equal(deleted.feature, "side");
    assert.ok(drawn.at + drawn.ms < answered.at + answered.ms, `the delete was drawn before the kernel answered: ${JSON.stringify(spans.records())}`);
  } finally {
    globalThis.requestAnimationFrame = raf;
    spans.probe = null;
    spans.clear();
    spans.disable();
    store.dispose();
  }
});

test("the service's chunked and focused answers are its whole answer, body by body", { timeout: 120000 }, async () => {
  const text = serializeDocument(doc0());
  const cache = new ObserveCache<never>();
  const whole = await observeThreeD(text, "d", { cache: cache as never });
  const ids = whole.observation.bodies.map((b) => b.id);
  assert.ok(ids.length >= 2, `two bodies: ${ids}`);
  // Chunks: each body with its triangles, in the answer's order, then the end; assembled, the whole answer.
  const chunks = observeChunks(whole);
  assert.equal(chunks.at(-1)!.kind, "end");
  const bodies = chunks.filter((c) => c.kind === "body");
  assert.deepEqual(bodies.map((c) => c.body.id), ids);
  const result = observeResult(whole);
  for (const c of bodies) {
    assert.deepEqual(c.body, result.observation.bodies.find((b) => b.id === c.body.id));
    assert.deepEqual(c.mesh, result.meshes.find((m) => m.id === c.body.id));
  }
  assert.equal(JSON.stringify(assembleObserveChunks(chunks)), JSON.stringify(result));
  // Focus on the second body: it comes first, whole and meshed; the other is its box and mass alone.
  const focus = new Set([ids[1]!]);
  const focused = await observeThreeD(text, "d", { cache: cache as never }, [], undefined, { focus });
  const fb = focused.observation.bodies;
  const full = (id: string) => whole.observation.bodies.find((b) => b.id === id)!;
  assert.deepEqual(fb.find((b) => b.id === ids[1])!.faces, full(ids[1]!).faces);
  const out = fb.find((b) => b.id === ids[0])!;
  assert.deepEqual([out.faces.length, out.edges.length], [0, 0]);
  assert.deepEqual(out.bounds, full(ids[0]!).bounds);
  assert.ok(Math.abs(out.mass.volume - full(ids[0]!).mass.volume) < 1e-9);
  assert.deepEqual(focused.meshes.map((m) => m.id), [ids[1]]);
  assert.deepEqual(observeChunks(focused, focus).flatMap((c) => (c.kind === "body" ? [[c.body.id, !!c.mesh]] : [])), [[ids[1], true], [ids[0], false]]);
});
