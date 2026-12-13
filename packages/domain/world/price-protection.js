/**
 * PRICE PROTECTION: what CommandAGI charges to keep a relisted price for the hold (owner, 2026-11-17; docs/api-worker.md
 * § price protection). Only an `agent` offer has it: CommandAGI buys or books for the person, so a rise inside the hold
 * is CommandAGI's. A `seller` offer has no hold and no spread: the person pays the seller at the seller's own checkout.
 *
 *   sigma_hold  = sqrt( sum(r_i^2) / sum(dt_i) * hold )      r_i = ln(p_i / p_i-1), each pair priced at one tier
 *   spread bps  = clamp( ceil(z * sigma_hold * 10000) + margin, floor, cap )
 *
 * The sum over elapsed time is the sqrt-time scaling from the spacing the observations really have: repeating a quote a
 * minute later adds no variance and no false calm. An offer with too few returns, or none lately, has no estimate: it
 * takes its class's `unknownBps`, never 0. A stock-out in the window takes at least `unknownBps`, because the next price
 * may be another seller's lot.
 *
 * The policy is CommandAGI's business decision, so it is data: the setting `relisting.priceProtection` at
 * org-commandagi's level, keyed `*`, an offer kind (`good`, `service`) or a venue (`digikey`), the most specific winning
 * field by field.
 *
 * Pure: numbers and plain objects only. Money is integer cents.
 */
export const PRICE_PROTECTION_SETTING = 'relisting.priceProtection';

const DAY_MS = 86_400_000;
const BPS = 10_000;

/**
 * What CommandAGI starts from. The sampled DigiKey observations of 2026-11-17 show no price change in 27 returns over
 * 8.9 days, so goods sit at the floor once observed. No ride has been observed yet, and a ride's price moves with
 * demand, so a service with no history takes twice a good's `unknownBps`.
 */
export const PRICE_PROTECTION_DEFAULTS = Object.freeze({
    '*': Object.freeze({ z: 2.33, marginBps: 0, floorBps: 25, capBps: 500, unknownBps: 150, lookbackDays: 30, minReturns: 8, staleDays: 14 }),
    service: Object.freeze({ unknownBps: 300 }),
});

const FIELDS = {
    z: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 10,
    marginBps: v => Number.isInteger(v) && v >= 0 && v <= BPS,
    floorBps: v => Number.isInteger(v) && v >= 0 && v <= BPS,
    capBps: v => Number.isInteger(v) && v >= 0 && v <= BPS,
    unknownBps: v => Number.isInteger(v) && v >= 0 && v <= BPS,
    lookbackDays: v => Number.isInteger(v) && v >= 1 && v <= 365,
    minReturns: v => Number.isInteger(v) && v >= 2 && v <= 1000,
    staleDays: v => Number.isInteger(v) && v >= 1 && v <= 365,
};
const KEY = /^(\*|[a-z0-9][a-z0-9-]{0,39})$/;
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);

export const PRICE_PROTECTION_DESCRIBE = 'an object of "*", an offer kind or a venue → { z, marginBps, floorBps, capBps, unknownBps, lookbackDays, minReturns, staleDays }, each field optional';

/** Whether a value is a policy table: every key a class, every field in range, no floor above its cap. */
export function policyTableOk(table) {
    return plain(table) && Object.keys(table).length <= 500 && Object.entries(table).every(([k, p]) =>
        KEY.test(k) && plain(p)
        && Object.entries(p).every(([f, v]) => FIELDS[f]?.(v))
        && !(p.floorBps !== undefined && p.capBps !== undefined && p.floorBps > p.capBps));
}

/**
 * The policy of one offer: the defaults, then the table's `*`, its kind and its venue. `name` is the most specific key
 * that set anything, which the hold and the outcome record so a calibration knows what produced a spread.
 */
export function policyFor(table, { venue, kind }) {
    const t = plain(table) ? table : {};
    const keys = ['*', kind, venue].filter(k => typeof k === 'string');
    const fields = { ...PRICE_PROTECTION_DEFAULTS['*'] };
    let name = '*';
    for (const k of keys) {
        const layer = { ...(PRICE_PROTECTION_DEFAULTS[k] ?? {}), ...(plain(t[k]) ? t[k] : {}) };
        if (k !== '*' && Object.keys(layer).length) name = k;
        Object.assign(fields, layer);
    }
    if (fields.floorBps > fields.capBps) fields.floorBps = fields.capBps;
    return { name, ...fields };
}

/**
 * The volatility of an offer's price over the hold. `points` are `{ at, cents, tier?, inStock? }`: a tier is one quantity
 * break or one source, and a return is only taken between two points of one tier, so a cheaper break is not read as a
 * fall. → { sigmaHold (null with no elapsed time), returns, stockOuts, newestAt }.
 */
