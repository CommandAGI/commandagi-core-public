/* Views of a resolved graph (graphs.js): what a viewer needs beyond the query — hop distances, a 2.5D layout of a
   neighbourhood, its projection to the screen, the colour of a status, and the details of one node. Pure: no DOM, no
   canvas; the explorer editor (packages/appkit/workbench/editors/graph.js) draws what these return.

   2.5D: every node sits on a ring around the focus by its hop distance (its order), on a plane whose height falls with
   the order, so that the focus floats nearest the viewer and its 3rd-order connections lie farthest away. Nothing here
   is 3D geometry: a node has an (x, y) on the ground and an integer order; `project` turns them into screen positions,
   sizes and depths under a camera (yaw, pitch, zoom, pan). A hop re-runs `layoutNeighbourhood` with the new focus and
   the caller interpolates each node from its old position (`lerpLayout`). */

/** Hop distance from `root` over undirected edges: Map id → order (root 0), up to `max` hops. */
export function orders(graph, root, max = 3) {
    const adj = adjacency(graph);
    const order = new Map();
    if (!adj.has(root) && !graph.nodes.some((n) => n.id === root)) return order;
    order.set(root, 0);
    let frontier = [root];
    for (let d = 1; d <= max && frontier.length; d++) {
        const next = [];
        for (const id of frontier)
            for (const nb of adj.get(id) ?? []) if (!order.has(nb)) { order.set(nb, d); next.push(nb); }
        frontier = next;
    }
    return order;
}

/** id → Set of neighbour ids (undirected, no self loops). */
export function adjacency(graph) {
    const adj = new Map();
    for (const n of graph.nodes) adj.set(n.id, new Set());
    for (const e of graph.edges) {
        if (e.from === e.to || !adj.has(e.from) || !adj.has(e.to)) continue;
        adj.get(e.from).add(e.to);
        adj.get(e.to).add(e.from);
    }
    return adj;
}

/** The most connected node (ties: first by id): where an unfocused graph opens. */
export function busiest(graph) {
    const adj = adjacency(graph);
    let best = null, bestN = -1;
    for (const n of [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id))) {
        const d = adj.get(n.id)?.size ?? 0;
        if (d > bestN) { best = n.id; bestN = d; }
    }
    return best;
}

const TAU = Math.PI * 2;
export const LAYOUT = Object.freeze({ ringGap: 170, minSpacing: 64, layerHeight: 90 });

/**
 * A radial layout of the neighbourhood of `focus` within `depth` hops (1–3): { focus, nodes, edges, rings, depth,
 * total, truncated }. A node is { id, order, x, y, h, parent } (the focus at 0,0; h the height of its plane); an edge
 * keeps `from`/`to` and carries `kind`/`status`. Deterministic: the same graph and focus lay out the same. Each
 * node's wedge is proportional to its subtree, so a branch with many connections gets the room it needs; a ring
 * grows until its nodes are at least `minSpacing` apart. `maxNodes` keeps the focus and the best-connected per order.
 */
