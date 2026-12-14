/**
 * Shell regions, DOM half (docs/regions.md; pure rules in core/regions.js, panel registry in client/panels.js): the
 * drag-to-collapse gesture of every dock splitter, the per-region error boundary, a region's tabs and body, the
 * read-only stream tail panel, and cinema claims.
 */
import { h, button } from './dom.js';
import { startDockDrag, moveDockDrag, noCinema, claimCinema, setCinema, settleCinema, cinemaCapable } from '../../domain/world/regions.js';
import { activePanel, panelIcon, iconConflicts } from './panels.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';

/**
 * Wire a splitter to a dock. `sign`: +1 when a drag right grows the dock, -1 when left does. `get()` → { size,
 * collapsed }; `set(state)` commits a frame; `onFrame()` refits; `onEnd(state, collapsedChanged)` runs once on release.
 * Escape or pointercancel restores the pre-drag state.
 */
export function dockDrag(el, { geo, sign, get, set, onFrame = () => { }, onEnd = () => { } }) {
    el.addEventListener('pointerdown', e => {
        if (e.button !== 0)
            return;
        e.preventDefault();
        el.setPointerCapture?.(e.pointerId);
        el.classList.add('dragging');
        const start = get(), x0 = e.clientX;
        let drag = startDockDrag(start, geo), state = start;
        // Right to left (ar) mirrors the regions, so a drag along x grows the other way.
        const flip = document.documentElement.dir === 'rtl' ? -1 : 1;
        const move = ev => { drag = moveDockDrag(drag, sign * flip * (ev.clientX - x0), geo); state = drag.state; set(state); onFrame(state); };
        const finish = commit => ev => {
            if (ev.type === 'keydown' && ev.key !== 'Escape')
                return;
            el.classList.remove('dragging');
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', cancel);
            removeEventListener('keydown', cancel, true);
            if (!commit) {
                state = start;
                set(start);
                onFrame(start);
            }
            onEnd(state, !!state.collapsed !== !!start.collapsed);
        };
        const up = finish(true), cancel = finish(false);
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', cancel);
        addEventListener('keydown', cancel, true);
    });
}

/**
 * Error boundary for one region. A throw or rejection from `fn(el)` replaces only this region's content with one line
 * and a retry button, in plain words; the detail goes to `log(detail, true)` (the events log), never into the line. Returns `fn`'s result, or undefined on a
 * throw.
 */
export function guard(region, el, fn, log = () => { }) {
    const fail = e => {
        log(l10n('workbench.ui.region-failed-value', '{region} failed: {value}', { region, value: e?.stack ?? e }), true);
        console.error(e);
        el.replaceChildren(h('div', { class: 'region-error', role: 'alert' }, h('span', { class: 'region-error-text' }, l10n('workbench.ui.region-could-not-load', '{region} could not load.', { region })), button(l10n('workbench.ui.retry', 'Retry'), () => { el.replaceChildren(); run(); }, { class: 'quiet region-retry', title: l10n('workbench.ui.render-region-again', 'Render {region} again', { region }) })));
    };
    const run = () => {
        let result;
        try {
            result = fn(el);
        }
        catch (e) {
            fail(e);
            return undefined;
        }
        if (result && typeof result.then === 'function')
            return result.catch(e => { fail(e); return undefined; });
        return result;
    };
    return run();
}

/**
 * The one header of an open dock panel (owner 2026-11-07; docs/regions.md § the panel header): the tab's name in a row
 * as high as a pane's header, at the top of every left and right panel. A panel draws no title of its own under it.
 */
export function panelHeader() {
    return h('header', { class: 'panel-header' }, h('h2', { class: 'panel-header-title' }), h('div', { class: 'panel-header-actions', hidden: true }));
}
/**
 * A panel header and a pane header have no rule until what is under them scrolls (owner 2026-11-23: soft headers; a
 * line only where content passes under it or tools live). One capturing listener on `root` marks the header `scrolled`
 * while the scroller that starts at its bottom edge is off its top; a scroller deeper in the body is not its concern.
 * Returns the function that removes the listener.
 */
