/**
 * What CommandAGI earns, as private daily series (docs/statistics.md § revenue is a set of private series, docs/spend.md
 * § what CommandAGI earns). Pure: the api worker's keeper (`data/revenue-keeper.ts`) reads the ledger rows from D1 and
 * gives them here as facts; this folds them into one value row a metric, a day and a currency.
 *
 * A fact is { metric, id, atMs, cents, currency }: the id of the ledger row it sums (its digest is the row's evidence),
 * the instant it happened, and its amount in cents (a fraction for a pass-through charge, which is priced in micro-USD).
 * A metric is never netted against another: a refund is its own metric.
 */
import { appendValues, valuesFile } from './statistics.js';
import { tailRows } from './statistics-ask.js';

/** The topic and scheme of the revenue series: `statistics/capital/commandagi/revenue.<metric>.csv`, series `commandagi:revenue.<metric>`. */
export const REVENUE_TOPIC = 'capital';
export const REVENUE_SCHEME = 'commandagi';
/** The subject of a row is the currency, so one file holds a day for every currency CommandAGI was paid in. */
export const REVENUE_UNIT = 'cents';

/** The metrics, and the ledger rows each one sums. */
export const REVENUE_METRICS = Object.freeze({
    'credit-sales': 'credit packs paid for (stripe_credit_receipts, reason grant.purchase, applied), the credits granted at a cent a credit',
    'subscriptions': 'subscription invoices paid (subscription_billing_events, billing.paid)',
    'refunds': 'money returned: the new part of each subscription invoice refund, and a credit pack refund as the credits it took back (credit_ledger refund.stripe), and a goods order\'s refund or lost dispute before tax, with the dispute fee (order_payment_events)',
    'passthrough-charged': 'what resold third-party services charged to credits (passthrough_charges, settled)',
    'passthrough-margin': 'charged less the provider cost, over settled charges that state one cost (passthrough_charges)',
    'goods-sales': 'goods sold, before tax: orders paid through Stripe less their tax (commerce_orders)',
    'marketplace-fee': "the platform's fee on a seller's goods, 50 bps (commerce_orders.platform_fee_cents)",
    'refusal-topups': 'credit packs paid for within 24 h after a "not enough credits" refusal of the same purse (stripe_credit_receipts after credit_refusals): the conversion of a refusal, its count in `n`',
});

/** How long after a refusal a purchase of the same purse counts as its conversion. */
export const REFUSAL_WINDOW_MS = 24 * 3_600_000;

/**
 * The credit sales that follow a refusal: a sale counts when a refusal of its purse came at most 24 h before it. Each
 * sale counts once, however many refusals came before it. `sales` are credit-sales facts with their `account`;
 * `refusals` are { account, atMs }. → facts of the metric `refusal-topups`.
 */
export function refusalTopupFacts(sales, refusals) {
    const byAccount = new Map();
    for (const r of refusals)
        byAccount.set(r.account, [...(byAccount.get(r.account) ?? []), r.atMs]);
    return sales
        .filter(s => (byAccount.get(s.account) ?? []).some(at => at <= s.atMs && s.atMs - at <= REFUSAL_WINDOW_MS))
        .map(s => ({ metric: 'refusal-topups', id: s.id, atMs: s.atMs, cents: s.cents, currency: s.currency }));
}

export const revenueSeries = metric => `${REVENUE_SCHEME}:revenue.${metric}`;
export const revenueFile = metric => valuesFile(REVENUE_TOPIC, revenueSeries(metric));

export const dayOf = ms => new Date(ms).toISOString().slice(0, 10);
const nextDay = day => dayOf(Date.parse(`${day}T00:00:00Z`) + 86_400_000);
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const cents = x => String(Number(x.toFixed(4)));

/**
 * The money a subscription invoice's refund events return, on the day each was recorded. A refund event carries the
 * total refunded of its invoice so far (Stripe's `amount_refunded`), so a day holds the growth over the largest total
 * an earlier event held. `events` are { id, dueId, cents, atMs } and must be every refund event, not a window.
 * → facts of the metric `refunds`.
 */
export function invoiceRefundFacts(events) {
    const seen = new Map();
    const out = [];
    for (const e of [...events].sort((a, b) => a.atMs - b.atMs || (a.id < b.id ? -1 : 1))) {
        const before = seen.get(e.dueId) ?? 0;
        if (e.cents > before) out.push({ metric: 'refunds', id: e.id, atMs: e.atMs, cents: e.cents - before, currency: e.currency ?? 'usd' });
        seen.set(e.dueId, Math.max(before, e.cents));
    }
    return out;
}

/**
 * The value rows for every metric, every UTC day of [from, to] and every currency the metric has a fact in (the first
 * currency is `usd`, and its zero is a real value). → rows of a values file, in the order of the file.
 */
export async function revenueRows(facts, { from, to, observedAt, reader, only = Object.keys(REVENUE_METRICS), starts = {} }) {
    const out = [];
    for (const metric of only) {
        const mine = facts.filter(f => f.metric === metric);
        const currencies = ['usd', ...new Set(mine.map(f => f.currency).filter(c => c !== 'usd'))];
        const first = starts[metric] ?? from;
        for (let day = first; day <= to; day = nextDay(day)) {
            const ofDay = mine.filter(f => dayOf(f.atMs) === day);
            for (const currency of currencies) {
                const these = ofDay.filter(f => f.currency === currency);
                const digest = await sha256(these.map(f => f.id).sort().join('\n'));
                out.push({
                    series: revenueSeries(metric), subject: `currency:${currency}`, period: day, valid_from: day, valid_to: nextDay(day),
                    value: cents(these.reduce((s, f) => s + f.cents, 0)), unit: REVENUE_UNIT, missing_reason: '', vintage: '', published_at: '',
                    dimensions: { n: these.length, currency }, source: `d1:${metric}`, evidence: `sha256:${digest}`, observed_at: observedAt, reader,
                });
            }
        }
    }
    return out;
}

/** The rows of `rows` a file's tail (`tailRows` input) does not hold, with the text to add at its end. → { added, append }. */
export function revenueAppend(tail, rows) {
    const { base } = tailRows(tail);
    const out = appendValues(base, rows);
    if (!out.added) return { added: 0, append: '' };
    return { added: out.added, append: out.text.startsWith(base) ? out.text.slice(base.length) : null, whole: out.text };
}

/** The last day a file's tail holds a row for, or null. */
export function lastDayHeld(tail) {
    const days = tailRows(tail).held.map(r => r.valid_from).filter(Boolean).sort();
    return days.at(-1) ?? null;
}
