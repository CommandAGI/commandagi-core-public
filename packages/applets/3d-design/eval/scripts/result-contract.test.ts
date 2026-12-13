// THE RESULT CONTRACT THROUGH THE EDITOR'S STORE, ON THE REAL KERNEL (@commandagi/3d-core/result-contract). Each edit is
// the next revision; a body drawn before its build is provisional and never serves an exact consumer (an export, the
// checks, a measure); the build's answer makes it exact; a failure keeps the last good result; an answer that lands
// after a newer one is dropped; the prediction and mesh-boolean previews draw only behind their gates, and each wider
// preview (a sketch's extrude, a hole, a pattern, a revolve's angle, a two-sided or drafted extrude, a draft, a fillet's
// radius, a chamfer's distance, an edit a fillet, a chamfer or a shell follows: the rounds made again on meshes) is the
// exact build's shape within tolerance, and a round the mesh cannot make as the kernel does waits. Nothing is mocked:
// the store asks the 3D service's engine (real OCCT), and each answer is held until the test lets it land.
//
// Run:  cd packages/applets/3d-design/eval && node --import tsx --test scripts/result-contract.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import { shownState } from "@commandagi/3d-core/result-contract";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { loadMeshBooleans } from "@commandagi/app-3d-design/ui/model/mesh-boolean";
import { booleansIdle } from "@commandagi/app-3d-design/ui/model/mesh-boolean-thread";
import type { MeshData } from "@commandagi/app-3d-design/ui/kernel/occ/api";
import { useStore } from "@commandagi/app-3d-design/ui/store/document";
import { setThreeDPartHost } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { runCodeSource } from "@commandagi/document/code/runner";
import { documentOfGraph } from "@commandagi/app-3d-design/ui/model/code-source";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const box = (id: string, center: number[], size: number[], extra: Record<string, unknown> = {}) =>
  ({ id, name: id, type: "box", center, size, operation: "new", ...extra }) as unknown as Feature;

/** A call the store made to the service, held until the test lets it answer or fail. */
interface Held {
  revision: number;
  answer: () => Promise<void>;
  fail: (message: string) => void;
}

/** The store on a real engine. `hold`: each observe waits in `held` until the test lets it go. */
async function harness() {
  const e = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });
  const gcs = await createNodePlaneGcs();
  const held: Held[] = [];
  let hold = false;
  // The person's settings, as the editor hands the preview gates to the store (`ThreeDPartHost.previewGates`).
  const settings = new Map<string, unknown>();
  const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
  const clear = setThreeDPartHost({
    previewGates: () => ({ predict: settings.get("3d.predictedPreview") === true, meshBoolean: settings.get("3d.meshBooleanPreview") === true }),
    observe: (docText, digest) =>
      new Promise((resolve, reject) => {
        const revision = useStore.getState().results.revision;
        const answer = async () => {
          const out = await e.handle("/v1/observe", { inputs: { doc: docFile(docText) }, params: { digest } });
          assert.equal(out.status, 200, JSON.stringify(out.body).slice(0, 400));
          resolve((out.body as { result: { observation: DocumentObservation } }).result as never);
          // The store takes the answer on the next turn of the loop.
          await new Promise((r) => setTimeout(r, 0));
        };
        if (hold) held.push({ revision, answer, fail: (m) => reject(new Error(m)) });
        else void answer();
      }),
  });
  // The page draws an edit before its build only where a frame is painted (`commitDoc`).
  const raf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)) as never;
  const previous = useStore.getState();
  const open = async (doc: ThreeDDocument) => {
    useStore.setState({ doc, partGeomCache: new Map(), partLoadIssues: {}, kernel: { gcs } as never, kernelStatus: "ready", rebuildResult: null, rebuildFailure: null, rebuilding: false, animPreview: null, past: [], future: [] });
    await useStore.getState().rebuildNow();
  };
  /** Wait for a condition of the store: a scheduled rebuild runs a frame after its edit. */
  const until = async (what: string, ok: () => boolean, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!ok()) {
      if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const dispose = () => {
    clear();
    globalThis.requestAnimationFrame = raf;
    useStore.setState(previous, true);
  };
  return { held, settings, open, until, dispose, setHold: (on: boolean) => void (hold = on) };
}

const s = () => useStore.getState();
const shown = (id: string) => shownState(s().results, id);
const meshOf = (id: string): MeshData => s().rebuildResult!.meshes.find((m) => m.id === id)!.mesh;
function bounds(m: MeshData): number[] {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3)
    for (let c = 0; c < 3; c++) {
      lo[c] = Math.min(lo[c]!, m.positions[i + c]!);
      hi[c] = Math.max(hi[c]!, m.positions[i + c]!);
    }
  return [...lo, ...hi];
}
/** A closed mesh's volume by the divergence theorem. */
function volume(m: MeshData): number {
  let v = 0;
  const p = (i: number) => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [p(m.indices[t]!), p(m.indices[t + 1]!), p(m.indices[t + 2]!)];
    v += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  return Math.abs(v);
}
/** The exact consumers: an export, the checks, a measure of the body. None may take a provisional or a last good result. */
const exactConsumers = (body: string) => [
  s().exactFor({ product: "export" }),
  s().exactFor({ product: "checks" }),
  s().exactFor({ product: "mass", body }),
  s().exactFor({ product: "brep", body }),
];

test("an edit: pending, then provisional (served to no exact consumer), then exact; a failure keeps the last good", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    let doc = addFeature(newDocument("Contract"), box("a", [0, 0, 0], [20, 20, 20]));
    doc = addFeature(doc, box("b", [100, 0, 0], [20, 20, 20]));
    await h.open(doc);
    assert.equal(s().results.revision, 1);
    assert.equal(s().results.acknowledged, 1);
    assert.deepEqual(shown("b"), { state: "exact" });
    for (const r of exactConsumers("b")) assert.ok(r.ok, "every exact consumer is served by the build of revision 1");

    // A move of b: drawn in the frame of the edit, its exact products pending.
    h.setHold(true);
    const moved = { ...s().doc, features: { ...s().doc.features, b: { ...s().doc.features.b!, center: [100, 50, 0] } as Feature } };
    s().commitDoc(moved, "move");
    assert.equal(s().results.revision, 2);
    assert.deepEqual(shown("b"), { state: "provisional", how: "moved" });
    // The move of b cannot reach a (`editReach`): a stays exact at revision 2 and serves its exact consumers.
    assert.deepEqual(shown("a"), { state: "exact" });
    for (const r of [s().exactFor({ product: "mass", body: "a" }), s().exactFor({ product: "brep", body: "a" })]) assert.ok(r.ok, "a body the edit cannot reach is served exact");
    assert.deepEqual(bounds(meshOf("b")).map((x) => Math.round(x)), [90, 40, -10, 110, 60, 10], "b is drawn where it moved to");
    for (const r of exactConsumers("b")) {
      assert.equal(r.ok, false, "a provisional body serves no exact consumer");
      assert.ok(!r.ok && (r.state === "pending" || r.state === "provisional"));
    }
    assert.ok(s().exactFor({ product: "display" }).ok, "the display is served by the draw");

    // Its build lands: exact at revision 2, the same place.
    await h.until("the build of revision 2 is asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("revision 2 is acknowledged", () => s().results.acknowledged === 2);
    assert.deepEqual(shown("b"), { state: "exact" });
    for (const r of exactConsumers("b")) assert.ok(r.ok);
    assert.deepEqual(bounds(meshOf("b")).map((x) => Math.round(x)), [90, 40, -10, 110, 60, 10]);

    // The service fails the next edit: every exact product failed at 3, the last good result kept and drawn.
    s().commitDoc({ ...s().doc, features: { ...s().doc.features, b: { ...s().doc.features.b!, center: [100, 80, 0] } as Feature } }, "move");
    await h.until("the build of revision 3 is asked", () => h.held.length === 1);
    h.held.shift()!.fail("the 3D service is out of memory");
    await h.until("revision 3 failed", () => s().results.acknowledged === 3);
    assert.deepEqual(shown("b"), { state: "failed" });
    const brep = s().exactFor({ product: "brep", body: "b" });
    assert.equal(brep.ok, false);
    assert.equal(!brep.ok && brep.state, "failed");
    assert.match(!brep.ok ? brep.error ?? "" : "", /out of memory/);
    assert.deepEqual(s().results.bodies.b!.products.brep!.lastGood, { state: "lastGood", revision: 2 });
    // A consumer that names revision 2 itself is served by its exact result; one of the document on screen is not.
    const two = s().exactFor({ product: "brep", body: "b", atLeast: 2 });
    assert.deepEqual(two.ok && two.results.map((r) => r.result), [{ state: "exact", revision: 2 }]);
    assert.ok(s().exactFor({ product: "display", body: "b" }).ok, "it is still drawn");
  } finally {
    h.dispose();
  }
});

