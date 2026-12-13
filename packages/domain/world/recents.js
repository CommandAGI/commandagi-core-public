/**
 * Recent files (pure): the files a person opened, kept as a plain `recents.json` at a level of the namespace
 * (docs/namespace.md) so the list follows them the way settings do. The personal level (`~/.commandagi/recents.json`,
 * the account's `recents.json` on the platform, or this browser's own folder when nothing else is writable) holds every
 * open; the project level (`.commandagi/recents.json`) holds the opens of that project's own files. A new tab reads them
 * all and merges by time, newest first.
 *
 * An entry names where the file is (`scope`: the drive, `<source id>:<source name>` — two folders on one host are two
 * scopes), the source id a pane names (`source`), the path in it and the time. It is a reference by path: nothing about
 * the file's content or version stays in it (docs/intentions.md "references are paths and ids").
 *
 * An entry may hold a `title`: the name the file's editor gave it when its file name says nothing (a thread's
 * `run.json`: the thread's name). A list names the row by it before the file is opened again.
 */
/** The most a level's file keeps. */
export const RECENTS_MAX = 50;
const clip = (s, n) => typeof s === 'string' && s.length > 0 && s.length <= n;
const TITLE_MAX = 200;
/** Whether `e` is a well-formed entry. */
export const validRecent = e => !!e && typeof e === 'object' && clip(e.scope, 300) && clip(e.source, 200) && clip(e.path, 1024)
    && !e.path.startsWith('/') && !e.path.split('/').includes('..') && Number.isFinite(e.t) && e.t > 0
    && (e.title === undefined || clip(e.title, TITLE_MAX));
/** The entries of a recents.json text. Skips malformed entries and a text that does not parse; never fatal. */
export function parseRecents(text) {
    let v;
    try {
        v = JSON.parse(String(text ?? ''));
    }
    catch {
        return [];
    }
    return dedupe((Array.isArray(v?.recent) ? v.recent : []).filter(validRecent));
}
/** The text of a level's file: `{ "recent": [ { scope, source, path, t, title? }, … ] }`, newest first. */
export const serializeRecents = list => JSON.stringify({ recent: dedupe(list).slice(0, RECENTS_MAX) }, null, 2) + '\n';
/** Newest first, one entry per (scope, path). An open that names no title keeps the title an older entry of the file had. */
export function dedupe(list) {
    const seen = new Map(), out = [];
    for (const e of [...list].sort((a, b) => b.t - a.t)) {
        const k = `${e.scope}\0${e.path}`, kept = seen.get(k);
        if (!kept) {
            const one = { scope: e.scope, source: e.source, path: e.path, t: e.t, ...(e.title ? { title: e.title } : {}) };
            seen.set(k, one);
            out.push(one);
        }
        else if (!kept.title && e.title)
            kept.title = e.title;
    }
    return out;
}
/** `list` with `entry` opened at `t` (moved to the front). An invalid entry changes nothing. */
export function addRecent(list, entry, t = Date.now()) {
    const e = { scope: entry?.scope, source: entry?.source, path: entry?.path, t, ...(clip(entry?.title, TITLE_MAX) ? { title: entry.title } : {}) };
    return validRecent(e) ? dedupe([e, ...list]).slice(0, RECENTS_MAX) : list;
}
/**
 * `list` with the entry of (`entry.scope`, `entry.path`) named `title`: the same list when no entry is the file's or
 * it has that title. The entry's time moves by a millisecond, so the name is the newer one where two lists merge.
 */
export function titleRecent(list, entry, title) {
    const at = list.findIndex(e => e.scope === entry?.scope && e.path === entry?.path);
    if (at < 0 || !clip(title, TITLE_MAX) || list[at].title === title)
        return list;
    return list.map((e, i) => i === at ? { ...e, t: e.t + 1, title } : e);
}
/** `list` without the entry of (`entry.scope`, `entry.path`): a file that is not there any more. */
export const removeRecent = (list, entry) => list.filter(e => e.scope !== entry?.scope || e.path !== entry?.path);
/** Every level's entries as one list, newest first. */
export const mergeRecents = (...lists) => dedupe(lists.flat());
/** The entries of one drive, newest first, at most `n`. */
export const recentsIn = (list, scope, n = 8) => list.filter(e => e.scope === scope).slice(0, n);
