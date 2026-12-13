/**
 * `spread`: a − b of two numeric series at the same time (docs/records.md § 6.1). First order; when the two share an
 * ancestor the absolute terms add (full correlation) and the record says `correlated`.
 */
import { combine } from '../quality.js';
import { hashKeys, output, show } from './common.js';
import { aboutOf, fieldName, pairPoints, SERIES_PARAMS } from './series.js';

export default {
    id: 'spread',
    describe: 'The difference a − b of two numeric series at the same time',
    inputs: { a: '*', b: '*' },
    params: SERIES_PARAMS,
    output: ['derived.spread'],
    propagation: 'first-order',
    init: () => ({ pairs: null }),
    step(state, input, params = {}) {
        const r = pairPoints(state, input, params);
        if (!r.pair) return { state, out: [] };
        const { a, b } = r.pair;
        const value = a.value - b.value;
        return {
            state,
            out: [output({
                key: `spread:${input.record.at}:${hashKeys([a.entry.key, b.entry.key])}`,
                cls: 'derived.spread',
                at: input.record.at,
                about: aboutOf(params, a.entry),
                title: `spread ${show(value)} (${show(a.value)} − ${show(b.value)})`,
                data: { a: a.value, b: b.value, value, field: fieldName(params) },
                u: { a: a.sd, b: b.sd, value: combine([1, -1], [a.sd, b.sd], { correlated: r.correlated }) },
                entries: [a.entry, b.entry],
                flags: r.correlated ? ['correlated'] : [],
                ...(r.revised ? { status: 'revised' } : {}),
            })],
        };
    },
};
