"use client";

/**
 * THE LAYERS DOCK of the paint and photo editors (Photoshop's Properties over Layers): the selected layer's
 * properties (an adjustment's curve or levels with the histogram of what is below it, a fill's colour, a pixel
 * layer's place), or the document's size when nothing is selected; the adjustments to add; then the layer list with
 * blend, opacity, lock, and new / adjustment / mask / delete at its foot.
 *
 * One component for both kinds of document: a painting and a photo are the same stack (`StackOps` names the few
 * calls that differ). Every edit is `mutate(fn, coalesce)`: one gesture, one history step.
 */

import { useMemo, useState, type ReactNode } from "react";
import { Icons } from "@commandagi/ui";
import type { GraphNode, OpGraph } from "@commandagi/document/graph/types";
import { literals, wireOf } from "@commandagi/document/graph";
import { BLEND_MODES } from "@commandagi/2d-core/color";
import { surfaceToBytes, type Surface2D } from "@commandagi/2d-core/image";
import {
  ColorField,
  FieldRow,
  IconAction,
  Inspector,
  InspectorSection,
  KitIcon,
  InspectorSubhead,
  LayerActionIcon,
  LayerList,
  NumberField,
  SegmentedField,
  SliderRow,
  type LayerItem,
  type QuickAction,
} from "@commandagi/appkit-ui/studio/creative";
import { ADJUSTMENT_TYPES, defaultAdjustment, type Adjustment, type AdjustmentType } from "../photo/adjust";
import { FILTER_TYPES, type Filter, type FilterType } from "../photo/filters";
import { AdjustmentProperties, DeclaredProperties } from "./AdjustmentProperties";
import { measure } from "./Histogram";
import { useTranslations } from "../photo/messages";
import { isChainType } from "../types";
import { useTranslations as useLayerWords } from "../layer-messages";
import { TEXT_NODE } from "../type/text";
import { STYLE_TYPES } from "../fx/styles";

type RasterStore = Record<string, Surface2D>;

/** What differs between a painting's stack and a photo's. */
export interface StackOps {
  kind: "paint" | "photo";
  stackLayers(g: OpGraph, container?: string): string[];
  patchLayer(g: OpGraph, id: string, patch: Record<string, unknown>): OpGraph;
  moveLayer(g: OpGraph, id: string, to: number, container?: string): OpGraph;
  removeLayer(g: OpGraph, id: string, container?: string): OpGraph;
  /** A new empty pixel layer (a photo's raster has no pixels until something is placed in it). */
  addPixelLayer?(g: OpGraph, opts: { name: string }): { graph: OpGraph; id: string };
  addFillLayer(g: OpGraph, color: [number, number, number, number], opts: { name: string }): { graph: OpGraph; id: string };
  resolveLayerSurface(g: OpGraph, rasters: RasterStore, id: string, opts: { scale: number }): Surface2D;
  renderDocument(g: OpGraph, rasters: RasterStore, opts: { scale: number; belowOnly?: string }): Surface2D;
  docSize(g: OpGraph): { width: number; height: number };
  /** Photo only: a gradient mask. */
  addMask?(g: OpGraph, slot: string): OpGraph;
  removeMask?(g: OpGraph, slot: string): OpGraph;
  /** Paint: the slot's brush mask (the top of its chain, and whether it is on), drawn beside the layer's thumbnail. */
  maskOf?(g: OpGraph, slot: string): { top: string; enabled: boolean } | null;
}

const isChain = (kind: "paint" | "photo", type: string) => (kind === "paint" ? isChainType(type) : type === "photo.filter");
/** A filter on a layer's pixels: the photo's, or one among a painting layer's strokes. */
const isFilter = (n: GraphNode) => n.type === "photo.filter" || n.type === "paint.filter";

