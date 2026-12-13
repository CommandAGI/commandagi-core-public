/** Types for money.js (money accounts: the catalog, the file, a money grant, a transfer's life, recurring payments, reconciliation). */
export type MoneyKind = 'checking' | 'savings' | 'money-market' | 'card' | 'loan' | 'credit-line' | 'brokerage' | 'payments' | 'wallet' | 'other';
export type Rail = 'ach' | 'wire' | 'book' | 'rtp' | 'check';
export type TransferState = 'recorded' | 'submitted' | 'pending' | 'settled' | 'needs-approval' | 'refused' | 'returned' | 'canceled' | 'unknown';
export type ConnectionMode = 'live' | 'sandbox';
export type Every = 'week' | 'month' | 'quarter' | 'year';
export type MoneyProviderId = 'stripe-financial-connections' | 'plaid' | 'stripe-treasury' | 'increase' | 'mercury' | 'brex' | 'teller' | 'chain' | 'venue';
export interface MoneyProvider {
  label: string;
  connect: 'link' | 'oauth' | 'token' | 'connection' | 'address';
  read: readonly string[];
  rails: readonly Rail[];
  cancel: boolean;
  settings: readonly string[];
  sandbox: boolean;
  /** Our service accounts' fields it needs (`plaid.CLIENT_ID`); the holder's sign-in is the holder's connection. */
  service: readonly string[];
}

export interface MoneyConnection { id: string; provider: MoneyProviderId; account: string; mode?: ConnectionMode }
export interface MoneyAt { connection: string; recipient: string }
export interface MoneyCounterparty { id: string; name: string; kind?: string; file?: string; at?: MoneyAt[] }
export interface MoneyRecurring { id: string; to: string; amount: string; rail: Rail; every: Every; day?: number; by: string; starts: string; ends?: string | null; memo?: string }
export interface MoneyAccountDoc {
  name: string; kind: MoneyKind; institution?: string | null; last4?: string | null; currency?: string | null;
  ledger?: string | null; books?: string | null; statements?: string | null; opened?: string | null; closed?: string | null; holder?: string | null;
  connections?: MoneyConnection[]; counterparties?: MoneyCounterparty[]; recurring?: MoneyRecurring[];
}

export interface MoneyBounds {
  accounts: string[]; rails: Rail[]; counterparties: string[];
  maxTransferCents: number; perDayCents: number; perMonthCents: number; perDayCount: number;
  currency: string; settings?: string[];
}
export type Minor = bigint | number | string;

export interface BalanceRecord { t?: string; current: string; available?: string | null; currency: string; asOf: string; provider?: string; serviceAccount?: string }
export interface TransactionRecord { t?: string; id: string; posted: string; amount: string; currency: string; description?: string; counterparty?: string; state: 'pending' | 'posted'; provider: string }

export interface Occurrence { id: string; date: string; period: string; key: string; to: string; amount: string; rail: Rail; by: string; memo: string | null }
export interface Reconciliation {
  text: string;
  entries: { key: string; date: string; text: string }[];
  assertion: string | null;
  disagreement: { on: string; commodity: string; books: string; institution: string; difference: string } | null;
  booked: string[];
  pending: string[];
}
export interface OverviewBalance { current: bigint; available: bigint | null; currency: string; asOf: string; from: string; provider: string | null }
export interface MoneyOverview {
  on: string;
  accounts: { file: string | null; name: string | null; kind: MoneyKind | null; institution: string | null; last4: string | null; currency: string | null; closed: boolean; balance: OverviewBalance | null; sandbox: { connection: string; current: string; currency: string; asOf: string }[]; problems: string[] }[];
  byKind: Partial<Record<MoneyKind, Record<string, bigint>>>;
  cash: Record<string, bigint>;
  owed: Record<string, bigint>;
  /** company-finance.js `runway(journal, { on })`, or null with no journal. */
  runway: Record<string, unknown> | null;
}

export const MONEY_KINDS: readonly MoneyKind[];
export const DEBT_KINDS: readonly MoneyKind[];
export const CASH_KINDS: readonly MoneyKind[];
export const RAILS: readonly Rail[];
export const TRANSFER_STATES: readonly TransferState[];
export const FINAL_STATES: readonly TransferState[];
export const CONNECTION_MODES: readonly ConnectionMode[];
export const EVERY: readonly Every[];
export const MONEY_PROVIDERS: Readonly<Record<MoneyProviderId, MoneyProvider>>;
export const MONEY_BOUND_KEYS: readonly (keyof MoneyBounds)[];
export function minorDigits(currency: string): number;
export function toMinor(amount: unknown, currency: string): bigint | null;
export function fromMinor(minor: Minor, currency: string): string;
export function validateMoneyAccount(doc: unknown): string[];
/** Throws a 400 naming the bound that is wrong. */
export function validateMoneyBounds(raw: unknown): MoneyBounds;
export function moneyBoundsRefusal(bounds: MoneyBounds, at: { file: string; rail: string; counterparty: string; cents: Minor; currency: string; dayCents?: Minor; monthCents?: Minor; dayCount?: number }): string | null;
/** `event`: a state a send or a read reported, or `lost`. Throws 409 for a move a transfer cannot make. */
export function nextTransferState(state: TransferState, event: TransferState | 'lost'): TransferState;
export function replacementRefusal(first: { id?: string; state: TransferState } | null | undefined): string | null;
export function dueOccurrences(recurring: MoneyRecurring, range: { from: string; to: string }): Occurrence[];
export function reconcile(journalText: string, transactions: TransactionRecord[], options: { ledger: string; balance?: BalanceRecord | null; counter?: { in?: string; out?: string }; commodity?: string | null }): Reconciliation;
export function moneyOverview(accounts: { file?: string; doc: MoneyAccountDoc; balances?: Record<string, BalanceRecord> }[], journal: object | null, options: { on: string }): MoneyOverview;
