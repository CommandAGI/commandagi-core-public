/**
 * Editor registry: every file view is an editor module. The pane asks the registry which editors can open a file.
 * Resolution is pure (core/editors.js). This module adds mounting, the "always open .ext with" user preference
 * and the "open with…" menu items. Editors never import app.js; they get everything they need in `ctx`:
 *
 *   mount(container, file, ctx) → dispose | Promise<dispose>
 *   file: { name, path?, bytes: ArrayBuffer, mime? }
 *   ctx:  { editor, path, name, mime, source, writable, state, onState(state), onOpenPath?(path),
 *           save(bytes, { type }) → Promise<{ written, path?, downloaded? }>, download(bytes?, type?, name?),
 *           watch?(onChange) → stop (the file changed on disk: the host's watch of its folder; absent where nothing is watched),
 *           reread() → bytes (the file as it is now; later saves name the version read),
 *           toast(message, error?), log(message), services: { cameras, confirm, prompt, toast, log, readAddress, me (the page's person: person:<id>) }, clock (the window's one clock, or null),
 *           focused (whether this pane has the shell's focus; an editor takes the keyboard on mount only when it does: a pane that takes it
 *           from another moves the focus, and two such panes in one dashboard would take it from each other forever),
 *           claimCinema() → release   (a surface that is worth watching full-screen claims cinema while mounted; release on dispose),
 *           openWith?(editorId) (show this file in another editor of this pane, e.g. a video in the video editor),
 *           openFile?(path, editorId?, { beside? }) (open another file of its drive; `beside`: in a new pane split beside this one), closePane?(), openMenu?(anchor, rows), openApp?(id) (open an app in a pane),
 *           asGraph (the pane shows this file as its node graph: the editor's published graph fills the pane, file-menu.js),
 *           showGraph?() (show this file's node graph in a pane: an editor's "show this thing's node"),
 *           reveal?(region, panelId) (ask the shell to show one of this editor's own panels, e.g. reveal('right', 'details')),
 *           accountDrive?() (the home drive of the account the window works in, or null: an editor whose files live in the account),
 *           workingOrganisation?() (the organisation the window works in, as its id, or null for the person's own account),
 *           homeFolder?() (the person's home folder, an address), locate?(address) ({ source, path } of the drive here that holds it),
 *           onOpenPath?(path or address, { view?, editor? }) (the pane shows that file in place; `view`: its editor's first view),
 *           linked (the tab's linked selection, linked-selection.js: select(from, keys), hover(from, keys), subscribe), paneId,
 *           surface: { header, mark, setPanels(list), setCommands(list) } (what a live editor shows in the pane's header
 *           row and beside its title, hoists into the docks, and gives the command palette; see createSurface) }
 * An editor that declares `keepAlive: true` (old commandagi's React editors, and the media editors: the media player,
 * the image viewer, the stream viewer) mounts once per pane, and each render re-attaches it (live.js); it does not
 * remount and read its document again. A redraw then keeps its element (a playing video, its blob URL) and the keyboard
 * focus in it. It mounts again only when the pane shows another file, editor or mode (liveId), the file changes on disk,
 * or the editor asks (`reload()`). `untitled: '.ext'` (or a list of them) means it can start
 * a new, unnamed document that becomes a file on its first save (openUntitled).
 *
 * An editor may declare `preview(file, ctx) → Promise<picture | null>` beside `mount`: the picture of a file it opens
 * (docs/suggestions.md § previews, previews.js). The files it draws are the row of the preview table under the
 * editor's id (packages/domain/world/previews.js): the files it opens by default. A person's "open with" preference
 * does not change a file's picture.
 *   file: { address, path, name, bytes, version }
 *   ctx:  { width, height, values, at, theme, read(ref) → file | null, draw(ref) → another file's picture,
 *           shoot(meshes, { yaw, pitch, fill, overlay, stand }) → Blob (the one shared 3D view), color(token), rgb(token) }
 *   picture: a canvas, an ImageBitmap, a Blob, SVG markup, or { text } (first lines, drawn as live text)
 * The function may load what it draws with on first use (a bundled editor's comes from its app: bundled.js).
 * A save through `ctx.save` forgets the file's pictures (previews.js invalidate).
 */
import { h, button, notice, download } from '../dom.js';
import { promptDialog, confirmDialog } from '../dialogs.js';
import { extensionSettings, updateSetting, personalLevel, setting, settingsLayer } from '../prefs.js';
import { createEditorRegistry, extOf, looksText } from '../../../domain/world/editors.js';
import { canWrite, ensureEditorStyles, writeInPlace, settleText } from './save.js';
import { growsOnly, readRecording } from '../../../runtime/adapters/files.js';
import { panelKey } from '../panels.js';
import { presenceLayer } from '../presence.js';
import paneEditors from './all.js';
import { l10n, editorLabel } from '../i18n.js';
import { registerPreview, invalidate } from '../previews.js';
import { address } from '../../../domain/world/addresses.js';
import { untitledExts } from '../apps.js';
import { renamedName, developerMode } from '../file-names.js';
import { declaredFormatOf } from '../../../domain/world/document-kinds.js';
import { extractModuleManifest, valueKindById, isCodeFilePath } from '../../../domain/world/value-kinds.js';
import { ArtifactConsumerGraph } from '../../../domain/world/artifact-consumers.js';
import { mountDeclaredForm } from './declared-form.js';
/** The editors that show a file as its source: developer mode's. */
const SOURCE_EDITORS = new Set(['code', 'text', 'binary']);

export const registry = createEditorRegistry();
// Read an editor's name through the interface locale each time: workbench.editor.<id>, else old commandagi's
// core.apps.<id> (a bundled editor), else the given English. An editor that draws its files (`preview(file, ctx)`
// beside `mount`) registers that preview under its own id: the files it draws are its row of the preview table.
const registerEditor = registry.register.bind(registry);
registry.register = e => {
    const registered = registerEditor(Object.defineProperty({ ...e }, 'name', { get: () => editorLabel(e.id, e.name), enumerable: true }));
    if (e.preview)
        registerPreview({ id: e.id, draw: e.preview });
    return registered;
};
for (const e of paneEditors)
    registry.register(e);