export function scrollEdges(root) {
    const on = e => {
        const t = e.target;
        if (!t?.closest)
            return;
        const host = t.closest('.dock, .detail');
        const head = host?.querySelector(':scope > .panel-header, :scope > .detail-head');
        const box = head?.getBoundingClientRect();
        if (!head || !box?.height || head.contains(t))
            return;
        const tTop = t.getBoundingClientRect().top;
        const hostTop = host.getBoundingClientRect().top;
        // Support both in-flow headers (scroller starts at head bottom) and floating/feathered overlay headers (scroller starts at pane/dock top).
        if (Math.abs(tTop - box.bottom) > 2 && Math.abs(tTop - hostTop) > 2)
            return;
        head.classList.toggle('scrolled', t.scrollTop > 0);
    };
    root.addEventListener('scroll', on, { capture: true, passive: true });
    return () => root.removeEventListener('scroll', on, { capture: true });
}
/**
 * Pure start-truncation layout for single-row header breadcrumbs:
 * - Always keeps the last item (current folder) visible.
 * - Packs ancestor segments from right to left while they fit within `availableWidth`.
 * - If leading items were dropped AND `…` + separator + visible items fit, sets `showEllipsis: true`.
 * - If not even `…` + separator + last item fits, shows ONLY the last item (`showEllipsis: false`).
 */
export function fitStartTruncatedCrumbs(widths, availableWidth, { sepWidth = 0, ellipsisWidth = 0, gap = 0 } = {}) {
    const n = Array.isArray(widths) ? widths.length : 0;
    if (n === 0)
        return { startIndex: 0, visibleIndices: [], hiddenIndices: [], showEllipsis: false };
    const clean = widths.map(w => Math.max(0, Number(w) || 0));
    if (n === 1)
        return { startIndex: 0, visibleIndices: [0], hiddenIndices: [], showEllipsis: false };
    const limit = typeof availableWidth === 'number' && !Number.isNaN(availableWidth) ? availableWidth : 0;
    const step = Math.max(0, Number(sepWidth) || 0) + 2 * Math.max(0, Number(gap) || 0);
    const ell = Math.max(0, Number(ellipsisWidth) || 0);
    let totalAll = (n - 1) * step;
    for (let i = 0; i < n; i++)
        totalAll += clean[i];
    if (totalAll <= limit)
        return { startIndex: 0, visibleIndices: clean.map((_, i) => i), hiddenIndices: [], showEllipsis: false };
    // Must drop from the start; check whether `…` + separator + last item fits.
    let used = ell + step + clean[n - 1];
    if (used > limit)
        return { startIndex: n - 1, visibleIndices: [n - 1], hiddenIndices: Array.from({ length: n - 1 }, (_, i) => i), showEllipsis: false };
    let startIndex = n - 1;
    for (let i = n - 2; i >= 1; i--) {
        if (used + step + clean[i] > limit)
            break;
        used += step + clean[i];
        startIndex = i;
    }
    return {
        startIndex,
        visibleIndices: Array.from({ length: n - startIndex }, (_, k) => startIndex + k),
        hiddenIndices: Array.from({ length: startIndex }, (_, k) => k),
        showEllipsis: true,
    };
}
/**
 * Interactive single-row breadcrumb strip for a panel header, truncated from the start via `fitStartTruncatedCrumbs`
 * and kept in sync with the header's width through a `ResizeObserver`. Clicking `…` opens a menu of the hidden ancestor
 * folders (or steps to the nearest hidden parent if no menu opener was supplied).
 */