test("a feature the kernel cannot make fails the bodies it reaches; the others stay exact", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    let doc = addFeature(newDocument("Reach"), box("a", [0, 0, 0], [20, 20, 20]));
    doc = addFeature(doc, box("b", [100, 0, 0], [20, 20, 20]));
    await h.open(doc);
    // A cut of b by a solid the kernel cannot read: it refuses it, and only b is reached.
    s().commitDoc(addFeature(s().doc, { id: "nothing", name: "nothing", type: "import", format: "brep", data: "not a shape", operation: "cut", consumes: ["b"] } as unknown as Feature));
    await h.until("the cut's revision is acknowledged", () => s().results.acknowledged === s().results.revision);
    assert.ok(s().rebuildResult!.errors.nothing, "the kernel refused the cut");
    assert.deepEqual(shown("a"), { state: "exact" });
    assert.deepEqual(shown("b"), { state: "display" }, "b is drawn as the failed build left it, to look at");
    const b = s().exactFor({ product: "brep", body: "b" });
    assert.equal(!b.ok && b.state, "failed");
    assert.ok(s().exactFor({ product: "brep", body: "a" }).ok);
    assert.equal(s().exactFor({ product: "export" }).ok, false, "the document is not exported while a feature fails");
  } finally {
    h.dispose();
  }
});

test("answers out of order: an answer of an older revision never replaces a newer one", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    let doc = addFeature(newDocument("Race"), box("a", [0, 0, 0], [20, 20, 20]));
    doc = addFeature(doc, box("b", [100, 0, 0], [20, 20, 20]));
    await h.open(doc);
    h.setHold(true);
    const at = (y: number) => ({ ...s().doc, features: { ...s().doc.features, b: { ...s().doc.features.b!, center: [100, y, 0] } as Feature } });

    // Revision 2 is asked; revision 3 is asked before 2 answers. 3 lands first, then 2.
    s().commitDoc(at(10), "m2");
    await h.until("2 is asked", () => h.held.length === 1);
    s().commitDoc(at(30), "m3");
    await h.until("3 is asked", () => h.held.length === 2);
    const [two, three] = h.held.splice(0, 2);
    assert.equal(three!.revision, two!.revision + 1);
    await three!.answer();
    await h.until("3 is acknowledged", () => s().results.acknowledged === three!.revision);
    const drawn = s().rebuildResult;
    await two!.answer();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(s().results.acknowledged, three!.revision, "the late answer of 2 is dropped");
    assert.equal(s().rebuildResult, drawn, "and draws nothing");
    assert.deepEqual(bounds(meshOf("b")).map((x) => Math.round(x)), [90, 20, -10, 110, 40, 10]);

    // The other order: 4 answers while 5 is asked. 4 is of a document no longer on screen: dropped; 5 is exact.
    s().commitDoc(at(50), "m4");
    await h.until("4 is asked", () => h.held.length === 1);
    s().commitDoc(at(70), "m5");
    await h.until("5 is asked", () => h.held.length === 2);
    const [four, five] = h.held.splice(0, 2);
    assert.equal(five!.revision, four!.revision + 1);
    await four!.answer();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(s().results.acknowledged, three!.revision, "4's answer is of a document no longer on screen");
    assert.deepEqual(shown("b"), { state: "provisional", how: "moved" }, "5's provisional draw stays");
    await five!.answer();
    await h.until("5 is acknowledged", () => s().results.acknowledged === five!.revision);
    assert.deepEqual(shown("b"), { state: "exact" });
    assert.deepEqual(bounds(meshOf("b")).map((x) => Math.round(x)), [90, 60, -10, 110, 80, 10]);
  } finally {
    h.dispose();
  }
});

test("the prediction preview: off when its setting is off; on, a resize is drawn by its affine map and replaced by the exact build", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    let doc = addFeature(newDocument("Predict"), box("a", [0, 0, 0], [20, 20, 20]));
    doc = addFeature(doc, { id: "c", name: "c", type: "cylinder", center: [100, 0, 0], axis: [0, 0, 1], radius: 10, height: 30, operation: "new" } as unknown as Feature);
    await h.open(doc);
    h.setHold(true);
    const resized = (f: string, patch: Record<string, unknown>) => ({ ...s().doc, features: { ...s().doc.features, [f]: { ...s().doc.features[f]!, ...patch } as Feature } });

    // Off: the resize waits for its build.
    const before = s().rebuildResult;
    s().commitDoc(resized("a", { size: [40, 20, 10] }), "size");
    assert.equal(s().rebuildResult, before, "nothing is drawn before the build");
    assert.deepEqual(shown("a"), { state: "pending" });
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);

    // On: the box and the cylinder are drawn at once, provisional, and equal the exact build when it lands.
    h.settings.set("3d.predictedPreview", true);
    s().commitDoc(resized("a", { size: [60, 30, 10], center: [5, 0, 0] }), "size");
    assert.deepEqual(shown("a"), { state: "provisional", how: "predicted" });
    for (const r of exactConsumers("a")) assert.equal(r.ok, false, "a predicted body serves no exact consumer");
    const predicted = bounds(meshOf("a"));
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    assert.deepEqual(shown("a"), { state: "exact" });
    bounds(meshOf("a")).forEach((x, i) => assert.ok(Math.abs(x - predicted[i]!) < 1e-6, `the prediction's bounds are the build's (${predicted} against ${bounds(meshOf("a"))})`));

    s().commitDoc(resized("c", { radius: 15, height: 45 }), "radius");
    assert.deepEqual(shown("c"), { state: "provisional", how: "predicted" });
    const cyl = bounds(meshOf("c"));
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    bounds(meshOf("c")).forEach((x, i) => assert.ok(Math.abs(x - cyl[i]!) < 1e-3, `the cylinder's predicted bounds are the build's (${cyl} against ${bounds(meshOf("c"))})`));
  } finally {
    h.dispose();
  }
});

