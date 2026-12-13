import { isOpenTopic, newestDocument, topicTextPath, withAttachment } from './capital.js';
import { detailGapMs } from './source-detail.js';
import { READER_USER_AGENT, REQUEST_TIMEOUT_MS, withTimeout } from './source-read.js';

/** The most attachments one read of a source takes: files are larger than topic pages (docs/capital.md § notice attachments). */
export const ATTACHMENT_READS_PER_WAKE = 5;
/** Failures in a row that end a read's attachment reads. */
export const ATTACHMENT_FAILURES_IN_A_ROW = 10;
/** The largest attachment the reader downloads (bytes); a larger one is recorded without text. */
export const MAX_ATTACHMENT_BYTES = 40_000_000;

const hex = buffer => [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join('');

/**
 * The third read of the new records of a source read (an adapter's `attachment`, docs/capital.md § notice attachments),
 * for the scripts' ingest, with the bounds of `readDetails`. A record that is an open topic, lists a readable document,
 * has no attachment and is wanted by `attachment.wants` has its newest document downloaded at the adapter's rate.
 * `textOf(bytes, type)` gives the text by the format's grammar (no model); `store(path, text)` keeps it as the file
 * `records/topics/<adapter id>/<id>.txt`; the record takes `data.attachment` (name, type, url, bytes, sha256, readAt,
 * textPath, chars). A file over MAX_ATTACHMENT_BYTES is recorded with no text (`textPath` null). At most `max` files are
 * read, one request at a time; a 429 or ATTACHMENT_FAILURES_IN_A_ROW failures end the reads.
 *
 * A record that wants its file and does not get it (over the bound, a failed download, a stopped read) is `held`: the
 * caller does not append it, so the next read of the listing offers it again.
 * → { records, held, read, failed: [{ about, error }], stopped }
 */
export async function readAttachments(records, { adapterOf, fetch, textOf, store, today, now = () => new Date(), sleep = ms => new Promise(r => setTimeout(r, ms)), max = ATTACHMENT_READS_PER_WAKE }) {
    const out = [], held = [], failed = [];
    let read = 0, streak = 0, stopped = null, last = 0;
    for (const record of records) {
        const adapter = adapterOf(record), spec = adapter?.attachment, doc = newestDocument(record.data?.documents);
        const wants = spec && doc && record.data.attachment === undefined && isOpenTopic(record.data, today) && spec.wants(record.data, today);
        if (!wants) { out.push(record); continue; }
        if (stopped || read + failed.length >= max) { held.push(record); continue; }
        try {
            const wait = last + detailGapMs(spec.rate) - Date.now();
            if (wait > 0) await sleep(wait);
            last = Date.now();
            const bytes = await withTimeout(REQUEST_TIMEOUT_MS * 4, async (signal) => {
                const res = await fetch(doc.url, { headers: { 'user-agent': READER_USER_AGENT }, signal });
                if (res.status === 429) {
                    await res.body?.cancel?.().catch(() => {});
                    stopped = 'rate';
                    throw new Error('HTTP 429');
                }
                if (res.status >= 400) {
                    await res.body?.cancel?.().catch(() => {});
                    throw new Error(`HTTP ${res.status}`);
                }
                return new Uint8Array(await res.arrayBuffer());
            });
            const base = { name: doc.name, type: doc.type, url: doc.url, bytes: bytes.length, readAt: now().toISOString() };
            if (bytes.length > MAX_ATTACHMENT_BYTES) out.push(withAttachment(record, { ...base, sha256: null, textPath: null, chars: 0 }));
            else {
                const text = (await textOf(bytes, doc.type)).trim();
                const textPath = text ? topicTextPath(adapter.id, record.about) : null;
                if (textPath) await store(textPath, text);
                out.push(withAttachment(record, { ...base, sha256: hex(await crypto.subtle.digest('SHA-256', bytes)), textPath, chars: text.length }));
            }
            read++; streak = 0;
        } catch (e) {
            held.push(record);
            failed.push({ about: record.about, error: String(e?.message ?? e).slice(0, 160) });
            streak++;
            if (!stopped && streak >= ATTACHMENT_FAILURES_IN_A_ROW) stopped = 'failures';
        }
    }
    return { records: out, held, read, failed, stopped };
}
