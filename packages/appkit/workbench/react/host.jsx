/**
 * The React host for old commandagi editors and apps in a workbench pane. Bundled only (scripts/workbench/bundle.mjs
 * wraps each app in apps.json with it); the plain-JS shell never loads it. The shell gives each app a vanilla context
 * (bundled.js) and this module turns it into what the old code expects:
 *
 *   EditorSurfaceProps   source / url / fileName / onSave / onExport / readSibling / listFiles / readFileById /
 *                        resolveProject / onOpenPart / onClose, over the workbench's file sources (vanilla files);
 *                        onRename / onRenameFile / onDeleteFile where the source can; the backend props (runGenModel,
 *                        genModels, observeThreeD, threeDOp, optimizeThreeD, solveThreeDScene, importThreeD, studies) through the local
 *                        host (workbench/backend.js → local-host/backend.mjs); onLaunchSimulation (app.js).
 *   FocusFrame           the editor chrome seam (appkit-ui/frame.tsx) on the shell: `left`/`leftPanels` → left-dock
 *                        tabs, `right`/`rightTabs`/`info` → right-dock tabs (always an icon rail: panels.js panelIcon),
 *                        `bottomDock` → a strip at the foot of the editor's own pane (its canvas's; docs/regions.md). `tabs`,
 *                        `headerExtra`, `headerActions`, undo/redo and `menu` go in the pane's header row; the unsaved
 *                        dot sits beside the file name. The tool row runs over the canvas: the tool strip (`modes`,
 *                        `modeFoot`) first, then the editor's `toolbar`; `status` at the pane's foot. No Next.js
 *                        AppShell, no second header.
 *   PaneChrome           (appkit-ui/paneChrome.ts) the place beside the file name and the shell's command palette,
 *                        for the creative kit's `useCommands` and the code affordance.
 *   host services        confirmSheet / promptSheet / toast → the shell's dialogs and toasts; track → nothing (no
 *                        telemetry); formatContext → this browser's timezone with the source catalog.
 *
 * Hoisted nodes are React portals into persistent elements: a panel keeps its state while the shell re-renders, and
 * keeps the editor's React context (FocusFrame's `wrap` applies too). Everything rendered here or portalled out carries
 * `.cagi-app`, the scope of dist-apps/appkit.css.
 */
import { Component, createElement as h, createContext, lazy, Suspense, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { setFocusFrame, setModelViewerLoader } from '../../appkit-ui/frame.tsx';
import { setEditorHost } from '../../appkit-ui/host.ts';
import { EditorGraphScope } from '../../appkit-ui/editorGraph.ts';
import { EditorAnnotationsScope } from '../../appkit-ui/editorAnnotations.ts';
import { EditorPeersScope } from '../../appkit-ui/editorPeers.ts';
import { EditorFileProvider } from '../../appkit-ui/editorFileContext.tsx';
import { KitIcon } from '../../appkit-ui/studio/creative/icons.tsx';
import { matchesShortcut, ownsKeys, showShortcut } from '../../appkit-ui/studio/creative/keys.ts';
import { PaneChromeContext } from '../../appkit-ui/paneChrome.ts';
import { pickDeixisTargets } from '../../appkit-ui/editorDeixis.ts';
import { resolveProject as resolveProjectBundle } from '../../../domain/document/references.ts';
import { setNavigate } from 'next/navigation';
import { routeOf } from '../../appkit-ui/routes.ts';
import { NextIntlClientProvider } from 'next-intl';
import { GEN_MODELS } from '@commandagi/primitives/genmodels';
import { blankDocument } from './blanks.js';
import { bindRuns } from './thread-socket.js';
import { replicaId } from '../replica.js';
import { focusAppliesTo, getGraphFocus, subscribeGraphFocus } from '../../../applets/node-graph/src/ui/graphFocus.ts';
import { setWorkbenchSettings, workbenchSetting, updateWorkbenchSetting } from './settings-bridge.js';
import { setDocumentViewTransport } from '../../appkit-ui/_shared/documentView.ts';
import { workbenchViewTransport } from './document-view.js';
import { l10n } from '../i18n.js';
import { failedModuleUrl, importWithRetry } from '../import-retry.js';
import { shownName } from '../file-names.js';

/** The header's actions bar: read with the first editor that has header actions (it brings the kit's whole icon set). */
const PanelActionsBar = lazy(() => import('../../appkit-ui/regions/PanelActionsBar.tsx').then(m => ({ default: m.PanelActionsBar })));
/** The mode rail, read with the first editor that has modes (the same icon set). */
const ToolStrip = lazy(() => import('../../appkit-ui/studio/creative/ToolStrip.tsx').then(m => ({ default: m.ToolStrip })));

const Bridge = createContext(null);
/** { live(), header, setPanels(list) } of this tree's pane (react/pages.jsx hoists through it). */
export const useWorkbenchBridge = () => useContext(Bridge);
const APP = 'cagi-app';
/** The 3D model viewer's English (`app.components.threeDModelViewer`). Other locales come from old commandagi's catalog (i18n.js). */
// i18n-ignore: old commandagi's English, read over by the published catalog (viewerMessages)
const VIEWER_ENGLISH = { app: { components: { threeDModelViewer: {
                viewerAriaLabel: 'Interactive 3D view of {name}. Drag to orbit, scroll to zoom.',
                fallbackModelName: 'the loaded model',
                loadingProgress: 'Loading model… {percent}%',
                loadFailed: "Couldn't load the model: {error}"
            } } } };
const viewerMessages = () => { const own = globalThis.commandagiLocale?.messages?.app?.components?.threeDModelViewer; return own ? { app: { components: { threeDModelViewer: { ...VIEWER_ENGLISH.app.components.threeDModelViewer, ...own } } } } : VIEWER_ENGLISH; };

// ── optional platform hooks (registered by private host bundles; open-core degrades to no-op / absent loader) ────────
const platformHooks = {
    setLocalSuggestions: null,
    loadModelViewer: null,
};
let viewerTimeZone = 'UTC';
function installModelViewer(loadModelViewer) {
    if (!loadModelViewer)
        return;
    setModelViewerLoader(() => loadModelViewer().then(m => {
        const Viewer = m?.ThreeDModelViewer ?? m?.default;
        if (!Viewer)
            return { default: () => null };
        return {
            default: props => h(NextIntlClientProvider, {
                locale: globalThis.commandagiLocale?.locale ?? 'en',
                timeZone: viewerTimeZone,
                messages: viewerMessages(),
                getMessageFallback: ({ namespace, key }) => namespace ? `${namespace}.${key}` : key,
                onError: () => { },
            }, h(Viewer, props)),
        };
    }));
}
/** Register optional private platform hooks (`setLocalSuggestions`, `loadModelViewer`) for the workbench React host. */
export function registerPlatformHooks(hooks = {}) {
    if (typeof hooks.setLocalSuggestions === 'function')
        platformHooks.setLocalSuggestions = hooks.setLocalSuggestions;
    if (typeof hooks.loadModelViewer === 'function') {
        platformHooks.loadModelViewer = hooks.loadModelViewer;
        if (servicesSet)
            installModelViewer(platformHooks.loadModelViewer);
    }
}

// ── host services: set once, at the first mount (the shell's, the same for every pane) ──────────────────────────────
let servicesSet = false, viewProject = null;
function installServices(services) {
    if (servicesSet || !services)
        return;
    servicesSet = true;
    const timeZone = (() => { try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    }
    catch {
        return 'UTC';
    } })();
    viewerTimeZone = timeZone;
    let toasts = 0;
    setEditorHost({
        confirmSheet: o => services.confirm(o),
        promptSheet: o => services.prompt(o),
        toast: (message, tone) => { services.toast(String(message), tone === 'error'); return ++toasts; },
        track: () => { },
        // The workbench's one interface locale (i18n.js publishes it; English when no catalog is loaded).
        formatContext: () => ({ locale: globalThis.commandagiLocale?.locale ?? 'en', timeZone }),
        // An editor's own settings (apps.json `settings`) at the person's level, as the shell's settings app writes them.
        // The terminal icon of an editor's header (CodeEditor.tsx): the host's terminal sessions (terminals.js).
        terminalMenu: anchor => void import('../terminals.js').then(m => m.terminalMenu(anchor)).catch(e => services.toast(String(e?.message ?? e), true)),
        settings: services.settings ? { get: key => services.settings.get(key), update: (key, value) => services.settings.update(key, value), on: fn => services.settings.on(fn) ?? (() => { }) } : null
    });
    setFocusFrame(WorkbenchFrame);
    setWorkbenchSettings(services.settings);
    // Remembered views: layer 1 is the views.defaults setting, layer 3 this browser's (react/document-view.js). Neither
    // goes to the platform's drive, which holds none of this folder's files.
    const storage = (() => { try {
        return globalThis.localStorage ?? null;
    }
    catch {
        return null;
    } })();
    setDocumentViewTransport(workbenchViewTransport({ storage, project: () => viewProject, setting: workbenchSetting, update: updateWorkbenchSetting }));
    // Optional GLB/STL/OBJ viewer loader registered by the host bundle (registerPlatformHooks). Draco GLBs decode
    // through /draco/, served at the origin by the host and the static site (local-host/paths.mjs ROOT_RUNTIME).
    if (platformHooks.loadModelViewer)
        installModelViewer(platformHooks.loadModelViewer);
    watchPortals();
}