export function layoutNeighbourhood(graph, focus, { depth = 2, maxNodes = 400 } = {}) {
    const d = Math.max(1, Math.min(3, Math.floor(depth)));
    const adj = adjacency(graph);
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    if (!byId.has(focus)) return { focus, nodes: [], edges: [], rings: [], depth: d, total: 0, truncated: false };
    const order = orders(graph, focus, d);
    const total = order.size;
    // Best-connected first inside each order; the focus always stays.
    let ids = [...order.keys()];
    let truncated = false;
    if (ids.length > maxNodes) {
        truncated = true;
        const rank = (id) => [-(order.get(id) === 0 ? 1e9 : adj.get(id).size), order.get(id), id];
        ids = ids.sort((a, b) => { const ra = rank(a), rb = rank(b); return ra[0] - rb[0] || ra[1] - rb[1] || ra[2].localeCompare(rb[2]); }).slice(0, maxNodes);
    }
    const kept = new Set(ids);
    // The BFS tree: a node's parent is its first neighbour one order nearer (sorted for determinism).
    const label = (id) => byId.get(id).label ?? id;
    const sortIds = (a, b) => (byId.get(a).kind ?? '').localeCompare(byId.get(b).kind ?? '') || label(a).localeCompare(label(b)) || a.localeCompare(b);
    const parent = new Map(), children = new Map(ids.map((id) => [id, []]));
    for (const id of [...ids].sort(sortIds)) {
        const o = order.get(id);
        if (o === 0) continue;
        const p = [...adj.get(id)].filter((n) => kept.has(n) && order.get(n) === o - 1).sort(sortIds)[0];
        if (p !== undefined) { parent.set(id, p); children.get(p).push(id); }
    }
    // A kept node whose parent was cut has no place in the tree. Drop it; do not park it at the origin.
    const placed = new Set([focus]);
    const weight = new Map();
    const measure = (id) => { let w = 1; for (const c of children.get(id)) w += measure(c); weight.set(id, w); return w; };
    measure(focus);
    const pos = new Map([[focus, { x: 0, y: 0, order: 0, angle: 0 }]]);
    const perOrder = new Map();
    const collect = (id) => { for (const c of children.get(id)) { placed.add(c); perOrder.set(order.get(c), (perOrder.get(order.get(c)) ?? 0) + 1); collect(c); } };
    collect(focus);
    const radius = new Map();
    let prev = 0;
    for (let o = 1; o <= d; o++) {
        const n = perOrder.get(o) ?? 0;
        prev = Math.max(o * LAYOUT.ringGap, prev + LAYOUT.ringGap * 0.6, (n * LAYOUT.minSpacing) / TAU);
        radius.set(o, prev);
    }
    const wedge = (id, from, to) => {
        const kids = [...children.get(id)].sort(sortIds);
        const sum = kids.reduce((s, c) => s + weight.get(c), 0);
        let a = from;
        for (const c of kids) {
            const span = ((to - from) * weight.get(c)) / sum;
            const mid = a + span / 2, r = radius.get(order.get(c));
            pos.set(c, { x: Math.cos(mid) * r, y: Math.sin(mid) * r, order: order.get(c), angle: mid });
            wedge(c, a, a + span);
            a += span;
        }
    };
    wedge(focus, -Math.PI / 2, (3 * Math.PI) / 2); // the first child sits straight ahead of the viewer's up
    const nodes = [...placed].map((id) => {
        const p = pos.get(id), n = byId.get(id);
        return { id, order: p.order, x: round(p.x), y: round(p.y), h: (d - p.order) * LAYOUT.layerHeight, ...(parent.has(id) ? { parent: parent.get(id) } : {}), label: n.label ?? id, kind: n.kind ?? 'node', ...(n.status ? { status: n.status } : {}), ...(n.implicit ? { implicit: true } : {}) };
    }).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const shown = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => shown.has(e.from) && shown.has(e.to) && e.from !== e.to).map((e) => ({ from: e.from, to: e.to, kind: e.kind, ...(e.status ? { status: e.status } : {}), ...(e.label ? { label: e.label } : {}), tree: parent.get(e.to) === e.from || parent.get(e.from) === e.to }));
    return { focus, nodes, edges, rings: [...radius.entries()].filter(([o]) => (perOrder.get(o) ?? 0) > 0).map(([order, r]) => ({ order, radius: round(r), h: (d - order) * LAYOUT.layerHeight })), depth: d, total, truncated };
}
const round = (v) => Math.round(v * 100) / 100;

/**
 * A layout partway between two (`t` 0..1, eased by the caller): a node in both moves between its positions; one that
 * is new starts at its parent's old position (else at the focus) and grows; a node that is gone is left out. Returns
 * { nodes: [{ …node, x, y, h, alpha }] } in the target's order.
 */
export function lerpLayout(from, to, t) {
    const was = new Map((from?.nodes ?? []).map((n) => [n.id, n]));
    const k = Math.max(0, Math.min(1, t));
    return {
        ...to,
        nodes: to.nodes.map((n) => {
            const a = was.get(n.id) ?? was.get(n.parent) ?? { x: 0, y: 0, h: n.h };
            const kept = was.has(n.id);
            return { ...n, x: a.x + (n.x - a.x) * k, y: a.y + (n.y - a.y) * k, h: a.h + (n.h - a.h) * k, alpha: kept ? 1 : k };
        }),
    };
}

/** A default camera: yaw 0, a 55° tilt, zoom 1, panned to nothing. */
export const camera = (over = {}) => ({ yaw: 0, pitch: (55 * Math.PI) / 180, zoom: 1, panX: 0, panY: 0, ...over });

