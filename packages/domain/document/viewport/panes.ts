/**
 * THE VIEWPORT SPLIT — `1x1` / `2x2` / `3x3`, one model for every editor.
 *
 * The main content area of an editor is ONE artifact seen through N viewports. A CAD user wants iso +
 * top + front + right at once; a board designer wants the schematic beside the layout beside the 3D
 * board, so that clicking a net in one highlights it in the others. Both are the same mechanic, so it
 * is written once here and each editor supplies only its own set of view ids.
 *
 * ## Not the studio grid
 *
 * `appkit-ui/studio/grid.ts` looks superficially similar and answers the opposite question. That grid is
 * a **cohort**: one tile per trial, sized by its own width, and it SCROLLS rather than dividing the
 * visible area — a tile must never shrink because a ninth trial appeared. This one is a **split**: a
 * fixed number of cells that divide exactly the visible area between them, all showing the same
 * document. Neither can be expressed as a setting on the other; keep them apart.
 *
 * ## Three properties worth stating
 *
 * 1. **Every layout is square**, so one `side` number drives both axes and the CSS is
 *    `repeat(side, minmax(0, 1fr))`. The `minmax(0, …)` is load-bearing: a canvas child otherwise
 *    forces its track to the canvas's intrinsic size and the grid overflows instead of dividing.
 * 2. **A cell is its integer index in a flat, row-major array.** No pane ids, no tree, no nesting — so
 *    a cell keeps its mounted subtree (its WebGL context, its camera) when a sibling changes view.
 * 3. **The store never truncates.** Growing pads with the default; shrinking KEEPS the hidden cells, so
 *    `3x3 → 1x1 → 3x3` returns the arrangement the user made. {@link visiblePanes} truncates for the
 *    render pass only, and writing its result back into state is what silently loses that property —
 *    which is why the two functions are named differently and why this paragraph exists.
 *
 * The model is generic over the editor's view-id union and holds no React, so the same state can be
 * persisted, restored from a document, or driven by an agent tool.
 *
 * Adapted from the pane grid in `~/Documents/win` (`@win/common`'s `app/panes.ts`), which took its split
 * mechanics from a robotics navigator app. Points 1–3 are the parts that were worth carrying; the rest of
 * that app is a different ontology.
 */

export const PANE_LAYOUTS = ["1x1", "2x2", "3x3"] as const;
export type PaneLayout = (typeof PANE_LAYOUTS)[number];

/** Cells along one edge — also the cell count's square root, since every layout is square. */
export function layoutSide(layout: PaneLayout): number {
  switch (layout) {
    case "1x1":
      return 1;
    case "2x2":
      return 2;
    case "3x3":
      return 3;
  }
}

export function cellCount(layout: PaneLayout): number {
  const side = layoutSide(layout);
  return side * side;
}

export function isPaneLayout(value: unknown): value is PaneLayout {
  return typeof value === "string" && (PANE_LAYOUTS as readonly string[]).includes(value);
}

/**
 * One cell's configuration. `view` is the editor's own view id (a camera preset in 3D, a document
 * surface in EDA); everything else a specific editor needs rides in `state`, which this module only
 * carries.
 */
export interface PaneCell<V extends string = string> {
  readonly view: V;
  /** Opaque per-cell state the owning editor defines (a camera pose, a scroll offset). Carried, never read. */
  readonly state?: Readonly<Record<string, unknown>>;
}

export interface PaneGridState<V extends string = string> {
  readonly layout: PaneLayout;
  /** Row-major, and AT LEAST `cellCount(layout)` long — but often longer; see the header. */
  readonly cells: readonly PaneCell<V>[];
  /** Which cell owns the singleton concerns (the active camera api, keyboard focus, the tool row). */
  readonly focused: number;
}

/**
 * The default arrangement: `1x1` on `views[0]`, with EVERY cell a `3x3` could ever show already seeded
 * round-robin from `views`.
 *
 * Seeding all nine up front — rather than padding on demand — is what makes the first split show
 * DIFFERENT views instead of the same one repeated, which is what a user means by "split it". It also
 * means {@link normalisePanes} never actually has to pad in a live editor, so its fallback is a
 * safety net for a restored file rather than something the common path depends on.
 *
 * Views run out when an editor declares fewer than nine; the round robin then repeats, which is correct
 * for views that are cheap and independent (a camera angle) and is the caller's problem for views that
 * are not (a second editable surface over the same buffer). See {@link assignView}.
 */
export function initialPaneGrid<V extends string>(views: readonly [V, ...V[]]): PaneGridState<V> {
  return {
    layout: "1x1",
    cells: Array.from({ length: cellCount("3x3") }, (_, i) => ({
      view: views[i % views.length]!,
    })),
    focused: 0,
  };
}

