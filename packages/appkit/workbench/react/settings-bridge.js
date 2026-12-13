/**
 * The workbench settings (settings.json per realization: packages/appkit/workbench/prefs.js) as old commandagi's
 * components read and write them. One settings model: a page reads and writes settings.json keys
 * (packages/domain/world/settings.js SETTINGS) one key at a time (`workbenchKey`), in place of the per-browser toggles
 * (lib/hidden.ts) and the per-kind editor choices (hooks/useEditorPrefs.ts, lib/editorPrefs.ts). Writes go to the
 * person's level (local/user, or cloud/user when hosted):
 *
 *   show hidden items                 files.showHidden (the files app's own setting)
 *   default editor per file kind      editor.byKind (per kind; `own` = the person's level, `prefs` = the merge),
 *                                     with editor.default per extension in `prefs` as `.ext` keys (the more specific)
 *
 * The shell installs its settings once (react/host.jsx installServices → setWorkbenchSettings) as
 *   { get(key), own(key), byExtension(key) → { '.ext': value }, update(key, value) → Promise, on(fn) → off }.
 * A shared chunk, so every app on the page sees one bridge. Pure except for that holder.
 */
import { l10n } from '../i18n.js';
let bridge = null;
const listeners = new Set();
let version = 0;
export function setWorkbenchSettings(next) {
    if (bridge || !next)
        return;
    bridge = next;
    bridge.on?.(() => { version++; for (const fn of listeners)
        fn(); });
}
export const workbenchSetting = (key, fallback) => { const v = bridge?.get(key); return v === undefined || v === null ? fallback : v; };
/** The value at the person's own level (not the merge), or the fallback. */
export const ownWorkbenchSetting = (key, fallback) => { const v = bridge?.own?.(key); return v === undefined || v === null ? fallback : v; };
/** A per-extension setting's merged values ({ '.md': 'text' } for "[.md]": { "editor.default": "text" }). */
export const workbenchExtensionSetting = key => { const v = bridge?.byExtension?.(key); return plain(v) ? v : {}; };
export async function updateWorkbenchSetting(key, value) {
    if (!bridge)
        throw Error(l10n('workbench.ui.settings-are-not-available-in-this', 'Settings are not available in this pane'));
    await bridge.update(key, value);
}
export function subscribeSettings(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export const settingsVersion = () => version;

const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
/**
 * One settings key as a page reads and writes it (shims/web/useSetting.js `useSetting`): `value` is the merge,
 * `own` the person's level (what a write of one entry of a map starts from, so a default from a broader level is never
 * copied into the person's file), `set(value)` writes it at the person's level (null removes it).
 */
export const workbenchKey = (key, fallback) => ({
    value: workbenchSetting(key, fallback),
    own: ownWorkbenchSetting(key, fallback),
    set: value => updateWorkbenchSetting(key, value)
});
/**
 * The old hook's shape (pure): { prefs, own }. `prefs` opens files: editor.byKind merged, and editor.default per
 * extension as `.ext` keys, which the one resolver (@commandagi/core resolveDocumentSurface) prefers over the kind's,
 * as the shell's own does. `own` is what the old "default editor per kind" control edits: editor.byKind at the
 * person's level.
 */
export function editorPrefsFrom(get, own, byExtension = () => ({})) {
    const merged = get('editor.byKind', {}), mine = own('editor.byKind', {}), exts = byExtension('editor.default');
    const perExt = Object.entries(plain(exts) ? exts : {}).filter(([ext, id]) => /^\.[^.]+$/.test(ext) && typeof id === 'string' && id);
    return { prefs: { ...(plain(merged) ? merged : {}), ...Object.fromEntries(perExt) }, own: plain(mine) ? { ...mine } : {} };
}
/** The person's own map after setting one kind (null clears it): the value to write to editor.byKind (pure). */
export function editorPrefsWith(own, kind, appId) {
    const next = { ...(own ?? {}) };
    if (appId)
        next[kind] = appId;
    else
        delete next[kind];
    return Object.keys(next).length ? next : null;
}
