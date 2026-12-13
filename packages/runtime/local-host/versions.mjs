/**
 * File versions on the host (packages/runtime/adapters/files.js has the page's half): a version is the SHA-256 of a
 * file's bytes, hex, sent as its ETag (`"<sha256>"`). Every replacing write names the version it replaces: HTTP
 * `If-Match: "<sha256>"`, or `If-None-Match: *` for a file that must not exist yet. The host refuses it with 412
 * "changed elsewhere" when the file on disk is another version (an agent, another page, another program changed it).
 * The host refuses a write that names neither with 428: there is no unconditional replace. Appends (a recording
 * growing) carry no version. Within this process the check and the write are serialized per file. Nothing excludes
 * another process that writes the same file between them (the filesystem has no compare-and-set), so the host repeats
 * the check at write time.
 */
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { readFile, mkdir, writeFile, rename, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { ownerOnly } from './owner-only.mjs';
import path from 'node:path';
export const versionOf = bytes => createHash('sha256').update(bytes).digest('hex');
export const etagOf = version => `"${version}"`;
export const VERSION = /^[0-9a-f]{64}$/;
// Fallback in-memory LRU when no SQLite cache is configured (unit tests calling listedFile directly without a userDir).
const listed = new Map(), LISTED_MAX = 50_000, SETTLED_NS = 2_000_000_000n;
// Small hot LRU in front of the persistent SQLite stat-hash table: bounds JS heap (<5 MB) while avoiding thrashing
// across hundreds of thousands of synced files (2026-12-03: 390k files against a 200k in-memory LRU had a 0% hit rate
// and re-hashed 400+ GB/min, filling cgroup page cache to 36-53 GB).
const HOT_MAX = 8_192, FLUSH_BATCH = 500, FLUSH_MS = 100;
const versionCaches = new Map();
let activeVersionCache = null;

/** Open (or reuse) the persistent SQLite stat-hash cache at `<userDir>/sync/versions.sqlite`. */
export function openVersionCache(userDir) {
    if (!userDir)
        return null;
    const key = path.resolve(userDir);
    const existing = versionCaches.get(key);
    if (existing && !existing.closed)
        return existing;
    const dbFile = path.join(key, 'sync', 'versions.sqlite');
    mkdirSync(path.dirname(dbFile), { recursive: true });
    const db = new DatabaseSync(dbFile);
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA cache_size = -4000;
        PRAGMA busy_timeout = 30000;
        CREATE TABLE IF NOT EXISTS versions (
            file TEXT PRIMARY KEY,
            mark TEXT NOT NULL,
            version TEXT NOT NULL
        ) WITHOUT ROWID;
    `);
    const selectStmt = db.prepare('SELECT mark, version FROM versions WHERE file = ?');
    const upsertStmt = db.prepare('INSERT OR REPLACE INTO versions (file, mark, version) VALUES (?, ?, ?)');
    const deleteStmt = db.prepare('DELETE FROM versions WHERE file = ?');
    const hot = new Map();
    const pending = new Map(); // file → { mark, version } | null (null = delete)
    let timer = null, closed = false;
    const rememberHot = (file, mark, version) => {
        hot.delete(file);
        if (hot.size >= HOT_MAX)
            hot.delete(hot.keys().next().value);
        hot.set(file, { mark, version });
    };
    const flush = () => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        if (closed || !pending.size)
            return;
        const batch = [...pending.entries()];
        pending.clear();
        try {
            db.exec('BEGIN IMMEDIATE');
            for (const [file, entry] of batch) {
                if (entry === null)
                    deleteStmt.run(file);
                else
                    upsertStmt.run(file, entry.mark, entry.version);
            }
            db.exec('COMMIT');
        }
        catch {
            try {
                db.exec('ROLLBACK');
            }
            catch { /* already rolled back */ }
        }
    };
    const scheduleFlush = () => {
        if (closed || timer)
            return;
        timer = setTimeout(flush, FLUSH_MS);
        timer.unref?.();
    };
    const cache = {
        file: dbFile,
        get closed() { return closed; },
        get(file, mark) {
            if (closed)
                return null;
            if (pending.has(file)) {
                const p = pending.get(file);
                return p && p.mark === mark ? p.version : null;
            }
            const h = hot.get(file);
            if (h) {
                if (h.mark === mark) {
                    hot.delete(file);
                    hot.set(file, h);
                    return h.version;
                }
                hot.delete(file);
            }
            try {
                const row = selectStmt.get(file);
                if (row?.mark === mark) {
                    rememberHot(file, mark, row.version);
                    return row.version;
                }
            }
            catch { /* unreadable row: fall back to hashing */ }
            return null;
        },
        set(file, mark, version) {
            if (closed)
                return;
            rememberHot(file, mark, version);
            pending.set(file, { mark, version });
            if (pending.size >= FLUSH_BATCH)
                flush();
            else
                scheduleFlush();
        },
        delete(file) {
            if (closed)
                return;
            hot.delete(file);
            pending.set(file, null);
            if (pending.size >= FLUSH_BATCH)
                flush();
            else
                scheduleFlush();
        },
        flush,
        close() {
            if (closed)
                return;
            flush();
            closed = true;
            try {
                db.close();
            }
            catch { /* ignore close errors */ }
            hot.clear();
            pending.clear();
            if (versionCaches.get(key) === cache)
                versionCaches.delete(key);
            if (activeVersionCache === cache)
                activeVersionCache = null;
        },
    };
    versionCaches.set(key, cache);
    return cache;
}

/** Set this process's default SQLite stat-hash cache to `<userDir>/sync/versions.sqlite`. */
export function configureVersionCache(userDir) {
    activeVersionCache = openVersionCache(userDir);
    return activeVersionCache;
}

/** Flush and close one userDir's SQLite stat-hash cache, or all open caches when `userDir` is omitted. */
export function closeVersionCache(userDir = null) {
    if (userDir) {
        versionCaches.get(path.resolve(userDir))?.close();
        return;
    }
    for (const c of [...versionCaches.values()])
        c.close();
    activeVersionCache = null;
}

/**
 * The version of a file for a listing (`/fs/list/drive.json?versions=1`): the file is read in parts and hashed, and
 * the answer is kept while the file's size, times and inode are the ones that were hashed, so a listing of a folder
 * that did not change reads no file. A file changed in the last two seconds is hashed each time: a second write in
 * the same clock tick would leave the same size and time. → null when the file is not there.
 */
export const listedVersion = async (file, opts) => (await listedFile(file, opts))?.version ?? null;
/**
 * A file as a listing names it: `{ version, size, mtime }` from one look, the version being the hash of exactly `size`
 * bytes. A file that a program appends to while it is read is hashed up to the size that was looked at: a hash of more
 * bytes than the size it is listed with is a version no copy can reach (sync's journal kept such a pair, read the
 * same bytes as unchanged after, and skipped the file's tail on every round). → null when the file is not there.
 */
export async function listedFile(file, { cache } = {}) {
    const store = cache ?? activeVersionCache;
    for (;;) {
        let s;
        try {
            s = await stat(file, { bigint: true });
        }
        catch (e) {
            if (e.code === 'ENOENT' || e.code === 'ENOTDIR')
                return null;
            throw e;
        }
        const mark = `${s.size}:${s.mtimeNs}:${s.ctimeNs}:${s.ino}`, size = Number(s.size);
        // As a plain stat's `mtimeMs` says it (Node's own sum), so it compares with the times a write recorded.
        const mtime = Number(s.mtimeNs / 1_000_000_000n) * 1e3 + Number(s.mtimeNs % 1_000_000_000n) / 1e6;
        if (store && !store.closed) {
            const hit = store.get(file, mark);
            if (hit !== null)
                return { version: hit, size, mtime };
        }
        else {
            const kept = listed.get(file);
            if (kept?.mark === mark) {
                listed.delete(file);
                listed.set(file, kept);
                return { version: kept.version, size, mtime };
            }
        }
        const hash = createHash('sha256');
        let read = 0;
        if (size)
            for await (const chunk of createReadStream(file, { end: size - 1 })) {
                hash.update(chunk);
                read += chunk.length;
            }
        // Cut shorter while it was read: look again.
        if (read !== size)
            continue;
        const version = hash.digest('hex');
        const settled = BigInt(Date.now()) * 1_000_000n - s.mtimeNs > SETTLED_NS && (await stat(file, { bigint: true }).catch(() => null))?.mtimeNs === s.mtimeNs;
        if (store && !store.closed) {
            if (settled)
                store.set(file, mark, version);
            else
                store.delete(file);
        }
        else {
            listed.delete(file);
            if (settled) {
                if (listed.size >= LISTED_MAX)
                    listed.delete(listed.keys().next().value);
                listed.set(file, { mark, version });
            }
        }
        return { version, size, mtime };
    }
}
/** The version a file has now, or null when there is none. */
export async function versionAt(file) {
    try {
        return versionOf(await readFile(file));
    }
    catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR')
            return null;
        throw e;
    }
}
const fail = (status, message) => Object.assign(Error(message), { status });
/**
 * The expectation a request states: a version (If-Match), null (If-None-Match: *), or undefined (neither).
 * Throws 400 for a malformed header.
 */
export function requestExpectation(headers) {
    const none = headers['if-none-match'], match = headers['if-match'];
    if (none !== undefined && match !== undefined)
        throw fail(400, 'send If-Match or If-None-Match, not both');
    if (none !== undefined) {
        if (none.trim() !== '*')
            throw fail(400, 'If-None-Match takes only * (the file must not exist)');
        return null;
    }
    if (match !== undefined) {
        const m = /^(?:W\/)?"([0-9a-f]{64})"$/.exec(match.trim());
        if (!m)
            throw fail(400, 'If-Match names one version: "<sha256 of the bytes you read>" (the ETag)');
        return m[1];
    }
    return undefined;
}
/** A replacing write must state what it replaces (428 otherwise). */
export function requiredExpectation(headers) {
    const expect = requestExpectation(headers);
    if (expect === undefined)
        throw fail(428, 'a write names the version it replaces: If-Match: "<sha256>" (the ETag you read), or If-None-Match: * for a new file');
    return expect;
}
const locks = new Map();
/** `p`, or the signal's reason as soon as it aborts. */
const untilAborted = (p, signal) => new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    p.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted)
        stop();
    else
        signal.addEventListener('abort', stop, { once: true });
});
/**
 * Run `fn` with no other locked operation on `file` in this process at the same time. `signal` bounds this call's turn
 * for a caller that leaves a call that may never return (a sync round on a dead mount): when it aborts, the call refuses
 * with its reason and the next waiter goes on, after the holders before this call and with `fn` still waiting. So an
 * `fn` under a signal must refuse each later change itself, and write through a temporary file no other call shares.
 */
export function withFileLock(file, fn, { signal } = {}) {
    const prev = locks.get(file) ?? Promise.resolve();
    const run = prev.catch(() => { }).then(() => {
        signal?.throwIfAborted();
        return fn();
    });
    const next = signal ? prev.then(() => untilAborted(run, signal)) : run;
    const tail = next.catch(() => { });
    locks.set(file, tail);
    void tail.then(() => { if (locks.get(file) === tail)
        locks.delete(file); });
    return next;
}
/** The refusal when `file` is not the expected version: [412, message, type, headers] (ETag = its version now, if any). */
export const changedElsewhere = (label, current) => [412, `${label} changed elsewhere since it was read`, 'text/plain; charset=utf-8', current ? { ETag: etagOf(current) } : {}];
/**
 * Replace `file` with `bytes` via `write(bytes)` if it is the `expect`ed version. → [status, body, type, headers]:
 * 204 with the new ETag, or 412 with the current one.
 */
export function writeExpected(file, expect, bytes, write, label = 'the file') {
    return withFileLock(file, async () => {
        const current = await versionAt(file);
        if (current !== expect)
            return changedElsewhere(label, current);
        await write(bytes);
        return [204, '', 'text/plain', { ETag: etagOf(versionOf(bytes)) }];
    });
}
/**
 * A read-modify-write of one of the host's own JSON files (host.json, grants.json, the network secrets): `change(value)`
 * returns the new value (or undefined: nothing to write). The write happens only if the file is still the version that
 * was read. When another process changed it meanwhile, this applies the change again to what is there now (never over
 * it). After `attempts` refusals it gives up with 409. The write is atomic, with `mode` when given. Within this process
 * the read-modify-writes of one file take turns, so only another process can make one try again.
 */
export function updateJsonFile(file, change, options = {}) {
    return withFileLock(`${file}\0update`, () => updateOnce(file, change, options));
}
async function updateOnce(file, change, { mode, attempts = 3 } = {}) {
    for (let i = 0; i < attempts; i++) {
        const bytes = await readFile(file).catch(e => { if (e.code === 'ENOENT')
            return null; throw e; });
        let value = {};
        try {
            value = bytes ? JSON.parse(bytes.toString('utf8')) : {};
        }
        catch { /* an unreadable file reads as empty, as before */ }
        const next = await change(value);
        if (next === undefined)
            return value;
        const written = await withFileLock(file, async () => {
            if (await versionAt(file) !== (bytes ? versionOf(bytes) : null))
                return false;
            await mkdir(path.dirname(file), { recursive: true, ...(mode ? { mode: 0o700 } : {}) });
            const tmp = `${file}.${process.pid}.part`;
            await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', mode ? { mode } : undefined);
            if (mode)
                await ownerOnly(tmp, mode);
            await rename(tmp, file);
            return true;
        });
        if (written)
            return next;
    }
    throw Object.assign(Error(`${file} kept changing elsewhere; nothing was written`), { status: 409 });
}
