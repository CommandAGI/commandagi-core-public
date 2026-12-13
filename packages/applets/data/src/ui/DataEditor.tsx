"use client";

// DataEditor — the table / database WORKBENCH. Open a data file (parquet/arrow/csv/tsv/json/ndjson) or an
// embedded database (sqlite/duckdb), browse its tables, or run ad-hoc DuckDB SQL: pick a table on the left, scroll its rows in a
// windowed grid (rows stream in/out on demand — see DataGrid), click a header to sort, inspect per-column
// profiles on the right, and export. Everything runs in-browser via DuckDB-wasm; the engine + its
// multi-megabyte wasm/worker payloads load at runtime from the jsDelivr CDN (see ./duck.ts), so webpack
// never bundles them and the Cloudflare Worker stays tiny.
//
// It wears the shared FocusFrame shell (the same in-place focus model the eda editor uses):
//   • header   — file name + Back/Exit + Rename.
//   • left     — the table switcher (tables/views · columns · row counts; click one to browse it).
//   • toolbar  — the current table name + row count + Export (CSV/Parquet).
//   • children — the windowed DataGrid of the current table.
//   • right    — the ProfilePanel (column profiler) → the shared RightDock.
//
// HOOKS: every use* hook runs unconditionally at the top, before any branch — the phase-based body is
// conditional JSX, never conditional hooks. On CDN failure the workbench reports a recoverable error and
// the canvas offers a raw download (honest degrade).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icons, type DropMenuItem } from "@commandagi/ui";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import { usePublishDeixisPicker, pickDomTargets } from "@commandagi/appkit-ui/editorDeixis";
import { FocusFrame, fmtNumber } from "@commandagi/appkit-ui";
import { LoadingScreen } from "@commandagi/appkit-ui";
import { useWorkbench } from "./useWorkbench";
import { DataGrid, type GridSort } from "./DataGrid";
import { ResultGrid } from "./ResultGrid";
import { ProfilePanel } from "./ProfilePanel";
import { dataKindOf, type QueryResult, type ColumnProfile } from "./engine";
import { exportableQueryStatement, isRunQueryShortcut, queryExportName } from "./sqlConsole";
import { useTranslations } from "./messages";

/**
 * The row cap the SQL console advertises — `engine.ts`'s `autoLimit` default, named here so the number
 * in the caption cannot drift from the number the engine enforces. Prose in three languages is three
 * places to forget to update it.
 */
const QUERY_ROW_CAP = 5000;

function quoteIdent(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}

/** SELECT one window of a relation (`ref`: how SQL names it, `TableInfo.ref`), with the active sort applied. */
function windowSql(ref: string, sort: GridSort | null, offset: number, limit: number): string {
  let sql = `SELECT * FROM ${ref}`;
  if (sort) sql += ` ORDER BY ${quoteIdent(sort.col)} ${sort.dir === "desc" ? "DESC" : "ASC"}`;
  return `${sql} LIMIT ${limit} OFFSET ${offset}`;
}

/** SELECT the whole relation (for export), with the active sort applied. */
function exportSql(ref: string, sort: GridSort | null): string {
  let sql = `SELECT * FROM ${ref}`;
  if (sort) sql += ` ORDER BY ${quoteIdent(sort.col)} ${sort.dir === "desc" ? "DESC" : "ASC"}`;
  return sql;
}

