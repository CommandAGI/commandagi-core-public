"use client";

/**
 * THE TOOL RIBBON — the dense, grouped tool row a real editor grows.
 *
 * 3D's modelling ribbon, its sketch ribbon, EDA's board row and its schematic row are the same object:
 * named groups of small icon tiles, each tile a glyph with a caption under it, sitting in the FocusFrame
 * tool row. They arrived as two independent stylesheets inside two editor packages and drifted apart by
 * every number that could drift — 44x42 tiles against 30x34, captions at 6.5px against 7.5px, group
 * names UNDER the tiles in one and LEADING them in the other — so tuning one meant re-typing the result
 * into the other by hand, and nobody did.
 *
 * The measurements live in `packages/appkit/ui/src/styles/tokens.css` under `.cagi-ribbon*`, next to the other
 * cross-surface shapes (`.cagi-glass`, `.cagi-stage-inset`, `.cagi-pane-grid`) and loaded globally with
 * them. Read the block there for WHY the numbers are what they are — that comment is the design, this
 * file is the markup that wears it.
 *
 * ## Ported engines need no call-site change to get the look
 *
 * `RibbonGroup` styles its own `button` children (and a button one level down, which is what a popover
 * trigger wrapped in its positioning div looks like), plus a `<label>` holding a select — so an engine
 * whose toolbar predates this component gets the shape by swapping two container elements, not by
 * touching forty buttons. {@link RibbonButton} and {@link RibbonField} are for new code, and for code
 * being cleaned up as it is touched.
 *
 * A popover's ITEMS — two levels down — are deliberately NOT matched. They are rows of text, and the
 * previous per-editor rule was specific enough to reach them and render every open menu as a column of
 * 42px uppercase tiles.
 */

