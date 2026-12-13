/** Types for procurement.js (docs/procurement.md). */
export type NeedKind = 'part' | 'board' | 'print';
export interface Need {
  id: string;
  kind: NeedKind;
  qty: number;
  name?: string;
  mpn?: string;
  manufacturer?: string;
  skus?: Record<string, string>;
  files?: { gerbers: string; bom?: string; cpl?: string };
  layers?: number;
  widthMm?: number;
  heightMm?: number;
  thicknessMm?: number;
  assembly?: boolean;
  file?: string;
  material?: string;
  process?: string;
  massG?: number;
  sizeMm?: [number, number, number];
  /** The country a marketplace seller dispatches from (two letters). */
  shipFrom?: string;
}
export type Door = 'api' | 'link' | 'own';
export interface SupplierQuote {
  service: string;
  need: string;
  account: string | null;
  sku: string | null;
  qty: number;
  unitCents: number;
  cents: number;
  orderCents: number | null;
  currency: 'USD';
  stock: number | null;
  leadDays: [number, number] | null;
  door: Door;
  source: string;
  readAt: string;
  detail?: Record<string, unknown>;
  url?: string;
  /** A relisted store's storefront file (its address): the store sells, the file's holder is its booking agent. */
  storefront?: string;
  /** The upstream seller on a marketplace (`alibaba:<company id>`); absent for a single-seller supplier. */
  party?: string;
  /** The buyer's connected account the quote was read through; absent for a platform-account supplier. */
  connection?: string;
  /** Costs the supplier did not state (never 0): `freight` keeps the quote out of a plan. */
  unknownCosts?: UnknownCost[];
  /** Our revalidation window's end (ISO time). */
  expiresAt?: string;
}
export type UnknownCost = 'freight' | 'duties' | 'taxes';
export interface Refusal { service: string; need?: string; account?: string; reason: string }
export interface PlanOrder { service: string; party?: string; connection?: string; account: string | null; door: Door; needs: string[]; cents: number; orderCents: number | null; unknownCosts?: UnknownCost[] }
export interface Plan {
  lines: { need: string; quote: SupplierQuote }[];
  orders: PlanOrder[];
  uncovered: { need: string; reasons: string[] }[];
  totalCents: number;
  leadDays: [number, number] | null;
}
export interface PurchaseBounds { services: string[]; maxOrderCents: number; perDayCents: number; automatic?: boolean }
export const NEED_KINDS: readonly NeedKind[];
export const ORDER_STATES: readonly string[];
export const SPENDING_STATES: readonly string[];
export const OPEN_STATES: readonly string[];
export function validateNeed(n: unknown): Need;
export const UNKNOWN_COSTS: readonly UnknownCost[];
export const UNPLANNED_COSTS: readonly UnknownCost[];
export function orderGroupOf(q: Pick<SupplierQuote, 'service' | 'party' | 'connection' | 'account'>): string;
export function orderKey(subject: string, service: string, attempt?: number, party?: string | null, connection?: string | null): string;
export function quoteOf(q: Record<string, unknown>): SupplierQuote;
export function choosePlan(needs: Need[], quotes: SupplierQuote[], refusals?: Refusal[]): Plan;
export function validatePurchaseBounds(raw: unknown): PurchaseBounds;
export function purchaseBoundsRefusal(bounds: PurchaseBounds, act: { service: string; cents: number; todayCents: number }): string | null;
export function utcDay(ms: number): string;
export function boardFacts(bytes: Uint8Array, io: { readZip: unknown; parseGerber: unknown; inflateRaw?: unknown }): Promise<{ widthMm: number; heightMm: number; layers: number }>;
