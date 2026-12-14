"use client";

// SheetEditor — the universal spreadsheet + big-data workbench. One Workbook of sheets; a
// sheet is an editable GRID (cells + first-party formulas) or a DATA source (a queryable view over a
// Drive file / HTTP URL / live platform surface — all real, all loaded into DuckDB). Four surfaced
// modes via the shared ModeSwitcher:
//   grid  — editable spreadsheet (virtualized, formula engine, multi-sheet)
//   data  — big-data SQL view over a DataSheet (DuckDB; file + remote-HTTP + surface sources)
//   pivot — the active sheet's pivot tables (`<pivot>` elements: group-by + aggregate over a range), computed live
//   chart — the active sheet's charts (`<chart>` elements), drawn as dependency-free SVG
//
// A workbook is code (`<name>.sheet.tsx`, `.py` or `.rs`, docs/formats.md § a workbook, a page and a deck in code): the
// file runs in the sandbox, the workbook it declares is the document, and every edit (undo and redo too) is written
// back into the file in its language (`../code-source.ts`) as it is made. A change to the file from elsewhere is shown.
// A new document starts empty and becomes a file at its first save. Imports .xlsx/.csv (→ grid, banner; saving writes a new `<stem>.sheet.tsx`
// beside the file) and opens parquet/sqlite/… as a data sheet. Export offers .xlsx and .csv. Wears the shared
// FocusFrame shell.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icons, type DropMenuItem } from "@commandagi/ui";
import { OpPanel, Ribbon, RibbonGroup } from "@commandagi/appkit-ui";
import { OperationPanelBody, useDeclaredCommands, type PickContext } from "@commandagi/appkit-ui/operations";
import type { StudioCommand } from "@commandagi/appkit-ui/studio/creative";
import { useTranslations as useFullKeys } from "@commandagi/appkit-ui/i18n";
import { useCommands } from "@commandagi/appkit-ui/studio/creative";
import { SHEETS_OPERATIONS, type SheetsOperation, type SheetsOperationContext } from "@commandagi/app-sheets/operations";
import { csvCell, gridCsv, parseRange, rangeFieldList, rangeText, rangeValues as rangeCells, usedRange } from "@commandagi/app-sheets/range-operations";
import { clearFilter, editChart, editPivot, exportLosses } from "@commandagi/app-sheets/elements";
import type { ExportOptions, RangeField } from "@commandagi/app-sheets/range-operations";
import { fieldLabel } from "./field-labels";
import { colName } from "@commandagi/app-sheets/document";
import {
  blankWorkbook,
  isData,
  isGrid,
  sheetId as newSheetId,
} from "@commandagi/app-sheets/document";
import type { DataSheet, GridSheet, Workbook } from "@commandagi/app-sheets/types";
import type { EditorSurfaceProps } from "@commandagi/appkit-ui/contract";
import type { PanelControl } from "@commandagi/appkit-ui/regions/panelActions";
import { FocusFrame, toastError, useEditorLabel } from "@commandagi/appkit-ui";
import { LoadingScreen } from "@commandagi/appkit-ui";
import { ImportNotice } from "@commandagi/appkit-ui";
import { resolveSeedMode, useEditorModes } from "@commandagi/appkit-ui";
import { usePublishDeixisPicker, pickDomTargets } from "@commandagi/appkit-ui/editorDeixis";
import { usePublishEditorAnnotations } from "@commandagi/appkit-ui/editorAnnotations";
import { useWorkbookStore, selectionRect, type WorkbookStore } from "./store";
import { useCodeSession, useCodeWatch, type CodeSessionState } from "@commandagi/appkit-ui/codeSession";
import { CodeSourceBanners } from "@commandagi/appkit-ui";
import { runInWorker } from "@commandagi/document/code";
import { CODE_WORKBOOK, savedAsSibling, workbookCode, type DeclaredWorkbook } from "@commandagi/app-sheets/code-source";
import { openFile, toXlsx } from "./io";
import { GridView } from "./modes/GridView";
import { DataView } from "./modes/DataView";
import { PivotMode } from "./modes/PivotView";
import { ChartMode } from "./modes/ChartView";
import { SheetTabs } from "./SheetTabs";
import { SchemaBrowser, CellInspector, ChartInspector, PivotInspector } from "./panels";
import { useDataSource } from "./data/useDataSource";
import type { QueryResult } from "./data/QueryEngine";
import { cellRef, getCell, parseRef } from "@commandagi/app-sheets/document";
import { useTranslations } from "./messages";

