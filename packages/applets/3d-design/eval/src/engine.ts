// The 3D kernel's `observe` and `check` anywhere JavaScript and WebAssembly run: the page's kernel worker
// (./engine-worker.ts) and a Node test give it the same occt-wasm binary as the service (./occ.ts) and a PlaneGCS
// backend, and it answers the kernel contract's `observe` and `check` as the service's `/v1/observe` and `/v1/check` do
// (./main.ts), from the same code (./observe-core.ts; `@commandagi/3d-core/design-checks` with the kernel's half,
// `ui/model/check-geometry.ts`). No Node module here, nothing kept between calls but the feature cache (the state after
// each feature of the last two rebuilds, so an edit rebuilds from the feature it reaches), no GLB (the page draws the meshes; a
// caller that wants a GLB asks the service). Its other ops are 404, so a call of them falls to the next place
// (packages/domain/world/kernels.js).
//
// A page result is never evidence (docs/integrity.md § kernel results): it was computed on the person's own device.
import type { OcctKernel } from "occt-wasm";
import { measureSince } from "./timing.js";
import { revisionOf, spans as spanRecorder, type SpanTags } from "@commandagi/world/spans.js";
import type { GcsApi } from "@commandagi/gcs-core";
import { OccApiImpl } from "@commandagi/app-3d-design/ui/kernel/occ/impl";
import { frontierScope, placedBuildKey, rebuild, rebuildYielding, type RebuildOptions, type StepEntry } from "@commandagi/app-3d-design/ui/model/rebuild";
import { Frontier, type FrontierBlob, type FrontierDelta } from "@commandagi/app-3d-design/ui/model/frontier";
import { readyGroups } from "@commandagi/app-3d-design/ui/model/ready-groups";
import { focusedBody } from "@commandagi/app-3d-design/ui/model/focus";
import { observeBody } from "@commandagi/app-3d-design/ui/model/observe";
import { upTo } from "./split-build.js";
import { placedBuildOf, type PlacedBuild, type PlacedResult } from "@commandagi/app-3d-design/ui/model/placed-builds";
import type { BodyObservation } from "@commandagi/3d-core/observation";
import type { ShapeHandle } from "@commandagi/app-3d-design/ui/kernel/occ/api";
import { FeatureCache, keyText, sha256Hex } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { bodyStream, endChunk, forCaller, observeBuild, observeRebuilt, observeResult, type ObserveChunk, type ObservedBody } from "./observe-core.js";
import { encodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { NeedParts, createMeshStore, linkedRequest, partDigests, type LinkedParts } from "./linked-request.js";
import { checkGeometry } from "@commandagi/app-3d-design/ui/model/check-geometry";
import { atQuantities, checksWithoutBuild, checksWithoutGeometry, chosenPlan, runDesignChecks, withNotMeasured, type CheckDevices, type NotMeasured } from "@commandagi/3d-core/design-checks";
import type { EngineeringMaterial } from "@commandagi/3d-core/engineering";
import { BuildFailedError, assertBuilt } from "@commandagi/3d-core/build-status";
import type { BuiltSource } from "@commandagi/app-3d-design/ui/model/sources";
import { buildSource, createSourceProvider, type KeptStore, type SourceOptions } from "./source-cache.js";
import { isKernelTrap, watchTraps } from "./kernel-trap.js";
import { checkExport, checkMeasures, checkTessellate, exportBuilt, interferenceBuilt, measureBuilt, tessellateBuilt, type Built } from "./built-ops.js";

/**
 * The ops this engine answers; the rest are 404 (packages/appkit/workbench/page-kernel.js `PAGE_KERNEL_OPS` names the
 * same). `preview` is the page's own: the 3D service has none.
 */
export const ENGINE_OPS = ["observe", "check", "preview"] as const;

/**
 * The ops it answers on a finished build, too (./built-ops.ts): the page asks them of it only when no door has the 3D
 * kernel (page-kernel.js `PAGE_FALLBACK_OPS`); the Durable Object (./kernel-object.ts) does not offer them.
 */
export const BUILT_OP_NAMES = ["export", "measure", "interference", "tessellate"] as const;

/** The ops on a finished build (./built-ops.ts), the same code the 3D service answers them with: `{ name: run }`. */
const BUILT_OPS: Record<string, { check: (params: Record<string, unknown>) => void; run: (built: Built, params: Record<string, unknown>) => unknown }> = {
  export: { check: (p) => checkExport(p as never), run: (b, p) => exportBuilt(b, p as never) },
  measure: { check: (p) => checkMeasures(p.measures), run: (b, p) => measureBuilt(b, p.measures as never) },
  interference: { check: () => {}, run: (b, p) => interferenceBuilt(b, p as never) },
  tessellate: { check: (p) => checkTessellate(p as never), run: (b, p) => ({ bodies: tessellateBuilt(b, p as never) }) },
};

/**
 * THE ANSWER OF `preview` (the editor's live preview of an operation before Apply; docs/formats.md § tool first, and a live preview before Apply):
 * the triangles of each body whose shape is not the one the last observe of the same document (by its id) built, the
 * ids of the bodies that are, and the features that failed. No observation (faces, edges, masses), no checks.
 */
export interface PreviewAnswer {
  bodies: BodyMeshTransfer[];
  unchanged: string[];
  errors: Record<string, string>;
  /** The features the feature cache answered: every one before the edited feature, when the cache held them. */
  reused: string[];
  ms: { rebuild: number; mesh: number };
}

/**
 * The page's own call before an observe or a check (`params` { parts? }): start the kernel and the builds of the
 * placed STEP and IGES files `parts` names that it does not keep, and answer at once (202). It answers nothing about the document; the observe that follows waits for the builds
 * (./source-cache.ts `warm`). Not an op of the contract.
 */
export const PREPARE_PATH = "/v1/prepare";

/** The page's own calls of a split build (`splitOp`): not ops of the contract, and no other place answers them. */
export const SPLIT_PATHS = { groups: "/v1/groups", group: "/v1/group" } as const;

/** How many keys of built groups' leading features a kernel remembers for the split's estimate (`builtGroups`). */
const KEPT_GROUP_KEYS = 16384;

/** How many observed documents wait to have their groups marked built, at the next groups request (`observedDocs`). */
const MARK_OBSERVED = 4;

/**
 * The keys of a ready group's leading features: the i-th is the hash (FNV-1a, two 32-bit lanes) of what the step key
 * reads of the document but the steps' results (`./rebuild.ts` stepKeyer): the document but its features, parameters,
 * presentation and body rows, then each of the first i + 1 features' fields and its body row, in order. The parameters
 * are written into the features' fields already. The last is the whole group's key.
 */
function groupKeys(doc: { features: Record<string, unknown>; bodyMeta?: unknown }, features: readonly string[]): string[] {
  const { features: _f, parameters: _p, presentation: _q, bodyMeta: _b, ...rest } = doc as Record<string, unknown>;
  const rows = (doc.bodyMeta ?? {}) as Record<string, unknown>;
  let a = 0x811c9dc5, b = 0x01000193, n = 0;
  const feed = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = Math.imul(b ^ c, 0x85ebca6b) >>> 0;
    }
    n += text.length;
  };
  feed(JSON.stringify(rest));
  return features.map((id) => {
    feed(JSON.stringify([doc.features[id] ?? null, rows[id] ?? null]));
    return `${a.toString(36)}.${b.toString(36)}.${n}`;
  });
}

