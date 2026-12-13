/**
 * The transfer step of sync (docs/sync.md): it takes the plan that `planSync` makes from two listings and does each
 * action through the replica interface. It holds no state of its own. Each action is one conditional write, and a
 * replica's journal changes only after its write succeeded, so a provider that vanishes mid-sync leaves both sides as
 * a state the next round reads and finishes.
 *
 * A REPLICA (the one interface every state provider implements):
 *
 *   id                                                the replica's id (a host id, `cloud`, a browser's id)
 *   listing({ emptied? }) → { entries, restored, links? }
 *                                                     { <path>: entry } with removals; paths found put back from a
 *                                                     backup; links the store did not follow (no removal comes from them)
 *   read(path, { from?, to? }) → Uint8Array           the bytes, or a range of them
 *   write(path, bytes, { expect, entry })             replace the file if its content id is `expect` (null: absent)
 *   writeMany([{ path, bytes, expect, entry }]) → [state]
 *                                                     OPTIONAL, with `takes(path, size)`: many such writes in one request;
 *                                                     a state of `changed` is a file that is not `expect`
 *   append(path, bytes, { expectSize, entry })        OPTIONAL: grow the file if its size is `expectSize`
 *   remove(path, { expect, entry })                   remove the file if its content id is `expect`
 *   note(path, entry)                                 record a version when the bytes do not change
 *   keep(path, bytes, { id, now }) → where            keep a version that two edits replaced in the drive's Trash
 *                                                     (`keptPath`), so nothing a person wrote is lost
 *   commit({ peer, done })                            OPTIONAL: the round is over; a provider that keeps each round as
 *                                                     one unit (a repository: one commit) closes it
 *   remote                                            OPTIONAL: true for a provider over the network (the account's
 *                                                     Drive): a growing file's prefix is read at the other side
 *
 * Two edits of one file settle themselves; the round asks nobody (docs/sync.md § rule 1). A text file whose two edits
 * do not overlap merges three ways from the common ancestor, when `bases` (a store of earlier versions by content id:
 * this host's, this page's) still holds it; otherwise the newer version is the file, and the other version goes to
 * the Trash of both drives before anything replaces it. A side that cannot take a file (its storage is full) leaves the
 * file at the other side only (`report.elsewhere`): it is opened from there, and the next round tries again.
 *
 * A strand's records file (`streams/<stream>@<replica>/records.jsonl`) is compared line by line, because an erased
 * record's line is a marker in one copy and still a record in a stale one (docs/sync.md § erasing one record). The
 * round makes both copies hold the marker when a recorded erase command names the record, and never the reverse. This
 * is the one case where the transfer replaces a growing file. After its actions, a round also erases, at each side,
 * every record that an erase command held there names: a replica that holds an erasure holds no copy of what it erased.
 *
 * `replicaOf` makes a replica from a plain STORE (list, read, write, append?, remove) and a place to keep the journal.
 * `list({ links })` adds to `links` each link out of the store's folder it met and did not follow.
 * A store is what a provider can do; the journal is what it cannot say by itself: which version a file came from.
 *
 * A file over {@link TRANSFER_PART} moves in parts: the body that `write` and `append` take is then `{ size, parts }`
 * (`parts`: an async iterable of byte ranges, read from the source one range at a time), so no side holds the whole
 * file in memory. The parts are hashed as they pass. When the bytes are not the version the listing named, the last
 * part is never handed over: the store gives up what it began (a temporary file, an upload, an append it cuts back),
 * and the round skips the path. A store that cannot take parts collects them (`wholeOf`).
 */
import { keepsGrowth } from '../../domain/world/world-authority.js';
import { planSync, replicaHolds, neverSynced, isSecretFile, observe, shown, forkOf, mergeKeys, mergedEntry, settleTasks, isGrowing, strandFile, strandCopyFile, reconcileStrand, erasuresOf, eraseIn, markSteps, ERASURES, keptPath, commonAncestors, relate, newerOf } from '../../domain/world/sync.js';
import { mergeEdits } from '../../domain/world/multiplayer.js';
import { versionOf, changedElsewhere, ChangedElsewhere } from './files.js';
import { sha256Parts } from '../../domain/world/sha256.js';
import { BATCH_SCRIPT, DRIVE_BATCH_WRITE, batchFileBytes, batchWriteRefusal } from '../../domain/world/drive-batch.js';

const bytesOf = b => (b instanceof Uint8Array ? b : new Uint8Array(b));
/** The largest file the transfer reads in one piece; a larger one moves in parts of this size (the cloud's part size). */
export const TRANSFER_PART = 32 * 1024 * 1024;
/** How many copies from a side over the network are read ahead of the one that lands, and the largest file read so. */
export const READ_AHEAD = 16, READ_AHEAD_BYTES = 1 << 20;
/** How many actions in a row may fail before the round ends: one failure is one path, this many is a provider that is gone. */
export const MAX_FAILURES = 3;
/** Whether a body is a file in parts ({ size, parts }) rather than bytes. */
export const isParted = body => !!body && typeof body === 'object' && !ArrayBuffer.isView(body) && !(body instanceof ArrayBuffer) && typeof body.parts?.[Symbol.asyncIterator] === 'function';
/** The bytes of a body, collected: for a store that takes a file in one piece. */
export async function wholeOf(body) {
    if (!isParted(body))
        return bytesOf(body);
    const out = new Uint8Array(body.size);
    let at = 0;
    for await (const part of body.parts) {
        if (at + part.length > body.size)
            throw Error(`a body of ${body.size} bytes gave more`);
        out.set(part, at);
        at += part.length;
    }
    if (at !== body.size)
        throw Error(`a body of ${body.size} bytes gave ${at}`);
    return out;
}
/**
 * Whether a plan replaces or removes a file that replica `at` ('a' or 'b') holds: a copy over a file, a removal, the
 * other side of a fork, two edits settled. A copy to a path that holds nothing and a growing file's tail do not.
 * The runner takes a checkpoint before such a round (docs/sync.md decision 4).
 */
export const replacesAt = (actions, at) => actions.some(act =>
    (act.do === 'copy' && act.from !== at && act.expect !== null) || (act.do === 'remove' && act.at === at) ||
    (act.do === 'fork' && act.keep !== at) || act.do === 'merge' || act.do === 'settle' || act.do === 'resolve');
/** The largest file whose versions a round keeps as bases of a later three-way merge. */
export const BASE_MAX = 1 << 20;
/** Whether a storage refused a write for room (a browser's quota, a full disk): the file stays at the other side. */
export const noRoom = e => e?.code === 'quota' || e?.code === 'ENOSPC' || e?.code === 'EDQUOT' || e?.name === 'QuotaExceededError';
/** A store of earlier versions in memory, by content id (a test, a page with no IndexedDB). */
export const memoryBases = (kept = new Map()) => ({ kept, async get(id) { return kept.get(id) ?? null; }, async put(id, bytes) { kept.set(id, bytes.slice()); } });
/** The part a prefix is read in when only its hash is wanted (a growing file's first bytes, `grow`). */
export const HASH_PART = 4 * 1024 * 1024;
/**
 * The bytes `from`..`to` of a file at `src`, in parts of `step` (TRANSFER_PART), each added to `hash`. With an `id`, the hash
 * must be `id` before the last part is given: a file that changed during the round never reaches the other side whole.
 */
