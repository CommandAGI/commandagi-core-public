"use client";

// DataView — the big-data view over a DataSheet.source, fed by any QueryEngine (DuckDB over a Drive
// file, an HTTP/API URL, or a live platform surface — all real). Reuses the data editor's ResultGrid +
// ProfilePanel verbatim so a multi-million-row capped result stays light. Renders: SQL editor (for
// sql-capable engines) / a fixed projection banner (non-SQL engines) + the virtualized result grid;
// the schema browser feeds the left rail, the profiler feeds the right dock (both surfaced by SheetEditor).

import { useCallback, useEffect, useRef, useState } from "react";
import { Icons, LogoLoader } from "@commandagi/ui";
import { fmtNumber } from "@commandagi/appkit-ui";
import { ResultGrid } from "@commandagi/app-data/ui/ResultGrid";
import type { QueryEngine, QueryResult } from "../data/QueryEngine";
import { useTranslations } from "../messages";

function quoteIdent(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}

export function DataView({
  engine,
  error,
  initialQuery,
  onResult,
  onActiveRelation,
}: {
  engine: QueryEngine | null;
  error: string | null;
  /** seed SQL (e.g. from DataSheet.query) */
  initialQuery?: string;
  /** lift the latest result up (so chart/pivot can read it). */
  onResult?: (r: QueryResult | null) => void;
  onActiveRelation?: (rel: string | null) => void;
}) {
  const t = useTranslations("editors.sheets.data");
  const [sql, setSql] = useState(initialQuery ?? "");
  const [result, setResult] = useState<QueryResult | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const seeded = useRef(false);

  const execute = useCallback(
    async (text: string, relation?: string | null) => {
      if (!engine) return;
      setRunning(true);
      setQueryError(null);
      try {
        const r = await engine.query(text);
        setResult(r);
        onResult?.(r);
        onActiveRelation?.(relation ?? engine.defaultTable ?? null);
      } catch (err) {
        setQueryError(err instanceof Error ? err.message : String(err));
        setResult(null);
        onResult?.(null);
      } finally {
        setRunning(false);
      }
    },
    [engine, onResult, onActiveRelation],
  );

  // seed once engine ready
  useEffect(() => {
    if (!engine || seeded.current) return;
    seeded.current = true;
    const table = engine.defaultTable;
    const initial =
      initialQuery ||
      (engine.supportsSql && table ? `SELECT * FROM ${quoteIdent(table)} LIMIT 200` : "");
    setSql(initial);
    if (engine.supportsSql) void execute(initial || "SELECT 1", table);
    else void execute("", table); // surfaces ignore SQL
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  const onRun = useCallback(() => {
    if (running || !engine) return;
    void execute(engine.supportsSql ? sql : "");
  }, [running, engine, sql, execute]);

  if (error) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div className="text-muted flex max-w-md flex-col items-center gap-2">
          <Icons.Info className="h-6 w-6" />
          <p className="text-text text-sm">{error}</p>
        </div>
      </div>
    );
  }
  if (!engine) {
    return (
      <div className="text-muted grid h-full min-h-[45vh] place-items-center">
        <div className="flex flex-col items-center gap-3 text-center">
          <LogoLoader size={36} className="text-brand" />
          <span className="text-xs">Starting the data engine…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {engine.supportsSql ? (
        <div className="border-line bg-bg shrink-0 border-b">
          <textarea
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                onRun();
              }
            }}
            spellCheck={false}
            placeholder={t("sqlPlaceholder")}
            className="bg-bg text-text placeholder:text-muted block h-28 w-full resize-y px-3 py-2.5 font-mono text-[13px] leading-5 outline-none"
          />
          <div className="border-line flex min-w-0 items-center gap-2 border-t px-2 py-1.5">
            <button
              type="button"
              onClick={onRun}
              disabled={running}
              className="rounded-pill inline-flex min-h-11 items-center gap-1.5 px-3 py-1 text-sm font-medium text-[var(--btn-primary-fg)] disabled:opacity-40 sm:min-h-9"
              style={{ background: "var(--btn-primary-bg)" }}
            >
              {running ? (
                <Icons.Spinner className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Icons.Play className="h-3.5 w-3.5" />
              )}
              {t("run")}
              <kbd className="ml-0.5 hidden text-[10px] opacity-70 sm:inline">⌘↵</kbd>
            </button>
            <span className="rounded-pill bg-panel-2 text-muted ml-auto min-w-0 truncate px-2 py-0.5 text-[11px]">
              {engine.label}
            </span>
          </div>
        </div>
      ) : (
        <div className="border-line bg-panel text-muted flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-[12px]">
          <Icons.Layers className="h-3.5 w-3.5" />
          {/* `engine.label` names the live surface — DATA from the source, interpolated. One message
              with a `<name>` tag rather than three JSX fragments around the emphasis. */}
          <span>{t.rich("liveSurface", {
            engine: engine.label,
            name: (chunks) => <span className="text-text">{chunks}</span>,
          })}</span>
          <button
            type="button"
            onClick={onRun}
            disabled={running}
            className="text-accent ml-auto hover:underline disabled:opacity-40"
          >
            {t("refresh")}
          </button>
        </div>
      )}

      <div className="border-line bg-panel text-muted cagi-scroll flex min-h-7 shrink-0 items-center gap-3 overflow-x-auto whitespace-nowrap border-b px-3 py-1 text-[12px]">
        {queryError ? (
          <span className="text-bad truncate" title={queryError}>
            {queryError}
          </span>
        ) : result ? (
          <>
            {/* ICU chooses the plural form — Spanish has one/other, Simplified Chinese has neither,
                and `n === 1 ? "row" : "rows"` is exactly what §2c says a homegrown `t()` dies on. The
                DIGITS still come from `fmtNumber`, so there stays one number path with one no-host
                behaviour (see the note in appkit-ui/host.ts). */}
            <span className="text-text">
              {t("rowCount", {
                count: result.rowCount,
                formatted: fmtNumber(result.rowCount, "integer"),
              })}
            </span>
            <span>·</span>
            <span>{t("elapsed", { ms: fmtNumber(Math.round(result.ms), "integer") })}</span>
            {result.truncated && <span className="text-warn">· {t("capped")}</span>}
          </>
        ) : (
          <span>{t("runToSee")}</span>
        )}
      </div>

      <div className="bg-bg min-h-0 flex-1">
        {result ? (
          <ResultGrid result={result} />
        ) : (
          <div className="text-muted grid h-full place-items-center text-sm">{t("noResults")}</div>
        )}
      </div>
    </div>
  );
}
