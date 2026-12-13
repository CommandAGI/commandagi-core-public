/**
 * Strands on this host's disk (docs/sync.md § rule 2). A stream folder is `<stream>@<replica>`: one replica's records of
 * one stream. This host writes only its own (`<stream>@<hostId>`), only by bytes at the end, and reads every replica's.
 *
 *   readStrands(runDir, stream?)   the strand folders of a run (of one stream, or all) as mergeStrands takes them
 *   readStream(runDir, stream)     one stream as a reader shows it: every strand merged into the one order
 *   readStreams(runDir)            the same for every stream of the run
 *   appendStrand(file, record)     one more line of this host's own strand, with the next seq and its clock
 *   appendMemberLine(file, line)   one more line of a run's members.jsonl, with the next seq and its clock
 *
 * A record's clock (`hlc`) is later than the last record of every strand of that stream this host holds, so a reply
 * sorts after what it answers, whatever the wall clock says (sync.js tick). The conversation and members.jsonl order
 * each other the same way: a post is later than every join held here, a join than every post held here, so a post's
 * cut at a join (thread-tasks.js postFor) reads what the writer had seen, not two hosts' wall clocks.
 *
 * With the host's key (`seal`), a strand is sealed within a second of its first unsealed line (`sealStrand`: one seal
 * over every line since the strand's last seal, docs/integrity.md). The chain (the last seal's hash and counter) is
 * read from the file, so a host that starts again continues the same chain. `flushSeals()` seals what waits, now.
 */
import { appendFile, mkdir, open, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseRecords, validateRecord } from '../../domain/world/streams.js';
import { memberLine, CHAT } from '../../domain/world/runs.js';
import { mergeStrands, strandOf, strandFile, tick, later, recordSalt } from '../../domain/world/sync.js';
import { lines as fileLines, lineLeaf, sealLine, sha256, hex } from '../../domain/world/seals.js';
import { withFileLock } from './versions.mjs';

const text = file => readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT')
    return ''; throw e; });
/** One line as a record, or null: a torn line, or a line with no seq. */
const recordOf = line => { try {
    const r = JSON.parse(line);
    return Number.isInteger(r?.seq) ? r : null;
}
catch {
    return null;
} };
/**
 * The last line of a file that is a record (null: none), read from the file's end. A torn last line is passed over, so
 * the next seq stays above the records held and the next clock stays later than theirs. An append reads
 * the last record of its strand and of every other strand of the stream: read whole, that was 46 MB for each record
 * of the backlog thread's tasks stream (2026-10-27).
 */
async function lastRecord(file) {
    const h = await open(file, 'r').catch(e => { if (e.code === 'ENOENT')
        return null; throw e; });
    if (!h)
        return null;
    try {
        const size = (await h.stat()).size;
        for (let span = 64 * 1024;; span *= 4) {
            const from = Math.max(0, size - span), bytes = Buffer.alloc(size - from);
            await h.read(bytes, 0, bytes.length, from);
            // A read that starts inside the file starts inside a line: that line is not whole.
            const whole = bytes.toString('utf8').split('\n').slice(from > 0 ? 1 : 0).filter(l => l.trim());
            for (const line of whole.reverse()) {
                const r = recordOf(line);
                if (r)
                    return r;
            }
            if (from === 0)
                return null;
        }
    }
    finally {
        await h.close();
    }
}
/**
 * A host that stops inside a write leaves a last line with no newline. It gets its newline before anything is written
 * after it: its bytes stay (the file only grows) and the next line stands alone, not fused into it. It may be a whole
 * record that lost only its newline; a reader tells any other fragment as a problem and goes on past it.
 */
export async function endTornLine(file) {
    const h = await open(file, 'r').catch(e => { if (e.code === 'ENOENT')
        return null; throw e; });
    if (!h)
        return;
    let torn = false;
    try {
        const { size } = await h.stat();
        if (size) {
            const last = Buffer.alloc(1);
            await h.read(last, 0, 1, size - 1);
            torn = last[0] !== 10;
        }
    }
    finally {
        await h.close();
    }
    if (torn)
        await appendFile(file, '\n');
}

