/**
 * How the shell shows a file's name (docs/regions.md § file names): the one function every place uses. Outside
 * developer mode (`workbench.developerMode`, off by default) a file shows without its extensions, with its kind's icon
 * and label beside it: "Blake · Brand", never `Blake.brand.tsx`. Two files that would read alike show their kind label,
 * so they stay apart. In developer mode the whole name shows. The rules are pure (domain/world/document-kinds.js).
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { workbenchSetting } from './react/settings-bridge.js';
import { kindOf, displayName, collisions, renamedTo } from '../../domain/world/document-kinds.js';

/**
 * Where developer mode is read. A page reads it through the shell's settings bridge; the shell itself (app.js) installs
 * its settings reader here. Not imported from prefs.js: that would put the settings catalog into the first load of every
 * page that shows a name (the closure test in bundle.test.mjs).
 */
let read = key => workbenchSetting(key, false);
export const readDeveloperModeFrom = fn => { read = fn; };
/** Whether developer mode is on: full names, and the code of each document one click away. */
export const developerMode = () => read('workbench.developerMode') === true;
/** The name a person reads for `path` (a path or a file name). */
export const shownName = path => displayName(path, { developer: developerMode() });
/** The kind's label ("Brand", "3D design", "PDF"), or "<EXT> file", or null for a name with no extension. */
export function kindLabel(path) {
    const k = kindOf(path);
    // i18n-ignore: each kind's key, its English the table's label (document-kinds.js)
    return k.label ? l10n(`workbench.kind.${k.id}`, k.label) : k.extName ? l10n('workbench.ui.ext-file', '{ext} file', { ext: k.extName }) : null;
}
/** The glyph of the file's kind (icons.js). */
export const kindIcon = path => kindOf(path).icon;
/**
 * The name for one line of text (a tab, a title, a toast): the shown name, with its kind label when another path of
 * `among` would read the same.
 */
export function shownNameAmong(path, among = []) {
    const name = shownName(path), label = collisions(among, { developer: developerMode() }).has(path) ? kindLabel(path) : null;
    return label ? `${name} (${label})` : name;
}
/**
 * The name as a row shows it: the kind's icon, the name, and the kind's label (outside developer mode; always when
 * another path of `among` would read the same). `label: false` leaves the label out unless names collide.
 */
export function fileName(path, { among = [], label = true, size = 14 } = {}) {
    const k = kindOf(path), developer = developerMode(), clash = collisions(among, { developer }).has(path);
    const words = (label && !developer) || clash ? kindLabel(path) : null;
    return h('span', { class: 'file-name', 'data-kind': k.id ?? '', 'data-file-name': shownName(path) },
        h('span', { class: 'file-kind-icon', 'data-kind-icon': k.icon, title: kindLabel(path) ?? '' }, icon(k.icon, size)),
        h('span', { class: 'file-name-text' }, shownName(path)),
        words ? h('small', { class: 'file-kind' }, words) : null);
}
/** The name a rename writes from what the person typed: it never loses the file's extension. */
export const renamedName = (typed, was) => renamedTo(typed, was, { developer: developerMode() });
