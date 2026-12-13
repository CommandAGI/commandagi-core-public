/**
 * A file's picture (docs/suggestions.md § previews): the one place a file gets its preview, drawn by the code that opens
 * it. Shell views (shell-previews.js) and editors (editors/registry.js) register `{ id, draw(file, ctx) }`; the files
 * each draws are its row of the one table (packages/domain/world/previews.js), which the Drive's renderer reads too.
 * `preview(address, opts)` takes the first row that matches, reads the file and draws it once. The pictures are
 * kept in memory by address, options, theme and locale: never a file. The hosted renderer's page (preview.html) calls the same
 * functions.
 *
 * One hidden SceneView draws every 3D picture in turn (`ctx.shoot`): a browser allows only a few WebGL contexts.
 * A picture follows the shell's theme: `ctx.color(token)` and `ctx.rgb(token)` are the shell's own colours (style.css),
 * and `ctx.tokens(css)` declares the tokens a view's stylesheet names (a picture of the view's page).
 */
import { h } from './dom.js';
import { dataUrl, staged } from './picture.js';
import { SceneView } from './scene.js';
import { resolveRef, within } from '../../domain/world/addresses.js';
import { transform } from '../../domain/world/geometry.js';
import { previewOf, previewRow } from '../../domain/world/previews.js';
import { isCodeFilePath } from '../../domain/world/value-kinds.js';

const entries = new Map(); // row id → { id, draw }
/**
 * `entry`: { id, draw(file, ctx) → Promise<picture | null> }, `id` a row of the table (packages/domain/world/previews.js):
 * the row says which files it draws. A later registration replaces it.
 */
export function registerPreview(entry) {
    if (!entry?.id || typeof entry.draw !== 'function')
        throw Error('a preview is { id, draw }'); // i18n-ignore: a developer's mistake in a registration, never shown to a person
    if ('match' in entry)
        throw Error(`preview ${entry.id}: the files a preview draws are its row in packages/domain/world/previews.js`); // i18n-ignore: a developer's mistake, never shown to a person
    if (!previewRow(entry.id))
        throw Error(`preview ${entry.id} has no row in packages/domain/world/previews.js`); // i18n-ignore: a developer's mistake, never shown to a person
    entries.set(entry.id, entry);
}
/** The preview that draws `path` (a path or an address): the registered preview of the table's row for it, or null. */
export const previewFor = (path, opts = null) => entries.get(previewOf(path, opts)?.id) ?? null;
/** Refine the preview entry for a read code file by inspecting its exported value kind (so `turbofan.tsx` -> `3d`). */
function refineEntry(address, entry, file) {
    if (!file?.bytes || !isCodeFilePath(address))
        return entry;
    try {
        const text = new TextDecoder('utf-8', { fatal: false }).decode(file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes));
        return previewFor(address, { source: text }) ?? entry;
    }
    catch {
        return entry;
    }
}
/** The ids of the previews registered in this page. */
export const registeredPreviews = () => [...entries.keys()];

// `locate(address)` → { source, path } | null (the shell's places), `theme()` → 'dark' | 'light', `locale()` → the shell's
// locale (i18n.js publishes it): a picture with shell words in it is drawn again in another locale.
const host = {
    locate: () => null,
    // The 3D app's headless module (dist-apps/previews/3d.js): its compiler and its materials reader, for simulatedAt.
    threed: null,
    // An address read from anywhere the page reaches (another account's home: the Library's models a design places);
    // a simulation reads its placed files so, as the 3D editor does. A picture reads what `locate` finds.
    reach: address => host.locate(address),
    theme: () => globalThis.document?.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
    locale: () => globalThis.commandagiLocale?.locale ?? 'en',
};
export function configurePreviews(s) { Object.assign(host, s); }

async function readAt(address, find = host.locate) {
    const at = find(address);
    if (!at?.source)
        return null;
    const r = await at.source.read(at.path);
    return { address, path: at.path, name: at.path.split('/').pop(), bytes: r.bytes, version: r.version ?? null };
}

