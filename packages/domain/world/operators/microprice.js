/** `microprice`: the size-weighted price of a top-of-book quote and its imbalance (docs/records.md § 6.1). First order. */
import { combine, toSd } from '../quality.js';
import { entryOf, output, show, uFormOf } from './common.js';

export default {
    id: 'microprice',
    describe: 'The size-weighted price of a top-of-book quote, and its book imbalance',
    inputs: { quotes: 'market.quote' },
    params: { tick: 'number?' },
    output: ['market.microprice'],
    propagation: 'first-order',
    init: () => null,
    step(state, input, params = {}) {
        const { record } = input;
        const { bid, ask, bidSize, askSize } = record.data ?? {};
        const size = (bidSize ?? 0) + (askSize ?? 0);
        if (!(bid > 0) || !(ask > 0) || !(size > 0)) return { state, out: [] };
        const opts = { tick: params.tick };
        const ub = toSd(uFormOf(record, 'bid', opts), bid), ua = toSd(uFormOf(record, 'ask', opts), ask);
        const price = (bid * askSize + ask * bidSize) / size;
        return {
            state,
            out: [output({
                key: `micro:${record.key}`,
                cls: 'market.microprice',
                at: record.at,
                about: record.about,
                title: `${record.data.symbol ?? record.about ?? ''} microprice ${show(price)}`.trim(),
                data: { price, imbalance: bidSize / size },
                u: { price: combine([askSize / size, bidSize / size], [ub, ua]) },
                entries: [entryOf(input)],
                flags: bid > ask ? ['crossed'] : [],
            })],
        };
    },
};
