/** Types for market.js (the market file's records, only what its callers outside the workbench use). */
import type { MarketRecord, OrderMode, VenueOrder } from './orders.js';
import type { VenueAccount, VenuePosition } from './venues.js';
/** A market file's name: `<name>.market.tsx`, `.market.py` or `.market.rs`. */
export const MARKET_FILE: RegExp;
/** Plain decimal text, the form of every price and quantity of a record. */
export const DECIMAL: RegExp;
export function marketLanguage(path: unknown): 'tsx' | 'py' | 'rs' | null;
export function isMarketPath(path: unknown): boolean;
export const MARKET_KINDS: readonly string[];
export function validateMarketRecord(r: unknown): MarketRecord & { t: string };
/** `at`: the file's path or address (it says the language), or the language itself. */
export function parseMarket(text: string, at: string): { records: (MarketRecord & { t: string })[]; problems: { line: number; message: string }[]; open: boolean };
/** A venue account as a read-back found it (venues.js `account`, `position` and `order`): recorded in the file. */
export interface AccountRecord extends MarketRecord {
  kind: 'account';
  venue: string;
  mode: OrderMode;
  connection?: string;
  currency?: string;
  status?: string;
  value?: string;
  buyingPower?: string;
  cash?: string;
  equity?: string;
  dayChange?: string;
  dayChangePct?: string;
  positions?: { sym: string; side?: 'long' | 'short'; qty: string; avg?: string; price?: string; value?: string; pl?: string; plPct?: string }[];
  open?: Record<string, string>[];
  problems?: string[];
}
export function accountRecord(a: {
  venue: string;
  mode: OrderMode;
  connection?: string | null;
  account?: Partial<VenueAccount>;
  positions?: VenuePosition[];
  open?: VenueOrder[];
  problems?: string[];
}): AccountRecord;
export function sameAccountReading(prev: AccountRecord | null | undefined, next: AccountRecord): boolean;
export function accountOf(
  records: MarketRecord[],
  at: { venue: string; connection?: string | null },
  asOf?: number | null,
): (AccountRecord & { t: number }) | null;
