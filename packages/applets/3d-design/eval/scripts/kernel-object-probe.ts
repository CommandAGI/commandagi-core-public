// The 3D kernel's Durable Object (src/kernel-object.ts) under workerd, over the corpus: every `.3d.tsx` in working/
// (outside asset folders), or the files named. Each document gets a workerd of its own (Miniflare, from the api
// worker's devDependencies) running the Worker as scripts/workbench/cad-kernel-worker.mjs builds it, and one object
// named by the text's content id. One JSON line per document:
//
//   features, textBytes                what the placement rule can read before a rebuild
//   loadCpuMs, loadMs                  the kernel's instantiate in the object (CPU of the workerd process, and wall)
//   observeCpuMs, observeMs, status    the first observe (bodies, build, failures: what it answered)
//   occtMiB, gcsMiB                    the two WebAssembly memories after it (they only grow: the peak)
//   jsHeapMiB, jsHeapTotalMiB          the isolate's JavaScript heap then, used and reserved, the answer held (the
//                                      inspector's Runtime.getHeapUsage; workerd's inspector runs no forced collection)
//   keptCpuMs, keptMs, kept, built     the same request again: the kept answer (kept 1, built 1), or a rebuild by an
//                                      object that lost its state (kept 0)
//   rssMiB, rssPeakMiB                 the workerd process (its baseline, compiled code and all isolates included)
//   isolateMiB, fits                   occt + gcs + the reserved JS heap, and whether it is under 128 MB read as 10^6 bytes
//
// workerd does not enforce Cloudflare's 128 MB, so the probe applies it. CPU is read from /proc (10 ms ticks).
//
//   npx tsx scripts/kernel-object-probe.ts [--out FILE.jsonl] [--max-mib N] [--verbose] [PATH.3d.tsx …]
//
// --max-mib: the kernel's maximum memory in the bundle (default: the bundler's MAX_MIB). Run it as high as 4096 to
// measure what a document needs, then at the shipped value to see the object refuse what does not fit.
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { serializeDocument } from "@commandagi/3d-core/io";
import { deserializeDocument } from "@commandagi/3d-core/io";
import { readThreeD } from "./read-code.js";
import { bundleCadKernelWorker } from "../../../../../scripts/workbench/cad-kernel-worker.mjs";

const repo = fileURLToPath(new URL("../../../../../", import.meta.url));
/** The part of Miniflare this probe uses (Miniflare is the api worker's devDependency, not this service's). */
type DurableStub = { fetch(url: string, init?: never): Promise<{ status: number; text(): Promise<string> }> };
type MiniflareLike = {
  ready: Promise<unknown>;
  getDurableObjectNamespace(name: string): Promise<{ get(id: unknown): DurableStub; idFromName(name: string): unknown }>;
  dispose(): Promise<void>;
};
const { Miniflare } = createRequire(join(repo, "deployments/platform/cloudflare/api-worker/package.json"))("miniflare") as {
  Miniflare: new (options: Record<string, unknown>) => MiniflareLike;
};
const LIMIT = 128e6;
const MiB = (n: number) => Math.round((n / 2 ** 20) * 10) / 10;

function corpus(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== "assets" && !name.endsWith(".assets") && name !== "node_modules") walk(path);
      } else if (name.endsWith(".3d.tsx")) out.push(path);
    }
  };
  // The shipped trees and the folders of CommandAGI's Drives this repository tracks (.gitignore).
  for (const top of ["working/home+user-commandagi+global", "working/home+user-commandagi+examples", "working/home+org-commandagi+hardware", "working/home+user-commandagi+templates", "working/home+org-commandagi+Demos"]) walk(join(repo, top));
  return out.sort();
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });

/** The workerd processes this process started. */
function workerd(): number[] {
  return readdirSync("/proc")
    .filter((d) => /^\d+$/.test(d))
    .filter((d) => {
      try {
        const stat = readFileSync(`/proc/${d}/stat`, "utf8");
        const after = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        return stat.includes("(workerd)") && Number(after[1]) === process.pid;
      } catch {
        return false;
      }
    })
    .map(Number);
}
const cpuMs = (pid: number) => {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return (Number(f[11]) + Number(f[12])) * 10;
};
const status = (pid: number, key: string) => Number(new RegExp(`${key}:\\s+(\\d+) kB`).exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) * 1024;

/** The JavaScript heap of the worker's isolate, used and reserved (the V8 inspector of workerd). */
async function jsHeap(port: number): Promise<{ used: number; total: number } | null> {
  const within = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the inspector did not answer in 10 s")), 10_000).unref())]);
  return within(heapUsage(port)).catch((e) => {
    if (verbose) console.error(`  inspector: ${(e as Error).message}`);
    return null;
  });
}

async function heapUsage(port: number): Promise<{ used: number; total: number } | null> {
  {
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { webSocketDebuggerUrl?: string; title?: string }[];
    if (verbose) console.error(`  inspector targets: ${JSON.stringify(targets).slice(0, 400)}`);
    const url = targets.find((t) => t.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
    if (!url) return null;
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
    let n = 0;
    const call = (method: string) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const id = ++n;
        const on = (e: MessageEvent) => {
          const m = JSON.parse(String(e.data));
          if (m.id === id) {
            ws.removeEventListener("message", on);
            resolve(m.result ?? {});
          }
        };
        ws.addEventListener("message", on);
        ws.send(JSON.stringify({ id, method }));
      });
    // workerd's inspector does not answer HeapProfiler.collectGarbage, so the heap is read as it is.
    const usage = await call("Runtime.getHeapUsage");
    ws.close();
    if (verbose) console.error(`  heap usage: ${JSON.stringify(usage)}`);
    return typeof usage.usedSize === "number" && typeof usage.totalSize === "number" ? { used: usage.usedSize, total: usage.totalSize } : null;
  }
}

