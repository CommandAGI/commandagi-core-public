// FOCUSED RESIDENCY THROUGH THE STORE, MEASURED (docs/research/3d-performance.md § focused residency on the page). The
// store drives the page's engine (the code the page's workers run, here in one Node process), and each edit is awaited
// to its exact build: from the commit to the revision acknowledged. Two modes, in turns on the same warm engine: the
// store's own ask (`focus`, the edit's reach), and the same ask with the focus taken out (every body whole). Measured
// per edit: the time to exact, the bytes the engine hands back (what a page worker copies to the page) and the bodies
// whose triangles came back, and the time of a structured clone of the answer (what a page worker's message costs the
// page). `--service`: the 3D service instead of the engine, its own process over HTTP (the stateless observe).
//
//   cd packages/applets/3d-design/eval
//   node ../../../../scripts/testing/bounded.mjs --seconds 1800 -- npx tsx scripts/focus-bench.ts --runs 10 --office <office-1970s.3d.tsx> --out focus-bench.json
import { writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import net from "node:net";
import { resolve } from "node:path";
import { loadavg } from "node:os";
import type { Feature } from "@commandagi/3d-core/types";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { useStore } from "@commandagi/app-3d-design/ui/store/document";
import { setThreeDPartHost } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import { benchDocuments } from "./bench-docs.js";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : process.argv[i + 1];
};
const runs = Number(arg("--runs") ?? 10);
const only = arg("--only");
const viaService = process.argv.includes("--service");

/** The 3D service on a port of its own: `observe` over HTTP, its JSON parsed as the page's client parses it. */
async function startService() {
  const port = await new Promise<number>((ok) => {
    const srv = net.createServer().listen(0, "127.0.0.1", () => {
      const a = srv.address() as net.AddressInfo;
      srv.close(() => ok(a.port));
    });
  });
  const token = randomBytes(16).toString("hex");
  const dir = resolve(import.meta.dirname, "..");
  const proc = spawn(process.execPath, [resolve(dir, "node_modules/tsx/dist/cli.mjs"), "src/main.ts"], { cwd: dir, env: { ...process.env, THREED_EVAL_TOKEN: token, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "ignore", "inherit"] });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 600; i++) {
    if ((await fetch(`${url}/healthz`).then((r) => r.text(), () => "")) === "ok") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    proc,
    observe: async (docText: string, params: Record<string, unknown>) => {
      const r = await fetch(`${url}/v1/observe`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ inputs: { doc: docFile(docText) }, params }) });
      return (await r.json()) as { result: { observation: unknown; meshes: Record<string, unknown>[] } };
    },
  };
}
const service = viaService ? await startService() : null;

const s = () => useStore.getState();
const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });
/** The bytes an answer holds: its triangles (base64 text or typed arrays) and its observation's JSON. */
function bytesOf(a: { observation: unknown; meshes: Record<string, unknown>[] }): number {
  let n = JSON.stringify(a.observation).length;
  for (const m of a.meshes) for (const k of ["positions", "normals", "indices", "uv"]) {
    const v = m[k] as string | ArrayBufferView | undefined;
    n += typeof v === "string" ? v.length : (v?.byteLength ?? 0);
  }
  return n;
}
const p = (xs: number[], q: number) => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))]! : NaN;
};

const raf = globalThis.requestAnimationFrame;
globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(0), 0)) as never;
const docs = (await benchDocuments({ office: arg("--office"), router: arg("--router") })).filter((d) => d.size !== "small" && d.name !== "bracket40" && (!only || d.name.includes(only)));
const out: Record<string, unknown>[] = [];
for (const d of docs) {
  const engine = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "bench" });
  const gcs = await createNodePlaneGcs();
  let focused = true;
  let got: { bytes: number; whole: number; cloneMs: number } | null = null;
  const clear = setThreeDPartHost({
    observe: async (docText, digest, _signal, _parts, _placed, ask) => {
      const params = { digest, ...(ask?.revision !== undefined ? { revision: ask.revision } : {}), ...(focused && ask?.focus ? { focus: ask.focus } : {}) };
      const r = service ? { body: await service.observe(docText, params) } : await engine.handle("/v1/observe", { inputs: { doc: docFile(docText) }, params });
      const answer = (r.body as { result: { observation: unknown; meshes: Record<string, unknown>[] } }).result;
      const c0 = performance.now();
      structuredClone(answer);
      got = { bytes: bytesOf(answer), whole: answer.meshes.length, cloneMs: performance.now() - c0 };
      return answer as never;
    },
  });
  useStore.setState({ doc: d.doc, partGeomCache: new Map(), partLoadIssues: {}, kernel: { gcs } as never, kernelStatus: "ready", rebuildResult: null, rebuildFailure: null, rebuilding: false, animPreview: null, past: [], future: [], selectedBody: null });
  const t0 = performance.now();
  await s().rebuildNow();
  const openMs = performance.now() - t0;
  const bodies = s().rebuildResult!.meshes.length;
  const rows: Record<"full" | "focused", { ms: number; bytes: number; whole: number; cloneMs: number }[]> = { full: [], focused: [] };
  for (let i = 0; i < 2 * runs; i++) {
    focused = i % 2 === 1;
    got = null;
    const doc = s().doc;
    const began = performance.now();
    s().commitDoc({ ...doc, features: { ...doc.features, [d.feature]: { ...doc.features[d.feature]!, ...d.patch(i) } as Feature } }, `bench${i}`);
    const end = Date.now() + 120_000;
    while (s().results.acknowledged !== s().results.revision || !got) {
      if (Date.now() > end) throw new Error(`${d.name}: edit ${i} did not land`);
      await new Promise((r) => setTimeout(r, 1));
    }
    const ms = performance.now() - began;
    if (s().rebuildResult!.meshes.length !== bodies) throw new Error(`${d.name}: ${s().rebuildResult!.meshes.length} bodies drawn, not ${bodies}`);
    const g = got as { bytes: number; whole: number; cloneMs: number };
    rows[focused ? "focused" : "full"].push({ ms, bytes: g.bytes, whole: g.whole, cloneMs: g.cloneMs });
  }
  clear();
  const sum = (mode: "full" | "focused") => ({
    exactMs: { p50: p(rows[mode].map((r) => r.ms), 0.5), p95: p(rows[mode].map((r) => r.ms), 0.95) },
    kB: p(rows[mode].map((r) => r.bytes), 0.5) / 1000,
    bodiesSent: p(rows[mode].map((r) => r.whole), 0.5),
    cloneMs: p(rows[mode].map((r) => r.cloneMs), 0.5),
  });
  const row = { executor: service ? "service" : "page engine", name: d.name, edit: d.edit, bodies, openMs, full: sum("full"), focused: sum("focused"), load: loadavg()[0], rows };
  out.push(row);
  console.log(JSON.stringify({ ...row, rows: undefined }));
}
globalThis.requestAnimationFrame = raf;
service?.proc.kill();
const file = arg("--out");
if (file) writeFileSync(file, JSON.stringify({ node: process.version, runs, docs: out }, null, 2));
process.exit(0);
