/**
 * What the retail adapters share (docs/mirrors.md § 4, docs/providers/retailers.md): the catalog of retailers with the
 * banners their ads are published under, the kind of a promotion from its printed words, and the cleaning of links.
 * Pure: no clock, no network.
 */
import { fnv32 } from './text.js';

/**
 * The retailers the promotions monitors follow, by slug (`retailer:<slug>`). `banners` are the merchant names Flipp
 * lists the retailer's weekly ads under (checked against Flipp's flyer lists of 13 US ZIPs on 2026-10-12); a parent
 * with several store banners (Kroger, Albertsons) lists each. Costco, Whole Foods and Trader Joe's publish no flyer
 * through Flipp. `site` is the retailer's own web origin, the only origin its page reader fetches.
 */
export const RETAILERS = Object.freeze({
    walmart: { name: 'Walmart', site: 'https://www.walmart.com', banners: ['Walmart'] },
    target: { name: 'Target', site: 'https://www.target.com', banners: ['Target'] },
    costco: { name: 'Costco', site: 'https://www.costco.com', banners: [] },
    kroger: { name: 'Kroger', site: 'https://www.kroger.com', banners: ['Kroger', 'Ralphs', "Fry's Food Stores", 'King Soopers', 'Fred Meyer', 'QFC', "Mariano's", "Smith's Food and Drug", 'Dillons', 'Harris Teeter', "Pick 'n Save", 'Food 4 Less', 'Metro Market', 'City Market'] },
    albertsons: { name: 'Albertsons Companies', site: 'https://www.safeway.com', banners: ['Safeway', 'Albertsons', 'Vons', 'Randalls', 'Tom Thumb', 'Jewel-Osco', 'Acme Markets', "Shaw's", 'Pavilions', 'Star Market', 'United Supermarkets', 'Market Street', 'Carrs', 'Haggen'] },
    'whole-foods': { name: 'Whole Foods Market', site: 'https://www.wholefoodsmarket.com', banners: [] },
    'trader-joes': { name: "Trader Joe's", site: 'https://www.traderjoes.com', banners: [] },
    walgreens: { name: 'Walgreens', site: 'https://www.walgreens.com', banners: ['Walgreens'] },
    cvs: { name: 'CVS', site: 'https://www.cvs.com', banners: ['CVS Pharmacy'] },
    'home-depot': { name: 'The Home Depot', site: 'https://www.homedepot.com', banners: ['Home Depot'] },
    lowes: { name: "Lowe's", site: 'https://www.lowes.com', banners: ["Lowe's"] },
    'best-buy': { name: 'Best Buy', site: 'https://www.bestbuy.com', banners: ['Best Buy'] },
    aldi: { name: 'ALDI', site: 'https://www.aldi.us', banners: ['ALDI'] },
});

/** The retailers whose ads Flipp publishes: the values `flipp`'s `retailer` param takes. */
export const FLIPP_RETAILERS = Object.freeze(Object.keys(RETAILERS).filter(r => RETAILERS[r].banners.length));

const norm = s => String(s ?? '').trim().toLowerCase();

/** The retailer slug a merchant name belongs to, or null. */
export function retailerOfBanner(name) {
    const n = norm(name);
    for (const [slug, r] of Object.entries(RETAILERS)) if (r.banners.some(b => norm(b) === n)) return slug;
    return null;
}

/** A market id: `us-austin` (a metro), or `us` for a retailer's national page; lower case words joined by `-`. */
export const MARKET = /^[a-z]{2}(-[a-z0-9]+)*$/;
/** A US ZIP code. */
export const ZIP = /^\d{5}$/;

/**
 * The kind of a promotion from its printed words (docs/mirrors.md § 4), first match wins: a "buy one get one" before a
 * member price ("BOGO 50% off with myWalgreens" is a BOGO), a coupon before a discount ("$10 off Walgreens coupon").
 * `featured` is an advertised price that names no saving.
 */
export function promotionType(text, { regular = null, promotional = null, percentOff = null } = {}) {
    const t = String(text ?? '');
    if (/\bbogo\b|\bbuy\s+\d+,?\s+get\s+\d+|\bb\d+g\d+\b/i.test(t)) return 'bogo';
    if (/\brollback\b/i.test(t)) return 'rollback';
    if (/\bclearance\b/i.test(t)) return 'clearance';
    if (/\bcoupon|\bclip\b/i.test(t)) return 'coupon';
    if (/\bwith\s+(my\s*walgreens|extracare|card|rewards|membership)\b|\bmy\s*walgreens\b|\bextracare\b|\bmember(s|ship)?\b|\bloyalty\b|\bfor\s+u\b|\bdigital\s+deal\b/i.test(t)) return 'member-price';
    if (/^\s*\d+\s*\/|\b\d+\s+for\s+\$|\bmix\s*(&|and)\s*match\b/i.test(t)) return 'bundle';
    if ((percentOff ?? 0) > 0 || (regular !== null && promotional !== null && regular > promotional) || /\boff\b|\bsave\b|\bsavings?\b|%\s*off|\bsale\b/i.test(t)) return 'discount';
    return 'featured';
}

/** A link without its query and fragment (an ad's tracking), on https; null for no link. */
export function cleanUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const u = url.trim().replace(/^http:\/\//i, 'https://').replace(/^\/\//, 'https://');
    return /^https:\/\//i.test(u) ? u.replace(/[?#].*$/s, '') : null;
}

/** A short stable hash of the parts of a fact, for a key when the source gives no id. */
export const hashOf = (...parts) => fnv32(parts.map(p => (p == null ? '' : String(p))).join('␟'));

/** A price as a number from a source's text ("$3.99", "3.99", 3.99), or null. */
export function money(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    const m = /(\d{1,3}(?:,\d{3})*|\d+)(\.\d+)?/.exec(String(value));
    if (!m) return null;
    const n = Number(`${m[1].replace(/,/g, '')}${m[2] ?? ''}`);
    return Number.isFinite(n) ? n : null;
}

/**
 * A price as a retailer writes it: `{ price, unit, percent }`. "$26.99/lb" is 26.99 a `/lb`, "$6.66 ea" 6.66 `ea`,
 * "16% off" is 16 percent; a range ("$1.79 to $10.99"), "Regular prices vary" or an offer in words is no price.
 */
export function priceText(text) {
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    const percent = /(\d+(?:\.\d+)?)\s*%\s*off/i.exec(t);
    const one = /^\$?\s*(\d{1,3}(?:,\d{3})*|\d+)(\.\d{1,2})?\s*(\/\s*[a-z]+|ea\.?|each)?$/i.exec(t);
    return {
        price: one ? Number(`${one[1].replace(/,/g, '')}${one[2] ?? ''}`) : null,
        unit: one?.[3] ? one[3].replace(/\s+/g, '').replace(/\.$/, '') : null,
        percent: percent ? Number(percent[1]) : null,
    };
}

/** A day from a printed month, day and two-digit year (Costco's "9/21/26"), as YYYY-MM-DD. */
export const ymdOf = (yy, m, d) => `20${String(yy).padStart(2, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** The subject of a record: the store when the read named one, else the retailer. */
export const aboutRetail = (retailer, store) => (store ? `store:${retailer}:${store}` : `retailer:${retailer}`);
