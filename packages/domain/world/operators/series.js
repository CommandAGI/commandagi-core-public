/**
 * What the series operators share (`spread`, `ratio`, `diff`, `pct-change`, `log-return`, `compare`, `surprise`,
 * `rolling`, `threshold`, `cross`, `revision`): the field each port reads, two series paired by time, and one series'
 * history per subject.
 */
import { atMs, correlated, entryOf, historyStep, pairStep, pointOf } from './common.js';

/** The params every series operator takes: the field (a dotted path, or paths joined by + and −) and the subject. */
export const SERIES_PARAMS = { field: 'string?', fieldA: 'string?', fieldB: 'string?', about: 'string?', tick: 'number?' };

/** The field port `port` reads: its own (`fieldA`, `fieldB`), else `field`, else `value`. */
export const fieldFor = (port, params = {}) => (port === 'b' ? params.fieldB : port === 'a' ? params.fieldA : undefined) ?? params.field ?? 'value';

/** The field an output names: one field, or `a | b` when the ports read different ones. */
export const fieldName = (params = {}) => {
    const a = fieldFor('a', params), b = fieldFor('b', params);
    return a === b ? a : `${a} | ${b}`;
};

/**
 * Pair a point of port a or b with the other port's point of the same time. Answers `{ state, pair, revised,
 * correlated }` (pair null until both are there).
 */
export function pairPoints(state, input, params) {
    const point = pointOf(input, fieldFor(input.port, params), params);
    if (!point) return { state, pair: null };
    const r = pairStep(state.pairs, { port: input.port, atMsValue: atMs(input.record.at), item: point });
    state.pairs = r.state;
    if (!r.pair) return { state, pair: null };
    return { state, pair: r.pair, revised: r.revised, correlated: correlated([r.pair.a.entry, r.pair.b.entry]) };
}

/**
 * Fold a point of one series into its subject's history (`keep` deep). Answers the point, the point before it (null
 * for the first), and whether it replaced a point of the same time (a revision).
 */
export function previousPoint(state, input, params, keep = 8) {
    const point = pointOf(input, fieldFor('a', params), params);
    if (!point) return { state, point: null };
    const about = input.record.about ?? '';
    state.histories ??= [];
    let h = state.histories.find(x => x.about === about);
    if (!h) {
        h = { about, points: [] };
        state.histories.push(h);
        state.histories.sort((x, y) => (x.about < y.about ? -1 : x.about > y.about ? 1 : 0));
    }
    const r = historyStep(h.points, { atMsValue: atMs(input.record.at), point, keep });
    h.points = r.history;
    return { state, point, before: r.before, replaced: r.replaced, history: r.history.map(([, p]) => p) };
}

/** The subject of a series output: the `about` param, else the first input's. */
export const aboutOf = (params, entry) => params?.about ?? entry?.about ?? undefined;

export { entryOf };
