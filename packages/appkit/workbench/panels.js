/**
 * Panel registry (docs/regions.md): the tabs the focused pane adds to the left dock and the right dock. The shell's
 * own panel (details) has owner 'shell'. Other panels are owned by a file
 * (`file:<source>:<path>`) or a view (`view:<pane>`) and vanish when the owner closes. Every pane on screen
 * contributes; `focus(owners)` picks whose panels the regions list. Plain data and a subscription, no DOM: node tests it.
 *
 *   panel: { id, region: 'left' | 'right', owner, label (a string, or a function read when the tab is drawn: the locale may change), icon?, dot? (something to look at), title?, order?, render(container) → dispose? }
 *   key:   `${owner}#${id}` — two files may each contribute an 'annotations' tab without colliding.
 */
import { l10n } from './i18n.js';
export const SHELL = 'shell';
/** The shell's regions: its left and right docks (docs/regions.md; there is no other). */
export const REGIONS = ['left', 'right'];
export const panelKey = (owner, id) => `${owner}#${id}`;

export function createPanelRegistry() {
    const panels = new Map(), subs = new Set();
    /** Owners whose panels the regions show (the focused pane's view and file); null: every owner. */
    let shown = null;
    const visible = p => p.owner === SHELL || !shown || shown.has(p.owner);
    const emit = () => { for (const fn of subs) fn(); };
    return {
        /** Add or replace one panel. Replacing with an identical label/order does not notify. */
        contribute(owner, panel) {
            if (!owner || typeof owner !== 'string')
                throw Error('a panel needs an owner');
            if (!REGIONS.includes(panel.region))
                throw Error(`unknown panel region ${panel.region}`);
            if (!panel.id || typeof panel.render !== 'function')
                throw Error('a panel needs an id and a render function');
            panelIcon({ ...panel, owner });
            const key = panelKey(owner, panel.id), prev = panels.get(key);
            const next = Object.freeze(typeof panel.label === 'function' ? Object.defineProperty({ order: 100, ...panel, owner, key }, 'label', { get: panel.label, enumerable: true }) : { order: 100, ...panel, owner, key });
            panels.set(key, next);
            if (!prev || prev.label !== next.label || prev.order !== next.order || prev.region !== next.region || prev.icon !== next.icon || !!prev.dot !== !!next.dot)
                emit();
            return key;
        },
        /** Remove one panel of an owner (an app stopped offering it). */
        withdraw(owner, id) {
            if (panels.delete(panelKey(owner, id)))
                emit();
        },
        /** Remove all panels of one owner (its file or view closed). */
        release(owner) {
            let changed = false;
            for (const [key, p] of panels)
                if (p.owner === owner) {
                    panels.delete(key);
                    changed = true;
                }
            if (changed)
                emit();
        },
        /**
         * Show only these owners' panels; the shell's always show. Panes keep their contributions, so a focus change
         * swaps tabs with no re-contribution. Notifies only when a region's list changes.
         */
        focus(owners) {
            const next = new Set(owners), before = [...panels.values()].filter(visible);
            const prev = shown;
            shown = next;
            const after = [...panels.values()].filter(visible);
            if (prev === null || before.length !== after.length || before.some((p, i) => p !== after[i]))
                emit();
        },
        /** Keep only panels whose owner is open; the shell's always stay. */
        retain(open) {
            const keep = new Set([SHELL, ...open]);
            let changed = false;
            for (const [key, p] of panels)
                if (!keep.has(p.owner)) {
                    panels.delete(key);
                    changed = true;
                }
            if (changed)
                emit();
        },
        /** A region's panels in strip order: by `order`, then the shell's before contributed, then by key. */
        list(region) {
            const all = [...panels.values()].filter(p => p.region === region && visible(p)).sort((a, b) => a.order - b.order || (b.owner === SHELL) - (a.owner === SHELL) || a.key.localeCompare(b.key));
            // A pane's tab named like a shell tab replaces it (the Files home has its own "Details"). Match by the shown
            // label or by the shell tab's id, so the swap also works when the shell shows another language; the tab
            // then reads the shell's label, which follows the locale (a page's own name may be English only).
            const standsFor = q => q.owner === SHELL ? null : all.find(p => p.owner === SHELL && (q.label === p.label || String(q.label ?? '').toLowerCase() === p.id)) ?? null;
            return all.filter(p => p.owner !== SHELL || !all.some(q => standsFor(q) === p)).map(q => { const shell = standsFor(q); return shell && shell.label !== q.label ? { ...q, label: shell.label } : q; });
        },
        /** One panel by key, if a region may show it now (owner has focus, or it is the shell's). */
        get: key => { const p = panels.get(key); return p && visible(p) ? p : null; },
        subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }
    };
}
/**
 * The panel a region shows: the requested one if still contributed, else the first. `#<id>` asks for a panel by its id
 * whoever owns it: a dashboard names the tab its pane's file will contribute ("#annotations") before that file is open.
 */
