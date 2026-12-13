import { amountsU, unixDay } from './crypto.js';
import { bodyOf, clocked, json } from './text.js';

/** DefiLlama's stablecoin ids of the coins the monitors name (stablecoins.llama.fi/stablecoins). */
const SYMBOLS = { 1: 'USDT', 2: 'USDC', 3: 'DAI', 120: 'PYUSD' };
const SLUG = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
/** Days kept of a daily history: a first read's window, and the most one read appends. */
const DAYS = 35;
const DAY_S = 86400;

const sinceDay = since => (since ? Math.floor(Date.parse(since) / 1000 / DAY_S) * DAY_S - 7 * DAY_S : null);
/** The newest `DAYS` points (by the answer's own dates, no clock), and none before a week before `since`. */
function recent(points, since) {
    const from = sinceDay(since);
    const kept = points.filter(p => Number.isFinite(p.t) && (from === null || p.t >= from)).sort((a, b) => a.t - b.t);
    return kept.slice(-DAYS);
}
const usd = v => (v && typeof v === 'object' ? v.peggedUSD : v);

/**
 * DefiLlama's free public API (docs/sources.md § defillama), keyless, one `kind`:
 *
 * - `stablecoin`: `stablecoins.llama.fi/stablecoincharts/all?stablecoin=<id>` (every chain) and one chart per named
 *   chain: a `crypto.stablecoin-supply` record per day, key `<id>:<chain>:<day>:<circulating>` (a revised day is a new
 *   record), the newest 35 days.
 * - `protocol`: `api.llama.fi/tvl/<slug>`, a bare number: one `crypto.tvl` record, `at` the answer's `Date`.
 * - `chain`: `api.llama.fi/v2/historicalChainTvl/<chain>`: a `crypto.tvl` record per day, the newest 35 days.
 *
 * DefiLlama's terms forbid commercial use and republishing without consent (terms/crypto.js): every script keeps
 * this source commented out.
 */
export default {
    id: 'defillama',
    describe: 'DefiLlama: stablecoin circulating supply by chain (daily), a protocol\'s TVL, a chain\'s TVL (daily); keyless',
    classes: ['crypto.stablecoin-supply', 'crypto.tvl'],
    terms: 'defillama',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { kind: ['stablecoin', 'protocol', 'chain'], id: 'string', chains: 'string[]?' },
    requests({ kind, id, chains }) {
        if (!SLUG.test(id)) throw new Error(`defillama: ${JSON.stringify(id)} is not an id`);
        const headers = { accept: 'application/json' };
        if (kind === 'stablecoin') {
            if (!/^\d+$/.test(id)) throw new Error('defillama: a stablecoin id is a number (1 USDT, 2 USDC)');
            for (const c of chains ?? []) if (!SLUG.test(c)) throw new Error(`defillama: ${JSON.stringify(c)} is not a chain`);
            return ['all', ...(chains ?? [])].map(c => ({ url: `https://stablecoins.llama.fi/stablecoincharts/${encodeURIComponent(c)}?stablecoin=${id}`, headers }));
        }
        if (chains) throw new Error('defillama: chains is for a stablecoin');
        if (kind === 'protocol') return [{ url: `https://api.llama.fi/tvl/${encodeURIComponent(id)}`, headers }];
        return [{ url: `https://api.llama.fi/v2/historicalChainTvl/${encodeURIComponent(id)}`, headers }];
    },
    parse({ kind, id, chains }, responses, { since } = {}) {
        const records = [];
        if (kind === 'stablecoin') {
            const names = ['all', ...(chains ?? [])];
            responses.forEach((response, i) => {
                const body = json(response);
                if (!Array.isArray(body)) throw new Error(`defillama: ${String(body?.message ?? 'not a chart').slice(0, 200)}`);
                const chain = names[i] ?? 'all';
                const points = recent(body.map(p => ({ ...p, t: Number(p.date) })), since);
                for (const p of points) {
                    const circulating = usd(p.totalCirculating);
                    if (typeof circulating !== 'number') continue;
                    const day = unixDay(p.t), symbol = SYMBOLS[id] ?? null;
                                        records.push({
                        key: `${id}:${chain}:${day}:${circulating}`, class: 'crypto.stablecoin-supply', at: day, about: `defillama:stablecoin:${id}`,
                        title: `${symbol ?? `stablecoin ${id}`} on ${chain} ${day}: ${Math.round(circulating).toLocaleString('en-US')} circulating`,
                        data: { stablecoin: id, symbol, chain, date: day, circulating, circulatingUsd: usd(p.totalCirculatingUSD) ?? null, unreleased: usd(p.totalUnreleased) ?? null, currency: 'USD' },
                    });
                }
            });
            return clocked(records);
        }
        const [response] = responses;
        if (kind === 'protocol') {
            const text = bodyOf(response).trim();
            const tvl = Number(text);
            if (!/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(text) || !Number.isFinite(tvl)) throw new Error(`defillama: the TVL of ${id} is not a number`);
            const date = response.headers?.date ?? response.headers?.Date;
            const served = date ? new Date(date) : null;
            if (!served || Number.isNaN(served.getTime())) throw new Error('defillama: the answer has no Date header');
            const at = served.toISOString().replace('.000Z', 'Z');
            const u = amountsU({ tvl: [tvl, { printed: text }] });
            return [{
                key: `protocol:${id}:${at}:${tvl}`, class: 'crypto.tvl', at, about: `defillama:protocol:${id}`,
                title: `${id} TVL: $${Math.round(tvl).toLocaleString('en-US')}`,
                data: { kind: 'protocol', id, tvl, currency: 'USD' },
                // `at` is when DefiLlama served the figure (its Date header, to the second).
                quality: { ...(Object.keys(u).length ? { u } : {}), clock: { sd: 500 } },
            }];
        }
        const body = json(response);
        if (!Array.isArray(body)) throw new Error(`defillama: ${String(body?.message ?? 'not a series').slice(0, 200)}`);
        for (const p of recent(body.map(x => ({ ...x, t: Number(x.date) })), since)) {
            if (typeof p.tvl !== 'number') continue;
            const day = unixDay(p.t);
            records.push({
                key: `chain:${id}:${day}:${p.tvl}`, class: 'crypto.tvl', at: day, about: `defillama:chain:${id}`,
                title: `${id} TVL ${day}: $${Math.round(p.tvl).toLocaleString('en-US')}`,
                data: { kind: 'chain', id, tvl: p.tvl, currency: 'USD' },
            });
        }
        return clocked(records);
    },
};
