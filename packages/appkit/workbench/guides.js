/**
 * First-run guides (docs/regions.md § guides): a short row of callouts that point at real controls of a surface the
 * first time a person opens it. One mechanism; each guide is data in GUIDES (or added with defineGuide by an app):
 *
 *   { id, version, surface, ready?, steps: [{ at, title(), text() }] }
 *
 *   surface  a CSS selector the focused pane matches or holds (`[data-kind=world]`, `.threed-root .cagi-ribbon`)
 *   ready    a selector that must be in the pane before the guide shows (the surface has drawn its tools)
 *   at       a selector of the control a step points at: in the pane first, then anywhere (a left-dock tab). A step
 *            whose control is not on screen is left out; a step with no `at` sits over the pane.
 *
 * What a person has seen is one setting, `guides.seen` ({ id: version }), and `guides.enabled` turns every guide off
 * ("don't show me how"); both live in the settings model at the person's own level (prefs.js), never in another store.
 * A guide whose version is above the one seen shows again: bump `version` when its steps change.
 *
 * Never blocking: a callout is not modal and takes no focus; Escape, a press outside it, "skip" and "done" close it
 * (and count as seen). It waits while a dialog, menu or the palette is open. It is announced through a polite live
 * region. A browser driven by automation (navigator.webdriver) or an agent principal sees no guide unless a settings
 * level sets `guides.enabled` itself: tests that look at guides ask for them.
 */
import { h, button } from './dom.js';
import { l10n } from './i18n.js';
import { setting, settingOrigin, settingsLayer, updateSetting, ownSettingsLevel, onSettings } from './prefs.js';

