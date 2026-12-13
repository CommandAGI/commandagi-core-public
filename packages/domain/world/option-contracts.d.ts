/** Types for option-contracts.js (an option contract's one spelling in a market file, and the venues' spellings of it). */
export interface OptionContract { underlying: string; expiry: string; right: 'C' | 'P'; strike: string; multiplier: string }
export const PLAIN_SYMBOL: RegExp;
export const SYMBOL: RegExp;
export const STANDARD_MULTIPLIER: string;
export function optionOf(sym: unknown): OptionContract | null;
export function symbolRefusal(sym: unknown): string | null;
export function optionSymbol(c: { underlying: string; expiry: string; right: string; strike: string | number; multiplier?: string | number }): string;
export function occOf(c: OptionContract): string;
export function fromOcc(s: unknown): string | null;
export function ibkrMonth(c: OptionContract): string;
export function ibkrMaturity(c: OptionContract): string;
