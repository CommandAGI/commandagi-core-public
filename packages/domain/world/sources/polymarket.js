import { clocked, json, pathOf } from './text.js';

const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const list = (text, what, slug) => {
    try {
        const v = JSON.parse(text ?? '');
        if (Array.isArray(v)) return v;
    } catch { /* below */ }
    throw new Error(`polymarket: ${slug} has no ${what} list`);
};
/** Gamma writes a close time as `2026-10-02 14:32:32+00`: the same instant as ISO. */
const isoOf = t => {
    if (!t) return null;
    const ms = Date.parse(String(t).replace(' ', 'T').replace(/\+00$/, 'Z'));
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

/**
 * One Polymarket market's probability of Yes (docs/sources.md § polymarket; docs/statistics.md § expectations), keyless:
 * the market from the Gamma API (`/markets/slug/<slug>`), then the Yes token's daily price history from the CLOB
 * (`/prices-history`, one point a day: `max` on a first read, the last week after). Each history point before the
 * market closed is an expectation; an open market adds the price Gamma displays now, as of the answer's time (its
 * `Date` header); a resolved market adds its settlement, and the price after it (0 or 1) is no expectation. Only a
 * Yes/No market is read. `rests_on` is the series the market is settled from, as its demand row says.
 */
export default {
    id: 'polymarket',
    describe: "a Polymarket market's probability of Yes, by day, and its settlement (gamma-api.polymarket.com, clob.polymarket.com prices-history); keyless",
    classes: ['market.expectation'],
    terms: 'polymarket',
    needs: [],
    optional: [],
    minEvery: '1d',
    // Gamma's /markets allows 300 requests in 10 s an address (docs.polymarket.com/api-reference/rate-limits); 10 a second is far below it.
    rate: { by: 'polymarket', limits: [{ per: '1s', max: 10 }] },
    params: { market: 'string', rests_on: 'string?' },
    requests({ market }) {
        if (!SLUG.test(market)) throw new Error(`polymarket: ${JSON.stringify(market)} is not a market slug`);
        return [{ url: `${GAMMA}/markets/slug/${market}`, headers: { accept: 'application/json' } }];
    },
    more({ market }, responses, { since } = {}) {
        if (responses.length !== 1 || responses[0].status >= 400) return [];
        const [yes] = list(json(responses[0]).clobTokenIds, 'token', market);
        return [{ url: `${CLOB}/prices-history?market=${yes}&interval=${since ? '1w' : 'max'}&fidelity=1440`, headers: { accept: 'application/json' } }];
    },
    parse({ market: slug, rests_on = null }, responses) {
        const [first, second] = responses;
        if (!first || first.status >= 400) throw new Error(`polymarket: HTTP ${first?.status} from ${pathOf(first?.url)}`);
        const m = json(first);
        if (m.slug !== slug) throw new Error(`polymarket: ${pathOf(first.url)} is not the market ${slug}`);
        const outcomes = list(m.outcomes, 'outcome', slug), prices = list(m.outcomePrices, 'price', slug).map(Number);
        if (outcomes.length !== 2 || outcomes[0] !== 'Yes' || outcomes[1] !== 'No') throw new Error(`polymarket: ${slug} is not a Yes/No market (${outcomes.join(', ')})`);
        const [yes] = list(m.clobTokenIds, 'token', slug);
        if (second && second.status >= 400) throw new Error(`polymarket: HTTP ${second.status} from ${pathOf(second.url)}`);
        const history = second ? json(second).history : [];
        if (!Array.isArray(history)) throw new Error(`polymarket: ${pathOf(second.url)} is no price history`);
        const settledAt = isoOf(m.closedTime);
        const resolved = m.closed === true && m.umaResolutionStatus === 'resolved';
        const base = {
            expected: true, venue: 'polymarket', market: slug, subject: `polymarket-market:${m.id}`, contract: yes, outcome: 'Yes',
            question: m.question, frequency: 'D', unit: 'probability', closes: isoOf(m.endDate), rule: m.description,
            settlement_source: m.resolutionSource || null, rests_on: rests_on || null,
        };
        const records = [];
        const expectation = (asOf, value, price, bid = null, ask = null) => records.push({
            key: `polymarket:${slug}:${asOf}:${value}`,
            class: 'market.expectation',
            at: asOf,
            title: `${m.question} Yes ${value} as of ${asOf} (Polymarket)`,
            about: `polymarket:${slug}`,
            data: { ...base, date: asOf.slice(0, 10), as_of: asOf, value, price, bid, ask, settled: false, result: null, settled_at: null },
        });
        // A point at or after the close is the settlement's price, not a trader's expectation.
        const end = m.closed && settledAt ? Date.parse(settledAt) : Infinity;
        for (const { t, p } of history) {
            if (!Number.isFinite(t) || !Number.isFinite(p) || p < 0 || p > 1 || t * 1000 >= end) continue;
            expectation(new Date(t * 1000).toISOString(), p, 'history');
        }
        if (!m.closed) {
            const at = Date.parse(first.headers?.date ?? '');
            if (!Number.isFinite(at)) throw new Error(`polymarket: ${pathOf(first.url)} answered with no Date header: the price has no time`);
            const num = v => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
            expectation(new Date(at).toISOString(), prices[0], 'displayed', num(m.bestBid), num(m.bestAsk));
        }
        if (resolved) {
            // A resolved market's prices are its payouts: 1 and 0, or 0.5 each for a market resolved as neither.
            const result = prices[0] === 1 && prices[1] === 0 ? 'yes' : prices[0] === 0 && prices[1] === 1 ? 'no' : null;
            const at = settledAt ?? isoOf(m.updatedAt);
            records.push({
                key: `polymarket:${slug}:settled:${result}`,
                class: 'market.expectation',
                at,
                title: `${m.question} settled ${result ?? 'neither yes nor no'} (Polymarket)`,
                about: `polymarket:${slug}`,
                data: { ...base, date: at.slice(0, 10), as_of: at, value: null, price: null, bid: null, ask: null, settled: true, result, settled_at: at },
            });
        }
        return clocked(records);
    },
};
