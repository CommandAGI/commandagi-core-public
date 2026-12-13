// A KERNEL THAT TRAPPED IS NOT USED AGAIN (src/kernel-trap.ts, src/kernel.ts). Before 2026-11-13 a long-lived 3D service
// kept its kernel after an out-of-memory: the trap was reported as one feature's failure, and every later request ran on
// the damaged heap (a 10 × 20 × 30 box then failed with "makeBox: memory access out of bounds"). This starts the real
// service with its kernel's memory capped a little over the module's initial 16 MiB, so a plate with 300 bosses runs it
// out of memory, and checks that the request that trapped is refused with why, the kernel is reset and the reset
// recorded, the next request on the same service is built right, and a check's bill of materials still prices.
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
/** A plate with `n` bosses joined one by one, priced by a cost check: each join is a boolean on a body that grows. */
const bossed = (n: number) => {
  let d = addFeature(newDocument("Bossed"), { id: "base", name: "Base", type: "box", center: [0, 0, 5], size: [400, 400, 10], operation: "new" } as never);
  for (let i = 0; i < n; i++)
    d = addFeature(d, { id: `boss${String(i).padStart(4, "0")}`, name: `Boss ${i}`, type: "cylinder", center: [-180 + (i % 30) * 12, -180 + Math.floor(i / 30) * 12, 10], axis: [0, 0, 1], radius: 4 + (i % 3), height: 8 + (i % 5), operation: "add" } as never);
  const bodyMeta = { base: { name: "Plate", engineering: { partNumber: "PN-PLATE", process: "purchased", suppliers: [{ name: "Shop", currency: "USD", priceBreaks: [{ unitPrice: 7 }] }] } } };
  return serializeDocument({ ...d, bodyMeta: { ...d.bodyMeta, ...bodyMeta }, checks: [{ id: "cost", kind: "cost", options: { quantities: [1] } }] } as never);
};
const box = serializeDocument(addFeature(newDocument("Box"), { id: "b", name: "Box", type: "box", center: [0, 0, 0], size: [10, 20, 30], operation: "new" } as never));

test("an out-of-memory resets the service's kernel: the request is refused with why, and the next one is built right", { timeout: 600_000 }, async () => {
  const port = await freePort();
  const token = randomBytes(16).toString("hex");
  const proc = spawn(process.execPath, [join(serviceDir, "node_modules", "tsx", "dist", "cli.mjs"), "src/main.ts"], {
    cwd: serviceDir,
    env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: String(port), HOST: "127.0.0.1", THREED_KERNEL_MAX_MIB: "17" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let words = "";
  proc.stdout.on("data", (c) => (words = (words + c).slice(-4000)));
  proc.stderr.on("data", (c) => (words = (words + c).slice(-4000)));
  const url = `http://127.0.0.1:${port}`;
  // One connection per call (no keep-alive pool): a pooled socket that the service closed after a trap made fetch fail with EPIPE in Cloud Build.
  const call = (method: string, path: string, headers: Record<string, string>, body?: string) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = http.request(`${url}${path}`, { method, agent: false, headers: { authorization: `Bearer ${token}`, ...headers } }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end(body);
    });
  const post = async (op: string, docText: string) => {
    const bytes = Buffer.from(docText, "utf8");
    const body = JSON.stringify({ inputs: { doc: { id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") } }, params: { digest: "d" } });
    const r = await call("POST", `/v1/${op}`, { "content-type": "application/json", connection: "close" }, body);
    return { status: r.status, body: JSON.parse(r.text) as Record<string, any> };
  };
  const health = async () => JSON.parse((await call("GET", "/v1/health", { connection: "close" })).text) as { kernelResets: { count: number; last: { reason: string } | null } };
  /** The box observed: one body of 6000 mm³, nothing failed. */
  const boxIsRight = async (when: string) => {
    const r = await post("observe", box);
    assert.equal(r.status, 200, `${when}: ${JSON.stringify(r.body).slice(0, 400)}`);
    const { observation } = r.body.result;
    assert.deepEqual(observation.failures ?? [], [], when);
    assert.equal(observation.bodies.length, 1, when);
    assert.ok(Math.abs(observation.bodies[0].mass.volume - 6000) < 1e-6, `${when}: volume ${observation.bodies[0].mass.volume}`);
  };
  try {
    const deadline = Date.now() + 150_000;
    while ((await fetch(`${url}/healthz`).then((x) => x.text(), () => "")) !== "ok") {
      assert.equal(proc.exitCode, null, `the service exited while starting: ${words}`);
      assert.ok(Date.now() < deadline, `the service did not become ready: ${words}`);
      await new Promise((r) => setTimeout(r, 250));
    }
    await boxIsRight("before");
    assert.equal((await health()).kernelResets.count, 0);

    // The plate runs the kernel out of memory: refused with why, not a build that blames a boss.
    const heavy = await post("observe", bossed(300));
    assert.equal(heavy.status, 422, JSON.stringify(heavy.body).slice(0, 400));
    assert.equal(heavy.body.error, "kernel_trap");
    assert.equal(heavy.body.reset, true);
    assert.match(heavy.body.reason, /ran out of memory or trapped .*it was reset/);
    let h = await health();
    assert.equal(h.kernelResets.count, 1, "the reset is recorded");
    assert.match(h.kernelResets.last!.reason, /unreachable|memory access out of bounds|bad_alloc|out of memory/);
    assert.match(words, /the 3D kernel trapped/);

    // The next request runs on a fresh kernel.
    await boxIsRight("after the reset");

    // A check of the same plate: the build fails with the kernel's words, the bill of materials still prices, and the
    // kernel is reset again.
    const checked = await post("check", bossed(299));
    assert.equal(checked.status, 200, JSON.stringify(checked.body).slice(0, 400));
    assert.deepEqual(checked.body.result.checks.map((c: { id: string; status: string }) => `${c.id}:${c.status}`), ["build:failed", "cost:passed"]);
    assert.match(checked.body.result.findings[0].message, /the 3D kernel ran out of memory/);
    assert.deepEqual(checked.body.result.logistics.lines.map((l: { partNumber: string; qty: number }) => `${l.partNumber} × ${l.qty}`), ["PN-PLATE × 1"]);
    h = await health();
    assert.equal(h.kernelResets.count, 2);
    await boxIsRight("after the check's reset");
  } catch (e) {
    throw new Error(`${(e as Error).message}\nthe service said: ${words}`, { cause: e });
  } finally {
    proc.kill();
  }
});
