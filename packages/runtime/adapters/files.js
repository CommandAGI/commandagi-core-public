/**
 * File sources (drives, docs/addresses.md): where panes read and write files. Each source is one DRIVE and its `id` is
 * the drive's address — `local://<host>/<mount>`, `cloud://home/<account>`, `browser://`,
 * `share://<token>`, `folder://<name>`, `picked://<n>` — so a file's address is `address(source.id, path)`. Every
 * source has the same shape:
 *
 *   list(path) → entries          read(path) → { name, path, bytes, mime, version }
 *   write(path, bytes, { expect }) → { version }          (absent on a read-only source)
 *   append(path, bytes, { expectSize? }) → { size }       grow a file in place (a recording)
 *   remove(path, { expect? })     rename(from, to)       (one file; never replaces)
 *   removeFolder(path)                                   (a folder and everything under it; where the source has it)
 *   folders === true                                     (a plain property: the source makes and moves folders)
 *   makeFolder(path)                                     (an empty folder, a real directory; 409 when anything is there)
 *
 * A source with `folders` also moves a folder with `rename(from, to)`: everything under it goes with it in one step,
 * or nothing changed. It refuses with an error that carries a numeric `status`: 409 when `to` is taken, 400 when `to`
 * is `from` or inside it, and the source's own refusal where the caller may not write either path. A delete of a
 * folder is that rename into `Trash/<when>/<its path>` (appkit/workbench/trash.js), and a restore is the rename back.
 * A source without `folders` moves files only. HostSource and DesktopSource have it, and a ScopedSource over one of
 * them. DirectorySource and BrowserSource do not: the File System Access API moves no folder of a picked folder in
 * one step, and a copy followed by a recursive removal has no check of what it removes, so a file another program
 * wrote into the folder meanwhile would go with it.
 *
 * A file's **version** is the SHA-256 of its bytes (hex). Every write names the version it replaces — `expect: <the
 * version read>` — or `expect: null` for a file that must not exist yet. When the file on disk is not that version the
 * write is refused with a ChangedElsewhere error (the host answers HTTP 412, "changed elsewhere") and nothing is
 * written: an agent, another pane or another program changed it since it was read, and the writer decides what to do
 * (the workbench asks the person, editors/save.js). There is no unconditional write. Old commandagi's
 * `writeDocumentVersion` (If-Match → 412) is the model.
 *
 * An append's version is the file's **size**: `expectSize` names the size the writer last left (0 for a file it
 * creates), and the append is refused (ChangedElsewhere, `size` = the size now) when the file is another size — a
 * second writer grew or cut it. The answer is the size after the append, the next append's expectation. An append
 * without `expectSize` (a writer continuing a file it did not start: a rejoin) is growth only and learns the size from
 * the answer.
 *
 * In a browser folder (DirectorySource, BrowserSource) the check and the write are one step for every tab of this
 * origin: they run under a Web Lock named for the folder and path (`navigator.locks`), falling back to this page's own
 * queue where the browser has no Web Locks. Another program writing the folder is not excluded (the file system
 * access API has no compare-and-set).
 */
import { refusedError } from '../../domain/world/errors.js';
import { readRetrying } from '../../domain/world/read-retry.js';
import { sharePath, PLAYABLE } from '../../domain/world/shares.js';
import { address, SHIPPED_DRIVE } from '../../domain/world/addresses.js';
import { marketLanguage, tailOf } from '../../domain/world/market-code.js';
import { openLive, changedHere } from './live-session.js';
import { closesWithPage, shown, releasedWhenHidden } from './visibility.js';
import { createPrefixGuard, GUARD_MAX } from './prefix-guard.js';
export { READ_RETRY_DELAYS, readRetrying } from '../../domain/world/read-retry.js';
/** The page's own fetch for reads (`readRetrying`). */
const readFetch = readRetrying((...a) => fetch(...a));
const LIMIT = 32 * 1024 * 1024;
/** Sound files the audio view streams by address when they are past LIMIT (editors/audio.js). */
const STREAMED_AUDIO = /\.(wav|mp3|ogg|m4a|flac)$/i;
/**
 * Video files a player streams by address when they are past WHOLE_MAX, the most the host answers whole
 * (local-host/server.mjs): a rendered cut is often larger, and its parts are always served. Under it a video is read
 * whole, as the video editor imports it.
 */
const STREAMED_VIDEO = /\.(mp4|m4v|webm|mov)$/i;
const WHOLE_MAX = 64 * 1024 * 1024;
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
/** A body in parts ({ size, parts }: adapters/sync.js), as a sync round moves a large file. */
const inParts = b => !!b && typeof b === 'object' && !ArrayBuffer.isView(b) && !(b instanceof ArrayBuffer) && typeof b.parts?.[Symbol.asyncIterator] === 'function';
async function* slices(data, size) { for (let at = 0; at < data.byteLength; at += size) yield data.subarray(at, Math.min(data.byteLength, at + size)); }
const asBytes = b => b instanceof Uint8Array ? b : ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b ?? new ArrayBuffer(0));
/** A file's version: the SHA-256 of its bytes, hex. */
export async function versionOf(bytes) { return hex(await globalThis.crypto.subtle.digest('SHA-256', asBytes(bytes))); }
export const VERSION = /^[0-9a-f]{64}$/;
/** The write was refused: the file is not the version the writer expected. `current` is its version now (null: absent). */
export class ChangedElsewhere extends Error {
    constructor(path, current, expected) {
        super(`${path} changed elsewhere since it was read [412 changed-elsewhere current=${current ?? 'none'}]`);
        this.name = 'ChangedElsewhere';
        this.status = 412;
        this.code = 'changed_elsewhere';
        this.path = path;
        this.current = current ?? null;
        this.expected = expected ?? null;
    }
}
/** { path, current } when `e` is a changed-elsewhere refusal from any source (also across IPC, by its message), else null. */
export function changedElsewhere(e) {
    if (!e)
        return null;
    if (e.code === 'changed_elsewhere' || e.status === 412)
        return { path: e.path ?? null, current: e.current ?? null };
    const m = /\[412 changed-elsewhere current=([0-9a-f]{64}|none)\]/.exec(String(e.message ?? e));
    return m ? { path: null, current: m[1] === 'none' ? null : m[1] } : null;
}
/** The expectation a write carries: a version, or null for "must not exist". Anything else is a programming error. */
export function expectation(opts, path) {
    const expect = opts?.expect;
    if (expect === null || (typeof expect === 'string' && VERSION.test(expect)))
        return expect;
    throw Error(`writing ${path}: a write names the version it replaces ({ expect: version }) or { expect: null } for a new file`);
}
/** An append was refused: the file is not the size the writer expected. `size` is its size now. */
export function grewElsewhere(path, size, expected) {
    const e = new ChangedElsewhere(path, null, null);
    e.message = `${path} grew or changed elsewhere since it was last appended [412 changed-elsewhere size=${size} expected=${expected}]`;
    e.size = size;
    e.expectedSize = expected;
    return e;
}
/** The size an append names (a non-negative integer), or undefined for growth only. */
export function expectedSize(opts, path) {
    const n = opts?.expectSize;
    if (n === undefined || n === null)
        return undefined;
    if (Number.isSafeInteger(n) && n >= 0)
        return n;
    throw Error(`appending to ${path}: expectSize is the size the file has now (a whole number of bytes)`);
}
/** Throws ChangedElsewhere unless `current` (a version or null) is what `expect` names. */
export function checkExpected(path, expect, current) {
    if ((expect ?? null) !== (current ?? null))
        throw new ChangedElsewhere(path, current, expect);
}
export function safeRelativePath(path = '') { if (typeof path !== 'string' || path.startsWith('/') || path.includes('\\') || path.includes('\0') || /^[a-z]:/i.test(path) || path.split('/').some(x => x === '..'))
    throw Error('unsafe relative path'); return path.split('/').filter(x => x && x !== '.').join('/'); }
/**
 * Whether a file is one of the recordings that only grow (AGENTS.md § files): a stream's `records.jsonl`, its
 * `data.bin`, a run's `members.jsonl`, a `<name>.market.tsx` (or `.py`, `.rs`; docs/formats.md § market file). A pane
 * that shows such a file again reads only the part that grew. Any other file may be saved whole, and a new size cannot
 * tell a save from an append, so it is read whole.
 */
export function growsOnly(path = '') {
    const name = String(path).split('/').at(-1) ?? '';
    return name === 'records.jsonl' || name === 'members.jsonl' || name === 'data.bin' || marketLanguage(name) !== null;
}
/**
 * How many bytes at the end of a recording its writer writes again when it grows: a market file's closing (its
 * records go in before it, domain/world/market-code.js), none for the others. A reader that holds the file reads
 * again from there.
 */
export function rewrittenTail(path, bytes) {
    const lang = marketLanguage(String(path).split('/').at(-1) ?? '');
    if (!lang || !bytes?.byteLength)
        return 0;
    const text = new TextDecoder().decode(bytes);
    return new TextEncoder().encode(text.slice(text.length - tailOf(text, lang))).byteLength;
}
const endsWithBytes = (bytes, tail) => tail.byteLength <= bytes.byteLength && tail.every((b, i) => bytes[bytes.byteLength - tail.byteLength + i] === b);
/**
 * The file a pane shows, read again: a recording that grew past `previous` (the file the same pane read last) is read
 * in the bytes after them — a host and the platform both serve `Range` on a file — and joined to the bytes already
 * held; anything else, and any source that cannot read a part, is read whole.
 * `entry.size` is the folder listing's size; without it, or when it says the file did not grow, the file is read whole
 * (a listing is kept for a few seconds, so a size that did not change may be a listing older than the file).
 * The answer is a file (`{ name, path, bytes, mime, version }`) with `size` and `tail` ('appended' or 'whole').
 * A save under a file read this way names the version read before it grew, and the source refuses it (412) rather
 * than replacing bytes this page never read.
 */
export async function readRecording(source, path, entry = null, previous = null) {
    const whole = async () => { const file = await source.read(path, entry); return { ...file, size: file.size ?? file.bytes.byteLength, tail: 'whole' }; };
    const had = previous?.bytes?.byteLength ?? 0;
    const size = Number.isFinite(entry?.size) ? entry.size : null;
    if (!had || !growsOnly(path) || typeof source.readBytes !== 'function' || size === null || size <= had)
        return whole();
    // A market file's writer writes its closing again after each record: what it held from there is read again.
    const held = new Uint8Array(previous.bytes), tail = rewrittenTail(path, held), from = had - tail;
    if (marketLanguage(String(path).split('/').at(-1) ?? '') && !tail)
        return whole();
    const grown = await source.readBytes(path, { from }).catch(() => null);
    // The listing may be older than the read (a folder is listed again every few seconds): a part that is not the
    // size the listing promised is not trusted. Nor is a part that does not end with the closing the file had: the
    // file was saved whole, not grown.
    if (!grown || grown.byteLength !== size - from || !endsWithBytes(grown, held.subarray(from)))
        return whole();
    const bytes = new Uint8Array(size);
    bytes.set(held.subarray(0, from), 0);
    bytes.set(grown, from);
    return { name: path.split('/').at(-1), path, bytes: bytes.buffer, mime: previous.mime ?? '', version: previous.version ?? null, size, tail: 'appended' };
}
export class DirectorySource {
    constructor(handle) { this.handle = handle; this.id = `folder://${handle.name}`; this.name = handle.name; this.lockScope = this.id; }
    async directory(path = '', create = false) { let h = this.handle; for (const part of safeRelativePath(path).split('/').filter(Boolean))
        h = await h.getDirectoryHandle(part, { create }); return h; }
    async list(path = '') { const h = await this.directory(path), out = []; for await (const [name, item] of h.entries()) {
        if (name === 'node_modules' || name === '.git')
            continue;
        out.push({ id: path ? `${path}/${name}` : name, name, kind: item.kind, path: path ? `${path}/${name}` : name });
    } return out.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'directory' ? -1 : 1); }
    async read(path) { path = safeRelativePath(path); const parts = path.split('/'), name = parts.pop(), h = await this.directory(parts.join('/')); const file = await (await h.getFileHandle(name)).getFile(); if (file.size > LIMIT)
        throw Error('viewer file limit: 32 MiB'); const bytes = await file.arrayBuffer(); return { name, bytes, mime: file.type, path, version: await versionOf(bytes) }; }
    /** Whether a file is at `path` now. */
    async exists(path) {
        path = safeRelativePath(path);
        const parts = path.split('/'), name = parts.pop();
        try {
            await (await this.directory(parts.join('/'))).getFileHandle(name);
            return true;
        }
        catch (e) {
            if (e?.name === 'NotFoundError' || e?.name === 'TypeError' || e?.name === 'TypeMismatchError')
                return false;
            throw e;
        }
    }
    /** The version of the file at `path` now, or null when there is none. */
    async versionAt(path) {
        path = safeRelativePath(path);
        const parts = path.split('/'), name = parts.pop();
        let file;
        try {
            file = await (await (await this.directory(parts.join('/'))).getFileHandle(name)).getFile();
        }
        catch (e) {
            if (e?.name === 'NotFoundError' || e?.name === 'TypeError' || e?.name === 'TypeMismatchError')
                return null;
            throw e;
        }
        return versionOf(await file.arrayBuffer());
    }
    /** Write (create or replace) one file, if it is still the version `expect` names (see the top of this module). Only
        call from an explicit user action: the first write asks the browser for readwrite permission on the directory
        the user opened. The check and the write run under one lock for every tab of this origin (see the top). */
    async write(path, bytes, opts) {
        path = safeRelativePath(path);
        const expect = expectation(opts, path);
        const h = this.handle, state = h.queryPermission ? await h.queryPermission({ mode: 'readwrite' }) : 'granted';
        if (state !== 'granted' && (!h.requestPermission || await h.requestPermission({ mode: 'readwrite' }) !== 'granted'))
            throw Error('write permission was not granted for this directory');
        return serialized(this, path, async () => {
            checkExpected(path, expect, await this.versionAt(path));
            const parts = path.split('/'), name = parts.pop(), dir = await this.directory(parts.join('/'), true);
            const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
            try {
                await writable.write(bytes);
                await writable.close();
            }
            catch (e) {
                await writable.abort?.();
                throw e;
            }
            return { version: await versionOf(bytes) };
        });
    }
    /** Ask once for readwrite on the opened directory (the same rule as write: only from an explicit action). */
    async writePermission() {
        const h = this.handle, state = h.queryPermission ? await h.queryPermission({ mode: 'readwrite' }) : 'granted';
        if (state !== 'granted' && (!h.requestPermission || await h.requestPermission({ mode: 'readwrite' }) !== 'granted'))
            throw Error('write permission was not granted for this directory');
    }
    /** Delete one file (never a folder); with `expect`, only if it is still that version. Same permission rule as write. */
    async remove(path, { expect } = {}) {
        path = safeRelativePath(path);
        await this.writePermission();
        const parts = path.split('/'), name = parts.pop(), dir = await this.directory(parts.join('/'));
        await dir.getFileHandle(name);
        return serialized(this, path, async () => {
            if (expect !== undefined)
                checkExpected(path, expect, await this.versionAt(path));
            await dir.removeEntry(name);
        });
    }
    /**
     * Delete one folder and everything under it (never the drive's root). Same permission rule as write. Only an
     * explicit action calls this: what it removes is not in the Trash, so nothing restores it.
     */
    async removeFolder(path) {
        path = safeRelativePath(path);
        const parts = path.split('/'), name = parts.pop();
        if (!name)
            throw Error("a drive's root folder is not removed");
        await this.writePermission();
        const dir = await this.directory(parts.join('/'));
        await dir.getDirectoryHandle(name);
        return serialized(this, path, async () => {
            await dir.removeEntry(name, { recursive: true });
        });
    }
    /**
     * Rename (or move) one file. Never replaces: the destination must not exist. Uses the handle's own move where the
     * browser has it, else writes the new file and then removes the old one (the old one stays if the write fails).
     */
    async rename(from, to) {
        from = safeRelativePath(from);
        to = safeRelativePath(to);
        await this.writePermission();
        const fp = from.split('/'), fname = fp.pop(), fdir = await this.directory(fp.join('/'));
        const tp = to.split('/'), tname = tp.pop(), tdir = await this.directory(tp.join('/'), true);
        const file = await fdir.getFileHandle(fname);
        // Both paths locked, always in the same order, so two tabs renaming a→b and b→a cannot wait on each other.
        const [first, second] = [from, to].sort();
        const moved = await serialized(this, first, () => serialized(this, second, async () => {
            if (await tdir.getFileHandle(tname).then(() => true, () => false))
                throw Error(`${to} already exists`);
            if (typeof file.move === 'function')
                try {
                    await file.move(tdir, tname);
                    return true;
                }
                catch (e) {
                    if (e?.name !== 'NotSupportedError' && e?.name !== 'TypeError')
                        throw e;
                }
            return false;
        }));
        if (moved)
            return;
        // No move: copy as a new file (refused if one appeared meanwhile), then remove the old one if it is still the
        // version copied.
        const bytes = await (await file.getFile()).arrayBuffer();
        await this.write(to, bytes, { expect: null });
        await this.remove(from, { expect: await versionOf(bytes) });
    }
    /**
     * Append to (or create) one file: a recording growing in place. With `expectSize`, only if the file is that size
     * now (see the top). → { size } after the append. Same permission rule as write.
     */
    async append(path, bytes, opts) {
        path = safeRelativePath(path);
        const expect = expectedSize(opts, path), chunk = asBytes(bytes);
        await this.writePermission();
        const parts = path.split('/'), name = parts.pop(), dir = await this.directory(parts.join('/'), true);
        return serialized(this, path, async () => {
            const file = await dir.getFileHandle(name, { create: true }), size = (await file.getFile()).size;
            if (expect !== undefined && size !== expect)
                throw grewElsewhere(path, size, expect);
            const writable = await file.createWritable({ keepExistingData: true });
            try {
                await writable.seek(size);
                await writable.write(chunk);
                await writable.close();
            }
            catch (e) {
                await writable.abort?.();
                throw e;
            }
            return { size: size + chunk.byteLength };
        });
    }
}
/** A drive path in a host URL: each segment encoded, '/' kept. */
const urlPath = path => safeRelativePath(path).split('/').map(encodeURIComponent).join('/');
/**
 * One call of a drive's git (docs/namespace.md § git): `source.git(method, op, { folder, query, body })` answers the
 * operation for the folder, on this computer by the host (`/fs/git/<op>`) or in the cloud by the platform
 * (`/accounts/<id>/git/<op>`) — the same operations, the same answers and the same refusals (JSON
 * `{ error: 'git', detail, paths? }`, docs/namespace.md). A refusal throws an Error with the detail in `message`, the
 * status in `status`, for files in the way or in conflict `paths`, and for a clone synced on a VM `clone: 'vm'` and
 * the clone's own state in `cloneState` (its status, last sync and the error that stopped it).
 */
