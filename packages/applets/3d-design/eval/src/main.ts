// 3d-design-eval HTTP service. POST /eval { step } → a STEP file as a GLB;
// POST /v1/<op>, GET /v1/health → the kernel contract (docs/local-platform.md § kernels): eval, observe, export, measure,
// interference, check, drawing, tessellate, edges, sheet, bom, dfm, faces, surfaces, sim;
//
// A BUILD THAT IS NOT WHOLE NEVER ANSWERS AS A CLEAN SUCCESS (`@commandagi/3d-core/build-status`). What a person looks
// at and repairs (/v1/observe, /v1/eval, /materialize, /sim) answers 200 with `status: "failed"` and `failures`, the list of
// what was not made. What leaves as an artifact or a measurement (the contract's ops but observe) is refused: 422
// `{ error: "build_failed", reason, failures }`.
// POST /materialize { docText } → what the stage plan ROUTED to, as bytes; POST /sim { docText, phase? }
// → the SimSpec a backend sim boots from; POST /optimize; GET /healthz.
// CPU-bursty: one OCCT rebuild per document text (./rebuilds.ts keeps the last ones, so the operations asked about
// one document at one instance share its rebuild). The kernel is loaded at boot so the first request does not pay
// the ~0.9 s OCCT load.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { evalThreeD, evalStep } from "./eval.js";
import { materializeDoc, registerCadTransforms } from "./materialize.js";
import { observeSession, observeStream, observeThreeD } from "./observe.js";
import { observeBuild, observeResult, type ObserveChunk, type ObservedBody } from "./observe-core.js";
import { drain, spans } from "@commandagi/world/spans.js";
import { processTreeRss } from "./process-memory.js";
import { exportDocument, measure, drawingView, tessellateAt, edgeRefs, interferenceReport, drawingSheet, billOfMaterialsOf, dfmReport, designCheckReport, facesOf, surfacesOf, choicesOf } from "./kernel-ops.js";
import { BuildFailedError, buildStatus } from "@commandagi/3d-core/build-status";
import { handleOptimize } from "./optimize-http.js";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { simSpecFromDoc, runSimHeadless } from "./sim.js";
import { getKernel, kernelResets, kernelTrap, resetKernel } from "./kernel.js";
import { featureCache, holdingRequest, rebuildCounts } from "./rebuilds.js";
import { PartRefused, partReads, resolvePartsByAddress } from "./parts-by-address.js";
import {
  importBlend,
  blenderCapability,
  BlenderSandboxUnavailable,
  BlenderImportRefused,
} from "./blender.js";
import { serializeDocument } from "@commandagi/3d-core/io";
import { pythonSdkOf, runCodeHeadless } from "@commandagi/code-headless";
import { compileRust } from "@commandagi/rust-compile";
import { layoutFilesApart } from "@commandagi/circuit-tools";
import { rustOptions, rustSandbox } from "./rust.js";
import { rebuildDocument } from "./rebuilds.js";
import { createSessions, type SessionClient } from "./session.js";
import { isLogEntry, type ClientMessage, type LogEntry, type Reply } from "@commandagi/app-3d-design/ui/model/session-protocol";
import { acceptSocket } from "@commandagi/websocket";

const PORT = Number(process.env.PORT || process.env.CAD_EVAL_PORT || 8091);
// A request carries the document and every file it places (`parts`), and a placed STEP part is megabytes: the LabRat
// bench (seed …/worlds/workstation/cad/LabRat.3d.tsx) places 38 MB of them. The cloud places bound a request lower, so
// a caller there names each such file by its address and this service reads it (./parts-by-address.ts; docs/formats.md
// § a 3D document as it is built).
const MAX_BODY = 64 * 1024 * 1024;
/** The longest a board's layout job runs here: the api worker asks at most 12 minutes of layout (its layout-jobs.ts). */
const LAYOUT_JOB_MS = 14 * 60_000;
/** The longest a poll of a layout job is held open: well under the ~100 s a proxy waits for an answer. */
const LAYOUT_WAIT_MAX_S = 60;
/** How long an ended layout job's answer is kept for a read. */
const LAYOUT_KEEP_MS = 15 * 60_000;
type LayoutJobHere = { ended: { status: number; body: Record<string, unknown> } | null; waiting: Set<() => void> };
/** The layout jobs this process runs and has run, by id (POST /eda/layout). */
const layoutJobs = new Map<string, LayoutJobHere>();
// REQUIRED shared-secret guard. Every route except the health (`/healthz`, `/`) demands `Authorization: Bearer <token>`.
//
// The bearer is what says the caller is ours: on the platform the container's Durable Object starts this process with
// a random `THREED_EVAL_TOKEN` and sends it with each request (engineering-worker/src/tools.ts; docs/deploy.md § the 3D
// design service); the local host does the same for its own service. Refuse to boot without it rather than serving
// open: a CAD kernel that accepts anonymous 8 MB documents is a different service.
const TOKEN = process.env.THREED_EVAL_TOKEN || "";
if (!TOKEN) {
  console.error(
    "3d-design-eval: THREED_EVAL_TOKEN is not set. Refusing to start: every route here accepts an " +
      "8MB document and runs a 62MB OCCT kernel on it, and this process is reachable from the " +
      "public internet. Set THREED_EVAL_TOKEN (the API worker sends the same value).",
  );
  process.exit(1);
}

/**
 * Constant-time bearer check. Answers true when the request may proceed, and has ALREADY written the
 * 401 when it may not — so a route that forgets to return after calling this fails closed on the
 * status line rather than serving the body anonymously.
 */
