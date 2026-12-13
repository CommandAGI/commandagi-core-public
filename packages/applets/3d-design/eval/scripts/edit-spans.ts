// THE LATENCY OF AN EDIT, MEASURED BY ITS SPANS (docs/research/3d-performance.md § the whole edit path measured). The
// editor's store (`ui/store/document.ts`) opens each bench document (./bench-docs.ts) on the page's engine (the code
// page-kernel.js runs in its workers) with the real kernel, in this Node process, with the feature cache on and off.
// Then:
//
//   drag    --runs ticks of one field (each a value never built), each awaited to its exact build:
//           edit:first-frame (the store's first result with changed bodies, which the next frame draws) and
//           edit:exact (the kernel's answer for the tick, drawn)
//   commit  --commits edits, each followed by the document's checks and a STEP export on the same engine:
//           edit:exact, edit:checks, edit:export (each from the commit)
//   open    open:first-visible and open:complete
//
// and the process tree's peak RSS (VmHWM, reset before each edit) and the kernel's WebAssembly memory after it. A frame
// is a turn of the event loop here (no display, no 16 ms vsync): first-frame is when the store has the result to draw.
// The recorder's own cost is measured too (`overhead`): the same edits with recording off and on.
//
//   npx tsx scripts/edit-spans.ts [--runs 9] [--commits 5] [--office path] [--router path] [--only name] [--out file.json]
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { loadavg, cpus } from "node:os";
import { spans, percentiles, type SpanRecord } from "@commandagi/world/spans.js";
import { createNodePlaneGcs } from "@commandagi/gcs-core/node";
import { serializeDocument } from "@commandagi/3d-core/io";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { createDocumentStore } from "@commandagi/app-3d-design/ui/store/document";
import { createThreeDPartHostBridge } from "@commandagi/app-3d-design/ui/store/hostBridge";
import { createEngine, type Engine } from "../src/engine.js";
import { loadOcct } from "../src/occ.js";
import { processTreePeakRss, processTreeRss, resetPeakRss } from "../src/process-memory.js";
import { benchDocuments, type BenchDoc } from "./bench-docs.js";

const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(arg("--runs") ?? 9);
const commits = Number(arg("--commits") ?? 5);
const only = arg("--only");
const outFile = arg("--out");
const r1 = (x: number) => Math.round(x * 10) / 10;
const mb = (b: number | null | undefined) => (b == null ? null : Math.round(b / 1048576));

// A frame is a turn of the event loop: the store draws a provisional result only where frames exist.
globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0)) as never;
const gcs = await createNodePlaneGcs();
const load = [loadavg()[0]!];

const docFile = (text: string) => ({ id: createHash("sha256").update(text).digest("hex"), bytes: Buffer.from(text).toString("base64") });

/** The store on `engine`, as the editor holds it, its observe going to the engine. */
function session(engine: Engine) {
  const bridge = createThreeDPartHostBridge();
  const store = createDocumentStore(bridge);
  bridge.set({
    observe: async (text: string, digest: string) => {
      const answer = await engine.handle("/v1/observe", { inputs: { doc: docFile(text) }, params: { digest } });
      if (answer.status !== 200) throw new Error(JSON.stringify(answer.body).slice(0, 300));
      const body = answer.body as { result: Record<string, unknown>; ran: unknown };
      return { ...body.result, ran: body.ran } as never;
    },
  } as never);
  return store;
}

/** The span `name` recorded at or after `since` (this clock), once it is. */
async function recorded(name: string, since: number, timeoutMs = 600_000): Promise<SpanRecord> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const found = spans.records().find((r) => r.span === name && r.at >= since - 0.1);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 1));
  }
  throw new Error(`no ${name} span within ${timeoutMs} ms`);
}

interface Edit {
  firstFrame: number;
  exact: number;
  checks?: number;
  export?: number;
  peakRssMB: number | null;
  wasmMB: number | null;
  hit: number;
  miss: number;
  errors: number;
  /** Where the exact build's time went: the request, the kernel's rebuild, the round trip with observe, the page's rebuild. */
  requestMs: number;
  kernelMs: number;
  observeMs: number;
  pageRebuildMs: number;
}

