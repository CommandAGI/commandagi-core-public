/** A host's report of its agents' cost (docs/agent-clis.md § a host's cost report): types for agent-cost-report.js. */
export interface CostReportRow {
  day: string;
  agent: string;
  harness: string;
  signIn: string | null;
  turns: number;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  costUsd: number | null;
  cost: "measured" | "estimated" | "unknown";
  costWay: "reported" | "catalog" | "plan-day" | "plan-split" | "plan-window" | "unknown";
  costWhy: string | null;
  weeklyUsed: number | null;
  weeklyCap: number | null;
  capShare: number | null;
}
export declare const REPORT_FILE: string;
export declare const REPORT_FOLDER: string;
export declare const REPORT_DAYS: number;
export declare const REPORT_EVERY_MS: number;
export declare const REPORT_MAX_ROWS: number;
export declare const REPORT_COLUMNS: readonly (keyof CostReportRow)[];
export declare function reportRowsOf(days: { day: string; members: Record<string, unknown>[] }[]): CostReportRow[];
export declare function reportProblem(row: unknown, i?: number): string | null;
export declare function reportCsv(rows: readonly Partial<CostReportRow>[]): string;
export declare function parseReportCsv(text: string): CostReportRow[];
