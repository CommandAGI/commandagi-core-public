/** Types for realtime-prices.js: the realtime models' pass-through price rows (docs/realtime-agents.md § money). */
import type { RealtimePrices } from "./realtime.js";

export interface PassthroughUsage {
    unit: string;
    micros: number;
}

export interface PassthroughPrice {
    provider: string;
    service: string;
    currency: "USD";
    oneTimeMicros: number;
    monthlyMicros: number;
    usage: PassthroughUsage[];
    source: "provider-list-price" | "provider-quote";
    checkedAt: string;
    marginRule: "round-up";
    sourceUrl?: string;
    confirmed?: boolean;
    note?: string;
}

export declare const REALTIME_PRICES: readonly PassthroughPrice[];
export declare function realtimePriceOf(provider: string, model: string): PassthroughPrice | null;
export declare function realtimeRates(row: PassthroughPrice): RealtimePrices;