/** The guides, one per surface. The text is about 80% ASD-STE100: short sentences, one word per meaning. */
export const GUIDES = [
    // The suggestions change with the folder and the account, so their step points at the whole row and says only what
    // is true of every tile. Until 2026-11-18 it pointed at the first tile and called it a design.
    { id: 'new-tab', version: 2, surface: '[data-kind=new]', ready: '.start-prompt-field', steps: [
            { at: '.start-prompt', title: () => l10n('workbench.ui.guide-new-tab-prompt-title', 'Ask an agent'), text: () => l10n('workbench.ui.guide-new-tab-prompt-text', 'Type what you want done. An agent starts a thread in this folder and does the work.') },
            { at: '.home-suggestions', title: () => l10n('workbench.ui.guide-new-tab-tiles-title', 'Start from here'), text: () => l10n('workbench.ui.guide-new-tab-tiles-text', 'Each tile is one thing you can do in this folder. Its words say what it does. One click does it.') },
            { at: '.rail-new', title: () => l10n('workbench.ui.guide-new-tab-new-title', 'Make something new'), text: () => l10n('workbench.ui.guide-new-tab-new-text', 'Use + to start a new file in this folder: a document, a design or a world. It opens at once.') },
        ] },
    { id: 'world', version: 1, surface: '[data-kind=world]', ready: '[data-world-add]', steps: [
            { at: 'canvas.scene', title: () => l10n('workbench.ui.guide-world-scene-title', 'Your world'), text: () => l10n('workbench.ui.guide-world-scene-text', 'A world places real devices as units. Drag to turn the view. Select a unit to see it in Details.') },
            { at: '[data-world-add]', title: () => l10n('workbench.ui.guide-world-library-title', 'Add from the Library'), text: () => l10n('workbench.ui.guide-world-library-text', 'This opens the Library. Drag a device into the world to place a unit.') },
            { at: '[data-world-sim-toggle], [data-world-simulate]', title: () => l10n('workbench.ui.guide-world-simulate-title', 'Simulate'), text: () => l10n('workbench.ui.guide-world-simulate-text', 'Run the world\'s simulation here. The run is recorded. Nothing goes to hardware.') },
            { at: '[data-world-sim-drag]', title: () => l10n('workbench.ui.guide-world-drag-title', 'Force drag'), text: () => l10n('workbench.ui.guide-world-drag-text', 'Turn it on, then drag a body or a robot link. A spring pulls it to the pointer.') },
            { at: '[data-world-code]', title: () => l10n('workbench.ui.guide-world-code-title', 'Open the code'), text: () => l10n('workbench.ui.guide-world-code-text', 'The world is a world.tsx file. Each edit here is written into that code.') },
        ] },
    { id: 'simulator', version: 1, surface: '[data-kind=simulator]', ready: '[data-world-add]', steps: [
            { at: 'canvas.scene', title: () => l10n('workbench.ui.guide-sim-scene-title', 'The simulator'), text: () => l10n('workbench.ui.guide-sim-scene-text', 'It shows a world while its simulation runs. The units move as their streams say.') },
            { at: '[data-world-sim-toggle], [data-world-simulate]', title: () => l10n('workbench.ui.guide-sim-run-title', 'Start a run'), text: () => l10n('workbench.ui.guide-sim-run-text', 'Start the simulation. Each start records a run with its streams.') },
            { at: '[data-world-sim-drag]', title: () => l10n('workbench.ui.guide-world-drag-title', 'Force drag'), text: () => l10n('workbench.ui.guide-world-drag-text', 'Turn it on, then drag a body or a robot link. A spring pulls it to the pointer.') },
            { at: '.dock-tab[data-dock$="#runs"]', title: () => l10n('workbench.ui.guide-sim-runs-title', 'Runs'), text: () => l10n('workbench.ui.guide-sim-runs-text', 'Live and recorded runs are here. Select a run to replay it.') },
        ] },
    { id: 'devices', version: 1, surface: '[data-kind=devices]', ready: '.devices-tile, .fab.floating', steps: [
            { at: '.devices-tile', title: () => l10n('workbench.ui.guide-devices-tile-title', 'Your devices'), text: () => l10n('workbench.ui.guide-devices-tile-text', 'Each tile is a unit of a world: an arm, a printer, a camera. Open one to see its channels.') },
            { at: '.chip', title: () => l10n('workbench.ui.guide-devices-filter-title', 'Filter by device'), text: () => l10n('workbench.ui.guide-devices-filter-text', 'Show only the units of one device definition.') },
            { at: '.fab.floating', title: () => l10n('workbench.ui.guide-devices-connect-title', 'Connect'), text: () => l10n('workbench.ui.guide-devices-connect-text', 'Connect a real device by USB, Bluetooth or the network. It stays off hardware until you give a grant.') },
        ] },
    { id: 'marketplace', version: 1, surface: '[data-kind=marketplace]', ready: '[data-tile-face], input', steps: [
            { at: 'input', title: () => l10n('workbench.ui.guide-market-search-title', 'Search the marketplace'), text: () => l10n('workbench.ui.guide-market-search-text', 'Find parts, devices and services. Use the filters for location, tag and seller.') },
            { at: '[data-tile-face]', title: () => l10n('workbench.ui.guide-market-tile-title', 'Open a listing'), text: () => l10n('workbench.ui.guide-market-tile-text', 'A listing shows its price and seller. You can buy it or add it to a design.') },
            { at: '[data-stack] > button', title: () => l10n('workbench.ui.guide-market-stack-title', 'Stacks'), text: () => l10n('workbench.ui.guide-market-stack-text', 'A stack holds the variants of one part. Open it to see each one.') },
        ] },
    { id: 'threads', version: 1, surface: '[data-kind=threads]', ready: 'input', steps: [
            { at: 'input', title: () => l10n('workbench.ui.guide-threads-title-title', 'Start a thread'), text: () => l10n('workbench.ui.guide-threads-title-text', 'A thread is a run with a conversation. Give it a title (or none) and start it.') },
            { at: 'input ~ button', title: () => l10n('workbench.ui.guide-threads-start-title', 'Agents join'), text: () => l10n('workbench.ui.guide-threads-start-text', 'Agents join the thread and work in its world. Each action is recorded with who sent it.') },
            { at: '.head-settings', title: () => l10n('workbench.ui.guide-threads-settings-title', 'Thread settings'), text: () => l10n('workbench.ui.guide-threads-settings-text', 'Choose the agent, its model and what it may control.') },
        ] },
    { id: 'settings', version: 1, surface: '[data-kind=settings]', ready: '.st', steps: [
            { at: '.dock-tab[data-dock$="#sections"]', title: () => l10n('workbench.ui.guide-settings-tab-title', 'Settings sections'), text: () => l10n('workbench.ui.guide-settings-tab-text', 'The sections are in this left tab: appearance, editors, apps, keyboard and more.') },
            { at: '.st-seg', title: () => l10n('workbench.ui.guide-settings-files-title', 'Settings are files'), text: () => l10n('workbench.ui.guide-settings-files-text', 'Each change is written to a settings.json file. The most specific level wins.') },
            { at: '[data-setting="guides.enabled"]', title: () => l10n('workbench.ui.guide-settings-guides-title', 'Guides'), text: () => l10n('workbench.ui.guide-settings-guides-text', 'Turn the guides on or off here, or show them all again.') },
        ] },
    { id: '3d', version: 1, surface: '.threed-root .cagi-ribbon', ready: '.threed-root .cagi-ribbon button', steps: [ // i18n-ignore: a selector
            { at: '.threed-root .cagi-ribbon', title: () => l10n('workbench.ui.guide-3d-ribbon-title', 'The ribbon'), text: () => l10n('workbench.ui.guide-3d-ribbon-text', 'The tools are in groups. Start a part with a sketch, then extrude it. Tools that do not fit go into the last menu.') },
            // The ribbon, not its first button: which tool is first depends on the mode and the width.
            { at: '.threed-root .cagi-ribbon', title: () => l10n('workbench.ui.guide-3d-sketch-title', 'Sketch first'), text: () => l10n('workbench.ui.guide-3d-sketch-text', 'Select a plane, then draw lines and circles. Each feature is written into the .3d.tsx code.') }, // i18n-ignore: a selector
            { at: '.viewport-host canvas', title: () => l10n('workbench.ui.guide-3d-view-title', 'The model'), text: () => l10n('workbench.ui.guide-3d-view-text', 'Drag to turn the view. Select a face or an edge to change it.') }, // i18n-ignore: a selector
        ] },
];
/** An app adds a guide for its own surface (bundled apps call it once when they load). */
export function defineGuide(guide) {
    if (!guide?.id || !Array.isArray(guide.steps) || !guide.steps.length || !guide.surface)
        throw Error(`a guide needs an id, a surface and steps: ${guide?.id}`); // i18n-ignore: a developer's error
    const at = GUIDES.findIndex(g => g.id === guide.id);
    if (at >= 0)
        GUIDES[at] = { version: 1, ...guide };
    else
        GUIDES.push({ version: 1, ...guide });
}

