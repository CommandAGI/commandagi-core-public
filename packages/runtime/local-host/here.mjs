/**
 * WHICH FOLDER A CALL IS ABOUT (docs/addresses.md). There is no project and no open folder on this host: every pane of a
 * page is in a folder of a drive, and a call that reads or writes relative paths, or starts a run where no world folder
 * can be written, is about one folder, named by its address:
 *
 *   1. the folder the call names (an agent's `folder` argument, a page request's `x-commandagi-folder` header), else
 *   2. the folder of the session that asks (an agent CLI's thread: the folder it was started in), else
 *   3. the FOCUS: the folder of the pane focused in the page used last (the page reports it, POST /fs/focus).
 *
 * `run(folder, fn)` scopes (1) or (2) to everything `fn` does (AsyncLocalStorage); `folder()` reads the answer (null: none
 * — the call that needs one says so). The focus is kept in the user level (`focus.json`, written whole as a page
 * reports it), so a host that starts again — a daemon with no page open — serves the folder its person last focused to
 * its agents and paired hosts.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { statSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { isAddress, parseAddress, address } from '../../domain/world/addresses.js';
const refuse = (message, status = 409) => Object.assign(Error(message), { status });
export const NO_FOLDER = 'no folder: name one (folder: an address such as local://<host>/home/<path>, or an absolute path on this computer), or focus a pane in commandagi';
/**
 * `mounts` is ./mounts.mjs (addresses ↔ paths); `user` the user level, where focus.json is kept. `hostId` is this host's
 * id: the replica id of every stream folder this host writes (`<stream>@<hostId>`, docs/sync.md § rule 2).
 */
export function createHere({ mounts, user }) {
    const als = new AsyncLocalStorage(), fences = new AsyncLocalStorage();
    let focus = { folder: null, at: null };
    const focusFile = path.join(user, 'focus.json');
    /**
     * The folder a `spec` names → its address: an address of this host (local://<this host>/…, cloud://home/user-commandagi/global/…), or an
     * absolute path inside one of its drives. It must be a folder that exists.
     */
    function resolve(spec) {
        if (typeof spec !== 'string' || !spec.trim() || spec.includes('\0'))
            throw refuse('folder is an address or an absolute path', 400);
        const s = spec.trim();
        let a;
        if (isAddress(s)) {
            try {
                const p = parseAddress(s);
                a = address(p.drive, p.path);
            }
            catch (e) {
                throw refuse(e.message, 400);
            }
        }
        else if (path.isAbsolute(s)) {
            a = mounts.addressOf(s);
            if (!a)
                throw refuse(`${s} is in none of this host's drives (home, the mounts its settings offer, its copy of cloud://home/user-commandagi/global)`, 403);
        }
        else
            throw refuse(`folder is an address or an absolute path, not ${s.slice(0, 160)}`, 400);
        const abs = mounts.pathOf(a);
        let st;
        try {
            st = statSync(abs);
        }
        catch {
            throw refuse(`no folder ${a}`, 404);
        }
        if (!st.isDirectory())
            throw refuse(`${a} is not a folder`, 400);
        return a;
    }
    /** The page's focused pane: `{ folder }` (an address of this host, or null when its pane is on no drive of it). */
    function setFocus({ folder = null } = {}) {
        const at = new Date().toISOString();
        let f = null;
        if (folder !== null && folder !== undefined)
            try {
                f = resolve(String(folder));
            }
            catch (e) {
                // A pane on another drive (the cloud, a paired host, this browser's storage) is no folder of this host.
                if (e.status !== 409)
                    throw e;
            }
        focus = { folder: f, at };
        keep();
        return focus;
    }
    /** The focus as the user level keeps it (one plain file, written whole). A write that fails keeps it in memory. */
    function keep() {
        try {
            writeFileSync(focusFile + '.part', JSON.stringify(focus, null, 2) + '\n', { mode: 0o600 });
            renameSync(focusFile + '.part', focusFile);
        }
        catch { /* the focus still holds in memory */ }
    }
    // The last focus, as a host that starts finds it; a folder that is gone (or a drive no longer offered) is not kept.
    try {
        const kept = JSON.parse(readFileSync(focusFile, 'utf8'));
        focus = { folder: typeof kept.folder === 'string' ? resolve(kept.folder) : null, at: kept.at ?? null };
    }
    catch { /* none yet, or not a folder any more */ }
    /** The folder this call is about now (see the top), or null. */
    const folder = () => { const scoped = als.getStore(); return scoped !== undefined && scoped !== null ? scoped : focus.folder; };
    /**
     * Run `fn` with `folder` (an address already resolved, or null for the focus) as the call's folder. `fence`
     * ({ folder, why }): the calls of `fn` write nothing at or under that folder (a member working a task in its worktree,
     * ./thread-tasks.mjs); a fence holds through the runs nested in `fn`.
     */
    const run = (f, fn, fence = null) => (fence ? fences.run(fence, () => als.run(f ?? null, fn)) : als.run(f ?? null, fn));
    /** The fence that keeps a write to `addr` out in this call, or null. */
    const fenced = addr => {
        const fence = fences.getStore();
        return fence && (addr === fence.folder || String(addr).startsWith(`${fence.folder}/`)) ? fence : null;
    };
    /** The folder or a refusal saying how to name one. */
    const need = () => folder() ?? (() => { throw refuse(NO_FOLDER); })();
    return { resolve, setFocus, focus: () => focus, folder, run, fenced, need, addressOf: mounts.addressOf, pathOf: mounts.pathOf, locate: mounts.locate, user: mounts.user, writable: mounts.writable, mounts, hostId: mounts.hostId };
}
