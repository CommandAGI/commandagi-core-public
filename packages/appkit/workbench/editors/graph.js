/* The graph explorer: a `.graph.json` shown as a 2.5D neighbourhood you walk through (docs/formats.md § graphs).

   Click a node to hop to it: it becomes the focus, the camera glides, and the neighbourhood lays out again around it
   (each node moves from its old place to its place in the new layout). Drag to pan; the wheel zooms; Shift-drag turns
   the view; the tilt and turn sliders do the same without a pointer. The right region's "Details" tab shows the
   selected node's details (the editor stays alive to hoist it). Three views: 2.5D (rings by hop distance on planes that
   fall away from you), flat (the same layout seen from above) and a table (the accessible view: every node in reach,
   its order, kind and status). The explorer draws nothing that the files do not say. A node's colour comes from its
   `status` when its source gave one (success / failure / pending / unknown — a campaign's outcomes, docs/outreach.md),
   else from its kind. The view lists the sources it could not read above the view and never drops them.

   The other features of the old graph app (packages/applets/graph, removed) are here too: filters by node kind, edge
   kind and text, a cap on the number of nodes drawn, search-to-focus suggestions while typing, and "save view", which
   writes the definition's `view` (focus, hops, filters, cap) back and keeps every other field as the author wrote it.
   A person with an outreach thread links to its conversation (the thread's run).

   The page resolves the definition from the files of the graph's folder as they are now (graphs.js): tables, contacts,
   mail, pages, the folder's own devices, worlds and runs (`{ "from": "folder" }`, folder-graph.js) and a campaign's
   outcomes (its thread runs, read in the folder that holds `outreach/`). Database sources need the data engine, so the
   explorer reports them as problems. The pure parts (layout, projection, hit test, filters, details, the saved view)
   are in packages/domain/world/graph-view.js.
   A simulation is a source too (`{ "from": "sim", "path": "…/<name>.3d.tsx", "run": "…/runs/<id>" }`, domain/world/sim-graph.js):
   its entities are nodes, its relations edges, each node carrying what the run recorded for it. When nodes have a place
   (`lat`, `lon` in their data), the explorer has a globe view (editors/globe-view.js), coloured by any number that the
   nodes carry, and the table lists that number. The globe, the 2.5D graph and the table are surfaces of the same run. */
import { h, button, tool, notice } from '../dom.js';
import { icon } from '../icons.js';
import { attachTrackpadGestures } from '../trackpad.js';
import { parseGraphDefinition, resolveGraph, searchGraph, NODE_STATUSES } from '../../../domain/world/graphs.js';
import { folderSource, isFolderGraphFile } from '../../../domain/world/folder-graph.js';
import { outreachSource } from '../../../domain/world/outreach.js';
import { simSource } from '../../../domain/world/sim-graph.js';
import { companySource } from '../../../domain/world/company-graph.js';
import { capturesSource } from '../../../domain/world/captures.js';
import { runsHistory } from '../../../domain/world/surrogates.js';
import { predictionsPanel, sourceReader } from './graph-predictions.js';
import { mountGlobe } from './globe-view.js';
import { mountSpaces } from './graph-spaces.js';
import { layoutNeighbourhood, lerpLayout, project, camera, hit, fitZoom, nodeDetails, busiest, STATUS_COLOR, kindColor, filterGraph, kindsOf, withView } from '../../../domain/world/graph-view.js';
import { walk } from '../../../runtime/adapters/files.js';
import { fileBar } from './chrome.js';
import { l10n } from '../i18n.js';
import { createResearchGraphPages, layoutResearchPage } from '../research-graph-pages.js';
import { declaredDocument } from './declared.js';
import { openDesign } from '../design-file.js';
import { DESIGN_FILE } from '../../../domain/world/catalogs.js';
/** What a sim source's file declares: a design (`<name>.3d.tsx`) is read as a design, as the shell opens one; its imports are read beside it. */
const declareWith = readBytes => async (path, text) => (DESIGN_FILE.test(path) ? (await openDesign(path, text, path, readBytes))?.design ?? null : declaredDocument(path, text));
import { isCodeDocument } from '../../../domain/world/catalogs.js';
import { palette, surface } from '../picture.js';

const HOP_MS = 550;
const ease = t => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const token = (name, fallback) => { const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); return v ? `hsl(${v})` : fallback; };
const MODES = [['2.5d', '2.5D'], ['flat', 'flat'], ['globe', 'globe'], ['table', 'table']];
const CAPS = [50, 100, 200, 300, 400, 800];
const UNTITLED = `${JSON.stringify({ sources: [{ from: 'folder' }] }, null, 2)}\n`;
const list = v => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

/**
 * The neighbourhood as the 2.5D and flat views draw it (and its picture): the rings of each hop order, the edges, the
 * nodes nearest last, and their labels. `colors`: { line, text, dim, brand }; `ringLabels`: the rings' order words;
 * `labelled(node)`: whether a node's label is drawn.
 */
