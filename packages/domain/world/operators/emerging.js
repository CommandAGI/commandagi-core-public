/**
 * `emerging`: a topic whose weekly count of works rose (docs/records.md § 6.1). Its input is a subfield's weekly
 * `scholarly.topic-count` records (one per topic and week). A topic is emerging when, in each of its newest
 * `consecutive` weeks, its count is at least `min` and at least `rise` times the mean of the `weeks` weeks before them.
 * One record per topic, ever: a discovering script gives it a folder once (docs/scripts.md § the discover effect). Two
 * weeks in a row, not one: a journal that publishes a whole issue on one day makes a one-week spike. Exact: counts are
 * counts. The state keeps `[week, count, seq]` per topic (a subfield has up to 224 topics), not whole entries.
 */
import { output, show } from './common.js';

const COVERAGE = { share: null, of: 'works OpenAlex had indexed when read' };

export default {
    id: 'emerging',
    describe: 'A topic whose weekly count of works is past a level and a multiple of its own recent weeks, for weeks in a row',
    inputs: { a: 'scholarly.topic-count' },
    params: { min: 'integer', rise: 'number', weeks: 'integer?', consecutive: 'integer?', subfield: 'string?' },
    output: ['scholarly.emerging'],
    propagation: 'exact',
    init: () => ({ thread: null, terms: [], topics: {}, emerged: [] }),
    step(state, input, params) {
        const d = input.record.data ?? {};
        if (!/^T\d+$/.test(d.topicId ?? '') || !Number.isInteger(d.count) || typeof d.from !== 'string') return { state, out: [] };
        if (state.emerged.includes(d.topicId)) return { state, out: [] };
        state.thread ??= input.ref?.thread ?? '';
        state.terms = [...new Set([...state.terms, ...(input.record.terms ?? [])])].sort();
        const n = params.weeks ?? 4, run = params.consecutive ?? 2;
        // One count per week (a week read again replaces its count), oldest first, as deep as the rule looks.
        const weeks = (state.topics[d.topicId] ?? []).filter(([from]) => from !== d.from);
        weeks.push([d.from, d.count, input.ref?.seq ?? 0]);
        weeks.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
        const kept = (state.topics[d.topicId] = weeks.slice(-(n + run)));
        if (kept.length < n + run || kept.at(-1)[0] !== d.from) return { state, out: [] };
        const base = kept.slice(0, n), risen = kept.slice(n);
        const baseline = base.reduce((s, w) => s + w[1], 0) / n;
        if (!risen.every(([, c]) => c >= params.min && c >= params.rise * baseline)) return { state, out: [] };
        state.emerged.push(d.topicId);
        delete state.topics[d.topicId];
        const rise = baseline > 0 ? d.count / baseline : d.count;
        const entries = kept.map(([from, , seq]) => ({
            thread: state.thread, seq, key: `openalex:${d.subfieldId}:${d.topicId}:${from}`, status: null, coverage: null, clock: null, flags: [], terms: state.terms,
        }));
        return {
            state,
            out: [output({
                key: `emerging:${d.topicId}`,
                cls: 'scholarly.emerging',
                at: input.record.at,
                about: input.record.about ?? `openalex:${d.topicId}`,
                title: `${d.topic ?? d.topicId}: ${d.count} works a week, ${show(rise)} times its ${n}-week mean of ${show(baseline)}`,
                data: { topicId: d.topicId, topic: d.topic ?? d.topicId, subfield: params.subfield ?? null, count: d.count, baseline, rise, from: d.from, weeks: n },
                entries,
                coverage: COVERAGE,
            })],
        };
    },
};