export interface EngineAnswer {
  status: number;
  body: Record<string, unknown>;
}

/** The answer to a request whose caller cancelled it before the kernel started on it: nothing was built. */
export const CANCELLED: EngineAnswer = { status: 499, body: { error: "cancelled" } };

export interface Engine {
  /**
   * The contract: `POST /v1/<op>` with `request`, or `GET /v1/health` with `request` null. `cancelled`: whether the
   * caller no longer wants the answer, read before the rebuild starts (a rebuild, once started, runs to its end).
   */
  handle(path: string, request: unknown, cancelled?: () => boolean, emit?: (chunk: ObserveChunk) => void): Promise<EngineAnswer>;
  /** The kernel's shapes and WebAssembly memory now, and the rebuilds whose shapes the feature cache keeps (a leak check). */
  stats(): { shapes: number; memoryBytes: number; rebuilds: number };
  /**
   * The ready groups of the document the last observe built (once: the next call is null until another builds), each
   * with its features' kinds: the page holds them for the next edit's split, so no edit asks for them
   * (page-kernel.js `editGroups`), and every feature's kind (`kinds`), which with the answer's `featureMs` rates each
   * kind of feature on the page (`kindRate`). A document that places files or runs code has no groups; null after a
   * warm-up's.
   */
  groupMap(): { doc: string; groups: unknown[]; kinds: Record<string, string> } | null;
}

/**
 * The page's feature cache: the shapes of two rebuilds at most (the document being edited, and one other), and 2048
 * steps. A phone's WebView has less memory than the service (docs/research/cad-kernels.md § 2026-11-03). An assembly
 * is a step per placement: the exocortex helmet is 418, which 256 entries could not hold, so its checks rebuilt it from
 * the start after the editor had built it.
 */
const KEEP_REBUILDS = 2;
/** Observations kept: an assembly and the documents it places (the exocortex helmet places 11). */
const KEEP_OBSERVED = 16;
const PAGE_FEATURE_CACHE_BOUNDS = { maxEntries: 2048, maxBytes: 128 * 1024 * 1024 };

/**
 * The frontier a page worker keeps for each document (`ui/model/frontier.ts`): the steps it ran, as binary BRep, in
 * IndexedDB. A worker stops after 20 s idle (page-kernel.js `IDLE_STOP_MS`) and its feature cache goes with it; the
 * next edit continues from the frontier and runs only the steps it reaches and those not kept. At most 16 MB of BRep a
 * document, written once the engine has been idle for `FRONTIER_WRITE_MS`, and the last few documents held in memory.
 * The store bounds what it keeps against the browser's quota (./frontier-store.ts).
 */
const PAGE_FRONTIER_BOUNDS = { maxEntries: 1024, maxBytes: 16 * 1024 * 1024 };
const FRONTIER_WRITE_MS = 1500;
const FRONTIERS_HELD = 4;


/** Runs `run` and records it as a User Timing measure `kernel <phase>` (a trace of the page names where an open's seconds went). */
function measured<T>(phase: string, run: () => T): T {
  const t0 = performance.now();
  try {
    return run();
  } finally {
    measureSince(`kernel ${phase}`, t0);
  }
}

/** A request's placed files as one hash, of each one's (`partDigests`). */
const partsDigest = (digests: ReadonlyMap<string, string>): string => sha256Hex(keyText([...digests].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));

const unavailable = (reason: string, restart = false): EngineAnswer => ({ status: 503, body: { error: "kernel_unavailable", reason, ...(restart ? { restart: true } : {}) } });
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const plain = (o: unknown): o is Record<string, unknown> => !!o && typeof o === "object" && !Array.isArray(o);

/**
 * What a body's shape is, to compare two rebuilds' bodies: the feature cache's kept state it stands for, else its
 * handle. A body the cache resumed is a twin of the kept shape, a new handle in each rebuild (`RebuildResult.keptAs`).
 */
const shapeState = (result: { keptAs?: ReadonlyMap<ShapeHandle, number> }, shape: ShapeHandle): string => {
  const kept = result.keptAs?.get(shape);
  return kept === undefined ? `shape ${shape}` : `kept ${kept}`;
};

/**
 * A trap of the WebAssembly (out of memory, unreachable; ./kernel-trap.ts): the heap may be damaged, so this engine
 * answers no more, and its host starts a fresh kernel (`restart`).
 */
const isTrap = (e: unknown) => e instanceof RangeError || isKernelTrap(e);

/**
 * `occt`: one occt-wasm kernel (loadOcct); `gcs`: a PlaneGCS backend; `build`: this engine's build id (`ran.build`);
 * `place`: what it calls itself (callKernel sets `ran.place` again from where it sent the call).
 */
/**
 * `placed`: where the builds of the 3D documents an assembly places are kept between page loads (the kept builds'
 * database; `ui/model/placed-builds.ts`). A rebuild reads each placed document's kept build instead of building it,
 * and keeps each one it built.
 */
/**
 * `cache: false`: no feature cache and no kept observation or body (every call rebuilds and observes from nothing), for
 * a measurement of what the caches save (eval/scripts/edit-spans.ts).
 */
