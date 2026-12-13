/**
 * A folder on this computer as a store for sync (docs/sync.md; the replica interface is in
 * packages/runtime/adapters/sync.js). The folder holds plain files and nothing else: the journal (which version each
 * file came from, and what was removed) is this host's own state, kept outside the folder.
 *
 * The replica is what `replicaHolds` names: no dot file, dot folder or `.part` file, except a folder's level of settings.
 * Connection secrets never sync (`neverSynced`). A working tree's pair holds what `treeHolds` names instead: dot files
 * and ignored files too, never `.git`, never what its excludes name, and environment files as secret files
 * (docs/sync.md § a working tree).
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, writeFile, appendFile, rename, rm, mkdir, readdir, stat, lstat, readlink, realpath, open, truncate } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { listedFile, listedVersion, withFileLock, openVersionCache } from './versions.mjs';
import { ChangedElsewhere } from '../adapters/files.js';
import { neverSynced, replicaHolds } from '../../domain/world/sync.js';
import { replicaOf, isParted } from '../adapters/sync.js';

/** The folder of the host's state (`~/.commandagi/`) that holds the journals. The host never lists or serves it. */
export const SYNC_STATE = 'sync';
/** The SQLite database that holds the journal of one of this host's drives: `<user folder>/sync/<mount>.sqlite`. */
export const journalPath = (userDir, mount) => path.join(userDir, SYNC_STATE, `${encodeURIComponent(mount)}.sqlite`);
/** The pre-SQLite JSON journal path (`<user folder>/sync/<mount>.json`), migrated automatically on first open. */
export const jsonJournalPath = (userDir, mount) => path.join(userDir, SYNC_STATE, `${encodeURIComponent(mount)}.json`);

const setProp = (obj, key, val) => {
    if (key === '__proto__')
        Object.defineProperty(obj, key, { value: val, enumerable: true, writable: true, configurable: true });
    else
        obj[key] = val;
};
const normalizeFolder = folder => String(folder || '').replace(/^\/+|\/+$/g, '');
const folderBounds = folder => {
    const clean = normalizeFolder(folder);
    if (!clean)
        return { under: '', hi: null };
    return { under: `${clean}/`, hi: `${clean}0` };
};

const driveDbs = new Map(); // resolved sqlite path → { db, ino, stmts }
const driveDbsOpening = new Map(); // resolved sqlite path → Promise<handle>
const MIGRATE_BATCH = 5_000;

function closeDriveDbEntry(key) {
    const entry = driveDbs.get(key);
    if (!entry)
        return;
    driveDbs.delete(key);
    try {
        entry.db.close();
    }
    catch { /* ignore close errors */ }
}

/** Close open SQLite drive journal handles (for one userDir, one file, or all). */
export function closeDriveJournals(target = null) {
    if (!target) {
        for (const k of [...driveDbs.keys()])
            closeDriveDbEntry(k);
        return;
    }
    const resolved = path.resolve(target);
    if (driveDbs.has(resolved)) {
        closeDriveDbEntry(resolved);
        return;
    }
    const prefix = resolved + path.sep;
    for (const k of [...driveDbs.keys()])
        if (k === resolved || k.startsWith(prefix))
            closeDriveDbEntry(k);
}

/** Stream top-level `(key, valJson)` entries of a JSON object file in bounded chunks without building a giant object. */
async function streamJsonObjectEntries(file, onEntry, { chunkBytes = JOURNAL_READ_CHUNK } = {}) {
    const handle = await open(file, 'r');
    const chunkBuf = Buffer.allocUnsafe(chunkBytes);
    const dec = new TextDecoder('utf-8', { fatal: true });
    let carry = '', started = false, done = false, allowEnd = true;
    try {
        for (;;) {
            const { bytesRead } = await handle.read(chunkBuf, 0, chunkBuf.length, null);
            const piece = bytesRead > 0 ? dec.decode(chunkBuf.subarray(0, bytesRead), { stream: true }) : dec.decode();
            carry += piece;
            let pos = 0;
            if (!started) {
                while (pos < carry.length && carry.charCodeAt(pos) <= 32)
                    pos++;
                if (pos < carry.length) {
                    if (carry.charCodeAt(pos) !== 123)
                        throw new SyntaxError('Expected JSON object');
                    pos++;
                    started = true;
                }
            }
            while (started && !done) {
                const r = scanJsonEntry(carry, pos, allowEnd);
                if (!r)
                    break;
                pos = r.next;
                if (r.end) {
                    done = true;
                    break;
                }
                const key = JSON.parse(r.keyJson);
                onEntry(key, r.valJson);
                if (r.comma)
                    allowEnd = false;
                else
                    done = true;
            }
            if (done) {
                while (pos < carry.length && carry.charCodeAt(pos) <= 32)
                    pos++;
                if (pos < carry.length)
                    throw new SyntaxError('Unexpected trailing data after JSON object');
            }
            const tail = pos < carry.length ? carry.slice(pos) : '';
            carry = tail ? Buffer.from(tail).toString('utf8') : '';
            if (bytesRead === 0)
                break;
        }
        if (!done || carry.trim())
            throw new SyntaxError('Unexpected end of JSON object');
    }
    finally {
        await handle.close();
    }
}

