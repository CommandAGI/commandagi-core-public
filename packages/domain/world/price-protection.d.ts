export declare const PRICE_PROTECTION_SETTING: string;
export declare const PRICE_PROTECTION_DESCRIBE: string;
export interface PriceProtectionFields {
    z: number;
    marginBps: number;
    floorBps: number;
    capBps: number;
    unknownBps: number;
    lookbackDays: number;
    minReturns: number;
    staleDays: number;
}
export interface PriceProtectionPolicy extends PriceProtectionFields {
    name: string;
}
export type PriceProtectionTable = Record<string, Partial<PriceProtectionFields>>;
export declare const PRICE_PROTECTION_DEFAULTS: PriceProtectionTable;
export interface PricePoint {
    at: number;
    cents: number | null;
    tier?: string;
    inStock?: boolean;
}
export declare function policyTableOk(table: unknown): boolean;
export declare function policyFor(table: unknown, offer: { venue?: string; kind?: string }): PriceProtectionPolicy;
export declare function holdVolatility(points: readonly PricePoint[], input: { holdMs: number; lookbackMs: number; now: number }): {
    sigmaHold: number | null;
    returns: number;
    stockOuts: number;
    newestAt: number | null;
};
export type SpreadBasis = "observed" | "unknown" | "stock_out";
export interface QuotedSpread {
    spreadBps: number;
    spreadCents: number;
    sigmaHold: number | null;
    samples: number;
    basis: SpreadBasis;
    stockOuts: number;
    newestAt: number | null;
}
export declare function quoteSpread(input: { sellerCents: number; points: readonly PricePoint[]; policy: PriceProtectionPolicy; holdMs: number; now: number }): QuotedSpread;
export interface SpreadSettlement {
    heldCents: number;
    absorbedCents: number;
    excessCents: number;
    feeCents: number;
    chargedCents: number;
    realizedCents: number;
}
export declare function settleSpread(input: { sellerCents: number; spreadCents: number; liveCents: number }): SpreadSettlement;
export declare function serviceOfferKey(provider: string, params: unknown): string;
export declare function partOfferKey(venue: string, sku: string): string;