export default function DataEditor({
  fileId,
  url,
  fileName,
  canEdit,
  onRename,
  onExport,
  onClose,
}: EditorSurfaceProps) {
  const wb = useWorkbench(url, fileName);

  const [view, setView] = useState<"browse" | "sql">("browse");
  const [selected, setSelected] = useState<string | null>(null);
  const [sort, setSort] = useState<GridSort | null>(null);
  const [total, setTotal] = useState<number | null>(null); // null while resolving the row count
  const [exporting, setExporting] = useState<null | "csv" | "parquet">(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [sql, setSql] = useState("");
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  /** Exact statement that produced `queryResult`; edits after a run must not change what Export executes. */
  const [queryStatement, setQueryStatement] = useState<string | null>(null);
  const [queryRunning, setQueryRunning] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);

  // Profiler state (right panel → RightDock).
  const [profileRelation, setProfileRelation] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<ColumnProfile[]>([]);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const loadProfile = useCallback(
    async (relation: string) => {
      setProfileRelation(relation);
      setProfileLoading(true);
      setProfileError(null);
      try {
        setProfiles(await wb.profile(relation));
      } catch (err) {
        setProfiles([]);
        setProfileError(err instanceof Error ? err.message : String(err));
      } finally {
        setProfileLoading(false);
      }
    },
    [wb.profile],
  );

  /** How SQL names the listed relation `name` (qualified by its schema outside `main`). */
  const refOf = useCallback(
    (name: string) => wb.tables.find((t) => t.name === name)?.ref ?? quoteIdent(name),
    [wb.tables],
  );

  // Resolve a table's row count (drives the grid's virtual height): use the schema COUNT when present,
  // else count once. Always yields a number so the grid never renders against an unknown size.
  const resolveTotal = useCallback(
    async (table: string): Promise<number> => {
      const info = wb.tables.find((t) => t.name === table);
      if (info?.rowCount != null) return info.rowCount;
      try {
        const r = await wb.run(`SELECT COUNT(*) AS n FROM ${refOf(table)}`);
        return Number((r.rows[0] as { n?: unknown })?.n ?? 0);
      } catch {
        return 0;
      }
    },
    [wb.run, wb.tables, refOf],
  );

  const selectTable = useCallback(
    async (name: string) => {
      setSelected(name);
      setSql((current) => current.trim() || `SELECT * FROM ${refOf(name)} LIMIT 100;`);
      setSort(null);
      setTotal(null);
      void loadProfile(name);
      setTotal(await resolveTotal(name));
    },
    [loadProfile, resolveTotal, refOf],
  );

  const toggleSort = useCallback((col: string) => {
    // asc → desc → unsorted. The grid resets + refetches from the new resetKey.
    setSort((prev) =>
      !prev || prev.col !== col
        ? { col, dir: "asc" }
        : prev.dir === "asc"
          ? { col, dir: "desc" }
          : null,
    );
  }, []);

  const runSql = useCallback(async () => {
    const statement = sql.trim();
    if (!statement || queryRunning) return;
    setQueryRunning(true);
    setQueryError(null);
    setExportError(null);
    try {
      const result = await wb.run(statement);
      setQueryResult(result);
      setQueryStatement(statement);
      // DDL/DML may change the schema even when it returns no columns.
      if (result.columns.length === 0) await wb.refresh();
    } catch (err) {
      setQueryResult(null);
      setQueryStatement(null);
      setQueryError(err instanceof Error ? err.message : String(err));
    } finally {
      setQueryRunning(false);
    }
  }, [sql, queryRunning, wb.run, wb.refresh]);

  // Deixis (SERVERLESS_OS §2g): "this table" is the one being viewed, so an agent hears "they mean the
  // `orders` table" — not a screen region. Schema rows carry `data-relation`, so circling them works too.
  usePublishDeixisPicker(`data:${fileId}`, (region) => {
    const hits = pickDomTargets(region, {
      selector: "[data-relation]",
      toTarget: (el) => {
        const name = (el as HTMLElement).dataset.relation;
        return name ? { path: name, label: name, kind: "relation" } : null;
      },
    });
    if (hits.length) return hits;
    return selected ? [{ path: selected, label: selected, kind: "relation" }] : [];
  });

  // Browse the first table once the schema is ready.
  const seededRef = useRef(false);
  useEffect(() => {
    if (wb.state.phase !== "ready" || seededRef.current) return;
    seededRef.current = true;
    const table = wb.defaultTable ?? wb.tables[0]?.name ?? null;
    if (table) void selectTable(table);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wb.state.phase]);

  // The grid's row source: a windowed SELECT bound to the current table + sort.
  const fetchRows = useCallback(
    (offset: number, limit: number) => {
      if (!selected) return Promise.resolve([]);
      return wb.run(windowSql(refOf(selected), sort, offset, limit)).then((r) => r.rows);
    },
    [wb.run, selected, sort, refOf],
  );

  const doExport = useCallback(
    async (format: "csv" | "parquet") => {
      const statement =
        view === "sql"
          ? (exportableQueryStatement(queryStatement, queryResult?.columns.length ?? 0) ?? "")
          : selected
            ? exportSql(refOf(selected), sort)
            : "";
      if (!statement) return;
      setExporting(format);
      setExportError(null);
      try {
        const bytes = await wb.exportResult(statement, format);
        const base = view === "sql" ? queryExportName(fileName) : selected || "table";
        const ct = format === "csv" ? "text/csv" : "application/vnd.apache.parquet";
        await onExport(bytes, `${base}.${format}`, ct);
      } catch (err) {
        setExportError(err instanceof Error ? err.message : String(err));
      } finally {
        setExporting(null);
      }
    },
    [view, queryStatement, queryResult, selected, sort, wb.exportResult, fileName, onExport, refOf],
  );

  const t = useTranslations("editors.data.editor");
  const tExport = useTranslations("editors.data.export");
  const ready = wb.state.phase === "ready";
  const columns = useMemo(
    () => wb.tables.find((t) => t.name === selected)?.columns ?? [],
    [wb.tables, selected],
  );
  // Inline rather than a `labelFor(t, …)` helper: a translator passed as a function PARAMETER is a key
  // no tool can attribute to a namespace, and `check-catalog-freshness` correctly reported
  // `editor.kindDatabase` as orphaned when it was written that way. The extension halves are DATA.
  const kindLabel = useMemo(() => {
    const kind = dataKindOf(fileName);
    if (kind === "sqlite") return t("kindDatabase");
    if (kind === "unknown") return (fileName.split(".").pop() ?? "data").toUpperCase();
    return kind.toUpperCase();
  }, [t, fileName]);
  const canExport =
    ready &&
    exporting === null &&
    (view === "sql"
      ? !!exportableQueryStatement(queryStatement, queryResult?.columns.length ?? 0)
      : !!selected);
  const resetKey = `${selected ?? ""}|${sort ? `${sort.col}:${sort.dir}` : ""}|${total ?? ""}`;

  // ── Toolbar: the current table + row count + Export.
  const toolbar = (
    <>
      {selected && (
        <span className="flex min-w-0 items-center gap-2 text-[13px]">
          <span className="text-text-strong max-w-36 truncate font-semibold">{selected}</span>
          <span className="text-muted hidden shrink-0 tabular-nums md:inline">
            {total != null
              ? t("rowCount", { count: total, formatted: fmtNumber(total, "integer") })
              : t("rowCountPending")}
          </span>
        </span>
      )}
      <span className="ml-auto flex min-w-0 items-center gap-2">
        <button
          type="button"
          aria-pressed={view === "sql"}
          onClick={() => setView((current) => (current === "browse" ? "sql" : "browse"))}
          disabled={!ready}
          className="rounded-pill border-line bg-panel text-text hover:bg-panel-2 h-6 border px-2.5 text-[12px] transition disabled:opacity-40"
        >
          {view === "sql" ? t("browse") : t("sql")}
        </button>
        <ExportMenu exporting={exporting} onExport={doExport} disabled={!canExport} />
        <span className="rounded-pill bg-panel-2 text-muted hidden px-2 py-0.5 text-[11px] sm:inline">
          {kindLabel}
        </span>
      </span>
    </>
  );

  // ── Left: table switcher (tables/views · columns · row counts). Only meaningful once ready.
  const left = ready ? (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto p-1.5">
        {wb.tables.length === 0 && (
          <div className="text-muted px-2 py-3 text-xs">{t("noTables")}</div>
        )}
        {wb.skipped.map((s) => (
          <div key={s.name} className="text-warn px-2 py-1 text-xs" title={s.reason}>
            {t("skippedTable", { name: s.name, reason: s.reason })}
          </div>
        ))}
        {wb.tables.map((t) => (
          <SchemaTable
            key={t.name}
            name={t.name}
            kind={t.kind}
            rowCount={t.rowCount}
            columns={t.columns}
            active={selected === t.name}
            onPick={() => void selectTable(t.name)}
          />
        ))}
      </div>
    </div>
  ) : (
    <div className="flex h-full flex-col">
      <div className="text-muted grid flex-1 place-items-center px-2 py-3 text-xs">
        {wb.state.phase === "error" ? t("unavailable") : t("loadingSchema")}
      </div>
    </div>
  );

  // ── Right: the column profiler → the shared RightDock.
  const right = (
    <ProfilePanel
      relation={profileRelation}
      profiles={profiles}
      loading={profileLoading}
      error={profileError}
    />
  );

  // ── More menu: export the current table (mirrors the toolbar Export, reachable from the header ⋯).
  const menu: DropMenuItem[] = useMemo(
    () => [
      { label: tExport("menuCsv"), disabled: !canExport, onSelect: () => void doExport("csv") },
      {
        label: tExport("menuParquet"),
        disabled: !canExport,
        onSelect: () => void doExport("parquet"),
      },
    ],
    [canExport, doExport, tExport],
  );

  // ── Canvas: the windowed grid of the current table (or a load/error/empty state).
  const browseCanvas = (
    <div className="flex h-full min-h-0 w-full flex-col">
      {wb.state.phase === "loading" ? (
        <LoadingBody detail={wb.state.detail} />
      ) : wb.state.phase === "error" ? (
        <ErrorBody
          message={wb.state.message}
          recoverable={wb.state.recoverable}
          url={url}
          fileName={fileName}
          onClose={onClose}
        />
      ) : !selected || total == null ? (
        <div className="bg-bg text-muted grid min-h-0 flex-1 place-items-center text-sm">
          {selected ? t("loading") : t("pickTable")}
        </div>
      ) : total === 0 ? (
        <div className="bg-bg text-muted grid min-h-0 flex-1 place-items-center text-sm">
          {t("emptyTable")}
        </div>
      ) : (
        <div className="bg-bg min-h-0 flex-1">
          <DataGrid
            columns={columns}
            total={total}
            fetchRows={fetchRows}
            resetKey={resetKey}
            sort={sort}
            onSort={toggleSort}
          />
        </div>
      )}
    </div>
  );
  const canvas =
    view === "sql" && ready ? (
      <SqlConsole
        sql={sql}
        setSql={setSql}
        running={queryRunning}
        result={queryResult}
        resultStatement={queryStatement}
        queryError={queryError}
        exportError={exportError}
        onRun={runSql}
        readOnlyCopy={dataKindOf(fileName) === "sqlite"}
      />
    ) : (
      <div className="relative h-full min-h-0">
        {exportError && <ErrorBanner prefix={tExport("failed")} message={exportError} />}
        {browseCanvas}
      </div>
    );

  return (
    <FocusFrame
      fileName={fileName}
      kind={kindLabel}
      onExit={onClose}
      onRename={canEdit ? onRename : undefined}
      toolbar={toolbar}
      left={left}
      leftLabel={t("tablesRail")}
      leftIcon="database"
      right={right}
      menu={menu}
    >
      {canvas}
    </FocusFrame>
  );
}

