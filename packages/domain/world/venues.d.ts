/** Types for venues.js (the venues an order can go to: what each is asked, how its answers read, a symbol's rules). */
import type { OrderMode, OrderState, OrderType, Leg, CancelState, AmendState, Ticket, CallSpec, PlatformCall, VenueOrder, VenueFill } from './orders.js';
export interface Venue { mode: OrderMode; paper?: boolean; integration?: string; gateway?: string; family?: string; tif: string[]; marketTif?: string[]; stopTif?: string[]; types: string[]; label: string; symbol?: string; publicBase?: string; bracket?: boolean; bracketTif?: string[]; noBracket?: string; options?: VenueOptions; noOption?: string }
/** What a venue takes of option contracts: the order types, the times in force, the one multiplier where its order can state no other, and whether an order must say it opens or closes. */
export interface VenueOptions { types: string[]; tif: string[]; spelling?: 'occ'; multiplier?: string; effect?: 'required' | 'sent' | 'inferred' }
export interface VenueAccount { currency: string; value: number | null; buyingPower: number | null; cash: number | null; equity: number | null; dayChange: number | null; dayChangePct: number | null; status: string | null }
export interface VenuePosition { sym: string; qty: number | null; side: 'long' | 'short'; avg: number | null; price: number | null; value: number | null; pl: number | null; plPct: number | null }
export interface SymbolRules { tradable?: boolean | null; why?: string | null; marketOk?: boolean; tick?: string | null; tickBelow1?: string; minPrice?: string | null; maxPrice?: string | null; lot?: string | null; minQty?: string | null; maxQty?: string | null; minNotional?: string | null; maxNotional?: string | null; minNotionalMarket?: boolean; fractionalTif?: string[] | null; last?: number | null; multiplier?: string | null }
export type Verdict = { state: OrderState; ref?: string; error?: string };
export type CancelVerdict = { state: CancelState; error?: string };
/** The answer to an amendment: the venue taking it is `requested`, with the id it gave the order where it replaced it. */
export type AmendVerdict = { state: AmendState; ref?: string; error?: string };
/** The platform proxy's answer: 200 `{ ok: true, body }`, 502 `{ status, body }` (the venue's own non-2xx), else `{ error }`. */
export type Envelope = { status: number; json: any };
export interface VenueContext { account?: string; label?: string; accounts?: string[]; paper?: boolean | null; [k: string]: unknown }
export interface VenueSession {
    venue: string;
    read(spec: CallSpec): Promise<unknown>;
    context(): Promise<VenueContext>;
    rules(sym: string): Promise<{ rules: SymbolRules } | { refusal: string } | { unread: string }>;
    price(sym: string): Promise<number | null>;
    instrument(t: Ticket): Promise<string | null>;
    place(t: Ticket, id: string, instrument?: string | null): Promise<Verdict>;
    cancel(ref: string, sym?: string | null): Promise<CancelVerdict>;
    /** Replace a resting order's terms, once: `t` is the ticket the order would then have. */
    amend(t: Ticket, ref: string, instrument?: string | null): Promise<AmendVerdict>;
    account(): Promise<{ account: VenueAccount; positions: VenuePosition[]; open: VenueOrder[]; more?: string }>;
    states(pending: { id: string; ref?: string; sym: string; t: number }[], known?: VenueOrder[]): Promise<{ venueOrders: VenueOrder[]; missing: string[]; problems: string[] }>;
    fills(since: string, pending: { id: string; sym: string }[]): Promise<{ fills: VenueFill[]; itemized: boolean; problems: string[] }>;
}
export const VENUES: Readonly<Record<string, Venue>>;
export function venueIds(): string[];
export function typesOf(venue: string): string[];
export function tifsOf(venue: string, type: string, bracket?: boolean, option?: boolean): string[];
/** The order types a venue takes for an option contract (none where it takes no option). */
export function optionTypesOf(venue: string): string[];
export const ORDER_TYPES: readonly OrderType[];
export const LIMIT_TYPES: readonly OrderType[];
export const STOP_TYPES: readonly OrderType[];
export const BRACKET_TYPES: readonly OrderType[];
export const LEGS: readonly Leg[];
/** A bracket leg's client order id where the venue lists each leg as an order of its own (IBKR). */
export function legClient(id: string, leg: Leg): string;
export function venueOfConnection(integrationId: string, meta: Record<string, unknown> | null | undefined): string | null;
/** What a venue write through the platform's proxy is: the principal it is for, its grant and its record (the proxy's
 *  one rule, data/market-actions.ts `venueWriteRefusal`). */
export interface VenueAct { principal: string; venue: string; kind: 'order' | 'cancel' | 'amend' | 'read'; grant: string; record: string; ticket?: { sym: string; qty: string; notional?: string | null } }
export function platformCall(venue: string, spec: CallSpec, connection?: string, act?: VenueAct | null): PlatformCall;
export function errorText(body: unknown): string;
export function decimal(x: unknown): { n: bigint; s: number } | null;
export function multipleOf(value: number | string, step: number | string | null | undefined): boolean;
export function compareDecimal(a: number | string, b: number | string): -1 | 0 | 1 | null;
export function plain(x: number | string): string;
export function times(a: number | string | null | undefined, b: number | string | null | undefined): string | null;
export function adapterOf(venue: string): any;
export function rulesRefusal(rules: SymbolRules | null | undefined, t: Ticket, price?: number | string | null): string | null;
export function readVenue(status: number, json: unknown, venue?: string): Verdict;
export function readCancel(status: number, json: unknown, venue?: string): CancelVerdict;
export function readAmend(status: number, json: unknown, venue?: string): AmendVerdict;
export class VenueError extends Error { status: number; missing: boolean; constructor(message: string, o?: { status?: number; missing?: boolean }) }
export function venueSession(venue: string, io: { send: (spec: CallSpec) => Promise<Envelope>; sendPublic?: ((url: string) => Promise<{ status: number; body: unknown }>) | null }): VenueSession;
