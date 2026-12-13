/**
 * PROGRAMMES: WHAT AN ACCOUNT GETS WHEN IT MATCHES A DECLARED CIRCUMSTANCE (docs/billing.md § programmes). Pure: the api
 * worker reads the rules from cloud/global's `settings.json` (`billing.programmes`) and the rows from D1
 * (`data/programmes.ts`), and asks here what they mean.
 *
 * A rule names who is eligible and what they get. Nothing here names one institution: a rule is data.
 *
 * - Eligible: the person holds a mailbox at one of `emailDomains` (proved by a mailed code) and makes `statement`.
 *   The proof holds `verifyDays`; after that the person proves the address again.
 * - `discount`: `percent` off `planId` for `months` months, a Stripe coupon ({@link couponId}).
 * - `free`: the first `places` eligible people hold `planId` for `days` days with no payment. In each period of
 *   `periodDays` the plan's refilling quota gives at most `periodCredits`; so the pool costs at most
 *   {@link poolMaxCredits}.
 *
 * A credit is $0.01.
 */
export const CREDIT_USD = 0.01;
const DAY_MS = 86_400_000;
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const only = (o, keys) => Object.keys(o).every(k => keys.includes(k));
const whole = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const slug = v => typeof v === 'string' && /^[a-z][a-z0-9-]{1,30}$/.test(v);
const words = (v, max) => typeof v === 'string' && v.trim().length >= 3 && v.length <= max;
/** A mail domain as a rule names it: lowercase ASCII labels, at least two. */
const domain = v => typeof v === 'string' && v.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(v);

const discountOk = v => plain(v) && only(v, ['planId', 'percent', 'months'])
    && typeof v.planId === 'string' && whole(v.percent, 1, 100) && whole(v.months, 1, 36);
const freeOk = v => plain(v) && only(v, ['planId', 'places', 'days', 'periodDays', 'periodCredits'])
    && typeof v.planId === 'string' && whole(v.places, 0, 10_000) && whole(v.days, 1, 1100)
    && whole(v.periodDays, 1, 366) && v.periodDays <= v.days && whole(v.periodCredits, 0, 1_000_000);

/** One rule of `billing.programmes`. */
export function programmeOk(v) {
    return plain(v) && only(v, ['name', 'emailDomains', 'statement', 'verifyDays', 'discount', 'free'])
        && words(v.name, 80) && Array.isArray(v.emailDomains) && v.emailDomains.length >= 1 && v.emailDomains.length <= 20
        && v.emailDomains.every(domain) && words(v.statement, 300) && whole(v.verifyDays, 1, 1100)
        && (v.discount === undefined || discountOk(v.discount)) && (v.free === undefined || freeOk(v.free))
        && (v.discount !== undefined || v.free !== undefined);
}
/** `billing.programmes`: rules by id. */
export function programmesOk(v) {
    return plain(v) && Object.keys(v).length <= 50 && Object.entries(v).every(([id, rule]) => slug(id) && programmeOk(rule));
}
export const PROGRAMMES_DESCRIBE = '{ "<id>": { "name", "emailDomains": ["example.edu"], "statement": the sentence the person states, "verifyDays": 1–1100, "discount"?: { "planId", "percent": 1–100, "months": 1–36 }, "free"?: { "planId", "places", "days", "periodDays" ≤ days, "periodCredits" } } }';

/**
 * Whether `email` is a mailbox the rule takes. The domain must be one of the rule's exactly: a subdomain, a longer
 * name that ends or starts with it, and a name with a character outside ASCII are other domains. A `+tag` is refused,
 * so one mailbox has one spelling. `mailbox` is that spelling.
 */
export function eligibleAddress(rule, email) {
    const text = typeof email === 'string' ? email.trim() : '';
    if (!text || text.length > 254 || /[^\x21-\x7e]/.test(text)) return { ok: false, why: 'not_an_address' };
    const at = text.lastIndexOf('@');
    if (at < 1 || text.indexOf('@') !== at) return { ok: false, why: 'not_an_address' };
    const local = text.slice(0, at).toLowerCase();
    const host = text.slice(at + 1).toLowerCase();
    if (local.includes('+')) return { ok: false, why: 'subaddress' };
    if (local.length > 64 || !/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(local) || local.includes('..')) return { ok: false, why: 'not_an_address' };
    if (!rule.emailDomains.includes(host)) return { ok: false, why: 'domain' };
    return { ok: true, mailbox: `${local}@${host}` };
}

/** The Stripe coupon of a rule's discount. Its terms are in its id: other terms are another coupon. */
export const couponId = (id, rule) => `programme_${id}_${rule.discount.percent}pct_${rule.discount.months}mo`;

/** The periods of a free place: each gives at most `periodCredits`. */
export const freePeriods = free => Math.ceil(free.days / free.periodDays);
/** The most credits the whole pool of a rule can give: every place taken, every period used in full. */
export const poolMaxCredits = rule => (rule.free ? rule.free.places * freePeriods(rule.free) * rule.free.periodCredits : 0);
export const poolMaxUsd = rule => Math.round(poolMaxCredits(rule) * CREDIT_USD * 100) / 100;

/** What a claim made at `at` holds: when the place ends, and its period's length. */
export const placeTerms = (free, at) => ({ freeUntil: at + free.days * DAY_MS, periodMs: free.periodDays * DAY_MS });
/** The period of a place `now` is in, counted from its claim. */
export const periodOf = (claimedAt, periodMs, now) => Math.max(0, Math.floor((now - claimedAt) / periodMs));
