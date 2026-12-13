/**
 * **The experiment-studio grid's geometry, computed rather than negotiated.**
 *
 * The main content area of a studio is a scrolling grid of live views (docs/product/EXPERIMENT_STUDIOS.md,
 * "A view gets the height it needs"). The rule is absolute: *the grid SCROLLS; it never divides the
 * visible area among however many trials there are*, and a tile's height is a function of its own width
 * and nothing else — least of all how many siblings it has.
 *
 * ## Why this is a module and not three Tailwind classes
 *
 * The previous implementation asked CSS for that rule and CSS said no. It laid the tiles out as grid
 * items in IMPLICIT rows (`grid-auto-rows: auto`) and relied on `content-start items-start` to keep the
 * rows content-sized. Measured on the live page, with eight tiles in two columns inside an 810px
 * scroller, the rows resolved to **92.25px each** — exactly `(810 − 16 padding − 7 × 8 gap) / 8`, the
 * container's height divided evenly among the rows — while each tile still laid out at its true 284px and
 * spilled over the row below it. That is the reported bug precisely: tiles crushed into slivers, drawn
 * overlapping, the whole cohort jammed into one screen instead of scrolling.
 *
 * The trigger is the tile's own `overflow: hidden` (it needs it — the tile has rounded corners and a live
 * canvas inside). A grid item that is a scroll container contributes no content-based size to an `auto`
 * track, so the track has nothing to size to and the container's own height wins. `align-content: start`
 * does NOT rescue it — verified live, the tracks stay at 92.25px either way — which is why the earlier
 * fix, which was written against exactly that theory, did not hold.
 *
 * So the geometry stops being an intrinsic-sizing negotiation and becomes arithmetic:
 *
 *   measured grid width  →  effective columns  →  column width  →  media height  →  tile height
 *
 * and the grid is handed DEFINITE pixel row tracks. A definite track cannot be redistributed, cannot be
 * shrunk to fit, and does not care how many rows follow it. Note what this function does not take: a
 * container HEIGHT. There is no input through which the visible area could influence a tile's size, so
 * "never squish to fit more on screen" is a property of the type signature rather than a promise.
 *
 * `deployments/platform/cloudflare/web-app-worker/src/lib/studioGrid.test.ts` asserts the invariants; `TrialGrid` applies the returned styles
 * verbatim, so what the test asserts is what the DOM receives.
 */

/** `gap-2` between tiles. */
export const STUDIO_GRID_GAP = 8;

/** `p-2` around the scroller's content. */
export const STUDIO_GRID_PAD = 8;

/**
 * The caption strip under every view, pinned rather than intrinsic.
 *
 * It holds a scenario name and secondary metadata beside aligned, labeled measurements.
 * Names have their own space; up to four measurements fit in two rows even in a narrow tile.
 * Pinning it keeps the cohort aligned and the tile height computable without measuring text.
 */
export const STUDIO_CAPTION_H = 112;

/** The tile's hairline, top and bottom, inside its border-box height. */
export const STUDIO_TILE_BORDER = 1;

/**
 * Narrower than this and a live 3D view stops being readable, so the grid drops a column instead.
 *
 * This is measured against the GRID's own width rather than the viewport's, which is why it replaces the
 * old `md:grid-cols-2` media queries: the grid is squeezed by the nav rail and the right dock, and a
 * viewport breakpoint cannot see either of them.
 */
export const STUDIO_MIN_TILE_W = 280;

/** Viewport aspect (height ÷ width) per tile shape. */
export const STUDIO_TILE_ASPECT = { standard: 3 / 4, wide: 9 / 21 } as const;

export type StudioTileShape = keyof typeof STUDIO_TILE_ASPECT;

export interface StudioGridLayout {
  /** Columns actually drawn — the requested density, reduced when the grid is too narrow for it. */
  columns: number;
  /** Rows the cohort occupies. Never bounded by the visible area. */
  rows: number;
  /** The tile shape the requested density implies (one per row is a letterbox; denser is 4:3). */
  shape: StudioTileShape;
  columnWidth: number;
  /** The live view's height — a function of the column width alone. */
  mediaHeight: number;
  /** The whole tile, border-box: the view, the caption strip and the two hairlines. */
  tileHeight: number;
  /** Everything the scroller has to scroll through, excluding its own padding. */
  contentHeight: number;
}

/**
 * The grid's geometry for a measured width.
 *
 * @param width   the grid element's own content width (padding already excluded)
 * @param columns the density the document asks for (`view.columns`, 1–4)
 * @param count   how many tiles are being laid out
 */
export function studioGridLayout({
  width,
  columns,
  count,
}: {
  width: number;
  columns: number;
  count: number;
}): StudioGridLayout {
  const requested = Math.max(1, Math.round(columns));
  // How many columns of at least STUDIO_MIN_TILE_W fit, capped by what was asked for.
  const fits = Math.floor((width + STUDIO_GRID_GAP) / (STUDIO_MIN_TILE_W + STUDIO_GRID_GAP));
  const effective = Math.max(1, Math.min(requested, fits));
  // The SHAPE follows what the author asked for, not what fits: asking for one wide view per row and
  // getting a phone-width column should still give you the wide view, not silently reshape the cohort.
  const shape: StudioTileShape = requested === 1 ? "wide" : "standard";

  const columnWidth = (width - STUDIO_GRID_GAP * (effective - 1)) / effective;
  const mediaHeight = Math.max(1, Math.round(columnWidth * STUDIO_TILE_ASPECT[shape]));
  const tileHeight = mediaHeight + STUDIO_CAPTION_H + 2 * STUDIO_TILE_BORDER;
  const rows = Math.max(1, Math.ceil(Math.max(0, count) / effective));
  const contentHeight = rows * tileHeight + (rows - 1) * STUDIO_GRID_GAP;

  return { columns: effective, rows, shape, columnWidth, mediaHeight, tileHeight, contentHeight };
}

/**
 * The grid container's track sizing. Every row is a DEFINITE pixel height — the one thing an `auto` track
 * could not be, and the whole reason this module exists.
 */
export function studioGridStyle(layout: StudioGridLayout): {
  gridTemplateColumns: string;
  gridTemplateRows: string;
  gridAutoRows: string;
} {
  return {
    gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
    gridTemplateRows: `repeat(${layout.rows}, ${layout.tileHeight}px)`,
    // Nothing should ever land in an implicit row, but if it does it gets the same definite height rather
    // than falling back to the intrinsic sizing this replaced.
    gridAutoRows: `${layout.tileHeight}px`,
  };
}
