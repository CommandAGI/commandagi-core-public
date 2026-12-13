/**
 * The operators that make one `derived.value` from two numbers (`ratio`, `diff`, `pct-change`, `log-return`). With
 * ports a and b, the two are a's and b's values at one time; with port a only, they are a value and the value before it
 * of the same subject. First order from the partial derivatives each declares; `correlated` when a and b share an
 * ancestor.
 */
import { combine } from '../quality.js';
import { hashKeys, isoOf, output, show } from './common.js';
import { aboutOf, fieldName, pairPoints, previousPoint, SERIES_PARAMS } from './series.js';

export function valueOperator({ id, describe, f, partials, symbol }) {
    return {
        id,
        describe,
        inputs: { a: '*', 'b?': '*' },
        params: SERIES_PARAMS,
        output: ['derived.value'],
        propagation: 'first-order',
        init: (_params, { ports = ['a'] } = {}) => ({ two: ports.includes('b'), pairs: null, histories: [] }),
        step(state, input, params = {}) {
            let a, b, revised = false, isCorrelated = false;
            if (state.two) {
                const r = pairPoints(state, input, params);
                if (!r.pair) return { state, out: [] };
                ({ a, b } = r.pair);
                revised = r.revised;
                isCorrelated = r.correlated;
            } else {
                if (input.port !== 'a') return { state, out: [] };
                const r = previousPoint(state, input, params);
                if (!r.point || !r.before) return { state, out: [] };
                a = r.point;
                b = r.before;
                revised = !!r.replaced;
            }
            const value = f(a.value, b.value);
            if (!Number.isFinite(value)) return { state, out: [] };
            const d = partials(a.value, b.value);
            return {
                state,
                out: [output({
                    key: `${id}:${a.entry.at}:${hashKeys([a.entry.key, b.entry.key])}`,
                    cls: 'derived.value',
                    at: a.entry.at,
                    about: aboutOf(params, a.entry),
                    title: `${id} ${show(value)} (${show(a.value)} ${symbol} ${show(b.value)})`,
                    data: { op: id, value, a: a.value, b: b.value, bAt: isoOf(Date.parse(b.entry.at)), field: fieldName(params) },
                    u: { value: combine(d, [a.sd, b.sd], { correlated: isCorrelated }), a: a.sd, b: b.sd },
                    entries: [a.entry, b.entry],
                    flags: isCorrelated ? ['correlated'] : [],
                    ...(revised ? { status: 'revised' } : {}),
                })],
            };
        },
    };
}

export { SERIES_PARAMS };
