// A REQUEST WHOSE CALLER WENT AWAY IS NOT BUILT (src/main.ts). The editor aborts its observe when the document changes or
// its pane closes, and the host closes its call to the service then (local-host backend.mjs). The service builds on one
// thread, so requests queue behind a long build; before 2026-11-06 each of them was built after it, for nobody. This
// starts the real service, sends a long build, and a second request whose caller aborts it while the first builds.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { serializeDocument } from "@commandagi/3d-core/io";

const serviceDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const freePort = () => new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as net.AddressInfo;
    s.close(() => resolve(port));
  });
});
/** A plate with `n` bosses joined one by one: each join is a boolean on a body that grows. */
const bossed = (n: number) => {
  let d = addFeature(newDocument("Bossed"), { id: "base", name: "Base", type: "box", center: [0, 0, 5], size: [400, 400, 10], operation: "new" } as never);
  for (let i = 0; i < n; i++)
    d = addFeature(d, { id: `boss${String(i).padStart(3, "0")}`, name: `Boss ${i}`, type: "cylinder", center: [-180 + (i % 12) * 32, -180 + Math.floor(i / 12) * 32, 10], axis: [0, 0, 1], radius: 9 + (i % 3), height: 8 + (i % 5), operation: "add" } as never);
  return serializeDocument(d);
};

test("a request whose caller aborted it while the service built another is not built", async () => {
  const port = await freePort();
  const token = randomBytes(16).toString("hex");
  const proc = spawn(process.execPath, [join(serviceDir, "node_modules", "tsx", "dist", "cli.mjs"), "src/main.ts"], {
    cwd: serviceDir,
    env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let words = "";
  proc.stdout.on("data", (c) => (words = (words + c).slice(-2000)));
  proc.stderr.on("data", (c) => (words = (words + c).slice(-2000)));
  const url = `http://127.0.0.1:${port}`;
  const post = (docText: string) => {
    const bytes = Buffer.from(docText, "utf8");
    const body = JSON.stringify({ inputs: { doc: { id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") } }, params: { digest: "d" } });
    return fetch(`${url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body });
  };
  /**
   * A request whose caller gives up: sent whole, then its socket closed 200 ms after the bytes left. An AbortController
   * on fetch can fire before a loaded client has written the request, so the service would see a connection that closed
   * with no request in it, which is no request to drop.
   */
  const postAndGiveUp = (docText: string) => new Promise<void>((resolve, reject) => {
    const bytes = Buffer.from(docText, "utf8");
    const body = JSON.stringify({ inputs: { doc: { id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") } }, params: { digest: "d" } });
    const r = http.request(`${url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } });
    r.on("error", () => {});
    r.on("response", () => reject(new Error("the request was answered before its caller gave up")));
    r.on("close", () => resolve());
    r.end(body, () => setTimeout(() => r.destroy(), 200));
  });
  const health = async () => (await (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${token}` } })).json()) as { rebuilds: { built: number }; cancelled: number };
  try {
    const deadline = Date.now() + 150_000;
    while ((await fetch(`${url}/healthz`).then((x) => x.text(), () => "")) !== "ok") {
      assert.equal(proc.exitCode, null, `the service exited while starting: ${words}`);
      assert.ok(Date.now() < deadline, `the service did not become ready: ${words}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    // The kernel loaded, as it is on a service that has answered once.
    assert.equal((await post(bossed(1))).status, 200);
    const before = await health();
    const long = post(bossed(144));
    await new Promise((r) => setTimeout(r, 300));
    // Asked while the long build runs, and given up on before it ends.
    await postAndGiveUp(bossed(2));
    const answer = await long;
    assert.equal(answer.status, 200);
    const built = (await answer.json()) as { result: { observation: { rebuildMs: number } } };
    assert.ok(built.result.observation.rebuildMs > 800, `the long build ran past the abort: ${built.result.observation.rebuildMs} ms`);
    // The given-up request is read after the long build ends, in the loop's next turns (accept, read, its close): a
    // health call on the caller's open connection can be read before it. Each request is counted once, built or
    // dropped, so wait until both are, then check which each was.
    let after = await health();
    for (let i = 0; i < 100 && after.rebuilds.built - before.rebuilds.built + after.cancelled - before.cancelled < 2; i++) {
      await new Promise((r) => setTimeout(r, 100));
      after = await health();
    }
    assert.equal(after.cancelled - before.cancelled, 1, "the request was dropped");
    assert.equal(after.rebuilds.built - before.rebuilds.built, 1, "only the long build ran");
    // A caller that waits is answered as before.
    assert.equal((await post(bossed(2))).status, 200);
  } finally {
    proc.kill();
  }
});
