import { randomUUID } from 'node:crypto';
import { versionOf, withFileLock, VERSION } from '../../../../../packages/runtime/local-host/versions.mjs';
import { readFile, readdir, stat, lstat, open, rename, unlink, mkdir, rm, constants } from 'node:fs/promises';
import path from 'node:path';
import { resolveWithin } from '../../../../../packages/runtime/local-host/paths.mjs';
import { TRASH_DIR } from '../../../../../packages/domain/world/sync.js';
/** Largest file the desktop host reads or writes for the page. */
export const FILE_LIMIT = 32 * 1024 * 1024;
const HIDDEN = ['.git', 'node_modules'];
/**
 * Scoped file operations behind the desktop IPC. `root` is always a folder the person picked in a native dialog;
 * no Electron here, so the rules are unit-tested with plain Node.
 */
export async function listScoped(root, relative) {
    const folder = await resolveWithin(root, relative);
    const entries = await readdir(folder, { withFileTypes: true });
    return entries.filter(e => !HIDDEN.includes(e.name) && !e.isSymbolicLink()).map(e => ({ id: relative ? `${relative}/${e.name}` : e.name, path: relative ? `${relative}/${e.name}` : e.name, name: e.name, kind: e.isDirectory() ? 'directory' : 'file' }));
}
export async function readScoped(root, relative) {
    const filename = await resolveWithin(root, relative), s = await stat(filename);
    if (!s.isFile() || s.size > FILE_LIMIT)
        throw Error('file is not readable or exceeds 32 MiB');
    const bytes = await readFile(filename);
    return { name: path.basename(filename), path: relative, mime: '', base64: bytes.toString('base64'), version: versionOf(bytes) };
}
function writablePath(relative) {
    if (typeof relative !== 'string' || !relative || relative.includes('\0') || relative.includes('\\') || path.isAbsolute(relative) || /^[a-z]:/i.test(relative))
        throw Error('unsafe relative path');
    const parts = relative.split('/');
    for (const part of parts)
        if (!part || part === '.' || part === '..' || HIDDEN.includes(part) || /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part))
            throw Error('unsafe relative path');
    return parts;
}
function toBuffer(bytes) {
    if (bytes instanceof ArrayBuffer)
        return Buffer.from(bytes);
    if (ArrayBuffer.isView(bytes))
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    throw Error('bytes must be a Uint8Array or ArrayBuffer');
}
/**
 * Create or replace one file inside `root`. The parent folder must already exist inside the root (same rule as the
 * browser directory handle), no path component may be a symlink, and the file is replaced atomically: a fresh
 * temp file (O_EXCL, same folder) is written, flushed and renamed over the target.
 *
 * `expect` is the version (SHA-256 hex) the page read, or null for a file that must not exist yet
 * (packages/runtime/adapters/files.js): when the file is another version the write is refused with a
 * "changed elsewhere" error and nothing is written. → { name, path, size, version }.
 */