export function partsOf(src, path, from, to, hash, id = null, step = TRANSFER_PART) {
    return {
        size: to - from,
        parts: (async function* () {
            for (let at = from; at < to; at += step) {
                const end = Math.min(to, at + step), part = bytesOf(await src.read(path, { from: at, to: end }));
                if (part.length !== end - at)
                    throw new ChangedElsewhere(path, null, id);
                hash.update(part);
                if (id !== null && end === to && hash.hex() !== id)
                    throw new ChangedElsewhere(path, null, id);
                yield part;
            }
        })(),
    };
}
/** A path the round leaves for the next one and goes on: a file that changed, a version nobody could keep, a path a store may not reach, a run's record an agent's process wrote. */
const skips = e => changedElsewhere(e) || e?.code === 'unkept' || e?.code === 'outside' || e?.code === 'unrecorded';
/** A test of a path against links: the link that `path` is at or under, or null. Each path costs its depth, not the number of links. */
const linkOf = links => {
    const named = new Set(links);
    return path => {
        if (!named.size)
            return null;
        for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1))
            if (named.has(path.slice(0, i)))
                return path.slice(0, i);
        return named.has(path) ? path : null;
    };
};
const concat = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a); out.set(b, a.length); return out; };

/**
 * Small files on their way to a door that takes many in one request (`writeMany`), in requests of the size it takes.
 * `sent(file, state)` is told each file's state. A request the door did not take goes file by file (`single(file)`), and
 * after a refusal so do the rest: a Drive this caller reaches only through a folder share refuses every batch.
 */
export function batchWriter(door, { sent, single }) {
    let files = [], bytes = 0, scripts = 0, refused = false;
    const flush = async () => {
        const group = files;
        [files, bytes, scripts] = [[], 0, 0];
        if (!group.length)
            return;
        let states = null;
        if (!refused)
            try {
                states = await door.writeMany(group);
            }
            catch (e) {
                // A race or a limit is this request's; any other 4xx is the Drive's answer to every batch of this round.
                refused = e.status >= 400 && e.status < 500 && e.status !== 409 && e.status !== 429;
            }
        for (const [i, file] of group.entries())
            await (states ? sent(file, states[i]) : single(file));
    };
    return {
        flush,
        async add(file) {
            const size = batchFileBytes(file.bytes.length), script = BATCH_SCRIPT.test(file.path) ? 1 : 0;
            if (bytes + size > DRIVE_BATCH_WRITE.body || scripts + script > DRIVE_BATCH_WRITE.scripts)
                await flush();
            files.push(file);
            bytes += size;
            scripts += script;
            if (files.length === DRIVE_BATCH_WRITE.files)
                await flush();
        },
    };
}
/** Whether a batch takes a file of this path in the Drive and this size. */
export const batchTakes = (inDrive, size) => size <= DRIVE_BATCH_WRITE.fileBytes && batchWriteRefusal(inDrive) === null;

/**
 * A replica from a store and a journal. The store lists `{ path, id, size, mtime? }` (id: the SHA-256 of the bytes).
 * The journal is `{ load() → entries | null, save(entries) }`: a provider's own memory of versions and removals.
 * A lost journal loses no file: every file then reads as made here, and a file that differs from the peer's is two
 * edits, settled as any two (the other version in the Trash). `trash` is the store at the drive's root and `under`
 * this folder's path in it: where `keep` puts a replaced version (default: this store, a folder that is its drive).
 *
 * The journal goes to its file once a round, not once for each file (`SYNC_JOURNAL_MS` batches that, and `flush`
 * writes it when the round is over): a round of 1,200 files wrote the whole journal 1,200 times, which is what held
 * the backlog's rounds (`docs/sync.md` § the runner). An entry that a crash leaves behind loses nothing: the next
 * listing sees the file changed and reads it as an edit of this replica, the same as a program's write.
 */
export const SYNC_JOURNAL_MS = 250;
/** A journal waits this many times its last save's duration before the next save (`replicaOf`). */
export const JOURNAL_PACE = 10;
export function replicaOf(id, store, journal, { trash = store, under = '', holds = replicaHolds } = {}) {
    let held = null, dirty = false, timer = null, saving = Promise.resolve(), took = 0;
    const dirtyPaths = new Set(), deletedPaths = new Set();
    const load = async () => (held ??= (await journal.load()) ?? {});
    /** Write what this replica recorded since the last write. Calls queue: one save at a time, none with nothing to say. */
    const save = () => (saving = saving.catch(() => { }).then(async () => {
        clearTimeout(timer);
        timer = null;
        if (!dirty)
            return;
        dirty = false;
        const t0 = Date.now();
        if (journal.patch) {
            const current = await load();
            const batch = {};
            for (const p of dirtyPaths)
                if (p in current)
                    batch[p] = current[p];
            const removals = [...deletedPaths];
            dirtyPaths.clear();
            deletedPaths.clear();
            try {
                await journal.patch(batch, removals);
            }
            catch (e) {
                for (const p of Object.keys(batch))
                    dirtyPaths.add(p);
                for (const p of removals)
                    deletedPaths.add(p);
                dirty = true;
                throw e;
            }
        }
        else {
            dirtyPaths.clear();
            deletedPaths.clear();
            await journal.save({ ...(await load()) });
        }
        took = Date.now() - t0;
    }));
    // A caller that never flushes (a page, a script) still gets its journal written, soon. A journal that takes long
    // to write (the host's home journal held 62 MB on 2026-11-23, about a second a save) waits ten times as long as
    // its last save took, so writing it is never most of a round: saved every 250 ms, it was, and a pull of many small
    // files moved a few a second. A file written and not yet in the journal is a file a crash leaves the same way.
    const later = () => {
        if (timer || !dirty)
            return;
        timer = setTimeout(() => { timer = null; void save().catch(() => { }); }, Math.max(SYNC_JOURNAL_MS, JOURNAL_PACE * took));
        timer.unref?.();
    };
    const record = async (path, entry, time) => {
        const all = await load();
        all[path] = { ...entry, ...(time?.mtime === undefined ? {} : { mtime: time.mtime }) };
        dirtyPaths.add(path);
        deletedPaths.delete(path);
        dirty = true;
        later();
    };
    return {
        id, store,
        async listing({ emptied = false, scope = null } = {}) {
            const links = [], all = await load(), seen = new Map((await store.list({ scope, links })).map(f => [f.path, f])), restored = [], removed = [], atLink = linkOf(links);
            // The store walked only the scope, so a journal entry outside it was not looked at: it stays as it is, and it
            // is never a removal (a round of a 34,000 file folder hashed all of them for a pair of 200). So too an entry
            // of a path the store cannot hold: a host that took such a file once does not spread its absence. So too an
            // entry at or under a link the store did not follow: a person replaced a folder, and no file was looked at.
            const inScope = path => holds(path) && (!scope || scope(path)) && !atLink(path);
            // A drive that is unplugged can leave an empty folder where it was. That is a provider that is not there,
            // unless a person says they emptied it (`emptied`).
            let known = 0;
            for (const p in all)
                if (all[p].id !== null && inScope(p))
                    known++;
            if (store.canVanish && known && !seen.size && !emptied)
                throw Error(`${id} holds no file where its journal knows ${known}: the store is not there, or a person emptied it and must say so`);
            let changed = false;
            const inspectPath = async (path, file) => {
                if (!inScope(path))
                    return;
                const before = all[path], { entry, change } = await observe(before, file, { growing: isGrowing(path) });
                if (change !== 'same' || before?.open)
                    changed = true;
                if (change === 'restored')
                    restored.push(path);
                if (change === 'removed')
                    removed.push(path);
                if (entry) {
                    const next = shown(entry);
                    all[path] = next;
                    if (change !== 'same' || before?.open || !before || next.size !== before.size || next.mtime !== before.mtime) {
                        dirtyPaths.add(path);
                        deletedPaths.delete(path);
                    }
                }
            };
            for (const path in all)
                await inspectPath(path, seen.get(path) ?? null);
            for (const [path, file] of seen)
                if (!(path in all))
                    await inspectPath(path, file);
            // A folder put back from a backup also lacks the files made after the backup. That is not a removal.
            if (restored.length)
                for (const path of removed) {
                    delete all[path];
                    dirtyPaths.delete(path);
                    deletedPaths.add(path);
                }
            // Nothing changed since the last round: the journal stays as it is on its file (a round of a big folder
            // that finds no work writes nothing at all).
            if (changed || dirty || restored.length) {
                dirty = true;
                await save();
            }
            return { entries: { ...all }, restored: restored.sort(), links };
        },
        read: (path, range) => store.read(path, range),
        async write(path, bytes, { expect, entry }) { await record(path, entry, await store.write(path, bytes, { expect })); },
        ...(store.append ? { async append(path, bytes, { expectSize, entry }) { await record(path, entry, await store.append(path, bytes, { expectSize })); } } : {}),
        async remove(path, { expect, entry }) { await store.remove(path, { expect }); await record(path, entry); },
        note: (path, entry) => record(path, entry),
        /** Keep a replaced version in the drive's Trash: `trash` is the store at the drive's root, `under` this folder in it. */
        keep: (path, bytes, { id: version, now }) => keepIn(trash, `${under ? `${under}/` : ''}${path}`, bytes, { id: version, now }),
        /** Write the journal now: the round is over (`syncPair` calls it as `commit`), or a caller has no round. */
        flush: save,
        commit: save,
    };
}

