/**
 * The regression this file exists for: **the studio grid divided the visible area among its rows**.
 *
 * Measured on the live geo studio (8 tiles, 2 columns, an 810px scroller) the rows resolved to 92.25px
 * each — `(810 − 16 padding − 7 × 8 gap) / 8`, i.e. the container's height cut into equal shares — while
 * each tile laid out at its true 284px and overlapped the one below it. Every assertion here is written
 * against that specific failure:
 *
 *  - a tile's height must not move when tiles are added (it was a share of a fixed pie, so it did),
 *  - the content must grow by a whole row each time a row is added (it was capped at the viewport),
 *  - the row tracks handed to CSS must be DEFINITE pixels (they were `auto`, which is what let the
 *    browser redistribute them — `align-content: start` does not prevent this, verified live),
 *  - and the layout must have no way to see a container height at all.
 *
 * `TrialGrid` applies `studioGridStyle` verbatim onto the grid element, so these are assertions about the
 * inline style the DOM receives, not about a model that resembles it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  STUDIO_CAPTION_H,
  STUDIO_GRID_GAP,
  STUDIO_MIN_TILE_W,
  STUDIO_TILE_ASPECT,
  STUDIO_TILE_BORDER,
  studioGridLayout,
  studioGridStyle,
} from "./grid";

/** The live measurement the bug report was taken from: 696px column, 8px padding each side. */
const WIDTH = 680;

describe("studioGridLayout", () => {
  it("keeps a tile the same height no matter how many tiles there are", () => {
    const one = studioGridLayout({ width: WIDTH, columns: 2, count: 1 });
    for (const count of [2, 3, 7, 8, 25, 400]) {
      const many = studioGridLayout({ width: WIDTH, columns: 2, count });
      assert.equal(many.mediaHeight, one.mediaHeight);
      assert.equal(many.tileHeight, one.tileHeight);
      assert.equal(many.columnWidth, one.columnWidth);
    }
  });

  it("grows the scrolled content by exactly one row per row added", () => {
    const columns = 2;
    const { tileHeight } = studioGridLayout({ width: WIDTH, columns, count: 1 });
    const heightOf = (count: number) =>
      studioGridLayout({ width: WIDTH, columns, count }).contentHeight;

    // One row of content is a tile plus the gap that precedes it.
    for (let rows = 1; rows < 12; rows++) {
      assert.equal(heightOf(rows * columns), rows * tileHeight + (rows - 1) * STUDIO_GRID_GAP);
      assert.equal(
        heightOf((rows + 1) * columns) - heightOf(rows * columns),
        tileHeight + STUDIO_GRID_GAP,
      );
    }
  });

  it("lets the content run far past any viewport rather than fitting the cohort on screen", () => {
    // The 810px scroller from the bug report. 24 tiles at two across is twelve rows; if any part of this
    // layout were bounded by the visible area, this would come back at or under 810.
    const { contentHeight, tileHeight } = studioGridLayout({ width: WIDTH, columns: 2, count: 24 });
    assert.equal(contentHeight, 12 * tileHeight + 11 * STUDIO_GRID_GAP);
    assert.ok(contentHeight > 810 * 3);
  });

  it("derives the view's height from its own width alone", () => {
    const { columnWidth, mediaHeight, tileHeight } = studioGridLayout({
      width: WIDTH,
      columns: 2,
      count: 6,
    });
    assert.equal(columnWidth, (WIDTH - STUDIO_GRID_GAP) / 2);
    assert.equal(mediaHeight, Math.round(columnWidth * STUDIO_TILE_ASPECT.standard));
    assert.equal(tileHeight, mediaHeight + STUDIO_CAPTION_H + 2 * STUDIO_TILE_BORDER);

    // Twice the width, twice the view: no clamp, no cap, no share of anything.
    const wide = studioGridLayout({ width: WIDTH * 2, columns: 2, count: 6 });
    assert.equal(wide.mediaHeight, Math.round(wide.columnWidth * STUDIO_TILE_ASPECT.standard));
    assert.ok(wide.mediaHeight > mediaHeight);
  });

  it("drops columns the grid is too narrow for, and keeps the shape the author asked for", () => {
    // A phone-width grid cannot hold two readable views, so it holds one — but the author asked for two
    // across, so the tile keeps the 4:3 shape rather than becoming a 21:9 letterbox.
    const phone = studioGridLayout({ width: 340, columns: 2, count: 4 });
    assert.equal(phone.columns, 1);
    assert.equal(phone.shape, "standard");
    assert.equal(phone.rows, 4);

    // One wide view per row IS a letterbox, at any width.
    assert.equal(studioGridLayout({ width: 340, columns: 1, count: 4 }).shape, "wide");
    assert.equal(studioGridLayout({ width: 1600, columns: 1, count: 4 }).shape, "wide");

    // Never below one column, however narrow.
    assert.equal(studioGridLayout({ width: 10, columns: 4, count: 4 }).columns, 1);
    // And a column is never narrower than a readable view unless there is only one of it.
    const dense = studioGridLayout({ width: 900, columns: 4, count: 8 });
    assert.equal(dense.columns, 3);
    assert.ok(dense.columnWidth >= STUDIO_MIN_TILE_W);
  });
});

describe("studioGridStyle", () => {
  it("pins every row to a definite pixel height", () => {
    const layout = studioGridLayout({ width: WIDTH, columns: 2, count: 8 });
    const style = studioGridStyle(layout);

    assert.equal(style.gridTemplateRows, `repeat(4, ${layout.tileHeight}px)`);
    assert.equal(style.gridAutoRows, `${layout.tileHeight}px`);
    assert.equal(style.gridTemplateColumns, "repeat(2, minmax(0, 1fr))");

    // The defect, stated: an `auto` row is a row the browser may resize, and it did.
    assert.ok(!/auto|min-content|max-content|fr/.test(String(style.gridTemplateRows)));
    assert.ok(!/auto|min-content|max-content|fr/.test(String(style.gridAutoRows)));
  });

  it("emits at least one row track even for an empty cohort", () => {
    // `repeat(0, …)` is invalid CSS and would drop the whole declaration, taking the fix with it.
    assert.match(
      String(
        studioGridStyle(studioGridLayout({ width: WIDTH, columns: 2, count: 0 })).gridTemplateRows,
      ),
      /^repeat\(1, \d+px\)$/,
    );
  });
});
