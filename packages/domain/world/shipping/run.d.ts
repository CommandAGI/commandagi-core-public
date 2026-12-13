/** Types for run.js (docs/shipping.md § the runner): the shipping calls, one way on every host. */
import type { PlaceRefusal, Quote, Shipment, Want } from '../shipping.js';
import type { AccountMarks, AccountMove, ServiceAccount } from '../services.js';
export interface ShippingCallOptions {
  accountsOf?: (service: string) => ServiceAccount[];
  marks: AccountMarks;
  fetch: typeof fetch;
  now?: () => number;
  tokens?: Map<string, { token: string; until: number }>;
  onMove?: (m: AccountMove) => void;
  options?: Record<string, unknown>;
}
export const PROVIDERS: Readonly<Record<string, { id: string; name: string; carriers: string[]; service: string | null; operations: string[]; estimate?: boolean; sizeless?: boolean; needs?: Record<string, string[]> }>>;
export function sizeRefusal(provider: unknown, shipment: unknown): string | null;
export function needsOf(provider: unknown, op: string): string[];
export function offers(provider: unknown, op: string): boolean;
export function capabilities(): { id: string; name: string; carriers: string[]; operations: string[]; estimate: boolean; service?: string; needs?: Record<string, string[]> }[];
export function environmentOf(provider: unknown, fields: Record<string, string>): 'test' | 'production';
export function quoteShipment(input: unknown, o: ShippingCallOptions & { providers?: string[] | null; want?: unknown }): Promise<{ shipment: Shipment; international: boolean; want: Want; quotes: Quote[]; chosen: Quote | null; refused: { provider: string; account?: string; service?: string | null; reason: string; sanctioned?: boolean }[]; asked: string[]; sanctioned?: PlaceRefusal }>;
export function readWith(providerId: string, op: string, input: unknown, o: ShippingCallOptions): Promise<Record<string, any> & { provider: string; account: string }>;
export function actWith(providerId: string, op: string, input: unknown, o: ShippingCallOptions & { before?: (a: { account: string; environment: string }) => Promise<void> }): Promise<{ state: 'done' | 'refused' | 'unknown'; value?: any; error?: string; status?: number; account: string; environment: string }>;
