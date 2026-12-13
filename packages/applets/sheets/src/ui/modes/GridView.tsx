"use client";

// GridView — the editable spreadsheet canvas: a virtualized cell grid (A1 addressing), in-cell edit,
// keyboard navigation (arrows / enter / tab / type-to-edit), a formula bar, range selection, and live
// formula display via the engine's computed map. Windowed rendering keeps a 200×26+ grid (or far
// larger) light: only the visible row band mounts. The sheet's filter hides the rows that fail it (`hiddenRows`,
// ../../elements.ts), and each of its charts lies over the cells from its anchor cell.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cellRef, colIndex, colName, getCell } from "@commandagi/app-sheets/document";
import { CHART_SIZE, chartAnchor, chartData, hiddenRows } from "@commandagi/app-sheets/elements";
import type { CellValue, GridSheet, SheetChart } from "@commandagi/app-sheets/types";
import { Icons } from "@commandagi/ui";
import { SelectionPalette, resolveSelectionPalette, track } from "@commandagi/appkit-ui";
import { useEditorAnnotationsState } from "@commandagi/appkit-ui/editorAnnotations";
import { ChartView } from "./ChartView";
import { cellKey, displayValue } from "@commandagi/app-sheets/formula";
import type { ComputedMap } from "@commandagi/app-sheets/formula";
import { applyFormat, NUMBER_FORMATS } from "../format";
import { selectionRect, selectionRefs, type Selection, type WorkbookStore } from "../store";
import {
  createSheetsSelectionPalette,
  summarizeRangeFormat,
  type SheetsSelection,
} from "../selectionPalette";
import { shouldBeginTouchEdit } from "./touchEdit";
import { useTranslations } from "../messages";

const ROW_H = 26;
const COL_W = 96;
const HEAD_W = 48;
const OVERSCAN = 6;

export function GridView({ store, onOpenChart }: { store: WorkbookStore; onOpenChart: (id: string) => void }) {
  const sheet = store.activeSheet;
  if (sheet.kind !== "grid") return null;
  return <Grid store={store} sheet={sheet} onOpenChart={onOpenChart} />;
}

