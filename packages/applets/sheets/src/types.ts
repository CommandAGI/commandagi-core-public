// Sheet — the universal tabular document model. Pure, server-safe (no DOM/React). One Workbook
// (declared by its code, `.sheet.tsx`) of sheets, where a sheet is backed by EITHER an editable grid (cells + first-party
// formulas) OR a data source — a queryable/projected VIEW over something else. The data-source union is
// where "all sorts of big-data formats AND surfaces of other data" lives: a Drive file (parquet/csv/
// sqlite…), an embedded/remote database, an HTTP/API endpoint, or a live platform *surface* (threads,
// events, devices, snapshots…). The same Workbook can mix editable grids and giant read-only datasets,
// and a grid formula can reference a dataset sheet.

export type SheetId = string;

export interface WorkbookMeta {
  title?: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface Workbook {
  format: "workbook";
  version: 1;
  sheets: Sheet[];
  meta?: WorkbookMeta;
}

export type Sheet = GridSheet | DataSheet;
export type SheetKind = Sheet["kind"];

interface SheetBase {
  id: SheetId;
  name: string;
  color?: string; // tab color (status palette only)
}

// ── Editable grid sheet (the classic spreadsheet) ─────────────────────────────
export type CellValue = string | number | boolean | null;
export interface CellFormat {
  numFmt?: string; // e.g. "0.00", "$#,##0", "0%", "yyyy-mm-dd"
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  bg?: string;
  color?: string;
  wrap?: boolean;
}
export interface Cell {
  /** literal value (when not a formula). */
  v?: CellValue;
  /** formula source beginning with "=" (the engine computes the displayed value). */
  f?: string;
  fmt?: CellFormat;
}
export interface GridSheet extends SheetBase {
  kind: "grid";
  rows: number;
  cols: number;
  /** sparse map keyed by A1 reference ("A1", "B12", …). */
  cells: Record<string, Cell>;
  colWidths?: Record<number, number>; // 0-based column index → px
  rowHeights?: Record<number, number>;
  frozen?: { rows: number; cols: number };
  /** The sheet's charts, in the order its code declares them. */
  charts?: SheetChart[];
  /** The sheet's pivot tables, in the order its code declares them. */
  pivots?: SheetPivot[];
  /** The sheet's filter: the rows of its range that fail a criterion are hidden. */
  filter?: SheetFilter;
}

// ── A grid sheet's elements besides its cells ─────────────────────────────────
// Each `…Element` type is the one declaration of an element's attributes: scripts/workbench/schemas.mjs generates the
// SDKs' schema from it (`workbook-schema.ts`, `workbook_schema.py`, `workbook_schema.json`), and the SDKs' readers check a
// `<chart>`, `<pivot>`, `<filter>` and `<criterion>` against it. A range is local to the element's sheet, so renaming
// the sheet breaks nothing.

export type ChartKind = "bar" | "line" | "area" | "scatter" | "pie";

/** A chart of a range of its sheet. */
export interface ChartElement {
  /** The chart's name: what the Chart view lists. No two charts of a workbook share one. */
  name: string;
  /**
   * The cells the chart reads, as an A1 range whose first row names the fields (`A1:C5`).
   * @pick range
   */
  range: string;
  /**
   * How the values are drawn. A pie draws the first series only.
   * @default "bar"
   */
  kind: ChartKind;
  /**
   * The field whose values label the points. Absent: the points are numbered.
   * @pick field
   */
  category?: string;
  /**
   * The fields whose values are drawn, one series each.
   * @pick series
   * @minItems 1
   */
  series: string[];
  /** The text above the plot. Absent: none. */
  title?: string;
  /** The cell at the chart's top left corner on its sheet (`E2`). Absent: the cell right of its range. */
  at?: string;
  /**
   * The chart's width on its sheet.
   * @unit px
   * @default 480
   * @exclusiveMinimum 0
   */
  width?: number;
  /**
   * The chart's height on its sheet.
   * @unit px
   * @default 300
   * @exclusiveMinimum 0
   */
  height?: number;
}

/** A chart in a workbook: the element, and an id that lasts while the workbook is open. */
export type SheetChart = ChartElement & { id: string };

export type AggFn = "sum" | "count" | "avg" | "min" | "max" | "first";

/** A pivot table of a range of its sheet. It is computed from the cells when it is shown: the code holds no result. */
export interface PivotElement {
  /** The pivot table's name: what the Pivot view lists. No two pivot tables of a workbook share one. */
  name: string;
  /**
   * The source cells, as an A1 range whose first row names the fields.
   * @pick range
   */
  range: string;
  /**
   * The field whose values become the rows.
   * @pick field
   */
  rows: string;
  /**
   * The field whose values become the columns. Absent: one column of values.
   * @pick field
   */
  columns?: string;
  /**
   * The field whose values are aggregated.
   * @pick field
   */
  value: string;
  /**
   * How the values of one group become one number.
   * @default "sum"
   */
  aggregate: AggFn;
}

export type SheetPivot = PivotElement & { id: string };

export type FilterTest = "equals" | "notEquals" | "contains" | "greater" | "less" | "blank" | "notBlank";

/** A filter of a sheet: the rows of `range` under its first row stay shown only while they pass every criterion. */
export interface FilterElement {
  /** The filtered cells, as an A1 range whose first row is the header (`A1:C20`). The header row is never hidden. */
  range: string;
}

/** One column's test in a filter. A column has at most one. */
export interface FilterCriterion {
  /** The column the test reads, by its letter (`B`). It is a column of the filter's range. */
  column: string;
  /**
   * What a row's cell must do to stay shown. Text compares without case; `greater` and `less` compare numbers, and a
   * cell that is not a number fails them.
   */
  test: FilterTest;
  /** What the cell is compared with. `blank` and `notBlank` take none. */
  value?: string | number;
}

export interface SheetFilter extends FilterElement {
  criteria: FilterCriterion[];
}

// ── Data-source sheet (big data + surfaces of other data) ─────────────────────
export type DataFormat =
  | "parquet"
  | "arrow"
  | "feather"
  | "csv"
  | "tsv"
  | "json"
  | "ndjson"
  | "avro"
  | "orc"
  | "sqlite"
  | "duckdb"
  | "xlsx"
  | "auto";
/**
 * Remote engines we can ACTUALLY serve from a Cloudflare Worker. Workers can't open raw TCP sockets,
 * so there's no native Postgres/MySQL/BigQuery/… driver here — only `http`: a user-given URL whose
 * body (CSV/JSON/NDJSON/Parquet) is fetched server-side and loaded into the shared DuckDB Workbench,
 * so it's fully SQL-queryable. (If a TCP-DB tier ever exists — Hyperdrive — extend this then.)
 */
export type RemoteEngine = "http";
/**
 * A first-class platform surface exposed as a queryable table (the "surfaces of other data"). Each
 * entry has a real per-surface API route that flattens live platform data into typed columns + rows.
 */
export type PlatformSurface =
  | "threads"
  | "devices"
  | "snapshots"
  | "drive"
  | "notifications"
  | "marketplace"
  | "credits";

export type DataSourceRef =
  /** A Drive file — `self` (this workbook's primary file) or a sibling by name. */
  | { kind: "file"; ref: "self" | string; format?: DataFormat }
  /** A remote HTTP/API endpoint returning CSV/JSON/NDJSON/Parquet, fetched + loaded server-side. */
  | { kind: "remote"; engine: RemoteEngine; url?: string; table?: string; format?: DataFormat }
  /** A live platform surface, tabularized by the API. */
  | { kind: "surface"; surface: PlatformSurface; params?: Record<string, unknown> };

export interface DataSheet extends SheetBase {
  kind: "data";
  source: DataSourceRef;
  /** optional SQL/transform applied over the source (DuckDB dialect for files; engine dialect for remote). */
  query?: string;
  /** UI: pinned column order / widths / sort — view state, not data. */
  view?: {
    sort?: { col: string; dir: "asc" | "desc" }[];
    widths?: Record<string, number>;
    hidden?: string[];
  };
}

/** The Sheet editor's surfaced modes. */
export type SheetModeId = "grid" | "data" | "pivot" | "chart";
