// THE FRONTIER IN THIS BROWSER (ui/model/frontier.ts): each document's frontier kept in the kept builds' IndexedDB
// database (sim/kept-db.ts), under a bound measured against the browser's quota.
//
// A frontier holds 4.5 times the bytes the text BRep did (11.7 MB over the seed documents; docs/research/
// 3d-performance.md § every step settles), and a person opens many documents: unbounded, the frontiers alone would fill
// the origin's quota and the browser would refuse every write of the site's other stores too. So:
//  - THE BUDGET is read from `navigator.storage.estimate()` (a worker has it): every frontier together at most
//    `FRONTIER_SHARE` of the quota and at most `FRONTIER_TOTAL_MAX`; one document's at most a quarter of that and at
//    most `FRONTIER_DOCUMENT_MAX` (its oldest steps are left out, as the frontier itself drops them).
//  - LEAST RECENTLY OPENED FIRST OUT: a document's frontier is read when its document is opened in a worker, and that
//    read is its time (`index.read`); over the budget, the frontiers of the documents opened longest ago are forgotten.
//  - A FULL QUOTA (`QuotaExceededError`) forgets the frontiers opened longest ago until the write would fit, and writes
//    once more; refused again, the frontier is kept in memory only, for the worker's life. Nothing else is touched:
//    the placed files' builds are kept by their own cap (./source-cache.ts).
// No Node module here: the page's workers bundle it.
import { ask, done, keptDatabase } from "@commandagi/app-3d-design/sim/kept-db";
import type { FrontierBlob } from "@commandagi/app-3d-design/ui/model/frontier";
import type { KeptStore } from "./source-cache.js";

/** The share of the origin's quota every frontier together may take. */
export const FRONTIER_SHARE = 0.05;
/** The most bytes every frontier together keeps, however large the quota. */
export const FRONTIER_TOTAL_MAX = 256 * 1024 * 1024;
/** The most bytes one document's frontier keeps. */
export const FRONTIER_DOCUMENT_MAX = 16 * 1024 * 1024;
/** The bound when the browser says nothing of its quota (no `navigator.storage`). */
const UNMEASURED = 64 * 1024 * 1024;

export interface FrontierBudget {
  /** The origin's quota as the browser said it, in bytes (null: not said). */
  quota: number | null;
  /** Every frontier together, in bytes. */
  total: number;
  /** One document's frontier, in bytes. */
  perDocument: number;
}

type Estimate = () => Promise<{ quota?: number; usage?: number }>;

/** The frontiers' budget from the browser's quota (`estimate`, by default `navigator.storage.estimate`). */
export async function frontierBudget(estimate?: Estimate): Promise<FrontierBudget> {
  const storage = (globalThis as { navigator?: { storage?: { estimate?: Estimate } } }).navigator?.storage;
  const ask = estimate ?? (storage?.estimate ? () => storage.estimate!() : undefined);
  const quota = ask ? ((await ask().catch(() => ({}))) as { quota?: number }).quota ?? null : null;
  const total = quota != null && quota > 0 ? Math.min(FRONTIER_TOTAL_MAX, Math.floor(quota * FRONTIER_SHARE)) : UNMEASURED;
  return { quota, total, perDocument: Math.min(FRONTIER_DOCUMENT_MAX, Math.floor(total / 4)) };
}

/** A frontier's bytes as the store counts them: each step's BRep, and a kilobyte for the rest of the step. */
export const frontierBlobBytes = (b: FrontierBlob) =>
  b.entries.reduce((n, [, d]) => n + 1024 + d.out.reduce((m, t) => m + ("brep" in t ? t.brep.byteLength : 0), 0) + d.results.reduce((m, [, r]) => m + (r.tool?.byteLength ?? 0), 0), 0);

/** `blob` with its oldest steps left out until it fits `bytes` (its steps are oldest first, as the frontier keeps them). */
export function trimmedBlob(blob: FrontierBlob, bytes: number): FrontierBlob {
  if (frontierBlobBytes(blob) <= bytes) return blob;
  const kept: FrontierBlob["entries"] = [];
  let n = 0;
  for (let i = blob.entries.length - 1; i >= 0; i--) {
    const one = frontierBlobBytes({ entries: [blob.entries[i]!] });
    if (n + one > bytes) break;
    kept.unshift(blob.entries[i]!);
    n += one;
  }
  return { entries: kept };
}

/** Whether `e` is the browser's refusal of a write over its quota. */
export const overQuota = (e: unknown): boolean => {
  const name = (e as { name?: string } | null)?.name;
  return name === "QuotaExceededError" || (name === "AbortError" && /quota/i.test(String((e as { message?: string }).message ?? "")));
};