async function openDriveDb(userDir, mount, { create = false } = {}) {
    const file = path.resolve(journalPath(userDir, mount));
    const jsonFile = path.resolve(jsonJournalPath(userDir, mount));
    const existingStat = await stat(file, { bigint: true }).catch(() => null);
    const cached = driveDbs.get(file);
    if (cached) {
        if (existingStat && existingStat.ino === cached.ino)
            return cached;
        closeDriveDbEntry(file);
    }
    if (!existingStat && !create) {
        const hasJson = await stat(jsonFile).then(() => true, () => false);
        if (!hasJson)
            return null;
    }
    let inflight = driveDbsOpening.get(file);
    if (!inflight) {
        inflight = (async () => {
            const stBefore = await stat(file, { bigint: true }).catch(() => null);
            const hasJson = await stat(jsonFile).then(() => true, () => false);
            if (!stBefore && !hasJson && !create)
                return null;
            await mkdir(path.dirname(file), { recursive: true });
            const db = new DatabaseSync(file);
            db.exec(`
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;
                PRAGMA temp_store = MEMORY;
                PRAGMA cache_size = -8000;
                PRAGMA busy_timeout = 30000;
                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                ) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS entries (
                    path TEXT PRIMARY KEY,
                    json TEXT NOT NULL
                ) WITHOUT ROWID;
            `);
            const stmts = {
                getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
                setMeta: db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)'),
                countEntries: db.prepare('SELECT COUNT(*) AS n FROM entries'),
                selectAll: db.prepare('SELECT path, json FROM entries'),
                selectRange: db.prepare('SELECT path, json FROM entries WHERE path >= ? AND path < ?'),
                upsert: db.prepare('INSERT OR REPLACE INTO entries (path, json) VALUES (?, ?)'),
                del: db.prepare('DELETE FROM entries WHERE path = ?'),
                delAll: db.prepare('DELETE FROM entries'),
                delRange: db.prepare('DELETE FROM entries WHERE path >= ? AND path < ?'),
            };
            // Stream-migrate an existing `<mount>.json` into SQLite in bounded transactions (<30 MB peak RAM).
            if (hasJson && !stmts.getMeta.get('migrated_json') && Number(stmts.countEntries.get().n) === 0) {
                let batch = [];
                const flushBatch = () => {
                    if (!batch.length)
                        return;
                    db.exec('BEGIN IMMEDIATE');
                    try {
                        for (const [k, v] of batch)
                            stmts.upsert.run(k, v);
                        db.exec('COMMIT');
                    }
                    catch (e) {
                        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
                        throw e;
                    }
                    batch = [];
                };
                try {
                    await streamJsonObjectEntries(jsonFile, (key, valJson) => {
                        // Validate each entry's JSON without retaining parsed objects in memory.
                        JSON.parse(valJson);
                        batch.push([key, valJson]);
                        if (batch.length >= MIGRATE_BATCH)
                            flushBatch();
                    });
                    flushBatch();
                    stmts.setMeta.run('migrated_json', '1');
                    await rm(jsonFile, { force: true }).catch(() => { });
                }
                catch {
                    // Malformed JSON reads as an empty journal; clear any partial rows from the failed import.
                    try { db.exec('DELETE FROM entries'); } catch { /* ignore */ }
                }
            }
            const st = await stat(file, { bigint: true });
            const handle = { db, file, ino: st.ino, stmts };
            driveDbs.set(file, handle);
            return handle;
        })().finally(() => {
            if (driveDbsOpening.get(file) === inflight)
                driveDbsOpening.delete(file);
        });
        driveDbsOpening.set(file, inflight);
    }
    return inflight;
}

