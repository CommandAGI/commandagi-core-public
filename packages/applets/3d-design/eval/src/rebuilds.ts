// The documents this process rebuilt last, kept by their text, so that the operations a caller asks one after another
// about one document (observe, then export, then two measures) cost one rebuild and not one each.
//
// A rebuild's output is a function of the document's text and the kernel alone (`./observe-cache.ts`), and the
// kernel's shape store keeps every shape a rebuild made, so a kept result stays valid: its handles are still shapes.
// The operations only read it; what they make (a projection, a compound) is new shapes beside it.
//
// The shapes of a rebuild that is no longer kept, and that no kept rebuild resumed from, are released, so a long-running
// service does not grow with each document. While a request is in flight (`holdingRequest`) nothing is released: it may
// still read a result that was evicted meanwhile. The last request to end releases them.
//
// A document's placed STEP and IGES files are built as sources first, as the page builds them (./source-cache.ts): in
// the service's source workers when they are large (./source-worker.ts), and kept in memory by their sha256, so the two
// plans that price the exocortex helmet build its 122 files once, at once, and a rebuild only places them.
import type { deserializeDocument } from "@commandagi/3d-core/io";
import type { PlacedAssembly, PlacedDocuments } from "@commandagi/3d-core/linked-parts";
import { frontierScope, rebuild, type RebuildOptions, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { Frontier, type FrontierBlob } from "@commandagi/app-3d-design/ui/model/frontier";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { FeatureCache } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { getKernel, onKernelReset, type NodeKernel } from "./kernel.js";
import { linkedRequest, partDigests, type LinkedParts } from "./linked-request.js";
import { documentKey } from "./observe-cache.js";
import { buildSource, createSourceProvider } from "./source-cache.js";
import { serviceSourcePool } from "./source-worker.js";
import { diskFrontierStore } from "./frontier-disk.js";
import type { KeptStore } from "./source-cache.js";

export { linkedRequest, loadedParts, type LinkedParts } from "./linked-request.js";

export interface Rebuilt {
  kernel: NodeKernel;
  /** The document as every operation reads it: what its placed files state of themselves resolved into it. */
  doc: ReturnType<typeof deserializeDocument>;
  result: ReturnType<typeof rebuild>;
  /** The documents the build placed, by key: the files sent, and the bodies a placed assembly makes itself. */
  placed: PlacedDocuments;
  /** The placed assemblies the document's members came from (a STEP file's sub-assemblies). */
  assemblies: PlacedAssembly[];
}

/** How many rebuilds are kept: a caller works on one document at a time, and a host serves a few callers. */
const KEEP = 4;
const kept = new Map<string, Rebuilt>();
/** The rebuilds whose shapes each kept result holds: its own, and the ones it resumed from. */
const held = new Map<string, Set<number>>();
/** Each rebuild's shapes, by its number: the ids `[from, to)`. */
const spans = new Map<number, [number, number]>();
let rebuilds = 0;
let inFlight = 0;
/** Rebuilds run and rebuilds answered from what was kept, for the checks. */
export const rebuildCounts = { built: 0, kept: 0 };

/**
 * Each feature's state, by the hash of its inputs (`ui/model/feature-cache.ts`): an edit rebuilds the features from the
 * one it reaches on. An entry holds shapes of the rebuilds kept (`sweep`); the others are dropped with their shapes.
 */
export const featureCache = new FeatureCache<StepEntry>();

// A kernel that trapped is replaced (./kernel.ts): its rebuilds, their shapes and the feature cache's steps are of that
// kernel, so they are forgotten, not released (its memory goes with it). The sources are plain data, but their builder
// holds the kernel, so the provider is made again.
onKernelReset(() => {
  kept.clear();
  held.clear();
  spans.clear();
  featureCache.clear();
  sources = null;
});

/** Release the shapes no kept result holds. */
function sweep(kernel: NodeKernel) {
  if (inFlight > 0) return;
  const keep = new Set<number>();
  for (const generations of held.values()) for (const g of generations) keep.add(g);
  featureCache.retainGenerations(keep);
  for (const [g, [from, to]] of spans) {
    if (keep.has(g)) continue;
    kernel.occ.releaseRange(from, to);
    spans.delete(g);
  }
}

/** Run a request: the results it reads stay valid until it ends, even if other rebuilds evict them. */
export async function holdingRequest<T>(work: () => Promise<T>): Promise<T> {
  inFlight++;
  try {
    return await work();
  } finally {
    inFlight--;
    if (inFlight === 0) sweep(await getKernel());
  }
}

/**
 * Each document's frontier (`ui/model/frontier.ts`), on disk where the host names a folder (`THREED_FRONTIER_DIR`,
 * ./frontier-disk.ts): a service started again continues each document from it. Read once a document, the last few
 * held in memory, its new steps settled and written once the service has been idle `FRONTIER_WRITE_MS`.
 */
const FRONTIER_BOUNDS = { maxEntries: 4096, maxBytes: 64 * 1024 * 1024 };
const FRONTIER_WRITE_MS = 1500;
const FRONTIERS_HELD = 4;
let frontierStore: KeptStore<FrontierBlob> | null | undefined;
const frontiers = new Map<string, Frontier>();
const frontierWrites = new Map<string, ReturnType<typeof setTimeout>>();
/** Frontier steps read and written by this process, for the checks. */
export const frontierCounts = { read: 0, written: 0 };
/** Set the folder the frontiers are kept in (null: none); by default `THREED_FRONTIER_DIR`'s. */
export function useFrontierDir(dir: string | null): void {
  frontierStore = dir ? diskFrontierStore(dir) : null;
  frontiers.clear();
}
async function frontierFor(scope: string): Promise<Frontier | undefined> {
  if (frontierStore === undefined) useFrontierDir(process.env.THREED_FRONTIER_DIR || null);
  if (!frontierStore) return undefined;
  let f = frontiers.get(scope);
  if (!f) f = new Frontier(FRONTIER_BOUNDS, await frontierStore.get(scope).catch(() => undefined));
  frontiers.delete(scope);
  frontiers.set(scope, f);
  while (frontiers.size > FRONTIERS_HELD) frontiers.delete(frontiers.keys().next().value!);
  return f;
}
function writeFrontier(scope: string, f: Frontier, kernel: NodeKernel): void {
  if (!frontierStore || !f.pending) return;
  const store = frontierStore;
  clearTimeout(frontierWrites.get(scope));
  const timer = setTimeout(() => {
    frontierWrites.delete(scope);
    // The steps the last rebuilds ran, written while the feature cache still holds their shapes.
    const before = f.written;
    f.settle(kernel.occ as never, (k) => {
      const kept = featureCache.peek(k);
      return kept?.kind === "delta" ? kept : undefined;
    });
    frontierCounts.written += f.written - before;
    if (f.dirty) void store.put(scope, f.blob()).catch(() => undefined);
  }, FRONTIER_WRITE_MS);
  timer.unref?.();
  frontierWrites.set(scope, timer);
}

/** The sources of the placed files, by their sha256: the service's kernel builds small ones, its workers the rest. */
let sources: ReturnType<typeof createSourceProvider> | null = null;
function sourcesFor(kernel: NodeKernel) {
  // A source is plain data (BRep text, triangles, an observation): the shapes a build here made are released at once.
  const local = (format: "step" | "iges", data: string) => {
    const mark = kernel.occ.checkpoint();
    try {
      return buildSource(kernel.occ, format, data);
    } finally {
      kernel.occ.releaseRange(mark, kernel.occ.checkpoint());
    }
  };
  return (sources ??= createSourceProvider("service", local, { pool: serviceSourcePool() }));
}
/** Sources found in memory, and built, by the rebuilds of this process (a check's report). */
export const sourceCounts = () => ({ ...(sources?.counts ?? { memory: 0, store: 0, built: 0 }) });

/** `parts`: the files the document places. A rebuild is a function of the text AND of them, so both are its key. */
export async function rebuildDocument(docText: string, parts?: LinkedParts, final?: (doc: ThreeDDocument) => RebuildOptions["final"]): Promise<Rebuilt> {
  const kernel = await getKernel();
  const partsText = parts ? JSON.stringify(Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : 1))) : "";
  const key = documentKey(parts ? `${docText}\u0000${partsText}` : docText);
  const hit = kept.get(key);
  if (hit) {
    // Re-insert: a Map iterates in insertion order, so the first key is the least recently used.
    kept.delete(key);
    kept.set(key, hit);
    rebuildCounts.kept++;
    return hit;
  }
  const prepared = parts ? await sourcesFor(kernel).prepare(parts) : null;
  const named = (prepared?.parts ?? parts) as LinkedParts | undefined;
  const { doc, linked, placed, assemblies } = linkedRequest(docText, named);
  // Read before the rebuild takes its generation: nothing awaits between that and its end.
  const scope = frontierScope(doc as ThreeDDocument, kernel as never);
  const frontier = await frontierFor(scope);
  const n = ++rebuilds;
  featureCache.generation = n;
  const mark = kernel.occ.checkpoint();
  let out: Rebuilt | undefined;
  try {
    // `final`: each body as soon as it is final (`RebuildOptions.final`); a rebuild kept from before tells none.
    const told = final?.(doc);
    const hits = frontier?.hits ?? 0;
    out = { kernel, doc, placed, assemblies, result: rebuild(doc, kernel as never, linked, { ...(told ? { final: told } : {}), cache: featureCache, ...(frontier ? { frontier } : {}), ...(named ? { partDigests: partDigests(named) } : {}), ...(prepared?.sources.size ? { sources: prepared.sources } : {}) }) };
    if (frontier) {
      frontierCounts.read += frontier.hits - hits;
      writeFrontier(scope, frontier, kernel);
    }
  } finally {
    spans.set(n, [mark, kernel.occ.checkpoint()]);
    if (out) {
      const generations = featureCache.generationsUsedBy(n);
      generations.add(n);
      held.set(key, generations);
    }
  }
  rebuildCounts.built++;
  kept.set(key, out);
  if (kept.size > KEEP) {
    const oldest = kept.keys().next().value!;
    kept.delete(oldest);
    held.delete(oldest);
  }
  sweep(kernel);
  return out;
}
