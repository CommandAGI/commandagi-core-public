/** Types for statistics.js, series declared once and their values as CSV that only grows (docs/statistics.md). */
export declare const TOPICS: readonly string[];
export declare const CATALOG_COLUMNS: readonly string[];
export declare const DEMAND_COLUMNS: readonly string[];
export declare const VALUE_COLUMNS: readonly string[];
export declare function csvText(rows: Record<string, unknown>[], columns: readonly string[]): string;
export declare function appendText(rows: Record<string, unknown>[], endsWithNewline?: boolean): string;
export declare const keyOf: (row: Record<string, unknown>) => string;
export declare function csvObjects(text: string): Record<string, string>[];
export declare function parseSeries(series: unknown): { scheme: string; id: string };
export declare function valuesFile(topic: string, series: string): string;
export declare function freqLetter(f: unknown): string | null;
export declare function demandProblems(rows: Record<string, string>[]): string[];
export declare function statisticsGraph(demand: Record<string, string>[], folders: Iterable<string>): Record<string, unknown> & { sources: unknown[] };
export declare const SERIES_RECORD_CLASS: string;
/** The records of the rows appended to a values file at byte `offset` (docs/statistics.md § a followed series). */
export declare function seriesRecords(
  appended: string,
  offset: number,
  opts?: { terms?: string[] },
): { thread: string; seq: number; key: string; class: string; at: string; title: string; body: { about: string; data: Record<string, unknown>; quality: Record<string, unknown>; terms: string[] } }[];
/** Flows: edges with a quantity, a unit and a period, `flows/<kind>/<dataset>.csv` (docs/statistics.md § flows). */
export declare const FLOW_COLUMNS: readonly string[];
export declare const FLOW_KINDS: readonly string[];
export declare const MEASURES: readonly string[];
export declare const DIRECTIONS: Readonly<Record<string, string>>;
export declare const FLOW_HISTORY_COLUMNS: readonly string[];
export declare function addFlowHistory(held: Map<string, unknown>, row: Record<string, unknown>): void;
export declare function flowHistoryText(held: Map<string, unknown>): string;
export declare function flowRowsOfHistory(row: Record<string, string>): Record<string, unknown>[];
export declare const FLOW_EDGES: Readonly<Record<string, unknown>>;
export declare function isFlowUnit(unit: unknown): boolean;
export declare function flowFile(kind: string, dataset: string): string;
export declare function checkFlow(row: Record<string, unknown>): string[];
export declare function sumFlows(rows: { quantity: number; unit: string; measure?: string; at?: string; valid_from?: string }[]): { quantity: number; unit: string | null; n: number };
export declare function flowTotals(
  edges: { from: string; to: string; kind: string; label?: string; quantity?: number; unit?: string; at?: string; data?: unknown; history?: { at: string; values: Record<string, unknown> }[] }[],
  node: string,
): { side: 'out' | 'in'; kind: string; metric: string; unit: string; measure: string; reporter: string; dimensions: string; edges: number; periods: { at: string; quantity: number; n: number }[] }[];
/** BEA's input-output tables as flows (docs/statistics.md § flows, "input-output"). */
export declare const IO_FLOWS: Readonly<{ use: string; supply: string }>;
export declare const IO_SCRAP: string;
export declare const IO_NONCOMPARABLE: string;
export declare function flowsOfBeaInputOutput(
  records: { key: string; class: string; data?: Record<string, unknown> }[],
  read: { source: string; evidence: string; observedAt: string; reader: string },
): { rows: Record<string, unknown>[]; ends: Map<string, { id: string; label: string; type: string; code: string; class: string; level: string; source: string; evidence: string }>; skipped: number; problems: string[] };
export declare function ioEndRecords(ends: Map<string, Record<string, unknown>>, read: { observedAt: string; reader: string }): Record<string, string>[];