const shown = e => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
const firstShown = (root, selector) => { try {
    return [...root.querySelectorAll(selector)].find(shown) ?? null;
}
catch {
    return null;
} };
const phone = () => matchMedia('(max-width: 640px)').matches;
const SETTLE_MS = 1000;
let settling = null, ctx = { agent: () => false }, current = null, layer = null, live = null, timer = 0, dismissedNow = new Set();

/** Whether guides show for this person, here: never for an agent, nor under automation unless a level asks. */
export function guidesOn() {
    if (ctx.agent())
        return false;
    if (!setting('guides.enabled'))
        return false;
    return !(globalThis.navigator?.webdriver && settingOrigin('guides.enabled') === 'default');
}
/** The level a guide's choices are written to: the person's own, else the most specific writable one. */
const ownLevel = ownSettingsLevel;
async function write(key, value) {
    try {
        await updateSetting(ownLevel(), key, value);
    }
    catch (e) {
        console.warn('guides', e);
    }
}
function markSeen(guide) {
    dismissedNow.add(guide.id);
    const level = ownLevel(), own = settingsLayer(level)['guides.seen'];
    void write('guides.seen', { ...(own && typeof own === 'object' ? own : {}), [guide.id]: guide.version });
}
/** Settings › appearance: "show the guides again" (every guide unseen, guides on). */
export async function showGuidesAgain() {
    dismissedNow.clear();
    await write('guides.seen', Object.fromEntries(GUIDES.map(g => [g.id, 0])));
    await write('guides.enabled', true);
    schedule();
}
export async function setGuidesEnabled(on) {
    if (on)
        dismissedNow.clear();
    else
        close(false);
    await write('guides.enabled', !!on);
    schedule();
}

/** The pane a person works in now: the focused pane of the tab in front (a tab of one pane has no focus mark). */
function focusedPane() {
    const panes = [...document.querySelectorAll('section.detail.pane')].filter(shown);
    return panes.find(p => p.classList.contains('focused')) ?? (panes.length === 1 ? panes[0] : null);
}
const busy = () => [...document.querySelectorAll('dialog[open], .menu, .palette')].some(shown);
const matches = (pane, selector) => { try {
    return pane.matches(selector) || !!pane.querySelector(selector);
}
catch {
    return false;
} };
const anchorOf = (pane, step) => step.at ? firstShown(pane, step.at) ?? firstShown(document, step.at) : null;

