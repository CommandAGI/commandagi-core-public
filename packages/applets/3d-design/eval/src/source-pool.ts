// THE SOURCE WORKERS: a pool of kernels, each in a worker of its own, that build placed STEP and IGES files as sources
// (`ui/model/sources.ts`). One implementation for the page (Web Workers: ./engine-worker.ts) and the 3D service
// (worker_threads: ./source-worker.ts), so an assembly's files are built at once wherever it is built; the engine keeps
// what they built (./source-cache.ts). No Node module and no DOM here: each place hands its own worker (`PoolWorker`).
import type { OcctKernel } from "occt-wasm";
import { measureSince } from "./timing.js";
import { buildSource, joinedSource, sourcePart, sourceShape, translatedSource, type BuiltSource, type SourcePart, type SourceParts } from "@commandagi/app-3d-design/ui/model/sources";
import type { MeshData } from "@commandagi/app-3d-design/ui/kernel/occ/api";
import type { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import type { SourceBuilder } from "./source-cache.js";

/** A source worker as the pool drives it: a Web Worker or a worker thread, wrapped by its place. */
export interface PoolWorker {
  post(message: Record<string, unknown>): void;
  /** `data`: each message the worker sends; `failed`: the worker could not start or died. */
  listen(data: (message: Record<string, unknown>) => void, failed: (reason: string) => void): void;
  /** End the worker and free its kernel (`idleMs`). */
  stop?(): void;
  /** Whether it holds a job: a worker thread keeps its process alive only then. */
  busy?(holding: boolean): void;
}

/** A file of at least this many bytes is built in parts by three workers at once. */
export const SPLIT_BYTES = 4 * 1024 * 1024;

/**
 * `size` workers at most (each holds a kernel's memory), started when a job needs one. A worker that is free takes the
 * largest job waiting: the page sends files as it reads them, and the longest build must not wait behind small ones. A
 * large file (`splitBytes`) is built in parts: one worker reads it and hands over its BRep text, then makes its
 * triangles, while two others observe its box and mass, and its faces, edges and vertices, from that text
 * (`ui/model/sources.ts` `joinedSource`: the same source as one kernel makes). The exocortex helmet's shell parts (15
 * and 18 MB) were the last sources built, by seconds.
 *
 * `idleMs`: a worker with no job for that long is stopped, so a long-lived process (the 3D service) does not hold eight
 * kernels' memory after one large assembly. The page keeps its workers for the next open.
 */
export function sourcePool(spawnWorker: () => PoolWorker, size: number, { splitBytes = SPLIT_BYTES, idleMs }: { splitBytes?: number; idleMs?: number } = {}): SourceBuilder {
  const idle: PoolWorker[] = [];
  const idleSince = new Map<PoolWorker, ReturnType<typeof setTimeout>>();
  /** The workers that ended (stopped idle, or died): each counted out of `started` once. */
  const ended = new WeakSet<PoolWorker>();
  const rest = (w: PoolWorker) => {
    w.busy?.(false);
    idle.push(w);
    if (idleMs === undefined || !w.stop) return;
    const t = setTimeout(() => {
      idleSince.delete(w);
      const at = idle.indexOf(w);
      if (at < 0) return;
      idle.splice(at, 1);
      ended.add(w);
      started--;
      w.stop!();
    }, idleMs);
    (t as { unref?(): void }).unref?.();
    idleSince.set(w, t);
  };
  const wake = (w: PoolWorker) => {
    clearTimeout(idleSince.get(w));
    idleSince.delete(w);
    return w;
  };
  let started = 0, next = 0;
  /** A job: its message, and what it does with each reply (true when the worker is done with it). */
  type Job = { id: number; size: number; message: Record<string, unknown>; reply(data: Record<string, unknown>): boolean; fail(e: Error): void };
  const queue: Job[] = [];
  const pending = new Map<number, { job: Job; worker: PoolWorker }>();
  const spawn = (): PoolWorker => {
    started++;
    const w = spawnWorker();
    w.listen(
      (data) => {
        const p = pending.get(data?.id as number);
        if (!p) return;
        const done = data.error !== undefined ? (p.job.fail(new Error(String(data.error))), true) : p.job.reply(data);
        if (!done) return;
        pending.delete(data.id as number);
        rest(w);
        dispatch();
      },
      // A source worker that cannot start or dies fails what it holds: the engine builds that file itself.
      (reason) => {
        // A dead worker leaves the pool, so the next job starts another.
        if (!ended.has(w)) {
          ended.add(w);
          started--;
          const at = idle.indexOf(w);
          if (at >= 0) idle.splice(at, 1);
          wake(w);
          w.stop?.();
        }
        for (const [id, p] of pending) if (p.worker === w) {
          pending.delete(id);
          p.job.fail(new Error(`a source worker failed: ${reason}`));
        }
      },
    );
    return w;
  };
  const dispatch = () => {
    while (queue.length && (idle.length || started < size)) {
      const w = idle.length ? wake(idle.pop()!) : spawn();
      queue.sort((x, y) => y.size - x.size);
      const job = queue.shift()!;
      pending.set(job.id, { job, worker: w });
      w.busy?.(true);
      w.post({ id: job.id, ...job.message });
    }
  };
  /** Send `message` to the next free worker; `reply` settles it from the worker's replies. */
  const ask = <T>(size: number, message: Record<string, unknown>, reply: (data: Record<string, unknown>, settle: (v: T) => void) => boolean) =>
    new Promise<T>((resolve, reject) => {
      queue.push({ id: ++next, size, message, reply: (d) => reply(d, resolve), fail: reject });
      dispatch();
    });
  return async (format: "step" | "iges", data: string): Promise<BuiltSource> => {
    if (data.length < splitBytes) return ask<BuiltSource>(data.length, { format, data }, (d, settle) => (settle(d.source as BuiltSource), true));
    let handed!: (breps: string[]) => void;
    const text = new Promise<string[]>((r) => (handed = r));
    const mesh = ask<MeshData>(data.length, { format, data, split: true }, (d, settle) => {
      if (d.breps) return handed(d.breps as string[]), false;
      return settle(d.mesh as MeshData), true;
    });
    // The worker reads the file and hands over its BRep text before its triangles; a file it cannot read fails both.
    const breps = await Promise.race([text, mesh.then(() => text)]);
    const part = <P extends SourcePart>(name: P) => ask<SourceParts[P]>(data.length, { part: name, breps }, (d, settle) => (settle(d.part as SourceParts[P]), true));
    const [m, mass, topology] = await Promise.all([mesh, part("mass"), part("topology")]);
    return joinedSource(breps, { mesh: m, mass, topology });
  };
}

/**
 * A source worker's answer to one message: builds what it is sent in its own kernel, and keeps none of its shapes after.
 *   ← { id, format, data }            → { id, source }
 *   ← { id, format, data, split }     → { id, breps }, then { id, mesh }
 *   ← { id, part, breps }             → { id, part }          (`mass` or `topology`, of the BRep text)
 *                                     → { id, error }         (any of them)
 */
export function sourceWorkerAnswer(kernel: Promise<{ occt: OcctKernel; api: OccApiImpl }>, post: (message: Record<string, unknown>) => void) {
  return async (data: Record<string, unknown> | null | undefined) => {
    const { id, format, data: text, split, part, breps } = (data ?? {}) as { id?: number; format: "step" | "iges"; data: string; split?: boolean; part?: SourcePart; breps: string[] };
    try {
      const { occt, api } = await kernel;
      const mark = occt.checkpoint();
      // Each phase as a User Timing measure, named by the file's size: a trace of the page (DevTools' Performance
      // panel, or CDP's blink.user_timing) shows which file's translate, triangles, mass or topology took how long.
      const of = `${((text?.length ?? breps?.reduce((n: number, b: string) => n + b.length, 0) ?? 0) / 1e6).toFixed(1)} MB`;
      const timed = <T>(phase: string, run: () => T): T => {
        const t0 = performance.now();
        try {
          return run();
        } finally {
          measureSince(`kernel-source ${phase} ${of}`, t0);
        }
      };
      try {
        // Copied, not transferred: a mesh's arrays may be views of one buffer.
        if (part) post({ id, part: timed(part, () => sourcePart(api, sourceShape(api, breps), part)) });
        else if (split) {
          const read = timed("translate", () => translatedSource(api, format, text));
          post({ id, breps: read });
          post({ id, mesh: timed("mesh", () => sourcePart(api, sourceShape(api, read), "mesh")) });
        } else post({ id, source: timed("build", () => buildSource(api, format, text)) });
      } finally {
        for (let h = mark; h < occt.checkpoint(); h++) occt.release(h as never);
      }
    } catch (e) {
      post({ id, error: String((e as Error)?.message || e) });
    }
  };
}
