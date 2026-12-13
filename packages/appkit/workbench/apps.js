/**
 * The app registry (beside the editor registry, editors/registry.js) and the bundled apps.
 *
 * A pane shows an app. An app is
 *   { id, name, icon, opens?: [editor ids], pages?: [the pages it shows, by path prefix, page-links.js],
 *     showInAppPicker?: whether the Apps picker lists it (default true; the file viewer, the Apps view itself and the
 *                       terminals say false: a person reaches them from a file, the sidebar or the terminal menu),
 *     connections?: [integration ids]: the integrations whose accounts this app shows (the Connections tab opens it),
 *     settings?: { app: <app id> }: the app whose settings the gear in its pane's header opens (docs/regions.md
 *                       § app settings; the gear shows when that app has a settings key),
 *     contributes?: { panels?, commands?, settings? }, and one of
 *     render(context)          a shell view that renders each time the shell renders (world, devices, simulator,
 *                              files, the empty pane — app.js registers these), or
 *     mount(container, ctx)    a long-lived surface mounted once per pane and kept alive across renders (live.js);
 *                              returns dispose (or a promise of it) }
 * An editor is an app that opens a file. Old commandagi's React editors are both: an editor in the editor registry (so
 * files open in them) and a "new <name> document" target for `workbench.newTab` ("editor:<id>").
 *
 * `contributes`: panels are { id, region: left | right, label, render(el) → dispose? }, added while the app's
 * pane has focus. Commands are palette commands ({ id, title, run, keys? }); their `keys` are their default bindings
 * (core/keybindings.js: "Mod+K", a chord "Mod+K Mod+C", or { key, when: "paneKind == <app id>" } to scope a key to the
 * app's pane), and a person can remap them like every command's. Settings are schema entries keyed
 * `<app id>.<name>` (core/settings.js `defineSettings`), listed per app in the settings page.
 *
 * Bundled apps: React editors and apps from packages/applets/*, built by scripts/workbench/bundle.mjs into
 * ./dist-apps/ (index.json lists them with what they open). The workbench itself stays unbundled plain JS. This module is
 * its only access to the bundle, and a checkout that never ran the bundler lists no bundled apps.
 * Contract of dist-apps/<name>.js: export { name, mount(element, ctx) -> { update(ctx), unmount() } } where ctx is the
 * vanilla context bundled.js builds (packages/appkit/workbench/react/host.jsx turns it into EditorSurfaceProps).
 */