function check() {
    timer = 0;
    if (pageGone)
        return;
    if (!guidesOn())
        return close(false);
    const pane = focusedPane();
    if (current) {
        // The surface went away (another tab, another file): the guide waits for it, unseen.
        // A render draws the pane anew: it is the same pane while its id is.
        if (!pane || pane.dataset.pane !== current.pane.dataset.pane || !matches(pane, current.guide.surface))
            return close(false);
        current.pane = pane;
        return place();
    }
    if (!pane || busy())
        return;
    const seen = setting('guides.seen') ?? {};
    for (const guide of GUIDES) {
        if (dismissedNow.has(guide.id) || (seen[guide.id] ?? 0) >= guide.version || !matches(pane, guide.surface))
            continue;
        if (guide.ready && !firstShown(pane, guide.ready))
            return;
        const steps = guide.steps.filter(s => !s.at || anchorOf(pane, s));
        if (!steps.length)
            return;
        // A surface draws its tools over several renders (a world's simulate tool comes with its physics scene): the
        // guide opens once the controls it can point at have held for a second.
        const key = `${guide.id}:${pane.dataset.pane}:${steps.length}`;
        if (settling?.key !== key)
            settling = { key, since: Date.now() };
        if (Date.now() - settling.since < SETTLE_MS) {
            clearTimeout(timer);
            timer = setTimeout(check, SETTLE_MS / 2);
            return;
        }
        settling = null;
        return open(guide, steps, pane);
    }
}
// A page that is closing runs no more checks: a timer that fires after it finds no document (as app.js's pageGone).
let pageGone = false;
function schedule() { if (!timer && !pageGone)
    timer = setTimeout(check, 250); }

function open(guide, steps, pane) {
    current = { guide, steps, pane, index: 0 };
    layer.hidden = false;
    draw();
}
/** Close the callout; `seen`: the person closed it (done, skip, Escape, a press outside), so it does not come back. */
function close(seen) {
    if (!current)
        return;
    const { guide } = current;
    current = null;
    layer.hidden = true;
    layer.querySelector('.guide')?.remove();
    document.documentElement.removeAttribute('data-guide');
    if (seen)
        markSeen(guide);
}
function draw() {
    const { guide, steps, index } = current, step = steps[index], last = index === steps.length - 1;
    const title = step.title(), text = step.text();
    const card = h('div', { class: 'guide', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'guide-title', 'aria-describedby': 'guide-text', 'data-guide': guide.id, 'data-step': String(index) }, h('div', { class: 'guide-arrow', 'aria-hidden': 'true' }), h('h2', { class: 'guide-title', id: 'guide-title' }, title), h('p', { class: 'guide-text', id: 'guide-text' }, text), h('div', { class: 'guide-foot' }, steps.length > 1 ? h('span', { class: 'guide-dots', role: 'img', 'aria-label': l10n('workbench.ui.guide-step-n-of-m', 'Step {n} of {m}', { n: index + 1, m: steps.length }) }, steps.map((_, i) => h('span', { class: 'guide-dot' + (i === index ? ' on' : '') }))) : h('span'), h('span', { class: 'guide-grow' }), last ? null : button(l10n('workbench.ui.guide-skip', 'Skip this guide'), () => close(true), { class: 'quiet guide-skip' }), button(last ? l10n('workbench.ui.guide-done', 'Done') : l10n('workbench.ui.guide-next', 'Next'), () => { if (last)
        close(true);
    else
        advance(); }, { class: 'primary guide-next' })), button(l10n('workbench.ui.guide-off', 'Don\'t show me how'), () => void setGuidesEnabled(false), { class: 'quiet guide-off', title: l10n('workbench.ui.guide-off-title', 'Turn every guide off (settings › appearance turns them on again)') }));
    layer.querySelector('.guide')?.remove();
    layer.append(card);
    document.documentElement.dataset.guide = `${guide.id}:${index}`;
    // Polite: said after what the person is doing now, never in place of it.
    live.textContent = `${title}. ${text}`;
    place();
}
/**
 * The next step. A surface may have drawn more controls since the guide opened (a world's simulate tool comes with its
 * physics scene): the steps are read again, and the walk goes on after the step just shown.
 */
