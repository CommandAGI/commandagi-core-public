/**
 * `best`: the best bid and the best offer across the venues' quotes of one instrument (docs/records.md § 6.1). Exact:
 * it picks, it does not compute. A venue's quote older than `stale` is left out. Coverage is the venues seen out of the
 * `venues` param when it is given, else the inputs' own.
 */
import { atMs, durationMs, entryOf, hashKeys, output, show } from './common.js';

export default {
    id: 'best',
    describe: 'The best bid and offer across venues: a consolidated quote',
    inputs: { quotes: 'market.quote' },
    params: { stale: 'duration?', venues: 'integer?' },
    output: ['market.quote'],
    propagation: 'exact',
    init: () => ({ books: [] }),
    step(state, input, params = {}) {
        const { record } = input;
        const d = record.data ?? {};
        if (!(d.bid > 0) || !(d.ask > 0)) return { state, out: [] };
        const about = record.about ?? d.symbol ?? '';
        const venue = `${d.feed ?? ''}:${d.bidVenue ?? d.askVenue ?? ''}`;
        let book = state.books.find(b => b.about === about);
        if (!book) {
            book = { about, venues: [] };
            state.books.push(book);
            state.books.sort((a, b) => (a.about < b.about ? -1 : a.about > b.about ? 1 : 0));
        }
        const t = atMs(record.at);
        const held = book.venues.find(v => v.venue === venue);
        if (held && held.t > t) return { state, out: [] };
        const quote = { venue, t, data: d, entry: entryOf(input), u: record.quality?.u ?? null };
        if (held) Object.assign(held, quote);
        else book.venues.push(quote);
        book.venues.sort((a, b) => (a.venue < b.venue ? -1 : a.venue > b.venue ? 1 : 0));
        const staleMs = durationMs(params.stale ?? '5s');
        const live = book.venues.filter(v => t - v.t <= staleMs);
        const bestBid = live.reduce((m, v) => (!m || v.data.bid > m.data.bid ? v : m), null);
        const bestAsk = live.reduce((m, v) => (!m || v.data.ask < m.data.ask ? v : m), null);
        const used = [...new Set([bestBid, bestAsk])];
        const coverage = params.venues ? { share: Math.min(1, live.length / params.venues), of: `${params.venues} venues` } : undefined;
        const data = {
            symbol: d.symbol,
            bid: bestBid.data.bid,
            bidSize: bestBid.data.bidSize,
            ask: bestAsk.data.ask,
            askSize: bestAsk.data.askSize,
            currency: d.currency,
            bidVenue: bestBid.data.bidVenue ?? null,
            askVenue: bestAsk.data.askVenue ?? null,
            feed: bestBid.data.feed,
            consolidated: true,
            conditions: [],
            tape: d.tape ?? null,
        };
        const u = {};
        if (bestBid.u?.bid !== undefined) u.bid = bestBid.u.bid;
        if (bestAsk.u?.ask !== undefined) u.ask = bestAsk.u.ask;
        return {
            state,
            out: [output({
                key: `best:${about}:${record.at}:${hashKeys(used.map(v => v.entry.key))}`,
                cls: 'market.quote',
                at: record.at,
                about: record.about,
                title: `${d.symbol ?? about} best ${show(data.bid)} × ${show(data.ask)} (${live.length} venue${live.length === 1 ? '' : 's'})`,
                data,
                u,
                entries: used.map(v => v.entry),
                coverage,
                flags: data.bid > data.ask ? ['crossed'] : [],
            })],
        };
    },
};