export function createHeaderBreadcrumbs(crumbs, { fullTitle = '', ariaLabel = '', onNavigate = () => { }, openMenu = null, overflowLabel = l10n('workbench.ui.more', 'More') } = {}) {
    const list = Array.isArray(crumbs) ? crumbs : [];
    let currentStartIndex = 0;
    const ellipsisBtn = button('…', () => {
        const hidden = list.slice(0, currentStartIndex);
        if (!hidden.length)
            return;
        if (typeof openMenu === 'function')
            openMenu(ellipsisBtn, hidden.map(c => ({ label: c.name, icon: 'folder', title: c.title ?? c.name, run: () => onNavigate(c.path) })), { class: 'nav-menu' });
        else
            onNavigate(hidden[hidden.length - 1].path);
    }, { class: 'quiet crumb-overflow', hidden: true, 'aria-label': overflowLabel, 'aria-haspopup': typeof openMenu === 'function' ? 'menu' : null });
    const ellipsisSep = h('span', { class: 'crumb-sep crumb-overflow-sep', 'aria-hidden': 'true', hidden: true }, '/');
    const btns = [], seps = [], children = list.length > 1 ? [ellipsisBtn, ellipsisSep] : [];
    for (let i = 0; i < list.length; i++) {
        const c = list[i], last = i === list.length - 1;
        if (i > 0) {
            const sep = h('span', { class: 'crumb-sep', 'aria-hidden': 'true' }, '/');
            seps.push(sep);
            children.push(sep);
        }
        const b = button(h('span', { class: 'crumb-label' }, c.name), () => onNavigate(c.path), { class: 'quiet crumb', disabled: last, 'aria-current': last ? 'location' : null, title: c.title ?? c.name });
        btns.push(b);
        children.push(b);
    }
    const container = h('div', { class: 'explorer-crumbs', title: fullTitle || null, 'aria-label': ariaLabel || fullTitle || null }, ...children);
    const measure = el => Math.ceil(Math.max(el.getBoundingClientRect?.().width ?? 0, el.offsetWidth ?? 0, el.scrollWidth ?? 0));
    let measured = null;
    const readMetrics = () => {
        if (measured)
            return measured;
        container.dataset.measuring = 'true';
        ellipsisBtn.hidden = false;
        ellipsisSep.hidden = false;
        for (const b of btns)
            b.hidden = false;
        for (const s of seps)
            s.hidden = false;
        const widths = btns.map(measure);
        const sepWidth = seps[0] ? measure(seps[0]) : measure(ellipsisSep);
        const ellipsisWidth = measure(ellipsisBtn);
        const cs = typeof getComputedStyle === 'function' ? getComputedStyle(container) : null;
        const gap = parseFloat(cs?.columnGap || cs?.gap || '0') || 0;
        delete container.dataset.measuring;
        const next = { widths, sepWidth, ellipsisWidth, gap };
        if (widths.some(w => w > 0))
            measured = next;
        return next;
    };
    const refit = () => {
        const available = container.clientWidth || container.getBoundingClientRect?.().width || 0;
        if (list.length <= 1 || available <= 0) {
            currentStartIndex = 0;
            ellipsisBtn.hidden = true;
            ellipsisSep.hidden = true;
            for (const b of btns)
                b.hidden = false;
            for (const s of seps)
                s.hidden = false;
            container.dataset.truncated = 'none';
            container.dataset.visibleCount = String(list.length);
            return { startIndex: 0, visibleIndices: list.map((_, i) => i), hiddenIndices: [], showEllipsis: false };
        }
        const m = readMetrics();
        const fit = fitStartTruncatedCrumbs(m.widths, available, m);
        currentStartIndex = fit.startIndex;
        ellipsisBtn.hidden = !fit.showEllipsis;
        ellipsisSep.hidden = !fit.showEllipsis;
        if (fit.showEllipsis)
            ellipsisBtn.title = list.slice(0, fit.startIndex).map(c => c.name).join(' / ');
        else
            ellipsisBtn.removeAttribute('title');
        for (let i = 0; i < btns.length; i++) {
            btns[i].hidden = i < fit.startIndex;
            if (i > 0)
                seps[i - 1].hidden = !(i > fit.startIndex);
        }
        container.dataset.truncated = fit.hiddenIndices.length ? (fit.showEllipsis ? 'ellipsis' : 'last-only') : 'none';
        container.dataset.visibleCount = String(fit.visibleIndices.length);
        return fit;
    };
    container._refit = refit;
    if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => refit());
        ro.observe(container);
        container._dispose = () => ro.disconnect();
    }
    refit();
    return container;
}
/**
 * Release any custom title disposer (such as a breadcrumb `ResizeObserver`) attached to a panel header.
 */
