"use client";

// useDataSource — resolves a DataSheet.source into a live QueryEngine (DuckDB file / remote / surface)
// and exposes its schema. Mirrors the data editor's useWorkbench load lifecycle. The `file` source
// fetches bytes from the workbook's primary URL (ref:"self") or a sibling (readSibling) and opens
// DuckDB; `remote`/`surface` instantiate their scaffolded adapters (which call server endpoints).

import { useEffect, useRef, useState } from "react";
import type { DataSheet, DataSourceRef } from "@commandagi/app-sheets/types";
import type { QueryEngine, TableInfo } from "./QueryEngine";
import { DuckDbEngine } from "./duckdbEngine";
import { RemoteEngine } from "./remoteEngine";
import { SurfaceEngine } from "./surfaceEngine";

export type DataState =
  | { phase: "loading"; detail: string }
  | { phase: "ready" }
  | { phase: "error"; message: string };

export interface UseDataSource {
  state: DataState;
  engine: QueryEngine | null;
  tables: TableInfo[];
  refreshSchema: () => Promise<void>;
}

export function useDataSource(
  sheet: DataSheet | null,
  ctx: {
    primaryUrl: string;
    primaryName: string;
    readSibling: (name: string) => Promise<ArrayBuffer | null>;
  },
): UseDataSource {
  const [state, setState] = useState<DataState>({ phase: "loading", detail: "Resolving source…" });
  const [tables, setTables] = useState<TableInfo[]>([]);
  const engineRef = useRef<QueryEngine | null>(null);
  const sourceKey = sheet ? JSON.stringify(sheet.source) : null;

  useEffect(() => {
    if (!sheet) {
      setState({ phase: "error", message: "No data source." });
      return;
    }
    let alive = true;
    let engine: QueryEngine | null = null;
    (async () => {
      try {
        setState({ phase: "loading", detail: "Resolving source…" });
        engine = await buildEngine(sheet.source, ctx);
        if (!alive) {
          await engine?.close();
          return;
        }
        engineRef.current = engine;
        setState({ phase: "loading", detail: "Reading schema…" });
        const schema = await engine.schema().catch(() => []);
        if (!alive) return;
        setTables(schema);
        setState({ phase: "ready" });
      } catch (err) {
        if (!alive) return;
        setState({ phase: "error", message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      alive = false;
      engineRef.current = null;
      engine?.close().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  const refreshSchema = async () => {
    const e = engineRef.current;
    if (e) setTables(await e.schema().catch(() => []));
  };

  return { state, engine: engineRef.current, tables, refreshSchema };
}

async function buildEngine(
  source: DataSourceRef,
  ctx: {
    primaryUrl: string;
    primaryName: string;
    readSibling: (name: string) => Promise<ArrayBuffer | null>;
  },
): Promise<QueryEngine> {
  if (source.kind === "file") {
    let bytes: ArrayBuffer | null;
    let name: string;
    if (source.ref === "self") {
      const res = await fetch(ctx.primaryUrl);
      if (!res.ok) throw new Error(`Couldn't load the file (${res.status}).`);
      bytes = await res.arrayBuffer();
      name = ctx.primaryName;
    } else {
      bytes = await ctx.readSibling(source.ref);
      if (!bytes) throw new Error(`Sibling file "${source.ref}" not found.`);
      name = source.ref;
    }
    return DuckDbEngine.open(name, new Uint8Array(bytes));
  }
  if (source.kind === "remote") {
    return new RemoteEngine({
      engine: source.engine,
      url: source.url,
      table: source.table,
      format: source.format,
    });
  }
  // surface
  return new SurfaceEngine(source.surface, source.params);
}
