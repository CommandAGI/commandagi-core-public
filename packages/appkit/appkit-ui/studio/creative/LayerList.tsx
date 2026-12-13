"use client";
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../../messages";
import { NumberField, SelectField } from "./fields";
import { KitIcon } from "./icons";
import { IconMenu, type QuickAction } from "./Inspector";

export interface LayerEffect {
  id: string;
  name: string;
  visible: boolean;
}

export interface LayerItem {
  id: string;
  name: string;
  /** The kind's id, for the kind filter ("pixel", "adjustment", "text"). */
  kind: string;
  /** The kind as shown under the name ("Curves", "Text"). */
  kindLabel?: string;
  thumb?: ReactNode;
  visible: boolean;
  locked?: boolean;
  /** Effects drawn nested under the layer (layer styles, a clip's effects). */
  effects?: readonly LayerEffect[];
  /** A group's layers, top first. */
  children?: readonly LayerItem[];
  /** A group shown closed. */
  collapsed?: boolean;
  /** The layer's mask, drawn beside its thumbnail: `targeted` while edits go to the mask, `enabled: false` when off. */
  mask?: { thumb: ReactNode; targeted?: boolean; enabled?: boolean };
  /** More than a plain fill and stroke (opacity, a blend, a clip): the target circle is filled (Illustrator). */
  appearance?: boolean;
}

type Row = { layer: LayerItem; depth: number; parent: string | null; index: number };

function flatten(layers: readonly LayerItem[], kind: string | null, depth = 0, parent: string | null = null, out: Row[] = []): Row[] {
  layers.forEach((layer, index) => {
    const own = !kind || layer.kind === kind;
    const inner = layer.children ? flatten(layer.children, kind, depth + 1, layer.id, []) : [];
    if (own || inner.length) out.push({ layer, depth, parent, index });
    if (layer.children && !layer.collapsed) out.push(...inner);
  });
  return out;
}

/**
 * The layers panel (Photoshop, Illustrator): the kind filter, blend mode with opacity and fill, then the layers top
 * first, each with its eye, thumbnail, name over kind, and lock and fx at the right; effects nested under their layer;
 * the count and the actions (new, group, mask, delete) at the foot. Click selects, Shift+click ranges, Ctrl+click adds;
 * drag a row, or Alt+↑/↓, to move it among its siblings; double-click or F2 renames.
 */
