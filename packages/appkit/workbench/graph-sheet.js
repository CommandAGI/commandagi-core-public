/**
 * Global Graph workspace view: gives the 1M+ entity spherical embedding graph 100% of the main content area width,
 * and hoists Graph search, filters, pinned nodes, and display/projection controls into a Workbench LHS dock tab
 * (`region: 'left'`, `panelEl` / `ctx.contributePanel`).
 *
 * Mounts directly inside a regular workspace pane (`.detail-body.graph-page`).
 * Exposes a callable `dispose` handle with `.handleEscape()`, `.selectSection(id)`, `.setQuery(q)`, `.getState()`,
 * `.repaint()`, `.panelEl`, and `.mountPanel(el)`.
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';
import { renderGraph } from './graph-view.js';
import { filePlate } from './embeddings-view.js';
import { kindFilter } from './kind-filter.js';
import { developerMode } from './file-names.js';
import { seriesColor, pointName, pointFolder } from '../../domain/world/embedding-map.js';
import { edgeStyle, edgesAround } from '../../domain/world/graph-layout.js';
import { edgeFamily, EDGE_KINDS } from '../../domain/world/artifact-graph.js';
import {
    DEFAULT_GRAPH_CONFIG,
    GRAPH_COLOR_MODES,
    GRAPH_SCOPES,
    normalizeGraphConfig,
} from '../../domain/world/graph-config.js';

const shownPoint = p => pointName(p, { developer: developerMode() });
const asPoint = n => ({ ...n, type: n.type ?? (n.missing ? 'missing' : n.folder ? 'folder' : n.entity ? 'entity' : 'address') });

const kindWords = kind => {
    const family = edgeFamily(kind);
    if (family === 'flow')
        return String(kind).includes(':') ? l10n('workbench.ui.graph-flow-of', '{kind} flow', { kind: String(kind).slice('flow:'.length) }) : l10n('workbench.ui.graph-flows', 'Flows');
    return family === 'related-as' ? l10n('workbench.ui.graph-related-as', 'Related as {role}', { role: String(kind).slice('related-as:'.length) })
        : { 'placed-in': l10n('workbench.ui.graph-placed-in', 'Placed in'), 'defined-by': l10n('workbench.ui.graph-defined-by', 'Defined by'), 'run-of': l10n('workbench.ui.graph-run-of', 'Run of'), imports: l10n('workbench.ui.graph-imports', 'Imports'), 'links-to': l10n('workbench.ui.graph-links-to', 'Links to'), 'refers-to': l10n('workbench.ui.graph-refers-to', 'Refers to') }[family] ?? String(kind);
};

export const GRAPH_SHEET_SECTIONS = Object.freeze([
    'space',
    'pinned',
    'display',
]);

/** Build a clean toggle switch button (`role="switch"`, `aria-checked`). */
function gxToggle(checked, label, onChange, attrs = {}) {
    return h('button', {
        type: 'button',
        role: 'switch',
        class: 'gx-toggle',
        'aria-checked': String(Boolean(checked)),
        'aria-label': label,
        onClick: () => onChange(!checked),
        ...attrs,
    });
}

/**
 * Render the Global Graph workspace view into a pane container `body`.
 *
 * The main pane contains ONLY the full-width spherical graph space + optional node inspector (no second inner
 * sidebar). All Graph navigation/search/filters/pinned/display controls live in `handle.panelEl`, hoisted into the
 * Workbench LHS dock (`region: 'left'`).
 *
 * Accepts either `(body, ctx)` or `(body, sheet, ctx)`.
 */
