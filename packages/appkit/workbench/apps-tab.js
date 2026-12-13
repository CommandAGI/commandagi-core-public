/**
 * The Apps tab of the left dock (docs/regions.md § the Apps tab): every app, one group each (side-list.js). A document
 * app (one whose Home lists its files) shows its recent files under it, with `+` (its Home, the list folded), a filter
 * (the sort and where the files are) and a chevron; any other app is a plain row. A press on an app's row opens its
 * Home, or the app. The header's search shows a find field over the list; its edit mode hides and reorders apps.
 *
 * `ctx` is the shell's (app.js `appsTabContext`): { apps() → [{ id, name, icon, home }], order, hidden, setOrder(ids),
 * setHidden(ids), recent(appId, { n, sort, scope }) → Promise<{ rows: [{ key, path, name, sub, run(e), menu?(e),
 * icon? }], more }>, filter(appId) → { sort, scope }, setFilter(appId, f), openHome(appId, { recents }),
 * openApp(appId), folds: { get(key), set(key, folded) }, openMenu(anchor, items), selected?(appId) }.
 */
import { h } from './dom.js';
import { icon, appIcon } from './icons.js';
import { l10n } from './i18n.js';
import { renderSideList } from './side-list.js';
import { orderedIds, moveId, toggleId, APP_SORTS, APP_SCOPES, RECENT_FIRST, RECENT_PAGE } from '../../domain/world/sidebar.js';

/** Per tab element: edit mode, the find field and its words survive the shell's redraws. */
const kept = new WeakMap();

const sortWords = () => ({ updated: l10n('workbench.ui.apps-tab-sort-updated', 'Updated'), opened: l10n('workbench.ui.apps-tab-sort-opened', 'Opened'), created: l10n('workbench.ui.apps-tab-sort-created', 'Created'), name: l10n('workbench.ui.apps-tab-sort-name', 'Name') });
const scopeWords = () => ({ everywhere: l10n('workbench.ui.apps-tab-scope-everywhere', 'Everywhere'), folder: l10n('workbench.ui.apps-tab-scope-folder', 'In this folder') });

/**
 * The whole order after `id` moves to place `to` among the `shown` ids (a find may show only some): it goes before the
 * app that will follow it there, or after the last one shown; the apps not shown keep their places.
 */
export function moveAmong(all, shown, id, to) {
    const rest = all.filter(x => x !== id), seen = shown.filter(x => x !== id);
    if (!seen.length)
        return all;
    const at = to < seen.length ? rest.indexOf(seen[to]) : rest.indexOf(seen[seen.length - 1]) + 1;
    return moveId(rest, id, at);
}