/**
 * The journal of one folder of a drive, backed by SQLite (`<user folder>/sync/<mount>.sqlite`) with O(K) B-tree prefix
 * range queries and O(Δ) incremental `patch()` writes. A drive has one database keyed by the path in the drive, so one
 * folder can be in two pairs and both share the same entries without pinning hundreds of megabytes of parsed JSON in V8
 * heap or rewriting the entire journal on a one-file change. After `signal` aborts a save writes nothing and holds no lock.
 */
export function driveJournal(userDir, mount, folder = '', { signal } = {}) {
    const file = path.resolve(journalPath(userDir, mount));
    const { under, hi } = folderBounds(folder);
    return {
        async load() {
            const handle = await openDriveDb(userDir, mount, { create: false });
            if (!handle)
                return null;
            const rows = hi ? handle.stmts.selectRange.all(under, hi) : handle.stmts.selectAll.all();
            const out = {};
            const cut = under.length;
            for (const row of rows)
                setProp(out, cut ? row.path.slice(cut) : row.path, JSON.parse(row.json));
            return out;
        },
        patch: (changes = {}, removals = []) => withFileLock(file, async () => {
            signal?.throwIfAborted();
            const keys = Object.keys(changes);
            if (!keys.length && !removals.length)
                return;
            const handle = await openDriveDb(userDir, mount, { create: true });
            signal?.throwIfAborted();
            handle.db.exec('BEGIN IMMEDIATE');
            try {
                for (const rel of keys) {
                    const entry = changes[rel];
                    if (entry === undefined)
                        continue;
                    handle.stmts.upsert.run(under + rel, JSON.stringify(entry));
                }
                for (const rel of removals)
                    handle.stmts.del.run(under + rel);
                handle.db.exec('COMMIT');
            }
            catch (e) {
                try { handle.db.exec('ROLLBACK'); } catch { /* ignore */ }
                throw e;
            }
        }, { signal }),
        save: entries => withFileLock(file, async () => {
            signal?.throwIfAborted();
            const handle = await openDriveDb(userDir, mount, { create: true });
            signal?.throwIfAborted();
            handle.db.exec('BEGIN IMMEDIATE');
            try {
                if (hi)
                    handle.stmts.delRange.run(under, hi);
                else
                    handle.stmts.delAll.run();
                if (entries && typeof entries === 'object') {
                    for (const rel of Object.keys(entries)) {
                        const entry = entries[rel];
                        if (entry === undefined)
                            continue;
                        handle.stmts.upsert.run(under + rel, JSON.stringify(entry));
                    }
                }
                handle.db.exec('COMMIT');
            }
            catch (e) {
                try { handle.db.exec('ROLLBACK'); } catch { /* ignore */ }
                throw e;
            }
        }, { signal }),
    };
}
/**
 * Persistent SQLite store for cloud Drive incremental sync listings (`<user folder>/sync/cloud-listings.sqlite`),
 * keeping zero permanent listing entries in V8 heap while surviving host restarts.
 */
