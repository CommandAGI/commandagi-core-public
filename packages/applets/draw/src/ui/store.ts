// Draw — the document store, now over the universal OP-GRAPH (`@commandagi/app-draw/graph`).
// The document is an `OpGraph` (THE source of truth across all five modes); every mutation runs through
// `mutate((g)=>g)` which pushes the previous graph onto an undo stack (with coalescing for slider/drag
// ops) and commits the new one. React subscribes through the returned `[graph, api]` from `useDrawStore`.
// Selection + active page/layer + tool + zoom/pan stay as UI state in the editor (a page = a composite
// node id, a layer = a group node id). Pure graph edits live in `./graphdoc`.

import { useCallback, useRef, useState } from "react";
import type { OpGraph } from "@commandagi/document/graph/types";

export interface DrawStore {
  graph: OpGraph;
  /** Replace the graph via a pure edit; pushes the previous graph onto the undo stack (coalescing by key). */
  mutate: (fn: (g: OpGraph) => OpGraph, opts?: { coalesce?: string }) => void;
  /** Replace the whole graph (e.g. after a load) without history. */
  reset: (g: OpGraph) => void;
  /**
   * Show `g` as the document now, keeping the history: what a code file declares after this editor wrote its last
   * edit into it (the same edit, said by the file).
   */
  adopt: (g: OpGraph) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  markSaved: () => void;
  /** The live graph ref (for handlers that need the latest without a re-render dependency). */
  ref: React.MutableRefObject<OpGraph>;
}

/** `admit`: why an edit cannot be taken (a drawing in code refuses what its code cannot say), or null. */
export function useDrawStore(
  initial: OpGraph,
  opts?: { admit?: React.MutableRefObject<((next: OpGraph) => string | null) | null> },
): DrawStore {
  const [graph, setGraph] = useState<OpGraph>(initial);
  const graphRef = useRef<OpGraph>(initial);
  graphRef.current = graph;
  const past = useRef<OpGraph[]>([]);
  const future = useRef<OpGraph[]>([]);
  const [dirty, setDirty] = useState(false);
  const [, force] = useState(0);
  const lastCoalesce = useRef<string | null>(null);
  const admit = opts?.admit;

  const commit = useCallback((next: OpGraph, coalesce?: string) => {
    if (!(coalesce && lastCoalesce.current === coalesce)) {
      past.current.push(graphRef.current);
      if (past.current.length > 80) past.current.shift();
    }
    lastCoalesce.current = coalesce ?? null;
    future.current = [];
    graphRef.current = next;
    setGraph(next);
    setDirty(true);
    force((n) => n + 1);
  }, []);

  const mutate = useCallback(
    (fn: (g: OpGraph) => OpGraph, o?: { coalesce?: string }) => {
      const next = fn(graphRef.current);
      if (next === graphRef.current) return; // no-op edit
      if (admit?.current?.(next)) return;
      commit(next, o?.coalesce);
    },
    [commit, admit],
  );

  const reset = useCallback((g: OpGraph) => {
    past.current = [];
    future.current = [];
    lastCoalesce.current = null;
    graphRef.current = g;
    setGraph(g);
    setDirty(false);
    force((n) => n + 1);
  }, []);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(graphRef.current);
    lastCoalesce.current = null;
    graphRef.current = prev;
    setGraph(prev);
    setDirty(true);
    force((n) => n + 1);
  }, []);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(graphRef.current);
    lastCoalesce.current = null;
    graphRef.current = next;
    setGraph(next);
    setDirty(true);
    force((n) => n + 1);
  }, []);

  const adopt = useCallback((g: OpGraph) => {
    lastCoalesce.current = null;
    graphRef.current = g;
    setGraph(g);
    force((n) => n + 1);
  }, []);

  const markSaved = useCallback(() => setDirty(false), []);

  return {
    graph,
    mutate,
    reset,
    adopt,
    undo,
    redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    dirty,
    markSaved,
    ref: graphRef,
  };
}