import { importWithRetry } from './import-retry.js';
import { validPagePrefix } from './page-links.js';
import { normalizeBinding } from '../../domain/world/keybindings.js';
import { appLabel } from './i18n.js';
import { createBackendClient } from './backend.js';
import { validHome } from '../../domain/world/home.js';
import { validActions } from '../../domain/world/newtab.js';
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
// An extension can be compound (`.sch.tsx`: a schematic is a code file that the plain `.tsx` opener must not claim), or
// a whole file name after a slash (`/agent.tsx`: an agent's file is named by its folder, docs/agents.md § files).
const EXT = /^(?:(\.[a-z0-9_+-]{1,24}){1,2}|\/[a-z0-9_-]{1,48}(\.[a-z0-9_+-]{1,24}){1,2})$/, MODE = /^[a-z0-9-]{1,32}$/, CAPABILITIES = ['own', 'import', 'view'], REGIONS = ['left', 'right'];
const ROUTE = /^\/[^?#\s]*(?:\{(?:slug|id|address)\}[^?#\s]*)?$/;
let base = new URL('./dist-apps/', import.meta.url);
/**
 * Read the app bundle from `url` (a folder, ending in "/") from now on: a DOM test's bundle of the few apps it mounts,
 * built into a folder of its own so that it never replaces the checkout's dist-apps.
 */
export function appBundleAt(url) {
    base = new URL(url);
    listing = null;
}

/** Validates an app declaration (pure). */
export function validateApp(a) {
    if (!a || typeof a !== 'object')
        throw Error('an app must be an object');
    if (typeof a.id !== 'string' || !ID.test(a.id))
        throw Error(`app id must be a lowercase slug: ${a.id}`);
    if (typeof a.name !== 'string' || !a.name)
        throw Error(`app ${a.id} needs a name`);
    if ((typeof a.render === 'function') === (typeof a.mount === 'function'))
        throw Error(`app ${a.id}: give exactly one of render(context) or mount(container, ctx)`);
    if (a.opens !== undefined && (!Array.isArray(a.opens) || a.opens.some(x => typeof x !== 'string')))
        throw Error(`app ${a.id}: opens is a list of editor ids`);
    if (a.showInAppPicker !== undefined && typeof a.showInAppPicker !== 'boolean')
        throw Error(`app ${a.id}: showInAppPicker is true or false`);
    const c = a.contributes ?? {};
    if (c.panels !== undefined && (!Array.isArray(c.panels) || c.panels.some(p => !p?.id || !REGIONS.includes(p.region) || typeof p.render !== 'function')))
        throw Error(`app ${a.id}: panels are { id, region: left | right, label, render(el) }`);
    if (c.commands !== undefined && (!Array.isArray(c.commands) || c.commands.some(x => !x?.id || !x.title || typeof x.run !== 'function')))
        throw Error(`app ${a.id}: commands are { id, title, run, keys? }`);
    for (const x of c.commands ?? []) {
        if (x.keys !== undefined && !Array.isArray(x.keys))
            throw Error(`app ${a.id}: command ${x.id}: keys are a list of bindings ("Mod+K", "Mod+K Mod+S", { key, when })`);
        for (const k of x.keys ?? [])
            try {
                normalizeBinding(k);
            }
            catch (e) {
                throw Error(`app ${a.id}: command ${x.id}: ${e.message}`);
            }
    }
    if (c.settings !== undefined && (typeof c.settings !== 'object' || Object.keys(c.settings).some(k => !k.startsWith(`${a.id}.`))))
        throw Error(`app ${a.id}: its settings are keyed "${a.id}.<name>"`);
    if (a.settings !== undefined && (typeof a.settings?.app !== 'string' || !ID.test(a.settings.app)))
        throw Error(`app ${a.id}: settings is { app: '<app id>' }, the app whose settings its pane's gear opens`);
    if (a.pages !== undefined && (!Array.isArray(a.pages) || !a.pages.every(validPagePrefix)))
        throw Error(`app ${a.id}: pages are absolute page path prefixes ("/app/marketplace")`);
    return a;
}

export function createAppRegistry() {
    const apps = new Map();
    return {
        register(a) {
            validateApp(a);
            if (apps.has(a.id))
                throw Error(`app ${a.id} is already registered`);
            // Read the name through the interface locale each time (core.apps.<id>, else the given English).
            apps.set(a.id, Object.freeze(Object.defineProperty({ icon: 'layers', showInAppPicker: true, ...a }, 'name', { get: () => appLabel(a.id, a.name), enumerable: true })));
            return a.id;
        },
        get: id => apps.get(id) ?? null,
        has: id => apps.has(id),
        list: () => [...apps.values()]
    };
}

/**
 * What `workbench.newTab` (or a palette pick) tells a new tab to show (pure):
 *   an app id               → { kind: 'app', id }
 *   "editor:<editor id>"    → { kind: 'untitled', editor, ext } for an editor that can start a new document (its first
 *                             untitled extension)
 *   "editor:<editor id>:<ext>" → the same, a new document of that one of its untitled extensions (a `.cam.tsx`)
 *   "home:<editor id>"      → { kind: 'home', id } for an editor that declares a Home (docs/home.md): the app with no file
 * null when it names nothing that this workbench has (the caller falls back to the empty pane and says so).
 */
export function newTabTarget(value, { apps, editors }) {
    if (typeof value !== 'string')
        return null;
    if (value.startsWith('home:'))
        return editors.get(value.slice(5))?.home ? { kind: 'home', id: value.slice(5) } : null;
    if (value.startsWith('editor:')) {
        const [id, ext] = value.slice(7).split(':'), e = editors.get(id), exts = untitledExts(e);
        const chosen = ext === undefined ? exts[0] : exts.find(x => x === ext);
        // "" is a blank file's: no extension until its first save.
        return chosen !== undefined ? { kind: 'untitled', editor: e.id, ext: chosen } : null;
    }
    return apps.has(value) ? { kind: 'app', id: value } : null;
}

/** The extensions an editor starts new documents in (`untitled`: one, or a list whose first is its own document; "" is
 * a blank file, named and so given its kind at its first save). */
export const untitledExts = e => [e?.untitled ?? []].flat();

const TEXT = max => ({ check: v => typeof v === 'string' && v.length <= max, describe: `text (at most ${max} characters)` });
const NUMBER = (min, max, integer) => ({ check: v => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v)), describe: `${integer ? 'an integer' : 'a number'} from ${min} to ${max}` });
const LIST = max => ({ check: v => Array.isArray(v) && v.length <= max && v.every(x => typeof x === 'string' && x.length <= 200), describe: `a list of up to ${max} strings` });
/**
 * An app's settings as apps.json declares them (JSON, so no functions) → defineSettings entries (pure):
 *   { "<app>.<name>": { type: bool | text | number | list, oneOf?: [values], default, title, levels?, min?, max?, integer? } }
 * `oneOf` makes a choice of those values for any type. A declaration whose default fails its own check throws.
 */
