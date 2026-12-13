// BODY BY BODY (src/observe-core.ts `bodyStream`; docs/local-platform.md § the document session, body by body): the
// page's engine streams each body as soon as its rebuild made it final, while the rebuild goes on. The assembled stream
// is the whole answer of another engine, byte for byte (but the times); the first body comes before the rebuild ends on
// a document of many bodies; chunks in any order assemble the same; an edit streams only what it reached, and a body
// after a barrier waits for it. Real kernels; nothing mocked.
//
//   cd packages/applets/3d-design/eval && npx tsx --test scripts/body-stream.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { runCodeSource } from "@commandagi/document/code/runner";
import { serializeDocument } from "@commandagi/3d-core/io";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { createEngine, type Engine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import { assembleObserveChunks } from "@commandagi/world/observe-chunks.js";
import type { ObserveChunk } from "../src/observe-core.js";
import { branchesSource } from "./bench-docs.js";

const TIMES = new Set(["rebuildMs", "featureMs", "bodyMs", "meshMs", "ran"]);
/** The answer as JSON, without what differs between two runs of one build: its times and where it ran. */
const bytesOf = (answer: unknown) => JSON.stringify(answer, (k, v) => (TIMES.has(k) ? undefined : v));

const engine = async () => createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });
const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
const textOf = (source: string) => serializeDocument(documentOfGraph(runCodeSource({ path: "Stream.3d.tsx", source, inputs: {} }).graph));

async function streamed(e: Engine, text: string, params: Record<string, unknown> = {}) {
  const chunks: (ObserveChunk & { at: number })[] = [];
  const t0 = performance.now();
  const a = await e.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "d", stream: true, ...params } }, undefined, (c) => chunks.push({ ...c, at: performance.now() - t0 }));
  assert.equal(a.status, 200, JSON.stringify(a.body).slice(0, 300));
  const end = a.body.result as ObserveChunk;
  assert.equal(end.kind, "end");
  return { chunks, end, ms: performance.now() - t0 };
}
async function whole(e: Engine, text: string, params: Record<string, unknown> = {}) {
  const a = await e.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "d", ...params } });
  assert.equal(a.status, 200);
  return a.body.result;
}

test("the assembled stream is the whole answer, byte for byte, and the first body comes before the rebuild ends", { timeout: 240000 }, async () => {
  const text = textOf(branchesSource(8, { join: false }));
  const [a, b] = await Promise.all([engine(), engine()]);
  const s = await streamed(a, text);
  const w = await whole(b, text);
  assert.equal(bytesOf(assembleObserveChunks([...s.chunks, s.end])), bytesOf(w));
  const bodies = s.chunks.filter((c) => c.kind === "body");
  // Each branch is final after its own last step: seven of eight come while the rebuild still runs.
  assert.equal(bodies.length, 8, "every body streamed");
  assert.equal(s.end.bodies.length, 0, "the end sends no body again");
  assert.equal(s.end.meshes.length, 0);
  assert.ok(bodies[0]!.at < s.ms * 0.5, `the first body at ${bodies[0]!.at.toFixed(0)} ms of ${s.ms.toFixed(0)} ms`);
  // In any order, the same answer.
  const shuffled = [s.end, ...[...s.chunks].reverse()];
  assert.equal(bytesOf(assembleObserveChunks(shuffled)), bytesOf(w));
  // An end without a body it names is not a whole answer.
  assert.throws(() => assembleObserveChunks([s.end, ...s.chunks.slice(1)]), /no body/);

  // An edit of branch 0's hole: the cache answers the other branches, and their bodies are streamed from the last build.
  const edited = text.replace('"radius":5,', '"radius":5.5,');
  assert.notEqual(edited, text);
  const s2 = await streamed(a, edited);
  const w2 = await whole(b, edited);
  assert.equal(bytesOf(assembleObserveChunks([...s2.chunks, s2.end])), bytesOf(w2));
  // The same text again: the kept answer is the end alone, every body in it.
  const s3 = await streamed(a, edited);
  assert.equal(s3.chunks.length, 0);
  const kept = (a: unknown) => JSON.stringify(a, (k, v) => (TIMES.has(k) || k === "cached" || k === "reused" ? undefined : v));
  assert.equal(kept(assembleObserveChunks([s3.end])), kept(assembleObserveChunks([...s2.chunks, s2.end])), "the kept answer");
});