function paintNeighbourhood(g, shown, c, w, ht, { line, text, dim, brand }, { selected = null, ringLabels = true, labelled = n => n.order <= 1 || n.id === selected || c.zoom >= 1.2 || shown.nodes.length <= 24 } = {}) {
    g.lineWidth = 1;
    for (const r of shown.rings ?? []) {
        g.beginPath(); g.strokeStyle = line; g.globalAlpha = .6; g.setLineDash([3, 5]);
        for (let i = 0; i <= 72; i++) { const a = i / 72 * Math.PI * 2, p = project({ x: Math.cos(a) * r.radius, y: Math.sin(a) * r.radius, h: r.h }, c, w, ht); i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y); }
        g.stroke(); g.setLineDash([]);
        const lp = project({ x: 0, y: -r.radius, h: r.h }, c, w, ht);
        if (ringLabels) { g.globalAlpha = .8; g.fillStyle = dim; g.font = '10px ui-monospace, monospace'; g.fillText(['', '1st', '2nd', '3rd'][r.order] ?? `${r.order}`, lp.x + 6, lp.y - 4); }
    }
    g.globalAlpha = 1;
    const pos = new Map(shown.nodes.map(n => [n.id, { n, p: project(n, c, w, ht) }]));
    for (const e of shown.edges) {
        const a = pos.get(e.from), b = pos.get(e.to);
        if (!a || !b) continue;
        g.beginPath(); g.moveTo(a.p.x, a.p.y); g.lineTo(b.p.x, b.p.y);
        g.strokeStyle = e.status ? STATUS_COLOR[e.status] : line; g.globalAlpha = (e.tree ? .9 : .4) * Math.min(a.n.alpha ?? 1, b.n.alpha ?? 1); g.lineWidth = e.tree ? 1.6 : 1; g.stroke();
    }
    g.globalAlpha = 1;
    for (const { n, p } of [...pos.values()].sort((a, b) => a.p.depth - b.p.depth)) {
        const r = (n.order === 0 ? 13 : 9) * p.scale * Math.max(.6, Math.min(1.2, c.zoom)), a = n.alpha ?? 1;
        g.globalAlpha = a;
        g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2);
        g.fillStyle = STATUS_COLOR[n.status] ?? kindColor(n.kind); g.fill();
        if (n.implicit) { g.setLineDash([2, 2]); g.strokeStyle = dim; g.stroke(); g.setLineDash([]); }
        if (n.id === selected) { g.lineWidth = 2.5; g.strokeStyle = brand; g.stroke(); g.lineWidth = 1; }
        if (labelled(n)) {
            g.fillStyle = text; g.font = `${Math.round(11 * p.scale)}px system-ui, sans-serif`; g.textAlign = 'center';
            const label = n.label.length > 28 ? n.label.slice(0, 27) + '…' : n.label;
            g.fillText(label, p.x, p.y + r + 12 * p.scale);
            g.textAlign = 'start';
        }
    }
    g.globalAlpha = 1;
}

