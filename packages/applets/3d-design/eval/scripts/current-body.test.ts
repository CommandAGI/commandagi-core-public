// The service reads the document the editors send NOW: the JSON of its op graph, the graph a `.3d.tsx` declares
// (docs/formats.md § the 3D document's body). The platform's pool once ran an image built against another shape for a
// week and answered every current document with "not a 3D document", so the hosted site and the signed-in desktop
// app drew no part. This starts the real HTTP service (the image's own entrypoint, `src/main.ts`) and posts it a
// document serialized by today's writer — run in the image build (`npm run selfcheck`), so an image that cannot
// read the current graph is never pushed.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import net from "node:net";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { linkedRequest } from "../src/linked-request.js";
import { simSpecFromDoc, runSimHeadless } from "../src/sim.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { newDocument, addFeature } from "@commandagi/3d-core/document";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";

const here = dirname(fileURLToPath(import.meta.url));
const serviceDir = join(here, "..");

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

function bracket(): string {
  let doc = newDocument("Mounting bracket");
  doc = addFeature(doc, { id: "plate", name: "Plate", type: "box", center: [0, 0, 2], size: [60, 40, 4], operation: "new" } as never);
  doc = addFeature(doc, { id: "boss", name: "Boss", type: "cylinder", center: [0, 0, 4], axis: [0, 0, 1], radius: 6, height: 10, operation: "add" } as never);
  return serializeDocument(doc);
}

test("the current writer's text is the op graph, every node inline", () => {
  const graph = JSON.parse(bracket());
  assert.equal(typeof graph.nodes, "object", "the text is the graph, every node inline");
  assert.ok(Object.values(graph.nodes).some((n: any) => n.type === "box"), "the box feature is a node of the graph");
  assert.equal(graph.features, undefined, "no ThreeDDocument in place of the graph");
  assert.equal(graph.body, undefined, "no envelope around the graph");
});

test("POST /v1/observe and /v1/eval (the kernel contract) accept the current graph and rebuild its solid", { timeout: 180_000 }, async () => {
  const port = await freePort();
  const token = randomBytes(16).toString("hex");
  const tsx = join(serviceDir, "node_modules", "tsx", "dist", "cli.mjs");
  const proc = spawn(process.execPath, [tsx, "src/main.ts"], {
    cwd: serviceDir,
    env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let words = "";
  proc.stdout.on("data", (c) => (words = (words + c).slice(-2000)));
  proc.stderr.on("data", (c) => (words = (words + c).slice(-2000)));
  const url = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 150_000;
    for (;;) {
      const r = await fetch(`${url}/healthz`).then((x) => x.text(), () => "");
      if (r === "ok") break;
      assert.equal(proc.exitCode, null, `the service exited while starting: ${words}`);
      assert.ok(Date.now() < deadline, `the service did not become ready: ${words}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    const docText = bracket();
    const bytes = Buffer.from(docText, "utf8");
    const doc = { id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") };
    const post = (path: string, params: Record<string, unknown>) =>
      fetch(`${url}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ inputs: { doc }, params }),
      });

    const o = await post("/v1/observe", { digest: "d1", glb: true });
    const ob = (await o.json()) as any;
    assert.equal(o.status, 200, `/v1/observe refused the current graph: ${JSON.stringify(ob).slice(0, 300)}`);
    assert.ok(ob.result.observation.bodies.length >= 1, "the bracket's solid was rebuilt");
    assert.ok(ob.result.meshes.length >= 1 && ob.outputs.glb.bytes.length > 0, "and its triangles came back");
    assert.deepEqual(ob.result.observation.errors ?? {}, {}, "without a feature error");
    assert.equal(ob.ran.kernel, "3d");

    const e = await post("/v1/eval", {});
    const eb = (await e.json()) as any;
    assert.equal(e.status, 200, `/v1/eval refused the current graph: ${JSON.stringify(eb).slice(0, 300)}`);
    assert.ok(eb.result.bodies >= 1);
    assert.ok(eb.result.measure.volume > 60 * 40 * 4, "the exact volume is the plate and its boss");
  } finally {
    proc.kill();
  }
});


function nestedJointFixture() {
  const leaf = addFeature(newDocument("Hanging body"), { id: "weight", name: "Weight", type: "box", center: [0, 0, 0], size: [10, 10, 10], operation: "new" });
  leaf.dynamics = { joints: [{ id: "hold", kind: "fixed", a: "weight", anchor: [0, 0, 0] }] };
  const placed = { id: "hanger", name: "Hanger", type: "externalPart" as const, fileName: "Hanger.3d.tsx", importer: "3d" as const, operation: "new" as const, placement: { position: [0, 0, 100] as [number, number, number], quaternion: [0, 0, 0, 1] as [number, number, number, number], scale: 1 } };
  const middle = addFeature(newDocument("Rack"), placed);
  const outer = { ...placed, id: "rack", name: "Rack", fileName: "Rack.3d.tsx", placement: { ...placed.placement, position: [200, 0, 300] as [number, number, number] } };
  const doc = addFeature(newDocument("Station"), outer);
  const parts = { [linkedModelCacheKey(placed)]: { docText: serializeDocument(leaf) }, [linkedModelCacheKey(outer)]: { docText: serializeDocument(middle) } };
  return { docText: serializeDocument(doc), parts };
}