function authorized(
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
): boolean {
  const got = req.headers.authorization ?? "";
  const want = `Bearer ${TOKEN}`;
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  // timingSafeEqual throws on a length mismatch, which would itself leak length — compare a fixed
  // digest instead so every wrong token costs the same.
  const ok =
    a.length === b.length &&
    timingSafeEqual(
      createHash("sha256").update(a).digest(),
      createHash("sha256").update(b).digest(),
    );
  if (!ok) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
  }
  return ok;
}

// Declare what this tier can COMPUTE, once, at boot. A `materialize` node's `tessellate` marker becomes
// bytes here and deliberately nowhere in the browser — that is the whole point of moving OCCT.
registerCadTransforms();

let ready = false;
getKernel()
  .then(() => {
    ready = true;
    console.log("3d-design-eval: kernel warm, ready");
  })
  .catch((e) => console.error("3d-design-eval: kernel warmup failed", e));

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        // Read on and keep nothing, so the caller gets the refusal: a socket closed mid-request says only ECONNRESET.
        reject(new Error(`the request is over ${MAX_BODY / 2 ** 20} MiB, the most this service reads: send each placed file by its address (partsFrom, ./parts-by-address.ts)`));
        req.removeAllListeners("data");
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * This build, as a caller keeps a result by (`ran.build`): the source build the local host names for a checkout's
 * service (THREED_BUILD, local-host/threed-build.mjs), else the `BUILD` file a release or a staging wrote (the same
 * source build; a Docker build outside a release writes a hash of its source and vendored engine), else the sha256 of
 * the file this process runs. Two places that name one build run one source, so they give one verdict.
 */
const BUILD = (() => {
  if (process.env.THREED_BUILD) return process.env.THREED_BUILD;
  try {
    return readFileSync("BUILD", "utf8").trim();
  } catch {
    return `sha256:${createHash("sha256").update(readFileSync(process.argv[1] ?? "")).digest("hex").slice(0, 16)}`;
  }
})();
/** Where this process runs, as it was told: the cloud's images say `cloud`; a service started on a computer is `local`. */
const PLACE = process.env.KERNEL_PLACE === "cloud" ? "cloud" : "local";
/** Requests whose caller had gone before their build started, so none ran (`/v1/health` `cancelled`). */
let cancelledRequests = 0;

type Op = (docText: string, params: Record<string, unknown>) => Promise<{ result: unknown; outputs?: Record<string, { id: string; bytes: string }> }>;
const fileOf = (bytes: Buffer) => ({ id: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.toString("base64") });
const OPS: Record<string, Op> = {
  // `materials`: the rows of the caller's own materials tables, nearest first (a body's mass is its volume × the
  // density of its engineering material; the shipped table is read after these). `parts`: the files an assembly places.
  observe: async (docText, p): ReturnType<Op> => {
    // `meshes: false`: the observation without triangles (no `meshes`, no GLB), for a caller that draws nothing.
    // `origins: true`: each face names the feature that made it (`madeBy`), for a semantic diff.
    // `focus: [body or feature id …]`: only those bodies observed whole and meshed, the others their box and mass
    // (ui/model/focus.ts). `revision`: the caller's, echoed on the observation (`DocumentObservation.revision`).
    const focus = Array.isArray(p.focus) ? new Set(p.focus.filter((x): x is string => typeof x === "string")) : undefined;
    const out = await observeThreeD(docText, typeof p.digest === "string" ? p.digest : "", {}, Array.isArray(p.materials) ? p.materials : [], p.parts as never, { meshes: p.meshes !== false, origins: p.origins === true, instances: p.instances === true && p.form !== "binary", ...(focus ? { focus } : {}), ...(typeof p.revision === "number" ? { revision: p.revision } : {}) });
    // `form: "binary"`: the answer as one compact build (./observe-core.ts observeBuild), for a share's door.
    if (p.form === "binary") return observeBuild(out);
    return {
      result: observeResult(out),
      ...(p.glb === true ? { outputs: { glb: fileOf(out.glb) } } : {}),
    };
  },
  // The build and its exact measure (bbox, volume) per body; `params.glb: true` adds the build as a GLB (`outputs.glb`).
  // `parts`: the files an assembly places. A build that is not whole answers with `status: "failed"` and `failures`.
  eval: async (docText, p) => {
    const out = await evalThreeD(docText, p.parts as never);
    return {
      result: { measure: out.measure, bodies: out.bodies, meshTris: out.meshTris, errors: out.errors, status: buildStatus(out.failures), failures: out.failures },
      ...(p.glb === true ? { outputs: { glb: fileOf(out.glb) } } : {}),
    };
  },
  // Exact CAD interchange — the one place a mesh is categorically not a substitute, because STEP and IGES carry the
  // analytic surfaces a downstream CAM or FEA tool will treat as the real thing.
  export: async (docText, p) => ({ result: await exportDocument({ ...p, docText } as never) }),
  // The measurements `payloadOcc` refuses rather than approximating: a face's stored centre is not its nearest point.
  measure: async (docText, p) => ({ result: await measure({ ...p, docText } as never) }),
  // Which bodies occupy the same space, and which are nearer than a clearance: every pair, in one build.
  interference: async (docText, p) => ({ result: await interferenceReport({ ...p, docText } as never) }),
  // The checks the document declares (`<check>`), with its accepts and permits applied: the findings and a status each.
  // `devices`: the process block of each device definition a manufacturability check names, by its ref.
  check: async (docText, p) => ({ result: await designCheckReport({ ...p, docText } as never) }),
  // Hidden-line removal needs the exact surfaces to know what occludes what.
  drawing: async (docText, p) => ({ result: { projection: await drawingView({ ...p, docText } as never) } }),
  // A DIFFERENT tessellation from the one the client already holds — an export at a chosen quality.
  tessellate: async (docText, p) => ({ result: { bodies: await tessellateAt({ ...p, docText } as never) } }),
  // The refs of every edge of every body, for an operation over all of them run without the editor.
  edges: async (docText, p) => ({ result: { edges: await edgeRefs({ ...p, docText } as never) } }),
  // An engineering drawing sheet the document declares (`<sheet>`), as SVG, DXF or PDF, drawn from this rebuild.
  sheet: async (docText, p) => ({ result: await drawingSheet({ ...p, docText } as never) }),
  // The bill of materials: the document's parts with their engineering data and their mass.
  bom: async (docText, p) => ({ result: await billOfMaterialsOf({ ...p, docText } as never) }),
  // Manufacturability checks of the bodies on a device's declared process limits (print or mill), faces named.
  dfm: async (docText, p) => ({ result: await dfmReport({ ...p, docText } as never) }),
  // The B-rep faces each face pick finds (a study's fixtures and loads): what the study mode draws and the fea kernel meshes.
  faces: async (docText, p) => ({ result: await facesOf({ ...p, docText } as never) }),
  // What each face or edge target of a feature chooses now, and the query a pick becomes (the editor's selector editor).
  choices: async (docText, p) => ({ result: await choicesOf({ ...p, docText } as never) }),
  // A flow study's surfaces: the fluid body's closed surface as inlet, outlet and walls STL (metres), its block and a point inside.
  surfaces: async (docText, p) => ({ result: await surfacesOf({ ...p, docText } as never) }),
  // The document compiled to the scene a simulation steps (./sim.ts simSpecFromDoc): its built bodies, its declared
  // scene and the scenes its placed files bring, as the editor compiles it. A run of a design on a computer's host
  // steps this (local-host/design-build.mjs). A build that is not whole is refused, since a scene without a floor
  // would let what stands on it fall: `phase` is edit, animation or simulation (default).
  sim: async (docText, p) => {
    const out = await simSpecFromDoc(docText, p.phase === "edit" || p.phase === "animation" ? p.phase : "simulation", p.parts as never);
    if (out.failures.length) throw new BuildFailedError(out.failures);
    return { result: { scene: out.spec, bodies: out.bodies, unmapped: out.unmapped } };
  },
};