test("the mesh-boolean preview: off when its setting is off; on, a moved operand's cut is drawn by a mesh boolean, provisional", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    let doc = addFeature(newDocument("Bool"), box("plate", [0, 0, 0], [80, 40, 10]));
    doc = addFeature(doc, { id: "bore", name: "bore", type: "cylinder", center: [-20, 0, -10], axis: [0, 0, 1], radius: 6, height: 30, operation: "cut", consumes: ["plate"] } as unknown as Feature);
    await h.open(doc);
    const exactBefore = volume(meshOf("plate"));
    h.setHold(true);
    const boreAt = (x: number) => ({ ...s().doc, features: { ...s().doc.features, bore: { ...s().doc.features.bore!, center: [x, 0, -10] } as Feature } });

    // Off: a moved operand of a cut waits for its build.
    const before = s().rebuildResult;
    s().commitDoc(boreAt(0), "drag");
    assert.equal(s().rebuildResult, before, "nothing is drawn before the build");
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);

    // On: drawn off the page's thread, before the build lands.
    h.settings.set("3d.meshBooleanPreview", true);
    await loadMeshBooleans();
    s().commitDoc(boreAt(25), "drag");
    await booleansIdle();
    assert.deepEqual(shown("plate"), { state: "provisional", how: "mesh-boolean" });
    for (const r of exactConsumers("plate")) assert.equal(r.ok, false, "a mesh boolean serves no exact consumer");
    const preview = meshOf("plate");
    // The hole is where the bore moved: no triangle of the plate's top face covers the bore's new centre.
    const v = volume(preview);
    assert.ok(Math.abs(v / exactBefore - 1) < 0.01, `the preview's volume ${v} is the plate less one bore (${exactBefore})`);
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    assert.deepEqual(shown("plate"), { state: "exact" });
    const exact = s().rebuildResult!.bodies.find((b) => b.id === "plate")!;
    const mass = s().rebuildResult!.occ.getVolume(exact.shape as never);
    assert.ok(Math.abs(v / mass - 1) < 0.01, `the preview's volume ${v} is within 1 % of the exact ${mass}`);
    const centreX = (m: MeshData) => {
      // The bore's wall: vertices at radius 6 from its axis. Their mean x is the bore's centre.
      let sum = 0, n = 0;
      for (let i = 0; i < m.positions.length; i += 3) {
        const x = m.positions[i]!, y = m.positions[i + 1]!;
        const r = Math.hypot(x - 25, y);
        if (Math.abs(r - 6) < 0.05) (sum += x), n++;
      }
      return n ? sum / n : NaN;
    };
    assert.ok(Math.abs(centreX(preview) - 25) < 0.1 && Math.abs(centreX(meshOf("plate")) - 25) < 0.1, "the preview's bore and the exact bore stand at x = 25");
  } finally {
    h.dispose();
  }
});

/** A part in code (the `.3d.tsx` body between `<part>` and `</part>`). */
const part = (name: string, body: string) => documentOfGraph(runCodeSource({ path: `${name}.3d.tsx`, source: `export default () => (\n  <part name="${name}">\n${body}\n  </part>\n);\n`, inputs: {} }).graph);
const rect = (id: string, x0: number, y0: number, x1: number, y1: number, plane = "plane_xy", extra = "") => `
    <sketch id="${id}" name="${id}" plane={{ type: "datum", plane: "${plane}" }}>
      <point id="${id}a" x={${x0}} y={${y0}} /><point id="${id}b" x={${x1}} y={${y0}} /><point id="${id}c" x={${x1}} y={${y1}} /><point id="${id}d" x={${x0}} y={${y1}} />
      <line id="${id}1" a="${id}a" b="${id}b" /><line id="${id}2" a="${id}b" b="${id}c" /><line id="${id}3" a="${id}c" b="${id}d" /><line id="${id}4" a="${id}d" b="${id}a" />
      ${extra}
    </sketch>`;

/**
 * Open `doc`, turn `gate` on, and make `edit`: `body` is drawn at once, provisional by `how`, served to no exact
 * consumer; when the build lands it is exact, and the draw was its shape: the box within 1e-3 of the diagonal (or
 * 0.01 mm) of the B-rep's, the volume within 1 % of the B-rep's.
 */
async function previewMatches(name: string, doc: ThreeDDocument, edit: (d: ThreeDDocument) => ThreeDDocument, body: string, how: "predicted" | "mesh-boolean") {
  const h = await harness();
  try {
    h.settings.set(how === "predicted" ? "3d.predictedPreview" : "3d.meshBooleanPreview", true);
    // Each case is a document of its own: what the booleans kept or found slow for a body of another one's id is not its.
    if (how === "mesh-boolean") (await loadMeshBooleans()).clear();
    await h.open(doc);
    assert.deepEqual(s().rebuildResult!.errors, {}, `${name} builds`);
    // A person edits after the build has landed: the booleans have made its chains meanwhile (`builtOf`).
    if (how === "mesh-boolean") await booleansIdle();
    h.setHold(true);
    s().commitDoc(edit(s().doc), name);
    await booleansIdle();
    assert.deepEqual(shown(body), { state: "provisional", how }, `${name}: drawn before its build`);
    for (const r of exactConsumers(body)) assert.equal(r.ok, false, `${name}: a ${how} body serves no exact consumer`);
    const preview = meshOf(body);
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    assert.deepEqual(shown(body), { state: "exact" });
    const shape = s().rebuildResult!.bodies.find((b) => b.id === body)!.shape;
    const box = s().rebuildResult!.occ.getBounds(shape as never);
    const exact = [...box.min, ...box.max];
    const diag = Math.hypot(exact[3]! - exact[0]!, exact[4]! - exact[1]!, exact[5]! - exact[2]!);
    const off = Math.max(...bounds(preview).map((x, i) => Math.abs(x - exact[i]!)));
    assert.ok(off <= Math.max(1e-3 * diag, 0.01), `${name}: the draw's box is ${off} mm off the build's`);
    const v = volume(preview), ev = s().rebuildResult!.occ.getVolume(shape as never);
    assert.ok(Math.abs(v / ev - 1) < 0.01, `${name}: the draw's volume ${v} is within 1 % of the build's ${ev}`);
  } finally {
    h.dispose();
  }
}
const patch = (id: string, fields: Record<string, unknown>) => (d: ThreeDDocument) => ({ ...d, features: { ...d.features, [id]: { ...d.features[id]!, ...fields } as Feature } });

test("the mesh-boolean preview of a sketch's profile: a pocket's depth, and a dimension solved on the page", { timeout: 120_000 }, async () => {
  const plate = () => part("Pocketed", `${rect("s1", 0, 0, 60, 40)}
    <extrude id="plate" profile={{ sketch: "s1" }} distance={8} operation="new" />
    ${rect("s2", 35, 10, 50, 30, "plane_xy", `<constraint id="w2" kind="distance" entities={["s2a", "s2b"]} value={15} />`)}
    <extrude id="pocket" profile={{ sketch: "s2" }} distance={4} reverse operation="cut" consumes={["plate"]} />`);
  await previewMatches("a pocket's depth", plate(), patch("pocket", { distance: 6 }), "plate", "mesh-boolean");
  await previewMatches("a sketch dimension", plate(), (d) => {
    const sk = d.features.s2 as Extract<Feature, { type: "sketch" }>;
    return { ...d, features: { ...d.features, s2: { ...sk, sketch: { ...sk.sketch, constraints: { ...sk.sketch.constraints, w2: { ...sk.sketch.constraints!.w2!, value: 9 } } } } as Feature } };
  }, "plate", "mesh-boolean");
});