/**
 * Write a replaced version at its place in a drive's Trash (`keptPath`). The same bytes there already are the same
 * version (a round that ran twice): nothing more to do. A writer that may not write the drive's own Trash (a peer whose
 * share is one folder of another person's home) keeps it in the Trash of the outermost folder it may write, the same
 * way (`<folder>/Trash/<when> <8 hex>/<the rest of the path>`). → the path in the drive.
 */
export async function keepIn(store, inDrive, bytes, { id, now }) {
    const parts = inDrive.split('/');
    let last = null;
    for (let i = 0; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/'), to = (dir ? `${dir}/` : '') + keptPath(parts.slice(i).join('/'), id, now);
        try {
            await store.write(to, bytes, { expect: null });
            return to;
        }
        catch (e) {
            if (changedElsewhere(e) && e.current === id)
                return to;
            if (noRoom(e))
                throw e;
            last = e;
        }
    }
    throw last;
}
/**
 * The account's cloud Drive as a replica, through an `AccountSource` (./files.js) that may write. The platform keeps
 * this replica's journal on its own rows (docs/sync.md § the replica interface), so there is no journal here: the
 * listing is one answer of the platform with no file read, and each write carries the entry to record. `folder` is the
 * folder of the home that the pair syncs. The replica's id is `cloud`.
 */
export function accountReplica(source, { id = 'cloud', folder = '', secret = null, holds = null } = {}) {
    const at = path => (folder ? `${folder}/${path}` : path), within = path => (folder ? path.slice(folder.length + 1) : path);
    // A working tree does not page what its ignore files leave out: CommandAGI's Drive holds 740,000 entries, its copy 25,000.
    const past = !holds?.key ? null : full => {
        const dirs = within(full).split('/').slice(0, -1);
        for (let i = 1; i < dirs.length; i++)
            if (!holds(dirs.slice(0, i).join('/'), true))
                return `${at(dirs.slice(0, i).join('/'))}/\uffff/\uffff`;
        return null;
    };
    // A file a pair declares secret (`secret`: its patterns, relative to the pair's folder) is marked so at the cloud
    // (docs/sync.md § secret files); a file secret by the rule (`SECRET_FILES`) the cloud knows by its name.
    const marked = path => (secret?.length && isSecretFile(path, secret) ? { secret: true } : {});
    return {
        // Over the network: a growing file's prefix is hashed at the other side, which is near (syncPair `grow`).
        id, source, remote: true,
        keepsGrowth: path => keepsGrowth(at(path)),
        async listing({ deadline = null } = {}) {
            const { entries, restored } = await source.syncListing(folder, { deadline, ...(past ? { past, rules: holds.key() } : {}) });
            return { entries: Object.fromEntries(Object.entries(entries).map(([path, entry]) => [within(path), entry])), restored: restored.map(within).sort() };
        },
        read: (path, range) => source.readBytes(at(path), range),
        async write(path, bytes, { expect, entry }) { await source.write(at(path), bytes, { expect, entry, ...marked(path) }); },
        ...(source.writeMany ? {
            takes: (path, size) => !marked(path).secret && batchTakes(at(path), size),
            writeMany: files => source.writeMany(files.map(f => ({ ...f, path: at(f.path) }))),
        } : {}),
        async append(path, bytes, { expectSize, entry }) { await source.append(at(path), bytes, { expectSize, entry, ...marked(path) }); },
        async mark(path, lines, o) { await source.mark(at(path), lines, o); },
        async remove(path, { expect, entry }) { await source.remove(at(path), { expect, entry }); },
        keep: (path, bytes, o) => keepIn({ write: (p, b, w) => source.write(p, b, w) }, at(path), bytes, o),
        // No bytes change. A removal is recorded where no file is; a version is recorded by an append of no bytes,
        // which the platform refuses when the file is not the bytes the entry names.
        async note(path, entry) {
            if (entry.id === null)
                await source.remove(at(path), { expect: null, entry });
            else
                await source.append(at(path), new Uint8Array(0), { expectSize: entry.size, entry });
        },
    };
}

/**
 * A store in memory: a replica for a test or for a page that holds a few files. `files` is a Map of path → bytes;
 * `times`, when given, a Map of path → the time a program wrote it (listed as `mtime`).
 */
export function memoryStore(files = new Map(), { times = null } = {}) {
    const current = async path => (files.has(path) ? versionOf(files.get(path)) : null);
    const check = async (path, expect) => {
        const now = await current(path);
        if (now !== expect)
            throw new ChangedElsewhere(path, now, expect);
    };
    return {
        files,
        async list() { return Promise.all([...files].map(async ([path, bytes]) => ({ path, id: await versionOf(bytes), size: bytes.length, ...(times?.has(path) ? { mtime: times.get(path) } : {}) }))); },
        async read(path, { from = 0, to } = {}) {
            if (!files.has(path))
                throw Error(`${path} is not here`);
            return files.get(path).slice(from, to);
        },
        async write(path, bytes, { expect }) { await check(path, expect); const whole = await wholeOf(bytes); await check(path, expect); files.set(path, whole.slice()); return {}; },
        async append(path, bytes, { expectSize }) {
            const tail = await wholeOf(bytes), had = files.get(path) ?? new Uint8Array(0);
            if (had.length !== expectSize)
                throw new ChangedElsewhere(path, null, null);
            files.set(path, concat(had, tail));
            return {};
        },
        async remove(path, { expect }) { await check(path, expect); files.delete(path); },
    };
}
/**
 * One folder's view of a drive's journal (`whole`: { load, save }, keyed by the path in the drive). A drive has one
 * journal, so one folder can be in two pairs and both read the same entries. A pair sees the entries under its folder,
 * with paths relative to it; a save changes only those, under `lock` (one read-and-write at a time).
 */
