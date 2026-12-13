// An edit through the document session against the stateless observe (docs/research/3d-performance.md § the document
// session): the same service, kernel and documents; each edit changes one block's height to a height not built before,
// so neither the observe cache nor a kept rebuild answers it, and both run on the warm feature cache. The session's time
// is its observe's (the splice out, the revision's build, the changed body back, the answer assembled); the stateless
// one is `POST /v1/observe` with the whole text, its JSON answer read. Interleaved, so load falls on both alike.
//
//   npx tsx scripts/session-latency.ts [--blocks 32] [--runs 40]
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { DocumentSession, webSocketSession } from "@commandagi/app-3d-design/ui/store/session-client";
import { blocks } from "./blocks.js";

const arg = (name: string, d: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const N = arg("blocks", 32);
const RUNS = arg("runs", 40);
const serviceDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = await new Promise<number>((resolve) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address() as net.AddressInfo;
    s.close(() => resolve(port));
  });
});
const token = randomBytes(16).toString("hex");
const proc = spawn(process.execPath, [join(serviceDir, "node_modules", "tsx", "dist", "cli.mjs"), "src/main.ts"], { cwd: serviceDir, env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: String(port), HOST: "127.0.0.1" }, stdio: "ignore" });
const url = `http://127.0.0.1:${port}`;
try {
  for (let i = 0; i < 600 && (await fetch(`${url}/healthz`).then((r) => r.text(), () => "")) !== "ok"; i++) await new Promise((r) => setTimeout(r, 100));
  const stateless = async (text: string) => {
    const bytes = Buffer.from(text, "utf8");
    const body = JSON.stringify({ inputs: { doc: { id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") } }, params: { digest: "d" } });
    const r = await fetch(`${url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body });
    const out = await r.json();
    return { bytes: body.length, answer: JSON.stringify(out).length };
  };
  const session = new DocumentSession(webSocketSession(`ws://127.0.0.1:${port}/v1/session`, { headers: { authorization: `Bearer ${token}` } }));
  await session.observe(blocks(N), "open");
  await stateless(blocks(N, { 0: 1.5 }));
  const ms = { session: [] as number[], stateless: [] as number[] };
  let sent = 0;
  for (let i = 0; i < RUNS; i++) {
    // Distinct heights: the session's texts and the stateless texts are never the same, so neither is answered by a cache of whole documents.
    const k = i % N;
    let t = performance.now();
    await session.observe(blocks(N, { [k]: 11 + i * 0.01 }), `s${i}`);
    ms.session.push(performance.now() - t);
    t = performance.now();
    const s = await stateless(blocks(N, { [k]: 31 + i * 0.01 }));
    ms.stateless.push(performance.now() - t);
    sent = s.answer;
  }
  session.close();
  const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]!.toFixed(1);
  console.log(JSON.stringify({ blocks: N, runs: RUNS, statelessAnswerBytes: sent, session: { p50: pct(ms.session, 0.5), p95: pct(ms.session, 0.95) }, stateless: { p50: pct(ms.stateless, 0.5), p95: pct(ms.stateless, 0.95) } }));
} finally {
  proc.kill();
}
