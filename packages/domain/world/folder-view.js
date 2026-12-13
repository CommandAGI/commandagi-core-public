/**
 * A folder's own view: `<folder>/.view.json` (docs/formats.md § a folder's view). The file is real and belongs to the
 * folder, so whoever draws that folder draws it the same way: the tasks app starts at `view` (board / timeline /
 * table / calendar), and the file browser draws `grid` or `list`, in the file's `order`, without its `hidden` names. A
 * person's choice in a pane stays with the pane and writes nothing here.
 *
 * Pure: bytes and entries only. Unknown keys stay unknown (another surface may own them: `positions`, `tileW`,
 * `groupBy`, `newMenu`), so a reader must never rewrite the file from what it parsed.
 */
import { baseName } from './drives.js';

/** The dotfile's name. A hidden name: a listing leaves it out, and reading it is the folder's own act. */
export const FOLDER_VIEW_FILE = '.view.json';

/** `<dir>/.view.json` ('' is the drive's own root). */
export function folderViewPath(dir) {
    const d = String(dir ?? '').replace(/^\/+|\/+$/g, '');
    return d ? `${d}/${FOLDER_VIEW_FILE}` : FOLDER_VIEW_FILE;
}

/**
 * A `.view.json` body as `{ config, problem }`. A file that is not there (null) is no config and no problem; one that
 * is not JSON, or not a JSON object, is no config AND a problem the pane reports (it is never replaced).
 */
export function parseFolderView(bytes) {
    if (bytes === null || bytes === undefined)
        return { config: {}, problem: null };
    let text;
    if (typeof bytes === 'string')
        text = bytes;
    else {
        try {
            text = new TextDecoder().decode(bytes);
        }
        catch {
            return { config: {}, problem: { kind: 'not-json', message: 'not bytes' } };
        }
    }
    let value;
    try {
        value = JSON.parse(text);
    }
    catch (e) {
        return { config: {}, problem: { kind: 'not-json', message: e.message } };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
        return { config: {}, problem: { kind: 'not-object' } };
    return { config: value, problem: null };
}

/** The names the folder's config says not to draw (`hidden`: names in that folder), as a Set. */
const hiddenNamesOf = config => new Set(Array.isArray(config?.hidden) ? config.hidden.filter(n => typeof n === 'string') : []);

/**
 * A folder's entries in the order its config asks for: the names in `order` first and in that order, then folders
 * before files, each by name. `order` may name an entry by its path, its name, or (a cloud drive's old arrangement) its
 * id — the three spellings surfaces have written. `hidden` entries are left out, and so is the `.view.json` itself: it
 * is the folder's configuration, not one of its contents.
 */
export function arrangeFolder(entries, config) {
    const hidden = hiddenNamesOf(config);
    const rank = new Map();
    if (Array.isArray(config?.order))
        config.order.forEach((id, i) => { if (typeof id === 'string' && !rank.has(id))
            rank.set(id, i); });
    const rankOf = e => {
        for (const key of [e.path, e.name, e.id]) {
            if (key === undefined)
                continue;
            if (rank.has(key))
                return rank.get(key);
            const base = baseName(key);
            if (base !== key && rank.has(base))
                return rank.get(base);
        }
        return undefined;
    };
    const ordered = [];
    for (const e of entries) {
        if (e.name === FOLDER_VIEW_FILE || hidden.has(e.name))
            continue;
        ordered.push({ e, rank: rankOf(e) });
    }
    ordered.sort((a, b) => a.rank !== undefined || b.rank !== undefined
        ? a.rank === undefined ? 1 : b.rank === undefined ? -1 : a.rank - b.rank
        : (a.e.kind !== 'directory') - (b.e.kind !== 'directory') || a.e.name.localeCompare(b.e.name));
    return ordered.map(o => o.e);
}
