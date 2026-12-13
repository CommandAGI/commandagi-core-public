// The 3D service's source workers: the page's pool (./source-pool.ts) over worker_threads, so the placed files of an
// assembly the service rebuilds (a plan's roll-up of the exocortex helmet: 122 STEP files) are built at once, each in a
// kernel of its own, and not one after the other in the service's one kernel (./rebuilds.ts).
//
// This module is also each worker's entry. Run by tsx (a checkout, the image) a worker loads this file; in the staged
// service (scripts/workbench/threed-service.mjs), which is one bundled file, it loads `source-worker.mjs`, this module
// bundled alone beside `main.mjs`, so a worker never starts the service's server.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { loadOcct } from "./occ.js";
import { sourcePool, sourceWorkerAnswer, SPLIT_BYTES } from "./source-pool.js";
import type { SourceBuilder } from "./source-cache.js";

const ROLE = "commandagi-kernel-source";
const ENTRY = import.meta.url.endsWith(".ts") ? new URL(import.meta.url) : new URL("./source-worker.mjs", import.meta.url);

/**
 * `size` workers: one per processor but this one, at most 8, as the page. A worker idle for `idleMs` ends and frees its
 * kernel. A worker keeps the process alive only while it builds.
 */
export function serviceSourcePool({ size = Math.max(1, Math.min(availableParallelism() - 1, 8)), splitBytes = SPLIT_BYTES, idleMs = 60_000 } = {}): SourceBuilder {
  return sourcePool(() => {
    const w = new Worker(ENTRY, { workerData: { role: ROLE } });
    return {
      post: (m) => w.postMessage(m),
      stop: () => void w.terminate(),
      busy: (holding) => (holding ? w.ref() : w.unref()),
      listen(data, failed) {
        w.on("message", data);
        w.on("error", (e) => failed(e.message));
        w.on("exit", (code) => failed(`exited with ${code}`));
        // After the listeners (a `message` listener refs the worker's port again): no job yet.
        w.unref();
      },
    };
  }, size, { splitBytes, idleMs });
}

if (!isMainThread && (workerData as { role?: string } | null)?.role === ROLE) {
  const kernel = loadOcct().then((occt) => ({ occt, api: new OccApiImpl(occt) }));
  const answer = sourceWorkerAnswer(kernel, (m) => parentPort!.postMessage(m));
  parentPort!.on("message", (m) => void answer(m));
}
