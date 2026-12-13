/**
 * The graph view's rules (pure; docs/graph.md § the viewer): where the nodes go, how an edge of each kind is drawn,
 * which node is under the pointer, and which labels show. Nothing here reads a file, a network or the DOM;
 * packages/appkit/workbench/graph-view.js draws it on a canvas.
 *
 * The layout is force-directed: every pair of nodes repels (Barnes–Hut: a quadtree's far cells act as one body, so a
 * step is O(n log n)), each edge pulls its two ends to a rest length, a weak pull keeps the graph near the middle, and
 * the steps cool. It runs in steps (`step(k)`), so the view lays out a few thousand nodes over frames without holding
 * the page, and draws as it settles. Seeded: the same graph gives the same picture.
 */
import { edgeFamily } from './artifact-graph.js';

/** A small seeded random (mulberry32): the start positions, so a graph opens the same each time. */
function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Barnes–Hut's opening angle: a cell farther than its size / THETA acts as one body. */
const THETA = 0.9;

/**
 * A quadtree of the positions, as flat TypedArrays (zero per-cell JS objects/arrays): each cell's mass, centre of
 * mass, bounds and four children. → { repel(i, strength, out) } that adds node i's repulsion to `out` [fx, fy].
 */
function quadtree(pos, n) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < n; i++) {
        const x = pos[2 * i], y = pos[2 * i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    const size = Math.max(maxX - minX, maxY - minY, 1e-6) * 1.001;
    let cap = Math.max(64, n * 4);
    let len = 0;
    let x0a = new Float32Array(cap);
    let y0a = new Float32Array(cap);
    let sza = new Float32Array(cap);
    let cxa = new Float32Array(cap);
    let cya = new Float32Array(cap);
    let msa = new Int32Array(cap);
    let ch = new Int32Array(cap * 4);
    let bd = new Int32Array(cap);
    const grow = () => {
        const next = cap * 2;
        const gF = a => { const b = new Float32Array(next); b.set(a); return b; };
        const gI = (a, mul = 1) => { const b = new Int32Array(next * mul); b.set(a); return b; };
        x0a = gF(x0a); y0a = gF(y0a); sza = gF(sza); cxa = gF(cxa); cya = gF(cya);
        msa = gI(msa); ch = gI(ch, 4); bd = gI(bd);
        cap = next;
    };
    const cell = (x0, y0, s) => {
        if (len >= cap) grow();
        const id = len++;
        x0a[id] = x0; y0a[id] = y0; sza[id] = s;
        cxa[id] = 0; cya[id] = 0; msa[id] = 0; bd[id] = -1;
        const base = id * 4;
        ch[base] = -1; ch[base + 1] = -1; ch[base + 2] = -1; ch[base + 3] = -1;
        return id;
    };
    const root = cell(minX, minY, size);
    const childOf = (c, x, y) => {
        const h = sza[c] * 0.5;
        const q = (x >= x0a[c] + h ? 1 : 0) + (y >= y0a[c] + h ? 2 : 0);
        const slot = c * 4 + q;
        let cid = ch[slot];
        if (cid < 0) {
            cid = cell(x0a[c] + (q & 1 ? h : 0), y0a[c] + (q & 2 ? h : 0), h);
            ch[slot] = cid;
        }
        return cid;
    };
    const insert = (i) => {
        let c = root, depth = 0;
        const x = pos[2 * i], y = pos[2 * i + 1];
        for (;;) {
            const m = msa[c];
            cxa[c] = (cxa[c] * m + x) / (m + 1);
            cya[c] = (cya[c] * m + y) / (m + 1);
            msa[c] = m + 1;
            if (m === 0) {
                bd[c] = i;
                return;
            }
            if (depth > 40)
                return;
            if (bd[c] >= 0) {
                const j = bd[c];
                bd[c] = -2;
                const cj = childOf(c, pos[2 * j], pos[2 * j + 1]);
                msa[cj] = 1; cxa[cj] = pos[2 * j]; cya[cj] = pos[2 * j + 1]; bd[cj] = j;
            }
            c = childOf(c, x, y);
            depth++;
        }
    };
    for (let i = 0; i < n; i++)
        insert(i);
    const stack = new Int32Array(Math.max(128, n * 2));
    return {
        repel(i, strength, out) {
            const x = pos[2 * i], y = pos[2 * i + 1];
            let sp = 0;
            stack[sp++] = root;
            while (sp > 0) {
                const c = stack[--sp];
                const m = msa[c];
                if (!m || bd[c] === i)
                    continue;
                let dx = x - cxa[c], dy = y - cya[c];
                let d2 = dx * dx + dy * dy;
                const sz = sza[c];
                if (bd[c] >= 0 || (sz * sz) / Math.max(d2, 1e-9) < THETA * THETA) {
                    if (d2 < 1e-6) {
                        dx = ((i * 7919) % 13) / 13 - 0.5;
                        dy = ((i * 104729) % 17) / 17 - 0.5;
                        d2 = dx * dx + dy * dy + 1e-3;
                    }
                    const f = (strength * m) / d2;
                    out[0] += dx * f;
                    out[1] += dy * f;
                } else {
                    const base = c * 4;
                    for (let k = 0; k < 4; k++) {
                        const cid = ch[base + k];
                        if (cid >= 0)
                            stack[sp++] = cid;
                    }
                }
            }
        },
    };
}

/**
 * A layout of `n` nodes and `edges` ([[i, j], …], indices), run in steps. `{ positions (Float32Array [x0, y0, x1, y1
 * …], about unit spacing), step(k = 1) → whether it has settled, done }`. `seed` fixes the start; `iterations` how many
 * steps it cools over.
 */
export function forceLayout(n, edges, { seed = 1, iterations = 300, length = 30, repel = 900, gravity = 0.02 } = {}) {
    const pos = new Float32Array(2 * n), force = new Float32Array(2 * n), rnd = random(seed);
    const degree = new Uint16Array(n);
    for (const [a, b] of edges) {
        if (a >= 0 && a < n) degree[a] = Math.min(65535, degree[a] + 1);
        if (b >= 0 && b < n) degree[b] = Math.min(65535, degree[b] + 1);
    }
    // The start: a disc a node's spacing wide, so the first steps do not fling it apart.
    const r0 = length * Math.sqrt(n) / 2;
    for (let i = 0; i < n; i++) {
        const a = rnd() * Math.PI * 2, r = r0 * Math.sqrt(rnd());
        pos[2 * i] = Math.cos(a) * r;
        pos[2 * i + 1] = Math.sin(a) * r;
    }
    let t = 0;
    const out = [0, 0];
    const layout = {
        positions: pos,
        done: n < 2,
        step(k = 1) {
            for (let s = 0; s < k && !layout.done; s++) {
                const cool = 1 - t / iterations, max = length * 2 * cool + 0.5;
                force.fill(0);
                const tree = quadtree(pos, n);
                for (let i = 0; i < n; i++) {
                    out[0] = 0; out[1] = 0;
                    tree.repel(i, repel, out);
                    force[2 * i] += out[0] - pos[2 * i] * gravity;
                    force[2 * i + 1] += out[1] - pos[2 * i + 1] * gravity;
                }
                for (const [a, b] of edges) {
                    if (a === b || a < 0 || b < 0 || a >= n || b >= n)
                        continue;
                    const dx = pos[2 * b] - pos[2 * a], dy = pos[2 * b + 1] - pos[2 * a + 1], d = Math.hypot(dx, dy) || 1e-3;
                    // A spring to the rest length, shared by the ends by their degrees: a hub moves less.
                    const f = (d - length) / d * 0.5, wa = 1 / Math.max(1, degree[a]), wb = 1 / Math.max(1, degree[b]);
                    force[2 * a] += dx * f * wa; force[2 * a + 1] += dy * f * wa;
                    force[2 * b] -= dx * f * wb; force[2 * b + 1] -= dy * f * wb;
                }
                for (let i = 0; i < n; i++) {
                    const fx = force[2 * i], fy = force[2 * i + 1], m = Math.hypot(fx, fy);
                    const scale = m > max ? max / m : 1;
                    pos[2 * i] += fx * scale;
                    pos[2 * i + 1] += fy * scale;
                }
                if (++t >= iterations)
                    layout.done = true;
            }
            return layout.done;
        },
    };
    return layout;
}

/** The box of the positions: [minX, minY, maxX, maxY]. */
export function bounds(pos) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < pos.length; i += 2) {
        minX = Math.min(minX, pos[i]); maxX = Math.max(maxX, pos[i]);
        minY = Math.min(minY, pos[i + 1]); maxY = Math.max(maxY, pos[i + 1]);
    }
    return pos.length ? [minX, minY, maxX, maxY] : [0, 0, 0, 0];
}
/** The view that fits the positions in a `w` × `h` stage with `pad` pixels round: { x, y, k } (screen = world * k + x). */
export function fitView(pos, w, h, pad = 32) {
    const [x0, y0, x1, y1] = bounds(pos);
    const k = Math.min((w - 2 * pad) / Math.max(x1 - x0, 1), (h - 2 * pad) / Math.max(y1 - y0, 1), 4);
    return { k, x: w / 2 - ((x0 + x1) / 2) * k, y: h / 2 - ((y0 + y1) / 2) * k };
}

