/**
 * Pins and recents in the navigation sidebar (navbar.js): "my state" (core/view.js layer c), per project, in this
 * browser only, never in a project file. List logic is in core/pins.js; this module keeps it in localStorage and draws
 * the rows. Through configureNav the shell supplies how to open, label and check a ref, and its menu helper.
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { normalizeNavState, addPin, removePin, movePin, prunePins, isPinned, recordOpen, recentList, pinKey, validRef } from '../../domain/world/pins.js';
import { l10n } from './i18n.js';
const shell = {
    /** open(ref, { split }): a new tab (or the tab that shows it); `split` opens it beside the focused pane. */
    open: (ref, opts) => { },
    label: ref => ref.path,
    /** true / false / undefined (not known yet) */
    exists: ref => undefined,
    contextMenu: (el, items) => { },
    rerender: () => { }
};
let key = null, state = normalizeNavState(null);
const load = k => { try {
    return normalizeNavState(JSON.parse(localStorage.getItem(k) || 'null'));
}
catch {
    return normalizeNavState(null);
} };
function save() { if (key)
    try {
        localStorage.setItem(key, JSON.stringify(state));
    }
    catch { } }
/** Once a project is open: `projectKey` names it in this browser (a folder path, or a browser project's id). */
export function configureNav(projectKey, services) {
    Object.assign(shell, services);
    key = 'commandagi-nav:' + projectKey;
    state = load(key);
    return state;
}
/** True the first time this browser opens the project: the project's suggested view may seed the panes, once. */
export function firstOpen() { if (state.seeded)
    return false; state = { ...state, seeded: true }; save(); return true; }
export const pinned = ref => isPinned(state.pins, ref);
export function togglePin(ref) {
    state = { ...state, pins: pinned(ref) ? removePin(state.pins, pinKey(ref)) : addPin(state.pins, ref) };
    save();
    shell.rerender();
}
export function movePinned(ref, delta) { state = { ...state, pins: movePin(state.pins, pinKey(ref), delta) }; save(); shell.rerender(); }
/**
 * Note an open (for recents). Does not redraw: the open itself does. `projectKey`: the drive the ref is of, when it
 * is not the one the navigation shows now (a file of another drive opened from this one: an account's first thread,
 * started from a guest's home). It is noted in that drive's own list, which the navigation shows once the file has
 * the focus.
 */
export function noteOpen(ref, t = Date.now(), projectKey = null) {
    if (!validRef(ref))
        return;
    const k = projectKey === null ? key : 'commandagi-nav:' + projectKey;
    if (k === key) {
        state = { ...state, opened: recordOpen(state.opened, ref, t) };
        return void save();
    }
    const other = load(k);
    try {
        localStorage.setItem(k, JSON.stringify({ ...other, opened: recordOpen(other.opened, ref, t) }));
    }
    catch { }
}
/** Drop pins the shell knows to be gone (unknown ones stay). `exists` may be async per ref. */
export async function prune(exists = shell.exists) {
    const refs = state.pins.slots.filter(s => s.ref).map(s => s.ref), known = new Map();
    await Promise.all(refs.map(async r => known.set(pinKey(r), await Promise.resolve(exists(r)).catch(() => undefined))));
    const next = prunePins(state.pins, r => known.get(pinKey(r)));
    if (next.slots.length !== state.pins.slots.length) {
        state = { ...state, pins: next, opened: state.opened.filter(o => known.get(pinKey(o.ref)) !== false) };
        save();
        shell.rerender();
    }
}
/** "pin to sidebar" / "remove from sidebar" for any context menu. */
export function pinMenuItems(ref) {
    if (!validRef(ref))
        return [];
    return [pinned(ref) ? { label: l10n('workbench.ui.remove-from-sidebar', 'Remove from sidebar'), glyph: '−', run: () => togglePin(ref) } : { label: l10n('workbench.ui.pin-to-sidebar', 'Pin to sidebar'), glyph: '+', run: () => togglePin(ref) }];
}
/** The files' tree's indent: one small step per folder level, from the row's own 8px padding. */
export const NAV_STEP = 10;
/**
 * The left dock's one row (`nav-item`): an 18px glyph and a label, after old commandagi's sidebar rows. The nav's
 * pins, recents and organizations and the files' tree all draw it, so they share one font, height, hover and
 * selected state. `depth` indents a tree row by NAV_STEP per level; `trail` goes at the row's end.
 */