export async function writeScoped(root, relative, bytes, { expect } = {}) {
    if (expect !== null && !(typeof expect === 'string' && VERSION.test(expect)))
        throw Error(`writing ${relative}: a write names the version it replaces, or null for a new file`);
    const parts = writablePath(relative), name = parts.pop(), data = toBuffer(bytes);
    if (data.byteLength > FILE_LIMIT)
        throw Error('file exceeds 32 MiB');
    const realRoot = await resolveWithin(root, '');
    let folder = realRoot;
    for (const part of parts) {
        folder = path.join(folder, part);
        const s = await lstat(folder);
        if (s.isSymbolicLink() || !s.isDirectory())
            throw Error('parent is not a plain folder inside the permitted directory');
    }
    if (await resolveWithin(realRoot, parts.join('/')) !== folder)
        throw Error('path outside permitted directory');
    const target = path.join(folder, name);
    return withFileLock(target, async () => {
        const existing = await lstat(target).catch(e => { if (e.code === 'ENOENT')
            return null; throw e; });
        if (existing && (existing.isSymbolicLink() || !existing.isFile()))
            throw Error('target is not a plain file');
        const current = existing ? versionOf(await readFile(target)) : null;
        if (current !== expect)
            throw Error(`${relative} changed elsewhere since it was read [412 changed-elsewhere current=${current ?? 'none'}]`);
        const temp = path.join(folder, `.${name}.${randomUUID()}.part`);
        const handle = await open(temp, 'wx', existing ? existing.mode & 0o777 : 0o644);
        try {
            await handle.writeFile(data);
            await handle.sync();
        }
        catch (e) {
            await handle.close();
            await unlink(temp).catch(() => { });
            throw e;
        }
        await handle.close();
        try {
            await rename(temp, target);
        }
        catch (e) {
            await unlink(temp).catch(() => { });
            throw e;
        }
        return { name, path: relative, size: data.byteLength, version: versionOf(data) };
    });
}
/**
 * Append to (or create) one file inside `root`: a recording growing in place. Missing folders are created as plain
 * folders; an existing path component that is a symlink or not a folder is refused, and the file is opened without
 * following a symlink (O_NOFOLLOW where the platform has it). With `expectSize`, only to a file of that size (the
 * append's version: refused with "[412 changed-elsewhere size=<now>]" otherwise; packages/runtime/adapters/files.js).
 * → { name, path, size } after the append.
 */
export async function appendScoped(root, relative, bytes, { expectSize } = {}) {
    const parts = writablePath(relative), name = parts.pop(), data = toBuffer(bytes);
    if (expectSize !== undefined && expectSize !== null && !(Number.isSafeInteger(expectSize) && expectSize >= 0))
        throw Error('expectSize is the size the file has now, in bytes');
    if (data.byteLength > FILE_LIMIT)
        throw Error('chunk exceeds 32 MiB');
    const realRoot = await resolveWithin(root, '');
    let folder = realRoot;
    for (const part of parts) {
        folder = path.join(folder, part);
        const s = await lstat(folder).catch(e => { if (e.code === 'ENOENT')
            return null; throw e; });
        if (!s)
            await mkdir(folder);
        else if (s.isSymbolicLink() || !s.isDirectory())
            throw Error('parent is not a plain folder inside the permitted directory');
    }
    if (await resolveWithin(realRoot, parts.join('/')) !== folder)
        throw Error('path outside permitted directory');
    const target = path.join(folder, name);
    return withFileLock(target, async () => {
        const existing = await lstat(target).catch(e => { if (e.code === 'ENOENT')
            return null; throw e; });
        if (existing && (existing.isSymbolicLink() || !existing.isFile()))
            throw Error('target is not a plain file');
        const before = existing?.size ?? 0;
        if (expectSize !== undefined && expectSize !== null && before !== expectSize)
            throw Error(`${relative} grew or changed elsewhere since it was last appended [412 changed-elsewhere size=${before} expected=${expectSize}]`);
        const handle = await open(target, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o644);
        try {
            await handle.write(data);
        }
        finally {
            await handle.close();
        }
        return { name, path: relative, size: (await stat(target)).size };
    });
}
/**
 * The plain folder holding `parts` inside `root` (every component a real folder, never a symlink), or throws. With
 * `make`, a component that is not there is made (a move's destination: `Trash/<when>/<path>` of a delete).
 */