// React portals on document.body (menus, sheets, popovers) are outside every pane: mark them as app content so the
// scoped stylesheet reaches them. Mark only nodes React made, not the shell's overlays. A live surface parked in a
// background tab (live.js) keeps its tree and its body portals; hide those while their root is not in the page.
let watching = false;
const portals = new Set();
const fiberOf = n => { const k = n && Object.keys(n).find(k => k.startsWith('__reactFiber')); return k ? n[k] : null; };
const madeByReact = n => n instanceof Element && Object.keys(n).some(k => k.startsWith('__react'));
/** The DOM container of the React root that rendered `n` (through portals), or null. */
function rootOf(n) {
    let f = fiberOf(n) ?? fiberOf(n.firstElementChild);
    while (f?.return)
        f = f.return;
    return f?.stateNode?.containerInfo ?? null;
}
function syncPortals() {
    for (const n of portals) {
        if (!n.isConnected) {
            portals.delete(n);
            continue;
        }
        const root = rootOf(n);
        n.style.display = root && !root.isConnected ? 'none' : '';
    }
}
let pending = 0;
const soon = () => { clearTimeout(pending); setTimeout(syncPortals, 30); pending = setTimeout(syncPortals, 300); };
function watchPortals() {
    if (watching || typeof MutationObserver === 'undefined')
        return;
    watching = true;
    const mark = n => { if (n instanceof Element && !n.classList.contains(APP) && (madeByReact(n) || madeByReact(n.firstElementChild))) {
        n.classList.add(APP);
        portals.add(n);
        soon();
    } };
    new MutationObserver(records => { for (const r of records)
        for (const n of r.addedNodes) {
            mark(n);
            if (n instanceof Element && !n.classList.contains(APP))
                requestAnimationFrame(() => mark(n));
        } }).observe(document.body, { childList: true });
    // The shell redraws by replacing #app's children; that render re-attaches surfaces (or not).
    const app = document.getElementById('app');
    if (app)
        new MutationObserver(soon).observe(app, { childList: true });
    addEventListener('pointerup', soon, true);
}

// ── EditorSurfaceProps over the vanilla context ────────────────────────────────────────────────────────────────────
async function toBytes(data) {
    if (data instanceof Uint8Array)
        return data;
    if (data instanceof ArrayBuffer)
        return new Uint8Array(data);
    if (ArrayBuffer.isView(data))
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (typeof Blob !== 'undefined' && data instanceof Blob)
        return new Uint8Array(await data.arrayBuffer());
    return new TextEncoder().encode(String(data ?? ''));
}
const joinPath = (dir, name) => dir ? `${dir}/${name}` : name;
const bufferOf = b => b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.slice().buffer;

/**
 * The editor's props, made ONCE for a mount (docs/regions.md § one mount, one document). A mount shows one document:
 * `url`, `source` and every function here keep their identity until the editor unmounts, and each function reads the
 * latest context through `live()`. So nothing an editor loads from can change under it. The file's name is the one
 * thing that changes (a first save, a rename): `nameProps` gives it at each render.
 */
