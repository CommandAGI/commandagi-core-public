/**
 * This browser's storage as a replica (docs/sync.md § the replica interface, phase S7): a folder of the drive
 * `browser://` (the origin-private file system, OPFS: `<root>/home/`), with its journal beside the drive in the same
 * storage (`<root>/sync/home.json`), never in it. A page that lists or opens the drive never sees the journal.
 *
 * The check of a version and the write are one step for every tab of this origin: they run under the same Web Lock as
 * the drive's own writes (files.js `serialized`, the lock of the folder and path), so an editor's save and a round
 * never interleave. Another program cannot write a browser's storage.
 *
 * What it cannot do. The browser can refuse a write when the origin's quota is full: the write is undone (`code:
 * 'quota'`), and the round leaves that file at the cloud only, where the page opens it (sync.js `noRoom`). The browser
 * can also clear the whole origin when the disk is short, unless it agreed to keep it (`keepStorage`); a pair with the
 * cloud makes that a cache cleared, never a file lost: the cloud's copy is the file. A browser runs no round while no
 * page of the origin is open.
 */
import { replicaOf, folderJournal, isParted } from './sync.js';
import { replicaHolds } from '../../domain/world/sync.js';
import { versionOf, ChangedElsewhere, grewElsewhere, serialized, safeRelativePath } from './files.js';

/** The folder of the origin's storage that holds the journals, beside the drive `home`. */
export const JOURNALS = 'sync';
const missing = e => e?.name === 'NotFoundError' || e?.name === 'TypeMismatchError';
const MB = n => `${Math.round(n / 1e6)} MB`;

/** A write the browser refused for the origin's quota, said with how full the storage is. */
async function quotaError(path, storage = globalThis.navigator?.storage) {
    const { usage, quota } = await storage?.estimate?.().catch(() => ({})) ?? {};
    const full = usage !== undefined && quota ? ` (${MB(usage)} of ${MB(quota)} used)` : '';
    return Object.assign(Error(`this browser's storage is full${full}: ${path} was not written`), { code: 'quota' });
}
const quota = e => e?.name === 'QuotaExceededError';
/**
 * Whether a refused write was the quota's. Chromium may report a full origin as an AbortError ("Failed to write data
 * to data pipe") instead of QuotaExceededError, so a write that fails while less room is left than its bytes need is
 * the quota's too.
 */
async function refusedForQuota(e, bytes, storage, before) {
    if (quota(e))
        return true;
    if (e?.name !== 'AbortError' || !Number.isFinite(bytes))
        return false;
    // The room the write had when it began: after the browser undoes a refused write, its space may already be free.
    const { usage, quota: room } = before ?? await storage?.estimate?.().catch(() => ({})) ?? {};
    return usage !== undefined && room !== undefined && room - usage < bytes;
}
/** Writes of this many bytes or more read the origin's room first, so a refusal can be told from a broken pipe. */
const ROOM_FIRST = 256 * 1024;

/** A directory handle at `rel` below `dir` (`create`: make what is missing), or null when it is not there. */
async function dirAt(dir, rel, create = false) {
    let h = dir;
    for (const part of rel.split('/').filter(Boolean))
        try {
            h = await h.getDirectoryHandle(part, { create });
        }
        catch (e) {
            if (missing(e))
                return null;
            throw e;
        }
    return h;
}
/**
 * A folder of the origin's storage as a store. `drive` is the drive's directory (OPFS `home`), `folder` the folder in
 * it; `lockScope` names the drive's locks (BrowserSource's `opfs:home`).
 */