/**
 * A strand's stream.json, or null: none, or not whole. Another replica's strand arrives by sync and can be torn; one
 * strand that does not read never hides the others (2026-10-27: another host's stream.json synced as its first 4,096
 * bytes, and every member turn of the backlog thread failed on it).
 */
export const readMeta = file => readFile(file, 'utf8').then(t => { try {
    return JSON.parse(t);
}
catch {
    return null;
} }, () => null);

/** The most file bytes a tail reader keeps records for (its parsed records weigh a small multiple of this). */
export const TAIL_KEEP_BYTES = 64 * 1024 * 1024;
/** A file changed within this many ms of a read may change again inside the same timestamp tick: it is verified, not trusted by its stat. */
const RACY_MS = 2000;
/**
 * Records read from a file that only grows, by the bytes added since the last read. A read keeps, per file, its inode,
 * the byte offset after its last whole line, a SHA-256 of the bytes before that offset, the stat it saw and the records
 * so far. The next read of the same file:
 * - stat unchanged (inode, size, mtime, ctime, and the last change older than RACY_MS): the records kept, no read;
 * - otherwise the bytes before the offset are hashed again (cheap beside parsing) and must equal the kept hash. They
 *   do when the file only grew: the read then parses only the added bytes. They do not when a line was replaced in
 *   place (a person's erasure marker, which can keep the size and the inode, docs/integrity.md § erasing one record):
 *   the file is then read again from its first byte, so an erased record is never served from the cache;
 * - a smaller size or another inode (a truncate, a replace) also starts again from the first byte.
 * A line not yet ended is left for the next read. Seq checks (`problems`) run inside each chunk, not across the join of
 * two reads. The bound: kept files are counted by their bytes read, least recently read first out, at most `maxBytes`
 * (TAIL_KEEP_BYTES) in all; a file that is out is read whole when it is next read. A file larger than the bound is
 * returned but not kept.
 * → read(file) → { records, erased, problems } (fresh arrays, the records shared); forget(file); size() (files kept);
 * bytes() (their bytes).
 */
export function createTailReader({ maxBytes = TAIL_KEEP_BYTES, now = () => Date.now() } = {}) {
    const kept = new Map();
    let total = 0;
    const drop = file => { const k = kept.get(file); if (k) { total -= k.offset; kept.delete(file); } };
    const same = (k, s) => k.ino === s.ino && k.size === s.size && k.mtimeNs === s.mtimeNs && k.ctimeNs === s.ctimeNs;
    const fresh = s => ({ ino: s.ino, offset: 0, lines: 0, records: [], erased: [], problems: [] });
    // The hash of the first `length` bytes of the open file, as a running hash (copy it to read its digest).
    async function hashOf(h, length) {
        const hash = createHash('sha256'), buf = Buffer.alloc(Math.min(length, 1 << 20) || 1);
        for (let at = 0; at < length;) {
            const { bytesRead } = await h.read(buf, 0, Math.min(buf.length, length - at), at);
            if (!bytesRead)
                break;
            hash.update(buf.subarray(0, bytesRead));
            at += bytesRead;
        }
        return hash;
    }
    async function read(file) {
        const s = await stat(file, { bigint: true }).catch(e => { if (e.code === 'ENOENT')
            return null; throw e; });
        if (!s) {
            drop(file);
            return { records: [], erased: [], problems: [] };
        }
        const at = { ino: s.ino, size: Number(s.size), mtimeNs: s.mtimeNs, ctimeNs: s.ctimeNs };
        let k = kept.get(file);
        const settled = k && same(k, at) && k.readAt - Math.max(Number(s.mtimeNs), Number(s.ctimeNs)) / 1e6 > RACY_MS;
        if (!settled) {
            const readAt = now();
            const h = await open(file, 'r');
            try {
                let hash = null;
                if (k && k.ino === at.ino && at.size >= k.offset) {
                    hash = await hashOf(h, k.offset);
                    if (hash.copy().digest('hex') !== k.hash)
                        hash = null;
                }
                if (!hash) {
                    k = fresh(at);
                    hash = createHash('sha256');
                }
                if (at.size > k.offset) {
                    const bytes = Buffer.alloc(at.size - k.offset);
                    const { bytesRead } = await h.read(bytes, 0, bytes.length, k.offset);
                    const chunk = bytes.subarray(0, bytesRead), end = chunk.lastIndexOf(10) + 1;
                    if (end) {
                        const whole = chunk.subarray(0, end), part = parseRecords(whole.toString('utf8'));
                        k.records = k.records.concat(part.records);
                        k.erased = k.erased.concat(part.erased);
                        k.problems = k.problems.concat(part.problems.map(p => ({ ...p, line: p.line + k.lines })));
                        k.lines += whole.toString('utf8').split('\n').length - 1;
                        k.offset += end;
                        hash.update(whole);
                    }
                }
                k.hash = hash.digest('hex');
            }
            finally {
                await h.close();
            }
            Object.assign(k, at, { readAt });
            drop(file);
            kept.set(file, k);
            total += k.offset;
            while (total > maxBytes && kept.size) {
                const oldest = kept.keys().next().value;
                if (oldest === file) {
                    const out = { records: k.records.slice(), erased: k.erased.slice(), problems: k.problems.slice() };
                    drop(file);
                    return out;
                }
                drop(oldest);
            }
        }
        else {
            // Most recently read goes last.
            kept.delete(file);
            kept.set(file, k);
        }
        return { records: k.records.slice(), erased: k.erased.slice(), problems: k.problems.slice() };
    }
    return { read, forget: drop, size: () => kept.size, bytes: () => total };
}
const tails = createTailReader();