test("the mesh-boolean preview of a hole, a pattern of a cut and a revolve's angle", { timeout: 120_000 }, async () => {
  const drilled = part("Drilled", `<box id="plate" center={[30, 20, 4]} size={[60, 40, 8]} operation="new" />
    <hole id="h" face={{ kind: "face", select: { normal: [0, 0, 1], at: [10, 10, 8] } }} positions={[[15, 20, 8], [45, 20, 8]]} diameter={6} through={true} style="simple" consumes={["plate"]} />`);
  await previewMatches("a hole's diameter", drilled, patch("h", { diameter: 9 }), "plate", "mesh-boolean");
  const slotted = part("Slotted", `<box id="bar" center={[40, 0, 5]} size={[100, 30, 10]} operation="new" />
    <box id="slot" center={[0, 0, 5]} size={[4, 20, 20]} operation="cut" consumes={["bar"]} />
    <linearPattern id="row" seedFeature="slot" direction={[1, 0, 0]} spacing={12} count={5} consumes={["bar"]} />`);
  await previewMatches("a pattern's spacing", slotted, patch("row", { spacing: 16 }), "bar", "mesh-boolean");
  const ring = part("Ring", `${rect("s", 10, 0, 20, 15, "plane_xz")}
    <revolve id="r" profile={{ sketch: "s" }} axis={{ type: "datumAxis", axis: "Z" }} angle={4.71238898038469} operation="new" />`);
  await previewMatches("a revolve's angle", ring, patch("r", { angle: 2.5 }), "r", "mesh-boolean");
});

test("the prediction of a two-sided extrude, a drafted extrude, a draft, a fillet's radius and a chamfer's distance", { timeout: 120_000 }, async () => {
  const two = part("Two", `${rect("s", -10, -5, 10, 5)}
    <extrude id="e" profile={{ sketch: "s" }} distance={12} distance2={4} operation="new" />`);
  await previewMatches("a two-sided extrude's far side", two, patch("e", { distance2: 7 }), "e", "predicted");
  const tapered = part("Tapered", `${rect("s", -10, -5, 10, 5)}
    <extrude id="e" profile={{ sketch: "s" }} distance={12} draftAngle={0.1} operation="new" />`);
  await previewMatches("an extrude's draft angle", tapered, patch("e", { draftAngle: 0.15 }), "e", "predicted");
  const drafted = part("Drafted", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <draft id="d" faces={[{ kind: "face", select: { normal: [1, 0, 0] } }, { kind: "face", select: { normal: [-1, 0, 0] } }]} angle={0.08726646259971647} pullDirection={[0, 0, 1]} />`);
  await previewMatches("a draft's angle", drafted, patch("d", { angle: 0.15 }), "b", "predicted");
  const rounded = part("Rounded", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <fillet id="f" radius={3} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />`);
  await previewMatches("a fillet's radius", rounded, patch("f", { radius: 5 }), "b", "predicted");
  const broken = part("Broken", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <chamfer id="c" distance={2} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1] } } }]} />`);
  await previewMatches("a chamfer's distance", broken, patch("c", { distance: 3 }), "b", "predicted");
});

test("a fastener's stack is seated again on the bodies drawn before their build, and its pieces move with the seat", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    h.settings.set("3d.meshBooleanPreview", true);
    await loadMeshBooleans();
    const bolted = part("Bolted", `<box id="base" center={[0, 0, -5]} size={[40, 40, 10]} operation="new" />
    <body id="base" name="Base" />
    <box id="plate" center={[0, 0, 3]} size={[30, 30, 6]} operation="new" />
    <body id="plate" name="Plate" />
    <cylinder id="hole" center={[0, 0, -20]} axis={[0, 0, 1]} radius={2.2} height={40} operation="cut" consumes={["plate", "base"]} />
    <fastener id="f1" part="iso-4762-m4" length={12} at={[0, 0, 12]} axis={[0, 0, -1]} clamped={["Plate"]} receiver="Base" />`);
    await h.open(bolted);
    assert.deepEqual(s().rebuildResult!.errors, {});
    const pieces = s().rebuildResult!.bodies.filter((b) => !b.featureIds.length).map((b) => b.id);
    assert.ok(pieces.length >= 1, "the stack placed its screw");
    const before = pieces.map((id) => bounds(meshOf(id)));
    h.setHold(true);
    // The plate 4 mm thicker, its top 4 mm higher: the screw's head seats 4 mm higher.
    s().commitDoc(patch("plate", { size: [30, 30, 10], center: [0, 0, 5] })(s().doc), "plate");
    await booleansIdle();
    assert.deepEqual(shown("plate"), { state: "provisional", how: "mesh-boolean" });
    for (const id of pieces) {
      assert.deepEqual(shown(id), { state: "provisional", how: "moved" }, `the piece ${id} is drawn seated again`);
      for (const r of exactConsumers(id)) assert.equal(r.ok, false, "a piece seated on the page serves no exact consumer");
    }
    const drawn = pieces.map((id) => bounds(meshOf(id)));
    drawn.forEach((b, i) => assert.ok(Math.abs(b[2]! - before[i]![2]! - 4) < 1e-3, `seated 4 mm higher (${before[i]} → ${b})`));
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    pieces.forEach((id, i) => {
      assert.deepEqual(shown(id), { state: "exact" });
      const exact = bounds(meshOf(id));
      exact.forEach((x, k) => assert.ok(Math.abs(x - drawn[i]![k]!) < 1e-3, `the seat drawn is the build's (${drawn[i]} against ${exact})`));
    });
  } finally {
    h.dispose();
  }
});

test("a mesh boolean after a fillet: from the last build's body, within tolerance of the build", { timeout: 120_000 }, async () => {
  // A rounded plate, then a tab joined and a slot cut: an edit of the tab grows it from the last build's body; an edit of
  // the slot fills the old slot back and cuts the new one.
  const plate = () => part("Rounded tab", `<box id="p" center={[0, 0, 5]} size={[40, 30, 10]} operation="new" />
    <fillet id="f" radius={1.5} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />
    <box id="s" center={[0, 8, 8]} size={[20, 4, 6]} operation="cut" consumes={["p"]} />
    <box id="t" center={[22, 0, 5]} size={[8, 10, 4]} operation="add" consumes={["p"]} />`);
  await previewMatches("a tab grown after a fillet", plate(), patch("t", { size: [10, 12, 6] }), "p", "mesh-boolean");
  await previewMatches("a slot moved after a fillet", plate(), patch("s", { center: [3, 6, 8] }), "p", "mesh-boolean");
});