type Mode = "grid" | "data" | "pivot" | "chart";

type LoadPhase = { phase: "loading" } | { phase: "ready" } | { phase: "error"; message: string };

/** What a workbook in code needs from the editor that shows it: the store, and the workbook shown by the code. */
interface CodeLink {
  code: CodeSessionState<Workbook, DeclaredWorkbook>;
  adapter: ReturnType<typeof workbookCode>;
  store: { current: WorkbookStore | null };
  shown: { current: Workbook | null };
}

export default function SheetEditor(props: EditorSurfaceProps) {
  const t = useTranslations("editors.sheets.editor");
  const {
    fileName,
    url,
    canEdit,
    capability,
    importedFrom,
    mode,
    onSave,
    onExport,
    onClose,
    readSibling,
  } = props;

  const [load, setLoad] = useState<LoadPhase>({ phase: "loading" });
  const [initialWb, setInitialWb] = useState<Workbook | null>(null);
  const codeFile = CODE_WORKBOOK.test(fileName);
  const storeRef = useRef<WorkbookStore | null>(null);
  const shownRef = useRef<Workbook | null>(null);
  const adapter = useMemo(() => workbookCode(stem(fileName).replace(/\.sheet$/i, "") || "Workbook", fileName), [fileName]);
  const writeSibling = props.writeSibling;
  const code = useCodeSession<Workbook, DeclaredWorkbook>({
    enabled: codeFile,
    fileName,
    untitled: props.untitled,
    saveNew: (text) => props.onSave(text, "text/plain"),
    nameNew: props.nameDocument,
    read: readSibling,
    write: writeSibling,
    watchFile: props.watchFile,
    run: async (text) => adapter.declared(text.trim() ? await runInWorker({ path: fileName, source: text, inputs: {} }) : null),
    view: adapter.view,
    writeBack: adapter.writeBack,
    adopt: adapter.adopt,
    same: adapter.same,
    shown: () => storeRef.current?.wb ?? null,
    show: (wb, _declared, why) => {
      shownRef.current = wb;
      const store = storeRef.current;
      // Another author's edit starts the history again; the code's own answer keeps it.
      if (why === "outside") store?.replace(wb, store.activeSheetId);
      else store?.adopt(wb);
    },
  });
  const codeRef = useRef(code);
  codeRef.current = code;
  useCodeWatch(code.session, codeFile && load.phase === "ready");
  // When the opened file is itself a dataset/db, we synthesize a one-sheet workbook with a DataSheet.
  const [openedAsData, setOpenedAsData] = useState(false);

  // Load the file once.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (codeFile) {
          const wb = await codeRef.current.open();
          if (!alive) return;
          shownRef.current = wb;
          setInitialWb(wb);
          setLoad({ phase: "ready" });
          return;
        }
        const res = await fetch(url);
        if (!res.ok) throw new Error(t("loadFailed", { status: res.status }));
        const bytes = await res.arrayBuffer();
        if (!alive) return;
        const opened = await openFile(fileName, bytes);
        if (!alive) return;
        if (opened.kind === "data") {
          const dataSheet: DataSheet = {
            id: newSheetId(),
            name: stem(fileName),
            kind: "data",
            source: { kind: "file", ref: "self", format: opened.format },
          };
          setInitialWb({ format: "workbook", version: 1, sheets: [dataSheet] });
          setOpenedAsData(true);
        } else {
          setInitialWb(opened.wb);
        }
        setLoad({ phase: "ready" });
      } catch (err) {
        if (!alive) return;
        setLoad({ phase: "error", message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      alive = false;
    };
    // One mount, one document (`url`): the name is not a reason to read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, t, codeFile]);

  if (load.phase === "error") {
    return <ErrorShell fileName={fileName} url={url} message={load.message} onClose={onClose} />;
  }
  if (load.phase === "loading" || !initialWb) {
    return <LoadingShell fileName={fileName} onClose={onClose} />;
  }

  return (
    <SheetEditorInner
      {...props}
      canEdit={props.canEdit && (!codeFile || !!props.untitled || !!writeSibling)}
      codeLink={codeFile ? { code, store: storeRef, shown: shownRef, adapter } : null}
      initialWb={initialWb}
      openedAsData={openedAsData}
      seedMode={resolveSeedMode<Mode>("sheets", mode, openedAsData ? "data" : "grid") ?? "grid"}
    />
  );
}

function SheetEditorInner(
  props: EditorSurfaceProps & { initialWb: Workbook; openedAsData: boolean; seedMode: Mode; codeLink: CodeLink | null },
) {
  const {
    fileId,
    fileName,
    url,
    canEdit,
    capability,
    importedFrom,
    onSave,
    onRename,
    onExport,
    onClose,
    readSibling,
    initialWb,
    openedAsData,
    seedMode,
    codeLink,
    onOpenPart,
    onExportFile,
  } = props;

  const t = useTranslations("editors.sheets.editor");
  // A field's words ("Column B") are the panels' chrome, shared with the chart and pivot inspectors.
  const fieldT = useTranslations("editors.sheets.panels");
  // The editor's own name, from the registry through the catalog (§6) rather than the literal "Sheet".
  const kindLabel = useEditorLabel("sheets");
  const store = useWorkbookStore(initialWb);
  // A WORKBOOK IN CODE: each edit the store takes (undo and redo too) is written into the file; what the code shows
  // (`shown`) is not written back.
  if (codeLink) codeLink.store.current = store;
  useEffect(() => {
    if (!codeLink || store.wb === codeLink.shown.current) return;
    codeLink.shown.current = store.wb;
    codeLink.code.edited(store.wb);
    void codeLink.code.settled().then(() => codeLink.store.current?.markSaved());
  }, [store.wb, codeLink]);
  // Shared mode plumbing: state seeded from the already-resolved seedMode (a declared "sheet" mode).
  const {
    mode,
    setMode,
  } = useEditorModes<Mode>("sheets", { seed: seedMode, fallback: "grid" });
  const [savedFlash, setSavedFlash] = useState(false);
  const [busy, setBusy] = useState(false);

  const active = store.activeSheet;
  const activeIsData = isData(active);

  // Universal Annotations (sheet style): cell/range anchor + corner triangle + jump/focus cell.
  usePublishEditorAnnotations({
    id: `sheet:${fileId}`,
    style: "sheet",
    captureSelection() {
      const s = store.activeSheet;
      const r = selectionRect(store.selection);
      const a = cellRef(r.r0, r.c0);
      const b = cellRef(r.r1, r.c1);
      const range = a === b ? undefined : `${a}:${b}`;
      return {
        anchor: {
          kind: "cell",
          sheet: s.name,
          row: r.r0,
          col: r.c0,
          cellRef: a,
          ...(range ? { range } : {}),
        },
        element: `${s.name}!${range ?? a}`,
      };
    },
    jumpTo(item) {
      const anchor = item.anchor;
      if (anchor?.kind !== "cell") return;
      const targetSheet = anchor.sheet
        ? store.wb.sheets.find((s) => s.name === anchor.sheet)
        : null;
      if (targetSheet && targetSheet.id !== store.activeSheetId) store.setActive(targetSheet.id);
      const pos = { row: anchor.row, col: anchor.col };
      store.select({ anchor: pos, focus: pos });
    },
  });

  // DEIXIS (docs/architecture/platform/SERVERLESS_OS.md §2g): answer the host's "what did the human just point at?" so
  // an agent hears "they mean Sheet1!B4:D9", not "they gestured at a screen region". On a grid the
  // SELECTION is the pointing mechanism — you refer to cells by selecting them — so that's the honest
  // answer regardless of where the gesture landed; a data sheet reports the active relation instead.
  usePublishDeixisPicker(`sheet:${fileId}`, (region) => {
    if (isGrid(active)) {
      // A circled region resolves to the cells it actually covers — collapsed to the A1 range that spans
      // them, which is how a human names a block of cells ("B4:D9"), not 24 separate targets.
      const refs = pickDomTargets(region, {
        selector: "[data-cell]",
        limit: 4096,
        toTarget: (el) => {
          const r = (el as HTMLElement).dataset.cell;
          return r ? { path: r } : null;
        },
      });
      const cells = refs
        .map((t) => parseRef(t.path!))
        .filter((c): c is { row: number; col: number } => !!c);
      if (cells.length) {
        const r0 = Math.min(...cells.map((c) => c.row));
        const r1 = Math.max(...cells.map((c) => c.row));
        const c0 = Math.min(...cells.map((c) => c.col));
        const c1 = Math.max(...cells.map((c) => c.col));
        const a = cellRef(r0, c0);
        const b = cellRef(r1, c1);
        const range = a === b ? a : `${a}:${b}`;
        return [
          { path: `${active.name}!${range}`, label: `${active.name}!${range}`, kind: "cell-range" },
        ];
      }
      // Nothing under the gesture (a toolbar/panel) → the selection, which is how you point at cells.
      const r = selectionRect(store.selection);
      const a = cellRef(r.r0, r.c0);
      const b = cellRef(r.r1, r.c1);
      const range = a === b ? a : `${a}:${b}`;
      return [
        { path: `${active.name}!${range}`, label: `${active.name}!${range}`, kind: "cell-range" },
      ];
    }
    if (isData(active)) {
      return [
        {
          path: active.name,
          label: activeRelation ? `${active.name} · ${activeRelation}` : active.name,
          kind: "data-sheet",
        },
      ];
    }
    return [];
  });

  // ── Data source (for the active data sheet) ──
  const dataSheet = activeIsData ? (active as DataSheet) : null;
  const ds = useDataSource(dataSheet, { primaryUrl: url, primaryName: fileName, readSibling });
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [activeRelation, setActiveRelation] = useState<string | null>(null);

  // If the active sheet is a grid but the mode is "data", fall back to grid (data needs a data sheet).
  const effMode: Mode = useMemo(() => {
    if (mode === "data" && !activeIsData) return "grid";
    if (mode === "grid" && activeIsData) return "data";
    return mode;
  }, [mode, activeIsData]);

  // ── The element each view shows (a `<chart>` or a `<pivot>` of the active sheet): the views inspect what the
  // code declares; they hold no chart or pivot of their own. ──
  const [chartId, setChartId] = useState<string | null>(null);
  const [pivotId, setPivotId] = useState<string | null>(null);
  const shownChart = isGrid(active) ? ((active.charts ?? []).find((c) => c.id === chartId) ?? active.charts?.[0]) : undefined;
  const shownPivot = isGrid(active) ? ((active.pivots ?? []).find((p) => p.id === pivotId) ?? active.pivots?.[0]) : undefined;
  /** The fields of a range of the active sheet (its first row); none when the range is not one. */
  const fieldsOf = (range: string | undefined): RangeField[] => {
    if (!range || !isGrid(active)) return [];
    try {
      const rect = parseRange(range);
      return rangeFieldList(rangeCells(store.wb, active, { ...rect, r1: rect.r0 }, { computed: store.computed }), rect.c0);
    } catch {
      return [];
    }
  };
  /** One step of the history that an inspector makes; a change the element cannot take is said and not made. */
  const editElement = (change: (wb: Workbook) => Workbook) => {
    try {
      store.edit(change(store.wb));
    } catch (err) {
      toastError(err instanceof Error ? err.message : String(err));
    }
  };

  // ── Save + Export (.xlsx, .csv) ──
  const doSave = useCallback(async () => {
    setBusy(true);
    try {
      // A workbook in code is written as each edit is made: saving waits for those writes (and names a new one).
      if (codeLink) await codeLink.code.save();
      else {
        // An imported file stays as it is: the workbook is written as a new `<stem>.sheet.tsx` beside it, and opens.
        // A data sheet that read its own file now names that file, which lies beside the workbook.
        const code = workbookCode(stem(fileName));
        const written = code.writeBack("", code.declared(null), savedAsSibling(store.wb, fileName));
        if (written.kind === "refused") throw new Error(written.reason);
        const made = await onExportFile?.(written.text, `${stem(fileName)}.sheet.tsx`, "text/plain");
        if (made) onOpenPart?.(made.id, "sheets");
      }
      store.markSaved();
      flash(setSavedFlash);
    } catch (err) {
      toastError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [store, fileName, codeLink, onExportFile, onOpenPart]);

  const exportXlsx = useCallback(async () => {
    setBusy(true);
    try {
      const buf = toXlsx(store.wb, (sheetName, ref) => store.computed.get(`${sheetName.toLowerCase()}!${ref.replace(/\$/g, "")}`)?.value ?? null);
      await onExport(
        buf,
        `${stem(fileName)}.xlsx`,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      flash(setSavedFlash);
    } finally {
      setBusy(false);
    }
  }, [onExport, store.wb, store.computed, fileName]);

  // A CSV holds one sheet: a grid's values, or the result a data sheet's query shows now.
  const exportCsv = useCallback(
    async (name: string | undefined) => {
      const sheet = store.wb.sheets.find((s) => s.name === name) ?? active;
      let csv = "";
      if (isData(sheet)) {
        if (sheet.id !== active.id || !queryResult) throw new Error(t("csvNeedsResult", { sheet: sheet.name }));
        csv = resultToCsv(queryResult);
      } else csv = gridCsv(store.wb, sheet.name);
      await onExport(csv, `${stem(sheet.name)}.csv`, "text/csv");
      flash(setSavedFlash);
    },
    [store.wb, active, queryResult, onExport, t],
  );

  // ── Operations (docs/operations-and-tools.md): declared once in ../operations.ts; the op panels, the palette and the
  // agent's `sheet_<id>` tools are made from those declarations. ──
  const live = useRef(store);
  live.current = store;
  const focusRect = useMemo(() => {
    if (!isGrid(active)) return null;
    const rect = selectionRect(store.selection);
    // One cell selected: the operation is about the sheet's used area, as a pivot or sort of "this table".
    return rect.r0 === rect.r1 && rect.c0 === rect.c1 ? (usedRange(active) ?? rect) : rect;
  }, [active, store.selection]);
  const opCtx = useMemo<SheetsOperationContext>(
    () => ({
      workbook: () => live.current.wb,
      edit: (_label, next, show) => {
        live.current.edit(next, show?.sheet);
        if (!show) return;
        // The element the operation made is shown where it is inspected.
        if (show.view === "chart") setChartId(show.id);
        else setPivotId(show.id);
        setMode(show.view);
      },
      exportFile: (o: ExportOptions) =>
        (o.format === "csv" ? exportCsv(o.sheet) : exportXlsx()).catch((err: unknown) => toastError(err instanceof Error ? err.message : String(err))),
      ...(focusRect ? { focus: { sheet: active.name, range: rangeText(focusRect) } } : {}),
    }),
    [exportCsv, exportXlsx, focusRect, active.name, setMode],
  );
  const pick = useMemo<PickContext>(() => {
    const header = () => {
      if (!focusRect || !isGrid(active)) return [];
      const row = rangeCells(store.wb, active, { ...focusRect, r1: focusRect.r0 });
      return rangeFieldList(row, focusRect.c0).map((field, i) => ({ col: focusRect.c0 + i, ...field }));
    };
    const focusCol = store.selection.focus.col;
    /** The fields with a number in the rows under the header: what a chart can draw. */
    const numeric = () => {
      if (!focusRect || !isGrid(active) || focusRect.r1 <= focusRect.r0) return [];
      const rows = rangeCells(store.wb, active, { ...focusRect, r0: focusRect.r0 + 1 }, { computed: store.computed });
      return header().filter((h) => rows.some((r) => typeof r[h.col - focusRect.c0] === "number"));
    };
    return {
      sheet: { value: () => active.name, options: () => store.wb.sheets.map((s) => ({ value: s.name, label: s.name })) },
      range: { value: () => (focusRect ? rangeText(focusRect) : undefined), describe: (v) => String(v) },
      column: {
        value: () => colName(focusCol),
        options: () => header().map((h) => ({ value: colName(h.col), label: `${colName(h.col)} · ${fieldLabel(h, fieldT)}` })),
      },
      field: {
        value: () => header().find((h) => h.col === focusCol)?.name ?? header()[0]?.name,
        options: () => header().map((h) => ({ value: h.name, label: fieldLabel(h, fieldT) })),
      },
      series: {
        value: () => {
          const names = numeric().map((h) => h.name);
          return names.length ? names : undefined;
        },
        options: () => header().map((h) => ({ value: h.name, label: fieldLabel(h, fieldT) })),
      },
    };
  }, [active, focusRect, store.wb, store.computed, store.selection.focus.col, fieldT]);
  // Which op panels are open: their own buttons and their palette entries open them.
  const [openOps, setOpenOps] = useState<ReadonlySet<string>>(new Set());
  const setOpOpen = (id: string, open: boolean) =>
    setOpenOps((cur) => {
      const next = new Set(cur);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  const full = useFullKeys("");
  const rootRef = useRef<HTMLDivElement>(null);
  // Parameterless: one click, in the ribbon while the sheet has a filter, and in the palette.
  const hasFilter = isGrid(active) && !!active.filter;
  const doClearFilter = useCallback(() => {
    const s = live.current;
    if (isGrid(s.activeSheet) && s.activeSheet.filter) s.edit(clearFilter(s.wb, s.activeSheet.name));
  }, []);
  const declared = useDeclaredCommands({ operations: SHEETS_OPERATIONS, ctx: opCtx, open: (op) => setOpOpen(op.id, true) });
  const commands = useMemo<StudioCommand[]>(
    () => [...declared, { id: "sheets.clearFilter", label: t("clearFilter"), enabled: canEdit && hasFilter, run: doClearFilter }],
    [declared, t, canEdit, hasFilter, doClearFilter],
  );
  useCommands(commands, { scope: rootRef });
  const opPanel = (op: SheetsOperation) => {
    const Icon = OP_ICONS[op.id] ?? Icons.Tools;
    return (
      <OpPanel
        id={op.id}
        key={op.id}
        open={openOps.has(op.id)}
        onOpenChange={(open) => setOpOpen(op.id, open)}
        label={
          <>
            <Icon className="h-4 w-4" />
            <span>{full(op.label)}</span>
          </>
        }
        title={full.raw(op.label.replace(/\.label$/, ".description"))}
        disabled={(op.when && !op.when(opCtx)) || (!op.readOnly && (!canEdit || !isGrid(active)))}
        render={(close) => (
          <OperationPanelBody
            op={op}
            ctx={opCtx}
            pick={pick}
            onDone={close}
            // Export says what the format cannot hold of this workbook, before the file is made.
            aside={op.id === "export" ? (params) => <ExportLosses workbook={store.wb} format={params.format === "csv" ? "csv" : "xlsx"} sheet={typeof params.sheet === "string" ? params.sheet : active.name} /> : undefined}
          />
        )}
      />
    );
  };

  // ⌘S saves
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (canEdit) void doSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canEdit, doSave]);

  // ── Toolbar: direct operations in a flush, exact-fit ribbon (no redundant Grid/Data/Pivot/Chart pill switcher).
  const toolbar = (
    <div className="flex h-full min-w-0 items-stretch gap-0">
      {(effMode === "chart" || effMode === "pivot") && (
        <button
          type="button"
          onClick={() => setMode(activeIsData ? "data" : "grid")}
          className="border-line text-text-soft hover:bg-panel-2 hover:text-text-strong inline-flex h-full shrink-0 items-center gap-1.5 rounded-none border-r px-2.5 text-[12px] font-medium transition-colors"
        >
          <Icons.ArrowLeft className="h-3.5 w-3.5" />
          <span>{active.name}</span>
        </button>
      )}
      <Ribbon tone="friendly" overflow="scroll" className="cagi-ribbon-flush">
        <RibbonGroup>
          {SHEETS_OPERATIONS.map(opPanel)}
          {hasFilter && (
            <button type="button" onClick={doClearFilter} disabled={!canEdit} title={t("clearFilter")} data-clear-filter="">
              <Icons.Funnel className="h-4 w-4" />
              <span>{t("clearFilter")}</span>
            </button>
          )}
        </RibbonGroup>
      </Ribbon>
    </div>
  );
  // Undo/redo as DESCRIPTORS (docs/architecture/platform/APPLET_SPEC.md §8) — two ordinary actions whose `disabled`
  // is the fact worth publishing: "why is undo doing nothing" is answered by the row itself now.
  const headerActions: PanelControl[] | undefined =
    canEdit && effMode === "grid"
      ? [
          {
            id: "undo",
            label: t("undo"),
            icon: <Icons.ArrowLeft className="h-[18px] w-[18px]" />,
            disabled: !store.canUndo,
            onSelect: store.undo,
          },
          {
            id: "redo",
            label: t("redo"),
            icon: <Icons.ArrowRight className="h-[18px] w-[18px]" />,
            disabled: !store.canRedo,
            onSelect: store.redo,
          },
        ]
      : undefined;

  // ── Left rail (data mode: schema browser) ──
  const left =
    effMode === "data" && activeIsData ? (
      <SchemaBrowser
        tables={ds.tables}
        active={activeRelation}
        onPick={(name) => {
          setActiveRelation(name);
          // selecting a table just refocuses the profiler; DataView's own SQL editor drives queries.
        }}
      />
    ) : undefined;

  // ── Right dock per mode ──
  const focusRef = isGrid(active)
    ? cellRef(store.selection.focus.row, store.selection.focus.col)
    : "";
  const right = (() => {
    if (effMode === "grid" && isGrid(active)) {
      return (
        <CellInspector
          refLabel={focusRef}
          cell={getCell(active, focusRef)}
          onFormat={(fmt) => store.format(active.id, refsForSelection(active, store), fmt)}
          onClear={() => store.setCell(active.id, focusRef, null)}
          filter={
            active.filter && canEdit
              ? { filter: active.filter, onRemove: (column) => editElement((wb) => clearFilter(wb, active.name, column)), onClearAll: doClearFilter }
              : undefined
          }
        />
      );
    }
    if (effMode === "pivot" && shownPivot && canEdit)
      return <PivotInspector pivot={shownPivot} fields={fieldsOf(shownPivot.range)} pick={pick} onChange={(patch) => editElement((wb) => editPivot(wb, shownPivot.id, patch))} onDelete={() => editElement((wb) => editPivot(wb, shownPivot.id, null))} />;
    if (effMode === "chart" && shownChart && canEdit)
      return <ChartInspector chart={shownChart} fields={fieldsOf(shownChart.range)} pick={pick} onChange={(patch) => editElement((wb) => editChart(wb, shownChart.id, patch))} onDelete={() => editElement((wb) => editChart(wb, shownChart.id, null))} />;
    return undefined;
  })();

  // ── Canvas per mode ──
  const canvas = (() => {
    switch (effMode) {
      case "grid":
        return (
          <GridView
            store={store}
            onOpenChart={(id) => {
              setChartId(id);
              setMode("chart");
            }}
          />
        );
      case "data":
        return (
          <DataView
            engine={ds.engine}
            error={ds.state.phase === "error" ? ds.state.message : null}
            initialQuery={dataSheet?.query}
            onResult={setQueryResult}
            onActiveRelation={setActiveRelation}
          />
        );
      case "pivot":
        return <PivotMode store={store} pivotId={pivotId} onSelect={setPivotId} onInsert={() => setOpOpen("pivotTable", true)} canInsert={canEdit && isGrid(active)} />;
      case "chart":
        return <ChartMode store={store} chartId={chartId} onSelect={setChartId} onInsert={() => setOpOpen("insertChart", true)} canInsert={canEdit && isGrid(active)} />;
    }
  })();

  // ── More menu ──
  const menu: DropMenuItem[] = useMemo(() => {
    const items: DropMenuItem[] = [];
    if (canEdit && !codeLink)
      items.push({
        label: t("menuSave"),
        disabled: !store.dirty,
        onSelect: () => void doSave(),
      });
    return items;
  }, [canEdit, store.dirty, doSave, t, codeLink]);

  return (
    <div ref={rootRef} className="relative h-full w-full" data-op-root="">
    <FocusFrame
      fileName={fileName}
      kind={kindLabel}
      onExit={onClose}
      onRename={canEdit ? onRename : undefined}
      onSave={canEdit ? () => void doSave() : undefined}
      saveState={busy ? "saving" : savedFlash ? "saved" : store.dirty ? "idle" : "saved"}
      canSave={canEdit}
      toolbar={toolbar}
      headerActions={headerActions}
      left={left}
      leftLabel={t("tablesRail")}
      leftIcon="grid"
      right={right}
      menu={menu}
      // The workbook's sheet tabs are the pane's foot, under the grid, as in a spreadsheet.
      bottomDock={<SheetTabs store={store} />}
    >
      <div className="flex h-full min-h-0 w-full flex-col">
        <ImportNotice capability={capability} importedFrom={importedFrom} native=".sheet.tsx" />
        {codeLink && (
          <CodeSourceBanners
            file={codeLink.code.file}
            problem={codeLink.code.problem}
            problemKind={codeLink.code.problemKind}
            blocked={codeLink.code.blocked}
            onOpen={onOpenPart && codeLink.code.file ? () => onOpenPart(codeLink.code.file!, "code") : undefined}
            onDismissProblem={codeLink.code.dismissProblem}
            onDismissBlocked={codeLink.code.dismissBlocked}
          />
        )}
        {openedAsData && capability === "view" && (
          <div className="border-line bg-panel text-text-soft flex items-center gap-2 border-b px-3 py-1.5 text-xs">
            <Icons.Info className="h-3.5 w-3.5 shrink-0" />
            <span>{t("readOnlyDataset")}</span>
          </div>
        )}
        <div className="min-h-0 flex-1">{canvas}</div>
      </div>
    </FocusFrame>
    </div>
  );
}

const OP_ICONS: Record<string, (typeof Icons)[keyof typeof Icons]> = { sortRange: Icons.List, insertChart: Icons.Chart, filter: Icons.Funnel, pivotTable: Icons.Grid, export: Icons.Download };

/** What the chosen format cannot hold of this workbook; nothing when it holds all of it. */
function ExportLosses({ workbook, format, sheet }: { workbook: Workbook; format: "xlsx" | "csv"; sheet: string }) {
  const t = useTranslations("editors.sheets.exportLosses");
  const losses = exportLosses(workbook, format, sheet);
  if (!losses.length) return null;
  return (
    <div data-export-losses="" role="note" className="border-line text-text-soft border-t pt-1.5 text-[11px]">
      <div className="text-muted mb-0.5 font-medium">{t("title")}</div>
      <ul className="list-disc space-y-0.5 pl-4">
        {losses.map((l) => (
          <li key={l.code} data-loss={l.code}>
            {t(`${l.code}`, { count: l.count })}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ── shells ────────────────────────────────────────────────────────────────────
function LoadingShell({ fileName, onClose }: { fileName: string; onClose: () => void }) {
  const t = useTranslations("editors.sheets.editor");
  return (
    <FocusFrame fileName={fileName} kind={useEditorLabel("sheets")} onExit={onClose}>
      <LoadingScreen label={t("loading")} />
    </FocusFrame>
  );
}
function ErrorShell({
  fileName,
  url,
  message,
  onClose,
}: {
  fileName: string;
  url: string;
  message: string;
  onClose: () => void;
}) {
  const t = useTranslations("editors.sheets.editor");
  return (
    <FocusFrame fileName={fileName} kind={useEditorLabel("sheets")} onExit={onClose}>
      <div className="grid h-full place-items-center p-6">
        <div className="text-muted flex max-w-md flex-col items-center gap-3 text-center">
          <Icons.Info className="h-7 w-7" />
          <p className="text-text text-sm">{message}</p>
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
    </FocusFrame>
  );
}

// ── small bits ──────────────────────────────────────────────────────────────
function flash(set: (v: boolean) => void) {
  set(true);
  setTimeout(() => set(false), 1500);
}
function stem(name: string): string {
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  return base.includes(".") ? base.slice(0, base.lastIndexOf(".")) : base || "Sheet";
}
function refsForSelection(sheet: GridSheet, store: ReturnType<typeof useWorkbookStore>): string[] {
  const rect = selectionRect(store.selection);
  const out: string[] = [];
  for (let r = rect.r0; r <= rect.r1; r++)
    for (let c = rect.c0; c <= rect.c1; c++) out.push(cellRef(r, c));
  return out;
}

// ── CSV export helpers ──────────────────────────────────────────────────────
function resultToCsv(r: QueryResult): string {
  const head = r.columns.map((c) => csvCell(c.name)).join(",");
  const body = r.rows.map((row) => r.columns.map((c) => csvCell(row[c.name])).join(",")).join("\n");
  return head + "\n" + body;
}