/**
 * The strand folders of a run (`runDir`: the run folder's path). `stream`: only that stream's. Reading writes nothing.
 * `grown`: read each strand's records by the bytes added since this host last read it (createTailReader), not whole.
 */
export async function readStrands(runDir, stream = null, { grown = false } = {}) {
    const out = [];
    for (const e of await readdir(path.join(runDir, 'streams'), { withFileTypes: true }).catch(() => [])) {
        const at = e.isDirectory() ? strandOf(e.name) : null;
        if (!at || (stream !== null && at.stream !== stream))
            continue;
        const dir = path.join(runDir, 'streams', e.name);
        const meta = await readMeta(path.join(dir, 'stream.json'));
        const file = path.join(dir, 'records.jsonl');
        const { records, erased, problems } = grown ? await tails.read(file) : parseRecords(await text(file));
        out.push({ dir: e.name, meta, records, erased, problems });
    }
    return out;
}
const NONE = stream => ({ stream, meta: null, records: [], order: [], erased: [], strands: [] });
/** One stream of a run, every strand merged (sync.js mergeStrands); with no strand, an empty one. */
export const readStream = async (runDir, stream, opts = {}) => mergeStrands(await readStrands(runDir, stream, opts))[0] ?? NONE(stream);
/** Every stream of a run, each with its strands merged. */
export const readStreams = async runDir => mergeStrands(await readStrands(runDir));

/** The later of `clock` and the last record of every strand of `stream` under `streams`, but `replica`'s. */
async function strandsClock(streams, stream, replica, clock) {
    for (const e of await readdir(streams, { withFileTypes: true }).catch(() => [])) {
        const other = e.isDirectory() ? strandOf(e.name) : null;
        if (other?.stream === stream && other.replica !== replica)
            clock = later(clock, (await lastRecord(path.join(streams, e.name, 'records.jsonl')))?.hlc ?? null);
    }
    return clock;
}
/**
 * Append one record to this host's own strand (`file`: …/streams/<stream>@<hostId>/records.jsonl): the next seq of this
 * strand, and a clock later than the last record of every strand of the stream held here (and than `after`, a clock
 * the caller read elsewhere; a line of the conversation also than the run's members.jsonl). Serialized per file; the record is checked first; the file only grows. `seal`: an async
 * function that gives the host's key ({ alg, key, spki, sign, log?, block?, onSeal? }) or null; with it the strand is
 * sealed within `sealEveryMs` (0: at once, before this returns). → the record as written.
 */
