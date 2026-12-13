/**
 * The ACTIVE-EDITOR-GRAPH channel — a module-level singleton (same pattern as {@link ./host}) that lets an
 * editor UI publish its live op-graph UP to the host so the host can mount a node-graph editor beside it.
 *
 * Editor packages can't import `deployments/platform/cloudflare/web-app-worker` (that would be a reverse dependency), so the host-level node-graph
 * dock can't reach into an editor's store directly. Instead each editor calls {@link usePublishEditorGraph}
 * with a stable handle over its op-graph + registry + evaluator; the HOST (deployments/platform/cloudflare/web-app-worker's EditorHost) subscribes
 * via {@link subscribeActiveEditorGraph}, adapts the handle into a NodeGraphBinding, and renders the dock.
 * Exactly one editor is active at a time, so a single active handle suffices.
 *
 * The handle mirrors the host's `makeOpGraphBinding` options (minus id/readOnly) so the host passes it
 * straight through — the channel stays domain-agnostic; the meaning lives in each editor's registry.
 */

import { createContext, useContext, useEffect, useRef } from "react";
import type { CodeParam, GraphNode, OpGraph, OpRegistry } from "@commandagi/document/graph";

export type EvalOutputs = Record<string /*nodeId*/, Record<string /*port*/, unknown>>;

/**
 * AN EDITOR'S DECLARATION THAT ITS GRAPH IS A PROJECTION — and what editing it costs.
 *
 * Draw/Video/Music/3D publish a graph that IS their document: an edit in the node editor is an edit to
 * the file, and there is nothing to declare.
 *
 * NOTHING DECLARES ONE TODAY. EDA was the only producer — its graph was a projection of KiCad
 * s-expressions — and it stopped being one when the circuit became a native op-graph document and KiCad
 * became an import (`packages/applets/eda/src/model/circuit.ts`). The declaration survives for the next editor
 * that genuinely projects a foreign document; if none appears, it should be deleted rather than kept
 * warm, and the host's confirm sheet with it.
 *
 * This used to be a `readOnly: true` flag, and that was the wrong answer. The substrate's own doctrine is
 * that the graph is the source of truth and every editor UI is a projection of it (docs/architecture/platform/
 * EDITORS.md); a derived graph is a reason to SAY something before the first edit, never a reason to lock
 * a document its owner has every right to change. So the editor declares the consequences, the host shows
 * them once, and the call is the user's.
 *
 * Every field is shown verbatim, so it is copy — and it must be true.
 */
export interface EditorGraphProjection {
  /** What the graph is a projection OF, as a noun phrase: "the schematic and board". */
  of: string;
  /** One sentence: what an edit here MEANS, and where the truth moves to. */
  summary: string;
  /** The concrete things that stop working, or go stale, once the graph is edited. */
  consequences: string[];
}

export interface EditorGraphHandle {
  /** Stable id for this editor's graph (e.g. `draw:<fileId>`). */
  id: string;
  title?: string;
  /**
   * PERMISSION only — a document this viewer may not write (a read-only share, a preview surface). It is
   * NOT how a derived graph is expressed; see {@link EditorGraphProjection}, which is.
   */
  readOnly?: boolean;
  /**
   * WHY it is read-only, in this editor's own words, and what the reader can do about it. A generic
   * lock is a dead end; every real reason is specific and actionable.
   */
  readOnlyReason?: string;
  /** Declared when this graph is a projection of something else. See {@link EditorGraphProjection}. */
  projection?: EditorGraphProjection | null;
  /**
   * false: the editor shows its graph its own way (the video editor's strip panel), and its app declares no `graph`
   * (apps.json), so the shell offers no View as Node Graph. The handle is still published, for the agents.
   */
  dock?: false;
  /** The live graph — read on demand (returns the latest, even mid-drag). */
  getGraph(): OpGraph;
  /** The ONE write path — a pure `OpGraph → OpGraph` edit applied to the editor's store (which owns undo). */
  mutate(fn: (g: OpGraph) => OpGraph): void;
  /** Notify the host when the graph changes; returns an unsubscribe. */
  subscribe(cb: () => void): () => void;
  /** The domain registry — gives node types their ports/params/categories. */
  registry: OpRegistry;
  /** Evaluate for previews + per-node errors (the domain `evaluateGraph(...).outputs`). */
  evaluate?: (g: OpGraph) => EvalOutputs;
  /** Render a raster-family value to an image data URL (Draw's canvas render). */
  rasterPreview?: (value: unknown) => string | undefined;
  /** Extra port types rendered as images via `rasterPreview` (Draw adds `vector2d`). */
  imageTypes?: string[];
  /** Summarize an `audio` value to a downsampled waveform (Music). */
  audioToWaveform?: (value: unknown) => number[] | undefined;
  /** Async runner for a `runnable` GenNode (a generative model as a node) — the editor reads the node's
   *  model + wired inputs, calls the host's `runGenModel`, bakes the output ref into the node, and lands
   *  the asset in the domain (e.g. a 3D splat/mesh feature). Absent → gen nodes render without a live Run. */
  runNode?: (node: GraphNode) => Promise<void>;
  /** The parameters a code node's file declared (its last run): its block's typed ports. */
  codeParams?: (node: GraphNode) => Record<string, CodeParam> | undefined;
  /** The parameters a code node's file declared earlier and does not declare now: not ports, not inputs. */
  codeDroppedParams?: (node: GraphNode) => readonly string[] | undefined;
  /** Per-node errors that are not in the graph (a code node whose file did not run). */
  nodeErrors?: () => Record<string, string>;
}

