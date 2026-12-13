/** Types for shipping.js (docs/shipping.md): the one shipping interface. */
export interface Money { amount: number; currency: string }
export interface ShipAddress { country: string; postal?: string; city?: string; region?: string; line1?: string; line2?: string; name?: string; company?: string; phone?: string; email?: string; residential?: boolean }
/** `mm` absent: the size is not known, and only a `sizeless` provider (EasyPost) rates it. */
export interface Parcel { kg: number; mm?: [number, number, number] }
export interface CustomsItem { description: string; hs: string; origin: string; qty: number; value: Money; kg: number }
export interface Customs { contents: 'merchandise' | 'gift' | 'documents' | 'sample' | 'return' | 'other'; incoterm?: 'DDU' | 'DDP'; items: CustomsItem[]; signer?: string; eel?: string }
export type Want = { pick: 'cheapest' | 'fastest' } | { carrier: string; service?: string };
export interface Shipment { from: ShipAddress; to: ShipAddress; parcels: Parcel[]; value?: Money; customs?: Customs; want?: Want; date?: string }
export interface DutiesAndTaxes extends Money { duties?: number; taxes?: number; fees?: number }
export interface Quote {
  provider: string; account?: string; carrier: string; service: string; serviceName: string; cost: Money;
  transitDays: number | { min: number; max: number } | null; deliveryDate?: string; international: boolean;
  /** International only: what the destination charges on import, or null when the provider gave none. */
  dutiesAndTaxes?: DutiesAndTaxes | null;
  estimate: boolean; source: { name: string; url: string; effective?: string; read?: string; [k: string]: unknown };
  rateId?: string; shipmentId?: string; notes?: string[];
}
export interface TrackEvent { at: string | null; status: string; code?: string; description?: string; place?: string }
export const PROVIDER_IDS: readonly string[];
export const OPERATIONS: readonly string[];
export const ACTS: readonly string[];
export const TRACK_STATUSES: readonly string[];
export const SHIPMENT_CHANNEL: { id: string; dir: string; medium: string; format: string };
export function validateAddress(a: unknown, what?: string): ShipAddress;
export function validateParcel(p: unknown, what?: string): Parcel;
export function validateMoney(m: unknown, what?: string): Money;
export function validateCustoms(c: unknown, what?: string): Customs;
export function validateShipment(s: unknown): Shipment;
export function international(s: Shipment): boolean;
/** A place no shipment goes (shipping/destinations.js): which end, the place, its lists and their dated sources. */
export interface PlaceRefusal { end: 'to' | 'from'; country: string; place: string; postal?: string; lists: string[]; sources: { id: string; name: string; url: string; read: string }[]; read: string; notice: string; reason: string }
export const DESTINATIONS: { read: string; notice: string; sources: Record<string, { name: string; url: string; read: string }>; places: readonly { country: string; name: string; lists?: string[]; sources: string[]; postal?: { digits: number; prefixLength: number; regions: { name: string; prefixes: string[]; lists: string[] }[] } }[] };
export function placeRefusal(a: Partial<ShipAddress> | null | undefined, what?: 'to' | 'from'): PlaceRefusal | null;
export function destinationRefusal(s: Partial<Shipment> | null | undefined): PlaceRefusal | null;
export function serviceNameOf(carrier: string, code: string, o?: { given?: string | null; provider?: string | null }): string;
export function parseWant(w: unknown): Want;
export function wantText(w: Want): string;
export function daysOf(q: Quote): number | null;
export function landedOf(q: Quote): Money | null;
export function pickQuote(quotes: Quote[], want?: unknown): Quote | null;
export function quoteOf(q: Partial<Quote> & { provider: string; carrier: string; service: string; cost: Money; source: Quote['source'] }): Quote;
export class ProviderRefused extends Error { status: number; body: unknown; constructor(message: string, status: number, body?: unknown) }
export function bodyOf(answer: { status: number; body: unknown }, provider: string, words?: (b: unknown) => string | null): any;
export function eventOf(e: Partial<TrackEvent> & { status: string }): TrackEvent;
export function trackedStatus(events: TrackEvent[]): string;
export function actRecord(o: Record<string, unknown>): Record<string, unknown>;
export function actReply(o: Record<string, unknown>): Record<string, unknown>;
export function trackingRecords(have: unknown[], events: TrackEvent[], src: string): Record<string, unknown>[];
export function labelOf(records: unknown[]): Record<string, unknown> | null;
export function shippingBoundsRefusal(g: { carriers: string[]; maxCost?: number; currency?: string; perDay?: number }, act: { op: string; provider: string; cost?: Money | null; boughtToday?: number }): string | null;
