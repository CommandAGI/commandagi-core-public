/**
 * AN ARM-DESIGN SWEEP OFF THE PAGE'S THREAD (docs/formats.md § an arm-design study): the study mode's **Run**. The sweep
 * (adapters/arm-design-run.js `runArmDesignSweep`: every variant scored, ranked, the best stepped in Rapier) runs in a
 * worker (./arm-design-worker.ts, bundled as dist-apps/sim/arm-design.js), as the code sandbox runs code. What only the
 * page can do, the worker asks the page for over the port: each link's part built by the page's 3D kernel
 * (`readLink`), and each write of the run beside the study (the sink). Each variant's scores come back as it is scored.
 *
 * A link is read by the same two functions as `commandagi study run` (arm-design.js `linkPartDoc`, `linkPartBodies`;
 * local-host/studies.mjs `linkReader`), from the same document the part's code declares, with the same materials, so
 * the page's kernel answers the same bodies and the sweep ranks as the command line does.
 *
 *   page → worker   { type: "run", job }                       the study, its definition, who runs it
 *                   { type: "reply", seq, value | error }      the answer to an ask
 *   worker → page   { type: "ask", seq, what, args }           readLink { after, cad, values } | write { path, bytes }
 *                                                              | append { path, bytes, expectSize }
 *                   { type: "variant", entry, done }           a variant scored (its bodies left out)
 *                   { type: "done", result } | { type: "failed", message }
 */
import { runArmDesignSweep } from "@commandagi/adapters/arm-design-run.js";
import { linkPartBodies, linkPartDoc, linkPartPath, type ArmRankedVariant, type CadBuiltBody } from "@commandagi/world/arm-design.js";
import type { CodeRunInput, CodeRunOutput } from "@commandagi/document/code";

/** What a sweep needs that the worker cannot read itself. */
export interface ArmSweepJob {
  study: unknown;
  studyRef: string;
  name: string;
  definition: unknown;
  principal: string;
  replica: string;
  inputs?: Record<string, { ref: string; id: string }>;
  /** The definition's links name their parts: the worker asks the page to build them. */
  readsLinks: boolean;
  /** The page's sink can append (a stream grows in place). */
  appends: boolean;
}
type Variant = Omit<ArmRankedVariant, "rank">;
export interface ArmSweepResult {
  sweep: string;
  verdict: { status: "pass" | "fail" | "unknown"; best: string; checks: { id: string; status: string; detail: string }[] };
  ranked: ArmRankedVariant[];
}
type LinkAsk = { after: string; cad: string; values: Record<string, number> };
type Ask = { type: "ask"; seq: number; what: "readLink"; args: LinkAsk } | { type: "ask"; seq: number; what: "write"; args: { path: string; bytes: Uint8Array } } | { type: "ask"; seq: number; what: "append"; args: { path: string; bytes: Uint8Array; expectSize?: number } };
export type ToWorker = { type: "run"; job: ArmSweepJob } | { type: "reply"; seq: number; value?: unknown; error?: string };
export type FromWorker = Ask | { type: "variant"; entry: Variant; done: number } | { type: "done"; result: ArmSweepResult } | { type: "failed"; message: string };

