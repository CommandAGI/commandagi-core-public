import { clip, clockOf, daysBefore, json, num, secret } from './text.js';

const BASE = 'https://api.massive.com';
const day = ms => new Date(ms).toISOString().slice(0, 10);

/**
 * Massive (the market-data provider that was Polygon.io; docs/sources.md § massive), one ticker, one `kind`:
 * - `aggs`: daily bars. Without `since` the previous session (`/prev`); with it the sessions from ten days before it
 *   (a corrected close is read again) to the day before `now`, so a session is read only once it has closed. `since` is
 *   the newest bar held, never the end of the window: a window that ended at it read the same ten days forever
 *   (production's bars stopped at 2026-10-13). Key `<ticker>:<date>:<close>`: a corrected close
 *   is a new record. The volume is not in the key: `/prev` writes it to eight digits, the range in full.
 * - `splits`, `dividends`: corporate actions, key Massive's id.
 * - `news`: articles that name the ticker, key Massive's id, with Massive's per-ticker sentiment when it has one.
 * The key goes in the Authorization header, never in the URL. The plan of the platform's key (Stocks Basic) allows five
 * requests a minute in all, end-of-day data and two years of history.
 */
export default {
    id: 'massive',
    describe: 'Massive (Polygon) US stocks: daily bars, splits, dividends, ticker news; needs a Massive key',
    terms: 'massive',
    classes: ['market.bar', 'market.split', 'market.dividend', 'market.news'],
    needs: ['massive.API_KEY'],
    optional: [],
    minEvery: '1h',
    rate: { by: 'massive', limits: [{ per: '1m', max: 5 }] },
    params: { ticker: 'string', kind: ['aggs', 'splits', 'dividends', 'news'] },
    requests({ ticker, kind }, { secrets, since, now } = {}) {
        const key = secret(secrets, 'massive.API_KEY', 'massive');
        const t = encodeURIComponent(ticker.toUpperCase());
        const headers = { accept: 'application/json', authorization: `Bearer ${key}` };
        if (kind === 'aggs') {
            if (since && !now) throw new Error('massive: a read after since needs now (the window ends the day before it)');
            const url = since
                ? `${BASE}/v2/aggs/ticker/${t}/range/1/day/${daysBefore(since, 10)}/${daysBefore(now.toISOString(), 1)}?adjusted=true&sort=asc&limit=5000`
                : `${BASE}/v2/aggs/ticker/${t}/prev?adjusted=true`;
            return [{ url, headers }];
        }
        if (kind === 'splits') return [{ url: `${BASE}/v3/reference/splits?ticker=${t}&limit=100`, headers }];
        if (kind === 'dividends') return [{ url: `${BASE}/v3/reference/dividends?ticker=${t}&limit=100`, headers }];
        if (kind === 'news') {
            const after = since ? `&published_utc.gte=${daysBefore(since, 1)}` : '';
            return [{ url: `${BASE}/v2/reference/news?ticker=${t}&order=desc&sort=published_utc&limit=50${after}`, headers }];
        }
        throw new Error(`massive: kind is "aggs", "splits", "dividends" or "news", not ${JSON.stringify(kind)}`);
    },
    parse({ ticker, kind }, responses) {
        const T = ticker.toUpperCase(), records = [];
        for (const response of responses) {
            // A plan refusal (403) or the rate limit (429) says why in JSON; the message names no key.
            if (response.status === 403 || response.status === 429) {
                let why = null;
                try { const b = JSON.parse(response.text); why = b.message ?? b.error; } catch { /* not Massive's JSON */ }
                if (why) throw new Error(`massive: HTTP ${response.status}: ${why}`);
            }
            const body = json(response);
            if (body.status === 'ERROR' || body.status === 'NOT_AUTHORIZED') throw new Error(`massive: ${body.message ?? body.error ?? body.status}`);
            for (const r of body.results ?? []) {
                if (kind === 'aggs') {
                    if (typeof r.t !== 'number' || typeof r.c !== 'number') continue;
                    const date = day(r.t);
                    records.push({
                        key: `${T}:${date}:${r.c}`,
                        class: 'market.bar',
                        at: date,
                        title: `${T} ${date}: close ${r.c}, volume ${Math.round(r.v)}`,
                        about: `ticker:${T}`,
                        data: { symbol: T, window: '1d', date, open: r.o, high: r.h, low: r.l, close: r.c, volume: r.v, vwap: r.vw ?? null, trades: r.n ?? null, feed: 'sip', adjusted: body.adjusted !== false },
                    });
                }
                else if (kind === 'splits') {
                    if (!r.id || !r.execution_date) continue;
                    records.push({
                        key: r.id,
                        class: 'market.split',
                        at: r.execution_date,
                        title: `${T} split ${r.split_to}-for-${r.split_from} on ${r.execution_date}`,
                        about: `ticker:${T}`,
                        data: { symbol: r.ticker ?? T, executionDate: r.execution_date, from: r.split_from, to: r.split_to },
                    });
                }
                else if (kind === 'dividends') {
                    if (!r.id || !(r.declaration_date || r.ex_dividend_date)) continue;
                    records.push({
                        key: r.id,
                        class: 'market.dividend',
                        at: r.declaration_date ?? r.ex_dividend_date,
                        title: `${T} dividend ${r.cash_amount} ${r.currency ?? ''}, ex-date ${r.ex_dividend_date}, paid ${r.pay_date}`.replace(/\s+,/g, ','),
                        about: `ticker:${T}`,
                        data: { symbol: r.ticker ?? T, amount: num(r.cash_amount), currency: r.currency ?? null, type: r.dividend_type ?? null, frequency: r.frequency ?? null, declared: r.declaration_date ?? null, exDate: r.ex_dividend_date ?? null, recordDate: r.record_date ?? null, payDate: r.pay_date ?? null },
                    });
                }
                else {
                    if (!r.id || !r.published_utc) continue;
                    const insight = (r.insights ?? []).find(i => i.ticker === T);
                    records.push({
                        key: r.id,
                        class: 'market.news',
                        at: new Date(r.published_utc).toISOString(),
                        title: clip(`${r.publisher?.name ?? 'news'}: ${r.title}`, 300),
                        about: `ticker:${T}`,
                        data: { title: r.title, publisher: r.publisher?.name ?? null, url: r.article_url ?? null, author: r.author ?? null, published: r.published_utc, updated: null, symbols: r.tickers ?? [], summary: clip(r.description), sentiment: insight?.sentiment ?? null, sentimentReasoning: clip(insight?.sentiment_reasoning, 300) },
                        quality: { clock: clockOf(r.published_utc) },
                    });
                }
            }
        }
        return records;
    },
};
