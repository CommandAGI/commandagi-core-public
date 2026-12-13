/**
 * The map (docs/home.md § the map): an app's files on a sphere, laid out by what they are about
 * (domain/world/embeddings.js decides; the bundled part `embeddings-sphere` renders with the 3D app's three.js). It is
 * a view of its own, which the Home's ⋯ menu opens ("Map"), never a section of the Home's stack. This
 * module draws the frame around the sphere: the heading with its count, the search, the tools (lasso, fit, rotate),
 * the stage the part mounts in, the hover card, the legend of clusters, the honest states (loading, failed, nothing,
 * too few), and what a click or a lasso puts in the right dock (the file, its neighbours, open).
 *
 * `ctx`: { key (what the view is kept by: the pane), filter: { checked() → [kind] (none: every kind), set(kinds) } (the
 * filter of kinds, kind-filter.js; the shell keeps it in the pane's state), by ('cluster' | 'type': what colours the
 * points unless the person chose a code depth or tags in the colour menu), theme() → 'dark' | 'light', read() → { status: 'loading' | 'ready' | 'error', points, clusters, pending?,
 * error?, kinds? (the folder's files by kind), total?, cap? } (docs/embeddings.md § the API), retry(), neighbours(id) →
 * Promise<[{ id, similarity }] | null> (null: the file has no vector yet; a rejection: the read failed, and its reason
 * is said; the layout's nearest stand in either way), open(point),
 * picture(point) → { url } | { text } | Promise | null (the shell's preview of the file), glyph(point) →
 * an icon name, mount(host, scene) → Promise<dispose> (the part; `scene.onReady(api)` gives the sphere's api),
 * details(node | null) (the right dock's Details: null clears what this view put there), reducedMotion() → bool }.
 * Returns { paint() (the data may have changed), dispose() }. The sphere survives a repaint: only its buffers change.
 */
import { viewerState, seriesOf, seriesNames, seriesColor, groupOf, CODE_DEPTHS, pointBuffers, pointPixels, nearestOnSphere, lassoSelect, searchPoints, pointName, pointHint, pointFolder, uniqueNames, capOf, TOO_FEW } from '../../domain/world/embedding-map.js';
import { kindFilter } from './kind-filter.js';
import { h, tool, retool, markLoading } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { developerMode } from './file-names.js';
/** A point's name as the shell shows file names (file-names.js). */
const shownPoint = p => pointName(p, { developer: developerMode() });

const kepts = new WeakMap();
const same = (a, b) => a.length === b.length && a.every((p, i) => p === b[i]);

/**
 * A file's picture as the Home draws it (`ctx.picture`: the shell's preview of the file, an image or its first lines), else
 * the platform's stored thumbnail, else the type's glyph (`ctx.glyph`). A picture that does not load (a thumbnail not
 * drawn yet answers 404) gives its place back to the glyph. The map's and the graph's hover cards and docks draw files so.
 */
export function filePlate(ctx, p, cls, size = 20) {
    const glyph = () => icon(ctx.glyph?.(p) ?? 'dot', size);
    const el = h('span', { class: `${cls} map-plate` }, glyph());
    const back = () => { el.replaceChildren(glyph()); el.classList.remove('drawn'); };
    const drawn = v => v?.url ? h('img', { src: v.url, alt: '', draggable: false, onError: back }) : v?.text ? h('pre', {}, v.text) : null;
    const put = v => { const n = drawn(v ?? (p.thumbnail ? { url: p.thumbnail } : null)); if (n) { el.replaceChildren(n); el.classList.add('drawn'); } };
    let shot = null;
    try {
        shot = ctx.picture?.(p) ?? null;
    }
    catch {
        shot = null;
    }
    if (shot && typeof shot.then === 'function')
        void shot.then(put, () => put(null));
    else
        put(shot);
    return el;
}

