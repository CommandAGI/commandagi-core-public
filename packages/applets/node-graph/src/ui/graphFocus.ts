"use client";

/**
 * **"Show me this thing's node"** — the one channel a graph affordance speaks over.
 *
 * Every editor in this repo is a projection of a universal op-graph (`packages/domain/document/graph/GRAPH.md`);
 * the graph is the source of truth and the UI you are looking at is a view of it. That relation was
 * invisible: a layer, a stage, a part or a clip gave you no way to get from the thing to its node.
 *
 * This is the transport for the affordance that closes it. A caller says "focus node X (of graph G)",
 * and two things happen, in this order, because either one alone is the version that gets built by
 * accident and is nearly useless:
 *
 *  1. **The hood opens.** The host that docks the graph (the workbench pane frame,
 *     `packages/appkit/workbench/react/host.jsx`) subscribes here and brings its graph tab forward.
 *  2. **The node is framed.** The mounted {@link NodeGraphEditor} whose binding id matches selects that
 *     node and moves the camera onto it. An icon that only opens an empty graph is not the feature.
 *
 * WHY A MODULE STORE rather than props: the affordance and the graph editor are arbitrarily far apart
 * in the tree (a stage pill in a pane header, a row in a left dock, a properties header in the right
 * dock) and the editor is mounted by the region system, not by the caller. This is the same shape
 * `appkit-ui`'s ACTIVE-EDITOR-GRAPH channel already uses, for the same reason.
 *
 * WHY `graphId` IS PART OF THE REQUEST: more than one `NodeGraphEditor` can be mounted at once (an
 * editor's dock and a thread's wiring pane are both region panels, and region bodies stay mounted
 * across tab switches). A bare node id would make every one of them jump — and a node id is only
 * unique WITHIN a graph, so a collision would frame the wrong thing while looking correct. A request
 * with no `graphId` is a deliberate "whichever graph is showing" and stays available for a caller that
 * genuinely means it.
 *
 * The `nonce` is what makes a REPEAT request work: pressing the same affordance twice must re-frame the
 * node, and a store keyed only on the id would compare equal and do nothing the second time.
 */
import { useSyncExternalStore } from "react";
import type { OpGraph } from "@commandagi/document/graph";

/**
 * **THE CONDITION the graph affordance exists under**: does this subject have a node in this graph?
 *
 * Pure, and here rather than beside the button, so it can be asserted directly — including the negative,
 * which is the half that matters. An affordance that renders for an id the graph does not contain is the
 * failure this whole design is arranged to make impossible, and a rule that only exists inside a React
 * component is a rule nothing can test on this box (`useTranslations` cannot run here).
 */
export function graphNodeResolves(graph: OpGraph | null | undefined, nodeId: string): boolean {
  if (!graph || !nodeId) return false;
  return Object.prototype.hasOwnProperty.call(graph.nodes, nodeId);
}

export interface GraphFocusRequest {
  /** The node to select and frame. */
  nodeId: string;
  /** The graph it belongs to (`OpGraph.id` / `NodeGraphBinding.id`). Absent ⇒ whichever is showing. */
  graphId?: string;
  /** Monotonic, so pressing the same affordance twice re-frames rather than comparing equal. */
  nonce: number;
}

let request: GraphFocusRequest | null = null;
let nonce = 0;
const subs = new Set<() => void>();

function emit(): void {
  for (const cb of subs) cb();
}

/** Calls `cb` on every request. → unsubscribe. The host that docks the graph opens it on each one. */
export function subscribeGraphFocus(cb: () => void): () => void {
  subs.add(cb);
  return () => {
    subs.delete(cb);
  };
}

export function getGraphFocus(): GraphFocusRequest | null {
  return request;
}

/** The server (and the pre-hydration client) has never had a request. */
function getServerSnapshot(): GraphFocusRequest | null {
  return null;
}

/**
 * Ask for a node to be shown. Posts the request: the host opens the hood, and the framing itself happens in
 * whichever {@link NodeGraphEditor} owns that graph.
 *
 * Deliberately NOT a hook: it is called from a click handler, and a caller in a pane header has no
 * business subscribing to a store it only ever writes.
 */
export function requestGraphFocus(nodeId: string, graphId?: string): void {
  nonce += 1;
  request = { nodeId, graphId, nonce };
  emit();
}

/** The current request. Readers compare `nonce` to decide whether they have already acted on it. */
export function useGraphFocus(): GraphFocusRequest | null {
  return useSyncExternalStore(subscribeGraphFocus, getGraphFocus, getServerSnapshot);
}

/**
 * Whether a request is for the graph a reader owns.
 *
 * Pure, and separate from the store, because the "no `graphId` means whichever is showing" rule is the
 * one piece of behaviour here that a test can pin down without a React tree.
 */
export function focusAppliesTo(req: GraphFocusRequest | null, graphId: string): boolean {
  if (!req) return false;
  return req.graphId === undefined || req.graphId === graphId;
}

/** Reset — tests only. The store is a module singleton, so a leaked request crosses cases. */
export function __resetGraphFocus(): void {
  request = null;
  nonce = 0;
  emit();
}
