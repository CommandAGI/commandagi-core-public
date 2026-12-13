/**
 * `surprise`: an actual value against what was expected (docs/records.md § 6.1): a consensus on port `expected` for
 * the same period, else the series' value before (a prior). First order: u² = u(actual)² + u(expected)² + `sd`² (the
 * consensus' own dispersion, when declared); z = (actual − expected) / u.
 */
import { combine } from '../quality.js';
import { hashKeys, output, show } from './common.js';
import { aboutOf, fieldName, pairPoints, previousPoint, SERIES_PARAMS } from './series.js';

export default {
    id: 'surprise',
    describe: 'An actual value against a consensus or the prior value: the difference and its z',
    inputs: { actual: '*', 'expected?': '*' },
    params: { sd: 'number?', ...SERIES_PARAMS },
    output: ['derived.surprise'],
    propagation: 'first-order',
    init: (_params, { ports = ['actual'] } = {}) => ({ two: ports.includes('expected'), pairs: null, histories: [] }),
    step(state, input, params = {}) {
        const as = { ...input, port: input.port === 'expected' ? 'b' : 'a' };
        let actual, expected, revised = false, isCorrelated = false;
        if (state.two) {
            const r = pairPoints(state, as, params);
            if (!r.pair) return { state, out: [] };
            actual = r.pair.a;
            expected = r.pair.b;
            revised = r.revised;
            isCorrelated = r.correlated;
        } else {
            if (as.port !== 'a') return { state, out: [] };
            const r = previousPoint(state, as, params);
            if (!r.point || !r.before) return { state, out: [] };
            actual = r.point;
            expected = r.before;
            revised = !!r.replaced;
        }
        const value = actual.value - expected.value;
        const sds = [actual.sd, expected.sd, ...(params.sd !== undefined ? [params.sd] : [])];
        const u = combine(sds.map((_, i) => (i === 1 ? -1 : 1)), sds, { correlated: isCorrelated });
        const z = u ? value / u : null;
        return {
            state,
            out: [output({
                key: `surprise:${actual.entry.at}:${hashKeys([actual.entry.key, expected.entry.key])}`,
                cls: 'derived.surprise',
                at: actual.entry.at,
                about: aboutOf(params, actual.entry),
                title: `surprise ${show(value)} (${show(actual.value)} vs ${show(expected.value)}${z === null ? '' : `, z ${show(z)}`})`,
                data: { actual: actual.value, expected: expected.value, value, z, field: fieldName(params) },
                u: { actual: actual.sd, expected: expected.sd, value: u },
                entries: [actual.entry, expected.entry],
                flags: isCorrelated ? ['correlated'] : [],
                ...(revised ? { status: 'revised' } : {}),
            })],
        };
    },
};