export function renderEmbeddings(el, ctx) {
    const key = ctx.key ?? el;
    let kept = kepts.get(key);
    if (!kept) {
        kept = { el, points: [], clusters: [], colour: null, colourMenu: false, api: null, mounting: null, dispose: null, host: null, selected: null, neighbours: [], many: [], lasso: false, rotating: true, query: '', lost: null, stale: '', legendOpen: false, watch: null };
        kepts.set(key, kept);
    }
    kept.el = el;
    const theme = () => ctx.theme?.() ?? 'dark';
    // What colours the points: the person's choice in the colour menu (`code:<depth>` or 'tag'), else the shell's.
    const by = () => kept.colour ?? ctx.by;
    const grouped = () => by() !== 'cluster';
    const colorFor = () => { const slots = seriesOf(kept.points, kept.clusters, by()); return p => seriesColor(slots.get(p.id) ?? -1, theme()); };
    const byIndex = id => kept.points.findIndex(p => p.id === id);
    const pointOf = id => kept.points.find(p => p.id === id) ?? null;

    /** The buffers and labels the sphere draws now (after a load, a theme change, a repaint with other points). */
    const feed = () => {
        if (!kept.api)
            return;
        const stamp = `${kept.points.length}\n${kept.points.map(p => p.id).join('\n')}\n${theme()}\n${by()}`;
        if (stamp === kept.stale)
            return;
        // A theme change recolours the points here and the shell's own colours in the scene.
        if (kept.theme && kept.theme !== theme())
            kept.api.setTheme?.(theme());
        kept.theme = theme();
        kept.stale = stamp;
        kept.api.setPoints({ ...pointBuffers(kept.points, { colorOf: colorFor(), sizeOf: pointPixels }), count: kept.points.length, points: kept.points.map(p => p.position) });
        // On the new tab the series are the types (or the code groups, the tags the person chose): their labels sit at
        // each group's mean, so the sphere still names its regions. A label's rank is how many files it names: where two
        // would overlap, the larger shows.
        kept.api.setLabels(grouped() ? groupLabels() : clusterNames().map((label, i) => ({ id: kept.clusters[i].id, label, position: kept.clusters[i].centroid, rank: kept.clusters[i].size ?? 0 })));
        mark();
    };
    /** A cluster's name: the label the model wrote, or its place while none is written yet. */
    const clusterNames = () => uniqueNames(kept.clusters, i => l10n('workbench.ui.map-cluster-unnamed', 'Cluster {n}', { n: i + 1 }));
    const clusterName = (c, i) => clusterNames()[i] ?? l10n('workbench.ui.map-cluster-unnamed', 'Cluster {n}', { n: i + 1 });
    const groupLabels = () => seriesNames(kept.points, kept.clusters, by()).map(t => {
        const of = kept.points.filter(p => groupOf(p, by()) === t), m = [0, 0, 0];
        for (const p of of)
            for (let i = 0; i < 3; i++)
                m[i] += p.position?.[i] ?? 0;
        const l = Math.hypot(...m) || 1;
        return { id: `${by()}:${t}`, label: t, position: m.map(x => x / l), rank: of.length };
    });
    const mark = () => kept.api?.highlight({ selected: kept.selected == null ? null : byIndex(kept.selected), neighbours: kept.neighbours.map(byIndex).filter(i => i >= 0), many: kept.many.map(byIndex).filter(i => i >= 0) });

    /** A click on a point: its neighbours light up, the right dock shows it, open is offered. */
    const select = async id => {
        kept.selected = id;
        kept.many = [];
        kept.neighbours = [];
        mark();
        paint();
        if (id == null)
            return void ctx.details?.(null);
        const point = pointOf(id);
        if (!point)
            return;
        // The data's neighbours (the cosine of the vectors). Null: the file has no vector yet. A failed read is said
        // with its reason: the layout's nearest stand in either way, and the dock says which it shows.
        let near = null, layout = false, failed = null;
        try {
            near = await ctx.neighbours?.(id);
        }
        catch (e) {
            near = null;
            failed = String(e?.message ?? e);
        }
        if (!near) {
            near = nearestOnSphere(kept.points, id, 12);
            layout = true;
        }
        if (kept.selected !== id)
            return;
        kept.neighbours = near.map(n => n.id).filter(n => pointOf(n));
        mark();
        ctx.details?.(detailsOf(point, near, layout, failed));
    };
    /** A neighbour's row: its picture, its name, its kind and folder, and how alike it is. A click opens the file. */
    const neighbourRow = (n, p, layout) => h('li', {}, h('button', { type: 'button', class: 'map-neighbour', 'data-map-neighbour': p.id, title: p.address ?? '', translate: false, onClick: () => ctx.open?.(p) },
        plate(p, 'map-neighbour-picture', 12),
        h('span', { class: 'map-neighbour-words' }, h('span', { class: 'map-neighbour-title' }, shownPoint(p)), h('small', { class: 'map-neighbour-hint' }, pointHint(p))),
        Number.isFinite(n.similarity) ? h('small', { class: 'mono map-neighbour-score', title: layout ? l10n('workbench.ui.map-similarity-layout-title', 'How near on the sphere: the cosine of their places') : l10n('workbench.ui.map-similarity-title', 'How alike the two files are: the cosine of their vectors') }, n.similarity.toFixed(2)) : null),
        // The secondary act: show it on the map (fly there and select it).
        h('button', { type: 'button', class: 'map-neighbour-find', 'data-map-find': p.id, title: l10n('workbench.ui.map-show-on-map', 'Show on the map'), 'aria-label': l10n('workbench.ui.map-show-on-map', 'Show on the map'), onClick: () => { kept.api?.flyTo(p.position); void select(p.id); } }, icon('crosshair', 12)));
    const detailsOf = (point, near, layout, failed = null) => {
        const rows = near.map(n => ({ n, p: pointOf(n.id) })).filter(r => r.p);
        return h('div', { class: 'map-details', 'data-map-details': point.id },
            plate(point, 'map-details-picture'),
            h('h2', { translate: false }, shownPoint(point)),
            h('dl', { class: 'map-details-rows' },
                h('dt', {}, l10n('workbench.ui.map-type', 'Type')), h('dd', { translate: false }, String(point.type ?? '')),
                h('dt', {}, l10n('workbench.ui.map-folder', 'Folder')), h('dd', { class: 'mono', translate: false }, pointFolder(point)),
                point.cluster != null ? [h('dt', {}, l10n('workbench.ui.map-cluster', 'Cluster')), h('dd', { translate: false }, clusterName(kept.clusters.find(c => c.id === point.cluster), kept.clusters.findIndex(c => c.id === point.cluster)))] : null,
                h('dt', {}, l10n('workbench.ui.map-address', 'Address')), h('dd', { class: 'mono', translate: false }, String(point.address ?? ''))),
            h('div', { class: 'map-details-actions' },
                h('button', { type: 'button', class: 'map-open', 'data-map-open': point.id, onClick: () => ctx.open?.(point) }, icon('external', 12), l10n('workbench.ui.open', 'Open')),
                // A site opens as its file in the Sites app; its live address is the secondary action.
                ctx.liveUrl?.(point) ? h('button', { type: 'button', class: 'map-open map-visit', 'data-map-visit': point.id, title: ctx.liveUrl(point), onClick: () => ctx.visit?.(point) }, icon('globe', 12), l10n('workbench.ui.map-visit-live', 'Visit live site')) : null),
            h('h3', {}, layout ? l10n('workbench.ui.map-nearest-by-layout', 'Nearest on the sphere') : l10n('workbench.ui.map-neighbours', 'Neighbours')),
            failed ? h('p', { class: 'start-fail', role: 'status', 'data-map-neighbours-failed': '' }, l10n('workbench.ui.map-neighbours-failed', 'The neighbours did not load ({reason}): these are the nearest on the sphere', { reason: failed })) : null,
            rows.length ? h('ul', { class: 'map-neighbours' }, rows.map(({ n, p }) => neighbourRow(n, p, layout)))
                : h('p', { class: 'start-none' }, l10n('workbench.ui.map-no-neighbours', 'None named')));
    };
    /** A lasso's take: how many, which, and open for each. */
    const selectMany = ids => {
        kept.selected = null;
        kept.neighbours = [];
        kept.many = ids;
        const taken = ids.map(pointOf).filter(Boolean);
        mark();
        paint();
        if (!ids.length)
            return void ctx.details?.(null);
        ctx.details?.(h('div', { class: 'map-details', 'data-map-selection': String(taken.length) },
            h('h2', {}, l10n('workbench.ui.map-selected-count', '{count, plural, one {# file} other {# files}} selected', { count: taken.length })),
            h('div', { class: 'map-details-actions' }, h('button', { type: 'button', class: 'map-open', 'data-map-clear': '', onClick: () => selectMany([]) }, icon('x', 12), l10n('workbench.ui.map-clear-selection', 'Clear'))),
            h('ul', { class: 'map-neighbours' }, taken.slice(0, 60).map(p => h('li', {}, h('button', { type: 'button', class: 'map-neighbour', 'data-map-neighbour': p.id, title: p.address ?? '', translate: false, onClick: () => { kept.api?.flyTo(p.position); void select(p.id); } }, h('span', { class: 'map-swatch', style: { background: colorFor()(p) } }), h('span', { class: 'map-neighbour-title' }, shownPoint(p)), h('small', { class: 'mono' }, String(p.type ?? ''))))),
                taken.length > 60 ? h('li', { class: 'map-more' }, l10n('workbench.ui.map-and-more', 'and {count} more', { count: taken.length - 60 })) : null)));
    };

    /**
     * The hover card: the file as the Home's cards show it (its picture, its name, and its kind and folder in small text)
     * beside the pointer. The label of the point's cluster shows while the card does, if it gave way to another.
     */
    let card = null;
    const seriesId = p => { if (!grouped()) return p.cluster; const g = groupOf(p, by()); return g == null ? null : `${by()}:${g}`; };
    const hover = (index, at) => {
        card?.remove();
        card = null;
        const stage = kept.el.querySelector('.map-stage'), p = kept.points[index];
        kept.api?.showLabel?.(p && at ? seriesId(p) ?? null : null);
        if (!stage || !p || !at)
            return;
        card = h('div', { class: 'map-card', role: 'tooltip', 'data-map-card': p.id, translate: false }, plate(p, 'map-card-picture', 24), h('div', { class: 'map-card-words' }, h('span', { class: 'map-card-title' }, shownPoint(p)), h('small', { class: 'map-card-hint' }, pointHint(p))));
        stage.append(card);
        const w = stage.clientWidth || 600, hgt = stage.clientHeight || 320;
        const left = Math.min(Math.max(8, at.x + 14), Math.max(8, w - 228)), top = at.y + 14 > hgt - 200 ? Math.max(8, at.y - 200) : at.y + 14;
        Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
    };
    const plate = (p, cls, size) => filePlate(ctx, p, cls, size);

    /** The part, mounted once per host; its api arrives through onReady. */
    const ensureSphere = host => {
        if (kept.host === host && (kept.api || kept.mounting))
            return;
        kept.dispose?.();
        kept.dispose = null;
        kept.api = null;
        kept.host = host;
        kept.stale = '';
        kept.lost = null;
        const scene = {
            reducedMotion: !!ctx.reducedMotion?.(),
            theme: theme(),
            onReady: api => { if (kept.host !== host) return; kept.api = api; api.setAutoRotate(kept.rotating && !ctx.reducedMotion?.()); api.setLasso(kept.lasso); feed(); },
            onHover: (index, at) => hover(index, at),
            onSelect: index => void select(index == null ? null : kept.points[index]?.id ?? null),
            onLasso: polygon => selectMany(lassoSelect(kept.points, polygon, p => kept.api?.project(p.position) ?? null)),
            onLost: reason => { kept.lost = reason; kept.api = null; paint(); },
        };
        kept.mounting = Promise.resolve().then(() => ctx.mount(host, scene)).then(dispose => { if (kept.host === host) kept.dispose = dispose; else dispose?.(); }, e => { kept.lost = e?.message ?? String(e); paint(); }).finally(() => { kept.mounting = null; });
    };

    /**
     * The legend shows two lines of chips at most. What does not fit folds into "+N more", which opens the whole list
     * (scrolling down, never sideways). The lines are read from where the browser put the chips.
     */
    const fold = () => {
        const f = kept.fold;
        if (!f)
            return;
        const { legend, chips, more } = f;
        for (const c of chips)
            c.hidden = false;
        more.hidden = true;
        legend.classList.toggle('open', kept.legendOpen);
        const rowOf = c => c.offsetTop - chips[0].offsetTop;
        const lineHeight = Math.max(1, chips[0].offsetHeight || 1);
        const line = c => Math.round(rowOf(c) / (lineHeight + 4));
        const cut = chips.findIndex(c => line(c) >= 2);
        if (cut < 0)
            return;
        const label = () => { more.replaceChildren(kept.legendOpen ? l10n('workbench.ui.map-legend-less', 'Fewer') : l10n('workbench.ui.map-legend-more', '+{count} more', { count: chips.length - shown }), icon(kept.legendOpen ? 'chevron-up' : 'chevron-down', 12)); more.setAttribute('aria-expanded', String(kept.legendOpen)); };
        let shown = cut;
        more.hidden = false;
        if (kept.legendOpen)
            return label();
        for (let i = shown; i < chips.length; i++)
            chips[i].hidden = true;
        // The button takes the place of the last chips of the second line until it sits on that line too.
        label();
        while (shown > 0 && line(more) >= 2) {
            chips[--shown].hidden = true;
            label();
        }
    };

    /**
     * The colour menu (a tool in the map's toolbar): colour the points as the shell does (by cluster, or by kind), by
     * classification code cut to a depth (2: a NAICS sector … 6: a national industry), or by tag. A choice repaints.
     */
    const colourTool = () => {
        const choose = colour => { kept.colour = colour; kept.colourMenu = false; kept.legendOpen = false; paint(); };
        const depth = kept.colour?.startsWith('code:') ? Number(kept.colour.slice(5)) : 2;
        const item = (colour, words, attrs = {}) => h('button', { type: 'button', role: 'menuitemradio', class: 'map-colour-item', 'aria-checked': String((kept.colour ?? null) === colour), 'data-map-colour-by': colour ?? 'default', onClick: () => choose(colour), ...attrs }, words);
        const depths = h('select', { class: 'map-colour-depth', 'data-map-colour-depth': '', 'aria-label': l10n('workbench.ui.map-colour-code-depth', 'Code depth'), title: l10n('workbench.ui.map-colour-code-depth-title', 'How many characters of the code make a group: 2 is a NAICS sector, 6 a national industry'), onChange: () => choose(`code:${depths.value}`) },
            CODE_DEPTHS.map(d => h('option', { value: String(d), selected: d === depth }, String(d))));
        const menu = kept.colourMenu ? h('div', { class: 'map-colour-menu', role: 'menu', 'data-map-colour-menu': '' },
            item(null, l10n('workbench.ui.map-colour-default', 'Clusters or kinds')),
            h('div', { class: 'map-colour-row' }, item(`code:${depth}`, l10n('workbench.ui.map-colour-code', 'Code'), { 'aria-checked': String(!!kept.colour?.startsWith('code:')) }), depths),
            item('tag', l10n('workbench.ui.map-colour-tag', 'Tag'))) : null;
        const button = tool('palette', l10n('workbench.ui.map-colour-by', 'Colour by'), () => { kept.colourMenu = !kept.colourMenu; paint(); }, { title: l10n('workbench.ui.map-colour-by-title', 'Colour the points by cluster or kind, by classification code, or by tag'), 'aria-haspopup': 'menu', 'aria-expanded': String(kept.colourMenu), 'aria-pressed': String(kept.colour != null), 'data-map-colour': kept.colour ?? 'default' });
        return h('span', { class: 'map-colour' }, button, menu);
    };

    const paint = () => {
        if (!el.isConnected && el.dataset.painted)
            return;
        el.dataset.painted = '1';
        const { status = 'ready', points = [], clusters = [], pending = 0, error = null, kinds: counts = null, total = 0, cap = 0 } = ctx.read?.() ?? {};
        if (!same(points, kept.points) || !same(clusters, kept.clusters)) {
            kept.points = points;
            kept.clusters = clusters;
            if (kept.selected != null && !pointOf(kept.selected))
                kept.selected = null;
        }
        const state = viewerState({ status, points, clusters, pending, error });
        el.dataset.embeddings = state;
        // A repaint while the person types in the search keeps the frame: the sphere is fed, the field keeps its focus.
        if (state === 'ready' && kept.host?.isConnected && el.querySelector('[data-map-search]') === document.activeElement)
            return void feed();
        const checked = ctx.filter?.checked() ?? [];
        const title = checked.length ? l10n('workbench.ui.map-of-kinds', 'Map of {kinds}', { kinds: checked.join(', ') }) : l10n('workbench.ui.map-of-everything', 'Map of everything');
        // The count, how many files of the query still wait for a vector (the data embeds them in the background), and
        // the cap when the query holds more files than the data answers.
        const capped = capOf({ shown: points.length, total, cap });
        const note = state === 'ready' ? [by() !== 'cluster' && by() !== 'type'
            ? l10n('workbench.ui.map-count-by-group', '{count, plural, one {# file} other {# files}} · {groups, plural, one {# group} other {# groups}}', { count: points.length, groups: seriesNames(points, clusters, by()).length })
            : by() === 'type'
            ? l10n('workbench.ui.map-count-by-type', '{count, plural, one {# file} other {# files}} · {types, plural, one {# type} other {# types}}', { count: points.length, types: seriesNames(points, clusters, 'type').length })
            : l10n('workbench.ui.map-count-clusters', '{count, plural, one {# file} other {# files}} · {clusters, plural, one {# cluster} other {# clusters}}', { count: points.length, clusters: clusters.length }),
            pending > 0 ? l10n('workbench.ui.map-pending', '{count, plural, one {# file waits} other {# files wait}} for a vector', { count: pending }) : null].filter(Boolean).join(' · ') : null;
        const capNote = state === 'ready' && capped.capped ? h('span', { class: 'start-note map-capped', 'data-map-capped': String(capped.total) }, l10n('workbench.ui.map-capped', 'The {cap} most recently changed of {total} files: check kinds to see the rest', { cap: capped.cap, total: capped.total })) : null;
        const search = h('input', { type: 'search', class: 'map-search', 'data-map-search': '', placeholder: l10n('workbench.ui.map-search-placeholder', 'Find a file on the map…'), 'aria-label': l10n('workbench.ui.map-search', 'Find on the map'), value: kept.query, autocomplete: 'off',
            onInput: () => { kept.query = search.value; found.replaceChildren(...hits()); },
            onKeydown: e => { if (e.key === 'Enter') { const first = searchPoints(kept.points, kept.query, 1)[0]; if (first) go(first); } else if (e.key === 'Escape') { kept.query = ''; search.value = ''; found.replaceChildren(); } } });
        const go = p => { kept.query = ''; search.value = ''; found.replaceChildren(); kept.api?.flyTo(p.position); void select(p.id); };
        const hits = () => searchPoints(kept.points, kept.query, 8).map(p => h('li', {}, h('button', { type: 'button', class: 'map-hit', 'data-map-hit': p.id, translate: false, onClick: () => go(p) }, h('span', { class: 'map-swatch', style: { background: colorFor()(p) } }), h('span', { class: 'map-hit-title' }, shownPoint(p)), h('small', { class: 'mono' }, String(p.type ?? '')))));
        const found = h('ul', { class: 'map-found', 'data-map-found': '' }, ...hits());
        const lasso = tool('crosshair', l10n('workbench.ui.map-lasso', 'Lasso'), () => { kept.lasso = !kept.lasso; lasso.setAttribute('aria-pressed', String(kept.lasso)); kept.api?.setLasso(kept.lasso); }, { title: l10n('workbench.ui.map-lasso-title', 'Draw around a group of files to select it'), 'aria-pressed': String(kept.lasso), 'data-map-lasso': '' });
        const fit = tool('fit', l10n('workbench.ui.map-fit', 'Fit'), () => { kept.api?.fit(); void select(null); }, { title: l10n('workbench.ui.map-fit-title', 'The whole sphere, nothing selected'), 'data-map-fit': '' });
        const rotate = tool(kept.rotating ? 'pause' : 'play', kept.rotating ? l10n('workbench.ui.map-rotate-pause', 'Hold still') : l10n('workbench.ui.map-rotate-play', 'Turn'), () => { kept.rotating = !kept.rotating; retool(rotate, kept.rotating ? 'pause' : 'play', kept.rotating ? l10n('workbench.ui.map-rotate-pause', 'Hold still') : l10n('workbench.ui.map-rotate-play', 'Turn')); kept.api?.setAutoRotate(kept.rotating && !ctx.reducedMotion?.()); }, { title: l10n('workbench.ui.map-rotate-title', 'The sphere turns on its own while nothing is touched'), 'data-map-rotate': '' });
        const tools = state === 'ready' ? h('div', { class: 'map-tools toolbar' }, lasso, fit, rotate, colourTool()) : null;
        const head = h('h3', {}, title, note ? h('span', { class: 'start-note', 'data-map-note': '' }, note) : null, capNote, state === 'ready' ? h('div', { class: 'map-search-box' }, search, found) : null, tools);
        // The filter of kinds (kind-filter.js): shown once the data has counted the folder's kinds, in every state but a
        // first load, so a map of no files of the kinds checked can still change its kinds.
        const typeSlots = new Map(seriesNames(points, clusters, 'type').map((t, i) => [t, i]));
        const byType = by() === 'type';
        const filterShown = !!ctx.filter && Array.isArray(counts);
        const filter = filterShown ? kindFilter({ counts, checked, onChange: kinds => ctx.filter.set(kinds), colorOf: kind => byType && typeSlots.has(kind) ? seriesColor(typeSlots.get(kind), theme()) : null }) : null;
        if (state === 'loading') {
            el.replaceChildren(markLoading(null, { ariaLabel: l10n('workbench.ui.map-loading', 'Laying out the map…'), 'data-map-loading': '' }));
            kept.fold = null;
            kept.watch?.disconnect?.();
            kept.watch = null;
            if (kept.dispose) {
                kept.dispose();
                kept.dispose = null;
                kept.api = null;
                kept.host = null;
            }
            return;
        }
        let body, legendFold = null;
        if (state === 'failed')
            body = h('div', { class: 'start-fail', role: 'alert', 'data-map-error': '' }, h('span', {}, l10n('workbench.ui.map-failed', 'The map did not load: {reason}', { reason: String(error ?? '') })), h('button', { type: 'button', class: 'start-more', 'data-map-retry': '', onClick: () => ctx.retry?.() }, l10n('workbench.ui.home-retry', 'Retry')));
        else if (state === 'empty')
            body = h('p', { class: 'start-none', 'data-map-empty': '' }, l10n('workbench.ui.map-empty', 'Nothing to map yet. What you make shows here.'));
        else if (state === 'waiting')
            body = h('p', { class: 'start-none', 'data-map-waiting': String(pending) }, l10n('workbench.ui.map-waiting', '{count, plural, one {# file waits} other {# files wait}} for a vector: the map comes when the first is placed', { count: pending }));
        else if (state === 'tiny')
            body = h('p', { class: 'start-none', 'data-map-tiny': String(points.length) }, points.length < TOO_FEW
                ? l10n('workbench.ui.map-too-few', '{count, plural, one {# file} other {# files}}: too few to map', { count: points.length })
                : l10n('workbench.ui.map-too-few-to-cluster', '{count, plural, one {# file} other {# files}}: too few to cluster', { count: points.length }));
        else {
            // The sphere's host is kept across paints: the WebGL view is made once and fed again.
            const host = kept.host?.isConnected || (kept.host && kept.el.contains(kept.host)) ? kept.host : h('div', { class: 'map-host', 'data-map-host': '' });
            const stage = h('div', { class: 'map-stage', 'data-map-stage': '' }, host,
                kept.lost ? h('div', { class: 'start-fail map-lost', role: 'alert', 'data-map-lost': '' }, h('span', {}, l10n('workbench.ui.map-could-not-draw', 'The map could not draw: {reason}', { reason: String(kept.lost) })), h('button', { type: 'button', class: 'start-more', 'data-map-redraw': '', onClick: () => { kept.host = null; kept.lost = null; paint(); } }, l10n('workbench.ui.home-retry', 'Retry'))) : null);
            const slots = seriesOf(points, clusters, by()), names = seriesNames(points, clusters, by()), shownNames = grouped() ? names : clusterNames(), labels = grouped() ? groupLabels() : [];
            const chips = names.map((name, i) => {
                const ids = points.filter(p => slots.get(p.id) === i).map(p => p.id), at = grouped() ? labels[i]?.position : clusters[i]?.centroid;
                return h('button', { type: 'button', role: 'listitem', class: 'map-chip', 'data-map-chip': grouped() ? name : clusters[i]?.id ?? name, translate: false, title: l10n('workbench.ui.map-chip-title', '{count, plural, one {# file} other {# files}}: fly there and light them up', { count: ids.length }), onClick: () => { if (at) kept.api?.flyTo(at); selectMany(ids); } }, h('span', { class: 'map-swatch', style: { background: seriesColor(i, theme()) } }), h('span', { class: 'map-chip-name' }, shownNames[i]), h('small', { class: 'mono' }, String(ids.length)));
            });
            // Coloured by code or tag, the points of none wear the neutral, and the legend says how many.
            const none = grouped() && !byType ? points.filter(p => groupOf(p, by()) == null).length : 0;
            if (none)
                chips.push(h('span', { role: 'listitem', class: 'map-chip map-chip-none', 'data-map-chip-none': String(none) }, h('span', { class: 'map-swatch', style: { background: seriesColor(-1, theme()) } }), h('span', { class: 'map-chip-name' }, by() === 'tag' ? l10n('workbench.ui.map-no-tag', 'No tag') : l10n('workbench.ui.map-no-code', 'No code')), h('small', { class: 'mono' }, String(none))));
            const more = h('button', { type: 'button', class: 'map-chip map-more-chip', 'data-map-legend-more': '', hidden: true, 'aria-expanded': String(kept.legendOpen), onClick: () => { kept.legendOpen = !kept.legendOpen; fold(); } });
            const legend = h('div', { class: kept.legendOpen ? 'map-legend open' : 'map-legend', role: 'list', 'data-map-legend': '' }, chips, more);
            // Coloured by kind, the filter's chips wear the kinds' colours and are the legend.
            legendFold = byType && filterShown ? null : { legend, chips, more };
            body = h('div', { class: 'map' }, stage, legendFold ? legend : null);
            queueMicrotask(() => { if (host.isConnected) ensureSphere(host); });
        }
        el.replaceChildren(head, filter ?? '', body);
        kept.fold = legendFold;
        kept.watch?.disconnect?.();
        kept.watch = null;
        if (legendFold) {
            fold();
            // The width decides where the legend folds: it folds again when the pane is resized.
            if (typeof ResizeObserver === 'function') {
                let width = legendFold.legend.clientWidth;
                kept.watch = new ResizeObserver(() => { if (legendFold.legend.clientWidth !== width) { width = legendFold.legend.clientWidth; fold(); } });
                kept.watch.observe(legendFold.legend);
            }
        }
        if (state === 'ready')
            feed();
        else if (kept.dispose) {
            kept.dispose();
            kept.dispose = null;
            kept.api = null;
            kept.host = null;
        }
    };
    paint();
    return { paint, dispose: () => { kept.watch?.disconnect?.(); kept.watch = null; card?.remove(); kept.dispose?.(); kept.dispose = null; kept.api = null; kept.host = null; kept.stale = ''; ctx.details?.(null); } };
}
