// FOCUSED RESIDENCY AND ECHOED REVISIONS (ui/model/focus.ts; docs/formats.md § the result contract). The store asks
// for the bodies an edit can reach (`editFocus`) and its revision with each observe; the page's engine, the 3D service
// and the document session answer only those bodies whole and echo the revision (`DocumentObservation.revision`). The
// store puts the answer back together from its last whole answer, and the result is the answer without focus, byte for
// byte. Nothing is mocked: the store asks a real engine (OCCT), and the service is the real process over HTTP and its
// socket.
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/focus-residency.test.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import { decodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { answerResults, editResults, emptyResults, type ResultStates } from "@commandagi/3d-core/result-contract";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { assembleFocused, editFocus, type FocusAnswer } from "@commandagi/app-3d-design/ui/model/focus";
import { useStore } from "@commandagi/app-3d-design/ui/store/document";
import { setThreeDPartHost, type ObserveAsk } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { DocumentSession, webSocketSession } from "@commandagi/app-3d-design/ui/store/session-client";
import type { LogEntry, Reply } from "@commandagi/app-3d-design/ui/model/session-protocol";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import { branches } from "./bench-docs.js";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";

type Answer = FocusAnswer & { meshTris?: number };
const s = () => useStore.getState();
const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });

/** 8 branches, not joined: 8 bodies, each a plate with its own hole, slot, fillet, chamfer and tab. */
const EIGHT = branches(8, { join: false });
/** The hole of branch `i` at radius `r`. */
const holeAt = (doc: ThreeDDocument, i: number, r: number): ThreeDDocument => ({ ...doc, features: { ...doc.features, [`h${i}`]: { ...doc.features[`h${i}`]!, radius: r } as Feature } });

/** What two answers of one text must share, byte for byte: every body's observation and triangles, in order, and the errors. */
const build = (a: Answer) => JSON.stringify({ bodies: a.observation.bodies, errors: a.observation.errors, status: a.observation.status, meshes: a.meshes });

/** The bodies an answer carries whole: those with triangles. */
const wholeIds = (a: Answer) => a.meshes.map((m) => m.id).sort();

async function engine() {
  const e = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });
  return async (text: string, params: Record<string, unknown> = {}): Promise<Answer> => {
    const out = await e.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "d", ...params } });
    assert.equal(out.status, 200, JSON.stringify(out.body).slice(0, 300));
    return (out.body as { result: Answer }).result;
  };
}

// ---- the 3D service, a real process ----