export function renderAppsTab(el, ctx) {
    let state = kept.get(el);
    if (!state) {
        state = { editing: false, finding: false, query: '', list: null };
        kept.set(el, state);
    }
    el.classList.add('apps-tab');
    const listEl = h('div', { class: 'apps-list' });
    const field = h('input', { type: 'search', value: state.query, placeholder: l10n('workbench.ui.apps-tab-find', 'Find an app'), 'aria-label': l10n('workbench.ui.apps-tab-find', 'Find an app'), autocomplete: 'off', 'data-apps-find': '' });
    const find = h('label', { class: 'apps-find', hidden: !state.finding }, icon('search', 14), field);
    field.addEventListener('input', () => { state.query = field.value; draw(); });
    field.addEventListener('keydown', e => { if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeFind();
    } });
    el.replaceChildren(find, listEl);

    function closeFind() {
        state.finding = false;
        state.query = '';
        field.value = '';
        find.hidden = true;
        draw();
        mark();
    }
    /** The header's buttons follow the state: the shell draws them once, this keeps their pressed state true. */
    const buttons = {};
    const mark = () => {
        for (const [id, on] of Object.entries({ search: state.finding, edit: state.editing }))
            buttons[id]?.setAttribute('aria-pressed', String(on));
    };

    function items() {
        const apps = ctx.apps(), byId = new Map(apps.map(a => [a.id, a]));
        const hidden = new Set(ctx.hidden ?? []), q = state.query.trim().toLocaleLowerCase();
        return orderedIds(apps.map(a => a.id), ctx.order).map(id => byId.get(id))
            .filter(a => !q || String(a.name).toLocaleLowerCase().includes(q))
            .map(a => item(a, hidden.has(a.id)));
    }

    function item(a, hidden) {
        const hover = ctx.hoverApp?.(a.id);
        const base = { id: a.id, glyph: icon(appIcon(a.icon), 20), label: a.name, title: a.name, hidden, ...(hover ? { attrs: hover } : {}), ...(ctx.selected ? { selected: () => ctx.selected(a.id) } : {}) };
        if (!a.home)
            return { ...base, run: () => ctx.openApp(a.id) };
        const f = ctx.filter(a.id);
        return {
            ...base,
            run: () => ctx.openHome(a.id, { recents: 'open' }),
            actions: [
                { id: 'new', icon: 'plus', label: l10n('workbench.ui.apps-tab-new', 'New in {app}', { app: a.name }), run: () => ctx.openHome(a.id, { recents: 'collapsed' }) },
                { id: 'filter', icon: 'filter', label: l10n('workbench.ui.apps-tab-filter', 'Sort and filter {app}', { app: a.name }), run: (e, b) => filterMenu(a, b) }
            ],
            children: {
                key: `${f.sort}\n${f.scope}`,
                first: RECENT_FIRST,
                page: RECENT_PAGE,
                empty: f.scope === 'folder' ? l10n('workbench.ui.apps-tab-none-here', 'None in this folder') : l10n('workbench.ui.apps-tab-none', 'None yet'),
                load: n => ctx.recent(a.id, { n, sort: f.sort, scope: f.scope }).then(({ rows = [], more = false } = {}) => ({
                    more,
                    rows: rows.map(r => ({ key: r.key, glyph: icon(r.icon ?? 'file', 18), label: r.name, sub: r.sub, run: r.run, ...(r.menu ? { menu: r.menu } : {}), ...(r.selected ? { selected: r.selected } : {}) }))
                }))
            }
        };
    }

    /** The filter's menu, at its button: what the recent files sort by, and where they are; the one in use is marked. */
    function filterMenu(a, anchor) {
        const f = ctx.filter(a.id), sorts = sortWords(), scopes = scopeWords();
        const set = next => { ctx.setFilter(a.id, { ...f, ...next }); draw(); };
        ctx.openMenu(anchor, [
            { head: l10n('workbench.ui.apps-tab-sort-by', 'Sort by') },
            ...APP_SORTS.map(s => ({ label: sorts[s], current: f.sort === s, data: { appsSort: s }, run: () => set({ sort: s }) })),
            { sep: true },
            { head: l10n('workbench.ui.apps-tab-show', 'Show') },
            ...APP_SCOPES.map(s => ({ label: scopes[s], current: f.scope === s, data: { appsScope: s }, run: () => set({ scope: s }) }))
        ]);
    }

    function draw() {
        state.list = renderSideList(listEl, {
            items: items(),
            editing: state.editing,
            folds: { get: id => !!ctx.folds?.get?.(`apps:${id}`), set: (id, v) => ctx.folds?.set?.(`apps:${id}`, v) },
            onToggleHidden: id => { ctx.setHidden(toggleId(ctx.hidden ?? [], id)); draw(); },
            // The order holds every app, so a move among the ones shown keeps the rest where they were.
            onMove: (id, to) => { ctx.setOrder(moveAmong(orderedIds(ctx.apps().map(a => a.id), ctx.order), items().map(i => i.id), id, to)); draw(); },
            emptyText: state.query ? l10n('workbench.ui.apps-tab-no-match', 'No app is called that') : l10n('workbench.ui.apps-tab-empty', 'No apps')
        });
    }
    draw();

    const actions = [
        { id: 'search', icon: 'search', label: l10n('workbench.ui.apps-tab-search', 'Find an app'), get pressed() { return state.finding; },
            run: (e, b = e?.currentTarget) => { if (b)
                buttons.search = b; if (state.finding)
                return closeFind(); state.finding = true; find.hidden = false; mark(); field.focus(); } },
        { id: 'edit', icon: 'pencil', label: l10n('workbench.ui.apps-tab-edit', 'Edit apps: show, hide and reorder'), get pressed() { return state.editing; },
            run: (e, b = e?.currentTarget) => { if (b)
                buttons.edit = b; state.editing = !state.editing; draw(); mark(); } }
    ];
    return { actions, select: () => state.list?.select() };
}