async function probe(path: string, dir: string) {
  const docText = serializeDocument(await readThreeD(path));
  const doc = deserializeDocument(docText);
  const bytes = new TextEncoder().encode(docText);
  const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const request = JSON.stringify({ inputs: { doc: { id, bytes: Buffer.from(bytes).toString("base64") } }, params: { digest: "probe" } });
  const inspectorPort = await freePort();
  const mf = new Miniflare({
    modules: true,
    scriptPath: join(dir, "index.js"),
    modulesRoot: dir,
    modulesRules: [{ type: "CompiledWasm", include: ["**/*.wasm"] }],
    compatibilityDate: "2026-05-01",
    durableObjects: { CAD_KERNEL: "CadKernel" },
    inspectorPort,
  });
  try {
    await mf.ready;
    const pid = workerd()[0];
    if (!pid) throw new Error("no workerd process of this probe");
    const ns = await mf.getDurableObjectNamespace("CAD_KERNEL");
    const stub = ns.get(ns.idFromName(id));
    const timed = async (url: string, init?: RequestInit) => {
      const c = cpuMs(pid), t = performance.now();
      if (verbose) console.error(`  ${init?.method ?? "GET"} ${url}`);
      const r = await stub.fetch(url, init as never);
      const text = await r.text();
      if (verbose) console.error(`  → ${r.status} in ${Math.round(performance.now() - t)} ms`);
      return { status: r.status, text, cpu: cpuMs(pid) - c, ms: Math.round(performance.now() - t) };
    };
    await timed("https://cad/stats");
    const rssMiB = MiB(status(pid, "VmRSS"));
    const load = await timed("https://cad/stats?load");
    type Stats = { memoryBytes?: number; gcsMemoryBytes?: number; shapes?: number; built: number; kept: number; loads: number; over: string | null };
    const first = await timed("https://cad/v1/observe", { method: "POST", body: request, headers: { "content-type": "application/json" } });
    // Memory right after the first answer, before anything else runs (the answer is held for the next request).
    const stats = JSON.parse((await timed("https://cad/stats")).text) as Stats;
    const heap = await jsHeap(inspectorPort);
    const again = await timed("https://cad/v1/observe", { method: "POST", body: request, headers: { "content-type": "application/json" } });
    const after = JSON.parse((await timed("https://cad/stats")).text) as Stats;
    const body = JSON.parse(first.text) as { result?: { observation?: { bodies?: unknown[]; status?: string; failures?: unknown[] } }; error?: string; reason?: string };
    const isolate = (stats.memoryBytes ?? 0) + (stats.gcsMemoryBytes ?? 0) + (heap?.total ?? 0);
    return {
      document: relative(repo, path),
      features: Object.keys(doc.features ?? {}).length,
      textBytes: bytes.length,
      loadCpuMs: load.cpu,
      loadMs: load.ms,
      status: first.status,
      ...(first.status === 200
        ? { bodies: body.result?.observation?.bodies?.length ?? 0, build: body.result?.observation?.status, failures: JSON.stringify(body.result?.observation?.failures ?? []).slice(0, 300) }
        : { error: body.reason ?? body.error }),
      observeCpuMs: first.cpu,
      observeMs: first.ms,
      answerBytes: first.text.length,
      // The same request again: from the kept answer (kept 1, built 1), or rebuilt by an object that lost its state.
      keptCpuMs: again.cpu,
      keptMs: again.ms,
      againStatus: again.status,
      kept: after.kept,
      built: after.built,
      loads: after.loads,
      occtMiB: MiB(stats.memoryBytes ?? 0),
      gcsMiB: MiB(stats.gcsMemoryBytes ?? 0),
      jsHeapMiB: heap ? MiB(heap.used) : null,
      jsHeapTotalMiB: heap ? MiB(heap.total) : null,
      shapes: stats.shapes,
      rssMiB,
      rssPeakMiB: MiB(status(pid, "VmHWM")),
      isolateMiB: MiB(isolate),
      fits: heap === null ? null : isolate < LIMIT,
      over: after.over,
    };
  } finally {
    await mf.dispose();
  }
}

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const out = flag("--out");
const maxMiB = flag("--max-mib");
const verbose = args.includes("--verbose");
const paths = args.filter((a) => a.endsWith(".3d.tsx"));
const dir = mkdtempSync(join(tmpdir(), "cad-kernel-probe-"));
try {
  const built = await bundleCadKernelWorker({ out: dir, ...(maxMiB ? { maxMiB: Number(maxMiB) } : {}), log: (line: string) => console.error(line) });
  if (!built) process.exit(1);
  if (out) writeFileSync(out, "");
  for (const path of paths.length ? paths : corpus()) {
    let line: string;
    try {
      line = JSON.stringify({ ...(await probe(path, dir)), kernelBuild: built.build, maxMiB: built.maxMiB });
    } catch (error) {
      line = JSON.stringify({ document: relative(repo, path), error: String((error as Error).stack ?? error) });
    }
    console.log(line);
    if (out) appendFileSync(out, line + "\n");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