test("headless simulation keeps a twice-placed joint attached to the world", async () => {
  const { docText, parts } = nestedJointFixture();
  const out = await simSpecFromDoc(docText, "simulation", parts);
  assert.deepEqual(out.errors, {});
  assert.equal(out.bodies, 1);
  assert.deepEqual(out.unmapped, []);
  assert.equal(((out.spec.constraints ?? []) as unknown[]).length, 1);
  const run = await runSimHeadless(docText, "simulation", 0.5, 60, parts);
  assert.deepEqual(run.errors, {});
  const poses = Object.values(run.rigid);
  assert.equal(poses.length, 1);
  assert.ok(Math.abs(poses[0]!.dp[2]) < 0.1, `the nested fixed joint holds the weight: ${poses[0]!.dp}`);
  const free = await runSimHeadless(docText, "simulation", 0.5, 60, Object.fromEntries(Object.entries(parts).map(([key, value]) => {
    const d = deserializeDocument(value.docText); delete d.dynamics; return [key, { docText: serializeDocument(d) }];
  })));
  assert.ok(Object.values(free.rigid)[0]!.dp[2] < -100, "without its joint the weight falls");
});


test("the editor compiles the linked rebuild's joints with its observed body lineage", async () => {
  const { docText, parts } = nestedJointFixture();
  const { deserializeDocument } = await import("@commandagi/3d-core/io");
  const { observeThreeD } = await import("../src/observe.js");
  const { getKernel } = await import("../src/kernel.js");
  const { rebuildFromObservation } = await import("@commandagi/app-3d-design/ui/model/rebuild-thin");
  const { renderMeshes } = await import("@commandagi/app-3d-design/ui/model/render-meshes");
  const { documentToSimScene, boundingSphere } = await import("@commandagi/app-3d-design/sim/compile");
  const { EngineWorld, ensureRapier } = await import("@commandagi/app-3d-design/sim/engine-world");
  const observed = await observeThreeD(docText, "", {}, [], parts);
  const doc = deserializeDocument(docText);
  const resolved = linkedRequest(docText, parts).doc;
  const built = rebuildFromObservation(doc, observed.observation, observed.meshes, (await getKernel()).gcs, new Map(), resolved);
  assert.deepEqual(built.errors, {});
  const geoms = renderMeshes(built).map(body => ({ featureId: body.id, featureLineage: body.featureIds, bodyId: body.id, ...boundingSphere(body.mesh.positions), vertices: new Float32Array(body.mesh.positions), isMesh: false }));
  const compiled = documentToSimScene(doc, geoms, { linked: built.linked });
  assert.deepEqual(compiled.unmapped, []);
  assert.equal(((compiled.scene.constraints ?? []) as unknown[]).length, 1);
  await ensureRapier();
  const world = new EngineWorld(compiled);
  try {
    for (let i = 0; i < 30; i++) world.step(1 / 60);
    assert.ok(Math.abs(Object.values(world.frame().rigid)[0]!.dp[2]) < 0.1);
  } finally { world.dispose(); }
});

test("POST /sim carries placed documents through compile and run", { timeout: 60_000 }, async () => {
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const proc = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", THREED_EVAL_TOKEN: "nested-sim-test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  proc.stderr.on("data", c => { output += c; });
  const closed = new Promise<void>(resolve => proc.once("exit", () => resolve()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const port = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(Error(`service did not start: ${output}`)), 45_000);
      proc.stdout.on("data", c => {
        output += c;
        const match = output.match(/listening on 127\.0\.0\.1:(\d+)/);
        if (match) { clearTimeout(timer); resolve(match[1]!); }
      });
      proc.once("exit", () => reject(Error(`service exited: ${output}`)));
      proc.once("error", reject);
    });
    for (const runSeconds of [0, 0.5]) {
      const response = await fetch(`http://127.0.0.1:${port}/sim`, { method: "POST", headers: { authorization: "Bearer nested-sim-test", "content-type": "application/json" }, body: JSON.stringify({ ...nestedJointFixture(), runSeconds }) });
      assert.equal(response.status, 200);
      const out = await response.json() as { errors: object; spec: { constraints: unknown[] }; rigid?: Record<string, { dp: number[] }> };
      assert.deepEqual(out.errors, {});
      assert.equal(out.spec.constraints.length, 1);
      if (runSeconds) assert.ok(Math.abs(Object.values(out.rigid!)[0]!.dp[2]!) < 0.1);
    }
  } finally {
    clearTimeout(timer);
    proc.kill();
    await closed;
  }
});