export function activePanel(list, wanted) {
    const direct = list.find(p => p.key === wanted);
    if (direct)
        return direct;
    const w = String(wanted ?? '');
    if (w.startsWith('#')) {
        const byId = list.find(p => `#${p.id}` === w);
        if (byId)
            return byId;
    }
    const hashAt = w.indexOf('#');
    if (hashAt > 0) {
        const id = w.slice(hashAt + 1);
        const shellFallback = list.find(p => p.key === panelKey(SHELL, id));
        if (shellFallback)
            return shellFallback;
    }
    return list[0] ?? null;
}
/**
 * Every dock tab wears an icon (docs/regions.md § dock tab icons): a panel names its own (`icon`), else its kind's by its
 * id (an editor's `right:<tab>` / `left:<tab>`, a page's `page:<id>`). There is no fallback glyph: a panel that has
 * neither is a mistake, and `pnpm workbench:check` (scripts/checks/check-panel-icons.mjs) names the registration.
 */
export const PANEL_ICONS = {
    agent: 'bot', info: 'info', right: 'sliders', details: 'form', questions: 'question', annotations: 'pin', 'stream-facts': 'info',
    object: 'box', studio: 'studio', checks: 'checks', bom: 'receipt', drawing: 'drawing', changes: 'diff', history: 'history',
    properties: 'sliders', inspector: 'sliders', setup: 'sliders', edit: 'sliders', controls: 'sliders', 'cloud-props': 'sliders',
    outline: 'list', pages: 'doc', notes: 'comment', master: 'slides', layers: 'layers', parts: 'box', artboards: 'grid',
    libraries: 'library', library: 'library', color: 'palette', channels: 'channels', effects: 'zap', project: 'folder',
    audio: 'music', mixer: 'mixer', engrave: 'image', run: 'play', recordings: 'film', constraints: 'hand',
    voice: 'mic', notices: 'bell', credit: 'wallet', law: 'shield', engine: 'cpu', kernel: 'code',
    'cloud-ai': 'sparkles', 'cloud-docs': 'doc', 'studio-trial': 'chart', 'studio-entity': 'search',
    slides: 'slides', tools: 'apps', tree: 'network', mailbox: 'mail', company: 'briefcase',
    runs: 'history', predictions: 'brain',
    report: 'doc', channel: 'cpu', agents: 'bot',
    'cloud-files': 'folder', 'cloud-resources': 'cloud', 'cloud-providers': 'store', 'cloud-import': 'download', 'cloud-plan': 'compass',
    'studio-parameters': 'grid', 'studio-data': 'database', 'studio-compare': 'columns', 'studio-graph': 'graph'
};
const PANEL_ID = /^(right|left|page):/;
/** The glyph a panel's tab wears: its own, else its kind's (PANEL_ICONS). A panel with neither is refused, naming it. */
export function panelIcon(p) {
    const icon = p.icon ?? PANEL_ICONS[String(p.id ?? '').replace(PANEL_ID, '')];
    if (typeof icon !== 'string' || !icon)
        throw Error(`panel '${p.id}' (owner ${p.owner ?? '?'}, ${p.region ?? '?'} dock) has no icon: give it icon: '<glyph>' (docs/regions.md § dock tab icons)`);
    return icon;
}
/**
 * The tabs of one dock that wear the same glyph, as [[a, b]]: two different tabs never share one. Copies of one kind
 * (a file's tail, one per file) say so with `same` and may.
 */
export function iconConflicts(list) {
    const seen = new Map(), out = [];
    for (const p of list) {
        const g = panelIcon(p), q = seen.get(g);
        if (q && !(p.same && p.same === q.same))
            out.push([q, p]);
        else if (!q)
            seen.set(g, p);
    }
    return out;
}
/** Owner id for a file shown in a pane. */
export const fileOwner = (source, path) => `file:${source}:${path}`;
