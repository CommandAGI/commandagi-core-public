// A page worker in a Node worker thread, for the tests and measurements of packages/appkit/workbench/page-kernel.js
// (./page-workers.ts): the page's engine (src/engine.ts) with the real kernel, answering the messages src/engine-worker.ts
// answers in a browser (`{ id, path, request }`, `{ cancel }`; `{ id, chunk }` and `{ id, status, body, memoryBytes }`
// back). No IndexedDB here, so no kept builds and no stored frontier.
import { parentPort } from "node:worker_threads";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const engine = (async () => createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "page-workers" }))();
const cancelled = new Set<number>();
parentPort!.on("message", async (data: { id?: number; path?: string; request?: unknown; cancel?: number }) => {
  if (typeof data.cancel === "number") return void cancelled.add(data.cancel);
  const { id, path, request } = data;
  const e = await engine;
  const answer = await e.handle(path!, request ?? null, () => cancelled.has(id!), (chunk) => parentPort!.postMessage({ id, chunk }));
  cancelled.delete(id!);
  parentPort!.postMessage({ id, ...answer, memoryBytes: e.stats().memoryBytes });
  if (path === "/v1/observe" && answer.status === 200)
    setTimeout(() => {
      const map = e.groupMap();
      if (map) parentPort!.postMessage({ groupsOf: map.doc, groups: map.groups, kinds: map.kinds });
    }, 0);
});
