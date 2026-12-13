"use client";
import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "../cn";
import { Icons } from "./icons";
import {
  computeFlyoutPlacement,
  computeMenuPlacement,
  prefersOverlaySubmenus,
  sameBox,
  DEFAULT_MENU_WIDTH,
  FIT_SLACK,
  type AnchorGeometry,
  type MenuBox,
} from "./menuPlacement";

/**
 * The one shared entry in every menu / dropdown / context menu. A superset of the historical
 * `DropMenuItem` (label / icon / tone / disabled / checked / children / onSelect) plus two
 * non-interactive layout rows — `separator` (a hairline) and `heading` (a muted section label) —
 * so a single item list can describe sectioned menus too.
 */
export interface MenuItem {
  label: string;
  icon?: React.ReactNode;
  /** "danger" renders in the destructive tone (Delete, Disconnect-and-wipe, …). */
  tone?: "default" | "danger";
  disabled?: boolean;
  /**
   * A trailing check (the active/checked state). When set (either `true` or `false`), the row is a
   * checkable item — it renders `role="menuitemcheckbox"` with `aria-checked` for screen readers.
   */
  checked?: boolean;
  /**
   * Whether selecting this row closes the menu. Defaults to `true` (the historical behavior — every
   * pick dismisses). Set `false` for multi-select toggles (e.g. filter checkboxes) that should stay
   * open so several can be flipped in one visit; the list re-renders with the live `checked` state.
   * Terminal actions (a "Clear" / single-select pick) leave it at the default so they still close.
   */
  closeOnSelect?: boolean;
  /**
   * Nested items — renders this row as a submenu. It opens as its own floating panel beside the
   * parent (or, on a phone, covering it); see {@link Menu}. Nests to any depth.
   *
   * An EMPTY array is meaningful and is not the same as omitting the field: the row still opens, and
   * the panel says `emptySubmenuLabel` ("No projects yet"). Omit `children` for an ordinary row.
   */
  children?: MenuItem[];
  /** Trailing content after the label (before the checked/submenu affordance) — e.g. a status `Dot`.
   *  Purely presentational; doesn't affect click/keyboard behavior. */
  trailing?: React.ReactNode;
  /** Omitted when the row only opens a submenu (or is a separator/heading). */
  onSelect?: () => void;
  /** Render this entry as a hairline separator. `label` is ignored (used only as a React key). */
  separator?: boolean;
  /** Render this entry as a non-interactive section heading (small, muted, uppercase). */
  heading?: string;
  /** A fully-custom row (e.g. a zoom slider / segmented control). When set, the row is rendered as-is
   *  inside the menu's padding and everything else (icon/onSelect/checked/children) is ignored; `label`
   *  is only its React key. Arrow-key navigation skips it (it holds no `role="menuitem"`). */
  render?: React.ReactNode;
}

/**
 * Where a Menu is pinned. Either to a live trigger element (the three-dot ellipsis / a filter
 * button — the rect is re-read on every reflow so the menu tracks the trigger through scroll), or to
 * a fixed cursor point (right-click context menus). `align` biases the horizontal edge the menu
 * grows from; for a point it defaults to auto (flip toward whichever side has room).
 */
export type MenuAnchor =
  | { kind: "element"; el: HTMLElement | null; align?: "left" | "right" }
  | { kind: "point"; x: number; y: number; align?: "left" | "right" };

const SCROLL_ZONE = 26; // hover-to-scroll edge affordance height
const SCROLL_SPEED = 7; // px per animation frame while hovering a scroll edge
/** How long a mouse must rest on a submenu row before it opens. */
const HOVER_OPEN_MS = 110;
/**
 * How long a mouse must rest on a DIFFERENT row before the open submenu is swapped or dismissed. It
 * is longer than {@link HOVER_OPEN_MS} on purpose: the diagonal trip from a parent row across to its
 * flyout passes over the rows underneath, and a symmetric delay would slam the panel shut halfway.
 */
const HOVER_SWITCH_MS = 320;