export function settingsFromJson(appId, decl) {
    const out = {};
    for (const [key, d] of Object.entries(decl ?? {})) {
        if (!key.startsWith(`${appId}.`))
            throw Error(`${appId}: setting ${key} must be named "${appId}.<name>"`);
        if (!d || typeof d !== 'object' || typeof d.title !== 'string')
            throw Error(`${key}: a setting needs a title`);
        const type = Array.isArray(d.oneOf) ? { check: v => d.oneOf.includes(v), describe: d.oneOf.map(v => JSON.stringify(v)).join(' | ') }
            : d.type === 'bool' ? { check: v => typeof v === 'boolean', describe: 'true | false' }
                : d.type === 'text' ? TEXT(Number.isInteger(d.max) ? d.max : 400)
                    : d.type === 'number' ? NUMBER(Number.isFinite(d.min) ? d.min : -Infinity, Number.isFinite(d.max) ? d.max : Infinity, !!d.integer)
                        : d.type === 'list' ? LIST(Number.isInteger(d.max) ? d.max : 100) : null;
        if (!type)
            throw Error(`${key}: type is bool, text, number or list (or give oneOf)`);
        if (!type.check(d.default))
            throw Error(`${key}: its default ${JSON.stringify(d.default)} is not ${type.describe}`);
        out[key] = { ...type, default: d.default, title: d.title, ...(Array.isArray(d.levels) ? { levels: d.levels } : {}), ...(Array.isArray(d.oneOf) ? { choices: d.oneOf } : { kind: d.type }), ...(typeof d.hint === 'string' ? { hint: d.hint } : {}) };
    }
    return out;
}

/**
 * Validates dist-apps/index.json (pure): { styles: ['appkit.css'], apps: [{ name, js, css, label, icon, kind, opens,
 * untitled, starts?, preview?, home? }] }. `home` is what the app shows with no file (domain/world/home.js `validHome`). `preview` is the module that draws the editor's files headless. An `opens` row's `dashboard` is the dashboard template a file of that row opens as; `starts:
 * "dialog"` starts a new document in a dialog, and the document becomes a pane only when its editor saves it.
 */