test("a fillet along a curved edge is drawn anew from its sections, within tolerance of the build", { timeout: 180_000 }, async () => {
  // pip's ear: a periodic spline outline extruded 6 mm, both rims rounded. The tessellation does not cut the rims in
  // sections, so the draw builds each rim's strip from its seams.
  const ear = part("Ear", `<plane id="pl" origin={[0, 0, 0]} normal={[0, 0, 1]} xAxis={[1, 0, 0]} />
    <sketch id="sk" plane={{ type: "datum", plane: "pl" }}>
      <point id="p0" x={0} y={-4} /><point id="p1" x={8} y={-1} /><point id="p2" x={13} y={14} /><point id="p3" x={15} y={32} /><point id="p4" x={11} y={48} />
      <point id="p5" x={0} y={54} /><point id="p6" x={-11} y={48} /><point id="p7" x={-15} y={32} /><point id="p8" x={-13} y={14} /><point id="p9" x={-8} y={-1} />
      <spline id="s" points={["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9"]} closed nurbs={{ degree: 3, periodic: true }} />
    </sketch>
    <extrude id="ear" profile={{ sketch: "sk" }} distance={6} symmetric operation="new" />
    <fillet id="round" edges={[{ kind: "edge", select: { createdBy: "ear", ofFace: { geometry: "plane" } } }]} radius={2.6} />`);
  await previewMatches("an ear's rims", ear, patch("round", { radius: 2.73 }), "ear", "predicted");
});

test("an edit a chamfer follows: kept as built where its edges are out of the edit's reach, else made again on meshes", { timeout: 180_000 }, async () => {
  // A plate, a boss on it and a hole beside it, then its bottom edges chamfered (`ofFace: { normal: [0, 0, -1] }`).
  const plate = () => part("Chamfered", `<box id="p" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" />
    <cylinder id="boss" center={[-15, 0, 10]} axis={[0, 0, 1]} radius={6} height={8} operation="add" consumes={["p"]} />
    <cylinder id="bore" center={[15, 0, -1]} axis={[0, 0, 1]} radius={4} height={20} operation="cut" consumes={["p"]} />
    <chamfer id="bottom" distance={1} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, -1] } } }]} consumes={["p"]} />`);
  // The boss's radius: its bottom end is buried in the plate, so the chamfer's edges are as they were.
  await previewMatches("a boss's radius before a bottom chamfer", plate(), patch("boss", { radius: 7 }), "p", "mesh-boolean");
  // The bore's radius: the bore goes through the bottom, where the chamfer bevels its new rim: made again on meshes.
  await previewMatches("a through bore's radius under a bottom chamfer", plate(), patch("bore", { radius: 5 }), "p", "mesh-boolean");
});

/** Open `doc` with the mesh booleans on and make `edit`: `body` waits for its build, drawn as nothing new. */
test("a fillet on a picked edge is made again on meshes, its edge found as the kernel finds it", { timeout: 120_000 }, async () => {
  // A corner of the plate picked (its signature: the midpoint, the length and the chord), rounded, and a hole cut after:
  // a resize of the plate moves the corner, and the pick still names it.
  const pick = `{ kind: "edge", signature: { point: [30, 20, 5], length: 10, dir: [0, 0, 1] } }`;
  const plate = () => part("Picked corner", `<box id="p" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" />
    <fillet id="f" radius={3} consumes={["p"]} edges={[${pick}]} />
    <cylinder id="h" center={[0, 0, -1]} axis={[0, 0, 1]} radius={4} height={12} operation="cut" consumes={["p"]} />`);
  await previewMatches("a plate resized under a picked corner's fillet", plate(), patch("p", { size: [62, 41, 10] }), "p", "mesh-boolean");
  await previewMatches("a hole moved under a picked corner's fillet", plate(), patch("h", { center: [5, -3, -1] }), "p", "mesh-boolean");
});

async function waits(name: string, doc: ThreeDDocument, edit: (d: ThreeDDocument) => ThreeDDocument, body: string) {
  const h = await harness();
  try {
    h.settings.set("3d.meshBooleanPreview", true);
    (await loadMeshBooleans()).clear();
    await h.open(doc);
    assert.deepEqual(s().rebuildResult!.errors, {}, `${name} builds`);
    h.setHold(true);
    s().commitDoc(edit(s().doc), name);
    await booleansIdle();
    assert.deepEqual(shown(body), { state: "pending" }, `${name}: waits for its build`);
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    assert.deepEqual(shown(body), { state: "exact" });
  } finally {
    h.dispose();
  }
}