function surfaceProps(live, url) {
    const ctx = live(), f = ctx.file;
    // `mtime` (milliseconds since the epoch) when the drive lists one: what changed most recently, without reading.
    const meta = m => ({ id: m.path, name: m.name, type: live().kindOf(m.name), path: m.dir, ownerType: 'project', ownerId: live().sourceId, ...(m.mtime === undefined ? {} : { mtime: m.mtime }) });
    const listFiles = async (scope, pathPrefix) => {
        const all = (await live().list()).map(meta);
        if (scope === 'folder') {
            // Ids are paths from the document's folder (bundled.js): its own folder is ''.
            const dir = pathPrefix ?? '';
            return all.filter(m => m.path === dir);
        }
        return all;
    };
    // A sibling is a path relative to this file's folder (bundled.js siblingAccess resolves `..`, refuses climbing
    // out). A circuit reads and writes its partner file through these.
    const readSibling = async name => { const b = live().readSibling ? await live().readSibling(name) : await live().read(name); return b ?? null; };
    const writeSibling = ctx.writable && live().writeSibling ? async (name, data) => { await live().writeSibling(name, await toBytes(data)); } : undefined;
    // The same file grown in place (a page that records while it runs), where the host can append.
    const appendSibling = ctx.writable && live().appendSibling ? async (name, data, options) => await live().appendSibling(name, await toBytes(data), options ?? {}) : undefined;
    // A save that wrote nothing (a person declined to name a new document) rejects, so the editor keeps its unsaved marker.
    const notSaved = () => Error(l10n('workbench.ui.name-was-not-saved', '{name} was not saved', { name: live().file.name }));
    const onSave = async (data, contentType) => {
        const r = await live().save(await toBytes(data), contentType);
        if (!r.written && !r.downloaded)
            throw notSaved();
    };
    const onExportFile = async (data, name, contentType) => {
        const r = await live().exportFile(await toBytes(data), name, contentType);
        // Written beside the document: its id (a path from the document's folder) is its name.
        return r ? { id: r.name, name: r.name } : null;
    };
    // One object for the mount. Its id and name are where the document is now (they follow a first save and a rename).
    const source = {
        get id() { return `${live().sourceId}:${live().file.path ?? live().file.name}`; },
        get name() { return live().file.name; },
        // read() names files from the document's folder (bundled.js): the document itself is its name.
        async read() { const b = live().file.path ? await live().read(live().file.name) : null; return new Uint8Array(b ?? live().file.bytes); },
        ...(ctx.writable ? { async write(bytes) { const r = await live().save(await toBytes(bytes)); if (!r.written)
                throw notSaved(); return {}; } } : {}),
        async resolve(ref) {
            const b = await readSibling(ref.name);
            return b ? { id: `${ctx.sourceId}:${joinPath(live().file.dir, ref.name)}`, name: ref.name, read: async () => new Uint8Array(b) } : null;
        }
    };
    return {
        source,
        url,
        fileType: f.type,
        // The folder its files are named from, in the same id space: ids are paths from the document's folder (bundled.js
        // list), so that folder is the root here — a drive path would make every reference climb out of it.
        dir: '/',
        canEdit: f.capability !== 'view',
        capability: f.capability,
        ...(f.capability === 'import' ? { importedFrom: f.ext.slice(1).toUpperCase() } : {}),
        onSave,
        onExport: async (data, name, contentType) => { await onExportFile(data, name, contentType); },
        onExportFile,
        readSibling,
        ...(live().listFolder ? { listFolder: rel => live().listFolder(rel) } : {}),
        ...(writeSibling ? { writeSibling } : {}),
        ...(appendSibling ? { appendSibling } : {}),
        ...(live().pickFile ? { pickFile: o => live().pickFile(o) } : {}),
        // The shell's library (workbench/library.js): an editor mounts it in its own left tab with the endings it takes;
        // a dropped tile is placed by `refTo(address)`, the ref from this document's folder.
        ...(live().services?.library ? { mountLibrary: (el, o) => live().services.library.mount(el, o) } : {}),
        ...(live().refTo ? { refTo: to => live().refTo(to) } : {}),
        ...(live().addressOf ? { siblingAddress: rel => live().addressOf(rel) } : {}),
        // Another file shown in this pane in place, with this editor's first view there; this file's view kept by the pane;
        // files by address and the person's home folder (a walk file: docs/fpv-walker.md § decisions 4).
        ...(live().openHere ? { openHere: (addr, view) => live().openHere(addr, view) } : {}),
        setViewState: s => live().setState?.(s),
        readAt: addr => live().readAt?.(addr) ?? Promise.resolve(null),
        // Any drive's file by address, whether this one may be written or not: the drive it is on says (bundled.js writeAt).
        writeAt: async (addr, data) => { await live().writeAt(addr, await toBytes(data)); },
        homeFolder: () => live().homeFolder?.() ?? null,
        ...(live().versionOf ? { siblingVersion: rel => live().versionOf(rel) } : {}),
        ...(live().watch ? { watchFile: (onChange, paths) => live().watch(onChange, paths) } : {}),
        ...(live().mergeOnDisk ? { mergeOnDisk: text => live().mergeOnDisk(text) } : {}),
        ...(live().mergeOnDisk ? { mergeOnDisk: text => live().mergeOnDisk(text) } : {}),
        ...(f.mode ? { mode: f.mode } : {}),
        // The pane's starting view (a dashboard pane's `view`), e.g. the unit a CAM or slicing mode's twin follows.
        ...(ctx.state && typeof ctx.state === 'object' ? { view: ctx.state } : {}),
        // The document's name, asked now when untitled (an editor that writes files beside it names them after it),
        // or given by an editor that asked it in its own steps (`<folder>/<name>` below its folder). Null when the
        // person declined.
        nameDocument: given => live().nameDocument(given),
        listFiles,
        readFileById: async id => (await live().read(id)) ?? null,
        resolveProject: () => resolveProjectBundle(meta({ path: live().file.name, name: live().file.name, dir: '' }), {
            list: listFiles,
            getById: async id => (await listFiles('project')).find(m => m.id === id) ?? null,
            readText: async m => { const b = await live().read(m.id); return b ? new TextDecoder().decode(b) : null; }
        }),
        onOpenPart: (fileId, editorId) => live().openPath(fileId, editorId),
        // Present only when the file's source can rename and delete (guarded like writes).
        ...(ctx.writable && ctx.renamable ? {
            onRename: name => live().rename(name),
            onRenameFile: (id, name) => live().renameFile(id, name)
        } : {}),
        ...(ctx.writable && ctx.removable ? { onDeleteFile: id => live().removeFile(id) } : {}),
        // Backend capabilities (local-host/backend.mjs): what cannot run here says why, never fails silently.
        genModels: GEN_MODELS,
        runGenModel: async req => {
            // Ask again after a remembered "not available" (a sign-in since), as backend.js does for every service.
            let s = await live().backend.services();
            if (!s.generate.available)
                s = await live().backend.refresh();
            if (!s.generate.available) {
                live().services?.toast(l10n('workbench.ui.generative-models-are-not-available-here', 'Generative models are not available here: {reason}', { reason: s.generate.reason }), true);
                return null;
            }
            return live().generate(req);
        },
        prepareThreeD: parts => live().backend.prepare?.(parts),
        threeDSession: (docId) => live().backend.session?.(docId) ?? Promise.resolve(null),
        observeThreeD: (docId, docText, digest, signal, parts, placed, ask, onBody) => live().backend.observe(docId, docText, digest, signal, parts, placed, ask, onBody),
        previewThreeD: (docText, signal, of) => live().backend.preview(docText, signal, of),
        threeDOp: (op, body, signal) => live().backend.op(op, body, signal),
        ...(live().designDiff ? { designDiff: opts => live().designDiff(opts) } : {}),
        // The roll-up of the designs the document's items name (files.js HostSource.designRollups): the Checks tab
        // completes a roll-up over other files as `commandagi check` does.
        ...(live().designRollups ? { designRollups: (items, opts) => live().designRollups(items, opts) } : {}),
        // A signed-out visitor on a share link has no account: do not ask for library pins and catalog connections.
        accountServices: !ctx.shared || !!live().services?.signedIn?.(),
        optimizeThreeD: (docText, signal, materials) => live().backend.solve(docText, 'optimization', signal, materials),
        solveThreeDScene: (docText, signal) => live().backend.solve(docText, 'scene', signal),
        importThreeD: (bytes, name, signal) => live().backend.importBlend(bytes, name, signal),
        // The 3D app's study mode: the fea kernel's door, the principal a run names and this page's replica.
        studies: { solve: (op, files, params, signal) => live().backend.fea(op, files, params, signal), flow: (op, files, params, signal) => live().backend.flow(op, files, params, signal), principal: () => live().services?.me?.() ?? 'person:local', replica: replicaId() },
        // Notebook kernels (app.js): this computer's through the local host under a grant; the platform's REPL when signed in.
        ...(live().services?.kernels ? { kernels: live().services.kernels } : {}),
        // The digital twin's door (devices.js `twin`): the CAM and slicing modes read a unit's streams and run programs.
        ...(live().services?.twin ? { twin: live().services.twin } : {}),
        // The tab's linked selection (linked-selection.js), as this pane.
        ...(live().linked ? { linked: live().linked, linkedFrom: live().paneId ?? 'pane' } : {}),
        ...(ctx.launchSimulation ? { onLaunchSimulation: artifact => live().launchSimulation(artifact) } : {}),
        ...(ctx.designRuns ? { designRuns: live().designRuns() } : {}),
        ...(live().clock?.link ? { paneClock: live().clock } : {}),
        setting: workbenchSetting,
        updateSetting: updateWorkbenchSetting,
        onClose: () => live().close(),
        onReady: () => { },
        onLoadProgress: () => { }
    };
}

