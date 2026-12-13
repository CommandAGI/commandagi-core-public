/**
 * `compare`: the same quantity from two sources (docs/records.md § 6.1). delta = a − b, first order, `correlated` when
 * they share an ancestor; z = delta / u(delta). They agree when |z| ≤ `agree` (2). The record is `verified` only when
 * they agree and come from two different holders (two adapters of one publisher are one source, § 3.3).
 */
import { assertionOf, combine } from '../quality.js';
import { hashKeys, holderOf, output, show } from './common.js';
import { aboutOf, fieldName, pairPoints, SERIES_PARAMS } from './series.js';

export default {
    id: 'compare',
    describe: 'The same quantity from two sources: their difference and how many uncertainties it is',
    inputs: { a: '*', b: '*' },
    params: { agree: 'number?', ...SERIES_PARAMS },
    output: ['derived.agreement'],
    propagation: 'first-order',
    init: () => ({ pairs: null }),
    step(state, input, params = {}) {
        const r = pairPoints(state, input, params);
        if (!r.pair) return { state, out: [] };
        const { a, b } = r.pair;
        const delta = a.value - b.value;
        const u = combine([1, -1], [a.sd, b.sd], { correlated: r.correlated });
        const z = u ? delta / u : null;
        const agree = z === null ? delta === 0 : Math.abs(z) <= (params.agree ?? 2);
        const assertion = assertionOf(
            [a.entry, b.entry].map(e => ({ holder: holderOf(e), assertion: e.assertion })),
            { agree },
        );
        return {
            state,
            out: [output({
                key: `compare:${input.record.at}:${hashKeys([a.entry.key, b.entry.key])}`,
                cls: 'derived.agreement',
                at: input.record.at,
                about: aboutOf(params, a.entry),
                title: `${agree ? 'agree' : 'disagree'}: ${show(a.value)} vs ${show(b.value)} (Δ ${show(delta)}${z === null ? '' : `, z ${show(z)}`})`,
                data: { a: a.value, b: b.value, delta, z, agree, field: fieldName(params) },
                u: { a: a.sd, b: b.sd, delta: u },
                entries: [a.entry, b.entry],
                flags: r.correlated ? ['correlated'] : [],
                ...(assertion ? { assertion } : {}),
                ...(r.revised ? { status: 'revised' } : {}),
            })],
        };
    },
};
