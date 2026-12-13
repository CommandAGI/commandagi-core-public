/**
 * FREE CREDITS PAID FOR BY WHAT COMMANDAGI EARNS (docs/billing.md § free credits). Pure: the api worker reads the ledger
 * and the sign-ups from D1 (`data/promo.ts`, `data/signup-surge.ts`) and asks here what they mean.
 *
 * - The budget: the trailing 30 days' net revenue R ({@link netRevenue}) makes a monthly promo budget
 *   B = clamp(share × R, floor, ceiling) ({@link monthlyBudgetUsd}).
 * - The pace: today may give (B − given this month) / days left, never more ({@link dayPlan}). One account may earn
 *   today's budget over the sign-ups expected today (an EWMA of the last 14 days), within the per-account bounds.
 * - Earned, not given: a part of that comes at sign-up, the rest at milestones (a proved address, a first build, a
 *   first payment). Above `taperFromUsd` of revenue the sign-up part falls, and at `zeroAtUsd` it is 0: the credits
 *   go to the milestones ({@link signupShare}).
 * - The watch: an hour of sign-ups against its baseline ({@link rateSpike}) and the slices of the hour (an address
 *   block, a network, a mail domain, a browser) against theirs ({@link clusters}). A spike or a cluster opens a surge
 *   for its slice ({@link surgeChanges}); a surge closes by itself when the slice is quiet again.
 *
 * Every rule here is a fact about the account or its traffic, never about what kind of principal made it: a person
 * and an agent sign up through the same doors and earn by the same milestones (AGENTS.md § autonomy).
 *
 * A credit is $0.01.
 */
import { DISPOSABLE_DOMAINS } from './disposable-domains.js';

export const CREDIT_USD = 0.01;
const DAY_MS = 86_400_000;
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const only = (o, keys) => Object.keys(o).every(k => keys.includes(k));
const count = v => Number.isInteger(v) && v >= 0 && v <= 1_000_000;
const usd = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100_000_000;
const fraction = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
/** The most credits one account may be offered in a day, so a typo cannot hand out a fortune. */
export const ACCOUNT_CREDITS_MAX = 100_000;
const credits = v => Number.isInteger(v) && v >= 0 && v <= ACCOUNT_CREDITS_MAX;

// ─── settings ────────────────────────────────────────────────────────────────────────────────────

/** `promo.budget`: the monthly budget from trailing-30-day net revenue, in dollars. */
export function budgetOk(v) {
    return plain(v) && only(v, ['share', 'floorUsd', 'ceilingUsd', 'taperFromUsd', 'zeroAtUsd'])
        && fraction(v.share) && usd(v.floorUsd) && usd(v.ceilingUsd) && v.floorUsd <= v.ceilingUsd
        && usd(v.taperFromUsd) && usd(v.zeroAtUsd) && v.taperFromUsd < v.zeroAtUsd;
}
export const BUDGET_DESCRIBE = '{ "share": 0–1, "floorUsd": $, "ceilingUsd": $ ≥ floor, "taperFromUsd": $, "zeroAtUsd": $ > taperFrom }';
export const BUDGET_DEFAULT = Object.freeze({ share: 0.015, floorUsd: 30, ceilingUsd: 500, taperFromUsd: 20000, zeroAtUsd: 100000 });

/** The milestones after sign-up, in the order a real founder reaches them. */
export const MILESTONES = Object.freeze(['email', 'build', 'paid']);
export const GRANT_KINDS = Object.freeze(['signup', ...MILESTONES]);

