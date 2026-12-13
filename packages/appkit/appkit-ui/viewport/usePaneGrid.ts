"use client";

/**
 * The viewport split's React binding: state, persistence, and the four actions a UI needs.
 *
 * The model itself is framework-free (`@commandagi/document/viewport/panes`) — this adds only the
 * `useState` around it and a per-browser memory of what the user arranged, which is a preference about
 * how they work rather than anything belonging in the document. (An editor that wants a split SAVED
 * with the file writes it into its own doc and passes `value`/`onChange` instead.)
 */

import { useCallback, useMemo, useRef, useState } from "react";
import {
  assignView,
  cellCount,
  focusPane,
  initialPaneGrid,
  parsePaneGrid,
  setLayout as setLayoutIn,
  setPane,
  visiblePanes,
  type PaneCell,
  type PaneGridState,
  type PaneLayout,
} from "@commandagi/document/viewport/panes";

export type PaneGrid<V extends string> = {
  state: PaneGridState<V>;
  layout: PaneLayout;
  /** Exactly `cellCount(layout)` cells — the render list. Never write this back into state. */
  cells: readonly PaneCell<V>[];
  focused: number;
  /** True while the split is a single pane, i.e. the editor looks exactly as it did before splitting. */
  single: boolean;
  setLayout: (layout: PaneLayout) => void;
  setView: (index: number, view: V) => void;
  focus: (index: number) => void;
  setCellState: (index: number, state: Readonly<Record<string, unknown>>) => void;
};

export function usePaneGrid<V extends string>({
  storageKey,
  views,
}: {
  /** Per-browser preference key, e.g. `cagi-panes-eda`. Omit to keep the split in memory only. */
  storageKey?: string;
  views: readonly [V, ...V[]];
}): PaneGrid<V> {
  const fallback = views[0];
  // `views` is usually an inline literal, so it is captured once rather than listed as a dependency —
  // an editor's view vocabulary is a constant, and treating it as reactive would reset the grid on
  // every render of the editor that owns it.
  const viewsRef = useRef(views);
  const [state, setState] = useState<PaneGridState<V>>(() => {
    if (storageKey && typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(storageKey);
        const restored = raw ? parsePaneGrid<V>(JSON.parse(raw), viewsRef.current) : null;
        if (restored) return restored;
      } catch {
        /* a corrupt preference is not worth a broken editor — fall through to the default */
      }
    }
    return initialPaneGrid(viewsRef.current);
  });

  const commit = useCallback(
    (next: PaneGridState<V>) => {
      setState((prev) => {
        if (next === prev) return prev;
        if (storageKey && typeof localStorage !== "undefined") {
          try {
            localStorage.setItem(storageKey, JSON.stringify(next));
          } catch {
            /* ignore */
          }
        }
        return next;
      });
    },
    [storageKey],
  );

  // Every action reads the CURRENT state through the updater rather than the closed-over `state`, so two
  // changes in one tick (splitting and then pointing the new cell somewhere) cannot discard each other.
  const stateRef = useRef(state);
  stateRef.current = state;
  const act = useCallback(
    (fn: (s: PaneGridState<V>) => PaneGridState<V>) => commit(fn(stateRef.current)),
    [commit],
  );

  const setLayout = useCallback(
    (layout: PaneLayout) => act((s) => setLayoutIn(s, layout, fallback)),
    [act, fallback],
  );
  // `assignView`, not `setPane`: pointing a pane at a view another VISIBLE pane already shows swaps the
  // two rather than duplicating it. See the model — for an editable surface a duplicate is two live
  // editors over one buffer, and for a camera angle the swap simply never fires.
  const setView = useCallback(
    (index: number, view: V) => act((s) => assignView(s, index, view, fallback)),
    [act, fallback],
  );
  const focus = useCallback((index: number) => act((s) => focusPane(s, index)), [act]);
  const setCellState = useCallback(
    (index: number, cellState: Readonly<Record<string, unknown>>) =>
      act((s) => setPane(s, index, { state: cellState }, fallback)),
    [act, fallback],
  );

  const cells = useMemo(
    () => visiblePanes(state.cells, state.layout, fallback),
    [state.cells, state.layout, fallback],
  );

  return {
    state,
    layout: state.layout,
    cells,
    focused: state.focused,
    single: cellCount(state.layout) === 1,
    setLayout,
    setView,
    focus,
    setCellState,
  };
}
