// The page's 3D kernel: a Web Worker that loads the engine (./engine.ts) once and answers the kernel contract for
// `observe` (packages/appkit/workbench/page-kernel.js posts to it). scripts/workbench/page-kernel.mjs bundles this file
// into dist-apps/kernel/3d/worker.js, beside the two WebAssembly files it loads: occt-wasm.wasm (the same binary as the
// 3D service, kept a separate file that a person can replace: LGPL 2.1 §6) and planegcs.wasm.
//
//   ← { id, path, request }    → { id, status, body }   the engine's answer
//                               → { id, chunk }          a streamed observe's body, before its answer (the answer is
//                                                        the stream's end: eval/src/observe-core.ts `ObserveChunk`)
//   ← { cancel: id }                                    the caller no longer wants it: a request the kernel has not
//                                                        started is answered 499 `cancelled` (the page stops a worker
//                                                        whose every request was cancelled: page-kernel.js)
//                               → { id, absent }         the kernel cannot run here (a refused compile: no WebAssembly
//                                                        SIMD, exceptions or tail calls; a failed download; no memory)
//   ← { spans: n, on? }          → { spansOf: n, drain }  this worker's span ring, taken (`@commandagi/world/spans.js`
//                                                        drain); `on` turns its recorder on or off after the take
//
// The same file runs as a source worker (`name` "kernel-source"): the engine's worker starts a pool of them and each
// builds placed files as sources (`ui/model/sources.ts`), so the shell parts of the exocortex helmet are built at once,
// each large one by three workers (./source-pool.ts, the pool the 3D service runs too). The engine keeps what they built
// in memory and in IndexedDB (./source-cache.ts). A source worker's messages are at `sourceWorkerAnswer`.
import { loadOcct } from "./occ.js";
import { createEngine, type Engine } from "./engine.js";
import { indexedDbFrontierStore } from "./frontier-store.js";
import { indexedDbKeptStore, indexedDbSourceStore, type SourceBuilder } from "./source-cache.js";
import { placedBuildBytes } from "@commandagi/app-3d-design/ui/model/placed-builds";
import { sourcePool, sourceWorkerAnswer } from "./source-pool.js";
import { drain } from "@commandagi/world/spans.js";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { GcsApiImpl } from "@commandagi/gcs-core";
import { GcsWrapper, init_planegcs_module } from "@salusoft89/planegcs";

/** This bundle's build id (`ran.build`): the bundler writes the hash of the bundle and both binaries here. */
const BUILD = "page-kernel-build-unset";

async function load(): Promise<Engine> {
  const at = (name: string) => new URL(`./${name}`, import.meta.url).href;
  const [occt, planegcs] = await Promise.all([
    loadOcct({ wasm: at("occt-wasm.wasm") }),
    init_planegcs_module({ locateFile: (p: string) => (p.endsWith(".wasm") ? at("planegcs.wasm") : p) }) as Promise<{ GcsSystem: new () => unknown }>,
  ]);
  const gcs = new GcsApiImpl(() => new GcsWrapper(new planegcs.GcsSystem() as never));
  const store = typeof indexedDB === "undefined" ? undefined : indexedDbSourceStore();
  // The builds of the 3D documents an assembly places, kept beside the sources (ui/model/placed-builds.ts).
  const placed = typeof indexedDB === "undefined" ? undefined : indexedDbKeptStore(placedBuildBytes);
  // Each document's frontier (ui/model/frontier.ts): what a worker started again continues from, bounded against the
  // browser's quota, the least recently opened document's first out (./frontier-store.ts).
  const frontier = typeof indexedDB === "undefined" ? undefined : indexedDbFrontierStore();
  return createEngine({ occt, gcs, build: BUILD, sources: { pool: pagePool(), ...(store ? { store } : {}) }, ...(placed ? { placed } : {}), ...(frontier ? { frontier } : {}) });
}

const scope = globalThis as unknown as { name?: string; postMessage(m: unknown, transfer?: Transferable[]): void; close(): void; onmessage: ((e: MessageEvent) => void) | null; navigator?: { hardwareConcurrency?: number } };

/** The source workers: one per processor but this one, at most 8 (./source-pool.ts), each this file as a Web Worker. */
function pagePool(): SourceBuilder {
  const size = Math.max(1, Math.min((scope.navigator?.hardwareConcurrency ?? 4) - 1, 8));
  return sourcePool(() => {
    const w = new Worker(new URL(import.meta.url), { type: "module", name: "kernel-source" });
    return {
      post: (m) => w.postMessage(m),
      stop: () => w.terminate(),
      listen(data, failed) {
        w.onmessage = (e: MessageEvent) => data(e.data);
        w.onerror = (e) => {
          e.preventDefault?.();
          failed(e.message ?? "");
        };
      },
    };
  }, size);
}

/** A source worker (./source-pool.ts `sourceWorkerAnswer`): its kernel loaded from the WASM file beside this one. */
function sourceWorker() {
  const kernel = loadOcct({ wasm: new URL("./occt-wasm.wasm", import.meta.url).href }).then((occt) => ({ occt, api: new OccApiImpl(occt) }));
  const answer = sourceWorkerAnswer(kernel, (m) => scope.postMessage(m));
  scope.onmessage = ({ data }: MessageEvent) => void answer(data);
}

let engine: Promise<Engine> | null = null;
/** The requests their callers cancelled, by id, until they are answered. */
const cancelled = new Set<number>();

if (scope.name === "kernel-source") sourceWorker();
else scope.onmessage = async ({ data }: MessageEvent) => {
  if (typeof data?.cancel === "number") return void cancelled.add(data.cancel);
  if (typeof data?.spans === "number") return void scope.postMessage({ spansOf: data.spans, drain: drain("page-kernel", undefined, typeof data.on === "boolean" ? data.on : undefined) });
  const { id, path, request } = data ?? {};
  try {
    engine ??= load();
    const loaded = await engine;
    // Each body of a streamed observe as soon as its rebuild made it final (`params.stream`): posted while the rebuild
    // goes on, so the page draws it before the rest are built.
    const answer = await loaded.handle(path, request ?? null, () => cancelled.has(id), (chunk) => scope.postMessage({ id, chunk }));
    cancelled.delete(id);
    // How much WebAssembly memory the kernel holds now (it never shrinks): the page stops a worker that holds much once
    // it idles (packages/appkit/workbench/page-kernel.js `KEPT_MEMORY_BYTES`).
    scope.postMessage({ id, ...answer, memoryBytes: loaded.stats().memoryBytes });
    // The built document's ready groups, after its answer: the page holds them for the next edit (page-kernel.js).
    if (path === "/v1/observe" && answer.status === 200)
      setTimeout(() => {
        const map = loaded.groupMap();
        if (map) scope.postMessage({ groupsOf: map.doc, groups: map.groups, kinds: map.kinds });
      }, 0);
    // A trap may have damaged the kernel's heap: this worker ends, and the page starts another for the next call.
    if (answer.body.restart) scope.close();
  } catch (e) {
    scope.postMessage({ id, absent: `the page cannot run the 3D kernel: ${String((e as Error)?.message || e)}` });
    scope.close();
  }
};