/** `promo.grants`: how an account's credits are split and bounded. The parts sum to 1. */
export function grantsOk(v) {
    if (!plain(v) || !only(v, ['parts', 'minCredits', 'maxCredits', 'expiryDays', 'dailySpendCredits'])) return false;
    if (!plain(v.parts) || !only(v.parts, GRANT_KINDS) || !GRANT_KINDS.every(k => fraction(v.parts[k]))) return false;
    const sum = GRANT_KINDS.reduce((s, k) => s + v.parts[k], 0);
    return Math.abs(sum - 1) < 1e-9 && v.parts.signup < 1
        && credits(v.minCredits) && credits(v.maxCredits) && v.minCredits <= v.maxCredits
        && Number.isInteger(v.expiryDays) && v.expiryDays >= 1 && v.expiryDays <= 366
        && credits(v.dailySpendCredits);
}
export const GRANTS_DESCRIBE = '{ "parts": { "signup", "email", "build", "paid": fractions that sum to 1, signup < 1 }, "minCredits": c, "maxCredits": c ≥ min, "expiryDays": 1–366, "dailySpendCredits": c }';
export const GRANTS_DEFAULT = Object.freeze({
    parts: Object.freeze({ signup: 0.25, email: 0.25, build: 0.25, paid: 0.25 }),
    minCredits: 2,
    maxCredits: 50,
    expiryDays: 30,
    dailySpendCredits: 20,
});

/** `signup.surge`: when an hour, or a slice of it, is a surge. */
export function surgeOk(v) {
    return plain(v) && only(v, ['minPerHour', 'factor', 'z', 'clusterMin', 'clusterFactor', 'quietHours', 'weeks'])
        && count(v.minPerHour) && typeof v.factor === 'number' && v.factor >= 1 && v.factor <= 100
        && typeof v.z === 'number' && v.z >= 0 && v.z <= 100
        && count(v.clusterMin) && v.clusterMin >= 2 && typeof v.clusterFactor === 'number' && v.clusterFactor >= 1 && v.clusterFactor <= 1000
        && Number.isInteger(v.quietHours) && v.quietHours >= 1 && v.quietHours <= 168
        && Number.isInteger(v.weeks) && v.weeks >= 1 && v.weeks <= 12;
}
export const SURGE_DESCRIBE = '{ "minPerHour": n, "factor": ≥ 1, "z": ≥ 0, "clusterMin": n ≥ 2, "clusterFactor": ≥ 1, "quietHours": 1–168, "weeks": 1–12 }';
export const SURGE_DEFAULT = Object.freeze({ minPerHour: 20, factor: 3, z: 4, clusterMin: 8, clusterFactor: 5, quietHours: 2, weeks: 4 });

/** `signup.agentBounds`: what the growth agent may set. Every field is required. */
export function boundsOk(v) {
    return plain(v) && only(v, ['minDailyCap', 'maxDailyCap', 'maxFreeUsdPerDay', 'maxCreditsPerAccount'])
        && count(v.minDailyCap) && count(v.maxDailyCap) && v.minDailyCap <= v.maxDailyCap
        && usd(v.maxFreeUsdPerDay) && credits(v.maxCreditsPerAccount);
}
export const BOUNDS_DESCRIBE = '{ "minDailyCap": n, "maxDailyCap": n, "maxFreeUsdPerDay": dollars, "maxCreditsPerAccount": c }';

/** Why a cap and grants are outside the bounds, or null. The revenue-derived plan bounds them again each day. */
export function boundsRefusal({ cap, grants }, bounds) {
    if (cap < bounds.minDailyCap) return `signup.dailyCap ${cap} is under the bound minDailyCap ${bounds.minDailyCap}`;
    if (cap > bounds.maxDailyCap) return `signup.dailyCap ${cap} is over the bound maxDailyCap ${bounds.maxDailyCap}`;
    if (grants.maxCredits > bounds.maxCreditsPerAccount) return `promo.grants.maxCredits ${grants.maxCredits} is over the bound maxCreditsPerAccount ${bounds.maxCreditsPerAccount}`;
    return null;
}

/** `signup.watch`: when the owner is told and the growth agent woken. */
export function watchOk(v) {
    return plain(v) && only(v, ['capShares', 'conversionShift', 'conversionDays'])
        && Array.isArray(v.capShares) && v.capShares.length <= 10 && v.capShares.every((s, i) => typeof s === 'number' && s > 0 && s <= 1 && (i === 0 || s > v.capShares[i - 1]))
        && typeof v.conversionShift === 'number' && v.conversionShift > 0 && v.conversionShift <= 10
        && Number.isInteger(v.conversionDays) && v.conversionDays >= 1 && v.conversionDays <= 60;
}
export const WATCH_DESCRIBE = '{ "capShares": [rising shares of the cap, 0 < s ≤ 1], "conversionShift": a fraction > 0, "conversionDays": 1–60 }';