export function LayerList({
  layers,
  selected,
  onSelect,
  onVisibleChange,
  onLockedChange,
  onEffectVisibleChange,
  onMove,
  onRename,
  onCollapsedChange,
  onMaskClick,
  onTarget,
  kinds,
  blend,
  opacity,
  fill,
  actions,
  label,
  countLabel,
}: {
  layers: readonly LayerItem[];
  selected: readonly string[];
  onSelect: (ids: string[]) => void;
  onVisibleChange: (id: string, visible: boolean) => void;
  onLockedChange?: (id: string, locked: boolean) => void;
  onEffectVisibleChange?: (layerId: string, effectId: string, visible: boolean) => void;
  /** Move a layer to `index` among its siblings (top first; the index it has after the move). */
  onMove?: (id: string, index: number) => void;
  onRename?: (id: string, name: string) => void;
  onCollapsedChange?: (id: string, collapsed: boolean) => void;
  /** A click on a layer's mask thumbnail (Photoshop: target the mask; Shift+click: turn it off or on). */
  onMaskClick?: (id: string, e: { shiftKey: boolean }) => void;
  /** With it, each row ends in Illustrator's target circle: a click targets the row (selects it on the canvas). */
  onTarget?: (id: string) => void;
  kinds?: readonly { id: string; label: string; icon?: ReactNode }[];
  blend?: { value: string; options: readonly { value: string; label: string }[]; onChange: (v: string) => void };
  opacity?: { value: number; onChange: (v: number) => void; onCommit?: (v: number) => void };
  fill?: { value: number; onChange: (v: number) => void; onCommit?: (v: number) => void };
  actions?: readonly QuickAction[];
  label?: string;
  /** The foot's count, when the rows are not all layers (Illustrator lists objects under their layers). */
  countLabel?: string;
}) {
  const t = useTranslations("editors.kit.creative");
  const [kind, setKind] = useState<string | null>(null);
  const [openFx, setOpenFx] = useState<Record<string, boolean>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; over: number; parent: string | null } | null>(null);
  const rows = useMemo(() => flatten(layers, kind), [layers, kind]);
  const rowEls = useRef(new Map<string, HTMLElement>());
  const anchor = useRef<string | null>(null);
  const pressed = useRef<{ id: string; y: number; pointer: number; moved: boolean } | null>(null);
  const count = useMemo(() => flatten(layers, null).length, [layers]);

  const select = (id: string, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    if (e.shiftKey && anchor.current) {
      const a = rows.findIndex((r) => r.layer.id === anchor.current), b = rows.findIndex((r) => r.layer.id === id);
      if (a >= 0 && b >= 0) return onSelect(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.layer.id));
    }
    anchor.current = id;
    if (e.metaKey || e.ctrlKey) return onSelect(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    onSelect([id]);
  };

  const siblingsOf = (parent: string | null) => rows.filter((r) => r.parent === parent);
  /** The sibling index the pointer at `y` points to (the gap above which the row would land). */
  const dropIndex = (y: number, parent: string | null) => {
    const sibs = siblingsOf(parent);
    for (let i = 0; i < sibs.length; i++) {
      const el = rowEls.current.get(sibs[i]!.layer.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return sibs.length;
  };

  const onRowPointerDown = (row: Row) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !onMove || (e.target as HTMLElement).closest("button,input")) return;
    pressed.current = { id: row.layer.id, y: e.clientY, pointer: e.pointerId, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onRowPointerMove = (row: Row) => (e: PointerEvent<HTMLElement>) => {
    const p = pressed.current;
    if (!p || p.pointer !== e.pointerId) return;
    if (!p.moved && Math.abs(e.clientY - p.y) < 4) return;
    p.moved = true;
    setDrag({ id: p.id, parent: row.parent, over: dropIndex(e.clientY, row.parent) });
  };
  const onRowPointerUp = (row: Row) => (e: PointerEvent<HTMLElement>) => {
    const p = pressed.current;
    pressed.current = null;
    if (!p || p.pointer !== e.pointerId) return;
    if (p.moved && drag && onMove) {
      const from = siblingsOf(row.parent).findIndex((r) => r.layer.id === p.id);
      const to = drag.over > from ? drag.over - 1 : drag.over;
      if (from >= 0 && to !== from) onMove(p.id, to);
    }
    setDrag(null);
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (renaming) return;
    const focusId = (e.target as HTMLElement).closest<HTMLElement>("[data-layer]")?.dataset.layer;
    const at = rows.findIndex((r) => r.layer.id === focusId);
    if (at < 0) return;
    const row = rows[at]!;
    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && e.altKey && onMove) {
      e.preventDefault();
      const sibs = siblingsOf(row.parent), i = sibs.findIndex((r) => r.layer.id === row.layer.id);
      const to = i + (e.key === "ArrowUp" ? -1 : 1);
      if (to >= 0 && to < sibs.length) onMove(row.layer.id, to);
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = rows[at + (e.key === "ArrowUp" ? -1 : 1)];
      if (!next) return;
      rowEls.current.get(next.layer.id)?.focus();
      select(next.layer.id, { shiftKey: e.shiftKey, metaKey: false, ctrlKey: false });
    } else if (e.key === "F2" && onRename) {
      e.preventDefault();
      setRenaming(row.layer.id);
    } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && row.layer.children && onCollapsedChange) {
      e.preventDefault();
      onCollapsedChange(row.layer.id, e.key === "ArrowLeft");
    } else if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      select(row.layer.id, e);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col text-[12px]" data-layer-list="">
      {(kinds?.length || blend || opacity || fill) && (
        <div className="border-line flex shrink-0 flex-col gap-1.5 border-b px-[var(--rdock-inset,14px)] py-2">
          {!!kinds?.length && (
            <div role="radiogroup" aria-label={t("filterKind")} className="flex items-center gap-0.5">
              {[{ id: "", label: t("allKinds"), icon: undefined as ReactNode }, ...kinds].map((k) => (
                <button
                  key={k.id || "all"}
                  type="button"
                  role="radio"
                  aria-checked={(kind ?? "") === k.id}
                  aria-label={k.label}
                  title={k.label}
                  onClick={() => setKind(k.id || null)}
                  className={cn(
                    "grid h-6 min-w-6 place-items-center rounded-sm px-1.5 text-[11px]",
                    (kind ?? "") === k.id ? "bg-accent-soft text-text-strong" : "text-text-soft hover:bg-panel-3",
                  )}
                >
                  {k.icon ?? k.label}
                </button>
              ))}
            </div>
          )}
          {(blend || opacity) && (
            <div className="flex items-center gap-2">
              {blend && <SelectField label={t("blendMode")} value={blend.value} options={blend.options} onChange={blend.onChange} className="min-w-0 flex-1" />}
              {opacity && <NumberField label={t("opacity")} aria-label={t("opacity")} value={opacity.value} onChange={opacity.onChange} onCommit={opacity.onCommit} min={0} max={100} unit="%" width={54} />}
            </div>
          )}
          {fill && (
            <div className="flex items-center justify-end gap-2">
              <NumberField label={t("fill")} aria-label={t("fill")} value={fill.value} onChange={fill.onChange} onCommit={fill.onCommit} min={0} max={100} unit="%" width={54} />
            </div>
          )}
        </div>
      )}
      <div role="tree" aria-label={label ?? t("layers")} aria-multiselectable="true" onKeyDown={onKey} className="relative min-h-0 flex-1 overflow-y-auto py-0.5">
        {rows.map((row) => {
          const { layer } = row;
          const on = selected.includes(layer.id);
          const sibs = drag && drag.parent === row.parent ? siblingsOf(row.parent) : null;
          const lineAbove = sibs && sibs[drag!.over]?.layer.id === layer.id;
          const lineBelow = sibs && drag!.over === sibs.length && sibs[sibs.length - 1]?.layer.id === layer.id;
          const fxOpen = openFx[layer.id] ?? false;
          // The row runs wall to wall; its eye glyph starts on the dock's inset (docs/regions.md § property rows).
          const pad = `calc(var(--rdock-inset, 14px) - 3px + ${row.depth * 14}px)`;
          return (
            <div key={layer.id}>
              <div
                ref={(n) => void (n ? rowEls.current.set(layer.id, n) : rowEls.current.delete(layer.id))}
                role="treeitem"
                aria-selected={on}
                aria-level={row.depth + 1}
                aria-expanded={layer.children ? !layer.collapsed : undefined}
                aria-label={layer.name}
                tabIndex={on || (!selected.length && row === rows[0]) ? 0 : -1}
                data-layer={layer.id}
                onClick={(e) => !(e.target as HTMLElement).closest("button,input") && select(layer.id, e)}
                onDoubleClick={(e) => onRename && !(e.target as HTMLElement).closest("button") && setRenaming(layer.id)}
                onPointerDown={onRowPointerDown(row)}
                onPointerMove={onRowPointerMove(row)}
                onPointerUp={onRowPointerUp(row)}
                className={cn(
                  "focus-visible:ring-accent relative flex h-9 cursor-default items-center gap-1.5 pr-1.5 outline-none focus-visible:ring-1 focus-visible:ring-inset",
                  on ? "bg-accent-soft" : "hover:bg-panel-3",
                  drag?.id === layer.id && "opacity-50",
                  !layer.visible && "text-muted",
                )}
                style={{ paddingLeft: pad }}
              >
                {lineAbove && <span aria-hidden className="bg-accent absolute inset-x-0 top-0 h-0.5" />}
                {lineBelow && <span aria-hidden className="bg-accent absolute inset-x-0 bottom-0 h-0.5" />}
                <button
                  type="button"
                  aria-label={layer.visible ? t("hideLayer", { name: layer.name }) : t("showLayer", { name: layer.name })}
                  title={layer.visible ? t("hideLayer", { name: layer.name }) : t("showLayer", { name: layer.name })}
                  onClick={() => onVisibleChange(layer.id, !layer.visible)}
                  className="text-text-soft hover:text-text grid h-6 w-5 shrink-0 place-items-center"
                >
                  {layer.visible ? <KitIcon.Eye size={13} /> : <KitIcon.EyeOff size={13} />}
                </button>
                {layer.children ? (
                  <button
                    type="button"
                    aria-label={layer.collapsed ? t("expand", { name: layer.name }) : t("collapse", { name: layer.name })}
                    onClick={() => onCollapsedChange?.(layer.id, !layer.collapsed)}
                    className="text-muted grid h-6 w-3 shrink-0 place-items-center"
                  >
                    {layer.collapsed ? <KitIcon.ChevronRight size={11} /> : <KitIcon.ChevronDown size={11} />}
                  </button>
                ) : null}
                <span className="border-line bg-panel-2 grid h-[24px] w-[30px] shrink-0 place-items-center overflow-hidden rounded-[2px] border">
                  {layer.thumb ?? (layer.children ? <KitIcon.Folder size={13} /> : null)}
                </span>
                {layer.mask && (
                  <button
                    type="button"
                    data-mask-thumb=""
                    aria-pressed={!!layer.mask.targeted}
                    aria-label={t("layerMask", { name: layer.name })}
                    title={t("layerMask", { name: layer.name })}
                    onClick={(e) => onMaskClick?.(layer.id, e)}
                    className={cn(
                      "bg-panel-2 relative grid h-[24px] w-[30px] shrink-0 place-items-center overflow-hidden rounded-[2px] border",
                      layer.mask.targeted ? "border-accent ring-accent ring-1" : "border-line",
                    )}
                  >
                    {layer.mask.thumb}
                    {layer.mask.enabled === false && (
                      <span aria-hidden className="absolute inset-0 grid place-items-center text-bad">
                        <KitIcon.X size={14} />
                      </span>
                    )}
                  </button>
                )}
                <span className="flex min-w-0 flex-1 flex-col leading-tight">
                  {renaming === layer.id ? (
                    <input
                      autoFocus
                      defaultValue={layer.name}
                      aria-label={layer.name}
                      onFocus={(e) => e.currentTarget.select()}
                      onBlur={(e) => {
                        const v = e.currentTarget.value.trim();
                        setRenaming(null);
                        if (v && v !== layer.name) onRename?.(layer.id, v);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                        else if (e.key === "Escape") (e.currentTarget.value = layer.name, e.currentTarget.blur());
                        e.stopPropagation();
                      }}
                      className="border-accent text-text h-5 w-full rounded-sm border bg-transparent px-1 text-[12px] outline-none"
                    />
                  ) : (
                    <span className="truncate text-[12px]">{layer.name}</span>
                  )}
                  {layer.kindLabel && renaming !== layer.id && <span className="text-muted truncate text-[10.5px]">{layer.kindLabel}</span>}
                </span>
                {!!layer.effects?.length && (
                  <button
                    type="button"
                    aria-label={fxOpen ? t("hideEffects", { name: layer.name }) : t("showEffects", { name: layer.name })}
                    aria-expanded={fxOpen}
                    title={t("effects")}
                    onClick={() => setOpenFx((o) => ({ ...o, [layer.id]: !fxOpen }))}
                    className="text-text-soft hover:text-text grid h-6 w-6 shrink-0 place-items-center"
                  >
                    <KitIcon.Fx size={15} />
                  </button>
                )}
                {(layer.locked || onLockedChange) && (
                  <button
                    type="button"
                    aria-label={layer.locked ? t("unlockLayer", { name: layer.name }) : t("lockLayer", { name: layer.name })}
                    title={layer.locked ? t("unlockLayer", { name: layer.name }) : t("lockLayer", { name: layer.name })}
                    disabled={!onLockedChange}
                    onClick={() => onLockedChange?.(layer.id, !layer.locked)}
                    className={cn("grid h-6 w-5 shrink-0 place-items-center", layer.locked ? "text-text-soft" : "text-transparent hover:text-muted focus-visible:text-muted")}
                  >
                    <KitIcon.Lock size={12} />
                  </button>
                )}
                {onTarget && (
                  <button
                    type="button"
                    aria-label={on ? t("targetedLayer", { name: layer.name }) : t("targetLayer", { name: layer.name })}
                    title={on ? t("targetedLayer", { name: layer.name }) : t("targetLayer", { name: layer.name })}
                    aria-pressed={on}
                    data-target={layer.id}
                    onClick={() => onTarget(layer.id)}
                    className="text-text-soft hover:text-text grid h-6 w-5 shrink-0 place-items-center"
                  >
                    <svg viewBox="0 0 12 12" width={12} height={12} aria-hidden>
                      <circle cx="6" cy="6" r="4" fill={layer.appearance ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.1} />
                      {on && <circle cx="6" cy="6" r="5.5" fill="none" stroke="currentColor" strokeWidth={0.9} />}
                    </svg>
                  </button>
                )}
              </div>
              {fxOpen &&
                layer.effects?.map((fx) => (
                  <div key={fx.id} role="treeitem" aria-level={row.depth + 2} aria-selected={false} aria-label={fx.name} data-effect={fx.id} className={cn("flex h-7 items-center gap-1.5 pr-1.5", !fx.visible && "text-muted")} style={{ paddingLeft: pad }}>
                    <button
                      type="button"
                      aria-label={fx.visible ? t("hideLayer", { name: fx.name }) : t("showLayer", { name: fx.name })}
                      onClick={() => onEffectVisibleChange?.(layer.id, fx.id, !fx.visible)}
                      disabled={!onEffectVisibleChange}
                      className="text-text-soft hover:text-text grid h-6 w-5 shrink-0 place-items-center"
                    >
                      {fx.visible ? <KitIcon.Eye size={12} /> : <KitIcon.EyeOff size={12} />}
                    </button>
                    <span className="w-[30px] shrink-0" />
                    <span className="truncate text-[11.5px]">{fx.name}</span>
                  </div>
                ))}
            </div>
          );
        })}
      </div>
      <footer className="border-line flex h-8 shrink-0 items-center gap-0.5 border-t pl-[var(--rdock-inset,14px)] pr-1">
        <span className="text-muted flex-1 font-mono text-[10.5px] tabular-nums">{countLabel ?? t("layerCount", { count })}</span>
        {actions?.map((a) => a.items ? (
          <IconMenu key={a.id} label={a.label} items={a.items} disabled={a.disabled} data-action={a.id}>
            {a.icon}
          </IconMenu>
        ) : (
          <button
            key={a.id}
            type="button"
            data-action={a.id}
            aria-label={a.label}
            title={a.label}
            disabled={a.disabled}
            onClick={a.run}
            className="text-text-soft hover:bg-panel-3 hover:text-text grid h-6 w-6 place-items-center rounded-sm disabled:opacity-30"
          >
            {a.icon}
          </button>
        ))}
      </footer>
    </div>
  );
}

/** The usual foot actions' icons, for an app that has those actions. */
export const LayerActionIcon = { New: KitIcon.Plus, Group: KitIcon.Folder, Mask: KitIcon.Mask, Delete: KitIcon.Trash };