test("rounds made again on meshes after an edit: the body's first step, a boss under its rim chamfer and root fillet, a shell, a through-all cut", { timeout: 300_000 }, async () => {
  // A plate with its corners rounded, a boss with its rim chamfered and its root rounded, a bore, the bottom chamfered:
  // each round's query is answered on the mesh as the chain leaves it, and its edges cut back by the rolling ball.
  const rounds = () => part("Rounds", `<box id="p" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" />
    <fillet id="corners" radius={4} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />
    <cylinder id="boss" center={[-12, 0, 10]} axis={[0, 0, 1]} radius={6} height={8} operation="add" consumes={["p"]} />
    <cylinder id="bore" center={[15, 0, -1]} axis={[0, 0, 1]} radius={4} height={20} operation="cut" consumes={["p"]} />
    <chamfer id="rim" distance={0.8} consumes={["p"]} edges={[{ kind: "edge", select: { geometry: "circle", inBox: { min: [-30, -20, 17.9], max: [30, 20, 18.1] } } }]} />
    <chamfer id="bottom" distance={0.5} consumes={["p"]} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, -1] } } }]} />
    <fillet id="root" radius={1.5} consumes={["p"]} edges={[{ kind: "edge", select: { createdBy: "boss", inBox: { min: [-30, -20, 9.9], max: [30, 20, 10.1] } } }]} />`);
  await previewMatches("a boss's radius under its rim chamfer and root fillet", rounds(), patch("boss", { radius: 6.6 }), "p", "mesh-boolean");
  await previewMatches("a bore moved under the bottom chamfer", rounds(), patch("bore", { center: [17, 3, -1] }), "p", "mesh-boolean");
  await previewMatches("a root fillet's radius made again", rounds(), patch("root", { radius: 2 }), "p", "mesh-boolean");
  // The body's first step under a fillet, a concave chamfer and a joined tab (one of the 8 branches).
  const branch = () => part("Branch", `<box id="p" center={[0, 0, 5]} size={[40, 30, 10]} operation="new" />
    <cylinder id="h" center={[0, 0, -1]} axis={[0, 0, 1]} radius={5} height={12} operation="cut" consumes={["p"]} />
    <fillet id="f" radius={1.5} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />
    <box id="s" center={[0, 12, 10]} size={[30, 4, 6]} operation="cut" consumes={["p"]} />
    <chamfer id="c" distance={0.5} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [1, 0, 0], inBox: { min: [-20, 9, 6.9], max: [20, 15, 7.1] } } }]} />
    <box id="t" center={[22, 0, 5]} size={[8, 10, 4]} operation="add" consumes={["p"]} />`);
  await previewMatches("a plate's size under its fillet and chamfer", branch(), patch("p", { size: [42, 31, 10] }), "p", "mesh-boolean");
  // A box shelled open at the top, grown: every face offset inward, the top outward.
  const shelled = () => part("Shelled", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <shell id="sh" thickness={2} consumes={["b"]} faces={[{ kind: "face", select: { normal: [0, 0, 1] } }]} />`);
  await previewMatches("a box's size under its shell", shelled(), patch("b", { size: [44, 32, 22] }), "b", "mesh-boolean");
  // A slot cut through all, its vertical edges rounded: the through cut is meshed past the body's box.
  const through = () => part("Through", `<box id="b" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" />
    ${rect("s", -4, -12, 4, 12)}
    <extrude id="slot" profile={{ sketch: "s" }} distance={1} through operation="cut" consumes={["b"]} />
    <fillet id="f" radius={1} consumes={["b"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1], inBox: { min: [-5, -13, -1], max: [5, 13, 13] } } }]} />`);
  await previewMatches("a plate's thickness under a through-all slot's rounds", through(), patch("b", { size: [60, 40, 12], center: [0, 0, 6] }), "b", "mesh-boolean");
});

test("an edit that reaches a small part of a body is made in a window: a hole's draw and the rounds round it, a round's own size, the rest the last build's", { timeout: 300_000 }, async () => {
  // A long plate, its vertical edges rounded and its top chamfered, a hole near one end: the hole's edit reaches only
  // that end, so the chain is made in a box round it and the rest of the body is the last build's.
  const plate = () => part("Window", `<box id="p" center={[0, 0, 5]} size={[160, 60, 10]} operation="new" />
    <fillet id="corners" radius={3} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />
    <cylinder id="hole" center={[60, 0, -1]} axis={[0, 0, 1]} radius={4} height={12} operation="cut" consumes={["p"]} />
    <chamfer id="top" distance={0.5} consumes={["p"]} edges={[{ kind: "edge", select: { ofFace: { normal: [0, 0, 1] } } }]} />`);
  // The same plate with the hole's bottom rim rounded: a round's own size reaches only where its query's box is.
  const rimmed = () => part("Rimmed", `<box id="p" center={[0, 0, 5]} size={[160, 60, 10]} operation="new" />
    <fillet id="corners" radius={3} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />
    <cylinder id="hole" center={[60, 0, -1]} axis={[0, 0, 1]} radius={4} height={12} operation="cut" consumes={["p"]} />
    <chamfer id="rim" distance={0.6} consumes={["p"]} edges={[{ kind: "edge", select: { geometry: "circle", inBox: { min: [54, -6, -0.1], max: [66, 6, 0.1] } } }]} />`);
  const booleans = await loadMeshBooleans();
  const local = booleans.local.bind(booleans);
  let windows = 0;
  booleans.local = (steps, window) => {
    const made = local(steps, window);
    windows++;
    return made;
  };
  try {
    await previewMatches("a hole's radius under the plate's rounds, in a window", plate(), patch("hole", { radius: 4.6 }), "p", "mesh-boolean");
    assert.ok(windows > 0, "the hole's chain was made in a window, not refused there");
    windows = 0;
    await previewMatches("a rim chamfer's size, in a window", rimmed(), patch("rim", { distance: 0.9 }), "p", "mesh-boolean");
    assert.ok(windows > 0, "the rim's chain was made in a window, not refused there");
  } finally {
    booleans.local = local;
  }
});

test("a round whose edges span the body, its size edited: made round each edge from what the booleans made after the build", { timeout: 300_000 }, async () => {
  // Four bosses on a plate, their roots and rims rounded by one fillet whose query names no place: no window holds it,
  // so the booleans make the build's chain while nothing is asked, read the fillet's edges ahead, and the edit is made
  // in a box round each edge.
  const plate = () => part("Roots", `<box id="p" center={[0, 0, 5]} size={[160, 100, 10]} operation="new" />
    ${[[-50, 25], [50, 25], [-50, -25], [50, -25]].map(([x, y], i) => `<cylinder id="b${i}" center={[${x}, ${y}, 10]} axis={[0, 0, 1]} radius={7} height={8} operation="add" consumes={["p"]} />`).join("\n    ")}
    <fillet id="roots" radius={1} consumes={["p"]} edges={[{ kind: "edge", select: { radius: { min: 6.9, max: 7.1 } } }]} />`);
  const booleans = await loadMeshBooleans();
  const prepare = booleans.prepare.bind(booleans);
  const ahead: number[] = [];
  booleans.prepare = (last, body, rounds) => {
    ahead.push(...(rounds ?? []));
    return prepare(last, body, rounds);
  };
  try {
    await previewMatches("a root fillet's radius over the plate, round each root", plate(), patch("roots", { radius: 1.4 }), "p", "mesh-boolean");
    assert.ok(ahead.length > 0, "the build's chain was made ahead and the fillet's edges read");
  } finally {
    booleans.prepare = prepare;
  }
});

test("rounds made again at their corners and on curved faces: a block's foot, a beam into a hub, a broken block, a shelled cup and a notched shell", { timeout: 300_000 }, async () => {
  // Two fillets of a block's foot meet at its outer corner: the kernel runs both on past it and keeps what both make.
  const foot = () => part("Foot", `<box id="base" center={[0, 0, 2]} size={[60, 40, 4]} operation="new" />
    <box id="block" center={[0, 0, 7]} size={[20, 16, 6]} operation="add" consumes={["base"]} />
    <fillet id="feet" radius={1} consumes={["base", "block"]} edges={[{ kind: "edge", select: { inBox: { min: [-12, -10, 3.9], max: [12, 10, 4.1] } } }]} />`);
  await previewMatches("a block grown under its foot's fillet", foot(), patch("block", { size: [22, 16, 6] }), "base", "mesh-boolean");
  // A beam's sides meet a hub along its axis: the fillet's section is a line and a circle.
  const hub = () => part("Hub", `<cylinder id="hub" center={[-20, 0, 0]} axis={[0, 0, 1]} radius={8} height={10} operation="new" />
    <box id="beam" center={[0, 0, 5]} size={[40, 8, 10]} operation="add" consumes={["hub"]} />
    <fillet id="f" radius={2} consumes={["hub", "beam"]} edges={[{ kind: "edge", select: { createdBy: "beam", parallel: [0, 0, 1] } }]} />`);
  await previewMatches("a hub's radius under a beam's fillets", hub(), patch("hub", { radius: 9 }), "hub", "mesh-boolean");
  // Every edge of a block broken: three chamfers at each corner, the corner's facet through their contact lines.
  const broken = () => part("Broken", `<box id="block" center={[0, 0, 5]} size={[30, 20, 10]} operation="new" />
    <chamfer id="break" distance={1} edges={[{ kind: "edge", select: { any: [{ parallel: [1, 0, 0] }, { parallel: [0, 1, 0] }, { parallel: [0, 0, 1] }] } }]} />`);
  await previewMatches("a broken block grown", broken(), patch("block", { size: [32, 21, 11] }), "block", "mesh-boolean");
  // A cup: a cylinder shelled open at the top (its side's radius less the thickness).
  const cup = () => part("Cup", `<cylinder id="cup" center={[0, 0, 0]} axis={[0, 0, 1]} radius={15} height={20} operation="new" />
    <shell id="sh" thickness={1.5} consumes={["cup"]} faces={[{ kind: "face", select: { normal: [0, 0, 1] } }]} />`);
  await previewMatches("a cup widened under its shell", cup(), patch("cup", { radius: 16 }), "cup", "mesh-boolean");
  // A notched box shelled: the kernel turns the wall round the notch's concave edges by an arc.
  const notched = () => part("Notched", `<box id="b" center={[0, 0, 10]} size={[40, 30, 20]} operation="new" />
    <box id="notch" center={[20, 0, 10]} size={[12, 10, 30]} operation="cut" consumes={["b"]} />
    <shell id="sh" thickness={2} consumes={["b"]} faces={[{ kind: "face", select: { normal: [0, 0, 1] } }]} />`);
  await previewMatches("a notched box grown under its shell", notched(), patch("b", { size: [44, 32, 22] }), "b", "mesh-boolean");
});

test("a round the mesh cannot make as the kernel does waits for its build: a variable fillet, a chamfer of two distances", { timeout: 300_000 }, async () => {
  const plate = (round: string) => part("Plate", `<box id="p" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" />
    ${round}`);
  await waits("a plate under a variable fillet", plate(`<fillet id="f" radius={2} radius2={3} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />`), patch("p", { size: [62, 40, 10] }), "p");
  await waits("a plate under a chamfer of two distances", plate(`<chamfer id="c" distance={1} distance2={2} consumes={["p"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />`), patch("p", { size: [62, 40, 10] }), "p");
});

test("a mesh boolean's draw lands off the page's thread, and an edit made before it lands drops it", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    h.settings.set("3d.meshBooleanPreview", true);
    (await loadMeshBooleans()).clear();
    const plate = part("Dragged", `<box id="plate" center={[0, 0, 5]} size={[80, 40, 10]} operation="new" />
    <cylinder id="bore" center={[-20, 0, -1]} axis={[0, 0, 1]} radius={6} height={12} operation="cut" consumes={["plate"]} />
    <fillet id="f" radius={2} consumes={["plate"]} edges={[{ kind: "edge", select: { parallel: [0, 0, 1] } }]} />`);
    await h.open(plate);
    h.setHold(true);
    const before = s().rebuildResult;
    // Two frames of a drag before either lands: nothing is drawn in the frame, and only the newer is drawn after.
    s().commitDoc(patch("bore", { center: [0, 0, -1] })(s().doc), "drag");
    assert.equal(s().rebuildResult, before, "the booleans do not run in the edit's frame");
    s().commitDoc(patch("bore", { center: [25, 0, -1] })(s().doc), "drag");
    await booleansIdle();
    assert.deepEqual(shown("plate"), { state: "provisional", how: "mesh-boolean" });
    const m = meshOf("plate");
    let sum = 0, n = 0;
    for (let i = 0; i < m.positions.length; i += 3) if (Math.abs(Math.hypot(m.positions[i]! - 25, m.positions[i + 1]!) - 6) < 0.01) (sum += m.positions[i]!), n++;
    assert.ok(n > 0 && Math.abs(sum / n - 25) < 0.5, `the drawn bore is the newer edit's (${n} points, mean x ${sum / n})`);
    while (h.held.length) await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    assert.deepEqual(shown("plate"), { state: "exact" });
  } finally {
    h.dispose();
  }
});