/**
 * Unified save -> manifest -> reverse dependency graph -> consumer/thumbnail trigger graph for the workbench shell.
 * Every save through `ctx.save` indexes the file's manifest, invalidates reverse dependents' previews, and notifies
 * subscribed UX surfaces.
 */
export const artifactGraph = new ArtifactConsumerGraph({
    debounceMs: 0,
    onThumbnail: event => {
        for (const target of [event.path, ...event.invalidatedPaths])
            try { invalidate(target); } catch { /* a non-address path keeps no preview cache */ }
    },
    onDependentInvalidated: event => {
        for (const dep of event.invalidatedPaths)
            try { invalidate(dep); } catch { /* ignore */ }
    },
});
/** Subscribe a UX surface callback to artifact saves (or transitive dependency saves) on `pathOrWildcard`. */
export const onArtifactSurfaceChange = (pathOrWildcard, listener) => artifactGraph.subscribeSurface(pathOrWildcard, listener);
const decodeCodeBytes = bytes => {
    if (!bytes)
        return undefined;
    try {
        return new TextDecoder('utf-8', { fatal: false }).decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    }
    catch {
        return undefined;
    }
};
/**
 * The ModuleManifest of a file (`path` string or `{ path, name, bytes, source, mime }`), extracting defaultKind,
 * named exports and dependencies via `value-kinds.js` when bytes/source are present (and caching it in `artifactGraph`).
 */
export function manifestOf(fileOrPath, { source, bytes, mime = '', evalGraph = null } = {}) {
    const isObj = fileOrPath && typeof fileOrPath === 'object';
    const path = isObj ? (fileOrPath.path ?? fileOrPath.name ?? '') : String(fileOrPath ?? '');
    const rawBytes = bytes ?? (isObj ? fileOrPath.bytes : undefined);
    const rawMime = mime || (isObj ? (fileOrPath.mime ?? '') : '');
    const rawSource = source ?? (isObj && typeof fileOrPath.source === 'string' ? fileOrPath.source : undefined);
    const text = typeof rawSource === 'string' ? rawSource : (rawBytes && isCodeFilePath(path) && looksText(rawBytes) ? decodeCodeBytes(rawBytes) : undefined);
    if (text !== undefined || evalGraph)
        return path ? artifactGraph.indexFile({ path, source: text, bytes: rawBytes, mime: rawMime, evalGraph }) : extractModuleManifest(text, path, evalGraph, { mime: rawMime });
    return (path ? artifactGraph.getManifest(path) : null) ?? extractModuleManifest(undefined, path, null, { mime: rawMime });
}
/** All exported abstractions of a module (`{ default?, [namedExport]: { kind, name } }`) so UX surfaces can inspect multi-export files. */
export const exportsOf = (fileOrPath, opts) => manifestOf(fileOrPath, opts).exports;

/** The bytes of each recording a pane shows, by source and path: what a change is read against (a recording that grew
 *  is read in the part after them). The newest eight are kept, and a file over the viewer limit is never kept. */
const readBefore = new Map();
const READ_KEPT = 8, READ_KEPT_BYTES = 32 * 1024 * 1024;
const readKey = (source, path) => `${source?.id ?? 'none'}\n${path}`;
/** The file this editor wrote changed: its manifest & reverse dependents are updated through the unified save trigger,
 *  its pictures (and its dependents' pictures) are invalidated, and cached recording bytes are dropped. */
const changed = (source, path, bytes = null, { reason = 'interactive', mime = '' } = {}) => { if (source?.id && path)
    try {
        readBefore.delete(readKey(source, path));
        const addr = address(source.id, path);
        const text = bytes && isCodeFilePath(path) && looksText(bytes) ? decodeCodeBytes(bytes) : undefined;
        artifactGraph.onFileSaved({ path: addr, source: text, bytes: bytes ?? undefined, mime, reason });
        invalidate(addr);
    }
    catch { /* a source whose id is not an address */ } };
/** The host services that editors can use (app.js calls this once at boot). */
const services = { clock: null, toast: () => { }, log: () => { }, cameras: null, live: null, panels: null, confirm: confirmDialog, prompt: promptDialog };
export function configureEditors(s) { Object.assign(services, s); }

/**
 * The file kind of a path: old commandagi's taxonomy, @commandagi/node-kinds `resolveNodeKind` (the kind ids that the
 * old apps' `opens` and `editor.byKind` use: `markdown`, `3d`, `eda` …). The shell is plain JS, so the module comes
 * with the app bundle (dist-apps/node-kinds.js; bundled.js loads it at boot). Until then, or with no bundle, a path's
 * kind is unknown (null), and only the per-extension preference applies.
 */
let nodeKinds = null;
export function setNodeKinds(module) { nodeKinds = typeof module?.resolveNodeKind === 'function' ? module : null; }
/** The node kind of `path` (an id like `markdown`), or null when the taxonomy is not loaded or has no row for it. */
export function nodeKindOf(path) {
    if (!nodeKinds || !path)
        return null;
    try {
        const kind = nodeKinds.resolveNodeKind({ name: String(path).split('/').pop() }).id;
        return kind === 'other' ? null : kind;
    }
    catch {
        return null;
    }
}
/** A kind's label ("Markdown") for menus, or the id. */
const kindLabel = kind => { try {
    return nodeKinds?.nodeKindById?.(kind)?.label ?? kind;
}
catch {
    return kind;
} };
/** "Always open .ext with": the `editor.default` setting per extension ("[.md]": { "editor.default": "text" }). */
export function editorPrefs() { return extensionSettings('editor.default'); }
/** "Always open <kind> files with": the `editor.byKind` setting ({ markdown: 'docs' }), merged broad → specific. */
export function kindPrefs() { const v = setting('editor.byKind'); return v && typeof v === 'object' ? v : {}; }
/**
 * The one "open with" preference: `id` for the file's kind (`editor.byKind`, which old commandagi's "open with"
 * settings also write) when the taxonomy knows the kind, else for its extension (`editor.default`). `id` null clears
 * both spellings at that level, so broader levels (or the built-in default) decide again. It goes to your personal
 * settings level (commandagi on this computer, or your account when hosted) unless `level` names another.
 */