/** A slot's chain from its base up (a layer, then the strokes or filters on it). */
export function chainOf(g: OpGraph, kind: "paint" | "photo", slot: string): GraphNode[] {
  const out: GraphNode[] = [];
  let n = g.nodes[slot];
  while (n) {
    out.unshift(n);
    if (!isChain(kind, n.type)) break;
    const down = wireOf(n, "src");
    n = down ? g.nodes[down.node] : undefined;
  }
  return out;
}

/** A thumbnail of a layer's own pixels, as an image URL; kept per node, so an unchanged layer is drawn once. */
const thumbs = new WeakMap<GraphNode, string>();
/** Every style of a layer, shown or hidden, with its place in the layer's `fx` (the list nests each with its eye). */
const styleList = (fx: unknown): { type: string; visible?: boolean; at: number }[] =>
  Array.isArray(fx) ? fx.map((s, at) => ({ ...(s as { type: string; visible?: boolean }), at })).filter((s) => (STYLE_TYPES as readonly string[]).includes(s.type)) : [];
function thumbOf(ops: StackOps, g: OpGraph, rasters: RasterStore, slot: string, tick: number): string | null {
  const top = g.nodes[slot];
  if (!top || typeof document === "undefined") return null;
  const key = thumbs.get(top);
  if (key && key.endsWith(`#${tick}`)) return key.slice(0, key.lastIndexOf("#"));
  const { width, height } = ops.docSize(g);
  const scale = Math.min(1, 60 / Math.max(width, height));
  try {
    const s = ops.resolveLayerSurface(g, rasters, slot, { scale });
    const { width: w, height: h } = s.descriptor.extent;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d")?.putImageData(new ImageData(surfaceToBytes(s), w, h), 0, 0);
    const url = c.toDataURL();
    thumbs.set(top, `${url}#${tick}`);
    return url;
  } catch {
    return null;
  }
}

const rgbaCss = (c: unknown) => {
  const [r, g, b, a] = (Array.isArray(c) ? c : [0, 0, 0, 1]) as number[];
  return `rgba(${Math.round(r! * 255)}, ${Math.round(g! * 255)}, ${Math.round(b! * 255)}, ${a ?? 1})`;
};
const toHex = (c: unknown) => {
  const [r, g, b] = (Array.isArray(c) ? c : [0, 0, 0]) as number[];
  return `#${[r, g, b].map((v) => Math.round(Math.min(1, Math.max(0, v ?? 0)) * 255).toString(16).padStart(2, "0")).join("")}`;
};
const fromHex = (hex: string): [number, number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).concat(1) as [number, number, number, number];