export function hostListingStore(userDir) {
    const dbFile = path.join(path.resolve(userDir), SYNC_STATE, 'cloud-listings.sqlite');
    let db = null, stmts = null, closed = false;
    const ensure = () => {
        if (closed)
            return null;
        if (db)
            return stmts;
        mkdirSync(path.dirname(dbFile), { recursive: true });
        db = new DatabaseSync(dbFile);
        db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;
            PRAGMA cache_size = -8000;
            PRAGMA busy_timeout = 30000;
            CREATE TABLE IF NOT EXISTS listing_meta (
                listing_key TEXT PRIMARY KEY,
                cursor INTEGER NOT NULL,
                at INTEGER NOT NULL
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS listing_entries (
                listing_key TEXT NOT NULL,
                path TEXT NOT NULL,
                json TEXT NOT NULL,
                PRIMARY KEY (listing_key, path)
            ) WITHOUT ROWID;
        `);
        stmts = {
            getMeta: db.prepare('SELECT cursor, at FROM listing_meta WHERE listing_key = ?'),
            setMeta: db.prepare('INSERT OR REPLACE INTO listing_meta (listing_key, cursor, at) VALUES (?, ?, ?)'),
            updateCursor: db.prepare('UPDATE listing_meta SET cursor = ? WHERE listing_key = ?'),
            delMeta: db.prepare('DELETE FROM listing_meta WHERE listing_key = ?'),
            getEntries: db.prepare('SELECT path, json FROM listing_entries WHERE listing_key = ?'),
            upsertEntry: db.prepare('INSERT OR REPLACE INTO listing_entries (listing_key, path, json) VALUES (?, ?, ?)'),
            delEntry: db.prepare('DELETE FROM listing_entries WHERE listing_key = ? AND path = ?'),
            delEntries: db.prepare('DELETE FROM listing_entries WHERE listing_key = ?'),
        };
        return stmts;
    };
    return {
        file: dbFile,
        getMeta(key) {
            const s = ensure();
            if (!s)
                return null;
            const row = s.getMeta.get(key);
            return row ? { cursor: Number(row.cursor), at: Number(row.at) } : null;
        },
        getEntries(key) {
            const s = ensure();
            const out = {};
            if (!s)
                return out;
            for (const row of s.getEntries.all(key))
                setProp(out, row.path, JSON.parse(row.json));
            return out;
        },
        replace(key, { entries, cursor, at }) {
            const s = ensure();
            if (!s)
                return;
            db.exec('BEGIN IMMEDIATE');
            try {
                s.delEntries.run(key);
                for (const p of Object.keys(entries))
                    s.upsertEntry.run(key, p, JSON.stringify(entries[p]));
                s.setMeta.run(key, cursor, at);
                db.exec('COMMIT');
            }
            catch (e) {
                try { db.exec('ROLLBACK'); } catch { /* ignore */ }
                throw e;
            }
        },
        applyChanges(key, { entries = {}, gone = [], cursor }) {
            const s = ensure();
            if (!s)
                return;
            const changed = Object.keys(entries);
            const meta = s.getMeta.get(key);
            if (!changed.length && !gone.length && meta && Number(meta.cursor) === cursor)
                return;
            db.exec('BEGIN IMMEDIATE');
            try {
                for (const p of changed)
                    s.upsertEntry.run(key, p, JSON.stringify(entries[p]));
                for (const p of gone)
                    s.delEntry.run(key, p);
                s.updateCursor.run(cursor, key);
                db.exec('COMMIT');
            }
            catch (e) {
                try { db.exec('ROLLBACK'); } catch { /* ignore */ }
                throw e;
            }
        },
        delete(key) {
            const s = ensure();
            if (!s)
                return;
            db.exec('BEGIN IMMEDIATE');
            try {
                s.delEntries.run(key);
                s.delMeta.run(key);
                db.exec('COMMIT');
            }
            catch (e) {
                try { db.exec('ROLLBACK'); } catch { /* ignore */ }
                throw e;
            }
        },
        close() {
            if (closed)
                return;
            closed = true;
            if (db) {
                try { db.close(); } catch { /* ignore */ }
                db = null;
                stmts = null;
            }
        },
    };
}
/**
 * A folder of one of this host's drives as a replica: the files on disk, the journal in the host's state. A version
 * that two edits replaced goes to the drive's Trash (`<root>/Trash/…`), where the Trash panel restores it. `store` makes
 * the store of a folder on disk (`folderStore`; a test gives a drive that stops answering). `signal` is the stop of the
 * round that holds this replica.
 */
export function driveReplica({ hostId, userDir, mount, root, folder = '', store = folderStore, signal, holds = null }) {
    const versionCache = openVersionCache(userDir);
    const opts = { signal, ...(holds ? { holds } : {}), ...(versionCache ? { versionCache } : {}) };
    return replicaOf(hostId, store(folder ? path.join(root, folder) : root, opts), driveJournal(userDir, mount, folder, { signal }), { trash: store(root, { signal, ...(versionCache ? { versionCache } : {}) }), under: folder, ...(holds ? { holds } : {}) });
}
/** How many earlier versions this host keeps for three-way merges; the oldest go first. */
export const KEPT_BASES = 4096;
/**
 * The versions this host's rounds moved or settled, by content id (`<user folder>/sync/bases/<id>`): the common
 * ancestor a later three-way merge starts from (packages/runtime/adapters/sync.js `bases`). Host state, never in a
 * synced folder; losing it loses no file, only a merge (the newer version then stands, the other in the Trash).
 */
export function hostBases(userDir, { max = KEPT_BASES } = {}) {
    const dir = path.join(userDir, SYNC_STATE, 'bases'), ok = id => /^[0-9a-f]{64}$/.test(id ?? '');
    let puts = 0;
    async function prune() {
        const names = (await readdir(dir).catch(() => [])).filter(ok);
        if (names.length <= max)
            return;
        const aged = await Promise.all(names.map(async n => ({ n, t: (await stat(path.join(dir, n)).catch(() => ({ mtimeMs: 0 }))).mtimeMs })));
        for (const { n } of aged.sort((x, y) => x.t - y.t).slice(0, names.length - max))
            await rm(path.join(dir, n), { force: true });
    }
    return {
        async get(id) {
            const bytes = ok(id) ? await readFile(path.join(dir, id)).catch(() => null) : null;
            return bytes && new Uint8Array(bytes);
        },
        async put(id, bytes) {
            if (!ok(id))
                return;
            await mkdir(dir, { recursive: true });
            await writeFile(path.join(dir, id), bytes, { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
            if (++puts % 64 === 1)
                await prune();
        },
    };
}

const LEVEL = '.commandagi', LEVEL_FILE = 'settings.json';
const missing = e => e.code === 'ENOENT' || e.code === 'ENOTDIR';
const outside = rel => Object.assign(Error(`${rel} is outside the folder`), { code: 'outside' });
/** Where `file` lands with every link followed, also when it, or the last names of its path, do not exist yet. */
async function landsAt(file) {
    try {
        return await realpath(file);
    }
    catch (e) {
        if (!missing(e))
            throw e;
    }
    const parent = await landsAt(path.dirname(file));
    // A dangling link: a write or an append goes to its target.
    const link = await lstat(file).then(s => s.isSymbolicLink(), () => false);
    return link ? landsAt(path.resolve(parent, await readlink(file))) : path.join(parent, path.basename(file));
}

/**
 * A folder on disk as a store. `signal` is the stop of the round that uses it: a stopped round's write gives up its file's
 * lock at once, whatever call it waits on (`withFileLock`), and when that call answers late the write changes nothing
 * more. A file call already in the kernel cannot be called back.
 *
 * A path that lands outside the folder through a link is refused (`code: 'outside'`), and the round skips it. `list`
 * adds each such link the walk met to `links`: what is at it was not looked at, which is not a removal. Each
 * read and each change looks just before its call, inside the file's lock, so a large file's write looks again before
 * its rename. Between the look and the call another program can still swap a folder for a link: node has no `openat`
 * (docs/sync.md § the hard questions).
 */
export function folderStore(root, { signal, holds = null, versionCache = null } = {}) {
    const live = () => signal?.throwIfAborted();
    const versionOpts = versionCache ? { cache: versionCache } : undefined;
    const at = rel => {
        const file = path.resolve(root, rel);
        if (file !== root && !file.startsWith(root + path.sep))
            throw outside(rel);
        return file;
    };
    const within = async rel => {
        const file = at(rel), [top, real] = await Promise.all([realpath(root), landsAt(file).catch(e => { if (e.code === 'ELOOP') throw outside(rel); throw e; })]);
        if (real !== top && !real.startsWith(top + path.sep))
            throw outside(rel);
        return file;
    };
    const inside = rel => within(rel).then(() => true, e => { if (e.code === 'outside' || missing(e)) return false; throw e; });
    // A link whose target cannot be resolved is not followed either: the walk cannot say that it stays in the folder.
    const leaves = rel => inside(rel).then(stays => !stays, () => true);
    async function walk(rel, out, mayHold, links) {
        const entries = await readdir(path.join(root, rel), { withFileTypes: true }).catch(e => { if (missing(e)) return []; throw e; });
        // A working tree: the folder's ignore file rules on its content before any of it is looked at (docs/sync.md § the ignore file).
        if (holds?.add && entries.some(d => d.isFile() && d.name === holds.file))
            holds.add(rel, await readFile(path.join(root, rel, holds.file), 'utf8').catch(() => ''));
        for (const d of entries) {
            const child = rel ? `${rel}/${d.name}` : d.name;
            // A working tree: a folder its test refuses (`.git`, `node_modules`) is not entered, so nothing under it is hashed.
            if (holds) {
                if (!holds(child, d.isDirectory()))
                    continue;
                if (d.isDirectory()) {
                    if (!mayHold || mayHold(child))
                        await walk(child, out, mayHold, links);
                }
                else if (d.isFile())
                    out.push(child);
                else if (d.isSymbolicLink() && links && (!mayHold || mayHold(child)) && await leaves(child))
                    links.push(child);
                continue;
            }
            if (d.isDirectory()) {
                if (replicaHolds(`${child}/${LEVEL}/${LEVEL_FILE}`)) {
                    if (!mayHold || mayHold(child))
                        await walk(child, out, mayHold, links);
                }
                else if (replicaHolds(`${child}/${LEVEL_FILE}`))
                    out.push(`${child}/${LEVEL_FILE}`);
            }
            else if (d.isFile() && replicaHolds(child))
                out.push(child);
            else if (d.isSymbolicLink() && links && (!mayHold || mayHold(child)) && await leaves(child))
                links.push(child);
        }
        return out;
    }
    // A folder that is gone (a drive unplugged) is an error, never an empty folder: nothing was removed.
    const present = () => stat(root).catch(e => {
        if (missing(e))
            throw Error(`${root} is not there: a drive that is unplugged, or a folder that was moved`);
        throw e;
    });
    // A body in parts (a large file, packages/runtime/adapters/sync.js) goes to the temporary file part by part; a part
    // that fails (its source changed) leaves the file as it was.
    const replace = (rel, body, expect) => withFileLock(at(rel), async () => {
        await present();
        const file = await within(rel), current = await listedVersion(file, versionOpts);
        if (current !== expect)
            throw new ChangedElsewhere(rel, current, expect);
        live();
        await mkdir(path.dirname(await within(rel)), { recursive: true });
        // Its own name: a write left by a stopped round clears this file while the next write of the path has its own.
        const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.part`;
        try {
            await within(rel);
            if (isParted(body)) {
                await writeFile(tmp, new Uint8Array(0));
                for await (const part of body.parts) {
                    live();
                    await appendFile(tmp, part);
                }
            }
            else
                await writeFile(tmp, body);
            live();
            await rename(tmp, await within(rel));
        }
        catch (e) {
            await rm(tmp, { force: true });
            throw e;
        }
        return { mtime: (await stat(file)).mtimeMs };
    }, { signal });
    return {
        root, canVanish: true,
        // Whether a path lands inside the folder once its links are followed; a listing hashes nothing that does not.
        inside,
        async list({ scope, links } = {}) {
            await present();
            const out = [];
            for (const rel of await walk('', [], scope?.mayHold, links)) {
                if ((holds ? !holds(rel) : neverSynced(rel)) || (scope && !scope(rel)))
                    continue;
                // Hashed in parts, and not again while the file's size, times and inode stay (versions.mjs). The id,
                // size and time are one look: a recording that grows meanwhile is listed as the bytes that were hashed.
                if (!await inside(rel))
                    continue;
                const seen = await listedFile(at(rel), versionOpts);
                if (seen)
                    out.push({ path: rel, id: seen.version, size: seen.size, mtime: seen.mtime });
            }
            return out;
        },
        async read(rel, { from = 0, to } = {}) {
            const file = await within(rel);
            if (from === 0 && to === undefined)
                return new Uint8Array(await readFile(file));
            const handle = await open(file, 'r');
            try {
                const size = (await handle.stat()).size, end = Math.min(to ?? size, size), bytes = new Uint8Array(Math.max(0, end - from));
                await handle.read(bytes, 0, bytes.length, from);
                return bytes;
            }
            finally {
                await handle.close();
            }
        },
        write: (rel, bytes, { expect }) => replace(rel, bytes, expect),
        append: (rel, bytes, { expectSize }) => withFileLock(at(rel), async () => {
            await present();
            const file = await within(rel), size = (await stat(file).catch(e => { if (missing(e)) return { size: 0 }; throw e; })).size;
            if (size !== expectSize)
                throw new ChangedElsewhere(rel, null, null);
            live();
            await mkdir(path.dirname(await within(rel)), { recursive: true });
            live();
            if (!isParted(bytes))
                await appendFile(await within(rel), bytes);
            else
                try {
                    for await (const part of bytes.parts) {
                        live();
                        await appendFile(await within(rel), part);
                    }
                }
                catch (e) {
                    // The source changed during the round: the file goes back to the size it had. A stopped round
                    // no longer holds the file: a later append may be in it, so the next round reads what is there.
                    if (!signal?.aborted)
                        await within(rel).then(f => truncate(f, expectSize)).catch(() => { });
                    throw e;
                }
            return { mtime: (await stat(file)).mtimeMs };
        }, { signal }),
        remove: (rel, { expect }) => withFileLock(at(rel), async () => {
            await present();
            const current = await listedVersion(await within(rel), versionOpts);
            if (current !== expect)
                throw new ChangedElsewhere(rel, current, expect);
            live();
            await rm(await within(rel));
        }, { signal }),
    };
}
/**
 * What each journal file held when this process last read or wrote it, with the file's mark (size, time, inode): a
 * drive's journal is one file for every pair in the drive (170+ MB across 440,000 entries on a busy host, 2026-12-02),
 * and each round of each pair parsed it again to load and again to save. Concurrent loads of the same file share one
 * in-flight read (`journalsLoading`) instead of decoding N copies of the file at once (24 pairs × 171 MB hit V8's 4 GB
 * heap limit inside StringDecoder::DecodeData). Large journals stream-read and stream-write top-level entries in
 * bounded chunks so no monolithic multi-hundred-megabyte JSON string is ever allocated. A file another process changed
 * has another mark and is read.
 */