function SqlConsole({
  sql,
  setSql,
  running,
  result,
  resultStatement,
  queryError,
  exportError,
  onRun,
  readOnlyCopy,
}: {
  sql: string;
  setSql: (sql: string) => void;
  running: boolean;
  result: QueryResult | null;
  resultStatement: string | null;
  queryError: string | null;
  exportError: string | null;
  onRun: () => Promise<void>;
  /** A SQLite file is a copy in DuckDB: say that changes made here do not reach the file. */
  readOnlyCopy: boolean;
}) {
  const t = useTranslations("editors.data.console");
  const tExport = useTranslations("editors.data.export");
  const tEditor = useTranslations("editors.data.editor");
  return (
    <div className="bg-bg flex h-full min-h-0 flex-col">
      <div className="border-line bg-panel shrink-0 border-b">
        <textarea
          value={sql}
          onChange={(event) => setSql(event.target.value)}
          onKeyDown={(event) => {
            if (!isRunQueryShortcut(event.nativeEvent)) return;
            event.preventDefault();
            void onRun();
          }}
          spellCheck={false}
          aria-label={t("sqlLabel")}
          placeholder={t("sqlPlaceholder")}
          className="bg-bg text-text placeholder:text-muted block h-32 w-full resize-y px-3 py-2.5 font-mono text-[13px] leading-5 outline-none"
        />
        <div className="border-line flex min-w-0 items-center gap-2 border-t px-2 py-1.5">
          <button
            type="button"
            onClick={() => void onRun()}
            disabled={running || !sql.trim()}
            className="rounded-pill bg-accent text-accent-on inline-flex min-h-11 items-center gap-1.5 px-3 py-1 text-sm font-medium disabled:opacity-40 sm:min-h-9"
          >
            {running ? (
              <Icons.Spinner className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Icons.Play className="h-3.5 w-3.5" />
            )}
            {t("run")}
            <kbd className="ml-0.5 hidden text-[10px] opacity-70 sm:inline">⌘↵</kbd>
          </button>
          <span className="text-muted ml-auto min-w-0 truncate text-[11px]">
            {/* The cap is `engine.ts`'s `autoLimit`, interpolated rather than spelled in prose — a
                number written into a sentence in three languages is three places to forget. */}
            <span className="sm:hidden">{t("engineShort")}</span>
            <span className="hidden sm:inline">
              {t("engineLong", { cap: fmtNumber(QUERY_ROW_CAP, "integer") })}
            </span>
          </span>
        </div>
      </div>

      {readOnlyCopy && (
        <div className="border-line bg-panel text-muted shrink-0 border-b px-3 py-1 text-[12px]">
          {tEditor("readOnlyCopy")}
        </div>
      )}

      {(queryError || exportError) && (
        <ErrorBanner
          prefix={queryError ? t("queryFailed") : tExport("failed")}
          message={queryError ?? exportError ?? ""}
        />
      )}

      <div className="border-line bg-panel text-muted cagi-scroll flex min-h-7 shrink-0 items-center gap-3 overflow-x-auto whitespace-nowrap border-b px-3 py-1 text-[12px]">
        {result ? (
          <>
            <span className="text-text">
              {tEditor("rowCount", {
                count: result.rowCount,
                formatted: fmtNumber(result.rowCount, "integer"),
              })}
            </span>
            <span>·</span>
            <span>{t("elapsed", { ms: fmtNumber(Math.round(result.ms), "integer") })}</span>
            {sql.trim() !== resultStatement && (
              <span className="text-warn">· {t("staleSql")}</span>
            )}
            {result.truncated && <span className="text-warn">· {t("truncated")}</span>}
          </>
        ) : (
          <span>{t("runToSee")}</span>
        )}
      </div>
      <div className="min-h-0 flex-1">
        {result ? (
          <ResultGrid result={result} />
        ) : (
          <div className="text-muted grid h-full place-items-center text-sm">
            {t("noResults")}
          </div>
        )}
      </div>
    </div>
  );
}

