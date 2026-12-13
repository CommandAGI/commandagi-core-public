/** Types for orders.js (orders from a market file: tickets, records, bounds, read-back). The venues: venues.d.ts. */
import type { Venue } from './venues.js';
export type OrderMode = 'sim' | 'paper' | 'live';
export type OrderState = 'accepted' | 'partial' | 'filled' | 'cancelled' | 'expired' | 'rejected' | 'failed' | 'unknown';
export type CancelState = 'requested' | 'rejected' | 'failed' | 'unknown';
export type OrderType = 'market' | 'limit' | 'stop' | 'stop-limit';
export type AmendState = 'requested' | 'rejected' | 'failed' | 'unknown';
/** The terms an amendment changes: at least one, and only what changes (a number or decimal text). */
export interface Amendment { qty?: number | string; limit?: number | string; tif?: string }
/** A checked ticket: its quantity, limit and stop are decimal text, as the file records them. */
/** A bracket's two exits, as an order-update's and a fill's `leg` name them. */
export type Leg = 'take-profit' | 'stop-loss';
export interface Ticket { sym: string; side: 'buy' | 'sell'; qty: string; type: OrderType; limit?: string; stop?: string; takeProfit?: string; stopLoss?: string; effect?: Effect; tif: string; venue: string; mode: OrderMode; connection?: string }
/** What an option order does to a position. */
export type Effect = 'open' | 'close';
export type MarketRecord = { kind: string; t?: string; [key: string]: unknown };
export interface CallSpec { method: string; path: string; query?: Record<string, string>; body?: unknown }
export interface PlatformCall { method: string; path: string; body: { method: string; path: string; query?: Record<string, string>; body?: unknown; maxBytes: number; account?: string } }
export interface VenueOrder { ref: string; client: string | null; sym: string; side: 'buy' | 'sell'; qty: number | null; filled: number; avgPrice: number | null; type: string; limit: number | null; tif: string | null; status: string; state: OrderState; submitted: string | null; order?: string | null; legs?: VenueLeg[] }
/** One exit of a bracket as the venue states it. */
export interface VenueLeg { leg: Leg; shared?: boolean; ref: string; client: string | null; filled: number; avgPrice: number | null; status: string; state: OrderState }
export interface VenueFill { ref: string; orderRef: string; client?: string | null; sym: string; side: 'buy' | 'sell'; price: number; qty: number; at: string | null }
export interface FileOrder extends Ticket { id: string; t: number; state: OrderState; ref?: string; error?: string; filled?: string; avg?: string; instrument?: string; by: string; grant: string; cancels: { id: string; ref: string; by: string; t: number; state: string; error?: string }[]; amends: { id: string; qty: string; limit?: string; tif: string; by: string; t: number; state: string; ref?: string; error?: string }[]; amended?: number; legs?: FileLeg[] }
/** One exit of a bracket in the file: its price, and what the venue last said of it. */
export interface FileLeg { leg: Leg; price: string; state: OrderState; ref?: string; filled?: string; avg?: string; error?: string; updated?: number }
export interface MarketGrantBounds { symbols?: string[] | null; maxQty?: number | string | null; maxNotional?: number | string | null; perDay?: number | null }
export const ORDER_MODES: readonly OrderMode[];
export const ORDER_STATES: readonly OrderState[];
export const FINAL_STATES: readonly OrderState[];
export const CANCEL_STATES: readonly CancelState[];
export const AMEND_STATES: readonly AmendState[];
export const BRACKET_TYPES: readonly OrderType[];
export const LEGS: readonly Leg[];
export const ORDER_ID: RegExp;
/** Any symbol a ticket may name: a plain symbol or an option contract (option-contracts.js). */
export const SYMBOL: RegExp;
export const EFFECTS: readonly Effect[];
export const VENUES: Readonly<Record<string, Venue>>;
export function validateTicket(t: unknown): Ticket;
export function marketBoundsRefusal(g: MarketGrantBounds, order: { sym: string; qty: number | string; notional?: string | number | null; placedToday?: number }): string | null;
export function orderRecord(o: { id: string; ticket: unknown; by: string; grant: string; account?: string | null; instrument?: string | null }): MarketRecord;
export function orderUpdate(o: { order: string; leg?: Leg; state: OrderState; mode: OrderMode; ref?: string; filled?: number | string; avg?: number | string; error?: string; src?: string }): MarketRecord;
export function cancelRecord(o: { id: string; venue: string; ref: string; order?: string; leg?: Leg; connection?: string; by: string; grant: string; account?: string | null }): MarketRecord;
export function cancelUpdate(o: { cancel: string; state: CancelState; mode: OrderMode; error?: string }): MarketRecord;
export function amendRefusal(o: FileOrder | undefined | null, changes?: Amendment): string | null;
export function amendedTicket(o: FileOrder, changes?: Amendment): Ticket;
export function amendRecord(o: { id: string; order: string; ticket: unknown; ref: string; connection?: string; by: string; grant: string; account?: string | null }): MarketRecord;
export function amendUpdate(o: { amend: string; state: AmendState; mode: OrderMode; ref?: string; error?: string }): MarketRecord;
export function validateOrderLine(r: MarketRecord): MarketRecord;
export function simFill(records: MarketRecord[], ticket: Ticket, at?: number): { state: 'filled'; price: string } | { state: 'expired'; reason: string };
export function notionalOf(records: MarketRecord[], ticket: Ticket): string | null;
export function lastPriceOf(records: MarketRecord[], ticket: Ticket): string | null;
export function ordersOf(records: MarketRecord[], at?: number | null): FileOrder[];
export function isPending(o: FileOrder): boolean;
/** Whether the order's entry may still rest at the venue. */
export function entryRests(o: FileOrder): boolean;
/** A bracket's resting exits whose own venue id the file holds. */
export function restingExits(o: FileOrder): FileLeg[];
/** The exit a cancel by `leg` names, or why it cannot be cancelled. */
export function exitToCancel(o: FileOrder, leg: string): { exit: FileLeg } | { error: string; status: 409 | 422 };
export function reconcile(records: MarketRecord[], input: { venue: string; connection?: string | null; venueOrders?: VenueOrder[]; fills?: VenueFill[]; missing?: string[] }): MarketRecord[];
export function simPositionsOf(records: MarketRecord[], at?: number | null): { sym: string; qty: number; avg: number }[];
