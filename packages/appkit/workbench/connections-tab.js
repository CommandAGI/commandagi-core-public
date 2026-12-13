/**
 * The Connections tab of the left dock (docs/regions.md § the Connections tab): each integration with at least one
 * connected account is a group (side-list.js), its `+` connecting another account of it; under it one row per account,
 * with a dot when the account is not in service and a gear that opens the Connections sheet at that account. A press on
 * an account (or on its integration) opens the connection's surface (app.js `openConnectionSurface`). The header's `+`
 * opens the sheet's list to add a connection; its edit mode hides and reorders integrations.
 *
 * `ctx` is the shell's (app.js `connectionsTabContext`): { load() → Promise<[{ id, name, icon, accounts: [{ id, label,
 * status, picture? }] }]>, configure(integrationId, accountId?), add(integrationId?), openSurface(integrationId,
 * accountId?), order, hidden, setOrder(ids), setHidden(ids), folds: { get(key), set(key, folded) }, signedIn,
 * current?() → { integrationId, accountId } | null }. `order`, `hidden` and `signedIn` may be values or functions.
 */
import { h, remoteImage } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { navRow } from './nav.js';
import { renderSideList } from './side-list.js';
import { orderedIds, moveId, toggleId } from '../../domain/world/sidebar.js';

/**
 * Edit mode and the last list read survive the shell's redraws. The shell draws its dock anew on each render (a new
 * element each time), so this is the module's, not the element's: a window has one Connections tab.
 */
const state = { editing: false, data: null, error: null, side: null, asked: null };
const val = v => (typeof v === 'function' ? v() : v);
const list = v => (Array.isArray(val(v)) ? val(v) : []);

/** What an account's dot says: null while it is in service (`ok`). */
const statusWord = status => status === 'ok' ? null
    : status === 'expired' ? l10n('workbench.ui.connections-tab-expired', 'Expired: reconnect it')
        : l10n('workbench.ui.connections-tab-not-in-service', 'Not connected');

export function renderConnectionsTab(el, ctx) {
    el.classList.add('connections-tab');
    const buttons = {};
    const mark = () => buttons.edit?.setAttribute('aria-pressed', String(state.editing));

    function draw() {
        if (!val(ctx.signedIn)) {
            state.side = null;
            return void el.replaceChildren(h('p', { class: 'side-empty', 'data-connections': 'signed-out' }, l10n('workbench.ui.connections-tab-sign-in', 'Sign in to connect services.')));
        }
        if (state.error && !state.data) {
            state.side = null;
            return void el.replaceChildren(h('p', { class: 'side-empty side-fail', role: 'alert' }, l10n('workbench.ui.connections-tab-failed', 'Connections did not load: {reason}', { reason: state.error })));
        }
        if (!state.data) {
            // A quiet stand-in row while the list is read: the shape of a group, no words.
            state.side = null;
            return void el.replaceChildren(h('div', { class: 'side-list', 'aria-busy': 'true', 'data-connections': 'loading' }, h('div', { class: 'conn-skel' }, h('span', { class: 'conn-skel-dot' }), h('span', { class: 'conn-skel-bar' }))));
        }
        if (!state.data.length) {
            state.side = null;
            return void el.replaceChildren(h('div', { class: 'side-list', 'data-connections': 'empty' },
                h('p', { class: 'side-empty' }, l10n('workbench.ui.connections-tab-none', 'No services are connected yet.')),
                navRow(icon('plus', 18), l10n('workbench.ui.connections-tab-connect-a-service', 'Connect a service'), () => ctx.add(), { 'data-connections-add': '' })));
        }
        const listEl = h('div');
        el.replaceChildren(listEl);
        state.side = renderSideList(listEl, {
            items: items(),
            editing: state.editing,
            folds: { get: id => !!ctx.folds?.get?.(`conn:${id}`), set: (id, v) => ctx.folds?.set?.(`conn:${id}`, v) },
            onToggleHidden: id => { ctx.setHidden(toggleId(list(ctx.hidden), id)); draw(); },
            // In edit mode every integration is drawn, so a place among them is a place in the whole order.
            onMove: (id, to) => { ctx.setOrder(moveId(orderedIds(state.data.map(i => i.id), list(ctx.order)), id, to)); draw(); },
            emptyText: l10n('workbench.ui.connections-tab-all-hidden', 'Every connection is hidden. Edit to show one.')
        });
    }

    function items() {
        const byId = new Map(state.data.map(i => [i.id, i])), hidden = new Set(list(ctx.hidden));
        const cur = () => ctx.current?.() ?? null;
        return orderedIds(state.data.map(i => i.id), list(ctx.order)).map(id => byId.get(id)).map(i => ({
            id: i.id,
            glyph: remoteImage(i.icon, icon('link', 18), { class: 'conn-mark', width: 18, height: 18 }),
            label: i.name,
            title: i.name,
            hidden: hidden.has(i.id),
            selected: () => { const c = cur(); return !!c && c.integrationId === i.id && !c.accountId; },
            run: () => ctx.openSurface(i.id, null),
            actions: [{ id: 'add', icon: 'plus', label: l10n('workbench.ui.connections-tab-add-account', 'Connect another {name} account', { name: i.name }), run: () => ctx.add(i.id) }],
            children: {
                first: 8,
                page: 20,
                empty: l10n('workbench.ui.connections-tab-no-accounts', 'No accounts'),
                load: n => Promise.resolve({ more: i.accounts.length > n, rows: i.accounts.slice(0, n).map(a => accountRow(i, a)) })
            }
        }));
    }

    function accountRow(i, a) {
        const word = statusWord(a.status);
        const glyph = h('span', { class: 'conn-glyph' }, remoteImage(a.picture, icon('person', 16), { class: 'conn-picture', width: 18, height: 18 }), word ? h('span', { class: `conn-dot ${a.status === 'expired' ? 'warn' : 'bad'}`, 'aria-hidden': 'true' }) : null);
        return {
            key: a.id,
            glyph,
            label: a.label,
            ...(word ? { sub: word } : {}),
            run: () => ctx.openSurface(i.id, a.id),
            selected: () => { const c = ctx.current?.(); return !!c && c.integrationId === i.id && c.accountId === a.id; },
            actions: [{ id: 'configure', icon: 'gear', label: l10n('workbench.ui.connections-tab-configure', 'Configure {account}', { account: a.label }), run: () => ctx.configure(i.id, a.id) }]
        };
    }

    // What the shell's cache answers (app.js `loadConnections`): drawn when it comes, and again on each later answer.
    if (val(ctx.signedIn)) {
        const asked = Promise.resolve().then(() => ctx.load());
        state.asked = asked;
        asked.then(data => { if (state.asked !== asked)
            return; const same = JSON.stringify(data) === JSON.stringify(state.data); state.data = data ?? []; state.error = null; if (!same)
            draw(); }, e => { if (state.asked !== asked)
            return; state.error = String(e?.message ?? e); draw(); });
    }
    else
        state.data = null;
    draw();

    const actions = val(ctx.signedIn) ? [
        { id: 'add', icon: 'plus', label: l10n('workbench.ui.connections-tab-add', 'Add a connection'), run: () => ctx.add() },
        { id: 'edit', icon: 'pencil', label: l10n('workbench.ui.connections-tab-edit', 'Edit connections: show, hide and reorder'), get pressed() { return state.editing; },
            run: (e, b = e?.currentTarget) => { if (b)
                buttons.edit = b; state.editing = !state.editing; draw(); mark(); } }
    ] : [];
    return { actions, select: () => state.side?.select() };
}
