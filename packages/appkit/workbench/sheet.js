/**
 * The shell's one sheet (docs/regions.md § sheets; docs/wave-j.md §9–11), opened by the sidebar's Search, Apps and
 * Customize. A modal on a desktop, a bottom sheet on a phone (≤ 640 px); one component, one content. Shell look:
 * hairline frame, rounded corners, paper on a deep, soft shadow, and a title bar (the title in the body face, or tabs
 * as words with the active one underlined in the accent; the close button with its tooltip). Old commandagi had the
 * same surface (`packages/appkit/ui` `Sheet`).
 *
 * One at a time: opening a sheet closes the open one. Escape, the scrim, the × and (phone) a downward drag of the grab
 * handle close it; focus returns. It is a plain element, not a <dialog>: a page in a sheet (Connections) portals
 * its modals onto <body>, and a top-layer dialog would make them inert. `render(body, sheet)` draws the content and may
 * return a dispose; `sheet.onClose(fn)` adds more (a timer, a subscription).
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';

let current = null;
const listeners = new Set();
const phone = () => matchMedia('(max-width: 640px)').matches;
const FOCUSABLE = 'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function notifySheetChange() {
    for (const fn of [...listeners])
        try {
            fn(current);
        }
        catch (e) {
            console.warn(e);
        }
}

/** Subscribe to sheet open, tab switch, and close transitions. Returns an unsubscribe function. */
export function onSheetChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

/** The open sheet: { id, tab, close(), select(tab) } | null. */
export const openSheetNow = () => current;

/**
 * Open a sheet. A second open of the same `id` moves it to `tab` and does not redraw. `title` heads a sheet with no
 * tabs; `tabs`: [{ id, label, render(body, sheet) → dispose? }], `tab` shown first; else `render(body, sheet)`.
 * `size`: 'narrow' (grows with its content) | 'wide' | 'large' | 'xl' (hold their size while the content changes:
 * Connections is large, Graph is xl). `headless` / `hideHeader`: omit the default title bar so the content renders
 * its own integrated chrome. `beforeClose()` may return `false` to veto closing; `onEscape(e)` (or a `handleEscape(e)`
 * returned by `render`) may return `true` to handle Escape before the sheet closes. Returns the sheet handle.
 */
