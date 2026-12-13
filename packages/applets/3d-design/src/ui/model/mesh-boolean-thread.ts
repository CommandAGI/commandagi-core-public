/**
 * THE MESH BOOLEANS OFF THE PAGE'S THREAD. A body's chain (`./mesh-boolean.ts`), its rounds made again, took up to
 * 550 ms on bracket40 (docs/research/3d-performance.md § rounds made again on meshes): in the frame of an edit that
 * held the page. In a page with the app bundle the chains run in a worker of their own (dist-apps/3d/booleans.js,
 * `./mesh-boolean-worker.ts`), where Manifold's wasm loads; elsewhere (Node, a page with no bundle) on a turn of this
 * thread after the edit's frame. Either way an answer comes later, and the store draws it only if it lands before the
 * edit's build (`../store/document.ts` `provisionalFor`).
 *
 * Each ask carries the edit's generation: one asked for an older edit than the newest is dropped before it runs (the
 * worker reads every ask waiting and runs only the newest edit's). A step's key, which the booleans compare by identity
 * to keep a body's partial results (`ChainStep.key`), crosses as a string of ids given to its objects here.
 */
import type { MeshData } from "../kernel/occ/api";
import { loadMeshBooleans, valueKey, type ChainStep, type ChainWindow, type LastBuild } from "./mesh-boolean";

/** A chain's answer, later. */
export interface BooleansRunner {
  /**
   * The chain's solid, or null when nothing is left of it; rejected when it cannot be made, or when an edit newer than
   * `generation` was asked before it ran.
   */
  chain(steps: readonly ChainStep[], body: string, generation: number, window?: Omit<ChainWindow, "outsideKey">, outside?: MeshData): Promise<MeshData | null>;
  /**
   * Make a body's whole chain while nothing else is asked, and keep its steps (after a build lands): the first frame of
   * the next edit of it starts from them. Dropped when an edit is asked first.
   */
  warm(steps: readonly ChainStep[], body: string, outside?: MeshData, rounds?: readonly number[]): void;
}

/** What crosses to the worker: an ask, or the runtime files' folder (first). */
export type BooleansAsk = { base: string } | { id: number; generation: number; body: string; steps: ChainStep[]; window?: ChainWindow; last?: LastBuild; warm?: true; rounds?: number[] };
export type BooleansAnswer = { id: number; mesh: MeshData | null } | { id: number; error: string };

const ids = new WeakMap<object, number>();
let nextId = 1;
/** An object's id here: the same object, the same id. */
export function objectKey(o: object): string {
  let id = ids.get(o);
  if (id === undefined) ids.set(o, (id = nextId++));
  return `#${id}`;
}
/** A step's key as a string: its objects by the ids given here, its other values as they are. */
function keyOf(key: readonly unknown[] | undefined): string[] | undefined {
  if (!key) return undefined;
  return [
    key
      .map((k) => {
        if (k && typeof k === "object") return valueKey(k);
        return JSON.stringify(k);
      })
      .join("|"),
  ];
}
/**
 * `v` as plain data the worker can be sent: the document's features may be proxies (a store's), which a structured
 * clone refuses, so every object and array is copied by its own values; typed arrays (a mesh's) cross as they are.
 */
function plain<T>(v: T): T {
  if (v === null || typeof v !== "object" || ArrayBuffer.isView(v)) return v;
  if (Array.isArray(v)) return v.map(plain) as T;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x !== "function") out[k] = plain(x);
  return out as T;
}

/** A window as it crosses: its last build's body named by that body's id here. */
const windowed = (w: Omit<ChainWindow, "outsideKey"> | undefined): ChainWindow | undefined =>
  w ? { inner: [...w.inner], outer: [...w.outer], outside: w.outside, outsideKey: objectKey(w.outside) } : undefined;
/** A last build's body as it crosses: named by its id here. */
const lastOf = (m: MeshData | undefined): LastBuild | undefined => (m ? { outside: m, outsideKey: objectKey(m) } : undefined);
/** The steps as they cross: their keys as strings. */
const wired = (steps: readonly ChainStep[]): ChainStep[] => steps.map((s) => ({ ...s, key: keyOf(s.key) }));

/** Asks a newer edit made stale. */
export const STALE = "a newer edit was asked";

let newest = 0;
let inFlight = 0;
const idle: (() => void)[] = [];
const settled = () => {
  if (--inFlight === 0) for (const r of idle.splice(0)) r();
};