/**
 * The props that follow the file's name (pure): `fileName`; `fileId`, the document's own id in the id space its files
 * are named in (its name, in its folder); and `untitled`, true until the first save makes it a file (an autosaving
 * editor waits for that save). An editor shows them and names what it writes after them. It never loads by them.
 */
const nameProps = file => ({ fileId: file.name, fileName: file.name, untitled: !file.path });

/**
 * AppSurfaceProps (appkit-ui/contract.ts) for an app with no file (kind 'app'): the project's files by path.
 * writeFile replaces or creates, and asks when the file changed since the app read it. onExportFile writes a new
 * file under a free name (`name` may carry a folder). onOpenPart opens a file in a pane.
 */
function appProps(live) {
    const ctx = live();
    const meta = m => ({ id: m.path, name: m.name, type: live().kindOf(m.name), path: m.dir, ownerType: 'project', ownerId: live().sourceId });
    return {
        canEdit: !!ctx.writable,
        listFiles: async (scope, pathPrefix) => {
            const all = (await live().list()).map(meta);
            return scope === 'folder' ? all.filter(m => m.path === (pathPrefix ?? '')) : pathPrefix ? all.filter(m => m.id.startsWith(`${pathPrefix}/`)) : all;
        },
        readFileById: async id => (await live().read(id)) ?? null,
        ...(ctx.writable && ctx.writePath ? { writeFile: async (path, data) => { await live().writePath(path, await toBytes(data)); } } : {}),
        onExportFile: async (data, name, contentType) => {
            const r = await live().exportFile(await toBytes(data), name, contentType);
            return r ? { id: r.path, name: r.name } : null;
        },
        onOpenPart: (fileId, editorId) => live().openPath(fileId, editorId),
        listWorlds: () => live().worlds?.() ?? [],
        openWorld: id => live().openWorld?.(id) ?? false,
        onClose: () => live().close()
    };
}

