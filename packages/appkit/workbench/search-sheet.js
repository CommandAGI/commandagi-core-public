/**
 * The Search sheet (docs/wave-j.md §9, docs/regions.md § sheets): the sidebar's Search and Mod+Shift+F. One field.
 * Empty, it shows suggested searches (domain/world/search.js: recent searches, worlds, the account's own recent
 * threads and contacts when signed in, recent folders, the commonest file kinds). Typed, it groups matches: files
 * (ranked as quick open ranks them), worlds, apps and, signed in, the account's things from the platform search
 * (`/platform/v1/locate`: organizations, threads, files, contacts, marketplace offers). Enter opens the first or marked
 * row; ↑/↓ move.
 *
 * It redraws like the new tab: when a file opens, when the file walk lands, and every minute while open (the walk is
 * kept a minute). A search is kept in this browser per project (like pins), only when something was opened from it.
 * All data comes from the shell through `ctx`; this module owns no project state.
 */
import { h, button } from './dom.js';
import { icon, appIcon } from './icons.js';
import { l10n } from './i18n.js';
import { developerMode, kindIcon, kindLabel, shownName } from './file-names.js';
import { rankFileLists, fuzzy } from '../../domain/world/commands.js';
import { suggestedSearches, rememberSearch } from '../../domain/world/search.js';
import { isDesign } from '../../domain/world/catalogs.js';

const REFRESH_MS = 60_000, CLOUD_PAUSE_MS = 220, PER_GROUP = 6;
const loadTyped = key => { try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
}
catch {
    return [];
} };
const saveTyped = (key, list) => { try {
    localStorage.setItem(key, JSON.stringify(list));
}
catch { /* storage full or off: a past search is a convenience */ } };
/** Text with the matched characters in bold. */
function marked(text, positions = [], from = 0) {
    const set = new Set(positions.map(p => p - from)), out = [];
    let run = '', on = false;
    const flush = () => { if (run)
        out.push(on ? h('b', {}, run) : run); run = ''; };
    for (let i = 0; i < text.length; i++) {
        if (set.has(i) !== on) {
            flush();
            on = !on;
        }
        run += text[i];
    }
    flush();
    return out;
}
const CLOUD_GROUPS = () => ({ orgs: l10n('workbench.ui.organizations', 'Organizations'), threads: l10n('workbench.ui.search-threads', 'Threads'), files: l10n('workbench.ui.search-account-files', 'Your account’s files'), contacts: l10n('workbench.ui.search-contacts-group', 'Contacts'), offers: l10n('workbench.ui.marketplace', 'Marketplace') });
const CLOUD_ICONS = { orgs: 'person', threads: 'chat', files: 'file', contacts: 'contacts', offers: 'store' };

/**
 * Draw Search into a sheet's `body`. `ctx`:
 *   storeKey                 browser key for this folder's past searches
 *   files                    () → Promise<paths>  the project's files (the palette's walk, kept a few seconds)
 *   suggestionInputs(repaint) → { worlds, threads, contacts, recent, paths }   `threads`, `contacts` and `paths` may
 *                              arrive later: repaint is called when they do
 *   onRecents(fn) → off      a file was opened
 *   worlds() → [{ id, name, kind }];  apps() → [{ id, name, icon }]
 *   locate(q) → Promise<{ [domain]: [{ title, subtitle?, href? }] }> | null   signed in only
 *   open: { file(path), world(id), app(id), page(href), web(query) }   each after the sheet closed
 *   initialQuery?            pre-fill the search field and show results immediately on open
 *   onQueryChange?(q)        notified when the query changes (typing or picking a suggestion)
 */
