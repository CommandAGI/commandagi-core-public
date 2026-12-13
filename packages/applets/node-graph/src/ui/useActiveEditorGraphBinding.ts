"use client";

// Bridges the appkit-ui ACTIVE-EDITOR-GRAPH channel into a NodeGraphBinding for the host dock. The
// active graph-native editor (Draw/Music/Video/3D authored; EDA derived) publishes a handle over its op-graph; this hook
// adapts it via `makeOpGraphBinding` so EditorHost can render <NodeGraphDock> beside any editor with zero
// per-domain code. Returns null when no graph-native editor is mounted (the dock stays hidden).
// `editorGraphBinding` is the same adaptation for one handle: the workbench's graph dock (a pane's own editor's graph,
// packages/appkit/workbench/react/graph-dock.jsx) uses it.

import { useMemo, useSyncExternalStore } from "react";
import {
  getActiveEditorGraph,
  subscribeActiveEditorGraph,
  type EditorGraphHandle,
} from "@commandagi/appkit-ui";
import { caseTablesForDomain, makeOpGraphBinding } from "./adapters";
import type { NodeGraphBinding } from "./types";

/** A NodeGraphBinding over an editor's published graph. */
export function editorGraphBinding(handle: EditorGraphHandle): NodeGraphBinding {
  return makeOpGraphBinding({
    id: handle.id,
    title: handle.title,
    // Two different facts, deliberately not one flag (`./graphEditability.ts`): `readOnly` is
    // PERMISSION — a document this viewer may not write — while `projection` says the graph is
    // DERIVED from something else and names what an edit costs. EDA's circuit graph declares the
    // second and not the first: it is the user's board, and they may edit it after being told what
    // changes. Both absent = the graph IS the document, which is what Draw/Video/Music/3D publish.
    readOnly: handle.readOnly,
    readOnlyReason: handle.readOnlyReason,
    projection: handle.projection,
    getGraph: handle.getGraph,
    mutate: handle.mutate,
    subscribe: handle.subscribe,
    registry: handle.registry,
    evaluate: handle.evaluate,
    rasterPreview: handle.rasterPreview,
    imageTypes: handle.imageTypes,
    audioToWaveform: handle.audioToWaveform,
    runNode: handle.runNode,
    // A code block's ports are its file's declared parameters; a file that did not run is its node's error.
    codeParams: handle.codeParams,
    codeDroppedParams: handle.codeDroppedParams,
    nodeErrors: handle.nodeErrors,
    // Nesting is DERIVED from the handle's own registry (see `adapters/containment.ts`), so an
    // editor gets descent and wrapping by declaring its boundary types and nothing else. Case
    // tables are the one thing that cannot be derived, so they are declared per domain — see
    // `adapters/domains.ts` for why, and for where the declaration really belongs.
    caseTables: caseTablesForDomain(handle.getGraph().meta?.domain),
  });
}

export function useActiveEditorGraphBinding(): NodeGraphBinding | null {
  const handle = useSyncExternalStore<EditorGraphHandle | null>(
    subscribeActiveEditorGraph,
    getActiveEditorGraph,
    () => null,
  );

  return useMemo<NodeGraphBinding | null>(() => (handle ? editorGraphBinding(handle) : null), [handle]);
}
