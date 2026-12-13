/**
 * The trade windows `vwap`, `twap` and `bars` share: trades grouped by subject into event-time windows (`window`,
 * `lateness`), each window made into one record when it closes, and made again (`revised`, `late`) when a trade comes
 * after it closed. The key of a revision adds `:r<n>`; the earlier record stays.
 */
import { toSd } from '../quality.js';
import { atMs, durationMs, entryOf, isoOf, uFormOf, windowStep } from './common.js';

export const TRADE_PARAMS = { window: 'duration', lateness: 'duration?', keep: 'integer?' };

/** One trade as a window keeps it. */
function itemOf(input) {
    const { record } = input;
    const d = record.data ?? {};
    if (!(d.price > 0) || !(d.size > 0)) return null;
    return {
        t: atMs(record.at),
        price: d.price,
        size: d.size,
        sd: toSd(uFormOf(record, 'price'), d.price),
        symbol: d.symbol ?? null,
        feed: d.feed ?? null,
        entry: entryOf(input),
    };
}

/** Fold one trade; `make(window, { late, about, start, windowMs })` gives the window's output record. */
export function tradeStep(state, input, params, make) {
    const item = itemOf(input);
    if (!item) return { state, out: [] };
    const windowMs = durationMs(params.window);
    const latenessMs = durationMs(params.lateness ?? '5s');
    const about = input.record.about ?? item.symbol ?? '';
    const r = windowStep(state.windows, { group: about, atMsValue: item.t, item, windowMs, latenessMs, keep: params.keep ?? 4 });
    state.windows = r.state;
    const out = r.windows.map(({ window, late }) => {
        const items = [...window.items].sort((a, b) => a.t - b.t || (a.entry.seq - b.entry.seq));
        const suffix = window.revision ? `:r${window.revision}` : '';
        return make(items, { late, about: window.group, start: isoOf(window.start), windowMs, suffix });
    });
    return { state, out: out.filter(Boolean) };
}