/** On a turn of this thread after the edit's frame: Node, or a page whose worker did not start. */
const here: BooleansRunner = {
  chain(steps, body, generation, window, outside) {
    newest = Math.max(newest, generation);
    inFlight++;
    return new Promise<MeshData | null>((resolve, reject) => {
      setTimeout(() => {
        if (generation < newest) {
          reject(new Error(STALE));
          return;
        }
        const w = windowed(window);
        loadMeshBooleans()
          .then((b) => resolve(w ? b.local(wired(steps), w) : b.chain(wired(steps), body, lastOf(outside))))
          .catch(reject);
      }, 0);
    }).finally(settled);
  },
  warm(steps, body, outside, rounds) {
    const at = newest;
    inFlight++;
    setTimeout(() => {
      // An edit asked since is drawn first: this one is not made.
      if (newest !== at) return settled();
      loadMeshBooleans()
        .then((b) => {
          b.chain(wired(steps), body);
          const last = lastOf(outside);
          if (last) b.prepare(last, body, rounds);
        })
        .catch(() => undefined)
        .finally(settled);
    }, 0);
  },
};

const bundleBase = () => (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;
let worker: Worker | null = null;
let failed = false;
let asked = 0;
const waiting = new Map<number, { resolve: (m: MeshData | null) => void; reject: (e: Error) => void }>();

/** The worker, started with the first chain; null where none can start, or once it failed (its asks go here). */
function booleansWorker(): Worker | null {
  if (worker || failed) return worker;
  const base = bundleBase();
  if (!base || typeof Worker === "undefined") return null;
  try {
    worker = new Worker(`${base}/3d/booleans.js`, { type: "module", name: "3d booleans" });
  } catch {
    failed = true;
    return null;
  }
  worker.onmessage = ({ data }: MessageEvent<BooleansAnswer>) => {
    if (data.id === -1 && "error" in data) {
      // The worker could not load Manifold: its chains run on the page from now on.
      console.warn(`[3d] ${data.error}; the booleans run on the page`);
      failed = true;
      worker?.terminate();
      worker = null;
      for (const w of waiting.values()) w.reject(new Error("the booleans' worker has no Manifold"));
      waiting.clear();
      return;
    }
    const w = waiting.get(data.id);
    if (!w) return;
    waiting.delete(data.id);
    if ("error" in data) w.reject(new Error(data.error));
    else w.resolve(data.mesh);
  };
  worker.onerror = (e) => {
    console.warn("[3d] the booleans' worker stopped; its chains run on the page:", e.message);
    failed = true;
    worker?.terminate();
    worker = null;
    for (const w of waiting.values()) w.reject(new Error("the booleans' worker stopped"));
    waiting.clear();
  };
  worker.postMessage({ base } satisfies BooleansAsk);
  return worker;
}

const offThread: BooleansRunner = {
  chain(steps, body, generation, window, outside) {
    const w = booleansWorker();
    if (!w) return here.chain(steps, body, generation, window, outside);
    newest = Math.max(newest, generation);
    inFlight++;
    const id = ++asked;
    return new Promise<MeshData | null>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      const w2 = windowed(window);
      try {
        const last = lastOf(outside);
        w.postMessage({ id, generation, body, steps: plain(wired(steps)), ...(w2 ? { window: { ...w2, outside: plain(w2.outside) } } : {}), ...(last ? { last: { ...last, outside: plain(last.outside) } } : {}) } satisfies BooleansAsk);
      } catch (e) {
        waiting.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    }).finally(settled);
  },
  warm(steps, body, outside, rounds) {
    const w = booleansWorker();
    if (!w) return here.warm(steps, body, outside, rounds);
    try {
      // Generation 0: any edit's ask waiting with it makes it stale (`./mesh-boolean-worker.ts`).
      const last = lastOf(outside);
      w.postMessage({ id: 0, generation: 0, body, steps: plain(wired(steps)), warm: true, rounds: [...(rounds ?? [])], ...(last ? { last: { ...last, outside: plain(last.outside) } } : {}) } satisfies BooleansAsk);
    } catch {
      // A warm-up that cannot cross is not made.
    }
  },
};

/** Where the chains run: the worker in a page with the bundle, else this thread on a turn of its own. */
export const booleansRunner = (): BooleansRunner => offThread;

/**
 * Resolves when no chain is in flight and what their answers start has run (a test waits on it): a turn after the last
 * answer, so a draw of several bodies asks its next chain before this looks again.
 */
export async function booleansIdle(): Promise<void> {
  do {
    if (inFlight > 0) await new Promise<void>((r) => idle.push(r));
    await new Promise((r) => setTimeout(r, 0));
  } while (inFlight > 0);
}