/**
 * A node's screen position under a camera, for a viewport of `w`×`h` pixels: { x, y, scale, depth }. `scale` (about
 * 0.55–1.5) is the perspective size a node and its label get; `depth` orders the painting (larger is nearer).
 */
export function project(node, cam, w, h) {
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    const rx = node.x * cy - node.y * sy, ry = node.x * sy + node.y * cy;
    const depth = ry * cp + node.h * sp; // nearer the viewer (lower on screen, or higher up) is larger
    const scale = Math.max(0.55, Math.min(1.5, 1 + depth / 900));
    return { x: w / 2 + cam.panX + rx * cam.zoom, y: h / 2 + cam.panY + (ry * sp - node.h * cp) * cam.zoom, scale, depth };
}

/**
 * The zoom (at most 1) that brings every node of `nodes` inside a `w`×`h` view with a margin, under `cam` panned to
 * nothing. A view opens with it, so that a narrow pane does not cut off a 3rd-order neighbourhood.
 */
export function fitZoom(nodes, cam, w, h, margin = 56) {
    if (!nodes.length) return 1;
    const c = { ...cam, zoom: 1, panX: 0, panY: 0 };
    let reach = 1;
    for (const n of nodes) {
        const p = project(n, c, w, h);
        reach = Math.max(reach, Math.abs(p.x - w / 2) / Math.max(1, w / 2 - margin), Math.abs(p.y - h / 2) / Math.max(1, h / 2 - margin));
    }
    return Math.max(0.3, Math.min(1, 1 / reach));
}

/** The node under a screen point (the nearest one, painted last), or null. `r` is the node's pixel radius at scale 1. */
export function hit(nodes, cam, w, h, px, py, r = 11) {
    let best = null;
    for (const n of nodes) {
        const p = project(n, cam, w, h), rr = r * p.scale * Math.max(0.6, Math.min(1.2, cam.zoom)) + 3;
        if ((p.x - px) ** 2 + (p.y - py) ** 2 <= rr * rr && (!best || p.depth > best.depth)) best = { node: n, depth: p.depth };
    }
    return best?.node ?? null;
}