function ErrorBanner({ prefix, message }: { prefix: string; message: string }) {
  return (
    <div
      role="alert"
      className="border-bad/30 bg-bad/10 text-bad shrink-0 border-b px-3 py-2 text-[12px]"
    >
      <span className="font-semibold">{prefix}:</span> {message}
    </div>
  );
}

// ── small components ──────────────────────────────────────────────────────────
function ExportMenu({
  exporting,
  onExport,
  disabled,
}: {
  exporting: null | "csv" | "parquet";
  onExport: (f: "csv" | "parquet") => void;
  disabled: boolean;
}) {
  const t = useTranslations("editors.data.export");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled || exporting !== null}
        className="rounded-pill border-line bg-panel text-text hover:bg-panel-2 inline-flex h-6 items-center gap-1.5 border px-2.5 text-[12px] transition disabled:opacity-40"
      >
        {exporting ? (
          <Icons.Spinner className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Icons.FileText className="h-3.5 w-3.5" />
        )}
        {t("button")}
        <Icons.ChevronDown className="h-3 w-3 opacity-60" />
      </button>
      {open && (
        <div className="border-line bg-panel absolute right-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-2xl border shadow-[var(--shadow-pop)]">
          <MenuItem
            onClick={() => {
              setOpen(false);
              onExport("csv");
            }}
          >
            {t("tableAsCsv")}
          </MenuItem>
          <MenuItem
            onClick={() => {
              setOpen(false);
              onExport("parquet");
            }}
          >
            {t("tableAsParquet")}
          </MenuItem>
        </div>
      )}
    </div>
  );
}

