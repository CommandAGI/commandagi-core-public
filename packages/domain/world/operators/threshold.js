/**
 * `threshold`: a value on the far side of a level (docs/records.md § 6.1). `direction` is `above` (absent) or `below`.
 * `p` is the probability that the true value is on the far side, Φ((x − level) / u); a record is made when p is at
 * least `minP` (0.5: the value itself is past the level). An unknown u gives p null, and the value alone decides.
 */
import { normalCdf } from '../quality.js';
import { entryOf, output, pointOf, show } from './common.js';
import { aboutOf, fieldFor, SERIES_PARAMS } from './series.js';

/** The probability that a value with sd `sd` is truly beyond `level` on `side` (+1 above, −1 below). */
export function farSide(value, sd, level, side) {
    if (sd === null || sd === undefined) return null;
    if (sd === 0) return side * (value - level) > 0 ? 1 : 0;
    return normalCdf((side * (value - level)) / sd);
}

export default {
    id: 'threshold',
    describe: 'A value on the far side of a level, with the probability that it truly is',
    inputs: { a: '*' },
    params: { level: 'number', direction: ['above', 'below', null], minP: 'number?', ...SERIES_PARAMS },
    output: ['derived.event'],
    propagation: 'probability',
    init: () => null,
    step(state, input, params) {
        const point = pointOf(input, fieldFor('a', params), params);
        if (!point) return { state, out: [] };
        const kind = params.direction ?? 'above';
        const side = kind === 'above' ? 1 : -1;
        const p = farSide(point.value, point.sd, params.level, side);
        const past = side * (point.value - params.level) > 0;
        if (p === null ? !past : p < (params.minP ?? 0.5)) return { state, out: [] };
        const entry = entryOf(input);
        return {
            state,
            out: [output({
                key: `threshold:${params.level}:${input.record.at}:${entry.key}`,
                cls: 'derived.event',
                at: input.record.at,
                about: aboutOf(params, entry),
                title: `${show(point.value)} ${kind} ${show(params.level)}${p === null ? '' : ` (p ${show(p)})`}`,
                data: { kind, value: point.value, level: params.level, p, field: fieldFor('a', params) },
                u: { value: point.sd },
                entries: [entry],
            })],
        };
    },
};
