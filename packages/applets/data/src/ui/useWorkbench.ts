"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Workbench,
  dataKindOf,
  type TableInfo,
  type QueryResult,
  type ColumnProfile,
} from "./engine";
import type { SqliteSkipped } from "./sqliteImport";

export type LoadState =
  | { phase: "loading"; detail: string }
  | { phase: "ready" }
  | { phase: "error"; message: string; recoverable: boolean };

export interface UseWorkbench {
  state: LoadState;
  tables: TableInfo[];
  defaultTable: string | null;
  /** SQLite tables SQLite WASM could not read (with its reason); empty for every other file. */
  skipped: SqliteSkipped[];
  /** Run SQL → results (auto-limited). */
  run: (sql: string) => Promise<QueryResult>;
  /** Profile a relation's columns (pushed to DuckDB). */
  profile: (relation: string) => Promise<ColumnProfile[]>;
  /** Export full (un-limited) query result as bytes. */
  exportResult: (sql: string, format: "csv" | "parquet") => Promise<Uint8Array>;
  /** Refresh the schema list (after CREATE/DROP). */
  refresh: () => Promise<void>;
}

/**
 * Fetches the primary file from `url`, opens it in DuckDB, and exposes a thin query/profile API.
 * Everything is browser-only and lazily loads the engine — nothing runs server-side. On CDN failure
 * it returns a recoverable error so the UI can offer a raw download instead of crashing.
 */
export function useWorkbench(url: string, fileName: string): UseWorkbench {
  const [state, setState] = useState<LoadState>({ phase: "loading", detail: "Fetching file…" });
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [skipped, setSkipped] = useState<SqliteSkipped[]>([]);
  const wbRef = useRef<Workbench | null>(null);
  const defaultTableRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    let wb: Workbench | null = null;
    (async () => {
      try {
        const kind = dataKindOf(fileName);
        if (kind === "unknown") {
          // avro/orc and friends: we can fetch but not query in-browser.
          throw new RecoverableError(
            `In-browser SQL isn't available for .${fileName.split(".").pop()} files yet.`,
          );
        }
        setState({ phase: "loading", detail: "Fetching file…" });
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Couldn't load the file (${res.status}).`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!alive) return;

        setState({ phase: "loading", detail: "Starting the SQL engine…" });
        wb = await Workbench.open(fileName, bytes);
        if (!alive) {
          await wb.close();
          return;
        }
        wbRef.current = wb;
        defaultTableRef.current = wb.defaultTable;
        setSkipped(wb.skippedTables);

        setState({ phase: "loading", detail: "Reading schema…" });
        const schema = await wb.schema();
        if (!alive) return;
        setTables(schema);
        setState({ phase: "ready" });
      } catch (err) {
        if (!alive) return;
        const recoverable =
          err instanceof RecoverableError ||
          /cdn|network|fetch|worker|wasm|jsdelivr/i.test(String(err));
        setState({ phase: "error", message: humanError(err), recoverable });
      }
    })();
    return () => {
      alive = false;
      wbRef.current = null;
      wb?.close().catch(() => {});
    };
    // One mount, one document (`url`): a new name is not a reason to read the file and start the engine again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  const run = useCallback(async (sql: string) => {
    const wb = wbRef.current;
    if (!wb) throw new Error("The engine isn't ready yet.");
    return wb.query(sql);
  }, []);

  const profile = useCallback(async (relation: string) => {
    const wb = wbRef.current;
    if (!wb) throw new Error("The engine isn't ready yet.");
    return wb.profile(relation);
  }, []);

  const exportResult = useCallback(async (sql: string, format: "csv" | "parquet") => {
    const wb = wbRef.current;
    if (!wb) throw new Error("The engine isn't ready yet.");
    return wb.exportResult(sql, format);
  }, []);

  const refresh = useCallback(async () => {
    const wb = wbRef.current;
    if (!wb) return;
    setTables(await wb.schema());
  }, []);

  return {
    state,
    tables,
    defaultTable: defaultTableRef.current,
    skipped,
    run,
    profile,
    exportResult,
    refresh,
  };
}

class RecoverableError extends Error {}

function humanError(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  // Parquet and JSON lines are read by DuckDB extensions, loaded from the pinned copies the workbench serves beside the
  // engine (duck.ts). A bundle made offline has none; the engine itself loaded.
  if (/extensions\.duckdb\.org|duckdb_extension/i.test(m)) {
    return "This file needs a DuckDB extension (Parquet needs `parquet`, JSON lines need `json`), and this page could not load it from the extensions served with the workbench. The SQL engine itself is working: CSV, Arrow, SQLite and DuckDB files open without it.";
  }
  if (/jsdelivr|cdn|importScripts|Worker|wasm/i.test(m)) {
    return "Couldn't load the in-browser SQL engine (the DuckDB CDN may be blocked on this network).";
  }
  return m || "Something went wrong opening this file.";
}
