/**
 * `revision`: a published value of one period that changed (docs/records.md § 6.1). The series keeps one value per
 * period (`at`); a record of a period already held with another value makes a `derived.revision`. Exact.
 */
import { combine } from '../quality.js';
import { atMs, entryOf, hashKeys, output, pointOf, show } from './common.js';
import { aboutOf, fieldFor, SERIES_PARAMS } from './series.js';

/** Periods held per subject. */
const KEEP = 256;

export default {
    id: 'revision',
    describe: 'A value of one period that changed: from, to and the difference',
    inputs: { a: '*' },
    params: SERIES_PARAMS,
    output: ['derived.revision'],
    propagation: 'exact',
    init: () => ({ series: [] }),
    step(state, input, params = {}) {
        const point = pointOf(input, fieldFor('a', params), params);
        if (!point) return { state, out: [] };
        const about = input.record.about ?? '';
        let s = state.series.find(x => x.about === about);
        if (!s) {
            s = { about, periods: [] };
            state.series.push(s);
            state.series.sort((x, y) => (x.about < y.about ? -1 : x.about > y.about ? 1 : 0));
        }
        const t = atMs(input.record.at);
        const i = s.periods.findIndex(([x]) => x === t);
        const held = i >= 0 ? s.periods[i][1] : null;
        const kept = { value: point.value, sd: point.sd, entry: entryOf(input) };
        if (i >= 0) s.periods[i] = [t, kept];
        else s.periods.push([t, kept]);
        s.periods.sort((x, y) => x[0] - y[0]);
        if (s.periods.length > KEEP) s.periods.splice(0, s.periods.length - KEEP);
        if (!held || held.value === point.value) return { state, out: [] };
        const delta = point.value - held.value;
        return {
            state,
            out: [output({
                key: `revision:${input.record.at}:${hashKeys([held.entry.key, kept.entry.key])}`,
                cls: 'derived.revision',
                at: input.record.at,
                about: aboutOf(params, kept.entry),
                title: `revised ${show(held.value)} → ${show(point.value)} (${delta > 0 ? '+' : ''}${show(delta)})`,
                data: { from: held.value, to: point.value, delta, fromKey: held.entry.key, field: fieldFor('a', params) },
                // The change is a fact of the two publications; each value keeps its own printed uncertainty.
                u: { from: held.sd, to: point.sd, delta: combine([1, -1], [point.sd, held.sd]) },
                entries: [held.entry, kept.entry],
                status: 'revised',
            })],
        };
    },
};
