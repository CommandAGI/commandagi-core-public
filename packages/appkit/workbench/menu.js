/**
 * The shell's one menu (docs/regions.md § menus), its own module so the embed page's pane header (embed-page.js) opens
 * the very same menu as a pane's ⋯ in the shell (app.js).
 */
import { h, button, twinOf } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';

/**
 * The shell's one menu (docs/regions.md § menus): a transient popover under an element (or at a point {x, y}); closes
 * on a pick, an outside press or Escape. An item shows `icon` (a shell icon, drawn at the menu's icon size) or else its
 * `glyph`, and `title` as its tooltip; `current` marks the one in use; `data` sets the row's data attributes; `{ sep: true }` is a hairline; an item with `items()` opens them as the next
 * level (hover or press; › marks it). `items()` may answer a promise (a listing read when the level opens): the level
 * says it is reading until the rows come. Each level is its own rounded menu beside its row, never joined to it, to any
 * depth. Keys: ↑ ↓ Home End move, → or Enter opens a level, ← closes it, Escape closes the innermost level, Tab all.
 * Options: `class` names a variant (`nav-menu`: the sidebar's menus, large rows); `align: 'end'` lines the menu's right
 * edge up with the anchor's; `beside` opens it beside the anchor, toward the panes, its bottom edge level with the anchor's (the rail's + and
 * account circles); `grow` opens it as its pill
 * anchor grown open (growMenu); `focus` puts focus on its first row (a menu opened from the keyboard); `key` names its
 * trigger (justClosed); `opener()` answers the element Escape gives the focus to when the menu opened while nothing
 * had it (an anchor that is not the trigger); `onPick(item)` runs before a picked item does; `onClose()` runs when it
 * closes, picked or not.
 */
