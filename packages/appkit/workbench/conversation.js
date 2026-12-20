/**
 * A run's conversation as this page reads and writes it through a drive: the run replay's pins and replies, a thread's
 * answers to its questions, and the questions tab (docs/questions.md). A write is one record appended to this
 * browser's own strand of the conversation, `<run>/streams/chat@<replica id>/records.jsonl` (docs/sync.md § rule 2;
 * ./replica.js), through the drive's append, naming the size it read (the append's version,
 * runtime/adapters/files.js): a second tab of this browser in between makes it read again. Its clock (`hlc`) is later
 * than every record of every strand it read, so it sorts after them.
 */
import { parseRecords, validateRecord, openStream } from '../../domain/world/streams.js';
import { CHAT } from '../../domain/world/runs.js';
import { mergeStrands, strandOf, strandFolder, latestClock, tick, clockOf, eventRef } from '../../domain/world/sync.js';
import { replicaId } from './replica.js';
import { nextSeq } from './review.js';
import { l10n } from './i18n.js';
import { readPrefetchedThreadTail } from './prefetch.js';
const decode = b => new TextDecoder().decode(b), encode = s => new TextEncoder().encode(s);
const join = (dir, name) => dir ? `${dir}/${name}` : name;

/**
 * The run's conversation as read now: every strand `streams/chat@<replica>/` merged into one order.
 * → { records, order, erased, clock (the latest clock read), own: { records, size, endsLine } } — `own` is the strand
 * of `self` (this browser): its records, the bytes of its records.jsonl (null when it has none yet).
 */
export async function readChat(source, runDir, self = replicaId()) {
    const streams = join(runDir, 'streams'), strands = [];
    let own = { records: [], erased: [], size: null, endsLine: true };
    const folders = (await Promise.resolve(source.list?.(streams)).catch(() => []) ?? []).filter(e => e.kind === 'directory' && strandOf(e.name)?.stream === CHAT.id);
    for (const e of folders) {
        try {
            const bytes = (await source.read(join(join(streams, e.name), 'records.jsonl'))).bytes, parsed = parseRecords(decode(bytes));
            strands.push({ dir: e.name, meta: null, records: parsed.records, erased: parsed.erased });
            if (strandOf(e.name).replica === self)
                own = { records: parsed.records, erased: parsed.erased, size: bytes.byteLength, endsLine: !bytes.byteLength || new Uint8Array(bytes).at(-1) === 10 };
        }
        catch { /* a strand with no records yet */ }
    }
    const merged = mergeStrands(strands)[0];
    return { records: merged?.records ?? [], order: merged?.order ?? [], erased: merged?.erased ?? [], clock: latestClock(Object.fromEntries(strands.map(x => [x.dir, x.records]))), own };
}
/**
 * Read only the tail window of the run's merged conversation.
 * When `threadId` is given and a fresh prefetched tail exists in SWR/IndexedDB, serves it directly.
 * → { entries, total, hasMore, beforeSeq }
 */
export async function readChatTail(source, runDir, self = replicaId(), { tail = 30, threadId = undefined, revision = undefined, cache = undefined, idb = undefined, scope = undefined, maxStaleMs = undefined, now = undefined } = {}) {
    if (threadId) {
        const cached = await readPrefetchedThreadTail(threadId, {
            revision,
            tail,
            ...(cache ? { cache } : {}),
            ...(idb !== undefined ? { idb } : {}),
            ...(scope !== undefined ? { scope } : {}),
            ...(maxStaleMs !== undefined ? { maxStaleMs } : {}),
            ...(now ? { now } : {}),
        }).catch(() => null);
        const list = Array.isArray(cached?.entries) ? cached.entries : Array.isArray(cached?.messages) ? cached.messages : null;
        if (list)
            return {
                entries: list,
                total: Number.isFinite(cached.total) ? cached.total : list.length,
                hasMore: Boolean(cached.hasMore),
                beforeSeq: cached.beforeSeq ?? null,
            };
    }
    const chat = await readChat(source, runDir, self);
    const total = chat.records.length;
    const rawTail = Number(tail);
    const limit = Number.isFinite(rawTail) && rawTail > 0 ? Math.floor(rawTail) : 30;
    const start = Math.max(0, total - limit);
    const entries = chat.records.slice(start);
    const hasMore = start > 0;
    const beforeSeq = hasMore ? (chat.order[start]?.seq ?? entries[0]?.seq ?? null) : null;
    return { entries, total, hasMore, beforeSeq };
}
/**
 * Erase one record of the run's conversation (docs/integrity.md § erasing one record): `ref` is its identity in its
 * strand ({ replica, seq }, annotations.js refOf). The drive's door records the erase command first, then puts the
 * marker in place of the line; the page writes no byte of it. Only a drive with that door erases (the local host's,
 * `POST /fs/erase`). → the conversation as read after it.
 */
