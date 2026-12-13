/**
 * Paths in a drive (docs/addresses.md): a pane is in a folder of a drive — its `cwd`, a path relative to the drive's
 * root ('' for the root). There is no project: what a folder offers is found along its search path (catalogs.js).
 * Pure: paths only.
 */
/** A drive path: relative, '/'-separated, no empty or `.` segments; `..` is refused. */
export function cleanPath(p = '') {
    if (typeof p !== 'string' || p.includes('\0') || p.includes('\\') || p.startsWith('/'))
        throw Error(`not a drive path: ${String(p).slice(0, 120)}`);
    const parts = p.split('/').filter(x => x && x !== '.');
    if (parts.includes('..'))
        throw Error(`not a drive path: ${p.slice(0, 120)}`);
    return parts.join('/');
}
export const joinPath = (...parts) => cleanPath(parts.filter(x => x !== undefined && x !== null && x !== '').join('/'));
export const parentOf = p => cleanPath(p).split('/').slice(0, -1).join('/');
export const baseName = p => cleanPath(p).split('/').pop() ?? '';
/** Whether `p` is `root` or inside it ('' holds everything). */
export const within = (p, root) => { const a = cleanPath(p), r = cleanPath(root); return !r || a === r || a.startsWith(r + '/'); };
/** `p` relative to `root` (it must be within it). */
export function relativeTo(p, root) {
    const a = cleanPath(p), r = cleanPath(root);
    if (!within(a, r))
        throw Error(`${a} is not inside ${r || 'the drive'}`);
    return r ? a.slice(r.length).replace(/^\//, '') : a;
}
/** The folders at and above `cwd`, nearest first, not including the drive's root (''). */
export function ancestors(cwd) {
    const parts = cleanPath(cwd).split('/').filter(Boolean);
    return parts.map((_, i) => parts.slice(0, parts.length - i).join('/'));
}
/** A place's key: what caches, pins and recents name it by (`<drive id>:<path>`). */
export const placeKey = (driveId, path = '') => `${driveId}:${cleanPath(path)}`;
