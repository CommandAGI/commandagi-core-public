// The stress case named by the task brief: a `range` selection's action set depends on its SHAPE
// (rows/cols), not just its kind — and the mixed-format summary a real multi-cell selection needs.
// Runs with: node --import tsx --test packages/applets/sheets/src/ui/selectionPalette.test.ts
//
// Deliberately does NOT import from "@commandagi/appkit-ui" at runtime (only `import type` in
// ./selectionPalette.ts, erased by the compiler) — the barrel re-exports client React components and
// nothing in this repo has yet proven importing it is safe under a bare `node --test` process.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Cell } from "@commandagi/app-sheets/types";
import {
  createSheetsSelectionPalette,
  summarizeRangeFormat,
  type SheetsSelection,
} from "./selectionPalette";

const LABELS = {
  copy: "Copy",
  bold: "Bold",
  italic: "Italic",
  wrap: "Wrap text",
  formatHint: "Number format",
  alignHint: "Align",
  mixed: "Mixed",
  numberFormat: { general: "General", number: "Number", currency: "Currency" },
  align: { left: "Left", center: "Center", right: "Right" },
  autofitColumn: "Auto-fit column width",
  deleteRange: "Clear contents",
};

function calls() {
  const seen: { fn: string; arg?: unknown }[] = [];
  return {
    seen,
    deps: {
      labels: LABELS,
      onCopy: () => seen.push({ fn: "copy" }),
      onToggleBold: (next: boolean) => seen.push({ fn: "bold", arg: next }),
      onToggleItalic: (next: boolean) => seen.push({ fn: "italic", arg: next }),
      onToggleWrap: (next: boolean) => seen.push({ fn: "wrap", arg: next }),
      onSetNumFmt: (v: string | undefined) => seen.push({ fn: "numFmt", arg: v }),
      onSetAlign: (a: "left" | "center" | "right") => seen.push({ fn: "align", arg: a }),
      onAutofitColumn: () => seen.push({ fn: "autofit" }),
      onDelete: () => seen.push({ fn: "delete" }),
    },
  };
}

function sel(
  partial: Partial<SheetsSelection> & Pick<SheetsSelection, "rows" | "cols">,
): SheetsSelection {
  return {
    kind: "range",
    count: partial.rows * partial.cols,
    refs: [],
    format: { bold: false, italic: false, wrap: false, align: undefined, numFmtId: "general" },
    ...partial,
  };
}

// ── summarizeRangeFormat ────────────────────────────────────────────────────────────────────────────

test("summarizeRangeFormat: uniform bold across every cell reads as a plain boolean", () => {
  const cells: Record<string, Cell> = {
    A1: { v: 1, fmt: { bold: true } },
    A2: { v: 2, fmt: { bold: true } },
  };
  const f = summarizeRangeFormat(cells, ["A1", "A2"]);
  assert.equal(f.bold, true);
  assert.equal(f.italic, false);
});

test('summarizeRangeFormat: disagreeing bold across cells reads as "mixed", never coerced', () => {
  const cells: Record<string, Cell> = {
    A1: { v: 1, fmt: { bold: true } },
    A2: { v: 2 }, // no fmt at all -> bold defaults false
  };
  const f = summarizeRangeFormat(cells, ["A1", "A2"]);
  assert.equal(f.bold, "mixed");
});

test('summarizeRangeFormat: an unset cell mixed with an EXPLICIT alignment is "mixed", not the explicit value', () => {
  const cells: Record<string, Cell> = {
    A1: { v: 1, fmt: { align: "right" } },
    A2: { v: 2 }, // no explicit align
  };
  const f = summarizeRangeFormat(cells, ["A1", "A2"]);
  assert.equal(f.align, "mixed");
});

test('summarizeRangeFormat: no cell in the range has an explicit align -> undefined, not "mixed"', () => {
  const cells: Record<string, Cell> = { A1: { v: 1 }, A2: { v: 2 } };
  const f = summarizeRangeFormat(cells, ["A1", "A2"]);
  assert.equal(f.align, undefined);
});

