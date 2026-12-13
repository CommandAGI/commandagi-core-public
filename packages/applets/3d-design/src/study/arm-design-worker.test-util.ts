// The study mode's sweep worker (./arm-design-worker.ts) as a Node worker thread, for ./arm-design-sweep.test.ts: the
// same serving over the thread's port, with the bundle's Rapier (dist-apps/sim/rapier.js, which the page's worker
// imports by URL and the command line loads through local-host/sim-rapier.mjs).
import { parentPort } from "node:worker_threads";
import { serveArmDesignSweep, type FromWorker, type SweepPort, type ToWorker } from "./arm-design-sweep";

const { simRapier } = (await import(new URL("../../../../runtime/local-host/sim-rapier.mjs", import.meta.url).href)) as { simRapier(): Promise<unknown> };
const port = parentPort!;
const served: SweepPort<ToWorker, FromWorker> = {
  postMessage: (m) => port.postMessage(m),
  get onmessage(): ((e: { data: ToWorker }) => void) | null {
    return null;
  },
  set onmessage(f: ((e: { data: ToWorker }) => void) | null) {
    port.removeAllListeners("message");
    if (f) port.on("message", (data: ToWorker) => f({ data }));
  },
};
serveArmDesignSweep(served, simRapier);