/**
 * A HOST'S OWN SLOT for the graph of the editor it holds — how the workbench mounts a graph dock beside the editor
 * of each pane (packages/appkit/workbench/react/host.jsx): the pane provides it around the editor's React tree, and
 * {@link usePublishEditorGraph} publishes into it as well as into the page-wide channel below, so the dock shows
 * THIS pane's graph, not whichever editor mounted last.
 */
export interface EditorGraphSlot {
  publish(handle: EditorGraphHandle): void;
  /** Clear it when it still holds this handle. */
  clear(handle: EditorGraphHandle): void;
}
export const EditorGraphScope = createContext<EditorGraphSlot | null>(null);

let active: EditorGraphHandle | null = null;
const subs = new Set<() => void>();

/** Publish (or clear, with `null`) the active editor graph. Called by {@link usePublishEditorGraph}. */
export function setActiveEditorGraph(handle: EditorGraphHandle | null): void {
  active = handle;
  for (const cb of subs) cb();
}

/** The current active editor graph handle, or null when no graph-native editor is mounted. */
export function getActiveEditorGraph(): EditorGraphHandle | null {
  return active;
}

/** Subscribe to active-handle changes (mount/unmount of a graph-native editor). Returns an unsubscribe. */
export function subscribeActiveEditorGraph(cb: () => void): () => void {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

/**
 * Publish a graph-native editor's live op-graph to the host for the duration it's mounted. Pass the current
 * `graph` on every render (identity change = the host re-reads + re-previews); keep `registry`/`evaluate`/
 * `rasterPreview` stable (module-level constants or memoized) so the handle isn't needlessly re-published.
 */
export function usePublishEditorGraph(opts: {
  id: string;
  title?: string;
  /** See {@link EditorGraphHandle.readOnly} — permission only. */
  readOnly?: boolean;
  /** See {@link EditorGraphHandle.readOnlyReason}. */
  readOnlyReason?: string;
  /** See {@link EditorGraphProjection} — set by editors whose graph is a derived view. */
  projection?: EditorGraphProjection | null;
  /** See {@link EditorGraphHandle.dock}. */
  dock?: false;
  graph: OpGraph;
  mutate: (fn: (g: OpGraph) => OpGraph) => void;
  registry: OpRegistry;
  evaluate?: (g: OpGraph) => EvalOutputs;
  rasterPreview?: (value: unknown) => string | undefined;
  imageTypes?: string[];
  audioToWaveform?: (value: unknown) => number[] | undefined;
  runNode?: (node: GraphNode) => Promise<void>;
  /** See {@link EditorGraphHandle.codeParams}. */
  codeParams?: (node: GraphNode) => Record<string, CodeParam> | undefined;
  /** See {@link EditorGraphHandle.codeDroppedParams}. */
  codeDroppedParams?: (node: GraphNode) => readonly string[] | undefined;
  /** See {@link EditorGraphHandle.nodeErrors}. */
  nodeErrors?: () => Record<string, string>;
}): void {
  const slot = useContext(EditorGraphScope);
  const codeParamsRef = useRef(opts.codeParams);
  codeParamsRef.current = opts.codeParams;
  const codeDroppedParamsRef = useRef(opts.codeDroppedParams);
  codeDroppedParamsRef.current = opts.codeDroppedParams;
  const nodeErrorsRef = useRef(opts.nodeErrors);
  nodeErrorsRef.current = opts.nodeErrors;
  const graphRef = useRef(opts.graph);
  graphRef.current = opts.graph;
  const mutateRef = useRef(opts.mutate);
  mutateRef.current = opts.mutate;
  const runNodeRef = useRef(opts.runNode);
  runNodeRef.current = opts.runNode;
  const listeners = useRef(new Set<() => void>());

  // Any graph identity change → notify the host so it re-reads getGraph() + re-evaluates previews.
  useEffect(() => {
    for (const cb of listeners.current) cb();
  }, [opts.graph]);

  // Publish a STABLE handle for the editor's lifetime; clear on unmount. Re-publish only when the
  // structural knobs change (id/registry/evaluators) — the graph itself flows through getGraph()/subscribe.
  useEffect(() => {
    const handle: EditorGraphHandle = {
      id: opts.id,
      title: opts.title,
      readOnly: opts.readOnly,
      readOnlyReason: opts.readOnlyReason,
      projection: opts.projection,
      ...(opts.dock === false ? { dock: false } : {}),
      getGraph: () => graphRef.current,
      mutate: (fn) => mutateRef.current(fn),
      subscribe: (cb) => {
        listeners.current.add(cb);
        return () => {
          listeners.current.delete(cb);
        };
      },
      registry: opts.registry,
      evaluate: opts.evaluate,
      rasterPreview: opts.rasterPreview,
      imageTypes: opts.imageTypes,
      audioToWaveform: opts.audioToWaveform,
      runNode: runNodeRef.current ? (node) => runNodeRef.current!(node) : undefined,
      codeParams: (node) => codeParamsRef.current?.(node),
      codeDroppedParams: (node) => codeDroppedParamsRef.current?.(node),
      nodeErrors: () => nodeErrorsRef.current?.() ?? {},
    };
    setActiveEditorGraph(handle);
    slot?.publish(handle);
    return () => {
      slot?.clear(handle);
      // Only clear if we're still the active one (a fast editor swap may have already replaced us).
      if (getActiveEditorGraph()?.id === handle.id) setActiveEditorGraph(null);
    };
  }, [
    slot,
    opts.id,
    opts.title,
    opts.readOnly,
    opts.readOnlyReason,
    opts.projection,
    opts.dock,
    opts.registry,
    opts.evaluate,
    opts.rasterPreview,
    opts.imageTypes,
    opts.audioToWaveform,
  ]);
}