export function parseAppIndex(value) {
    if (!value || typeof value !== 'object' || !Array.isArray(value.apps) || !Array.isArray(value.styles ?? []))
        throw Error('dist-apps/index.json must be { styles, apps }');
    const styles = (value.styles ?? []).map(s => { if (!/^[a-z][a-z0-9-]{0,47}\.css$/.test(s))
        throw Error(`dist-apps/index.json: bad stylesheet ${JSON.stringify(s)}`); return s; });
    const apps = value.apps.map(a => {
        if (!a || !ID.test(a.name ?? '') || a.js !== `${a.name}.js` || (a.css !== null && a.css !== `${a.name}.css`))
            throw Error(`dist-apps/index.json: bad entry ${JSON.stringify(a)}`);
        const opens = a.opens ?? [];
        if (!Array.isArray(opens) || opens.some(o => typeof o?.kind !== 'string' || !Array.isArray(o.ext) || !o.ext.every(x => EXT.test(x)) || !CAPABILITIES.includes(o.capability) || (o.mode !== undefined && !MODE.test(o.mode)) || (o.dashboard !== undefined && !ID.test(o.dashboard)) || (o.route !== undefined && !ROUTE.test(o.route))))
            throw Error(`dist-apps/index.json: ${a.name}: bad opens`);
        if (opens.some(o => o.route !== undefined && !(a.pages ?? []).some(p => { const head = o.route.split(/\{(?:slug|id|address)\}/)[0].replace(/\/$/, ''); return head === p || head.startsWith(`${p}/`); })))
            throw Error(`dist-apps/index.json: ${a.name}: an opens row's route is a page the app shows (its pages)`);
        if (a.starts !== undefined && (a.starts !== 'dialog' || !a.untitled))
            throw Error(`dist-apps/index.json: ${a.name}: starts is "dialog", for an editor with untitled`);
        if (!untitledExts(a).every(x => x === '' || opens.some(o => o.capability === 'own' && o.ext.includes(x))))
            throw Error(`dist-apps/index.json: ${a.name}: untitled must be extensions of its own format`);
        if (a.pages !== undefined && (!Array.isArray(a.pages) || !a.pages.every(validPagePrefix)))
            throw Error(`dist-apps/index.json: ${a.name}: bad pages`);
        if (a.showInAppPicker !== undefined && typeof a.showInAppPicker !== 'boolean')
            throw Error(`dist-apps/index.json: ${a.name}: showInAppPicker is true or false`);
        if (a.connections !== undefined && (!Array.isArray(a.connections) || a.connections.some(x => typeof x !== 'string')))
            throw Error(`dist-apps/index.json: ${a.name}: connections is a list of integration ids`);
        if (a.preview !== undefined && a.preview !== `previews/${a.name}.js`)
            throw Error(`dist-apps/index.json: ${a.name}: preview is previews/${a.name}.js`);
        // The English catalog namespaces the app's pages load (bundle.mjs `catalogFor`); dotted, at the shard grain.
        const catalog = a.catalog ?? [];
        if (!Array.isArray(catalog) || catalog.some(ns => typeof ns !== 'string' || !/^[a-z][\w]*\.[\w]+$/.test(ns)))
            throw Error(`dist-apps/index.json: ${a.name}: catalog is an array of namespace ids (app.files)`);
        validHome(a.home, `dist-apps/index.json: ${a.name}`);
        validActions(a.actions, `dist-apps/index.json: ${a.name}`, a.untitled ? [a.untitled].flat() : null);
        return Object.freeze({ name: a.name, js: a.js, css: a.css, label: typeof a.label === 'string' && a.label ? a.label : a.name, icon: typeof a.icon === 'string' ? a.icon : 'layers', kind: a.kind === 'app' || a.kind === 'part' ? a.kind : 'editor', opens: opens.map(o => Object.freeze({ kind: o.kind, ext: [...o.ext], capability: o.capability, ...(o.mode ? { mode: o.mode } : {}), ...(o.dashboard ? { dashboard: o.dashboard } : {}), ...(o.route ? { route: o.route } : {}) })), untitled: a.untitled ?? null, starts: a.starts ?? null, pages: Object.freeze([...(a.pages ?? [])]), showInAppPicker: a.showInAppPicker !== false, gate: a.gate === 'admin' ? 'admin' : null, settings: a.settings && typeof a.settings === 'object' && !Array.isArray(a.settings) ? a.settings : null, catalog: Object.freeze([...catalog]), preview: a.preview ?? null, home: a.home ? Object.freeze({ ...a.home }) : null, ...(a.actions ? { actions: Object.freeze(a.actions.map(x => Object.freeze({ ...x }))) } : {}), ...(a.connections?.length ? { connections: Object.freeze([...a.connections]) } : {}) });
    });
    return Object.freeze({ styles, apps });
}