export interface FrontierStore extends KeptStore<FrontierBlob> {
  /** What the store did: frontiers forgotten for the budget or the quota, writes refused, and those kept in memory only. */
  readonly stats: { evicted: number; quotaRefusals: number; inMemory: number; budget: FrontierBudget | null };
}

const isFrontier = (key: string) => key.includes("|frontier:");

/**
 * The frontiers in the kept builds' database, bounded by the budget ({@link frontierBudget}), read once per store.
 * `estimate`: the quota's reader (a test gives its own).
 */
export function indexedDbFrontierStore({ estimate, open = keptDatabase() }: { estimate?: Estimate; open?: () => Promise<IDBDatabase> } = {}): FrontierStore {
  const memory = new Map<string, FrontierBlob>();
  const stats: FrontierStore["stats"] = { evicted: 0, quotaRefusals: 0, inMemory: 0, budget: null };
  let budget: Promise<FrontierBudget> | null = null;
  const budgetNow = () => (budget ??= frontierBudget(estimate).then((b) => (stats.budget = b)));

  /** The frontiers kept, the least recently opened first: { key, bytes, read }. */
  async function kept(d: IDBDatabase): Promise<{ key: string; bytes: number; read: number }[]> {
    const t = d.transaction("index", "readonly");
    const keys = (await ask(t.objectStore("index").getAllKeys())) as string[];
    const entries = (await ask(t.objectStore("index").getAll())) as { bytes: number; read: number }[];
    return keys.map((key, i) => ({ key, ...entries[i]! })).filter((e) => isFrontier(e.key)).sort((a, b) => a.read - b.read);
  }

  /** Forget the frontiers opened longest ago (never `keep`) until `room` bytes more fit under `total`. → bytes forgotten. */
  async function forget(d: IDBDatabase, keep: string, room: number, total: number): Promise<number> {
    const all = await kept(d);
    let sum = all.filter((e) => e.key !== keep).reduce((n, e) => n + e.bytes, 0), freed = 0;
    const gone: string[] = [];
    for (const e of all) {
      if (sum + room <= total) break;
      if (e.key === keep) continue;
      gone.push(e.key);
      sum -= e.bytes;
      freed += e.bytes;
    }
    if (!gone.length) return 0;
    const w = d.transaction(["sources", "index"], "readwrite");
    for (const k of gone) {
      w.objectStore("sources").delete(k);
      w.objectStore("index").delete(k);
    }
    await done(w);
    stats.evicted += gone.length;
    return freed;
  }

  async function write(d: IDBDatabase, key: string, blob: FrontierBlob, bytes: number): Promise<void> {
    const t = d.transaction(["sources", "index"], "readwrite");
    t.objectStore("sources").put(blob, key);
    t.objectStore("index").put({ bytes, read: Date.now() }, key);
    await done(t);
  }

  return {
    stats,
    async get(key) {
      const held = memory.get(key);
      if (held) return held;
      const d = await open();
      const t = d.transaction(["sources", "index"], "readwrite");
      const blob = (await ask(t.objectStore("sources").get(key))) as FrontierBlob | undefined;
      // Opened now: this document's frontier is the last to go.
      if (blob) {
        const entry = (await ask(t.objectStore("index").get(key))) as { bytes: number } | undefined;
        t.objectStore("index").put({ bytes: entry?.bytes ?? frontierBlobBytes(blob), read: Date.now() }, key);
      }
      await done(t);
      return blob;
    },
    async put(key, value) {
      const { total, perDocument } = await budgetNow();
      const blob = trimmedBlob(value, perDocument);
      const bytes = frontierBlobBytes(blob);
      if (memory.has(key)) {
        memory.set(key, blob);
        return;
      }
      const d = await open();
      await forget(d, key, bytes, total);
      try {
        await write(d, key, blob, bytes);
        return;
      } catch (e) {
        if (!overQuota(e)) throw e;
        stats.quotaRefusals++;
      }
      // The origin is full: forget the other frontiers, the least recently opened first, until as many bytes as this one
      // are free; then write once more.
      const others = (await kept(d)).filter((e) => e.key !== key).reduce((n, e) => n + e.bytes, 0);
      await forget(d, key, bytes, others);
      try {
        await write(d, key, blob, bytes);
      } catch (e) {
        if (!overQuota(e)) throw e;
        stats.quotaRefusals++;
        memory.set(key, blob);
        stats.inMemory++;
      }
    },
  };
}