async function measureDoc(b: BenchDoc, cache: boolean) {
  const occt = await loadOcct();
  const engine = createEngine({ occt, gcs, build: "bench", cache });
  spans.probe = () => ({ rssBytes: processTreeRss(), wasmBytes: engine.stats().memoryBytes });
  const store = session(engine);
  try {
    spans.clear();
    resetPeakRss();
    const opened = spans.now();
    store.getState().resetForOpen();
    store.setState({ doc: b.doc, kernel: { gcs } as never, kernelStatus: "ready" });
    void store.getState().rebuildNow();
    const complete = await recorded("open:complete", opened);
    const visible = await recorded("open:first-visible", opened);
    const open = { firstVisible: visible.ms, complete: complete.ms, peakRssMB: mb(processTreePeakRss()), wasmMB: mb(engine.stats().memoryBytes), bodies: (store.getState().rebuildResult?.meshes.length ?? 0), errors: Object.keys(store.getState().rebuildResult?.errors ?? {}).length };
    const one = async (i: number, withChecks: boolean): Promise<Edit> => {
      spans.clear();
      resetPeakRss();
      const t0 = spans.now();
      store.getState().updateFeature(b.feature, b.patch(i) as never);
      const exact = await recorded("edit:exact", t0);
      const first = await recorded("edit:first-frame", t0);
      const kernel = spans.records().find((r) => r.span === "kernel:observe" && r.at >= t0);
      const stage = (name: string) => spans.records().find((r) => r.span === `3d:${name}` && r.at >= t0)?.ms ?? 0;
      const out: Edit = { firstFrame: first.ms, exact: exact.ms, peakRssMB: null, wasmMB: null, hit: kernel?.cache?.hit ?? 0, miss: kernel?.cache?.miss ?? 0, errors: Object.keys(store.getState().rebuildResult?.errors ?? {}).length, requestMs: stage("request"), kernelMs: r1(Number(exact.kernelMs ?? 0)), observeMs: stage("observe"), pageRebuildMs: stage("page-rebuild") };
      if (withChecks) {
        // What follows a commit in the editor: its declared checks (useDesignChecks) and, when asked, a STEP export.
        const request = { inputs: { doc: docFile(serializeDocument(store.getState().doc)) }, params: {} };
        const checked = await engine.handle("/v1/check", request);
        out.checks = spans.span("edit:checks", exact.at, { feature: b.feature, status: checked.status })!.ms;
        const exported = await engine.handle("/v1/export", { ...request, params: { format: "step" } });
        out.export = spans.span("edit:export", exact.at, { feature: b.feature, status: exported.status })!.ms;
      }
      out.peakRssMB = mb(processTreePeakRss());
      out.wasmMB = mb(engine.stats().memoryBytes);
      return out;
    };
    const drag: Edit[] = [];
    for (let i = 0; i < runs; i++) drag.push(await one(i, false));
    const commit: Edit[] = [];
    for (let i = 0; i < commits; i++) commit.push(await one(runs + i, true));
    const p = (xs: Edit[], k: keyof Edit) => percentiles(xs.map((x) => x[k] as number));
    return {
      doc: b.name,
      size: b.size,
      features: Object.keys(b.doc.features).length,
      edit: b.edit,
      cache,
      open,
      drag: { firstFrame: p(drag, "firstFrame"), exact: p(drag, "exact"), hit: p(drag, "hit").p50, miss: p(drag, "miss").p50, stagesP50: { request: p(drag, "requestMs").p50, kernelRebuild: p(drag, "kernelMs").p50, observeRoundTrip: p(drag, "observeMs").p50, pageRebuild: p(drag, "pageRebuildMs").p50 } },
      commit: { exact: p(commit, "exact"), checks: p(commit, "checks"), export: p(commit, "export") },
      peakRssMB: Math.max(...[...drag, ...commit].map((e) => e.peakRssMB ?? 0)),
      wasmMB: Math.max(...[...drag, ...commit].map((e) => e.wasmMB ?? 0)),
      errors: drag.at(-1)?.errors ?? 0,
    };
  } finally {
    store.dispose();
    spans.probe = null;
  }
}

/** The recorder's own cost: `begin().end()` off and on, and the same drag ticks with recording off and on (wall ms). */
async function overhead(b: BenchDoc) {
  const n = 1_000_000;
  const loop = (on: boolean) => {
    if (on) spans.enable(4096);
    else spans.disable();
    const t = performance.now();
    for (let i = 0; i < n; i++) spans.begin("x", { feature: "f" }).end();
    return ((performance.now() - t) * 1e6) / n;
  };
  const nsOff = loop(false), nsOn = loop(true);
  spans.clear();
  const occt = await loadOcct();
  const engine = createEngine({ occt, gcs, build: "bench" });
  const store = session(engine);
  store.setState({ doc: b.doc, kernel: { gcs } as never, kernelStatus: "ready" });
  await store.getState().rebuildNow();
  const wall = { off: [] as number[], on: [] as number[] };
  for (let i = 0; i < 2 * runs; i++) {
    const on = i % 2 === 1;
    if (on) spans.enable();
    else spans.disable();
    const t = performance.now();
    store.getState().updateFeature(b.feature, b.patch(1000 + i) as never);
    await new Promise((r) => setTimeout(r, 0));
    await store.getState().rebuildNow();
    wall[on ? "on" : "off"].push(performance.now() - t);
  }
  store.dispose();
  spans.enable();
  return { doc: b.name, nsPerSpanOff: r1(nsOff), nsPerSpanOn: r1(nsOn), editWallMs: { off: percentiles(wall.off), on: percentiles(wall.on) } };
}

spans.enable(8192);
const docs = (await benchDocuments({ office: arg("--office"), router: arg("--router") })).filter((d) => !only || d.name.includes(only));
// One open and edit before the measured ones: the JIT's first compile of the store and the engine is no document's.
await measureDoc(docs[0]!, true);
const rows = [];
for (const b of docs) for (const cache of [true, false]) {
  const row = await measureDoc(b, cache);
  rows.push(row);
  console.error(`${row.doc} cache ${cache ? "on" : "off"}: drag first-frame p50 ${row.drag.firstFrame.p50} ms, exact p50 ${row.drag.exact.p50} ms`);
}
const cost = await overhead(docs.find((d) => d.name === "bracket40") ?? docs[0]!);
load.push(loadavg()[0]!);
const out = { measured: new Date().toISOString(), node: process.version, cores: cpus().length, load: load.map(r1), runs, commits, rows, overhead: cost };
if (outFile) writeFileSync(outFile, `${JSON.stringify(out, null, 1)}\n`);
console.log(JSON.stringify(out, null, 1));
