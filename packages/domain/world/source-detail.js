import { isOpenTopic, withDetail } from './capital.js';
import { READER_USER_AGENT, REQUEST_TIMEOUT_MS, withTimeout } from './source-read.js';

/** The most topic pages one read of a source takes (docs/capital.md § topics' full text). The rest wait for the next read. */
export const DETAIL_READS_PER_WAKE = 25;
/** Failures in a row that end a read's detail reads. */
export const DETAIL_FAILURES_IN_A_ROW = 10;

/** The gap between a detail source's requests: 1.2 times what its declared rate allows. */
export const detailGapMs = rate => Math.ceil((({ '1s': 1000, '1m': 60000 })[rate?.per] ?? 1000) / (rate?.max ?? 1) * 1.2);

/**
 * The second read of the new records of a source read (an adapter's `detail`, docs/capital.md § topics' full text), for
 * the scripts' ingest. `records` are the records of this read whose key the run's log does not hold; a record whose key is
 * held is a duplicate and is never passed here, so a topic is read once while its key is unchanged (a moved date is a new
 * key and is read again). At most `max` pages are read, one request at a time at the adapter's declared rate, and a 429
 * or `DETAIL_FAILURES_IN_A_ROW` failures end the reads.
 *
 * A record that wants its words and does not get them (over the bound, a failed page, a stopped read) is `held`: the
 * caller does not append it, so the next read of the listing offers it again. A record that is not an open topic of an
 * adapter with a `detail` passes as it is.
 * → { records (to append: read ones with `descriptionReadAt`, and those that want nothing), held, read, failed: [{ about, error }], stopped }
 */
export async function readDetails(records, { adapterOf, fetch, today, now = () => new Date(), sleep = ms => new Promise(r => setTimeout(r, ms)), max = DETAIL_READS_PER_WAKE, secrets = {} }) {
    const out = [], held = [], failed = [];
    const asked = new Set();
    let read = 0, streak = 0, stopped = null, last = 0;
    for (const record of records) {
        const detail = adapterOf(record)?.detail;
        const readAt = detail?.readAt ?? 'descriptionReadAt';
        const wants = detail && record.data?.[readAt] === undefined && isOpenTopic(record.data, today) && detail.wants(record.data, today);
        if (!wants) { out.push(record); continue; }
        const id = `${record.about}\u0000${record.key}`;
        // A record not read is held back (its key stays free, so the next read offers it again), unless its adapter says
        // what it is unread (`unread`: a Form D's amounts, asked for again by a publish step).
        const notRead = () => (detail.unread ? out.push({ ...record, data: { ...record.data, ...detail.unread(record.data) } }) : held.push(record));
        if (asked.has(id) || stopped || read + failed.length >= (detail.perRead ?? max)) { notRead(); continue; }
        asked.add(id);
        try {
            const responses = [];
            for (const r of detail.requests(record.data, secrets)) {
                const wait = last + detailGapMs(detail.rate) - Date.now();
                if (wait > 0) await sleep(wait);
                last = Date.now();
                const response = await withTimeout(REQUEST_TIMEOUT_MS, async (signal) => {
                    const res = await fetch(r.url, { method: r.method ?? 'GET', headers: { 'user-agent': READER_USER_AGENT, ...r.headers }, ...(r.body !== undefined ? { body: r.body } : {}), signal });
                    if (res.status === 429) {
                        await res.body?.cancel?.().catch(() => {});
                        stopped = 'rate';
                        throw new Error('HTTP 429');
                    }
                    // An optional request's refusal is its answer (a Form D file the SEC does not serve), parsed as one.
                    if (res.status >= 400 && !r.optional) {
                        await res.body?.cancel?.().catch(() => {});
                        throw new Error(`HTTP ${res.status}`);
                    }
                    return { url: r.url, status: res.status, headers: {}, text: await res.text() };
                });
                responses.push(response);
            }
            out.push(withDetail(record, detail.parse(record.data, responses), now().toISOString(), readAt));
            read++; streak = 0;
        } catch (e) {
            notRead();
            failed.push({ about: record.about, error: String(e?.message ?? e).slice(0, 160) });
            streak++;
            if (!stopped && streak >= DETAIL_FAILURES_IN_A_ROW) stopped = 'failures';
        }
    }
    return { records: out, held, read, failed, stopped };
}