export function renderGraphSheet(body, sheetOrCtx = null, maybeCtx = undefined) {
    const hasSheetArg = maybeCtx !== undefined || (sheetOrCtx && typeof sheetOrCtx.close === 'function' && typeof sheetOrCtx.read !== 'function');
    const sheet = hasSheetArg ? sheetOrCtx : null;
    const ctx = (hasSheetArg ? maybeCtx : sheetOrCtx) ?? {};
    let section = GRAPH_SHEET_SECTIONS.includes(ctx.initialSection) ? ctx.initialSection : 'space';
    let query = typeof ctx.initialQuery === 'string' ? ctx.initialQuery : '';
    let inspectorNode = null;
    let graphView = null;
    let alive = true;

    let displayCfg = normalizeGraphConfig(ctx.graphConfig);
    let pinnedIds = Array.isArray(ctx.initialPinned) ? [...new Set(ctx.initialPinned.filter(Boolean))] : [];
    let lastCamera = ctx.initialCamera ?? null;
    let selectedId = null;

    const theme = () => ctx.theme?.() ?? 'dark';

    const emitConfig = () => {
        ctx.onConfigChange?.({
            display: { ...displayCfg },
        });
    };

    const getState = () => ({
        section,
        query,
        pinned: [...pinnedIds],
        selected: selectedId,
        camera: graphView ? graphView.getState().camera : lastCamera,
        kinds: ctx.filter?.checked?.() ?? [],
        edges: ctx.edgeFilter?.checked?.() ?? [],
        period: ctx.period?.value?.() ?? '',
        folder: ctx.folder?.() ?? '',
    });

    const emitState = () => {
        ctx.onStateChange?.(getState());
    };

    // Main-content full-width graph shell (100% width; zero inner left sidebar).
    const root = h('div', { class: 'gx-shell gx-shell-full', 'data-graph-sheet': '', 'data-section': section });
    const spaceHost = h('section', { class: 'map-view gx-space-host', 'data-gx-space-host': '' });
    const inspectorEl = h('aside', { class: 'gx-inspector', 'data-gx-inspector': '', hidden: true });
    const spaceWrap = h('div', { class: 'gx-space-wrap' }, spaceHost, inspectorEl);
    root.append(spaceWrap);

    body.classList.add('gx-host');
    if (sheet)
        body.classList.add('sheet-body-page');
    body.append(root);

    // Persistent LHS dock panel element (contributed to Workbench left dock via `panels.contribute` / `ctx.contributePanel`).
    const panelEl = h('div', { class: 'gx-dock-panel', 'data-gx-dock-panel': '', 'data-section': section });

    const searchInput = h('input', {
        type: 'search',
        value: query,
        placeholder: l10n('workbench.ui.graph-sheet-search-placeholder', 'Search nodes…'),
        'aria-label': l10n('workbench.ui.graph-sheet-search-label', 'Search graph nodes'),
        'data-gx-search': '',
    });
    const searchClear = h('button', {
        type: 'button',
        class: 'gx-search-clear',
        'aria-label': l10n('workbench.ui.graph-sheet-search-clear', 'Clear search'),
        'data-gx-search-clear': '',
        hidden: !query,
        onClick: () => {
            query = '';
            searchInput.value = '';
            searchClear.hidden = true;
            applySearch();
            searchInput.focus();
        },
    }, icon('x', 13));
    const searchBox = h('label', { class: 'gx-search' }, icon('search', 14), searchInput, searchClear);
    const searchHitsEl = h('div', { class: 'gx-search-hits', 'data-gx-search-hits': '', hidden: true });
    const tabsEl = h('div', { class: 'gx-dock-tabs', role: 'tablist', 'aria-label': l10n('workbench.ui.graph-sheet-nav-label', 'Graph sections') });
    const dockBodyEl = h('div', { class: 'gx-dock-body', 'data-gx-dock-body': '' });

    panelEl.append(searchBox, searchHitsEl, tabsEl, dockBodyEl);

    const matchingNodes = () => {
        const q = query.trim().toLowerCase();
        if (!q)
            return [];
        const nodes = ctx.read?.()?.nodes ?? [];
        const hits = [];
        for (let i = 0; i < nodes.length && hits.length < 200; i++) {
            const n = nodes[i];
            const hay = `${n.title ?? ''} ${n.name ?? ''} ${n.path ?? ''} ${n.type ?? ''} ${n.address ?? ''} ${n.entity ?? ''}`.toLowerCase();
            if (hay.includes(q))
                hits.push(n);
        }
        return hits;
    };

    const renderSearchHits = () => {
        const q = query.trim();
        if (!q) {
            searchHitsEl.hidden = true;
            searchHitsEl.replaceChildren();
            return;
        }
        const hits = matchingNodes();
        searchHitsEl.hidden = false;
        searchHitsEl.replaceChildren(
            h('div', { class: 'gx-search-count' }, l10n('workbench.ui.graph-sheet-search-matches', '{count, plural, one {# match} other {# matches}}', { count: hits.length })),
            ...hits.slice(0, 8).map(n => h('button', {
                type: 'button',
                class: 'gx-hit-chip',
                'data-gx-hit': n.id,
                translate: false,
                onClick: () => {
                    graphView?.select(n.id);
                    graphView?.pinNode(n.id, [n.id]);
                    graphView?.focusNode(n.id);
                },
            }, shownPoint(asPoint(n)))),
        );
    };

    const applySearch = () => {
        searchClear.hidden = !query;
        renderSearchHits();
        graphView?.setState({ searchQuery: query });
        emitState();
    };

    searchInput.addEventListener('input', () => {
        query = searchInput.value;
        applySearch();
    });

    /** Mount the live spherical graph view once at 100% width and keep it warm while switching LHS dock tabs. */
    const ensureGraphView = () => {
        if (graphView)
            return graphView;
        graphView = renderGraph(spaceHost, {
            key: spaceHost,
            compact: true,
            hideInlineFilters: true,
            read: () => ctx.read?.() ?? { status: 'empty', nodes: [], edges: [] },
            embeddings: ctx.embeddings,
            config: () => displayCfg,
            initialPinned: pinnedIds,
            initialCamera: lastCamera,
            searchQuery: query,
            filter: ctx.filter,
            edgeFilter: ctx.edgeFilter,
            period: ctx.period,
            theme: ctx.theme,
            reducedMotion: ctx.reducedMotion,
            retry: ctx.retry,
            loadMore: ctx.loadMore,
            open: n => {
                ctx.open?.(n);
            },
            picture: ctx.picture,
            glyph: ctx.glyph,
            details: node => {
                inspectorNode = node;
                if (node) {
                    const closeBtn = h('button', {
                        type: 'button',
                        class: 'gx-inspector-close',
                        'aria-label': l10n('workbench.ui.close', 'Close'),
                        'data-gx-inspector-close': '',
                        onClick: () => {
                            graphView?.select('');
                        },
                    }, icon('x', 14));
                    inspectorEl.replaceChildren(h('div', { class: 'gx-inspector-head' }, h('span', {}, l10n('workbench.ui.graph-sheet-inspector', 'Inspector')), closeBtn), node);
                    inspectorEl.hidden = false;
                } else {
                    inspectorEl.hidden = true;
                    inspectorEl.replaceChildren();
                }
            },
            onPinsChange: nextPins => {
                pinnedIds = [...nextPins];
                renderDockTabs();
                if (section === 'pinned')
                    renderDockBody();
                emitState();
            },
            onStateChange: st => {
                lastCamera = st.camera;
                selectedId = st.selected;
                pinnedIds = [...st.pinned];
                emitState();
            },
        });
        return graphView;
    };

    const dockItems = () => [
        { id: 'space', icon: 'orbit', label: l10n('workbench.ui.graph-sheet-nav-space', 'Space') },
        { id: 'pinned', icon: 'pin', label: l10n('workbench.ui.graph-sheet-nav-pinned', 'Pinned'), count: pinnedIds.length },
        { id: 'display', icon: 'layers', label: l10n('workbench.ui.graph-sheet-nav-display', 'Display & projection') },
    ];

    const renderDockTabs = () => {
        const items = dockItems().map(item => {
            const active = section === item.id;
            return h('button', {
                type: 'button',
                role: 'tab',
                class: 'gx-dock-tab',
                'data-gx-section': item.id,
                'aria-selected': String(active),
                ...(active ? { 'aria-current': 'page' } : {}),
                onClick: () => selectSection(item.id),
            },
            icon(item.icon, 14),
            h('span', { class: 'gx-dock-tab-label' }, item.label),
            item.count ? h('span', { class: 'gx-count', 'data-gx-pinned-badge': '' }, String(item.count)) : null);
        });
        tabsEl.replaceChildren(...items);
    };

    // ---------- Dock Tab 1: Space & Filters ----------

    const renderSpaceSection = () => {
        const data = ctx.read?.() ?? { nodes: [], edges: [] };
        const nodes = data.nodes ?? [];
        const edges = data.edges ?? [];
        const counts = Array.isArray(data.kinds) ? data.kinds : null;
        const checkedKinds = ctx.filter?.checked?.() ?? [];

        const ks = new Map([...new Set(nodes.map(n => n.type).filter(Boolean))].sort().map((k, i) => [k, i]));
        const kindChips = ctx.filter && counts
            ? kindFilter({
                counts,
                checked: checkedKinds,
                onChange: k => { ctx.filter.set(k); renderDockBody(); },
                colorOf: kind => ks.has(kind) ? seriesColor(ks.get(kind), theme()) : null,
            })
            : null;

        // Edge kind filters
        const counted = new Map();
        const edgeKindsList = Array.isArray(data.edgeKinds) ? data.edgeKinds : edges.map(e => ({ kind: e.kind, count: 1 }));
        for (const { kind, count } of edgeKindsList) {
            if (!kind) continue;
            const id = edgeFamily(kind) === 'flow' ? kind : edgeFamily(kind);
            counted.set(id, (counted.get(id) ?? 0) + count);
        }
        const order = id => EDGE_KINDS.indexOf(edgeFamily(id)) * 1000 + (id.length > 4 ? 1 : 0);
        const presentEdges = [...counted.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
        const checkedEdges = new Set(ctx.edgeFilter?.checked?.() ?? []);

        const edgeChips = presentEdges.length
            ? h('div', { class: 'gx-dock-chips', role: 'list', 'data-graph-edge-kinds': presentEdges.join(',') },
                presentEdges.map(id => {
                    const st = edgeStyle(id), on = checkedEdges.has(id);
                    const name = id === 'related-as' ? l10n('workbench.ui.graph-related', 'Related as …') : kindWords(id);
                    const parts = [
                        h('span', { class: 'graph-edge-swatch', style: { borderTopStyle: st.dash.length ? (st.dash[0] <= 2 ? 'dotted' : 'dashed') : 'solid', borderTopWidth: `${edgeFamily(id) === 'flow' ? 3 : Math.max(1, Math.round(st.width))}px` } }),
                        h('span', { class: 'map-chip-name' }, name),
                        h('small', { class: 'mono' }, String(counted.get(id))),
                    ];
                    if (!ctx.edgeFilter)
                        return h('span', { role: 'listitem', class: 'map-chip graph-edge-chip', 'data-graph-edge-kind': id }, parts);
                    return h('button', {
                        type: 'button',
                        role: 'listitem',
                        class: 'map-chip map-kind graph-edge-chip',
                        'aria-pressed': String(on),
                        'data-graph-edge-kind': id,
                        onClick: () => {
                            const next = new Set(checkedEdges);
                            if (on) next.delete(id);
                            else next.add(id);
                            ctx.edgeFilter.set([...next]);
                            renderDockBody();
                        },
                    }, parts);
                }))
            : null;

        const periods = Array.isArray(data.periods) ? data.periods : [];
        const periodValue = ctx.period?.value?.() ?? '';
        const periodControl = ctx.period && periods.length
            ? h('select', {
                class: 'gx-select gx-select-full',
                'data-graph-period': periodValue,
                'aria-label': l10n('workbench.ui.graph-period', 'Period of the flows'),
                onChange: e => { ctx.period.set(e.target.value); renderDockBody(); },
            },
            h('option', { value: '', ...(!periodValue ? { selected: true } : {}) }, l10n('workbench.ui.graph-every-period', 'Every period')),
            periods.map(p => h('option', { value: p.period, ...(p.period === periodValue ? { selected: true } : {}) }, `${p.period} (${p.count})`)))
            : null;

        const statsText = l10n('workbench.ui.graph-count', '{nodes, plural, one {# node} other {# nodes}} · {edges, plural, one {# edge} other {# edges}}', { nodes: nodes.length, edges: edges.length });

        return h('div', { class: 'gx-dock-section', 'data-gx-section-body': 'space' },
            h('div', { class: 'gx-dock-stat mono', 'data-gx-space-stats': '' }, statsText),
            kindChips ? h('div', { class: 'gx-dock-group' },
                h('div', { class: 'gx-sect' }, l10n('workbench.ui.graph-sheet-color-kind', 'Kind')),
                kindChips) : null,
            edgeChips ? h('div', { class: 'gx-dock-group' },
                h('div', { class: 'gx-sect' }, l10n('workbench.ui.graph-sheet-show-edges', 'Show edges')),
                edgeChips) : null,
            periodControl ? h('div', { class: 'gx-dock-group' },
                h('div', { class: 'gx-sect' }, l10n('workbench.ui.graph-period', 'Period of the flows')),
                periodControl) : null);
    };

    // ---------- Dock Tab 2: Pinned nodes ----------

    const renderPinnedSection = () => {
        const data = ctx.read?.() ?? { nodes: [], edges: [] };
        const nodes = data.nodes ?? [];
        const byId = new Map();
        const indexMap = new Map();
        for (let i = 0; i < nodes.length; i++) {
            byId.set(nodes[i].id, { node: nodes[i], index: i });
            indexMap.set(nodes[i].id, i);
        }
        const indexedEdges = [];
        for (const e of data.edges ?? []) {
            const a = indexMap.get(e.from), b = indexMap.get(e.to);
            if (a !== undefined && b !== undefined)
                indexedEdges.push([a, b, e.kind, e]);
        }
        const pinnedNodes = pinnedIds.map(id => byId.get(id)).filter(Boolean);

        const head = h('div', { class: 'gx-dock-head' },
            h('span', { class: 'gx-sect' }, l10n('workbench.ui.graph-sheet-pinned-title', 'Pinned nodes')),
            pinnedNodes.length ? h('button', {
                type: 'button',
                class: 'gx-btn ghost sm',
                'data-gx-unpin-all': '',
                onClick: () => {
                    pinnedIds = [];
                    graphView?.unpinAll();
                    renderDockTabs();
                    renderDockBody();
                    emitState();
                },
            }, l10n('workbench.ui.graph-sphere-unpin-all', 'Unpin all')) : null);

        if (!pinnedNodes.length) {
            return h('div', { class: 'gx-dock-section', 'data-gx-section-body': 'pinned' },
                head,
                h('div', { class: 'gx-empty', 'data-gx-pinned-empty': '' },
                    h('p', {}, l10n('workbench.ui.graph-sheet-pinned-empty', 'No pinned nodes yet. Click or tap any node in Space to inspect it, then pin its tooltip to keep it open.')),
                    h('button', { type: 'button', class: 'gx-btn sm', onClick: () => selectSection('space') }, l10n('workbench.ui.graph-sheet-go-space', 'Explore space'))));
        }

        const rows = pinnedNodes.map(({ node, index }) => {
            const p = asPoint(node);
            const { outgoing, incoming } = edgesAround(indexedEdges, index);
            return h('li', { class: 'gx-row', 'data-gx-pinned-row': node.id },
                h('div', { class: 'gx-line gx-line-compact' },
                    filePlate(ctx, p, 'gx-row-plate', 20),
                    h('div', { class: 'gx-words' },
                        h('span', { class: 'gx-name', translate: false }, shownPoint(p)),
                        h('span', { class: 'gx-about' }, [
                            p.type,
                            l10n('workbench.ui.graph-tip-edges', '{out, plural, one {# outgoing} other {# outgoing}} · {inc, plural, one {# incoming} other {# incoming}}', { out: outgoing.length, inc: incoming.length }),
                        ].filter(Boolean).join(' · '))),
                    h('div', { class: 'gx-ctl' },
                        h('button', {
                            type: 'button',
                            class: 'gx-iconbtn',
                            'data-gx-focus-pin': node.id,
                            'aria-label': l10n('workbench.ui.graph-sheet-focus-sphere', 'Focus'),
                            title: l10n('workbench.ui.graph-sheet-focus-sphere', 'Focus'),
                            onClick: () => {
                                graphView?.select(node.id);
                                graphView?.focusNode(node.id);
                            },
                        }, icon('zoom-in', 13)),
                        h('button', {
                            type: 'button',
                            class: 'gx-iconbtn',
                            'data-gx-open-pin': node.id,
                            disabled: Boolean(node.missing || node.entity),
                            'aria-label': l10n('workbench.ui.open', 'Open'),
                            title: l10n('workbench.ui.open', 'Open'),
                            onClick: () => ctx.open?.(node),
                        }, icon('external', 13)),
                        h('button', {
                            type: 'button',
                            class: 'gx-iconbtn',
                            'data-gx-unpin': node.id,
                            'aria-label': l10n('workbench.ui.graph-tip-unpin', 'Unpin'),
                            title: l10n('workbench.ui.graph-tip-unpin', 'Unpin'),
                            onClick: () => {
                                pinnedIds = pinnedIds.filter(id => id !== node.id);
                                graphView?.unpinNode(node.id);
                                renderDockTabs();
                                renderDockBody();
                                emitState();
                            },
                        }, icon('x', 13)))));
        });

        return h('div', { class: 'gx-dock-section', 'data-gx-section-body': 'pinned' },
            head,
            h('div', { class: 'gx-card gx-card-rows' }, h('ul', { class: 'gx-rows' }, rows)));
    };

    // ---------- Dock Tab 3: Display & projection ----------

    const updateDisplay = patch => {
        displayCfg = normalizeGraphConfig({ ...displayCfg, ...patch });
        graphView?.setConfig(displayCfg);
        emitConfig();
        emitState();
        renderDockBody();
    };

    const renderDisplaySection = () => {
        const colorLabels = {
            kind: l10n('workbench.ui.graph-sheet-color-kind', 'Kind'),
            cluster: l10n('workbench.ui.graph-sheet-color-cluster', 'Cluster'),
            folder: l10n('workbench.ui.graph-sheet-color-folder', 'Folder'),
        };
        const scopeLabels = {
            accessible: l10n('workbench.ui.graph-sheet-scope-accessible', 'Accessible drives'),
            current: l10n('workbench.ui.graph-sheet-scope-current', 'Current drive'),
        };

        return h('div', { class: 'gx-dock-section', 'data-gx-section-body': 'display' },
            h('div', { class: 'gx-dock-head' },
                h('span', { class: 'gx-sect' }, l10n('workbench.ui.graph-sheet-sphere-geometry', 'Spherical shell')),
                h('button', {
                    type: 'button',
                    class: 'gx-btn ghost sm',
                    'data-gx-display-reset': '',
                    onClick: () => updateDisplay({ ...DEFAULT_GRAPH_CONFIG }),
                }, l10n('workbench.ui.graph-sheet-reset-defaults', 'Reset defaults'))),
            h('div', { class: 'gx-card gx-card-rows' },
                h('div', { class: 'gx-line gx-line-stack' },
                    h('div', { class: 'gx-line-top' },
                        h('span', { class: 'gx-name' }, l10n('workbench.ui.graph-sheet-depth-spread', 'Shell depth')),
                        h('span', { class: 'gx-val mono', 'data-gx-depth-value': '' }, `${Math.round(displayCfg.depthSpread * 100)}%`)),
                    h('input', {
                        type: 'range',
                        class: 'gx-range',
                        min: '0',
                        max: '25',
                        step: '1',
                        value: String(Math.round(displayCfg.depthSpread * 100)),
                        'data-gx-depth-spread': '',
                        'aria-label': l10n('workbench.ui.graph-sheet-depth-spread', 'Shell depth'),
                        onInput: e => updateDisplay({ depthSpread: Number(e.target.value) / 100 }),
                    })),
                h('div', { class: 'gx-line gx-line-stack' },
                    h('div', { class: 'gx-line-top' },
                        h('span', { class: 'gx-name' }, l10n('workbench.ui.graph-sheet-point-size', 'Point size')),
                        h('span', { class: 'gx-val mono' }, l10n('workbench.ui.graph-sheet-px', '{size} px', { size: displayCfg.pointSize }))),
                    h('input', {
                        type: 'range',
                        class: 'gx-range',
                        min: '2',
                        max: '12',
                        step: '0.5',
                        value: String(displayCfg.pointSize),
                        'data-gx-point-size': '',
                        'aria-label': l10n('workbench.ui.graph-sheet-point-size', 'Point size'),
                        onInput: e => updateDisplay({ pointSize: Number(e.target.value) }),
                    })),
                h('div', { class: 'gx-line gx-line-compact' },
                    h('span', { class: 'gx-name' }, l10n('workbench.ui.graph-sheet-color-by', 'Colour by')),
                    h('select', {
                        class: 'gx-select',
                        'data-gx-color-by': '',
                        'aria-label': l10n('workbench.ui.graph-sheet-color-by', 'Colour by'),
                        onChange: e => updateDisplay({ colorBy: e.target.value }),
                    }, GRAPH_COLOR_MODES.map(m => h('option', { value: m, selected: displayCfg.colorBy === m }, colorLabels[m] ?? m)))),
                h('div', { class: 'gx-line gx-line-compact' },
                    h('span', { class: 'gx-name' }, l10n('workbench.ui.graph-sheet-scope', 'Scope')),
                    h('select', {
                        class: 'gx-select',
                        'data-gx-scope': '',
                        'aria-label': l10n('workbench.ui.graph-sheet-scope', 'Scope'),
                        onChange: e => updateDisplay({ scope: e.target.value }),
                    }, GRAPH_SCOPES.map(s => h('option', { value: s, selected: displayCfg.scope === s }, scopeLabels[s] ?? s))))),
            h('div', { class: 'gx-sect' }, l10n('workbench.ui.graph-sheet-layers-motion', 'Layers and motion')),
            h('div', { class: 'gx-card gx-card-rows' },
                h('div', { class: 'gx-line gx-line-compact' },
                    h('span', { class: 'gx-name' }, l10n('workbench.ui.graph-sphere-auto-rotate', 'Auto-rotate')),
                    gxToggle(displayCfg.autoRotate, l10n('workbench.ui.graph-sphere-auto-rotate', 'Auto-rotate'), v => updateDisplay({ autoRotate: v }), { 'data-gx-auto-rotate': '' })),
                h('div', { class: 'gx-line gx-line-compact' },
                    h('span', { class: 'gx-name' }, l10n('workbench.ui.graph-sheet-show-edges', 'Show edges')),
                    gxToggle(displayCfg.showEdges, l10n('workbench.ui.graph-sheet-show-edges', 'Show edges'), v => updateDisplay({ showEdges: v }), { 'data-gx-show-edges': '' })),
                h('div', { class: 'gx-line gx-line-compact' },
                    h('span', { class: 'gx-name' }, l10n('workbench.ui.graph-sheet-show-labels', 'Show labels')),
                    gxToggle(displayCfg.showLabels, l10n('workbench.ui.graph-sheet-show-labels', 'Show labels'), v => updateDisplay({ showLabels: v }), { 'data-gx-show-labels': '' })),
                h('div', { class: 'gx-line gx-line-compact' },
                    h('span', { class: 'gx-name' }, l10n('workbench.ui.graph-sheet-show-grid', 'Show sphere grid')),
                    gxToggle(displayCfg.showGraticule, l10n('workbench.ui.graph-sheet-show-grid', 'Show sphere grid'), v => updateDisplay({ showGraticule: v }), { 'data-gx-show-grid': '' }))));
    };

    const renderDockBody = () => {
        let content;
        if (section === 'pinned')
            content = renderPinnedSection();
        else if (section === 'display')
            content = renderDisplaySection();
        else
            content = renderSpaceSection();
        dockBodyEl.replaceChildren(content);
    };

    const selectSection = nextId => {
        if (!GRAPH_SHEET_SECTIONS.includes(nextId))
            return;
        section = nextId;
        root.dataset.section = section;
        panelEl.dataset.section = section;
        renderDockTabs();
        renderDockBody();
        emitState();
    };

    /** Guarded Escape: zoom out or dismiss an unpinned tooltip / inspector when the view is active. */
    const handleEscape = () => {
        if (graphView?.handleEscape())
            return true;
        if (inspectorNode) {
            graphView?.select('');
            return true;
        }
        return false;
    };

    const setQuery = nextQuery => {
        query = typeof nextQuery === 'string' ? nextQuery : '';
        searchInput.value = query;
        applySearch();
    };

    const mountPanel = container => {
        if (!container)
            return () => {};
        container.replaceChildren(panelEl);
        return () => {
            if (panelEl.parentElement === container)
                panelEl.remove();
        };
    };

    const onWindowKeyDown = e => {
        if (!alive || !root.isConnected || e.key !== 'Escape' || e.defaultPrevented)
            return;
        if (document.querySelector('[data-sheet], .palette[open]'))
            return;
        if (handleEscape()) {
            e.preventDefault();
            e.stopPropagation();
        }
    };
    window.addEventListener('keydown', onWindowKeyDown, true);

    // Mount the full-width graph view immediately and populate the LHS dock panel.
    ensureGraphView();
    renderDockTabs();
    renderSearchHits();
    renderDockBody();

    // If caller passed a panel contribution callback (e.g. standalone/workbench host), register the LHS panel.
    ctx.contributePanel?.({
        id: 'graph',
        region: 'left',
        label: () => l10n('workbench.ui.rail-graph', 'Graph'),
        icon: 'graph',
        order: 20,
        render: mountPanel,
    });

    const dispose = () => {
        if (!alive)
            return;
        alive = false;
        window.removeEventListener('keydown', onWindowKeyDown, true);
        graphView?.dispose();
        graphView = null;
        panelEl.remove();
        body.classList.remove('gx-host', 'sheet-body-page');
    };
    dispose.dispose = dispose;
    dispose.handleEscape = handleEscape;
    dispose.selectSection = selectSection;
    dispose.setQuery = setQuery;
    dispose.getState = getState;
    dispose.panelEl = panelEl;
    dispose.mountPanel = mountPanel;
    dispose.repaint = () => {
        graphView?.paint();
        renderDockTabs();
        renderSearchHits();
        renderDockBody();
    };
    return dispose;
}

export const mountGraphSheet = renderGraphSheet;