let closeMenu = null;
const menuClosedAt = {};
/** Whether the menu of trigger `key` was closed by a press just now: that press's click on the trigger only closes it. */
export const justClosed = key => Date.now() - (menuClosedAt[key] ?? 0) < 400;
function menuRows(items, size, pick, sub) {
    return items.filter(Boolean).map(it => {
        if (it.head)
            return h('div', { class: 'menu-head nav-label' }, it.head);
        if (it.note)
            return h('div', { class: 'menu-note selectable', title: it.title ?? null }, it.note);
        if (it.sep)
            return h('div', { class: 'menu-sep', role: 'separator' });
        const b = button([h('span', { class: 'nav-glyph' }, it.icon ? icon(it.icon, size) : it.glyph ?? ''), h('span', { class: 'menu-label' }, it.label), it.detail ? h('span', { class: 'menu-detail' }, it.detail) : null, it.hint ? h('kbd', {}, it.hint) : null, it.current ? h('span', { class: 'menu-current' }, icon('check-mark', 14)) : null, it.items ? h('span', { class: 'menu-sub' }, icon('chevron-right', size >= 18 ? 16 : 12)) : null], () => it.items ? sub(b, it.items) : pick(it), { class: 'menu-item' + (it.current ? ' current' : ''), title: it.title ?? null, role: 'menuitem', 'aria-haspopup': it.items ? 'menu' : null, 'aria-expanded': it.items ? 'false' : null });
        b.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse')
            sub(it.items ? b : null, it.items); });
        if (it.data)
            Object.assign(b.dataset, it.data);
        return b;
    });
}
export function openMenu(anchor, items, options = {}) {
    const grow = !!options.grow && anchor instanceof Element;
    // The pointerdown that closed a grown menu is followed by its pill's click: that click only closes it.
    if (grow && Date.now() - (+anchor.dataset.closedAt || 0) < 400)
        return;
    closeMenu?.();
    document.querySelectorAll('.menu').forEach(m => m.remove());
    const box = anchor instanceof Element ? anchor.getBoundingClientRect() : null, at = box ? { x: box.left, y: box.bottom } : anchor;
    const kind = 'menu' + (options.class ? ' ' + options.class : ''), size = /\bnav-menu\b/.test(options.class ?? '') ? 18 : 14;
    const before = document.activeElement;
    /** The open levels, outermost first: each its element and the row that opened it. */
    const levels = [];
    const trim = depth => { while (levels.length > depth) {
        const { el, row } = levels.pop();
        el.remove();
        row?.classList.remove('open');
        row?.setAttribute('aria-expanded', 'false');
    } };
    const level = (list, depth, row) => {
        const el = h('div', { class: kind + (depth ? ' submenu' : ''), role: 'menu' }, menuRows(list, size, pick, (r, more) => openLevel(r, more, depth + 1)));
        document.body.append(el);
        levels.push({ el, row });
        return el;
    };
    // A level sits beside its parent with a gap (flipped to the left at the window's edge; over the parent, below its
    // row, when neither side fits, as on a phone).
    const openLevel = (row, list, depth) => {
        if (row && levels[depth]?.row === row)
            return levels[depth].el;
        trim(depth);
        if (!row)
            return null;
        row.classList.add('open');
        row.setAttribute('aria-expanded', 'true');
        const got = list(), el = level(Array.isArray(got) ? got : [{ note: l10n('workbench.ui.reading', 'Reading…') }], depth, row), gap = 6;
        if (!Array.isArray(got))
            void Promise.resolve(got).catch(e => [{ note: String(e?.message ?? e) }]).then(rows => { if (el.isConnected)
                el.replaceChildren(...menuRows(rows, size, pick, (r, more) => openLevel(r, more, depth + 1))); });
        const r = row.getBoundingClientRect(), p = levels[depth - 1].el.getBoundingClientRect(), c = el.getBoundingClientRect();
        let x = p.right + gap, y = r.top - 6;
        if (x + c.width > innerWidth - 4)
            x = p.left - c.width - gap;
        if (x < 4) {
            x = Math.max(4, Math.min(p.left + 24, innerWidth - c.width - 4));
            y = r.bottom + gap;
        }
        Object.assign(el.style, { left: x + 'px', top: Math.max(4, Math.min(y, innerHeight - c.height - 4)) + 'px' });
        return el;
    };
    const rowsOf = el => [...el.querySelectorAll(':scope > .menu-item')];
    const dismiss = (how = '') => {
        trim(0);
        removeEventListener('pointerdown', onEvent, true);
        removeEventListener('keydown', onEvent, true);
        if (closeMenu === dismiss)
            closeMenu = null;
        if (grow) {
            anchor.style.minWidth = '';
            anchor.classList.remove('grown-from', 'up', 'down');
            anchor.dataset.closedAt = String(Date.now());
        }
        if (how === 'press' && options.key)
            menuClosedAt[options.key] = Date.now();
        // Escape gives the focus back to its opener: the element that had it, or the one a redraw put in its place
        // (twinOf), or `opener()` when the menu opened while nothing had it.
        if (how === 'key') {
            const back = before && before !== document.body ? twinOf(before) : options.opener?.();
            back?.focus();
        }
        options.onClose?.();
    };
    const pick = it => { dismiss(); options.onPick?.(it); it.run(); };
    function onEvent(e) {
        if (e.type === 'pointerdown') {
            if (!levels.some(l => l.el.contains(e.target)))
                dismiss('press');
            return;
        }
        const depth = levels.findIndex(l => l.el.contains(document.activeElement));
        const done = () => { e.preventDefault(); e.stopPropagation(); };
        if (e.key === 'Escape') {
            done();
            if (depth > 0) {
                const { row } = levels[depth];
                trim(depth);
                row.focus();
            }
            else
                dismiss('key');
            return;
        }
        if (e.key === 'Tab')
            return dismiss();
        if (depth < 0) {
            // Focus is outside the menu (it opened from a press): ↑ ↓ go into its innermost level.
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                done();
                const rows = rowsOf(levels.at(-1).el);
                rows[e.key === 'ArrowDown' ? 0 : rows.length - 1]?.focus();
            }
            return;
        }
        const rows = rowsOf(levels[depth].el), i = rows.indexOf(document.activeElement), n = rows.length, active = rows[i];
        const move = { ArrowDown: (i + 1) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
        if (move !== undefined) {
            done();
            rows[move]?.focus();
        }
        else if ((e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') && active?.getAttribute('aria-haspopup')) {
            done();
            active.click();
            rowsOf(levels[depth + 1]?.el ?? levels[depth].el)[0]?.focus();
        }
        else if (e.key === 'ArrowLeft' && depth > 0) {
            done();
            const { row } = levels[depth];
            trim(depth);
            row.focus();
        }
    }
    addEventListener('pointerdown', onEvent, true);
    addEventListener('keydown', onEvent, true);
    closeMenu = dismiss;
    const menu = level(items, 0, null);
    if (grow)
        growMenu(anchor, menu);
    else if (options.beside && box) {
        // Toward the panes: right of a rail at the left edge, flipped to the left where the window ends (right-to-left).
        const r = menu.getBoundingClientRect(), gap = 8, fits = box.right + gap + r.width <= innerWidth - 4;
        Object.assign(menu.style, { left: Math.max(4, fits ? box.right + gap : box.left - r.width - gap) + 'px', top: Math.max(4, Math.min(box.bottom - r.height, innerHeight - r.height - 4)) + 'px' });
    }
    else {
        // Keep the whole menu on screen (phones, right-click near an edge).
        const r = menu.getBoundingClientRect(), x = options.align === 'end' && box ? box.right - r.width : at.x;
        Object.assign(menu.style, { left: Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px', top: Math.max(4, at.y + r.height > innerHeight - 4 ? at.y - r.height : at.y) + 'px' });
    }
    if (options.focus)
        rowsOf(menu)[0]?.focus();
    return dismiss;
}
/**
 * A pill's menu (openMenu `grow`, the + connect pill) is the pill grown open, as the sidebar's + New is: the pill
 * widens to the menu's width and the menu meets it flush, below it, or above it when there is no room below.
 */
export function growMenu(pill, menu) {
    menu.classList.add('grown');
    pill.style.minWidth = `${Math.ceil(Math.max(menu.getBoundingClientRect().width, pill.getBoundingClientRect().width))}px`;
    const b = pill.getBoundingClientRect(), up = b.bottom + menu.getBoundingClientRect().height > innerHeight - 4;
    menu.classList.add(up ? 'up' : 'down');
    pill.classList.add('grown-from', up ? 'up' : 'down');
    // Measured again: the side that meets the pill has no border.
    const height = menu.getBoundingClientRect().height;
    Object.assign(menu.style, { left: `${b.left}px`, width: `${b.width}px`, top: `${up ? b.top - height : b.bottom}px` });
}
