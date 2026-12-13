/**
 * The embedding spaces of a graph (docs/formats.md § graphs, "embedding spaces"). A `.graph.json` may hold `spaces`:
 * the same nodes placed by each of several embeddings (the text of each node's graph, its structure, node2vec over
 * the board interlocks), each with the numbers that say how well it groups the nodes, and `spaceComparisons`: how
 * far two spaces agree. The numbers are written by the experiment that made them
 * (scripts/graphs/embedding-spaces-graph.mjs over docs/research/graph-embeddings.md); the explorer only reads them.
 *
 *   spaces[]            { id, label, model?, dimensions?, purity5, chance, silhouette?, points: { <node id>: [x, y] },
 *                         neighbours?: { <node id>: [<node id> × 5] } }
 *   spaceComparisons[]  { a, b, cka, ckaShuffled?, procrustes?, sharedNeighbours5?, spearman? }
 *
 * `points` is a 2-D layout of the space (any scale); `neighbours` are each node's nearest nodes in the space itself.
 * Pure: no DOM.
 */
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);

/** The first reason a graph's `spaces` / `spaceComparisons` are malformed, or null. */
export function spacesProblem(raw) {
    if (raw?.spaces === undefined && raw?.spaceComparisons === undefined)
        return null;
    if (!Array.isArray(raw.spaces) || !raw.spaces.length)
        return 'spaces is a list of embedding spaces';
    const seen = new Set();
    for (const [i, s] of raw.spaces.entries()) {
        if (!isObj(s) || typeof s.id !== 'string' || !s.id || seen.has(s.id))
            return `spaces[${i}] needs an id of its own`;
        seen.add(s.id);
        if (!num(s.purity5) || !num(s.chance))
            return `spaces[${i}] needs purity5 and chance (numbers)`;
        if (!isObj(s.points) || !Object.keys(s.points).length)
            return `spaces[${i}].points maps a node id to its [x, y]`;
        for (const [id, p] of Object.entries(s.points))
            if (!Array.isArray(p) || p.length !== 2 || !p.every(num))
                return `spaces[${i}].points["${id}"] is [x, y]`;
        if (s.neighbours !== undefined && (!isObj(s.neighbours) || Object.values(s.neighbours).some(l => !Array.isArray(l) || l.some(n => !(n in s.points)))))
            return `spaces[${i}].neighbours maps a node id to nodes that have a place in the space`;
    }
    for (const [i, c] of (raw.spaceComparisons ?? []).entries())
        if (!isObj(c) || !seen.has(c.a) || !seen.has(c.b) || !num(c.cka))
            return `spaceComparisons[${i}] needs a and b (ids of spaces) and cka`;
    return null;
}

/** The spaces of a graph, in the order the file lists them. */
export const spacesOf = graph => (Array.isArray(graph?.spaces) ? graph.spaces : []);

/** How two spaces compare (either order), or null. */
export const comparisonOf = (graph, a, b) => (graph?.spaceComparisons ?? []).find(c => (c.a === a && c.b === b) || (c.a === b && c.b === a)) ?? null;

/** A space's points fitted into a `w` × `h` box with `pad` around, one scale for both axes (a layout is not stretched). → Map id → { x, y }. */
export function fitPoints(space, w, h, pad = 14) {
    const e = Object.entries(space.points);
    const xs = e.map(([, p]) => p[0]), ys = e.map(([, p]) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), dx = Math.max(...xs) - x0 || 1, dy = Math.max(...ys) - y0 || 1;
    const k = Math.min((w - 2 * pad) / dx, (h - 2 * pad) / dy);
    const ox = (w - dx * k) / 2, oy = (h - dy * k) / 2;
    return new Map(e.map(([id, p]) => [id, { x: ox + (p[0] - x0) * k, y: oy + (p[1] - y0) * k }]));
}

/** The nearest placed node to (x, y) within `radius` pixels, or null. */
export function pointAt(fitted, x, y, radius = 9) {
    let best = null, d2 = radius * radius;
    for (const [id, p] of fitted) {
        const d = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d <= d2) { d2 = d; best = id; }
    }
    return best;
}

/** The share of a node's `k` nearest that have its kind, averaged over the nodes: the purity a file states, recomputed from the file. */
export function purityOf(space, kindOf, k = 5) {
    let sum = 0, n = 0;
    for (const [id, near] of Object.entries(space.neighbours ?? {})) {
        const list = near.slice(0, k);
        if (!list.length)
            continue;
        sum += list.filter(o => kindOf(o) === kindOf(id)).length / list.length;
        n++;
    }
    return n ? sum / n : NaN;
}
