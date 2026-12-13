/**
 * The embed page (`embed.html?file=<address>[&editor=<id>][&mode=view|edit][&theme=light|dark][&docks=none][&take=robot]`; docs/embeds.md): one file open in the
 * editor that opens it in a pane, with that editor's own pane UX and none of the shell's chrome, for a frame on the
 * public sites and in the docs. Any registered editor mounts here (editors/registry.js and the bundled apps): the code
 * editor, the 3D app, the EDA editor (a schematic or its board), the simulation, draw, sheets, docs, video …
 * `editor` picks one of the editors that open the file (as a pane's "open with" does); without it the file's default
 * opens. It reads cloud://home/user-commandagi/global and its examples from the site's files, signed out, or an account's own file through
 * an embed share (`file=share://<token>/<path>`: what the share reaches, and refs outside it only where public; the
 * world's simulated runs as scenario buttons; docs/site-hosting.md § embedding your own design). Nothing it does is
 * written anywhere. Its response alone may be framed: by the site's own pages (`frame-ancestors 'self'`:
 * local-host/paths.mjs EMBED_PAGE), and for an embed share by the origins the share names (the edge worker's
 * `embedPage`).
 *
 * `mode` is `view` (the default) or `edit`. The frame writes only where its viewer may write, and a signed-out page may
 * write nowhere: every file here opens as a pane opens a file its reader cannot write (an edit stays in the frame;
 * save becomes a download, which the bar leaves out). `edit` on a file the viewer cannot write opens it in `view` and
 * says so in `<html data-mode>`.
 *
 *   a design with a scene and no features           the simulation editor (editors/sim.js), running at once in force
 *   (a `.3d.tsx`, design-file.js)                   drag: a press on a body or a robot's link pulls it; its policies
 *                                                   run as they do in a pane
 *   a 3D document (`.3d.tsx`)                       the 3D app's pane (its ribbon, the view cube's exploded view,
 *                                                   select a part to see its name)
 *   any other file                                  its editor's pane: toolbar, view, side panels
 *
 * It is the pane a person sees in the workbench for that file, without the shell around it: the editor's own toolbar,
 * readouts, view and side panel (a simulation's joints, its robots' commands, the move tool).
 *
 * When the editor has drawn it tells its parent `{ type: 'commandagi:embed-ready', file, editor }` (to the page's own
 * origin only); when it cannot draw (no WebGL, a file that does not open) it says `commandagi:embed-failed`, and the
 * parent keeps its loop. `window.commandagiEmbed.state()` is what a person's gesture changed: the camera's direction
 * (3D: the view cube's orientation) and, in a simulation, the bodies the person grabbed. `close()` ends the editor and
 * frees its WebGL context, before the parent removes the frame.
 *
 * In a frame the page is polite: the wheel scrolls the parent page, not the view, until the visitor presses in the
 * pane or tabs into it (`commandagi:embed-held`). A press itself works at once (a force drag starts on the first press). Escape, or
 * a press outside the frame, gives the wheel and the keys back to the page (`commandagi:embed-released`). With
 * `take=robot` only a press on a robot takes the pane; every other press stays the page's.
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { openMenu } from './menu.js';
import { registry, openFile, editorsFor, configureEditors } from './editors/registry.js';
import { canWrite } from './editors/save.js';
import { createPanelRegistry } from './panels.js';
import { panelRegion, panelHeader } from './regions.js';
import { listingWait } from './embed-wait.js';
import { registerBundled } from './bundled.js';
import { createAppRegistry, settingsFromJson } from './apps.js';
import { defineSettings } from '../../domain/world/settings.js';
import { GlobalDrive, ShareSource, ScopedSource } from '../../runtime/adapters/files.js';
import { parseAddress, address, resolveRef, isShipped } from '../../domain/world/addresses.js';
import { sharePath, embedScenarios, embedParentOrigin, EMBED_LOAD_MAX } from '../../domain/world/shares.js';
import { listRuns } from './runs.js';
import { readDevice, modelAddress } from '../../domain/world/models.js';
import { parseGLB } from '../../domain/world/geometry.js';
import { declaredDocument } from './editors/declared.js';
import { DESIGN_FILE } from '../../domain/world/catalogs.js';
import { openDesign } from './design-file.js';
import { l10n } from './i18n.js';
import { politeFrame } from './embed-polite.js';

const query = new URLSearchParams(location.search);
/** Whether the design at `path` of `source` holds a scene and its document makes no feature (false when it does not read). */
async function sceneOnly(source, path) {
    try {
        const o = await openDesign(path, (await source.read(path)).bytes, address(source.id, path));
        return !!o && o.features === 0 && !!o.design.scene;
    }
    catch {
        return false;
    }
}
const file = query.get('file'), wantedEditor = query.get('editor') || undefined;
/**
 * `camera=<latDeg>,<lonDeg>,<headingDeg>,<pitchDeg>,<eyeM>`: a georeferenced 3D document opens standing at this
 * viewpoint (the ride camera's `fly_to` with `jump`: no glide from the default view), so the first ground the frame
 * asks for is the view the visitor will see. The site's Matrix places send theirs (embed.client.js).
 */
