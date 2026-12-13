/** Types for revenue.js, CommandAGI's revenue as private daily series (docs/statistics.md § revenue is a set of private series). */
export declare const REVENUE_TOPIC: "capital";
export declare const REVENUE_SCHEME: "commandagi";
export declare const REVENUE_UNIT: "cents";
export declare const REVENUE_METRICS: Readonly<Record<string, string>>;
export declare const revenueSeries: (metric: string) => string;
export declare const revenueFile: (metric: string) => string;
export declare const dayOf: (ms: number) => string;
export interface RevenueFact {
  metric: string;
  id: string;
  atMs: number;
  cents: number;
  currency: string;
}
export declare const REFUSAL_WINDOW_MS: number;
export declare function refusalTopupFacts(
  sales: readonly (RevenueFact & { account: string })[],
  refusals: readonly { account: string; atMs: number }[],
): RevenueFact[];
export declare function invoiceRefundFacts(events: readonly { id: string; dueId: string; cents: number; atMs: number; currency?: string }[]): RevenueFact[];
export declare function revenueRows(
  facts: readonly RevenueFact[],
  opts: { from: string; to: string; observedAt: string; reader: string; only?: string[]; starts?: Record<string, string> },
): Promise<Array<Record<string, unknown> & { series: string }>>;
export declare function revenueAppend(tail: { text: string; offset: number }, rows: readonly Record<string, unknown>[]): { added: number; append: string | null; whole?: string };
export declare function lastDayHeld(tail: { text: string; offset: number }): string | null;