// ── mount ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Mounts `Component` into `element`. ctx (bundled.js): { app, appLabel (the app's name in this locale), kind:
 * 'editor' | 'app', file?, writable, sourceId, save, exportFile, read, list, kindOf, openPath, close, navigate(href,
 * { replace }), header: Element, setPanels(list), openMenu, services, and for an app: route (the old in-app route its
 * pane shows), back(), runs (this folder's runs: react/thread-socket.js bindRuns) }. Returns { update(ctx), unmount() }.
 */
export { Bridge };
/**
 * Calls `render()` again on each locale change (i18n.js fires `commandagi:locale` after it publishes the catalogs).
 * The editors' kit reads the locale on each render (appkit-ui/intl.ts re-registers its namespaces first); pages
 * follow next-intl's provider (react/pages.jsx). Re-render, not remount, so unsaved edits stay. A memoized part shows
 * the new language at its next render.
 */
function LocaleFollow({ render }) {
    const [, setTick] = useState(0);
    useEffect(() => {
        const on = () => setTick(n => n + 1);
        addEventListener('commandagi:locale', on);
        return () => removeEventListener('commandagi:locale', on);
    }, []);
    return render();
}
/**
 * The pane's graph slot (appkit-ui/editorGraph.ts EditorGraphScope): the graph the editor publishes (a circuit, a 3D
 * part's features, a drawing …). A pane that shows its file as a node graph (file-menu.js View as Node Graph) fills
 * itself with it (./graph-dock.jsx); the video editor shows a strip's graph beside the strip.
 */
function graphSlot() {
    let handle = null;
    const subs = new Set();
    const tell = () => subs.forEach(cb => cb());
    return {
        publish(h) { handle = h; tell(); },
        clear(h) { if (handle === h) {
            handle = null;
            tell();
        } },
        get: () => handle,
        subscribe(cb) { subs.add(cb); return () => subs.delete(cb); }
    };
}
/** The pane's peers slot (appkit-ui/editorPeers.ts EditorPeersScope): the others' selections, as the editor reads them. */
function peerSlot() {
    let list = [];
    const subs = new Set();
    return {
        get: () => list,
        set(next) { list = next; subs.forEach(cb => cb()); },
        subscribe(cb) { subs.add(cb); return () => subs.delete(cb); }
    };
}
/**
 * A part of a pane that did not load or threw: its own plain error, with a way to try again, in its place. Without it
 * a lazy part's failed import threw out of the whole pane's tree, and the pane stayed blank.
 */
class PartBoundary extends Component {
    constructor(props) { super(props); this.state = { error: null }; }
    static getDerivedStateFromError(error) { return { error }; }
    render() {
        const { error } = this.state;
        if (!error)
            return this.props.children;
        // A fetch that failed is said as that, not as the module's address (an address is no word for a person).
        const said = failedModuleUrl(error)
            ? l10n('workbench.ui.this-part-did-not-load-the-page-could-not-fetch-it', 'This part did not load: the page could not fetch it')
            : l10n('workbench.ui.this-part-did-not-load-message', 'This part did not load: {message}', { message: String(error?.message ?? error) });
        return h('div', { className: `cagi-part-error${this.props.overlay ? ' cagi-part-error-overlay' : ''}`, role: 'alert', 'data-part-error': '' },
            h('span', null, said), ' ',
            h('button', { type: 'button', className: 'cagi-part-error-retry', onClick: () => this.props.retry?.() }, l10n('workbench.ui.try-again', 'Try again')));
    }
}
/**
 * A part loaded on use (`React.lazy`) whose failed import is asked again with a fresh URL (`../import-retry.js`), and
 * which shows its error with "Try again" if it still fails: a new attempt makes a new lazy part.
 */
function lazyPart(load, pick, { overlay = false } = {}) {
    const make = () => lazy(() => importWithRetry(load).then(m => ({ default: pick(m) })));
    return function Part(props) {
        const [at, setAt] = useState(() => ({ Lazy: make(), n: 0 }));
        return h(PartBoundary, { key: at.n, overlay, retry: () => setAt(a => ({ Lazy: make(), n: a.n + 1 })) }, h(Suspense, { fallback: null }, h(at.Lazy, props)));
    };
}
const GraphDock = lazyPart(() => import('./graph-dock.jsx'), m => m.GraphDock);
export function mountSurface(Component, element, first) {
    installServices(first.services);
    viewProject = first.sourceId ?? viewProject;
    // A thread of this folder is a run with a conversation (react/thread-socket.js); openers are grounded in its world.
    bindRuns(first.runs);
    if (first.runs?.suggest)
        platformHooks.setLocalSuggestions?.(first.runs.suggest);
    let current = first;
    const live = () => current;
    // An old in-app href (router.push, <Link>): a node href opens that project file in a pane (a node id is the file's
    // path here, appkit-ui/routes.ts). A page an app shows (apps.json `pages`: /run/:id, /app/marketplace/…) goes to
    // the shell's page navigation. Anything else goes to the context's navigate, which says it has no place.
    if (first.navigate)
        setNavigate((href, how) => {
            if (!live().answersRoute?.(href)) {
                const r = routeOf(href);
                if (r?.kind === 'file' && live().openPath)
                    return live().openPath(r.path);
                if (r?.kind === 'app' && live().openApp?.(r.app))
                    return;
            }
            return live().navigate(href, how);
        });
    element.classList.add(APP);
    // The pane's presence (presence.js) names what a person clicked by the editor's own deixis picker.
    first.setPicker?.(region => pickDeixisTargets(region));
    const root = createRoot(element);
    let gone = false, drawn = false;
    // Every object URL made for this mount: an editor may still show one it was given earlier (an <img>, a viewer).
    const urls = [];
    // Several parts of one surface hoist panels (a FocusFrame, a page's usePanels); the pane shows all of them.
    const owners = new Map();
    const graph = graphSlot();
    // The others in a live file and what each selected (bundled.js `peers`): the editor outlines them in its view.
    const peers = peerSlot();
    const unpeer = first.peers?.(peers.set) ?? (() => { });
    // The commands each useCommands call gives the shell's palette, merged (paneChrome.ts).
    const commandOwners = new Map();
    const chrome = { title: first.mark ?? null, readOnly: first.readOnly ?? null, setCommands(owner, list) {
            if (list.length)
                commandOwners.set(owner, list);
            else
                commandOwners.delete(owner);
            // One entry per id: an operation's panel and the editor's own command for it are one command.
            live().setCommands?.([...commandOwners.values()].flat().filter((c, i, all) => all.findIndex(o => o.id === c.id) === i));
        } };
    const focus = {
        get: () => (live().isFocused ? live().isFocused() : true),
        subscribe: cb => (live().onFocus ? live().onFocus(cb) : () => { }),
    };
    const bridge = { live, header: first.header, mark: first.mark ?? null, noPanels: !!first.noPanels, graph, focus, setPanels(list, owner = 'frame') {
            if (list.length)
                owners.set(owner, list);
            else
                owners.delete(owner);
            live().setPanels([...owners.values()].flat());
        } };
    // An untitled document starts from its editor's blank (react/blanks.js), not from nothing.
    const untitled = first.file && !first.file.path && !first.file.bytes?.byteLength;
    const start = untitled ? blankDocument(first.app, first.file.name.replace(/\.[^.]+$/, '')).catch(e => { console.error(e); return null; }) : Promise.resolve(null);
    void start.then(blank => {
        if (gone)
            return;
        if (blank)
            current = { ...current, file: { ...current.file, bytes: blank.slice().buffer } };
        draw();
    });
    // The agents of the scene an editor's live simulation runs (the 3D viewport's), hoisted as the simulation editor's
    // Agents tab: the same panel (editors/sim-agents.js), one for this surface, kept while the scene's agents are the same.
    // The panel's module is read when a scene first has agents: most panes never show one. `asked` is the newest call,
    // so a session that changed while the module was on its way is not shown.
    let agents = null, asked = 0;
    function sceneAgents(session) {
        const spec = session ? JSON.stringify(session.scene?.agents ?? []) : '[]', call = ++asked;
        if (agents && agents.session === session && agents.spec === spec)
            return agents.panel.refresh();
        agents?.panel.detach();
        agents = null;
        if (spec === '[]')
            return bridge.setPanels([], 'scene-agents');
        import('../editors/sim-agents.js').then(({ simAgentsPanel }) => {
            if (call !== asked)
                return;
            const panel = simAgentsPanel({ session, me: () => live().services?.me?.() ?? 'person:local', toast: (m, err) => live().services?.toast?.(m, err) });
            panel.attach();
            agents = { session, spec, panel };
            bridge.setPanels([{ id: 'scene-agents', region: 'right', label: l10n('workbench.ui.agents-tab', 'Agents'), icon: 'bot', order: 252, element: panel.el }], 'scene-agents');
        }, e => live().services?.toast?.(String(e?.message ?? e), true));
    }
    // Made at the first draw and kept. The URL holds the document's bytes as the pane opened it.
    let props = null;
    /**
     * Render the editor with the file's name as it is now. The same tree and the same props every time, but the name
     * (`nameProps`): React keeps the editor mounted, and the editor has nothing to load again.
     */
    function draw() {
        const f = current.file, editor = first.kind !== 'app' && !!first.file;
        if (!props) {
            const url = first.file ? URL.createObjectURL(new Blob([new Uint8Array(f.bytes ?? new ArrayBuffer(0))])) : null;
            if (url)
                urls.push(url);
            // An app with no file (a page, react/pages.jsx) gets the project's files, the pane's route and the shell's
            // services. An app over the project's files (react/apps/tasks.jsx) gets them as `files`. A file an app opens is
            // that app's page for it (bundled.js routeOf), so it gets the same services and the route too.
            props = editor ? { ...surfaceProps(live, url), sceneAgents, workbench: appServices(live), app: first.app, route: first.route ?? null } : { ...appProps(live), workbench: appServices(live), app: first.app, appLabel: first.appLabel ?? null, route: first.route ?? null, openRoute: href => live().openRoute?.(href), files: first.files ?? null, setTitle: t => live().setTitle?.(t), catalog: first.catalog ?? null };
        }
        const named = editor ? { ...props, ...nameProps(f) } : props;
        const editorFile = first.file ? { fileId: f.path ?? f.name, fileName: f.name, fileType: f.type } : null;
        root.render(h(Bridge.Provider, { value: bridge }, h(PaneChromeContext.Provider, { value: chrome }, h(EditorAnnotationsScope.Provider, { value: first.annotations ?? null }, h(EditorGraphScope.Provider, { value: graph }, h(EditorPeersScope.Provider, { value: peers }, h(EditorFileProvider, { value: editorFile }, h(LocaleFollow, { render: () => h(Component, named) }))))))));
        drawn = true;
    }
    const placeOf = file => file ? `${file.path ?? ''}\n${file.name}` : null;
    return {
        update(next) {
            const was = placeOf(current.file);
            current = { ...current, ...next, file: next.file ? { ...next.file, bytes: next.file.path ? next.file.bytes : current.file?.bytes } : current.file };
            // A first save or a rename: the editor gets the file's name.
            if (drawn && !gone && placeOf(current.file) !== was)
                draw();
        },
        unmount() { gone = true; agents?.panel.detach(); unpeer(); root.unmount(); urls.forEach(u => URL.revokeObjectURL(u)); element.classList.remove(APP); }
    };
}

/** What a page app (react/pages.jsx) may ask of its pane: route, navigation, runs, files, drives, the platform. */
function appServices(live) {
    return {
        route: live().route ?? null,
        navigate: (href, how) => (live().navigate ?? (h => console.warn(`no route for ${h}`)))(String(href), how),
        back: () => live().back?.() ?? false,
        runs: live().runs ?? null,
        openPath: (path, editorId) => live().openPath?.(path, editorId),
        // A file a page names (a thread's step, file chip or output card), opened beside it: the pane's own openFile.
        openFile: (path, editorId, options) => live().openFile?.(path, editorId, options),
        // The drive an address is read through, as the shell reaches it (app.js locate), for the file browser.
        locate: address => live().locate?.(address) ?? null,
        // The shell's own writers on a drive (app.js driveWrites), and the pane told which folder the app shows.
        driveWrites: live().driveWrites ?? null,
        atFolder: address => live().atFolder?.(address),
        picture: address => live().picture?.(address) ?? null,
        close: () => live().close(),
        header: live().header ?? null,
        services: live().services ?? null
    };
}

// ── FocusFrame onto the shell ──────────────────────────────────────────────────────────────────────────────────────
const el = (className) => { const n = document.createElement('div'); n.className = `${APP} ${className}`; return n; };
/** DropMenu items → the shell's menu rows (headings become heads; submenus flatten under their label). */
function menuRows(items, rows = []) {
    for (const it of items ?? []) {
        if (it.separator)
            continue;
        if (it.heading !== undefined) {
            rows.push({ head: it.heading });
            continue;
        }
        if (it.render)
            continue;
        if (it.children) {
            rows.push({ head: it.label });
            menuRows(it.children, rows);
            continue;
        }
        if (it.disabled || !it.onSelect)
            continue;
        rows.push({ label: it.label, glyph: it.checked ? '✓' : it.tone === 'danger' ? '!' : '', run: it.onSelect });
    }
    return rows;
}

// Old commandagi's agent sidebar and quick command bar, which every editor wore (react/agent-dock.jsx), loaded on use.
// The bar is drawn over the pane's canvas: its error is too, at the bottom, where the bar would be.
const AgentStage = lazyPart(() => import('./agent-dock.jsx'), m => m.AgentStage, { overlay: true });
const AgentPanel = lazyPart(() => import('./agent-dock.jsx'), m => m.AgentPanel);

/** The shell's prompt, then the editor's onRename (which renames the file in its folder). */
async function renameFrom(ctx, props) {
    // The person names what they read (the stem outside developer mode); the rename keeps the extension (registry.js).
    const current = shownName(ctx.file?.name ?? props.fileName ?? '');
    const name = await ctx.services?.prompt({ title: l10n('workbench.ui.rename-current', 'Rename {current}', { current }), initialValue: current, confirmLabel: l10n('workbench.ui.rename', 'Rename'), check: v => !v.trim() || /[\\/]/.test(v) || v.startsWith('.') ? l10n('workbench.ui.a-file-name-without-folders', 'A file name, without folders') : null });
    if (!name || name === current)
        return;
    try {
        await props.onRename(name.trim());
    }
    catch (e) {
        ctx.services?.toast(l10n('workbench.ui.current-was-not-renamed-message', '{current} was not renamed: {message}', { current, message: e.message }), true);
    }
}
function WorkbenchFrame(props) {
    const bridge = useContext(Bridge);
    const owner = useId();
    const latest = useRef(props);
    latest.current = props;
    const els = useRef(new Map());
    const elFor = id => { let n = els.current.get(id); if (!n)
        els.current.set(id, n = el('cagi-panel')); return n; };
    const { kind, left, leftLabel, leftIcon, leftPanels, right, rightTabs, rightActiveTab, info, revealLeft, revealRight, wrap = x => x } = props;
    const agentOn = !!bridge && props.agentFile !== null && bridge.live().kind !== 'app';
    const multiRight = (rightTabs?.length ?? 0) >= 2;
    // The right dock is always an icon rail (panels.js panelIcon): the frame's own tabs carry their glyphs.
    // The graph this pane's editor publishes (usePublishEditorGraph): the whole pane while it shows its file as a graph.
    const noGraph = useMemo(() => ({ subscribe: () => () => { }, get: () => null }), []);
    const graphSource = bridge?.graph ?? noGraph;
    const graphHandle = useSyncExternalStore(graphSource.subscribe, graphSource.get, () => null);
    const noFocus = useMemo(() => ({ subscribe: () => () => { }, get: () => true }), []);
    const focusSource = bridge?.focus ?? noFocus;
    const paneFocused = useSyncExternalStore(focusSource.subscribe, focusSource.get, () => true);
    const graphNow = useRef(graphHandle);
    graphNow.current = graphHandle;
    // A graph affordance ("show this thing's node", node-graph graphFocus.ts) shows this file's graph in a pane when the
    // node is in this pane's graph; the graph editor there frames it.
    useEffect(() => bridge ? subscribeGraphFocus(() => {
        const handle = graphNow.current;
        if (handle && !bridge.live().asGraph && focusAppliesTo(getGraphFocus(), handle.id))
            bridge.live().showGraph?.();
    }) : undefined, [bridge]);
    const asGraph = !!bridge?.live().asGraph && !!graphHandle;
    // What the frame hoists into the shell: [{ id, region, label, content }].
    const hoisted = useMemo(() => {
        const out = [];
        const lefts = leftPanels?.length ? leftPanels : left ? [{ id: 'left', label: leftLabel ?? kind ?? l10n('workbench.ui.panel', 'Panel'), content: left, icon: leftIcon }] : [];
        lefts.forEach((p, i) => out.push({ id: `left:${p.id}`, region: 'left', label: p.label, order: 200 + i, content: p.content, icon: typeof p.icon === 'string' ? p.icon : undefined, dot: !!p.dot }));
        if (multiRight)
            rightTabs.forEach((t, i) => out.push({ id: `right:${t.id}`, region: 'right', label: t.label, icon: t.icon, dot: !!t.dot, order: 200 + i, tab: t.id, content: t.id === (rightActiveTab ?? rightTabs[0].id) ? right : null }));
        else if (right)
            out.push({ id: 'right', region: 'right', label: rightTabs?.[0]?.label ?? kind ?? l10n('workbench.ui.properties', 'Properties'), icon: rightTabs?.[0]?.icon, dot: !!rightTabs?.[0]?.dot, order: 200, content: right });
        if (info)
            out.push({ id: 'info', region: 'right', label: l10n('workbench.ui.info', 'Info'), icon: 'info', order: 260, content: info });
        // The agent tab of an editor's surface (`agentFile: null` opts out, as in old commandagi's frame).
        if (agentOn)
            out.push({ id: 'agent', region: 'right', label: l10n('workbench.ui.agent-tab', 'Agent'), icon: 'bot', order: 250, content: h(Suspense, { fallback: null }, h(AgentPanel)) });
        return out;
    }, [left, leftLabel, leftIcon, leftPanels, right, rightTabs, rightActiveTab, multiRight, info, kind, agentOn]);
    const shape = hoisted.map(p => `${p.id}|${p.region}|${p.label}|${p.order}|${p.icon ?? ''}|${p.dot ? 1 : 0}`).join('\n');
    useEffect(() => {
        if (!bridge)
            return;
        bridge.setPanels(hoisted.map(p => ({ id: p.id, region: p.region, label: p.label, icon: p.icon, dot: p.dot, order: p.order, element: elFor(p.id), onShow: p.tab ? () => latest.current.onRightTabChange?.(p.tab) : null })), owner);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bridge, shape]);
    useEffect(() => () => bridge?.setPanels([], owner), [bridge]);
    // An editor asks for one of its tabs to come forward (a studio's library on open, the sequence tab when a clip is
    // picked). Once per change of the named tab, never on every render.
    useEffect(() => { if (bridge && revealLeft)
        bridge.live().reveal?.('left', `left:${revealLeft}`); }, [bridge, revealLeft]);
    useEffect(() => { if (bridge && revealRight)
        bridge.live().reveal?.('right', multiRight ? `right:${revealRight}` : 'right'); }, [bridge, revealRight]);
    const root = useRef(null);
    // The editor's modal tools lead its tool row (docs/regions.md § the tool strip); a pane has no rail of its own.
    const strip = !!props.modes?.length && !!props.onModeChange;
    const hasToolRow = !!props.toolbar || strip;
    // Save: what the dot does, and Ctrl+S while this pane has the keyboard. A new document is not a file until its
    // first save, so it always has something to save (an editor reports an unchanged blank as "saved").
    const save = () => {
        const p = latest.current, ctx = bridge?.live();
        if (p.onSave)
            return p.onSave();
        if (ctx?.file && !ctx.file.path && ctx.save)
            void ctx.save(new Uint8Array(ctx.file.bytes ?? new ArrayBuffer(0))).catch(e => ctx.services?.toast?.(e.message, true));
    };
    useEffect(() => {
        if (!bridge)
            return;
        const onKey = e => {
            if (e.defaultPrevented || !matchesShortcut(e, 'Mod+S') || !ownsKeys(root.current))
                return;
            const p = latest.current, ctx = bridge.live();
            if (!p.onSave && !(ctx.file && !ctx.file.path && ctx.save))
                return;
            e.preventDefault();
            save();
        };
        document.addEventListener('keydown', onKey, true);
        return () => document.removeEventListener('keydown', onKey, true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bridge]);
    if (!bridge)
        return h(Fragment, null, props.children ?? null);
    const tools = strip ? h(Suspense, { fallback: null }, h(ToolStrip, { tools: props.modes, active: props.activeMode ?? props.modes[0].id, onChange: props.onModeChange, groups: props.modeGroups, foot: props.modeFoot, bindKeys: false })) : null;
    const body = h('div', { ref: root, className: 'flex h-full w-full min-h-0 min-w-0 flex-col bg-bg text-text' },
        h('div', { className: 'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden' },
            hasToolRow ? h('div', { className: 'cagi-toolrow' }, tools, props.toolbar ? h('div', { className: 'cagi-toolrow-tools' }, props.toolbar) : null) : null,
            h('div', { className: 'relative flex min-h-0 min-w-0 flex-1' },
                h('main', { className: 'relative min-h-0 min-w-0 flex-1 overflow-hidden' }, props.children,
                    // The editor stays mounted under its graph: it owns the document, the graph's edits and their undo.
                    asGraph ? h('div', { className: 'cagi-graph-view absolute inset-0 z-10 bg-bg', 'data-graph-view': '' }, h(Suspense, { fallback: null }, h(GraphDock, { handle: graphHandle }))) : null,
                    agentOn ? h(Suspense, { fallback: null }, h(AgentStage, { active: paneFocused, name: bridge.live().file?.name ?? props.fileName, dir: bridge.live().file?.dir ?? '', appId: bridge.live().app ?? kind, onOpenAgentTab: () => bridge.live().reveal?.('right', 'agent') })) : null)),
            props.bottomDock ? h('div', { className: 'border-line bg-panel flex-shrink-0 overflow-hidden border-t' }, props.bottomDock) : null),
        props.status ?? null);
    const untitledDoc = !bridge.live().file?.path;
    const canSaveHere = !!props.onSave || (!!bridge.live().file && untitledDoc && !!bridge.live().save);
    const unsaved = canSaveHere && (untitledDoc || props.saveState === 'idle' || props.saveState === 'saving');
    const saving = props.saveState === 'saving';
    // Beside the file name: a dot while there is something to save (storytold's "name •"); nothing once saved.
    const dot = unsaved ? h('button', { type: 'button', className: 'cagi-dirty cagi-head-button' + (saving ? ' saving' : ''), onClick: save, disabled: saving || (!untitledDoc && props.canSave === false), title: saving ? l10n('workbench.ui.saving', 'Saving…') : l10n('workbench.ui.unsaved-changes-save-shortcut', 'Unsaved changes. Save ({shortcut})', { shortcut: showShortcut('Mod+S') }), 'aria-label': l10n('workbench.ui.save', 'Save') }, h('span', { 'aria-hidden': true }), h('span', { className: 'sr-only' }, l10n('workbench.ui.save', 'Save'))) : null;
    const undoRedo = props.onUndo || props.onRedo ? [
        h('button', { key: 'undo', type: 'button', className: 'cagi-head-button', onClick: props.onUndo, disabled: !props.canUndo, title: l10n('workbench.ui.undo', 'Undo'), 'aria-label': l10n('workbench.ui.undo', 'Undo') }, h(KitIcon.Undo, { size: 14 })),
        h('button', { key: 'redo', type: 'button', className: 'cagi-head-button', onClick: props.onRedo, disabled: !props.canRedo, title: l10n('workbench.ui.redo', 'Redo'), 'aria-label': l10n('workbench.ui.redo', 'Redo') }, h(KitIcon.Redo, { size: 14 }))
    ] : [];
    const head = h('span', { className: 'cagi-head' },
        ...(props.tabs ?? []).filter(t => t.show !== false).map(t => h('button', { key: `tab:${t.id}`, type: 'button', role: 'tab', className: 'cagi-head-tab', 'aria-selected': String(t.id === props.activeTab), onClick: () => props.onTabChange?.(t.id) }, t.label)),
        props.headerExtra ? h(Fragment, { key: 'extra' }, wrap(props.headerExtra)) : null,
        props.headerActions?.length ? h(Suspense, { key: 'actions', fallback: null }, h(PanelActionsBar, { actions: props.headerActions, available: 360, region: 'header', panelId: kind ?? 'editor', scope: 'app' })) : null,
        ...undoRedo,
        // The editor's menu (rename, its own items) tops the pane's ⋯ menu (docs/wave-j.md §4). The shell reads it from
        // this hidden button (`paneMenu`), so a pane never shows two ⋯.
        props.menu?.length || props.onRename ? h('button', { key: 'menu', type: 'button', className: 'cagi-head-button', hidden: true, 'data-pane-menu': '', 'aria-hidden': 'true', tabIndex: -1, ref: node => { if (node)
                node.paneMenu = () => [...(latest.current.onRename ? [{ label: l10n('workbench.ui.rename-2', 'Rename…'), glyph: '', run: () => void renameFrom(bridge.live(), latest.current) }] : []), ...menuRows(latest.current.menu)]; } }) : null);
    return h(Fragment, null, body,
        bridge.header ? createPortal(head, bridge.header) : null,
        bridge.mark && dot ? createPortal(dot, bridge.mark) : null,
        ...hoisted.map(p => createPortal(p.content ? wrap(p.content) : null, elFor(p.id), p.id)));
}
