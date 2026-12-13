// The flow kernel's cloud place: OpenFOAM in this container, behind the kernel contract
// (packages/domain/world/kernels.js, docs/local-platform.md § kernels). In the engineering worker's FlowSolver it runs
// behind the job door (jobs.py: JOB_SERVE starts this, JOB_FORWARD posts a call's request here); it also runs on its
// own with `docker run … node /app/main.mjs`.
//
//   POST /v1/solve  { inputs: { <patch name>: { id, bytes } }, params: { patches: [{ name, role, velocity?, area? }],
//                     nu, bounds, inside, cells, levels?, iterations?, wallModel?, part? } }
//     → { outputs: { field (field.json), log-<k>x (the end of each level's solver log) }, result: { levels, checks },
//         ran: { kernel: "flow", build } }
//   GET  /v1/health → { kernel: "flow", build }
//   GET  /healthz   → "ok" ("no-openfoam" when the solver is missing from the image)
//
// The SAME case writer, checks and transport as this computer's flow kernel (packages/runtime/local-host/flow.mjs):
// the only difference is where the solver runs — here, in this container's own OpenFOAM, instead of a container this
// computer starts. The evidence is the credibility checks of packages/domain/world/flow.js, never the solver's
// "converged" message. A case whose memory estimate passes FLOW_MAX_BYTES (the instance's, less the system's) is
// refused with the estimate before it is written.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ductStudy, flowTransport, runCaseHere } from "./packages/runtime/local-host/flow.mjs";

const PORT = Number(process.env.PORT || 8093);
/** The api's door bounds a request at the same size (routes/flow.ts): each patch's STL as base64. */
const MAX_BODY = 64 * 1024 * 1024;
const MAX_BYTES = Number(process.env.FLOW_MAX_BYTES) || null;
const OPENFOAM = existsSync("/usr/lib/openfoam");

/** This build: a hash of the service and the case writer, and the solver version. The same build, the same answer. */
function buildId() {
  const h = createHash("sha256");
  for (const f of ["main.mjs", "packages/runtime/local-host/flow.mjs", "packages/domain/world/flow.js"])
    h.update(f).update(readFileSync(new URL(f, import.meta.url)));
  return `sha256:${h.digest("hex").slice(0, 16)}`;
}
const BUILD = buildId();

const transport = flowTransport({
  solve: (o) => ductStudy({ ...o, run: runCaseHere }),
  unavailable: () => null,
  build: BUILD,
  maxBytes: MAX_BYTES,
  log: (line) => console.error(`[flow] ${line}`),
});

const answer = (res, status, body, type = "application/json") => {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(text) });
  res.end(text);
};

/** The contract's answer with each output's bytes as base64 (the wire form, packages/runtime/local-host/kernel-service.mjs). */
const wire = (body) => ({
  ...body,
  outputs: Object.fromEntries(Object.entries(body.outputs ?? {}).map(([name, o]) => [name, Buffer.from(o.bytes ?? o).toString("base64")])),
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://flow");
  if (req.method === "GET" && url.pathname === "/healthz") return answer(res, OPENFOAM ? 200 : 503, OPENFOAM ? "ok" : "no-openfoam", "text/plain");
  if (req.method === "GET" && url.pathname === "/v1/health") return answer(res, 200, { kernel: "flow", build: BUILD });
  if (req.method !== "POST" || url.pathname !== "/v1/solve") return answer(res, 404, { error: `the flow kernel has no ${req.method} ${url.pathname}` });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return answer(res, 413, { error: `the request is over ${MAX_BODY} bytes` });
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return answer(res, 400, { error: "the request is not JSON" });
  }
  let out;
  try {
    out = await transport("/v1/solve", body);
  } catch (e) {
    // The transport is absent only where the engine is missing: say so as the contract's 503.
    return answer(res, e?.absent ? 503 : 500, { error: e?.absent ? "kernel_unavailable" : "solve_failed", reason: e.message });
  }
  return answer(res, out.status, wire(out.body));
});

server.listen(PORT, () => console.error(`flow listening on ${PORT} (${BUILD}${OPENFOAM ? "" : ", no OpenFOAM"})`));
