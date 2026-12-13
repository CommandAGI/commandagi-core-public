// The page's 3D kernel in a Node worker thread, as ../src/engine-worker.ts runs it in the page: the engine on the same
// occt-wasm binary as the service, a PlaneGCS backend, and one answer per request. A test outside this package starts
// it with this package's tsconfig (TSX_TSCONFIG_PATH: its `paths`), e.g. src/study/arm-design-sweep.test.ts.
//
//   ← { id, path, request }    → { id, status, body }
import { parentPort } from "node:worker_threads";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { createEngine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";

const engine = createEngine({ occt: await loadOcct(), gcs: await createNodePlaneGcs(), build: "test" });
parentPort!.on("message", async ({ id, path, request }: { id: number; path: string; request: unknown }) => {
  const { status, body } = await engine.handle(path, request);
  parentPort!.postMessage({ id, status, body });
});
parentPort!.postMessage({ ready: true });
