/** Types for economy-brief.js, the weekly economy brief's arithmetic (docs/statistics.md § the weekly economy brief). */
export declare const BRIEF_DIR: string;
export declare const Z_LARGE: number;
export declare const HISTORY: number;
export declare function briefPathOf(day: string, opts?: { visibility?: "public" | "private" }): string;
export interface Week { week: string; first: string; last: string }
export declare function weekOf(day: string): Week;
export declare function valueWeek(text: string, w: Week, opts?: { z?: number }): { rows: number; moves: Record<string, unknown>[] };
export declare function relationWeek(text: string, w: Week): { rows: number; opened: Record<string, unknown>[]; closed: Record<string, unknown>[] };
export declare function flowWeek(text: string, w: Week): { rows: number; added: Record<string, unknown>[] };
export declare function eventWeek(file: unknown, w: Week): Record<string, unknown>[];
export declare function keeperWeek(jsonl: string, w: Week): Record<string, { runs: number; failed: number; added: number }>;
export declare function citationProblems(markdown: string, resolve: (file: string, key: string) => boolean): string[];
export declare function csvHasRow(text: string, key: string): boolean;
