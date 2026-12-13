/**
 * WHERE A MENU PANEL GOES — the whole of it, as arithmetic over plain numbers.
 *
 * Extracted from {@link Menu} rather than left inline for one reason: "which side does the submenu
 * fly out to" is the kind of decision that is wrong only at the edges of the screen, i.e. exactly
 * where nobody looks while developing. As React-free functions over `{width,height}` viewports and
 * plain rects, every flip and clamp can be asserted at a 390px phone and a 3440px monitor without a
 * DOM (`deployments/platform/cloudflare/web-app-worker/src/components/menuFlyout.test.ts`).
 *
 * Nothing here touches `window` — the caller reads the live geometry and hands it over.
 */

/** The box a panel is painted into. `maxHeight` caps it; the panel scrolls inside that cap. */
export interface MenuBox {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
}

export interface Viewport {
  width: number;
  height: number;
}

/** The four numbers a placement needs from a rect — `DOMRect` is assignable to it. */
export interface Rect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * What a ROOT panel is pinned to, as data. Either a trigger element's rect (the three-dot ellipsis,
 * a "+ New" pill) or a cursor point (right-click context menus).
 */
export type AnchorGeometry =
  | { kind: "element"; rect: Rect; align?: "left" | "right" }
  | { kind: "point"; x: number; y: number; align?: "left" | "right" };

/**
 * Distance from the trigger element. Small, because a header's icon button is a 36px box around a 20px
 * glyph: the box already holds 8px of air below the glyph, so a larger gap reads as a menu that floated
 * off its button (owner, 2026-10-28).
 */
export const GAP = 2;
/** Minimum breathing room from any viewport edge. */
export const MARGIN = 8;
/** w-56 — the historical DropMenu width. */
export const DEFAULT_MENU_WIDTH = 224;
/**
 * How far LEFT a cursor-point menu is pulled so the pointer lands on the icon column rather than on
 * the frame's top-left corner. The eye is already at the cursor when the menu appears, so putting the
 * corner there means the first thing under it is a rounded edge; putting the icon column there means
 * the first thing under it is a row you can read. The number is the icon's own x-centre inside the
 * frame — the row's `px-3` (12px) inset plus half the `w-4` (16px) icon slot, plus a pixel of frame —
 * so it stays correct only as long as it agrees with the row markup in `Menu`'s `renderItem`.
 */
export const CURSOR_ICON_INSET = 21;
/**
 * Sub-pixel slack. Content heights are fractional (icon rows, borders, zoomed displays) while
 * scrollHeight/clientHeight are integers, so a menu that visually fits can still report a pixel or
 * two of overflow. Below this threshold we treat the content as fitting: the menu grows by the slack
 * rather than sprouting hover-to-scroll edges over a list that never needed them.
 */
export const FIT_SLACK = 2;
/**
 * How far a flyout submenu tucks back UNDER its parent panel's edge. A hairline of overlap is what
 * makes the diagonal mouse trip from the parent row into the child survive: with a gap, the pointer
 * crosses dead space and whatever is behind it.
 */
export const FLYOUT_OVERLAP = 4;
/**
 * The panel's own top padding (`py-1`), subtracted so a flyout's FIRST ROW lines up with the parent
 * row that opened it rather than sitting a notch below it.
 */
export const FLYOUT_ROW_LIFT = 4;
/**
 * At or below this viewport width a submenu OVERLAYS its parent (a stack with a back affordance)
 * instead of flying out beside it. Two panels side by side need roughly two panel widths plus the
 * margins; below that a flyout either covers the parent anyway or gets clamped into it, so the honest
 * answer is to stop pretending there is a second column. 640 is Tailwind's `sm`.
 */
export const SUBMENU_OVERLAY_MAX_WIDTH = 640;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * TRUE when a submenu should cover its parent rather than fly out beside it — the phone case. A pure
 * function of the viewport width so the breakpoint is one number in one place, testable, and the same
 * answer for every nesting level (a menu that flew out at depth 1 and overlaid at depth 2 would be
 * two mechanisms wearing one name).
 */
export const prefersOverlaySubmenus = (viewportWidth: number): boolean =>
  viewportWidth <= SUBMENU_OVERLAY_MAX_WIDTH;

/**
 * Edge-aware placement for a ROOT panel: flip/clamp so it always sits fully on-screen.
 *
 * `naturalHeight` is the content's unconstrained height; the returned `maxHeight` is what the panel is
 * allowed, which is smaller only when the viewport genuinely cannot hold the content.
 */
