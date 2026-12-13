"use client";

/**
 * **The graph affordance** — "this thing has a node behind it", and pressing it takes you there.
 *
 * ONE component, shared. Not a per-app control, and deliberately not something a surface opts into by
 * being on a list: the icon appears **exactly when a node id resolves in the graph it is given**, which
 * is a fact about the SUBJECT, never a table keyed by app id (CLAUDE.md's applet law). An unresolvable
 * id renders nothing at all, so the affordance cannot lie — it can never appear on something that does
 * not actually have a node.
 *
 * That is why the graph is a PROP rather than something this component goes and finds. A component that
 * reached into an ambient channel for "the current graph" would answer for a graph the caller is not
 * looking at, and would then be right by luck on the surfaces where those two happen to coincide. The
 * caller holds the graph it is rendering; it passes it; resolution is a lookup. `graphNodeResolves` is
 * that lookup, exported and pure, so the rule is testable without a tree.
 *
 * Pressing it does BOTH halves of the gesture (see `./graphFocus`): the hood opens, and the node is
 * selected and framed. The dock toggle and the node focus are two different actions and an affordance
 * that only did the first would open an empty graph.
 *
 * Design: house icon set only (`Icons.Graph`, the same glyph the pane's own tab wears, so the control
 * and its destination read as one thing). Monochrome, low-contrast at rest and inking on hover/focus —
 * ALWAYS PRESENT, never hover-only, because a hover-only control is invisible on touch and
 * undiscoverable on desktop. A 16px glyph sits in a 28px button whose `after:-inset-2` carries the hit
 * area out to 44px, so it is thumb-sized on a phone without widening the row it sits in (the same
 * technique `BottomPaneToggle` uses, and for the same reason).
 */
import { useCallback } from "react";
import { useTranslations } from "./intl";
import { Icons, IconButton, cn } from "@commandagi/ui";
import type { OpGraph } from "@commandagi/document/graph";
import { track } from "@commandagi/appkit-ui/host";
import { graphNodeResolves, requestGraphFocus } from "./graphFocus";

export function GraphNodeButton({
  graph,
  nodeId,
  nodeLabel,
  surface,
  className,
}: {
  /** The graph the subject's node would live in. Null/absent ⇒ nothing renders. */
  graph: OpGraph | null | undefined;
  /** The subject's node id. */
  nodeId: string;
  /** What the node is called, for the accessible name — "Open X in the graph", never a bare "graph". */
  nodeLabel: string;
  /** Where the press came from, for analytics. The whole question this feature asks is whether people
   *  open the graph when shown the door, and "from where" is the half that makes the answer actionable. */
  surface: string;
  className?: string;
}) {
  const t = useTranslations("app.nodegraph.graphNodeButton");
  const resolves = graphNodeResolves(graph, nodeId);
  const graphId = graph?.id;
  const nodeType = resolves ? graph!.nodes[nodeId]!.type : undefined;
  const onClick = useCallback(() => {
    track("graph_node_focused", { surface, graphId, nodeId, nodeType });
    requestGraphFocus(nodeId, graphId);
  }, [surface, graphId, nodeId, nodeType]);

  // The one gate, and it is the whole rule. No list of surfaces, no app id, no capability flag.
  if (!resolves) return null;

  const label = t("openInGraph", { node: nodeLabel });
  return (
    <IconButton
      size="sm"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        // ≥44px hit area from a 36px button, without changing the row's height.
        "text-muted hover:text-text focus-visible:text-text relative h-7 w-7 shrink-0 after:absolute after:-inset-2 after:content-['']",
        className,
      )}
    >
      <Icons.Graph className="h-4 w-4" />
    </IconButton>
  );
}