/**
 * How an edge of a kind is drawn (docs/graph.md § the viewer): a dash a family, so the kind reads without colour,
 * and the arrowhead at its `to`. `dash` in CSS pixels ([] solid).
 */
export const EDGE_STYLES = Object.freeze({
    'placed-in': { dash: [], width: 1.6 },
    'defined-by': { dash: [6, 3], width: 1.4 },
    'run-of': { dash: [1.5, 3], width: 1.4 },
    imports: { dash: [], width: 1 },
    'links-to': { dash: [4, 4], width: 1 },
    'refers-to': { dash: [8, 3, 2, 3], width: 1 },
    'related-as': { dash: [2, 2], width: 1.2 },
    flow: { dash: [], width: 1 },
});
export const edgeStyle = kind => EDGE_STYLES[edgeFamily(kind)] ?? { dash: [3, 5], width: 1 };

/** The narrowest and the widest a flow edge is drawn, in CSS pixels. */
export const FLOW_WIDTH = Object.freeze({ min: 0.6, max: 7 });
/**
 * How wide each flow edge is drawn (docs/graph.md § the viewer): by its quantity on a log scale, from the smallest to
 * the largest of the edges drawn in its own unit, so dollars are never measured against barrels. An edge with no
 * quantity (not a flow) is 0: it is drawn by its kind's style. One unit's edges of one quantity are all the middle.
 * `edges`: [{ quantity, unit }]. → Float32Array of widths.
 */