/** Status colours: success, failure, pending (waiting on a reply or a follow-up), unknown (never asserted). */
export const STATUS_COLOR = Object.freeze({ success: '#2e9d5b', failure: '#d24545', pending: '#d9982b', unknown: '#8b93a3' });
/** A stable colour for a node kind with no status. */
export function kindColor(kind) {
    let h = 0;
    for (const c of String(kind ?? 'node')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return `hsl(${h % 360} 45% 55%)`;
}

/**
 * The details of one node for the right region's Details tab: its label, kind, path, status, its neighbours grouped by
 * edge kind and direction, and its data as ordered [key, value] rows (nested values as JSON text).
 */
const shown = (v) => v !== '' && v !== null && v !== undefined;
const scalar = (v) => v === null || typeof v !== 'object';
/**
 * A node's data as rows a person reads: `[key, text]`. A nested object's fields become `parent.field` rows (one level);
 * a list is its items joined with commas, an object item as its plain values (a card's `social` entry reads
 * "twitter https://…"); only what is deeper still becomes JSON text. Empty values and empty lists are left out.
 */
const itemText = (v) => scalar(v) ? String(v) : Array.isArray(v) ? (v.every(scalar) ? v.filter(shown).join(', ') : JSON.stringify(v)) : Object.values(v).every(scalar) ? Object.values(v).filter(shown).join(' ') : JSON.stringify(v);
const valueText = (v) => Array.isArray(v) ? v.filter(shown).map(itemText).filter(Boolean).join(', ') : itemText(v);
export function detailRows(data) {
    const rows = [];
    const add = (k, v) => { if (!shown(v)) return; const t = valueText(v); if (t !== '') rows.push([k, t]); };
    for (const [k, v] of Object.entries(data ?? {})) {
        if (v && typeof v === 'object' && !Array.isArray(v)) for (const [k2, v2] of Object.entries(v)) add(`${k}.${k2}`, v2);
        else add(k, v);
    }
    return rows;
}
export function nodeDetails(graph, id) {
    const byId = new Map();
    for (let i = 0; i < graph.nodes.length; i++) {
        const x = graph.nodes[i];
        byId.set(x.id, x);
    }
    const n = byId.get(id);
    if (!n) return null;
    const links = [];
    for (let i = 0; i < graph.edges.length; i++) {
        const e = graph.edges[i];
        if (e.from === id && e.to !== id) links.push({ dir: 'out', kind: e.kind, other: byId.get(e.to), ...(e.status ? { status: e.status } : {}), ...(e.label ? { label: e.label } : {}) });
        else if (e.to === id && e.from !== id) links.push({ dir: 'in', kind: e.kind, other: byId.get(e.from), ...(e.status ? { status: e.status } : {}), ...(e.label ? { label: e.label } : {}) });
    }
    links.sort((a, b) => a.kind.localeCompare(b.kind) || a.dir.localeCompare(b.dir) || (a.other?.label ?? '').localeCompare(b.other?.label ?? ''));
    const data = detailRows(n.data);
    return { id, label: n.label, kind: n.kind, ...(n.path ? { path: n.path } : {}), ...(n.status ? { status: n.status } : {}), ...(n.source ? { source: n.source } : {}), ...(n.implicit ? { implicit: true } : {}), degree: links.length, links, data };
}

/**
 * The part of a graph a view shows under its filters (the old graph app's filters, kept in the explorer): node kinds,
 * edge kinds and a text filter on label or id. `keep` (the focus) always stays, so a filter never removes a hop. A node
 * that an edge-kind filter leaves with no edge of those kinds drops out, as the old view did. → { nodes, edges, hidden }
 * (hidden: how many nodes the filters took out).
 */
export function filterGraph(graph, { kinds, edgeKinds, q, keep } = {}) {
    let edges = graph.edges, nodes = graph.nodes;
    if (edgeKinds?.length) {
        const want = new Set(edgeKinds);
        const keptEdges = [];
        const touched = new Set();
        for (let i = 0; i < edges.length; i++) {
            const e = edges[i];
            if (want.has(e.kind)) {
                keptEdges.push(e);
                touched.add(e.from);
                touched.add(e.to);
            }
        }
        edges = keptEdges;
        nodes = nodes.filter((n) => touched.has(n.id) || n.id === keep);
    }
    if (kinds?.length) { const want = new Set(kinds); nodes = nodes.filter((n) => want.has(n.kind) || n.id === keep); }
    const text = String(q ?? '').trim().toLowerCase();
    if (text) nodes = nodes.filter((n) => n.id === keep || String(n.label ?? '').toLowerCase().includes(text) || n.id.toLowerCase().includes(text));
    const ids = new Set();
    for (let i = 0; i < nodes.length; i++) ids.add(nodes[i].id);
    const filteredEdges = [];
    for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        if (ids.has(e.from) && ids.has(e.to)) filteredEdges.push(e);
    }
    return { ...graph, nodes, edges: filteredEdges, hidden: graph.nodes.length - nodes.length };
}
/** The node kinds and edge kinds a graph has, in order of how many there are (the filter chips). */
export function kindsOf(graph) {
    const count = (xs) => [...xs.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
    return { kinds: count(graph.nodes.map((n) => n.kind ?? 'node')), edgeKinds: count(graph.edges.map((e) => e.kind ?? 'edge')) };
}
/**
 * The definition's text with `view` replaced (or removed when it says nothing), every other field as the author wrote it
 * ("save view" in the explorer: the old graph app's withView). Empty filters are left out.
 */
export function withView(text, view) {
    const raw = JSON.parse(text && String(text).trim() ? text : '{}');
    const v = {};
    if (typeof view.node === 'string' && view.node) v.node = view.node;
    if (Number.isInteger(view.depth) && view.depth >= 1 && view.depth <= 3) v.depth = view.depth;
    for (const k of ['kinds', 'edgeKinds']) if (Array.isArray(view[k]) && view[k].length) v[k] = [...view[k]];
    if (typeof view.q === 'string' && view.q.trim()) v.q = view.q.trim();
    if (Number.isInteger(view.maxNodes) && view.maxNodes > 0) v.maxNodes = view.maxNodes;
    const { view: _old, ...rest } = raw;
    return `${JSON.stringify(Object.keys(v).length ? { ...rest, view: v } : rest, null, 2)}\n`;
}