function MenuItem({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-text hover:bg-panel-2 block w-full px-3 py-2 text-left text-sm transition"
    >
      {children}
    </button>
  );
}

function SchemaTable({
  name,
  kind,
  rowCount,
  columns,
  active,
  onPick,
}: {
  name: string;
  kind: string;
  rowCount: number | null;
  columns: { name: string; type: string }[];
  active: boolean;
  onPick: () => void;
}) {
  const t = useTranslations("editors.data.editor");
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-0.5">
      <div
        // Deixis (SERVERLESS_OS §2g): lets a circled region resolve to the relations it covers.
        data-relation={name}
        className={`group flex min-h-8 items-center gap-1.5 rounded-lg px-2 py-1 transition-colors ${active ? "bg-panel-2 text-text-strong font-medium" : "text-text-soft hover:bg-panel-2/60 hover:text-text-strong"}`}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="text-muted shrink-0"
          aria-label={t("toggleColumns")}
        >
          {open ? (
            <Icons.ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <Icons.ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={onPick}
          className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left"
        >
          <span className="text-text-strong truncate text-[13px] font-medium" title={name}>
            {name}
          </span>
          {kind === "VIEW" && (
            <span className="text-muted shrink-0 text-[10px] uppercase">{t("viewBadge")}</span>
          )}
        </button>
        {rowCount != null && (
          <span className="text-muted shrink-0 text-[11px] tabular-nums">
            {fmtNumber(rowCount, "integer")}
          </span>
        )}
      </div>
      {open && (
        <ul className="border-line ml-5 mt-0.5 border-l pl-2">
          {columns.map((c) => (
            <li
              key={c.name}
              className="flex items-baseline justify-between gap-2 py-0.5 text-[12px]"
            >
              <span className="text-text truncate" title={c.name}>
                {c.name}
              </span>
              <span className="text-muted shrink-0 text-[10px]">
                {c.type.toLowerCase().replace(/\(.*\)/, "")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LoadingBody({ detail }: { detail: string }) {
  return <LoadingScreen label={detail} className="bg-bg flex-1" />;
}

function ErrorBody({
  message,
  recoverable,
  url,
  fileName,
  onClose,
}: {
  message: string;
  recoverable: boolean;
  url: string;
  fileName: string;
  onClose: () => void;
}) {
  const t = useTranslations("editors.data.editor");
  return (
    <div className="bg-bg grid flex-1 place-items-center p-6">
      <div className="text-muted flex max-w-md flex-col items-center gap-3 text-center">
        <Icons.Info className="h-7 w-7" />
        <p className="text-text text-sm">{message}</p>
        {recoverable && <p className="text-xs">{t("recoverable")}</p>}
        <div className="mt-1 flex items-center gap-2">
          <a
            href={url}
            download={fileName}
            className="rounded-pill border-line bg-panel text-text hover:bg-panel-2 inline-flex items-center gap-1.5 border px-4 py-2 text-sm transition"
          >
            <Icons.FileText className="h-3.5 w-3.5" /> {t("download")}
          </a>
          <button
            type="button"
            onClick={onClose}
            className="rounded-pill border-line text-text hover:bg-panel border px-4 py-2 text-sm transition"
          >
            {t("close")}
          </button>
        </div>
      </div>
    </div>
  );
}