/**
 * A shell token's value (`bg-1`, `text-3`, `brand` …) in `theme` (style.css: `:root` dark, `:root[data-theme=light]`).
 * The shell's page is in the theme it asks for; a page drawing the other theme (the hosted renderer) reads it by
 * turning its root to that theme for the read and back, in one task (nothing is painted between).
 */
function tokenValue(name, theme) {
    if (!globalThis.document)
        return '';
    const root = document.documentElement, was = root.dataset.theme, read = () => getComputedStyle(root).getPropertyValue(`--${name}`).trim();
    if (!theme || (was === 'light' ? 'light' : 'dark') === theme)
        return read();
    root.dataset.theme = theme;
    try {
        return read();
    }
    finally {
        if (was === undefined)
            delete root.dataset.theme;
        else
            root.dataset.theme = was;
    }
}
/** A shell token as a CSS colour in `theme` (the page's when absent). */
export function tokenColor(name, alpha = 1, theme = null) {
    const v = tokenValue(name, theme);
    return v ? `hsl(${v}${alpha < 1 ? ` / ${alpha}` : ''})` : alpha < 1 ? `hsl(0 0% 50% / ${alpha})` : 'hsl(0 0% 50%)';
}
/** A declaration of each shell token that `css` names (`var(--text-2)`), in `theme`: `--text-2: 0 0% 66%; …`. */
export function tokenDeclarations(css, theme = null) {
    const names = new Set([...String(css ?? '').matchAll(/var\(--([\w-]+)/g)].map(m => m[1]));
    return [...names].map(n => `--${n}: ${tokenValue(n, theme) || 'initial'}`).join(';');
}
/** A shell token as RGB, each 0..1 (for a 3D picture's colours), in `theme` (the page's when absent). */
export function tokenRGB(name, theme = null) {
    const v = tokenValue(name, theme);
    const [H, S, L] = (v.match(/-?[\d.]+/g) ?? ['0', '0', '50']).map(Number), s = S / 100, l = L / 100;
    const k = n => (n + H / 30) % 12, a = s * Math.min(l, 1 - l);
    return [0, 8, 4].map(n => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
}

let view = null, shooting = Promise.resolve();
function stage() {
    if (view)
        return view;
    // In the document but off screen: the view sizes its drawing from the canvas's layout.
    const canvas = h('canvas', { class: 'preview-stage', 'aria-hidden': 'true' });
    document.body.append(canvas);
    view = new SceneView(canvas, { quality: 'realistic', backdrop: 'studio', caption: false, still: true });
    return view;
}
/** The lowest z of some meshes (mm), or 0 when they have none. */
function lowest(meshes) {
    let z = Infinity;
    for (const m of meshes)
        for (let i = 2; i < m.positions.length; i += 3)
            z = Math.min(z, m.positions[i]);
    return Number.isFinite(z) ? z : 0;
}
/**
 * Draw `meshes` (and `overlay`: markers such as a path, framed with them) in the shared view, `width` × `height` CSS
 * pixels at the page's pixel ratio, on the surface colour of `theme`, and give the picture (a Blob). What reaches below
 * the floor (a model drawn about its centre) is raised to stand on it, paths with it; what stands above stays (a
 * drone in the air). `stand` is for one model's own picture (picture.js `staged`): a part stands on the floor and a
 * speck is scaled up. A picture that holds the model among other things (a world) asks for its meshes instead
 * (`ctx.meshes`) and gets them where and as large as the file draws them. `lamps` ([{ at, color }], pose.js glowLamps)
 * are point lights: what glows in a run's picture lights what stands near it. One shot at a time: the view is shared.
 */
export function shoot(meshes, { yaw = -1.0, pitch = .38, fill = .78, overlay = [], width = 320, height = 180, theme = null, stand = false, lamps = [] } = {}) {
    if (!meshes?.length && !overlay?.length)
        return Promise.resolve(null);
    if (stand)
        meshes = staged(meshes);
    const p = shooting.then(async () => {
        const v = stage();
        Object.assign(v.canvas.style, { width: `${width}px`, height: `${height}px` });
        // The picture's ground is the tile's own plate (bg-1) in its theme; the floor a step towards the text colour.
        const back = tokenRGB('bg-1', theme), ink = tokenRGB('text-3', theme);
        v.setTone({ back, floor: back.map((b, i) => b + (ink[i] - b) * .22) });
        Object.assign(v.state, { yaw, pitch });
        let all = [...(meshes ?? []), ...(overlay ?? [])];
        const below = lowest(meshes?.length ? meshes : all);
        if (below < 0)
            all = all.map(m => ({ ...m, ...transform(m, [0, 0, -below], 0) }));
        v.setLamps(below < 0 ? lamps.map(l => ({ ...l, at: [l.at[0], l.at[1], l.at[2] - below] })) : lamps);
        // A path is part of the picture: the fit holds it too.
        v.setOverlay([]);
        v.setMeshes(all, { fit: { fill } });
        return await new Promise(r => v.canvas.toBlob(r, 'image/webp', .9));
    });
    shooting = p.catch(() => null);
    return p;
}

/** A picture as a tile shows it: { url } (an image) or { text } (first lines), or null. */
async function settle(picture) {
    if (!picture)
        return null;
    if (typeof picture === 'object' && typeof picture.text === 'string')
        return { text: picture.text };
    let blob = null;
    if (picture instanceof Blob)
        blob = picture;
    else if (typeof picture === 'string')
        blob = new Blob([picture], { type: 'image/svg+xml' });
    else if (typeof SVGElement !== 'undefined' && picture instanceof SVGElement)
        blob = new Blob([new XMLSerializer().serializeToString(picture)], { type: 'image/svg+xml' });
    else if (typeof OffscreenCanvas !== 'undefined' && picture instanceof OffscreenCanvas)
        blob = await picture.convertToBlob({ type: 'image/webp', quality: .9 });
    else if (typeof picture.toBlob === 'function')
        blob = await new Promise(r => picture.toBlob(r, 'image/webp', .9));
    else if (typeof ImageBitmap !== 'undefined' && picture instanceof ImageBitmap) {
        const c = h('canvas', { width: picture.width, height: picture.height });
        c.getContext('2d').drawImage(picture, 0, 0);
        blob = await new Promise(r => c.toBlob(r, 'image/webp', .9));
    }
    if (!blob)
        return null;
    // An SVG goes as a data: URL. Chrome taints a canvas that draws an SVG with a <foreignObject> (a page's picture)
    // from a blob: URL, so a reader of its pixels (a stored picture, a journey) would fail; from a data: URL it does not.
    return { url: blob.type === 'image/svg+xml' ? await dataUrl(blob) : URL.createObjectURL(blob) };
}

// A few pictures are drawn at once: each reads files, and a 3D one waits its turn for the shared view anyway.
const POOL = 4;
let busy = 0;
const waiting = [];
async function slot(fn) {
    if (busy >= POOL)
        await new Promise(r => waiting.push(r));
    busy++;
    try {
        return await fn();
    }
    finally {
        busy--;
        waiting.shift()?.();
    }
}
/**
 * What `draw` is given: the options, the theme, the shell's colours, `read(ref)` (a file the drawn file names, `ref`
 * relative to its folder or an absolute address; null when it cannot be read), `list(ref)` (the entries of a folder it
 * names, or null: a run's stream folders, one per replica that recorded), `draw(ref)` (another file's own picture,
 * as its preview draws it), `meshes(ref)` (another file's 3D picture as meshes in that file's frame, to draw with its
 * own: a world draws its model this way), and the shared 3D view (`shoot`, `scene`). Every file read is a dependency: a
 * change to it forgets the picture.
 */
function contextFor(address, opts, theme, deps, depth = 0, find = host.locate) {
    const read = ref => {
        let at;
        try {
            at = resolveRef(address, ref);
        }
        catch {
            return Promise.resolve(null);
        }
        deps.add(at);
        return readAt(at, find).catch(() => null);
    };
    // `missing: 'empty'`: a folder that is not there lists nothing (null is kept for a ref that leaves the drive).
    const list = async (ref, { missing } = {}) => {
        try {
            const at = find(resolveRef(address, ref));
            return at?.source?.list ? await at.source.list(at.path, missing ? { missing } : undefined) : null;
        }
        catch {
            return null;
        }
    };
    /** The file `ref` names with the preview that draws it and that preview's own context, or null. */
    const other = async (ref, more) => {
        let at;
        try {
            at = resolveRef(address, ref);
        }
        catch {
            return null;
        }
        const entry = depth < 3 ? previewFor(at) : null;
        if (!entry)
            return null;
        deps.add(at);
        const file = await readAt(at).catch(() => null);
        return file ? { entry: refineEntry(at, entry, file), file, ctx: contextFor(at, { ...opts, values: null, at: null, ...more }, theme, deps, depth + 1) } : null;
    };
    const modelOf = async ref => {
        const o = await other(ref, {});
        if (!o)
            return null;
        let kept = null;
        await Promise.resolve(o.entry.draw(o.file, { ...o.ctx, shoot: async (meshes, { overlay = [], joints = [] } = {}) => { kept = { meshes: [...(meshes ?? []), ...overlay], joints }; return null; } })).catch(() => null);
        return kept?.meshes.length ? kept : null;
    };
    return {
        ...opts, theme, read, list,
        color: (name, alpha = 1) => tokenColor(name, alpha, theme), rgb: name => tokenRGB(name, theme),
        tokens: css => tokenDeclarations(css, theme),
        scene: () => stage(),
        shoot: (meshes, o = {}) => shoot(meshes, { width: opts.width, height: opts.height, theme, ...o }),
        draw: async (ref, more = {}) => {
            const o = await other(ref, more);
            return o ? o.entry.draw(o.file, o.ctx) : null;
        },
        // The other file's preview runs as it does for its own picture; what it hands the shared view is kept, not shot.
        // Null when it cannot be drawn or its picture is not a 3D one.
        meshes: async ref => (await modelOf(ref))?.meshes ?? null,
        // The same, with the joints the file declares itself (a 3D document's `<joint>`s, by its part names), or null.
        model: ref => modelOf(ref),
    };
}

const shots = new Map(); // key → { url } | { text } | null | Promise of one
const depsOf = new Map(); // key → Set of the addresses its picture read
const failures = new Map(); // key → what the preview said when its draw threw
const keyOf = (address, { width, height, values, at }, theme) => JSON.stringify([address, width, height, values ?? null, at ?? null, theme, host.locale()]);
/**
 * The picture of the file at `address`: `{ url }` or `{ text }` when it is drawn, null when there is nothing to draw (no
 * preview for its kind, an unreadable file), else a promise of one of those. `opts`: { width, height, values?, at? }.
 */
export function preview(address, { width = 320, height = 180, values = null, at = null } = {}) {
    const entry = previewFor(address);
    if (!entry && !isCodeFilePath(address))
        return null;
    const opts = { width, height, values, at }, theme = host.theme(), key = keyOf(address, opts, theme);
    if (shots.has(key))
        return shots.get(key);
    const deps = new Set([address]);
    const p = slot(async () => {
        const file = await readAt(address);
        if (!file)
            return null;
        const resolved = refineEntry(address, entry, file);
        if (!resolved)
            return null;
        return settle(await resolved.draw(file, contextFor(address, opts, theme, deps)));
    }).catch(e => {
        // A file that cannot be drawn keeps its glyph. The reason is kept for the preview page and goes to the console.
        failures.set(key, String(e?.message ?? e));
        console.warn(`preview ${address}: ${e?.message ?? e}`);
        return null;
    });
    shots.set(key, p);
    depsOf.set(key, deps);
    void p.then(v => { if (shots.get(key) === p)
        shots.set(key, v); });
    return p;
}
/**
 * The 3D picture of the file at `address` as meshes in that file's frame, as `ctx.meshes` gives them to a world's
 * picture: the world view draws a world's model with them, so the view and the picture show the same world.
 * `{ meshes, joints, error, deps }`: meshes null when there is nothing 3D to draw; joints the ones the file declares
 * itself (a 3D document's `<joint>`s, by its part names); error what the preview said when its draw threw (no 3D service
 * builds the solids here); deps every address the draw read. Not kept: the caller keeps it.
 */
export async function meshesAt(address, { inputs = null } = {}) {
    const entry = previewFor(address), deps = new Set([address]);
    const file = entry ? await readAt(address).catch(() => null) : null;
    if (!file)
        return { meshes: null, joints: [], error: null, deps: [...deps] };
    let kept = null, joints = [];
    try {
        const resolved = refineEntry(address, entry, file);
        await resolved.draw(file, { ...contextFor(address, { width: 320, height: 180, values: null, at: null, ...(inputs ? { inputs } : {}) }, host.theme(), deps), shoot: async (meshes, { overlay = [], joints: declared = [] } = {}) => { kept = [...(meshes ?? []), ...overlay]; joints = declared; return null; } });
    }
    catch (e) {
        return { meshes: null, joints: [], error: String(e?.message ?? e), deps: [...deps] };
    }
    return { meshes: kept?.length ? kept : null, joints, error: null, deps: [...deps] };
}
/**
 * A 3D document at `address` as the simulation editor runs it: compiled by the 3D app's one compiler with its looks
 * (dist-apps/previews/3d.js `simulated`: { scene, looks, unmapped }), the materials tables along its search path read
 * there too. Null when the file does not read or no 3D app is bundled here. Throws the rebuild's failure.
 */
export async function simulatedAt(address, opts = {}) {
    // Its placed files are in other homes (the Library's): read once the page has its account (app.js cloudReady).
    await host.signedIn?.();
    const file = await readAt(address, host.reach).catch(() => null);
    if (!file || !host.threed)
        return null;
    const m = await host.threed(), ctx = contextFor(address, { width: 320, height: 180, values: null, at: null }, host.theme(), new Set([address]), 0, host.reach);
    const materials = opts.materials ?? await m.materialsOf(file, ctx);
    return { ...await m.simulated(file, ctx, { materials }), materials };
}
/**
 * The rows of the materials tables along the search path of the file at `address`, nearest first, then the ones that
 * ship (the 3D app's reader: dist-apps/previews/3d.js `materialsOf`). Empty when no 3D app is bundled here.
 */
export async function materialsAt(address) {
    await host.signedIn?.();
    const file = await readAt(address, host.reach).catch(() => null);
    if (!file || !host.threed)
        return [];
    return (await host.threed()).materialsOf(file, contextFor(address, { width: 320, height: 180, values: null, at: null }, host.theme(), new Set([address]), 0, host.reach));
}
/**
 * Why the picture of `address` with `opts` is null: what its preview said when the draw threw (a 3D document whose
 * solids no service builds here), or null when it had nothing to draw or the file did not read. A tile shows its glyph
 * either way; the hosted renderer's page reports it.
 */
export const failureOf = (address, { width = 320, height = 180, values = null, at = null } = {}) => failures.get(keyOf(address, { width, height, values, at }, host.theme())) ?? null;
/**
 * The addresses the picture of `address` read (its own first), as the hosted renderer keeps them: a stored picture is
 * stale when a file its draw read changed, though the file it shows did not (preview-page.js reports them to
 * drive-thumbnail.ts). Empty when the picture was not drawn.
 */
export const dependenciesOf = (address, { width = 320, height = 180, values = null, at = null } = {}) => [...(depsOf.get(keyOf(address, { width, height, values, at }, host.theme())) ?? [])];
/**
 * Forget the pictures that read `address` or anything under it (a file or a folder changed): the file's own, and every
 * picture drawn from it (a world's, from its definitions; a run's, from its records).
 */
export function invalidate(address) {
    for (const [key, deps] of [...depsOf])
        if ([...deps].some(d => d === address || within(d, address))) {
            const v = shots.get(key);
            if (v?.url?.startsWith('blob:'))
                URL.revokeObjectURL(v.url);
            shots.delete(key);
            depsOf.delete(key);
            failures.delete(key);
        }
}
