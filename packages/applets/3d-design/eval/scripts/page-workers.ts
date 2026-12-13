// The page's kernel (packages/appkit/workbench/page-kernel.js) on real kernels: each of its Web Workers is a Node worker
// thread running the page's engine (./page-worker-thread.ts). What `scope` page-kernel.js takes, as a page gives it.
import { Worker as ThreadWorker } from "node:worker_threads";
import { resolve } from "node:path";

const THREAD = resolve(import.meta.dirname, "page-worker-thread.ts");

export function threadScope() {
  const threads: ThreadWorker[] = [];
  class Worker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message?: string; preventDefault?: () => void }) => void) | null = null;
    private readonly t: ThreadWorker;
    constructor() {
      this.t = new ThreadWorker(THREAD, { execArgv: ["--import", "tsx"] });
      threads.push(this.t);
      this.t.on("message", (data) => this.onmessage?.({ data }));
      this.t.on("error", (e) => this.onerror?.({ message: e.message }));
    }
    postMessage(m: unknown) {
      this.t.postMessage(m);
    }
    terminate() {
      void this.t.terminate();
    }
  }
  return {
    scope: { Worker, WebAssembly: { validate: () => true }, navigator: { hardwareConcurrency: 8 } },
    /** Stop every thread this scope started. */
    stop: () => Promise.all(threads.map((t) => t.terminate())),
    threads,
  };
}