async function plainFolder(root, parts, { make = false } = {}) {
    const realRoot = await resolveWithin(root, '');
    let folder = realRoot;
    for (const part of parts) {
        folder = path.join(folder, part);
        if (make)
            await mkdir(folder).catch(e => { if (e.code !== 'EEXIST')
                throw e; });
        const s = await lstat(folder);
        if (s.isSymbolicLink() || !s.isDirectory())
            throw Error('parent is not a plain folder inside the permitted directory');
    }
    if (await resolveWithin(realRoot, parts.join('/')) !== folder)
        throw Error('path outside permitted directory');
    return folder;
}
/** Delete one plain file inside `root` (never a folder, never through a symlink); with `expect`, only that version. */
export async function removeScoped(root, relative, { expect } = {}) {
    const parts = writablePath(relative), name = parts.pop(), target = path.join(await plainFolder(root, parts), name);
    const s = await lstat(target);
    if (s.isSymbolicLink() || !s.isFile())
        throw Error('target is not a plain file');
    if (expect !== undefined) {
        const current = versionOf(await readFile(target));
        if (current !== expect)
            throw Error(`${relative} changed elsewhere since it was read [412 changed-elsewhere current=${current}]`);
    }
    await unlink(target);
    return { path: relative };
}
/**
 * Delete one plain folder inside `root` and everything under it (a Trash emptied; a folder a delete left empty). The
 * folder the person permitted is never removed, and nothing goes through a symlink: the target and each parent are
 * real folders.
 */
export async function removeFolderScoped(root, relative) {
    const parts = writablePath(relative), name = parts.pop();
    const target = path.join(await plainFolder(root, parts), name);
    const s = await lstat(target).catch(e => { if (e.code === 'ENOENT')
        return null; throw e; });
    if (!s)
        throw Error(`${relative} does not exist`);
    if (s.isSymbolicLink() || !s.isDirectory())
        throw Error('target is not a plain folder');
    await rm(target, { recursive: true });
    return { path: relative };
}
/**
 * Rename (or move) one plain file or one plain folder inside `root`, as the local host's /fs/rename does
 * (packages/runtime/local-host/server.mjs renameDriveFile). The destination must not exist: a rename never replaces,
 * and its folders are made. A folder moves with everything under it, as one rename(2): the whole folder is at the
 * destination or nothing changed. It never moves into itself, and a destination on another file system is refused
 * (no copy is made). A refusal names its status in its message (`[409 taken]`, `[400 into-itself]`), because
 * Electron passes only the message to the page (packages/runtime/adapters/files.js DesktopSource).
 */
export async function renameScoped(root, from, to) {
    const src = writablePath(from), dst = writablePath(to), srcName = src.pop(), dstName = dst.pop();
    const source = path.join(await plainFolder(root, src), srcName);
    const s = await lstat(source);
    if (s.isSymbolicLink() || !(s.isFile() || s.isDirectory()))
        throw Error('source is not a plain file or a plain folder');
    if (from === TRASH_DIR)
        throw Error(`${TRASH_DIR} is this folder's Trash: it is not moved [409 trash]`);
    if (s.isDirectory() && (to === from || to.startsWith(from + '/')))
        throw Error(`${from} does not move into itself (${to}) [400 into-itself]`);
    const target = path.join(await plainFolder(root, dst, { make: true }), dstName);
    if (await lstat(target).then(() => true, e => { if (e.code === 'ENOENT')
        return false; throw e; }))
        throw Error(`${to} already exists [409 taken]`);
    try {
        await rename(source, target);
    }
    catch (e) {
        if (e.code === 'EXDEV')
            throw Error(`${to} is on another file system than ${from}: it is not moved [409 other-file-system]`);
        if (e.code === 'ENOTEMPTY' || e.code === 'EEXIST' || e.code === 'ENOTDIR' || e.code === 'EISDIR')
            throw Error(`${to} already exists [409 taken]`);
        throw e;
    }
    return { path: to };
}
/**
 * Make one empty folder inside `root`: a real directory, with the folders above it. Refused when anything is at the
 * path already (`[409 taken]`).
 */
export async function makeFolderScoped(root, relative) {
    const parts = writablePath(relative), name = parts.pop(), target = path.join(await plainFolder(root, parts, { make: true }), name);
    try {
        await mkdir(target);
    }
    catch (e) {
        if (e.code === 'EEXIST')
            throw Error(`${relative} already exists [409 taken]`);
        throw e;
    }
    return { path: relative };
}
