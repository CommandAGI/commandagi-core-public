/**
 * Search (pure): what the shell's Search sheet suggests before anything is typed (docs/wave-j.md §9, docs/regions.md
 * § sheets). The suggestions come from what the person has: the words they searched lately, the project's worlds, the
 * account's own recent threads and contacts (signed in), the folders they worked in lately and the kinds of file the
 * project holds most. So they change as the project, the account and the person's work change. The shell recomputes
 * them when a file opens (recents), when it walks the project's file list again, and on a schedule while the sheet is
 * open, as it keeps the new tab's suggested actions fresh.
 *
 * Nothing here reads a file, a clock or a network; the shell passes what it has and draws what comes back.
 */
import { codeFile } from './catalogs.js';
/** How many suggestions the sheet shows, and how many past searches a person's list keeps. */
export const SUGGESTIONS_MAX = 8, SEARCHES_KEPT = 10;
const TYPED = 3, WORLDS = 2, THREADS = 2, FOLDERS = 2, CONTACTS = 1, KINDS = 3;
/** Files a project holds that are machinery, not work: a run's streams, the shell's own folder, dot files. */
const MACHINERY = p => p.startsWith('.') || p.includes('/.') || p.startsWith('runs/') || p.startsWith('node_modules/');
const dirOf = p => p.split('/').slice(0, -1).join('/');
/** A file's kind as a person searches it: its ending, compound when it is a known pair (`.market.tsx`) or a document in
 *  code (`.3d.tsx`, `.3d.py`: a `.tsx` or `.py` alone is any code). */
export function extensionOf(path) {
    const name = String(path ?? '').split('/').pop() ?? '';
    const m = /(\.[a-z0-9]+)?(\.[a-z0-9]{1,8})$/i.exec(name);
    if (!m || m.index === 0)
        return null;
    return (m[1] && (/^\.(market|sch|pcb|dash)$/i.test(m[1]) || codeFile('^', 'i').test(m[2])) ? m[1] + m[2] : m[2]).toLowerCase();
}
/**
 * The suggestions, in order: `[{ kind: 'typed' | 'world' | 'thread' | 'folder' | 'contact' | 'kind', query, count?, href?, sub? }]`
 * — the person's own searches (newest first), the project's worlds, the account's own recent threads and contacts
 * (signed in; a row opens what it names), the folders of the files opened lately (newest first), and the kinds of file
 * the project holds most (`count` of them). One per query (case aside), `limit` in all.
 *   typed    ['bracket', …]: what this person searched lately (rememberSearch), newest first
 *   worlds   [{ id, name }]
 *   threads  [{ title, href }]: the account's threads, most recently active first (`/platform/v1/locate/recent`)
 *   contacts [{ title, subtitle?, href? }]: the account's address book, most recently seen first
 *   recent   ['parts/bracket.gcode', …]: the project's files opened lately, newest first
 *   paths    every file of the project (the palette's walk)
 */
export function suggestedSearches({ typed = [], worlds = [], threads = [], contacts = [], recent = [], paths = [], limit = SUGGESTIONS_MAX } = {}) {
    const out = [], seen = new Set();
    const add = (kind, query, extra = {}) => {
        const q = String(query ?? '').trim(), key = q.toLowerCase();
        if (!q || seen.has(key) || out.length >= limit)
            return false;
        seen.add(key);
        out.push({ kind, query: q, ...extra });
        return true;
    };
    /** An account thing is a row that opens what it names: its href is kept, and it is nothing without one. */
    const addOwn = (kind, item) => {
        const href = typeof item?.href === 'string' ? item.href.trim() : '';
        if (!href)
            return false;
        const sub = typeof item.subtitle === 'string' && item.subtitle.trim() ? item.subtitle.trim() : undefined;
        return add(kind, item.title ?? item.name, { href, ...(sub ? { sub } : {}) });
    };
    let n = 0;
    for (const q of typed) {
        if (n >= TYPED)
            break;
        if (add('typed', q))
            n++;
    }
    n = 0;
    for (const w of worlds) {
        if (n >= WORLDS)
            break;
        if (add('world', w?.name ?? w?.id))
            n++;
    }
    n = 0;
    for (const t of threads) {
        if (n >= THREADS)
            break;
        if (addOwn('thread', t))
            n++;
    }
    n = 0;
    for (const p of recent) {
        const dir = dirOf(String(p ?? ''));
        if (n >= FOLDERS)
            break;
        if (dir && !MACHINERY(dir + '/') && add('folder', `${dir}/`))
            n++;
    }
    n = 0;
    for (const c of contacts) {
        if (n >= CONTACTS)
            break;
        if (addOwn('contact', c))
            n++;
    }
    const counts = new Map();
    for (const p of paths) {
        if (typeof p !== 'string' || MACHINERY(p))
            continue;
        const ext = extensionOf(p);
        if (ext)
            counts.set(ext, (counts.get(ext) ?? 0) + 1);
    }
    n = 0;
    for (const [ext, count] of [...counts].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))) {
        if (n >= KINDS)
            break;
        if (add('kind', ext, { count }))
            n++;
    }
    return out;
}
/** A person's past searches after searching `query`: newest first, one per query (case aside), `SEARCHES_KEPT` kept. */
export function rememberSearch(list, query) {
    const q = String(query ?? '').trim().slice(0, 200);
    const rest = (Array.isArray(list) ? list : []).filter(x => typeof x === 'string' && x.trim() && x.toLowerCase() !== q.toLowerCase());
    return (q ? [q, ...rest] : rest).slice(0, SEARCHES_KEPT);
}