export function renderSearchSheet(body, sheet, ctx) {
    const initial = typeof ctx.initialQuery === 'string' ? ctx.initialQuery : '';
    let query = initial, active = 0, rows = [], cloud = null, cloudFor = '', timer = null, alive = true, projectPaths = null;
    const field = h('input', { class: 'sheet-search-field', type: 'text', 'data-autofocus': '', autocomplete: 'off', spellcheck: false, placeholder: ctx.locate ? l10n('workbench.ui.search-everything-placeholder', 'Search files, worlds, apps, threads, contacts…') : l10n('workbench.ui.search-project-placeholder', 'Search files, worlds and apps…'), 'aria-label': l10n('workbench.ui.search-anchor', 'Search') });
    field.value = initial;
    const list = h('div', { class: 'sheet-list', role: 'listbox' });
    body.append(h('label', { class: 'sheet-search' }, icon('search', 16), field), list);
    const open = (row) => {
        if (query.trim())
            saveTyped(ctx.storeKey, rememberSearch(loadTyped(ctx.storeKey), query));
        sheet.close();
        row.go();
    };
    const rowEl = (row, i) => {
        const hover = row.appId ? ctx.hoverApp?.(row.appId) : null;
        const b = button([h('span', { class: 'sheet-row-glyph' }, icon(row.icon, 16)), h('span', { class: 'sheet-row-title' }, row.title), row.sub ? h('span', { class: 'sheet-row-sub' }, row.sub) : null, row.hint ? h('span', { class: 'sheet-row-hint' }, row.hint) : null], () => row.pick ? row.pick() : open(row), { class: 'sheet-row' + (i === active ? ' active' : ''), role: 'option', 'data-kind': row.kind, title: row.tip ?? '', ...(hover ?? {}) });
        b.addEventListener('pointermove', () => { if (active !== i) {
            active = i;
            mark();
        } });
        return b;
    };
    const mark = () => list.querySelectorAll('.sheet-row').forEach((b, i) => b.classList.toggle('active', i === active));
    const label = text => h('div', { class: 'sheet-label' }, text);
    function paintSuggestions() {
        const inputs = ctx.suggestionInputs(() => { if (alive && !query.trim())
            paintSuggestions(); });
        const said = { typed: l10n('workbench.ui.recent-search', 'Recent search'), world: l10n('workbench.ui.world', 'World'), thread: l10n('workbench.ui.your-thread', 'Your thread'), folder: l10n('workbench.ui.folder-worked-in', 'Folder you worked in'), contact: l10n('workbench.ui.contact', 'Contact') };
        const glyph = { typed: 'search', world: 'box', thread: 'chat', folder: 'folder', contact: 'contacts', kind: 'file' };
        rows = suggestedSearches({ typed: loadTyped(ctx.storeKey), ...inputs }).map(s => ({
            kind: s.kind, icon: glyph[s.kind], title: s.query, sub: s.sub ?? null,
            hint: s.kind === 'kind' ? l10n('workbench.ui.count-files-of-kind', '{count, plural, one {# file} other {# files}}', { count: s.count }) : said[s.kind],
            // The account's own things open what they name. The rest fill the field, so the search shows everything
            // that matches the words (`suggestedSearches` gives an account row its href and nothing else).
            ...(s.href ? { go: () => ctx.open.page(s.href) } : { pick: () => { field.value = s.query; query = s.query; active = 0; ctx.onQueryChange?.(query); paintResults(); ask(); field.focus(); } })
        }));
        active = Math.min(active, Math.max(0, rows.length - 1));
        list.replaceChildren(...(rows.length ? [label(l10n('workbench.ui.suggested-searches', 'Suggested')), ...rows.map(rowEl)] : [h('div', { class: 'sheet-empty' }, l10n('workbench.ui.search-nothing-to-suggest-in-this-folder', 'Type to search this folder’s files, worlds and apps.'))]));
    }
    function paintResults() {
        const q = query.trim();
        if (!q)
            return paintSuggestions();
        const groups = [];
        const files = rankFileLists([{ where: 'project', paths: projectPaths ?? [] }], q, { limit: PER_GROUP }).map(hit => {
            // The file by its shown name and its kind's icon (file-names.js); a match is marked where the name starts the file's.
            const cut = hit.path.lastIndexOf('/'), name = hit.path.slice(cut + 1), dir = cut < 0 ? '' : hit.path.slice(0, cut), shown = shownName(hit.path);
            return { kind: 'file', icon: kindIcon(hit.path), title: marked(shown, name.startsWith(shown) ? hit.positions : [], hit.path.length - name.length), sub: [developerMode() ? null : kindLabel(hit.path), dir || null].filter(Boolean).join(' · ') || null, go: () => ctx.open.file(hit.path) };
        });
        if (files.length)
            groups.push([l10n('workbench.ui.search-project-files', 'Files'), files]);
        const scored = (items, name) => items.map(x => ({ x, m: fuzzy(q, name(x)) })).filter(r => r.m).sort((a, b) => b.m.score - a.m.score).slice(0, PER_GROUP);
        const worlds = scored(ctx.worlds(), w => w.name ?? w.id).map(({ x, m }) => ({ kind: 'world', icon: 'box', title: marked(x.name ?? x.id, m.positions), hint: isDesign({ address: x.id }) ? l10n('workbench.ui.design', 'Design') : l10n('workbench.ui.physical-world', 'Physical world'), go: () => ctx.open.world(x.id) }));
        if (worlds.length)
            groups.push([l10n('workbench.ui.search-worlds', 'Worlds'), worlds]);
        const apps = scored(ctx.apps(), a => a.name).map(({ x, m }) => ({ kind: 'app', appId: x.id, icon: appIcon(x.icon ?? 'apps'), title: marked(x.name, m.positions), go: () => ctx.open.app(x.id) }));
        if (apps.length)
            groups.push([l10n('workbench.ui.apps-anchor', 'Apps'), apps]);
        // The web is always one row away: the web search editor, asking this query (editors/web-search.js).
        if (ctx.open.web)
            groups.push([l10n('workbench.ui.web-search', 'Web search'), [{ kind: 'web', icon: 'search', title: l10n('workbench.ui.web-search-for', 'Search the web for “{query}”', { query: q }), go: () => ctx.open.web(q) }]]);
        if (cloud && cloudFor === q) {
            const names = CLOUD_GROUPS();
            for (const [domain, hits] of Object.entries(cloud))
                if (Array.isArray(hits) && hits.length)
                    groups.push([names[domain] ?? domain, hits.slice(0, PER_GROUP).filter(x => x?.title).map(x => ({ kind: `cloud:${domain}`, icon: CLOUD_ICONS[domain] ?? 'cloud', title: String(x.title), sub: x.subtitle ? String(x.subtitle) : null, go: () => x.href ? ctx.open.page(String(x.href)) : null }))]);
        }
        rows = groups.flatMap(([, r]) => r);
        active = Math.min(active, Math.max(0, rows.length - 1));
        let i = 0;
        const pending = ctx.locate && cloudFor !== q;
        list.replaceChildren(...groups.flatMap(([name, r]) => [label(name), ...r.map(row => rowEl(row, i++))]), ...(rows.length ? [] : [h('div', { class: 'sheet-empty' }, pending ? l10n('workbench.ui.searching', 'Searching…') : l10n('workbench.ui.nothing-matches-query', 'Nothing matches “{query}”.', { query: q }))]));
    }
    function ask() {
        const q = query.trim();
        clearTimeout(timer);
        if (!ctx.locate || !q)
            return;
        timer = setTimeout(() => {
            void ctx.locate(q).then(domains => { if (!alive || query.trim() !== q)
                return; cloud = domains ?? {}; cloudFor = q; paintResults(); }, () => { if (alive && query.trim() === q) {
                cloud = {};
                cloudFor = q;
                paintResults();
            } });
        }, CLOUD_PAUSE_MS);
    }
    field.addEventListener('input', () => { query = field.value; active = 0; ctx.onQueryChange?.(query); paintResults(); ask(); });
    field.addEventListener('keydown', e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (rows.length) {
                active = (active + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length;
                mark();
                list.querySelectorAll('.sheet-row')[active]?.scrollIntoView({ block: 'nearest' });
            }
        }
        else if (e.key === 'Enter' && rows[active]) {
            e.preventDefault();
            const row = rows[active];
            row.pick ? row.pick() : open(row);
        }
    });
    // The palette's cached file walk; results repaint when it lands.
    void Promise.resolve(ctx.files()).then(paths => { projectPaths = paths ?? []; if (alive && query.trim())
        paintResults(); }, () => { projectPaths = []; });
    if (query.trim()) {
        paintResults();
        ask();
    }
    else
        paintSuggestions();
    // Redraw on a file opened elsewhere (event) and every minute.
    const off = ctx.onRecents?.(() => { if (alive && !query.trim())
        paintSuggestions(); });
    const every = setInterval(() => { if (alive && !query.trim())
        paintSuggestions(); }, REFRESH_MS);
    return () => { alive = false; clearTimeout(timer); clearInterval(every); off?.(); };
}
