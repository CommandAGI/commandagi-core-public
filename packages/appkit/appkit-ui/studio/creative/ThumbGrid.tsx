"use client";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../../messages";
import { KitIcon } from "./icons";
import type { QuickAction } from "./Inspector";

export interface Thumb {
  id: string;
  /** The caption under the card ("3", "IMG_0412"). */
  label: string;
  thumb: ReactNode;
  /** Something small at the card's corner (a rotation, a comment count). */
  badge?: ReactNode;
}

type Mods = { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean };

/** Selection over an ordered list: click one, Shift ranges from the anchor, Ctrl/⌘ toggles. */
function useOrderedSelection(ids: readonly string[], selected: readonly string[], onSelect: (ids: string[]) => void) {
  const anchor = useRef<string | null>(null);
  return (id: string, e: Mods) => {
    if (e.shiftKey && anchor.current && ids.includes(anchor.current)) {
      const a = ids.indexOf(anchor.current), b = ids.indexOf(id);
      return onSelect(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
    }
    anchor.current = id;
    if (e.metaKey || e.ctrlKey) return onSelect(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    onSelect([id]);
  };
}

/**
 * A grid of page or image cards (printcraft's Organize pages): click, Shift and Ctrl to select, arrows to move, Ctrl+A
 * for all, drag to move the selected cards, Enter or double-click to open one. A selection bar above the grid says
 * how many are selected ("3 pages selected", `selectionLabel`) with the actions that fit them.
 */
export function ThumbGrid({
  items,
  selected,
  onSelect,
  onMove,
  onOpen,
  actions,
  selectionLabel,
  size = 132,
  label,
}: {
  items: readonly Thumb[];
  selected: readonly string[];
  onSelect: (ids: string[]) => void;
  /** Move these cards so the first lands at `index` (in the order before the move). */
  onMove?: (ids: string[], index: number) => void;
  onOpen?: (id: string) => void;
  actions?: readonly QuickAction[];
  selectionLabel?: (count: number) => string;
  /** The card width in px. */
  size?: number;
  label?: string;
}) {
  const t = useTranslations("editors.kit.creative");
  const ids = items.map((x) => x.id);
  const select = useOrderedSelection(ids, selected, onSelect);
  const grid = useRef<HTMLDivElement | null>(null);
  const cards = useRef(new Map<string, HTMLElement>());
  const [focus, setFocus] = useState<string | null>(null);
  const press = useRef<{ id: string; x: number; y: number; pointer: number; moved: boolean } | null>(null);
  const [drop, setDrop] = useState<number | null>(null);

  useEffect(() => {
    if (focus && !ids.includes(focus)) setFocus(null);
  }, [ids, focus]);

  const columns = () => {
    const el = grid.current;
    if (!el || items.length < 2) return 1;
    const tops = [...cards.current.values()].map((n) => n.offsetTop);
    return Math.max(1, tops.filter((y) => y === tops[0]).length);
  };
  const indexAt = (x: number, y: number) => {
    let best = items.length, bestD = Infinity;
    items.forEach((it, i) => {
      const r = cards.current.get(it.id)?.getBoundingClientRect();
      if (!r) return;
      const cy = r.top + r.height / 2;
      if (Math.abs(y - cy) > r.height) return;
      const left = Math.abs(x - r.left), right = Math.abs(x - r.right);
      if (left < bestD) (bestD = left, best = i);
      if (right < bestD) (bestD = right, best = i + 1);
    });
    return best;
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const id = focus ?? selected[0] ?? ids[0];
    if (!id) return;
    const at = ids.indexOf(id);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") return (e.preventDefault(), onSelect([...ids]));
    if (e.key === "Escape") return onSelect([]);
    if (e.key === "Enter" && onOpen) return (e.preventDefault(), onOpen(id));
    if (e.key === " ") return (e.preventDefault(), select(id, { shiftKey: false, metaKey: true, ctrlKey: true }));
    const dir = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns(), ArrowUp: -columns(), Home: -at, End: ids.length - 1 - at }[e.key];
    if (dir === undefined) return;
    e.preventDefault();
    const next = ids[Math.min(ids.length - 1, Math.max(0, at + dir))]!;
    setFocus(next);
    cards.current.get(next)?.focus();
    if (e.altKey && onMove && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const moving = selected.includes(id) ? selected.filter((x) => ids.includes(x)) : [id];
      return onMove(moving, Math.max(0, Math.min(ids.length, at + (dir > 0 ? 2 : -1))));
    }
    select(next, { shiftKey: e.shiftKey, metaKey: e.ctrlKey || e.metaKey, ctrlKey: false });
  };

  const down = (id: string) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    press.current = { id, x: e.clientX, y: e.clientY, pointer: e.pointerId, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p || p.pointer !== e.pointerId || !onMove) return;
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5) return;
    p.moved = true;
    setDrop(indexAt(e.clientX, e.clientY));
  };
  const up = (id: string) => (e: PointerEvent<HTMLElement>) => {
    const p = press.current;
    press.current = null;
    if (!p || p.pointer !== e.pointerId) return;
    if (p.moved && onMove && drop !== null) {
      const moving = selected.includes(id) ? ids.filter((x) => selected.includes(x)) : [id];
      if (!selected.includes(id)) onSelect([id]);
      onMove(moving, drop);
    } else if (!p.moved) select(id, e);
    setDrop(null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-thumb-grid="">
      {selected.length > 0 && (
        <div role="toolbar" aria-label={selectionLabel?.(selected.length) ?? t("selected", { count: selected.length })} className="border-line bg-panel flex h-9 shrink-0 items-center gap-1 border-b px-3 text-[12px]" data-selection-bar="">
          <span className="text-text mr-2 font-medium">{selectionLabel?.(selected.length) ?? t("selected", { count: selected.length })}</span>
          {actions?.map((a) => (
            <button key={a.id} type="button" data-action={a.id} disabled={a.disabled} onClick={a.run} title={a.label} aria-label={a.label} className="text-text-soft hover:bg-panel-3 hover:text-text inline-flex h-7 items-center gap-1.5 rounded-sm px-2 text-[11.5px] disabled:opacity-40">
              {/* The glyph alone: its words are its name and its tooltip (docs/regions.md § toolbars are icons). */}
              {a.icon ?? a.label}
            </button>
          ))}
          <button type="button" onClick={() => onSelect([])} aria-label={t("clearSelection")} title={t("clearSelection")} className="text-muted hover:text-text ml-auto grid h-7 w-7 place-items-center">
            <KitIcon.X size={12} />
          </button>
        </div>
      )}
      <div
        ref={grid}
        role="listbox"
        aria-label={label}
        aria-multiselectable="true"
        onKeyDown={onKey}
        className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4"
        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size}px, 1fr))` }}
      >
        {items.map((it, i) => {
          const on = selected.includes(it.id);
          return (
            <div
              key={it.id}
              ref={(n) => void (n ? cards.current.set(it.id, n) : cards.current.delete(it.id))}
              role="option"
              aria-selected={on}
              aria-label={it.label}
              tabIndex={(focus ?? selected[0] ?? ids[0]) === it.id ? 0 : -1}
              data-thumb={it.id}
              onFocus={() => setFocus(it.id)}
              onPointerDown={down(it.id)}
              onPointerMove={move}
              onPointerUp={up(it.id)}
              onDoubleClick={() => onOpen?.(it.id)}
              className="group relative flex cursor-default flex-col items-center gap-1.5 outline-none"
            >
              {drop === i && <span aria-hidden className="bg-accent absolute -left-2.5 bottom-6 top-0 w-0.5" />}
              {drop === items.length && i === items.length - 1 && <span aria-hidden className="bg-accent absolute -right-2.5 bottom-6 top-0 w-0.5" />}
              <span
                className={cn(
                  "bg-panel-2 relative grid w-full place-items-center overflow-hidden rounded-sm border transition-shadow",
                  on ? "border-accent shadow-[0_0_0_2px_var(--accent)]" : "border-line group-hover:border-line-strong",
                  "group-focus-visible:shadow-[0_0_0_2px_var(--accent)]",
                )}
              >
                {it.thumb}
                {it.badge && <span className="bg-panel/90 text-text-soft absolute right-1 top-1 rounded-sm px-1 font-mono text-[10px]">{it.badge}</span>}
              </span>
              <span className={cn("font-mono text-[11px] tabular-nums", on ? "text-text" : "text-muted")}>{it.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface FilmFrame extends Thumb {
  /** 0–5. */
  rating?: number;
  flag?: "pick" | "reject" | null;
}

/**
 * lightcraft's filmstrip: one row of frames at the foot, the active one ringed. ←/→ move, 0–5 rate, P picks, X
 * rejects, U clears the flag (Lightroom's keys), when the strip has the keyboard.
 */
export function Filmstrip({
  items,
  active,
  onActivate,
  onRate,
  onFlag,
  height = 72,
  label,
}: {
  items: readonly FilmFrame[];
  active: string | null;
  onActivate: (id: string) => void;
  onRate?: (id: string, rating: number) => void;
  onFlag?: (id: string, flag: "pick" | "reject" | null) => void;
  height?: number;
  label?: string;
}) {
  const t = useTranslations("editors.kit.creative");
  const els = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (active) els.current.get(active)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = items.findIndex((x) => x.id === active);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const next = items[Math.min(items.length - 1, Math.max(0, at + (e.key === "ArrowRight" ? 1 : -1)))];
      if (next) (onActivate(next.id), els.current.get(next.id)?.focus());
      return;
    }
    if (!active) return;
    if (/^[0-5]$/.test(e.key) && onRate) return (e.preventDefault(), onRate(active, Number(e.key)));
    const flag = { p: "pick", x: "reject", u: null }[e.key.toLowerCase()] as "pick" | "reject" | null | undefined;
    if (flag !== undefined && onFlag) (e.preventDefault(), onFlag(active, flag));
  };
  return (
    <div role="listbox" aria-label={label} aria-orientation="horizontal" onKeyDown={onKey} className="border-line bg-panel flex shrink-0 items-center gap-1.5 overflow-x-auto border-t px-2" style={{ height: height + 22 }} data-filmstrip="">
      {items.map((it) => {
        const on = it.id === active;
        return (
          <div
            key={it.id}
            ref={(n) => void (n ? els.current.set(it.id, n) : els.current.delete(it.id))}
            role="option"
            aria-selected={on}
            aria-label={it.label}
            tabIndex={on || (!active && it === items[0]) ? 0 : -1}
            data-frame={it.id}
            onClick={() => onActivate(it.id)}
            className={cn("relative flex shrink-0 cursor-default flex-col items-center gap-0.5 rounded-sm p-0.5 outline-none", it.flag === "reject" && "opacity-40")}
          >
            <span className={cn("bg-panel-2 grid place-items-center overflow-hidden rounded-[2px] border", on ? "border-accent shadow-[0_0_0_1px_var(--accent)]" : "border-line")} style={{ height, width: Math.round(height * 1.5) }}>
              {it.thumb}
            </span>
            <span className="text-muted flex h-3 items-center gap-1 text-[9.5px]">
              {it.flag === "pick" && (
                <span title={t("flagged")}>
                  <KitIcon.Flag size={9} />
                  <span className="sr-only">{t("flagged")}</span>
                </span>
              )}
              {it.flag === "reject" && (
                <span title={t("rejected")}>
                  <KitIcon.X size={9} />
                  <span className="sr-only">{t("rejected")}</span>
                </span>
              )}
              {!!it.rating && (
                <span aria-label={t("rating", { count: it.rating })} className="flex">
                  {Array.from({ length: it.rating }, (_, i) => (
                    <KitIcon.Star key={i} size={8} filled />
                  ))}
                </span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