/** A worker's port, a MessagePort, or (in a test) one end of a MessageChannel. */
export interface SweepPort<In, Out> {
  postMessage(m: Out): void;
  onmessage: ((e: { data: In }) => void) | null;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The worker's side: run each job the port sends, with `rapier()` (an initialised Rapier) for the engine, asking the
 * page for every link build and every write.
 */
export function serveArmDesignSweep(port: SweepPort<ToWorker, FromWorker>, rapier: () => Promise<unknown>): void {
  const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  let seq = 0;
  const ask = <T>(what: Ask["what"], args: Ask["args"]) =>
    new Promise<T>((resolve, reject) => {
      const n = ++seq;
      waiting.set(n, { resolve: resolve as (v: unknown) => void, reject });
      port.postMessage({ type: "ask", seq: n, what, args } as Ask);
    });
  const run = async (job: ArmSweepJob) => {
    try {
      const sink = {
        write: async (path: string, bytes: Uint8Array) => {
          await ask("write", { path, bytes });
          return { version: null };
        },
        ...(job.appends ? { append: (path: string, bytes: Uint8Array, { expectSize }: { expectSize?: number } = {}) => ask<{ size: number }>("append", { path, bytes, ...(expectSize === undefined ? {} : { expectSize }) }) } : {}),
      };
      let done = 0;
      const r = await runArmDesignSweep(sink as never, {
        study: job.study,
        studyRef: job.studyRef,
        name: job.name,
        definition: job.definition,
        principal: job.principal,
        replica: job.replica,
        ...(job.inputs ? { inputs: job.inputs } : {}),
        rapier: await rapier(),
        readLink: job.readsLinks ? (link) => ask<{ bodies: CadBuiltBody[]; parameters: string[] }>("readLink", { after: link.after, cad: link.cad, values: link.values }) : null,
        onVariant: ({ bodies: _bodies, ...entry }) => port.postMessage({ type: "variant", entry, done: ++done }),
      });
      port.postMessage({ type: "done", result: { sweep: r.sweep, verdict: r.verdict, ranked: r.ranked.map(({ bodies: _bodies, ...v }) => v) } });
    } catch (e) {
      port.postMessage({ type: "failed", message: reason(e) });
    }
  };
  port.onmessage = ({ data }) => {
    if (data.type === "run") return void run(data.job);
    const w = waiting.get(data.seq);
    if (!w) return;
    waiting.delete(data.seq);
    if (data.error !== undefined) w.reject(new Error(data.error));
    else w.resolve(data.value);
  };
}

/** What the page does for a sweep in its worker. */
export interface SweepDoors {
  /** Replace a file beside the study (a path from its folder). */
  write(path: string, bytes: Uint8Array): Promise<unknown>;
  /** Grow a file beside the study in place; with `job.appends` only. */
  append?(path: string, bytes: Uint8Array, options: { expectSize?: number }): Promise<{ size: number }>;
  /** A link's part built at a variant's lengths (pageLinkReader). */
  readLink?(link: LinkAsk): Promise<{ bodies: CadBuiltBody[]; parameters: string[] }>;
  /** A variant scored: `done` of all. */
  onVariant?(entry: Variant, done: number): void;
}

/** The page's side: send `job` to the worker at `port` and answer what it asks until it is done. → its result. */
export function sweepInWorker(port: SweepPort<FromWorker, ToWorker>, job: ArmSweepJob, doors: SweepDoors): Promise<ArmSweepResult> {
  return new Promise((resolve, reject) => {
    const answer = (seq: number, work: () => Promise<unknown>) =>
      work().then(
        (value) => port.postMessage({ type: "reply", seq, value }),
        (e: unknown) => port.postMessage({ type: "reply", seq, error: reason(e) }),
      );
    port.onmessage = ({ data }) => {
      if (data.type === "done") return resolve(data.result);
      if (data.type === "failed") return reject(new Error(data.message));
      if (data.type === "variant") return void doors.onVariant?.(data.entry, data.done);
      if (data.what === "write") return void answer(data.seq, () => doors.write(data.args.path, data.args.bytes));
      if (data.what === "append") {
        const { path, bytes, expectSize } = data.args;
        return void answer(data.seq, async () => {
          if (!doors.append) throw new Error("this page cannot append to a file");
          return doors.append(path, bytes, expectSize === undefined ? {} : { expectSize });
        });
      }
      return void answer(data.seq, async () => {
        if (!doors.readLink) throw new Error("this page has no 3D kernel to build a link's part");
        return doors.readLink(data.args);
      });
    };
    port.postMessage({ type: "run", job });
  });
}

type Runner = (input: CodeRunInput) => Promise<CodeRunOutput>;
/** The 3D kernel's `observe` of a document's text, as the page's door answers it ({ observation, meshes }). */
export type ObserveText = (docText: string, params: { digest: string; materials: unknown[] }) => Promise<{ observation?: unknown; meshes?: { id: string; positions: string; indices: string }[] } | null>;

/**
 * A link's part built by the page's 3D kernel at a variant's lengths, as `commandagi study run` builds it
 * (local-host/studies.mjs `linkReader`): the part's code run once (`run`, the code sandbox: runInWorker in the page), its graph with the
 * variant's values set, observed by `observe` with the materials tables along the study's search path (`materials`:
 * materials.js materialsAlong of them). `file`: the definition, a path in the study's folder; `read(path)` → a file's
 * text there, or null. → readLink.
 */
export function pageLinkReader({ file, read, observe, materials, run }: { file: string; read: (path: string) => Promise<string | null>; observe: ObserveText; materials: unknown[]; run: Runner }) {
  const graphs = new Map<string, Promise<unknown>>();
  const graphOf = (at: string) => {
    if (!graphs.has(at))
      graphs.set(
        at,
        (async () => {
          const text = await read(at);
          if (text === null) throw new Error(`${at} is not in the study's folder`);
          const out = await run({ path: at.split("/").pop() ?? at, source: text, inputs: {} });
          if (!out.graph) throw new Error(`${at} declares no 3D document`);
          return out.graph;
        })(),
      );
    return graphs.get(at)!;
  };
  return async ({ cad, values }: LinkAsk) => {
    const at = linkPartPath(file, cad);
    const { docText, parameters } = linkPartDoc((await graphOf(at)) as never, values);
    return { bodies: linkPartBodies(at, values, await observe(docText, { digest: "", materials })), parameters };
  };
}
