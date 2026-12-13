import { clocked, json, pathOf } from './text.js';

const API = 'https://external-api.kalshi.com/trade-api/v2';
const TICKER = /^[A-Z0-9][A-Z0-9.-]*$/;
/** A market whose result is known: Kalshi's states after trading ends (determined, then finalized). */
const SETTLED = new Set(['determined', 'settled', 'finalized']);
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * One Kalshi market's probability of Yes (docs/sources.md § kalshi; docs/statistics.md § expectations), from the public
 * market endpoint (`/markets/<ticker>`, no key): its last traded price of Yes in dollars (a contract pays $1), as of
 * the answer's time (its `Date` header), with the best bid and ask; a settled market gives its result instead. The
 * terms hold every read (terms/prediction-markets.js: the Developer Agreement limits the API to a member's own trading),
 * so no runtime reads it until Kalshi answers; the adapter is held to two captures.
 */
export default {
    id: 'kalshi',
    describe: "a Kalshi market's last price of Yes and its settlement (external-api.kalshi.com/trade-api/v2/markets); keyless; held by its terms",
    classes: ['market.expectation'],
    terms: 'kalshi',
    needs: [],
    optional: [],
    minEvery: '1d',
    // Kalshi meters authenticated reads in tokens by tier (docs.kalshi.com/getting_started/rate_limits) and states no
    // limit for the public endpoints: one read a second.
    rate: { by: 'kalshi', limits: [{ per: '1s', max: 1 }] },
    params: { market: 'string', rests_on: 'string?' },
    requests({ market }) {
        if (!TICKER.test(market)) throw new Error(`kalshi: ${JSON.stringify(market)} is not a market ticker`);
        return [{ url: `${API}/markets/${market}`, headers: { accept: 'application/json' } }];
    },
    parse({ market: ticker, rests_on = null }, responses) {
        const [response] = responses;
        if (!response || response.status >= 400) throw new Error(`kalshi: HTTP ${response?.status} from ${pathOf(response?.url)}`);
        const m = json(response).market;
        if (!m || m.ticker !== ticker) throw new Error(`kalshi: ${pathOf(response.url)} is not the market ${ticker}`);
        if (m.market_type !== 'binary') throw new Error(`kalshi: ${ticker} is a ${m.market_type} market, not a binary one`);
        const base = {
            expected: true, venue: 'kalshi', market: ticker, subject: `kalshi-market:${ticker}`, contract: `${ticker}:yes`, outcome: m.yes_sub_title || 'Yes',
            question: m.title, frequency: 'D', unit: 'probability', closes: m.close_time ?? null,
            rule: [m.rules_primary, m.rules_secondary].filter(Boolean).join('\n\n'), settlement_source: null, rests_on: rests_on || null,
        };
        const about = `kalshi:${ticker}`;
        if (SETTLED.has(m.status) && (m.result === 'yes' || m.result === 'no')) {
            // Kalshi gives no settlement time: its last update of a settled market is when it set the result.
            const at = m.updated_time;
            return clocked([{
                key: `kalshi:${ticker}:settled:${m.result}`, class: 'market.expectation', at, about,
                title: `${m.title} settled ${m.result}${m.expiration_value ? ` (${m.expiration_value})` : ''} (Kalshi)`,
                data: { ...base, date: at.slice(0, 10), as_of: at, value: null, price: null, bid: null, ask: null, settled: true, result: m.result, settled_at: at },
            }]);
        }
        if (m.status !== 'active') return clocked([]);
        const at = Date.parse(response.headers?.date ?? '');
        if (!Number.isFinite(at)) throw new Error(`kalshi: ${pathOf(response.url)} answered with no Date header: the price has no time`);
        const asOf = new Date(at).toISOString(), value = num(m.last_price_dollars);
        if (value === null || value < 0 || value > 1) throw new Error(`kalshi: ${ticker} has no last price`);
        return clocked([{
            key: `kalshi:${ticker}:${asOf}:${value}`, class: 'market.expectation', at: asOf, about,
            title: `${m.title} Yes ${value} as of ${asOf} (Kalshi)`,
            data: { ...base, date: asOf.slice(0, 10), as_of: asOf, value, price: 'last', bid: num(m.yes_bid_dollars), ask: num(m.yes_ask_dollars), settled: false, result: null, settled_at: null },
        }]);
    },
};
