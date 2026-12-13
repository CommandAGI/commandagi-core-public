export declare const STOREFRONT_FILE: RegExp;
export declare const OWN_VENUE: string;
export declare const RELISTED_HOLD: string;
export type StorefrontCheckout = "agent" | "seller";
export declare const CHECKOUTS: readonly StorefrontCheckout[];
export declare function isStorefrontFile(path: string | null | undefined): boolean;
export declare function holdMs(term: string): number;
export interface StorefrontOffer {
    name: string;
    kind: "service" | "good";
    price?: string;
    unit?: string;
    codes?: string[];
    tags?: string[];
}
export interface StorefrontDoc {
    name: string;
    venue: string;
    seller: string;
    sellerRecord?: string;
    sellerId?: string;
    url?: string;
    source?: string;
    checkout?: StorefrontCheckout;
    /** The banner of the profile: a ref to a picture, or a colour (`#1f6feb`). */
    banner?: string;
    hold?: string;
    mirror?: { listings: string; read?: string };
    offers?: StorefrontOffer[];
}
export interface Storefront extends StorefrontDoc {
    offers: StorefrontOffer[];
    address: string;
    holder: string;
    relisted: boolean;
    checkout: StorefrontCheckout | null;
    hold: string | null;
    holdMs: number | null;
    listings: string | null;
    read: string | null;
}
export declare function readStorefront(doc: unknown, address: string): Storefront;
export declare function relistedStorefront(holder: string, slug: string): string;
export declare function providerCheckout(provider: { sandboxOnly?: boolean } | null | undefined): StorefrontCheckout;