export function folderJournal(whole, folder = '', lock = fn => fn()) {
    const under = folder ? `${folder}/` : '';
    return {
        async load() {
            const all = await whole.load();
            if (!all)
                return null;
            const out = {};
            for (const p of Object.keys(all))
                if (p.startsWith(under))
                    out[p.slice(under.length)] = all[p];
            return out;
        },
        save: entries => lock(async () => {
            const all = (await whole.load()) ?? {};
            const next = {};
            for (const p of Object.keys(all))
                if (!p.startsWith(under))
                    next[p] = all[p];
            for (const [p, entry] of Object.entries(entries))
                next[under + p] = entry;
            await whole.save(next);
        }),
    };
}
/** A stream's media file or data (`streams/<x>@<r>/…`, not its records or its description): what `media: false` leaves out. */
export const isMedia = rel => /(^|\/)streams\/[^/]+@[^/]+\/(?!records\.jsonl$|stream\.json$)[^/]+$/.test(rel);
/**
 * A scope path as a test of a path: the path itself and everything under it. A `*` stands for any part of one name
 * (`*\/runs/*\/streams/chat@*`: every batch's runs' conversations), so a pair can carry the conversations of a folder of
 * recorded demos without their videos (docs/questions.md § the demo questions in the cloud).
 */