export function setEditorPreference(ext, id, level = personalLevel(), { kind = null } = {}) {
    // One level's file, written one change at a time (each change names the version that the previous one left).
    (async () => {
        if (kind) {
            const own = settingsLayer(level)['editor.byKind'], next = { ...(own && typeof own === 'object' ? own : {}) };
            if (id)
                next[kind] = id;
            else
                delete next[kind];
            await updateSetting(level, 'editor.byKind', Object.keys(next).length ? next : null);
        }
        if (ext && (!kind || !id) && (!kind || settingsLayer(level)[`[${ext}]`]?.['editor.default'] !== undefined))
            await updateSetting(level, 'editor.default', kind ? null : id ?? null, { ext });
    })().catch(e => services.toast(e, true));
}
/**
 * The editors that can open `path`, default first. After a read, pass bytes (or source/mime) for content sniffing
 * and code-as-data value-kind resolution (so plain `bracket.tsx` exporting `<design>` opens directly in 3D CAD,
 * `reel.tsx` exporting `<video>` opens in VSE, and `acme.tsx` exporting `<company>` opens in Company).
 */
export function editorsFor(path, { mime, bytes, source, evalGraph } = {}) {
    const isText = bytes ? looksText(bytes) : typeof source === 'string' ? true : undefined;
    const prefs = editorPrefs(), kPrefs = kindPrefs(), nKind = nodeKindOf(path);
    let list = registry.resolve(path, { mime, text: isText, prefs, kindPrefs: kPrefs, kind: nKind });
    if (isCodeFilePath(path)) {
        const manifest = (typeof source === 'string' || bytes || evalGraph)
            ? manifestOf(path, { source, bytes, mime, evalGraph })
            : artifactGraph.getManifest(path);
        const vk = manifest?.isCodeAsData && manifest.defaultKind ? valueKindById(manifest.defaultKind) : null;
        if (vk?.surfaces?.length) {
            const orderedIds = vk.defaultSurface ? [vk.defaultSurface, ...vk.surfaces.filter(id => id !== vk.defaultSurface)] : [...vk.surfaces];
            const preferredId = kPrefs[vk.kind] ?? (nKind ? kPrefs[nKind] : null);
            const seen = new Set();
            const merged = [];
            const push = editor => {
                if (editor && !seen.has(editor.id)) {
                    seen.add(editor.id);
                    merged.push(editor);
                }
            };
            if (preferredId)
                push(registry.get(preferredId));
            for (const id of orderedIds)
                push(registry.get(id));
            for (const editor of list)
                push(editor);
            list = merged;
        }
    }
    // An editor a feature flag hides from this account does not open files (app.js `editorOn`, docs/feature-flags.md).
    return list.filter(e => services.editorOn?.(e.id) !== false);
}
/**
 * Warm an editor's lazy module (its `load()`, a dynamic import) before it is needed: hover on an explorer or
 * quick-open row. Idempotent: one load per editor per page. A failed warm is forgotten, so the next hover tries again.
 */
const warming = new Map();
export function warmEditor(id) {
    const e = id ? registry.get(id) : null;
    if (!e?.load)
        return Promise.resolve();
    if (!warming.has(id)) {
        const p = Promise.resolve().then(() => e.load());
        p.catch(() => warming.delete(id));
        warming.set(id, p);
    }
    return warming.get(id);
}
/** Warm the editor that would open `path` by default (the name decides; nothing is read). */
export const warmFile = path => path ? warmEditor(editorsFor(path)[0]?.id) : Promise.resolve();
/** The pane state records the editor chosen for the file it shows: `pane.editor = { path, id }` (path = pane.selected). */
export function openWith(pane, editorId) { if (editorId)
    pane.editor = { path: pane.selected, id: editorId };
else
    delete pane.editor; return pane; }
export const paneEditor = (pane, path) => pane?.editor?.path === path ? pane.editor.id : null;
/** Show the pane's file as a node graph in editor `editorId` (file-menu.js View as Node Graph); openWith shows the editor again. */
export function viewAsGraph(pane, editorId) { pane.editor = { path: pane.selected, id: editorId, graph: true }; return pane; }
/** Whether the pane shows `path` as its node graph. */
export const paneShowsGraph = (pane, path) => pane?.editor?.path === path && pane.editor.graph === true;
/**
 * Items for app.js openMenu(): pick an editor for this file, and set or clear the per-extension default.
 * `current` is the editor that shows it now (null if not open); `onPick(id | null)` opens it with that editor.
 */
export function openWithItems(path, current, onPick) {
    // The code, text and hex editors are developer mode's on rich documents (docs/regions.md § file names), unless one
    // is the file's own default (a plain .py or .txt) or shows it now; outside it a document's code is "View code" in
    // the pane's ⋯. When a file's default already is Text editor or Code, keep both overlapping apps offered together.
    const all = editorsFor(path);
    const textOrCodeDefault = all[0]?.id === 'code' || all[0]?.id === 'text';
    const list = developerMode() ? all : all.filter((e, i) => i === 0 || e.id === current || !SOURCE_EDITORS.has(e.id) || (textOrCodeDefault && (e.id === 'code' || e.id === 'text')));
    const ext = extOf(path), kind = nodeKindOf(path), pref = editorPrefs()[ext] ?? (kind ? kindPrefs()[kind] : undefined);
    const builtIn = registry.resolve(path, { prefs: {} })[0];
    const shown = current ?? list[0]?.id, items = [{ head: l10n('workbench.ui.open-with', 'Open with') }];
    for (const e of list)
        items.push({ label: e.name, glyph: e.id === shown ? '•' : '', hint: e === list[0] ? l10n('workbench.ui.default', 'Default') : '', run: () => onPick(e.id) });
    const forExt = [], what = kind ? `${kindLabel(kind)} files` : `${ext} files`;
    if ((ext || kind) && shown && shown !== list[0]?.id)
        forExt.push({ label: l10n('workbench.ui.always-open-with-value', 'Always open with {value}', { value: registry.get(shown)?.name ?? shown }), glyph: '✓', run: () => { setEditorPreference(ext, shown, undefined, { kind }); onPick(shown); } });
    if ((ext || kind) && pref && pref !== builtIn?.id)
        forExt.push({ label: l10n('workbench.ui.reset-to-value', 'Reset to {value}', { value: builtIn?.name ?? 'built-in default' }), glyph: '↺', run: () => { setEditorPreference(ext, null, undefined, { kind }); onPick(null); } });
    return forExt.length ? [...items, { head: what }, ...forExt] : items;
}
/**
 * What a live surface keeps between renders (live.js): the element it shows in its pane's header row, the element
 * beside the pane's title (the unsaved dot, the code affordance), the panels it hoists into the docks, and the commands
 * the shell's palette lists while its pane has focus (app.js appCommands). It contributes them under the pane's current owner whether or not the pane has focus (the
 * panel registry lists only the focused pane's owners, so a focus change shows them with no new contribution).
 * `focused` only decides when to carry out a `reveal` that was asked for before focus.
 * list: [{ id, region, label, icon?, dot?, order?, element, onShow? }]; commands: [{ id, label, group?, shortcut?, run }]
 */
