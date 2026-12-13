import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  assignView,
  cellCount,
  focusPane,
  initialPaneGrid,
  layoutSide,
  normalisePanes,
  parsePaneGrid,
  setLayout,
  setPane,
  visiblePanes,
  type PaneCell,
} from "./panes.js";

const VIEWS = ["iso", "top", "front", "right"] as const;
type View = (typeof VIEWS)[number];

test("every layout is square", () => {
  assert.equal(layoutSide("1x1"), 1);
  assert.equal(layoutSide("2x2"), 2);
  assert.equal(layoutSide("3x3"), 3);
  assert.equal(cellCount("1x1"), 1);
  assert.equal(cellCount("2x2"), 4);
  assert.equal(cellCount("3x3"), 9);
});

test("the first split shows four DIFFERENT views, not one view four times", () => {
  const g = initialPaneGrid<View>(VIEWS as unknown as readonly [View, ...View[]]);
  assert.equal(g.layout, "1x1");
  assert.deepEqual(
    visiblePanes(g.cells, "2x2", "iso").map((c) => c.view),
    ["iso", "top", "front", "right"],
  );
});

// THE property the module header calls point 3, and the one a caller loses by writing `visiblePanes`
// back into state. Asserted through the real round trip rather than by inspecting `cells.length`,
// because what the user notices is the arrangement coming back.
test("3x3 -> 1x1 -> 3x3 returns the arrangement the user made", () => {
  let g = initialPaneGrid<View>(VIEWS as unknown as readonly [View, ...View[]]);
  g = setLayout(g, "3x3", "iso");
  g = setPane(g, 8, { view: "front" }, "iso");
  g = setPane(g, 5, { view: "right" }, "iso");
  const arranged = visiblePanes(g.cells, "3x3", "iso").map((c) => c.view);

  g = setLayout(g, "1x1", "iso");
  assert.equal(visiblePanes(g.cells, "1x1", "iso").length, 1);

  g = setLayout(g, "3x3", "iso");
  assert.deepEqual(
    visiblePanes(g.cells, "3x3", "iso").map((c) => c.view),
    arranged,
  );
});

test("normalise pads and never shortens; visible truncates", () => {
  const nine: PaneCell<View>[] = Array.from({ length: 9 }, () => ({ view: "top" }));
  assert.equal(normalisePanes(nine, "1x1", "iso").length, 9);
  assert.equal(visiblePanes(nine, "1x1", "iso").length, 1);
  assert.equal(normalisePanes([], "2x2", "iso").length, 4);
});

test("shrinking the layout pulls focus into view", () => {
  let g = setLayout(
    initialPaneGrid<View>(VIEWS as unknown as readonly [View, ...View[]]),
    "3x3",
    "iso",
  );
  g = focusPane(g, 7);
  assert.equal(g.focused, 7);
  g = setLayout(g, "2x2", "iso");
  assert.equal(g.focused, 3, "focus must land on a cell that is actually rendered");
  g = setLayout(g, "1x1", "iso");
  assert.equal(g.focused, 0);
});

test("a write to a cell the layout does not show is ignored", () => {
  const g = initialPaneGrid<View>(VIEWS as unknown as readonly [View, ...View[]]);
  assert.equal(setPane(g, 3, { view: "top" }, "iso"), g, "1x1 shows one cell");
  assert.equal(focusPane(g, 3), g);
});

test("a persisted grid naming a view the editor dropped falls back rather than rendering nothing", () => {
  const restored = parsePaneGrid<View>(
    {
      layout: "2x2",
      focused: 2,
      cells: [{ view: "top" }, { view: "schematic" }, {}, { view: "right" }],
    },
    VIEWS as unknown as readonly [View, ...View[]],
  );
  assert.deepEqual(
    restored?.cells.map((c) => c.view),
    ["top", "iso", "iso", "right"],
  );
  assert.equal(restored?.focused, 2);
});

test("an untrustworthy persisted value is rejected outright, not repaired", () => {
  const views = VIEWS as unknown as readonly [View, ...View[]];
  assert.equal(parsePaneGrid(null, views), null);
  assert.equal(parsePaneGrid("2x2", views), null);
  assert.equal(parsePaneGrid({ layout: "4x4", cells: [] }, views), null);
  assert.equal(parsePaneGrid({ layout: "2x2" }, views), null);
  // Focus outside the layout is the one field worth repairing — it is derived, not authored.
  assert.equal(parsePaneGrid({ layout: "1x1", cells: [], focused: 6 }, views)?.focused, 0);
});

test("pointing a pane at a view another pane already shows SWAPS them, never duplicates", () => {
  const views = VIEWS as unknown as readonly [View, ...View[]];
  let g = setLayout(initialPaneGrid<View>(views), "2x2", "iso");
  assert.deepEqual(
    visiblePanes(g.cells, g.layout, "iso").map((c) => c.view),
    ["iso", "top", "front", "right"],
  );
  // Pane 0 wants what pane 2 has: pane 2 takes pane 0's view rather than both showing "front".
  g = assignView(g, 0, "front", "iso");
  assert.deepEqual(
    visiblePanes(g.cells, g.layout, "iso").map((c) => c.view),
    ["front", "top", "iso", "right"],
  );
});

test("a hidden cell holding the same view is a memory, not a conflict", () => {
  const views = VIEWS as unknown as readonly [View, ...View[]];
  // 3x3 seeds nine cells round-robin, so "top" sits at index 1 AND index 5. At 2x2 only index 1 is
  // visible, so assigning "top" into pane 0 must swap with 1 and leave the hidden 5 alone.
  let g = setLayout(initialPaneGrid<View>(views), "2x2", "iso");
  g = assignView(g, 0, "top", "iso");
  assert.equal(g.cells[1]!.view, "iso");
  assert.equal(g.cells[5]!.view, "top", "the hidden arrangement is untouched");
});
