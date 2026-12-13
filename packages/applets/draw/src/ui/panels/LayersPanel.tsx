"use client";
// THE LAYERS PANEL (the right dock's second tab), as Illustrator's: each layer with what it holds nested under it,
// top first; a thumbnail, the eye and the lock on every row; unnamed objects by their kind ("<Path>"); a search
// field over the list. Click selects on the canvas, drag reorders, double-click renames.
import { useMemo, useState, type ReactNode } from "react";
import { LayerActionIcon, LayerList, type LayerItem, type QuickAction } from "@commandagi/appkit-ui/studio/creative";
import { connectedBindings, literals } from "@commandagi/document/graph";
import { layerNodeIds, nodeValue, type DrawEvalResult } from "@commandagi/app-draw/graph";
import { clipParts } from "../graphdoc.js";
import type { OpGraph } from "@commandagi/document/graph/types";
import { pathData } from "../../code-source.js";
import { placedSubpaths } from "../pathops.js";
import { useTranslations } from "../../messages.js";
import { KIND_KEYS } from "./PropertiesPanel.js";

export function LayersPanel({
  graph,
  res,
  compId,
  selected,
  onSelect,
  onVisibleChange,
  onLockedChange,
  onMove,
  onRename,
  onAddLayer,
  onDelete,
}: {
  graph: OpGraph;
  res: DrawEvalResult;
  compId: string;
  selected: string[];
  onSelect: (ids: string[]) => void;
  onVisibleChange: (id: string, visible: boolean) => void;
  onLockedChange: (id: string, locked: boolean) => void;
  onMove: (id: string, index: number) => void;
  onRename: (id: string, name: string) => void;
  onAddLayer: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations("editors.draw.layers");
  const tKinds = useTranslations("editors.draw.properties");
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const layers = useMemo<LayerItem[]>(() => {
    const q = query.trim().toLowerCase();
    // The clipping paths: each clip group's last part.
    const clipPaths = new Set(Object.values(graph.nodes).filter((n) => n.type === "clip").map((n) => clipParts(graph, n.id).at(-1)).filter((x): x is string => !!x));
    const item = (id: string, top: boolean): LayerItem | null => {
      const n = graph.nodes[id];
      if (!n) return null;
      const p = literals(n);
      // A clip group lists its objects and, on top, its clipping path (Illustrator's Layers panel); a compound shape
      // lists the shapes it holds, each one selectable.
      const inner = n.type === "group" || n.type === "compound" ? connectedBindings(n, "children").map((b) => b.node) : n.type === "clip" ? clipParts(graph, id) : null;
      const kids = inner
        ? inner
            .map((c) => item(c, false))
            .filter((x): x is LayerItem => !!x)
            .reverse()
        : undefined;
      const kind = top ? "layer" : (KIND_KEYS[n.type] ?? "object");
      const named = (typeof n.label === "string" && n.label) || (typeof p.name === "string" && p.name) || (n.type === "text" && typeof p.text === "string" && p.text.trim()) || "";
      const name = named || (top ? t("layerFallback") : `<${tKinds(`kinds.${kind}`)}>`);
      const own = !q || name.toLowerCase().includes(q);
      if (q && !own && !kids?.length) return null;
      return {
        id,
        name,
        kind,
        thumb: <Thumb graph={graph} res={res} id={id} />,
        visible: top || n.type === "group" ? p.visible !== false && !n.disabled : !n.disabled,
        locked: p.locked === true,
        appearance: n.type === "clip" || (typeof p.opacity === "number" && p.opacity < 1 && !top) || (typeof p.blend === "string" && !["normal", "source-over"].includes(p.blend) && !top),
        ...(clipPaths.has(id) ? { kindLabel: tKinds("kinds.clippingPath") } : {}),
        ...(kids ? { children: kids, collapsed: !q && !!collapsed[id] } : {}),
      };
    };
    return layerNodeIds(graph, compId)
      .map((id) => item(id, true))
      .filter((x): x is LayerItem => !!x)
      .reverse();
  }, [graph, res, compId, query, collapsed, t, tKinds]);

  const actions: QuickAction[] = [
    { id: "new-layer", label: t("newLayer"), icon: <LayerActionIcon.New size={13} />, run: onAddLayer },
    { id: "delete", label: t("delete"), icon: <LayerActionIcon.Delete size={13} />, disabled: !selected.length, run: onDelete },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-draw-layers="">
      <div className="border-line border-b px-[var(--rdock-inset,14px)] py-1.5">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("search")}
          aria-label={t("search")}
          className="border-line focus:border-accent text-text placeholder:text-muted h-6 w-full rounded-sm border bg-transparent px-2 text-[11.5px] outline-none"
        />
      </div>
      <LayerList
        label={t("label")}
        layers={layers}
        selected={selected}
        onSelect={onSelect}
        onVisibleChange={onVisibleChange}
        onLockedChange={onLockedChange}
        onMove={onMove}
        onRename={onRename}
        onCollapsedChange={(id, c) => setCollapsed((s) => ({ ...s, [id]: c }))}
        onTarget={(id) => onSelect([id])}
        actions={actions}
        countLabel={t("count", { count: layerNodeIds(graph, compId).length })}
      />
    </div>
  );
}

