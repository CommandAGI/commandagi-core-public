/**
 * `cross`: a series that crosses a level between one value and the next of the same subject (docs/records.md § 6.1).
 * `p` is the probability that the new value is truly on the side it crossed to.
 */
import { output, show } from './common.js';
import { aboutOf, fieldFor, previousPoint, SERIES_PARAMS } from './series.js';
import { farSide } from './threshold.js';

export default {
    id: 'cross',
    describe: 'A series crossing a level, up or down, with the probability that it truly did',
    inputs: { a: '*' },
    params: { level: 'number', ...SERIES_PARAMS },
    output: ['derived.event'],
    propagation: 'probability',
    init: () => ({ histories: [] }),
    step(state, input, params) {
        const r = previousPoint(state, input, params);
        if (!r.point || !r.before) return { state, out: [] };
        const was = Math.sign(r.before.value - params.level), now = Math.sign(r.point.value - params.level);
        if (now === 0 || was === 0 || was === now) return { state, out: [] };
        const kind = now > 0 ? 'cross-up' : 'cross-down';
        const p = farSide(r.point.value, r.point.sd, params.level, now);
        return {
            state,
            out: [output({
                key: `cross:${params.level}:${r.point.entry.at}:${r.point.entry.key}`,
                cls: 'derived.event',
                at: r.point.entry.at,
                about: aboutOf(params, r.point.entry),
                title: `${kind} ${show(params.level)}: ${show(r.before.value)} → ${show(r.point.value)}`,
                data: { kind, value: r.point.value, level: params.level, p, field: fieldFor('a', params) },
                u: { value: r.point.sd },
                entries: [r.before.entry, r.point.entry],
                ...(r.replaced ? { status: 'revised' } : {}),
            })],
        };
    },
};
