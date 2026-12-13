/* The graph explorer's spaces view (docs/formats.md § graphs, "embedding spaces"): the graph's nodes placed by each of
   its embeddings, side by side or one large. Each panel has the space's name, its 5-nearest-neighbour purity beside the
   purity by chance, and its silhouette; below the panels, how far two spaces agree (linear CKA beside its value with
   the items shuffled). The numbers are the file's (embedding-spaces.js); nothing is computed here. A click selects a
   node in every space at once: it and its 5 nearest in each space are marked, so the person sees which neighbours a
   space keeps and which another loses. Colour is the node's kind. */
import { h } from '../dom.js';
import { l10n } from '../i18n.js';
import { fitPoints, pointAt, comparisonOf } from '../../../domain/world/embedding-spaces.js';
import { kindColor } from '../../../domain/world/graph-view.js';

const f2 = v => (Number.isFinite(v) ? v.toFixed(2) : '–');

/**
 * `spec`: { graph (the resolved definition: spaces, spaceComparisons), nodes: [{ id, label, kind }], colors: () => { text, dim, brand },
 * onPick(id) }. → { show(view: 'all' | space id), draw(selected), view(), dispose() }.
 */
export function mountSpaces(host, { graph, nodes, colors, onPick }) {
    const spaces = graph.spaces, byId = new Map(nodes.map(n => [n.id, n]));
    let view = 'all', selected = null;
    const panels = spaces.map(space => {
        const canvas = h('canvas', { class: 'gx-space-canvas', tabIndex: 0, role: 'img', 'data-space-canvas': space.id, 'aria-label': l10n('workbench.ui.gx-space-canvas', '{space}: the nodes placed by this embedding', { space: space.label ?? space.id }) });
        const root = h('section', { class: 'gx-space', 'data-space': space.id },
            h('header', {}, h('h4', {}, space.label ?? space.id),
                h('span', { class: 'gx-space-stat', 'data-space-purity': space.id, title: l10n('workbench.ui.gx-purity-title', 'The share of a node\'s 5 nearest nodes that have its kind, beside the share by chance') },
                    l10n('workbench.ui.gx-purity', '5-NN purity {purity} · chance {chance}', { purity: f2(space.purity5), chance: f2(space.chance) })),
                Number.isFinite(space.silhouette) ? h('span', { class: 'gx-space-stat', 'data-space-silhouette': space.id }, l10n('workbench.ui.gx-silhouette', 'Silhouette {value}', { value: space.silhouette.toFixed(3) })) : null,
                Number.isFinite(space.dimensions) ? h('span', { class: 'gx-space-stat' }, l10n('workbench.ui.gx-dimensions', '{count} dimensions', { count: space.dimensions })) : null),
            canvas);
        const panel = { space, root, canvas, fitted: new Map(), size: [0, 0] };
        canvas.addEventListener('pointerup', e => {
            const r = canvas.getBoundingClientRect(), id = pointAt(panel.fitted, e.clientX - r.left, e.clientY - r.top);
            if (id) onPick?.(id);
        });
        // A read-only hook for the browser check: where a node is drawn in this space now.
        Object.defineProperty(canvas, '__space', { value: { screenOf: id => panel.fitted.get(id) ?? null }, enumerable: false });
        return panel;
    });
    const grid = h('div', { class: 'gx-spaces-grid' }, panels.map(p => p.root));
    const compare = h('ul', { class: 'gx-compare', 'data-space-compare': '' });
    const root = h('div', { class: 'gx-spaces' }, grid, compare);
    host.append(root);

    const nameOf = id => spaces.find(s => s.id === id)?.label ?? id;
    function drawCompare() {
        const pairs = [];
        for (let i = 0; i < spaces.length; i++)
            for (let j = i + 1; j < spaces.length; j++)
                if (view === 'all' || spaces[i].id === view || spaces[j].id === view) {
                    const c = comparisonOf(graph, spaces[i].id, spaces[j].id);
                    if (c) pairs.push(c);
                }
        compare.replaceChildren(...pairs.map(c => h('li', { 'data-space-pair': `${c.a},${c.b}`, title: l10n('workbench.ui.gx-cka-title', 'Linear CKA: 1 when the two spaces place the nodes alike. In brackets, its mean when one space\'s nodes are shuffled') },
            h('span', {}, `${nameOf(c.a)} ~ ${nameOf(c.b)}`), h('strong', {}, l10n('workbench.ui.gx-cka', 'CKA {cka}', { cka: f2(c.cka) })),
            Number.isFinite(c.ckaShuffled) ? h('small', {}, l10n('workbench.ui.gx-cka-shuffled', '({shuffled} shuffled)', { shuffled: f2(c.ckaShuffled) })) : null)));
    }

    function drawPanel(p) {
        const w = p.canvas.clientWidth || 1, ht = p.canvas.clientHeight || 1, dpr = window.devicePixelRatio || 1;
        if (p.canvas.width !== Math.round(w * dpr) || p.canvas.height !== Math.round(ht * dpr)) { p.canvas.width = Math.round(w * dpr); p.canvas.height = Math.round(ht * dpr); }
        const g = p.canvas.getContext('2d'), c = colors();
        if (!g) return;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, w, ht);
        p.fitted = fitPoints(p.space, w, ht, 18);
        const near = new Set(selected ? p.space.neighbours?.[selected] ?? [] : []);
        const dim = selected && p.fitted.has(selected);
        if (dim && p.space.neighbours?.[selected]) {
            const a = p.fitted.get(selected);
            g.strokeStyle = c.brand; g.globalAlpha = .7; g.lineWidth = 1;
            for (const o of near) { const b = p.fitted.get(o); if (!b) continue; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
        }
        for (const [id, at] of p.fitted) {
            const hot = id === selected || near.has(id);
            g.globalAlpha = dim && !hot ? .35 : 1;
            g.beginPath(); g.arc(at.x, at.y, hot ? 5 : 3.5, 0, Math.PI * 2);
            g.fillStyle = kindColor(byId.get(id)?.kind); g.fill();
            if (id === selected) { g.lineWidth = 2.5; g.strokeStyle = c.brand; g.stroke(); }
        }
        g.globalAlpha = 1; g.font = '11px system-ui, sans-serif'; g.fillStyle = c.text;
        for (const id of [selected, ...near]) {
            const at = id && p.fitted.get(id);
            if (at) g.fillText(byId.get(id)?.label ?? id, Math.min(at.x + 8, w - 110), at.y - 6);
        }
        p.root.dataset.drawn = String(p.fitted.size);
    }
    function draw(next = selected) {
        selected = next;
        for (const p of panels) if (!p.root.hidden) drawPanel(p);
    }
    function show(next) {
        view = next === 'all' || spaces.some(s => s.id === next) ? next : 'all';
        for (const p of panels) p.root.hidden = view !== 'all' && p.space.id !== view;
        root.dataset.view = view;
        grid.dataset.count = String(view === 'all' ? spaces.length : 1);
        drawCompare();
        draw();
    }
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => draw()) : null;
    ro?.observe(grid);
    show('all');
    return { show, draw, view: () => view, dispose: () => { ro?.disconnect(); root.remove(); }, hidden: v => { root.hidden = v; } };
}