export function openSheet({ id, title = '', tabs = null, tab = null, render = null, size = 'narrow', label = title, headless = false, hideHeader = false, beforeClose = null, onEscape = null }) {
    if (current?.id === id) {
        if (tab && tabs)
            current.select(tab);
        return current;
    }
    current?.close({ force: true });
    const was = document.activeElement;
    const cleanups = [];
    const noHeader = Boolean(headless || hideHeader);
    let disposeBody = null;
    let bodyEscape = null;
    let bodyBeforeClose = null;
    let initializing = true;
    const body = h('div', { class: 'sheet-body' });
    const head = h('div', { class: 'sheet-head' });
    const panel = h('div', { class: `sheet sheet-${size}${noHeader ? ' sheet-headless' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': label || title, 'data-sheet': id, tabindex: '-1' });
    const scrim = h('div', { class: 'sheet-scrim' }, panel);
    const grab = h('div', { class: 'sheet-grab', 'aria-hidden': 'true' }, h('span'));
    const tabButtons = new Map();
    const handle = {
        id, tab: null,
        /** Run `fn` on close (the content's timers, subscriptions). */
        onClose(fn) { cleanups.push(fn); },
        close,
        select(tabId) {
            const t = tabs?.find(x => x.id === tabId) ?? tabs?.[0];
            if (!t)
                return;
            const changed = handle.tab !== t.id;
            handle.tab = t.id;
            for (const [k, b] of tabButtons) {
                b.classList.toggle('active', k === t.id);
                b.setAttribute('aria-selected', String(k === t.id));
            }
            paint(t.render);
            if (!initializing && changed && current === handle)
                notifySheetChange();
        },
        /** Redraw the sheet's tab or body. */
        repaint() { paint(tabs ? tabs.find(x => x.id === handle.tab)?.render : render); }
    };
    function paint(draw) {
        try {
            if (typeof disposeBody === 'function')
                disposeBody();
        }
        catch (e) {
            console.warn(e);
        }
        disposeBody = null;
        bodyEscape = null;
        bodyBeforeClose = null;
        body.replaceChildren();
        body.scrollTop = 0;
        const res = draw?.(body, handle);
        if (typeof res === 'function')
            disposeBody = res;
        else if (res && typeof res === 'object') {
            if (typeof res.dispose === 'function')
                disposeBody = res.dispose;
            if (typeof res.handleEscape === 'function')
                bodyEscape = res.handleEscape;
            if (typeof res.beforeClose === 'function')
                bodyBeforeClose = res.beforeClose;
        }
    }
    if (!noHeader) {
        const closeButton = button(icon('x', 16), () => close(), { class: 'sheet-close', title: l10n('workbench.ui.close', 'Close'), 'aria-label': l10n('workbench.ui.close', 'Close') });
        if (tabs) {
            const strip = h('div', { class: 'sheet-tabs', role: 'tablist' }, tabs.map(t => {
                const b = button(t.label, () => handle.select(t.id), { class: 'sheet-tab', role: 'tab', 'data-tab': t.id });
                tabButtons.set(t.id, b);
                return b;
            }));
            head.append(strip, closeButton);
        }
        else
            head.append(h('div', { class: 'sheet-title' }, title), closeButton);
        panel.append(grab, head, body);
    }
    else {
        panel.append(grab, body);
    }
    const keydown = e => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
            // A menu, the palette or a dialog over the sheet handles its own Escape first.
            if (document.querySelector('.menu, .palette-scrim') || [...document.querySelectorAll('[role=dialog][aria-modal=true], dialog[open]')].some(d => d !== panel && !panel.contains(d)))
                return;
            if (bodyEscape?.(e) === true || onEscape?.(e) === true) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            close();
        }
        else if (e.key === 'Tab') {
            // A modal: focus stays in the sheet.
            const list = [...panel.querySelectorAll(FOCUSABLE)].filter(n => n.offsetParent !== null);
            if (!list.length)
                return;
            const first = list[0], last = list.at(-1);
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            }
            else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }
    };
    scrim.addEventListener('pointerdown', e => { if (e.target === scrim)
        close(); });
    document.addEventListener('keydown', keydown, true);
    dragToClose(grab, panel, scrim, close);
    function close(opts) {
        if (current !== handle)
            return;
        if (!opts?.force && (bodyBeforeClose?.() === false || beforeClose?.() === false))
            return;
        current = null;
        document.removeEventListener('keydown', keydown, true);
        for (const fn of [disposeBody, ...cleanups])
            try {
                if (typeof fn === 'function')
                    fn();
            }
            catch (e) {
                console.warn(e);
            }
        scrim.remove();
        document.body.classList.remove('sheet-open');
        if (was && was.isConnected && typeof was.focus === 'function')
            was.focus({ preventScroll: true });
        notifySheetChange();
    }
    current = handle;
    document.body.append(scrim);
    document.body.classList.add('sheet-open');
    if (tabs)
        handle.select(tab ?? tabs[0].id);
    else
        paint(render);
    initializing = false;
    notifySheetChange();
    // Focus the first field (Search is opened to type). On a phone only on request, so the keyboard does not cover the
    // sheet first.
    requestAnimationFrame(() => {
        if (current !== handle || !panel.isConnected)
            return;
        const field = panel.querySelector('[data-autofocus]') ?? (phone() ? null : panel.querySelector('input'));
        (field ?? panel).focus({ preventScroll: true });
    });
    return handle;
}

/** Drag the grab handle down (phone): the sheet follows; far enough or a flick closes it. */
function dragToClose(grab, panel, scrim, close) {
    let start = null;
    grab.addEventListener('pointerdown', e => {
        start = { y: e.clientY, t: performance.now(), id: e.pointerId };
        grab.setPointerCapture(e.pointerId);
        panel.style.transition = 'none';
    });
    grab.addEventListener('pointermove', e => {
        if (start?.id !== e.pointerId)
            return;
        const dy = Math.max(0, e.clientY - start.y);
        panel.style.transform = `translateY(${dy}px)`;
        scrim.style.backgroundColor = `hsl(var(--bg-0) / ${Math.max(0, .5 - dy / 800)})`;
    });
    const end = e => {
        if (start?.id !== e.pointerId)
            return;
        const dy = e.clientY - start.y, v = dy / Math.max(1, performance.now() - start.t);
        start = null;
        panel.style.transition = '';
        scrim.style.backgroundColor = '';
        if (dy > panel.offsetHeight * .3 || v > .6)
            close();
        else
            panel.style.transform = '';
    };
    grab.addEventListener('pointerup', end);
    grab.addEventListener('pointercancel', end);
}