export function navRow(glyph, label, onClick, { depth = 0, trail = null, class: cls = '', ...attrs } = {}) {
    return button([h('span', { class: 'nav-glyph' }, glyph), h('span', { class: 'dock-tab-label' }, label), trail ? h('span', { class: 'nav-trail' }, trail) : null].filter(Boolean), onClick, { class: ['nav-item', cls].filter(Boolean).join(' '), ...(depth ? { style: { paddingInlineStart: `${8 + depth * NAV_STEP}px` } } : {}), ...attrs });
}
/** Mod+click (⌘ on a Mac, Ctrl elsewhere) opens beside, in a split, as Mod+Enter does in quick open. */
export const splitClick = e => !!(e && (e.metaKey || e.ctrlKey));
const KIND_ICON = { world: 'box', unit: 'cpu', run: 'play', file: 'file' };
const kindName = kind => ({ world: l10n('workbench.ui.kind-world', 'World'), unit: l10n('workbench.ui.kind-unit', 'Unit'), run: l10n('workbench.ui.kind-run', 'Run'), file: l10n('workbench.ui.kind-file', 'File') })[kind] ?? kind;
/**
 * One row for a ref, as old commandagi drew sidebar rows: the kind's glyph and the title only. A pinned row has a
 * remove (×) on hover (always on touch); its menu moves it. `selected(ref)` marks what the focused pane shows; `data-ref`
 * lets the sidebar re-mark the row on focus change without redrawing it.
 */
function row(ref, { pinnedRow, selected }) {
    const title = shell.label(ref);
    const b = navRow(icon(KIND_ICON[ref.kind], 18), title, e => shell.open(ref, { split: splitClick(e) }), { class: [pinnedRow ? 'pin-row' : '', selected?.(ref) ? 'selected' : ''].filter(Boolean).join(' '), title: `${kindName(ref.kind)} · ${ref.path}`, 'data-ref': pinKey(ref) });
    const files = ref.kind === 'file' || ref.kind === 'run';
    shell.contextMenu(b, [{ head: ref.kind + ' · ' + ref.path }, { label: l10n('workbench.ui.open', 'Open'), glyph: '', run: () => shell.open(ref) }, ...(files ? [{ label: l10n('workbench.ui.open-in-split', 'Open in split'), icon: 'columns', run: () => shell.open(ref, { split: true }) }] : []), ...pinMenuItems(ref), ...(pinnedRow ? [{ label: l10n('workbench.ui.move-up', 'Move up'), glyph: '↑', run: () => movePinned(ref, -1) }, { label: l10n('workbench.ui.move-down', 'Move down'), glyph: '↓', run: () => movePinned(ref, 1) }] : [])]);
    if (!pinnedRow)
        return b;
    const remove = button(icon('x', 14), e => { e.stopPropagation(); togglePin(ref); }, { class: 'nav-remove quiet', title: l10n('workbench.ui.remove-from-sidebar', 'Remove from sidebar'), 'aria-label': l10n('workbench.ui.remove-title-from-sidebar', 'Remove {title} from sidebar', { title }) });
    return h('div', { class: 'nav-pin' }, b, remove);
}
/**
 * The primary rows in slot order: fixed anchors drawn by `anchor(key)` (null: nothing for it here) and pinned refs
 * where the person put them.
 */
export function slotRows(anchor, opts = {}) { return state.pins.slots.map(s => s.anchor ? anchor(s.anchor) : row(s.ref, { ...opts, pinnedRow: true })).filter(Boolean); }
/** What was opened lately, newest first (pins excluded), up to `n` rows. */
export function recentRows(n = 5, opts = {}) { return recentList(state.opened, state.pins, n).map(ref => row(ref, { ...opts, pinnedRow: false })); }
