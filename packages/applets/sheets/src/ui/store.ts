"use client";

// useWorkbookStore — the editable Workbook state container for the Sheet editor. Holds the canonical
// Workbook, a recomputed formula map, an undo/redo stack, and the per-sheet selection. All grid
// mutations go through here so they're (a) undoable and (b) trigger a single recompute pass. Pure
// state lives in the reducer; React just renders the snapshot.

import { useCallback, useMemo, useReducer, useRef } from "react";
import {
  blankGrid,
  cellRef,
  findSheet,
  isGrid,
  sheetId as newSheetId,
} from "@commandagi/app-sheets/document";
import type {
  Cell,
  CellFormat,
  CellValue,
  DataSheet,
  DataSourceRef,
  GridSheet,
  Sheet,
  Workbook,
} from "@commandagi/app-sheets/types";
import { computeWorkbook, type ComputedMap } from "@commandagi/app-sheets/formula";

export interface Selection {
  /** anchor + focus give a rectangular selection; anchor === focus is a single cell. */
  anchor: { row: number; col: number };
  focus: { row: number; col: number };
}

export interface State {
  wb: Workbook;
  activeSheetId: string;
  selection: Selection;
  past: { wb: Workbook }[];
  future: { wb: Workbook }[];
  dirty: boolean;
}

export type WorkbookAction =
  | { type: "replace"; wb: Workbook; activeSheetId?: string }
  /** Show `wb` in place of the workbook, keeping the history and the active sheet (a workbook in code shows what its
   *  file declares, or takes back an edit the file cannot say). */
  | { type: "adopt"; wb: Workbook }
  /** An operation's result (a sort, a pivot table): one step of the history; `activeSheetId` shows a sheet it made. */
  | { type: "edit"; wb: Workbook; activeSheetId?: string }
  | { type: "setCell"; sheetId: string; ref: string; patch: Partial<Cell> | null }
  | { type: "setCells"; sheetId: string; cells: Record<string, Partial<Cell> | null> }
  | { type: "format"; sheetId: string; refs: string[]; fmt: Partial<CellFormat> }
  | { type: "resize"; sheetId: string; dim: "row" | "col"; index: number; size: number }
  | { type: "addSheet" }
  | { type: "addDataSheet"; name: string; source: DataSourceRef }
  | { type: "renameSheet"; sheetId: string; name: string }
  | { type: "deleteSheet"; sheetId: string }
  | { type: "reorderSheet"; sheetId: string; toIndex: number }
  | { type: "setActive"; sheetId: string }
  | { type: "select"; selection: Selection }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "markSaved" };

const MAX_HISTORY = 100;

function cloneWb(wb: Workbook): Workbook {
  return {
    ...wb,
    sheets: wb.sheets.map((s) =>
      isGrid(s)
        ? {
            ...s,
            cells: { ...s.cells },
            colWidths: { ...s.colWidths },
            rowHeights: { ...s.rowHeights },
          }
        : { ...s },
    ),
  };
}

function pushHistory(state: State, nextWb: Workbook, extra?: Partial<State>): State {
  return {
    ...state,
    wb: nextWb,
    past: [...state.past.slice(-MAX_HISTORY + 1), { wb: state.wb }],
    future: [],
    dirty: true,
    ...extra,
  };
}

function withGrid(wb: Workbook, sheetId: string, fn: (g: GridSheet) => void): Workbook {
  const next = cloneWb(wb);
  const s = next.sheets.find((x) => x.id === sheetId);
  if (s && isGrid(s)) fn(s);
  return next;
}