export function browserStore(drive, folder = '', { lockScope = 'opfs:home', storage = globalThis.navigator?.storage } = {}) {
    const owner = { lockScope }, inDrive = rel => (folder ? `${folder}/${rel}` : rel);
    const hashed = new Map(); // path → { mark, id }: a file is hashed again only when its size or time changed
    const fileAt = async (rel, create = false) => {
        const parts = safeRelativePath(inDrive(rel)).split('/'), name = parts.pop(), dir = await dirAt(drive, parts.join('/'), create);
        if (!dir)
            return null;
        try {
            return await dir.getFileHandle(name, { create });
        }
        catch (e) {
            if (missing(e))
                return null;
            throw e;
        }
    };
    const versionAt = async rel => {
        const handle = await fileAt(rel);
        return handle ? versionOf(await (await handle.getFile()).arrayBuffer()) : null;
    };
    // The bytes of a body to a writable: in parts as they come, or at once.
    const put = async (writable, body) => {
        if (isParted(body))
            for await (const part of body.parts)
                await writable.write(part);
        else
            await writable.write(body);
    };
    const writing = async (rel, writable, body) => {
        const bytes = body?.size ?? body?.byteLength;
        const before = bytes >= ROOM_FIRST ? await storage?.estimate?.().catch(() => null) : null;
        try {
            await put(writable, body);
            await writable.close();
        }
        catch (e) {
            await writable.abort?.().catch(() => { });
            if (await refusedForQuota(e, bytes, storage, before))
                throw await quotaError(inDrive(rel), storage);
            // A refusal that is not the quota's says the numbers it was judged by (never the file's bytes).
            throw before && e?.name === 'AbortError' ? Object.assign(Error(`${e.name}: ${e.message} (${bytes} bytes; before it: ${before.usage} of ${before.quota} used)`), { cause: e }) : e;
        }
    };
    return {
        canVanish: true,
        async list() {
            const root = await dirAt(drive, folder);
            const out = [];
            const walk = async (dir, rel) => {
                for await (const [name, item] of dir.entries()) {
                    const child = rel ? `${rel}/${name}` : name;
                    if (item.kind === 'directory') {
                        if (replicaHolds(`${child}/settings.json`))
                            await walk(item, child);
                    }
                    else if (replicaHolds(child)) {
                        const file = await item.getFile(), mark = `${file.size}:${file.lastModified}`, kept = hashed.get(child);
                        const id = kept?.mark === mark ? kept.id : await versionOf(await file.arrayBuffer());
                        hashed.set(child, { mark, id });
                        out.push({ path: child, id, size: file.size, mtime: file.lastModified });
                    }
                }
            };
            if (root)
                await walk(root, '');
            return out;
        },
        async read(rel, { from = 0, to } = {}) {
            const handle = await fileAt(rel);
            if (!handle)
                throw Error(`${rel} is not here`);
            const file = await handle.getFile();
            return new Uint8Array(await file.slice(from, to ?? file.size).arrayBuffer());
        },
        write: (rel, body, { expect }) => serialized(owner, inDrive(rel), async () => {
            const now = await versionAt(rel);
            if (now !== expect)
                throw new ChangedElsewhere(rel, now, expect);
            const handle = await fileAt(rel, true);
            try {
                await writing(rel, await handle.createWritable(), body);
            }
            catch (e) {
                // A file this write made is not left behind empty.
                if (expect === null) {
                    const parts = safeRelativePath(inDrive(rel)).split('/'), name = parts.pop();
                    await (await dirAt(drive, parts.join('/')))?.removeEntry(name).catch(() => { });
                }
                throw e;
            }
            return { mtime: (await handle.getFile()).lastModified };
        }),
        append: (rel, body, { expectSize }) => serialized(owner, inDrive(rel), async () => {
            const handle = await fileAt(rel, true), size = (await handle.getFile()).size;
            if (size !== expectSize)
                throw grewElsewhere(rel, size, expectSize);
            const writable = await handle.createWritable({ keepExistingData: true });
            await writable.seek(size);
            await writing(rel, writable, body);
            return { mtime: (await handle.getFile()).lastModified };
        }),
        remove: (rel, { expect }) => serialized(owner, inDrive(rel), async () => {
            const now = await versionAt(rel);
            if (now !== expect)
                throw new ChangedElsewhere(rel, now, expect);
            const parts = safeRelativePath(inDrive(rel)).split('/'), name = parts.pop();
            await (await dirAt(drive, parts.join('/'))).removeEntry(name);
        }),
    };
}

/** The journal of a drive of the origin's storage: one JSON file in `<root>/sync/`, beside the drive. */
export function browserJournal(root, name = 'home', { lockScope = 'opfs:home', storage = globalThis.navigator?.storage } = {}) {
    const file = `${name}.json`;
    return {
        async load() {
            const dir = await dirAt(root, JOURNALS);
            try {
                return dir ? JSON.parse(await (await (await dir.getFileHandle(file)).getFile()).text()) : null;
            }
            catch {
                return null;
            }
        },
        async save(entries) {
            const writable = await (await (await dirAt(root, JOURNALS, true)).getFileHandle(file, { create: true })).createWritable();
            try {
                await writable.write(JSON.stringify(entries));
                await writable.close();
            }
            catch (e) {
                await writable.abort?.().catch(() => { });
                throw quota(e) ? await quotaError(`the journal of ${lockScope}`, storage) : e;
            }
        },
    };
}

/**
 * A folder of the drive `browser://` as a replica. `root` is the origin's storage (navigator.storage.getDirectory()),
 * `id` this browser's replica id (`browser-<8 hex>`, workbench/replica.js), `folder` the folder in the drive.
 */
export async function browserReplica({ id, root, folder = '', drive = 'home', storage = globalThis.navigator?.storage }) {
    const lockScope = `opfs:${drive}`, dir = await root.getDirectoryHandle(drive, { create: true });
    const whole = browserJournal(root, drive, { lockScope, storage });
    const journal = folderJournal(whole, folder, fn => serialized({ lockScope: `${lockScope}:journal` }, '', fn));
    return replicaOf(id, browserStore(dir, folder, { lockScope, storage }), journal, { trash: browserStore(dir, '', { lockScope, storage }), under: folder });
}

/**
 * Ask the browser to keep this origin's storage when the disk is short (navigator.storage.persist). → { persisted }:
 * false when the browser said no or cannot keep it; the files can then be cleared without a word.
 */
export async function keepStorage(storage = globalThis.navigator?.storage) {
    if (await storage?.persisted?.().catch(() => false))
        return { persisted: true };
    return { persisted: !!(await storage?.persist?.().catch(() => false)) };
}
