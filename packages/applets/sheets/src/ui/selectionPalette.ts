// SHEETS' SELECTION PALETTE DECLARATION — see `@commandagi/appkit-ui`'s `SelectionPalette.tsx` for the
// primitive itself and `docs/records/decisions/2026-09-09-selection-palette-is-a-declaration-not-a-switch.md`
// for the design. That note names `app-sheets` as one of the two "harder cases" checked (not built)
// against the declaration shape before any editor adopted it — a cell RANGE whose actions depend on
// its own SHAPE (`rows`/`cols`), not just its kind. This file is that check, built for real.
//
// ONE kind: `"range"`. A single cell is `rows === 1 && cols === 1` — the note's own resolution, and
// this file follows it rather than splitting `cell`/`range` into two kinds: a 1×1 selection is not a
// structurally different OBJECT the way a trace and a pad are (see the note's `app-eda` case), it is
// the smallest instance of the same rectangle, and its actions (Copy, Format, Bold/Italic, Align,
// Delete) are exactly the range actions with `count === 1` — no branch needed anywhere. Auto-fit
// column is the one SHAPE-gated action: only a single-column, multi-row selection offers it.
//
// `deps.labels` carries already-RESOLVED strings, never a live translator — see the header comment in
// `app-docs`'s `selectionPalette.ts` for why (`check-catalog-freshness.mjs`'s static extraction can't
// trace a `t` threaded through a helper). `deps.labels.numberFormat`/`align` reuse `CellInspector`'s
// own catalog entries (`editors.sheets.panels.numberFormat.<id>` / `panels.align.<dir>`) rather than
// duplicating them — resolved once in `GridView.tsx`, beside the same `useTranslations` calls, and
// handed in.

import type { ReactNode } from "react";
import type { Cell, CellFormat } from "@commandagi/app-sheets/types";
import type { SelectionPaletteAction, SelectionPaletteSource } from "@commandagi/appkit-ui";
import { NUMBER_FORMATS } from "./format";

type Align = NonNullable<CellFormat["align"]>;

/**
 * The rect's format, collapsed to one value per property — `true`/`false`/an id only when EVERY cell
 * in the range agrees, `"mixed"` the moment two disagree. `align`/`numFmtId` distinguish "nothing set"
 * (an explicit falsy default) from "mixed" (an explicit disagreement) — an unset cell mixed with an
 * EXPLICITLY-aligned one reads as `"mixed"`, never silently adopts the explicit value, and never
 * coerces to a boolean the way a naive `Boolean(...)` reduction would.
 */
export interface RangeFormatSummary {
  bold: boolean | "mixed";
  italic: boolean | "mixed";
  wrap: boolean | "mixed";
  align: Align | "mixed" | undefined;
  /** A `NUMBER_FORMATS[].id`, `"general"` (no `numFmt` set), or `"mixed"`. */
  numFmtId: string | "mixed";
}

/** Reduce every cell's format across `refs` into one {@link RangeFormatSummary}. A 1×1 range (a
 *  single ref) is never `"mixed"` with itself — it simply reports that one cell's own format. */
export function summarizeRangeFormat(
  cells: Record<string, Cell>,
  refs: string[],
): RangeFormatSummary {
  const boldSeen = new Set<boolean>();
  const italicSeen = new Set<boolean>();
  const wrapSeen = new Set<boolean>();
  const alignSeen = new Set<Align | undefined>();
  const numFmtIdSeen = new Set<string>();

  for (const ref of refs) {
    const fmt = cells[ref]?.fmt;
    boldSeen.add(!!fmt?.bold);
    italicSeen.add(!!fmt?.italic);
    wrapSeen.add(!!fmt?.wrap);
    alignSeen.add(fmt?.align);
    numFmtIdSeen.add(idForNumFmt(fmt?.numFmt));
  }

  const bold = boldSeen.size <= 1 ? ([...boldSeen][0] ?? false) : "mixed";
  const italic = italicSeen.size <= 1 ? ([...italicSeen][0] ?? false) : "mixed";
  const wrap = wrapSeen.size <= 1 ? ([...wrapSeen][0] ?? false) : "mixed";
  const align = alignSeen.size <= 1 ? [...alignSeen][0] : "mixed";
  const numFmtId = numFmtIdSeen.size <= 1 ? ([...numFmtIdSeen][0] ?? "general") : "mixed";

  return { bold, italic, wrap, align, numFmtId };
}

/** A `numFmt` code to its `NUMBER_FORMATS` catalog id — `"general"` when unset. An explicit code this
 *  catalog does not recognize (hand-authored, or imported from an `.xlsx`) returns the code itself, a
 *  value no preset id equals, so the Format dropdown honestly checks NOTHING rather than mislabeling a
 *  custom format as General. */
function idForNumFmt(numFmt: string | undefined): string {
  if (!numFmt) return "general";
  return NUMBER_FORMATS.find((f) => f.numFmt === numFmt)?.id ?? numFmt;
}

