// THE FRONTIER: what the feature cache's steps wrote, as binary BRep another kernel continues from.
//
// The feature cache (`./feature-cache.ts`) keeps a step's change as the kernel's shapes, so it serves one kernel alone:
// a page worker that stopped when idle, or a second worker that takes a document, rebuilds every step again. The
// frontier keeps the same steps, by the same keys (`stepKeyer` in `./rebuild.ts`), with each body the step wrote (and
// each tool it made) as binary BRep. A rebuild in any kernel of the same engine and build that finds a step's key here
// reads the bodies from those bytes and does not run the step.
//
// BINARY, AND ONLY BYTES THAT READ BACK AS THEMSELVES. BRep text holds 15 significant digits: a vertex at
// 15.046999999999999 reads back at 15.047, and the observation of the body read differs from the body's (the text
// still reads back as itself, so the text is no test of it). Binary BRep holds each number as it is, and our occt-wasm
// build reads it back exactly: stock OCCT normalised each direction it read (a direction one ULP off unit, or a zero
// with a sign, came back changed) and computed axis systems and locations again, so 499 of 1125 steps of the seed
// documents did not settle (docs/research/3d-performance.md § every step settles). `settledBytes` stays the guard: a
// step is kept only when every shape it wrote reads back as the same bytes, and any other step runs again in the far
// kernel. `eval/scripts/frontier-cache.test.ts` holds a rebuild continued in a second kernel to that kernel's full
// rebuild, byte for byte, over the seed documents, and holds every step to settling.
import type { Id } from "@commandagi/3d-core/ids";
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import type { Body, StepDelta } from "./rebuild";

/** A step's change with its shapes as binary BRep: `StepDelta` outside the kernel. */
export interface FrontierDelta {
  kind: "frontier";
  out: ({ pass: string } | { body: Omit<Body, "shape" | "instance">; brep: Uint8Array; same: boolean })[];
  results: [Id, { tool: Uint8Array | null; operation: StepDelta["results"][number][1]["operation"] }][];
  records: StepDelta["records"];
  sets: StepDelta["sets"];
  meshBodies: StepDelta["meshBodies"];
  extras: StepDelta["extras"];
  threadCuts: StepDelta["threadCuts"];
  holeCuts: StepDelta["holeCuts"];
  snapshotted: Id[];
}

/** What a store keeps for one document (`frontierScope`): its steps, oldest first. */
export interface FrontierBlob {
  entries: [string, FrontierDelta][];
}

export interface FrontierBounds {
  /** The most steps kept for one document. */
  maxEntries: number;
  /** The most binary BRep kept for one document, in bytes. */
  maxBytes: number;
}

export const DEFAULT_FRONTIER_BOUNDS: FrontierBounds = { maxEntries: 512, maxBytes: 64 * 1024 * 1024 };

/**
 * `shape` in binary BRep when it reads back as itself (read and written again, the same bytes), else null: only such
 * bytes continue exactly in another kernel.
 */
export function settledBytes(occ: OccApi, shape: ShapeHandle): Uint8Array | null {
  const bytes = occ.exportBREPBinary?.(shape);
  if (!bytes) return null;
  const read = occ.importBREPBinary!(bytes);
  if (read.length !== 1) return null;
  const again = occ.exportBREPBinary!(read[0]!);
  return again && again.length === bytes.length && again.every((b, i) => b === bytes[i]) ? bytes : null;
}

const bytesOf = (d: FrontierDelta) =>
  d.out.reduce((n, t) => n + ("brep" in t ? t.brep.byteLength : 0), 0) + d.results.reduce((n, [, r]) => n + (r.tool?.byteLength ?? 0), 0);

/** `d` with its shapes as settled binary BRep, or null when one of them is not (`settledBytes`) or is a placed copy. */
export function frontierDeltaOf(occ: OccApi, d: StepDelta): FrontierDelta | null {
  const out: FrontierDelta["out"] = [];
  for (const t of d.out) {
    if ("pass" in t) {
      out.push(t);
      continue;
    }
    if (t.body.instance) return null;
    const brep = settledBytes(occ, t.body.shape);
    if (brep == null) return null;
    const { shape: _s, instance: _i, ...body } = t.body;
    out.push({ body, brep, same: t.same });
  }
  const results: FrontierDelta["results"] = [];
  for (const [k, r] of d.results) {
    const tool = r.tool == null ? null : settledBytes(occ, r.tool);
    if (r.tool != null && tool == null) return null;
    results.push([k, { tool, operation: r.operation }]);
  }
  return { ...d, kind: "frontier", out, results };
}

/**
 * The steps of one document kept as binary BRep, least recently used first out. A rebuild reads it (`get`) and queues
 * the steps it ran (`queue`): writing a shape's bytes and reading them back costs about as much as the step, so it is
 * not done on the edit's path. Its owner settles the queue when idle (`settle`), while the feature cache still holds
 * those steps' shapes, and writes `blob()` to a store when `dirty`.
 */
export class Frontier {
  private readonly entries = new Map<string, FrontierDelta>();
  private bytes = 0;
  /** Whether a step was added since the last `blob()`. */
  dirty = false;
  hits = 0;
  /** Steps written, and steps not written because a shape they wrote did not read back as itself. */
  written = 0;
  unsettled = 0;

  constructor(readonly bounds: FrontierBounds = DEFAULT_FRONTIER_BOUNDS, from?: FrontierBlob) {
    for (const [k, d] of from?.entries ?? []) this.add(k, d);
    this.dirty = false;
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): FrontierDelta | undefined {
    const d = this.entries.get(key);
    if (!d) return undefined;
    this.entries.delete(key);
    this.entries.set(key, d);
    this.hits++;
    return d;
  }

  /** The keys of the steps a rebuild ran, to be written by `settle`. */
  private readonly queued = new Set<string>();

  queue(key: string): void {
    this.queued.delete(key);
    this.queued.add(key);
  }

  get pending(): number {
    return this.queued.size;
  }

  /**
   * Write each queued step the feature cache still keeps, as it keeps it now (`kept`): a later rebuild may have kept it
   * again with its own copies, and the shapes it held before released. A step the cache dropped is not written. `occ`
   * is the kernel whose shapes they are.
   */
  settle(occ: OccApi, kept: (key: string) => StepDelta | undefined): void {
    for (const key of [...this.queued]) {
      this.queued.delete(key);
      if (this.entries.has(key)) continue;
      const d = kept(key);
      if (!d) continue;
      const far = frontierDeltaOf(occ, d);
      if (far) this.put(key, far);
      else this.unsettled++;
    }
  }

  put(key: string, d: FrontierDelta): void {
    this.add(key, d);
    this.written++;
    this.dirty = true;
  }

  private add(key: string, d: FrontierDelta): void {
    const was = this.entries.get(key);
    if (was) this.bytes -= bytesOf(was);
    this.entries.delete(key);
    this.entries.set(key, d);
    this.bytes += bytesOf(d);
    while (this.entries.size > this.bounds.maxEntries || (this.bytes > this.bounds.maxBytes && this.entries.size > 1)) {
      const [oldest, gone] = this.entries.entries().next().value!;
      this.entries.delete(oldest);
      this.bytes -= bytesOf(gone);
    }
  }

  /** What a store keeps: plain data that `structuredClone` and IndexedDB copy. */
  blob(): FrontierBlob {
    this.dirty = false;
    return { entries: [...this.entries] };
  }
}