/**
 * What ONE panel is pinned to. The root panel takes the caller's {@link MenuAnchor}; a flyout submenu
 * is placed against BOTH its parent row (vertical) and its parent panel's edges (horizontal) — see
 * `computeFlyoutPlacement`.
 */
type PanelAnchor =
  | { kind: "root"; anchor: MenuAnchor }
  | { kind: "flyout"; row: HTMLElement | null; panel: HTMLElement | null };

const panelAnchorReady = (spec: PanelAnchor): boolean =>
  spec.kind === "flyout"
    ? spec.row !== null && spec.panel !== null
    : spec.anchor.kind === "point" || spec.anchor.el !== null;

/** Read the live geometry and hand it to the pure placement maths. Null while the anchor isn't ready. */
function placeFor(spec: PanelAnchor, width: number, naturalHeight: number): MenuBox | null {
  if (typeof window === "undefined") return null;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  if (spec.kind === "flyout") {
    if (!spec.row || !spec.panel) return null;
    return computeFlyoutPlacement(
      spec.row.getBoundingClientRect(),
      spec.panel.getBoundingClientRect(),
      width,
      naturalHeight,
      viewport,
    );
  }
  const a = spec.anchor;
  let geo: AnchorGeometry;
  if (a.kind === "element") {
    if (!a.el) return null;
    geo = { kind: "element", rect: a.el.getBoundingClientRect(), align: a.align };
  } else {
    geo = { kind: "point", x: a.x, y: a.y, align: a.align };
  }
  return computeMenuPlacement(geo, width, naturalHeight, viewport);
}