test("the page's draft before the first answer is provisional, and a share's last build a last good result: neither serves an exact consumer", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    // The draft: a mesh the page draws alone beside a box only the kernel builds, drawn before the first answer.
    const scan = { id: "scan", name: "Scan", type: "meshBody", positions: [0, 0, 0, 20, 0, 0, 0, 20, 0, 0, 0, 20], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2] } as unknown as Feature;
    const doc = addFeature(addFeature(newDocument("Draft"), scan), box("a", [100, 0, 0], [20, 20, 20]));
    h.setHold(true);
    const opening = h.open(doc);
    await h.until("the first build is asked", () => h.held.length === 1);
    const mesh = s().rebuildResult!.meshBodies[0]!.id;
    assert.deepEqual(shown(mesh), { state: "provisional", how: "draft" });
    for (const r of exactConsumers(mesh)) assert.equal(r.ok, false, "a draft serves no exact consumer");
    assert.ok(s().exactFor({ product: "display", body: mesh }).ok, "a draft is drawn");
    await h.held.shift()!.answer();
    await opening;
    assert.deepEqual(shown(mesh), { state: "exact" }, "the build replaces the draft");
    assert.deepEqual(shown("a"), { state: "exact" });
  } finally {
    h.dispose();
  }

  // A share's last build: the door answers the build kept before the files changed (`stale`), then the build of the
  // files as they are (`fresh`), held here until the test lets it land.
  const e = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });
  const gcs = await createNodePlaneGcs();
  const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
  const observe = async (text: string) => ((await e.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest: "" } })).body as { result: never }).result as { observation: DocumentObservation; meshes: never[] };
  const was = addFeature(newDocument("Shared"), box("plate", [0, 0, 0], [20, 20, 5]));
  const now = addFeature(newDocument("Shared"), box("plate", [0, 0, 0], [20, 20, 8]));
  let land!: () => void;
  const clear = setThreeDPartHost({
    observeByLink: true,
    observe: async (docText) => {
      const fresh = new Promise<never>((resolve) => (land = () => void observe(docText).then((a) => resolve(a as never))));
      return { ...(await observe(serializeDocument(was))), stale: true, fresh } as never;
    },
  });
  const previous = useStore.getState();
  try {
    useStore.setState({ doc: now, partGeomCache: new Map(), partLoadIssues: {}, kernel: { gcs } as never, kernelStatus: "ready", rebuildResult: null, rebuildFailure: null, rebuilding: false, animPreview: null, past: [], future: [] });
    const opening = s().rebuildNow();
    const until = async (ok: () => boolean) => {
      for (const end = Date.now() + 20_000; !ok(); await new Promise((r) => setTimeout(r, 5))) if (Date.now() > end) throw new Error("waited 20 s");
    };
    await until(() => s().buildStale);
    const revision = s().results.revision;
    assert.deepEqual(shown("plate"), { state: "lastGood", revision: revision - 1 }, "the last build is the last good result of the revision before");
    for (const r of exactConsumers("plate")) assert.equal(r.ok, false, "a share's last build serves no exact consumer");
    assert.equal(s().exactFor({ product: "brep", body: "plate", atLeast: revision - 1 }).ok, false, "not even one that names its revision");
    assert.deepEqual(s().exactFor({ product: "display", body: "plate" }).ok && s().exactFor({ product: "display", body: "plate" }), { ok: true, results: [{ body: "plate", result: { state: "lastGood", revision: revision - 1 } }] });
    land();
    await opening;
    assert.equal(s().buildStale, false);
    assert.deepEqual(shown("plate"), { state: "exact" });
    for (const r of exactConsumers("plate")) assert.ok(r.ok, "the build of the files as they are serves");
  } finally {
    clear();
    useStore.setState(previous, true);
  }
});