test("a body that a later step reads waits for it; a step that reads every body holds every body until it has run", { timeout: 120000 }, async () => {
  const source = `export default () => (
  <part name="joined">
    <box id="a" center={[0, 0, 5]} size={[20, 20, 10]} operation="new" />
    <box id="b" center={[40, 0, 5]} size={[20, 20, 10]} operation="new" />
    <cylinder id="ha" center={[0, 0, -1]} axis={[0, 0, 1]} radius={3} height={12} operation="cut" consumes={["a"]} />
    <box id="c" center={[80, 0, 5]} size={[20, 20, 10]} operation="new" />
    <combine id="join" operation="union" consumes={["a", "c"]} />
  </part>
);
`;
  const text = textOf(source);
  const [a, b] = await Promise.all([engine(), engine()]);
  const s = await streamed(a, text);
  const w = (await whole(b, text)) as { observation: { bodies: { id: string; featureIds: string[] }[] } };
  assert.equal(bytesOf(assembleObserveChunks([...s.chunks, s.end])), bytesOf(w));
  // b is final after its own step; the join's body (a and c) after the last.
  const order = s.chunks.flatMap((c) => (c.kind === "body" ? [c.body.featureIds[0]] : []));
  assert.equal(order[0], "b", `b first: ${order}`);
  assert.equal(order.length, w.observation.bodies.length);
});

test("a streamed observe with a body moved by its row: the moved shape is what streams", { timeout: 120000 }, async () => {
  const doc = documentOfGraph(runCodeSource({ path: "Moved.3d.tsx", source: branchesSource(3, { join: false }), inputs: {} }).graph);
  const text = serializeDocument(doc);
  const [a, b] = await Promise.all([engine(), engine()]);
  // Both engines build the document first, so both answer the move from a warm feature cache (`reused` the same).
  await whole(a, text);
  const first = await whole(b, text) as { observation: { bodies: { id: string }[] } };
  const id = first.observation.bodies[0]!.id;
  const moved = serializeDocument({ ...doc, bodyMeta: { ...(doc.bodyMeta ?? {}), [id]: { transform: { position: [0, 0, 25], quaternion: [0, 0, 0, 1], scale: 1, pivot: [0, 0, 0] } } } } as never);
  const s = await streamed(a, moved);
  const w = await whole(b, moved);
  assert.equal(bytesOf(assembleObserveChunks([...s.chunks, s.end])), bytesOf(w));
  const sent = s.chunks.find((c) => c.kind === "body" && c.body.id === id) as Extract<ObserveChunk, { kind: "body" }>;
  assert.ok(sent && sent.body.bounds.min[2] > 20, "the body streamed where its row moved it");
});