/** The extensions of `name` that `exts` claims, longest first (`board.pcb.tsx` → `.pcb.tsx` before `.tsx`); a claim
 *  `/agent.tsx` is that whole name. */
const claimed = (name, exts) => exts.filter(x => (x.startsWith('/') ? `/${name}` === x : name.length > x.length && name.endsWith(x))).sort((a, b) => b.length - a.length);
/**
 * How a bundled editor opens one file (pure): the file kind, capability and initial mode of the `opens` row that claims
 * its longest matching extension. `own` is its own format (a document's code file); `import` is a foreign one that
 * it converts (and saves as its own format); `view` is read-only. `mode` sets the editor's first view (a board file opens on the board).
 * `route` names the page of the app the file opens as, with `{slug}` for the slug its code declares (`routeOf`).
 */
export function openingOf(meta, path) {
    const name = String(path ?? '').split('/').pop().toLowerCase();
    let best = null;
    for (const o of meta.opens) {
        const ext = claimed(name, o.ext)[0];
        if (ext && (!best || ext.length > best.ext.length))
            best = { kind: o.kind, capability: o.capability, ext, ...(o.mode ? { mode: o.mode } : {}), ...(o.dashboard ? { dashboard: o.dashboard } : {}), ...(o.route ? { route: o.route } : {}) };
    }
    return best;
}
/**
 * The page an `opens` row's `route` names for a file (pure): `{slug}` is the slug the file's code declares, as an eval
 * or a metric declares it (`<eval slug="yard-shakedown">`); `{id}` its id, as a task or a project declares it
 * (`<task id="task-1">`, which opens in Projects on that task); `{address}` the file's own address, for a file named by
 * its folder (an agent's `agent.tsx`, which opens in Agents on that agent). Null when the row names no route, or the code declares
 * none: a file the reader would not take as one, so the app shows its own page rather than nothing.
 */
export function routeOf(opening, bytes, fileAddress = null) {
    if (!opening?.route)
        return null;
    const key = /\{(slug|id|address)\}/.exec(opening.route)?.[1] ?? 'slug';
    if (key === 'address')
        return fileAddress ? opening.route.replace('{address}', encodeURIComponent(fileAddress)) : null;
    const value = new RegExp(`\\b${key}=["']([^"'\\s]+)["']`).exec(new TextDecoder().decode(bytes ?? new ArrayBuffer(0)))?.[1];
    return value ? opening.route.replace(`{${key}}`, encodeURIComponent(value)) : null;
}
/**
 * The editor-registry declaration fields of a bundled editor (pure; bundled.js adds mount and load). `match` claims a
 * compound extension (`.sch.tsx`) and outranks a plain `.tsx` opener. An app is the declared default for its own
 * (native) formats (`defaults: true` when it opens nothing else), compound ones included, so its compound claim
 * (`.graph.json`, `.3d.tsx`) also wins over another app's declared default for the last extension (the code editor's
 * `.json`, `.tsx`). A compound extension names a kind, so a read-only claim of one is a default too (a signed
 * `.contract.tsx` opens in its viewer, and its code is "open the code" away). `dashboardFor(path)` names the dashboard
 * template a file opens as (an `opens` row's `dashboard`).
 */