test("a parameter's edit marks only the bodies it drives, and a stack's edit only its pieces: the others stay exact", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    const bolted = part("Reach", `<box id="base" center={[0, 0, -5]} size={[40, 40, 10]} operation="new" />
    <body id="base" name="Base" />
    <box id="plate" center={[0, 0, 3]} size={[30, 30, 6]} operation="new" />
    <body id="plate" name="Plate" />
    <cylinder id="hole" center={[0, 0, -20]} axis={[0, 0, 1]} radius={2.2} height={40} operation="cut" consumes={["plate", "base"]} />
    <box id="arm" center={[100, 0, 0]} size={[10, 10, 10]} operation="new" />
    <fastener id="f1" part="iso-4762-m4" length={12} at={[0, 0, 12]} axis={[0, 0, -1]} clamped={["Plate"]} receiver="Base" />`);
    await h.open({ ...bolted, parameters: { reach: { name: "reach", value: 10, bindings: [{ target: "arm", field: "size.0" }] } } });
    assert.deepEqual(s().rebuildResult!.errors, {});
    const pieces = s().rebuildResult!.bodies.filter((b) => !b.featureIds.length).map((b) => b.id);
    assert.ok(pieces.includes("f1"));
    h.setHold(true);
    // The parameter drives the arm alone: the plate, the base and the screw seated on them stay exact.
    const p = s().doc.parameters.reach!;
    s().commitDoc({ ...s().doc, parameters: { reach: { ...p, value: 14 } } }, "reach");
    assert.equal(shown("arm").state === "exact", false, "the arm the parameter drives waits for its build");
    for (const id of ["plate", "base", ...pieces]) assert.deepEqual(shown(id), { state: "exact" }, `${id} is out of the parameter's reach`);
    for (const r of [s().exactFor({ product: "brep", body: "f1" }), s().exactFor({ product: "mass", body: "plate" })]) assert.ok(r.ok, "a body out of reach serves its exact consumers");
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    // The stack's length: its pieces and the bodies it names wait; the arm stays exact.
    s().commitDoc({ ...s().doc, fasteners: s().doc.fasteners!.map((f) => ({ ...f, length: 16 })) }, "length");
    for (const id of pieces) assert.equal(shown(id).state === "exact", false, `${id} waits for its build`);
    assert.deepEqual(shown("arm"), { state: "exact" });
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
    await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    for (const id of [...pieces, "arm", "plate"]) assert.deepEqual(shown(id), { state: "exact" });
    // An edit of the plate the screw bears on: the screw is seated again, so it waits too; the arm does not.
    s().commitDoc(patch("plate", { size: [30, 30, 8] })(s().doc), "plate");
    for (const id of ["plate", ...pieces]) assert.equal(shown(id).state === "exact", false, `${id} waits`);
    assert.deepEqual(shown("arm"), { state: "exact" });
    await h.until("asked", () => h.held.length === 1);
    await h.held.shift()!.answer();
  } finally {
    h.dispose();
  }
});

test("an edit of a plane, a placed unit or a globbed stack marks only what it reaches: the other bodies stay exact", { timeout: 120_000 }, async () => {
  const h = await harness();
  try {
    // A pad sketched on a plane of its own, a box on the base plane, and a screw that clamps the box by a glob of its
    // name into the pad by its part number.
    const doc = part("Planed", `<plane id="lift" origin={[0, 0, 0]} normal={[0, 0, 1]} xAxis={[1, 0, 0]} />
    ${rect("sk", 40, -10, 60, 10, "lift")}
    <extrude id="pad" profile={{ sketch: "sk" }} distance={6} operation="new" />
    <body id="pad" name="Pad" engineering={{ partNumber: "PAD-001" }} />
    <box id="block" center={[0, 0, 5]} size={[20, 20, 10]} operation="new" />
    <body id="block" name="Block-left" />
    <box id="arm" center={[-60, 0, 5]} size={[10, 10, 10]} operation="new" />
    <fastener id="f1" part="iso-4762-m4" length={12} at={[0, 0, 12]} axis={[0, 0, -1]} clamped={["Block-*"]} receiver="PAD-001" />`);
    await h.open(doc);
    assert.deepEqual(s().rebuildResult!.errors, {});
    const pieces = s().rebuildResult!.bodies.filter((b) => !b.featureIds.length).map((b) => b.id);
    assert.ok(pieces.includes("f1"), "the stack placed its screw");
    h.setHold(true);
    const settle = async () => {
      await h.until("asked", () => h.held.length === 1);
      await h.held.shift()!.answer();
      await h.until("acknowledged", () => s().results.acknowledged === s().results.revision);
    };
    // The plane the pad is sketched on: the pad waits; the block, the arm and the screw (it bears on the block and the
    // pad, so it is seated again only through them) as their reach says.
    const lift = s().doc.planes["lift" as never]!;
    s().commitDoc({ ...s().doc, planes: { ...s().doc.planes, lift: { ...lift, origin: [0, 0, 3] } } }, "lift");
    assert.equal(shown("pad").state === "exact", false, "the pad on the plane waits for its build");
    for (const id of ["block", "arm"]) assert.deepEqual(shown(id), { state: "exact" }, `${id} is off the plane`);
    await settle();
    assert.deepEqual(shown("pad"), { state: "exact" });
    // A placed unit moved: no body waits.
    s().commitDoc({ ...s().doc, placements: [{ id: "arm-unit", name: "arm", device: "devices/arm/definition.tsx", position: [200, 0, 0], rotation: 0 }] }, "unit");
    for (const id of ["pad", "block", "arm", ...pieces]) assert.deepEqual(shown(id), { state: "exact" }, `${id}: a unit is no build's input`);
    await settle();
    // The stack's length: its pieces, the block its glob names and the pad its part number names wait; the arm does not.
    s().commitDoc({ ...s().doc, fasteners: s().doc.fasteners!.map((f) => ({ ...f, length: 16 })) }, "length");
    for (const id of ["block", "pad", ...pieces]) assert.equal(shown(id).state === "exact", false, `${id} waits for its build`);
    assert.deepEqual(shown("arm"), { state: "exact" });
    await settle();
    for (const id of ["block", "pad", "arm", ...pieces]) assert.deepEqual(shown(id), { state: "exact" });
  } finally {
    h.dispose();
  }
});

test("a step's key of the same values made anew (a build's answer read from a worker) resumes the booleans' chain", async () => {
  // A code file read again at every edit makes new feature objects of the same values, and every answer from a
  // kernel's worker is read anew (its solved sketches). The chain made after a build (`warmChains`) resumed only after
  // steps whose keys were the same objects, so on the page it made every step again after every build: bracket40's 40
  // steps, 700 to 1,071 ms of the booleans' worker each time (docs/research/3d-performance.md § a step's key by value).
  const booleans = await loadMeshBooleans();
  booleans.clear();
  const plate = { id: "plate", type: "box", center: [0, 0, 4], size: [60, 40, 8], operation: "new" } as never;
  const boss = { id: "boss", type: "cylinder", center: [-12, 0, 8], axis: [0, 0, 1], radius: 5, height: 6, operation: "add" } as never;
  const solved = { feature: "s1", regions: [{ outer: [[0, 0], [1, 0], [1, 1]] }], solve: { ok: true } };
  const steps = (info: object, radius = 5) => {
    const [p, b] = [structuredClone(plate), { ...(structuredClone(boss) as object), radius } as never];
    return [
      { operand: { kind: "primitive" as const, feature: p }, op: "new" as const, key: [p, info] },
      { operand: { kind: "primitive" as const, feature: b }, op: "add" as const, key: [b, info] },
    ];
  };
  const m0 = booleans.made();
  assert.ok(booleans.chain(steps(solved), "plate"), "the chain is made");
  const first = booleans.made();
  assert.equal(first - m0, 2);
  booleans.chain(steps(structuredClone(solved)), "plate");
  assert.equal(booleans.made() - first, 0, "the same values read anew make no step again");
  booleans.chain(steps(structuredClone(solved), 6), "plate");
  assert.equal(booleans.made() - first, 1, "a changed boss makes only its own step again");
  booleans.clear();
});