export async function appendStrand(file, record, { now = () => Date.now(), check = validateRecord, after = null, seal = null, sealEveryMs = 1000 } = {}) {
    const at = strandFile(file.split(path.sep).join('/'));
    if (!at)
        throw Error(`not a strand's records file (streams/<stream>@<replica>/records.jsonl): ${file}`);
    const streams = path.dirname(path.dirname(file));
    const written = await withFileLock(file, async () => {
        await endTornLine(file);
        const own = await lastRecord(file);
        let clock = await strandsClock(streams, at.stream, at.replica, later(own?.hlc ?? null, after));
        if (at.stream === CHAT.id)
            clock = later(clock, (await lastRecord(path.join(streams, '..', 'members.jsonl')))?.hlc ?? null);
        const ms = now();
        const full = check({ t: new Date(ms).toISOString(), seq: (own?.seq ?? 0) + 1, hlc: tick(clock, ms), salt: recordSalt(), ...record });
        await mkdir(path.dirname(file), { recursive: true });
        await appendFile(file, JSON.stringify(full) + '\n');
        return full;
    });
    if (seal && sealEveryMs <= 0)
        await sealStrand(file, seal, { now });
    else if (seal && !waiting.has(file)) {
        const timer = setTimeout(() => { waiting.delete(file); const p = sealStrand(file, seal, { now }).catch(() => { }).finally(() => signing.delete(p)); signing.add(p); }, sealEveryMs);
        timer.unref?.();
        waiting.set(file, { timer, seal, now });
    }
    return written;
}
/** Strands with lines that wait for their seal: file → { timer, seal, now }. */
const waiting = new Map();
/** Seals that a timer started and that are not written yet. */
const signing = new Set();
/**
 * One more line of a run's members.jsonl (`file`): a person or an agent (`who`) joins, changes or leaves. The line takes
 * the next seq of the file and a clock later than the file's last line and every strand of the run's conversation held
 * here; serialized per file; checked first; the file only grows. → the line as written.
 */
export async function appendMemberLine(file, { event, who, reason, fields, by, turn }, { now = () => Date.now() } = {}) {
    return withFileLock(file, async () => {
        await endTornLine(file);
        const lines = (await text(file)).split('\n').filter(l => l.trim()), last = recordOf(lines.at(-1) ?? '');
        // A last line that does not parse still counts: the seq stays above every line held.
        const ms = now(), clock = await strandsClock(path.join(path.dirname(file), 'streams'), CHAT.id, null, last?.hlc ?? null);
        const line = memberLine({ t: new Date(ms).toISOString(), seq: Number.isInteger(last?.seq) ? last.seq + 1 : lines.length + 1, hlc: tick(clock, ms), event, who, reason, fields, by, turn });
        await mkdir(path.dirname(file), { recursive: true });
        await appendFile(file, JSON.stringify(line) + '\n');
        return line;
    });
}
/**
 * Seal every strand that waits, now, and wait for the seals under way (a host that closes; a test that reads the files).
 * The waiting timers are stopped before anything is awaited: a timer that fired while this waited for another seal
 * took its strand out of `waiting` and started a seal that this did not wait for, so a line was read unsealed
 * (sync-strands under load, 2026-10-14). Seals asked for meanwhile are flushed too, until none is left.
 */
export async function flushSeals() {
    for (;;) {
        const all = [...waiting], under = [...signing];
        if (!all.length && !under.length)
            return;
        for (const [, w] of all)
            clearTimeout(w.timer);
        waiting.clear();
        await Promise.all(under);
        for (const [file, w] of all)
            await sealStrand(file, w.seal, { now: w.now }).catch(() => { });
    }
}
/**
 * Where each strand's chain stands after its last seal that this process read: the seal's line and the byte after it,
 * the file's inode, and the chain (prev, counter, announced) with that key. A seal reads only the lines after it: read
 * whole, a strand of 17 MB was parsed and every seal in it hashed again for each seal (2026-10-27).
 */