/** Live "the pointer is a mouse" — hover-to-open is a mouse affordance and nothing else. */
function usePointerFine(): boolean {
  const [fine, setFine] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(pointer: fine)");
    const sync = () => setFine(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return fine;
}

/** Live "a submenu should cover its parent instead of flying out beside it" — the phone case. */
function useOverlaySubmenus(): boolean {
  const [overlay, setOverlay] = React.useState(false);
  React.useEffect(() => {
    const sync = () => setOverlay(prefersOverlaySubmenus(window.innerWidth));
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  return overlay;
}

interface PanelProps {
  anchorSpec: PanelAnchor;
  /** The anchor a phone-mode submenu re-uses, so every level of the stack lands in the same place. */
  rootAnchor: MenuAnchor;
  items: MenuItem[];
  columns?: MenuItem[][];
  width: number;
  emptySubmenuLabel: React.ReactNode;
  className?: string;
  depth: number;
  overlay: boolean;
  hoverOpens: boolean;
  /** Overlay mode only: the row that opened this panel, drawn as an iOS-style back control. */
  back?: { label: string; onBack: () => void };
  /** A submenu's accessible name — the parent row's own (already translated) label. */
  ariaLabel?: string;
  /** Focus the first row on mount — set when the panel was opened from the keyboard. */
  autoFocus: boolean;
  /** Dismiss the whole menu (an item was picked, or the backdrop was clicked). */
  onCloseAll: () => void;
  /** Dismiss THIS level only — Escape / ArrowLeft / the back control. At the root this is `onCloseAll`. */
  onCloseSelf: () => void;
}

/**
 * ONE floating panel. Places itself edge-aware, scrolls with native-OS hover-to-scroll edges when the
 * viewport can't hold it, owns its own keyboard navigation — and renders the NEXT panel when one of
 * its rows has `children`. That recursion is the whole submenu mechanism: there is no inline nested
 * block and no second code path for "the deep one".
 */
function MenuPanel({
  anchorSpec,
  rootAnchor,
  items,
  columns,
  width,
  emptySubmenuLabel,
  className,
  depth,
  overlay,
  hoverOpens,
  back,
  ariaLabel,
  autoFocus,
  onCloseAll,
  onCloseSelf,
}: PanelProps) {
  // Columns, when the caller asked for them. `width` is one column; the frame is the sum plus a 1px
  // divider between each pair, so the placement maths below is unchanged — it is still handed a width.
  const cols = columns && columns.length > 0 ? columns : null;
  const frameWidth = cols ? width * cols.length + (cols.length - 1) : width;
  // How many rows the tallest column has — the honest signal for "the content height moved" when the
  // measured scroller is only one of several. Same reasoning as the `items` note below.
  const rowCount = cols ? Math.max(...cols.map((c) => c.length)) : items.length;
  const flat = cols ? cols.flat() : items;

  const [openLabel, setOpenLabel] = React.useState<string | null>(null);
  const [openedByKey, setOpenedByKey] = React.useState(false);
  const [placed, setPlaced] = React.useState<MenuBox | null>(null);
  const [canUp, setCanUp] = React.useState(false);
  const [canDown, setCanDown] = React.useState(false);

  const frameRef = React.useRef<HTMLDivElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const naturalRef = React.useRef(0);
  const rowRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const openLabelRef = React.useRef<string | null>(null);
  openLabelRef.current = openLabel;

  const openItem = openLabel === null ? null : (flat.find((i) => i.label === openLabel) ?? null);
  // On a phone the child COVERS this panel, so this one stops rendering entirely while it is open.
  const covered = overlay && openItem !== null;

  // Keep the latest anchor readable from listeners without re-subscribing every render.
  const specRef = React.useRef(anchorSpec);
  specRef.current = anchorSpec;
  const anchorSig =
    anchorSpec.kind === "flyout"
      ? anchorSpec.row
      : anchorSpec.anchor.kind === "element"
        ? anchorSpec.anchor.el
        : `${anchorSpec.anchor.x},${anchorSpec.anchor.y}`;

  const refreshScrollFlags = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanUp(el.scrollTop > FIT_SLACK);
    setCanDown(el.scrollTop + el.clientHeight < el.scrollHeight - FIT_SLACK);
  }, []);

  /** Compute + commit the placement, writing state ONLY when the box actually moved.
   *
   *  The panel re-places itself from a LAYOUT effect, and a layout effect's `setState` re-renders
   *  synchronously inside the same commit. So the write must be a genuine no-op when the answer has not
   *  changed — otherwise every ambient re-render of the menu's host (a live readout in a toolbar, a busy
   *  shell context) turns into a nested update, and at 50 of them React aborts the whole tree with
   *  "Maximum update depth exceeded" (error #185). That is not hypothetical: it is exactly how opening
   *  the bottom pane's overflow menu on a narrow viewport blanked the video editor.
   *
   *  Comparing the four numbers is the right guard rather than memoising the caller's `items`, because
   *  the placement is a function of the MEASURED box, not of who asked for it. */
  const place = React.useCallback((w: number) => {
    setPlaced((prev) => {
      const next = placeFor(specRef.current, w, naturalRef.current);
      if (next === null) return prev;
      return sameBox(prev, next) ? prev : next;
    });
  }, []);

  // Measure the natural (unconstrained) content height, then place edge-aware. Runs before paint
  // (useLayoutEffect) so the panel never flashes at the wrong spot. Re-runs when a submenu opens
  // (this panel's own height is unchanged, but a phone-mode return remounts the frame) or the anchor
  // moves.
  React.useLayoutEffect(() => {
    if (covered) return;
    const measure = () => {
      const el = scrollRef.current;
      if (!el || !panelAnchorReady(specRef.current)) return;
      // scrollHeight is the natural content height even while a maxHeight cap is applied — but the
      // cap lands on the FRAME, whose border box is taller than the scroller's content box. Add that
      // chrome (borders, the back row) back in, or every menu is asked to fit its content into fewer
      // pixels than it needs and scrolls when it plainly fits.
      const frame = frameRef.current;
      const chrome = frame ? frame.offsetHeight - el.clientHeight : 0;
      naturalRef.current = el.scrollHeight + chrome;
      place(frameWidth);
      // Flags depend on the freshly-applied cap — read them on the next frame.
      requestAnimationFrame(refreshScrollFlags);
    };
    measure();
    const onReflow = () => {
      if (!panelAnchorReady(specRef.current)) return;
      place(frameWidth);
      requestAnimationFrame(refreshScrollFlags);
    };
    window.addEventListener("resize", onReflow);
    window.addEventListener("scroll", onReflow, true);
    // A row that CHANGES HEIGHT after the first measure (a group that opens, a control that lays out, a
    // font that lands) moved the natural height without moving the row count, and the panel stayed capped
    // at the smaller number — the Files home's view options opened 100px short with "Filter by type"
    // behind a scroll. Watch the rows themselves; the write is still a no-op when nothing moved.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (ro && scrollRef.current) for (const child of Array.from(scrollRef.current.children)) ro.observe(child);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", onReflow);
      window.removeEventListener("scroll", onReflow, true);
    };
    // `items` is deliberately NOT a dependency. Callers build their item list inline, so the array is a
    // new object on every render of the host — listing it here re-ran this layout effect on every
    // ambient re-render, which is what made the placement write a nested update. What actually needs a
    // re-measure is a change in CONTENT HEIGHT, and the row count is the only part of `items` that moves
    // it; the effect re-measures from the live DOM anyway, so the count is the honest signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [covered, anchorSig, rowCount, frameWidth, place, refreshScrollFlags]);

  // ── row nodes + focus ─────────────────────────────────────────────────────────────────────────
  const rowNodes = React.useCallback(
    () =>
      Array.from(
        frameRef.current?.querySelectorAll<HTMLButtonElement>(
          '[role="menuitem"]:not(:disabled),[role="menuitemcheckbox"]:not(:disabled)',
        ) ?? [],
      ),
    [],
  );

  const focusedOnce = React.useRef(false);
  React.useEffect(() => {
    if (!autoFocus || focusedOnce.current || placed === null) return;
    focusedOnce.current = true;
    // Skip the phone back control: opening a submenu should land on its FIRST CHOICE, not on the way
    // out of it.
    rowNodes()[back ? 1 : 0]?.focus();
  }, [autoFocus, placed, rowNodes, back]);

  /**
   * Close the open child. `restoreFocus` puts the caret back on the row that opened it — right for
   * Escape / ArrowLeft / the back control, and WRONG when focus has already moved on (walking past a
   * sibling with ArrowDown), where it would yank the caret backwards.
   */
  const closeChild = React.useCallback((restoreFocus = true) => {
    const cur = openLabelRef.current;
    setOpenLabel(null);
    setOpenedByKey(false);
    if (restoreFocus && cur !== null)
      requestAnimationFrame(() => rowRefs.current.get(cur)?.focus());
  }, []);
  /** The child's "close me" — always restores focus, and never leaks the event object as an argument. */
  const closeChildAndFocus = React.useCallback(() => closeChild(true), [closeChild]);

  // Escape closes ONE level, and only the deepest open panel listens — a panel with a child defers to
  // it, so a stack of three unwinds one keystroke at a time instead of all at once.
  React.useEffect(() => {
    if (openLabel !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCloseSelf();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openLabel, onCloseSelf]);

  // ── hover-to-open, with intent ────────────────────────────────────────────────────────────────
  const hoverTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const hoverIntent = (label: string | null) => {
    if (!hoverOpens) return;
    clearTimeout(hoverTimer.current);
    if (label === openLabelRef.current) return;
    hoverTimer.current = setTimeout(
      () => {
        setOpenLabel(label);
        setOpenedByKey(false);
      },
      openLabelRef.current === null ? HOVER_OPEN_MS : HOVER_SWITCH_MS,
    );
  };

  // ── hover-to-scroll ───────────────────────────────────────────────────────────────────────────
  const hoverDir = React.useRef(0);
  const rafRef = React.useRef(0);
  const step = React.useCallback(() => {
    const el = scrollRef.current;
    if (el && hoverDir.current) {
      el.scrollTop += hoverDir.current * SCROLL_SPEED;
      refreshScrollFlags();
    }
    if (hoverDir.current) rafRef.current = requestAnimationFrame(step);
  }, [refreshScrollFlags]);
  const startScroll = (dir: 1 | -1) => {
    hoverDir.current = dir;
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(step);
  };
  const stopScroll = () => {
    hoverDir.current = 0;
    cancelAnimationFrame(rafRef.current);
  };
  React.useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const active = document.activeElement as HTMLElement | null;
    if (e.key === "ArrowRight") {
      const label = active?.dataset.menuLabel;
      if (label !== undefined && active?.dataset.menuSubmenu === "true") {
        e.preventDefault();
        e.stopPropagation();
        setOpenLabel(label);
        setOpenedByKey(true);
      }
      return;
    }
    if (e.key === "ArrowLeft") {
      if (depth === 0) return; // nothing to walk back to
      e.preventDefault();
      e.stopPropagation();
      onCloseSelf();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const nodes = rowNodes();
    if (nodes.length === 0) return;
    e.preventDefault();
    const idx = nodes.indexOf(active as HTMLButtonElement);
    let next: HTMLButtonElement;
    if (e.key === "Home") next = nodes[0]!;
    else if (e.key === "End") next = nodes[nodes.length - 1]!;
    else if (e.key === "ArrowDown") next = nodes[idx + 1] ?? nodes[0]!;
    else next = nodes[idx - 1] ?? nodes[nodes.length - 1]!;
    next.focus(); // native focus scrolls it into view (block: nearest)
  };

  /**
   * ROW DENSITY. A menu row is 36px to a mouse and 44px to a thumb — the same markup, switched by the
   * repo's `pointer-coarse:` variant. Both numbers come straight out of docs/product/DESIGN.md's
   * "Three control heights" (36 compact = a desktop row, 44 touch = every row on a phone); the row
   * used to be 44 with `py-2` for EVERYONE, which reads as a touch list on a laptop and is what Jacob
   * hit on 2026-09-13: *"make the '+ new' context menu item spacing tighter. it's way too large"*.
   * 32 would have been tighter still and is not one of the three heights — the fix for a menu that is
   * too tall is the documented desktop row, not a fourth number.
   */
  const ROW_CLASS =
    "flex min-h-9 w-full items-center gap-2 px-3 py-1 text-left text-sm transition-colors " +
    "pointer-coarse:min-h-11 pointer-coarse:gap-2.5 pointer-coarse:px-3.5 pointer-coarse:py-2 " +
    "disabled:opacity-40";

  const renderItem = (item: MenuItem): React.ReactNode => {
    if (item.render !== undefined)
      return (
        <div key={`custom-${item.label}`} className="pointer-coarse:py-1.5 px-3 py-1">
          {item.render}
        </div>
      );
    if (item.separator)
      return (
        <div
          key={`sep-${item.label}`}
          role="separator"
          className="bg-line/70 pointer-coarse:my-1 my-0.5 h-px"
        />
      );
    if (item.heading)
      return (
        <div
          key={`head-${item.label}`}
          className="text-muted px-3 pb-0.5 pt-1.5 text-xs font-medium uppercase tracking-wide"
        >
          {item.heading}
        </div>
      );

    const hasChildren = item.children !== undefined;
    const isOpen = openLabel === item.label;
    const isCheckbox = item.checked !== undefined;
    return (
      <button
        key={item.label}
        ref={(el) => {
          if (el) rowRefs.current.set(item.label, el);
          else rowRefs.current.delete(item.label);
        }}
        role={isCheckbox ? "menuitemcheckbox" : "menuitem"}
        aria-checked={isCheckbox ? !!item.checked : undefined}
        type="button"
        disabled={item.disabled}
        data-menu-label={item.label}
        data-menu-submenu={hasChildren ? "true" : undefined}
        aria-haspopup={hasChildren ? "menu" : undefined}
        aria-expanded={hasChildren ? isOpen : undefined}
        onMouseEnter={() => hoverIntent(hasChildren ? item.label : null)}
        onFocus={() => {
          // Keyboard walking past a sibling dismisses an open flyout, so focus and the visible panel
          // stack never disagree about where you are. No focus restore — the caret is already where
          // the user just put it.
          if (!hasChildren && openLabelRef.current !== null) closeChild(false);
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (hasChildren) {
            clearTimeout(hoverTimer.current);
            const viaKeyboard = e.detail === 0; // a click synthesised by Enter/Space carries no detail
            if (isOpen) closeChild(true);
            else {
              setOpenLabel(item.label);
              setOpenedByKey(viaKeyboard);
            }
            return;
          }
          // Close first (historical order) unless this is a stay-open toggle. `closeOnSelect`
          // defaults to true so every existing menu (DropMenu, sort, right-click…) still dismisses.
          if (item.closeOnSelect ?? true) onCloseAll();
          item.onSelect?.();
        }}
        className={cn(
          ROW_CLASS,
          item.tone === "danger"
            ? "text-bad hover:text-bad focus-visible:text-bad hover:!opacity-100 focus-visible:!opacity-100 group-hover/menu:opacity-60"
            : "text-text-soft hover:!text-text-strong focus-visible:!text-text-strong group-hover/menu:text-muted",
          // NO background highlight, on hover OR on the keyboard caret: docs/product/DESIGN.md
          // ("Hover & focus — brighten the target, dim the rest") makes that the house rule for nav
          // and menu rows, and a dense row is not a licence to break it.
          "outline-none",
          // The row whose flyout is open stays BRIGHT while the pointer is inside the child panel —
          // same brighten, held rather than hovered, so the trail back to the parent is legible.
          isOpen && "!text-text-strong",
        )}
      >
        {item.icon && (
          <span className="grid h-4 w-4 shrink-0 place-items-center [&>svg]:h-4 [&>svg]:w-4">
            {item.icon}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.trailing}
        {item.checked && <Icons.Check className="h-4 w-4 shrink-0" />}
        {hasChildren && <Icons.ChevronRight className="text-muted h-4 w-4 shrink-0" />}
      </button>
    );
  };

  const child = openItem && (
    <MenuPanel
      key={`${depth}:${openItem.label}`}
      depth={depth + 1}
      anchorSpec={
        overlay
          ? { kind: "root", anchor: rootAnchor }
          : {
              kind: "flyout",
              row: rowRefs.current.get(openItem.label) ?? null,
              panel: frameRef.current,
            }
      }
      rootAnchor={rootAnchor}
      items={openItem.children ?? []}
      width={width}
      emptySubmenuLabel={emptySubmenuLabel}
      overlay={overlay}
      hoverOpens={hoverOpens}
      back={overlay ? { label: openItem.label, onBack: closeChildAndFocus } : undefined}
      ariaLabel={openItem.label}
      autoFocus={openedByKey}
      onCloseAll={onCloseAll}
      onCloseSelf={closeChildAndFocus}
    />
  );

  if (covered) return child;

  return (
    <>
      <div
        ref={frameRef}
        role="menu"
        aria-label={ariaLabel}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: "fixed",
          left: placed?.left ?? 0,
          top: placed?.top ?? 0,
          width: placed?.width ?? frameWidth,
          maxHeight: placed?.maxHeight,
          // Hidden for the pre-measure pass so it never flashes at the wrong spot.
          visibility: placed ? "visible" : "hidden",
        }}
        className={cn(
          "group/menu bg-panel shadow-pop z-[101] flex flex-col overflow-hidden rounded-2xl",
          // Levels CROSS-FADE (docs/product/DESIGN.md, "Motion"): opacity only, no movement, and only
          // for a submenu — the root panel's reveal is the trigger's business and is left alone.
          depth > 0 && "animate-pop",
          className,
        )}
      >
        {/* PHONE BACK CONTROL. Its visible name is the PARENT ROW'S OWN LABEL — already translated by
            whoever built the menu — because `packages/appkit/ui` is presentation-only and can never reach a
            translator, so a baked-in "Back" would be the one untranslated word on the screen. A left
            chevron plus the place you came from is the iOS back button, and it needs no new string. */}
        {back && (
          <button
            type="button"
            role="menuitem"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              back.onBack();
            }}
            className={cn(
              ROW_CLASS,
              "border-line/60 text-text-soft hover:!text-text-strong shrink-0 border-b font-medium outline-none",
            )}
          >
            <Icons.ChevronLeft className="text-muted h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{back.label}</span>
          </button>
        )}

        {cols ? (
          <div className="flex min-h-0 flex-1">
            {cols.map((column, i) => (
              <React.Fragment key={i}>
                {i > 0 && <div aria-hidden className="bg-line my-1 w-px shrink-0" />}
                <div
                  // Only the first column is measured for the frame's natural height; every column is
                  // capped to the same frame, and each scrolls on its own inside it.
                  ref={i === 0 ? scrollRef : undefined}
                  className="cagi-scroll pointer-coarse:py-1.5 min-h-0 shrink-0 overflow-y-auto overflow-x-hidden overscroll-contain py-1"
                  style={{ width }}
                >
                  {column.map((item) => renderItem(item))}
                </div>
              </React.Fragment>
            ))}
          </div>
        ) : (
          <div
            ref={scrollRef}
            onScroll={refreshScrollFlags}
            className="cagi-scroll pointer-coarse:py-1.5 min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain py-1"
          >
            {/* An empty SUBMENU says so ("No projects yet"); an empty ROOT menu says nothing, because
                a caller that opens one with no items (DropMenu refuses to) means the trigger, not the
                list, is the thing that shouldn't be there. */}
            {items.length === 0 && depth > 0 ? (
              <div className="text-muted px-3 py-2 text-xs">{emptySubmenuLabel}</div>
            ) : (
              items.map((item) => renderItem(item))
            )}
          </div>
        )}

        {/* Hover-to-scroll edges — shown only when there's more content in that direction, and never
            for a columned menu: they would scroll one column while the others sat still. */}
        {!cols && canUp && (
          <div
            aria-hidden
            onMouseEnter={() => startScroll(-1)}
            onMouseLeave={stopScroll}
            className="bg-panel/90 pointer-events-auto absolute inset-x-0 top-0 grid place-items-start justify-center pt-0.5"
            style={{ height: SCROLL_ZONE }}
          >
            <Icons.ChevronDown className="text-muted h-3.5 w-3.5 rotate-180" />
          </div>
        )}
        {!cols && canDown && (
          <div
            aria-hidden
            onMouseEnter={() => startScroll(1)}
            onMouseLeave={stopScroll}
            className="bg-panel/90 pointer-events-auto absolute inset-x-0 bottom-0 grid place-items-end justify-center pb-0.5"
            style={{ height: SCROLL_ZONE }}
          >
            <Icons.ChevronDown className="text-muted h-3.5 w-3.5" />
          </div>
        )}
      </div>
      {child}
    </>
  );
}