// THE DOCUMENT SESSIONS (./session.ts; docs/local-platform.md § kernels, the document session): a document kept open
// across edits, its builds streamed body by body. Over a WebSocket (`GET /v1/session`, upgraded) or HTTPS
// (`POST /v1/session`), both with the bearer.
const sessions = createSessions({
  place: PLACE,
  observe: (text, digest, materials, parts, memory, focus, onBody) =>
    holdingRequest(() => observeSession(text, digest, materials, parts, memory as Map<number, ObservedBody>, focus, onBody ? (c) => c.kind === "body" && onBody({ id: c.body.id, observation: c.body, ...(c.mesh ? { mesh: c.mesh } : {}) }) : undefined)),
  warm: (text, parts) => holdingRequest(async () => void (await rebuildDocument(text, parts))),
  read: (text, parts, what, body) =>
    holdingRequest(async () => {
      if (what !== "brep") return (await exportDocument({ docText: text, ...(parts ? { parts } : {}), format: what, ...(body ? { bodies: [body] } : {}) })).content;
      const { kernel, result } = await rebuildDocument(text, parts);
      const found = result.bodies.find((b) => b.id === body);
      if (!found) throw new Error(`revision has no body "${body}"`);
      const occ = kernel.occ as unknown as { brepAlone?(h: unknown): string; exportBREP?(h: unknown): string | null };
      return occ.brepAlone?.(found.shape) ?? occ.exportBREP?.(found.shape) ?? "";
    }),
});
/** The longest an HTTPS session request is held open for new log entries (ms): under a proxy's ~100 s. */
const SESSION_WAIT_MAX_MS = 25_000;

const server = createServer(async (req, res) => {
  const url = req.url || "/";
  if (req.method === "GET" && (url === "/healthz" || url === "/")) {
    // `ok` once the kernel is loaded, `warming` before: the Lambda Web Adapter's readiness check and the Docker
    // HEALTHCHECK read the first word.
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(ready ? "ok" : "warming");
    return;
  }
  await handleRequest(req, res);
});

/**
 * Whether this machine can compile Rust (its sandbox, ./rust.ts). When it cannot, it has written a 503: a capability this
 * place lacks, so the api worker tries the next place (threed-service.ts), where a 422 would end the call.
 */
async function rustSandboxHere(res: import("node:http").ServerResponse): Promise<boolean> {
  const sandbox = await rustSandbox();
  if (sandbox.available) return true;
  res.writeHead(503, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: `the 3D service compiles no Rust on this machine: its sandbox is not available (${sandbox.reason})` }));
  return false;
}