/** The grid's edits, as values (the store dispatches them; a test drives them the same way). */
export function reducer(state: State, action: WorkbookAction): State {
  switch (action.type) {
    case "replace":
      return {
        ...state,
        wb: action.wb,
        activeSheetId: action.activeSheetId ?? action.wb.sheets[0]?.id ?? state.activeSheetId,
        past: [],
        future: [],
        dirty: false,
        selection: { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } },
      };
    case "adopt":
      return {
        ...state,
        wb: action.wb,
        activeSheetId: action.wb.sheets.some((s) => s.id === state.activeSheetId) ? state.activeSheetId : (action.wb.sheets[0]?.id ?? state.activeSheetId),
      };
    case "edit":
      return pushHistory(state, action.wb, action.activeSheetId ? { activeSheetId: action.activeSheetId } : undefined);
    case "setCell": {
      // A commit that leaves the cell as it is (Enter, then the editor's blur commits the same value) is no edit:
      // as a step of its own it would make the next undo do nothing.
      const before = state.wb.sheets.find((x) => x.id === action.sheetId);
      const now = before && isGrid(before) ? before.cells[action.ref] : undefined;
      const next = withGrid(state.wb, action.sheetId, (g) => {
        if (action.patch === null) {
          delete g.cells[action.ref];
        } else {
          const prev = g.cells[action.ref] ?? {};
          const merged: Cell = { ...prev, ...action.patch };
          // a literal value clears any formula and vice-versa
          if (action.patch.f !== undefined) delete merged.v;
          if (action.patch.v !== undefined) delete merged.f;
          if (merged.v === undefined && merged.f === undefined && !merged.fmt)
            delete g.cells[action.ref];
          else g.cells[action.ref] = merged;
        }
      });
      const after = next.sheets.find((x) => x.id === action.sheetId);
      if (JSON.stringify(now ?? null) === JSON.stringify((after && isGrid(after) ? after.cells[action.ref] : undefined) ?? null)) return state;
      return pushHistory(state, next);
    }
    case "setCells": {
      const next = withGrid(state.wb, action.sheetId, (g) => {
        for (const [ref, patch] of Object.entries(action.cells)) {
          if (patch === null) {
            delete g.cells[ref];
            continue;
          }
          const prev = g.cells[ref] ?? {};
          const merged: Cell = { ...prev, ...patch };
          if (patch.f !== undefined) delete merged.v;
          if (patch.v !== undefined) delete merged.f;
          g.cells[ref] = merged;
        }
      });
      return pushHistory(state, next);
    }
    case "format": {
      const next = withGrid(state.wb, action.sheetId, (g) => {
        for (const ref of action.refs) {
          const prev = g.cells[ref] ?? {};
          g.cells[ref] = { ...prev, fmt: { ...prev.fmt, ...action.fmt } };
        }
      });
      return pushHistory(state, next);
    }
    case "resize": {
      const next = withGrid(state.wb, action.sheetId, (g) => {
        if (action.dim === "col") {
          g.colWidths = { ...g.colWidths, [action.index]: action.size };
        } else {
          g.rowHeights = { ...g.rowHeights, [action.index]: action.size };
        }
      });
      return pushHistory(state, next);
    }
    case "addSheet": {
      const next = cloneWb(state.wb);
      const n = next.sheets.length + 1;
      const sheet = blankGrid(`Sheet ${n}`);
      next.sheets.push(sheet);
      return { ...pushHistory(state, next), activeSheetId: sheet.id };
    }
    case "addDataSheet": {
      const next = cloneWb(state.wb);
      const sheet: DataSheet = {
        id: newSheetId(),
        name: action.name.trim() || "Data",
        kind: "data",
        source: action.source,
      };
      next.sheets.push(sheet);
      return { ...pushHistory(state, next), activeSheetId: sheet.id };
    }
    case "renameSheet": {
      const name = action.name.trim() || "Sheet";
      const next = cloneWb(state.wb);
      const s = next.sheets.find((x) => x.id === action.sheetId);
      if (s) s.name = name;
      return pushHistory(state, next);
    }
    case "deleteSheet": {
      if (state.wb.sheets.length <= 1) return state;
      const idx = state.wb.sheets.findIndex((s) => s.id === action.sheetId);
      const next = cloneWb(state.wb);
      next.sheets = next.sheets.filter((s) => s.id !== action.sheetId);
      const active =
        state.activeSheetId === action.sheetId
          ? (next.sheets[Math.max(0, idx - 1)]?.id ?? next.sheets[0]!.id)
          : state.activeSheetId;
      return { ...pushHistory(state, next), activeSheetId: active };
    }
    case "reorderSheet": {
      const next = cloneWb(state.wb);
      const from = next.sheets.findIndex((s) => s.id === action.sheetId);
      if (from < 0) return state;
      const [moved] = next.sheets.splice(from, 1);
      next.sheets.splice(Math.max(0, Math.min(action.toIndex, next.sheets.length)), 0, moved!);
      return pushHistory(state, next);
    }
    case "setActive":
      return { ...state, activeSheetId: action.sheetId };
    case "select":
      return { ...state, selection: action.selection };
    case "undo": {
      if (!state.past.length) return state;
      const prev = state.past[state.past.length - 1]!;
      return {
        ...state,
        wb: prev.wb,
        past: state.past.slice(0, -1),
        future: [{ wb: state.wb }, ...state.future].slice(0, MAX_HISTORY),
        dirty: true,
      };
    }
    case "redo": {
      if (!state.future.length) return state;
      const nextEntry = state.future[0]!;
      return {
        ...state,
        wb: nextEntry.wb,
        past: [...state.past, { wb: state.wb }].slice(-MAX_HISTORY),
        future: state.future.slice(1),
        dirty: true,
      };
    }
    case "markSaved":
      return { ...state, dirty: false };
    default:
      return state;
  }
}