/**
 * The consolidated, edge-aware menu engine behind every dropdown / context menu in the app.
 *
 * - **Portaled to `document.body`** at `z-[100]` so it is never trapped beneath a nested stacking
 *   context (e.g. the fixed `z-40` left nav) — the bug plain absolutely-positioned menus hit.
 * - **Anchors to a trigger element or a cursor point** (`anchor`), for both the three-dot case and
 *   right-click context menus (see {@link useContextMenu}).
 * - **Edge-aware**: measures itself + the viewport, then flips/clamps so it always stays fully
 *   on-screen horizontally and vertically.
 * - **Never overflows the screen**: when the natural height exceeds the room available, the height
 *   is capped to the viewport and the list scrolls, with native-OS-style **hover-to-scroll** edges
 *   (hover the top/bottom to scroll) plus wheel/keyboard scroll and subtle up/down indicators shown
 *   only when there is more content that way.
 * - **REAL FLYOUT SUBMENUS, to any depth.** A row with `children` opens its own floating panel
 *   anchored to that row: out to the RIGHT, flipping LEFT when the right side can't hold it, and
 *   clamped vertically so it never runs off an edge (`./menuPlacement.ts`, unit-tested). Below 640px
 *   the child COVERS its parent instead, with an iOS-style back control naming the row you came from
 *   — two panels side by side don't fit on a phone, and pretending otherwise is how the old inline
 *   "darkened nested block" happened. Mouse: hover-with-intent or click. Touch: tap.
 * - **Keyboard**: Up/Down/Home/End walk the panel, Right/Enter open a submenu and land on its first
 *   row, Left/Escape close one level and return focus to the row that opened it.
 * - Closes on backdrop click, Escape, or item select; `role="menu"`/`menuitem` a11y; disabled/danger
 *   tones; icons; separators + headings.
 * - **Density**: 36px rows to a mouse, 44px to a thumb (`pointer-coarse:`) — the two documented
 *   control heights, not a menu-only number.
 *
 * Controlled: pass `open` + `onClose`. Renders nothing when closed.
 */
