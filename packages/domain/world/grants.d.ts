/** Types for grants.js (the shape of one standing grant: what it may cover, checked by one validator). */
export type GrantVerb = 'open' | 'arm' | 'run' | 'send';
export type GrantKind = 'unit' | 'files' | 'outreach' | 'market' | 'shipping' | 'code' | 'money' | 'spend';
export interface SpendBounds {
    allowance: string;
    thread?: string;
    perMonthMilli: number;
    perDayMilli?: number;
    mayBuy?: string[];
}
export interface GrantScope {
    world?: string; units?: string[]; channels?: string[]; verbs?: GrantVerb[];
    folder?: string; files?: string[]; apps?: string[];
    venues?: string[]; symbols?: string[]; maxQty?: number; maxNotional?: number; perDay?: number;
    carriers?: string[]; maxCost?: number; currency?: string;
    code?: string[];
    accounts?: string[]; rails?: string[]; counterparties?: string[]; maxTransferCents?: number; perDayCents?: number;
    perMonthCents?: number; perDayCount?: number; settings?: string[];
    [field: string]: unknown;
}
export const VERBS: GrantVerb[];
export const SAFING: string[];
export const ACTOR_PRINCIPAL: RegExp;
export const CONTRACT_PRINCIPAL: RegExp;
export const CLOUD_ACCOUNT: RegExp;
export const ACCOUNT: RegExp;
export const PRINCIPAL: RegExp;
export const GRANT_ID: RegExp;
export const HHMM: RegExp;
export const MAX_HOURS: number;
export const CODE_RUNTIMES: string[];
export const SPEND_MILLI_PER_USD: number;
export const SPEND_BOUND_KEYS: string[];
export function validateSpendBounds(raw: unknown, what?: string): SpendBounds;
export function isCleanAddress(a: unknown): boolean;
export function isWorldAddress(a: unknown): boolean;
export function isFilePrefix(p: unknown): boolean;
/** Why `hours` is not a duration a page may grant, or null (absent: no expiry). */
export function hoursRefusal(hours: unknown): string | null;
export function grantKind(g: GrantScope): GrantKind;
/** Check what a grant covers; throws naming `what`. */
export function validateGrantScope<T extends GrantScope>(g: T, what?: string): T;