/**
 * The notices due now, each once a UTC day: the day's real sign-ups past each share of the cap; conversion of the last
 * `conversionDays` cohort days moved by `conversionShift` or more of the days before them. → [{ id, kind, numbers }].
 * A surge is told when it opens and when it closes ({@link surgeChanges}), not here.
 */
export function watchNotices({ day, count, cap, watch, conversion = null, sent = new Set() }) {
    const out = [];
    const add = (id, kind, numbers) => { if (!sent.has(`${day}:${id}`)) out.push({ id: `${day}:${id}`, kind, numbers }); };
    for (const share of watch.capShares)
        if (cap > 0 && count >= Math.ceil(share * cap)) add(`cap-${Math.round(share * 100)}`, 'cap', { count, cap, share });
    if (conversion && conversion.prior > 0) {
        const move = (conversion.recent - conversion.prior) / conversion.prior;
        if (Math.abs(move) >= watch.conversionShift) add('conversion', 'conversion', { ...conversion, move: Math.round(move * 1000) / 1000 });
    }
    return out;
}

// ─── revenue and the budget ──────────────────────────────────────────────────────────────────────

/**
 * Stripe's card price, which the ledger does not hold per charge: 2.9% and 30¢ a charge (US list price). The platform
 * pays it on a goods order too: a destination charge's fee falls on the platform, and the seller's share is the
 * goods less the take rate only (`goodsSplit`).
 */
export const STRIPE_FEE = Object.freeze({ bps: 290, cents: 30 });

/**
 * What customers paid CommandAGI, net, in US cents, from the revenue keeper's facts ({ metric, id, atMs, cents,
 * currency }, `data/revenue-keeper.ts` revenueFacts). Counted once each: credit packs and subscription invoices (the
 * cash), the take rate on goods, less refunds and Stripe's fee on every charge. Not counted again: a pass-through
 * charge and a contract's fee are paid in credits that a pack already counted. Another currency is not converted
 * and is left out (`other`). → { cents, parts }.
 */
