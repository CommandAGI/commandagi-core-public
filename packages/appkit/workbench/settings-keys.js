/**
 * A control for every settings key (docs/settings.md § every key). Pure over SETTINGS: the control's kind comes from
 * the key's own check and default, so a key added to settings.js has its row with no page code.
 *   bool    a key whose check takes true and false            on / off
 *   choice  a key made by oneOf                               the listed values
 *   number  a key whose default is a number                   a number field
 *   text    a key whose default is a text                     a text field
 *   json    the rest (lists, objects, null by default)        a field of JSON, checked before it is written; a bare
 *                                                             word is taken as a text where the key accepts one
 */
import { SETTINGS } from '../../domain/world/settings.js';
import { levelOf } from '../../domain/world/scopes.js';

/** The keys the other sections of the page already edit; the page of every key leaves them out. */
export const SHOWN_ELSEWHERE = ['workbench.theme', 'workbench.locale', 'workbench.scale', 'world.quality', 'world.walls', 'workbench.newTab', 'explorer.openFiles', 'guides.enabled', 'workbench.developerMode', 'workbench.keybindings', 'editor.default', 'workbench.rail.pins'];

const accepts = (d, v) => { try { return !!d.check(v); } catch { return false; } };

export function controlKind(key) {
    const d = SETTINGS[key];
    // i18n-ignore: a fault of the caller
    if (!d) throw Error(`unknown setting ${key}`);
    if (d.choices) return 'choice';
    if (accepts(d, true) && accepts(d, false)) return 'bool';
    if (typeof d.default === 'number') return 'number';
    if (typeof d.default === 'string') return 'text';
    return 'json';
}

/** The text a field holds for a value. */
export function valueText(kind, value) {
    if (kind === 'text' && typeof value === 'string') return value;
    if (kind === 'json') return value !== null && typeof value === 'object' ? JSON.stringify(value, null, 2) : JSON.stringify(value);
    return String(value);
}

/** Pure. `text` typed into the field of `key` → { ok: true, value } or { ok: false, why }. Empty text is null where null is valid. */
export function parseValue(key, text) {
    const d = SETTINGS[key], kind = controlKind(key), t = String(text).trim();
    let value;
    if (t === '' && accepts(d, null)) value = null;
    else if (kind === 'text') value = t;
    else if (kind === 'number') value = Number(t);
    else {
        try { value = JSON.parse(t); }
        catch { value = accepts(d, t) ? t : undefined; }
    }
    if (value === undefined || !accepts(d, value)) return { ok: false, why: `${key}: ${d.describe}` };
    return { ok: true, value };
}

/** Every key without a control elsewhere, sorted by name. */
export const keyList = (shown = SHOWN_ELSEWHERE) => Object.keys(SETTINGS).filter(k => !shown.includes(k)).sort();

/**
 * The level a change to `key` is written to: `want` when the key allows its kind of level, else the person's own
 * level, else the nearest writable level it allows; null when no writable level takes it.
 */
export function levelFor(key, writable, want, personal) {
    const allowed = writable.filter(r => SETTINGS[key].levels.includes(levelOf(r)));
    return allowed.includes(want) ? want : allowed.includes(personal) ? personal : allowed.at(-1) ?? null;
}

/** The index entries of the keys (`keys/<key>` opens the page of every key at that key), for searchSettings. */
// i18n-ignore: the group's name is passed in by the page, through the resolver
export const settingsKeyIndex = (group = 'settings keys') => Object.keys(SETTINGS).sort().map(key => ({ id: `keys/${key}`, label: key, group, words: SETTINGS[key].title ?? '' }));