export function disposePanelHeader(header) {
    const title = header?.querySelector?.('.panel-header-title');
    if (title?._disposeTitle) {
        title._disposeTitle();
        title._disposeTitle = null;
    }
}
/**
 * The header's name (a plain string or a custom DOM node such as header breadcrumbs), and the panel's own buttons at its
 * right (`actions`: [{ id, icon, label, title?, class?, run(e, button), pressed? (bool or () → bool) }], left to right).
 * The buttons are made again only when another list is given; after a press each button's pressed state is read again.
 */
export function setPanelHeader(header, content, actions = []) {
    const title = header.querySelector('.panel-header-title');
    const isNode = typeof content === 'object' && content !== null && 'nodeType' in content;
    let mountedNode = null;
    if (isNode) {
        if (title.firstChild !== content || title.childNodes.length !== 1) {
            disposePanelHeader(header);
            title._disposeTitle = typeof content._dispose === 'function' ? content._dispose : null;
            title.classList.add('has-custom');
            title.replaceChildren(content);
            // Another panel or folder is under the header now, at its top.
            header.classList.remove('scrolled');
            mountedNode = content;
        }
    }
    else {
        const text = content ?? '';
        const hadCustom = title.classList.contains('has-custom') || title.childElementCount > 0;
        if (hadCustom || title.textContent !== text) {
            disposePanelHeader(header);
            title.classList.remove('has-custom');
            title.replaceChildren();
            title.textContent = text;
            // Another panel is under the header now, at its top.
            header.classList.remove('scrolled');
        }
    }
    const row = header.querySelector('.panel-header-actions');
    const actionsChanged = !!row && row.actionList !== actions && (actions.length > 0 || !!row.actionList?.length);
    if (actionsChanged) {
        row.actionList = actions;
        const pressed = a => typeof a.pressed === 'function' ? !!a.pressed() : a.pressed;
        const mark = () => { for (const [b, a] of buttons)
            if (pressed(a) !== undefined)
                b.setAttribute('aria-pressed', String(!!pressed(a))); };
        const buttons = actions.map(a => {
            const b = button(icon(a.icon, 16), e => { a.run(e, b); mark(); }, { class: 'panel-header-action quiet' + (a.class ? ' ' + a.class : ''), title: a.title ?? a.label, 'aria-label': a.label, 'data-action': a.id });
            return [b, a];
        });
        mark();
        row.replaceChildren(...buttons.map(([b]) => b));
        row.hidden = !buttons.length;
    }
    if (mountedNode || (isNode && actionsChanged))
        content._refit?.();
}
/**
 * The right dock over the panel registry. The active panel mounts in `body` inside an error boundary.
 * It repaints when contributions change and remounts only when the active panel changes. `wanted()` → the remembered
 * key; `choose(key)` records a click. Returns { paint, dispose }.
 *
 * `head` (the right dock, a panelHeader): the tabs are icons in the right rail, as the left dock's are in the left (a dot
 * on a panel with something to look at; the label is the tooltip and the accessible name), and `head` names the active
 * panel above its body.
 * A panel wears its own icon or its kind's (`panels.js panelIcon`, which refuses a panel with neither): a label cut to
 * its first letter says nothing (owner 2026-10-28). A panel that is `quiet()` (Details with nothing selected) is not
 * listed: its tab comes and goes with what it has to say (owner 2026-11-18). `onEmpty(empty)` says when the region
 * gains its first tab or loses its last, so the shell gives the dock no width while it has none.
 */
