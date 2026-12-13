// THE WARM CODE WORKER — a Web Worker that runs `.ts` / `.tsx` / `.js` / `.jsx` files inside QuickJS, one at a time, each
// in a new WebAssembly instance over wiped memory (`./quickjs-image.ts`, docs/code-sandbox.md § in the browser). The file
// never runs in this worker's own JavaScript realm, so the worker can outlive it. A trace of a file's numbers uses the
// same script: a worker that holds the file open for probe runs, and one that leads them (`./trace.ts`).
//
// Served with a policy of WebAssembly and no connection (local-host/paths.mjs RUST_WORKER_CSP): the page fetches the
// WebAssembly and the context script and posts them here.

import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
import releaseSync from "@jitl/quickjs-wasmfile-release-sync";
import { lockDown } from "./lockdown.js";
import { openQuickJSElements, openQuickJSProbe, runInQuickJS, type QuickJSElements } from "./quickjs.js";
import { CodeRunError } from "./quickjs-limits.js";
import { quickJSImages, type QuickJSImages } from "./quickjs-image.js";
import { PAGE_QUICKJS_BOUNDS, pageRunFailure } from "./warm.js";
import { probeChanges } from "./number-probe.js";
import { traceCoordinator, type CoordinatorHears, type ProbePort } from "./trace-coordinator.js";
import type { CodeRunInput } from "./bounds.js";
import { textRevision } from "./revision.js";
import { drain, spans } from "../../world/spans.js";

lockDown(globalThis);

const post = (m: unknown) => (globalThis as unknown as Worker).postMessage(m);
let images: Promise<QuickJSImages> | null = null;
// The page may hold several files here. Each run wipes the memory of the one before, so they run in turn.
let turn: Promise<void> = Promise.resolve();

function start(wasm: ArrayBuffer, context: string): Promise<QuickJSImages> {
  images = WebAssembly.compile(wasm).then((wasmModule) => quickJSImages((wasmMemory) => newQuickJSWASMModuleFromVariant(newVariant(releaseSync, { wasmModule, wasmMemory })), context));
  return images;
}

/**
 * The files this worker holds open for their edits' value traces, each in a sandbox of its own (`images.own`), by the
 * key of the editor that opened it (its file's path), the most recently used last. A page with several documents open
 * (an assembly and its placed parts, two tabs) opens each ahead of an edit: one held file would be taken by the next.
 */
const sessions = new Map<string, { session: QuickJSElements | null; text: string }>();
const SESSIONS_KEPT = 4;

type ElementsAsked = { key?: string; open?: boolean; prime?: boolean; base?: number[]; moved?: number[]; text?: string; values?: { target: { id: string; prop: (string | number)[] }; runs: number[][] } };

// THE LANE'S SPANS (`@commandagi/world/spans.js`; docs/code-sandbox.md § the lanes' spans): each run, open, step and
// value read of this worker, from the moment it is taken to its answer, tagged with the text's revision (`text`) so the
// reader joins it to the edit that wrote that text. `waited`: how long the job waited behind the ones before it.
const lane = (self as unknown as { name?: string }).name ?? "code";

async function elements(id: number, input: CodeRunInput | undefined, asked: ElementsAsked, queued: number): Promise<void> {
  const t0 = spans.on ? spans.now() : 0;
  const tags = (more: Record<string, unknown>) => ({ executor: "page", lane, waited: Math.round((t0 - queued) * 10) / 10, ...more });
  try {
    const key = asked.key ?? input?.path ?? "";
    if (asked.open && input) {
      sessions.get(key)?.session?.close();
      sessions.delete(key);
      const text = textRevision(input.source);
      const session = openQuickJSElements(await (await images!).own(), input, PAGE_QUICKJS_BOUNDS, !!asked.prime);
      sessions.set(key, { session, text });
      for (const [k, held] of sessions) {
        if (sessions.size <= SESSIONS_KEPT) break;
        held.session?.close();
        sessions.delete(k);
      }
      spans.span("code:open", t0, tags({ text, held: !!session, ...(asked.prime ? { prime: true } : {}) }));
      return post({ id, ok: true, elements: session ? { numbers: session.numbers } : null });
    }
    const held = sessions.get(key);
    if (held) {
      sessions.delete(key);
      sessions.set(key, held);
    }
    const session = held?.session ?? null, openedText = held?.text;
    if (asked.values) {
      const values = session ? session.values(asked.values.target, asked.values.runs) : null;
      spans.span("code:values", t0, tags({ text: openedText, runs: asked.values.runs.length }));
      return post({ id, ok: true, elements: values });
    }
    const step = session && asked.base && asked.moved ? session.step(asked.base, asked.moved) : null;
    const d = step?.declared;
    spans.span("code:step", t0, tags({ text: asked.text ?? openedText, held: !!session, ...(step && !step.changes ? { shape: true, declared: d ? (d.whole ? "whole" : "patch") : "none", ...(d ? { added: d.patch.added.length, removed: d.patch.removed.length, changed: d.patch.changed.length } : {}) } : {}) }));
    post({ id, ok: true, elements: session && asked.base && asked.moved ? { step } : null });
  } catch (e) {
    spans.span("code:step", t0, tags({ failed: true }));
    post({ id, ok: false, logs: [], ...pageRunFailure(input?.path ?? "", e) });
  }
}