/** A row's thumbnail: the node's shapes drawn small, fitted to the box, in their own colours. */
function Thumb({ graph, res, id }: { graph: OpGraph; res: DrawEvalResult; id: string }): ReactNode {
  const shapes: { d: string; fill: string; stroke: string; width: number }[] = [];
  const walk = (nid: string) => {
    const n = graph.nodes[nid];
    if (!n || n.disabled) return;
    if (n.type === "group") return connectedBindings(n, "children").forEach((b) => walk(b.node));
    const v = nodeValue(res, nid);
    if (!v || v.kind !== "vector") return;
    for (const s of v.shapes) {
      if (s.text) continue;
      const fill = s.fill && s.fill.kind === "solid" ? s.fill.color : "none";
      const stroke = s.stroke && s.stroke.paint.kind === "solid" ? s.stroke.paint.color : "none";
      shapes.push({ d: pathData(placedSubpaths(s)), fill, stroke, width: s.stroke?.width ?? 0 });
    }
  };
  walk(id);
  const b = res.nodeBounds[id] ?? null;
  const box = b ?? unionOf(graph, res, id);
  const n = graph.nodes[id];
  if (!shapes.length || !box) return n?.type === "text" ? <span className="text-text-soft font-serif text-[12px]">T</span> : null;
  const pad = Math.max(box.w, box.h) * 0.08 + 1;
  return (
    <svg viewBox={`${box.x - pad} ${box.y - pad} ${box.w + pad * 2} ${box.h + pad * 2}`} width={28} height={22} aria-hidden preserveAspectRatio="xMidYMid meet">
      {shapes.map((s, i) => (
        <path key={i} d={s.d} fill={s.fill} stroke={s.stroke} strokeWidth={s.width} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

function unionOf(graph: OpGraph, res: DrawEvalResult, id: string) {
  let out: { x: number; y: number; w: number; h: number } | null = null;
  const walk = (nid: string) => {
    const n = graph.nodes[nid];
    if (!n) return;
    const b = res.nodeBounds[nid];
    if (b && n.type !== "group") {
      if (!out) out = { ...b };
      else {
        const x = Math.min(out.x, b.x), y = Math.min(out.y, b.y);
        out = { x, y, w: Math.max(out.x + out.w, b.x + b.w) - x, h: Math.max(out.y + out.h, b.y + b.h) - y };
      }
    }
    if (n.type === "group") connectedBindings(n, "children").forEach((c) => walk(c.node));
  };
  walk(id);
  return out as { x: number; y: number; w: number; h: number } | null;
}
