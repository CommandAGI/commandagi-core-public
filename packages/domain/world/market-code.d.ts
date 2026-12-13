/** Types for market-code.js (a market file in code: read and written without running it). */
export type MarketLanguage = 'tsx' | 'py' | 'rs';
export const MARKET_FILE: RegExp;
export const DECIMAL: RegExp;
export const DECIMAL_FIELDS: Readonly<Record<string, readonly string[]>>;
export const MARKET_ATTRS: Readonly<Record<string, readonly string[]>>;
export function marketLanguage(path: unknown): MarketLanguage | null;
export function readMarketText(text: string, lang: MarketLanguage): {
  records: Record<string, unknown>[];
  lines: number[];
  problems: { line: number; message: string }[];
  open: boolean;
  insertAt: number | null;
};
export function recordText(record: Record<string, unknown>, lang: MarketLanguage, indent?: string): string;
export function emptyMarketText(lang: MarketLanguage, name?: string): string;
export function appendMarketText(text: string, lang: MarketLanguage, records: Record<string, unknown>[], opts?: { name?: string }): { text: string; at: number };
export function tailOf(text: string, lang: MarketLanguage): number;
