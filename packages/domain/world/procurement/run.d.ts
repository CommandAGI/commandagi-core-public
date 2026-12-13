/** Types for run.js (docs/procurement.md § the runner): the supplier calls, one way on every host. */
import type { Need, Refusal, SupplierQuote } from '../procurement.js';
import type { AccountMarks, AccountMove, ServiceAccount } from '../services.js';
export interface SupplierCallOptions {
  accountsOf?: (service: string) => ServiceAccount[];
  marks: AccountMarks;
  fetch: typeof fetch;
  now?: () => number;
  tokens?: Map<string, { token: string; until: number }>;
  /** Keeps a field a supplier replaces on each use (DigiKey's refresh token); run.js `sessionOf`. */
  keeper?: {
    get(id: string, field: string): Promise<{ value: string; basis: string } | null>;
    set(id: string, field: string, kept: { value: string; basis: string }): Promise<void>;
  };
  files?: (path: string) => Promise<Uint8Array | null>;
  onMove?: (m: AccountMove) => void;
}
/** A buyer's connected account as a buyer supplier is called with it (never its owner's other accounts). */
export interface BuyerConnection { id: string; accessToken: string }
export interface Supplier {
  service: string;
  name: string;
  kinds: string[];
  door: 'api' | 'link';
  access: string;
  needs: Record<string, string[]>;
  order?: unknown;
  status?: unknown;
  cancel?: unknown;
  /** A buyer supplier: called as the paying owner's connected account of this integration. */
  buyer?: string;
  takes?: (need: Need) => boolean;
}
export interface OrderInput {
  lines: { need: string; sku: string | null; qty: number; quote: SupplierQuote }[];
  shipTo: Record<string, unknown> | null;
  reference: string;
  needs: Need[];
}
export type Placed =
  | { state: 'submitted'; value: { supplierOrderId: string; chargedCents?: number; payment?: Payment; detail?: unknown }; account: string; environment: string }
  | { state: 'refused'; error: string; status: number; account: string; environment: string }
  | { state: 'unknown'; error: string; account: string; environment: string };
export interface Payment { state: string; url?: string; said?: string | null; reason?: string; at?: string }
export interface Package { carrier: string | null; number: string | null; url: string | null; status?: string; said?: string; events?: unknown[] }
export interface OrderRead { state: string | null; payment?: Payment; tracking?: Package[]; said: string | null; chargedCents?: number; detail?: Record<string, unknown> }
export const SUPPLIERS: Readonly<Record<string, Supplier>>;
export function needsOf(s: Supplier, op: string): string[];
export function quoteNeeds(needs: Need[], o: SupplierCallOptions & { suppliers?: string[] | null; shipTo?: Record<string, unknown> | null; connectionOf?: (service: string) => Promise<BuyerConnection | { refused: string } | null>; owner?: string }): Promise<{ quotes: SupplierQuote[]; refusals: Refusal[] }>;
export function readOrder(service: string, order: { supplierOrderId: string }, o: SupplierCallOptions & { account?: string | null; connection?: BuyerConnection | { id: string; accessToken: null } | null }): Promise<OrderRead>;
export function placeOrder(service: string, order: OrderInput, o: SupplierCallOptions & { account?: string | null; connection?: BuyerConnection | null; before?: (a: { account: string; environment: string }) => Promise<void> }): Promise<Placed>;
export function cancelOrder(service: string, order: { supplierOrderId: string }, o: SupplierCallOptions & { account?: string | null; connection?: BuyerConnection | { id: string; accessToken: null } | null; before?: (a: { account: string }) => Promise<void> }): Promise<{ state: 'cancelled' | 'refused' | 'unknown'; error?: string; status?: number; account: string }>;
export declare function partCheckout(venue: string): 'agent' | 'seller';