const serviceDir = join(dirname(fileURLToPath(import.meta.url)), "..");
let service: { url: string; token: string; proc: ChildProcess };
before(async () => {
  const port = await new Promise<number>((resolve) => {
    const srv = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
  const token = randomBytes(16).toString("hex");
  const proc = spawn(process.execPath, [join(serviceDir, "node_modules", "tsx", "dist", "cli.mjs"), "src/main.ts"], {
    cwd: serviceDir,
    env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 600; i++) {
    if ((await fetch(`${url}/healthz`).then((r) => r.text(), () => "")) === "ok") return void (service = { url, token, proc });
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error("the 3D service did not start");
});
after(() => service?.proc.kill());

async function serviceObserve(text: string, params: Record<string, unknown> = {}): Promise<Answer & { bytes: number }> {
  const r = await fetch(`${service.url}/v1/observe`, {
    method: "POST",
    headers: { authorization: `Bearer ${service.token}`, "content-type": "application/json" },
    body: JSON.stringify({ inputs: { doc: docFile(text) }, params: { digest: "d", ...params } }),
  });
  assert.equal(r.status, 200);
  const raw = await r.text();
  return { ...(JSON.parse(raw).result as Answer), bytes: raw.length };
}

/** The contract read by the echoed revision: answers of `revisions` land in `order`; the older after the newer is dropped. */
function landInOrder(answers: Map<number, Answer>, order: number[]): { acknowledged: number; dropped: number[] } {
  let states: ResultStates = emptyResults();
  for (const r of [...answers.keys()].sort((a, b) => a - b)) states = editResults(states, r);
  const dropped: number[] = [];
  for (const r of order) {
    const a = answers.get(r)!;
    const revision = a.observation.revision!;
    const out = answerResults(states, revision, { status: "built", bodies: a.observation.bodies.map((b) => ({ id: b.id, featureIds: b.featureIds, brep: true })) });
    if (out.dropped) dropped.push(revision);
    states = out.states;
  }
  return { acknowledged: states.acknowledged, dropped };
}

test("the page's engine: an edit of one branch answers that branch whole; put back together, it is the full answer to the byte", { timeout: 180_000 }, async () => {
  const observe = await engine();
  const was = serializeDocument(EIGHT);
  const edited = holeAt(EIGHT, 3, 6);
  const text = serializeDocument(edited);
  const first = await observe(was, { revision: 1 });
  assert.equal(first.observation.revision, 1, "the engine echoes the revision asked");
  assert.equal(first.meshes.length, 8);
  const focus = editFocus([EIGHT], edited)!;
  assert.ok(focus.has("h3") && !focus.has("h2"), "the focus is branch 3's features");
  const focused = await observe(text, { revision: 2, focus: [...focus] });
  assert.equal(focused.observation.revision, 2);
  assert.deepEqual(wholeIds(focused), ["p3"], "only the body the edit reaches is meshed and sent");
  const whole = assembleFocused(focused, first);
  assert.deepEqual(whole.missing, []);
  const full = await createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" }).handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "d" } });
  assert.equal(build(whole), build((full.body as { result: Answer }).result), "the focused answer put back together is the full answer");
  // Kept answers echo the revision of the caller who asks now, not of the one that built it.
  const again = await observe(text, { revision: 3, focus: [...focus] });
  assert.equal(again.observation.revision, 3);
  // Answers out of order: 5 and 6 asked at once; 6 lands first, and 5 after it is dropped by the revision it echoes.
  const [five, six] = await Promise.all([observe(serializeDocument(holeAt(EIGHT, 3, 7)), { revision: 5 }), observe(serializeDocument(holeAt(EIGHT, 3, 8)), { revision: 6 })]);
  assert.deepEqual([five.observation.revision, six.observation.revision], [5, 6]);
  assert.deepEqual(landInOrder(new Map([[5, five], [6, six]]), [6, 5]), { acknowledged: 6, dropped: [5] });
});

/** A plate screwed to a base, and a box apart (the feature cache's fastener case). */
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

test("a fastener's pieces: out of focus while the edit cannot reach a body they bear on, whole when it can", { timeout: 180_000 }, async () => {
  const observe = await engine();
  const was = bolted(3, 60);
  const first = await observe(serializeDocument(was));
  const pieces = first.observation.bodies.filter((b) => !b.featureIds.length).map((b) => b.id);
  assert.ok(pieces.length > 0, "the stack makes pieces");
  for (const [label, next, sent] of [
    ["the far box moved", bolted(3, 70), ["far"]],
    ["the plate moved", bolted(4, 60), null],
  ] as const) {
    const focus = editFocus([was], next)!;
    const text = serializeDocument(next);
    const focused = await observe(text, { focus: [...focus] });
    const ids = wholeIds(focused);
    if (sent) assert.deepEqual(ids, [...sent], `${label}: only what the edit reaches is sent, no piece`);
    else for (const p of pieces) assert.ok(ids.includes(p), `${label}: the piece ${p} bears on the plate and is sent`);
    const full = await observe(text);
    assert.equal(build(assembleFocused(focused, first)), build(full), `${label}: put back together, the full answer`);
  }
});

test("the 3D service: a focused observe sends the reached bodies alone, echoes the revision, and assembles to the full answer", { timeout: 180_000 }, async () => {
  const was = serializeDocument(EIGHT);
  const edited = holeAt(EIGHT, 5, 4);
  const text = serializeDocument(edited);
  const first = await serviceObserve(was, { revision: 1 });
  assert.equal(first.observation.revision, 1);
  const focus = editFocus([EIGHT], edited)!;
  const focused = await serviceObserve(text, { revision: 2, focus: [...focus] });
  assert.equal(focused.observation.revision, 2);
  assert.deepEqual(wholeIds(focused), ["p5"]);
  const full = await serviceObserve(text);
  assert.equal(full.observation.revision, undefined, "no revision asked, none echoed");
  assert.ok(focused.bytes * 3 < full.bytes, `the focused answer is a fraction of the full one (${focused.bytes} of ${full.bytes} bytes)`);
  const whole = assembleFocused(focused, first);
  assert.deepEqual(whole.missing, []);
  assert.equal(build(whole), build(full));
  // The service's cache answers the same request again: with the new caller's revision.
  const cached = await serviceObserve(text, { revision: 3, focus: [...focus] });
  assert.equal(cached.observation.cached, true);
  assert.equal(cached.observation.revision, 3);
  // Out of order, read by the echoed revision.
  const [seven, eight] = await Promise.all([serviceObserve(serializeDocument(holeAt(EIGHT, 5, 3)), { revision: 7 }), serviceObserve(serializeDocument(holeAt(EIGHT, 5, 2)), { revision: 8 })]);
  assert.deepEqual(landInOrder(new Map([[7, seven], [8, eight]]), [8, 7]), { acknowledged: 8, dropped: [7] });
  // A body out of focus the caller does not hold is asked for by its own id: it comes back whole.
  const fetched = await serviceObserve(text, { revision: 4, focus: ["p0"] });
  assert.deepEqual(wholeIds(fetched), ["p0"]);
  assert.deepEqual(assembleFocused(focused, null).missing.length, 7, "with nothing held, every body out of focus is missing");
});

test("the document session: the store's revision is echoed on the build, the edit's focus is observed, and the answer is the full one", { timeout: 180_000 }, async () => {
  const seen: (LogEntry | Reply)[] = [];
  const socket = webSocketSession(`${service.url.replace("http", "ws")}/v1/session`, { headers: { authorization: `Bearer ${service.token}` } });
  const session = new DocumentSession(async () => {
    const t = await socket();
    t.onMessage((m) => seen.push(m));
    return t;
  });
  try {
    const was = serializeDocument(EIGHT);
    const a = await session.observe(was, "d1", undefined, undefined, { revision: 11 });
    assert.equal(a?.revision, 11);
    assert.equal(a?.observation.revision, 11);
    const edited = holeAt(EIGHT, 2, 6);
    const text = serializeDocument(edited);
    const focus = editFocus([EIGHT], edited)!;
    const b = await session.observe(text, "d2", undefined, undefined, { revision: 12, focus: [...focus] });
    assert.equal(b?.revision, 12, "the session's answer carries the store's revision, not its own count");
    assert.equal(b?.rev, 2);
    const built = seen.filter((m): m is Extract<LogEntry, { t: "built" }> => m.t === "built");
    assert.equal(built.at(-1)!.revision, 12, "the session echoes it on the build");
    assert.deepEqual(seen.filter((m) => m.t === "body" && m.rev === 2).map((m) => (m as Extract<LogEntry, { t: "body" }>).piece.id), ["p2"], "only the reached body is streamed");
    const full = await serviceObserve(text);
    const sorted = (x: Answer) => ({ ...x, meshes: [...x.meshes].sort((p, q) => (p.id < q.id ? -1 : 1)) });
    assert.equal(build(sorted(b!)), build(sorted(full)));
    // Two observes in flight: each answer echoes the newest of this client's revisions its build holds, and the
    // contract drops an older one that lands after it.
    const [c, d] = await Promise.all([
      session.observe(serializeDocument(holeAt(EIGHT, 2, 7)), "d3", undefined, undefined, { revision: 13, focus: [...editFocus([edited], holeAt(EIGHT, 2, 7))!] }),
      session.observe(serializeDocument(holeAt(EIGHT, 2, 8)), "d4", undefined, undefined, { revision: 14, focus: [...editFocus([edited, holeAt(EIGHT, 2, 7)], holeAt(EIGHT, 2, 8))!] }),
    ]);
    assert.ok(c!.revision! >= 13 && d!.revision === 14, `${c!.revision} ${d!.revision}`);
    if (c!.revision === 13) assert.deepEqual(landInOrder(new Map([[13, c!], [14, d!]]), [14, 13]), { acknowledged: 14, dropped: [13] });
  } finally {
    session.close();
  }
});

test("through the store: an edit asks for its reach, draws every body (none as a box), and an exact consumer of a body out of focus is served", { timeout: 180_000 }, async () => {
  const observe = await engine();
  const gcs = await createNodePlaneGcs();
  const calls: { ask?: ObserveAsk; answer: Answer }[] = [];
  const clear = setThreeDPartHost({
    observe: async (docText, _digest, _signal, _parts, _placed, ask) => {
      const answer = await observe(docText, { ...(ask?.revision !== undefined ? { revision: ask.revision } : {}), ...(ask?.focus ? { focus: ask.focus } : {}) });
      calls.push({ ...(ask ? { ask } : {}), answer });
      return answer as never;
    },
  });
  const raf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)) as never;
  const previous = s();
  try {
    useStore.setState({ doc: EIGHT, partGeomCache: new Map(), partLoadIssues: {}, kernel: { gcs } as never, kernelStatus: "ready", rebuildResult: null, rebuildFailure: null, rebuilding: false, animPreview: null, past: [], future: [], selectedBody: null });
    await s().rebuildNow();
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.ask?.focus, undefined, "an open asks for every body");
    assert.equal(calls[0]!.answer.observation.revision, s().results.revision);
    s().commitDoc(holeAt(s().doc, 6, 3), "hole");
    const end = Date.now() + 60_000;
    while (s().results.acknowledged !== s().results.revision) {
      if (Date.now() > end) throw new Error("the edit's build did not land");
      await new Promise((r) => setTimeout(r, 5));
    }
    const edit = calls.at(-1)!;
    assert.ok(edit.ask?.focus?.includes("h6") && !edit.ask.focus.includes("h1"), "the store asks for the edit's reach");
    assert.equal(edit.ask?.revision, s().results.revision);
    assert.deepEqual(wholeIds(edit.answer), ["p6"], "the engine sent only the reached body's triangles");
    // Every body is drawn with its triangles, which are the full answer's.
    const full = await observe(serializeDocument(s().doc));
    const drawn = new Map(s().rebuildResult!.meshes.map((m) => [m.id, m.mesh]));
    assert.equal(drawn.size, 8);
    for (const m of full.meshes as BodyMeshTransfer[]) {
      const want = decodeMesh(m);
      assert.deepEqual([...drawn.get(m.id)!.positions], [...want.positions], `${m.id} is drawn as the full answer draws it`);
    }
    // An exact consumer of a body out of focus is served by its exact result at this revision.
    for (const r of [s().exactFor({ product: "brep", body: "p1" }), s().exactFor({ product: "mass", body: "p1" }), s().exactFor({ product: "export" })]) assert.ok(r.ok, JSON.stringify(r));
    const mass = (o: DocumentObservation, id: string) => o.bodies.find((b) => b.id === id)!.mass;
    assert.deepEqual(mass((s().rebuildResult as unknown as { observation: DocumentObservation }).observation, "p1"), mass(full.observation, "p1"));
  } finally {
    clear();
    globalThis.requestAnimationFrame = raf;
    useStore.setState(previous, true);
  }
});