const surfacesByNode = new WeakMap();
export function createSurface(paneId = null, node = null) {
    let owner = null, focused = false, list = [], shown = new Set(), wanted = new Map(), commands = [], annotator = null;
    const focusListeners = new Set();
    const setFocused = next => {
        const v = !!next;
        if (focused === v)
            return;
        focused = v;
        for (const fn of focusListeners)
            fn(focused);
    };
    const header = h('span', { class: 'cagi-app cagi-head-slot' });
    const mark = h('span', { class: 'cagi-app cagi-title-mark' });
    const annotations = {
        publish(handle) {
            annotator = handle;
            if (paneId)
                services.annotations?.publish(paneId, handle);
        },
        clear(handle) {
            if (!handle || annotator === handle)
                annotator = null;
            if (paneId)
                services.annotations?.clear(paneId, handle);
        },
        getState: () => (paneId ? services.annotations?.getState(paneId) : null) ?? { active: false, items: [], selectedId: null },
        subscribeState: cb => (paneId ? services.annotations?.subscribeState(paneId, cb) : null) ?? (() => { }),
        requestCreate: draft => { if (paneId) services.annotations?.requestCreate(paneId, draft); },
        selectAnnotation: id => { if (paneId) services.annotations?.selectAnnotation(paneId, id); },
    };
    const flush = () => {
        for (const [region, id] of wanted)
            if (shown.has(id)) {
                services.reveal?.(region, panelKey(owner, id));
                wanted.delete(region);
            }
    };
    const sync = () => {
        const reg = services.panels;
        if (!reg || !owner)
            return;
        const ids = new Set();
        for (const p of list)
            // A tab the registry refuses (no icon) is left out and named in the event log: the throw reached the
            // editor's own effect and unmounted the whole page (2026-11-13: the hosted home's Files drew nothing).
            try {
                reg.contribute(owner, { id: p.id, region: p.region, label: p.label, icon: p.icon, dot: !!p.dot, order: p.order ?? 200, render: el => { el.append(p.element); p.onShow?.(); return () => p.element.remove(); } });
                ids.add(p.id);
            }
            catch (e) {
                services.log?.(String(e?.message ?? e));
            }
        for (const id of shown)
            if (!ids.has(id))
                reg.withdraw(owner, id);
        shown = ids;
    };
    const api = {
        header,
        mark,
        annotations,
        isFocused: () => focused,
        onFocus(fn) {
            focusListeners.add(fn);
            return () => focusListeners.delete(fn);
        },
        setAnnotator(handle) {
            if (handle)
                annotations.publish(handle);
            else if (annotator)
                annotations.clear(annotator);
        },
        setPanels(next) { list = next; sync(); },
        // An open palette ranks the focused pane's commands again: an editor gives them after it has drawn (an
        // effect), so they can arrive while the palette is already open and typed into.
        setCommands(next) { commands = next; services.commandsChanged?.(); },
        commands: () => commands,
        /**
         * Bring one of this surface's own tabs forward in a dock (`region` left | right | bottom; `id` as set). An
         * editor asks as it mounts, before its pane attaches it and before its tabs exist, so the last request per
         * region waits for the attach.
         */
        reveal(region, id) {
            if (owner && focused && shown.has(id))
                services.reveal?.(region, panelKey(owner, id));
            else
                wanted.set(region, id);
        },
        /** The pane rendered: `owner` names its panels (file or view); `focused` says whether the docks follow it. */
        attach(o, f) {
            // The docks keep showing this surface's tabs under its new owner (a first save, a rename).
            if (owner && o !== owner && shown.size)
                services.rehome?.(owner, o);
            if (owner && o !== owner && services.panels)
                for (const id of shown)
                    services.panels.withdraw(owner, id);
            if (o !== owner)
                shown = new Set();
            owner = o;
            setFocused(f);
            sync();
            if (focused)
                flush();
        },
        /** Focus moved to (true) or away from (false) this surface's pane without a render: a waiting reveal occurs now. */
        focus(f) {
            setFocused(f);
            if (focused && owner)
                flush();
        }
    };
    if (node)
        surfacesByNode.set(node, api);
    return api;
}
/**
 * The live-surface id of editor `id` that shows `path` of `source` in `mode` (what the pane opens the file with: a
 * dashboard's params, autorun). A pane re-attaches its surface while this id stays the same, and mounts the editor
 * again only when it changes.
 */
// Whether the drive writes is part of the key: an editor holds the writers it was mounted with, and a drive gains them
// after it opened (another account's home, once the platform says an `edit` share admits the person: app.js askHomeReach).
export const liveId = (id, source, path, mode = '') => `${id}:${source?.id ?? 'none'}:${path}${mode ? `#${mode}` : ''}${typeof source?.write === 'function' ? '' : ':read-only'}`;
/**
 * The shell's redraw empties the page. Before it does, the live surfaces move here (`parkLive`), so they never leave
 * the document. A surface whose pane shows the same thing goes back into that pane's frame as the frame is built
 * (app.js `earlyFrame`), so it waits here for one task and no paint; one whose pane shows something else, or whose tab
 * is in the background, waits here until its pane's draw or `unparkLive`. Why it stays in the document: a move out of it drops an editable element's native undo steps (the docs editor's undo), its focus
 * and its caret. `moveBefore` moves a node without taking it out (Chromium 133 and later); without it, a surface is
 * taken out and put back, as before. `unparkLive` takes out what no pane claimed.
 */
