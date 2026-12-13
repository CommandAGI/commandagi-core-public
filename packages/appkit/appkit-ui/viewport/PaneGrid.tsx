"use client";

/**
 * THE SPLIT VIEWPORT — the editor's main area as a square grid of panes over ONE document.
 *
 * Every editor that has more than one way to look at its artifact mounts this instead of a single
 * canvas: the 3D editor's four camera views, EDA's schematic beside its layout beside its 3D board.
 * The model is in `@commandagi/document/viewport/panes`; this file is its presentation, and it is
 * shared so that a split behaves identically in every editor that grows one.
 *
 * Two details are load-bearing and both are easy to lose in a refactor:
 *
 *   - tracks that cannot be widened by their content, plus `min-w-0 min-h-0` on the cells. Rows are
 *     `repeat(side, minmax(0, 1fr))`; columns are explicit `calc()` widths (see the note in the body)
 *     and are bounded the same way. Without that a canvas child forces its track to the canvas's
 *     intrinsic size and the grid overflows the editor instead of dividing it.
 *   - the cell's `key` is its INDEX. That is what keeps a pane's mounted subtree — its WebGL context,
 *     its camera, its scroll position — alive when a sibling changes view.
 *
 * Interior rules are a 1px gap over a hairline background, so there are no doubled borders between
 * cells and no border around the outside of the grid.
 *
 * **BOTH ROOTS FILL WITH `flex-1 h-full`, AND THE PAIR IS THE POINT.** Filling on `flex-1` alone is
 * what a shared component cannot ask for: it is silently inert in a BLOCK parent, so the grid falls
 * back to `height: auto`, each row sizes to the only thing in it with intrinsic height — the 28px pane
 * header — and every `height: 100%` a pane's content relies on resolves against auto. Both editors
 * that mount this shipped exactly that within a day of each other (3D's `.viewport-host`, EDA's body
 * wrapper), and each looked like a 2x2 of empty strips with no canvas under them, at 1x1 too. Adding
 * `h-full` costs nothing and covers it, because both of those parents had a DEFINITE height — they
 * were stretched flex items — and were merely not flex containers themselves. The two do not fight:
 * in a flex column `flex-basis: 0%` is the used main size and `height` is ignored, so a grid beside a
 * sibling strip still shares the column (measured: 560px of 600 with a 40px sibling) instead of
 * overflowing it. The one parent neither can fix is a block of `height: auto`, which has no height to
 * fill in the first place.
 *
 * **At `1x1` the grid renders nothing of its own.** No per-pane header, no focus ring, no gap: an
 * unsplit editor must look exactly as it did before the split existed, or every editor pays for a
 * feature most sessions never use.
 *
 * **The per-pane header is OPT-OUT (`viewPicker`), because a "pane" is not the same thing in both
 * editors that mount this.** EDA's panes are different KINDS of view and the picker is the only way to
 * say which one a cell shows. 3D's panes are cameras on one scene, and each already carries a nav cube
 * that both shows the orientation and sets it — so there the header was a second control for a job
 * that was already done, up to nine of them on screen. See the prop.
 */

import { useMemo, type CSSProperties, type ReactNode } from "react";
import { Icons, cn } from "@commandagi/ui";
import { layoutSide, PANE_LAYOUTS, type PaneLayout } from "@commandagi/document/viewport/panes";
import { useTranslations } from "../messages";
import type { PaneGrid as PaneGridState } from "./usePaneGrid";
import type { PanelChoice } from "../regions/panelActions";

/** The split picker's glyph per layout — module-level so it can't be a dep of the descriptor memo. */
const PANE_LAYOUT_GLYPHS = {
  "1x1": Icons.Split1,
  "2x2": Icons.Split4,
  "3x3": Icons.Split9,
} as const;

/** One selectable view, as the editor names it. `available: false` keeps a view listed but unpickable
 *  (EDA's 3D board with no board yet) — hiding it instead would make the menu reflow as a file loads. */
export type PaneViewDef<V extends string> = {
  id: V;
  label: string;
  icon?: ReactNode;
  available?: boolean;
};

