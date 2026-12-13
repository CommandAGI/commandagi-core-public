"use client";
// The GRAPH VIEWER (spec §14) — renders a `.geograph.tsx` file (causal traces, dependency / trade / supply-chain
// networks) as an interactive node-link diagram. A causal trace is a chain, so a chain lays out vertically
// with weighted edges; a general network falls back to a circular layout. Opens as a center overlay.

import { useMemo } from "react";
import { useTranslations } from "../intl";
import { Icons } from "@commandagi/ui";
import { useGeo } from "../lib/store";
import type { GeoFile, GraphData } from "@commandagi/app-geoeconomics/schemas";

export function GraphView() {
  const t = useTranslations("app.geo.graph");
  const openGraph = useGeo((s) => s.openGraph);
  const setOpenGraph = useGeo((s) => s.setOpenGraph);
  const cache = useGeo((s) => s.cache);

  const entry = openGraph ? cache[openGraph] : undefined;
  const graph = entry && "ok" in entry && entry.ok ? (entry.file as GeoFile<"graph">).data : null;

  const layout = useMemo(() => (graph ? layoutGraph(graph) : null), [graph]);
  if (!openGraph) return null;

  return (
    <div className="bg-bg absolute inset-0 z-20 flex flex-col">
      <div className="border-line flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <Icons.Graph className="text-muted h-4 w-4" />
        <span className="text-text-strong text-sm font-semibold">{openGraph.split("/").pop()}</span>
        <span className="text-muted text-xs">
          {graph
            ? t("counts", { nodeCount: graph.nodes.length, edgeCount: graph.edges.length })
            : ""}
        </span>
        <button
          type="button"
          onClick={() => setOpenGraph(null)}
          aria-label={t("closeGraph")}
          className="text-muted hover:text-text-strong ml-auto"
        >
          <Icons.X className="h-5 w-5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {!graph ? (
          <div className="text-muted grid h-full place-items-center text-sm">{t("loading")}</div>
        ) : (
          <svg
            viewBox={`0 0 ${layout!.w} ${layout!.h}`}
            className="mx-auto block h-full w-full max-w-3xl"
          >
            {/* edges */}
            <g>
              {layout!.edges.map((e, i) => (
                <g key={i}>
                  <line
                    x1={e.x1}
                    y1={e.y1}
                    x2={e.x2}
                    y2={e.y2}
                    className="stroke-line"
                    strokeWidth={Math.max(1, Math.min(6, (e.weight ?? 1) * 4))}
                    markerEnd="url(#arrow)"
                  />
                  {e.label && (
                    <text
                      x={(e.x1 + e.x2) / 2}
                      y={(e.y1 + e.y2) / 2 - 3}
                      textAnchor="middle"
                      className="fill-muted text-xs"
                    >
                      {e.label}
                    </text>
                  )}
                </g>
              ))}
            </g>
            <defs>
              <marker
                id="arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M0,0 L10,5 L0,10 z" className="fill-line" />
              </marker>
            </defs>
            {/* nodes */}
            <g>
              {layout!.nodes.map((n) => (
                <g key={n.id}>
                  <rect
                    x={n.x - n.w / 2}
                    y={n.y - 16}
                    width={n.w}
                    height={32}
                    rx={8}
                    className="fill-panel-2 stroke-accent"
                    strokeWidth={1}
                  />
                  <text
                    x={n.x}
                    y={n.y + 4}
                    textAnchor="middle"
                    className="fill-text-strong text-xs"
                  >
                    {n.label.length > 40 ? n.label.slice(0, 38) + "…" : n.label}
                  </text>
                </g>
              ))}
            </g>
          </svg>
        )}
      </div>
    </div>
  );
}

interface LN {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
}
interface LE {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  weight?: number;
  label?: string;
}

/** Chain lays out vertically; a general network falls back to a circle. */
function layoutGraph(g: GraphData): { nodes: LN[]; edges: LE[]; w: number; h: number } {
  const isChain =
    g.edges.length === g.nodes.length - 1 &&
    g.nodes.every((n, i) => i === 0 || g.edges.some((e) => e.to === n.id));
  const pos = new Map<string, { x: number; y: number }>();
  const nodeW = 320;
  let W = nodeW + 80;
  let H = 100;
  if (isChain || g.nodes.length <= 1) {
    const gap = 84;
    g.nodes.forEach((n, i) => pos.set(n.id, { x: W / 2, y: 48 + i * gap }));
    H = 48 + g.nodes.length * gap;
  } else {
    const R = 40 + g.nodes.length * 22;
    W = H = R * 2 + nodeW;
    g.nodes.forEach((n, i) => {
      const a = (i / g.nodes.length) * 2 * Math.PI - Math.PI / 2;
      pos.set(n.id, { x: W / 2 + R * Math.cos(a), y: H / 2 + R * Math.sin(a) });
    });
  }
  const nodes: LN[] = g.nodes.map((n) => ({
    id: n.id,
    label: n.label,
    x: pos.get(n.id)!.x,
    y: pos.get(n.id)!.y,
    w: nodeW,
  }));
  const edges: LE[] = g.edges.flatMap((e) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    return a && b
      ? [{ x1: a.x, y1: a.y + 16, x2: b.x, y2: b.y - 16, weight: e.weight, label: e.label }]
      : [];
  });
  return { nodes, edges, w: W, h: H };
}