export function netRevenue(facts, fee = STRIPE_FEE) {
    const parts = { 'credit-sales': 0, subscriptions: 0, 'marketplace-fee': 0, refunds: 0, 'stripe-fees': 0, other: 0 };
    const charge = c => (c * fee.bps) / 10_000 + fee.cents;
    for (const f of facts) {
        if (f.currency !== 'usd') { parts.other += 1; continue; }
        if (f.metric === 'credit-sales' || f.metric === 'subscriptions') {
            parts[f.metric] += f.cents;
            if (f.cents > 0) parts['stripe-fees'] += charge(f.cents);
        } else if (f.metric === 'marketplace-fee') parts['marketplace-fee'] += f.cents;
        else if (f.metric === 'goods-sales') { if (f.cents > 0) parts['stripe-fees'] += charge(f.cents); }
        else if (f.metric === 'refunds') parts.refunds += f.cents;
    }
    for (const k of Object.keys(parts)) parts[k] = Math.round(parts[k] * 100) / 100;
    const cents = parts['credit-sales'] + parts.subscriptions + parts['marketplace-fee'] - parts.refunds - parts['stripe-fees'];
    return { cents: Math.round(cents * 100) / 100, parts };
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** B: the month's promo budget in dollars for a trailing-30-day net revenue of `revenueUsd`. */
export function monthlyBudgetUsd(revenueUsd, budget) {
    return Math.round(clamp(budget.share * Math.max(0, revenueUsd), budget.floorUsd, budget.ceilingUsd) * 100) / 100;
}

/** The part of an account's credits given at sign-up: `part` up to `taperFromUsd`, falling to 0 at `zeroAtUsd`. */
export function signupShare(revenueUsd, budget, part) {
    if (revenueUsd <= budget.taperFromUsd) return part;
    if (revenueUsd >= budget.zeroAtUsd) return 0;
    return part * (budget.zeroAtUsd - revenueUsd) / (budget.zeroAtUsd - budget.taperFromUsd);
}

export const dayOf = ms => new Date(ms).toISOString().slice(0, 10);
export const monthOf = ms => new Date(ms).toISOString().slice(0, 7);
/** Days left in the UTC month of `day`, today included. */
export function daysLeft(day) {
    const d = new Date(`${day}T00:00:00Z`);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    return last - d.getUTCDate() + 1;
}

/** An exponentially weighted mean of `values`, oldest first; `alpha` weighs the newest. Empty: 0. */
export function ewma(values, alpha = 2 / (values.length + 1)) {
    if (!values.length) return 0;
    let m = values[0];
    for (const v of values.slice(1)) m = alpha * v + (1 - alpha) * m;
    return m;
}

/**
 * The day's plan: what the month may still give, what today may give, and what one account may earn today at
 * sign-up and at each milestone.
 *   monthlyUsd = B; todayUsd = (B − spentMonthUsd) / days left, never below 0, never above bounds.maxFreeUsdPerDay;
 *   perAccount = clamp(todayUsd / expectedSignups, minCredits, min(maxCredits, bounds.maxCreditsPerAccount)), 0 when
 *   today has nothing; each part is its share of perAccount, the sign-up's tapered and the rest moved to the milestones.
 */
export function dayPlan({ day, revenueUsd, spentMonthUsd, expectedSignups, budget, grants, bounds }) {
    const monthlyUsd = monthlyBudgetUsd(revenueUsd, budget);
    const left = daysLeft(day);
    const todayUsd = Math.round(Math.min(Math.max(0, monthlyUsd - spentMonthUsd) / left, bounds.maxFreeUsdPerDay) * 100) / 100;
    const most = Math.min(grants.maxCredits, bounds.maxCreditsPerAccount);
    const raw = todayUsd / CREDIT_USD / Math.max(1, expectedSignups);
    const perAccount = todayUsd > 0 ? Math.floor(clamp(raw, Math.min(grants.minCredits, most), most)) : 0;
    const share = signupShare(revenueUsd, budget, grants.parts.signup);
    const rest = 1 - grants.parts.signup;
    const credits = { signup: Math.floor(perAccount * share) };
    for (const k of MILESTONES) credits[k] = Math.floor(rest > 0 ? (perAccount * (1 - share) * grants.parts[k]) / rest : 0);
    return {
        day, revenueUsd: Math.round(revenueUsd * 100) / 100, monthlyUsd, spentMonthUsd: Math.round(spentMonthUsd * 100) / 100,
        daysLeft: left, todayUsd, expectedSignups: Math.round(expectedSignups * 100) / 100, perAccount, signupShare: Math.round(share * 1000) / 1000, credits,
        expiryDays: grants.expiryDays, dailySpendCredits: grants.dailySpendCredits,
    };
}

// ─── the watch: spikes and clusters ──────────────────────────────────────────────────────────────

/** The hour of the week (0 is Monday 00:00 UTC … 167), the season a sign-up rate repeats on. */
export const hourOfWeek = ms => { const d = new Date(ms); return ((d.getUTCDay() + 6) % 7) * 24 + d.getUTCHours(); };

const median = xs => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * Whether `count` sign-ups in the last hour is a spike. The baseline is the larger of the median of the same hour of
 * the week in the weeks before (`sameHour`) and the median hour of the last day (`lastDay`): a robust level that a
 * spike itself cannot pull up. A spike is at least `minPerHour`, at least `factor` times the baseline, and `z`
 * Poisson deviations above it. → { spike, count, baseline, z }.
 */
export function rateSpike({ count, sameHour, lastDay, surge }) {
    const baseline = Math.max(median(sameHour), median(lastDay));
    const z = (count - baseline) / Math.sqrt(Math.max(1, baseline));
    const spike = count >= surge.minPerHour && count >= surge.factor * Math.max(1, baseline) && z >= surge.z;
    return { spike, count, baseline, z: Math.round(z * 100) / 100 };
}

/** The slice kinds a sign-up is counted in. `all` is the whole platform's rate. */
export const SLICE_KINDS = Object.freeze(['ip', 'asn', 'domain', 'ua']);

/** The address block of an IP: a /24 of IPv4, a /48 of IPv6. Null: none, or not an address. */
export function ipBlock(ip) {
    if (typeof ip !== 'string') return null;
    const v4 = ip.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
    if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
    if (ip.includes(':')) {
        const groups = ip.trim().toLowerCase().split('::')[0].split(':').filter(Boolean);
        if (groups.length && groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) return `${[...groups, '0', '0'].slice(0, 3).join(':')}::/48`;
    }
    return null;
}

export const domainOf = email => (typeof email === 'string' && email.includes('@') ? email.trim().toLowerCase().split('@').pop() : null) || null;

/** Whether mail at `domain` is a throwaway mailbox (a listed domain or a subdomain of one). */
export function isDisposable(domain) {
    if (!domain) return false;
    const parts = domain.toLowerCase().split('.');
    for (let i = 0; i < parts.length - 1; i++) if (DISPOSABLE_DOMAINS.has(parts.slice(i).join('.'))) return true;
    return false;
}

/**
 * The slices of the last hour that cluster: a value of a kind with at least `clusterMin` sign-ups, `clusterFactor`
 * times its hourly mean over the days before (`baseline`: kind → value → mean sign-ups an hour). A value that was never
 * seen has a baseline of half a sign-up an hour, so a new block needs clusterFactor / 2 … at least clusterMin.
 * `window` is the hour's sign-ups, each { ip, asn, domain, ua } (a null slice is not counted). → [{ kind, value, count, baseline }].
 */
export function clusters({ window, baseline, surge }) {
    const out = [];
    for (const kind of SLICE_KINDS) {
        const counts = new Map();
        for (const s of window) if (s[kind] != null && s[kind] !== '') counts.set(String(s[kind]), (counts.get(String(s[kind])) ?? 0) + 1);
        for (const [value, n] of counts) {
            const base = baseline?.[kind]?.[value] ?? 0;
            if (n >= surge.clusterMin && n >= surge.clusterFactor * Math.max(0.5, base)) out.push({ kind, value, count: n, baseline: Math.round(base * 100) / 100 });
        }
    }
    return out;
}

/** The open surge a sign-up of `slice` ({ ip, asn, domain, ua }) is in, or null. A surge of kind `all` holds every slice. */
export function surgeOf(slice, open) {
    return open.find(s => s.kind === 'all' || (slice[s.kind] != null && String(slice[s.kind]) === s.value)) ?? null;
}

/**
 * What the watch changes now. `found` is what this hour shows: { kind: 'all', value: '*', … } for a spike and each
 * cluster. `open` are the surges open now, each { id, kind, value, lastSeenAt }. A slice found and not open opens; a
 * slice open and found again is seen; a slice open and not found for `quietHours` closes. → { opens, seen, closes }.
 */
export function surgeChanges({ found, open, now, surge }) {
    const key = s => `${s.kind}\u0000${s.value}`;
    const openByKey = new Map(open.map(s => [key(s), s]));
    const foundKeys = new Set(found.map(key));
    return {
        opens: found.filter(f => !openByKey.has(key(f))),
        seen: open.filter(s => foundKeys.has(key(s))).map(s => s.id),
        closes: open.filter(s => !foundKeys.has(key(s)) && now - s.lastSeenAt >= surge.quietHours * 3_600_000).map(s => s.id),
    };
}

/**
 * Promo credits left after the grants that expired, spent oldest first (`left`: the promo credits the account still
 * holds; `grants`: its promo grants { milli, atMs }; a grant expires `expiryDays` after it). The credits spent came from
 * the oldest grants, so what is left belongs to the newest: the part of `left` above what the unexpired grants gave is
 * what expired. → the millicredits to expire now.
 */
export function expiredMilli({ left, grants, now, expiryDays }) {
    const live = grants.filter(g => now - g.atMs < expiryDays * DAY_MS).reduce((s, g) => s + g.milli, 0);
    return Math.max(0, left - live);
}