/** Pad up to what the layout shows, with `fallback`. NEVER shortens. */
export function normalisePanes<V extends string>(
  cells: readonly PaneCell<V>[],
  layout: PaneLayout,
  fallback: V,
): readonly PaneCell<V>[] {
  const wanted = cellCount(layout);
  if (cells.length >= wanted) return cells;
  const out = [...cells];
  while (out.length < wanted) out.push({ view: fallback });
  return out;
}

/**
 * What to render, for this layout. TRUNCATES.
 *
 * For the render pass only — writing this back into state is the mistake the module header names.
 */
export function visiblePanes<V extends string>(
  cells: readonly PaneCell<V>[],
  layout: PaneLayout,
  fallback: V,
): readonly PaneCell<V>[] {
  return normalisePanes(cells, layout, fallback).slice(0, cellCount(layout));
}

/**
 * Point a VISIBLE cell at a view, SWAPPING with whichever cell already holds it.
 *
 * Swap rather than duplicate, because "show me the layout as well" is what the user means, never "show
 * me two of the schematic". It is also the only thing standing between an editor and two live instances
 * of the same editable surface writing the same buffer — a divergence with no merge story. The swap is
 * among VISIBLE cells only: a hidden cell (the ones a smaller layout keeps, see the header) holding the
 * same view is a memory of a bigger arrangement, not a conflict.
 *
 * An editor whose views are cheap and independent — camera angles — can duplicate freely and simply
 * never hits this, since the swap only fires when the view is already on screen.
 */
export function assignView<V extends string>(
  state: PaneGridState<V>,
  index: number,
  view: V,
  fallback: V,
): PaneGridState<V> {
  if (index < 0 || index >= cellCount(state.layout)) return state;
  const cells = [...normalisePanes(state.cells, state.layout, fallback)];
  const was = cells[index]!.view;
  if (was === view) return state;
  const holder = cells.findIndex((c, i) => i < cellCount(state.layout) && c.view === view);
  if (holder >= 0) cells[holder] = { ...cells[holder]!, view: was };
  cells[index] = { ...cells[index]!, view };
  return { ...state, cells };
}

/** Assign one cell verbatim, duplicates and all. An index the current layout does not show is ignored. */
export function setPane<V extends string>(
  state: PaneGridState<V>,
  index: number,
  patch: Partial<PaneCell<V>>,
  fallback: V,
): PaneGridState<V> {
  if (index < 0 || index >= cellCount(state.layout)) return state;
  const cells = [...normalisePanes(state.cells, state.layout, fallback)];
  cells[index] = { ...(cells[index] ?? { view: fallback }), ...patch };
  return { ...state, cells };
}

/**
 * Change the layout, clamping focus into the new cell count.
 *
 * Focus is the one thing that MUST move: with the layout at `1x1` and focus on cell 5, every singleton
 * the focused cell owns (the live camera api, the tool row's target) would point at a pane nobody can
 * see. The cells themselves stay exactly where they are — that is point 3.
 */
export function setLayout<V extends string>(
  state: PaneGridState<V>,
  layout: PaneLayout,
  fallback: V,
): PaneGridState<V> {
  return {
    layout,
    cells: normalisePanes(state.cells, layout, fallback),
    focused: Math.min(state.focused, cellCount(layout) - 1),
  };
}

/** Focus a cell. Out-of-range is ignored rather than clamped — it is a caller bug, not a user action. */
export function focusPane<V extends string>(
  state: PaneGridState<V>,
  index: number,
): PaneGridState<V> {
  if (index < 0 || index >= cellCount(state.layout) || index === state.focused) return state;
  return { ...state, focused: index };
}

/**
 * Restore a persisted grid, or `null` if the stored value cannot be trusted.
 *
 * Null rather than a repaired best-effort: a half-understood layout is how a user ends up looking at a
 * view that no longer exists in a cell they cannot identify. `views` is the CURRENT vocabulary, so a
 * cell naming a view the editor has since dropped falls back rather than rendering nothing.
 */
export function parsePaneGrid<V extends string>(
  raw: unknown,
  views: readonly [V, ...V[]],
): PaneGridState<V> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { layout, cells, focused } = raw as Record<string, unknown>;
  if (!isPaneLayout(layout) || !Array.isArray(cells)) return null;
  const known = new Set<string>(views);
  const fallback = views[0];
  const parsed: PaneCell<V>[] = cells.map((c) => {
    const view = (c as { view?: unknown } | null)?.view;
    return { view: typeof view === "string" && known.has(view) ? (view as V) : fallback };
  });
  return {
    layout,
    cells: normalisePanes(parsed, layout, fallback),
    focused:
      typeof focused === "number" && focused >= 0 && focused < cellCount(layout) ? focused : 0,
  };
}
