// THE 3D EDITOR'S KEPT BUILDS, IN THIS BROWSER: one IndexedDB database per site, `commandagi-3d-sources`. It holds the
// placed files the page's kernel built (`sources`, with their sizes and last reads in `index`; eval/src/source-cache.ts),
// each placed 3D document's build among them (`<build>|placed:<key>`; ui/model/placed-builds.ts),
// and the live worlds that came to rest (`settled`; runtime/adapters/sim-host.js), so a re-open builds no unchanged file and does not
// settle an unchanged world again. Settings → apps → 3d → "clear the kept 3D builds" deletes the database, both at once
// (packages/appkit/workbench/page-kernel.js `clearKeptBuilds`). No Node module here: the page and its workers bundle it.

/** The database's name: page-kernel.js `KEPT_BUILDS_DATABASE` is the same. */
export const KEPT_DATABASE = "commandagi-3d-sources";
// Its version is the number of its stores: a store added is an upgrade, which makes it.
const STORES = ["sources", "index", "settled"] as const;

/**
 * An opener of the database with every store it has (each opener makes the ones missing), opened once. A person who
 * clears the kept builds closes this connection: the next call opens a new database.
 */
export function keptDatabase(): () => Promise<IDBDatabase> {
  let db: Promise<IDBDatabase> | null = null;
  return () => (db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(KEPT_DATABASE, STORES.length);
    r.onupgradeneeded = () => {
      for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s);
    };
    r.onsuccess = () => {
      const d = r.result;
      d.onversionchange = () => {
        d.close();
        db = null;
      };
      resolve(d);
    };
    r.onerror = () => {
      db = null;
      reject(r.error);
    };
  }));
}

export const ask = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
export const done = (t: IDBTransaction) => new Promise<void>((resolve, reject) => {
  t.oncomplete = () => resolve();
  t.onerror = () => reject(t.error);
  t.onabort = () => reject(t.error);
});

/** Where a world at rest is kept between opens, by its key (sim-host.js `restKey`). */
export interface SettledStore<T> {
  get(key: string): Promise<T | undefined>;
  put(key: string, state: T): Promise<void>;
}

/** The worlds at rest in the kept builds' database: at most `keep` of them, the least recently read forgotten first. */
export function indexedDbSettledStore<T>(keep = 64): SettledStore<T> {
  const open = keptDatabase();
  return {
    async get(key) {
      const d = await open();
      const t = d.transaction("settled", "readwrite"), s = t.objectStore("settled");
      const kept = (await ask(s.get(key))) as { state: T; read: number } | undefined;
      if (kept) s.put({ state: kept.state, read: Date.now() }, key);
      await done(t);
      return kept?.state;
    },
    async put(key, state) {
      const d = await open();
      const t = d.transaction("settled", "readwrite"), s = t.objectStore("settled");
      s.put({ state, read: Date.now() }, key);
      const keys = (await ask(s.getAllKeys())) as string[];
      if (keys.length > keep) {
        const all = (await ask(s.getAll())) as { read: number }[];
        const order = keys.map((k, i) => ({ k, read: all[i]!.read })).sort((a, b) => a.read - b.read);
        for (const e of order.slice(0, keys.length - keep)) s.delete(e.k);
      }
      await done(t);
    },
  };
}
