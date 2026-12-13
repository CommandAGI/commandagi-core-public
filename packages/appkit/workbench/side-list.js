/**
 * The left dock's section list (docs/regions.md § the Apps tab, § the Connections tab): a group per item, its head a
 * row (glyph and label, then its actions and a chevron that folds it), its children the rows under it. The Apps and the
 * Connections tabs draw it; neither knows how the other fills it.
 *
 * Children load the first time their group is unfolded: `first` rows, then a "More" row that adds `page`. In edit mode
 * every group is folded and its head's trailing controls are an eye (filled: shown outside edit mode; struck outline:
 * hidden) and a three-bar handle that drags the group to another place (pointer), or moves it one place with ArrowUp and
 * ArrowDown while it has the focus. Outside edit mode a hidden item is not drawn.
 */
import { h, button } from './dom.js';
import { icon } from './icons.js';
import { navRow } from './nav.js';
import { l10n } from './i18n.js';

/** Per list element: how many children each group shows, and its last loaded rows (drawn while they are read again). */
const kept = new WeakMap();

export function renderSideList(el, options = {}) {
    const { items = [], editing = false, folds = null, onToggleHidden = () => { }, onMove = () => { }, emptyText = '' } = options;
    let state = kept.get(el);
    if (!state) {
        state = { counts: new Map(), last: new Map() };
        kept.set(el, state);
    }
    const marks = [];
    const folded = id => editing || !!folds?.get?.(id);
    const shown = editing ? items : items.filter(it => !it.hidden);
    el.classList.add('side-list');
    el.classList.toggle('editing', !!editing);
    if (!shown.length) {
        el.replaceChildren(h('p', { class: 'side-empty' }, emptyText));
        return { select() { } };
    }
    const groups = shown.map((it, index) => group(it, index));
    el.replaceChildren(...groups);
    return { select: () => { for (const [node, selected] of marks)
            node.classList.toggle('selected', !!selected()); } };

    function group(it, index) {
        const isFolded = folded(it.id), kids = !editing && it.children ? it.children : null;
        const g = h('div', { class: ['side-group', isFolded ? 'folded' : '', it.hidden ? 'hidden' : ''].filter(Boolean).join(' '), 'data-side-id': it.id });
        const main = button([h('span', { class: 'nav-glyph' }, it.glyph ?? null), h('span', { class: 'side-label' }, it.label)], e => { if (!editing)
            it.run?.(e); }, { class: 'side-head-main', title: it.title ?? it.label, ...(editing ? { tabIndex: -1, 'aria-disabled': 'true' } : (it.attrs ?? {})) });
        if (it.selected)
            marks.push([main, it.selected]), main.classList.toggle('selected', !!it.selected());
        const acts = h('div', { class: 'side-acts' }, editing ? editControls(it, index) : (it.actions ?? []).map(a => {
            const b = button(icon(a.icon, 16), e => { e.stopPropagation(); a.run(e, b); }, { class: 'side-act', title: a.label, 'aria-label': a.label, 'data-side-act': a.id });
            return b;
        }));
        const chev = kids ? button(icon('chevron-down', 14), () => { folds?.set?.(it.id, !isFolded); renderSideList(el, options); }, { class: 'side-chev', 'aria-expanded': String(!isFolded), title: isFolded ? l10n('workbench.ui.side-list-unfold', 'Unfold {name}', { name: it.label }) : l10n('workbench.ui.side-list-fold', 'Fold {name}', { name: it.label }), 'aria-label': isFolded ? l10n('workbench.ui.side-list-unfold', 'Unfold {name}', { name: it.label }) : l10n('workbench.ui.side-list-fold', 'Fold {name}', { name: it.label }) }) : null;
        g.append(h('div', { class: 'side-head' }, main, acts, chev));
        if (kids && !isFolded)
            g.append(children(it, kids));
        return g;
    }

    /** The eye (shown or hidden) and the drag handle of a group in edit mode. */
    function editControls(it, index) {
        const eye = button(icon(it.hidden ? 'eye-off' : 'eye-fill', 16), e => { e.stopPropagation(); onToggleHidden(it.id); refocus(it.id, '.side-eye'); }, { class: 'side-act side-eye', 'aria-pressed': String(!it.hidden), title: it.hidden ? l10n('workbench.ui.side-list-show-item', 'Show {name}', { name: it.label }) : l10n('workbench.ui.side-list-hide-item', 'Hide {name}', { name: it.label }), 'aria-label': l10n('workbench.ui.side-list-shown-item', 'Show {name} in the list', { name: it.label }) });
        const grip = button(icon('grip', 16), null, { class: 'side-act side-grip', title: l10n('workbench.ui.side-list-drag', 'Drag to reorder; or press ↑ ↓'), 'aria-label': l10n('workbench.ui.side-list-move-item', 'Move {name}', { name: it.label }), 'aria-roledescription': l10n('workbench.ui.side-list-handle', 'Drag handle') });
        grip.addEventListener('keydown', e => {
            const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
            if (!step)
                return;
            e.preventDefault();
            const to = index + step;
            if (to < 0 || to >= shown.length)
                return;
            onMove(it.id, to);
            refocus(it.id, '.side-grip');
        });
        grip.addEventListener('pointerdown', e => startDrag(e, it.id, index, grip));
        return [eye, grip];
    }

    /** A redraw makes new buttons: the focus goes to the same control of the same group. */
    function refocus(id, sel) {
        queueMicrotask(() => [...el.querySelectorAll(':scope > .side-group')].find(g => g.dataset.sideId === id)?.querySelector(sel)?.focus());
    }

    /**
     * A pointer drag on a handle: a line marks the gap the group would go to; letting go there moves it. The gap is the
     * one whose neighbours' middles are on either side of the pointer.
     */
    function startDrag(e, id, from, grip) {
        if (e.button !== 0)
            return;
        e.preventDefault();
        grip.setPointerCapture?.(e.pointerId);
        const rows = [...el.querySelectorAll(':scope > .side-group')];
        const line = h('div', { class: 'side-drop', 'aria-hidden': 'true' });
        const dragged = rows[from];
        dragged?.classList.add('dragging');
        let gap = from;
        const place = y => {
            gap = rows.findIndex(r => { const b = r.getBoundingClientRect(); return y < b.top + b.height / 2; });
            if (gap < 0)
                gap = rows.length;
            const box = el.getBoundingClientRect(), at = gap < rows.length ? rows[gap].getBoundingClientRect().top : rows[rows.length - 1].getBoundingClientRect().bottom;
            line.style.top = `${at - box.top + el.scrollTop - 1}px`;
            if (!line.isConnected)
                el.append(line);
        };
        const move = ev => place(ev.clientY);
        const end = ev => {
            grip.removeEventListener('pointermove', move);
            grip.removeEventListener('pointerup', end);
            grip.removeEventListener('pointercancel', end);
            line.remove();
            dragged?.classList.remove('dragging');
            if (ev.type !== 'pointerup')
                return;
            const to = gap > from ? gap - 1 : gap;
            if (to !== from)
                onMove(id, to);
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', end);
        grip.addEventListener('pointercancel', end);
        place(e.clientY);
    }

    /** A group's rows: what was read last at once, then what a read answers; "More" asks for a page more. */
    function children(it, kids) {
        const box = h('div', { class: 'side-items', role: 'group', 'aria-label': it.label });
        const first = kids.first ?? 5, page = kids.page ?? 10;
        const n = state.counts.get(it.id) ?? first;
        const draw = ({ rows = [], more = false } = {}, loading = false) => {
            const out = rows.map(r => {
                const b = navRow(r.glyph ?? null, r.label, e => r.run?.(e), { trail: r.sub ? h('span', { class: 'side-sub' }, r.sub) : null, title: r.sub ? `${r.label}\n${r.sub}` : r.label, 'data-side-row': r.key });
                if (r.selected)
                    marks.push([b, r.selected]), b.classList.toggle('selected', !!r.selected());
                if (r.menu)
                    b.addEventListener('contextmenu', e => { e.preventDefault(); r.menu(e); });
                // A row's own buttons (a connection's gear) stand beside it, not in it: a button holds no button.
                if (!r.actions?.length)
                    return b;
                return h('div', { class: 'side-row' }, b, h('div', { class: 'side-acts' }, r.actions.map(a => {
                    const x = button(icon(a.icon, 15), e => { e.stopPropagation(); a.run(e, x); }, { class: 'side-act', title: a.label, 'aria-label': a.label, 'data-side-act': a.id });
                    return x;
                })));
            });
            if (loading && !rows.length)
                out.push(h('p', { class: 'side-note', 'aria-busy': 'true' }, l10n('workbench.ui.side-list-loading', 'Loading…')));
            else if (!rows.length)
                out.push(h('p', { class: 'side-note' }, kids.empty ?? ''));
            if (more)
                out.push(navRow(icon('chevron-down', 14), l10n('workbench.ui.side-list-more', 'More'), () => { state.counts.set(it.id, n + page); box.replaceWith(children(it, kids)); }, { class: 'nav-more side-more', 'data-side-more': it.id }));
            box.replaceChildren(...out);
        };
        // `key` names what the rows are of (an app's filter): rows read under another key are not drawn meanwhile.
        const last = state.last.get(it.id), same = last && last.key === (kids.key ?? null);
        draw(same ? { rows: last.rows.slice(0, n), more: last.more || last.rows.length > n } : {}, true);
        // A box a later draw replaced takes what its read answers too: it is no longer in the page, so nobody sees it.
        Promise.resolve().then(() => kids.load(n)).then(got => {
            state.last.set(it.id, { key: kids.key ?? null, rows: got?.rows ?? [], more: !!got?.more });
            draw(got ?? {});
        }, err => {
            box.replaceChildren(h('p', { class: 'side-note side-fail', role: 'alert' }, l10n('workbench.ui.side-list-failed', 'Did not load: {reason}', { reason: String(err?.message ?? err) })));
        });
        return box;
    }
}