import {
  Children,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { Icons, cn } from "@commandagi/ui";
import { useTranslations } from "../messages";

/**
 * The tool ROW. Drop it in FocusFrame's `toolbar` slot.
 *
 * `overflow` is a real trade, so it is stated rather than defaulted silently: `"wrap"` shows every tool
 * and may grow to several rows; `"scroll"` is exactly one row tall and hides its tail behind a
 * horizontal scroll; `"menu"` is one row tall and puts the children that do not fit behind a "More tools"
 * button at its end, as a CAD toolbar does. 3D wraps, because a modelling ribbon you have to scroll is one
 * you stop reaching into; EDA's dense row uses the menu.
 *
 * With `"menu"` each child of the row must draw one element (a group or a separator): the row measures them,
 * hides the ones past its width and draws the same children again in the menu.
 */
export function Ribbon({
  children,
  tone = "brutal",
  overflow = "wrap",
  className,
}: {
  children: ReactNode;
  /**
   * WHICH FAMILY OF EDITOR THIS IS, and it is not decoration.
   *
   * `brutal` — a TECHNICAL editor (3D, the video studio, the image editor): fifty-odd named
   * operations that must all be reachable and identifiable, so a dense square grid with a caption on
   * every tile.
   * `dense` — a CAD editor whose tools are known by their glyph (EDA): icon-only tiles with the name and the
   * shortcut in the tooltip, groups divided by hairlines instead of names. The caption stays in the DOM as
   * the tile's name.
   * `friendly` — a CREATIVE editor (Draw, Decks): a dozen tools the user already knows by their glyph,
   * on a surface that should feel like paper, so rounded and roomier with an accent fill on the
   * selected tool.
   */
  tone?: "brutal" | "dense" | "friendly";
  overflow?: "wrap" | "scroll" | "menu";
  className?: string;
}) {
  const t = useTranslations("editors.kit.regions.panelActionsBar");
  const row = useRef<HTMLDivElement>(null);
  const items = Children.toArray(children);
  // The index of the first child that does not fit; items.length when all fit.
  const [cut, setCut] = useState(items.length);
  const [open, setOpen] = useState(false);
  const measure = useCallback(() => {
    const el = row.current;
    if (!el || overflow !== "menu") return;
    const kids = [...el.children].filter((k) => !k.hasAttribute("data-ribbon-more"));
    for (const k of kids) k.classList.remove("cagi-ribbon-overflowed");
    let next = kids.length;
    const left = el.getBoundingClientRect().left;
    const rights = kids.map((k) => k.getBoundingClientRect().right - left);
    if (rights.length && rights[rights.length - 1]! > el.clientWidth + 0.5) {
      const more = el.querySelector<HTMLElement>("[data-ribbon-more] > button")?.offsetWidth || 30;
      next = Math.max(
        0,
        rights.findIndex((r) => r > el.clientWidth - more),
      );
    }
    for (const k of kids.slice(next)) k.classList.add("cagi-ribbon-overflowed");
    setCut(next);
  }, [overflow]);
  // A child that came or went moves the cut before the row is painted; a row or a child that changed size moves it
  // after (the observer). Not on every render: a board editor renders on each pointer move.
  const signature = items.map((item) => (item as { key?: unknown }).key).join("|");
  useLayoutEffect(measure, [measure, signature]);
  useEffect(() => {
    const el = row.current;
    if (!el || overflow !== "menu") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(el);
    for (const kid of el.children) observer.observe(kid);
    return () => observer.disconnect();
  }, [measure, overflow, signature]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (!(event.target instanceof Node) || !row.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const hidden = overflow === "menu" ? items.slice(cut) : [];
  return (
    <div
      ref={row}
      className={cn(
        "cagi-ribbon",
        tone === "friendly"
          ? "cagi-ribbon-friendly"
          : tone === "dense"
            ? "cagi-ribbon-brutal cagi-ribbon-dense"
            : "cagi-ribbon-brutal",
        overflow === "scroll"
          ? "cagi-ribbon-scroll"
          : overflow === "menu"
            ? "cagi-ribbon-menu"
            : "cagi-ribbon-wrap",
        className,
      )}
    >
      {items}
      {overflow === "menu" && (
        <div data-ribbon-more="" className="cagi-ribbon-more" hidden={hidden.length === 0}>
          <button
            type="button"
            className="cagi-ribbon-tile"
            aria-label={t("moreTools")}
            title={t("moreTools")}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <Icons.More />
          </button>
          {/* Hidden, not unmounted, while closed: a tool in it may own an open OpPanel, whose form must
              outlive the menu. */}
          {hidden.length > 0 && (
            <div
              role="group"
              aria-label={t("moreTools")}
              className="cagi-ribbon-overflow"
              hidden={!open}
              // A tool chosen in the menu closes it; a field in it stays open while it is used.
              onClick={(event) => {
                if ((event.target as Element).closest("button")) setOpen(false);
              }}
            >
              {hidden}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * One named group of tools. The name LEADS the tiles — see the tokens.css block for why that is worth a
 * paragraph. Omit `label` for a group that is only a cluster (a mode's two extra buttons); reach for
 * {@link RibbonSeparator} when a ribbon of unnamed groups needs the boundary drawn. In the dense tone the
 * name is the group's accessible name and a hairline draws the boundary.
 */
export function RibbonGroup({
  label,
  children,
  className,
}: {
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("cagi-ribbon-group", className)} role="group" aria-label={label}>
      {label && (
        <span className="cagi-ribbon-label" aria-hidden>
          {label}
        </span>
      )}
      {children}
    </div>
  );
}

/**
 * One tool TILE: a glyph with a small-caps caption under it (in the dense tone the caption is the tile's name and
 * is not drawn). `active` is the pressed/selected state. `shortcut` is shown in the tooltip ("Track (X)") and
 * announced as the tile's key shortcut; `hint` is a longer tooltip than the name.
 */
export function RibbonButton({
  icon,
  label,
  active,
  shortcut,
  hint,
  className,
  ...props
}: {
  icon: ReactNode;
  /** The caption. Authored capitalised — the tile renders it in small-caps. Omit for a glyph-only tile. */
  label?: string;
  active?: boolean;
  /** The key that chooses this tool, as a person types it ("X", "Ctrl+Z"). */
  shortcut?: string;
  hint?: string;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const name = hint ?? label;
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      title={name && shortcut ? `${name} (${shortcut})` : name}
      className={cn("cagi-ribbon-tile", active && "active", className)}
      {...props}
    >
      {icon}
      {label && <span>{label}</span>}
    </button>
  );
}

/** A labelled control in the row — a layer picker, a grid size, a search box. */
export function RibbonField({
  label,
  children,
  className,
  title,
}: {
  label: string;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <label className={cn("cagi-ribbon-field", className)} title={title}>
      {label}
      {children}
    </label>
  );
}

/** A hairline between groups. For a ribbon whose groups are unnamed — a named group needs no rule. */
export function RibbonSeparator({ className }: { className?: string }) {
  return <span aria-hidden className={cn("cagi-ribbon-sep", className)} />;
}