export async function eraseNote(source, runDir, ref, why) {
    if (typeof source?.erase !== 'function')
        throw Error(l10n('workbench.ui.this-drive-cannot-erase-a-record', 'This drive cannot erase a record'));
    await source.erase({ run: runDir, stream: strandFolder(CHAT.id, ref.replica), seq: ref.seq, why });
    return readChat(source, runDir);
}
/**
 * Append one note to the run's conversation: `build()` → the record without `seq` (an annotation, a reply, a
 * withdrawal: annotations.js). It goes into this browser's own strand, which gets its stream.json first when it is not
 * there yet (openStream, CHAT). `seq` counts this strand only; the clock is later than every strand read.
 * → the conversation's records after it (every strand, in order).
 */
export async function appendNote(source, runDir, run, build) {
    if (typeof source?.append !== 'function')
        throw Error(l10n('workbench.ui.this-drive-cannot-append-annotations', 'This drive cannot be written: the annotation is not saved'));
    const self = replicaId(), dir = join(runDir, `streams/${strandFolder(CHAT.id, self)}`), file = join(dir, 'records.jsonl');
    for (let attempt = 0; attempt < 3; attempt++) {
        const chat = await readChat(source, runDir, self);
        if (chat.own.size === null && !await source.read(join(dir, 'stream.json')).then(() => true, () => false))
            await source.write(join(dir, 'stream.json'), encode(JSON.stringify(openStream(run, null, CHAT, new Date().toISOString() < run.started ? run.started : new Date().toISOString()), null, 2) + '\n'), { expect: null }).catch(e => { if (e?.status !== 412)
                throw e; });
        const { t, ...rest } = build();
        const seq = Math.max(nextSeq(chat.own.records), (chat.own.erased.at(-1)?.seq ?? 0) + 1);
        const record = validateRecord({ t, seq, hlc: tick(chat.clock, Date.now()), ...rest });
        try {
            await source.append(file, encode((chat.own.endsLine ? '' : '\n') + JSON.stringify(record) + '\n'), { expectSize: chat.own.size ?? 0 });
            const entry = { ref: eventRef(self, record.seq), replica: self, seq: record.seq, hlc: clockOf(record), record };
            const prev = chat.order.at(-1);
            const inOrder = !prev
                || entry.hlc > prev.hlc
                || (entry.hlc === prev.hlc && (entry.replica > prev.replica || (entry.replica === prev.replica && entry.seq > prev.seq)));
            if (inOrder)
                return [...chat.records, record];
            const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
            return [...chat.order, entry]
                .sort((a, b) => cmp(a.hlc, b.hlc) || cmp(a.replica, b.replica) || a.seq - b.seq)
                .map(e => e.record);
        }
        catch (e) {
            // Another tab of this browser wrote to the strand since it was read: read it again and number the note after.
            if (e?.status !== 412)
                throw e;
        }
    }
    throw Error(l10n('workbench.ui.the-conversation-kept-changing', 'The conversation kept changing while it was written; try again'));
}