// A parked surface keeps its place and its size (`parkLive` pins them), so nothing in it measures a change while it
// waits: a ResizeObserver (an op panel's clamp, a canvas) sees the redraw's real change only, after it is put back.
const parking = () => document.getElementById('live-parking') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'live-parking', ariaHidden: 'true', style: 'position:fixed;inset:0;visibility:hidden;pointer-events:none;overflow:hidden;z-index:-1' }));
const PINNED = 'parkedStyle';
const pin = node => {
    const r = node.getBoundingClientRect();
    node.dataset[PINNED] = node.style.cssText;
    Object.assign(node.style, { position: 'absolute', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
};
const unpin = node => {
    if (node.dataset[PINNED] === undefined)
        return;
    node.style.cssText = node.dataset[PINNED];
    delete node.dataset[PINNED];
};
const moveInto = (parent, node) => {
    if (typeof parent.moveBefore === 'function' && node.isConnected && parent.isConnected)
        try {
            parent.moveBefore(node, null);
            return;
        }
        catch { }
    parent.append(node);
};
export function parkLive(root) {
    const nodes = [...root.querySelectorAll('.live-surface')];
    if (nodes.length) {
        const park = parking();
        // Measured before any moves: each where it was drawn.
        for (const n of nodes)
            pin(n);
        for (const n of nodes)
            moveInto(park, n);
    }
}
export function unparkLive() {
    const park = document.getElementById('live-parking');
    if (park) {
        // Surfaces left in parking belong to a background tab: release focus so screen-level portals hide.
        for (const n of park.children)
            surfacesByNode.get(n)?.focus?.(false);
        park.replaceChildren();
    }
    // The redraw is done: keys for a held focus that no pane put back (its tab went to the background, the focus moved
    // on) are dropped, and the body takes keys again.
    releaseKeys(null);
}
/**
 * Put a kept surface back in its pane (a mounted app, the settings page). Every way back unpins: a surface left pinned
 * is pinned again at the next redraw from where it stood, so its offset grows with each redraw until it is off screen.
 */
export function placeLive(container, node) {
    if (node.parentNode !== container)
        moveInto(container, node);
    unpin(node);
}
/**
 * The element inside a live surface that has the keyboard as the shell starts a redraw (app.js shell()). A redraw
 * takes every live surface out of the page, and the browser drops the focus of a removed element at once: attachLive
 * gives it back. A redraw that starts with nothing focused keeps what an unfinished one held; focus moved elsewhere
 * (a dialog, the palette) forgets it.
 */
let heldFocus = null;
export function holdFocus(el = document.activeElement) {
    if (el?.closest?.('.live-surface')) {
        heldFocus = el;
        holdKeys();
    }
    else if (el && el !== document.body)
        heldFocus = null;
}
/**
 * Keys pressed while the held focus is out of the page go to the body, and the editor never sees them (a redraw without
 * `moveBefore`: Firefox, Safari). They wait here and reach the element when attachLive gives it the focus back, in
 * order, as untrusted events: the editor's own key handlers act on them, the browser's built-in ones do not. Focus
 * that moved on (a dialog, the palette) takes its keys as usual.
 */
let heldKeys = null;
const KEY_EVENTS = ['keydown', 'keypress', 'keyup'];
function catchKey(e) {
    const at = document.activeElement;
    if (!heldFocus || heldFocus === at || (at && at !== document.body))
        return;
    e.preventDefault();
    e.stopImmediatePropagation();
    heldKeys.push(e);
}
function holdKeys() {
    if (heldKeys)
        return;
    heldKeys = [];
    for (const type of KEY_EVENTS)
        window.addEventListener(type, catchKey, true);
}
function releaseKeys(to) {
    if (!heldKeys)
        return;
    const queued = heldKeys;
    heldKeys = null;
    for (const type of KEY_EVENTS)
        window.removeEventListener(type, catchKey, true);
    if (to?.isConnected)
        for (const e of queued)
            to.dispatchEvent(new KeyboardEvent(e.type, { key: e.key, code: e.code, location: e.location, repeat: e.repeat, isComposing: e.isComposing,
                ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, bubbles: true, cancelable: true, composed: true }));
}
function attachLive(container, entry, pane) {
    seatLive(container, entry);
    container.classList.add('editor-host');
    entry.data.surface?.attach(pane.owner, pane.focused);
}
/**
 * A live surface into `container`, with the keyboard it held. The shell seats a kept surface twice in one draw: as it
 * builds the pane's frame (app.js `earlyFrame`: nothing waits for the draw's reads), then where the pane's own draw
 * puts it (attachLive).
 */
export function seatLive(container, entry) {
    // A re-attach without `moveBefore` takes a live surface out of the page for a moment, which drops the focus inside
    // it (a click into the pane redraws the shell when the press ends; a place that was read redraws it at any time).
    // Put the focus back, so keys continue to reach the editor.
    // A held focus comes back only while nothing has the keyboard: focus that moved on (a composer in a dock) stays.
    const idle = !document.activeElement || document.activeElement === document.body;
    const focused = entry.node.contains(document.activeElement) ? document.activeElement : idle && entry.node.contains(heldFocus) ? heldFocus : null;
    for (const c of [...container.childNodes])
        if (c !== entry.node)
            c.remove();
    placeLive(container, entry.node);
    if (focused === heldFocus)
        heldFocus = null;
    if (focused && focused !== document.activeElement && focused.isConnected)
        try {
            focused.focus({ preventScroll: true });
        }
        catch { }
    if (focused && !heldFocus)
        releaseKeys(focused);
}
/**
 * Open a file into `container`: resolve by path, read it, resolve again with a content sniff, then replace the
 * container's content with the editor. `reload()` asks the host to open the file again (a recording can grow).
 * `editor`: the id that the pane asked for; ignored when it cannot open this file. View state is per editor:
 * `stateFor(editorId)` → state, `onState(state, editorId)`. `pane` ({ id, owner, focused }) lets a keepAlive editor
 * stay mounted across renders. Returns { editor, editors, file, dispose, header, mark }.
 */
export async function openFile(container, { source, path, entry, editor: wanted, mode = '', stateFor = () => undefined, onState = () => { }, onOpenPath, claimCinema, reload, openWith = null, isStale = () => false, pane = null, host = {} }) {
    let editors = editorsFor(path), chosen = editors.find(e => e.id === wanted) ?? editors[0];
    // A live surface of this pane already shows this file in this editor: re-attach it and read nothing.
    const kept = pane && services.live?.get(pane.id);
    if (kept && chosen?.keepAlive && kept.id === liveId(chosen.id, source, path, mode)) {
        services.live.claim(pane.id, kept.id, () => { throw Error(l10n('workbench.ui.unreachable', 'Unreachable')); });
        attachLive(container, kept, pane);
        return { editor: chosen, editors, file: kept.data.file, dispose: () => { }, header: kept.data.surface?.header ?? null, mark: kept.data.surface?.mark ?? null };
    }
    // A recording that grew since this pane last read it is read in the part after those bytes (a run writing its
    // records while a chart or a market pane follows it); every other file is read whole.
    const key = readKey(source, path), before = readBefore.get(key) ?? null;
    const file = await readRecording(source, path, entry, before);
    if (growsOnly(path) && file.bytes.byteLength <= READ_KEPT_BYTES) {
        readBefore.delete(key);
        readBefore.set(key, { bytes: file.bytes, mime: file.mime, version: file.version ?? null });
        while (readBefore.size > READ_KEPT)
            readBefore.delete(readBefore.keys().next().value);
    }
    file.path ??= path;
    editors = editorsFor(path, { mime: file.mime, bytes: file.bytes });
    chosen = editors.find(e => e.id === wanted) ?? editors[0];
    if (isStale())
        return { editor: chosen, editors, file, dispose: () => { } };
    const options = { editor: chosen.id, source, path, paneId: pane?.id ?? null, state: stateFor(chosen.id), onState: s => onState(s, chosen.id), onOpenPath, claimCinema, reload, openWith, focused: pane ? pane.focused : true, ...host, reveal: host.reveal && pane ? (region, id) => host.reveal(region, id ? panelKey(pane.owner, id) : null) : undefined };
    if (chosen.keepAlive && pane && services.live) {
        const entryLive = services.live.claim(pane.id, liveId(chosen.id, source, path, mode), () => {
            const node = h('div', { class: 'live-surface' }), surface = createSurface(pane.id, node);
            // A rename keeps the surface: it gets the new path as its key before the pane redraws.
            const ready = mountEditor(node, file, { ...options, surface, onMoved: (to, was, how = {}) => { if (!how.remount)
                    services.live.rekey(pane.id, liveId(chosen.id, source, to, mode)); host.onMoved?.(to, was); } });
            // A file that people edit live (the cloud Drive): the others' pointers and selections over the editor.
            const unpresent = typeof source.live === 'function' ? presenceLayer({ session: source.live(path), node, pick: () => surface.pick ?? null }) : () => { };
            return { node, ready, data: { file, surface }, dispose: () => { surface.setAnnotator(null); unpresent(); void ready.then(d => d()); } };
        });
        attachLive(container, entryLive, pane);
        return { editor: chosen, editors, file, dispose: () => { }, header: entryLive.data.surface.header, mark: entryLive.data.surface.mark };
    }
    // What the pane showed ("loading file…") stays until the editor's styles are in: emptied before, the pane was
    // blank while they loaded.
    await ensureEditorStyles();
    if (isStale())
        return { editor: chosen, editors, file, dispose: () => { } };
    container.replaceChildren();
    // Every editor in a pane has its header slot and title mark (its menu rows and unsaved dot, chrome.js headerActions).
    const surface = pane ? createSurface(pane.id) : null;
    const dispose = await mountEditor(container, file, { ...options, surface });
    surface?.attach(pane.owner, pane.focused);
    return { editor: chosen, editors, file, dispose: () => { surface?.setAnnotator(null); dispose(); }, header: surface?.header ?? null, mark: surface?.mark ?? null };
}
/**
 * A new, unnamed document in editor `editorId` (workbench.newTab "editor:<id>", or the palette), kept alive in its pane.
 * It becomes a file on its first save: the person names it, and it is written into `dir` of `source` (a download when
 * the source cannot write). `onSaved(path)` lets the pane become that file's pane without a remount of the editor.
 */
export function openUntitled(container, { editor: editorId, name, source, dir = '', pane, state, onState, onSaved = () => { }, host = {} }) {
    const editor = registry.get(editorId);
    if (!editor?.untitled)
        throw Error(l10n('workbench.ui.editorid-cannot-start-a-new-document', '{editorId} cannot start a new document', { editorId }));
    const id = `untitled:${editorId}:${name}`;
    let entryLive = services.live.get(pane.id);
    if (!entryLive || entryLive.id !== id)
        entryLive = services.live.claim(pane.id, id, () => {
            const node = h('div', { class: 'live-surface' }), surface = createSurface(pane.id, node), file = { name, path: null, bytes: new ArrayBuffer(0), mime: '' };
            const ready = mountEditor(node, file, { editor: editorId, source, path: null, paneId: pane.id, state, onState, untitled: { dir, onSaved: path => { services.live.rekey(pane.id, liveId(editorId, source, path)); file.path = path; file.name = path.split('/').pop(); onSaved(path); } }, surface, ...host, onMoved: (to, was, how = {}) => { if (!how.remount)
                services.live.rekey(pane.id, liveId(editorId, source, to)); host.onMoved?.(to, was); } });
            return { node, ready, data: { file, surface }, dispose: () => { surface.setAnnotator(null); void ready.then(d => d()); } };
        });
    else
        services.live.claim(pane.id, id, () => { throw Error(l10n('workbench.ui.unreachable', 'Unreachable')); });
    attachLive(container, entryLive, pane);
    return { editor, header: entryLive.data.surface.header, mark: entryLive.data.surface.mark };
}
/** Mount one editor for bytes already in hand (also for generated files that are not stored anywhere). Returns dispose. */
export async function mountEditor(container, file, { editor: wanted, source, path = file.path ?? file.name, paneId = null, state, onState = () => { }, onOpenPath, claimCinema = () => () => { }, reload = null, openWith = null, focused = true, untitled = null, surface = null, openFile: openBeside, closePane, openMenu, openApp, accountDrive, workingOrganisation, homeFolder = null, locate = null, reveal: revealPanel = null, asGraph = false, showGraph = null, onMoved = () => { }, nameFile = null, runs = null } = {}) {
    const list = editorsFor(untitled ? file.name : path, { mime: file.mime, bytes: file.bytes.byteLength ? file.bytes : undefined });
    const editor = registry.get(wanted) && (untitled || list.some(e => e.id === wanted)) ? registry.get(wanted) : list[0];
    container.classList.add('editor-host');
    const host = h('div', { class: `ev ev-${editor.id}`, 'data-editor': editor.id });
    container.append(host);
    await ensureEditorStyles();
    // The version of the file that this editor last read or wrote. Every save names it (files.js; 412 = changed elsewhere).
    let version = untitled ? null : file.version ?? null, where = untitled ? null : path, naming = null;
    // The bytes of the version this editor last read or wrote: what a later save's or a change on disk's three-way merge
    // starts from (save.js settleText). Only while `version` still names them (another door may set the version).
    let read = { version, bytes: untitled ? null : file.bytes };
    const baseNow = () => (read.version === version ? read.bytes : null);
    const readAt = (v, bytes) => { version = v ?? null; read = { version, bytes }; };
    // A file the page knows the host refuses (a checkout's copy of what ships: app.js readOnlyOf) is not offered a write.
    const writable = canWrite(source) && (!!where || !!untitled) && !(where && services.readOnlyOf?.(source, where));
    /** First save of an untitled document: ask for its name (in `untitled.dir`). Never silently replace a file. */
    let chosenName = null;
    // The kind of document this untitled one is: the longest of its editor's untitled extensions its name ends in.
    const untitledExt = untitled ? untitledExts(editor).filter(x => file.name.endsWith(x)).sort((a, b) => b.length - a.length)[0] ?? untitledExts(editor)[0] : null;
    const nameProblem = v => /\\/.test(v) || v.split('/').some(s => !s || s.startsWith('.')) ? l10n('workbench.ui.a-file-name-without-folders', 'A file name, without folders') : untitled && !v.endsWith(untitledExt) ? l10n('workbench.ui.the-name-ends-in-untitled', 'The name ends in {untitled}', { untitled: untitledExt }) : null;
    /** The name that the person gives an untitled document, asked once until it is saved. An editor that writes files
     *  beside its document asks first, so `<stem>.assets/` takes the document's name, never `untitled-1`. An editor
     *  that asked for the name in its own steps gives it (`given`: a name, or `<folder>/<name>` below the folder it
     *  starts in), and nothing is asked. */
    let asking = null;
    function askName(given = null) {
        if (given) {
            const problem = nameProblem(String(given));
            if (problem)
                return Promise.reject(Error(problem));
            return Promise.resolve(chosenName = String(given));
        }
        if (chosenName)
            return Promise.resolve(chosenName);
        // One prompt at a time: two saves at once (the pane's Ctrl+S and the editor's own) get the one answer.
        return asking ??= services.prompt({ title: l10n('workbench.ui.save-new-name-document', 'Save new {name} document', { name: editor.name }), body: canWrite(source) ? l10n('workbench.ui.in-place', 'In {place}', { place: source.name + (untitled.dir ? ' / ' + untitled.dir : '') }) : l10n('workbench.ui.this-folder-is-read-only-the', 'This folder is read-only: the document downloads'), initialValue: file.name, confirmLabel: l10n('workbench.ui.save', 'Save'), check: v => v.includes('/') ? l10n('workbench.ui.a-file-name-without-folders', 'A file name, without folders') : nameProblem(v) })
            .then(answer => chosenName = answer || null).finally(() => { asking = null; });
    }
    const joinDir = (dir, name) => dir ? `${dir}/${name}` : name;
    async function nameIt(bytes, type) {
        let answer = await askName();
        if (!answer)
            return null;
        if (!canWrite(source)) {
            download(answer.split('/').pop(), bytes, type ?? 'application/octet-stream');
            return { written: false, downloaded: true };
        }
        const target = joinDir(untitled.dir, answer), folder = target.split('/').slice(0, -1).join('/');
        const taken = new Set((await source?.list?.(folder).catch(() => []) ?? []).map(e => e.name));
        answer = target.split('/').pop();
        let expect = null;
        if (taken.has(answer)) {
            if (!await services.confirm({ title: l10n('workbench.ui.answer-already-exists', '{answer} already exists', { answer }), body: l10n('workbench.ui.replacing-it-discards-what-is-in', 'Replacing it discards what is in it now.'), confirmLabel: l10n('workbench.ui.replace', 'Replace'), danger: true }))
                return null;
            expect = (await source.read(target)).version ?? null;
        }
        // The version that the person agreed to replace (or none). If it changes in between, it settles (save.js).
        const r = await writeInPlace({ source, path: target, name: answer, bytes, version: expect });
        where = target;
        readAt(r.version, r.bytes ?? bytes);
        chosenName = null;
        changed(source, target, r.bytes ?? bytes, { mime: type ?? '' });
        untitled.onSaved(target);
        return { written: true, path: target };
    }
    const ctx = {
        focused,
        // The version of the file that this editor last read or wrote. A bundled editor's other door to its own file
        // (bundled.js siblingAccess) reads and sets it: one record per document.
        get version() { return version; }, set version(v) { version = v ?? null; },
        /** The bytes of `version`, when this pane read or wrote them: the base of a later save's merge (save.js). */
        get base() { return baseNow(); },
        editor: editor.id, get path() { return where; }, get name() { return where ? where.split('/').pop() : file.name; }, mime: file.mime ?? '', source, writable, state, onState, onOpenPath, claimCinema, reload, openWith,
        untitledDir: untitled?.dir ?? null,
        /** Where an untitled document will be written once named (its path in the drive), else null. */
        get namedPath() { return !where && untitled && chosenName ? joinDir(untitled.dir, chosenName) : null; },
        /**
         * The file name of this document: its own, or (untitled) the name that the person gives now, or `given` (an
         * editor's own steps asked it). null: the person declined.
         */
        nameDocument: async (given = null) => where ? where.split('/').pop() : untitled ? (await askName(given))?.split('/').pop() ?? null : file.name,
        // The pane's runs (app.js runServices): an app that opens a file as one of its pages asks them as its page does.
        runs,
        surface, openFile: openBeside, closePane, openMenu, openApp, accountDrive, workingOrganisation, homeFolder, locate, reveal: revealPanel, asGraph, showGraph,
        // What the file is named as in the pane's header, when it is more than its file name (a run.json: its thread's title).
        nameFile: title => nameFile?.(title),
        // The pane's own clock (clock.js): a stream, a recording or a replay keeps the time of the pane it is in.
        services, clock: services.clock?.forPane ? services.clock.forPane(paneId ?? 'editor') : services.clock ?? null, toast: (m, e) => services.toast(m, e), log: m => services.log(m),
        // The tab's linked selection (linked-selection.js): the parts a pane of this tab points at or picks.
        linked: services.linked?.(paneId) ?? null, paneId,
        download: (bytes = file.bytes, type = file.mime || 'application/octet-stream', name = file.name) => download(name, bytes, type),
        /**
         * Rename this file in its folder (an explicit action; the source must be able to rename). Never replaces a file,
         * and never loses its extension (file-names.js renamedName: outside developer mode the person names the stem).
         * The editor stays mounted, and its later saves go to the new path. → the new path. `move(from, to)` replaces the
         * plain rename when a document is several files (a circuit's pair). `remount` opens the editor again from the
         * files at the new path and does not keep it (its in-memory state named the old files).
         */
        async rename(name, { move = (a, b) => source.rename(a, b), remount = false } = {}) {
            // A rename never loses the extension: "Blake" renames Blake.brand.tsx to Blake.brand.tsx's new stem.
            if (typeof name === 'string' && where)
                name = renamedName(name, where);
            if (!where)
                throw Error(l10n('workbench.ui.an-unsaved-document-is-named-when', 'An unsaved document is named when it is first saved'));
            if (typeof source?.rename !== 'function')
                throw Error(l10n('workbench.ui.value-cannot-rename-files', '{value} cannot rename files', { value: source?.name ?? 'this drive' }));
            if (typeof name !== 'string' || !name || /[\\/\0]/.test(name) || name.startsWith('.'))
                throw Error(l10n('workbench.ui.a-file-name-without-folders', 'A file name, without folders'));
            const dir = where.split('/').slice(0, -1).join('/'), target = dir ? `${dir}/${name}` : name;
            if (target === where)
                return where;
            await move(where, target);
            const was = where;
            where = target;
            file.path = target;
            file.name = name;
            onMoved(target, was, { remount });
            return target;
        },
        // An open file that changes on disk (docs/regions.md § an open file that changes on disk): the editor is told,
        // and its rule decides (show the file's text, or merge the person's unsaved edits with it: `mergeOnDisk`).
        watch: typeof source?.watch === 'function' ? onChange => source.watch(({ paths = [], more = false }) => {
            if (where && (more || paths.includes(where)))
                onChange();
        }, { path: (where ?? joinDir(untitled?.dir ?? '', file.name)).split('/').slice(0, -1).join('/') }) : undefined,
        async reread() {
            const f = await source.read(where);
            readAt(f.version, f.bytes);
            return f.bytes;
        },
        /**
         * The file changed on disk under unsaved edits (`mine`): merge them with it, from the version the edits started
         * on (save.js settleText). → { merged, disk }: the editor shows `merged` and now stands on the file's version. Null
         * when the file did not change, or the two edits meet at one place: the person's edits stand, and their save keeps
         * the file's version in the Trash (save.js writeInPlace). Nobody is asked.
         */
        async mergeOnDisk(mine) {
            if (!where)
                return null;
            const f = await source.read(where).catch(() => null);
            if (!f?.bytes || (f.version ?? null) === version)
                return null;
            const merged = settleText(baseNow(), mine, f.bytes);
            if (!merged)
                return null;
            readAt(f.version, f.bytes);
            return { merged, disk: f.bytes };
        },
        /** A kept session's edits stand on the version they were made on (`bytes`), not the file's now. */
        resumeAt: (v, bytes) => readAt(v, bytes),
        /** Explicit save (a click or Ctrl/Cmd+S): in place when the source can write (a change on disk meanwhile settles itself, save.js), else a download. */
        async save(bytes, { type } = {}) {
            // One naming at a time: an editor that saves twice at once (a document and its preview) asks once. The
            // later save waits for the name and then writes in place.
            if (!where && untitled && naming) {
                await naming.catch(() => null);
                if (!where)
                    return { written: false };
            }
            else if (!where && untitled) {
                naming = nameIt(bytes, type);
                try {
                    return (await naming) ?? { written: false };
                }
                finally {
                    naming = null;
                }
            }
            if (!writable || !where) {
                download(file.name, bytes, type ?? (file.mime || 'application/octet-stream'));
                return { written: false, downloaded: true };
            }
            const r = await writeInPlace({ source, path: where, name: where.split('/').pop(), bytes, version, base: baseNow() });
            readAt(r.version, r.bytes ?? bytes);
            changed(source, where, r.bytes ?? bytes, { mime: type ?? (file.mime || '') });
            // A merge with another program's edit: the editor shows what was written.
            return { written: true, path: where, ...(r.bytes ? { merged: r.bytes } : {}) };
        }
    };
    let dispose = () => { };
    try {
        dispose = (await editor.mount(host, file, ctx)) ?? dispose;
    }
    catch (e) {
        console.error(e);
        // A declared document whose surface failed shows as its form, never as raw code (docs/regions.md § every
        // document opens its surface); its code stays "View code" in the pane's ⋯.
        if (editor.id !== 'declared-form' && declaredFormatOf(path ?? file.name)) {
            host.replaceChildren();
            host.dataset.editor = 'declared-form';
            try {
                dispose = mountDeclaredForm(host, file, ctx, { failed: { editor: editor.name, message: e.message } });
                return () => { dispose(); container.classList.remove('editor-host'); };
            }
            catch (err) {
                console.error(err);
            }
        }
        host.replaceChildren(h('div', { class: 'ev-flow' }, notice(`${file.name} · ${editor.name}: ${e.message}`, 'error'), h('div', { class: 'toolbar' }, reload ? button(l10n('workbench.ui.try-again', 'Try again'), () => reload()) : null, button(l10n('workbench.ui.download', 'Download'), () => ctx.download())), looksText(file.bytes) && file.bytes.byteLength ? h('pre', { class: 'source-code' }, new TextDecoder().decode(file.bytes.slice(0, 200000))) : null));
    }
    return () => { dispose(); container.classList.remove('editor-host'); };
}
