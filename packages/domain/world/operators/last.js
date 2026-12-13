/** `last`: the newest record of each subject, as it came (docs/records.md § 6.1). Exact: nothing is computed. */
import { atMs } from './common.js';

export default {
    id: 'last',
    describe: 'The newest record of each subject (about), in its own class',
    inputs: { records: '*' },
    params: {},
    output: ['*'],
    propagation: 'exact',
    init: () => ({ newest: [] }),
    step(state, { record, ref }) {
        const about = record.about ?? '';
        const t = atMs(record.at);
        const held = state.newest.find(([a]) => a === about);
        if (held && (held[1] > t || (held[1] === t && held[2] === record.key))) return { state, out: [] };
        if (held) {
            held[1] = t;
            held[2] = record.key;
        } else state.newest.push([about, t, record.key]);
        state.newest.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
        return {
            state,
            out: [{
                key: record.key,
                class: record.class,
                at: record.at,
                ...(record.about ? { about: record.about } : {}),
                title: record.title,
                data: record.data,
                ...(record.quality ? { quality: record.quality } : {}),
                terms: [...(record.terms ?? [])].sort(),
                inputs: [{ thread: ref?.thread ?? '', seq: ref?.seq ?? 0, key: record.key }],
            }],
        };
    },
};
