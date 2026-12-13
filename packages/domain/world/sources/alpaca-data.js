import { clip, clockOf, daysBefore, json, secret } from './text.js';
import { IEX_COVERAGE } from '../schemas/market.js';

const BASE = 'https://data.alpaca.markets';
const FEED = 'iex';

/**
 * Alpaca market data (docs/sources.md § alpaca-data) with the platform's paper-account key, for a list of symbols:
 * - `bars`: daily bars from the IEX feed (the free plan's live feed: IEX's own trades, not the consolidated tape).
 *   Without `since` the previous session of each symbol (the snapshot's `prevDailyBar`); with it the sessions from ten
 *   days before it (`since` is the newest bar held) up to the day `now` falls on, so a session is read only once it has
 *   closed. Key
 *   `<symbol>:<date>:iex:<close>:<volume>`: a corrected bar is a new record.
 * - `news`: Alpaca's news (Benzinga) that names the symbols, key Alpaca's id.
 * Massive gives bars of the same tickers from the consolidated tape (`massive`): the overlap is deliberate. Two
 * providers that disagree are a signal, and one still reads when the other refuses.
 */
export default {
    id: 'alpaca-data',
    describe: 'Alpaca market data: IEX daily bars and news for a list of symbols; needs the Alpaca key pair',
    terms: 'alpaca',
    classes: ['market.bar', 'market.news'],
    needs: ['alpaca.KEY_ID', 'alpaca.SECRET_KEY'],
    optional: [],
    minEvery: '5m',
    rate: { by: 'alpaca', limits: [{ per: '1m', max: 200 }] },
    params: { symbols: 'string[]', kind: ['bars', 'news'] },
    requests({ symbols, kind }, { secrets, since, now } = {}) {
        const headers = { accept: 'application/json', 'apca-api-key-id': secret(secrets, 'alpaca.KEY_ID', 'alpaca-data'), 'apca-api-secret-key': secret(secrets, 'alpaca.SECRET_KEY', 'alpaca-data') };
        const list = symbols.map(s => s.toUpperCase()).join(',');
        if (kind === 'bars') {
            if (since && !now) throw new Error('alpaca-data: a read after since needs now (the window ends at its day)');
            const url = since
                ? `${BASE}/v2/stocks/bars?${new URLSearchParams({ symbols: list, timeframe: '1Day', start: daysBefore(since, 10), end: `${now.toISOString().slice(0, 10)}T00:00:00Z`, feed: FEED, adjustment: 'raw', limit: '10000', sort: 'asc' })}`
                : `${BASE}/v2/stocks/snapshots?${new URLSearchParams({ symbols: list, feed: FEED })}`;
            return [{ url, headers }];
        }
        if (kind === 'news') {
            const query = new URLSearchParams({ symbols: list, sort: 'desc', limit: '50' });
            if (since) query.set('start', `${daysBefore(since, 1)}T00:00:00Z`);
            return [{ url: `${BASE}/v1beta1/news?${query}`, headers }];
        }
        throw new Error(`alpaca-data: kind is "bars" or "news", not ${JSON.stringify(kind)}`);
    },
    parse({ kind }, responses) {
        const records = [];
        const bar = (symbol, b) => {
            const date = String(b.t).slice(0, 10);
            records.push({
                key: `${symbol}:${date}:${FEED}:${b.c}:${b.v}`,
                class: 'market.bar',
                at: date,
                title: `${symbol} ${date} (IEX): close ${b.c}, volume ${b.v}`,
                about: `ticker:${symbol}`,
                data: { symbol, window: '1d', date, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v, vwap: b.vw ?? null, trades: b.n ?? null, feed: FEED, adjusted: false },
                quality: { coverage: IEX_COVERAGE },
            });
        };
        for (const response of responses) {
            const body = json(response);
            if (body.message && !body.bars && !body.news) throw new Error(`alpaca-data: ${body.message}`);
            if (kind === 'bars') {
                if (body.bars) {
                    for (const [symbol, bars] of Object.entries(body.bars)) for (const b of bars ?? []) if (typeof b.c === 'number') bar(symbol, b);
                }
                else for (const [symbol, snap] of Object.entries(body)) if (snap?.prevDailyBar && typeof snap.prevDailyBar.c === 'number') bar(symbol, snap.prevDailyBar);
            }
            else {
                if (!Array.isArray(body.news)) throw new Error('alpaca-data: no news in the answer');
                for (const n of body.news) {
                    if (n.id == null || !n.created_at) continue;
                    records.push({
                        key: String(n.id),
                        class: 'market.news',
                        at: new Date(n.created_at).toISOString(),
                        title: clip(`${n.source ?? 'news'}: ${n.headline}`, 300),
                        about: (n.symbols ?? []).length === 1 ? `ticker:${n.symbols[0]}` : 'alpaca:news',
                        data: { title: n.headline, publisher: n.source ?? null, url: n.url ?? null, author: n.author || null, published: n.created_at, updated: n.updated_at ?? null, symbols: n.symbols ?? [], summary: clip(n.summary), sentiment: null, sentimentReasoning: null },
                        quality: { clock: clockOf(n.created_at) },
                    });
                }
            }
        }
        return records;
    },
};