async function handleRequest(
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
): Promise<void> {
  const url = req.url || "/";
  console.log(`${req.method} ${url}`);
  // POST /eval { step } → a STEP file as a GLB: how the eda-eval service renders a board's 3D preview (it makes the
  // STEP and routes it here, so the ONE OCC kernel makes the GLB). A 3D document is built by `/v1/eval`.
  if (req.method === "POST" && url.startsWith("/eval")) {
    if (!authorized(req, res)) return;
    try {
      const { step } = JSON.parse((await readBody(req)) || "{}");
      if (typeof step !== "string" || !step.trim()) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing step (a 3D document is built by POST /v1/eval)" }));
        return;
      }
      const out = await evalStep(step);
      res.writeHead(200, {
        "content-type": "model/gltf-binary",
        "x-cad-bodies": String(out.bodies),
        // The bytes alone cannot say that features are missing from them.
        "x-cad-status": buildStatus(out.failures),
        "x-cad-failures": String(out.failures.length),
      });
      res.end(out.glb);
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }
  if (req.method === "GET" && url === "/capabilities/blender") {
    if (!authorized(req, res)) return;
    const capability = await blenderCapability();
    res.writeHead(capability.available ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify(capability));
    return;
  }
  // A Python or Rust code file, run in the headless code sandbox the local host runs (packages/runtime/local-host/code.mjs:
  // a process of its own, no network, no file writes, killed past its time and memory). A Python file runs under
  // Pyodide; a Rust file is compiled first by the local host's compile (rust.mjs) with this service's setting (./rust.ts:
  // cargo in a sandbox of its own, from the image's built seed), and its module runs with no imports. The api worker
  // asks this for a 3D document's Python or Rust part, or a `.3d.py`/`.3d.rs`, when it checks what a picture or a share
  // link rebuilds (routes/shares.ts): its own sandbox (QuickJS) runs JavaScript only. A TS file runs in the worker.
  if (req.method === "POST" && url === "/code/run") {
    if (!authorized(req, res)) return;
    let pythonRun = false;
    try {
      const { path, source, inputs, files } = JSON.parse(await readBody(req));
      if (typeof path !== "string" || !/\.(py|rs)$/i.test(path) || path.length > 512 || typeof source !== "string")
        throw new Error("only a Python or Rust code file is run here");
      // A Python file's folder, as far as the caller gathered it (its modules and data files by path in the frame of
      // `path`): in the sandbox's memory, its working directory (CORE-05).
      if (files !== undefined && (!files || typeof files !== "object" || Array.isArray(files) || Object.values(files).some((t) => typeof t !== "string")))
        throw new Error("files are { path: text }");
      pythonRun = /\.py$/i.test(path);
      let rust: ReturnType<typeof rustOptions> | undefined;
      if (/\.rs$/i.test(path)) {
        if (!(await rustSandboxHere(res))) return;
        rust = rustOptions();
      }
      const out = await runCodeHeadless({ path, source, inputs: inputs && typeof inputs === "object" ? inputs : {}, ...(pythonRun && files ? { files } : {}) }, rust ? { rust } : {});
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ graph: out.graph, params: out.params, logs: out.logs, ...(out.document ? { document: out.document } : {}) }));
    } catch (e) {
      // A Python file names the SDK it ran on: a file written for a newer SDK fails here on an older one (microfab EDA-15).
      const sdk = pythonRun ? await pythonSdkOf() : null;
      const on = sdk?.version ? `on commandagi ${sdk.version} (the platform's Python SDK): ` : "";
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: (on + String((e as Error)?.message || e)).slice(0, 240 + on.length) }));
    }
    return;
  }
  // A board's layout job (docs/eda-layout.md § where a layout runs). No request here lasts longer than a minute: a
  // proxy in front of a place (Cloudflare's, for the api worker's fetch) ends a request that has no answer in about
  // 100 s, and a layout runs for up to 12 minutes.
  //
  //   POST /eda/layout { board, files: { path: text }, args }  → 202 { job } at once. The layout runs in a process of
  //        its own (the local host's `pcb_layout`, packages/runtime/local-host/circuit-tools.mjs), so this answers
  //        meanwhile. It ends with the layout's own budget, or at LAYOUT_JOB_MS.
  //   GET  /eda/layout/<job>?wait=<s>  → { state: "running" } after at most `wait` s (at most LAYOUT_WAIT_MAX_S), or
  //        the end: 200 { state: "done", result, writes: [{ path, text }] } (what `commandagi layout` gives in a
  //        folder), 422 { state: "failed", error }; 404 when this process has no such job.
  //
  // The job lives in this process only. A poll that reaches another instance, or this one after a restart, is answered
  // 404, and the api worker's job fails and says so: nothing waits on a job that nobody runs. A serverless place gives
  // its instance CPU only while a request runs (Lambda freezes it between invocations; Cloud Run throttles it), so the
  // caller holds each poll open (`wait`) and asks again at once: the layout runs while the poll waits.
  if (req.method === "POST" && url === "/eda/layout") {
    if (!authorized(req, res)) return;
    try {
      const input = JSON.parse(await readBody(req));
      if (!input || typeof input.board !== "string" || !input.files || typeof input.files !== "object") throw new Error("a layout job needs { board, files, args }");
      const id = randomUUID();
      const job: LayoutJobHere = { ended: null, waiting: new Set() };
      layoutJobs.set(id, job);
      void layoutFilesApart(input, { timeoutMs: LAYOUT_JOB_MS }).then((out: { error?: unknown }) => {
        job.ended = out.error ? { status: 422, body: { state: "failed", error: String(out.error).slice(0, 2000) } } : { status: 200, body: { state: "done", ...out } };
        // An ended job is kept for a later read (the caller's poll may be cut off), then forgotten.
        setTimeout(() => layoutJobs.delete(id), LAYOUT_KEEP_MS).unref();
        for (const wake of [...job.waiting]) wake();
      });
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ job: id }));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e).slice(0, 240) }));
    }
    return;
  }
  const layoutPoll = req.method === "GET" ? /^\/eda\/layout\/([0-9a-f-]{36})(?:\?(.*))?$/.exec(url) : null;
  if (layoutPoll) {
    if (!authorized(req, res)) return;
    const job = layoutJobs.get(layoutPoll[1]!);
    if (!job) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "this instance of the 3D design service has no such layout job: it restarted, or the poll reached another instance" }));
      return;
    }
    const wait = Math.min(Math.max(Number(new URLSearchParams(layoutPoll[2] ?? "").get("wait")) || 0, 0), LAYOUT_WAIT_MAX_S);
    if (!job.ended && wait > 0)
      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          job.waiting.delete(wake);
          resolve();
        };
        const timer = setTimeout(wake, wait * 1000);
        job.waiting.add(wake);
        res.on("close", wake);
      });
    const answer = job.ended ?? { status: 200, body: { state: "running" } };
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(JSON.stringify(answer.body));
    return;
  }
  // A Rust file compiled for a page with no local host (the hosted site), which runs the module in its own code
  // sandbox: the same compile, sandbox and seed as /code/run (./rust.ts). → application/wasm, or 422 with why; 503
  // where this machine has no sandbox (the caller tries another place).
  if (req.method === "POST" && url === "/code/rust") {
    if (!authorized(req, res)) return;
    try {
      const { path, source } = JSON.parse(await readBody(req));
      if (typeof path !== "string" || !/\.rs$/i.test(path) || path.length > 512 || typeof source !== "string") throw new Error("only a Rust code file is compiled here");
      if (!(await rustSandboxHere(res))) return;
      const { wasm } = await compileRust({ path, source }, rustOptions());
      res.writeHead(200, { "content-type": "application/wasm", "content-length": String(wasm.length) });
      res.end(wasm);
    } catch (e) {
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e).slice(0, 240) }));
    }
    return;
  }
  if (req.method === "POST" && url === "/import/blend") {
    if (!authorized(req, res)) return;
    try {
      const { bytesBase64, name } = JSON.parse(await readBody(req));
      if (
        typeof bytesBase64 !== "string" ||
        bytesBase64.length > 4 * 1024 * 1024 ||
        typeof name !== "string" ||
        !name.toLowerCase().endsWith(".blend") ||
        name.length > 256
      )
        throw new Error("invalid Blender import request");
      const bytes = Buffer.from(bytesBase64, "base64");
      if (bytes.toString("base64") !== bytesBase64)
        throw new Error("invalid Blender byte encoding");
      if (!(await blenderCapability()).available) throw new BlenderSandboxUnavailable();
      const imported = await importBlend(bytes, name);
      const body = JSON.stringify({
        docText: serializeDocument(imported.document),
        warnings: imported.warnings,
      });
      if (Buffer.byteLength(body) > 4 * 1024 * 1024)
        throw new Error("native import exceeds the response budget");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
    } catch (error) {
      res.writeHead(error instanceof BlenderSandboxUnavailable ? 503 : 422, {
        "content-type": "application/json",
      });
      res.end(
        JSON.stringify({
          error:
            error instanceof BlenderSandboxUnavailable
              ? "blend_runtime_unavailable"
              : "blend_import_refused",
          message:
            error instanceof BlenderImportRefused || error instanceof BlenderSandboxUnavailable
              ? error.message.slice(0, 400)
              : "Blender import failed",
        }),
      );
    }
    return;
  }
  // POST /sim { docText, phase? } → { spec, bodies, enabled, errors }
  //
  // The headless twin of the editor's Launch button: rebuild a 3D document with the same OCC kernel and
  // compile it through the SAME shared compiler the browser uses, so an agent can simulate a real design
  // instead of a placeholder world. `phase` (edit | animation | simulation, default simulation) selects
  // which solver families are live — design and sim are one document, so all three are reachable here.
  if (req.method === "POST" && url.startsWith("/sim")) {
    if (!authorized(req, res)) return;
    const t0 = Date.now();
    try {
      const raw = await readBody(req);
      const { docText, phase, parts: asked, partsFrom } = JSON.parse(raw || "{}");
      if (typeof docText !== "string" || !docText.trim()) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing docText" }));
        return;
      }
      // The placed files named by their address are read here, as for the contract's ops (./parts-by-address.ts).
      let parts = asked;
      try {
        parts = (await resolvePartsByAddress({ parts: asked, partsFrom })).params.parts;
      } catch (e) {
        if (!(e instanceof PartRefused)) throw e;
        res.writeHead(422, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "part_unreadable", address: e.address, reason: e.message }));
        return;
      }
      const ph = phase === "edit" || phase === "animation" ? phase : "simulation";
      // `runSeconds > 0` RUNS the sim here instead of only compiling it. A bounded question ("run this
      // for 2s and tell me what happened") is a pure function, so it belongs on this request/response
      // service like every other app's headless tail — no container, no provisioning. Only an
      // INTERACTIVE world needs the long-lived process.
      const runSeconds = Number(
        (JSON.parse(raw || "{}") as { runSeconds?: number }).runSeconds ?? 0,
      );
      const out =
        runSeconds > 0
          ? await runSimHeadless(docText, ph, Math.min(runSeconds, 60), 60, parts)
          : await simSpecFromDoc(docText, ph, parts);
      // A spec with no bodies would boot an empty world that looks like a working sim. Fail loudly
      // instead — this is the headless equivalent of the editor's "Nothing to simulate".
      if (out.bodies === 0) {
        res.writeHead(422, { "content-type": "application/json" });
        res.end(
          JSON.stringify({ error: "nothing_to_simulate", errors: out.errors, status: buildStatus(out.failures), failures: out.failures, ms: Date.now() - t0 }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...out, status: buildStatus(out.failures), phase: ph, ms: Date.now() - t0 }));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }
  if (req.method === "POST" && url.startsWith("/optimize")) {
    if (!authorized(req, res)) return;
    await handleOptimize(req, res, readBody);
    return;
  }

  // POST /materialize { docText } → what the document's stage plan ROUTED to, turned into bytes.
  //
  // The difference from /eval is not the geometry, it is WHO DECIDED what to produce. /eval rebuilds and
  // returns everything; this walks the compiled stage plan and materializes only what a `materialize`
  // node actually asked for. So a document whose members are already meshes (an import, a splat, a scan
  // volume) materializes nothing and costs nothing, and a materialize node restricted to one layer
  // produces one layer — without this route knowing any of those rules, because the plan carries them.
  if (req.method === "POST" && url.startsWith("/materialize")) {
    if (!authorized(req, res)) return;
    const t0 = Date.now();
    try {
      const raw = await readBody(req);
      const { docText } = JSON.parse(raw || "{}");
      if (typeof docText !== "string" || !docText.trim()) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing docText" }));
        return;
      }
      const out = await materializeDoc(docText);
      // Raw GLB for the byte path. The member/failure report rides in headers so one response carries both.
      if (url.includes("format=glb")) {
        res.writeHead(200, {
          "content-type": "model/gltf-binary",
          "x-cad-bodies": String(out.bodies),
          "x-cad-materialized": String(out.members.length),
          "x-cad-failures": String(out.failures.length),
          "x-cad-status": buildStatus(out.buildFailures),
          "x-cad-build-failures": String(out.buildFailures.length),
        });
        res.end(out.glb);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          members: out.members,
          // NEVER omitted when non-empty. A member the plan routed to and this tier could not produce is
          // a body that will render as absent, which is indistinguishable from a body that was never
          // there — the exact confusion the resolver seam's loud-failure rule exists to remove.
          failures: out.failures,
          failureSummary: out.failureSummary,
          render: {
            format: "glb",
            byteLength: out.glb.length,
            bytesBase64: out.glb.toString("base64"),
          },
          bodies: out.bodies,
          meshTris: out.meshTris,
          errors: out.errors,
          status: buildStatus(out.buildFailures),
          buildFailures: out.buildFailures,
          ms: Date.now() - t0,
        }),
      );
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
    }
    return;
  }
  // ── THE KERNEL CONTRACT (docs/local-platform.md § kernels) ─────────────────────────────────────────────────────
  //
  //   POST /v1/<op>  { inputs: { doc: { id, bytes } }, params } → { outputs, result, ran: { kernel, build, place } }
  //   GET  /v1/health → { kernel, build, ready, rebuilds: { built, kept }, partReads: { fetched, kept }, kernelResets: { count, last: { at, reason } | null }, pythonSdk: { version, sha256 } | { error } | null }
  //   (a code sandbox that cannot be read is said in `pythonSdk`: a health probe never stops the service)
  //
  // `rebuilds` counts this process's rebuilds run and answered from a kept one (./rebuilds.ts): how a caller checks
  // that the ops on one document shared its rebuild here (docs/local-platform.md § kernels).
  //
  // The same request is answered here on 127.0.0.1 and behind the cloud door. `inputs.doc` is the 3D document's text:
  // `id` is the sha256 of its bytes and `bytes` the bytes in base64; the id is checked. `place` is what this process
  // was told (`KERNEL_PLACE`); the caller sets it again from where it sent the request (packages/domain/world/kernels.js).
  //
  // observe: everything the editor can ask WITHOUT a kernel — face centres and normals, edge polylines and lengths,
  // vertex positions, exact volume and area — and the triangles, from ONE rebuild. `params.glb: true` adds the same
  // rebuild as a GLB (`outputs.glb`) for a caller that only looks.
  //
  // The other ops are the small set a payload cannot answer, because the answer is UNBOUNDED or QUERY-DEPENDENT: a
  // STEP file, the exact distance between two entities, a projection from any direction. Each refuses a build that is
  // not whole (422 `build_failed` with `failures`). Their files (a STEP file's text, a sheet) are in `result`, as
  // these ops always gave them.
  // A document session over HTTPS (./session.ts): the same messages as its socket. `{ client, messages, session?, after?,
  // wait? }` → `{ replies, entries, seq }`: each message's replies, then the log entries after `after` (held open up to
  // `wait` ms while there are none). A log that no longer holds them answers a snapshot among the replies.
  if (req.method === "POST" && url === "/v1/session") {
    if (!authorized(req, res)) return;
    let body: { client?: unknown; messages?: unknown; session?: unknown; after?: unknown; wait?: unknown };
    try {
      body = JSON.parse((await readBody(req)) || "{}");
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String((e as Error)?.message || e) }));
      return;
    }
    const id = typeof body.client === "string" && body.client.length <= 64 ? `http:${body.client}` : `http:${randomUUID()}`;
    // `stream: true` (BODY BY BODY): the replies and the log entries after `after` as lines of JSON, each written as the
    // session makes it (the build writes its bodies while it runs: each line is uncorked at once), until a build ends
    // (`built`, `failed`), a snapshot is sent, or `wait` passes; then `{ t: "end", seq }`.
    if ((body as { stream?: unknown }).stream === true) {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      let ended = false, session = typeof body.session === "string" ? body.session : null;
      const write = (m: unknown) => {
        res.write(`${JSON.stringify(m)}\n`);
        while (res.writableCorked) res.uncork();
      };
      const finish = () => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        sessions.drop(client);
        write({ t: "end", seq: session ? sessions.seqOf(session) : null });
        res.end();
      };
      const client: SessionClient = {
        id,
        send: (m) => {
          if (ended) return;
          if (m.t === "opened") session = m.session;
          write(m);
          if (m.t === "built" || m.t === "failed" || m.t === "snapshot") finish();
        },
      };
      const timer = setTimeout(finish, Math.min(Math.max(Number(body.wait) || 0, 0), SESSION_WAIT_MAX_MS));
      res.once("close", finish);
      for (const m of Array.isArray(body.messages) ? (body.messages as ClientMessage[]) : []) await sessions.handle(client, m);
      if (session && Number.isInteger(body.after) && !ended) await sessions.handle(client, { t: "resume", session, after: body.after as number });
      return;
    }
    const replies: Reply[] = [];
    const collect: SessionClient = { id, send: (m) => void (!isLogEntry(m) && replies.push(m)) };
    for (const m of Array.isArray(body.messages) ? (body.messages as ClientMessage[]) : []) await sessions.handle(collect, m);
    sessions.drop(collect);
    let session = typeof body.session === "string" ? body.session : null;
    for (const r of replies) if (r.t === "opened") session = r.session;
    const after = Number.isInteger(body.after) ? (body.after as number) : null;
    let entries: LogEntry[] = [];
    if (session && after !== null) {
      let got = sessions.entriesAfter(session, after);
      const wait = Math.min(Math.max(Number(body.wait) || 0, 0), SESSION_WAIT_MAX_MS);
      if (got && !got.length && wait > 0 && !replies.length) {
        await new Promise<void>((resolve) => {
          const waiter: SessionClient = { id, send: (m) => void (isLogEntry(m) && done()) };
          const timer = setTimeout(() => done(), wait);
          const done = () => {
            clearTimeout(timer);
            sessions.drop(waiter);
            resolve();
          };
          res.once("close", done);
          void sessions.handle(waiter, { t: "resume", session: session!, after: sessions.seqOf(session!) ?? after });
        });
        got = sessions.entriesAfter(session, after);
      }
      if (got) entries = got;
      else {
        const snapshot = sessions.snapshotOf(session);
        if (snapshot) replies.push({ t: "snapshot", snapshot });
      }
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ replies, entries, seq: session ? sessions.seqOf(session) : null }));
    return;
  }
  if (req.method === "GET" && url === "/v1/health") {
    if (!authorized(req, res)) return;
    res.writeHead(200, { "content-type": "application/json" });
    const features = { hits: featureCache.hits, misses: featureCache.misses, entries: featureCache.size, bytes: featureCache.bytes, evicted: featureCache.evicted };
    res.end(JSON.stringify({ kernel: "3d", build: BUILD, ready, rebuilds: rebuildCounts, features, partReads, cancelled: cancelledRequests, kernelResets, pythonSdk: await pythonSdkOf().catch((e: Error) => ({ error: e.message })) }));
    return;
  }
  // The spans this process recorded since the last read (`@commandagi/world/spans.js` drain: on with COMMANDAGI_SPANS=1,
  // or `?on=1` after this read; `?on=0` off), and the ring emptied: what eval/scripts/stream-ablation.ts and the span
  // readers (`timeline`) read beside their own.
  const spansAsked = /^\/v1\/spans(?:\?on=([01]))?$/.exec(url);
  if (req.method === "GET" && spansAsked) {
    if (!authorized(req, res)) return;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(drain("service", spans, spansAsked[1] === undefined ? undefined : spansAsked[1] === "1")));
    return;
  }
  const v1 = /^\/v1\/([a-z][a-z0-9-]{0,31})$/.exec(url);
  if (req.method === "POST" && v1) {
    if (!authorized(req, res)) return;
    const op = OPS[v1[1]!];
    const answer = (status: number, body: Record<string, unknown>) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...body, ran: { kernel: "3d", build: BUILD, place: PLACE } }));
    };
    if (!op) return answer(404, { error: "no_such_op", reason: `the 3D kernel has no op "${v1[1]}": one of ${Object.keys(OPS).join(", ")}` });
    // A caller that went away (an edit made the build stale, a pane closed) closed its request. The rebuild runs on this
    // thread and cannot stop once it has started, so the request is checked just before it: requests that waited behind
    // a long build are not built for nobody.
    let closed = false;
    res.once("close", () => void (closed = !res.writableFinished));
    // A client that gave up closed its side of the socket (its end is read before the response's close event).
    const gone = () => closed || !!req.socket?.destroyed || !!req.socket?.readableEnded;
    let docText: string;
    let params: Record<string, unknown>;
    let rev: string | undefined;
    try {
      const body = JSON.parse((await readBody(req)) || "{}") as { inputs?: Record<string, { id?: unknown; bytes?: unknown }>; params?: unknown };
      const doc = body.inputs?.doc;
      if (!doc || typeof doc.id !== "string") return answer(400, { error: "inputs.doc is required: { id, bytes }" });
      // Nothing is kept between calls, so a document named only by its id is asked for again.
      if (typeof doc.bytes !== "string") return answer(422, { error: "needs_bytes", need: ["doc"] });
      const bytes = Buffer.from(doc.bytes, "base64");
      if (createHash("sha256").update(bytes).digest("hex") !== doc.id) return answer(400, { error: "inputs.doc: its bytes are not the file its id names" });
      rev = doc.id.slice(0, 16);
      docText = bytes.toString("utf8");
      if (!docText.trim()) return answer(400, { error: "inputs.doc is empty" });
      params = body.params && typeof body.params === "object" && !Array.isArray(body.params) ? (body.params as Record<string, unknown>) : {};
    } catch (e) {
      return answer(400, { error: String((e as Error)?.message || e) });
    }
    // The placed files named by their address are read once (or found by their sha256), and the answer names the
    // version of each that it was built from (`versions`: address → sha256).
    let versions: Record<string, string> = {};
    try {
      ({ params, versions } = await resolvePartsByAddress(params));
    } catch (e) {
      if (e instanceof PartRefused) return answer(422, { error: "part_unreadable", address: e.address, reason: e.message });
      throw e;
    }
    const built = Object.keys(versions).length ? { versions } : {};
    // The kernel is loaded first (the first requests wait for it together), and the events of a socket that closed while
    // this thread was building are read, so nothing but the op stands between this check and the build. A request and
    // its caller's close arrive in two reads of the socket (libuv stops after a short read), so the loop turns twice.
    await getKernel();
    for (let turn = 0; turn < 2; turn++) await new Promise((r) => setImmediate(r));
    if (gone()) {
      cancelledRequests++;
      return;
    }
    // A trap of the kernel during the op (out of memory: ./kernel-trap.ts) resets the kernel here, so the next request
    // runs on a fresh one, and the op's answer is refused with why: what it built or measured came from a damaged heap.
    // A check is the exception: its report with no build (`checksWithoutBuild`) says the build failed, and still prices.
    // (The request's own end may have reset it already: `holdingRequest` asks for the kernel to release shapes.)
    const resetsBefore = kernelResets.count;
    /** Whether the kernel trapped during the op, and the refusal was written. */
    const trapped = (ok: boolean): boolean => {
      const trap = kernelTrap();
      if (trap) resetKernel(trap);
      if (kernelResets.count === resetsBefore || (ok && v1[1] === "check")) return false;
      answer(422, { error: "kernel_trap", reason: `the 3D kernel ran out of memory or trapped while it built this document (${kernelResets.last?.reason}); it was reset, so the next request runs on a fresh kernel`, reset: true, ...built });
      return true;
    };
    if (v1[1] === "observe" && params.delivery === "chunks") {
      // BODY BY BODY (./observe-core.ts `ObserveChunk`): each body is written as a line as soon as the rebuild made it
      // final, while the rebuild goes on (the socket takes each write at once), and the end line closes the answer.
      const t0 = spans.now();
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      // A response corks itself on a write until the next tick, which a synchronous rebuild does not reach: each line is
      // uncorked at once, so it leaves while the rebuild goes on.
      const write = (chunk: ObserveChunk) => {
        res.write(`${JSON.stringify(chunk.kind === "end" ? { ...chunk, ran: { kernel: "3d", build: BUILD, place: PLACE }, ...built } : chunk)}\n`);
        while (res.writableCorked) res.uncork();
      };
      try {
        const focus = Array.isArray(params.focus) ? new Set(params.focus.filter((x): x is string => typeof x === "string")) : undefined;
        await holdingRequest(() => observeStream(docText, typeof params.digest === "string" ? params.digest : "", Array.isArray(params.materials) ? params.materials : [], params.parts as never, write, focus, typeof params.revision === "number" ? params.revision : undefined, params.instances === true));
        const trap = kernelTrap();
        if (trap) {
          resetKernel(trap);
          res.write(`${JSON.stringify({ kind: "failed", error: "kernel_trap", reason: trap })}\n`);
        }
      } catch (e) {
        res.write(`${JSON.stringify({ kind: "failed", error: String((e as Error)?.message || e) })}\n`);
      }
      if (spans.on) spans.span("service:observe", t0, { executor: "service", ...(rev ? { rev } : {}), delivery: "chunks", rssBytes: processTreeRss(process.pid) });
      res.end();
      return;
    }
    try {
      const t0 = spans.now(), hits = featureCache.hits, misses = featureCache.misses;
      const { result, outputs } = await holdingRequest(() => op(docText, params));
      if (spans.on) spans.span(`service:${v1[1]}`, t0, { executor: "service", ...(rev ? { rev } : {}), cache: { hit: featureCache.hits - hits, miss: featureCache.misses - misses }, rssBytes: processTreeRss(process.pid), ...(Array.isArray(params.focus) ? { focus: params.focus.length } : {}) });
      if (trapped(true)) return;
      return answer(200, { outputs: outputs ?? {}, result, ...built });
    } catch (e) {
      if (trapped(false)) return;
      // The build is not whole, so there is no artifact and no measurement of it. `failures` is the list to repair;
      // `reason` is the same list as one sentence, for a caller that shows a refusal as text.
      if (e instanceof BuildFailedError) return answer(422, { error: "build_failed", status: "failed", reason: e.message, failures: e.failures, ...built });
      // 422, not 400: the request was well-formed and the KERNEL could not do it — an out-of-range entity index (the
      // document changed since the observation), a document with no solids, an exporter that produced nothing.
      return answer(422, { error: String((e as Error)?.message || e) });
    }
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
}