const nameTest = part => {
    const re = new RegExp(`^${part.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
    return name => re.test(name);
};
const scopeTest = s => {
    if (!s.includes('*'))
        return rel => rel === s || rel.startsWith(s + '/');
    const re = new RegExp(`^${s.split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}(?:/|$)`);
    return rel => re.test(rel);
};
/** The paths a pair carries: inside its scope (a list of paths in the folder), and media unless `media: false`. */
export function pairScope({ scope, media }) {
    const under = scope?.length ? scope.map(s => scopeTest(s.replace(/\/+$/, ''))) : null;
    const test = rel => (!under || under.some(t => t(rel))) && (media !== false || !isMedia(rel));
    // `mayHold(folder)`: a folder that can hold a path in the scope, so a walk need not enter any other (a store lists only the scope).
    if (scope?.length) {
        const parts = scope.map(s => s.replace(/\/+$/, '').split('/').map(nameTest));
        test.mayHold = folder => {
            const names = folder.split('/');
            return parts.some(p => names.slice(0, p.length).every((n, i) => p[i](n)));
        };
    }
    return test;
}
export const memoryJournal = () => { let kept = null; return { load: async () => structuredClone(kept), save: async all => { kept = structuredClone(all); } }; };

/**
 * One round between two replicas. The answer says what was done:
 *   done        the actions carried out
 *   settled     files two edits settled: [{ path, how }] (`merged` three ways, `keys` (settings), `tasks` (settleTasks),
 *               `newer`: the newer version is the file and `kept` names where the other is in the Trash)
 *   elsewhere   files a side had no room for: [{ path, at }] (the replica that holds it only at the other side)
 *   forks       growing files with two writers   problems    a replica put back from a backup
 *   skipped     actions refused because a file changed during the round (the next round sees it), or because the
 *               path lands outside the store's folder through a link (every round, until the link goes); such a
 *               path has `why`, and `problems` says it once for its link, however many files are at it
 *   failed      actions that failed for another reason (a path, not the round); the round went on without them
 *   held        runs whose strand failed: [{ run, path, skipped }] (the strand, and the run's later actions this round
 *               skipped so its strands keep their order)
 *   stopped     the error that ended the round early (a provider that is gone), or the first failure, or null
 *   erased      records erased in this round: [{ path, replica, seqs }] (a stale copy that still held them)
 *   arrived     strand files that took bytes from the peer: [{ path, replica }] (the replica that took them)
 * `bases` ({ get(id), put(id, bytes) }) keeps earlier versions for a later three-way merge; `now` names the round's
 * time in the Trash (one time for both sides, so both name a kept version alike).
 * `scope(path)` limits the round to part of the folder; `holds(path)` is what both replicas hold (`replicaHolds`, or a
 * working tree's `treeHolds`); `emptied` names a replica that a person emptied on purpose;
 * `refrain(act)` → true: an action the other side refused as it stands, which this round does not send again unchanged
 * (the runner's backoff of a refused append); it is `refrained`, and the rest of the round goes on.
 * `defer(act)` → ms, or 0: a strand's growth this round leaves to a later one, the ms it waits (the runner's pace of a
 * strand's appends); the rest of its run waits with it, so its strands keep their order. `deferred` names them.
 * `before(actions)` runs once the plan is made and before its first action (a checkpoint of what the round replaces;
 * a throw stops the round); `hold(step)` lets a test stop the round after a step; `deadline` (epoch ms) ends it at
 * that time, with `stopped` saying how far it got (the runner's round budget); `signal` (an AbortSignal) ends it before
 * the next action, with `stopped` its reason (the runner's cancel, or its deadline over a call that never returned).
 * `planOnly` ends the round at its plan and changes no file: `planned` is { actions, a, b } (the two listings).
 * `only` ('a' or 'b') is a round that changes that side and nothing of the other (a push, a pull: docs/sync.md §
 * working state). What would change the other side is `refrained`. Two edits settle at this side alone, and the version
 * they replace is kept in this side's Trash, whichever side held it: the other side still holds its own version, and
 * a later round in the other direction replaces it as an ancestor, with no second chance to keep it. A growing file
 * with two writers needs both sides, so it waits for a round of both.
 */
export async function syncPair(a, b, { scope, holds = replicaHolds, hold, before, emptied = null, deadline = null, signal = null, bases = null, now: roundAt = Date.now(), defer = null, refrain = null, planOnly = false, only = null } = {}) {
    const side = { a, b }, far = s => (s === 'a' ? 'b' : 'a'), sides = only ? [only] : ['a', 'b'];
    const report = { done: [], settled: [], elsewhere: [], forks: [], skipped: [], failed: [], held: [], stopped: null, restored: {}, problems: [], erased: [], arrived: [], deferred: [], refrained: [] };
    const arrive = (s, path) => { if (strandFile(path)) report.arrived.push({ path, replica: side[s].id }); };
    let la, lb;
    try {
        [la, lb] = [await a.listing({ emptied: emptied === a.id, deadline, scope }), await b.listing({ emptied: emptied === b.id, deadline, scope })];
    }
    catch (e) {
        return { ...report, stopped: e.message };
    }
    // A working tree: an ignore file that only the other copy holds yet (a first round, a rule added there) rules on
    // this round too, so what it names is never pulled before it lands (docs/sync.md § the ignore file). Its folder's
    // rules come before a deeper folder's, as a walk meets them.
    if (holds.add) {
        const ignorePaths = new Set(), suffix = '/' + holds.file;
        for (const entries of [la.entries, lb.entries])
            for (const p in entries)
                if ((p === holds.file || p.endsWith(suffix)) && !holds.loaded(p))
                    ignorePaths.add(p);
        const files = [...ignorePaths].sort((x, y) => x.split('/').length - y.split('/').length);
        try {
            for (const p of files) {
                // A journal names a file outside the round's scope without looking at it, so the file may be gone
                // (its folder moved away): then the other side's copy rules, and with none there, nothing does.
                for (const s of ['a', 'b'].filter(s => (s === 'a' ? la : lb).entries[p]?.id)) {
                    const text = await side[s].read(p).catch(e => { if (e?.code === 'ENOENT') return null; throw e; });
                    if (text === null)
                        continue;
                    holds.add(p.split('/').slice(0, -1).join('/'), new TextDecoder().decode(text));
                    break;
                }
            }
        }
        catch (e) {
            return { ...report, stopped: `${holds.file}: ${e.message}` };
        }
    }
    const at = { a: la.entries, b: lb.entries };
    const { actions, problems } = planSync(la.entries, lb.entries, { ids: { a: a.id, b: b.id }, scope, holds });
    Object.assign(report, { restored: { [a.id]: la.restored, [b.id]: lb.restored }, problems });
    if (planOnly)
        return { ...report, planned: { actions, a: la.entries, b: lb.entries } };
    const reachesOnly = act => (act.do === 'copy' || act.do === 'grow' ? far(act.from) === only : act.do === 'remove' ? act.at === only : act.do !== 'fork');
    const leftForBoth = path => { report.refrained.push({ do: 'fork', path }); return 'elsewhere'; };
    // The bytes read must be the version the listing named: a file that changed during the round waits for the next one.
    const exact = async (path, bytes, id) => {
        const now = await versionOf(bytes);
        if (now !== id)
            throw new ChangedElsewhere(path, now, id);
        return bytes;
    };
    // What each side's journal holds for a path now: the listing's entry, or the one this round wrote.
    // When there are no planned actions, copy on write only if an erasure rewrites a strand.
    const now = actions.length ? { a: { ...la.entries }, b: { ...lb.entries } } : { a: la.entries, b: lb.entries };
    let nowCloned = actions.length > 0;
    const setNow = (s, path, entry) => {
        if (!nowCloned) {
            now.a = { ...now.a };
            now.b = { ...now.b };
            nowCloned = true;
        }
        now[s][path] = entry;
    };
    const text = new TextDecoder(), bytesOfText = t => new TextEncoder().encode(t);
    const jsonLines = t => t.split('\n').filter(Boolean).map(l => { try {
        return JSON.parse(l);
    }
    catch {
        return null;
    } }).filter(Boolean);
    /** The erase commands of one run that a side holds now (its `erasures@…` strands): { <strand folder>: Set<seq> }. */
    const erasuresAt = async (s, run) => {
        const records = [];
        for (const path of new Set([...Object.keys(at.a), ...Object.keys(at.b)])) {
            const f = strandFile(path);
            if (f?.run !== run || f.stream !== ERASURES.id)
                continue;
            try {
                records.push(...jsonLines(text.decode(await side[s].read(path))));
            }
            catch { /* not at this side (yet) */ }
        }
        return erasuresOf(records).allowed;
    };
    /**
     * A strand at one side takes `after`, which is `before` with lines made markers and then any growth. A side that
     * makes the markers itself (the account door) is told which lines, so a strand of any size moves no bytes but its
     * growth. Only the last request carries the entry, which names the file after it, as a tail in parts does.
     */
    const rewrite = async (s, path, before, after, { expect, entry }) => {
        if (!side[s].mark)
            return side[s].write(path, bytesOfText(after), { expect, entry });
        const { steps, growth } = markSteps(before, after);
        let version = expect, size = bytesOfText(before).length;
        for (const [i, step] of steps.entries()) {
            const bytes = bytesOfText(step.text), last = !growth && i === steps.length - 1, next = last ? entry.id : await versionOf(bytes);
            await side[s].mark(path, step.lines, { expect: version, version: next, ...(last ? { entry } : {}) });
            version = next;
            size = bytes.length;
        }
        if (growth)
            await side[s].append(path, bytesOfText(growth), { expectSize: size, entry });
    };
    /** Reads begun ahead of their copy (`readAhead`), by side, path and version: the copy takes its bytes from here. */
    const ahead = new Map(), aheadKey = (from, path, entry) => `${from}\0${path}\0${entry.id}`;
    /** The file at one side as the listing named it (`entry`): its bytes, checked, or for a large file its parts. */
    const bodyOf = async (from, path, entry) => {
        if (entry.size > TRANSFER_PART)
            return partsOf(side[from], path, 0, entry.size, sha256Parts(), entry.id);
        const key = aheadKey(from, path, entry), begun = ahead.get(key);
        ahead.delete(key);
        return exact(path, await (begun?.read ?? side[from].read(path)), entry.id);
    };
    /**
     * A copy from a side over the network waits a whole request for each file (about 0.6 s to the Drive), so a round
     * of many small files ended at its deadline far short of its plan (2026-11-23: org-commandagi's 65,000 pulled
     * files moved about 400 a round and no round completed for two hours). The next copies' reads are begun while one
     * lands: only the reads overlap, and every write still lands in the plan's order. A read whose copy does not come
     * (its run held, the round ended) is dropped.
     */
    const readAhead = (at_i, list) => {
        for (const [key, begun] of ahead)
            if (begun.at < at_i)
                ahead.delete(key);
        for (let j = at_i; j < list.length && j < at_i + READ_AHEAD * 4 && ahead.size < READ_AHEAD; j++) {
            const act = list[j];
            if (act.do !== 'copy' || !side[act.from]?.remote || !(act.entry?.size <= READ_AHEAD_BYTES))
                continue;
            const key = aheadKey(act.from, act.path, act.entry);
            if (ahead.has(key))
                continue;
            const read = side[act.from].read(act.path);
            read.catch(() => { });
            ahead.set(key, { read, at: j });
        }
    };
    /** Keep a version for a later merge: a text file small enough, when the round has a store of bases. */
    const remember = async (path, bytes, id) => {
        if (bases && !isGrowing(path) && bytes && !isParted(bytes) && bytes.length <= BASE_MAX)
            await bases.put(id, bytesOf(bytes)).catch?.(() => { });
    };
    const copy = async (path, from, expect, entry) => {
        const body = await bodyOf(from, path, entry);
        try {
            await side[far(from)].write(path, body, { expect, entry });
        }
        catch (e) {
            if (!noRoom(e))
                throw e;
            // No room at that side: the file stays where it is, and that side opens it from there.
            report.elsewhere.push({ path, at: side[far(from)].id });
            return 'elsewhere';
        }
        now[far(from)][path] = entry;
        arrive(far(from), path);
        await remember(path, body, entry.id);
    };
    /**
     * Two copies of one strand that are not byte for byte a prefix of each other. They may still be one strand: an
     * erased record is a marker in one copy and a line in the other. → true when it was that and both sides now stand
     * as the rule says (sync.js reconcileStrand); false when it is a fork. A conflict copy of a strand's records is a
     * copy of the same records: it reconciles the same way, so an erasure reaches it and does not fork it again.
     */
    const strand = async path => {
        const f = strandFile(path), copy = !f && strandCopyFile(path), x = at.a[path], y = at.b[path];
        if (!(f ?? copy) || !x || !y || x.id === null || y.id === null)
            return false;
        const held = { a: text.decode(await exact(path, await a.read(path), x.id)), b: text.decode(await exact(path, await b.read(path), y.id)) };
        // What each side holds the command for, now: the erase commands moved first in this round (sync.js planSync).
        const allowed = { a: (await erasuresAt('a', (f ?? copy).run))[(f ?? copy).folder] ?? new Set(), b: (await erasuresAt('b', (f ?? copy).run))[(f ?? copy).folder] ?? new Set() };
        const r = await reconcileStrand(held.a, held.b, allowed);
        if (r.fork)
            return false;
        // The plan guessed "its own strand is longer at its peer" from sizes; a marker is shorter than its line. Count lines.
        const writer = !copy ? (a.id === f.replica ? 'a' : b.id === f.replica ? 'b' : null) : null, behind = writer && r.lines[writer] < r.lines[far(writer)];
        report.problems = report.problems.filter(q => q.path !== path);
        if (behind)
            report.problems.push({ path, replica: side[writer].id, message: 'this replica\'s own strand is longer at its peer: it was put back from a backup' });
        if (r.unrecorded.length)
            report.problems.push({ path, violation: true, message: `seq ${r.unrecorded.join(', ')}: erased in one copy with no recorded erase command; the other copy keeps its line` });
        if (r.a === null && r.b === null)
            return true;
        const after = { a: r.a ?? held.a, b: r.b ?? held.b }, was = { a: x, b: y };
        for (const s of ['a', 'b']) {
            // The two copies may still differ (one side has no command yet): each side's version says what it holds.
            const bytes = bytesOfText(after[s]), id = await versionOf(bytes);
            if (r[s] === null && after.a !== after.b)
                continue;
            const entry = await mergedEntry(x, y, id, bytes.length);
            if (r[s] === null)
                await side[s].note(path, entry);
            // More lines and nothing erased: the file grows at its end, as every strand does.
            else if (side[s].append && after[s].startsWith(held[s]))
                await side[s].append(path, bytesOfText(after[s].slice(held[s].length)), { expectSize: was[s].size, entry });
            else
                await rewrite(s, path, held[s], after[s], { expect: was[s].id, entry });
            now[s][path] = entry;
            if (r[s] !== null)
                arrive(s, path);
            if (r.erased[s].length)
                report.erased.push({ path, replica: side[s].id, seqs: r.erased[s] });
        }
        return true;
    };
    const fork = async planned => {
        if (await strand(planned.path))
            return;
        // A door that keeps growth refuses to give up its bytes, so the fork stands on them and the other side's version
        // is the copy. The plan cannot say this: it knows versions, not who holds a door.
        const refuses = s => side[s].keepsGrowth?.(planned.path), act = refuses(far(planned.keep)) && !refuses(planned.keep) ? forkOf(planned.path, at.a[planned.path], at.b[planned.path], far(planned.keep)) : planned;
        // Only a strand's records keep a conflict copy beside them: an erasure reaches it, and two writers' records are
        // both evidence (rule 2). Any other growing file (a data.bin, a media file, a run's members) settles as any
        // file does: one version is the file and the other goes to the Trash of both drives (§ sync is invisible).
        // 2026-11-25: a regenerated example's data.bin forked on every round, the Drive's older bytes came back over the
        // folder's newer ones, and a `data.conflict-<id>.bin` landed beside each.
        if (!strandFile(act.path) && !strandCopyFile(act.path)) {
            // The door's bytes stand over a rewrite the plan preferred: say so, so the writer records a new run instead.
            if (act !== planned)
                report.problems.push({ path: act.path, replica: side[far(act.keep)].id, message: `${side[act.keep].id} keeps what this recorded file holds, and a recorded file only grows (docs/sync.md rule 2): the rewrite is in the Trash; record it as a new run` });
            return replaceGrowing(act);
        }
        const kept = act.keep, lost = far(kept);
        const made = shown((await observe(undefined, { id: act.lost.id, size: act.lost.size })).entry);
        // The losing bytes are saved on both sides before anything replaces them. An earlier action of this round may
        // already have copied the conflict copy here (a peer held it): `now` says what the side holds now, `at` what
        // the listing said.
        for (const s of ['a', 'b']) {
            const have = now[s][act.copy] ?? at[s][act.copy];
            if (have?.id !== act.lost.id)
                await side[s].write(act.copy, await bodyOf(lost, act.path, act.lost), { expect: have?.id ?? null, entry: made });
        }
        await copy(act.path, kept, act.lost.id, act.entry);
        now[lost][act.path] = act.entry;
        report.forks.push({ path: act.path, copy: act.copy });
    };
    /** A growing file that is not a strand's records, settled whole: `act.keep` is the file, the other version is in the Trash. */
    const replaceGrowing = async act => {
        const kept = act.keep, lost = far(kept), where = [];
        let why = null;
        for (const s of sides)
            try {
                if (side[s].keep)
                    where.push(`${side[s].id}:${await side[s].keep(act.path, await bodyOf(lost, act.path, act.lost), { id: act.lost.id, now: roundAt })}`);
            }
            catch (e) {
                why = e;
            }
        if (!where.length)
            throw Object.assign(Error(`${act.path}: neither drive could keep the version it replaced${why ? ` (${why.message})` : ''}`), { code: 'unkept' });
        await copy(act.path, kept, act.lost.id, act.entry);
        now[lost][act.path] = act.entry;
        report.settled.push({ path: act.path, how: 'newer', kept: where });
    };
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    const textOf = bytes => { try {
        return utf8.decode(bytes);
    }
    catch {
        return null;
    } };
    /**
     * Both sides take `bytes` as one version with both parents. A version that the settled file replaced whole and that
     * is in no other file (`lost`: [{ s, bytes, entry }]) goes to the Trash of both drives first: a side whose Trash
     * refuses it is fine while the other keeps it; none: the path waits for the next round, and nothing is replaced.
     */
    const settleAs = async (act, bytes, how, lost = []) => {
        const x = at.a[act.path], y = at.b[act.path], kept = [];
        for (const l of lost) {
            const where = [];
            let why = null;
            for (const s of sides)
                try {
                    if (side[s].keep)
                        where.push(`${side[s].id}:${await side[s].keep(act.path, l.bytes, { id: l.entry.id, now: roundAt })}`);
                }
                catch (e) {
                    // One side that keeps it is enough; the other may be full, gone or not this writer's to write.
                    why = e;
                }
            if (!where.length)
                throw Object.assign(Error(`${act.path}: neither drive could keep the version it replaced${why ? ` (${why.message})` : ''}`), { code: 'unkept' });
            kept.push(...where);
        }
        const id = await versionOf(bytes), entry = await mergedEntry(x, y, id, bytes.length);
        for (const s of sides) {
            const was = s === 'a' ? x : y;
            try {
                await (id === was.id ? side[s].note(act.path, entry) : side[s].write(act.path, bytes, { expect: was.id, entry }));
            }
            catch (e) {
                if (!noRoom(e))
                    throw e;
                report.elsewhere.push({ path: act.path, at: side[s].id });
                continue;
            }
            now[s][act.path] = entry;
        }
        await remember(act.path, bytes, id);
        report.settled.push({ path: act.path, how, ...(kept.length ? { kept } : {}) });
    };
    /** The bytes of both sides, as the listing named them. */
    const both = async path => ({ a: await exact(path, await a.read(path), at.a[path].id), b: await exact(path, await b.read(path), at.b[path].id) });
    const parses = t => { try {
        JSON.parse(t);
        return true;
    }
    catch {
        return false;
    } };
    /**
     * Two edits of one file that no format rule settles. Text whose edits do not overlap merges three ways from the
     * newest common ancestor `bases` holds (the older version's hunks first at one place, as `mergeEdits` puts what was
     * saved first). Otherwise the newer version (`act.newer`) is the file, and the older goes to the Trash.
     */
    const resolve = async (act, held = null) => {
        const x = at.a[act.path], y = at.b[act.path], bytes = held ?? await both(act.path), newer = act.newer, older = far(newer);
        const texts = { a: textOf(bytes.a), b: textOf(bytes.b) };
        if (bases && texts.a !== null && texts.b !== null)
            for (const id of commonAncestors(x, y)) {
                const base = await bases.get(id).catch(() => null), b0 = base && textOf(base);
                if (b0 === null || b0 === undefined)
                    continue;
                const out = mergeEdits(b0, texts[newer], texts[older]);
                // A JSON file whose two versions parse stays JSON: a join of lines that does not parse is an overlap.
                if (out.clean && !(/\.json$/i.test(act.path) && parses(texts.a) && parses(texts.b) && !parses(out.text)))
                    return settleAs(act, bytesOfText(out.text), 'merged');
                break;
            }
        return settleAs(act, bytes[newer], 'newer', [{ bytes: bytes[older], entry: older === 'a' ? x : y }]);
    };
    /** One file both sides changed, settled by its format's rule (`decide`, pure); when the rule cannot (`null`), as any
     *  other file (`resolve`). */
    const settleWith = async (act, how, decide) => {
        const bytes = await both(act.path), [ta, tb] = [textOf(bytes.a), textOf(bytes.b)];
        const settled = ta === null || tb === null ? null : decide(ta, tb);
        if (settled === null)
            return resolve(act, bytes);
        // A settings key with two values took the newer's: the older file as a whole is kept too.
        const whole = how === 'keys' && mergeKeys(JSON.parse(ta), JSON.parse(tb)) === null;
        const older = far(act.newer);
        return settleAs(act, bytesOfText(settled), how, whole ? [{ bytes: bytes[older], entry: at[older][act.path] }] : []);
    };
    /**
     * A replica that holds an erase command holds no copy of the record it names: every such line still there becomes
     * its marker. This is what makes an erasure reach a copy that no peer's bytes would have changed. A conflict copy
     * of a strand's records is a copy of the same records, so it is erased too: a fork must not keep what a person
     * erased.
     */
    const enforce = async (open = () => true) => {
        const runs = new Set(), needle = `${ERASURES.id}@`;
        for (const s of ['a', 'b'])
            for (const p in now[s]) {
                if (!p.includes(needle))
                    continue;
                const f = strandFile(p);
                if (f?.stream === ERASURES.id && open(f.run))
                    runs.add(f.run);
            }
        for (const run of runs)
            for (const s of sides) {
                const allowed = await erasuresAt(s, run);
                if (!Object.keys(allowed).length)
                    continue;
                for (const path in now[s]) {
                    const f = strandFile(path) ?? strandCopyFile(path);
                    if (!f || f.run !== run || (scope && !scope(path)))
                        continue;
                    const seqs = allowed[f.folder], entry = now[s][path];
                    if (!seqs || !entry || entry.id === null)
                        continue;
                    try {
                        const before = await side[s].read(path), r = await eraseIn(text.decode(before), seqs);
                        if (!r.erased.length)
                            continue;
                        const bytes = bytesOfText(r.text), next = shown((await observe(entry, { id: await versionOf(bytes), size: bytes.length })).entry);
                        await rewrite(s, path, text.decode(before), r.text, { expect: await versionOf(before), entry: next });
                        setNow(s, path, next);
                        report.erased.push({ path, replica: side[s].id, seqs: r.erased });
                    }
                    catch (e) {
                        if (!skips(e))
                            throw e;
                        report.skipped.push({ do: 'erase', path });
                    }
                }
            }
    };
    /** One problem for each link a side did not follow that a planned path is at, and one for a skip that no such link explains. */
    const tellLinks = () => {
        const tests = [[a, la], [b, lb]].map(([replica, listed]) => ({ replica, of: linkOf(listed.links ?? []), held: new Map() }));
        // No link on either side (nearly every round): no path is at one, and the walk over every path is skipped.
        const anyLink = !!(la.links?.length || lb.links?.length);
        for (const path of anyLink ? new Set([...Object.keys(at.a), ...Object.keys(at.b)]) : [])
            if (holds(path) && !neverSynced(path) && (!scope || scope(path)) && (at.a[path]?.id ?? at.b[path]?.id ?? null) !== null)
                for (const { of, held } of tests)
                    if (of(path))
                        held.set(of(path), (held.get(of(path)) ?? 0) + 1);
        for (const { replica, held } of tests)
            for (const [link, files] of [...held].sort())
                report.problems.push({ path: link, replica: replica.id, link: true, message: `${link} is a link out of this folder: sync does not follow it, and ${files} file(s) at it stay as they are until the link goes` });
        for (const { path, why } of report.skipped)
            if (why && !tests.some(t => t.of(path)))
                report.problems.push({ path, link: true, message: why });
    };
    const steps = {
        fork,
        resolve: act => resolve(act),
        copy: act => copy(act.path, act.from, act.expect, act.entry),
        async remove(act) { await side[act.at].remove(act.path, { expect: act.expect, entry: act.entry }); now[act.at][act.path] = act.entry; },
        async note(act) {
            for (const s of sides)
                if (act[s]) {
                    await side[s].note(act.path, act[s]);
                    now[s][act.path] = act[s];
                }
        },
        /**
         * A growing file takes the other side's tail. Only the tail crosses: the prefix both sides hold is hashed where
         * it is near (a folder of this computer, not a provider over the network: `remote`), in parts, and the same
         * hash goes on over the tail to the source's version. So a strand of 40 MB that grew by one line moves one
         * line, where the round once read the whole file from the cloud to check its first bytes (a host with 170 such
         * strands read about 1.5 GB a round, and its rounds ran for minutes). A source whose first bytes are not the
         * other's is a fork, and a source that changed during the round waits for the next.
         */
        async grow(act) {
            const src = side[act.from], dst = side[far(act.from)], had = at[far(act.from)][act.path];
            // The source's version descends from the other side's (or, concurrent, is the newer): it is the one that stays,
            // unless the other side's door keeps what it holds. A strand's records keep the fork rule's choice.
            const x = at.a[act.path], y = at.b[act.path], linear = ['ahead', 'behind'].includes(relate(x, y));
            const prefer = strandFile(act.path) || strandCopyFile(act.path) ? undefined : linear ? act.from : newerOf(x, y);
            const forked = async () => (only ? leftForBoth(act.path) : await strand(act.path) ? undefined : fork(forkOf(act.path, x, y, prefer)));
            const prefixOf = async (replica, hash = sha256Parts()) => {
                for await (const part of partsOf(replica, act.path, 0, act.size, hash, null, HASH_PART).parts)
                    void part;
                return hash;
            };
            // A source shorter than the other side's file (cut short, or rewritten) holds no such prefix.
            if (act.entry.size < act.size)
                return forked();
            const atDst = src.remote && !dst.remote;
            const hash = await prefixOf(atDst ? dst : src);
            if (hash.clone().hex() !== had.id) {
                if (atDst)
                    throw new ChangedElsewhere(act.path, null, had.id);
                return forked();
            }
            // A provider with no append (an object store, a git repository) takes the whole file, read again in parts.
            if (!dst.append)
                await dst.write(act.path, await bodyOf(act.from, act.path, act.entry), { expect: had.id, entry: act.entry });
            else
                try {
                    // Up to the size the listing named: a source that grew since then still gives the version listed.
                    await dst.append(act.path, partsOf(src, act.path, act.size, act.entry.size, hash, act.entry.id), { expectSize: act.size, entry: act.entry });
                }
                catch (e) {
                    // The source is not this prefix and its tail: its own first bytes say whether it is a fork.
                    if (atDst && changedElsewhere(e) && (await prefixOf(src)).hex() !== had.id)
                        return forked();
                    throw e;
                }
            now[far(act.from)][act.path] = act.entry;
            arrive(far(act.from), act.path);
        },
        merge: act => settleWith(act, 'keys', (x, y) => {
            try {
                const merged = mergeKeys(JSON.parse(x), JSON.parse(y), { prefer: act.newer });
                return merged === null ? null : JSON.stringify(merged, null, 2) + '\n';
            }
            catch {
                return null;
            }
        }),
        settle: act => settleWith(act, 'tasks', settleTasks),
    };
    if (before && actions.length)
        try {
            await before(actions);
        }
        catch (e) {
            return { ...report, stopped: e.message };
        }
    try {
        await run();
    }
    finally {
        // One commit for each round at a repository replica, also when the round stopped part way: each write is whole.
        for (const s of ['a', 'b'])
            if (side[s].commit)
                try {
                    await side[s].commit({ peer: side[far(s)].id, done: report.done.length });
                }
                catch (e) {
                    report.stopped ??= e.message;
                }
    }
    tellLinks();
    return report;
    async function run() {
        // An action that fails is one path, not the pair: a document whose write failed (a store that answers 500 under
        // load) must not stop the round at that path on every round, which is a pair that never finishes anything
        // again. The round goes on with the other paths; `MAX_FAILURES` failures in a row say the provider itself is
        // gone, and end it. Failed in words: `report.failed`, and `stopped` names the first.
        // A run's strands move in one order: a strand that failed may be an erase command, and the marker it allows
        // must never land before it (docs/sync.md § the right to erase). So a strand's failure holds the rest of its
        // own run in this round, and only that run: the next round tries it again, and every other path goes on.
        let failures = 0, first = null, ended = false;
        const holding = new Map(), runOf = path => (strandFile(path) ?? strandCopyFile(path))?.run;
        /** One action, its failure kept to its path. */
        const attempt = async act => {
            try {
                if (hold && await hold(act) === false)
                    throw Error('the round was stopped');
                if (await steps[act.do](act) !== 'elsewhere')
                    report.done.push({ do: act.do, path: act.path });
                failures = 0;
            }
            catch (e) {
                failed(act, e);
            }
        };
        const failed = (act, e) => {
            if (skips(e)) {
                // An append the other side refused as it stands (412: the file is not the size or bytes the listing
                // named) says so, with the size it was sent from, so the runner does not send it again unchanged.
                const refused = act.do === 'grow' && e.expectedSize !== undefined ? { refused: true, from: act.from, size: act.size, message: e.message } : {};
                report.skipped.push({ do: act.do, path: act.path, ...(e.code === 'outside' ? { why: e.message } : {}), ...refused });
                return;
            }
            // No room for a growing file's tail: it stays at the other side, as a whole file would.
            if (noRoom(e)) {
                report.elsewhere.push({ path: act.path });
                return;
            }
            report.failed.push({ do: act.do, path: act.path, message: e.message });
            first ??= e.message;
            if (runOf(act.path) !== undefined && !holding.has(runOf(act.path))) {
                const held = { run: runOf(act.path), path: act.path, skipped: [] };
                holding.set(held.run, held);
                report.held.push(held);
            }
            if (++failures >= MAX_FAILURES)
                ended = true;
        };
        // Small files to a side that takes many in a request go together. They are plain files, so they need no place
        // in the plan's order: strands, removals and settled files keep theirs.
        const writers = {};
        for (const s of sides)
            if (side[s].writeMany)
                writers[s] = batchWriter(side[s], {
                    single: ({ act }) => (ended ? undefined : attempt(act)),
                    async sent({ act, bytes }, state) {
                        if (state === 'changed')
                            return void report.skipped.push({ do: act.do, path: act.path });
                        const to = far(act.from);
                        now[to][act.path] = act.entry;
                        await remember(act.path, bytes, act.entry.id);
                        report.done.push({ do: act.do, path: act.path });
                        failures = 0;
                    },
                });
        for (const [i, act] of actions.entries()) {
            if (ended)
                break;
            readAhead(i, actions);
            // A round ends at its deadline: what a provider cannot finish in time is the next round's, said loudly here
            // (the runner's `roundBudgetMs`). The plan's order is kept, so nothing lands out of order.
            if (deadline !== null && Date.now() > deadline) {
                report.stopped = `the round passed its deadline after ${report.done.length} of ${actions.length} action(s)`;
                break;
            }
            if (signal?.aborted) {
                report.stopped = signal.reason?.message ?? String(signal.reason);
                break;
            }
            const held = holding.get(runOf(act.path));
            if (held) {
                held.skipped.push(act.path);
                continue;
            }
            if ((only && !reachesOnly(act)) || refrain?.(act)) {
                report.refrained.push({ do: act.do, path: act.path });
                continue;
            }
            // A strand's growth that waits for its pace (`defer`): a later round sends all of it as one append, and the
            // rest of its run waits too, as for a strand that failed, so a marker never lands before its command.
            const wait = act.do === 'grow' && defer ? defer(act) : 0;
            if (wait > 0) {
                report.deferred.push({ path: act.path, wait });
                if (runOf(act.path) !== undefined && !holding.has(runOf(act.path)))
                    holding.set(runOf(act.path), { run: runOf(act.path), path: act.path, skipped: [] });
                continue;
            }
            const writer = act.do === 'copy' && !hold ? writers[far(act.from)] : null;
            if (writer && await side[far(act.from)].takes(act.path, act.entry.size))
                try {
                    const bytes = await bodyOf(act.from, act.path, act.entry);
                    await writer.add({ act, path: act.path, bytes, expect: act.expect, entry: act.entry });
                }
                catch (e) {
                    failed(act, e);
                }
            else
                await attempt(act);
        }
        if (!report.stopped && !ended)
            for (const writer of Object.values(writers))
                try {
                    await writer.flush();
                }
                catch (e) {
                    report.stopped = e.message;
                }
        // The erase commands each side holds are kept there, also after a failure: a held run is left as it is.
        const stopped = report.stopped;
        if (!report.stopped && report.failed.length)
            report.stopped = first;
        if (!stopped && !ended)
            try {
                await enforce(run => !holding.has(run));
            }
            catch (e) {
                report.stopped = e.message;
            }
    }
}
