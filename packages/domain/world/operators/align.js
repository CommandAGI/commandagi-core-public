/**
 * `align`: an as-of join (docs/records.md § 6.1). Each value of a is joined with b's newest value no newer than it and
 * at most `tolerance` older. b's uncertainty grows by its drift over the gap: `drift · √Δt` for a random walk (`drift`
 * per √s) or `rate · Δt` for a known rate (`rate` per s); the record says `extrapolated`. A gap with neither declared
 * makes b's uncertainty unknown: the operator does not assume a value holds still.
 */
import { drift } from '../quality.js';
import { atMs, durationMs, entryOf, hashKeys, output, pointOf, show } from './common.js';
import { aboutOf, fieldFor, fieldName, SERIES_PARAMS } from './series.js';

const KEEP = 64;

export default {
    id: 'align',
    describe: 'Join each value of a with the newest value of b no newer than it (as of), b\'s drift added',
    inputs: { a: '*', b: '*' },
    params: { tolerance: 'duration', drift: 'number?', rate: 'number?', ...SERIES_PARAMS },
    output: ['derived.aligned'],
    propagation: 'first-order',
    init: () => ({ b: [] }),
    step(state, input, params) {
        const t = atMs(input.record.at);
        const point = pointOf(input, fieldFor(input.port, params), params);
        if (!point) return { state, out: [] };
        if (input.port === 'b') {
            const i = state.b.findIndex(([x]) => x === t);
            if (i >= 0) state.b[i] = [t, point];
            else state.b.push([t, point]);
            state.b.sort((x, y) => x[0] - y[0]);
            if (state.b.length > KEEP) state.b.splice(0, state.b.length - KEEP);
            return { state, out: [] };
        }
        const tol = durationMs(params.tolerance);
        const hit = [...state.b].reverse().find(([x]) => x <= t && t - x <= tol);
        if (!hit) return { state, out: [] };
        const b = hit[1];
        const ageB = (t - hit[0]) / 1000;
        const sdB = drift(b.sd, { dtSeconds: ageB, d: params.drift, v: params.rate });
        const a = { ...point, entry: entryOf(input) };
        return {
            state,
            out: [output({
                key: `align:${input.record.at}:${hashKeys([a.entry.key, b.entry.key])}`,
                cls: 'derived.aligned',
                at: input.record.at,
                about: aboutOf(params, a.entry),
                title: `${show(a.value)} with ${show(b.value)} (${ageB}s older)`,
                data: { a: a.value, b: b.value, ageA: 0, ageB, field: fieldName(params) },
                u: { a: a.sd, b: sdB },
                entries: [a.entry, b.entry],
                flags: ageB > 0 ? ['extrapolated'] : [],
            })],
        };
    },
};
