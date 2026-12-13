/** Who sees what of a published item (docs/sharing.md § the rule): types for audiences.js. */
export type Amount = "none" | "fact" | "summary" | "event";
export declare const AMOUNTS: readonly string[];
export declare function isAudience(audience: string): boolean;
export interface AudienceViewer {
  person: string | null;
  linked: boolean;
  groups: Map<string, { since: number; earlier: boolean }>;
}
export declare function pick<R extends { audience: string; amount: string; created: number }>(rows: readonly R[], viewer: AudienceViewer): R | null;
export declare function bodyAt(amount: string, body: unknown): { name?: string; line?: string; event?: unknown };