async function gitAnswer(response) {
    if (response.ok)
        return response;
    const text = await response.text();
    let body = null;
    try {
        body = JSON.parse(text);
    }
    catch { /* a refusal from no door of ours (a proxy's page) is text */ }
    throw Object.assign(doorRefusal(response, body?.detail, text), { paths: Array.isArray(body?.paths) ? body.paths : [], ...(body?.clone ? { clone: body.clone } : {}), ...(body?.cloneState ? { cloneState: body.cloneState } : {}) });
}
const gitRequest = (headers, method, body) => ({ method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
/** How long a host drive keeps a folder's listing (a draw lists the same folders several times). */
const LISTING_MS = 3000;
/**
 * One drive this computer's host offers (`local://<host id>/<mount>`: its home is the mount `home`, the setting
 * `host.mounts` names the others). Reads and writes go to `/drive/<mount>/<path>`, listings to
 * `/fs/list/drive.json?mount=&path=` (packages/runtime/local-host/server.mjs). Where a mount is on this computer is the
 * host's: only the home's folder is known here (a terminal starts in a folder of it).
 */
export class HostSource {
    constructor(info, token, mount = 'home') {
        this.mount = mount;
        this.id = `local://${info.hostId}/${mount}`;
        this.name = mount === 'home' ? '~' : mount;
        this.info = info;
        this.token = token;
        this.home = mount === 'home' ? info.home : null;
        this.lockScope = this.id;
        this.listings = new Map(); // folder → its entries, until something changes
        // The versions each file was written with from this page, its last few: the folder's watch says each write too (see `followed`).
        this.written = new Map();
        // The version of each file this page last read or wrote: after a dropped watch reconnects, only a file that moved on is followed.
        this.seen = new Map();
        this.sending = new Set(); // writes not answered yet: a push may name one before its version is known
        // PUT names the version it replaces (If-Match) or that there is none (If-None-Match: *); 412 = changed elsewhere.
        this.write = async (path, bytes, opts) => {
            const sending = this.send('PUT', path, bytes, preconditions(expectation(opts, path)));
            this.sending.add(sending);
            try {
                const version = await sending;
                const p = safeRelativePath(path), mine = this.written.get(p) ?? [];
                this.written.set(p, [...mine.slice(-(OWN_VERSIONS - 1)), version]);
                this.see(p, version);
                return { version };
            }
            finally { this.sending.delete(sending); }
        };
        // POST appends; x-commandagi-expect-size names the size it expects (412 otherwise), the answer the size after.
        this.append = async (path, bytes, opts) => {
            const expect = expectedSize(opts, path);
            const r = await fetch(this.url(path), { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/octet-stream', ...(expect === undefined ? {} : { [SIZE_HEADER_EXPECT]: String(expect) }) }, body: bytes });
            this.index = null;
            const size = Number(r.headers.get(SIZE_HEADER));
            if (r.status === 412)
                throw grewElsewhere(path, Number.isFinite(size) ? size : null, expect);
            if (!r.ok)
                throw refusedError(`appending to ${path}`, r.status, await r.text(), { write: true });
            return { size: r.headers.has(SIZE_HEADER) && Number.isFinite(size) ? size : null };
        };
        // DELETE removes one file; /fs/rename moves one file and never replaces; /fs/remove-folder removes a folder and
        // everything under it (packages/runtime/local-host/server.mjs).
        this.remove = (path, { expect } = {}) => this.send('DELETE', path, undefined, expect === undefined ? {} : preconditions(expect));
        // /fs/erase erases one record of a run (local-host/erase.mjs, docs/integrity.md § erasing one record): `run` is
        // the run's folder, `stream` the strand folder (`chat@<replica>`), `why` the person's reason. The host records
        // the act before it changes a byte. → { erased: [seq], command } or { erased: [] } (a marker already).
        this.erase = async ({ run, stream, seq, why }) => {
            const r = await fetch('/fs/erase', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, run: safeRelativePath(run), stream, seq, why }) });
            this.index = null;
            const answer = await r.json().catch(() => ({}));
            if (!r.ok)
                throw Object.assign(Error(answer.error ?? `erasing ${stream} seq ${seq}: ${r.status}`), { status: r.status });
            return answer;
        };
        // /fs/rename moves one file, or one folder with everything under it (one rename on the host's disk). The host
        // refuses a taken destination (409) and a folder moved into itself (400); the error carries its status.
        this.rename = async (from, to) => {
            const r = await fetch('/fs/rename', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, from: safeRelativePath(from), to: safeRelativePath(to) }) });
            if (!r.ok)
                throw refusedError(`renaming ${from}`, r.status, await r.text(), { write: true });
            this.forgetListings();
        };
        // This drive makes and moves folders (see the top).
        this.folders = true;
        // /fs/make-folder makes one empty folder, a real directory on the host; 409 when anything is at the path.
        this.makeFolder = async path => {
            const r = await fetch('/fs/make-folder', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, path: safeRelativePath(path) }) });
            if (!r.ok)
                throw refusedError(`making the folder ${path}`, r.status, await r.text(), { write: true });
            this.forgetListings();
        };
        // Only an explicit action calls this: what it removes is not in the Trash, so nothing restores it.
        this.removeFolder = async path => {
            const r = await fetch('/fs/remove-folder', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, path: safeRelativePath(path) }) });
            this.index = null;
            if (!r.ok)
                throw refusedError(`removing ${path}`, r.status, await r.text(), { write: true });
        };
        // While the page unloads: a keepalive request outlives the page (small files only; ~64 KiB in flight).
        this.writeNow = (path, bytes, opts) => fetch(this.url(path), { method: 'PUT', keepalive: true, headers: { 'x-commandagi-window': this.token, 'content-type': 'application/octet-stream', ...preconditions(expectation(opts, path)) }, body: bytes });
        // The same for the last lines of a growing file: an append that names the size it expects.
        this.appendNow = (path, bytes, opts) => fetch(this.url(path), { method: 'POST', keepalive: true, headers: { 'x-commandagi-window': this.token, 'content-type': 'application/octet-stream', ...(expectedSize(opts, path) === undefined ? {} : { [SIZE_HEADER_EXPECT]: String(expectedSize(opts, path)) }) }, body: bytes });
    }
    /** A move or a folder made changes more than one folder's listing: every kept listing goes, and the index. */
    forgetListings() {
        this.listings.clear();
        this.index = null;
    }
    /** Git in the repository `folder` (a path of this drive) is in, run by the host. */
    async git(method, op, { folder = '', query = {}, body } = {}) {
        const params = new URLSearchParams({ mount: this.mount, root: folder, ...query });
        const r = await gitAnswer(await fetch(`/fs/git/${op}?${params}`, gitRequest({ 'x-commandagi-window': this.token }, method, body)));
        this.index = null;
        return r;
    }
    /**
     * The semantic diff of a design of this drive, made by the host (local-host/design-diff.mjs; docs/engineering.md §
     * what changed): `path` at the git revision `from` (default HEAD), or the file `other`, against `path` at `to`
     * (absent: the file as it is now). → { a, b, kind, diff, lines, marks? }. Throws the host's reason.
     */
    async designDiff(path, { from, to, other } = {}) {
        const params = new URLSearchParams({ mount: this.mount, path: safeRelativePath(path), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(other ? { other: safeRelativePath(other) } : {}) });
        const r = await fetch(`/fs/design-diff?${params}`, { headers: { 'x-commandagi-window': this.token }, cache: 'no-store' });
        const body = await r.json().catch(() => ({}));
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /**
     * THE ROLL-UP OF EACH DESIGN AN OPEN DOCUMENT NAMES (local-host/check-cli.mjs `designRollUps`; docs/formats.md §
     * logistics, the roll-up): the editor's Checks tab cannot read another file as a design, so it asks the host, which
     * prices each `<item ref>` and process flow at the quantities the document needs, as `commandagi check` does.
     * `items`: each pending line as { path (a drive path), flow?, quantities }. → one result per item, { path, rollup?,
     * problems?, error? }. Throws the host's reason.
     */
    async designRollups(items, { signal } = {}) {
        return inRollupTurn(async () => rollupAnswer(await fetch('/fs/design-rollups', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, items }), cache: 'no-store', signal })), signal);
    }
    /**
     * QUOTES FOR A SHIPMENT (local-host/shipping.mjs; docs/shipping.md): a logistics plan's leg that says "quote this"
     * asks the host, which holds the person's carrier accounts and always has USPS's published retail prices.
     * `shipment` as the shipping interface takes it. → { quotes, chosen, refused }. Throws the host's reason.
     */
    async shippingQuote(shipment, { want, signal } = {}) {
        const r = await fetch('/ship/quote', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ shipment, ...(want ? { want } : {}) }), cache: 'no-store', signal });
        const body = await r.json().catch(() => ({}));
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /**
     * Import a robot's URDF, xacro or MJCF at `path` (a drive path) as a device definition in `folder`'s devices/
     * (local-host/robot-import.mjs; docs/devices.md § a robot from its URDF or MJCF), the page's person's "open as
     * robot". → { definition (a drive path), folder, name, kind, simulated, why?, chain?, gripper?, tip? }. Throws the
     * host's reason.
     */
    async importRobot(path, folder = '') {
        const r = await fetch('/fs/robot-import', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, path: safeRelativePath(path), folder: folder ? safeRelativePath(folder) : '' }) });
        const body = await r.json().catch(() => ({}));
        this.index = null;
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /**
     * The robot programs of the run at `run` (a drive path to its folder), the page's person's "export robot program":
     * each KUKA or ABB arm unit of the run's world that the run moved, as KRL or RAPID in programs/ beside the world
     * (local-host/robot-program.mjs; docs/formats.md § robot programs). → { world, programs: [{ unit, language, kept,
     * files (drive paths) }], refused: [{ unit, why }] }. Throws the host's reason.
     */
    async exportRobotProgram(run) {
        const r = await fetch('/fs/robot-program-export', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, run: safeRelativePath(run) }) });
        const body = await r.json().catch(() => ({}));
        this.index = null;
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /**
     * Import a 3DXML file at `path` (a drive path) as an assembly, a `.3d.tsx` in `folder` that places its meshes
     * (local-host/threedxml-import.mjs; docs/formats.md § 3DXML), the page's person's "open as assembly (3DXML)". → {
     * document (a drive path), summary, read: { representations, occurrences, fraction }, parts, refused: [{ what, where,
     * kind, why }], unread }. Throws the host's reason.
     */
    async importThreeDXml(path, folder = '') {
        const r = await fetch('/fs/3dxml-import', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, path: safeRelativePath(path), folder: folder ? safeRelativePath(folder) : '' }) });
        const body = await r.json().catch(() => ({}));
        this.index = null;
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /**
     * Import a JT file at `path` (a drive path) as an assembly, a `.3d.tsx` in `folder` that places its meshes
     * (local-host/jt-import.mjs; docs/formats.md § JT), the page's person's "open as assembly (JT)". → { document (a drive
     * path), summary, read: { shapes, occurrences, fraction, segments }, shapes, parts, refused: [{ what, where, kind,
     * why, count }] }. Throws the host's reason.
     */
    async importJt(path, folder = '') {
        const r = await fetch('/fs/jt-import', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, path: safeRelativePath(path), folder: folder ? safeRelativePath(folder) : '' }) });
        const body = await r.json().catch(() => ({}));
        this.index = null;
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /**
     * Import an AutomationML file at `path` (a drive path) as a world of real equipment in `folder`'s worlds/, its
     * definitions in devices/ (local-host/automationml-import.mjs; docs/formats.md § AutomationML), the page's person's
     * "open as world (AutomationML)". → { worlds: [{ world (a drive path), name, units, groups, links }], definitions
     * (drive paths), refused: [{ what, where, why }] }. Throws the host's reason.
     */
    async importAutomationML(path, folder = '') {
        const r = await fetch('/fs/automationml-import', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, path: safeRelativePath(path), folder: folder ? safeRelativePath(folder) : '' }) });
        const body = await r.json().catch(() => ({}));
        this.index = null;
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /**
     * The simulation editor's "run by surrogate" (local-host/surrogates.mjs `runPair`): the engine's run and the recorded
     * surrogate's run of the graph's prediction `problem` from one start, both written beside the world. `world` and
     * `graph` are drive paths. → { engineRun, surrogateRun (drive paths of the run folders), model, held_out_error,
     * persistence_error, frames }. Throws the host's reason (409: no recorded surrogate serves the runs).
     */
    async surrogateRun(world, graph, { problem, steps, overrides } = {}) {
        const r = await fetch('/fs/surrogate-run', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, world: safeRelativePath(world), graph: safeRelativePath(graph), problem, ...(steps ? { steps } : {}), ...(overrides ? { overrides } : {}) }) });
        const body = await r.json().catch(() => ({}));
        this.index = null;
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /**
     * Release a folder of this drive (local-host/release.mjs; docs/formats.md § a hardware release), the page's person's
     * act: its files frozen by digest with their check verdicts and outputs in releases/<rev>/. → { file (the
     * `.release.tsx`, a drive path), rev, files, checks, outputs }. Throws the host's reason, with `checks` when a check
     * refuses it.
     */
    async release(folder, { rev, note = '' }) {
        const r = await fetch('/fs/release', { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/json' }, body: JSON.stringify({ mount: this.mount, folder: folder ? safeRelativePath(folder) : '', rev, note }) });
        const body = await r.json().catch(() => ({}));
        this.index = null;
        if (!r.ok)
            throw Object.assign(doorRefusal(r, body.error), { checks: body.checks ?? null });
        return body;
    }
    /**
     * A release of this drive against its folder now (local-host/release.mjs releaseStatusOf): the files changed,
     * removed and added since, each changed design with what it does. → { release, folder, same, changed, removed, added }.
     */
    async releaseStatus(path) {
        const r = await fetch(`/fs/release-status?${new URLSearchParams({ mount: this.mount, path: safeRelativePath(path) })}`, { headers: { 'x-commandagi-window': this.token }, cache: 'no-store' });
        const body = await r.json().catch(() => ({}));
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /** What was listed is not trusted after a write (any folder may have changed). */
    get index() { return null; }
    set index(value) { if (value === null)
        this.listings?.clear(); }
    url(path) { return `/drive/${encodeURIComponent(this.mount)}/${urlPath(path)}`; }
    listing(path, extra = '') { return `/fs/list/drive.json?mount=${encodeURIComponent(this.mount)}&path=${encodeURIComponent(path)}${extra}`; }
    /** The absolute folder a drive path is on this computer (a terminal starts there), or null for a mount other than home. */
    absolute(path = '') { if (!this.home)
        return null; const p = safeRelativePath(path); return p ? `${this.home.replace(/\/+$/, '')}/${p}` : this.home; }
    /** PUT replaces a file, POST appends to it (packages/runtime/local-host/server.mjs). → the new version (PUT). */
    async send(method, path, bytes, headers = {}) {
        const r = await fetch(this.url(path), { method, headers: { 'x-commandagi-window': this.token, 'content-type': 'application/octet-stream', ...headers }, body: bytes });
        this.index = null;
        if (r.status === 412)
            throw new ChangedElsewhere(path, etagVersion(r.headers.get('etag')), headers['if-match'] ? etagVersion(headers['if-match']) : null);
        if (!r.ok)
            throw refusedError(`saving ${path}`, r.status, await r.text(), { write: true });
        return etagVersion(r.headers.get('etag'));
    }
    /** The host says on its watch stream when a folder is armed (`watch`: `onArmed`). */
    get armsWatch() { return true; }
    /**
     * What changes under the folder `path` while this is subscribed (the host's GET /fs/watch, local-host/watch.mjs):
     * an agent writing a file, another program saving one. `onChange({ paths, more })` per burst, with drive paths
     * (`more`: too many to name, re-list); the listings this source cached are dropped first, so a read after it sees
     * the folder as it is. Returns the unsubscribe. At a drive's root nothing is watched (a home is not watched whole).
     *
     * Every folder this source watches goes over ONE stream (`?path=a&path=b…`; each event names its folder). A browser
     * holds six HTTP/1.1 connections to a host: one stream per folder, kept by the live editors of background tabs,
     * took all six once five folders were watched, and the page could then reach its host for nothing (a new tab
     * listed no files). When the set of folders changes, a stream for the new set is opened, and the one it replaces
     * is closed only once the new one answers, so no change is missed in between. A stream that drops is opened again
     * with a growing pause; what it missed while it was down is said once, `onChange({ paths: [], more: true })`. A page
     * hidden for a while lets its stream go and opens it again when shown, the same way; a page that closes ends it
     * (./visibility.js).
     */
    watch(onChange, { path = '', fetchImpl, retryMs, onArmed } = {}) {
        const dir = safeRelativePath(path);
        if (!dir)
            return () => { };
        const w = this.watches ??= { folders: new Map(), current: null, queued: false, fetchImpl: null, retryMs: null, armed: new Set(), arming: new Map() };
        if (fetchImpl)
            w.fetchImpl = fetchImpl;
        if (retryMs)
            w.retryMs = retryMs;
        if (!w.folders.has(dir))
            w.folders.set(dir, new Set());
        w.folders.get(dir).add(onChange);
        if (onArmed) {
            // `onArmed()` once the host has said it watches this folder: a change before that is not announced. A folder
            // an open stream watches already is armed now.
            w.arming.set(onChange, onArmed);
            if (w.armed.has(dir))
                queueMicrotask(() => w.arming.get(onChange)?.());
        }
        this.rewatch();
        return () => {
            w.arming.delete(onChange);
            const subscribers = w.folders.get(dir);
            if (!subscribers?.delete(onChange) || subscribers.size)
                return;
            w.folders.delete(dir);
            w.armed.delete(dir);
            this.rewatch();
        };
    }
    /**
     * The paths of a watch event that are a change to follow. A file this page wrote and that holds a version it
     * wrote is the page's own save: the editor shows it already, and following it would draw the editor again and
     * lose what it holds in memory (an armed track, a playhead). A file another writer changed since has another
     * version and is followed, as are files this page never wrote.
     */
    async followed(paths) {
        await Promise.allSettled([...this.sending]);
        const keep = [];
        for (const p of paths) {
            if (!this.written.has(p)) { keep.push(p); continue; }
            const now = await fetch(this.url(p), { method: 'HEAD', headers: { 'x-commandagi-window': this.token }, cache: 'no-store' })
                .then(r => (r.ok ? etagVersion(r.headers.get('etag')) : null), () => null);
            // The page may have saved again while the HEAD was out (a studio saves each recorded note): the version the
            // host answered is then that save's, known once it is answered. Any version this page wrote is its own save.
            await Promise.allSettled([...this.sending]);
            if (now === null || !this.written.get(p)?.includes(now)) {
                this.written.delete(p);
                keep.push(p);
            }
        }
        return keep;
    }
    /** Open the stream for the folders watched now (once per turn, however many panes subscribed in it). */
    rewatch() {
        const w = this.watches;
        if (w.queued)
            return;
        w.queued = true;
        queueMicrotask(() => {
            w.queued = false;
            const dirs = [...w.folders.keys()].sort(), key = dirs.join('\n');
            if ((w.current?.key ?? '') === key)
                return;
            const previous = w.current;
            w.current = dirs.length ? this.stream(dirs, key, () => previous?.stop()) : null;
            if (!dirs.length)
                previous?.stop();
        });
    }
    /** One stream of the host's watch of `dirs`; `answered()` once it is open (the stream it replaces closes then). */
    stream(dirs, key, answered) {
        const w = this.watches, ctl = new AbortController(), fetchImpl = w.fetchImpl ?? ((...a) => fetch(...a)), retryMs = w.retryMs ?? [1000, 3000, 10000];
        const tell = (dir, e) => { for (const fn of [...(w.folders.get(dir) ?? [])]) fn(e); };
        const query = dirs.map(d => `&path=${encodeURIComponent(d)}`).join('');
        closesWithPage(ctl);
        (async () => {
            for (let attempt = 0, first = true; !ctl.signal.aborted; attempt++) {
                // A hidden page holds no stream (./visibility.js: a browser's six connections to a host are for all its
                // tabs): it lets this one go, and on being shown opens it again and says what it missed, as after a drop.
                await shown(ctl.signal);
                if (ctl.signal.aborted)
                    return;
                const hidden = releasedWhenHidden();
                try {
                    const res = await fetchImpl(`/fs/watch?mount=${encodeURIComponent(this.mount)}${query}`, { headers: { 'x-commandagi-window': this.token }, signal: AbortSignal.any([ctl.signal, hidden.signal]), cache: 'no-store' });
                    if (!res.ok || !res.body)
                        throw doorRefusal(res);
                    if (first) {
                        first = false;
                        answered();
                    }
                    if (attempt > 0) {
                        this.index = null;
                        await Promise.allSettled([...this.sending]);
                        for (const d of dirs)
                            tell(d, { paths: await this.movedWhileAway(d), more: true, gap: true });
                    }
                    attempt = 0;
                    const reader = res.body.getReader(), decoder = new TextDecoder();
                    let buffer = '';
                    for (;;) {
                        const { value, done } = await reader.read();
                        if (done)
                            break;
                        buffer += decoder.decode(value, { stream: true });
                        let cut;
                        while ((cut = buffer.indexOf('\n\n')) >= 0) {
                            const block = buffer.slice(0, cut);
                            buffer = buffer.slice(cut + 2);
                            const data = block.split('\n').find(l => l.startsWith('data: '));
                            if (!data) {
                                // ": <folder>: watching" is the host's word that its watch of that folder is armed.
                                const armed = /^: (.*): (?:watching|unavailable)/.exec(block);
                                if (armed && dirs.includes(armed[1])) {
                                    w.armed.add(armed[1]);
                                    for (const fn of [...(w.folders.get(armed[1]) ?? [])])
                                        w.arming.get(fn)?.();
                                }
                                continue; // ": ping"
                            }
                            let event;
                            try {
                                event = JSON.parse(data.slice(6));
                            }
                            catch {
                                continue;
                            }
                            if (Array.isArray(event?.paths) && dirs.includes(event.path)) {
                                this.index = null;
                                const told = event;
                                // One event at a time, in order: a save's own push is judged by the file's version before the next.
                                w.turn = (w.turn ?? Promise.resolve()).then(async () => {
                                    const paths = await this.followed(told.paths.map(rel => `${told.path}/${rel}`));
                                    if (paths.length || told.more || !told.paths.length)
                                        tell(told.path, { paths, ...(told.more ? { more: true } : {}) });
                                });
                            }
                        }
                    }
                }
                catch (e) {
                    if (ctl.signal.aborted)
                        return;
                }
                finally {
                    hidden.end();
                }
                if (ctl.signal.aborted)
                    return;
                if (hidden.signal.aborted)
                    continue;
                await new Promise(r => setTimeout(r, retryMs[Math.min(attempt, retryMs.length - 1)]));
            }
        })();
        return { key, stop: () => ctl.abort() };
    }
    /**
     * One folder's entries: { id, name, path, kind, size? }, folders first. Kept for a few seconds (a draw lists the same
     * folders several times); a write here or a change the watch reports drops them sooner.
     */
    async list(path = '', { missing = null, fresh = false } = {}) {
        const dir = safeRelativePath(path), kept = this.listings.get(dir);
        if (kept && !fresh && Date.now() - kept.at < LISTING_MS)
            return kept.entries;
        // `missing: 'empty'`: a folder that may not be there yet (a world's runs/) lists empty, without a 404.
        const r = await readFetch(this.listing(dir, missing === 'empty' ? '&missing=empty' : ''), { cache: 'no-store' });
        if (!r.ok)
            throw refusedError(`${dir || this.name}`, r.status, await r.text());
        const entries = (await r.json()).map(e => ({ ...e, id: e.path }));
        this.listings.set(dir, { at: Date.now(), entries });
        return entries;
    }
    /** Every file under `prefix` ({ path, size, mtime }, drive paths), as the host walks it (bounded; heavy folders skipped). */
    async files(prefix = '') {
        const dir = safeRelativePath(prefix);
        if (!dir)
            throw Error(`the whole of ${this.name} is not walked: name a folder under it`);
        const r = await readFetch(this.listing(dir, '&deep=1&missing=empty'), { cache: 'no-store' });
        if (!r.ok)
            throw refusedError(`${dir}`, r.status, await r.text());
        return r.json();
    }
    /**
     * Whether a file is there, from its folder's listing (a folder's `.commandagi/` lists its two level files): a
     * reader of a file that may not exist yet asks this first instead of reading into a 404.
     */
    async exists(path) {
        const p = safeRelativePath(path), dir = p.split('/').slice(0, -1).join('/');
        const r = await readFetch(this.listing(dir, '&missing=empty'), { cache: 'no-store' });
        return r.ok && (await r.json()).some(e => e.path === p && e.kind === 'file');
    }
    async read(path) {
        // A sound past the viewer limit, or a video past the host's whole-read limit, is not read whole: the view plays
        // it and reads its parts by address.
        if (STREAMED_AUDIO.test(path) || STREAMED_VIDEO.test(path)) {
            const r = await readFetch(this.url(path), { headers: { range: 'bytes=0-0' }, cache: 'no-store' });
            const size = Number(/\/(\d+)$/.exec(r.headers.get('content-range') ?? '')?.[1]);
            if (r.status === 206 && size > (STREAMED_AUDIO.test(path) ? LIMIT : WHOLE_MAX))
                return { name: path.split('/').at(-1), path, bytes: new ArrayBuffer(0), mime: r.headers.get('content-type') ?? '', href: this.url(path), size };
        }
        const r = await readFetch(this.url(path), { cache: 'no-store' }); if (!r.ok)
        throw refusedError(`reading ${path}`, r.status); const bytes = await r.arrayBuffer(); const version = etagVersion(r.headers.get('etag')) ?? await versionOf(bytes); this.see(safeRelativePath(path), version);
        // A path this host's rename emptied (a file renamed, or a folder above it moved) answers the file where it is
        // now: `movedTo` is that path and `path` stays the one asked for (docs/addresses.md § moved paths).
        const movedTo = movedPath(r.headers.get(MOVED_TO_HEADER));
        return { name: (movedTo ?? path).split('/').at(-1), path, bytes, mime: r.headers.get('content-type') ?? '', version, ...(movedTo ? { movedTo } : {}) }; }
    /** Note the version of `p` this page holds (the last 256 files). */
    see(p, version) {
        this.seen.delete(p);
        this.seen.set(p, version);
        if (this.seen.size > 256)
            this.seen.delete(this.seen.keys().next().value);
    }
    /**
     * The files under `dir` whose version is no longer the one this page last read or wrote. Run after a dropped watch
     * reconnects: a network blip must not draw a live editor again (it would lose an armed track), a change made
     * meanwhile must. A file the host does not answer for counts as changed.
     */
    async movedWhileAway(dir) {
        const moved = [];
        for (const [p, version] of [...this.seen]) {
            if (!p.startsWith(dir + '/'))
                continue;
            const now = await fetch(this.url(p), { method: 'HEAD', headers: { 'x-commandagi-window': this.token }, cache: 'no-store' })
                .then(r => (r.ok ? etagVersion(r.headers.get('etag')) : null), () => null);
            if (now === null || (now !== version && !this.written.get(p)?.includes(now))) {
                this.seen.delete(p);
                this.written.delete(p);
                moved.push(p);
            }
        }
        return moved;
    }
    /**
     * The bytes of a file, or the part `from`..`to` of them, read from the host as a range: a growing file's tail is
     * read this way, so only what is there now crosses the wire (`readRecording`, `followFile`). A range at or past the
     * file's end throws with `status: 416` and the file's own `size` (the host names it in the range it refuses),
     * which is how a follower learns that the file is shorter than what it holds.
     */
    async readBytes(path, { from = 0, to } = {}) {
        const part = from > 0 || to !== undefined;
        if (part && to !== undefined && to <= from)
            return new Uint8Array(0);
        const r = await readFetch(this.url(path), { headers: part ? { range: `bytes=${from}-${to === undefined ? '' : to - 1}` } : {}, cache: 'no-store' });
        if (r.status === 416 || r.status === 404) {
            const size = Number((/\/(\d+)\s*$/.exec(r.headers.get('content-range') ?? '') ?? [])[1]);
            throw Object.assign(refusedError(`reading ${path}`, r.status), { size: Number.isFinite(size) ? size : null });
        }
        if (!r.ok)
            throw refusedError(`reading ${path}`, r.status);
        return new Uint8Array(await r.arrayBuffer());
    }
}
/**
 * `cloud://home/user-commandagi`, the platform account's Drive, with what ships with CommandAGI in it, READ-ONLY: its
 * folder `global/` (device definitions, worlds, dashboard templates and the global settings: one listing,
 * `/fs/list/global.json`, each file at its `url`, its paths relative to global/) and its example folders
 * `examples/<name>/` (`/fs/list/examples.json` names them; each has its own listing, `/fs/list/examples/<name>.json`,
 * read when first opened, which names each folder's `.commandagi/settings.json`, its settings level). The local host
 * and the hosted site serve both from their own copy. Every other path of that Drive (its public libraries, KiCad's)
 * is the platform's: it is read through `account()`, the account's own source, made when first asked; without one
 * the drive is the two shipped folders.
 */
/** A shipped folder's listing that could not be read: an error that is not "absent" (no 404), with why. */
const unlisted = (what, e) => Object.assign(Error(`the shipped files (${what}) could not be listed: ${e?.message ?? e}`), { status: e?.status && e.status !== 404 ? e.status : 503, cause: e });
export class GlobalDrive {
    constructor(index, exampleNames = [], { get = url => readFetch(url).then(r => { if (!r.ok)
        throw refusedError(`reading ${url}`, r.status); return r.json(); }), unchanging = false, account = null } = {}) {
        this.id = SHIPPED_DRIVE;
        // `unchanging`: its files change only with a new build of the page that reads them (the site's static files in
        // an embed), so an open file is not read again to see whether it changed.
        this.unchanging = unchanging;
        this.name = 'commandagi';
        this.get = get;
        // A listing the page could not read is `null` (unknown), never empty: it is read again when a file is asked for.
        // Until 2026-11-24 a page whose read of /fs/list/global.json was dropped (a change of network, a slow start) took
        // it as empty, so every shipped file read as absent, and a link to one said "… is not here any more".
        this.setIndex(index);
        this.names = exampleNames ? [...exampleNames].sort() : null;
        this.each = new Map(); // name → Promise of its ExampleSource
        this.makeAccount = account;
    }
    setIndex(index) {
        this.index = index ? index.filter(f => !f.path.startsWith('examples/')) : null;
        this.shipped = this.index ? new ExampleSource(this.index, { id: `${this.id}/global`, name: 'global' }) : null;
    }
    /** The listing of global/, read now if the page has none: a listing that cannot be read is an error, not "absent". */
    async listed() {
        if (this.index)
            return;
        this.listing ??= this.get('/fs/list/global.json').then(index => { this.setIndex(index); }, e => { this.listing = null; throw unlisted('global/', e); });
        await this.listing;
    }
    /** The examples' names, read now if the page has none. */
    async exampleNames() {
        if (this.names)
            return this.names;
        this.naming ??= this.get('/fs/list/examples.json').then(list => (this.names = list.map(e => e.name).sort()), e => { this.naming = null; throw unlisted('examples/', e); });
        return this.naming;
    }
    /** The account's own source, for the paths outside the two shipped folders (null: none here). */
    account() { return this.made ??= this.makeAccount?.() ?? null; }
    /** Forget the cached account source (e.g. after sign-in or sign-out changes which AccountSource applies). */
    resetAccount() { this.made = null; }
    rest() { const a = this.account(); if (!a)
        throw Object.assign(Error(`${this.id}: only global/ and examples/ are read here`), { status: 404 }); return a; }
    async example(name) {
        if (!(await this.exampleNames()).includes(name))
            throw Object.assign(Error(`no example ${name}`), { status: 404 });
        if (!this.each.has(name)) {
            const p = this.get(`/fs/list/examples/${encodeURIComponent(name)}.json`).then(index => new ExampleSource(index, { id: `${this.id}/examples/${name}`, name }));
            this.each.set(name, p);
            // A listing that did not come is asked again next time, not kept as the example's answer.
            p.catch(() => { if (this.each.get(name) === p)
                this.each.delete(name); });
        }
        return this.each.get(name);
    }
    /**
     * Where a path is: `{ folder: 'global', rest }`, `{ folder: 'examples', name, rest }` (name null for the folder of
     * the examples), `{ folder: null }` for the root, else null (the account's).
     */
    split(path) {
        const p = safeRelativePath(path);
        if (!p)
            return { folder: null, rest: '' };
        const [top, ...more] = p.split('/'), rest = more.join('/');
        if (top === 'global')
            return { folder: 'global', rest };
        if (top === 'examples')
            return { folder: 'examples', name: more[0] ?? null, rest: more.slice(1).join('/') };
        return null;
    }
    async list(path = '', opts) {
        const p = safeRelativePath(path), at = this.split(p);
        if (!at)
            return this.rest().list(p, opts);
        if (!at.folder) {
            const names = await this.exampleNames().catch(() => []);
            const own = [{ id: 'global', name: 'global', path: 'global', kind: 'directory' }, ...(names.length ? [{ id: 'examples', name: 'examples', path: 'examples', kind: 'directory' }] : [])];
            const more = await Promise.resolve(this.account()?.list('')).catch(() => null) ?? [];
            return [...own, ...more.filter(e => !own.some(o => o.path === e.path))];
        }
        if (at.folder === 'global') {
            await this.listed();
            return (await this.shipped.list(at.rest)).map(e => ({ ...e, id: `global/${e.path}`, path: `global/${e.path}` }));
        }
        if (!at.name)
            return (await this.exampleNames()).map(name => ({ id: `examples/${name}`, name, path: `examples/${name}`, kind: 'directory' }));
        return (await (await this.example(at.name)).list(at.rest)).map(e => ({ ...e, id: `examples/${at.name}/${e.path}`, path: `examples/${at.name}/${e.path}` }));
    }
    async files(prefix = '') {
        const p = safeRelativePath(prefix), at = this.split(p);
        if (!at)
            return this.rest().files(p);
        if (!at.folder)
            throw Error(`${this.id} is walked one folder at a time: name one`);
        if (at.folder === 'global' && (await this.listed(), true))
            return this.index.filter(f => !at.rest || f.path === at.rest || f.path.startsWith(at.rest + '/')).map(f => ({ path: `global/${f.path}`, size: f.size }));
        if (!at.name)
            throw Error('the examples are walked one at a time: name one');
        return (await this.example(at.name)).index.filter(f => (!at.rest || f.path === at.rest || f.path.startsWith(at.rest + '/')) && !f.path.split('/').some(x => x.startsWith('.'))).map(f => ({ path: `examples/${at.name}/${f.path}`, size: f.size }));
    }
    async exists(path) {
        const p = safeRelativePath(path), at = this.split(p);
        if (!at)
            return !!(await this.account()?.exists?.(p).catch(() => false));
        if (at.folder === 'global') {
            await this.listed();
            return this.index.some(f => f.path === at.rest);
        }
        // An example that is not there is absent; a listing that did not come says so (it is not an answer).
        return at.folder === 'examples' && !!at.name && ((await this.example(at.name).catch(e => { if (e?.status === 404)
            return null; throw e; }))?.index.some(f => f.path === at.rest) ?? false);
    }
    async read(path) {
        const p = safeRelativePath(path), at = this.split(p);
        if (!at)
            return this.rest().read(p);
        if (!at.folder || (at.folder === 'examples' && !at.name))
            throw Object.assign(Error(`${address(this.id, p)} is a folder`), { status: 404 });
        if (at.folder === 'global')
            await this.listed();
        const f = at.folder === 'global' ? await this.shipped.read(at.rest) : await (await this.example(at.name)).read(at.rest);
        return { ...f, path: p };
    }
    /** A part of a file outside the shipped folders, from the account's source (a shipped file is read whole). */
    async readBytes(path, range) {
        const p = safeRelativePath(path);
        if (!this.split(p) && typeof this.account()?.readBytes === 'function')
            return this.account().readBytes(p, range);
        const all = new Uint8Array((await this.read(p)).bytes), from = range?.from ?? 0, to = range?.to === undefined ? all.length : Math.min(range.to, all.length);
        if (from > 0 && from >= all.length)
            throw Object.assign(Error(`${p}: HTTP 416`), { status: 416, size: all.length });
        return all.subarray(from, Math.max(from, to));
    }
}
/**
 * This computer's user level (`~/.commandagi/`, the folder `local://<host>/home/.commandagi`) through the host's own
 * door for it: listed whole from `/fs/list/user.json` (kept until a write here or `index = null`), read from
 * `/user/<path>`, written by PUT naming the version it replaces (412: changed elsewhere), and its events log grown by
 * POST (events/<yyyy-mm-dd>.jsonl, append only). The home drive's door never
 * serves this folder: it is where the person's own settings, recents, devices, worlds and dashboards are.
 */
export class UserSource {
    constructor(info, token, { get = url => readFetch(url, { cache: 'no-store' }).then(r => { if (!r.ok)
        throw refusedError(`reading ${url}`, r.status); return r.json(); }) } = {}) {
        this.id = `local://${info.hostId}/home/.commandagi`;
        this.name = '~/.commandagi';
        this.token = token;
        this.get = get;
        this.index = null;
        this.write = async (path, bytes, opts) => {
            const expect = expectation(opts, path), r = await fetch('/user/' + urlPath(path), { method: 'PUT', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/octet-stream', ...preconditions(expect) }, body: bytes });
            this.index = null;
            if (r.status === 412)
                throw new ChangedElsewhere(`~/.commandagi/${path}`, etagVersion(r.headers.get('etag')), expect);
            if (!r.ok)
                throw refusedError(`saving ~/.commandagi/${path}`, r.status, await r.text(), { write: true });
            return { version: etagVersion(r.headers.get('etag')) ?? await versionOf(bytes) };
        };
        // A part of a file, for a follower of a growing one (followFile: the events log open in its pane). The door reads
        // the file whole, so the part is cut here; a part at or past the end is refused as the host refuses a range (416).
        this.readBytes = async (path, { from = 0, to } = {}) => {
            const all = new Uint8Array((await this.read(path)).bytes), end = to === undefined ? all.length : Math.min(to, all.length);
            if (from > 0 && from >= all.length)
                throw Object.assign(Error(`~/.commandagi/${path}: HTTP 416`), { status: 416, size: all.length });
            return all.subarray(from, Math.max(from, end));
        };
        // POST appends whole lines to the events log (events/<yyyy-mm-dd>.jsonl), the host's one append door here. It is
        // not `append`: the user level's recordings (its runs) are written whole, and a writer that finds `append` grows them.
        this.appendLog = async (path, bytes) => {
            const r = await fetch('/user/' + urlPath(path), { method: 'POST', headers: { 'x-commandagi-window': this.token, 'content-type': 'application/octet-stream' }, body: bytes });
            this.index = null;
            if (!r.ok)
                throw refusedError(`appending to ~/.commandagi/${path}`, r.status, await r.text(), { write: true });
            const size = Number(r.headers.get(SIZE_HEADER));
            return { size: Number.isFinite(size) ? size : null };
        };
    }
    /** Dropping the listing (`index = null`, after every write) also voids a listing still being read. */
    get index() { return this.held; }
    set index(value) { if (value === null)
        this.generation = (this.generation ?? 0) + 1; this.held = value; }
    /**
     * A listing read while a write landed is not the folder as it is: it can lack the file just written (the events log's
     * first line), and a pane that finds its file missing from it draws its start page. It is read again, never kept.
     */
    async files(prefix = '') {
        const p = safeRelativePath(prefix);
        let list = this.index;
        while (!list) {
            const generation = this.generation;
            const read = await this.get('/fs/list/user.json');
            if (generation === this.generation)
                list = this.index = read;
        }
        return list.filter(f => !p || f.path === p || f.path.startsWith(p + '/'));
    }
    async list(path = '') { return new ExampleSource(await this.files()).list(safeRelativePath(path)); }
    /** One request for the one file: the listing walks the whole user level, which holds every run and agent home. */
    async exists(path) { const p = safeRelativePath(path), r = await readFetch('/user/' + urlPath(p), { method: 'HEAD', cache: 'no-store' }); if (r.status === 404)
        return false; if (!r.ok)
        throw refusedError(`reading ~/.commandagi/${p}`, r.status); return true; }
    async read(path) { const p = safeRelativePath(path), r = await readFetch('/user/' + urlPath(p), { cache: 'no-store' }); if (!r.ok)
        throw refusedError(`reading ~/.commandagi/${p}`, r.status); const bytes = await r.arrayBuffer(); return { name: p.split('/').at(-1), path: p, bytes, mime: r.headers.get('content-type') ?? '', version: etagVersion(r.headers.get('etag')) ?? await versionOf(bytes) }; }
}
/**
 * One folder of a drive as a source of its own (a run root, the user level `.commandagi/`, a folder an app works in):
 * paths are relative to that folder, and every read, write, listing and watch goes to the drive under it. Nothing is
 * copied. `id` is the folder's address, so two folders of one drive are two sources.
 */
export class ScopedSource {
    constructor(base, root) {
        const dir = safeRelativePath(root);
        this.base = base;
        this.root = dir;
        this.id = address(base.id, dir);
        this.name = dir ? dir.split('/').pop() : base.name;
        this.lockScope = `${base.lockScope ?? base.id}:${dir}`;
        const at = path => { const p = safeRelativePath(path); return dir ? (p ? `${dir}/${p}` : dir) : p; };
        this.at = at;
        if (typeof base.graphPage === 'function') {
            /** @type {NonNullable<import('../../domain/world/contracts.js').FileSource['graphPage']>} */
            this.graphPage = (path, query, options) => base.graphPage(at(path), query, options);
        }
        if (base.write)
            this.write = (path, bytes, opts) => base.write(at(path), bytes, opts);
        if (base.append)
            this.append = (path, bytes, opts) => base.append(at(path), bytes, opts);
        if (base.remove)
            this.remove = (path, opts) => base.remove(at(path), opts);
        if (base.removeFolder)
            this.removeFolder = path => base.removeFolder(at(path));
        if (base.rename)
            this.rename = (from, to) => base.rename(at(from), at(to));
        // Folders, where the drive under this one makes and moves them (see the top).
        if (base.folders === true && typeof base.makeFolder === 'function') {
            this.folders = true;
            this.makeFolder = path => base.makeFolder(at(path));
        }
        if (base.erase)
            this.erase = o => base.erase({ ...o, run: at(o.run) });
        if (base.writeNow)
            this.writeNow = (path, bytes, opts) => base.writeNow(at(path), bytes, opts);
        if (base.appendNow)
            this.appendNow = (path, bytes, opts) => base.appendNow(at(path), bytes, opts);
        if (typeof base.watch === 'function')
            this.armsWatch = base.armsWatch;
            this.watch = (onChange, opts = {}) => base.watch(e => onChange({ ...e, paths: e.paths.filter(p => !dir || p === dir || p.startsWith(dir + '/')).map(p => dir ? p.slice(dir.length).replace(/^\//, '') : p) }), { ...opts, path: at(opts.path ?? '') });
        if (typeof base.exists === 'function')
            this.exists = path => base.exists(at(path));
        if (typeof base.files === 'function')
            this.files = async (prefix = '') => (await base.files(at(prefix))).filter(f => !dir || f.path.startsWith(dir + '/')).map(f => ({ ...f, path: dir ? f.path.slice(dir.length + 1) : f.path }));
        if (typeof base.absolute === 'function')
            this.absolute = path => base.absolute(at(path));
        if (typeof base.systemsCheck === 'function')
            this.systemsCheck = path => base.systemsCheck(at(path));
        // The answers name each design by the path it was asked by, so they are named here as asked.
        if (typeof base.designRollups === 'function')
            this.designRollups = async (items, opts) => (await base.designRollups(items.map(it => ({ ...it, path: at(it.path) })), opts)).map((r, i) => ({ ...r, path: items[i]?.path ?? r.path }));
    }
    get index() { return this.base.index ?? null; }
    set index(value) { this.base.index = value; }
    async list(path = '', opts) {
        const strip = p => this.root ? p.slice(this.root.length).replace(/^\//, '') : p;
        return (await this.base.list(this.at(path), opts)).map(e => ({ ...e, id: strip(e.id ?? e.path), path: strip(e.path) }));
    }
    /** A file moved out of this folder has no path here: it reads as found, with no `movedTo` (docs/addresses.md § moved paths). */
    async read(path) {
        const { movedTo, ...f } = await this.base.read(this.at(path));
        const here = !movedTo ? null : !this.root ? movedTo : movedTo.startsWith(this.root + '/') ? movedTo.slice(this.root.length + 1) : null;
        return { ...f, path: safeRelativePath(path), ...(here ? { movedTo: here } : {}) };
    }
}
/**
 * The request header that names, to the local host, the folder a call is about (`x-commandagi-folder: <address>`,
 * URI-encoded): its routes that act in a folder take it (local-host/here.mjs). {} for no folder.
 */
export const folderHeader = folder => folder ? { 'x-commandagi-folder': encodeURIComponent(folder) } : {};
/** An append's expected size (request) and a file's size after it (answer), on the host's POST /drive/<mount>/<path>. */
export const SIZE_HEADER_EXPECT = 'x-commandagi-expect-size', SIZE_HEADER = 'x-commandagi-size';
/** The cloud's name for the whole write a file stands on (api-worker data/composed-objects.ts `REWRITE`). */
const REWRITE_HEADER = 'x-commandagi-rewrite';
/** A read through a path that was moved: the path the file is at now, its segments percent-encoded (docs/addresses.md § moved paths). */
export const MOVED_TO_HEADER = 'x-commandagi-moved-to';
/** The moved-to header's path, or null (no header, or one that is not a safe relative path). */
export function movedPath(header) {
    if (!header)
        return null;
    try {
        return safeRelativePath(header.split('/').map(decodeURIComponent).join('/'));
    }
    catch {
        return null;
    }
}
/**
 * Where the file a pane names by `path` is now, when nothing is at `path` because it was renamed or moved (the read
 * follows, `movedTo`), else null. A source that does not follow moves answers null.
 */
export async function movedTo(source, path) {
    if (!source?.read || !path)
        return null;
    return (await source.read(path).catch(() => null))?.movedTo ?? null;
}
/**
 * A drive of a paired host (`local://<host id>/<mount>`), through the relay (docs/commandagi.md §3): its files list
 * (`list { mount, path }`), and each file read in parts of at most 1 MB (`read { mount, path, offset }`) until its size
 * — or, for what is left of a file bigger than a few parts, as one followed stream (`follow { mount, path, offset,
 * window }`: binary frames, at the pace this page takes them), which is several times faster on a real link.
 *
 * A file here is edited as a file of this host is: `write` names the version it replaces, and the other host writes it
 * only under a files grant its account made for this page's person (`relay.mjs write`), recording the write with that
 * principal before the bytes change; a version met again is 412, as it is locally. `watch` follows a folder there
 * (`follow { mount, folder }`): a file changed on that host (by its person, an agent, another program) re-lists and
 * re-reads here, so a remote file is followed, not a snapshot.
 *
 * `call(method, args)` is one relay call to that host (the page's `/network/call`); `follow(args, { onData, onEnd })` →
 * { close() } follows something on it (the page's `/network/follow`), when given.
 *   id  `local://<host id>/<mount>`   name  `<host name> (paired host)`
 */
const STREAM_FROM = 2 * 1024 * 1024, STREAM_WINDOW = 4 * 1024 * 1024;
/** Bytes as base64, a part at a time (a 32 MiB save does not go through one call of String.fromCharCode). */
const base64Of = bytes => {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let out = '';
    for (let i = 0; i < u.length; i += 8192)
        out += String.fromCharCode(...u.subarray(i, i + 8192));
    return btoa(out);
};
export class PeerSource {
    constructor(host, name, call, follow = null, mount = 'home') { this.host = host; this.remote = host; this.mount = mount; this.id = `local://${host}/${mount}`; this.name = mount === 'home' ? `${name ?? host} (paired host)` : `${name ?? host} · ${mount} (paired host)`; this.call = call; this.follow = follow; this.index = null; }
    async files() { return this.index ??= await this.call('list', { mount: this.mount, path: '' }); }
    async list(path = '') { return new ExampleSource(await this.files(), { id: this.id, name: this.name }).list(path); }
    /** The bytes of `path` from `from` to `size` as one followed stream; the follow is let go when they are all here. */
    streamed(path, from, size) {
        return new Promise((resolve, reject) => {
            const parts = [];
            let got = from, over = false, handle = null;
            const finish = (error, value) => { if (over)
                return; over = true; handle?.close(); error ? reject(error) : resolve(value); };
            this.follow({ mount: this.mount, path, offset: from, window: STREAM_WINDOW }, {
                onData: d => {
                    if (d.kind === 'bytes') {
                        const take = Math.min(d.bytes.length, size - got);
                        parts.push(d.bytes.slice(0, take));
                        got += take;
                        if (got >= size)
                            finish(null, parts);
                    }
                    else if (d.kind === 'reset')
                        finish(Error(`${path} on ${this.host} was rewritten while being read`));
                },
                onEnd: ({ reason } = {}) => finish(Error(`${path} on ${this.host}: the stream ended (${reason ?? 'no reason'}) at ${got} of ${size} bytes`))
            }).then(h => { handle = h; if (over)
                h.close(); }, e => finish(e));
        });
    }
    async read(path) {
        path = safeRelativePath(path);
        const parts = [];
        let offset = 0, size = Infinity;
        while (offset < size) {
            const r = await this.call('read', { mount: this.mount, path, offset });
            size = r.size;
            if (size > LIMIT)
                throw Error('viewer file limit: 32 MiB');
            const chunk = Uint8Array.from(atob(r.data ?? ''), c => c.charCodeAt(0));
            if (!chunk.length && offset < size)
                throw Error(`${path} on ${this.host} stopped at ${offset} of ${size} bytes: it changed while being read`);
            parts.push(chunk);
            offset += chunk.length;
            // What is left is more than a few parts: one stream for it instead of a call per megabyte (the calls carry on from
            // where the parts stand when it fails: a stream is taken whole or not at all).
            if (this.follow && size - offset > STREAM_FROM) {
                try {
                    for (const p of await this.streamed(path, offset, size)) {
                        parts.push(p);
                        offset += p.length;
                    }
                }
                catch { /* the loop reads on with calls */ }
            }
        }
        const bytes = new Uint8Array(offset);
        let at = 0;
        for (const p of parts) {
            bytes.set(p, at);
            at += p.length;
        }
        return { name: path.split('/').at(-1), path, bytes: bytes.buffer, mime: '', version: await versionOf(bytes), remote: this.host };
    }
    /**
     * Replace `path` on the other host with `bytes`, against the version read (`opts.expect`; null: a new file). The
     * other host writes it under a files grant its account made for this page's person, or refuses with 403 (the
     * message names the grant to make) or 412 when the file changed there meanwhile. Nothing its person has not
     * granted is written.
     */
    async write(path, bytes, opts) {
        path = safeRelativePath(path);
        const expect = expectation(opts, path);
        const r = await this.call('write', { mount: this.mount, path, base64: base64Of(bytes), expect });
        this.index = null;
        // The folder's watch says this page's own save too: that one notice is dropped (the editor's screen is already
        // what was written). A writer that changed the file at the same moment is met by the next save's 412.
        this.lastWrite = { path, version: r?.version ?? null };
        return { version: r?.version ?? null };
    }
    /**
     * What changes under the folder `path` on the other host while this is subscribed (`follow { mount, folder }`):
     * an agent writing a file there, its person saving one, another program. `onChange({ paths, more, reason })` per
     * burst, with drive paths; the listings this source kept are dropped first, so a read after it sees the folder as
     * it is. A follow that ends (the link dropped, the other host went quiet) says so at once, `{ paths: [], stopped:
     * reason }`, is opened again with a growing pause, and when it is open again says that a change may have been
     * missed (`more`). A folder the other host cannot watch is said as stopped once, and not retried. Returns the
     * unsubscribe.
     */
    watch(onChange, { path = '' } = {}) {
        const dir = safeRelativePath(path);
        if (!dir || typeof this.follow !== 'function')
            return () => { };
        const w = this.watches ??= new Map();
        let at = w.get(dir);
        if (!at) {
            at = { listeners: new Set(), handle: null, closed: false, tries: 0, timer: 0, dir };
            w.set(dir, at);
            openPeerWatch(this, at);
        }
        at.listeners.add(onChange);
        return () => {
            if (!at.listeners.delete(onChange) || at.listeners.size)
                return;
            w.delete(dir);
            at.closed = true;
            clearTimeout(at.timer);
            at.handle?.close();
        };
    }
}
/** Tell a peer folder's subscribers once (a listener's own failure is not the watch's). */
function tellPeer(at, event) {
    for (const fn of [...at.listeners])
        try {
            fn(event);
        }
        catch { /* a listener's fault */ }
}
/** One follow of a folder on a paired host, reopened with a growing pause until the last subscriber leaves. */
function openPeerWatch(source, at) {
    const { dir } = at;
    let over = false;
    const retry = reason => {
        if (over)
            return;
        over = true;
        at.handle = null;
        if (at.closed)
            return;
        // The person sees at once that the file is not followed now (once per outage, not once per try).
        reason = String(reason ?? 'the follow ended');
        if (!at.stopped) {
            at.stopped = reason;
            tellPeer(at, { paths: [], stopped: reason });
        }
        // A folder the other host cannot watch is not retried: nothing pretends it saw a change.
        if (/cannot watch/.test(reason)) {
            at.closed = true;
            source.watches?.delete(dir);
            return;
        }
        at.timer = setTimeout(() => {
            if (!at.closed)
                openPeerWatch(source, at);
        }, [1000, 3000, 10000][Math.min(at.tries++, 2)]);
    };
    source.follow({ mount: source.mount, folder: dir }, {
        onData: d => {
            if (d.kind !== 'changed')
                return;
            at.tries = 0;
            source.index = null;
            const paths = [];
            for (const p of d.paths ?? []) {
                const full = `${dir}/${p}`;
                if (source.lastWrite?.path === full) {
                    source.lastWrite = null;
                    continue;
                }
                paths.push(full);
            }
            if (!paths.length && !d.more)
                return;
            tellPeer(at, { paths, more: !!d.more });
        },
        onEnd: ({ reason } = {}) => retry(reason)
    }).then(h => {
        at.handle = h;
        if (at.closed)
            return void h.close();
        // Followed again after a stop: what changed meanwhile was not said, so every subscriber reads again.
        if (at.stopped && !over) {
            at.stopped = null;
            tellPeer(at, { paths: [], more: true, resumed: true });
        }
    }, e => retry(e.message));
}
/** HTTP preconditions for an expectation: If-Match "<version>" or If-None-Match: *. */
export const preconditions = expect => expect === null ? { 'if-none-match': '*' } : { 'if-match': `"${expect}"` };
/** How many times a sync listing asks for one page that the platform answers 503 (its database unavailable a moment). */
const LISTING_TRIES = 4;
/**
 * The cloud listings a sync round planned from, by door and folder, with the cursor each answered (docs/sync.md § the
 * replica interface, an incremental listing): the next round asks only what changed since it. A listing is read whole
 * again after {@link FULL_LISTING_EVERY_MS}, when the platform says the cursor is too old (`reset`), and at a restart.
 */
const LISTINGS = new Map();
const MEMORY_LISTING_STORE = {
    getMeta(key) {
        const h = LISTINGS.get(key);
        return h ? { cursor: h.cursor, at: h.at } : null;
    },
    getEntries(key) {
        const h = LISTINGS.get(key);
        return h ? { ...h.entries } : {};
    },
    replace(key, { entries, cursor, at }) {
        LISTINGS.set(key, { entries: { ...entries }, cursor, at });
    },
    applyChanges(key, { entries = {}, gone = [], cursor }) {
        const h = LISTINGS.get(key);
        if (!h)
            return;
        Object.assign(h.entries, entries);
        for (const p of gone)
            delete h.entries[p];
        h.cursor = cursor;
    },
    delete(key) {
        LISTINGS.delete(key);
    },
};
export const FULL_LISTING_EVERY_MS = 30 * 60_000;
/** The header that carries a sync peer's journal entry with a write, an append or a delete (docs/sync.md). */
export const ENTRY_HEADER = 'x-commandagi-entry';
const entryHeader = entry => (entry ? { [ENTRY_HEADER]: JSON.stringify({ id: entry.id, size: entry.size, ver: entry.ver, anc: entry.anc }) } : {});
/** The version an ETag names (`"<sha256>"`, weak or strong), or null. */
export function etagVersion(etag) { const m = /^(?:W\/)?"([0-9a-f]{64})"$/.exec(String(etag ?? '').trim()); return m ? m[1] : null; }
/**
 * One check-and-write at a time per file: under a Web Lock named for the folder and path, so every tab of this origin
 * waits its turn (a check and its write are never interleaved with another tab's); where the browser has no Web Locks,
 * within this page only. `owner.lockScope` names the folder.
 */
const queues = new WeakMap();
export const lockName = (owner, path) => `commandagi-file:${owner.lockScope ?? owner.id ?? 'source'}:${path}`;
export function serialized(owner, path, fn, locks = globalThis.navigator?.locks) {
    if (typeof locks?.request === 'function')
        return locks.request(lockName(owner, path), { mode: 'exclusive' }, () => fn());
    const q = queues.get(owner) ?? new Map();
    queues.set(owner, q);
    const next = (q.get(path) ?? Promise.resolve()).catch(() => { }).then(fn);
    q.set(path, next);
    return next;
}
/** Two byte runs as one (what a follower appends to what it holds). */
export function concatBytes(a, b) {
    const out = new Uint8Array(a.byteLength + b.byteLength);
    out.set(a, 0);
    out.set(b, a.byteLength);
    return out;
}
/**
 * A growing file, followed: what a run appends as it records (a stream's `records.jsonl`, a market file, a frames
 * stream), read as the file grows and never whole again. What arrives is each byte once, read as a range from where the
 * reader is (`readBytes`); `onBytes(bytes, { reset })` gets it, and in the path it works on:
 *
 *   - where the source watches its folders (a host's drive: `watch`), the host says when the file changed;
 *   - where it cannot (`everyMs`), the file is looked at that often and only what grew is read (a cloud drive has no
 *     folder watcher: no push, but no whole-file read either).
 *
 * `from` is the offset the caller already read, so the follow starts after it. `reset: true` says what the reader holds
 * is not the file's start (the file was replaced, cut shorter, or rewritten in place): it starts again from the bytes
 * handed over. A recorded line that is erased keeps the file's size, so each look reads the bytes already handed over
 * again and checks them by chunk hashes (prefix-guard.js); a file past GUARD_MAX is not checked. `rewind`
 * (a function → a byte count) is how much at the end of what the reader holds a writer writes again as the file grows
 * (a market file's closing, `rewrittenTail`): each read starts that far back, and `onBytes` gets `at`, the offset its
 * bytes start at, so the reader puts them in place of what it held from there. A file
 * that is not written yet (`404`) says nothing and is looked at again on the next change. Reading is one range at a
 * time, however many changes arrive in a burst. A host drive is first read once its watch says `watching`, never before
 * (a write between a read and the subscription would be missed until the next change). → { offset, close }, or null where the source can do neither.
 */
export function followFile(source, path, { from = 0, onBytes = () => { }, onError = null, everyMs = 0, fetchImpl, retryMs, rewind } = {}) {
    if (typeof source?.readBytes !== 'function')
        return null;
    const dir = String(path).split('/').slice(0, -1).join('/');
    const byWatch = typeof source.watch === 'function' && !!dir, poll = !byWatch && everyMs;
    if (!byWatch && !poll)
        return null;
    let offset = Math.max(0, Number(from) || 0), closed = false, busy = false, pending = false, restart = false, timer = 0;
    // Not guarded: a market file, whose closing is written again on purpose (`rewind`), and a source that is looked at by
    // polling (each look would read the whole file). A polled source that says which whole write the file stands on
    // (a cloud drive: `rewriteMark`) is checked by that, which every read carries.
    const marked = !byWatch && typeof source.rewriteMark === 'function';
    let mark = marked ? source.rewriteMark(path) : undefined;
    const rewinds = typeof rewind === 'function';
    let guard = rewinds || !byWatch ? null : createPrefixGuard(), primed = offset === 0;
    const readPrefix = (a, b) => source.readBytes(path, { from: a, to: b });
    const read = async () => {
        if (closed)
            return;
        if (busy) {
            pending = true;
            return;
        }
        busy = true;
        try {
            let bytes, at = offset;
            if (guard && offset > GUARD_MAX)
                guard = null;
            if (guard && offset > 0) {
                try {
                    if (!primed)
                        primed = await guard.prime(readPrefix, offset);
                    else
                        primed = await guard.check(readPrefix);
                }
                catch (e) {
                    if (closed || e?.status === 404)
                        return; // not there: the next change looks again
                    if (e?.status !== 416) {
                        onError?.(e);
                        return;
                    }
                    primed = false;
                }
                if (!primed) {
                    // The bytes handed over are not the file's now (rewritten in place, or cut shorter): read it from its start.
                    guard.clear();
                    primed = true;
                    offset = 0;
                    at = 0;
                    restart = true;
                }
            }
            const back = offset > 0 && rewinds ? Math.min(offset, Math.max(0, Number(rewind()) || 0)) : 0;
            try {
                // From one byte before the reader's end, so the range is never empty: a range at the file's end is a 416,
                // which a browser logs as a failed load at every look that finds nothing new. That byte is held already.
                // A file whose closing is written again is read from where its closing starts, and the read is new only
                // when it is longer than that closing.
                if (back) {
                    at = offset - back;
                    bytes = await source.readBytes(path, { from: at });
                    if (bytes.length <= back)
                        bytes = null;
                }
                else
                    bytes = offset > 0 ? (await source.readBytes(path, { from: offset - 1 })).subarray(1) : await source.readBytes(path, { from: 0 });
            }
            catch (e) {
                if (closed)
                    return;
                if (e?.status === 404)
                    return; // not written yet: the next change looks again
                if (e?.status !== 416) {
                    onError?.(e);
                    return;
                }
                // The range is past the file's end: the file is shorter than what it holds (replaced or cut) and is
                // read from its start again. A file still being written when it was read restarts from nothing, and
                // its bytes arrive at the next look with `reset`.
                offset = 0;
                at = 0;
                restart = true;
                guard?.clear();
                try {
                    bytes = await source.readBytes(path, { from: 0 });
                }
                catch (again) {
                    if (!closed && again?.status !== 404)
                        onError?.(again);
                    return;
                }
            }
            if (marked && !closed) {
                const now = source.rewriteMark(path);
                if (mark === undefined || offset === 0)
                    mark = now;
                else if (now !== mark && at > 0) {
                    // The file was written whole again, an erased record in it: what was handed over is not the file's.
                    mark = now;
                    offset = 0;
                    at = 0;
                    restart = true;
                    try {
                        bytes = await source.readBytes(path, { from: 0 });
                    }
                    catch (again) {
                        if (!closed && again?.status !== 404)
                            onError?.(again);
                        return;
                    }
                    mark = source.rewriteMark(path);
                }
            }
            if (closed || !bytes?.length)
                return;
            if (guard) {
                if (at === guard.length)
                    await guard.add(bytes);
                else
                    guard = null;
            }
            offset = at + bytes.length;
            const reset = restart;
            restart = false;
            onBytes(bytes, { reset, at });
        }
        finally {
            busy = false;
            if (pending && !closed) {
                pending = false;
                void read();
            }
        }
    };
    const delay = () => typeof everyMs === 'function' ? everyMs() : everyMs;
    const look = () => { if (closed)
        return; void read().finally(() => { if (!closed)
        timer = setTimeout(look, delay()); }); };
    // A change before the host's watch is armed is not announced, so a source that says when it is armed is read only
    // then: the read that follows takes what was appended in the window.
    const arms = byWatch && source.armsWatch === true;
    const stop = byWatch ? source.watch(({ paths = [], more = false }) => { if (!closed && (more || paths.includes(path)))
        void read(); }, { path: dir, ...(fetchImpl ? { fetchImpl } : {}), ...(retryMs ? { retryMs } : {}), ...(arms ? { onArmed: () => { void read(); } } : {}) }) : null;
    if (poll)
        look();
    else if (!arms)
        void read();
    return {
        get offset() { return offset; },
        close() {
            closed = true;
            clearTimeout(timer);
            stop?.();
        }
    };
}
/**
 * This browser's own storage (origin-private file system), the drive `browser://`: works in every current browser,
 * including Safari and Firefox, with no folder picker. Its `.commandagi/` is this browser's user level, as
 * `~/.commandagi/` is a computer's (`new ScopedSource(drive, '.commandagi')`). Files come in through the file browser's
 * upload and go out through Download.
 */
export class BrowserSource extends DirectorySource {
    static async open() {
        const root = await navigator.storage.getDirectory();
        return new BrowserSource(await root.getDirectoryHandle('home', { create: true }));
    }
    constructor(handle) { super(handle); this.id = 'browser://'; this.name = 'this browser'; this.lockScope = 'opfs:home'; this.writes = new Set(); }
    /**
     * `fn(path)` after this page wrote, removed or renamed a file here (the page's sync runner: a round after a save).
     * Not a watch: an editor is never told of its own save, and another tab's writes are not seen. → stop()
     */
    onWrite(fn) { this.writes.add(fn); return () => this.writes.delete(fn); }
    told(...paths) { for (const fn of this.writes)
        for (const p of paths)
            try {
                fn(p);
            }
            catch { /* a listener's fault is not the write's */ } }
    async write(path, bytes, opts) { const r = await super.write(path, bytes, opts); this.told(path); return r; }
    async remove(path, opts) { const r = await super.remove(path, opts); this.told(path); return r; }
    async removeFolder(path) { const r = await super.removeFolder(path); this.told(path); return r; }
    async rename(from, to) { const r = await super.rename(from, to); this.told(from, to); return r; }
}
/**
 * Every file under `path` in a source (the lists of definitions, worlds and templates of a folder): `{ path, mtime?,
 * created? }`, where `mtime` is the file's last change and `created` its birth time, in milliseconds since the epoch,
 * when the source lists them (a host's listing gives them). From the source's own listing of a tree (`files(prefix)`) when it has one, else folder by folder. At most
 * `limit` files.
 */
export async function walkEntries(source, path = '', limit = 5000) {
    const dir = safeRelativePath(path);
    if (typeof source.files === 'function') {
        const all = await source.files(dir).catch(() => null);
        if (all)
            return all.filter(f => !dir || f.path.startsWith(dir + '/')).slice(0, limit).map(f => ({ path: f.path, ...(f.mtime === undefined ? {} : { mtime: f.mtime }), ...(f.created === undefined ? {} : { created: f.created }) }));
    }
    const out = [];
    // A folder that is not there (a catalog folder along a search path: `materials/`) lists empty, not as a 404.
    async function go(p) { for (const e of await source.list(p, { missing: 'empty' }).catch(() => [])) {
        if (out.length >= limit)
            return;
        if (e.kind === 'directory')
            await go(e.path);
        else
            out.push({ path: e.path, ...(e.mtime === undefined ? {} : { mtime: e.mtime }), ...(e.created === undefined ? {} : { created: e.created }) });
    } }
    await go(dir);
    return out;
}
/** Every file path under `path` in a source (walkEntries' paths alone). */
export async function walk(source, path = '', limit = 5000) {
    return (await walkEntries(source, path, limit)).map(f => f.path);
}
/** Files picked in a dialog (`picked://<n>`): gone with the page; each pick is a drive of its own. */
let picks = 0;
export class SelectionSource {
    constructor(files) { this.name = 'opened files'; this.id = `picked://${++picks}`; this.picked = new Map([...files].map(f => [f.webkitRelativePath || f.name, f])); }
    async list(path = '') { const prefix = path ? path + '/' : '', out = new Map(); for (const [key, file] of this.picked) {
        if (!key.startsWith(prefix))
            continue;
        const relative = key.slice(prefix.length), name = relative.split('/')[0], dir = relative.includes('/');
        out.set(name, { id: prefix + name, path: prefix + name, name, kind: dir ? 'directory' : 'file', size: dir ? undefined : file.size });
    } return [...out.values()]; }
    async read(path) { const f = this.picked.get(safeRelativePath(path)); if (!f)
        throw Error('file not found'); if (f.size > LIMIT)
        throw Error('viewer file limit: 32 MiB'); const bytes = await f.arrayBuffer(); return { name: f.name, bytes, mime: f.type, path, version: await versionOf(bytes) }; }
}
export class ExampleSource {
    constructor(index, { id = 'examples', name = 'examples' } = {}) { this.index = index; this.id = id; this.name = name; }
    async list(path = '') { const prefix = path ? path + '/' : '', out = new Map(); for (const item of this.index) {
        if (!item.path.startsWith(prefix))
            continue;
        const relative = item.path.slice(prefix.length), name = relative.split('/')[0], dir = relative.includes('/');
        // A folder's `.commandagi/settings.json` is in the index to be read as a level, never shown as a file.
        if (name.startsWith('.'))
            continue;
        out.set(name, { ...item, id: prefix + name, path: prefix + name, name, kind: dir ? 'directory' : 'file' });
    } return [...out.values()].sort((a, b) => a.name.localeCompare(b.name)); }
    // A file the listing names that its URL does not serve (a shipped model the host could not fetch) is named, with the status.
    async read(path) { const item = this.index.find(f => f.path === path); if (!item)
        throw Object.assign(Error(`${this.id}/${path} is not listed`), { status: 404 }); const response = await readFetch(item.url); if (!response.ok)
        throw Object.assign(Error(`${this.id}/${path} does not read: HTTP ${response.status}`), { status: response.status }); const bytes = await response.arrayBuffer(); return { name: path.split('/').at(-1), path, bytes, mime: response.headers.get('content-type') ?? '', version: await versionOf(bytes) }; }
}
/**
 * An error of the desktop app's main process with the status it names: Electron passes only an error's message to the
 * page, so a refusal says its status in it (`[409 taken]`, `[400 into-itself]`: workbench/files.mjs).
 */
function refusedWithStatus(e) {
    const m = /\[(4\d\d) [a-z-]+/.exec(String(e?.message ?? e));
    return m && e && typeof e === 'object' ? Object.assign(e, { status: Number(m[1]) }) : e;
}
export class DesktopSource {
    constructor(root) { this.root = root; this.id = `folder://${root.name}`; this.name = root.name; if (typeof window.commandagi.files.write === 'function')
        // The desktop app's main process checks the expected version and writes (workbench/files.mjs writeScoped).
        this.write = async (path, bytes, opts) => { const expect = expectation(opts, path); try {
            return await window.commandagi.files.write(this.root.id, safeRelativePath(path), new Uint8Array(bytes), { expect });
        }
        catch (e) {
            const c = changedElsewhere(e);
            throw c ? new ChangedElsewhere(path, c.current, expect) : e;
        } }; if (typeof window.commandagi.files.append === 'function')
        // The desktop app's main process checks the expected size and appends (workbench/files.mjs appendScoped).
        this.append = async (path, bytes, opts) => { const expect = expectedSize(opts, path); try {
            const r = await window.commandagi.files.append(this.root.id, safeRelativePath(path), new Uint8Array(bytes), expect === undefined ? undefined : { expectSize: expect });
            return { size: Number.isSafeInteger(r?.size) ? r.size : null };
        }
        catch (e) {
            const m = /\[412 changed-elsewhere size=(\d+)/.exec(String(e?.message ?? e));
            throw m ? grewElsewhere(path, Number(m[1]), expect) : e;
        } }; if (typeof window.commandagi.files.remove === 'function')
        this.remove = (path, { expect } = {}) => window.commandagi.files.remove(this.root.id, safeRelativePath(path), expect === undefined ? undefined : { expect }); if (typeof window.commandagi.files.removeFolder === 'function')
        // The desktop app's main process removes the folder and everything under it (workbench/files.mjs removeFolderScoped).
        this.removeFolder = path => window.commandagi.files.removeFolder(this.root.id, safeRelativePath(path)); if (typeof window.commandagi.files.rename === 'function')
        this.rename = (from, to) => window.commandagi.files.rename(this.root.id, safeRelativePath(from), safeRelativePath(to)).catch(e => { throw refusedWithStatus(e); });
        // The desktop app's main process makes and moves folders (workbench/files.mjs makeFolderScoped, renameScoped).
        // An app whose main process has no `makeFolder` moves files only.
        if (typeof window.commandagi.files.makeFolder === 'function' && typeof window.commandagi.files.rename === 'function') {
            this.folders = true;
            this.makeFolder = async path => void await window.commandagi.files.makeFolder(this.root.id, safeRelativePath(path)).catch(e => { throw refusedWithStatus(e); });
        } }
    list(path = '') { return window.commandagi.files.list(this.root.id, safeRelativePath(path)); }
    async read(path) { const data = await window.commandagi.files.read(this.root.id, safeRelativePath(path)); const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0)).buffer; return { ...data, bytes, version: data.version ?? await versionOf(bytes) }; }
}
/**
 * One account's home in the cloud (`cloud://home/<account>`, docs/addresses.md) as a drive: its plain files (its level
 * is the folder `.commandagi/` of it) through
 * the platform API's account files door (api-worker routes/account-files.ts), reached through the one platform door
 * `/platform/v1/*` — the local host (its key) or the hosted site's worker (the session) forwards; the page never sees
 * a key. A write sends the bytes' SHA-256 (x-content-sha256: the API keeps nothing that differs); a new file is
 * If-None-Match: * (refused when one appeared meanwhile), a replace If-Match "<the version read>" (refused, 412, when
 * the file is no longer that version); a read answers the version (the ETag the writer's hash left, else the hash).
 * `writable` is whether this person may write the account's files (their own; a home the platform says they write);
 * an owner level above the account worked in is read-only here. `allowWrites()` makes a read-only home writable.
 *
 * A writable home takes folder acts (`folders` is true, and only then): `rename(from, to)` moves one file, or one
 * folder with all it holds, as one act of the platform (`POST …/moves`: the file keeps its id and its version, and the
 * path it left reaches it, docs/addresses.md § moved paths), and `makeFolder(path)` makes an empty folder (`POST
 * …/folders/<path>`: the Drive's folder row, no file). Each refusal throws with the door's `status`: 409 the place is
 * taken, 400 a move onto or into itself, 404 nothing is there, 403 or 401 the caller may not write. A delete to the
 * Trash is a rename into `Trash/<when>/` (workbench/trash.js). A listing shows a folder that holds no file.
 */
/** One request body to the account files door at most (the API takes up to 95 MiB; the hosted door holds each request
 *  whole on its way, so a body stays well below a Worker's memory); a larger file goes in parts of this size. */
/** A home this page may not read as its own: signed out (401) or another account's (403). It is read for its public files. */
const refusedHere = status => status === 401 || status === 403;
export const ACCOUNT_BODY_MAX = 32 * 1024 * 1024, ACCOUNT_PART_BYTES = 32 * 1024 * 1024;
/** The bytes of `parts` (an async iterable of byte arrays) again, as pieces of `step` bytes; the last may be shorter. */
async function* pieces(parts, step) {
    let held = new Uint8Array(0);
    for await (const p of parts) {
        const bytes = p instanceof Uint8Array ? p : new Uint8Array(p.buffer ?? p, p.byteOffset ?? 0, p.byteLength);
        if (!held.length && bytes.length === step) {
            yield bytes;
            continue;
        }
        const joined = new Uint8Array(held.length + bytes.length);
        joined.set(held);
        joined.set(bytes, held.length);
        let at = 0;
        for (; joined.length - at >= step; at += step)
            yield joined.subarray(at, at + step);
        held = joined.slice(at);
    }
    if (held.length)
        yield held;
}
/** `secret: true` (a sync pair's declared secret file): the cloud keeps the file marked secret (docs/sync.md § secret files). */
export const SECRET_HEADER = 'x-commandagi-secret';
const secretHeader = opts => (opts?.secret ? { [SECRET_HEADER]: '1' } : {});
export class AccountSource {
    constructor(account, { name = null, writable = false, token = '', fetchImpl = readFetch, bases = pageBases(), listingKey = null, listingStore = null, uploads = null, partBytes = ACCOUNT_PART_BYTES, publicOnly = false } = {}) {
        this.account = account;
        // A home is named by the account's uuid (acct:user:<uuid> and acct:org:<uuid> alike: docs/addresses.md § the cloud).
        this.id = `cloud://home/${String(account).replace(/^acct:(user|org):/, '')}`;
        this.name = name ?? account;
        this.token = token;
        this.fetch = fetchImpl;
        // A large upload's parts, and where its landed parts are kept to resume it (`writeParts`).
        this.uploads = uploads;
        this.partBytes = partBytes;
        // What names this door and credential across instances (a sync round makes its own): its listings are kept by it,
        // and a later round asks only what changed (`syncListing`). Null: every listing is whole.
        this.listingKey = listingKey;
        this.listingStore = listingStore;
        this.marks = new Map(); // path → the whole write it stood on at the last read (rewriteMark)
        this.scoped = new Map(); // prefix → the listing under it (an app that reads one folder does not page the whole drive)
        this.empty = new Map(); // prefix → the folders under it that hold no file, as that listing named them
        // A home this account may not read is read for its public files (publicList), and is known as such once refused.
        // `publicOnly` starts in public mode immediately (e.g. signed-out visitors reading user-commandagi's public folders)
        // so it never sends an unauthenticated request to the private account door (zero 401s).
        this.publicOnly = Boolean(publicOnly);
        this.public = this.publicOnly;
        this.publicFolders = new Map();
        this.ids = new Map(); // path → its Drive id, as a listing named it (a public read and a stored picture go by id)
        this.index = null;
        // The bytes of the versions this page read or wrote (small files only): the base of a save that met a newer
        // version, which the live session merges (docs/sync.md § multiplayer). The last 64 are in memory; every one is
        // also kept in this browser's storage (`bases`, by content id), so a save of a long session still finds its
        // base. The cloud keeps no earlier versions of a file to read it from.
        this.held = new Map();
        this.bases = bases;
        // The writers are made by `allowWrites`: at once for a home this person writes, or when the platform says so
        // of a home that was opened before its answer (workbench app.js `askHomeReach`).
        this.allowWrites = () => {
            // A replace names the version read (If-Match), a new file If-None-Match: * — the platform refuses (412)
            // a file that is no longer that version, as the host does for its drives' files.
            // `entry` (a sync peer's write, docs/sync.md): the journal entry the cloud records with the act.
            // A body in parts (a sync round's large file, adapters/sync.js) goes up as the parts of one upload; its
            // version is the entry's, which the platform checks against the completed file.
            this.write = async (path, bytes, opts) => {
                if (inParts(bytes)) {
                    const version = opts?.entry?.id;
                    if (!version)
                        throw Error(`saving ${path} in ${this.name}: a file in parts names its version (a sync entry)`);
                    await this.writeParts(path, bytes, expectation(opts, path), { 'x-content-sha256': version, ...entryHeader(opts.entry), ...secretHeader(opts) }, opts.onProgress);
                    this.index = null;
                    return { version };
                }
                const expect = expectation(opts, path), data = asBytes(bytes), version = await versionOf(data), entry = { ...entryHeader(opts?.entry), ...secretHeader(opts) };
                if (data.byteLength > ACCOUNT_BODY_MAX) {
                    await this.writeParts(path, { size: data.byteLength, parts: slices(data, ACCOUNT_PART_BYTES) }, expect, { 'x-content-sha256': version, ...entry }, opts?.onProgress);
                    this.index = null;
                    return { version };
                }
                const r = await this.send('PUT', path, data, { 'x-content-sha256': version, ...preconditions(expect), ...entry });
                this.index = null;
                this.hold(version, data);
                return { version: etagVersion(r.headers.get('etag')) ?? version };
            };
            // Many small files in one request (docs/api-worker.md § batch writes), each `{ path, bytes, expect, entry }` as
            // one write names them. → each file's state, in order: `changed` is a file no longer the version named. The
            // Drive is the one the last listing answered for. A refusal throws with its status, and nothing was written.
            this.writeMany = async files => {
                const [, type, id] = /^acct:(user|org):(.+)$/.exec(this.listedAccount ?? '') ?? [];
                if (!type)
                    throw Object.assign(Error(`${this.name}: no listing has named this Drive`), { status: 400 });
                const body = JSON.stringify({ files: files.map(({ path, bytes, expect, entry }) => {
                        const cut = path.lastIndexOf('/');
                        return { path: path.slice(0, Math.max(cut, 0)), name: path.slice(cut + 1), contentType: 'application/octet-stream', data: base64Of(asBytes(bytes)), expect: expect ?? null, ...(entry ? { entry } : {}) };
                    }) });
                const r = await this.fetch(`/platform/v1/drive/batch/write?owner=${type}&ownerScope=${encodeURIComponent(id)}`, { method: 'POST', headers: this.headers({ 'content-type': 'application/json' }), body, cache: 'no-store' });
                if (!r.ok)
                    throw refusedError(`saving ${files.length} files in ${this.name}`, r.status, await r.text(), { write: true });
                this.index = null;
                return (await r.json()).files.map(f => f.state);
            };
            // PATCH makes lines of a strand their markers at the platform, which reads only those lines (docs/sync.md §
            // the right to erase). `version` names the strand after it, and the platform takes only those bytes.
            this.mark = async (path, lines, opts) => {
                await this.send('PATCH', path, new TextEncoder().encode(JSON.stringify({ lines })), { 'content-type': 'application/json', 'x-content-sha256': opts.version, ...preconditions(expectation(opts, path)), ...entryHeader(opts.entry) });
                this.index = null;
                return { version: opts.version };
            };
            // POST appends to a growing file; `expectSize` names the size it has now (412 otherwise). The platform
            // rewrites only the file's open end (at most 256 KiB) and keeps the rest in sealed chunks, so an append
            // costs its tail, not the file (api-worker data/composed-objects.ts). The same append sent again after its
            // first try was stored is answered as done (docs/sync.md § the replica interface, a retried write).
            this.append = async (path, bytes, opts) => {
                // A tail in parts is one append for each part; only the last carries the sync entry, which names the
                // whole file after it (the platform keeps each earlier part's version open until a listing shows one).
                if (inParts(bytes)) {
                    let size = expectedSize(opts, path), last = null, pending = null;
                    for await (const part of bytes.parts) {
                        if (pending) {
                            last = await this.append(path, pending, { expectSize: size });
                            size += pending.byteLength;
                        }
                        pending = part;
                    }
                    return pending ? this.append(path, pending, { expectSize: size, entry: opts?.entry, secret: opts?.secret }) : last;
                }
                const expect = expectedSize(opts, path), data = asBytes(bytes);
                const r = await this.fetch(this.url(path), { method: 'POST', headers: this.headers({ 'content-type': 'application/octet-stream', ...(expect === undefined ? {} : { [SIZE_HEADER_EXPECT]: String(expect) }), ...entryHeader(opts?.entry), ...secretHeader(opts) }), body: data, cache: 'no-store' });
                this.index = null;
                const size = Number(r.headers.get(SIZE_HEADER));
                if (r.status === 412)
                    throw grewElsewhere(`${path} in ${this.name}`, r.headers.has(SIZE_HEADER) && Number.isFinite(size) ? size : null, expect);
                if (!r.ok)
                    throw refusedError(`appending to ${path} in ${this.name}`, r.status, await r.text(), { write: true });
                return { size: r.headers.has(SIZE_HEADER) && Number.isFinite(size) ? size : null, version: etagVersion(r.headers.get('etag')) };
            };
            // DELETE with If-Match removes only that version (412 when it changed since it was read). With an
            // `entry` and `expect: null` it records a removal where no file is (If-None-Match: *; 412 when one is).
            this.remove = async (path, { expect, entry } = {}) => { await this.send('DELETE', path, undefined, { ...(expect === undefined || expect === null ? (entry && expect === null ? preconditions(null) : {}) : preconditions(expect)), ...entryHeader(entry) }); this.index = null; };
            // DELETE /account/folders/<path> removes one folder and everything under it, for good (the Trash, emptied;
            // a folder a delete left empty). The home's root is never removed.
            this.removeFolder = async path => {
                const at = safeRelativePath(path);
                if (!at)
                    throw Error(`a home's root folder is not removed`);
                const base = this.url('').replace(/\/files$/, '/folders');
                const r = await this.fetch(`${base}/${at.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE', headers: this.headers(), cache: 'no-store' });
                this.index = null;
                if (!r.ok)
                    throw refusedError(`removing ${at} in ${this.name}`, r.status, await r.text(), { write: true });
            };
            // POST /account/moves { from, to }: one file, or one folder with all it holds, moves in one step of the
            // platform (never a copy and a removal). What this page kept by path follows: a file's Drive id goes to
            // its path now, and the whole write a path stood on is read again.
            this.rename = async (from, to) => {
                const a = safeRelativePath(from), b = safeRelativePath(to);
                if (!a || !b)
                    throw Object.assign(Error(`a home's root folder is not moved`), { status: 400 });
                if (this.public)
                    throw Object.assign(Error(`${this.name} is read for its public files: nothing moves in it`), { status: 403 });
                const r = await this.fetch(this.url('').replace(/\/files$/, '/moves'), { method: 'POST', headers: this.headers({ 'content-type': 'application/json' }), body: JSON.stringify({ from: a, to: b }), cache: 'no-store' });
                this.index = null;
                if (!r.ok)
                    throw refusedError(`moving ${a} to ${b} in ${this.name}`, r.status, await r.text(), { write: true });
                const under = path => path === a || path.startsWith(`${a}/`);
                for (const [path, id] of [...this.ids])
                    if (under(path)) {
                        this.ids.delete(path);
                        this.ids.set(b + path.slice(a.length), id);
                    }
                for (const path of [...this.marks.keys()])
                    if (under(path))
                        this.marks.delete(path);
            };
            // POST /account/folders/<path> makes one empty folder: the Drive's own folder row, no file in it.
            this.makeFolder = async path => {
                const at = safeRelativePath(path);
                if (!at)
                    throw Object.assign(Error(`a home's root folder is there already`), { status: 409 });
                if (this.public)
                    throw Object.assign(Error(`${this.name} is read for its public files: no folder is made in it`), { status: 403 });
                const base = this.url('').replace(/\/files$/, '/folders');
                const r = await this.fetch(`${base}/${at.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', headers: this.headers(), cache: 'no-store' });
                this.index = null;
                if (!r.ok)
                    throw refusedError(`making the folder ${at} in ${this.name}`, r.status, await r.text(), { write: true });
            };
            this.folders = true;
        };
        if (writable)
            this.allowWrites();
    }
    /**
     * The cloud replica's listing under `folder` for a sync round (docs/sync.md § the replica interface):
     * `{ entries: { <path>: { id, size, ver, anc } }, restored }`, paths relative to this home. The platform keeps
     * the journal; this reads no file.
     */
    async syncListing(folder = '', { deadline = null, past = null, rules = '' } = {}) {
        // By door, credential, folder and ignore rules (`listingKey`): two accounts of one door, or two platforms, never
        // share one, and a rule taken back lists what it left out. `past(path)`: where to go on from a path in a folder
        // the caller does not hold.
        const base = this.url().replace(/\/files$/, '/sync'), key = this.listingKey === null ? null : `${this.listingKey}|${base}|${folder}|${rules}`;
        const store = this.listingStore ?? MEMORY_LISTING_STORE;
        const held = key === null ? null : await store.getMeta(key);
        if (held && Date.now() - held.at < FULL_LISTING_EVERY_MS) {
            const changed = await this.syncChanges(base, folder, held, { deadline });
            if (changed) {
                await store.applyChanges(key, { entries: changed.entries, gone: changed.gone, cursor: changed.cursor });
                return { entries: await store.getEntries(key), restored: changed.restored };
            }
        }
        const entries = {}, restored = [];
        let after = null, cursor = null;
        do {
            // A listing that pages on and on ends at the round's deadline, saying what it had read: a provider that
            // answers with a new cursor forever must not hold the pair's round (nor the rounds after it).
            if (deadline !== null && Date.now() > deadline)
                throw Error(`listing ${this.name} for sync: the round's deadline passed after ${Object.keys(entries).length} file(s)`);
            const page = await this.listingPage(`${base}?limit=1000${folder ? `&prefix=${encodeURIComponent(folder)}` : ''}${after ? `&after=${encodeURIComponent(after)}` : ''}`, deadline);
            // The first page's cursor: a change made while the pages are read is after it, so the next ask has it.
            if (cursor === null && Number.isSafeInteger(page.cursor))
                cursor = page.cursor;
            Object.assign(entries, page.entries);
            restored.push(...page.restored);
            after = page.next && (past?.(page.next) ?? page.next);
        } while (after);
        if (key !== null && cursor !== null)
            await store.replace(key, { entries, cursor, at: Date.now() });
        else if (key !== null)
            await store.delete(key);
        return { entries, restored };
    }
    /**
     * What changed in `folder` since the listing `held` (`GET …/sync?since=<cursor>`) → `{ entries, gone, restored,
     * cursor }` (only the deltas), or null when the platform says to list whole again (`reset`: the cursor is older than
     * the changes it keeps). Reads are bounded by what changed: a page of at most 1,000 changes, asked on while `more`.
     */
    async syncChanges(base, folder, held, { deadline = null } = {}) {
        const entries = {}, gone = new Set(), restored = [];
        let cursor = held.cursor;
        for (;;) {
            if (deadline !== null && Date.now() > deadline)
                throw Error(`listing ${this.name} for sync: the round's deadline passed while it read the changes`);
            const page = await this.listingPage(`${base}?since=${cursor}&limit=1000${folder ? `&prefix=${encodeURIComponent(folder)}` : ''}`, deadline);
            if (page.reset || !Number.isSafeInteger(page.cursor))
                return null;
            for (const [p, entry] of Object.entries(page.entries ?? {})) {
                gone.delete(p);
                entries[p] = entry;
            }
            for (const p of page.gone ?? []) {
                delete entries[p];
                gone.add(p);
            }
            restored.push(...(page.restored ?? []));
            cursor = page.cursor;
            if (!page.more)
                return { entries, gone: [...gone], restored, cursor };
        }
    }
    /** One page of a sync listing, asked again after a 503's Retry-After while the round's deadline allows. */
    async listingPage(url, deadline) {
        let r = await this.fetch(url, { headers: this.headers(), cache: 'no-store' });
        // 503: the platform's database is unavailable for a moment (a nightly export, a reset; docs/sync.md § the
        // replica interface). The page is asked again after its Retry-After, so the pages already read are kept.
        // A listing is a read, so asking again is safe. Any other refusal ends the round.
        for (let tries = 1; r.status === 503 && tries < LISTING_TRIES; tries++) {
            const wait = Math.min(Number(r.headers.get('retry-after')) || 2, 30) * 1000;
            if (deadline !== null && Date.now() + wait > deadline)
                break;
            await r.body?.cancel();
            await new Promise(done => setTimeout(done, wait));
            r = await this.fetch(url, { headers: this.headers(), cache: 'no-store' });
        }
        if (!r.ok)
            throw refusedError(`listing ${this.name} for sync`, r.status, await r.text());
        const page = await r.json();
        this.listedAccount = page.account;
        return page;
    }
    /**
     * Which whole write the file stood on when this page last read it (the platform says with every read:
     * `x-commandagi-rewrite`; '' for a file that was never written whole since), or undefined before any read. An
     * append keeps it and an erasure of a record, which keeps the file's size, changes it. `followFile` polls with it.
     */
    rewriteMark(path) { return this.marks.get(path); }
    /**
     * The bytes of a file, or the part `from`..`to` of them (a growing file's tail is read this way). A home read for its
     * public files (another account's) is read through the public door, as `read` is: a refusal of the account's door
     * is no refusal of a public file.
     */
    async readBytes(path, { from = 0, to } = {}) {
        const part = from > 0 || to !== undefined;
        if (part && to !== undefined && to <= from)
            return new Uint8Array(0);
        const range = part ? { range: `bytes=${from}-${to === undefined ? '' : to - 1}` } : {};
        if (this.public && !(await this.sharedAt(path)))
            return this.publicBytes(path, range);
        const r = await this.fetch(this.url(path), { headers: this.headers(range), cache: 'no-store' });
        if (refusedHere(r.status)) {
            await r.body?.cancel();
            this.public = true;
            return this.publicBytes(path, range);
        }
        if (!r.ok)
            throw refusedError(`reading ${path} in ${this.name}`, r.status);
        this.marks.set(path, r.headers.get(REWRITE_HEADER) ?? '');
        return new Uint8Array(await r.arrayBuffer());
    }
    /**
     * `commandagi check` of a requirements file, a system, an interface or a process flow of this home, run by the
     * platform on the account's files (api-worker routes/account-systems.ts) → its report. A refusal throws its words.
     */
    async systemsCheck(path) {
        const r = await this.fetch(`/platform/v1/accounts/${encodeURIComponent(this.account)}/systems/check`, { method: 'POST', headers: this.headers({ 'content-type': 'application/json' }), body: JSON.stringify({ path: safeRelativePath(path) }), cache: 'no-store' });
        const body = await r.json().catch(() => null);
        if (!r.ok)
            throw doorRefusal(r, body?.error);
        return body;
    }
    /**
     * The roll-ups of designs of this home, priced by the platform as a host prices them (api-worker
     * `POST /accounts/<id>/design-rollups`): the same call and answer as `HostSource.designRollups`. Throws the reason.
     */
    async designRollups(items, { signal } = {}) {
        const r = await this.fetch(`/platform/v1/accounts/${encodeURIComponent(this.account)}/design-rollups`, { method: 'POST', headers: this.headers({ 'content-type': 'application/json' }), body: JSON.stringify({ items: items.map(it => ({ ...it, path: safeRelativePath(it.path) })) }), cache: 'no-store', signal });
        return rollupAnswer(r);
    }
    /** Git in the repository `folder` (a path of this home) is in, run by the platform on the account's files. */
    async git(method, op, { folder = '', query = {}, body } = {}) {
        const params = new URLSearchParams({ folder, ...query });
        const r = await gitAnswer(await this.fetch(`/platform/v1/accounts/${encodeURIComponent(this.account)}/git/${op}?${params}`, gitRequest(this.headers(), method, body)));
        // A switch, a merge or a discard wrote files: what was listed is not trusted.
        if (method !== 'GET')
            this.index = null;
        return r;
    }
    /**
     * The semantic diff of a design of this home, made by the platform (api-worker routes/account-design-diff.ts;
     * docs/engineering.md § what changed): the same call and answer as a host's drive (`HostSource.designDiff`).
     */
    async designDiff(path, { from, to, other } = {}) {
        const params = new URLSearchParams({ path: safeRelativePath(path), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(other ? { other: safeRelativePath(other) } : {}) });
        const r = await this.fetch(`/platform/v1/accounts/${encodeURIComponent(this.account)}/design-diff?${params}`, { headers: this.headers(), cache: 'no-store' });
        const body = await r.json().catch(() => ({}));
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /** A change proposal's review of this home (`GET /accounts/<id>/change-review`): what each change does, its checks before and after. */
    async changeReview(taskPath) {
        const r = await this.fetch(`/platform/v1/accounts/${encodeURIComponent(this.account)}/change-review?${new URLSearchParams({ path: safeRelativePath(taskPath) })}`, { headers: this.headers(), cache: 'no-store' });
        const body = await r.json().catch(() => ({}));
        if (!r.ok)
            throw doorRefusal(r, body.error);
        return body;
    }
    /** The listing cached for the whole level; a write drops it and every folder's (one thing changed, none is trusted). */
    get index() { return this._index ?? null; }
    set index(value) { this._index = value; if (value === null) {
        this.scoped?.clear();
        this.empty?.clear();
    } }
    url(path = '') { return `/platform/v1/accounts/${encodeURIComponent(this.account)}/files${path ? '/' + safeRelativePath(path).split('/').map(encodeURIComponent).join('/') : ''}`; }
    headers(extra = {}) { return { 'x-commandagi-window': this.token, ...extra }; }
    /** A bounded entity page of an indexed graph, through this source's current cloud identity and authority.
     * @param {string} path
     * @param {import('../../domain/world/contracts.js').FileGraphPageQuery} query
     * @param {{signal?: AbortSignal}} options
     * @returns {Promise<import('../../domain/world/contracts.js').FileGraphPage>}
     */
    async graphPage(path, query = {}, { signal } = {}) {
        const account = this.listedAccount ?? this.account;
        const [, type, id] = /^acct:(user|org):(.+)$/.exec(account) ?? [];
        const params = new URLSearchParams({ path: safeRelativePath(path), owner: type ?? 'user' });
        if (id || account !== 'me') params.set('ownerScope', id ?? account);
        for (const [key, value] of Object.entries(query))
            if (['mode', 'q', 'node', 'limit', 'after', 'types', 'sourceIndex'].includes(key) && value !== undefined && value !== null)
                params.set(key, Array.isArray(value) ? value.join(',') : String(value));
        const response = await this.fetch(`/platform/v1/research/graph/query?${params}`, { headers: this.headers(), cache: 'no-store', signal });
        if (!response.ok) throw refusedError('reading the graph', response.status);
        return response.json();
    }
    /**
     * A file above one request body, in parts (the API's large upload: begin → parts → complete). The begin names what
     * it replaces as a single write does (If-Match "<version read>", or If-None-Match: * for a new file) and a replace
     * names it again on complete, so a file changed elsewhere meanwhile is refused (412), never overwritten. Parts
     * go in order; the platform hashes them as they arrive and the complete names the whole file's hash (`named`: x-content-sha256, and a sync peer's entry; 409 when it differs), and the completed size must be ours. `onProgress({ sent, total })` is called after each part.
     *
     * The parts sent are `this.partBytes` each, whatever pieces `body.parts` yields. With `this.uploads` (a store of
     * { get, set, drop } by key) an upload resumes: each part that lands is kept with its upload, and a later write of
     * the same version over the same version goes on from the part after it (2026-11-23: three 3 GB renders started
     * again from their first byte after every cut on a 1.7 Mbit/s uplink, and never landed). The source is still read
     * whole, so its hash is checked. An upload the platform refused, or one whose file changed, is abandoned
     * (DELETE ?uploadId=); one cut by the network is kept for the next write.
     */
    async writeParts(path, body, expect, named = {}, onProgress = undefined) {
        const call = (method, query, body, extra = {}) => this.fetch(`${this.url(path)}?${query}`, { method, headers: this.headers(extra), body, cache: 'no-store' });
        const fail = async (what, r) => { if (r.status === 412)
            throw new ChangedElsewhere(`${path} in ${this.name}`, null, expect); throw refusedError(`saving ${path} in ${this.name}: ${what}`, r.status, await r.text(), { write: true }); };
        const step = this.partBytes, version = named['x-content-sha256'];
        const key = this.uploads && version ? `${this.account}|${path}|${version}|${expect ?? 'new'}|${step}` : null;
        let held = key ? await this.uploads.get(key) : null;
        if (held && (!held.uploadId || !Array.isArray(held.parts)))
            held = null;
        let uploadId = held?.uploadId;
        if (!uploadId) {
            const begun = await call('POST', 'uploads', undefined, { 'content-type': 'application/octet-stream', ...preconditions(expect) });
            if (!begun.ok)
                await fail('begin', begun);
            ({ uploadId } = await begun.json());
        }
        const id = encodeURIComponent(uploadId), parts = [...(held?.parts ?? [])];
        let size;
        try {
            let n = 1, sent = 0;
            onProgress?.({ sent, total: body.size });
            for await (const part of pieces(body.parts, step)) {
                // A part the upload already holds is read (the hash) and not sent again.
                if (n > parts.length) {
                    const r = await call('PUT', `uploadId=${id}&part=${n}`, part, { 'content-type': 'application/octet-stream' });
                    if (!r.ok)
                        await fail(`part ${n}`, r);
                    parts.push(await r.json());
                    if (key)
                        await this.uploads.set(key, { uploadId, parts, at: Date.now() });
                }
                sent += part.byteLength;
                onProgress?.({ sent, total: body.size });
                n++;
            }
            const done = await call('POST', `uploadId=${id}&complete`, JSON.stringify({ parts }), { 'content-type': 'application/json', ...(expect === null ? {} : preconditions(expect)), ...named });
            if (!done.ok)
                await fail('complete', done);
            ({ size } = await done.json());
        }
        catch (e) {
            // A refusal (a 4xx, or the file changed) ends the upload; a network cut or a server's 5xx leaves it to resume.
            const refused = e instanceof ChangedElsewhere || (e?.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429);
            if (!key || refused) {
                if (key)
                    await this.uploads.drop(key);
                await call('DELETE', `uploadId=${id}`).catch(() => { });
            }
            throw e;
        }
        if (key)
            await this.uploads.drop(key);
        if (size !== body.size)
            throw Error(`saving ${path} in ${this.name}: the platform kept ${size} bytes of ${body.size}; what the file holds now is unknown`);
    }
    async send(method, path, bytes, extra = {}) { const r = await this.fetch(this.url(path), { method, headers: this.headers({ ...(bytes ? { 'content-type': 'application/octet-stream' } : {}), ...extra }), body: bytes, cache: 'no-store' }); if (r.status === 412)
        throw new ChangedElsewhere(`${path} in ${this.name}`, null, null); if (!r.ok)
        throw refusedError(`${method === 'DELETE' ? 'removing' : 'saving'} ${path} in ${this.name}`, r.status, await r.text(), { write: true }); return r; }
    /**
     * Every file of the level ({ path, size, version }: the version is the SHA-256 of the bytes, kept by the platform),
     * paged from the listing API; with a `prefix`, only the folder's (kept apart). `fresh`: list again, not from what
     * is kept (a reader that follows files another replica writes: a live run).
     */
    async files(prefix = '', { fresh = false } = {}) {
        if (!fresh && !prefix && this.index)
            return this.index;
        if (!fresh && prefix && this.scoped.has(prefix))
            return this.scoped.get(prefix);
        if (this.public && !(await this.sharedAt(prefix)))
            return this.publicFiles(prefix);
        const out = [], empty = [];
        let after = null;
        do {
            const r = await this.fetch(`${this.url()}?limit=5000&folders=1${prefix ? `&prefix=${encodeURIComponent(prefix)}` : ''}${after ? `&after=${encodeURIComponent(after)}` : ''}`, { headers: this.headers(), cache: 'no-store' });
            if (refusedHere(r.status)) {
                this.public = true;
                return this.publicFiles(prefix);
            }
            if (!r.ok)
                throw refusedError(`listing ${this.name}`, r.status);
            const page = await r.json();
            out.push(...page.files.map(f => ({ path: f.path, size: f.size, version: f.version ?? null })));
            // The folders that hold no file come with the first page: no file's path names them.
            empty.push(...(page.folders ?? []));
            for (const f of page.files)
                if (f.id)
                    this.ids.set(f.path, f.id);
            after = page.next;
        } while (after);
        if (prefix)
            this.scoped.set(prefix, out);
        else
            this.index = out;
        this.empty.set(prefix, empty);
        return out;
    }
    async list(path = '', { fresh = false } = {}) {
        const dir = path.replace(/^\/+|\/+$/g, '');
        if (this.public && !(await this.sharedAt(dir)))
            return this.publicList(dir);
        try {
            const entries = await new ExampleSource(await this.files(dir, { fresh })).list(path);
            // A folder that holds no file is in the listing by its own row (`folders` of the page).
            const under = dir ? dir + '/' : '', names = new Set(entries.map(e => e.name));
            for (const folder of this.empty.get(dir) ?? []) {
                const name = folder.startsWith(under) ? folder.slice(under.length).split('/')[0] : '';
                if (!name || name.startsWith('.') || names.has(name))
                    continue;
                names.add(name);
                entries.push({ id: under + name, path: under + name, name, kind: 'directory' });
            }
            return entries.sort((a, b) => a.name.localeCompare(b.name));
        }
        catch (e) {
            // Refused here (files() then knows the home is read for its public files), and read one folder at a time.
            if (!refusedHere(e.status) && !this.public)
                throw e;
            this.public = true;
            return this.publicList(dir);
        }
    }
    /**
     * A home this account may not read is read for what its owner made public (docs/namespace.md § CAD assets: the
     * library's folders are public files of CommandAGI's own account): one folder at a time, through the Drive's public
     * listing, each file by its id. Read only.
     */
    /**
     * The folders of this home shared with this page's person (`GET /drive/shared-folders`: to the person, or to an
     * organisation they are a member of; docs/shares.md § a folder share to an organisation), asked once, when the home
     * refused to be read whole. Each is read through the account door, as the home's own files are; the rest of the
     * home is read for its public files. Signed out, or with no share here, it is no folder.
     */
    sharedHere() {
        if (this.publicOnly)
            return Promise.resolve([]);
        return this.sharedPaths ??= this.fetch('/platform/v1/drive/shared-folders', { headers: this.headers(), cache: 'no-store' })
            .then(r => (r.ok ? r.json() : { folders: [] }))
            .then(j => (j.folders ?? []).map(f => String(f?.address ?? '')).filter(a => a.startsWith(`${this.id}/`)).map(a => a.slice(this.id.length + 1)))
            .catch(() => []);
    }
    /** Whether `path` of this home is in a folder shared with this page's person (sharedHere). */
    async sharedAt(path) {
        const p = String(path ?? '').replace(/^\/+|\/+$/g, '');
        return (await this.sharedHere()).some(s => p === s || p.startsWith(`${s}/`));
    }
    /** The query that names this home to the Drive's public routes, with `path` when given. */
    publicQuery(path) {
        const owner = /^acct:org:/.test(this.account) ? 'org' : 'user', scope = String(this.account).replace(/^acct:(user|org):/, '');
        return new URLSearchParams({ owner, ownerScope: scope, ...(path ? { path } : {}) });
    }
    async publicList(dir) {
        let listing = this.publicFolders.get(dir);
        if (!listing) {
            listing = this.fetch(`/platform/v1/drive/public?${this.publicQuery(dir)}`, { headers: this.headers(), cache: 'no-store' }).then(async r => {
                if (!r.ok)
                    throw refusedError(`listing ${this.name}${dir ? '/' + dir : ''}`, r.status);
                const entries = ((await r.json()).files ?? []).filter(f => f.name && !f.name.startsWith('.')).map(f => ({ id: f.id, name: f.name, path: dir ? `${dir}/${f.name}` : f.name, kind: f.type === 'folder' ? 'directory' : 'file', ...(typeof f.size === 'number' ? { size: f.size } : {}), ...(f.updatedAt ? { mtime: f.updatedAt } : {}), ...(f.createdAt ? { created: f.createdAt } : {}), ...(f.title ? { title: f.title } : {}), ...(f.provenance ? { provenance: f.provenance } : {}) })).sort((a, b) => a.name.localeCompare(b.name));
                for (const e of entries) {
                    if (e.id && e.kind === 'file')
                        this.ids.set(e.path, e.id);
                    // A connector's entry its source pictures (provenance.picture) is shown through the platform's route.
                    // Entries that name one picture (a folder's files inherit it) share the first one's address: one
                    // request, and a folder's plate holds it once.
                    else if (!e.id && e.provenance?.picture) {
                        const first = (this.pictureAt ??= new Map()).get(e.provenance.picture) ?? e.path;
                        this.pictureAt.set(e.provenance.picture, first);
                        (this.pictured ??= new Map()).set(e.path, first);
                    }
                }
                // A folder on the way to a folder shared with this person is listed too, so they can walk down to it.
                const under = dir ? `${dir}/` : '', names = new Set(entries.map(e => e.name));
                for (const shared of await this.sharedHere()) {
                    const name = shared.startsWith(under) ? shared.slice(under.length).split('/')[0] : '';
                    if (!name || names.has(name))
                        continue;
                    names.add(name);
                    entries.push({ id: null, name, path: under + name, kind: 'directory' });
                }
                return entries.sort((a, b) => a.name.localeCompare(b.name));
            });
            listing.catch(() => this.publicFolders.delete(dir));
            this.publicFolders.set(dir, listing);
        }
        return listing;
    }
    /**
     * Every public file under `dir` in one listing (`GET /drive/public?recursive=1`): { path, size, id } each, kept
     * per folder for this page. A library indexes a folder of thousands of files this way, where a walk asks for each
     * folder in turn. A platform that does not list recursively answers its plain listing: that is refused here, and
     * the caller walks (walkEntries).
     */
    publicFiles(dir = '') {
        const at = String(dir ?? '').replace(/^\/+|\/+$/g, '');
        this.publicTrees ??= new Map();
        if (!this.publicTrees.has(at)) {
            const asked = this.fetch(`/platform/v1/drive/public?${this.publicQuery(at)}&recursive=1`, { headers: this.headers(), cache: 'no-store' }).then(async r => {
                if (!r.ok)
                    throw refusedError(`listing ${this.name}${at ? '/' + at : ''}`, r.status);
                const body = await r.json();
                if (body.recursive !== true)
                    throw Error(`listing ${this.name}${at ? '/' + at : ''}: the platform lists one folder at a time`);
                return (body.files ?? []).map(f => ({ path: f.path ? `${f.path}/${f.name}` : f.name, size: f.size ?? 0, id: f.id ?? null })).filter(f => !f.path.split('/').some(s => s.startsWith('.'))).map(f => {
                    if (f.id)
                        this.ids.set(f.path, f.id);
                    return f;
                });
            });
            asked.catch(() => this.publicTrees.delete(at));
            this.publicTrees.set(at, asked);
        }
        return this.publicTrees.get(at);
    }
    /**
     * The Drive's stored picture of a file whose Drive id this page has listed (docs/suggestions.md § the hosted
     * renderer), in `theme`, or a connector entry's source picture (docs/libraries.md § folder pictures), or null. The
     * Drive draws it once on its renderer and keeps it; a page draws nothing.
     */
    pictureUrl(path, theme = 'dark') {
        const p = safeRelativePath(path), id = this.ids.get(p);
        if (id)
            return `/platform/v1/drive/${encodeURIComponent(id)}/thumbnail?theme=${theme === 'light' ? 'light' : 'dark'}`;
        // A public connector mount's folder or file that its source pictures: the source's own picture, from our origin.
        const pictured = this.pictured?.get(p);
        return pictured !== undefined ? `/platform/v1/drive/public/picture?${this.publicQuery(pictured)}` : null;
    }
    /** A part of a public file (`range`: the header, or none for all of it), by its path, as `publicRead` reads it. */
    async publicBytes(path, range) {
        const p = safeRelativePath(path), known = this.ids.get(p);
        const r = await this.fetch(known ? `/platform/v1/drive/${encodeURIComponent(known)}/content` : `/platform/v1/drive/public/content?${this.publicQuery(p)}`, { headers: this.headers(range), cache: 'no-store' });
        if (!r.ok)
            throw refusedError(`reading ${path} in ${this.name}`, r.status);
        const bytes = new Uint8Array(await r.arrayBuffer()), asked = /^bytes=(\d+)-(\d*)$/.exec(range?.range ?? '');
        // A door that answers the whole file to a range (200, not 206): the part is cut here, as the host cuts it.
        if (!asked || r.status === 206)
            return bytes;
        const from = Number(asked[1]), to = asked[2] ? Number(asked[2]) + 1 : bytes.length;
        if (from > 0 && from >= bytes.length)
            throw Object.assign(Error(`${path}: HTTP 416`), { status: 416, size: bytes.length });
        return bytes.subarray(from, Math.max(from, Math.min(to, bytes.length)));
    }
    async publicRead(path) {
        const p = safeRelativePath(path), at = p.lastIndexOf('/'), known = this.ids.get(p);
        const entry = { id: known ?? null, name: p.slice(at + 1) };
        // A public file is read by its path (a file of a public mount has no Drive id), or by the id a listing gave it.
        // Its folder's listing is not asked first: a listing is the folder's first 5 000 files (one of Objaverse's
        // holds more), and its megabyte held every read of the folder back (docs/libraries.md § public mounts).
        const r = await this.fetch(entry.id ? `/platform/v1/drive/${encodeURIComponent(entry.id)}/content` : `/platform/v1/drive/public/content?${this.publicQuery(p)}`, { headers: this.headers(), cache: 'no-store' });
        if (r.status === 404)
            throw Error(`${path} in ${this.name}: not found`);
        if (!r.ok)
            throw refusedError(`reading ${path} in ${this.name}`, r.status);
        const bytes = await r.arrayBuffer();
        return { name: entry.name, path, bytes, mime: r.headers.get('content-type') ?? '', version: await versionOf(bytes) };
    }
    /**
     * The index of the folder `path` when it is a catalog the platform indexes (a public mount of SimReady assets:
     * docs/libraries.md § SimReady assets), else null. Its paths are this home's. Kept per folder for this page.
     */
    catalogIndex(path) {
        const dir = String(path ?? '').replace(/^\/+|\/+$/g, '');
        this.indexes ??= new Map();
        if (!this.indexes.has(dir)) {
            const asked = this.fetch(`/platform/v1/drive/public/index?${this.publicQuery(dir)}`, { headers: this.headers(), cache: 'no-store' }).then(async r => (r.ok ? (await r.json()).index ?? null : null));
            asked.catch(() => this.indexes.delete(dir));
            this.indexes.set(dir, asked);
        }
        return this.indexes.get(dir);
    }
    /** Whether a file is there, from a listing of that one path (answers 200 either way: a reader of a file that may
     *  not exist yet — recents.json of a new account — asks this first instead of reading into a 404). */
    async exists(path) { const p = safeRelativePath(path); if (!this.public) {
        const all = await this.files(p).catch(e => { if (!this.public)
            throw e; return []; });
        if (!this.public)
            return all.some(f => f.path === p);
    } const at = p.lastIndexOf('/'), dir = at < 0 ? '' : p.slice(0, at);
        // A folder shared with the person is listed through the account door, as its read is: not among the public files.
        if (await this.sharedAt(dir))
            return (await this.list(dir).catch(() => [])).some(f => f.path === p);
        return (await this.publicList(dir).catch(() => [])).some(f => f.path === p); }
    /**
     * A file's bytes. A path that was renamed or moved answers the file where it is now (docs/addresses.md § moved
     * paths): `movedTo` is that path, and `path` stays the one asked for. A write never follows: a save names `movedTo`.
     */
    async read(path) { if (this.public && !(await this.sharedAt(path)))
        return this.publicRead(path); const r = await this.fetch(this.url(path), { headers: this.headers(), cache: 'no-store' }); if (refusedHere(r.status)) {
        this.public = true;
        return this.publicRead(path);
    } // A file of a public mount in the account's own home (assets/polyhaven/…) is no file of its Drive: the account's
    // files route does not know it, and the public route reads it by its path, as it does for every other account.
    if (r.status === 404) {
        const mounted = await this.publicRead(path).catch(() => null);
        if (mounted)
            return mounted;
    } if (!r.ok)
        throw refusedError(`reading ${path} in ${this.name}`, r.status); const bytes = await r.arrayBuffer(), version = etagVersion(r.headers.get('etag')) ?? await versionOf(bytes); this.hold(version, new Uint8Array(bytes)); this.marks.set(path, r.headers.get(REWRITE_HEADER) ?? ''); const movedTo = movedPath(r.headers.get(MOVED_TO_HEADER)); return { name: (movedTo ?? path).split('/').at(-1), path, bytes, mime: r.headers.get('content-type') ?? '', version, ...(movedTo ? { movedTo } : {}) }; }
    /** Keep the bytes of a version this page read or wrote (at most 1 MiB): 64 versions in memory, the rest in `bases`. */
    hold(version, bytes, { kept = false } = {}) {
        if (!version || bytes.byteLength > LIVE_BASE_MAX)
            return;
        this.held.delete(version);
        this.held.set(version, bytes.slice());
        while (this.held.size > 64)
            this.held.delete(this.held.keys().next().value);
        if (!kept)
            this.bases?.put(version, bytes);
    }
    /** The bytes of a version this page read or wrote, or null: from memory, else from this browser's storage. */
    async bytesAt(version) {
        if (!version)
            return null;
        const here = this.held.get(version);
        if (here)
            return here;
        const kept = await this.bases?.get(version);
        if (kept)
            this.hold(version, kept, { kept: true });
        return kept ?? null;
    }
    /** The file's live session (live-session.js): every write of it, and the people in it. */
    live(path) { return openLive(this.liveUrl(path)); }
    liveUrl(path) { return this.url(path).replace(/\/files\//, '/live/'); }
    /**
     * A save of `held` merged with another person's edit wrote `version`: until this page reads that version, its
     * editor still holds `held`, so `held` is the base of its next save; and its readers here read the file again.
     */
    merged(path, version, held) {
        this.hold(version, asBytes(held));
        changedHere(this.liveUrl(path));
    }
}
/** How many of its own last versions of a file a page knows as its saves (`HostSource.followed`). */
const OWN_VERSIONS = 8;
/** The largest file whose versions a page keeps to merge a save (docs/sync.md § multiplayer). */
const LIVE_BASE_MAX = 1 << 20;
/** How many versions this browser keeps for merges, across every page and home (the oldest go first). */
const KEPT_BASES = 512;
/**
 * The versions a page read or wrote, kept in this browser's IndexedDB by content id (docs/sync.md § multiplayer):
 * `{ put(version, bytes), get(version) → bytes | null }`. A content id names the same bytes in every file and home, so
 * one store serves them all. Storage the browser refuses, a private window or no IndexedDB (a test in Node) keeps
 * nothing here: every call answers as if the version was never kept.
 */
export function pageBases(idb = globalThis.indexedDB) {
    if (!idb?.open)
        return null;
    let opened = null;
    const db = () => opened ??= new Promise((resolve, reject) => {
        const r = idb.open('commandagi-merge-bases', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('bases').createIndex('at', 'at');
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
    }).catch(() => null);
    const done = tx => new Promise(resolve => { tx.oncomplete = () => resolve(true); tx.onerror = tx.onabort = () => resolve(false); });
    return {
        async put(version, bytes) {
            try {
                const d = await db();
                if (!d)
                    return;
                const tx = d.transaction('bases', 'readwrite'), store = tx.objectStore('bases');
                store.put({ bytes: new Uint8Array(bytes).slice(), at: Date.now() }, version);
                // The oldest go once there are more than the browser keeps.
                const count = store.count();
                count.onsuccess = () => {
                    let over = count.result - KEPT_BASES;
                    if (over <= 0)
                        return;
                    store.index('at').openKeyCursor().onsuccess = ev => {
                        const c = ev.target.result;
                        if (!c || over-- <= 0)
                            return;
                        store.delete(c.primaryKey);
                        c.continue();
                    };
                };
                await done(tx);
            }
            catch { /* not kept */ }
        },
        async get(version) {
            try {
                const d = await db();
                if (!d)
                    return null;
                const r = d.transaction('bases').objectStore('bases').get(version);
                const row = await new Promise(resolve => { r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(null); });
                return row?.bytes instanceof Uint8Array ? row.bytes : null;
            }
            catch {
                return null;
            }
        },
    };
}
/**
 * A SHARE LINK as a source (docs/shares.md): the one file or folder a link reaches, READ-ONLY — no write, append,
 * remove or rename exist here, and the platform refuses them anyway (405). Reached through the one platform door
 * (`/platform/v1/shares/<token>/…`, `domain/world/shares.js sharePath`), signed in or not: the token is the authority,
 * and no credential of the viewer's is needed. Paths are the owner's own (`runs/<run>/run.json`), so a run, a world or
 * a circuit pair reads as it does in the owner's files; anything outside the link is not listed and answers 404.
 * A file the browser plays by address (`PLAYABLE`: video, audio) is not read whole: `read` answers its address
 * (`href`) and empty bytes, and the player reads it in byte ranges.
 */
export class ShareSource {
    /**
     * `retryMs`: the wait before a listing that failed (HTTP 5xx or 429, or no answer) or is pending is asked again, and
     * `waitMaxMs`: how long the source asks before it gives up. `onWait({ state: 'pending' | 'failed', message,
     * retryMs })` is told at each wait, and `onWait(null)` when the wait ends.
     */
    constructor(token, manifest, { fetchImpl = readFetch, retryMs = null, waitMaxMs = 10 * 60_000, onWait = null } = {}) {
        this.token = token;
        this.manifest = manifest;
        this.id = `share://${token}`;
        this.name = manifest?.title ?? 'shared';
        this.fetch = fetchImpl;
        this.index = null;
        /**
         * Each file read once per page, by its path in the link: an assembly's placed parts import the same files (Bunker's
         * care unit read `parts/catalog.ts` 28 times, 176 reads of 60 files, 2026-11-07). The link changes only when its
         * room says so (`watch`), and then every file is read again.
         */
        this.reads = new Map();
        this.retryMs = retryMs;
        this.waitMaxMs = waitMaxMs;
        this.onWait = onWait;
    }
    /** The shared dataset uses only this link's live authority, including for anonymous visitors.
     * @param {string} path
     * @param {import('../../domain/world/contracts.js').FileGraphPageQuery} query
     * @param {{signal?: AbortSignal}} options
     * @returns {Promise<import('../../domain/world/contracts.js').FileGraphPage>}
     */
    async graphPage(path, query = {}, { signal } = {}) {
        const params = new URLSearchParams({ path: safeRelativePath(path) });
        for (const [key, value] of Object.entries(query))
            if (['mode', 'q', 'node', 'limit', 'after', 'types', 'sourceIndex'].includes(key) && value !== undefined && value !== null)
                params.set(key, Array.isArray(value) ? value.join(',') : String(value));
        const response = await this.fetch(`${sharePath(this.token)}/research-graph?${params}`, { cache: 'no-store', signal });
        if (!response.ok) throw refusedError('reading the shared graph', response.status);
        return response.json();
    }
    /** A read-only room for this link: a notice names no file, and a change may add a stream, so the listing goes too. */
    watch(onChange) {
        const session = openLive(`${sharePath(this.token)}/live`);
        const off = session.on('changed', () => {
            this.index = null;
            this.reads.clear();
            onChange({ paths: [], more: true });
        });
        return () => { off(); session.close(); };
    }
    /** The address of one shared file (same origin; the browser may read it in ranges). */
    href(path) { return sharePath(this.token, safeRelativePath(path)); }
    /** Every file the link reaches ({ path, size }), paged from its listing. */
    files() {
        if (this.index)
            return Promise.resolve(this.index);
        // The reads of a page ask at once: they share one wait.
        return this.loading ??= this.load().finally(() => { this.loading = null; });
    }
    async load() {
        const began = Date.now();
        for (;;) {
            let listing = null, failure = null;
            try {
                listing = await this.listing();
            }
            catch (e) {
                // A link that is not valid stays so; a platform that is busy, or that does not answer, is asked again.
                if (e.status && e.status < 500 && e.status !== 429)
                    throw e;
                failure = e;
            }
            if (listing && !listing.pending) {
                this.onWait?.(null);
                this.unread = listing.unread;
                return this.index = listing.files;
            }
            if (Date.now() - began > this.waitMaxMs) {
                this.onWait?.(null);
                if (failure)
                    throw failure;
                // Still being prepared: what the platform names so far, not kept as the listing.
                this.unread = listing.unread;
                return listing.files;
            }
            // The platform's own advice (`retry-after`) is the wait of a busy answer; a pending listing is asked in 3 s.
            const retryMs = this.retryMs ?? (failure?.retryAfter ? Math.min(failure.retryAfter, 30) * 1000 : 3000);
            this.onWait?.({ state: failure ? 'failed' : 'pending', message: failure?.message ?? '', retryMs });
            await new Promise(r => setTimeout(r, retryMs));
        }
    }
    /** One listing, paged: { files, unread, pending } (`pending`: the platform is still preparing what the link reaches). */
    async listing() {
        const files = [];
        let after = null, unread = [], pending = false;
        do {
            const r = await this.fetch(`${sharePath(this.token, '')}?limit=5000${after ? `&after=${encodeURIComponent(after)}` : ''}`, { cache: 'no-store' });
            if (!r.ok)
                throw Object.assign(r.status === 404 ? Object.assign(Error('this link is not valid: it was revoked, it expired, or it never existed'), { status: 404 }) : refusedError('listing the shared files', r.status), { retryAfter: Number(r.headers?.get?.('retry-after')) || 0 });
            const page = await r.json();
            files.push(...page.files.map(f => ({ path: f.path, size: f.size })));
            // A shared file whose references the API could not follow (its code was refused): the reason a part it
            // names is not in the link.
            unread = page.unread ?? [];
            pending ||= page.pending === true;
            after = page.next;
        } while (after);
        return { files, unread, pending };
    }
    /** Why a path is not in the link, when a file the link reaches could not be read: the reader's own sentence. */
    whyNotReached() {
        return (this.unread ?? []).map(u => `${u.path} was not read: ${u.reason}`).join('; ');
    }
    async list(path = '') { return new ExampleSource(await this.files()).list(path); }
    async exists(path) { const p = safeRelativePath(path); return (await this.files()).some(f => f.path === p); }
    async read(path) {
        const name = path.split('/').at(-1);
        // A path the link does not reach is answered from its listing, not asked for: the shell probes optional files
        // (settings, a graph's sources) and each would be a 404 in the page's console.
        if (!(await this.exists(path))) {
            const why = this.whyNotReached();
            throw Error(`${path} (shared): not in this link${why ? ` (${why})` : ''}`);
        }
        if (PLAYABLE.test(path)) {
            const r = await this.fetch(this.href(path), { method: 'HEAD', cache: 'no-store' });
            if (!r.ok)
                throw refusedError(`reading ${path} (shared)`, r.status);
            return { name, path, bytes: new ArrayBuffer(0), mime: r.headers.get('content-type') ?? '', href: this.href(path), size: Number(r.headers.get('content-length')) || null, version: etagVersion(r.headers.get('etag')) };
        }
        const p = safeRelativePath(path);
        let reading = this.reads.get(p);
        if (!reading) {
            reading = (async () => {
                const r = await this.fetch(this.href(path), { cache: 'no-store' });
                if (!r.ok)
                    throw refusedError(`reading ${path} (shared)`, r.status);
                const bytes = await r.arrayBuffer();
                return { mime: r.headers.get('content-type') ?? '', bytes, version: etagVersion(r.headers.get('etag')) ?? await versionOf(bytes) };
            })();
            this.reads.set(p, reading);
            // A read that failed is asked again by the next reader.
            reading.catch(() => { if (this.reads.get(p) === reading) this.reads.delete(p); });
        }
        const file = await reading;
        // A copy each: a reader may hand its bytes to a worker (a transfer empties them).
        return { name, path, bytes: file.bytes.slice(0), mime: file.mime, version: file.version };
    }
    /**
     * THE ROLL-UPS OF DESIGNS THE LINK REACHES, priced by the platform as a host prices them (api-worker
     * `POST /shares/<token>/design-rollups`; docs/formats.md § logistics, pricing a plan): the same call and answer as
     * `HostSource.designRollups`. Prices are the files' own; nothing is quoted live through a link. Throws the reason.
     */
    async designRollups(items, { signal, every = 3000, within = 15 * 60_000 } = {}) {
        const until = Date.now() + within;
        for (;;) {
            const r = await this.fetch(`${sharePath(this.token)}/design-rollups`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items }), cache: 'no-store', signal });
            const results = await rollupAnswer(r);
            // A roll-up the platform is still making (`pending`, api-worker share-rollup.ts) is asked for again; every
            // kept answer comes back at once, so the whole request is sent again.
            if (!results.some(x => x?.pending))
                return results;
            if (Date.now() > until)
                return results.map(x => x?.pending ? { path: x.path, problems: 1, error: `${x.path}: still being priced after ${Math.round(within / 60000)} minutes` } : x);
            await new Promise((resolve, reject) => {
                const timer = setTimeout(resolve, every);
                signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new DOMException('the roll-up was let go', 'AbortError')); }, { once: true });
            });
        }
    }
}

/**
 * The page's roll-ups go to its local host ONE AT A TIME. A roll-up is a check of a whole design in the host's 3D
 * service (13 to 18 s for the exocortex helmet), which builds them one after another anyway, and a page has six
 * connections to a plain-http origin: the helmet's dashboard asked four at once (two plans, twice each), they and the
 * folder watch held five of the six, and the 3D editor's 53 reads of its placed documents and their folders waited
 * 8 s behind them (2026-11-06). One waiting is not sent; one aborted while it waits is never sent.
 */
let rollupTurn = Promise.resolve();
export function inRollupTurn(run, signal) {
    const mine = rollupTurn.then(() => {
        if (signal?.aborted)
            throw signal.reason ?? new DOMException('the roll-up was let go', 'AbortError');
        return run();
    });
    rollupTurn = mine.catch(() => undefined);
    return mine;
}

/**
 * A door's refusal as an Error a person can be shown: the door's own reason where it gave one (its words are written for
 * people), else the plain sentence for its status (errors.js refusedError); what was asked and answered stays as
 * `detail` for the events pane. `raw`: the answer's text when it was no answer of ours (a proxy's page).
 */
function doorRefusal(r, reason, raw = '') {
    const act = `asking ${String(r.url ?? '').replace(/^https?:\/\/[^/]+/, '') || 'a door'}`;
    return reason ? Object.assign(Error(reason), { status: r.status, detail: `${act}: ${r.status} ${reason}` }) : refusedError(act, r.status, raw);
}
/** A roll-up door's answer → its results; throws its reason (the host's and the platform's doors answer alike). */
async function rollupAnswer(r) {
    const body = await r.json().catch(() => ({}));
    if (!r.ok)
        throw doorRefusal(r, body.detail ?? body.error);
    return body.results ?? [];
}
export async function openLocalSource() { if (window.commandagi?.files)
    return new DesktopSource(await window.commandagi.files.open()); if (window.showDirectoryPicker) {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    await saveHandle(handle);
    return new DirectorySource(handle);
} return new Promise(resolve => { const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.onchange = () => resolve(new SelectionSource(input.files)); input.click(); }); }
async function handleDB() { return new Promise((resolve, reject) => { const request = indexedDB.open('commandagi-handles', 1); request.onupgradeneeded = () => request.result.createObjectStore('handles'); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
export async function saveHandle(handle) { try {
    const db = await handleDB();
    await new Promise((res, rej) => { const tx = db.transaction('handles', 'readwrite'); tx.objectStore('handles').put(handle, 'root'); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    db.close();
}
catch { /* File picking still works where handle persistence is unavailable. */ } }
export async function restoreLocalSource() { try {
    const db = await handleDB();
    const handle = await new Promise((res, rej) => { const q = db.transaction('handles').objectStore('handles').get('root'); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    db.close();
    if (handle && await handle.queryPermission({ mode: 'read' }) === 'granted')
        return new DirectorySource(handle);
}
catch { } return null; }