export default {
    id: 'graph-explorer', name: 'Graph explorer', extensions: [], match: path => /\.graph\.json$/i.test(String(path ?? '')), defaults: true, capabilities: { edit: false }, keepAlive: true, untitled: '.graph.json', icon: 'graph',
    /**
     * The 2.5D view the explorer opens on (docs/suggestions.md § previews): the neighbourhood of the definition's own
     * focus (else its busiest node), at its hops, fit into the tile. Its sources are the files it names beside it and a
     * simulation run; a folder or campaign source, which needs a listing of the drive, is left out. No node is null.
     */
    async preview(file, ctx) {
        const parsed = parseGraphDefinition(new TextDecoder().decode(file.bytes));
        if (!parsed.ok)
            return null;
        const def = parsed.graph, here = file.path.split('/').slice(0, -1);
        // resolveGraph names files by drive path; ctx.read takes them relative to the graph's folder.
        const ref = p => { const there = p.split('/'); let i = 0; while (i < here.length && i < there.length - 1 && here[i] === there[i]) i++; return [...here.slice(i).map(() => '..'), ...there.slice(i)].join('/'); };
        const readBytes = async p => (await ctx.read(ref(p)))?.bytes ?? null;
        const read = async p => { const b = await readBytes(p); return b ? new TextDecoder().decode(b) : null; };
        const graph = await resolveGraph(def, { graphPath: file.path, read, list: async () => [], extra: { sim: (spec, c) => simSource(spec, { ...c, readBytes, declare: declareWith(readBytes) }) } });
        if (!graph.nodes.length)
            return null;
        const focus = def.view?.node && graph.nodes.some(n => n.id === def.view.node) ? def.view.node : busiest(graph);
        const shown = layoutNeighbourhood(filterGraph(graph, { kinds: list(def.view?.kinds), edgeKinds: list(def.view?.edgeKinds), q: String(def.view?.q ?? ''), keep: focus }), focus, { depth: def.view?.depth ?? 2, maxNodes: def.view?.maxNodes ?? 300 });
        const s = surface(ctx.width, ctx.height), c = palette(ctx.theme), cam = camera();
        cam.zoom = fitZoom(shown.nodes, cam, s.width, s.height, 36);
        s.g.fillStyle = c.bg;
        s.g.fillRect(0, 0, s.width, s.height);
        paintNeighbourhood(s.g, shown, cam, s.width, s.height, { line: c.line, text: c.text, dim: c.dim, brand: c.accent }, { ringLabels: false, labelled: n => n.order === 0 });
        return s.canvas;
    },
    async mount(container, file, ctx) {
        // An empty or untitled definition is the project itself (the old graph app's starting point).
        const opened = new TextDecoder().decode(file.bytes);
        const parsed = parseGraphDefinition(opened.trim() ? opened : UNTITLED);
        const root = h('div', { class: 'gx' });
        container.append(fileBar(file, ctx), root);
        if (!parsed.ok) { root.append(notice(l10n('workbench.ui.name-is-not-a-graph-definition', '{name} is not a graph definition: {error}', { name: file.name, error: parsed.error }), 'error')); return () => { }; }
        const def = parsed.graph, saved = ctx.state ?? {}, dv = def.view ?? {};
        const research = def.sources?.some(s => s.from === 'research-bulk');
        const pages = research && typeof ctx.source?.graphPage === 'function' ? createResearchGraphPages(ctx.source, ctx.path ?? file.name, { sourceCount: def.sources.filter(s => s.from === 'research-bulk').length }) : null;
        let loadTicket = 0, searchTimer = null;
        const hasSpaces = Array.isArray(def.spaces) && def.spaces.length > 0;
        let graph = null, focus = null, selected = null, depth = saved.depth ?? dv.depth ?? 2, mode = saved.mode ?? (hasSpaces ? 'spaces' : '2.5d'), spaceView = typeof saved.space === 'string' ? saved.space : 'all', spaces = null, cam = camera({ ...(saved.cam ?? {}), panX: 0, panY: 0 });
        let kinds = list(saved.kinds ?? dv.kinds), edgeKinds = list(saved.edgeKinds ?? dv.edgeKinds), q = String(saved.q ?? dv.q ?? ''), maxNodes = Number.isInteger(saved.maxNodes ?? dv.maxNodes) ? (saved.maxNodes ?? dv.maxNodes) : 300;
        let text = opened.trim() ? opened : UNTITLED;
        let lay = null, shown = null, anim = null, raf = 0, alive = true, zoomed = saved.cam?.zoom !== undefined;
        const trail = [];

        // ── the page ────────────────────────────────────────────────────────────────────────────────────────────
        const canvas = h('canvas', { class: 'gx-canvas', tabIndex: 0, role: 'img', 'aria-label': l10n('workbench.ui.graph-neighbourhood-the-table-view-lists', 'Graph neighbourhood; the table view lists the same nodes') });
        const table = h('div', { class: 'gx-table', hidden: true });
        const globeCanvas = h('canvas', { class: 'gx-canvas gx-globe', hidden: true, 'data-globe': '', 'aria-label': l10n('workbench.ui.the-nodes-with-a-place-on', 'The nodes with a place, on a globe; the table view lists the same nodes') });
        const colourSel = h('select', { hidden: true, 'aria-label': l10n('workbench.ui.the-number-the-globe-and-table', 'The number the globe and the table show'), 'data-colour': '', onChange: () => { colour = colourSel.value; render(); persist(); } });
        const spacesHost = h('div', { class: 'gx-spaces-host', hidden: true });
        const stage = h('div', { class: 'gx-stage' }, canvas, globeCanvas, table, spacesHost);
        const legend = h('div', { class: 'gx-legend' });
        const problems = h('div', { class: 'gx-problems' });
        const info = h('span', { class: 'ed-ro gx-info' }, l10n('workbench.ui.resolving', 'Resolving…'));
        // Search-to-focus: the field offers matches while the person types (a datalist that the browser draws); Enter hops to the best one.
        const hits = h('datalist', { id: `gx-hits-${Math.random().toString(36).slice(2, 8)}` });
        const search = h('input', { class: 'ed-filter', type: 'search', placeholder: l10n('workbench.ui.find-a-node', 'Find a node…'), 'aria-label': l10n('workbench.ui.find-a-node-2', 'Find a node'), onKeydown: e => { if (e.key === 'Enter') find(); }, onInput: () => suggest() });
        search.setAttribute('list', hits.id); // `list` is only an attribute (the property has no setter)
        const depthSel = h('select', { 'aria-label': l10n('workbench.ui.hops', 'Hops'), onChange: () => { depth = Number(depthSel.value); zoomed = false; relayout(false); persist(); } }, [1, 2, 3].map(n => h('option', { value: n, selected: n === depth }, l10n('workbench.ui.count-hops', '{count, plural, one {# hop} other {# hops}}', { count: n }))));
        const tilt = h('input', { type: 'range', min: 20, max: 90, value: Math.round(cam.pitch * 180 / Math.PI), 'aria-label': l10n('workbench.ui.tilt', 'Tilt'), onInput: () => { cam.pitch = Number(tilt.value) * Math.PI / 180; draw(); persist(); } });
        const turn = h('input', { type: 'range', min: -180, max: 180, value: Math.round(cam.yaw * 180 / Math.PI), 'aria-label': l10n('workbench.ui.turn', 'Turn'), onInput: () => { cam.yaw = Number(turn.value) * Math.PI / 180; draw(); persist(); } });
        const modeBtns = MODES.map(([id, label]) => tool(({ '2.5d': 'box', flat: 'graph', globe: 'globe', table: 'grid' })[id], label, () => setMode(id), { 'aria-pressed': String(mode === id), 'data-mode': id }));
        // A graph that holds embedding spaces has a view of them (graph-spaces.js), and a switch between one space and all of them.
        const SPACE_ICONS = { bge: 'type', openai: 'type', structure: 'nodes', interlocks: 'network' };
        const spaceBtns = [];
        if (hasSpaces) {
            modeBtns.push(tool('columns', l10n('workbench.ui.gx-spaces-mode', 'Embedding spaces'), () => setMode('spaces'), { 'aria-pressed': String(mode === 'spaces'), 'data-mode': 'spaces' }));
            spaceBtns.push(tool('columns', l10n('workbench.ui.gx-spaces-all', 'All spaces side by side'), () => setSpace('all'), { 'aria-pressed': String(spaceView === 'all'), 'data-space-view': 'all' }),
                ...def.spaces.map(sp => tool(SPACE_ICONS[sp.id] ?? 'scatter', sp.label ?? sp.id, () => setSpace(sp.id), { 'aria-pressed': String(spaceView === sp.id), 'data-space-view': sp.id })));
        }
        const spaceGroup = h('span', { class: 'gx-space-switch', hidden: mode !== 'spaces', role: 'group', 'aria-label': l10n('workbench.ui.gx-space-switch', 'Which embedding space to show') }, ...spaceBtns);
        const back = tool('arrow-left', l10n('workbench.ui.back', 'Back'), () => { const prev = trail.pop(); if (prev) hop(prev, { push: false }); }, { title: l10n('workbench.ui.the-node-you-came-from', 'The node you came from') });
        // Filters (node kind, edge kind, text) and the node cap, in a strip under the bar.
        const filters = h('div', { class: 'gx-filters', hidden: !(kinds.length || edgeKinds.length || q) });
        const filterBtn = tool('filter', l10n('workbench.ui.filters', 'Filters'), () => { filters.hidden = !filters.hidden; filterBtn.setAttribute('aria-expanded', String(!filters.hidden)); }, { 'aria-expanded': String(!filters.hidden), title: l10n('workbench.ui.filter-by-kind-edge-kind-or', 'Filter by node kind, edge kind or text') });
        const capSel = h('select', { 'aria-label': l10n('workbench.ui.most-nodes-drawn', 'Most nodes drawn'), onChange: () => { maxNodes = Number(capSel.value); relayout(false); persist(); } }, [...new Set([...CAPS, maxNodes])].sort((a, b) => a - b).map(n => h('option', { value: n, selected: n === maxNodes }, l10n('workbench.ui.at-most-count-nodes', 'At most {count} nodes', { count: n }))));
        const saveBtn = ctx.save && (ctx.writable || !ctx.path) ? tool('save', l10n('workbench.ui.save-view', 'Save view'), () => saveView(), { title: l10n('workbench.ui.write-this-view-focus-hops-filters', 'Write this view (focus, hops, filters, cap) into the definition; its other fields stay as written') }) : null;
        const previousPage = button(l10n('workbench.ui.graph-previous-page', 'Previous page'), () => load({ direction: 'previous' }), { hidden: !pages, disabled: true, 'data-graph-previous': '' });
        const nextPage = button(l10n('workbench.ui.graph-next-page', 'Next page'), () => load({ direction: 'next' }), { hidden: !pages, disabled: true, 'data-graph-next': '' });
        const bar = h('div', { class: 'ed-bar gx-bar' }, back, h('span', { class: 'ed-sep' }), ...modeBtns, spaceGroup, colourSel, h('span', { class: 'ed-sep' }), depthSel, capSel, search, hits, previousPage, nextPage, filterBtn, h('label', { class: 'gx-slide' }, l10n('workbench.ui.tilt', 'Tilt'), tilt), h('label', { class: 'gx-slide' }, l10n('workbench.ui.turn', 'Turn'), turn), h('span', { class: 'ed-grow' }), info, saveBtn, tool('refresh', l10n('workbench.ui.reload', 'Reload'), () => load({ refresh: true }), { title: l10n('workbench.ui.read-the-files-again', 'Read the files again') }));
        root.append(bar, filters, problems, stage, legend);

        const details = h('div', { class: 'gx-details' });
        // A graph that declares predictions has a Predictions tab: a recorded run beside its surrogate's run.
        const graphDir = (ctx.path ?? file.name).split('/').slice(0, -1).join('/');
        const predictions = def.predictions?.length && ctx.source ? predictionsPanel({ def, io: sourceReader(ctx.source, graphDir), colors: () => ({ bg: token('--bg-1', '#111'), line: token('--border-2', '#333'), text: token('--text-1', '#eee'), dim: token('--text-3', '#888'), accent: token('--brand', '#e6c14a') }) }) : null;
        const publish = () => ctx.surface?.setPanels([{ id: 'details', region: 'right', label: l10n('workbench.ui.details-tab', 'Details'), order: 10, element: details }, ...(predictions ? [{ id: 'predictions', region: 'right', label: l10n('workbench.ui.predictions-tab', 'Predictions'), order: 20, element: predictions.element }] : [])]);
        let colour = typeof saved.colour === 'string' ? saved.colour : typeof dv.colour === 'string' ? dv.colour : '', globe = null, globeAt = saved.globe ?? null;
        const persist = () => ctx.onState?.({ depth, mode, cam: { yaw: cam.yaw, pitch: cam.pitch, zoom: cam.zoom }, kinds, edgeKinds, q, maxNodes, colour, space: spaceView, ...(globeAt ? { globe: globeAt } : {}) });
        const placed = n => Number.isFinite(n?.data?.lat) && Number.isFinite(n?.data?.lon);
        /** The numbers that the nodes carry (their data), for the globe's colour and the table's column. */
        const numericKeys = () => [...new Set((graph?.nodes ?? []).flatMap(n => Object.entries(n.data ?? {}).filter(([k, v]) => typeof v === 'number' && k !== 'lat' && k !== 'lon').map(([k]) => k)))];
        const numberOf = n => { const v = n?.data?.[colour]; return typeof v === 'number' ? v : NaN; };
        /** The graph after the filters; the focus always stays. */
        const visible = () => filterGraph(graph, { kinds, edgeKinds, q, keep: focus });
        function drawFilters() {
            if (!graph) return;
            const all = kindsOf(graph);
            const chip = (value, on, toggle) => button(value, toggle, { class: 'gx-chip', 'aria-pressed': String(on), 'data-kind': value });
            const flip = (arr, v) => (arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v]);
            const changed = () => { zoomed = false; drawFilters(); relayout(false); persist(); };
            const text = h('input', { class: 'ed-filter', type: 'search', value: q, placeholder: l10n('workbench.ui.only-nodes-whose-label-has', 'Only nodes whose label has…'), 'aria-label': l10n('workbench.ui.text-filter', 'Text filter'), onChange: e => { q = e.target.value; changed(); } });
            filters.replaceChildren(
                h('div', { class: 'gx-frow' }, h('span', { class: 'gx-flabel' }, l10n('workbench.ui.node-kind', 'Node kind')), ...all.kinds.slice(0, 24).map(k => chip(k, kinds.includes(k), () => { kinds = flip(kinds, k); changed(); }))),
                h('div', { class: 'gx-frow' }, h('span', { class: 'gx-flabel' }, l10n('workbench.ui.edge-kind', 'Edge kind')), ...(all.edgeKinds.length ? all.edgeKinds.slice(0, 24).map(k => chip(k, edgeKinds.includes(k), () => { edgeKinds = flip(edgeKinds, k); changed(); })) : [h('span', { class: 'gx-empty' }, l10n('workbench.ui.no-edges', 'No edges'))])),
                h('div', { class: 'gx-frow' }, h('span', { class: 'gx-flabel' }, l10n('workbench.ui.text', 'Text')), text, button(l10n('workbench.ui.clear-filters', 'Clear filters'), () => { kinds = []; edgeKinds = []; q = ''; changed(); }, { disabled: !(kinds.length || edgeKinds.length || q) })));
        }
        async function saveView() {
            try {
                const next = withView(text, { node: focus, depth, kinds, edgeKinds, q, maxNodes });
                const r = await ctx.save(new TextEncoder().encode(next), { type: 'application/json' });
                if (r?.written) { text = next; info.textContent = l10n('workbench.ui.view-saved-to-path', 'View saved to {path}', { path: r.path ?? file.name }); }
            } catch (e) { ctx.toast?.(l10n('workbench.ui.the-view-was-not-saved-message', 'The view was not saved: {message}', { message: e.message }), true); }
        }
        function suggest() {
            if (pages) {
                clearTimeout(searchTimer);
                searchTimer = setTimeout(() => load({ search: search.value }), 300);
                return;
            }
            if (!graph) return;
            const found = search.value.trim() ? searchGraph(graph, search.value, 12) : [];
            hits.replaceChildren(...found.map(n => h('option', { value: n.label }, `${n.kind} · ${n.id}`)));
        }

        /** The folder a campaign's paths are in (docs/outreach.md): the one that holds outreach/, above a status graph, else the graph's. */
        const campaignBase = () => { const dir = (ctx.path ?? file.name).split('/').slice(0, -1).join('/'); return /^(?:(.*)\/)?outreach\/[^/]+$/.exec(dir)?.[1] ?? (/^outreach\/[^/]+$/.test(dir) ? '' : dir); };
        // ── reading the files ───────────────────────────────────────────────────────────────────────────────────
        const read = async p => { try { const f = await ctx.source.read(p); return new TextDecoder().decode(f.bytes); } catch { return null; } };
        async function resolve(definition = def) {
            if (!ctx.source) return resolveGraph(definition, { graphPath: ctx.path ?? file.name, read: async () => null });
            // The graph's own folder and below: never the whole drive (a pane's drive may be a home).
            const graphPath = ctx.path ?? file.name, dir = graphPath.split('/').slice(0, -1).join('/'), under = p => dir ? p.slice(dir.length + 1) : p;
            let files = null;
            // A source's own folder is walked when it is named, not before: a simulation source names a run of its world,
            // which is beside the graph's folder and not below it. Never the whole drive (a pane's drive may be a home):
            // only the folder a source asks for.
            const list = async d => walk(ctx.source, d.replace(/\/+$/, '')).catch(() => []);
            // A world or a definition is code: it is given as the document its run declares (null when it does not run).
            const folderFile = async p => {
                const text = await read(p);
                if (text === null)
                    return null;
                if (!isCodeDocument(p))
                    return { path: under(p), text };
                return { path: under(p), value: await declaredDocument(p, text).catch(() => null) };
            };
            const folderFiles = async () => {
                files ??= await walk(ctx.source, dir);
                return (await Promise.all(files.filter(p => isFolderGraphFile(under(p))).map(folderFile))).filter(Boolean);
            };
            const readBytes = async p => { try { return (await ctx.source.read(p)).bytes; } catch { return null; } };
            // A campaign's paths are in the folder that holds outreach/ (docs/outreach.md): above a status graph, else here.
            const base = campaignBase(), at = p => base ? `${base}/${p}` : p;
            const outreachCtx = { read: p => read(at(p)), list: async d => (await walk(ctx.source, at(d)).catch(() => [])).map(p => base ? p.slice(base.length + 1) : p) };
            const extra = { folder: async () => folderSource(await folderFiles()), outreach: (spec, c) => outreachSource(spec, { ...c, ...outreachCtx, extra }), sim: (spec, c) => simSource(spec, { ...c, readBytes, declare: declareWith(readBytes), list: async d => (await walk(ctx.source, d).catch(() => [])) }), company: (spec, c) => companySource(spec, c), captures: (spec, c) => capturesSource(spec, c), runs: spec => runsHistory(spec, sourceReader(ctx.source, dir)) };
            return resolveGraph(definition, { graphPath, read, list, extra });
        }
        async function load(options = {}) {
            const ticket = ++loadTicket;
            info.textContent = 'resolving…';
            if (pages) {
                graph = null; focus = null; selected = null; lay = null; shown = null; anim = null;
                delete root.dataset.focus; root.dataset.shown = '0';
                stage.hidden = true; legend.hidden = true; details.replaceChildren(); hits.replaceChildren();
                previousPage.disabled = true; nextPage.disabled = true;
            }
            try {
                let result = pages ? await pages.load(options) : await resolve();
                if (!alive || ticket !== loadTicket || !result) return;
                if (pages && (def.nodes?.length || def.edges?.length || def.sameAs?.length || def.sameAsIndex?.length || def.sources?.some(s => s.from !== 'research-bulk'))) {
                    const local = await resolve({ ...def, nodes: [...(def.nodes ?? []), ...result.nodes], edges: [...(def.edges ?? []), ...result.edges], sources: def.sources.filter(s => s.from !== 'research-bulk') });
                    if (!alive || ticket !== loadTicket) return;
                    result = { ...result, ...local, problems: [...local.problems, ...result.problems] };
                }
                graph = result;
            } catch (e) {
                if (alive && ticket === loadTicket && pages && !options.refresh && [400, 409].includes(e.status))
                    return load({ refresh: true }); // A new committed generation invalidates an older page cursor.
                if (alive && ticket === loadTicket) {
                    graph = null; stage.hidden = true; legend.hidden = true; details.replaceChildren();
                    problems.replaceChildren(notice(`${file.name}: ${e.message}`, 'error'));
                    info.textContent = l10n('workbench.ui.graph-unavailable', 'Graph unavailable');
                }
                return;
            }
            if (!alive || ticket !== loadTicket) return;
            if (pages) {
                previousPage.disabled = !pages.hasPrevious; nextPage.disabled = !pages.next;
                hits.replaceChildren(...searchGraph(graph, search.value, 12).map(n => h('option', { value: n.label }, `${n.kind} · ${n.id}`)));
            }
            problems.replaceChildren(...(graph.problems.length ? [h('details', { class: 'gx-prob', open: graph.problems.length <= 3 }, h('summary', {}, notice(l10n('workbench.ui.count-sources-could-not-be-read', '{count, plural, one {# source} other {# sources}} could not be read (the rest of the graph is shown)', { count: graph.problems.length }), 'warn')), h('ul', {}, graph.problems.map(p => h('li', {}, h('strong', {}, p.source), ` — ${p.error}`))))] : []));
            predictions?.update(graph);
            spaces?.dispose(); spaces = null;
            if (hasSpaces && graph.nodes.length) {
                const ids = new Set(graph.nodes.map(n => n.id)), stray = def.spaces.flatMap(sp => Object.keys(sp.points)).find(id => !ids.has(id));
                if (stray) problems.append(notice(l10n('workbench.ui.gx-space-stray', 'A space places "{id}", which is no node of this graph', { id: stray }), 'warn'));
                else spaces = mountSpaces(spacesHost, { graph: def, nodes: graph.nodes, colors: () => ({ text: token('--text-1', '#eee'), dim: token('--text-3', '#888'), brand: token('--brand', '#e6c14a') }), onPick: id => hop(id) });
                spaces?.show(spaceView);
            }
            if (!graph.nodes.length) { stage.hidden = true; legend.hidden = true; problems.append(notice(pages?.next ? l10n('workbench.ui.graph-empty-page', 'No matches on this page. Continue to the next page.') : pages ? l10n('workbench.ui.no-match', 'No match') : l10n('workbench.ui.this-graph-has-no-nodes-yet', 'This graph has no nodes yet: add nodes, edges or sources to the definition'), 'muted')); info.textContent = pages?.next ? l10n('workbench.ui.graph-more-pages', 'More pages available') : l10n('workbench.ui.no-match', 'No match'); publish(); return; }
            stage.hidden = false; legend.hidden = false;
            // The view offers the globe when nodes have a place. Its number (and the table's) can be any number that the nodes carry.
            const keys = numericKeys(), hasPlace = graph.nodes.some(placed);
            modeBtns.find(b => b.dataset.mode === 'globe').hidden = !hasPlace;
            if (!hasPlace && mode === 'globe') { mode = '2.5d'; root.dataset.mode = mode; for (const b of modeBtns) b.setAttribute('aria-pressed', String(b.dataset.mode === mode)); }
            if (!keys.includes(colour)) colour = keys.find(k => /inflow|output|effort/.test(k)) ?? keys[0] ?? '';
            colourSel.replaceChildren(...keys.map(k => h('option', { value: k, selected: k === colour }, k)));
            const start = pages?.query.node && graph.nodes.some(n => n.id === pages.query.node) ? pages.query.node : focus && graph.nodes.some(n => n.id === focus) ? focus : def.view?.node && graph.nodes.some(n => n.id === def.view.node) ? def.view.node : busiest(graph);
            focus = null; lay = null; shown = null;
            drawFilters();
            hop(start, { push: false, animate: false, user: false });
            drawLegend();
        }

        // ── layout and animation ────────────────────────────────────────────────────────────────────────────────
        function relayout(animate = true) {
            if (!graph || !focus) return;
            const seen = visible();
            const pageView = pages && pages.query.mode !== 'focus';
            const to = pageView ? layoutResearchPage(seen, focus, { maxNodes }) : layoutNeighbourhood(seen, focus, { depth, maxNodes });
            const from = shown ?? lay;
            lay = to;
            if (animate && from) anim = { from, to, t0: performance.now(), panX: cam.panX, panY: cam.panY };
            else { anim = null; shown = to; cam.panX = 0; cam.panY = 0; if (!zoomed) { const { w, h: ht } = size(); cam.zoom = fitZoom(to.nodes, camFor(), w, ht); } }
            info.textContent = (pageView ? l10n('workbench.ui.graph-page-count', 'Showing {count} of {total} nodes on this page', { count: to.nodes.length, total: graph.nodes.length }) : l10n('workbench.ui.length-of-total-in-reach-value', '{length} of {total} in reach{value} · {length2} nodes · {length3} edges', { length: to.nodes.length, total: to.total, value: to.truncated ? l10n('workbench.ui.nearest-shown', ' (nearest shown)') : '', length2: graph.nodes.length, length3: graph.edges.length })) + (seen.hidden ? l10n('workbench.ui.count-filtered-out', ' · {count} filtered out', { count: seen.hidden }) : '');
            root.dataset.hidden = String(seen.hidden);
            root.dataset.focus = focus; root.dataset.shown = String(to.nodes.length);
            render(); kick();
        }
        let revealed = false;
        function hop(id, { push = true, animate = true, user = true } = {}) {
            if (pages && user) {
                clearTimeout(searchTimer);
                if (push && focus && focus !== id) trail.push(focus);
                if (!revealed && ctx.reveal) { revealed = true; queueMicrotask(() => ctx.reveal('right', 'details')); }
                void load({ node: id });
                return;
            }
            if (!graph?.nodes.some(n => n.id === id)) return;
            // A person's first selection shows the Details tab. After that, the person arranges the right dock.
            if (user && !revealed && ctx.reveal) { revealed = true; queueMicrotask(() => ctx.reveal('right', 'details')); }
            if (push && focus && focus !== id) trail.push(focus);
            focus = id; select(id);
            back.disabled = !trail.length;
            relayout(animate);
        }
        function kick() { if (!raf) raf = requestAnimationFrame(tick); }
        function tick(now) {
            raf = 0;
            if (!alive) return;
            if (anim) {
                const t = Math.min(1, (now - anim.t0) / HOP_MS), k = ease(t);
                shown = lerpLayout(anim.from, anim.to, k);
                cam.panX = anim.panX * (1 - k); cam.panY = anim.panY * (1 - k);
                if (t >= 1) { shown = anim.to; anim = null; cam.panX = 0; cam.panY = 0; root.dataset.animating = 'false'; } else root.dataset.animating = 'true';
                draw();
                if (anim) kick();
                return;
            }
            draw();
        }

        // ── drawing ─────────────────────────────────────────────────────────────────────────────────────────────
        const size = () => ({ w: canvas.clientWidth || 1, h: canvas.clientHeight || 1 });
        const camFor = () => (mode === 'flat' ? { ...cam, pitch: Math.PI / 2 } : cam);
        function drawGlobe() {
            globe ??= mountGlobe(globeCanvas, { view: globeAt, onView: v => { globeAt = v; persist(); }, onPick: n => { if (n) hop(n.id); } });
            const seen = visible(), at = new Map(seen.nodes.filter(placed).map(n => [n.id, n]));
            const nodes = [...at.values()].map(n => ({ id: n.id, label: n.label, lat: n.data.lat, lon: n.data.lon, value: numberOf(n), boundary: n.data.boundary === true }));
            const edges = seen.edges.filter(e => at.has(e.from) && at.has(e.to)).map(e => { const a = at.get(e.from).data, b = at.get(e.to).data, v = e.data?.flow ?? e.data?.rate; return { from: [a.lat, a.lon], to: [b.lat, b.lon], value: typeof v === 'number' ? v : NaN }; });
            globe.draw({ nodes, edges, selected });
            root.dataset.placed = String(nodes.length);
        }
        function draw() {
            // A resize can arrive before the source is read (a `from: sim` source reads a run's data.bin first).
            if (!graph) return;
            if (mode === 'globe') { drawGlobe(); return; }
            if (mode === 'spaces') { spaces?.draw(selected); return; }
            if (mode === 'table' || !shown) return;
            const { w, h: ht } = size(), dpr = window.devicePixelRatio || 1;
            if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(ht * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(ht * dpr); }
            const g = canvas.getContext('2d'), c = camFor();
            g.setTransform(dpr, 0, 0, dpr, 0, 0);
            g.clearRect(0, 0, w, ht);
            paintNeighbourhood(g, shown, c, w, ht, { line: token('--border-2', '#333'), text: token('--text-1', '#eee'), dim: token('--text-3', '#888'), brand: token('--brand', '#e6c14a') }, { selected });
        }
        function drawLegend() {
            const statuses = new Set(graph.nodes.map(n => n.status).filter(Boolean));
            legend.replaceChildren(...(statuses.size ? NODE_STATUSES.filter(s => statuses.has(s)).map(s => h('span', { class: 'gx-key' }, h('i', { style: { background: STATUS_COLOR[s] } }), s)) : []),
                h('span', { class: 'gx-key gx-hint' }, l10n('workbench.ui.click-a-node-to-hop-drag', 'Click a node to hop · drag to pan · wheel to zoom · shift-drag to turn')));
        }

        // ── the table view and the details tab ──────────────────────────────────────────────────────────────────
        function render() {
            if (!graph) return;
            colourSel.hidden = !(mode === 'globe' || mode === 'table') || !colourSel.options.length;
            spaceGroup.hidden = mode !== 'spaces';
            spacesHost.hidden = mode !== 'spaces' || !spaces;
            if (mode === 'spaces') { canvas.hidden = true; table.hidden = true; globeCanvas.hidden = true; spaces?.draw(selected); return; }
            // Tilt and turn apply to the 2.5D view; a drag turns the globe.
            for (const s of [tilt, turn]) s.parentElement.style.display = mode === '2.5d' || mode === 'flat' ? '' : 'none';
            globeCanvas.hidden = mode !== 'globe';
            if (mode === 'globe') { table.hidden = true; canvas.hidden = true; drawGlobe(); }
            else if (mode !== 'table') { table.hidden = true; canvas.hidden = false; draw(); }
            else {
                canvas.hidden = true; table.hidden = false;
                const byId = new Map(graph.nodes.map(n => [n.id, n])), num = v => (Number.isFinite(v) ? String(+v.toPrecision(5)) : '');
                const rows = (lay?.nodes ?? []).map(n => h('tr', { class: n.id === selected ? 'sel' : '', 'data-id': n.id, tabIndex: 0, onClick: () => hop(n.id), onKeydown: e => { if (e.key === 'Enter') hop(n.id); } },
                    h('td', {}, n.order === null ? '—' : ['focus', '1st', '2nd', '3rd'][n.order] ?? n.order), h('td', {}, n.label), h('td', {}, n.kind), h('td', {}, n.status ? h('span', { class: 'gx-pill', style: { background: STATUS_COLOR[n.status] } }, n.status) : ''), ...(colour ? [h('td', { class: 'gx-num' }, num(numberOf(byId.get(n.id))))] : [])));
                table.replaceChildren(h('table', { class: 'sv-table' }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.order', 'Order'), l10n('workbench.ui.node', 'Node'), l10n('workbench.ui.kind', 'Kind'), l10n('workbench.ui.status', 'Status'), ...(colour ? [colour] : [])].map(t => h('th', {}, t)))), h('tbody', {}, rows)));
            }
        }
        function select(id) {
            selected = id; root.dataset.selected = id ?? '';
            const d = id ? nodeDetails(graph, id) : null;
            const records = graph?.nodes.find(n => n.id === id)?.data?.records;
            if (!d) { details.replaceChildren(h('p', { class: 'gx-empty' }, l10n('workbench.ui.select-a-node-to-see-what', 'Select a node to see what the files say about it'))); publish(); return; }
            const link = l => h('li', {}, h('span', { class: 'gx-dir' }, l.dir === 'out' ? '→' : '←'), h('span', { class: 'gx-kind' }, l.kind), l.other ? button(l.other.label, () => hop(l.other.id), { class: 'gx-link', title: l.other.id }) : '?', l.status ? h('span', { class: 'gx-pill', style: { background: STATUS_COLOR[l.status] } }, l.status) : null);
            details.replaceChildren(...[
                h('h3', {}, d.label),
                h('div', { class: 'gx-sub' }, h('span', { class: 'gx-kind' }, d.kind), d.status ? h('span', { class: 'gx-pill', style: { background: STATUS_COLOR[d.status] } }, d.status) : null, d.implicit ? h('span', { class: 'gx-kind' }, l10n('workbench.ui.named-by-an-edge-only', 'Named by an edge only')) : null),
                h('div', { class: 'gx-id' }, d.id),
                d.path && ctx.onOpenPath ? h('div', {}, button(l10n('workbench.ui.open-path', 'Open {path}', { path: d.path }), () => ctx.onOpenPath(d.path))) : d.path ? h('div', { class: 'gx-id' }, d.path) : null,
                d.source ? h('div', { class: 'gx-id' }, l10n('workbench.ui.from-source', 'From {source}', { source: d.source })) : null,
                outreachSummary(id),
                conversation(id),
                d.data.length ? h('dl', { class: 'props gx-data' }, d.data.filter(([k]) => !k.startsWith('outreach.')).slice(0, 40).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v.length > 300 ? v.slice(0, 300) + '…' : v)])) : null,
                pages ? button(l10n('workbench.ui.graph-source-records', 'Source records'), () => load({ records: id }), { 'data-graph-records': '' }) : null,
                Array.isArray(records) && records.length ? h('details', { class: 'gx-source-records' }, h('summary', {}, l10n('workbench.ui.graph-record-page', 'Records on this page')), h('pre', {}, JSON.stringify(records, null, 2))) : null,
                h('h4', { class: 'panel-head' }, l10n('workbench.ui.connections-degree', 'Connections ({degree})', { degree: d.degree })),
                d.links.length ? h('ul', { class: 'gx-links' }, d.links.slice(0, 60).map(link)) : h('p', { class: 'gx-empty' }, l10n('workbench.ui.no-connections', 'No connections')),
                d.id !== focus ? h('div', { class: 'gx-acts' }, button(icon('arrow-right'), () => hop(d.id), { class: 'icon-act', title: l10n('workbench.ui.hop-here', 'Hop here'), 'aria-label': l10n('workbench.ui.hop-here', 'Hop here') })) : null].filter(Boolean));
            publish();
        }
        /** What happened with a person in a campaign, in words (the status graph's `outreach` datum, docs/outreach.md). */
        function outreachSummary(id) {
            const o = graph.nodes.find(n => n.id === id)?.data?.outreach;
            if (!o || typeof o !== 'object') return null;
            const n = v => Number.isFinite(v) ? v : 0;
            const lines = [l10n('workbench.ui.outreach-messages-summary', '{actions, plural, one {# message} other {# messages}}: {sent} sent, {failed} failed, {unknown} unknown · {replies, plural, one {# reply} other {# replies}}', { actions: n(o.actions), sent: n(o.sent), failed: n(o.failed), unknown: n(o.unknown), replies: n(o.replies) })];
            if (typeof o.last === 'string') lines.push(l10n('workbench.ui.outreach-last-message', 'Last message {t}', { t: o.last.slice(0, 16).replace('T', ' ') }));
            if (typeof o.incentive === 'string') lines.push(o.disclosed ? l10n('workbench.ui.outreach-incentive-disclosed', 'Incentive: {incentive} (disclosed in every message)', { incentive: o.incentive }) : l10n('workbench.ui.outreach-incentive', 'Incentive: {incentive}', { incentive: o.incentive }));
            if (n(o.introductionsAskedFor)) lines.push(l10n('workbench.ui.outreach-introductions', '{count, plural, one {# introduction asked for} other {# introductions asked for}}', { count: n(o.introductionsAskedFor) }));
            return h('div', { class: 'gx-outreach' }, h('h4', { class: 'panel-head' }, l10n('workbench.ui.outreach', 'Outreach')), lines.map(t => h('div', {}, t)));
        }
        /** A person with an outreach thread: open its conversation (the thread's run, docs/outreach.md). */
        function conversation(id) {
            // The thread's run.json, a path of the campaign's folder (outreach/<id>/runs/<run>/): opened as a path of the drive.
            const rel = graph.nodes.find(n => n.id === id)?.data?.outreach?.run;
            if (typeof rel !== 'string' || !/(^|\/)runs\/[a-z0-9-]+\/run\.json$/.test(rel) || rel.split('/').includes('..')) return null;
            const base = campaignBase(), run = base ? `${base}/${rel}` : rel;
            return ctx.onOpenPath ? h('div', {}, button(l10n('workbench.ui.open-the-conversation', 'Open the conversation'), () => ctx.onOpenPath(run), { title: run, 'data-run': run })) : h('div', { class: 'gx-id' }, run);
        }
        function find() {
            if (pages) {
                clearTimeout(searchTimer);
                void load({ search: search.value });
                return;
            }
            const hits = searchGraph(graph, search.value, 8);
            info.textContent = hits.length ? `${hits.length} match${hits.length === 1 ? '' : 'es'}: ${hits[0].label}` : l10n('workbench.ui.no-match', 'No match');
            if (hits.length) hop(hits[0].id);
        }
        function setSpace(id) {
            spaceView = id;
            for (const b of spaceBtns) b.setAttribute('aria-pressed', String(b.dataset.spaceView === id));
            root.dataset.space = id; spaces?.show(id); persist();
        }
        function setMode(id) {
            mode = id; for (const b of modeBtns) b.setAttribute('aria-pressed', String(b.dataset.mode === id));
            root.dataset.mode = id; if (id !== 'table' && !zoomed && lay) { const { w, h: ht } = size(); cam.zoom = fitZoom((shown ?? lay).nodes, camFor(), w, ht); } render(); persist();
        }

        // ── pointer: click hops, drag pans, shift-drag turns, wheel zooms ───────────────────────────────────────
        let drag = null;
        canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, moved: false, shift: e.shiftKey }; canvas.focus(); });
        canvas.addEventListener('pointermove', e => {
            if (!drag) return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            if (!drag.moved && Math.hypot(dx, dy) < 4) return;
            drag.moved = true; anim = null;
            if (drag.shift) { cam.yaw += dx * .006; cam.pitch = Math.max(.35, Math.min(Math.PI / 2, cam.pitch - dy * .004)); turn.value = Math.round(cam.yaw * 180 / Math.PI); tilt.value = Math.round(cam.pitch * 180 / Math.PI); }
            else { cam.panX += dx; cam.panY += dy; }
            drag.x = e.clientX; drag.y = e.clientY;
            draw();
        });
        canvas.addEventListener('pointerup', e => {
            const d = drag; drag = null;
            if (!d) return;
            if (d.moved) { persist(); return; }
            const r = canvas.getBoundingClientRect(), n = shown && hit(shown.nodes, camFor(), r.width, r.height, e.clientX - r.left, e.clientY - r.top);
            if (n) hop(n.id);
        });
        canvas.addEventListener('pointercancel', () => { drag = null; });
        const detachGestures = attachTrackpadGestures(canvas, {
            onZoom(factor) {
                zoomed = true;
                cam.zoom = Math.max(.3, Math.min(3, cam.zoom * factor));
                draw();
                persist();
            },
            onPan(dx, dy, e) {
                anim = null;
                if (e.shiftKey) {
                    cam.yaw += dx * .006;
                    cam.pitch = Math.max(.35, Math.min(Math.PI / 2, cam.pitch - dy * .004));
                    turn.value = Math.round(cam.yaw * 180 / Math.PI);
                    tilt.value = Math.round(cam.pitch * 180 / Math.PI);
                } else {
                    cam.panX += dx;
                    cam.panY += dy;
                }
                draw();
                persist();
            },
        });
        canvas.addEventListener('keydown', e => { if (e.key === 'Escape' && trail.length) hop(trail.pop(), { push: false }); });
        // A read-only debug/automation hook: where a node is on screen now (the browser check uses it).
        Object.defineProperty(canvas, '__explorer', { value: { screenOf: id => { const n = shown?.nodes.find(x => x.id === id), { w, h: ht } = size(); return n ? project(n, camFor(), w, ht) : null; }, focus: () => focus, animating: () => !!anim }, enumerable: false });

        const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => draw()) : null;
        ro?.observe(stage);
        root.dataset.mode = mode; root.dataset.space = spaceView;
        select(null);
        await load(pages && typeof dv.node === 'string' ? { node: dv.node } : {});
        const refresh = () => { if (alive && pages && !document.hidden) void load(); };
        const refreshTimer = pages ? setInterval(refresh, 15000) : null;
        document.addEventListener('visibilitychange', refresh);
        const stopWatch = pages && typeof ctx.source?.watch === 'function' ? ctx.source.watch(refresh, { path: ctx.path ?? file.name }) : null;
        return () => { alive = false; loadTicket++; detachGestures(); pages?.dispose(); clearTimeout(searchTimer); clearInterval(refreshTimer); stopWatch?.(); document.removeEventListener('visibilitychange', refresh); if (raf) cancelAnimationFrame(raf); ro?.disconnect(); spaces?.dispose(); ctx.surface?.setPanels([]); };
    },
};
