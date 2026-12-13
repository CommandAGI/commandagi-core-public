// duck.ts — DuckDB-wasm engine loader for the Data workbench.
//
// CRITICAL Next.js + Cloudflare/OpenNext constraint: DuckDB ships ~80 MB of wasm + several
// multi-megabyte web-worker bundles. Letting webpack parse/bundle them blew up our build before
// (and would never fit a Cloudflare Worker). So we load *everything* at runtime from the official
// jsDelivr CDN: `getJsDelivrBundles()` + `selectBundle()` pick the right wasm/worker for the
// browser, and we instantiate the worker from the CDN URL via the documented Blob-worker trick
// (`importScripts("<cdn worker>")`). The only thing webpack sees is the tiny `duckdb-browser` API
// surface (loaders/types) — never the wasm or worker payloads.
//
// All loading is dynamic `import()` so none of it can enter the server graph; EditorHost already
// mounts the editor `ssr:false`, and the import here is awaited inside a browser-only effect.

import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";

export type DuckMod = typeof import("@duckdb/duckdb-wasm");

let dbPromise: Promise<AsyncDuckDB> | null = null;

/** A live Arrow Table as returned by `conn.query` — duck-typed to avoid an apache-arrow import. */
export interface ArrowField {
  name: string;
  type: { toString(): string };
}
export interface ArrowTable {
  numRows: number;
  schema: { fields: ArrowField[] };
  toArray(): Array<Record<string, unknown>>;
}

/**
 * Boot a single shared DuckDB instance, loading the wasm + worker bundle from jsDelivr at runtime.
 * Idempotent — repeated calls return the same instance. Throws (caught by the UI → graceful degrade)
 * if the CDN is unreachable.
 */
export function getDuckDb(): Promise<AsyncDuckDB> {
  if (!dbPromise) {
    dbPromise = boot().catch((err) => {
      dbPromise = null; // allow retry after a transient CDN failure
      throw err;
    });
  }
  return dbPromise;
}

async function boot(): Promise<AsyncDuckDB> {
  // Runtime, browser-only import — webpack keeps this out of the server bundle, and the heavy wasm
  // is fetched from the CDN, not from our own bundle.
  const duckdb: DuckMod = await import("@duckdb/duckdb-wasm");

  // Self-hosted where the host serves the engine beside the editor bundles (the CommandAGI workbench copies DuckDB's
  // browser bundles into the folder NEXT_PUBLIC_EDITOR_WASM_BASE names); else the CDN, as before.
  const base = process.env.NEXT_PUBLIC_EDITOR_WASM_BASE;
  const bundles = base
    ? {
        mvp: { mainModule: `${base}/duckdb/duckdb-mvp.wasm`, mainWorker: `${base}/duckdb/duckdb-browser-mvp.worker.js` },
        eh: { mainModule: `${base}/duckdb/duckdb-eh.wasm`, mainWorker: `${base}/duckdb/duckdb-browser-eh.worker.js` },
      }
    : duckdb.getJsDelivrBundles();
  const bundle = await duckdb.selectBundle(bundles);
  if (!bundle.mainWorker) throw new Error("DuckDB: no worker bundle available for this browser");

  // The documented Blob-worker pattern: a tiny same-origin worker that `importScripts` the real
  // (cross-origin, CDN-hosted) worker. This sidesteps the cross-origin Worker restriction and means
  // webpack never has to resolve a worker URL.
  const workerUrl = URL.createObjectURL(
    new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }),
  );

  const worker = new Worker(workerUrl);
  const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
  const db = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);
  // The extensions DuckDB loads by itself (Parquet, JSON) come from the pinned copies served beside the engine
  // (packages/applets/data/duckdb-extensions.mjs, dist-apps/duckdb/extensions/), never from extensions.duckdb.org:
  // the workbench page may fetch from its own origin only. The setting is global, so every connection reads it.
  if (base) {
    const conn = await db.connect();
    try {
      await conn.query(`SET GLOBAL custom_extension_repository = '${String(new URL(`${base}/duckdb/extensions`, globalThis.location?.href)).replace(/'/g, "''")}'`);
    } finally {
      await conn.close();
    }
  }
  return db;
}

/** Run a query on a connection and return the Arrow result (duck-typed). */
export async function runQuery(conn: AsyncDuckDBConnection, sql: string): Promise<ArrowTable> {
  const t = (await conn.query(sql)) as unknown as ArrowTable;
  return t;
}