export interface WorkbookStore {
  wb: Workbook;
  computed: ComputedMap;
  activeSheet: Sheet;
  activeSheetId: string;
  selection: Selection;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  // grid edits
  setCell: (sheetId: string, ref: string, patch: Partial<Cell> | null) => void;
  setCells: (sheetId: string, cells: Record<string, Partial<Cell> | null>) => void;
  format: (sheetId: string, refs: string[], fmt: Partial<CellFormat>) => void;
  resize: (sheetId: string, dim: "row" | "col", index: number, size: number) => void;
  // sheet ops
  addSheet: () => void;
  /** Add a data-source sheet (Drive file / HTTP remote / live platform surface) and activate it. */
  addDataSheet: (name: string, source: DataSourceRef) => void;
  renameSheet: (sheetId: string, name: string) => void;
  deleteSheet: (sheetId: string) => void;
  reorderSheet: (sheetId: string, toIndex: number) => void;
  setActive: (sheetId: string) => void;
  // selection / history / io
  select: (selection: Selection) => void;
  undo: () => void;
  redo: () => void;
  replace: (wb: Workbook, activeSheetId?: string) => void;
  adopt: (wb: Workbook) => void;
  /** An operation's result as one step of the history; `activeSheetId` shows a sheet it made. */
  edit: (wb: Workbook, activeSheetId?: string) => void;
  markSaved: () => void;
}

export function useWorkbookStore(initial: Workbook): WorkbookStore {
  const [state, dispatch] = useReducer(reducer, undefined, () => ({
    wb: initial,
    activeSheetId: initial.sheets[0]?.id ?? newSheetId(),
    selection: { anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } },
    past: [],
    future: [],
    dirty: false,
  }));

  // Recompute formulas whenever the workbook reference changes. computeWorkbook is pure; memoize on wb.
  const computed = useMemo(() => computeWorkbook(state.wb), [state.wb]);

  const activeSheet = useMemo(
    () => findSheet(state.wb, state.activeSheetId) ?? state.wb.sheets[0]!,
    [state.wb, state.activeSheetId],
  );

  // Stable callbacks.
  const ref = useRef(dispatch);
  ref.current = dispatch;
  const d = ref.current;

  return {
    wb: state.wb,
    computed,
    activeSheet,
    activeSheetId: state.activeSheetId,
    selection: state.selection,
    dirty: state.dirty,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    setCell: useCallback(
      (sheetId, ref2, patch) => d({ type: "setCell", sheetId, ref: ref2, patch }),
      [d],
    ),
    setCells: useCallback((sheetId, cells) => d({ type: "setCells", sheetId, cells }), [d]),
    format: useCallback((sheetId, refs, fmt) => d({ type: "format", sheetId, refs, fmt }), [d]),
    resize: useCallback(
      (sheetId, dim, index, size) => d({ type: "resize", sheetId, dim, index, size }),
      [d],
    ),
    addSheet: useCallback(() => d({ type: "addSheet" }), [d]),
    addDataSheet: useCallback((name, source) => d({ type: "addDataSheet", name, source }), [d]),
    renameSheet: useCallback((sheetId, name) => d({ type: "renameSheet", sheetId, name }), [d]),
    deleteSheet: useCallback((sheetId) => d({ type: "deleteSheet", sheetId }), [d]),
    reorderSheet: useCallback(
      (sheetId, toIndex) => d({ type: "reorderSheet", sheetId, toIndex }),
      [d],
    ),
    setActive: useCallback((sheetId) => d({ type: "setActive", sheetId }), [d]),
    select: useCallback((selection) => d({ type: "select", selection }), [d]),
    undo: useCallback(() => d({ type: "undo" }), [d]),
    redo: useCallback(() => d({ type: "redo" }), [d]),
    replace: useCallback((wb, activeSheetId) => d({ type: "replace", wb, activeSheetId }), [d]),
    adopt: useCallback((wb) => d({ type: "adopt", wb }), [d]),
    edit: useCallback((wb, activeSheetId) => d({ type: "edit", wb, activeSheetId }), [d]),
    markSaved: useCallback(() => d({ type: "markSaved" }), [d]),
  };
}

/** Normalized selection rectangle (top-left → bottom-right). */
export function selectionRect(sel: Selection): { r0: number; c0: number; r1: number; c1: number } {
  return {
    r0: Math.min(sel.anchor.row, sel.focus.row),
    c0: Math.min(sel.anchor.col, sel.focus.col),
    r1: Math.max(sel.anchor.row, sel.focus.row),
    c1: Math.max(sel.anchor.col, sel.focus.col),
  };
}

/** A1 refs covered by a selection. */
export function selectionRefs(sel: Selection): string[] {
  const { r0, c0, r1, c1 } = selectionRect(sel);
  const out: string[] = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(cellRef(r, c));
  return out;
}

export type { CellValue };
