/** Types for statistics-ask.js, asking for a statistics series (docs/statistics.md § demand). */
export declare const WDI_COUNTRIES: readonly string[];
export interface Ask {
  series: string;
  topic: string;
  subject?: string;
  adapter?: string;
  params?: Record<string, unknown>;
  countries?: string[];
  title?: string;
  unit?: string;
  frequency?: string;
  note?: string;
}
/** A row of demand.csv / asked.csv, every cell text. */
export type DemandRow = Record<"series" | "topic" | "adapter" | "params" | "subject" | "title" | "unit" | "frequency" | "asked_by" | "note", string>;
export declare function catalogRowIn(text: string, series: string): Record<string, string> | null;
export declare function catalogFiles(scheme: string, parts?: number): string[];
export declare function planAsk(
  ask: Ask,
  options?: { catalog?: Record<string, string> | null; held?: Record<string, string>[]; by: string; via?: string },
): { ok: true; row: DemandRow; existing?: undefined } | { ok: true; existing: Record<string, string>; row?: undefined } | { ok: false; problem: string };
export declare function askedTail(held: string | null, row: DemandRow): string;
export declare const TAIL_BYTES: number;
export declare const TAIL_GROWTH: number;
export interface Tail { text: string; offset: number; size: number }
export declare function tailRows(tail: { text: string; offset: number }): { held: Record<string, string>[]; base: string };
export declare function tailCovers(held: Record<string, string>[], rows: Record<string, unknown>[], offset: number): boolean;
export declare function keptTail(input: {
  demand: DemandRow;
  tail: Tail;
  records: unknown[];
  receipts: { url: string; sha256: string }[];
  observedAt: string;
  reader: string;
}): { covered: false; rows: Record<string, unknown>[]; added?: undefined; append?: undefined; whole?: undefined } | { covered: true; rows: Record<string, unknown>[]; added: number; append?: string; whole?: string };
export declare function freshAgainstStream(rows: Record<string, unknown>[]): {
  push(text: string): void;
  end(): { fresh: Record<string, unknown>[]; endsWithNewline: boolean };
};
export declare function receiptUrl(url: string): string;
export declare function demandOf<R extends Record<string, string>>(declared: R[], asked: R[]): R[];
export declare function readParamsOf(demand: { adapter: string; params?: string }, held: boolean | string): Record<string, unknown>;
export declare function askShapeProblem(ask: Partial<Ask>): string | null;
export declare const ASK_TOOL: {
  readonly name: "statistics_ask";
  readonly description: string;
  readonly inputSchema: { readonly type: "object"; readonly properties: Record<string, unknown>; readonly required: readonly string[]; readonly additionalProperties: false };
};
