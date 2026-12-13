/**
 * Recent files as real files (domain/world/recents.js): a `recents.json` at each level a person can write, read back
 * for the new tab's list. The shell names the levels (`configureRecents`); this module never decides where a file
 * lives. Each level takes the opens it accepts (personal: all; account: cloud files and paired hosts). An entry names
 * its drive by address (`source`) and its path in it. A write names the version read; a level changed elsewhere is re-read and merged, so two windows never lose
 * each other's opens. With no writable level the list lives in this browser (`localStorage`), and the new tab says so.
 */
import { parseRecents, serializeRecents, addRecent, removeRecent, mergeRecents, titleRecent } from '../../domain/world/recents.js';
import { changedElsewhere, versionOf } from '../../runtime/adapters/files.js';
import { l10n } from './i18n.js';
const MIRROR = 'commandagi-recents';
let levels = [], timer = null, failure = null;
const listeners = new Set();
const enc = new TextEncoder(), dec = new TextDecoder();
/** A level's file as a source holds it: `{ read, write }` over `{ text, version }`. */
export const sourceLevel = (source, path = 'recents.json') => ({
    // Only a file that is not there reads as empty. A read that failed (a timeout, an abort) is an error: reading it as
    // empty made the write name "no version" and the host answered 412 to every flush after.
    read: async () => {
        if (source.exists && !(await source.exists(path)))
            return null;
        try {
            const f = await source.read(path);
            return { text: dec.decode(f.bytes), version: f.version ?? await versionOf(f.bytes) };
        }
        catch (e) {
            if (e.status === 404 || /HTTP 404\b/.test(e.message))
                return null;
            throw e;
        }
    },
    write: source.write ? async (text, expect) => ({ version: (await source.write(path, enc.encode(text), { expect }))?.version ?? await versionOf(enc.encode(text)) }) : undefined
});
/**
 * `defs`: [{ realization, where, read(), write?(text, expect), accepts?(entry) }], broad → specific. Reads each level
 * once; a level without `write` is shown, never written.
 */
export async function configureRecents(defs) {
    clearTimeout(timer);
    failure = null;
    const mine = levels = defs.map(d => ({ ...d, list: [], version: null, dirty: [], gone: [] }));
    // The page does not wait for these reads: an open noted meanwhile is kept on top of what the level holds.
    await Promise.all(mine.map(async (l) => { const f = await l.read().then(x => x ?? null, () => undefined); l.unread = f === undefined; l.version = f?.version ?? null; l.list = l.dirty.reduce((list, e) => addRecent(list, e, e.t), f ? parseRecents(f.text) : []); }));
    if (levels !== mine)
        return;
    if (!levels.some(l => l.write)) {
        try {
            levels.push({ realization: l10n('workbench.ui.this-browser', 'This browser'), where: l10n('workbench.ui.this-browser-nothing-writable-here', 'this browser (nothing writable here)'), list: parseRecents(localStorage.getItem(MIRROR)), version: null, dirty: [], gone: [], mirror: true });
        }
        catch { /* private browsing: the list lives in this window */
            levels.push({ realization: l10n('workbench.ui.this-browser', 'This browser'), where: l10n('workbench.ui.this-window-only', 'this window only'), list: [], version: null, dirty: [], gone: [], mirror: true });
        }
    }
    for (const fn of listeners)
        fn();
}
export const onRecents = fn => { listeners.add(fn); return () => listeners.delete(fn); };
/** Every level's entries, newest first. */
export const allRecents = () => mergeRecents(...levels.map(l => l.list));
/** Where the list is kept: [{ realization, where, writable, count }], for the new tab. */
export const recentLevels = () => levels.map(l => ({ realization: l.realization, where: l.where ?? null, writable: !!l.write || !!l.mirror, count: l.list.length }));
export const recentsFailure = () => failure;
/** Notes an open: `{ scope, source, path }`. Applies at once; the files are written a moment later, once per burst. */
export function noteRecent(entry) {
    const t = Date.now();
    let changed = false;
    for (const l of levels) {
        if (!l.mirror && (!l.write || (l.accepts && !l.accepts(entry))))
            continue;
        const next = addRecent(l.list, entry, t);
        if (next === l.list)
            continue;
        l.list = next;
        l.dirty.push({ ...entry, t });
        changed = true;
    }
    if (!changed)
        return;
    for (const fn of listeners)
        fn();
    clearTimeout(timer);
    timer = setTimeout(() => void flushRecents(), 600);
}
/**
 * The name an editor gave an opened file (`{ scope, path }`, `title`: a thread's run.json is named by its thread): kept
 * with the file's entry at each level that holds it, so a list names the row by it after a reload.
 */