export function PaneGrid<V extends string>({
  grid,
  views,
  renderPane,
  viewPicker = true,
  className,
}: {
  grid: PaneGridState<V>;
  views: readonly PaneViewDef<V>[];
  /** Draw one cell. `focused` is the cell that owns the editor's singleton concerns (see the model). */
  renderPane: (args: { view: V; index: number; focused: boolean }) => ReactNode;
  /**
   * Whether each pane carries its own view PICKER — the header strip with the dropdown.
   *
   * It depends on what a pane IS in this editor, which is not the same question in the two editors
   * that mount this. In EDA a pane is a KIND of view — schematic, layout, 3D board — and there is no
   * other way to say which one a cell shows, so the picker is the control. In 3D a pane is a CAMERA on
   * one scene, and every pane already carries a nav cube that both shows its orientation and sets it;
   * a dropdown reading "Front" above a cube whose front face does the same thing is a second control
   * for one job, nine times on screen at 3x3. Editors of the second kind pass `false` and the grid
   * draws cells and the focus ring only.
   */
  viewPicker?: boolean;
  className?: string;
}) {
  const t = useTranslations("editors.kit.viewport");
  const side = layoutSide(grid.layout);

  // Unsplit: no chrome at all, and no grid — just the pane, filling the area exactly as the editor's
  // canvas did before this component existed.
  if (grid.single) {
    return (
      <div className={cn("relative flex h-full min-h-0 min-w-0 flex-1 flex-col", className)}>
        {renderPane({ view: grid.cells[0]!.view, index: 0, focused: true })}
      </div>
    );
  }

  // ── THE COLUMNS ARE MEASURED ON THE SAFE AREA, NOT THE FULL WIDTH ────────────────────────────────
  //
  // On the promoted stage the grid runs edge to edge and the shell's frosted panes lie over it. That
  // bleed is the whole point at 1x1 — the model keeps going under the glass. Split, `1fr` columns put
  // the DIVIDERS at even fractions of the full width, so the leftmost column loses a nav's worth of
  // itself and the rightmost a dock's, and the split stops being a split: at 3x3 on a laptop the outer
  // columns were mostly under glass while the middle one had the room.
  //
  // So the cell SIZE comes from the pane-free column, and the first and last columns keep the gutter as
  // overhang on top of it. Every cell is the same visible width, and the outer ones still spill. The
  // gutters arrive as `--cagi-pane-gutter-l/r`, which tokens.css sets from the live shell gutters only
  // under `.cagi-stage-layer` and only at the breakpoints where the panes actually dock — so in a
  // window, an inactive tab, or on a phone (drawers, not rails) this is exactly `repeat(side, 1fr)`.
  //
  // Rows need no equivalent in the TEMPLATE: the bottom pane does not overlay this surface (the editor
  // column is already sized to end above it — see FocusFrame's bottomDock note).
  const safeCell = `calc((100% - var(--cagi-pane-gutter-l, 0px) - var(--cagi-pane-gutter-r, 0px) - ${
    side - 1
  }px) / ${side})`;
  const gridTemplateColumns = [
    `calc(${safeCell} + var(--cagi-pane-gutter-l, 0px))`,
    ...Array.from({ length: side - 2 }, () => safeCell),
    `calc(${safeCell} + var(--cagi-pane-gutter-r, 0px))`,
  ].join(" ");

  return (
    <div
      className={cn(
        "cagi-pane-grid bg-line grid h-full min-h-0 min-w-0 flex-1 gap-px overflow-hidden",
        className,
      )}
      style={
        {
          gridTemplateColumns,
          gridTemplateRows: `repeat(${side}, minmax(0, 1fr))`,
        } as CSSProperties
      }
    >
      {grid.cells.map((cell, i) => {
        const focused = i === grid.focused;
        const col = i % side;
        return (
          // The index IS the identity — see the file header.
          <section
            key={i}
            aria-label={t("paneLabel", { n: i + 1 })}
            // `onFocusCapture` as well as the pointer: a pane can be entered by keyboard (tabbing into
            // its canvas or its own controls), and focus that the grid does not notice leaves the tool
            // row acting on a different pane than the one the user is typing into.
            onPointerDownCapture={() => grid.focus(i)}
            onFocusCapture={() => grid.focus(i)}
            className={cn(
              "bg-bg relative flex min-h-0 min-w-0 flex-col overflow-hidden",
              // The focus ring is an INSET outline rather than a border: a border would resize the
              // pane by a pixel as focus moved between cells, and the canvas inside would reflow.
              focused && "outline-accent outline outline-1 -outline-offset-1",
            )}
          >
            {viewPicker && (
              <PaneHeader
                index={i}
                view={cell.view}
                views={views}
                onView={(v) => grid.setView(i, v)}
                // The cell spills under the pane; its HEADER must not. An edge cell insets its header
                // row by the same gutter its width carries as overhang, so the view picker and the pane
                // number are never the half of the cell that is under glass.
                edgeLeft={col === 0}
                edgeRight={col === side - 1}
              />
            )}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
              {renderPane({ view: cell.view, index: i, focused })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/**
 * A pane's own header: which view it shows, and nothing else.
 *
 * A native `<select>` rather than a segmented strip or a custom popover. Seven views do not fit in a
 * 3x3 cell as a segmented control, and this control appears up to nine times on screen — a custom
 * dropdown nine times over is nine focus traps and nine sets of keyboard handling, where the platform
 * already has one that works on a phone.
 */
function PaneHeader<V extends string>({
  index,
  view,
  views,
  onView,
  edgeLeft,
  edgeRight,
}: {
  index: number;
  view: V;
  views: readonly PaneViewDef<V>[];
  onView: (view: V) => void;
  /** This cell overhangs the left / right pane gutter — inset the header by it (see the grid above). */
  edgeLeft?: boolean;
  edgeRight?: boolean;
}) {
  const t = useTranslations("editors.kit.viewport");
  return (
    <header
      className="border-line flex h-7 shrink-0 items-center gap-1 border-b px-1.5"
      style={{
        ...(edgeLeft ? { paddingLeft: "calc(0.375rem + var(--cagi-pane-gutter-l, 0px))" } : null),
        ...(edgeRight ? { paddingRight: "calc(0.375rem + var(--cagi-pane-gutter-r, 0px))" } : null),
      }}
    >
      <select
        value={view}
        aria-label={t("paneView", { n: index + 1 })}
        onChange={(e) => onView(e.target.value as V)}
        className="text-text-soft hover:text-text-strong min-w-0 flex-1 cursor-pointer truncate bg-transparent text-[11px] font-medium outline-none"
      >
        {views.map((v) => (
          <option key={v.id} value={v.id} disabled={v.available === false}>
            {v.label}
          </option>
        ))}
      </select>
      <span className="text-muted shrink-0 text-[10px] tabular-nums">{index + 1}</span>
    </header>
  );
}

/**
 * The split picker as a {@link PanelChoice} DESCRIPTOR — what an editor puts in `headerActions`.
 *
 * It lives beside the component rather than in each editor because the control is the kit's, strings
 * included: `editors.kit.viewport` is where its labels already are, and an editor package cannot reach
 * them. Two editors (EDA, 3D) carry this picker, and before the toolbar protocol they each passed the
 * rendered component through a `ReactNode` prop — same control, two placements, no way for the shell to
 * shed either on a phone.
 *
 * `display: "segmented"` is declared rather than left to width: the whole job of this control is to
 * choose a SHAPE, and three glyphs say it where a dropdown reading "2x2" makes the reader convert.
 */
export function usePaneLayoutChoice(
  layout: PaneLayout,
  onLayout: (layout: PaneLayout) => void,
): PanelChoice {
  // A HOOK, not a helper taking `t`: a translator passed as a parameter is a key the catalog extractor
  // cannot attribute to a namespace, so `check-catalog-freshness` would read these two as orphans.
  const t = useTranslations("editors.kit.viewport");
  // MEMOIZED. This descriptor goes straight into an editor's `headerActions`, which FocusFrame names in
  // `useHeaderActions`' dep array — a controlled effect. Rebuilt per render it re-published the whole
  // header cluster on every render, and (via the same editor's `headerActions` memo) kept the panel
  // registrations churning too. A descriptor that reaches a dep array has to be stable.
  return useMemo<PanelChoice>(
    () => ({
      kind: "choice",
      id: "pane-layout",
      label: t("splitLabel"),
      value: layout,
      display: "segmented",
      options: PANE_LAYOUTS.map((l) => {
        const Glyph = PANE_LAYOUT_GLYPHS[l];
        return {
          value: l,
          label: l,
          hint: t("splitTo", { layout: l }),
          icon: <Glyph className="h-4 w-4" />,
        };
      }),
      onChange: (value) => onLayout(value as PaneLayout),
    }),
    [t, layout, onLayout],
  );
}

/**
 * The split picker — `1x1` / `2x2` / `3x3` — for an editor's tool row.
 *
 * Three distinct glyphs rather than one grid icon with a count beside it: the control's whole job is to
 * choose a SHAPE, and a number makes the reader convert before they can see it.
 */
export function PaneLayoutPicker({
  layout,
  onLayout,
  className,
}: {
  layout: PaneLayout;
  onLayout: (layout: PaneLayout) => void;
  className?: string;
}) {
  const t = useTranslations("editors.kit.viewport");
  const glyphs = useMemo(
    () => ({ "1x1": Icons.Split1, "2x2": Icons.Split4, "3x3": Icons.Split9 }) as const,
    [],
  );
  return (
    <div
      role="radiogroup"
      aria-label={t("splitLabel")}
      className={cn("rounded-pill bg-panel-2 flex shrink-0 items-center gap-0.5 p-0.5", className)}
    >
      {PANE_LAYOUTS.map((l) => {
        const Glyph = glyphs[l];
        const on = l === layout;
        return (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={on}
            title={t("splitTo", { layout: l })}
            onClick={() => onLayout(l)}
            className={cn(
              "rounded-pill grid h-7 w-7 place-items-center transition",
              on ? "bg-accent text-accent-on shadow-xs" : "text-text-soft hover:text-text-strong",
            )}
          >
            <Glyph className="h-4 w-4" />
          </button>
        );
      })}
    </div>
  );
}