// A document session's socket: `GET /v1/session` upgraded, with the bearer (a browser reaches it through its local host,
// which adds it: packages/runtime/local-host/threed.mjs).
server.on("upgrade", (req, socket, head) => {
  const refuse = (code: number, text: string) => socket.end(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  if ((req.url ?? "").split("?")[0] !== "/v1/session") return refuse(404, "Not Found");
  const got = Buffer.from(req.headers.authorization ?? ""), want = Buffer.from(`Bearer ${TOKEN}`);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return refuse(401, "Unauthorized");
  const ws = acceptSocket(req, socket, head, { protocol: "commandagi.session", maxMessage: MAX_BODY });
  if (!ws) return;
  const client: SessionClient = { id: `socket:${randomUUID()}`, send: (m) => ws.send(m) };
  ws.onText((text: string) => {
    let m: ClientMessage;
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    void sessions.handle(client, m);
  });
  ws.onClose(() => sessions.drop(client));
});

// HOST: the address to bind (a workbench's local host runs this on 127.0.0.1 only); every interface when unset.
const HOST = process.env.HOST || undefined;
// The bound port, not the asked one: a local host asks for port 0 and reads its port from this line, since a port it
// chose and freed could be taken by another process before this one binds it.
server.listen(PORT, HOST, () => console.log(`3d-design-eval listening on ${HOST ?? ""}:${(server.address() as { port: number }).port}`));