export function editorFields(meta) {
    const all = [...new Set(meta.opens.flatMap(o => o.ext))];
    const own = [...new Set(meta.opens.flatMap(o => (o.capability === 'own' ? o.ext : o.ext.filter(x => x.lastIndexOf('.') > 0))))];
    const simple = all.filter(x => x.lastIndexOf('.') === 0), compound = all.filter(x => x.lastIndexOf('.') > 0);
    const defaults = own.length === all.length ? true : own;
    return { id: meta.name, name: meta.label, extensions: simple, ...(compound.length ? { match: path => claimed(String(path ?? '').split('/').pop().toLowerCase(), compound).length > 0 } : {}), ...(defaults === true || defaults.length ? { defaults } : {}), capabilities: { edit: meta.opens.some(o => o.capability !== 'view') }, ...(meta.graph ? { graph: true } : {}), untitled: meta.untitled ?? undefined, ...(meta.starts ? { starts: meta.starts } : {}), ...(meta.opens.some(o => o.dashboard) ? { dashboardFor: path => openingOf(meta, path)?.dashboard ?? null } : {}), keepAlive: true };
}
/** Resolve `rel` against the folder of `fromFile` (slash paths, pure). Refuses absolute paths and climbing above the project. */
export function resolveRelative(fromFile, rel) {
    if (typeof rel !== 'string' || !rel || rel.startsWith('/'))
        throw Error(`${rel}: references are relative paths`);
    const parts = String(fromFile ?? '').split('/').slice(0, -1);
    for (const seg of rel.split('/')) {
        if (seg === '' || seg === '.')
            continue;
        if (seg === '..') {
            if (!parts.length)
                throw Error(`${rel} climbs above the project`);
            parts.pop();
        }
        else
            parts.push(seg);
    }
    return parts.join('/');
}

let listing = null, indexError = null;
/** The last non-404 error from loading dist-apps/index.json (e.g. a local host's 503 for a stale bundle), or null. */
export const lastAppIndexError = () => indexError;
/**
 * The bundled apps (and their shared stylesheets) that this workbench can mount; empty when nothing was bundled (a
 * 404). A request that failed (no answer, a 5xx, a body that is not the index) answers empty this time and is asked
 * again by the next call, so one lost request at boot does not leave the page without apps for its life.
 */
export async function loadAppIndex({ fetchImpl = fetch } = {}) {
    const none = () => parseAppIndex({ styles: [], apps: [] });
    const failed = e => { listing = null; indexError = e?.message ?? String(e); console.warn(e); return none(); };
    listing ??= fetchImpl(new URL('index.json', base))
        .then(async r => {
            if (r.ok) {
                indexError = null;
                return parseAppIndex(await r.json());
            }
            if (r.status === 404) {
                indexError = null;
                return none();
            }
            const detail = (await r.text().catch(() => '')).trim();
            return failed(Error(detail ? detail.slice(0, 320) : `apps index: ${r.status}`));
        })
        .catch(failed);
    return listing;
}
/**
 * Old commandagi's file taxonomy (@commandagi/node-kinds: `resolveNodeKind`, `nodeKindById` …), which the bundler
 * builds beside the apps (dist-apps/node-kinds.js), because the shell itself has no build step. Null when nothing was
 * bundled; then only extensions decide (editors/registry.js nodeKindOf).
 */
let nodeKindsModule = null;
export function loadNodeKinds({ importImpl = url => import(url) } = {}) {
    nodeKindsModule ??= importImpl(new URL('node-kinds.js', base).href).then(m => typeof m?.resolveNodeKind === 'function' ? m : null, () => null);
    return nodeKindsModule;
}
/**
 * The code grammar's readers (domain/document/code/jsx-source.ts `staticElements`, `moduleSpecifiers`), built beside the
 * apps (dist-apps/code-readers.js) for the same reason as node-kinds.js: the shell has no build step and carries only its
 * own trees. → { elements, imports }, or null when nothing was bundled (then a code file gives no code edges).
 */
let codeReadersModule = null;
export function loadCodeReaders({ importImpl = url => import(url) } = {}) {
    codeReadersModule ??= importImpl(new URL('code-readers.js', base).href).then(m => typeof m?.staticElements === 'function' && typeof m?.moduleSpecifiers === 'function' ? { elements: m.staticElements, imports: m.moduleSpecifiers } : null, () => null);
    return codeReadersModule;
}
/**
 * The documents whose source of truth is code (dist-apps/code/documents.js, docs/formats.md § code as the source of
 * truth): the shared layer's session loop (`documentSession`) and adapter for a world.tsx, a definition.tsx or a
 * .dashboard.tsx — run it in the sandbox, write an edit back into it. Rejects when the app bundle has no code sandbox.
 */
