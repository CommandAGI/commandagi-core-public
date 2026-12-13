import { daysBefore } from './text.js';
import { checkKey, sdmxRecords } from './sdmx.js';

const API = 'https://stats.bis.org/api/v2/data/dataflow/BIS';

/**
 * The BIS Data Portal's SDMX REST API v2 (keyless), as CSV: one dataflow and one key a source. `WS_CBPOL` is every
 * central bank's policy rate, daily (`D.XM+GB+JP`); `WS_CREDIT_GAP` the credit-to-GDP gap (`Q.CN.P.A.C`);
 * `WS_SPP` residential property prices (`Q.CN.R.628`, real, 2010 = 100). The periods from 400 days before `since`. A
 * policy rate changes only on a decision: the daily series repeats it between two decisions, so a decision is the
 * first record with a new value: each record names its series' value before it (`previous`), from the same read.
 */
export default {
    id: 'bis-stats',
    describe: 'BIS Data Portal SDMX REST v2 (keyless): central bank policy rates, credit-to-GDP gaps, property prices',
    terms: 'bis',
    classes: ['bis.observation'],
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '400d',
    params: { flow: 'string', key: 'string', start: 'string?' },
    requests({ flow, key, start = null }, { since } = {}) {
        if (!/^WS_[A-Z0-9_]+$/.test(flow ?? '')) throw new Error(`bis-stats: flow is a BIS dataflow (WS_CBPOL), not ${JSON.stringify(flow)}`);
        checkKey('bis-stats', key);
        // `start` (2025-Q4): the periods from it, for a key of many series (every reporter and counterparty) whose 400
        // last observations would be the whole history.
        if (start !== null && !/^\d{4}(-(Q[1-4]|\d{2}))?$/.test(start)) throw new Error(`bis-stats: start is a period (2025-Q4), not ${JSON.stringify(start)}`);
        const window = start !== null ? `startPeriod=${start}` : since ? `startPeriod=${daysBefore(since, 400)}` : 'lastNObservations=400';
        return [{ url: `${API}/${flow}/1.0/${key}?${window}&format=csv`, headers: { accept: 'text/csv' } }];
    },
    parse({ flow, key }, responses) {
        const records = responses.flatMap(response => sdmxRecords({ id: 'bis-stats', cls: 'bis.observation', scheme: 'bis', flow, dims: checkKey('bis-stats', key), response }));
        // Each observation names the one before it in its series (this read's), so a change of value is read from the
        // record itself: a policy rate's decision is the first day of its new value (docs/world-events.md § the mappers).
        const bySeries = new Map();
        for (const r of records) bySeries.set(r.data.series, [...(bySeries.get(r.data.series) ?? []), r]);
        for (const list of bySeries.values()) {
            list.sort((a, b) => a.data.date.localeCompare(b.data.date));
            list.forEach((r, i) => { r.data.previous = i ? list[i - 1].data.value : null; });
        }
        return records;
    },
};