const camera = (() => {
    const v = (query.get('camera') ?? '').split(',').map(Number);
    if (v.length !== 5 || !v.every(Number.isFinite))
        return null;
    const [latDeg, lonDeg, headingDeg, pitchDeg, eyeM] = v;
    return { kind: 'place', latDeg, lonDeg, headingDeg, pitchDeg, eyeM };
})();
const asked = query.get('mode') === 'edit' ? 'edit' : 'view';
// The scheme the framing page asks for (`theme=light|dark`): a site page in the light scheme asks for a light pane, so
// the frame reads as part of the page. Without it the page keeps embed.html's dark, the shell's own default.
const theme = query.get('theme');
if (theme === 'light' || theme === 'dark') {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=color-scheme]')?.setAttribute('content', theme);
}
const subject = document.querySelector('[data-embed-subject]');
const json = async url => { const r = await fetch(url); if (!r.ok)
    throw Error(l10n('workbench.ui.url-http-status', '{url}: HTTP {status}', { url, status: r.status })); return r.json(); };
let global = null;
const globalDrive = () => global ??= Promise.all([json('/fs/list/global.json'), json('/fs/list/examples.json')]).then(([index, examples]) => new GlobalDrive(index, examples.map(e => e.name), { unchanging: true }));
/** The embed share the page reads through, once its manifest is read: `{ source, manifest }` (null for what ships). */
let shared = null;
/** The refs the frame did not read because they leave the share and are not public (said under the pane). */
const outside = new Set();
/**
 * A file a ref names: in cloud://home/user-commandagi/global (public), or inside the share the page reads through. Anything else is outside
 * what its owner shared: it is not read (docs/site-hosting.md § what the frame can do, and cannot).
 */
async function readRef(addr) {
    const { drive, path } = parseAddress(addr);
    if (isShipped(addr))
        return (await globalDrive()).read(path);
    if (shared && drive === shared.source.id && await shared.source.exists(path))
        return shared.source.read(path);
    outside.add(addr);
    paintOutside();
    return null;
}
/** A definition a simulation's robot names, read as the shell's places read it (the code it declares). */
async function deviceAt(addr) {
    const f = await readRef(addr);
    return f ? readDevice(await declaredDocument(parseAddress(addr).path, f.bytes), addr) : null;
}
/** A definition's model (its GLB), as meshes: what a simulation draws its robot as. */
async function modelAt(t, { scenes = null } = {}) {
    if (!t.model?.file?.endsWith('.glb'))
        return null;
    const f = await readRef(modelAddress(t));
    return f ? parseGLB(f.bytes, { scenes }) : null;
}
const outsideNote = h('p', { class: 'embed-scenarios-note', role: 'status', hidden: true });
function paintOutside() {
    outsideNote.hidden = !outside.size;
    outsideNote.textContent = outside.size ? l10n('workbench.ui.embed-refs-outside-the-share', 'Not shown: {refs} (outside this share and not public)', { refs: [...outside].join(', ') }) : '';
}
/**
 * What an embed share's frame has loaded through it, in bytes (each answer's length). Once it passes EMBED_LOAD_MAX,
 * every further read is refused here, before it is sent.
 */