let rustBackend = null;
/** Where the app bundle's workers and WebAssembly are (`__COMMANDAGI_WASM_BASE`): set once, for every reader. */
export function wasmBase() {
    return globalThis.__COMMANDAGI_WASM_BASE ??= new URL('.', base).href.replace(/\/$/, '');
}
/**
 * What the bundled code sandbox reads from the page (packages/domain/document/code/client.ts): where its workers are,
 * and where a `.rs` is compiled when the page has no local host (the hosted site: the platform, backend.js).
 */
function sandboxGlobals() {
    wasmBase();
    globalThis.__COMMANDAGI_RUST_COMPILE ??= input => (rustBackend ??= createBackendClient()).compileRust(input);
}
/**
 * Why a bundled module did not load: the host's own answer for it when it gave one (a stale build is refused with a
 * 503 that names what changed and the command that rebuilds it, ../../runtime/local-host/built-from.mjs), else the
 * browser's error. The browser's "Failed to fetch dynamically imported module" says neither: on 2026-11-23 a capture
 * waited 15 minutes on a design that this page could not open, with nothing to say the bundle was stale.
 */
async function whyNotLoaded(url, e) {
    try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok)
            return (await res.text()).trim().slice(0, 600) || `${res.status} ${res.statusText}`;
    }
    catch {
        // the module's address does not answer at all: the browser's error says so
    }
    return e?.message ?? String(e);
}
let documentsModule = null;
export function codeDocuments() {
    sandboxGlobals();
    const url = new URL('code/documents.js', base).href;
    // Through importWithRetry: a fetch the network dropped is asked again under a fresh URL. A plain import's failure
    // stays in the page's module map, so every definition, world and dashboard after it said "does not read here" for
    // the page's life (2026-11-24, under a change of the machine's network links: `net::ERR_NETWORK_CHANGED`).
    documentsModule ??= importWithRetry(() => import(url)).catch(async e => {
        documentsModule = null;
        throw Error(`this page has no code sandbox (run pnpm workbench:bundle): ${await whyNotLoaded(url, e)}`);
    });
    return documentsModule;
}
/**
 * The operations layer without React (dist-apps/code/operations.js, built from appkit-ui/operations/shell.ts): the
 * declarations' reads, the SDK's validator and the world's declared operations (docs/operations-and-tools.md § the
 * shell). Rejects when the app bundle has no code sandbox.
 */
let operationsModule = null;
export function operationsLayer() {
    const url = new URL('code/operations.js', base).href;
    operationsModule ??= importWithRetry(() => import(url)).catch(async e => {
        operationsModule = null;
        throw Error(`this page has no operations layer (run pnpm workbench:bundle): ${await whyNotLoaded(url, e)}`);
    });
    return operationsModule;
}
/**
 * Dictation (dist-apps/speech/dictation.js, packages/runtime/speech): `startDictation`, with the folder its model,
 * runtime and worklet are served from. Rejects when the app bundle has no speech module.
 */
let speechModuleLoad = null;
export function speechModule() {
    speechModuleLoad ??= importWithRetry(() => import(new URL('speech/dictation.js', base).href)).then(m => ({ ...m, base: new URL('speech/', base).href }), e => {
        speechModuleLoad = null;
        throw Error(`this page has no dictation (run pnpm workbench:bundle): ${e.message}`);
    });
    return speechModuleLoad;
}
export async function listApps(opts) { return (await loadAppIndex(opts)).apps; }
const stylesheet = href => {
    if (document.querySelector(`link[data-workbench-app="${href}"]`))
        return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL(href, base).href;
    link.dataset.workbenchApp = href;
    document.head.append(link);
};
/** The kit's shared stylesheets (dist-apps/appkit.css), for a shell surface drawn with the kit's classes (op-panel.js). */
export function appStyles() {
    void loadAppIndex().then(index => { for (const s of index.styles)
        stylesheet(s); }, () => { });
}
const preloaded = new Set();
/**
 * The bundle's shared stylesheets (an op panel's, a dialog's), with no app: what a page opened on a link to a file
 * loads at once, when no app is fetched ahead of the file (app.js boot).
 */
