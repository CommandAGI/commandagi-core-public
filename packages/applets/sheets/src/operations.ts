/**
 * THE WORKBOOK EDITOR'S OPERATIONS, declared once (docs/operations-and-tools.md).
 *
 * What each operation takes is its options type in `range-operations.ts` (`SortRangeOptions`, `InsertChartOptions`,
 * `FilterOptions`, `PivotTableOptions`, `ExportOptions`); its JSON Schema is generated from that type
 * (`range-operations.schemas.json`, scripts/workbench/schemas.mjs). The op panel's form, the agent tool (`sheet_<id>`,
 * tools.ts) and the Worker's handler all read it.
 *
 * Insert chart, Filter and Pivot table each write one element into the sheet's code (`<chart>`, `<filter>`, `<pivot>`,
 * elements.ts); the Chart view, the grid and the Pivot view show what that element says.
 *
 * The editor has no modal tools: Grid, Data, Pivot and Chart are views of one workbook, and a cell is edited where it
 * is selected. So `SHEETS_TOOLS` is empty.
 *
 * Pure: no React. The editor runs an operation on its store (one step of its history); the api Worker runs it on the
 * workbook its code declares and writes the result back into the code.
 */
import { defineOperation, operationMessages, rootSchema, type AgentSurface, type JsonSchema, type MessageTreeLike, type Operation, type Params, type SchemaDocument, type Tool } from "@commandagi/appkit-ui/operations/define";
import schemas from "./range-operations.schemas.json";
import { gridNamed, sortRange, type ExportOptions, type FilterOptions, type InsertChartOptions, type PivotTableOptions, type SortRangeOptions } from "./range-operations";
import { chartDefaults, hiddenRows, insertChart, insertPivot, pivotDefaults, setFilter } from "./elements";
import { isGrid } from "./document";
import type { Workbook } from "./types";
import en from "../messages/en/editors.sheets.json";

const OPTIONS = schemas as unknown as SchemaDocument;
const ROOT = "editors.sheets";

/** What an operation needs from where it runs: the editor's store, or the workbook the Worker read. */
export interface SheetsOperationContext {
  workbook(): Workbook;
  /**
   * Replace the workbook as one step (the editor's history; the Worker writes it into the code). `show`: the element
   * the step made, which the editor then shows in its view.
   */
  edit(label: string, next: Workbook, show?: { view: "chart" | "pivot"; sheet: string; id: string }): void;
  /** Write an export: the editor downloads it, the Worker returns its bytes. */
  exportFile(options: ExportOptions): unknown;
  /** The selection in the editor (absent in the Worker): the sheet's name and an A1 range. */
  focus?: { sheet: string; range: string };
}

export type SheetsOperation = Operation<Params, SheetsOperationContext, unknown>;

const options = (name: string) => rootSchema(OPTIONS, name);
const hasGrid = (ctx: SheetsOperationContext) => ctx.workbook().sheets.some(isGrid);

function op<P extends object>(o: Omit<Operation<P, SheetsOperationContext, unknown>, "label">): SheetsOperation {
  return defineOperation({ ...o, label: `${ROOT}.operations.${o.id}.label` }) as unknown as SheetsOperation;
}

export const SHEETS_OPERATIONS: readonly SheetsOperation[] = [
  op<SortRangeOptions>({
    id: "sortRange",
    icon: "List",
    params: options("SortRangeOptions"),
    when: hasGrid,
    run: (p, ctx) => {
      ctx.edit("Sort", sortRange(ctx.workbook(), p));
      return { sorted: p.range, by: p.by.toUpperCase(), descending: p.descending };
    },
  }),
  op<InsertChartOptions>({
    id: "insertChart",
    icon: "Chart",
    params: options("InsertChartOptions"),
    when: hasGrid,
    defaults: (ctx) => (ctx.focus ? chartDefaults(ctx.workbook(), ctx.focus.sheet, ctx.focus.range) : {}),
    run: (p, ctx) => {
      const { workbook, sheet, chart } = insertChart(ctx.workbook(), p);
      ctx.edit("Insert chart", workbook, { view: "chart", sheet: sheet.id, id: chart.id });
      return { chart: chart.name, sheet: sheet.name, range: chart.range };
    },
  }),
  op<FilterOptions>({
    id: "filter",
    icon: "Funnel",
    params: options("FilterOptions"),
    when: hasGrid,
    run: (p, ctx) => {
      const next = setFilter(ctx.workbook(), p);
      ctx.edit("Filter", next);
      const sheet = gridNamed(next, p.sheet);
      return { sheet: sheet.name, range: sheet.filter!.range, criteria: sheet.filter!.criteria, hiddenRows: hiddenRows(next, sheet).size };
    },
  }),
  op<PivotTableOptions>({
    id: "pivotTable",
    icon: "Grid",
    params: options("PivotTableOptions"),
    when: hasGrid,
    defaults: (ctx) => (ctx.focus ? pivotDefaults(ctx.workbook(), ctx.focus.sheet, ctx.focus.range) : {}),
    run: (p, ctx) => {
      const { workbook, sheet, pivot, result } = insertPivot(ctx.workbook(), p);
      ctx.edit("Pivot table", workbook, { view: "pivot", sheet: sheet.id, id: pivot.id });
      return { pivot: pivot.name, sheet: sheet.name, header: result.header, rows: result.body };
    },
  }),
  op<ExportOptions>({
    id: "export",
    icon: "Download",
    readOnly: true,
    params: options("ExportOptions"),
    defaults: (ctx) => (ctx.focus ? { sheet: ctx.focus.sheet } : {}),
    run: (p, ctx) => ctx.exportFile(p),
  }),
];

export const sheetsOperation = (id: string): SheetsOperation | undefined => SHEETS_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a workbook operation: `sheet_<id> { fileId, …its options }`. */
export const SHEETS_AGENT: AgentSurface = {
  prefix: "sheet",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: {
    properties: { fileId: { type: "string", description: "Drive id of the workbook (.sheet.tsx)" } },
    required: ["fileId"],
  },
  note: "Runs on the server over the workbook its code declares; an operation that changes the workbook writes it back into the code.",
};

export const SHEETS_TOOLS: readonly Tool<any>[] = [];

/** What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations). */
export const DECLARED = { operations: SHEETS_OPERATIONS, tools: SHEETS_TOOLS, agent: SHEETS_AGENT };

/**
 * The inspector of a chart or a pivot table that exists (the Chart and Pivot views' right dock): the fields of the
 * operation that inserts it, less its sheet (the element stays on its sheet), and its name, which an existing element
 * has. The names of the fields are that operation's.
 */
export function elementInspector(id: "insertChart" | "pivotTable"): { schema: JsonSchema; labels: { root: string; prefix: string } } {
  const operation = SHEETS_OPERATIONS.find((o) => o.id === id)!;
  const { sheet: _sheet, ...properties } = operation.params.properties ?? {};
  const required = [...(operation.params.required ?? []).filter((f) => f !== "sheet"), "name"];
  return { schema: { ...operation.params, properties, required }, labels: operationMessages(operation) };
}