function advance() {
    const { guide, steps, index, pane } = current, now = guide.steps.filter(s => !s.at || anchorOf(pane, s) || s === steps[index]);
    const at = now.indexOf(steps[index]);
    current.steps = now;
    current.index = at + 1;
    if (current.index >= now.length)
        return close(true);
    draw();
}
/** Put the callout beside its control (below, else above, else beside it), on screen; on a phone, a sheet at the foot. */
function place() {
    const card = layer.querySelector('.guide'), ring = layer.querySelector('.guide-ring');
    if (!card || !current)
        return;
    const step = current.steps[current.index], target = anchorOf(current.pane, step), sheet = phone();
    card.classList.toggle('guide-sheet', sheet);
    const r = target?.getBoundingClientRect();
    ring.hidden = !r;
    // The ring follows the target's own shape: a pill's ring is a pill (its corner radius plus the ring's 3 px offset).
    if (r) {
        const radius = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0;
        Object.assign(ring.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px`, borderRadius: radius ? `${Math.min(radius, (r.height + 6) / 2) + 3}px` : '' });
    }
    const arrow = card.querySelector('.guide-arrow');
    if (sheet) {
        Object.assign(card.style, { left: '', top: '' });
        arrow.hidden = true;
        return;
    }
    const W = innerWidth, H = innerHeight, gap = 12, m = 8, cw = card.offsetWidth, ch = card.offsetHeight;
    const box = r ?? current.pane.getBoundingClientRect();
    let side, x, y;
    if (!r) {
        side = 'none';
        x = box.left + (box.width - cw) / 2;
        y = box.top + (box.height - ch) / 2;
    }
    else if (r.height > H * 0.45 && r.width > cw + 2 * m) {
        // A control as big as the pane (a 3D view): the callout sits inside it, near its top.
        side = 'inside';
        x = r.left + (r.width - cw) / 2;
        y = r.top + 48;
    }
    else if (r.bottom + gap + ch <= H - m)
        side = 'below', y = r.bottom + gap, x = r.left + r.width / 2 - cw / 2;
    else if (r.top - gap - ch >= m)
        side = 'above', y = r.top - gap - ch, x = r.left + r.width / 2 - cw / 2;
    else if (r.right + gap + cw <= W - m)
        side = 'right', x = r.right + gap, y = r.top + r.height / 2 - ch / 2;
    else
        side = 'left', x = r.left - gap - cw, y = r.top + r.height / 2 - ch / 2;
    x = Math.max(m, Math.min(W - cw - m, x));
    y = Math.max(m, Math.min(H - ch - m, y));
    Object.assign(card.style, { left: `${x}px`, top: `${y}px` });
    card.dataset.side = side;
    arrow.hidden = side === 'none' || side === 'inside';
    if (r && (side === 'below' || side === 'above'))
        Object.assign(arrow.style, { left: `${Math.max(12, Math.min(cw - 12, r.left + r.width / 2 - x))}px`, top: '' });
    else if (r)
        Object.assign(arrow.style, { top: `${Math.max(12, Math.min(ch - 12, r.top + r.height / 2 - y))}px`, left: '' });
}

let styles = false;
function ensureStyles() {
    const href = new URL('./guides.css', import.meta.url).href;
    if (styles || [...document.querySelectorAll('link[rel=stylesheet]')].some(l => l.href === href))
        return;
    styles = true;
    document.head.append(h('link', { rel: 'stylesheet', href }));
}
/**
 * Start watching for surfaces. `agent()`: whether the page acts for an agent principal (no guide then). Idempotent.
 */
export function startGuides({ agent = () => false } = {}) {
    ctx = { agent };
    if (layer)
        return;
    ensureStyles();
    layer = h('div', { class: 'guide-layer', hidden: true }, h('div', { class: 'guide-ring', 'aria-hidden': 'true', hidden: true }));
    live = h('div', { class: 'guide-live', 'aria-live': 'polite', role: 'status' });
    // The live region stays in the page while no callout shows: a region added together with its text is often not read.
    document.body.append(layer, live);
    new MutationObserver(records => { if (records.some(r => !layer.contains(r.target) && !live.contains(r.target)))
        schedule(); }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'data-kind'] });
    onSettings(schedule);
    addEventListener('pagehide', e => { pageGone = !e.persisted; if (pageGone) { clearTimeout(timer); timer = 0; } });
    addEventListener('pageshow', () => { pageGone = false; schedule(); });
    addEventListener('resize', () => current && place());
    addEventListener('scroll', () => current && place(), true);
    addEventListener('keydown', e => { if (current && e.key === 'Escape')
        close(true); }, true);
    addEventListener('pointerdown', e => { if (current && !layer.contains(e.target))
        close(true); }, true);
    schedule();
}
