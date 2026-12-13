// THE TRACES A BROWSER KEEPS — a trace of a file's numbers (`./trace.ts`) is worth keeping: a large assembly's takes
// minutes of CPU. It is kept in IndexedDB under the signed-in account and the trace's key, so a person's traces are read
// only for that person. The database is removed at sign-out (packages/appkit/workbench/page-kernel.js
// `clearNumberTraces`). A guest's document and a shared one are never kept (`./trace.ts` callers). Whatever cannot be read
// as a trace is ignored: the file is traced again.

import type { NumberTrace } from "./bounds.js";

export const NUMBER_TRACES_DATABASE = "commandagi-number-traces";
const STORE = "traces";
/** What one browser keeps, the oldest used going first. */
export const NUMBER_TRACES_BYTES = 64 * 1024 * 1024;

export interface KeptTrace {
  id: string;
  text: string;
  usedAt: number;
}

/** The ids to remove so that what is kept fits `cap`: the entries used longest ago, never the one just written. */
export function evicted(entries: readonly Pick<KeptTrace, "id" | "usedAt" | "text">[], cap: number, keep: string): string[] {
  let total = entries.reduce((n, e) => n + e.text.length, 0);
  const out: string[] = [];
  for (const e of [...entries].sort((a, b) => a.usedAt - b.usedAt)) {
    if (total <= cap) break;
    if (e.id === keep) continue;
    total -= e.text.length;
    out.push(e.id);
  }
  return out;
}

/** The trace a kept text holds for `key`, or null when it is anything else. */
export function traceFrom(text: unknown, key: string): NumberTrace | null {
  try {
    const t = JSON.parse(String(text)) as NumberTrace;
    return t?.key === key && typeof t.numbers?.runs === "number" && Array.isArray(t.numbers.shapes) && t.numbers.sets && t.numbers.moves ? t : null;
  } catch {
    return null;
  }
}

const done = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

function openDatabase(): Promise<IDBDatabase> {
  const r = indexedDB.open(NUMBER_TRACES_DATABASE, 1);
  r.onupgradeneeded = () => void r.result.createObjectStore(STORE, { keyPath: "id" });
  return done(r).then((db) => {
    // A sign-out deletes the database: this connection must not hold it open.
    db.onversionchange = () => db.close();
    return db;
  });
}

export interface TraceKeep {
  get(key: string): Promise<NumberTrace | null>;
  put(trace: NumberTrace): Promise<void>;
}

/** The traces of `account`, for sandbox build `build`: another build's are never read. Nothing here ever throws. */
export function traceKeep(account: string, build: string): TraceKeep {
  const idOf = (key: string) => `${account}\0${build}\0${key}`;
  const quietly = async <T>(work: (db: IDBDatabase) => Promise<T>, otherwise: T): Promise<T> => {
    let db: IDBDatabase | null = null;
    try {
      db = await openDatabase();
      return await work(db);
    } catch {
      return otherwise;
    } finally {
      db?.close();
    }
  };
  return {
    get: (key) => quietly(async (db) => {
      const store = db.transaction(STORE, "readwrite").objectStore(STORE);
      const kept = (await done(store.get(idOf(key)))) as KeptTrace | undefined;
      const trace = kept ? traceFrom(kept.text, key) : null;
      if (kept) trace ? void store.put({ ...kept, usedAt: Date.now() }) : void store.delete(kept.id);
      return trace;
    }, null),
    put: (trace) => quietly(async (db) => {
      const id = idOf(trace.key);
      const store = db.transaction(STORE, "readwrite").objectStore(STORE);
      await done(store.put({ id, text: JSON.stringify(trace), usedAt: Date.now() } satisfies KeptTrace));
      for (const gone of evicted((await done(store.getAll())) as KeptTrace[], NUMBER_TRACES_BYTES, id)) store.delete(gone);
    }, undefined),
  };
}