function Grid({ store, sheet, onOpenChart }: { store: WorkbookStore; sheet: GridSheet; onOpenChart: (id: string) => void }) {
  const { selection, computed } = store;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);
  const [editing, setEditing] = useState<{ row: number; col: number; value: string } | null>(null);
  const editRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => setScrollTop(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(() => setViewport(el.clientHeight));
    ro.observe(el);
    setViewport(el.clientHeight);
    // A window resize that doesn't resize the scroll container itself (e.g. a side panel toggling)
    // still moves the container on screen, which the ResizeObserver above won't catch.
    const onResize = () => setViewport(el.clientHeight);
    window.addEventListener("resize", onResize);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const colW = useCallback((c: number) => sheet.colWidths?.[c] ?? COL_W, [sheet.colWidths]);

  // THE FILTER: the rows it hides are not drawn, so a row's place on screen is its place among the shown rows.
  const hidden = useMemo(() => hiddenRows(store.wb, sheet, { computed }), [store.wb, sheet, computed]);
  const shownRows = useMemo(() => {
    if (!hidden.size) return null;
    const rows: number[] = [];
    for (let r = 0; r < sheet.rows; r++) if (!hidden.has(r)) rows.push(r);
    return rows;
  }, [hidden, sheet.rows]);
  const rowCount = shownRows ? shownRows.length : sheet.rows;
  /** How many shown rows lie above row `r`: its place, or the place of the next shown row when it is hidden. */
  const placeOf = useCallback(
    (r: number) => {
      if (!shownRows) return r;
      let lo = 0, hi = shownRows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (shownRows[mid]! < r) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    },
    [shownRows],
  );
  /** The shown row `dr` rows from `from` (a hidden `from` counts as the gap it is in). */
  const stepRow = useCallback(
    (from: number, dr: number) => {
      if (!shownRows) return clamp(from + dr, 0, sheet.rows - 1);
      if (!dr || !shownRows.length) return from;
      const at = placeOf(from);
      const onRow = shownRows[at] === from;
      return shownRows[clamp(onRow || dr < 0 ? at + dr : at + dr - 1, 0, shownRows.length - 1)]!;
    },
    [shownRows, placeOf, sheet.rows],
  );
  const filteredCols = useMemo(() => new Set((sheet.filter?.criteria ?? []).map((c) => colIndex(c.column))), [sheet.filter]);

  const startRow = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const visibleRows = Math.ceil(viewport / ROW_H) + OVERSCAN * 2;
  const endRow = Math.min(rowCount, startRow + visibleRows);

  const totalW = useMemo(() => {
    let w = HEAD_W;
    for (let c = 0; c < sheet.cols; c++) w += colW(c);
    return w;
  }, [sheet.cols, colW]);

  const colOffsets = useMemo(() => {
    const offs: number[] = [HEAD_W];
    for (let c = 0; c < sheet.cols; c++) offs.push(offs[c]! + colW(c));
    return offs;
  }, [sheet.cols, colW]);

  const rect = selectionRect(selection);
  const annState = useEditorAnnotationsState();
  const annotatedCells = useMemo(() => {
    const map = new Map<string, { id: string; index: number; text: string }>();
    for (const item of annState.items) {
      if (item.resolved || item.anchor?.kind !== "cell") continue;
      if (item.anchor.sheet && item.anchor.sheet !== sheet.name) continue;
      map.set(`${item.anchor.row},${item.anchor.col}`, { id: item.id, index: item.index, text: item.text });
    }
    return map;
  }, [annState.items, sheet.name]);

  // Shared by the keyboard Backspace/Delete handler below AND the selection palette's Delete action —
  // one real mutation (`setCells` with every ref cleared), not two paths to the same effect.
  const clearSelection = useCallback(() => {
    const refs: Record<string, null> = {};
    for (let r = rect.r0; r <= rect.r1; r++)
      for (let c = rect.c0; c <= rect.c1; c++) refs[cellRef(r, c)] = null;
    store.setCells(sheet.id, refs);
  }, [rect, sheet.id, store]);

  const commitEdit = useCallback(
    (value: string, move?: { dr: number; dc: number }) => {
      if (!editing) return;
      const ref = cellRef(editing.row, editing.col);
      const trimmed = value;
      if (trimmed === "") {
        store.setCell(sheet.id, ref, null);
      } else if (trimmed.startsWith("=")) {
        store.setCell(sheet.id, ref, { f: trimmed });
      } else {
        const num = Number(trimmed);
        const isNum = trimmed.trim() !== "" && !Number.isNaN(num);
        const lower = trimmed.toLowerCase();
        const val: CellValue = isNum
          ? num
          : lower === "true"
            ? true
            : lower === "false"
              ? false
              : trimmed;
        store.setCell(sheet.id, ref, { v: val });
      }
      setEditing(null);
      // The editor input goes away with the edit: the keyboard goes back to the grid, so the next cell takes typing.
      scrollRef.current?.focus({ preventScroll: true });
      if (move) {
        const nr = stepRow(editing.row, move.dr);
        const nc = clamp(editing.col + move.dc, 0, sheet.cols - 1);
        store.select({ anchor: { row: nr, col: nc }, focus: { row: nr, col: nc } });
      }
    },
    [editing, store, sheet.id, sheet.cols, stepRow],
  );

  const beginEdit = useCallback(
    (row: number, col: number, initial?: string) => {
      const ref = cellRef(row, col);
      const cell = getCell(sheet, ref);
      const raw = cell?.f ?? (cell?.v != null ? String(cell.v) : "");
      setEditing({ row, col, value: initial ?? raw });
      requestAnimationFrame(() => {
        editRef.current?.focus();
        if (initial === undefined) editRef.current?.select();
      });
    },
    [sheet],
  );

  // keyboard navigation on the grid container
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (editing) return;
      const { focus } = selection;
      const move = (dr: number, dc: number, extend: boolean) => {
        e.preventDefault();
        const nr = stepRow(focus.row, dr);
        const nc = clamp(focus.col + dc, 0, sheet.cols - 1);
        store.select({
          anchor: extend ? selection.anchor : { row: nr, col: nc },
          focus: { row: nr, col: nc },
        });
        ensureVisible(scrollRef.current, placeOf(nr));
      };
      switch (e.key) {
        case "ArrowUp":
          return move(-1, 0, e.shiftKey);
        case "ArrowDown":
          return move(1, 0, e.shiftKey);
        case "ArrowLeft":
          return move(0, -1, e.shiftKey);
        case "ArrowRight":
          return move(0, 1, e.shiftKey);
        case "Tab":
          return move(0, e.shiftKey ? -1 : 1, false);
        case "Enter":
          e.preventDefault();
          return beginEdit(focus.row, focus.col);
        case "Backspace":
        case "Delete": {
          e.preventDefault();
          clearSelection();
          return;
        }
        case "z":
          if (e.metaKey || e.ctrlKey) {
            e.preventDefault();
            e.shiftKey ? store.redo() : store.undo();
          }
          return;
        case "y":
          if (e.metaKey || e.ctrlKey) {
            e.preventDefault();
            store.redo();
          }
          return;
        default:
          // type-to-edit: a printable char starts editing
          if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
            beginEdit(focus.row, focus.col, e.key);
            e.preventDefault();
          }
      }
    },
    [editing, selection, sheet.cols, sheet.id, store, beginEdit, clearSelection, stepRow, placeOf],
  );

  const onEditKey = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      const v = (e.target as HTMLInputElement).value;
      if (e.key === "Enter") {
        e.preventDefault();
        commitEdit(v, { dr: e.shiftKey ? -1 : 1, dc: 0 });
      } else if (e.key === "Tab") {
        e.preventDefault();
        commitEdit(v, { dr: 0, dc: e.shiftKey ? -1 : 1 });
      } else if (e.key === "Escape") {
        e.preventDefault();
        setEditing(null);
        scrollRef.current?.focus({ preventScroll: true });
      }
    },
    [commitEdit],
  );

  // Formula bar reflects the focused cell.
  const focusRef = cellRef(selection.focus.row, selection.focus.col);
  const focusCell = getCell(sheet, focusRef);
  const focusBarValue = focusCell?.f ?? (focusCell?.v != null ? String(focusCell.v) : "");

  const onFormulaBarCommit = useCallback(
    (value: string) => {
      const { focus } = selection;
      if (value === "") store.setCell(sheet.id, focusRef, null);
      else if (value.startsWith("=")) store.setCell(sheet.id, focusRef, { f: value });
      else {
        const num = Number(value);
        const isNum = value.trim() !== "" && !Number.isNaN(num);
        store.setCell(sheet.id, focusRef, { v: isNum ? num : value });
      }
      const nr = stepRow(focus.row, 1);
      store.select({ anchor: { row: nr, col: focus.col }, focus: { row: nr, col: focus.col } });
    },
    [selection, store, sheet.id, stepRow, focusRef],
  );

  // ── Selection palette (appkit-ui's SelectionPalette — see ../selectionPalette.ts for the
  // declaration). A GRID selection is always a rectangle (a single cell is anchor===focus), so there
  // is exactly one declared kind — "range" — whose action set is gated on SHAPE (rows/cols), never a
  // separate "cell" kind for count===1. This is the stress case named in the task brief.
  const rangeRefs = useMemo(() => selectionRefs(selection), [selection]);
  const rangeFormat = useMemo(
    () => summarizeRangeFormat(sheet.cells, rangeRefs),
    [sheet.cells, rangeRefs],
  );
  const rangeSelection: SheetsSelection = useMemo(
    () => ({
      kind: "range",
      count: rangeRefs.length,
      rows: rect.r1 - rect.r0 + 1,
      cols: rect.c1 - rect.c0 + 1,
      refs: rangeRefs,
      format: rangeFormat,
    }),
    [rangeRefs, rect, rangeFormat],
  );

  // Reads each selected cell's DISPLAYED value — the same `displayValue` + `applyFormat` pipeline
  // `CellBox` renders with — so Copy puts what the user actually SEES on the clipboard.
  const copySelection = useCallback(() => {
    const rows: string[] = [];
    for (let r = rect.r0; r <= rect.r1; r++) {
      const cols: string[] = [];
      for (let c = rect.c0; c <= rect.c1; c++) {
        const ref = cellRef(r, c);
        const cell = sheet.cells[ref];
        const comp = cell?.f ? computed.get(cellKey(sheet.name, ref)) : undefined;
        const raw: CellValue = cell?.v ?? null;
        let display = displayValue(raw, comp);
        if (cell?.fmt)
          display = applyFormat(display, comp ? (comp.value as CellValue) : raw, cell.fmt);
        cols.push(display.replace(/\t/g, " ").replace(/\r?\n/g, " "));
      }
      rows.push(cols.join("\t"));
    }
    void navigator.clipboard?.writeText(rows.join("\n")).catch(() => {});
  }, [rect, sheet, computed]);

  // Only ever invoked from the single-column shape gate in ../selectionPalette.ts. Resizes the ACTUAL
  // `colWidths` entry `colW()`/`colOffsets` above render from, so this is a real, visible resize — not
  // its row-height twin, which `GridView` never renders variable heights for (see the file comment).
  const autofitColumn = useCallback(() => {
    if (!(rect.c0 === rect.c1 && rect.r1 > rect.r0)) return;
    const c = rect.c0;
    let maxChars = 0;
    for (let r = rect.r0; r <= rect.r1; r++) {
      const ref = cellRef(r, c);
      const cell = sheet.cells[ref];
      const comp = cell?.f ? computed.get(cellKey(sheet.name, ref)) : undefined;
      const raw: CellValue = cell?.v ?? null;
      let display = displayValue(raw, comp);
      if (cell?.fmt)
        display = applyFormat(display, comp ? (comp.value as CellValue) : raw, cell.fmt);
      maxChars = Math.max(maxChars, display.length);
    }
    store.resize(sheet.id, "col", c, Math.max(60, maxChars * 7 + 16));
  }, [rect, sheet, computed, store]);

  // Number-format and align labels are reused verbatim from the CellInspector's own catalog entries
  // (`editors.sheets.panels`) rather than duplicated under a new key — `NUMBER_FORMATS` is the one
  // list, per `./format.ts`.
  const tGrid = useTranslations("editors.sheets.grid");
  const tPanelsShared = useTranslations("editors.sheets.panels");
  const tPalette = useTranslations("editors.sheets.selectionPalette");
  const paletteNumberFormatLabels = useMemo(
    () =>
      Object.fromEntries(NUMBER_FORMATS.map((f) => [f.id, tPanelsShared(`numberFormat.${f.id}`)])),
    [tPanelsShared],
  );
  const paletteAlignLabels = useMemo(
    () => ({
      left: tPanelsShared("align.left"),
      center: tPanelsShared("align.center"),
      right: tPanelsShared("align.right"),
    }),
    [tPanelsShared],
  );
  const paletteLabels = useMemo(
    () => ({
      copy: tPalette("copy"),
      bold: tPalette("bold"),
      italic: tPalette("italic"),
      formatHint: tPalette("formatHint"),
      alignHint: tPalette("alignHint"),
      mixed: tPalette("mixed"),
      numberFormat: paletteNumberFormatLabels,
      align: paletteAlignLabels,
      autofitColumn: tPalette("autofitColumn"),
      deleteRange: tPalette("deleteRange"),
    }),
    [tPalette, paletteNumberFormatLabels, paletteAlignLabels],
  );

  const selectionPaletteSource = useMemo(
    () =>
      createSheetsSelectionPalette({
        labels: paletteLabels,
        onCopy: copySelection,
        onToggleBold: (next) => store.format(sheet.id, rangeRefs, { bold: next }),
        onToggleItalic: (next) => store.format(sheet.id, rangeRefs, { italic: next }),
        onSetNumFmt: (numFmt) => store.format(sheet.id, rangeRefs, { numFmt }),
        onSetAlign: (align) => store.format(sheet.id, rangeRefs, { align }),
        onAutofitColumn: autofitColumn,
        onDelete: clearSelection,
      }),
    [paletteLabels, copySelection, store, sheet.id, rangeRefs, autofitColumn, clearSelection],
  );

  const paletteActions = useMemo(
    () => resolveSelectionPalette(selectionPaletteSource, rangeSelection),
    [selectionPaletteSource, rangeSelection],
  );

  useEffect(() => {
    track("selection_made", { editorId: "sheets", kind: rangeSelection.kind });
    // Fires once per mount (the kind never changes for this editor today) — matches Docs' own
    // `selection_made` firing on `paletteKind` change, not on every selection move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeSelection.kind]);

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <FormulaBar refLabel={focusRef} value={focusBarValue} onCommit={onFormulaBarCommit} />
      {/* The selection's palette is docked here, not floated over the cells: beside a grid selection
          every pixel is a cell, so a floating pill takes the click meant for the cell under it. The
          strip is the palette's own place, outside the grid, so the grid's clicks all land on cells. */}
      {paletteActions.length > 0 && (
        <div
          data-selection-palette-strip=""
          className="border-line bg-panel flex h-9 shrink-0 items-center gap-2 overflow-x-auto border-b px-2"
        >
          <SelectionPalette
            docked
            actions={paletteActions}
            editorId="sheets"
            selectionKind={rangeSelection.kind}
          />
        </div>
      )}
      {/* Column A is at the left in every language: the cells, the selection and the scroll are placed in x. */}
      <div
        ref={scrollRef}
        dir="ltr"
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="bg-bg relative min-h-0 flex-1 overflow-auto outline-none"
        role="grid"
        aria-label={sheet.name}
      >
        <div style={{ width: totalW, height: rowCount * ROW_H + ROW_H }} className="relative" data-shown-rows={rowCount} data-hidden-rows={hidden.size}>
          {/* sticky column header */}
          <div className="bg-panel-2 sticky top-0 z-20 flex h-[26px]" style={{ width: totalW }}>
            <div
              className="border-line bg-panel-2 sticky left-0 z-30 border-b border-r"
              style={{ width: HEAD_W }}
            />
            {Array.from({ length: sheet.cols }, (_, c) => (
              <div
                key={c}
                className={`border-line flex items-center justify-center border-b border-r text-[11px] font-medium ${
                  c >= rect.c0 && c <= rect.c1 ? "bg-accent/10 text-text-strong" : "text-muted"
                }`}
                style={{ width: colW(c) }}
                data-filtered={filteredCols.has(c) ? "" : undefined}
              >
                {colName(c)}
                {filteredCols.has(c) && <Icons.Funnel className="text-accent ml-1 h-3 w-3" aria-label={tGrid("filtered")} />}
              </div>
            ))}
          </div>

          {/* spacer for rows above the window */}
          <div style={{ position: "absolute", top: ROW_H + startRow * ROW_H, left: 0 }}>
            {Array.from({ length: Math.max(0, endRow - startRow) }, (_, ri) => {
              const r = shownRows ? shownRows[startRow + ri]! : startRow + ri;
              return (
                <div key={r} className="flex" style={{ height: ROW_H }}>
                  {/* row header: a filtered sheet's row numbers are in the accent colour, so the gaps read as hidden rows */}
                  <div
                    data-row={r + 1}
                    className={`border-line sticky left-0 z-10 flex items-center justify-center border-b border-r text-[11px] tabular-nums ${
                      r >= rect.r0 && r <= rect.r1
                        ? "bg-accent/10 text-text-strong"
                        : shownRows
                          ? "bg-panel-2 text-accent"
                          : "bg-panel-2 text-muted"
                    }`}
                    style={{ width: HEAD_W }}
                  >
                    {r + 1}
                  </div>
                  {Array.from({ length: sheet.cols }, (_, c) => (
                    <CellBox
                      key={c}
                      sheet={sheet}
                      computed={computed}
                      row={r}
                      col={c}
                      width={colW(c)}
                      selected={r >= rect.r0 && r <= rect.r1 && c >= rect.c0 && c <= rect.c1}
                      isFocus={r === selection.focus.row && c === selection.focus.col}
                      editing={editing?.row === r && editing?.col === c}
                      editValue={editing?.value ?? ""}
                      editRef={editRef}
                      onEditChange={(v) => setEditing((e) => (e ? { ...e, value: v } : e))}
                      onEditKey={onEditKey}
                      onEditBlur={(v) => editing && commitEdit(v)}
                      onMouseDown={(extend, clientPoint) => {
                        if (extend)
                          store.select({ anchor: selection.anchor, focus: { row: r, col: c } });
                        else
                          store.select({ anchor: { row: r, col: c }, focus: { row: r, col: c } });
                        scrollRef.current?.focus();
                        if (annState.active && !extend) {
                          const existing = annotatedCells.get(`${r},${c}`);
                          if (existing) annState.selectAnnotation(existing.id);
                          else {
                            const ref = cellRef(r, c);
                            annState.requestCreate({
                              anchor: { kind: "cell", sheet: sheet.name, row: r, col: c, cellRef: ref },
                              element: `${sheet.name}!${ref}`,
                              clientPoint,
                            });
                          }
                        }
                      }}
                      annotated={annotatedCells.get(`${r},${c}`) ?? null}
                      onMouseEnter={(buttons) => {
                        if (buttons === 1)
                          store.select({ anchor: selection.anchor, focus: { row: r, col: c } });
                      }}
                      onDoubleClick={() => beginEdit(r, c)}
                    />
                  ))}
                </div>
              );
            })}
          </div>
          {(sheet.charts ?? []).map((chart) => {
            const at = chartAnchor(chart);
            return (
              <SheetChartCard
                key={chart.id}
                store={store}
                sheet={sheet}
                chart={chart}
                left={colOffsets[Math.min(at.col, sheet.cols)] ?? HEAD_W}
                top={ROW_H + placeOf(at.row) * ROW_H}
                onOpen={() => onOpenChart(chart.id)}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** A chart where it lies on its sheet. A double click opens it in the Chart view, where it is edited. */
function SheetChartCard({ store, sheet, chart, left, top, onOpen }: { store: WorkbookStore; sheet: GridSheet; chart: SheetChart; left: number; top: number; onOpen: () => void }) {
  const t = useTranslations("editors.sheets.grid");
  const shown = useMemo(() => {
    try {
      return { data: chartData(store.wb, sheet, chart, { computed: store.computed }) };
    } catch (e) {
      return { problem: e instanceof Error ? e.message : String(e) };
    }
  }, [store.wb, store.computed, sheet, chart]);
  return (
    <div
      data-sheet-chart={chart.name}
      onDoubleClick={onOpen}
      title={t("openChart", { name: chart.name })}
      className="border-line bg-panel absolute z-[6] overflow-hidden rounded-md border shadow-sm"
      style={{ left, top, width: chart.width ?? CHART_SIZE.width, height: chart.height ?? CHART_SIZE.height }}
    >
      {"problem" in shown ? <div className="text-muted grid h-full place-items-center p-3 text-center text-[12px]">{shown.problem}</div> : <ChartView kind={chart.kind} data={shown.data} title={chart.title ?? chart.name} />}
    </div>
  );
}

function CellBox({
  sheet,
  computed,
  row,
  col,
  width,
  selected,
  isFocus,
  editing,
  editValue,
  editRef,
  onEditChange,
  onEditKey,
  onEditBlur,
  onMouseDown,
  onMouseEnter,
  onDoubleClick,
  annotated,
}: {
  sheet: GridSheet;
  computed: ComputedMap;
  row: number;
  col: number;
  width: number;
  selected: boolean;
  isFocus: boolean;
  editing: boolean;
  editValue: string;
  editRef: React.RefObject<HTMLInputElement | null>;
  onEditChange: (v: string) => void;
  onEditKey: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onEditBlur: (v: string) => void;
  onMouseDown: (extend: boolean, clientPoint?: { x: number; y: number }) => void;
  onMouseEnter: (buttons: number) => void;
  onDoubleClick: () => void;
  annotated?: { id: string; index: number; text: string } | null;
}) {
  // A hook per rendered cell, which is cheap (a `formatContext()` read plus a two-dep `useMemo`) and the
  // grid is virtualized. The alternative — threading the tooltip down as a prop — would put a chrome
  // string in the signature of the hottest component in the editor.
  const t = useTranslations("editors.sheets.grid");
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const ref = cellRef(row, col);
  const cell = sheet.cells[ref];
  const comp = cell?.f ? computed.get(cellKey(sheet.name, ref)) : undefined;
  const raw: CellValue = cell?.v ?? null;
  let display = displayValue(raw, comp);
  if (cell?.fmt) display = applyFormat(display, comp ? (comp.value as CellValue) : raw, cell.fmt);
  const isError = comp?.error;
  const fmt = cell?.fmt;
  const align = fmt?.align ?? (typeof (comp?.value ?? raw) === "number" ? "right" : "left");

  return (
    <div
      role="gridcell"
      // Deixis (SERVERLESS_OS §2g): lets a circled region resolve to the exact cells it covers.
      data-cell={ref}
      aria-selected={selected}
      onPointerDown={(e) => {
        if (e.pointerType !== "mouse") pointerStart.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        const start = pointerStart.current;
        pointerStart.current = null;
        if (
          start &&
          shouldBeginTouchEdit(e.pointerType, isFocus, e.clientX - start.x, e.clientY - start.y)
        ) {
          onDoubleClick();
        }
      }}
      onPointerCancel={() => {
        pointerStart.current = null;
      }}
      onMouseDown={(e) => onMouseDown(e.shiftKey, { x: e.clientX, y: e.clientY })}
      onMouseEnter={(e) => onMouseEnter(e.buttons)}
      onDoubleClick={onDoubleClick}
      className={`border-line relative box-border overflow-hidden border-b border-r px-1.5 text-[12px] leading-[24px] ${
        selected ? "bg-accent/5" : ""
      } ${isFocus ? "outline-accent z-[5] outline outline-2 -outline-offset-1" : ""}`}
      style={{
        width,
        height: ROW_H,
        textAlign: align,
        fontWeight: fmt?.bold ? 600 : undefined,
        fontStyle: fmt?.italic ? "italic" : undefined,
        background: fmt?.bg || (selected ? undefined : undefined),
        color: isError ? "var(--bad)" : fmt?.color || undefined,
        whiteSpace: fmt?.wrap ? "normal" : "nowrap",
      }}
      title={isError ? t("formulaError") : annotated ? `#${annotated.index}: ${annotated.text}` : undefined}
    >
      {annotated && (
        <span
          data-cell-ann={annotated.id}
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            width: 0,
            height: 0,
            borderStyle: "solid",
            borderWidth: "0 7px 7px 0",
            borderColor: "transparent hsl(var(--brand, 221 83% 53%)) transparent transparent",
            pointerEvents: "none",
          }}
        />
      )}
      {editing ? (
        <input
          ref={editRef}
          value={editValue}
          onChange={(e) => onEditChange(e.target.value)}
          onKeyDown={onEditKey}
          onBlur={(e) => onEditBlur(e.target.value)}
          spellCheck={false}
          className="border-accent bg-bg text-text absolute inset-0 z-10 w-full border-2 px-1.5 text-[12px] leading-[22px] outline-none"
          style={{ minWidth: width }}
        />
      ) : (
        display
      )}
    </div>
  );
}

function FormulaBar({
  refLabel,
  value,
  onCommit,
}: {
  refLabel: string;
  value: string;
  onCommit: (v: string) => void;
}) {
  const t = useTranslations("editors.sheets.grid");
  const [draft, setDraft] = useState(value);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  return (
    <div className="border-line bg-panel flex h-11 shrink-0 items-center gap-2 border-b px-2 sm:h-9">
      <span className="border-line bg-bg text-muted grid h-6 w-16 shrink-0 place-items-center rounded-md border text-[12px] font-medium tabular-nums">
        {refLabel}
      </span>
      <span className="text-muted shrink-0">ƒx</span>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={() => setEditing(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onCommit(draft);
            setEditing(false);
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape") {
            setDraft(value);
            setEditing(false);
            (e.target as HTMLInputElement).blur();
          }
        }}
        onBlur={() => {
          setEditing(false);
          if (draft !== value) onCommit(draft);
        }}
        spellCheck={false}
        placeholder={t("formulaPlaceholder")}
        className="text-text placeholder:text-muted h-10 min-w-0 flex-1 bg-transparent font-mono text-[13px] outline-none sm:h-7"
      />
    </div>
  );
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
/** Scroll so the row at `place` among the shown rows is in view. */
function ensureVisible(el: HTMLDivElement | null, place: number) {
  if (!el) return;
  const top = place * ROW_H;
  const bottom = top + ROW_H;
  if (top < el.scrollTop) el.scrollTop = top;
  else if (bottom > el.scrollTop + el.clientHeight - 26)
    el.scrollTop = bottom - el.clientHeight + 26;
}