export function Menu({
  open,
  onClose,
  anchor,
  items,
  columns,
  emptySubmenuLabel,
  width = DEFAULT_MENU_WIDTH,
  className,
}: {
  open: boolean;
  onClose: () => void;
  anchor: MenuAnchor;
  items: MenuItem[];
  /**
   * SIDE-BY-SIDE COLUMNS, split by a hairline — for a menu whose choices fall into groups that are
   * different KINDS of thing rather than a longer list of the same thing.
   *
   * The studios' reference picker is the case this exists for: on the left, the trials of this
   * experiment (a list that grows with the cohort and ends in a "More…" submenu); on the right, the
   * comparisons that are not a trial at all — a declared band, the cohort's own spread, a mounted
   * dataset, none. Stacked into one column those two read as one ranked list where the eighth trial
   * and "Upload dataset…" are peers, which they are not.
   *
   * `width` sizes ONE column; the frame is the sum plus the dividers. Arrow-key navigation walks the
   * columns in DOM order (left column top-to-bottom, then the next), and the hover-to-scroll edges are
   * not drawn — each column scrolls on its own. When set, `items` is ignored.
   */
  columns?: MenuItem[][];
  /**
   * Shown in place of a submenu whose `children` turned out to be empty (e.g. "Move to project →"
   * with no projects yet). Required, with no default, because `packages/appkit/ui` is presentation-only and
   * can never reach a translator — a baked-in English sentence here would render untranslated in
   * every locale and still look like working software.
   */
  emptySubmenuLabel: React.ReactNode;
  /** Width in px of ONE column (default 224 — the historical DropMenu width). Clamped to the viewport. */
  width?: number;
  /** Extra classes on the floating panel. */
  className?: string;
}) {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const overlay = useOverlaySubmenus();
  const pointerFine = usePointerFine();

  if (!open || !mounted) return null;

  return createPortal(
    <>
      {/* Click-catcher — closes on outside click; a right-click outside dismisses too. */}
      <div
        className="fixed inset-0 z-[100]"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <MenuPanel
        depth={0}
        anchorSpec={{ kind: "root", anchor }}
        rootAnchor={anchor}
        items={items}
        columns={columns}
        width={width}
        emptySubmenuLabel={emptySubmenuLabel}
        className={className}
        overlay={overlay}
        hoverOpens={!overlay && pointerFine}
        autoFocus={false}
        onCloseAll={onClose}
        onCloseSelf={onClose}
      />
    </>,
    document.body,
  );
}

/**
 * Ergonomic right-click helper. Spread `onContextMenu` onto any element to open the {@link Menu} at
 * the cursor; pass the returned `open`/`anchor`/`onClose` straight into `<Menu>`.
 *
 * ```tsx
 * const ctx = useContextMenu();
 * return (
 *   <>
 *     <div onContextMenu={ctx.onContextMenu}>right-click me</div>
 *     <Menu open={ctx.open} anchor={ctx.anchor} onClose={ctx.onClose} items={items} />
 *   </>
 * );
 * ```
 */
export function useContextMenu() {
  const [state, setState] = React.useState<{ x: number; y: number } | null>(null);
  const onContextMenu = React.useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setState({ x: e.clientX, y: e.clientY });
  }, []);
  const onClose = React.useCallback(() => setState(null), []);
  return {
    open: state !== null,
    anchor: { kind: "point" as const, x: state?.x ?? 0, y: state?.y ?? 0 },
    onContextMenu,
    onClose,
  };
}
