/** Types for company-sales.js (sales into the books: an order's events as hledger journal entries). */
export type SalesAccountKey = 'cash' | 'disputed' | 'deposits' | 'tax' | 'revenue' | 'shipping' | 'refunds' | 'chargebacks' | 'platformFees' | 'paymentFees' | 'disputeFees' | 'applicationFees' | 'bank';
export interface SalesSetting {
  journal: string;
  accounts?: Partial<Record<SalesAccountKey, string>>;
  commodities?: Record<string, string>;
}
export interface SalesOrder {
  id: string;
  number: string;
  currency: string;
  totalCents: number;
  taxCents?: number | null;
  shippingCents?: number | null;
  charge: string;
  platformFeeCents?: number | null;
  sellerTransferCents?: number | null;
  seller: string;
  paymentIntent?: string | null;
  session?: string | null;
  placedAt: number;
  paidEvent?: string | null;
  paymentFeeCents?: number | null;
  /** A pre-order's two charges (docs/api-worker.md § pre-order deposits); absent for an order charged whole. */
  preorder?: SalesPreorder | null;
}
export interface SalesPreorder {
  depositCents: number;
  depositTaxCents: number;
  depositSellerCents: number;
  depositFeeCents?: number | null;
  depositEvent: string | null;
  depositAt: number;
  balanceCents: number;
  balanceTaxCents: number;
  balanceSellerCents: number;
  balanceFeeCents?: number | null;
  balanceEvent: string | null;
  balanceAt: number | null;
  balancePaymentIntent: string | null;
}
export interface SalesEvent {
  id: string;
  kind: string;
  chargeId?: string | null;
  paymentIntent?: string | null;
  disputeId?: string | null;
  amountCents: number;
  feeCents?: number | null;
  transferReversedCents?: number | null;
  at: number;
}
export interface SalesEntry { key: string; date: string; text: string }
export declare const SALES_ACCOUNTS: Readonly<Record<SalesAccountKey, string>>;
export declare const SALES_ACCOUNT_TYPES: Readonly<Record<SalesAccountKey, string>>;
export declare const SALES_SETTING_DESCRIBE: string;
export declare function salesSettingOk(v: unknown): v is SalesSetting | null;
export declare function salesJournalPath(ref: unknown): string | null;
export declare function relativeRef(fromPath: string, toPath: string): string;
export declare function centsAmount(cents: number, commodity: string): string;
export interface SalesEntryOptions { accounts?: SalesSetting['accounts']; commodities?: Record<string, string>; by?: string; posted?: Map<string, number>; source?: { event: string; at: number } | null }
export interface SalesPayout { eventId: string; payoutId: string; amountCents: number; currency: string; at: number; account: string }
export declare function orderEntries(order: SalesOrder, events?: SalesEvent[], opts?: SalesEntryOptions): SalesEntry[];
export declare function platformEntries(order: SalesOrder, events?: SalesEvent[], opts?: SalesEntryOptions & { account: string }): SalesEntry[];
export declare function payoutEntry(payout: SalesPayout, opts?: { accounts?: SalesSetting['accounts']; commodities?: Record<string, string>; by?: string }): SalesEntry | null;
export declare function postedReversals(journalText: string | null | undefined): Map<string, number>;
export declare function postedKeys(journalText: string | null | undefined): Set<string>;
export declare function entriesToAppend(journalText: string | null | undefined, entries: SalesEntry[]): string;
export declare function salesJournalHeader(opts: { seller: string; accounts?: SalesSetting['accounts']; commodity?: string | null }): string;
