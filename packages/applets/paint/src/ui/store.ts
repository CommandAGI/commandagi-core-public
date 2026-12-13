// Paint — the document store. Mirrors `app-draw/src/ui/store.ts`'s `useDrawStore` shape closely: the
// document is an `OpGraph` (source of truth); every mutation runs through `mutate((g)=>g)`, which pushes
// the previous graph onto an undo stack (with coalescing for slider/drag ops — an opacity slider being
// dragged, a brush stroke's own in-progress edit) and commits the new one. Tool state (active tool, brush
// settings, color, selection, zoom/pan) stays as plain UI state in `PaintEditor.tsx`, exactly as Draw
// keeps selection/zoom/pan outside its own store — only the GRAPH gets undo history.

import { useCallback, useRef, useState } from "react";
import type { OpGraph } from "@commandagi/document/graph/types";

export interface PaintStore {
  graph: OpGraph;
  /** Replace the graph via a pure edit; pushes the previous graph onto the undo stack (coalescing by key). */
  mutate: (fn: (g: OpGraph) => OpGraph, opts?: { coalesce?: string }) => void;
  /** Replace the whole graph (e.g. after a load) without touching history. */
  reset: (g: OpGraph) => void;
  /** Show `g` as the document now, keeping the history (what a code file declares after this editor wrote into it). */
  adopt: (g: OpGraph) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  markSaved: () => void;
  /** The live graph ref — for handlers (pointer move, a stroke in progress) that need the latest graph
   *  without taking a re-render dependency on it. */
  ref: React.MutableRefObject<OpGraph>;
}

const MAX_HISTORY = 80;

/** `admit`: why an edit cannot be taken (a document in code refuses what its code cannot say), or null. */
export function usePaintStore(
  initial: OpGraph,
  opts?: { admit?: React.MutableRefObject<((next: OpGraph) => string | null) | null> },
): PaintStore {
  const admit = opts?.admit;
  const [graph, setGraph] = useState<OpGraph>(initial);
  const graphRef = useRef<OpGraph>(initial);
  graphRef.current = graph;
  const past = useRef<OpGraph[]>([]);
  const future = useRef<OpGraph[]>([]);
  const [dirty, setDirty] = useState(false);
  const [, force] = useState(0);
  const lastCoalesce = useRef<string | null>(null);

  const commit = useCallback((next: OpGraph, coalesce?: string) => {
    if (!(coalesce && lastCoalesce.current === coalesce)) {
      past.current.push(graphRef.current);
      if (past.current.length > MAX_HISTORY) past.current.shift();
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