let loaded = 0;
const budgeted = async (url, opts = {}) => {
    if (loaded > EMBED_LOAD_MAX)
        throw Error(l10n('workbench.ui.embed-loaded-its-limit', 'This embed has loaded {mib} MiB, its limit: the rest is not read', { mib: EMBED_LOAD_MAX / (1024 * 1024) }));
    // Kept by the browser and asked again with its ETag (the API answers 304): a second visit reads no bytes.
    const r = await fetch(url, { ...opts, cache: 'no-cache' });
    if (opts.method !== 'HEAD')
        loaded += Number(r.headers.get('content-length')) || 0;
    return r;
};
/** The person behind this page: nobody signed in. The simulation records each of their commands with this principal. */
/**
 * The pane's docks, as the shell has them beside a pane: the panels the editor hoists (the 3D app's properties, the
 * EDA editor's inspector …) go into a left and a right dock of this page (panels.js registry, regions.js panelRegion),
 * each an icon rail over the active panel; a region with no panel takes no room. The bottom pane is left out.
 */
const registryOfDocks = createPanelRegistry();
/** `docks=none`: the view alone, its toolbar kept (a site's Matrix place shows the ground, not the 3D app's properties). */
const noDocks = query.get('docks') === 'none';
/** The Agent tab needs a signed-in person: a visitor's frame leaves it out. */
const docks = { ...registryOfDocks, contribute: (owner, panel) => noDocks || panel.id === 'agent' ? null : registryOfDocks.contribute(owner, panel) };
const picks = { left: null, right: null }, regions = {};
const PANE = { id: 'embed', owner: 'embed', focused: true };
const dockEl = region => {
    const tabs = h('div', { class: 'embed-dock-tabs', role: 'tablist' }), head = panelHeader(), body = h('div', { class: 'embed-dock-body' });
    head.classList.add('embed-dock-head');
    const el = h('aside', { class: `embed-dock embed-dock-${region}`, 'data-region': region, hidden: true }, tabs, head, body);
    const r = panelRegion(docks, region, { tabs, body, head, wanted: () => picks[region], choose: key => { picks[region] = key; }, log: () => { }, name: region });
    const fit = () => { el.hidden = docks.list(region).length === 0; };
    docks.subscribe(fit);
    regions[region] = { el, ...r, dispose: () => r.dispose() };
    return el;
};
configureEditors({ readDevice: deviceAt, readModel: modelAt, me: () => 'person:visitor', toast: () => { }, log: () => { }, panels: docks, reveal: (region, key) => { if (regions[region]) {
        picks[region] = key;
        regions[region].paint();
    } } });

const framed = parent !== window;
let editorId = wantedEditor ?? null;
/** Where the page's messages go: its own origin, or an embed share's framing site when the share names it. */
let parentOrigin = location.origin;
const tell = (type, more = {}) => { if (framed)
    parent.postMessage({ type, file, editor: editorId, ...more }, parentOrigin); };
function fail(reason) {
    if (document.documentElement.dataset.embed === 'failed')
        return;
    clearInterval(alive);
    close();
    subject.replaceChildren(h('p', { class: 'embed-failed' }, String(reason?.message ?? reason)));
    document.documentElement.dataset.embed = 'failed';
    tell('commandagi:embed-failed', { reason: String(reason?.message ?? reason) });
}
/**
 * While the pane is drawn, the page says it is alive every ALIVE_MS (`commandagi:embed-alive`): a frame whose own
 * process crashed (out of memory, a GPU driver's fault) can post nothing, so its parent knows it by the silence.
 */