export type SheetsSelection = {
  kind: "range";
  count: number; // rows * cols
  rows: number;
  cols: number;
  /** A1 refs covered by the rect, row-major — what every mutation dispatches against. */
  refs: string[];
  format: RangeFormatSummary;
};

export interface SheetsSelectionPaletteLabels {
  copy: string;
  bold: string;
  italic: string;
  wrap: string;
  /** Dropdown hint text (and fallback trigger label) for the number-format control. */
  formatHint: string;
  /** Dropdown hint text (and fallback trigger label) for the align control. */
  alignHint: string;
  /** Shown as a dropdown's trigger label when the rect disagrees — never a specific value that isn't true. */
  mixed: string;
  /** Reused verbatim from `CellInspector`'s own catalog (`panels.numberFormat.<id>`), keyed by
   *  `NUMBER_FORMATS[].id` — never duplicated here as a second English source. */
  numberFormat: Record<string, string>;
  /** Reused verbatim from `CellInspector`'s own catalog (`panels.align.<dir>`). */
  align: Record<Align, string>;
  autofitColumn: string;
  deleteRange: string;
}

export interface SheetsSelectionPaletteDeps {
  labels: SheetsSelectionPaletteLabels;
  wrapGlyph?: ReactNode;
  onCopy: () => void;
  onToggleBold: (next: boolean) => void;
  onToggleItalic: (next: boolean) => void;
  onToggleWrap: (next: boolean) => void;
  onSetNumFmt: (numFmt: string | undefined) => void;
  onSetAlign: (align: Align) => void;
  /** Only ever dispatched for the shape-gated case below — the caller already knows which column. */
  onAutofitColumn: () => void;
  onDelete: () => void;
}

const ALIGNS: Align[] = ["left", "center", "right"];

export function createSheetsSelectionPalette(
  deps: SheetsSelectionPaletteDeps,
): SelectionPaletteSource<SheetsSelection> {
  const {
    labels: l,
    wrapGlyph,
    onCopy,
    onToggleBold,
    onToggleItalic,
    onToggleWrap,
    onSetNumFmt,
    onSetAlign,
    onAutofitColumn,
    onDelete,
  } = deps;

  return {
    range: (sel) => {
      const { format } = sel;

      const formatLabel =
        format.numFmtId === "mixed" ? l.mixed : (l.numberFormat[format.numFmtId] ?? l.formatHint);
      const alignLabel =
        format.align === "mixed" ? l.mixed : format.align ? l.align[format.align] : l.alignHint;

      const actions: SelectionPaletteAction[] = [
        {
          id: "copy",
          type: "icon",
          icon: "Copy",
          label: l.copy,
          section: "copy",
          onSelect: onCopy,
        },
        {
          id: "format",
          type: "dropdown",
          label: formatLabel,
          hint: l.formatHint,
          section: "format",
          items: NUMBER_FORMATS.map((f) => ({
            value: f.id,
            label: l.numberFormat[f.id] ?? f.id,
            checked: format.numFmtId === f.id,
            onSelect: () => onSetNumFmt(f.numFmt),
          })),
        },
        {
          id: "bold",
          type: "toggle",
          glyph: "B",
          label: l.bold,
          section: "style",
          active: format.bold,
          onSelect: () => onToggleBold(format.bold !== true),
        },
        {
          id: "italic",
          type: "toggle",
          glyph: "I",
          label: l.italic,
          section: "style",
          active: format.italic,
          onSelect: () => onToggleItalic(format.italic !== true),
        },
        {
          id: "wrap",
          type: "toggle",
          glyph: wrapGlyph ?? "↩",
          label: l.wrap,
          section: "style",
          active: format.wrap,
          onSelect: () => onToggleWrap(format.wrap !== true),
        },
        {
          id: "align",
          type: "dropdown",
          label: alignLabel,
          hint: l.alignHint,
          section: "style",
          items: ALIGNS.map((a) => ({
            value: a,
            label: l.align[a],
            checked: format.align === a,
            onSelect: () => onSetAlign(a),
          })),
        },
      ];

      // SHAPE-GATED: a plain block (rows>1 && cols>1) or a single cell never offers this — only a
      // range confined to one column, spanning more than one row, does. The row analogue ("Auto-fit
      // row height") is deliberately NOT offered anywhere in this file: `rowHeights` exists on
      // `GridSheet` and the `resize("row", …)` action is real, but `GridView.tsx`'s renderer hardcodes
      // `ROW_H` in every row-band layout calculation and never reads a custom row height back except
      // in one dead `ensureVisible` scroll-math branch — the same "declared but dead" shape as
      // `frozen`, so dispatching it would change store state with zero visible effect.
      if (sel.cols === 1 && sel.rows > 1) {
        actions.push({
          id: "autofit-column",
          type: "icon",
          icon: "Scale",
          label: l.autofitColumn,
          section: "fit",
          onSelect: onAutofitColumn,
        });
      }

      actions.push({
        id: "delete",
        type: "icon",
        icon: "Trash",
        label: l.deleteRange,
        destructive: true,
        section: "delete",
        onSelect: onDelete,
      });

      return actions;
    },
  };
}
