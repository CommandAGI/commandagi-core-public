/**
 * `midpoint`: the midpoint, spread and spread in basis points of a top-of-book quote (docs/records.md § 6.1). First
 * order; `mid` also keeps the hard bounds [bid, ask]. A one-sided quote (a side at 0) makes nothing.
 */
import { combine, toSd } from '../quality.js';
import { entryOf, output, show, uFormOf } from './common.js';

export default {
    id: 'midpoint',
    describe: 'Midpoint, spread and spread in basis points of a top-of-book quote',
    inputs: { quotes: 'market.quote' },
    params: { tick: 'number?' },
    output: ['market.midpoint'],
    propagation: 'first-order',
    init: () => null,
    step(state, input, params = {}) {
        const { record } = input;
        const { bid, ask } = record.data ?? {};
        if (!(bid > 0) || !(ask > 0)) return { state, out: [] };
        const opts = { tick: params.tick };
        const ub = toSd(uFormOf(record, 'bid', opts), bid), ua = toSd(uFormOf(record, 'ask', opts), ask);
        const mid = (bid + ask) / 2, spread = ask - bid, bps = (spread / mid) * 1e4;
        const sdMid = combine([0.5, 0.5], [ub, ua]);
        const s2 = (bid + ask) ** 2;
        return {
            state,
            out: [output({
                key: `mid:${record.key}`,
                cls: 'market.midpoint',
                at: record.at,
                about: record.about,
                title: `${record.data.symbol ?? record.about ?? ''} mid ${show(mid)} (spread ${show(spread)})`.trim(),
                data: { mid, spread, spreadBps: bps, bid, ask },
                u: {
                    mid: sdMid === null ? 'unknown' : { sd: sdMid, lo: Math.min(bid, ask), hi: Math.max(bid, ask) },
                    spread: combine([1, -1], [ua, ub]),
                    spreadBps: combine([(1e4 * 4 * bid) / s2, (-1e4 * 4 * ask) / s2], [ua, ub]),
                    bid: ub,
                    ask: ua,
                },
                entries: [entryOf(input)],
                flags: bid > ask ? ['crossed'] : [],
            })],
        };
    },
};