const ALIVE_MS = 2000;
let alive = 0;
// The 3D view says when the GPU took its WebGL context and gave it back, and when it cannot draw at all: a context that
// did not come back in 10 s, three losses on one page, frames that keep throwing, or no context made.
subject.addEventListener('commandagi:viewer-context', e => tell('commandagi:embed-context', { state: e.detail?.state, losses: e.detail?.losses ?? 0 }));
subject.addEventListener('commandagi:viewer-failed', e => fail(l10n('workbench.ui.the-view-cannot-be-drawn-reason', 'The view cannot be drawn: {reason}', { reason: String(e.detail?.reason ?? '') })));
// The page around the frame sets the document's state of motion (`commandagi:embed-state { state }`, a name of the 3D
// document's dynamics.states or null): the 3D view's tracks pull its bodies there from where they are. Only the frame's
// own parent at its origin is heard. Each state the world enters is told back (`commandagi:embed-stated { state, states }`).
addEventListener('message', e => {
    const m = e.data;
    if (!framed || e.source !== parent || e.origin !== parentOrigin || m?.type !== 'commandagi:embed-state')
        return;
    if (m.state === null || typeof m.state === 'string')
        dispatchEvent(new CustomEvent('commandagi:viewer-state', { detail: { state: m.state } }));
});
addEventListener('commandagi:viewer-stated', e => tell('commandagi:embed-stated', { state: e.detail?.state ?? null, states: e.detail?.states ?? [] }));
/**
 * Whether the visitor has taken the pane (the wheel and the keys are its); untaken, the wheel scrolls the page around it
 * (embed-polite.js). `take=robot` (a stage's ground, under the page's words): only a press on a robot takes it.
 */
const sceneView = () => subject.querySelector('.ev-sim[data-sim]')?.__sim?.scene ?? null;
const polite = framed ? politeFrame(window, {
    tell,
    robotOnly: query.get('take') === 'robot',
    // A robot's meshes are `robot:<id>:…` (domain/world/sim-mesh.js).
    onRobot: e => { const view = sceneView(); return !!view && e.target === view.canvas && !!view.raycast(e)?.id?.startsWith('robot:'); },
    cursor: on => { const canvas = sceneView()?.canvas; if (canvas)
        canvas.style.cursor = on ? 'grab' : ''; },
    unhover: () => sceneView()?.setHover?.(null)
}) : null;
const held = () => polite?.held() ?? false;
const round = (x, k = 100) => Math.round(x * k) / k;
const grabbed = new Set();
/** The name of the part a person picked in a 3D surface (ThreeDEditor's SelectionName), shown over the frame. */
const picked = h('output', { class: 'embed-pick', 'aria-hidden': 'true' });
let opened = null;
const state = () => {
    const sim = subject.querySelector('.ev-sim[data-sim]')?.__sim;
    if (sim) {
        const view = sim.scene?.state;
        return { yaw: round(view?.yaw ?? 0), pitch: round(view?.pitch ?? 0), grabbed: [...grabbed] };
    }
    const cube = subject.querySelector('.threed-navcube-cube')?.style.transform ?? '';
    return { view: (cube.match(/-?\d+(\.\d+)?(e-?\d+)?/g) ?? []).slice(0, 12).map(n => round(Number(n))), selected: picked.textContent };
};
function close() {
    clearInterval(alive);
    const was = opened;
    opened = null;
    try {
        was?.dispose?.();
        docks.release(PANE.owner);
    }
    catch { /* the frame is going away */ }
}
window.commandagiEmbed = { file, state, close, held, editor: () => editorId };
/**
 * Ready when the editor has drawn: a simulation once its engine has stepped, a 3D surface once its scene is on the
 * canvas and its rebuilds have settled (the linked parts, such as a board in code, come in a rebuild after the first),
 * any other editor once its pane shows something to use (a control, a canvas, a text) and has held still for a moment.
 */