export function panelRegion(registry, region, { tabs, body, wanted, choose, log, name = region, head = null, onEmpty = null }) {
    let mounted = null, dispose = null, empty = null;
    const unmount = () => { try {
        dispose?.();
    }
    catch (e) {
        log(`${name}: ${e?.stack ?? e}`, true);
    } dispose = null; mounted = null; };
    const paint = () => {
        const iconic = !!head, list = registry.list(region).filter(p => !p.quiet?.()), active = activePanel(list, wanted());
        if (empty !== !list.length) {
            empty = !list.length;
            onEmpty?.(empty);
        }
        if (head)
            setPanelHeader(head, active?.label ?? '');
        for (const [a, b] of iconConflicts(list))
            log(l10n('workbench.ui.name-tabs-label-and-label2-wear', '{name}: tabs \'{label}\' and \'{label2}\' wear the same icon \'{panelIcon}\'', { name, label: a.label, label2: b.label, panelIcon: panelIcon(a) }), true);
        tabs.replaceChildren(...(iconic ? list.map(p => button([h('span', { class: 'nav-glyph' }, icon(panelIcon(p))), p.dot ? h('span', { class: 'tab-dot', 'aria-hidden': 'true' }) : null], () => { choose(p.key); paint(); }, { class: 'dock-tab icon-tab' + (p === active ? ' active' : ''), role: 'tab', 'aria-selected': String(p === active), 'aria-label': p.dot ? l10n('workbench.ui.label-has-something-new', '{label} (has something new)', { label: p.label }) : p.label, title: p.title ?? p.label, 'data-panel': p.key }))
            : list.map(p => list.length === 1 ? h('span', { class: 'dock-tab active', title: p.title ?? p.label }, h('span', { class: 'nav-glyph' }, icon(panelIcon(p))), h('span', { class: 'dock-tab-label' }, p.label))
                : button([h('span', { class: 'nav-glyph' }, icon(panelIcon(p))), h('span', { class: 'dock-tab-label' }, p.label), p.dot ? h('span', { class: 'tab-dot', 'aria-hidden': 'true' }) : null, p.close ? h('span', { class: 'tab-close', role: 'button', title: l10n('workbench.ui.close-tab', 'Close tab'), 'aria-label': l10n('workbench.ui.close-title', 'Close {title}', { title: p.label }), onClick: e => { e.stopPropagation(); p.close(); } }, icon('x')) : null], () => { choose(p.key); paint(); }, { class: 'dock-tab' + (p === active ? ' active' : ''), role: 'tab', 'aria-selected': String(p === active), 'aria-label': p.dot ? l10n('workbench.ui.label-has-something-new', '{label} (has something new)', { label: p.label }) : null, title: p.title ?? p.label, 'data-panel': p.key }))));
        if (mounted === (active?.key ?? null))
            return;
        unmount();
        body.replaceChildren();
        mounted = active?.key ?? null;
        if (!active)
            return;
        const panelBody = h('div', { class: 'panel-body', 'data-panel': active.key });
        body.append(panelBody);
        const key = active.key, result = guard(active.label, panelBody, el => active.render(el), log);
        if (typeof result === 'function')
            dispose = result;
        else if (result?.then)
            result.then(d => { if (mounted === key && typeof d === 'function')
                dispose = d;
            else if (typeof d === 'function')
                d(); });
    };
    const off = registry.subscribe(paint);
    paint();
    return { paint, empty: () => !!empty, dispose: () => { off(); unmount(); } };
}

/**
 * Cinema: claims counted per pane (core/regions.js). A watchable surface calls `claim(paneId)` on mount and the
 * returned function on unmount. The shell calls `toggle(focus)`, and `settle(focus)` after each render.
 */
export function createCinema() {
    let state = noCinema();
    return {
        claim(owner) { state = claimCinema(state, owner, 1); let done = false; return () => { if (!done) {
            done = true;
            state = claimCinema(state, owner, -1);
        } }; },
        capable: owner => cinemaCapable(state, owner),
        get on() { return state.on; },
        set(on, focus) { state = setCinema(state, on, focus); return state.on; },
        settle(focus) { const was = state.on; state = settleCinema(state, focus); return was !== state.on; }
    };
}