const chains = new Map();
/**
 * The text of a strand after its last seal this process read, and the chain there; the whole file, with no chain, when
 * the file is not the one read then (a sync round that settled an erasure writes a new file) or the key changed.
 */
async function sinceLastSeal(file, keyId) {
    const h = await open(file, 'r').catch(e => { if (e.code === 'ENOENT')
        return null; throw e; });
    if (!h)
        return { at: 0, text: '', chain: null, ino: null };
    try {
        const s = await h.stat(), c = chains.get(file);
        let at = 0;
        if (c && c.key === keyId && c.ino === s.ino && s.size >= c.end) {
            const want = Buffer.from(c.line + '\n'), got = Buffer.alloc(want.length);
            await h.read(got, 0, got.length, c.end - want.length);
            if (got.equals(want))
                at = c.end;
        }
        const bytes = Buffer.alloc(s.size - at);
        await h.read(bytes, 0, bytes.length, at);
        return { at, text: bytes.toString('utf8'), chain: at ? c : null, ino: s.ino };
    }
    finally {
        await h.close();
    }
}
/**
 * Append a seal over every line since the strand's last seal (nothing when there is none, or no key). It chains to
 * that seal and counts on from it, or starts a new chain when another key made that seal. A torn line is no record: no seal covers it (the verifier's rule, seals.js). A seal of a strand that this file writer keeps is the operator's (`src: operator`):
 * it says which host recorded the lines, never what a device or a simulator did.
 */
export async function sealStrand(file, seal, { now = () => Date.now() } = {}) {
    const key = await seal().catch(() => null);
    if (!key)
        return null;
    // What the seal names is read before the strand's lock: an append never waits for the network (the CI of 2026-10-23).
    const [block, log] = await Promise.all([key.block?.().catch(() => null), key.log?.().catch(() => null)]);
    return withFileLock(file, async () => {
        await endTornLine(file);
        const { at, text: since, chain, ino } = await sinceLastSeal(file, key.key);
        let { prev, counter, announced } = chain ?? { prev: null, counter: -1, announced: false }, leaves = [], from = null, last = null, next = null;
        for (const l of fileLines(since)) {
            if (!l.rec)
                continue;
            last = l.rec;
            if (l.rec.kind === 'seal') {
                // After another key's seal (this host lost its key and made a new one) the next seal starts a new chain:
                // it names none of that key's seals, counts from 0 and announces its key (docs/integrity.md § one key,
                // one chain). Chained on, it would claim a succession that nothing proves.
                const own = l.rec.seal.key === key.key;
                prev = own ? hex(await sha256(l.line)) : null;
                counter = own ? Math.max(counter, l.rec.seal.counter) : -1;
                announced = own && (announced || !!(l.rec.seal.spki || l.rec.seal.chain));
                leaves = [];
                from = null;
                next = { line: l.line, end: at + l.offset + Buffer.byteLength(l.line) + 1 };
            }
            else {
                from ??= l.rec.seq;
                leaves.push(await lineLeaf(l.line, l.rec));
            }
        }
        if (next)
            chains.set(file, { ...next, ino, key: key.key, prev, counter, announced });
        if (!leaves.length)
            return null;
        const ms = now();
        const made = await sealLine({ t: new Date(ms).toISOString(), seq: last.seq + 1, hlc: tick(last.hlc ?? null, ms), src: 'operator', alg: key.alg, key: key.key, counter: counter + 1, prev, from, leaves, ...(block ? { block } : {}), ...(log ? { log } : {}), clock: key.clock ?? 'host', ...(announced ? {} : { spki: key.spki }), sign: key.sign });
        await appendFile(file, made.line + '\n');
        key.onSeal?.(made.line);
        return made.line;
    });
}