export async function preloadStyles({ fetchImpl = fetch } = {}) {
    for (const s of (await loadAppIndex({ fetchImpl })).styles)
        stylesheet(s);
}
/**
 * Starts to fetch bundled app `name`: its stylesheets, and its module with every module it imports (`modulepreload`,
 * from the bundler's list, dist-apps/preload/<name>.json; fetched and parsed, not run). Thus the pane that mounts it
 * later finds them in the page. The app that the page's address (or its first tab) names is fetched as soon as the
 * shell has the data it paints from, not when its pane mounts. No part of the app runs.
 */
export async function preloadApp(name, { fetchImpl = fetch } = {}) {
    const index = await loadAppIndex({ fetchImpl }), app = index.apps.find(a => a.name === name);
    if (!app || preloaded.has(name))
        return;
    preloaded.add(name);
    for (const s of index.styles)
        stylesheet(s);
    if (app.css)
        stylesheet(app.css);
    // The app's module and all its imports (dist-apps/preload/<name>.json: the bundler's static closure), together.
    const closure = await fetchImpl(new URL(`preload/${name}.json`, base)).then(r => r.ok ? r.json() : [], () => []);
    for (const file of [app.js, ...(Array.isArray(closure) ? closure.filter(f => /^[\w./-]+\.js$/.test(f) && !f.includes('..')) : [])]) {
        const href = new URL(file, base).href;
        if (document.querySelector(`link[rel="modulepreload"][href="${href}"]`))
            continue;
        const link = document.createElement('link');
        link.rel = 'modulepreload';
        link.fetchPriority = 'low'; // the booting shell comes first; the pane will need this next
        link.href = href;
        document.head.append(link);
    }
}
/**
 * The headless pictures of bundled editor `name` (dist-apps/previews/<name>.js, docs/suggestions.md § previews): its
 * module ({ preview(file, ctx) }). It loads none of the editor's styles and mounts nothing.
 */
const previewModules = new Map();
export function importPreview(name) {
    if (!previewModules.has(name))
        previewModules.set(name, (async () => {
            const app = (await loadAppIndex()).apps.find(a => a.name === name);
            if (!app?.preview)
                throw Error(`${name} has no preview (run pnpm workbench:bundle)`);
            sandboxGlobals();
            const module = await importWithRetry(() => import(new URL(app.preview, base).href));
            if (typeof module.preview !== 'function')
                throw Error(`${name}: its preview module has no preview()`);
            return module;
        })().catch(e => { previewModules.delete(name); throw e; }));
    return previewModules.get(name);
}
/** Imports bundled app `name` (and its styles, once); resolves to its module ({ name, mount }). */
export async function importApp(name) {
    const index = await loadAppIndex(), app = index.apps.find(a => a.name === name);
    if (!app)
        throw Error(`no bundled app named ${name} (run pnpm workbench:bundle)`);
    for (const s of index.styles)
        stylesheet(s);
    if (app.css)
        stylesheet(app.css);
    // The bundler copies the runtime files that apps load by URL (PlaneGCS) into dist-apps (apps.json `copy`).
    sandboxGlobals();
    // The pages' API client reaches the platform through this page's host (react/platform.js, local-host account.mjs).
    globalThis.__COMMANDAGI_API_URL ??= `${location.origin}/platform`;
    // A failed fetch is asked again with a fresh URL (./import-retry.js): the module map keeps a failure for the page's life.
    const module = await importWithRetry(() => import(new URL(app.js, base).href));
    if (typeof module.mount !== 'function')
        throw Error(`${name}: bundle has no mount()`);
    return module;
}