const journalsRead = new Map();
const journalsLoading = new Map();
/** Journals at or above this byte size stream-parse top-level entries instead of allocating one monolithic UTF-8 string. */
export const JOURNAL_STREAM_BYTES = 4 * 1024 * 1024;
const JOURNAL_READ_CHUNK = 4 * 1024 * 1024;
const JOURNAL_WRITE_CHUNK = 1024 * 1024;
const journalMark = async file => {
    const s = await stat(file, { bigint: true }).catch(() => null);
    return s && { mark: `${s.size}:${s.mtimeNs}:${s.ino}`, size: Number(s.size) };
};
const shallowCopy = value => (value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : value);
/** Scan one `"key": value` entry from a buffered chunk of a top-level JSON object, or null when more bytes are needed. */
function scanJsonEntry(s, start, allowEnd) {
    let i = start;
    const len = s.length;
    while (i < len && s.charCodeAt(i) <= 32)
        i++;
    if (i >= len)
        return null;
    if (s.charCodeAt(i) === 125) {
        if (!allowEnd)
            throw new SyntaxError('Unexpected trailing comma in JSON object');
        return { end: true, next: i + 1 };
    }
    if (s.charCodeAt(i) !== 34)
        throw new SyntaxError('Expected string key in JSON object');
    let keyEnd = i + 1;
    while (keyEnd < len) {
        const c = s.charCodeAt(keyEnd);
        if (c === 92) {
            keyEnd += 2;
            continue;
        }
        if (c === 34)
            break;
        keyEnd++;
    }
    if (keyEnd >= len)
        return null;
    const keyJson = s.slice(i, keyEnd + 1);
    let j = keyEnd + 1;
    while (j < len && s.charCodeAt(j) <= 32)
        j++;
    if (j >= len)
        return null;
    if (s.charCodeAt(j) !== 58)
        throw new SyntaxError('Expected colon after JSON object key');
    j++;
    while (j < len && s.charCodeAt(j) <= 32)
        j++;
    if (j >= len)
        return null;
    const valStart = j;
    let depth = 0, inStr = false;
    while (j < len) {
        const c = s.charCodeAt(j);
        if (inStr) {
            if (c === 92) {
                j += 2;
                continue;
            }
            if (c === 34)
                inStr = false;
            j++;
            continue;
        }
        if (c === 34) {
            inStr = true;
            j++;
            continue;
        }
        if (c === 123 || c === 91) {
            depth++;
            j++;
            continue;
        }
        if (c === 125 || c === 93) {
            if (depth === 0)
                break;
            depth--;
            j++;
            continue;
        }
        if (c === 44 && depth === 0)
            break;
        j++;
    }
    if (j >= len)
        return null;
    const delim = s.charCodeAt(j);
    if (delim !== 44 && delim !== 125)
        throw new SyntaxError('Expected comma or closing brace in JSON object');
    return { keyJson, valJson: s.slice(valStart, j), comma: delim === 44, next: j + 1, end: false };
}
/** Stream-parse a top-level JSON object file in bounded chunks so no full-file UTF-8 string is allocated. */
export async function readJsonObjectStream(file, { chunkBytes = JOURNAL_READ_CHUNK } = {}) {
    const handle = await open(file, 'r');
    const out = {};
    const chunkBuf = Buffer.allocUnsafe(chunkBytes);
    const dec = new TextDecoder('utf-8', { fatal: true });
    let carry = '', started = false, done = false, allowEnd = true;
    try {
        for (;;) {
            const { bytesRead } = await handle.read(chunkBuf, 0, chunkBuf.length, null);
            const piece = bytesRead > 0 ? dec.decode(chunkBuf.subarray(0, bytesRead), { stream: true }) : dec.decode();
            carry += piece;
            let pos = 0;
            if (!started) {
                while (pos < carry.length && carry.charCodeAt(pos) <= 32)
                    pos++;
                if (pos < carry.length) {
                    if (carry.charCodeAt(pos) !== 123)
                        throw new SyntaxError('Expected JSON object');
                    pos++;
                    started = true;
                }
            }
            while (started && !done) {
                const r = scanJsonEntry(carry, pos, allowEnd);
                if (!r)
                    break;
                pos = r.next;
                if (r.end) {
                    done = true;
                    break;
                }
                const key = JSON.parse(r.keyJson), val = JSON.parse(r.valJson);
                if (key === '__proto__')
                    Object.defineProperty(out, key, { value: val, enumerable: true, writable: true, configurable: true });
                else
                    out[key] = val;
                if (r.comma)
                    allowEnd = false;
                else
                    done = true;
            }
            if (done) {
                while (pos < carry.length && carry.charCodeAt(pos) <= 32)
                    pos++;
                if (pos < carry.length)
                    throw new SyntaxError('Unexpected trailing data after JSON object');
            }
            // Copy out the small unparsed tail so V8 does not keep the entire chunk string alive via a SlicedString.
            const tail = pos < carry.length ? carry.slice(pos) : '';
            carry = tail ? Buffer.from(tail).toString('utf8') : '';
            if (bytesRead === 0)
                break;
        }
        if (!done || carry.trim())
            throw new SyntaxError('Unexpected end of JSON object');
        return out;
    }
    finally {
        await handle.close();
    }
}
/** Stream-write a top-level JSON object in bounded chunks so no monolithic JSON.stringify string is allocated. */
export async function writeJsonObjectStream(file, entries, { chunkBytes = JOURNAL_WRITE_CHUNK } = {}) {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
        await writeFile(file, JSON.stringify(entries));
        return;
    }
    const handle = await open(file, 'w');
    try {
        let buf = '{', first = true;
        for (const k of Object.keys(entries)) {
            const v = entries[k];
            if (v === undefined)
                continue;
            buf += (first ? '' : ',') + JSON.stringify(k) + ':' + JSON.stringify(v);
            first = false;
            if (buf.length >= chunkBytes) {
                await handle.write(buf, null, 'utf8');
                buf = '';
            }
        }
        await handle.write(buf + '}', null, 'utf8');
    }
    finally {
        await handle.close();
    }
}
/** Clear any in-process cached journal for `file` and close matching SQLite drive journals (tests). */
export function resetJournalCache(file = null) {
    if (file) {
        journalsRead.delete(file);
        journalsLoading.delete(file);
        closeDriveJournals(file);
    }
    else {
        journalsRead.clear();
        journalsLoading.clear();
        closeDriveJournals();
    }
}
/** The journal of one replica as one JSON file of this host's state. An unreadable or absent file reads as no journal. */
export function fileJournal(file, { shared = false, streamBytes = JOURNAL_STREAM_BYTES } = {}) {
    return {
        async load() {
            const info = await journalMark(file);
            if (!info) {
                journalsRead.delete(file);
                return null;
            }
            const kept = journalsRead.get(file);
            if (kept?.mark === info.mark)
                return shared ? kept.value : shallowCopy(kept.value);
            let inflight = journalsLoading.get(file);
            if (!inflight || inflight.mark !== info.mark) {
                const promise = (async () => {
                    try {
                        const value = info.size >= streamBytes
                            ? await readJsonObjectStream(file)
                            : JSON.parse(await readFile(file, 'utf8'));
                        const after = await journalMark(file);
                        if (after?.mark === info.mark)
                            journalsRead.set(file, { mark: info.mark, value });
                        return value;
                    }
                    catch {
                        return null;
                    }
                })().finally(() => {
                    if (journalsLoading.get(file)?.promise === promise)
                        journalsLoading.delete(file);
                });
                inflight = { mark: info.mark, promise };
                journalsLoading.set(file, inflight);
            }
            const value = await inflight.promise;
            return shared ? value : shallowCopy(value);
        },
        async save(entries) {
            await mkdir(path.dirname(file), { recursive: true });
            const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.part`;
            try {
                await writeJsonObjectStream(tmp, entries);
                await rename(tmp, file);
            }
            catch (e) {
                await rm(tmp, { force: true }).catch(() => { });
                throw e;
            }
            const info = await journalMark(file);
            if (info)
                journalsRead.set(file, { mark: info.mark, value: shared ? entries : shallowCopy(entries) });
            else
                journalsRead.delete(file);
        },
    };
}