let settled = { badge: false, quiet: 0 }, still = { size: -1, since: 0 };
/** When the ground first met its rule (`groundDrawn`), and whether the page has aimed the camera (`camera=`). */
let groundSince = 0, aimed = false;
/** The ground's rule must hold this long: a selection refines once the coarse heights under it come. */
const GROUND_HOLD_MS = 500;
/**
 * A georeferenced 3D document's ground is drawn when the camera stands where it was asked to (`camera=`; no fly-to
 * under way), every tile of the view is drawn from its own heights with nothing loading, and every tile wears a photo
 * (terrainLayer's `data-terrain`). The photos each tile wants and the buildings come in the live view after it: waiting
 * for photos one zoom from the wanted ones held the frame until every photo had come (23 s warm, never in 240 s cold,
 * 2026-11-13), since a tile wears its ancestor's three zooms up until its own comes.
 */
const groundDrawn = (host, now) => {
    let t, r;
    try {
        t = JSON.parse(host.dataset.terrain ?? 'null');
        r = JSON.parse(host.dataset.ride ?? 'null');
    }
    catch {
        return false;
    }
    const ok = !!t && t.drawn > 0 && t.covered && t.loading === 0 && t.imagery.bare === 0
        && (!camera || (aimed && r?.mode !== 'fly_to'));
    groundSince = ok ? (groundSince || now) : 0;
    return ok && now - groundSince >= GROUND_HOLD_MS;
};
const USABLE = 'button, canvas, textarea, input, select, svg, [contenteditable], .cm-editor, [role="grid"], [role="textbox"]';
const drawn = now => {
    const sim = subject.querySelector('.ev-sim[data-sim]');
    if (sim) {
        // A view with no WebGL draws nothing worth a frame: the parent keeps its loop.
        if (sim.querySelector('canvas.scene')?.dataset.renderer === 'cpu')
            throw Error(l10n('workbench.ui.this-browser-has-no-webgl-the-view-cannot-be-drawn', 'This browser has no WebGL: the view cannot be drawn'));
        return sim.dataset.sim === 'ready' && Number(sim.dataset.step ?? 0) > 0;
    }
    const ground = subject.querySelector('[data-terrain]');
    if (ground)
        return !subject.querySelector('.threed-rebuild-badge') && groundDrawn(ground, now);
    // A viewpoint was asked: the document is georeferenced, and its ground is what is waited for.
    if (camera && subject.querySelector('.threed-root'))
        return false;
    if (subject.querySelector('.threed-root, .threed-navcube-cube')) {
        if (!subject.querySelector('.threed-navcube-cube') || !subject.querySelector('canvas'))
            return false;
        if (subject.querySelector('.threed-rebuild-badge')) {
            settled = { badge: true, quiet: 0 };
            return false;
        }
        settled.quiet ||= now;
        return now - settled.quiet > (settled.badge ? 1500 : 20000);
    }
    const host = subject.querySelector('.ev[data-editor]');
    if (!host || subject.querySelector('.embed-loading'))
        return false;
    // The editor did not mount (registry.js shows the reason and the source instead): the parent keeps its loop.
    const broke = host.querySelector(':scope > .ev-flow > .notice.error');
    if (broke)
        throw Error(broke.textContent);
    const shown = [...host.querySelectorAll(USABLE)].filter(el => el.getClientRects().length > 0).length;
    if (!shown)
        return false;
    const size = host.getElementsByTagName('*').length;
    if (size !== still.size)
        still = { size, since: now };
    return now - still.since > 600;
};
function whenDrawn() {
    const tick = now => {
        const sim = subject.querySelector('.ev-sim[data-sim]');
        if (sim?.dataset.grabbed)
            grabbed.add(sim.dataset.grabbed);
        const name = subject.querySelector('[data-selected-body]')?.textContent ?? '';
        if (picked.textContent !== name)
            picked.textContent = name;
        const mark = document.documentElement.dataset.embed;
        if (mark === 'failed')
            return;
        // The ride camera is up (it writes `data-ride`): it takes the asked viewpoint at once.
        if (camera && !aimed && subject.querySelector('[data-ride]')) {
            aimed = true;
            dispatchEvent(new CustomEvent('commandagi:viewer-camera', { detail: { mode: 'fly_to', to: camera, jump: true } }));
        }
        if (mark !== 'ready') {
            try {
                if (drawn(now)) {
                    document.documentElement.dataset.embed = 'ready';
                    tell('commandagi:embed-ready');
                    alive = setInterval(() => tell('commandagi:embed-alive'), ALIVE_MS);
                }
            }
            catch (e) {
                return fail(e);
            }
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
}

async function open() {
    if (!file)
        return fail('no file: embed.html?file=<address>[&editor=<id>][&mode=view|edit]');
    const { drive, path } = parseAddress(file);
    // An account's own file, through an embed share (`share://<token>/<path>`; docs/site-hosting.md § embedding your
    // own design), or what ships with CommandAGI.
    const token = /^share:\/\/([0-9A-Za-z]{22})$/.exec(drive)?.[1] ?? null;
    if (!token && !isShipped(file))
        return fail(l10n('workbench.ui.file-only-a-share-or-what-ships', '{file}: an embed shows a file of an embed share (share://<token>/…) or what ships with CommandAGI (cloud://home/user-commandagi/global)', { file }));
    if (token) {
        const r = await budgeted(sharePath(token));
        if (!r.ok)
            return fail(r.status === 404 ? l10n('workbench.ui.this-link-is-not-valid-it-was-revoked', 'This link is not valid: it was revoked, it expired, or it never existed') : l10n('workbench.ui.url-http-status', '{url}: HTTP {status}', { url: file, status: r.status }));
        const manifest = await r.json();
        shared = { source: new ShareSource(token, manifest, { fetchImpl: budgeted, onWait: listingWait(subject) }), manifest };
        parentOrigin = embedParentOrigin({ ancestorOrigins: [...(location.ancestorOrigins ?? [])], referrer: document.referrer, origins: manifest.embed?.origins ?? [], self: location.origin });
    }
    // What ships is listed while the apps register: one round trip of the frame's start, not two in turn.
    if (!shared)
        void globalDrive().catch(() => { });
    const apps = createAppRegistry(), index = await registerBundled({ editors: registry, apps }).catch(() => null);
    // The settings the apps and the bundled editors declare (their tools' options: eda.tools.select.grid), as the shell
    // defines them at boot (app.js): an editor reads them with their defaults, and an undeclared one throws.
    for (const [id, settings] of [...apps.list().filter(a => a.contributes?.settings).map(a => [a.id, a.contributes.settings]), ...(index?.apps ?? []).filter(m => m.kind !== 'app' && m.settings).map(m => [m.name, settingsFromJson(m.name, m.settings)])])
        try {
            defineSettings(id, settings);
        }
        catch { /* declared already */ }
    const source = shared?.source ?? await globalDrive();
    if (shared && !(await source.exists(path)))
        return fail(l10n('workbench.ui.path-is-not-in-this-share', '{path} is not in this share', { path }));
    // Signed out, nothing here may be written: an `edit` asked for opens as `view` (docs/embeds.md § modes). A share
    // never writes, so a visitor's drag runs in a simulated run of this page only.
    document.documentElement.dataset.mode = asked === 'edit' && canWrite(source) ? 'edit' : 'view';
    if (wantedEditor && !editorsFor(path).some(e => e.id === wantedEditor))
        return fail(l10n('workbench.ui.editor-does-not-open-file', '{editor} does not open {file}', { editor: wantedEditor, file }));
    // A simulation starts at once, with force drag on, and shows its pane alone (no World or Run tab: a visitor plays
    // with the scene); any other editor opens as a pane opens it.
    const state = { sim: { autorun: true, mode: 'drag', panels: false } };
    // The pane: its header row (the editor's tabs and actions beside the file's name), the editor between its docks.
    const body = h('div', { class: 'embed-pane' }, h('div', { class: 'embed-loading', role: 'status' }, h('span', { class: 'brand-logo', 'aria-hidden': 'true' })));
    // The pane's header row, as the shell draws one (app.js `header`: the same classes, the same ⋯ opening the same
    // menu, menu.js): the file's name, the editor's mark and its own header, then ⋯ with the editor's own items and
    // the frame's: full screen, open in the workbench, copy the address.
    const name = path.split('/').pop();
    const more = button(icon('more'), () => {
        const own = row.querySelector('[data-pane-menu]')?.paneMenu?.() ?? [];
        const full = !!document.fullscreenElement;
        openMenu(more, [...own, own.length ? { sep: true } : null,
            document.fullscreenEnabled ? { label: full ? l10n('workbench.ui.exit-full-screen', 'Exit full screen') : l10n('workbench.ui.full-screen', 'Full screen'), icon: full ? 'minimize' : 'maximize', run: () => void (full ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => { }) } : null,
            { label: l10n('workbench.ui.open-in-the-workbench', 'Open in the workbench'), icon: 'arrow-right', run: () => window.open(token ? `/?share=${token}` : `/?open=${encodeURIComponent(`/file?path=${address(drive, path)}`)}`, '_blank', 'noopener') },
            { label: l10n('workbench.ui.copy-address', 'Copy address'), icon: 'link', run: () => void navigator.clipboard?.writeText(file).catch(() => { }) },
        ], { align: 'end' });
    }, { class: 'quiet head-more', title: l10n('workbench.ui.pane-actions', 'Pane actions'), 'aria-label': l10n('workbench.ui.pane-actions', 'Pane actions'), 'aria-haspopup': 'menu' });
    const row = h('div', { class: 'detail-row' }, h('h1', { title: path }, name), more);
    const head = h('div', { class: 'detail-head embed-head' }, row);
    subject.replaceChildren(head, h('div', { class: 'embed-row' }, ...(noDocks ? [body] : [dockEl('left'), body, dockEl('right')])));
    // A design whose document makes no feature and holds a scene is a simulation: it opens in the simulation editor, as
    // it does in a pane (app.js openDesignFile).
    const editor = wantedEditor ?? (DESIGN_FILE.test(path) && await sceneOnly(source, path) ? 'sim' : undefined);
    opened = await openFile(body, { source, path, editor, pane: PANE, stateFor: id => state[id], onState: () => { } });
    for (const el of [opened.mark, opened.header].filter(Boolean))
        more.before(el);
    editorId = opened.editor?.id ?? editorId;
    document.documentElement.dataset.editor = editorId ?? '';
    document.body.append(picked);
    document.title = `${path.split('/').pop()} · CommandAGI`;
    whenDrawn();
    if (shared)
        void scenarioBar(path).catch(e => console.warn('[embed] the scenario buttons:', e));
}

/** The stream.json `encoding.fields` of a run's `sim` stream, or null when it has none in frames (`sim-state`). */
async function simFieldsOf(root, id) {
    for (const e of await root.list(`runs/${id}/streams`).catch(() => [])) {
        if (e.kind !== 'directory' || !e.name.startsWith('sim@'))
            continue;
        try {
            const meta = JSON.parse(new TextDecoder().decode((await root.read(`runs/${id}/streams/${e.name}/stream.json`)).bytes));
            if (meta.format === 'sim-state' && meta.encoding?.type === 'frames' && Array.isArray(meta.encoding.fields))
                return meta.encoding.fields;
        }
        catch { /* a stream.json not written yet, or not JSON: no frames to replay */ }
    }
    return null;
}

/**
 * An embed share's scenario buttons, under the pane (docs/site-hosting.md § the scenario buttons): the simulated runs
 * of the embedded world beside it, by their titles, in the share's order or by when they started. A press replays the
 * run's `sim` frames over the world and plays them; Live goes back to the visitor's own simulation.
 */
async function scenarioBar(path) {
    const simEl = await new Promise(resolve => {
        const t0 = performance.now();
        const look = () => {
            const el = subject.querySelector('.ev-sim[data-sim]');
            if (el?.__sim?.replay && document.documentElement.dataset.embed === 'ready')
                return resolve(el);
            if (document.documentElement.dataset.embed === 'failed' || performance.now() - t0 > 120000)
                return resolve(null);
            setTimeout(look, 200);
        };
        look();
    });
    const bar = h('div', { class: 'embed-scenarios toolbar', role: 'toolbar', 'aria-label': l10n('workbench.ui.scenarios', 'Scenarios'), 'data-embed-scenarios': '' }, outsideNote);
    subject.append(bar);
    if (!simEl)
        return;
    const sim = simEl.__sim, folder = path.split('/').slice(0, -1).join('/');
    const root = new ScopedSource(shared.source, folder), world = address(shared.source.id, path);
    const { runs } = await listRuns(root, { fresh: true });
    const facts = await Promise.all(runs.map(async r => {
        let of = false;
        try {
            of = !!r.of && resolveRef(address(shared.source.id, [folder, 'runs', r.id, 'run.json'].filter(Boolean).join('/')), r.of) === world;
        }
        catch { /* an `of` that does not resolve names no file */ }
        return { id: r.id, title: r.title, description: r.description, started: r.started, reality: r.reality, of, sim: of && r.reality === 'simulation' ? await simFieldsOf(root, r.id) : null };
    }));
    const { buttons, missing } = embedScenarios(facts, { declared: shared.manifest.embed?.scenarios ?? null, fields: sim.layout()?.fields ?? null });
    if (!buttons.length && !missing.length)
        return;
    const pressed = id => { for (const b of bar.querySelectorAll('[data-scenario]'))
        b.setAttribute('aria-pressed', String(b.dataset.scenario === id)); };
    const play = button(icon('pause'), () => {
        if (!sim.replaying())
            return;
        if (sim.replayPlaying())
            sim.pauseReplay();
        else
            sim.playReplay();
        paintPlay();
    }, { class: 'quiet', 'data-scenario-play': '', disabled: true });
    function paintPlay() {
        const on = !!sim.replaying() && sim.replayPlaying();
        play.disabled = !sim.replaying();
        play.replaceChildren(icon(on ? 'pause' : 'play'));
        const label = on ? l10n('workbench.ui.pause', 'Pause') : l10n('workbench.ui.play', 'Play');
        play.title = label;
        play.setAttribute('aria-label', label);
    }
    const choose = async id => {
        await sim.replay(id);
        if (id && sim.replaying() === id)
            sim.playReplay();
        pressed(sim.replaying() ?? '');
        paintPlay();
        tell('commandagi:embed-scenario', { scenario: sim.replaying() });
    };
    const live = button(l10n('workbench.ui.live', 'Live'), () => void choose(null), { 'data-scenario': '', 'aria-pressed': 'true', title: l10n('workbench.ui.your-own-simulation-drag-a-body', 'Your own simulation: drag a body; nothing is saved') });
    bar.replaceChildren(live, ...buttons.map(b => button(b.label, () => void choose(b.id), {
        'data-scenario': b.id,
        'aria-pressed': 'false',
        disabled: b.disabled,
        title: b.disabled ? l10n('workbench.ui.this-run-s-frames-have-another', 'This run\'s frames have another layout than this world has now (the world changed since it ran): it cannot be drawn here') : b.description,
    })), play, outsideNote);
    if (missing.length)
        bar.append(h('span', { class: 'embed-scenarios-note' }, l10n('workbench.ui.embed-scenarios-missing', 'Not a run of this world here: {ids}', { ids: missing.join(', ') })));
    paintPlay();
}
open().catch(fail);