export function holdVolatility(points, { holdMs, lookbackMs, now }) {
    const tiers = new Map();
    let stockOuts = 0, newestAt = null;
    for (const p of points ?? []) {
        if (!Number.isFinite(p?.at) || p.at > now || p.at < now - lookbackMs) continue;
        if (p.inStock === false) { stockOuts++; continue; }
        if (!(p.cents > 0) || !Number.isFinite(p.cents)) continue;
        newestAt = Math.max(newestAt ?? 0, p.at);
        const tier = String(p.tier ?? '');
        if (!tiers.has(tier)) tiers.set(tier, []);
        tiers.get(tier).push(p);
    }
    let squares = 0, elapsed = 0, returns = 0;
    for (const series of tiers.values()) {
        series.sort((a, b) => a.at - b.at);
        for (let i = 1; i < series.length; i++) {
            const dt = series[i].at - series[i - 1].at;
            if (dt <= 0) continue;
            squares += Math.log(series[i].cents / series[i - 1].cents) ** 2;
            elapsed += dt;
            returns++;
        }
    }
    return { sigmaHold: elapsed > 0 ? Math.sqrt((squares / elapsed) * holdMs) : null, returns, stockOuts, newestAt };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
/** Up to a whole bp, after taking off the noise of the floating-point sum. */
const ceilBps = x => Math.ceil(Number(x.toFixed(6)));

/**
 * The spread on `sellerCents` for one offer. → { spreadBps, spreadCents, sigmaHold, samples, basis, stockOuts,
 * newestAt }; `basis` is `observed`, `unknown` (too few returns, or none lately) or `stock_out`.
 */
export function quoteSpread({ sellerCents, points, policy, holdMs, now }) {
    const v = holdVolatility(points, { holdMs, lookbackMs: policy.lookbackDays * DAY_MS, now });
    const known = v.sigmaHold !== null && v.returns >= policy.minReturns && now - v.newestAt <= policy.staleDays * DAY_MS;
    const observed = known ? ceilBps(policy.z * v.sigmaHold * BPS) + policy.marginBps : null;
    const raw = !known ? policy.unknownBps : v.stockOuts ? Math.max(observed, policy.unknownBps) : observed;
    const spreadBps = clamp(raw, policy.floorBps, policy.capBps);
    return {
        spreadBps,
        spreadCents: Math.ceil((sellerCents * spreadBps) / BPS),
        sigmaHold: v.sigmaHold === null ? null : Number(v.sigmaHold.toFixed(8)),
        samples: v.returns,
        basis: !known ? 'unknown' : v.stockOuts ? 'stock_out' : 'observed',
        stockOuts: v.stockOuts,
        newestAt: v.newestAt,
    };
}

/**
 * What one held price comes to at the live price. The person never pays more than the confirmed total, and a fall of the
 * seller's price is the person's: CommandAGI acts for them, so its gain is the fee and nothing else.
 *
 *   absorbed  the part of a rise the spread covers
 *   excess    the part it does not: CommandAGI's cost
 *   fee       the spread left after the rise: CommandAGI's revenue for the guarantee
 *   charged   what the person pays in all: the lower of the seller's two prices, plus the spread
 *   realized  fee - excess: what the guarantee earned or cost on this purchase
 */
export function settleSpread({ sellerCents, spreadCents, liveCents }) {
    const rise = Math.max(0, liveCents - sellerCents);
    const absorbedCents = Math.min(rise, spreadCents);
    const excessCents = rise - absorbedCents;
    const feeCents = spreadCents - absorbedCents;
    return {
        heldCents: sellerCents + spreadCents,
        absorbedCents,
        excessCents,
        feeCents,
        chargedCents: Math.min(sellerCents, liveCents) + spreadCents,
        realizedCents: feeCents - excessCents,
    };
}

const WORDS = new Set(['scheduledFor', 'note', 'address', 'label', 'name', 'description']);
function offerShape(v) {
    if (Array.isArray(v)) return v.map(offerShape);
    if (!plain(v)) return v;
    if (typeof v.lat === 'number' && typeof v.lng === 'number') return [Number(v.lat.toFixed(2)), Number(v.lng.toFixed(2))];
    return Object.fromEntries(Object.keys(v).filter(k => !WORDS.has(k) && v[k] !== undefined).sort().map(k => [k, offerShape(v[k])]));
}

/**
 * The offer a service request is: the provider and what prices it, places to about a kilometre. The same trip asked
 * again is the same offer, so its prices form one series; when it is asked for and how it is labelled are not the offer.
 */
export const serviceOfferKey = (provider, params) => `${provider}:${JSON.stringify(offerShape(params))}`;
/** The offer a part is: its supplier and the supplier's part number. */
export const partOfferKey = (venue, sku) => `${venue}:${sku}`;
