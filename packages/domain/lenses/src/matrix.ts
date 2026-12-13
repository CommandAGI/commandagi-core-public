/**
 * The MATRIX lens as a `Scene2D` — a dense heatmap on a monochrome ramp, with row names in a gutter and
 * column names raked back over the top.
 *
 * The grid maths (`matrixLayout`) and the value range (`matrixRange`) move here whole, because the
 * component needs BOTH to hit-test a cell and the compiler needs both to place one: two copies of a
 * cell size is how a hover ends up reading out the neighbouring cell.
 */

import { emptyScene, group, pathNode, type Scene2D, type SceneNode } from "@commandagi/2d-core/2d/scene";
import { multiply, pathFromRect, rotation, translation } from "@commandagi/2d-core/2d/geometry";
import { clipChars, label, labelsOf, markedIndices, mixPaint, paint } from "./internal.js";
import type { LensCompileInput } from "./contract.js";

export interface MatrixData {
  values: number[][];
  rows: string[];
  cols: string[];
}

export interface MatrixLayout {
  /** Left label gutter, in px. */
  gutterL: number;
  /** Top label gutter, in px. */
  gutterT: number;
  /** Side of one square cell, in px. Zero when there are no columns to draw. */
  cell: number;
  /** The height the grid needs, when the caller did not fix one. */
  height: number;
}

export interface MatrixRange {
  min: number;
  max: number;
  diverging: boolean;
}

const GUTTER_T = 26;
const ROW_LABEL = { sizePx: 10 } as const;
/** Below this a row label is taller than its row, so it is dropped rather than overlapped. */
const MIN_CELL_FOR_ROW_LABELS = 12;
/** Column names are raked at 45°, which needs more room than a row name in a gutter. */
const MIN_CELL_FOR_COL_LABELS = 22;

/**
 * Read the several shapes callers actually send: `values`/`matrix`/`data` for the grid, `rows` and
 * `cols`/`columns` for the names, with a single `labels` serving BOTH axes when the grid is square-ish.
 * Copied verbatim from the renderer this replaces, so no saved `.vizx` loses its labels.
 *
 * Rows may be ragged and cells may be non-numeric; a cell that is neither becomes `NaN` and is drawn as
 * an explicit hole rather than as a zero, because "no measurement" and "measured zero" are different
 * facts and a heatmap that conflates them lies about its own coverage.
 */
export function parseMatrix(data: unknown): MatrixData | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const raw = (d.values ?? d.matrix ?? d.data) as unknown;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const values: number[][] = [];
  let maxCols = 0;
  for (const row of raw) {
    if (!Array.isArray(row)) return null;
    const r = row.map((x) => {
      const n = Number(x);
      return Number.isFinite(n) ? n : NaN;
    });
    maxCols = Math.max(maxCols, r.length);
    values.push(r);
  }
  return {
    values,
    rows: labelsOf(d.rows ?? d.labels, values.length),
    cols: labelsOf(d.cols ?? d.columns ?? d.labels, maxCols),
  };
}

/** The grid geometry for a given box width. The single source of truth for both the compiler and the
 *  component's pointer maths. */
export function matrixLayout(width: number, nRows: number, nCols: number, height?: number): MatrixLayout {
  const gutterL = Math.min(120, Math.max(40, width * 0.22));
  const cell = nCols > 0 ? Math.max(6, Math.floor((width - gutterL - 6) / nCols)) : 0;
  return { gutterL, gutterT: GUTTER_T, cell, height: height ?? GUTTER_T + nRows * cell + 8 };
}

/**
 * The value range and whether it DIVERGES.
 *
 * `spec.min`/`spec.max` pin either end. Absent an explicit `spec.diverging`, a range that reaches below
 * zero is treated as diverging and symmetrised about zero.
 *
 * Note what "diverging" means here, because the name oversells it: the shade is `|value| / half`, so a
 * cell of −0.9 and a cell of +0.9 are drawn IDENTICALLY. That is the renderer's documented behaviour
 * ("a signed range diverges light→accent both ways") and it is preserved, but it means the ramp encodes
 * magnitude only and the sign is not recoverable from the picture.
 */
export function matrixRange(values: readonly (readonly number[])[], spec?: Record<string, unknown>): MatrixRange {
  let mn = Infinity;
  let mx = -Infinity;
  for (const row of values)
    for (const x of row) {
      if (!Number.isFinite(x)) continue;
      if (x < mn) mn = x;
      if (x > mx) mx = x;
    }
  if (!Number.isFinite(mn)) return { min: 0, max: 1, diverging: false };
  const diverging = spec?.diverging != null ? Boolean(spec.diverging) : mn < 0;
  const half = Math.max(Math.abs(mn), Math.abs(mx));
  return {
    min: spec?.min != null ? Number(spec.min) : diverging ? -half : mn,
    max: spec?.max != null ? Number(spec.max) : diverging ? half : mx,
    diverging,
  };
}