export function computeMenuPlacement(
  anchor: AnchorGeometry,
  width: number,
  naturalHeight: number,
  viewport: Viewport,
): MenuBox {
  const vw = viewport.width;
  const vh = viewport.height;
  const w = Math.min(width, vw - 2 * MARGIN);

  let aTop: number;
  let aBottom: number;
  let aLeft: number;
  let aRight: number;
  if (anchor.kind === "element") {
    aTop = anchor.rect.top;
    aBottom = anchor.rect.bottom;
    aLeft = anchor.rect.left;
    aRight = anchor.rect.right;
  } else {
    aTop = aBottom = anchor.y;
    aLeft = aRight = anchor.x;
  }

  // ── horizontal ──────────────────────────────────────────────────────────────────────────────
  let left: number;
  if (anchor.kind === "element") {
    // Nudge 6px outward past the trigger's edge so the popover reads as connected to it.
    left = (anchor.align ?? "right") === "left" ? aLeft - 6 : aRight + 6 - w;
  } else {
    const align = anchor.align;
    // A menu that grows RIGHTWARD from the cursor is pulled back by CURSOR_ICON_INSET so the pointer
    // sits over the icon column. A menu that had to flip LEFT keeps its right edge on the cursor —
    // there is no icon column on that side to align to, and nudging it would push the frame off the
    // edge that forced the flip in the first place.
    if (align === "left") left = aLeft - w;
    else if (align === "right") left = aRight - CURSOR_ICON_INSET;
    // auto: open to the right of the cursor unless that would overflow, then flip left.
    else left = aLeft + w <= vw - MARGIN ? aLeft - CURSOR_ICON_INSET : aLeft - w;
  }
  left = clamp(left, MARGIN, vw - w - MARGIN);

  // ── vertical (flip to whichever side has room; clamp the height to what's available) ─────────
  const gap = anchor.kind === "element" ? GAP : 0;
  const spaceBelow = vh - MARGIN - (aBottom + gap);
  const spaceAbove = aTop - gap - MARGIN;
  let top: number;
  let maxHeight: number;
  if (naturalHeight <= spaceBelow || spaceBelow >= spaceAbove) {
    top = aBottom + gap;
    maxHeight = Math.min(naturalHeight, spaceBelow);
  } else {
    maxHeight = Math.min(naturalHeight, spaceAbove);
    top = aTop - gap - maxHeight;
  }
  // If the content still didn't fit on the trigger-adjacent side, reclaim the trigger's own footprint
  // (and the far margin) by letting the menu overlap the trigger — the whole viewport minus edge
  // margins is fair game. A menu one row shy of fitting shouldn't scroll while the screen has room.
  // Only for element anchors: a cursor-point menu has no footprint to reclaim, and this never fires
  // for menus that already fit on their side (so ordinary short menus are untouched). The clamp below
  // repositions the enlarged menu to stay fully on-screen (which is what produces the overlap).
  if (anchor.kind === "element" && maxHeight < naturalHeight) {
    maxHeight = Math.min(naturalHeight, vh - 2 * MARGIN);
  }
  // Sub-pixel shortfall isn't a reason to scroll: eat into the margin by up to FIT_SLACK so a menu
  // that is a rounding error away from fitting simply fits.
  if (maxHeight < naturalHeight && naturalHeight - maxHeight <= FIT_SLACK)
    maxHeight = naturalHeight;
  top = clamp(top, MARGIN, vh - MARGIN - maxHeight);
  return { left, top, width: w, maxHeight };
}

/**
 * WHICH SIDE A FLYOUT SUBMENU OPENS TO, and where exactly it lands.
 *
 * Horizontally it is a two-way choice made against the PARENT PANEL's edges, never the row's: a
 * submenu that started at the row's right edge would be inset by however wide the row's label
 * happened to be. Right is preferred (the reading direction, and where the disclosure chevron
 * points); it flips left when the right side cannot hold the panel AND the left side has more room.
 * When neither side can hold it the panel is clamped into the viewport — which is the case
 * {@link prefersOverlaySubmenus} exists to keep off a phone.
 *
 * Vertically the child's first row is lined up with the parent row, then clamped so the panel never
 * runs off the bottom or the top. There is no "flip up": a submenu that jumped above its own row
 * would leave the pointer outside it.
 */
export function computeFlyoutPlacement(
  row: { top: number; bottom: number },
  panel: { left: number; right: number },
  width: number,
  naturalHeight: number,
  viewport: Viewport,
): MenuBox & { side: "left" | "right" } {
  const vw = viewport.width;
  const vh = viewport.height;
  const w = Math.min(width, vw - 2 * MARGIN);

  const roomRight = vw - MARGIN - (panel.right - FLYOUT_OVERLAP);
  const roomLeft = panel.left + FLYOUT_OVERLAP - MARGIN;
  const side: "left" | "right" = roomRight >= w || roomRight >= roomLeft ? "right" : "left";
  const left = clamp(
    side === "right" ? panel.right - FLYOUT_OVERLAP : panel.left + FLYOUT_OVERLAP - w,
    MARGIN,
    vw - w - MARGIN,
  );

  const maxHeight = Math.min(naturalHeight, vh - 2 * MARGIN);
  const top = clamp(row.top - FLYOUT_ROW_LIFT, MARGIN, vh - MARGIN - maxHeight);
  return { left, top, width: w, maxHeight, side };
}

/** Two placements that describe the same box — see the note on the layout effect in `Menu`. */
export const sameBox = (a: MenuBox | null, b: MenuBox): boolean =>
  a !== null &&
  a.left === b.left &&
  a.top === b.top &&
  a.width === b.width &&
  a.maxHeight === b.maxHeight;