export function flowWidths(edges) {
    const range = new Map();
    for (const e of edges) {
        const q = Math.abs(Number(e?.quantity));
        if (!e?.unit || !(q > 0))
            continue;
        const r = range.get(e.unit) ?? range.set(e.unit, [Infinity, -Infinity]).get(e.unit);
        r[0] = Math.min(r[0], Math.log(q));
        r[1] = Math.max(r[1], Math.log(q));
    }
    const out = new Float32Array(edges.length);
    edges.forEach((e, i) => {
        const q = Math.abs(Number(e?.quantity)), r = e?.unit ? range.get(e.unit) : null;
        if (!r || !(q > 0)) {
            out[i] = typeof e?.quantity === 'number' ? FLOW_WIDTH.min : 0;
            return;
        }
        const t = r[1] > r[0] ? (Math.log(q) - r[0]) / (r[1] - r[0]) : 0.5;
        out[i] = FLOW_WIDTH.min + t * (FLOW_WIDTH.max - FLOW_WIDTH.min);
    });
    return out;
}

/** The node at a point of the world (`x`, `y`), within `radius` (world units): the nearest, or -1. */
export function nodeAt(pos, x, y, radius) {
    let best = -1, bestD = radius * radius;
    for (let i = 0; i < pos.length / 2; i++) {
        const dx = pos[2 * i] - x, dy = pos[2 * i + 1] - y, d = dx * dx + dy * dy;
        if (d <= bestD) {
            bestD = d;
            best = i;
        }
    }
    return best;
}

/**
 * Which labels show at this zoom (owner: "decimate labels"): the best first, by `rank` (a node's degree), each placed
 * if its box overlaps none placed before, at most `max`. `labels`: [{ i, x, y (the label's left middle, screen px), w,
 * h, rank }]. The hovered and the selected (`forced`) always show. → Set of indices.
 */
export function decimateLabels(labels, { forced = [], max = 120 } = {}) {
    const order = [...labels].sort((a, b) => (forced.includes(b.i) - forced.includes(a.i)) || b.rank - a.rank || a.i - b.i);
    const placed = [], shown = new Set();
    for (const l of order) {
        if (shown.size >= max && !forced.includes(l.i))
            continue;
        if (!forced.includes(l.i) && placed.some(p => l.x < p.x + p.w + 4 && p.x < l.x + l.w + 4 && Math.abs(l.y - p.y) * 2 < l.h + p.h + 2))
            continue;
        placed.push(l);
        shown.add(l.i);
    }
    return shown;
}

/**
 * A node's incoming and outgoing edges, for the right dock: `{ outgoing: [{ kind, node }], incoming: [{ kind, node }] }`
 * with `node` the index at the other end. `edges`: [[from, to, kind], …] by index.
 */
export function edgesAround(edges, i) {
    const outgoing = [], incoming = [];
    for (const [a, b, kind, edge] of edges) {
        if (a === i)
            outgoing.push({ kind, node: b, edge });
        else if (b === i)
            incoming.push({ kind, node: a, edge });
    }
    // A flow's rows come largest first: the partners that matter most.
    const byQuantity = (x, y) => (Math.abs(y.edge?.quantity ?? 0) - Math.abs(x.edge?.quantity ?? 0));
    return { outgoing: outgoing.sort(byQuantity), incoming: incoming.sort(byQuantity) };
}

export {
    allocateGraphStore,
    finalizeGraphTopology,
    layoutSphereFast,
    createIncrementalRefiner,
    buildSpatialIndex3D,
    createFrameScratch,
    cullAndProjectFrame,
    pickInFrame,
    pickSpatial3D,
    neighborsOf,
    buildGraphEngine,
    morton3D,
} from './graph-engine.js';
