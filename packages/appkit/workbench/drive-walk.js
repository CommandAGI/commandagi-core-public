/**
 * Quick open over a drive root that is too big to walk whole (a home folder): the folders the person already uses come
 * first (those that hold a recent file), then the others by name, each walked as a tree, until a file budget or a time
 * budget is spent. No folder name is known here; what is listed is what the drive has. The root's own files come first.
 */
import { walk } from '../../runtime/adapters/files.js';

export const ROOT_FILE_BUDGET = 5000, ROOT_TIME_MS = 4000;

/**
 * → paths of the drive, at most `files` of them, in the order walked. `recent`: drive paths of recent files (their top
 * folders are walked first). `now` is the clock (a test's).
 */
export async function walkDriveRoot(source, { recent = [], files = ROOT_FILE_BUDGET, ms = ROOT_TIME_MS, now = Date.now } = {}) {
    const stop = now() + ms, out = [], entries = await source.list('');
    for (const e of entries)
        if (e.kind !== 'directory' && out.length < files)
            out.push(e.path);
    const used = new Map();
    recent.forEach((p, i) => { const top = p.split('/')[0]; if (p.includes('/') && !used.has(top))
        used.set(top, i); });
    const dirs = entries.filter(e => e.kind === 'directory')
        .sort((a, b) => (used.get(a.name) ?? Infinity) - (used.get(b.name) ?? Infinity) || a.name.localeCompare(b.name));
    for (const d of dirs) {
        if (out.length >= files || now() >= stop)
            break;
        out.push(...await walk(source, d.path, files - out.length).catch(() => []));
    }
    return out.slice(0, files);
}