export function nameRecent(entry, title) {
    let changed = false;
    for (const l of levels) {
        const next = titleRecent(l.list, entry, title);
        if (next === l.list)
            continue;
        l.list = next;
        l.dirty.push(next.find(e => e.scope === entry.scope && e.path === entry.path));
        changed = true;
    }
    if (!changed)
        return;
    for (const fn of listeners)
        fn();
    clearTimeout(timer);
    timer = setTimeout(() => void flushRecents(), 600);
}
/**
 * Forgets a file that is not there any more (`{ scope, path }`): it leaves every level's list at once, and each file
 * that held it is written without it. A level changed elsewhere meanwhile is merged without it too. → whether a list held it.
 */
export function forgetRecent(entry) {
    let held = false;
    for (const l of levels) {
        const next = removeRecent(l.list, entry);
        if (next.length === l.list.length)
            continue;
        held = true;
        l.list = next;
        l.dirty = removeRecent(l.dirty, entry);
        if (l.write || l.mirror)
            l.gone.push({ scope: entry.scope, path: entry.path });
    }
    if (!held)
        return false;
    for (const fn of listeners)
        fn();
    clearTimeout(timer);
    timer = setTimeout(() => void flushRecents(), 600);
    return true;
}
/**
 * Writes each level with unwritten opens. Resolves when done; a failure is kept (recentsFailure), never thrown. One
 * flush at a time: a second write named the version read before the first one's reply, which the server refused (412).
 */
let flushing = Promise.resolve();
export function flushRecents() {
    clearTimeout(timer);
    return flushing = flushing.then(writeLevels);
}
async function writeLevels() {
    for (const l of levels) {
        if (!l.dirty.length && !l.gone.length)
            continue;
        const mine = l.dirty, gone = l.gone;
        l.dirty = [];
        l.gone = [];
        try {
            if (l.unread) {
                // The first read failed: read again before a write names a version, or the host refuses it (412).
                const f = await l.read();
                l.unread = false;
                l.version = f?.version ?? null;
                l.list = gone.reduce(removeRecent, mergeRecents(f ? parseRecents(f.text) : [], mine, l.list));
            }
            if (l.mirror) {
                try {
                    localStorage.setItem(MIRROR, serializeRecents(l.list));
                }
                catch { /* this window only */ }
                continue;
            }
            try {
                l.version = (await l.write(serializeRecents(l.list), l.version))?.version ?? null;
            }
            catch (e) {
                if (!changedElsewhere(e))
                    throw e;
                // Changed elsewhere: write the current file plus this window's opens, naming that version.
                const fresh = await l.read(), merged = gone.reduce(removeRecent, mergeRecents(fresh ? parseRecents(fresh.text) : [], mine, l.list));
                l.list = merged;
                l.version = (await l.write(serializeRecents(merged), fresh?.version ?? null))?.version ?? null;
            }
            failure = null;
        }
        catch (e) {
            l.dirty.unshift(...mine);
            l.gone.unshift(...gone);
            failure = l10n('workbench.ui.recents-at-value-were-not-written', 'Recents at {value} were not written: {message}', { value: l.where ?? l.realization, message: e.message });
        }
    }
    for (const fn of listeners)
        fn();
}