async function run(id: number, input: CodeRunInput, queued: number): Promise<void> {
  const t0 = spans.on ? spans.now() : 0;
  const tags = (ok: boolean) => ({ executor: "page", lane, waited: Math.round((t0 - queued) * 10) / 10, text: textRevision(input.source), ok, ...(input.trace ? { traced: true } : {}) });
  try {
    const out = runInQuickJS(await (await images!).next(), input, PAGE_QUICKJS_BOUNDS);
    spans.span("code:run", t0, tags(true));
    post({ id, ok: true, graph: out.graph, params: out.params, logs: out.logs, ...(out.document ? { document: out.document } : {}), ...(out.trace ? { trace: out.trace } : {}) });
  } catch (e) {
    spans.span("code:run", t0, tags(false));
    post({ id, ok: false, logs: e instanceof CodeRunError ? e.logs : [], ...pageRunFailure(input.path, e) });
  }
}

/** Hold the file open and answer the runs the leader asks for over `port`. */
async function probe(input: CodeRunInput, port: MessagePort): Promise<void> {
  try {
    const opened = openQuickJSProbe(await (await images!).next(), input, PAGE_QUICKJS_BOUNDS);
    port.onmessage = (e: MessageEvent<{ id: number; values: number[] }>) => port.postMessage({ id: e.data.id, changes: probeChanges(opened!.made, opened!.run(e.data.values)) });
    port.postMessage({ opened: opened && { key: opened.key, numbers: opened.numbers, made: opened.made } });
  } catch (e) {
    port.postMessage({ failed: e instanceof Error ? e.message : String(e) });
  }
}

let coordinate: ((m: CoordinatorHears) => void) | null = null;

type Heard = { spans?: number; on?: boolean; start?: { wasm: ArrayBuffer; context: string }; id?: number; input?: CodeRunInput; elements?: ElementsAsked; probe?: CodeRunInput; port?: MessagePort; coordinate?: { limit: number } } & Partial<{ addProber: MessagePort; limit: number; paused: boolean; proceed: true }>;

globalThis.onmessage = (e: MessageEvent<Heard>) => {
  const m = e.data;
  // This worker's span ring, taken (`spans.js` drain); `on` turns its recorder on or off after the take.
  if (typeof m.spans === "number") return post({ spansOf: m.spans, drain: drain(lane, spans, typeof m.on === "boolean" ? m.on : undefined) });
  if (m.start) start(m.start.wasm, m.start.context).then(() => post({ ready: true }), (err) => post({ ready: false, error: String(err?.message ?? err) }));
  else if (m.probe && m.port) void probe(m.probe, m.port);
  else if (m.coordinate) coordinate = traceCoordinator(post, m.coordinate.limit);
  else if (m.addProber) coordinate?.({ addProber: m.addProber as unknown as ProbePort });
  else if (m.limit !== undefined) coordinate?.({ limit: m.limit });
  else if (m.paused !== undefined) coordinate?.({ paused: m.paused });
  else if (m.proceed) coordinate?.({ proceed: true });
  else if (images && m.id !== undefined && m.elements) {
    const { id, input, elements: asked } = m;
    const queued = spans.on ? spans.now() : 0;
    turn = turn.then(() => elements(id, input, asked, queued));
  } else if (images && m.id !== undefined && m.input) {
    const { id, input } = m;
    const queued = spans.on ? spans.now() : 0;
    turn = turn.then(() => run(id, input, queued));
  }
};