test("a document session writes each body to its log as the build makes it final, before the build's end", { timeout: 240000 }, async () => {
  const { createSessions } = await import("../src/session.js");
  const { observeSession, observeThreeD } = await import("../src/observe.js");
  const { ObserveCache } = await import("../src/observe-cache.js");
  const text = textOf(branchesSource(8, { join: false }));
  const sessions = createSessions({
    place: "local",
    observe: (t, digest, materials, parts, memory, focus, onBody) =>
      observeSession(t, digest, materials, parts, memory as never, focus, onBody ? (c) => c.kind === "body" && onBody({ id: c.body.id, observation: c.body, ...(c.mesh ? { mesh: c.mesh } : {}) }) : undefined),
    read: async () => "",
  });
  const got: { t: string; at: number; piece?: { id: string; observation?: unknown; mesh?: unknown }; order?: string[] }[] = [];
  const t0 = performance.now();
  await sessions.handle({ id: "c", send: (m) => got.push({ ...(m as object as { t: string }), at: performance.now() - t0 }) }, { t: "open", text });
  await sessions.settled();
  const bodies = got.filter((e) => e.t === "body"), built = got.find((e) => e.t === "built")!;
  assert.equal(bodies.length, 8, "each body once: the build's end sends none again");
  assert.ok(bodies[0]!.at < built.at * 0.5, `the first body at ${bodies[0]!.at.toFixed(0)} ms, the build's end at ${built.at.toFixed(0)} ms`);
  // The log's bodies in the end's order are the whole answer's.
  const whole = await observeThreeD(text, "", { cache: new ObserveCache() as never });
  assert.deepEqual(built.order, whole.observation.bodies.map((b) => b.id));
  const byId = new Map(bodies.map((e) => [e.piece!.id, e.piece!]));
  assert.equal(bytesOf(built.order!.map((id) => byId.get(id)!.observation)), bytesOf(whole.observation.bodies));
  assert.equal(bytesOf(built.order!.map((id) => byId.get(id)!.mesh)), bytesOf(whole.meshes));
});

test("a focused edit streams the bodies its focus names, each as it is final; the others are their box in the end", { timeout: 240000 }, async () => {
  const text = textOf(branchesSource(4, { join: false }));
  const [a, b] = await Promise.all([engine(), engine()]);
  await Promise.all([whole(a, text), whole(b, text)]);
  const edited = text.replace('"radius":5,', '"radius":5.5,');
  const s = await streamed(a, edited, { focus: ["h0"] });
  const w = await whole(b, edited, { focus: ["h0"] });
  assert.equal(bytesOf(assembleObserveChunks([...s.chunks, s.end])), bytesOf(w));
  const sent = s.chunks.flatMap((c) => (c.kind === "body" ? [c.body.featureIds[0]] : []));
  assert.deepEqual(sent, ["p0"], "only the focused body streams");
  assert.ok(s.end.bodies.every((x) => x.faces.length === 0), "the others are their box");
});

test("finishObserveStream emits unstreamed bodies individually so end stays small and assembles identically", async () => {
  const { finishObserveStream } = await import("../src/observe-core.js");
  const body = (id: string) => ({ id, featureIds: [id], bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number] }, faces: [], edges: [], vertices: [] });
  const mesh = (id: string) => ({ id, positions: "AAAA", normals: "AAAA", indices: "AAAA" });
  const whole = {
    observation: { documentId: "doc", digest: "d", bodies: [body("already"), body("placed/a"), body("placed/b")], errors: {}, rebuildMs: 1 },
    meshes: [mesh("already"), mesh("placed/a"), mesh("placed/b")],
    meshTris: 3,
  };
  const already = new Map([["already", { body: whole.observation.bodies[0]!, mesh: whole.meshes[0]! }]]);
  const chunks: ObserveChunk[] = [{ kind: "body", body: whole.observation.bodies[0]!, mesh: whole.meshes[0]! }];
  finishObserveStream(whole as never, (c) => chunks.push(c), already as never);
  const bodyChunks = chunks.filter((c): c is Extract<ObserveChunk, { kind: "body" }> => c.kind === "body");
  const end = chunks.find((c): c is Extract<ObserveChunk, { kind: "end" }> => c.kind === "end")!;
  assert.deepEqual(bodyChunks.map((c) => c.body.id), ["already", "placed/a", "placed/b"]);
  assert.equal(end.bodies.length, 0, "end carries no unstreamed bodies");
  assert.equal(end.meshes.length, 0, "end carries no unstreamed meshes");
  assert.deepEqual(assembleObserveChunks(chunks), whole);
});
