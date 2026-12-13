/**
 * Old commandagi's three-layer document view (appkit-ui/_shared/documentView.ts) in a pane. The web app kept layer 1
 * ("how I like this editor to open") in the account's settings and layer 3 ("where I left off") in a platform row per
 * drive file. Here:
 *
 *   layer 1   the `views.defaults` setting (settings.json, core/settings.js: keyed by editor id), at the person's
 *             level; one settings model.
 *   layer 3   this browser's storage, keyed `commandagi.view-state:<project>:<path>`, like pins: a workbench file has
 *             no drive id or row. A viewer convenience, never a project file.
 *
 * Layer 2 (the author's view) stays in the document's bytes. Reads return null for "never saved" and throw when
 * storage fails (the transport's contract: a failed read must not look like a first open).
 */
import { l10n } from '../i18n.js';
export const VIEW_STATE_PREFIX = 'commandagi.view-state:';
/**
 * → the transport for setDocumentViewTransport. `storage`: a Web Storage (localStorage); `project()`: the open
 * project's source id; `setting(key, fallback)` / `update(key, value)`: the settings bridge.
 */
export function workbenchViewTransport({ storage, project, setting, update }) {
    const key = fileId => `${VIEW_STATE_PREFIX}${project() ?? 'none'}:${fileId}`;
    const store = () => { if (!storage)
        throw Error(l10n('workbench.ui.this-browser-keeps-no-view-state', 'This browser keeps no view state (storage is unavailable)')); return storage; };
    return {
        async readState(fileId) {
            const raw = store().getItem(key(fileId));
            if (raw === null)
                return null;
            const state = JSON.parse(raw);
            if (!state || typeof state !== 'object' || state.layer !== 3)
                throw Error(l10n('workbench.ui.the-saved-view-of-fileid-is', 'The saved view of {fileId} is not a view state', { fileId }));
            return state;
        },
        async writeState(fileId, state) { store().setItem(key(fileId), JSON.stringify({ layer: 3, view: state.view, seededFrom: state.seededFrom ?? null })); },
        async forgetState(fileId) { store().removeItem(key(fileId)); },
        async readPreference(surfaceId) { return (setting('views.defaults', {}) ?? {})[surfaceId]; },
        async savePreference(surfaceId, view) { await update('views.defaults', { ...(setting('views.defaults', {}) ?? {}), [surfaceId]: view }); }
    };
}