export function LayersDock({
  ops,
  graph,
  rasters,
  rasterTick,
  selected,
  onSelect,
  mutate,
  foreground,
  canEdit,
  extra,
  extraActions,
  mask,
  onAdjust,
  onFilter,
  onCanvasSize,
}: {
  ops: StackOps;
  graph: OpGraph;
  rasters: RasterStore;
  rasterTick: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  mutate: (fn: (g: OpGraph) => OpGraph, coalesce?: string) => void;
  /** The foreground colour, which a new fill layer takes. */
  foreground: readonly [number, number, number];
  canEdit: boolean;
  /** More sections under the selected layer's Properties (a painting's Character, styles, mask). */
  extra?: ReactNode;
  /** More actions at the foot of the list, before Delete (a painting's fx). */
  extraActions?: QuickAction[];
  /** Paint: which slot's mask edits go to, and a click on a mask thumbnail (Shift: turn it off or on). */
  mask?: { targeted: string | null; onClick: (slot: string, shift: boolean) => void };
  /** An adjustment picked under Adjustments: the editor adds it (its op panel first, where it has settings). */
  onAdjust: (type: AdjustmentType) => void;
  /** A filter picked under Filters, for the selected pixel layer (its op panel). */
  onFilter?: (type: FilterType) => void;
  /** The Canvas size operation's panel. */
  onCanvasSize?: () => void;
}) {
  const t = useTranslations("editors.photo.studio");
  const tl = useTranslations("editors.photo.layers");
  const tp = useLayerWords("editors.paintLayer");
  const kind = ops.kind;
  const slots = ops.stackLayers(graph);
  const slot = selected && graph.nodes[selected] ? selected : null;
  const chain = slot ? chainOf(graph, kind, slot) : [];
  const base = chain[0];
  const top = slot ? graph.nodes[slot] : undefined;
  const common = (n: GraphNode | undefined) => (literals(n) ?? {}) as { name?: string; visible?: boolean; opacity?: number; blend?: string; locked?: boolean; clip?: boolean };

  const kindLabel = (n: GraphNode | undefined, members: GraphNode[]): { kind: string; label: string } => {
    if (!n) return { kind: "pixel", label: "" };
    const adj = (literals(n) as { adjustment?: Adjustment }).adjustment;
    if (n.type.endsWith(".adjust") && adj) return { kind: "adjustment", label: t(`adjust.${adj.type}`) };
    if (n.type.endsWith(".fill")) return { kind: "fill", label: t("solidColor") };
    if (n.type.endsWith(".gradient")) return { kind: "fill", label: t("gradient") };
    if (n.type.endsWith(".group")) return { kind: "group", label: t("group") };
    if (n.type === "paint.shape") return { kind: "shape", label: t("shapeLayer") };
    if (n.type === TEXT_NODE) return { kind: "type", label: tp("typeLayer") };
    const strokes = members.filter((m) => m.type === "paint.stroke").length;
    const filters = members.filter(isFilter).map((m) => t(`filter.${(literals(m) as { filter: Filter }).filter.type}`));
    return { kind: "pixel", label: [...(strokes ? [t("strokes", { count: strokes })] : []), ...filters].join(" · ") };
  };

  const items = (container?: string): LayerItem[] =>
    ops.stackLayers(graph, container).slice().reverse().map((id) => {
      const ch = chainOf(graph, kind, id);
      const b = ch[0]!;
      const c = common(graph.nodes[id]);
      const k = kindLabel(b, ch.slice(1));
      const thumb: ReactNode =
        k.kind === "adjustment" ? (
          <span aria-hidden className="block h-3 w-3 rounded-full border border-current" style={{ background: "linear-gradient(90deg, currentColor 50%, transparent 50%)" }} />
        ) : b.type.endsWith(".fill") ? (
          <span aria-hidden className="block h-full w-full" style={{ background: rgbaCss(literals(b).color) }} />
        ) : b.type.endsWith(".group") ? undefined : b.type === TEXT_NODE ? (
          <span aria-hidden className="text-text-soft font-serif text-[15px] leading-none">T</span>
        ) : (
          <ThumbImage src={thumbOf(ops, graph, rasters, id, rasterTick)} />
        );
      const m = ops.maskOf?.(graph, id);
      const fx = styleList((literals(b) as { fx?: unknown }).fx);
      // Two styles of one kind are numbered here as in the inspector ("Drop Shadow 2").
      const fxCount = fx.reduce<Record<string, number>>((n, s) => ({ ...n, [s.type]: (n[s.type] ?? 0) + 1 }), {});
      const fxSeen: Record<string, number> = {};
      return {
        id,
        name: c.name ?? b.id,
        kind: k.kind,
        ...(k.label ? { kindLabel: k.label } : {}),
        ...(thumb ? { thumb } : {}),
        visible: c.visible !== false,
        ...(c.locked ? { locked: true } : {}),
        ...(b.type.endsWith(".group") ? { children: items(b.id), collapsed: !!(literals(b) as { collapsed?: boolean }).collapsed } : {}),
        ...(fx.length
          ? {
              effects: fx.map((s) => {
                const n = (fxSeen[s.type] = (fxSeen[s.type] ?? 0) + 1);
                return { id: String(s.at), name: fxCount[s.type]! > 1 ? `${tp(`styles.${s.type}`)} ${n}` : tp(`styles.${s.type}`), visible: s.visible !== false };
              }),
            }
          : {}),
        ...(m ? { mask: { thumb: <ThumbImage src={thumbOf(ops, graph, rasters, m.top, rasterTick)} />, targeted: mask?.targeted === id, enabled: m.enabled } } : {}),
      };
    });
  const layers = useMemo(() => items(), [graph, rasterTick, mask?.targeted]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The stack a slot lives in (undefined: the document's own). */
  const containerOf = (id: string, container?: string): string | undefined | null => {
    for (const s of ops.stackLayers(graph, container)) {
      if (s === id) return container;
      const b = chainOf(graph, kind, s)[0];
      if (b?.type.endsWith(".group")) {
        const inner = containerOf(id, b.id);
        if (inner !== null) return inner;
      }
    }
    return null;
  };

  const addAdjustment = (type: AdjustmentType) => {
    if (!canEdit) return;
    onAdjust(type);
  };

  const blendOptions = BLEND_MODES.map((m) => ({ value: m, label: tl(`blend.${m}`) }));
  const c = common(top);
  const adjustment = base && (literals(base) as { adjustment?: Adjustment }).adjustment;

  // What the adjustment sees: the picture below it, small (a histogram is a distribution).
  const below = useMemo(() => {
    if (!slot || !adjustment) return null;
    const { width, height } = ops.docSize(graph);
    try {
      return measure(ops.renderDocument(graph, rasters, { scale: Math.min(1, 320 / Math.max(width, height)), belowOnly: slot }));
    } catch {
      return null;
    }
  }, [slot, !!adjustment, graph, rasterTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const doc = ops.docSize(graph);
  const properties: ReactNode = !slot || !base ? (
    <InspectorSection title={t("document")} id="document">
      <FieldRow label={t("canvasSize")}>
        <span className="text-text-soft text-[11.5px] tabular-nums">{`${doc.width} × ${doc.height} px`}</span>
        {onCanvasSize && canEdit && (
          <IconAction label={t("canvasSizeEdit")} onClick={onCanvasSize} data-canvas-size="">
            <Icons.Pencil className="h-3.5 w-3.5" />
          </IconAction>
        )}
      </FieldRow>
    </InspectorSection>
  ) : (
    <InspectorSection
      title={adjustment ? t(`adjust.${adjustment.type}`) : kindLabel(base, []).label || t("pixelLayer")}
      id="properties"
      {...(adjustment && canEdit ? { onReset: () => mutate((g) => ops.patchLayer(g, base.id, { adjustment: defaultAdjustment(adjustment.type) })) } : {})}
    >
      {adjustment ? (
        <AdjustmentProperties
          histogram={below}
          edit={{
            value: adjustment,
            onChange: (next) => canEdit && mutate((g) => ops.patchLayer(g, base.id, { adjustment: next }), `adjust-${base.id}`),
            onCommit: (next) => canEdit && mutate((g) => ops.patchLayer(g, base.id, { adjustment: next }), `adjust-${base.id}`),
          }}
        />
      ) : base.type.endsWith(".fill") ? (
        <FieldRow label={t("color")}>
          <ColorField label={t("color")} value={toHex(literals(base).color)} onChange={(hex) => mutate((g) => ops.patchLayer(g, base.id, { color: fromHex(hex) }), `fill-${base.id}`)} />
        </FieldRow>
      ) : base.type.endsWith(".gradient") ? (
        <FieldRow label={t("shape")}>
          <SegmentedField label={t("shape")} value={String(literals(base).shape ?? "linear")} onChange={(shape) => mutate((g) => ops.patchLayer(g, base.id, { shape }))} options={[{ value: "linear", label: t("linear") }, { value: "radial", label: t("radial") }]} />
        </FieldRow>
      ) : base.type.endsWith(".group") ? null : (
        <FieldRow label={t("position")}>
          <NumberField label="X" value={Number(literals(base).x ?? 0)} onChange={(x) => mutate((g) => ops.patchLayer(g, base.id, { x: Math.round(x) }), `pos-${base.id}`)} disabled={!canEdit} />
          <NumberField label="Y" value={Number(literals(base).y ?? 0)} onChange={(y) => mutate((g) => ops.patchLayer(g, base.id, { y: Math.round(y) }), `pos-${base.id}`)} disabled={!canEdit} />
        </FieldRow>
      )}
      {slot !== slots[0] && (
        <label className="text-text-soft flex h-7 items-center gap-2 text-[11.5px]">
          <input type="checkbox" className="accent-accent" checked={!!c.clip} disabled={!canEdit} onChange={(e) => mutate((g) => ops.patchLayer(g, slot, { clip: e.target.checked }))} />
          {t("clipToBelow")}
        </label>
      )}
      <FilterRows chain={chain} ops={ops} mutate={mutate} canEdit={canEdit} />
      {kind === "photo" && top && wireOf(top, "mask") && <MaskRows graph={graph} slot={slot} ops={ops} mutate={mutate} canEdit={canEdit} />}
    </InspectorSection>
  );
  const hasMask = !!slot && (ops.maskOf ? !!ops.maskOf(graph, slot) : !!(top && wireOf(top, "mask")));

  const pixelBase = !!base && (base.type === "photo.raster" || base.type === "paint.layer");
  return (
    <div className="flex h-full min-h-0 flex-col" data-layers-dock="">
      <Inspector label={t("properties")} className="max-h-[58%] shrink-0">
        {properties}
        {slot && extra}
      </Inspector>
      <LayerList
        label={t("layers")}
        layers={layers}
        selected={slot ? [slot] : []}
        onSelect={(ids) => onSelect(ids.at(-1) ?? null)}
        onVisibleChange={(id, v) => canEdit && mutate((g) => ops.patchLayer(g, id, { visible: v }))}
        onEffectVisibleChange={canEdit ? (id, effect, v) => {
          const b = chainOf(graph, kind, id)[0];
          const fx = (literals(b) as { fx?: Record<string, unknown>[] }).fx;
          if (b && Array.isArray(fx)) mutate((g) => ops.patchLayer(g, b.id, { fx: fx.map((s, i) => (String(i) === effect ? { ...s, visible: v ? undefined : false } : s)) }));
        } : undefined}
        onLockedChange={canEdit ? (id, v) => mutate((g) => ops.patchLayer(g, id, { locked: v })) : undefined}
        onRename={canEdit ? (id, name) => mutate((g) => ops.patchLayer(g, id, { name })) : undefined}
        onMove={canEdit ? (id, index) => {
          const container = containerOf(id) ?? undefined;
          const n = ops.stackLayers(graph, container).length;
          mutate((g) => ops.moveLayer(g, id, n - 1 - index, container));
        } : undefined}
        {...(mask ? { onMaskClick: (id: string, e: { shiftKey: boolean }) => mask.onClick(id, e.shiftKey) } : {})}
        onCollapsedChange={(id, v) => {
          const b = chainOf(graph, kind, id)[0];
          if (b) mutate((g) => ops.patchLayer(g, b.id, { collapsed: v }));
        }}
        kinds={[
          { id: "pixel", label: t("kindPixels") },
          { id: "adjustment", label: t("kindAdjustments") },
          { id: "fill", label: t("kindFills") },
          ...(kind === "paint" ? [{ id: "type", label: tp("typeLayer") }] : []),
        ].map((k) => ({ ...k, icon: <KindIcon kind={k.id} /> }))}
        {...(slot && canEdit
          ? {
              blend: { value: c.blend ?? "normal", options: blendOptions, onChange: (v: string) => mutate((g) => ops.patchLayer(g, slot, { blend: v }), `layer-${slot}`) },
              opacity: {
                value: Math.round((c.opacity ?? 1) * 100),
                onChange: (v: number) => mutate((g) => ops.patchLayer(g, slot, { opacity: Math.round(v) / 100 }), `layer-${slot}`),
              },
            }
          : {})}
        actions={canEdit ? [
          ...(ops.addPixelLayer ? [{ id: "new", label: t("newLayer"), icon: <LayerActionIcon.New size={14} />, run: () => {
            let made = "";
            mutate((g) => { const r = ops.addPixelLayer!(g, { name: t("layerN", { n: slots.length + 1 }) }); made = r.id; return r.graph; });
            if (made) onSelect(made);
          } }] : []),
          { id: "fill", label: t("newFillLayer"), icon: <span aria-hidden className="block h-3 w-3 rounded-[2px] border border-current" style={{ background: "currentColor" }} />, run: () => {
            let made = "";
            mutate((g) => { const r = ops.addFillLayer(g, [...foreground, 1], { name: t("colorFillN", { n: slots.length + 1 }) }); made = r.id; return r.graph; });
            if (made) onSelect(made);
          } },
          // An adjustment and a filter are a choice first: each icon opens the list by name.
          { id: "adjust", label: t("newAdjustmentLayer"), icon: <KitIcon.Adjust />, run: () => {}, items: ADJUSTMENT_TYPES.filter((a) => a !== "develop").map((a) => ({ id: a, label: t(`adjust.${a}`), run: () => addAdjustment(a) })) },
          // Always in the foot, disabled without a pixel layer: a redraw while the document is read back may pass
          // through a moment with no selected layer, and an icon that left and came back would close its open menu
          // and move the icons beside it.
          ...(onFilter ? [{ id: "filter", label: t("addFilter"), icon: <KitIcon.Filter />, disabled: !pixelBase, run: () => {}, items: FILTER_TYPES.map((f) => ({ id: f, label: t(`filter.${f}`), run: () => onFilter(f) })) }] : []),
          ...(ops.addMask ? [{ id: "mask", label: hasMask ? t("removeMask") : kind === "paint" ? tp("addMask") : t("addMask"), icon: <LayerActionIcon.Mask size={14} />, disabled: !slot, run: () => slot && mutate((g) => (hasMask ? ops.removeMask!(g, slot) : ops.addMask!(g, slot))) }] : []),
          ...(extraActions ?? []),
          { id: "delete", label: t("deleteLayer"), icon: <LayerActionIcon.Delete size={14} />, disabled: !slot, run: () => {
            if (!slot) return;
            const container = containerOf(slot) ?? undefined;
            mutate((g) => ops.removeLayer(g, slot, container));
            onSelect(null);
          } },
        ] : []}
      />
    </div>
  );
}

function ThumbImage({ src }: { src: string | null }) {
  return src ? (
    <img alt="" src={src} className="h-full w-full object-contain" style={{ background: "repeating-conic-gradient(var(--line) 0 25%, transparent 0 50%) 0 0 / 6px 6px" }} />
  ) : null;
}

function KindIcon({ kind }: { kind: string }) {
  if (kind === "adjustment")
    return <span aria-hidden className="block h-3 w-3 rounded-full border border-current" style={{ background: "linear-gradient(90deg, currentColor 50%, transparent 50%)" }} />;
  if (kind === "fill") return <span aria-hidden className="block h-3 w-3 rounded-[2px] border border-current" style={{ background: "currentColor" }} />;
  if (kind === "type") return <span aria-hidden className="font-serif text-[12px] leading-none">T</span>;
  return <span aria-hidden className="block h-3 w-3 rounded-[2px] border border-current" />;
}

/** The filters on a layer's own pixels, each with its controls and a remove. */
function FilterRows({ chain, ops, mutate, canEdit }: { chain: GraphNode[]; ops: StackOps; mutate: (fn: (g: OpGraph) => OpGraph, coalesce?: string) => void; canEdit: boolean }) {
  const t = useTranslations("editors.photo.studio");
  const filters = chain.filter(isFilter);
  if (!filters.length) return null;
  return (
    <div className="border-line mt-1.5 border-t pt-1.5">
      {filters.map((n) => {
        const f = (literals(n) as { filter: Filter }).filter;
        const write = (filter: Filter) => mutate((g) => ops.patchLayer(g, n.id, { filter }), `filter-${n.id}`);
        return (
          <div key={n.id} data-filter={f.type}>
            <div className="flex items-end justify-between">
              <InspectorSubhead>{t(`filter.${f.type}`)}</InspectorSubhead>
              {canEdit && (
                <IconAction label={t("removeFilter", { name: t(`filter.${f.type}`) })} tone="danger" onClick={() => mutate((g) => removeChainMember(g, n))}>
                  <Icons.Trash className="h-3.5 w-3.5" />
                </IconAction>
              )}
            </div>
            <DeclaredProperties edit={{ value: f, onChange: write, onCommit: write }} disabled={!canEdit} />
          </div>
        );
      })}
    </div>
  );
}

/** Take a filter out of its chain: what was above it reads what was below it. */
function removeChainMember(g: OpGraph, n: GraphNode): OpGraph {
  const down = wireOf(n, "src");
  if (!down) return g;
  const nodes = { ...g.nodes };
  delete nodes[n.id];
  for (const [id, m] of Object.entries(nodes)) {
    const inputs = { ...m.inputs };
    let changed = false;
    for (const [k, v] of Object.entries(inputs)) {
      const w = v as { wire?: { node: string } } | undefined;
      if (w && typeof w === "object" && "wire" in w && w.wire?.node === n.id) {
        inputs[k] = { ...(v as object), wire: { ...w.wire, node: down.node } } as never;
        changed = true;
      }
    }
    if (changed) nodes[id] = { ...m, inputs };
  }
  // The filter carried the layer's fields while it was on top; they go back down.
  const base = nodes[down.node];
  if (base) {
    const p = literals(n) as Record<string, unknown>;
    const carried = Object.fromEntries(["name", "visible", "opacity", "blend", "clip", "locked"].filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
    nodes[down.node] = { ...base, inputs: { ...base.inputs, ...carried } };
  }
  return { ...g, nodes };
}

/** A photo layer's gradient mask: its shape and ends. */
function MaskRows({ graph, slot, ops, mutate, canEdit }: { graph: OpGraph; slot: string; ops: StackOps; mutate: (fn: (g: OpGraph) => OpGraph, coalesce?: string) => void; canEdit: boolean }) {
  const t = useTranslations("editors.photo.studio");
  const w = wireOf(graph.nodes[slot]!, "mask");
  const m = w ? graph.nodes[w.node] : undefined;
  if (!m || m.type !== "photo.gradient") return null;
  const p = literals(m) as { shape?: string; from?: [number, number]; to?: [number, number]; stops?: { at: number; color: number[] }[] };
  const from = p.from ?? [0.5, 0], to = p.to ?? [0.5, 1];
  const set = (patch: Record<string, unknown>) => canEdit && mutate((g) => ops.patchLayer(g, m.id, patch), `mask-${m.id}`);
  return (
    <div className="border-line mt-1.5 border-t pt-1.5" data-mask="">
      <InspectorSubhead>{t("mask")}</InspectorSubhead>
      <FieldRow label={t("shape")}>
        <SegmentedField label={t("shape")} value={p.shape === "radial" ? "radial" : "linear"} onChange={(shape) => set({ shape })} options={[{ value: "linear", label: t("linear") }, { value: "radial", label: t("radial") }]} />
      </FieldRow>
      <SliderRow label={t("maskStart")} value={Math.round(from[1] * 100)} onChange={(v) => set({ from: [from[0], v / 100] })} min={-50} max={150} unit="%" />
      <SliderRow label={t("maskEnd")} value={Math.round(to[1] * 100)} onChange={(v) => set({ to: [to[0], v / 100] })} min={-50} max={150} unit="%" />
      <button
        type="button"
        disabled={!canEdit}
        onClick={() => set({ stops: (p.stops ?? []).map((s) => ({ ...s, at: 1 - s.at })).reverse() })}
        className="border-line text-text-soft hover:bg-panel-3 hover:text-text mt-1 inline-flex h-6 items-center rounded-full border px-2.5 text-[11px]"
      >
        {t("invertMask")}
      </button>
    </div>
  );
}