export function createEngine({ occt: given, gcs, build, place = "page", sources: sourceOptions, placed: placedStore, cache: caching = true, frontier: frontierStore, yielding }: { occt: OcctKernel; gcs: GcsApi; build: string; place?: string; sources?: SourceOptions; placed?: KeptStore<PlacedBuild>; cache?: boolean; frontier?: KeptStore<FrontierBlob>; yielding?: { everyMs: number } }): Engine {
  // Every call of the kernel watched: a trap the rebuild reports as a feature's failure still stops this engine.
  const watched = watchTraps(given);
  const occt = watched.occt;
  const occ = new OccApiImpl(occt);
  const kernel = { occ, gcs };
  // The placed files of a request built as sources, together and kept (./source-cache.ts): with `sources` only.
  const provider = sourceOptions ? createSourceProvider(build, (format, data) => buildSource(occ, format, data), sourceOptions) : null;
  const prepared = async (params: Record<string, unknown>) => {
    if (!provider || params.parts === undefined) return { params, sources: undefined };
    const t0 = performance.now();
    const { parts, sources } = await provider.prepare(params.parts);
    // The wait for the placed files' sources, as a User Timing measure beside the source workers' (./engine-worker.ts).
    measureSince(`kernel sources ${sources.size}`, t0);
    return { params: { ...params, parts }, sources };
  };
  const features = new FeatureCache<StepEntry>(PAGE_FEATURE_CACHE_BOUNDS);
  /** Each document's frontier by its scope, the last few: read from the store once, written when the engine idles. */
  const frontiers = new Map<string, Frontier>();
  const frontierWrites = new Map<string, ReturnType<typeof setTimeout>>();
  async function frontierFor(scope: string, inMemory = false): Promise<Frontier | undefined> {
    if (!frontierStore && !inMemory) return undefined;
    let f = frontiers.get(scope);
    if (!f) {
      const blob = await frontierStore?.get(`${build}|frontier:${scope}`).catch(() => undefined);
      f = new Frontier(PAGE_FRONTIER_BOUNDS, blob);
    }
    frontiers.delete(scope);
    frontiers.set(scope, f);
    while (frontiers.size > FRONTIERS_HELD) frontiers.delete(frontiers.keys().next().value!);
    return f;
  }
  function writeFrontier(scope: string, f: Frontier): void {
    if (!frontierStore || !f.pending) return;
    clearTimeout(frontierWrites.get(scope));
    frontierWrites.set(scope, setTimeout(() => {
      frontierWrites.delete(scope);
      // The steps the last edits ran, written now that the engine idles, while the cache still holds their shapes.
      if (!broken) f.settle(occ, (k) => {
        const kept = features.peek(k);
        return kept?.kind === "delta" ? kept : undefined;
      });
      if (f.dirty) void frontierStore.put(`${build}|frontier:${scope}`, f.blob()).catch(() => undefined);
    }, FRONTIER_WRITE_MS));
    (frontierWrites.get(scope) as { unref?: () => void }).unref?.();
  }
  /** The placed meshes this engine was sent, by sha256: a later request names each by its sha256 alone (page-kernel.js `sendable`). */
  const meshes = createMeshStore();
  /** A request that named a mesh this engine does not hold: its sender sends it again with the bytes. */
  const needs = (e: unknown): EngineAnswer | null => (e instanceof NeedParts ? answer(409, { error: "need_parts", need: e.need, reason: e.message }) : null);
  /** Each call's shapes by its number: the handles it made, `[from, to)`. */
  const spans = new Map<number, [number, number]>();
  let calls = 0;
  /**
   * The keys of the leading features of each ready group this kernel built (`groupKeys`): a groups answer says how many
   * leading features of each group the kernel built (`cached`; `built` when all), so the page's split estimate counts
   * them at a cache hit's cost (page-kernel.js `splitEstimate`, `editSplitPlan`). A group that reads a group not wholly
   * built has none cached: its first feature reads that group's result. The newest `KEPT_GROUP_KEYS`.
   */
  const builtGroups = new Set<string>();
  const keepBuilt = (keys: readonly string[]) => {
    for (const k of keys) {
      builtGroups.delete(k);
      builtGroups.add(k);
    }
    for (const k of builtGroups) {
      if (builtGroups.size <= KEPT_GROUP_KEYS) break;
      builtGroups.delete(k);
    }
  };
  /**
   * The documents observed here since the last groups request, the newest `MARK_OBSERVED`: their groups are marked
   * built when the next groups request comes, so an edit pays nothing for it.
   */
  let observedDocs: unknown[] = [];
  /** The document the last observe built, for `groupMap`: read only when the page asks, after the answer is posted. */
  let mapSource: { doc: string; parsed: Linked["doc"]; placed: boolean } | null = null;
  async function markObserved() {
    const docs = observedDocs;
    observedDocs = [];
    for (const request of docs) {
      const text = await docTextOf(request);
      try {
        const doc = typeof text === "string" ? linkedRequest(text, undefined, meshes).doc : null;
        if (doc) for (const g of readyGroups(doc)) keepBuilt(groupKeys(doc, g.features));
      } catch {
        /* a document that does not read again marks nothing */
      }
    }
  }
  /**
   * The last observations, by their document, placed files and options, oldest first: an assembly's editor observes
   * each placed document between two observations of the assembly, so one kept answer was always the wrong one.
   */
  const observedLast = new Map<string, Omit<ReturnType<typeof observeRebuilt>, "display">>();
  /**
   * Each document's bodies as its last observe built them (by the document's id, the last few): a preview meshes only
   * the bodies whose shape is not that one (`shapeState`).
   */
  const observedShapes = new Map<string, Map<string, string>>();
  /**
   * Each document's bodies as its last observe answered them, by the feature cache's kept state each shape is (by the
   * document's id, the last few): the next observe of the document takes a body that is still that state from here,
   * and observes and meshes only the bodies that changed (`observeRebuilt` `reuse`).
   */
  const observedBodies = new Map<string, Map<number, ObservedBody>>();
  /**
   * What an observe of a document that places files was built with (its request's params, their hashes and the sources
   * built), by the observe's digest (`params.digest`): the preview of that document is built against them, so its placed
   * files and their kept builds are the ones the observe used and are not sent again.
   */
  const observedWith = new Map<string, { params: Record<string, unknown>; digests: ReadonlyMap<string, string> | undefined; sources: ReadonlyMap<string, BuiltSource> | undefined }>();
  let broken: string | null = null;
  /** The last rebuild's cache state, for its span: features the cache answered and features that ran. */
  let lastCache: SpanTags = {};
  const ran = { kernel: "3d", build, place };
  const answer = (status: number, body: Record<string, unknown>): EngineAnswer => ({ status, body: { ...body, ran } });

  /** The request's document as text, or the answer that refuses it. */
  async function docTextOf(request: unknown): Promise<string | EngineAnswer> {
    const doc = plain(request) && plain(request.inputs) ? request.inputs.doc : undefined;
    if (!plain(doc) || typeof doc.id !== "string") return answer(400, { error: "inputs.doc is required: { id, bytes }" });
    if (typeof doc.bytes !== "string") return answer(422, { error: "needs_bytes", need: ["doc"] });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = Uint8Array.from(atob(doc.bytes), (c) => c.charCodeAt(0));
    } catch {
      return answer(400, { error: "inputs.doc: its bytes are not base64" });
    }
    if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== doc.id) return answer(400, { error: "inputs.doc: its bytes are not the file its id names" });
    const docText = new TextDecoder().decode(bytes);
    if (!docText.trim()) return answer(400, { error: "inputs.doc is empty" });
    return docText;
  }

  type Linked = ReturnType<typeof linkedRequest>;

  /** The engine stops after a trap: the answer to the call that trapped (`onTrap`'s, else 503 `restart`). */
  const stopped = (trap: string, onTrap?: (reason: string) => EngineAnswer): EngineAnswer => {
    broken = `the page's kernel stopped: ${trap}`;
    return onTrap ? onTrap(trap) : unavailable(broken, true);
  };

  /**
   * One rebuild of `docText` with the request's placed files (`params.parts`) resolved into it, used by `use` while its
   * shapes live; every shape it made is released after. A refusal (a document that does not open, a code part the page
   * does not run, a build that is not whole, a trap) is the answer. A trap, thrown or only recorded by the kernel's
   * watch (the rebuild reports it as a feature's failure), stops the engine; `onTrap` answers for the call that trapped.
   */
  async function onRebuild(params: Record<string, unknown>, docText: string, use: (parsed: Linked["doc"], result: ReturnType<typeof rebuild>, placed: Linked["placed"], observed: Map<ShapeHandle, BodyObservation>, assemblies: Linked["assemblies"]) => EngineAnswer, digests?: ReadonlyMap<string, string>, sources?: ReadonlyMap<string, BuiltSource>, cancelled?: () => boolean, onTrap?: (reason: string) => EngineAnswer, final?: (parsed: Linked["doc"]) => RebuildOptions["final"]): Promise<EngineAnswer> {
    let parsed: Linked["doc"], linked: Linked["linked"], placed: Linked["placed"], assemblies: Linked["assemblies"];
    try {
      ({ doc: parsed, linked, placed, assemblies } = measured("link", () => linkedRequest(docText, params.parts === undefined ? undefined : (params.parts as LinkedParts), meshes)));
    } catch (e) {
      return needs(e) ?? answer(422, { error: String((e as Error)?.message || e) });
    }
    // A Python or Rust part that the editor could not run needs the server's sandbox (docs/code-sandbox.md).
    const code = Object.values(parsed.features ?? {}).find((f) => f?.type === "code" && /\.(py|rs)$/i.test((f as { source?: string }).source ?? ""));
    if (code) return unavailable(`${(code as { source: string }).source} is a code part the page does not run`);
    // Each placed file's hash: a step rebuilds when a file it places arrives or changes, not when another does (a
    // placed mesh the page sends once it has decoded it).
    const partDigestsHere = linked?.size ? (digests ?? partDigests(params.parts as LinkedParts)) : undefined;
    const keptAt = performance.now();
    const kept = linked && partDigestsHere ? await keptPlaced(linked, partDigestsHere) : null;
    measureSince("kernel kept", keptAt);
    if (cancelled?.()) return CANCELLED;
    // The shapes this rebuild makes stay while the feature cache holds one of them, so the next edit rebuilds from the
    // feature it reaches; the cache keeps the shapes of two rebuilds at most, and every other shape is released after
    // the call, so the kernel's memory does not grow with each edit.
    // `params.frontier`: steps other workers built of this document (a split build, page-kernel.js), read from their
    // binary BRep here instead of built again.
    const carried = Array.isArray(params.frontier) ? (params.frontier as [string, FrontierDelta][]) : null;
    // A warm-up's document (page-kernel.js `warmUp`) keeps no frontier: it is built only to warm the kernel.
    const scope = (frontierStore && params.warm !== true) || carried ? frontierScope(parsed, kernel as never) : null;
    const frontier = scope ? await frontierFor(scope, !!carried) : undefined;
    if (frontier && carried) for (const [k, d] of carried) if (!frontier.has(k)) frontier.put(k, d);
    if (cancelled?.()) return CANCELLED;
    // A streamed build of an engine that gives its isolate a turn between steps (`yielding`) pauses in its rebuild;
    // every build of such an engine holds the kernel until it ends, so none uses the kernel or its feature cache
    // between another's steps.
    const told = final?.(parsed);
    const pausing = !!(yielding && told);
    const unlock = yielding ? await holdKernel() : null;
    const mark = occt.checkpoint();
    features.generation = ++calls;
    try {
      const options: RebuildOptions = { ...(told ? { final: told } : {}), ...(caching ? { cache: features } : {}), ...(frontier ? { frontier } : {}), ...(partDigestsHere ? { partDigests: partDigestsHere } : {}), ...(sources?.size ? { sources } : {}), ...(kept ? { placedBuilds: kept.builds } : {}) };
      const rebuiltAt = performance.now();
      const built = pausing ? await rebuildYielding(parsed, kernel as never, linked, options, yielding) : measured("rebuild", () => rebuild(parsed, kernel as never, linked, options));
      if (pausing) measureSince("kernel rebuild", rebuiltAt);
      if (spanRecorder.on) {
        const hit = built.reused?.length ?? 0;
        lastCache = { cache: { hit, miss: Math.max(0, Object.keys(parsed.features ?? {}).length - hit) } };
      }
      if (scope && frontier) writeFrontier(scope, frontier);
      // Each source's observation, as the observe makes it: a placed document's kept build keeps its bodies'.
      const observed = new Map<ShapeHandle, BodyObservation>();
      const answer = measured("observe", () => use(parsed, built, placed, observed, assemblies));
      const trap = watched.trap();
      if (trap) return stopped(trap, onTrap);
      measured("keep", () => kept?.keep(built, observed));
      return answer;
    } catch (e) {
      const trap = watched.trap() ?? (isTrap(e) ? String((e as Error)?.message || e) : null);
      if (trap) return stopped(trap, onTrap);
      // A build that is not whole is refused with its list, as the service refuses it (./main.ts).
      if (e instanceof BuildFailedError) return answer(422, { error: "build_failed", status: "failed", reason: e.message, failures: e.failures });
      return answer(422, { error: String((e as Error)?.message || e) });
    } finally {
      if (!broken) release(mark);
      unlock?.();
    }
  }

  /** The kernel held by one streamed build that pauses between its steps: → its release. Builds wait in turn. */
  let kernelHeld: Promise<void> = Promise.resolve();
  async function holdKernel(): Promise<() => void> {
    let release!: () => void;
    const before = kernelHeld;
    kernelHeld = new Promise<void>((r) => (release = r));
    await before;
    return release;
  }

  /**
   * The kept builds of the 3D documents `linked` holds, read from the store before the rebuild (which is synchronous),
   * and `keep`, which writes each one the rebuild built: its bodies as BRep text, while their shapes still live.
   */
  async function keptPlaced(linked: NonNullable<Linked["linked"]>, digests: ReadonlyMap<string, string>) {
    if (!placedStore) return null;
    const keys = [...linked].flatMap(([k, part]) => (part.kind === "document" ? [placedBuildKey(kernel as never, linked, digests, k)] : [])).filter((k): k is string => !!k);
    if (!keys.length) return null;
    const found = new Map<string, PlacedBuild>();
    await Promise.all(keys.map(async (k) => {
      const b = await placedStore.get(`${build}|placed:${k}`).catch(() => undefined);
      if (b) found.set(k, b);
    }));
    const fresh = new Map<string, PlacedResult>();
    return {
      builds: { get: (k: string) => found.get(k), built: (k: string, result: PlacedResult) => void fresh.set(k, result) },
      keep(whole: ReturnType<typeof rebuild>, observed: Map<ShapeHandle, BodyObservation>) {
        // A placed body is an instance of its shape: its triangles are its instance's, made by this request's observe.
        const instances = new Map(whole.meshes.flatMap((m) => (m.instance ? [[m.instance.source, m.instance] as const] : [])));
        const made = (shape: ShapeHandle) => {
          const i = instances.get(shape), observation = observed.get(shape);
          return i && observation ? { mesh: i.mesh, observation } : undefined;
        };
        for (const [k, result] of fresh) {
          const b = placedBuildOf(occ, result, made);
          if (b) void placedStore.put(`${build}|placed:${k}`, b).catch(() => undefined);
        }
      },
    };
  }

  /** This call's shapes are a generation of its own; a generation no entry of the cache holds is released. */
  function release(mark: number) {
    spans.set(calls, [mark, occt.checkpoint()]);
    features.keepGenerations(KEEP_REBUILDS);
    const live = features.liveGenerations();
    for (const [g, [from, to]] of spans) {
      if (live.has(g)) continue;
      for (let id = from; id < to; id++) occt.release(id as never);
      spans.delete(g);
    }
  }

  async function observe(request: unknown, cancelled?: () => boolean, emit?: (chunk: ObserveChunk) => void): Promise<EngineAnswer> {
    const docText = await docTextOf(request);
    if (typeof docText !== "string") return docText;
    const params = plain(request) && plain(request.params) ? request.params : {};
    // The page makes no GLB: a caller that wants one is sent on to the service.
    if (params.glb === true) return unavailable("the page's kernel makes no GLB");
    const materials = Array.isArray(params.materials) ? params.materials : [];
    const digest = typeof params.digest === "string" ? params.digest : "";
    // The same document and placed files observed again (the editor asks once more when a placed file it draws itself
    // arrives) is the kept answer: an assembly's observation takes minutes, and nothing in it changed.
    const digests = params.parts === undefined ? undefined : partDigests(params.parts as LinkedParts);
    // `instances`: the page draws each placed copy of a shape from the shape's triangles once (`BodyObservation.instance`).
    const instances = params.instances === true && params.form !== "binary";
    // `focus`: only the bodies it names (by id or a feature of theirs) whole, the others their box (ui/model/focus.ts):
    // the worker copies to the page only what the edit can reach. `revision`: the caller's, echoed.
    const focus = Array.isArray(params.focus) ? new Set(params.focus.filter((x): x is string => typeof x === "string")) : undefined;
    const revision = typeof params.revision === "number" ? params.revision : undefined;
    const key = sha256Hex(keyText({ docText, parts: digests ? partsDigest(digests) : "", origins: params.origins === true, instances, ...(focus ? { focus: [...focus].sort() } : {}) }));
    // `stream: true`: each body as soon as the rebuild made it final (`emit`), and the answer is the stream's end
    // (./observe-core.ts `ObserveChunk`); with a focus, each body observed whole. Not with faces' origins (read on the
    // whole rebuild).
    const stream = emit && params.stream === true && params.form !== "binary" && params.origins !== true ? emit : undefined;
    // `observed`: bodies other workers observed in a split build (`splitOp`), by their version (`RebuildResult.versions`):
    // a body this rebuild gives the same version is that observation, and is not observed or meshed again.
    const given = new Map<string, ObservedBody>();
    for (const b of Array.isArray(params.observed) ? (params.observed as ({ version: string } & ObservedBody)[]) : []) {
      const { version, ...answered } = b;
      given.set(version, answered);
    }
    const kept = caching ? observedLast.get(key) : undefined;
    if (kept) {
      lastCache = { cache: { hit: 0, miss: 0 }, cached: true };
      observedLast.delete(key);
      observedLast.set(key, kept);
      const caller = forCaller(kept, digest, materials, true, revision);
      return answer(200, params.form === "binary" ? observeBuild(caller) : { outputs: {}, result: stream ? endChunk(caller) : observeResult(caller) });
    }
    if (cancelled?.()) return CANCELLED;
    const built = await prepared(params);
    let streaming: ReturnType<typeof bodyStream> | undefined;
    // `parts`: the files an assembly places, resolved into the document as the service resolves them (./linked-request.ts).
    const docId = plain(request) && plain(request.inputs) && plain(request.inputs.doc) ? String(request.inputs.doc.id ?? "") : "";
    return onRebuild(built.params, docText, (parsed, result, _placed, observed) => {
      // Any document's, placed files too: its features' kinds teach the page each kind's time (page-kernel.js `kindRate`);
      // only one that places nothing has groups.
      mapSource = docId && params.warm !== true ? { doc: docId, parsed, placed: params.parts !== undefined } : null;
      const before = observedBodies.get(parsed.id);
      const now = new Map<number, ObservedBody>();
      const keptOf = (m: { shape: ShapeHandle }) => result.keptAs?.get(m.shape);
      const { display: _display, ...out } = observeRebuilt(parsed, result, {
        origins: params.origins === true,
        sources: observed,
        display: false,
        instances,
        ...(focus ? { focus } : {}),
        reuse: (m) => {
          const k = keptOf(m), v = result.versions?.get(m.id);
          const had = streaming?.early.get(m.shape) ?? (v === undefined ? undefined : given.get(v)) ?? (k === undefined || !caching ? undefined : before?.get(k));
          if (had && k !== undefined) now.set(k, had);
          return had;
        },
        observed: (m, answered) => {
          const k = keptOf(m);
          if (k !== undefined) now.set(k, answered);
        },
      });
      observedBodies.delete(parsed.id);
      observedBodies.set(parsed.id, now);
      while (observedBodies.size > KEEP_OBSERVED) observedBodies.delete(observedBodies.keys().next().value!);
      observedShapes.delete(parsed.id);
      observedShapes.set(parsed.id, new Map(result.bodies.map((b) => [b.id, shapeState(result, b.shape)])));
      while (observedShapes.size > KEEP_OBSERVED) observedShapes.delete(observedShapes.keys().next().value!);
      observedLast.set(key, out);
      while (observedLast.size > KEEP_OBSERVED) observedLast.delete(observedLast.keys().next().value!);
      if (digest && params.parts !== undefined) {
        observedWith.delete(digest);
        observedWith.set(digest, { params: built.params, digests, sources: built.sources });
        while (observedWith.size > KEEP_OBSERVED) observedWith.delete(observedWith.keys().next().value!);
      }
      const caller = forCaller(out, digest, materials, false, revision);
      return answer(200, params.form === "binary" ? observeBuild(caller) : { outputs: {}, result: streaming ? endChunk(caller, streaming.streamed) : stream ? endChunk(caller) : observeResult(caller) });
    }, digests, built.sources, cancelled, undefined, stream ? (parsed) => {
      const before = caching ? observedBodies.get(parsed.id) : undefined;
      streaming = bodyStream({
        occ,
        doc: parsed,
        materials: materials as EngineeringMaterial[],
        emit: stream,
        reuse: (k, _id, v) => (v === undefined ? undefined : given.get(v)) ?? (k === undefined ? undefined : before?.get(k)),
        ...(focus ? { whole: (b: { id: string; featureIds: readonly string[] }) => focusedBody(focus, b) } : {}),
      });
      return streaming.final;
    } : undefined);
  }

  /**
   * The live preview of a draft (`PreviewAnswer`): the document with the edited or added feature, rebuilt from the
   * feature cache (so only that feature and what follows it run), and only the bodies it changed meshed. A document
   * that places files (`params.assembly`) is built with the placed files of the observe `params.of` names, which this
   * engine kept (`observedWith`), against the placed documents' kept builds: only the edited feature and what follows
   * it run. With no such observe here (the service built the assembly, or this engine was restarted) it answers
   * "unavailable": a preview would build every placed file, which is minutes (docs/formats.md § a placed document is built once).
   */
  async function preview(request: unknown, cancelled?: () => boolean): Promise<EngineAnswer> {
    const docText = await docTextOf(request);
    if (typeof docText !== "string") return docText;
    if (cancelled?.()) return CANCELLED;
    const asked = plain(request) && plain(request.params) ? request.params : {};
    const base = typeof asked.of === "string" ? observedWith.get(asked.of) : undefined;
    if (asked.assembly === true && !base) return unavailable("this page's kernel did not build the assembly: a preview would build every file it places");
    const started = performance.now();
    return onRebuild(base?.params ?? {}, docText, (parsed, result) => {
      const built = performance.now();
      const before = observedShapes.get(parsed.id);
      const bodies: BodyMeshTransfer[] = [];
      const unchanged: string[] = [];
      for (const m of result.meshes) {
        if (before?.get(m.id) === shapeState(result, m.shape)) unchanged.push(m.id);
        else bodies.push(encodeMesh(m.id, m.mesh));
      }
      const ms = { rebuild: Math.round((built - started) * 10) / 10, mesh: Math.round((performance.now() - built) * 10) / 10 };
      return answer(200, { outputs: {}, result: { bodies, unchanged, errors: result.errors, reused: result.reused ?? [], ms } satisfies PreviewAnswer });
    }, base?.digests, base?.sources, cancelled);
  }

  /**
   * The checks the document declares (`<check>`), its accepts and permits applied, as the service's `check` answers
   * them (./kernel-ops.ts `designCheckReport`): `params` { parts?, devices?, materials?, only?, quantities?, raw? }.
   */
  async function check(request: unknown, cancelled?: () => boolean): Promise<EngineAnswer> {
    const text = await docTextOf(request);
    if (typeof text !== "string") return text;
    const params = plain(request) && plain(request.params) ? request.params : {};
    const devices = (plain(params.devices) ? params.devices : {}) as CheckDevices;
    const materials = Array.isArray(params.materials) ? (params.materials as EngineeringMaterial[]) : undefined;
    const only = Array.isArray(params.only) ? params.only.filter((x): x is string => typeof x === "string") : [];
    const notMeasured = Array.isArray(params.notMeasured) ? (params.notMeasured as NotMeasured[]) : undefined;
    const quantities = Array.isArray(params.quantities) ? params.quantities.filter((q): q is number => typeof q === "number") : undefined;
    const docText = text;
    let linked: Pick<Linked, "doc" | "placed">;
    try {
      // `only`: the checks of the plan to run, by id, a placed file's (`<placement>/<id>`) too, so it is chosen on the
      // document as linked. A document of no body whose checks measure nothing needs no rebuild.
      linked = linkedRequest(docText, params.parts === undefined ? undefined : (params.parts as LinkedParts), meshes);
      const unbuilt = checksWithoutGeometry(atQuantities(linked.doc, quantities), devices, linked.placed, materials, only);
      if (unbuilt) return answer(200, { outputs: {}, result: withNotMeasured(unbuilt, notMeasured) });
      if (only.length) chosenPlan(linked.doc, only);
    } catch (e) {
      return needs(e) ?? answer(422, { error: String((e as Error)?.message || e) });
    }
    // A kernel that runs out of memory (or traps) stops only what measures, as on the service (./kernel-ops.ts
    // `designCheckReport`): the logistics checks price the parts from what the code states (`checksWithoutBuild`), the
    // failure an error of its own. The engine still stops (`restart`): its host starts a fresh kernel.
    const withoutBuild = (trap: string): EngineAnswer => {
      const report = checksWithoutBuild(atQuantities(linked.doc, quantities), `${trap} (the 3D kernel ran out of memory)`, devices, linked.placed, materials, only);
      return answer(200, { outputs: {}, result: withNotMeasured(report, notMeasured), restart: true, reason: broken });
    };
    const started = performance.now();
    const built = await prepared(params);
    return onRebuild(built.params, docText, (_parsed, result, placed) => {
      assertBuilt(result);
      const builtMs = performance.now() - started;
      const { doc: judged, plan } = chosenPlan(atQuantities(result.doc, quantities), only);
      const geometry = checkGeometry(result as never, plan);
      const report = withNotMeasured(runDesignChecks(judged, geometry, plan, devices, placed, materials, { raw: params.raw === true }), notMeasured);
      return answer(200, { outputs: {}, result: { ...report, buildMs: Math.round(builtMs + (geometry.ms?.bodies ?? 0)) } });
    }, undefined, built.sources, cancelled, withoutBuild);
  }

  /**
   * An op on the finished build (`BUILT_OPS`): export (STEP, IGES), measure, interference, tessellate, answered as the
   * service answers them (./main.ts). A build that is not whole is refused with its list.
   */
  async function onBuilt(name: string, request: unknown, cancelled?: () => boolean): Promise<EngineAnswer> {
    const docText = await docTextOf(request);
    if (typeof docText !== "string") return docText;
    const params = plain(request) && plain(request.params) ? request.params : {};
    const op = BUILT_OPS[name]!;
    try {
      op.check(params);
    } catch (e) {
      return answer(400, { error: String((e as Error)?.message || e) });
    }
    if (cancelled?.()) return CANCELLED;
    const built = await prepared(params);
    return onRebuild(built.params, docText, (_parsed, result, placed, _observed, assemblies) => {
      assertBuilt(result);
      return answer(200, { outputs: {}, result: op.run({ result: result as never, placed, assemblies }, params) as Record<string, unknown> });
    }, undefined, built.sources, cancelled);
  }

  /**
   * A SPLIT BUILD on the page's workers (page-kernel.js; docs/local-platform.md § the scheduler, split builds).
   * `groups`: the document's ready groups (`ui/model/ready-groups.ts`), or none for a document that places files (it is
   * built whole). `group` (`params.group`, and `params.frontier`: the steps other workers built that it reads): the
   * features up to the group built here, and the steps it ran that settled as binary BRep (`frontier`), for the
   * worker that joins them; `settled` is false when a step did not, and the join builds that step again.
   */
  async function splitOp(name: "groups" | "group", request: unknown, cancelled?: () => boolean): Promise<EngineAnswer> {
    const docText = await docTextOf(request);
    if (typeof docText !== "string") return docText;
    const params = plain(request) && plain(request.params) ? request.params : {};
    let doc: Linked["doc"];
    try {
      doc = linkedRequest(docText, undefined, meshes).doc;
    } catch (e) {
      return answer(422, { error: String((e as Error)?.message || e) });
    }
    const code = Object.values(doc.features ?? {}).some((f) => f?.type === "code" || f?.type === "externalPart");
    const groups = params.parts !== undefined || code ? [] : readyGroups(doc);
    const keys = groups.map((g) => groupKeys(doc, g.features));
    if (name === "groups") {
      const marking = performance.now();
      await markObserved();
      const markMs = Math.round((performance.now() - marking) * 10) / 10;
      const cached = new Map<string, number>();
      for (const [i, g] of groups.entries()) {
        const k = keys[i]!;
        let n = 0;
        if (g.reads.every((r) => cached.get(r) === groups.find((x) => x.id === r)?.features.length)) while (n < k.length && builtGroups.has(k[n]!)) n++;
        cached.set(g.id, n);
      }
      // `markMs`: the time this answer spent marking the documents observed before it, which is no handover's.
      // `kinds`: each feature's type and operation (`box:new`), which the page's estimate rates on a page that has built
      // only its warm-up documents (page-kernel.js `kindRate`).
      const kindOf = (id: string) => {
        const f = doc.features[id] as { type?: string; operation?: string } | undefined;
        return `${f?.type ?? "?"}${typeof f?.operation === "string" ? `:${f.operation}` : ""}`;
      };
      return answer(200, { groups: groups.map((g) => ({ ...g, kinds: g.features.map(kindOf), cached: cached.get(g.id)!, built: cached.get(g.id) === g.features.length })), markMs });
    }
    // `groups`: the groups built here, together (small groups go to one worker as one call); `observe`: those whose
    // bodies no other group reads, so each is final here and is observed and meshed here for the join.
    const byId = new Map(groups.map((x) => [x.id, x]));
    const asked = Array.isArray(params.groups) ? params.groups : [params.group];
    const these = asked.map((id) => byId.get(String(id)));
    if (!these.length || these.some((g) => !g)) return answer(404, { error: "no_such_group", reason: `this document has no ready group "${asked.find((id) => !byId.has(String(id)))}"` });
    const sinks = new Set(Array.isArray(params.observe) ? params.observe.map(String) : []);
    if (cancelled?.()) return CANCELLED;
    const carried = new Frontier(PAGE_FRONTIER_BOUNDS);
    for (const [k, d] of Array.isArray(params.frontier) ? (params.frontier as [string, FrontierDelta][]) : []) carried.put(k, d);
    const given = new Set(carried.blob().entries.map(([k]) => k));
    const mark = occt.checkpoint();
    features.generation = ++calls;
    const began = performance.now();
    try {
      const keep = new Set(these.flatMap((g) => Object.keys(upTo(doc, g!, byId).features)));
      const sub = { ...doc, features: Object.fromEntries(Object.entries(doc.features).filter(([id]) => keep.has(id))) } as typeof doc;
      const result = rebuild(sub, kernel as never, undefined, { cache: features, frontier: carried });
      const rebuilt = performance.now();
      // The final bodies of the sink groups: observed and meshed here, each named by its version, which the join's
      // rebuild gives the same body (its steps are these steps, read from their BRep).
      const own = new Set(these.filter((g) => sinks.has(g!.id)).flatMap((g) => g!.features));
      const bodies: ({ version: string } & ObservedBody)[] = [];
      for (const m of result.meshes) {
        const version = result.versions?.get(m.id);
        if (m.instance || version === undefined || !own.has(m.featureIds.at(-1)!)) continue;
        try {
          const mesh = m.mesh;
          bodies.push({ version, observation: observeBody(occ, m.id, m.shape, m.featureIds as string[], mesh), mesh: encodeMesh(m.id, mesh), tris: mesh.indices.length / 3 });
        } catch {
          /* the join observes it, and says why it could not */
        }
      }
      const observedAt = performance.now();
      carried.settle(occ, (k) => {
        const kept = features.peek(k);
        return kept?.kind === "delta" ? kept : undefined;
      });
      const trap = watched.trap();
      if (trap) return stopped(trap);
      for (const g of these) keepBuilt(keys[groups.indexOf(g!)]!);
      return answer(200, {
        groups: these.map((g) => g!.id),
        frontier: carried.blob().entries.filter(([k]) => !given.has(k)),
        bodies,
        settled: carried.unsettled === 0,
        errors: result.errors,
        ms: Math.round((performance.now() - began) * 10) / 10,
        parts: { rebuild: Math.round(rebuilt - began), observe: Math.round(observedAt - rebuilt), settle: Math.round(performance.now() - observedAt) },
      });
    } catch (e) {
      const trap = watched.trap() ?? (isTrap(e) ? String((e as Error)?.message || e) : null);
      if (trap) return stopped(trap);
      return answer(422, { error: String((e as Error)?.message || e) });
    } finally {
      if (!broken) release(mark);
    }
  }

  /**
   * `run` as a span `kernel:<op>` with this place, the document's revision, the rebuild's cache state and the kernel's
   * WebAssembly memory.
   */
  async function spanned(op: string, request: unknown, run: () => Promise<EngineAnswer>): Promise<EngineAnswer> {
    if (!spanRecorder.on) return run();
    const t0 = spanRecorder.now();
    lastCache = {};
    const a = await run();
    const rev = revisionOf(request);
    spanRecorder.span(`kernel:${op}`, t0, { executor: place, status: a.status, ...(rev ? { rev } : {}), ...lastCache, wasmBytes: occ.memoryBytes() });
    return a;
  }

  return {
    async handle(path, request, cancelled, emit) {
      if (broken) return unavailable(broken, true);
      // The bytes of each mesh the request carries are kept as it arrives, before it waits on anything: the next request
      // to this engine names them by sha256 alone, and may be read before this one is.
      if (plain(request) && plain(request.params)) meshes.hold(request.params.parts);
      if (path === "/v1/health" && request === null) return { status: 200, body: { kernel: "3d", build } };
      if (path === "/v1/observe") {
        const out = await spanned("observe", request, () => observe(request, cancelled, emit));
        // Built here whole: its groups are in this kernel's cache now, marked at the next groups request. Not a warm-up's.
        if (out.status === 200 && !(plain(request) && plain(request.params) && request.params.warm === true)) observedDocs = [...observedDocs.filter((r) => r !== request), request].slice(-MARK_OBSERVED);
        return out;
      }
      if (path === "/v1/check") return spanned("check", request, () => check(request, cancelled));
      if (path === "/v1/preview") return spanned("preview", request, () => preview(request, cancelled));
      if (path === SPLIT_PATHS.groups) return splitOp("groups", request, cancelled);
      if (path === SPLIT_PATHS.group) return spanned("group", request, () => splitOp("group", request, cancelled));
      const named = /^\/v1\/([a-z]+)$/.exec(path)?.[1];
      if (named && Object.hasOwn(BUILT_OPS, named)) return spanned(named, request, () => onBuilt(named, request, cancelled));
      if (path === PREPARE_PATH) {
        // This kernel is loaded by now. A source worker starts when a file is to be built: a re-open builds none.
        const parts = plain(request) && plain(request.params) ? request.params.parts : undefined;
        return { status: 202, body: { building: provider ? await provider.warm(parts) : 0, ran } };
      }
      const op = /^\/v1\/([a-z][a-z0-9-]{0,31})$/.exec(path)?.[1] ?? path;
      return answer(404, { error: "no_such_op", reason: `the page's 3D kernel answers only ${[...ENGINE_OPS, ...BUILT_OP_NAMES].join(", ")}, not "${op}"` });
    },
    stats: () => ({ shapes: occ.shapeCount(), memoryBytes: occ.memoryBytes(), rebuilds: spans.size }),
    groupMap() {
      const source = mapSource;
      mapSource = null;
      if (!source) return null;
      const doc = source.parsed;
      const kindOf = (id: string) => {
        const f = doc.features[id] as { type?: string; operation?: string } | undefined;
        return `${f?.type ?? "?"}${typeof f?.operation === "string" ? `:${f.operation}` : ""}`;
      };
      // `kinds`: every feature's, for the page to rate each kind by the time this build gave it (`featureMs`).
      const kinds = Object.fromEntries(Object.keys(doc.features ?? {}).map((id) => [id, kindOf(id)]));
      // A document that places files or runs code is built whole: no groups.
      if (source.placed || Object.values(doc.features ?? {}).some((f) => f?.type === "code" || f?.type === "externalPart")) return { doc: source.doc, groups: [], kinds };
      return { doc: source.doc, groups: readyGroups(doc).map((g) => ({ ...g, kinds: g.features.map(kindOf) })), kinds };
    },
  };
}