test('summarizeRangeFormat: numFmt disagreement is "mixed"; a missing numFmt is bucketed as "general"', () => {
  const cells: Record<string, Cell> = {
    A1: { v: 1, fmt: { numFmt: "$#,##0.00" } },
    A2: { v: 2 },
  };
  assert.equal(summarizeRangeFormat(cells, ["A1", "A2"]).numFmtId, "mixed");
  assert.equal(summarizeRangeFormat(cells, ["A2"]).numFmtId, "general");
  assert.equal(summarizeRangeFormat({ A1: cells.A1! }, ["A1"]).numFmtId, "currency");
});

test('summarizeRangeFormat: a single cell (the degenerate 1x1 range) is never "mixed" with itself', () => {
  const cells: Record<string, Cell> = { A1: { v: 1, fmt: { bold: true, align: "center" } } };
  const f = summarizeRangeFormat(cells, ["A1"]);
  assert.equal(f.bold, true);
  assert.equal(f.align, "center");
});

// ── Shape gating: the actual stress-test case ──────────────────────────────────────────────────────

test("range resolver: a single cell (1x1) gets no Auto-fit action", () => {
  const { deps } = calls();
  const source = createSheetsSelectionPalette(deps);
  const actions = source.range!(sel({ rows: 1, cols: 1 }));
  assert.ok(!actions.some((a) => a.id === "autofit-column"));
});

test("range resolver: a single-column, multi-row range gets Auto-fit — the shape-gated case", () => {
  const { deps } = calls();
  const source = createSheetsSelectionPalette(deps);
  const actions = source.range!(sel({ rows: 5, cols: 1 }));
  assert.ok(actions.some((a) => a.id === "autofit-column"));
});

test("range resolver: a single-row, multi-column range does NOT get Auto-fit (no real row-height renderer)", () => {
  const { deps } = calls();
  const source = createSheetsSelectionPalette(deps);
  const actions = source.range!(sel({ rows: 1, cols: 5 }));
  assert.ok(!actions.some((a) => a.id === "autofit-column"));
});

test("range resolver: a rectangular block (rows>1 && cols>1) does NOT get Auto-fit", () => {
  const { deps } = calls();
  const source = createSheetsSelectionPalette(deps);
  const actions = source.range!(sel({ rows: 3, cols: 3 }));
  assert.ok(!actions.some((a) => a.id === "autofit-column"));
});

test("range resolver: every shape offers Copy, Format, Bold, Italic, Wrap, Align and Delete", () => {
  const { deps } = calls();
  const source = createSheetsSelectionPalette(deps);
  for (const shape of [
    { rows: 1, cols: 1 },
    { rows: 1, cols: 5 },
    { rows: 5, cols: 1 },
    { rows: 3, cols: 3 },
  ]) {
    const ids = source.range!(sel(shape)).map((a) => a.id);
    assert.deepEqual(
      ids.filter((id) => id !== "autofit-column"),
      ["copy", "format", "bold", "italic", "wrap", "align", "delete"],
    );
  }
});

test("range resolver: Auto-fit action fires the real onAutofitColumn handler, nothing else", () => {
  const { deps, seen } = calls();
  const source = createSheetsSelectionPalette(deps);
  const actions = source.range!(sel({ rows: 4, cols: 1 }));
  const autofit = actions.find((a) => a.id === "autofit-column")!;
  assert.equal(autofit.type, "icon");
  if (autofit.type === "icon") autofit.onSelect();
  assert.deepEqual(seen, [{ fn: "autofit" }]);
});

test("range resolver: Bold toggle flips the CURRENT mixed-aware state, not a hardcoded true", () => {
  const { deps, seen } = calls();
  const source = createSheetsSelectionPalette(deps);
  const mixedSel = sel({
    rows: 2,
    cols: 1,
    format: { bold: "mixed", italic: false, wrap: false, align: undefined, numFmtId: "general" },
  });
  const bold = source.range!(mixedSel).find((a) => a.id === "bold")!;
  assert.equal(bold.type, "toggle");
  if (bold.type === "toggle") {
    assert.equal(bold.active, "mixed");
    bold.onSelect();
  }
  // "mixed" !== true, so toggling from a mixed state turns bold ON for the whole range (matches a
  // real spreadsheet's convention: a mixed toggle click makes everything agree on the "on" state).
  assert.deepEqual(seen, [{ fn: "bold", arg: true }]);
});