/** Where a value sits on the 0..1 ramp. A zero-width range is a real input (every cell equal), and it
 *  maps everything to the low end rather than dividing by zero. */
export function matrixRatio(value: number, range: MatrixRange): number {
  const span = range.max - range.min || 1;
  const ratio = range.diverging
    ? Math.abs(value) / (Math.max(Math.abs(range.min), Math.abs(range.max)) || 1)
    : (value - range.min) / span;
  return Math.max(0, Math.min(1, ratio));
}

export function compileMatrixScene(input: LensCompileInput): Scene2D | null {
  const parsed = parseMatrix(input.data);
  if (!parsed) return null;

  const nRows = parsed.values.length;
  const nCols = parsed.cols.length;
  const { width: w } = input.extent;
  if (!(w > 0) || nCols === 0) return null;
  const geom = matrixLayout(w, nRows, nCols, input.extent.height);
  if (geom.cell <= 0 || !(geom.height > 0)) return null;

  const pal = input.palette;
  const range = matrixRange(parsed.values, input.spec);
  const { hover, highlighted } = markedIndices(input.interaction);
  const marked = new Set(highlighted);
  if (hover != null) marked.add(hover);
  const hoverRow = hover != null ? Math.floor(hover / nCols) : null;
  const hoverCol = hover != null ? hover % nCols : null;

  const scene = emptyScene({ x: 0, y: 0, width: w, height: geom.height });
  const cells: SceneNode[] = [];
  const rings: SceneNode[] = [];

  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      const x = geom.gutterL + c * geom.cell;
      const y = geom.gutterT + r * geom.cell;
      const raw = parsed.values[r]?.[c];
      const rect = pathFromRect({ x, y, width: geom.cell - 1, height: geom.cell - 1 });
      if (raw == null || !Number.isFinite(raw)) {
        // A hole, drawn in the panel shade: no measurement, not a measured zero.
        cells.push(pathNode(`cell-${r}-${c}`, rect, { fill: paint(pal, "panel"), label: "no value" }));
        continue;
      }
      cells.push(
        pathNode(`cell-${r}-${c}`, rect, {
          fill: mixPaint(pal, "panel", "accent", 0.08 + matrixRatio(raw, range) * 0.92),
          label: `${parsed.rows[r] ?? r} × ${parsed.cols[c] ?? c}`,
        }),
      );
      if (marked.has(r * nCols + c)) {
        rings.push(
          pathNode(
            `ring-${r}-${c}`,
            pathFromRect({ x: x + 1, y: y + 1, width: geom.cell - 3, height: geom.cell - 3 }),
            { stroke: { paint: paint(pal, "accent"), width: 2 } },
          ),
        );
      }
    }
  }

  const nodes: SceneNode[] = [group("cells", cells, { label: "heatmap" })];
  if (rings.length) nodes.push(group("markers", rings, { label: "selection" }));

  if (geom.cell >= MIN_CELL_FOR_ROW_LABELS) {
    const rowLabels: SceneNode[] = [];
    for (let r = 0; r < nRows; r++) {
      rowLabels.push(
        label(
          `rowlab-${r}`,
          clipChars(parsed.rows[r] ?? "", 18),
          { x: geom.gutterL - 5, y: geom.gutterT + r * geom.cell + geom.cell / 2 },
          "right",
          "middle",
          paint(pal, hoverRow === r ? "text" : "textSoft"),
          ROW_LABEL,
        ),
      );
    }
    nodes.push(group("row-axis", rowLabels, { label: "row names" }));
  }

  if (geom.cell >= MIN_CELL_FOR_COL_LABELS) {
    const colLabels: SceneNode[] = [];
    for (let c = 0; c < nCols; c++) {
      // Raked back 45°: the label is laid out horizontally and the GROUP is rotated, so the text plan
      // stays a plain left-to-right line and only its placement is oblique.
      colLabels.push(
        group(
          `collab-${c}`,
          [
            label(
              `collab-text-${c}`,
              clipChars(parsed.cols[c] ?? "", 12),
              { x: 0, y: 0 },
              "left",
              "middle",
              paint(pal, hoverCol === c ? "text" : "textSoft"),
              ROW_LABEL,
            ),
          ],
          {
            transform: multiply(
              translation(geom.gutterL + c * geom.cell + geom.cell / 2, geom.gutterT - 4),
              rotation(-Math.PI / 4),
            ),
          },
        ),
      );
    }
    nodes.push(group("col-axis", colLabels, { label: "column names" }));
  }

  scene.nodes = nodes;
  scene.source = { domain: "lens", node: "matrix" };
  return scene;
}
