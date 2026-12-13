/**
 * Embeddings of files on a sphere (pure; docs/embeddings.md). What text a file's one vector is made of, how a long
 * text's chunk vectors pool into one, how a scope's vectors are laid out on the unit sphere, how a file embedded later
 * is placed by its neighbours, the clusters, and the trustworthiness that measures a layout.
 *
 * The platform's search index object (deployments/platform/cloudflare/api-worker/src/data/search-index/embeddings.ts)
 * and the host run this same code. Nothing here reads a file, a model or a network. Every random choice is seeded:
 * the same vectors give the same sphere.
 */

/** The model every vector of the platform is made by (docs/embeddings.md § the model). */
export const EMBEDDING_MODEL = '@cf/qwen/qwen3-embedding-0.6b';
export const EMBEDDING_DIM = 1024;
/** A chunk's characters: well under the model's 8 192 tokens, at about 3 to 4 characters a token. */
export const CHUNK_CHARS = 6000;
/** A file's chunks at most: the first 48 000 characters say what a file is about. */
export const MAX_CHUNKS = 8;
/** A whole layout lays out at most this many points; the rest of a scope is placed by its neighbours. */
export const MAX_LAYOUT_POINTS = 2000;
/** The neighbours a layout keeps, a placement averages, and the trustworthiness counts. */
export const NEIGHBOURS = 10;

/** The text of a file's vector: its name, its title, its fields and its text (search's projection, `projectFile`). */
export function embeddingText({ name = '', title = '', fields = [], text = '' } = {}) {
    const facts = fields.filter(f => f && f.field && f.value !== undefined && f.value !== '').map(f => `${f.field}: ${f.value}`);
    return [name, title && title !== name ? title : '', facts.join('\n'), text].map(s => String(s ?? '').trim()).filter(Boolean).join('\n\n');
}

/**
 * A text's chunks: at most `max` of about `size` characters, each cut at a paragraph, a line or a space when one is in
 * its last fifth. [] for a text with nothing to say.
 */
export function chunksOf(text, { size = CHUNK_CHARS, max = MAX_CHUNKS } = {}) {
    const s = String(text ?? '').replace(/\r\n?/g, '\n').trim();
    const out = [];
    let at = 0;
    while (at < s.length && out.length < max) {
        let end = Math.min(s.length, at + size);
        if (end < s.length) {
            const window = s.slice(at + Math.floor(size * 0.8), end);
            const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' '));
            if (cut > 0) end = at + Math.floor(size * 0.8) + cut;
        }
        const chunk = s.slice(at, end).trim();
        if (chunk) out.push(chunk);
        at = end;
    }
    return out;
}

/** A short, stable sum of a text: a vector is made again only when its text's sum or its model changed. */
export function textSum(text) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    const s = String(text ?? '');
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 2654435761);
        h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return `${s.length}:${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}`;
}

/** A seeded random number generator (mulberry32). */
export function rng(seed = 1) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
}

/** `v` scaled to length 1, as a Float32Array; a zero vector stays zero. */
export function unit(v) {
    const n = Math.sqrt(dot(v, v));
    const out = new Float32Array(v.length);
    if (n > 0) for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
    return out;
}

/** Chunk vectors → the file's one vector: their mean, each weighted by its chunk's characters, normalised. */
export function meanPool(vectors, weights) {
    if (!vectors.length) return null;
    const d = vectors[0].length, sum = new Float64Array(d);
    vectors.forEach((v, c) => { const w = weights?.[c] ?? 1; const u = unit(v); for (let i = 0; i < d; i++) sum[i] += w * u[i]; });
    return unit(sum);
}

/** A vector as the bytes the store keeps (float32, little-endian), and back. */
export const vectorBytes = v => new Uint8Array(Float32Array.from(v).buffer);
export const bytesVector = b => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/** The `k` nearest of `vectors` to `q` by cosine (unit vectors): [{ index, similarity }], nearest first. */
export function nearest(q, vectors, k = NEIGHBOURS, skip = -1) {
    const best = [];
    for (let i = 0; i < vectors.length; i++) {
        if (i === skip) continue;
        offer(best, k, i, dot(q, vectors[i]));
    }
    return best;
}

/** Keep `best` the `k` highest by similarity, highest first: one insertion, no sort. */
function offer(best, k, index, similarity) {
    if (best.length >= k && similarity <= best[best.length - 1].similarity) return;
    let at = best.length;
    while (at > 0 && best[at - 1].similarity < similarity) at--;
    best.splice(at, 0, { index, similarity });
    if (best.length > k) best.pop();
}

/**
 * Every point's `k` nearest neighbours by cosine: [[{ index, similarity }]]. Each pair's dot product once, from one
 * packed float32 matrix (2 000 vectors of 1 024 in about 2 s in Node).
 */
export function neighbourLists(vectors, k = NEIGHBOURS) {
    const n = vectors.length, d = n ? vectors[0].length : 0, M = new Float32Array(n * d);
    vectors.forEach((v, i) => M.set(v, i * d));
    k = Math.min(k, n - 1);
    const lists = Array.from({ length: n }, () => []);
    for (let i = 0; i < n; i++) {
        const a = i * d;
        for (let j = i + 1; j < n; j++) {
            const b = j * d;
            let s = 0;
            for (let c = 0; c < d; c++) s += M[a + c] * M[b + c];
            offer(lists[i], k, j, s);
            offer(lists[j], k, i, s);
        }
    }
    return lists;
}

/** The first three principal directions' coordinates of unit vectors (power iteration on XᵀX, never forming it). */
function pca3(vectors, seed = 7) {
    const n = vectors.length, d = vectors[0].length, mean = new Float64Array(d);
    for (const v of vectors) for (let i = 0; i < d; i++) mean[i] += v[i] / n;
    const rand = rng(seed), dirs = [];
    for (let c = 0; c < 3; c++) {
        let w = new Float64Array(d).map(() => rand() - 0.5);
        for (let it = 0; it < 60; it++) {
            const proj = vectors.map(v => { let s = 0; for (let i = 0; i < d; i++) s += (v[i] - mean[i]) * w[i]; return s; });
            const next = new Float64Array(d);
            vectors.forEach((v, r) => { for (let i = 0; i < d; i++) next[i] += (v[i] - mean[i]) * proj[r]; });
            for (const p of dirs) { const s = dot(next, p); for (let i = 0; i < d; i++) next[i] -= s * p[i]; }
            const nn = Math.sqrt(dot(next, next));
            if (!nn) break;
            w = next.map(x => x / nn);
        }
        dirs.push(w);
    }
    return vectors.map(v => dirs.map(p => { let s = 0; for (let i = 0; i < d; i++) s += (v[i] - mean[i]) * p[i]; return s; }));
}

const norm3 = p => { const n = Math.hypot(p[0], p[1], p[2]) || 1; return [p[0] / n, p[1] / n, p[2] / n]; };

/**
 * The PCA layout: each point's first three principal coordinates, scaled to the unit sphere. The baseline the
 * measurement compares (docs/research/embeddings.md), and the start of {@link sphereLayout}.
 */
export function pcaSphere(vectors, { seed = 7 } = {}) {
    if (vectors.length === 0) return [];
    if (vectors.length === 1) return [[0, 0, 1]];
    return pca3(vectors, seed).map(norm3);
}

/**
 * The sphere layout (docs/embeddings.md § the sphere): UMAP's fuzzy neighbour graph of the cosine neighbours, then
 * stochastic gradient descent with negative sampling ON the sphere (each step in the tangent plane, then back to the
 * sphere), from the PCA layout. The sphere's radius during the descent grows with the points so a neighbourhood has
 * room; the answer is on the unit sphere. → [[x, y, z]] in the order of `vectors`.
 */
export function sphereLayout(vectors, { k = 15, epochs = 500, seed = 3, lists, spread = 1.5, negatives = 5 } = {}) {
    const n = vectors.length;
    if (n < 4) return pcaSphere(vectors);
    k = Math.min(k, n - 1);
    const nn = lists ?? neighbourLists(vectors, k);
    // UMAP's membership strength: rho is the nearest's distance, sigma makes the k strengths sum to log2(k).
    const w = new Map();
    nn.forEach((row, i) => {
        const ds = row.slice(0, k).map(r => 1 - r.similarity), rho = ds[0];
        let lo = 0, hi = Infinity, sigma = 1;
        for (let it = 0; it < 64; it++) {
            const s = ds.reduce((acc, d) => acc + Math.exp(-Math.max(0, d - rho) / sigma), 0);
            if (Math.abs(s - Math.log2(k)) < 1e-5) break;
            if (s > Math.log2(k)) { hi = sigma; sigma = (lo + hi) / 2; } else { lo = sigma; sigma = hi === Infinity ? sigma * 2 : (lo + hi) / 2; }
        }
        row.slice(0, k).forEach((r, c) => w.set(i * n + r.index, Math.exp(-Math.max(0, ds[c] - rho) / sigma)));
    });
    const edges = [];
    for (const [key, v] of w) {
        const i = Math.floor(key / n), j = key % n;
        const u = w.get(j * n + i) ?? 0;
        if (i > j && u) continue;
        edges.push([i, j, v + u - v * u]);
    }
    const maxW = Math.max(...edges.map(e => e[2]));
    const R = Math.max(2, Math.sqrt(n / (4 * Math.PI)) * spread);
    const Y = pcaSphere(vectors).map(p => p.map(x => x * R));
    const rand = rng(seed), a = 1.577, b = 0.895;
    const clip = x => Math.max(-4, Math.min(4, x));
    const toSphere = p => { const m = Math.hypot(p[0], p[1], p[2]) || 1; p[0] *= R / m; p[1] *= R / m; p[2] *= R / m; };
    for (let e = 0; e < epochs; e++) {
        const alpha = 1 - e / epochs;
        for (const [i, j, wt] of edges) {
            if (rand() > wt / maxW) continue;
            const yi = Y[i], yj = Y[j];
            const d2 = (yi[0] - yj[0]) ** 2 + (yi[1] - yj[1]) ** 2 + (yi[2] - yj[2]) ** 2;
            if (d2 > 0) {
                const g = (-2 * a * b * d2 ** (b - 1)) / (1 + a * d2 ** b);
                for (let c = 0; c < 3; c++) { const s = clip(g * (yi[c] - yj[c])) * alpha; yi[c] += s; yj[c] -= s; }
                toSphere(yi); toSphere(yj);
            }
            for (let s = 0; s < negatives; s++) {
                const m = Math.floor(rand() * n);
                if (m === i) continue;
                const ym = Y[m];
                const q2 = (yi[0] - ym[0]) ** 2 + (yi[1] - ym[1]) ** 2 + (yi[2] - ym[2]) ** 2;
                const g = (2 * b) / ((0.001 + q2) * (1 + a * q2 ** b));
                for (let c = 0; c < 3; c++) yi[c] += clip(g * (yi[c] - ym[c])) * alpha;
                toSphere(yi);
            }
        }
    }
    return Y.map(norm3);
}

/**
 * Where a file embedded after the layout goes (docs/embeddings.md § the sphere): the similarity-weighted mean of its
 * `k` nearest laid-out neighbours' positions, back on the sphere. `laid`: [{ vector, position }]. No other point moves.
 * → { position, neighbours: [{ index, similarity }] }.
 */
export function placeByNeighbours(vector, laid, k = NEIGHBOURS) {
    const near = nearest(vector, laid.map(p => p.vector), Math.min(k, laid.length));
    if (!near.length) return { position: [0, 0, 1], neighbours: [] };
    // The nearest weigh most: exp of the similarity over a temperature, so a far tenth neighbour hardly pulls.
    const top = near[0].similarity, p = [0, 0, 0];
    for (const { index, similarity } of near) {
        const wt = Math.exp((similarity - top) / 0.05);
        for (let c = 0; c < 3; c++) p[c] += wt * laid[index].position[c];
    }
    const m = Math.hypot(...p);
    return { position: m > 1e-9 ? norm3(p) : [...laid[near[0].index].position], neighbours: near };
}

/** How many clusters a scope of `n` points has: about √(n/2), from 2 to 24, and 1 below 6 points. */
export const clusterCount = n => (n < 6 ? 1 : Math.max(2, Math.min(24, Math.round(Math.sqrt(n / 2)))));

/**
 * Spherical k-means of positions on the unit sphere (the clusters the eye sees), seeded by k-means++.
 * → { labels: [cluster of each point], centroids: [[x, y, z]] }, the clusters ordered by size, largest first.
 */
export function sphericalKmeans(points, k = clusterCount(points.length), { seed = 11, iterations = 50 } = {}) {
    const n = points.length;
    if (!n) return { labels: [], centroids: [] };
    k = Math.max(1, Math.min(k, n));
    const rand = rng(seed), cents = [points[Math.floor(rand() * n)]];
    while (cents.length < k) {
        const d = points.map(p => Math.min(...cents.map(c => 1 - dot(p, c))));
        const total = d.reduce((s, x) => s + Math.max(0, x), 0);
        let r = rand() * total, pick = 0;
        for (; pick < n - 1; pick++) { r -= Math.max(0, d[pick]); if (r <= 0) break; }
        cents.push(points[pick]);
    }
    let labels = new Array(n).fill(0), centroids = cents.map(c => [...c]);
    for (let it = 0; it < iterations; it++) {
        const next = points.map(p => { let best = 0, bs = -Infinity; centroids.forEach((c, j) => { const s = dot(p, c); if (s > bs) { bs = s; best = j; } }); return best; });
        const sums = centroids.map(() => [0, 0, 0]);
        next.forEach((l, i) => { for (let c = 0; c < 3; c++) sums[l][c] += points[i][c]; });
        centroids = sums.map((s, j) => (Math.hypot(...s) > 1e-9 ? norm3(s) : centroids[j]));
        const same = next.every((l, i) => l === labels[i]);
        labels = next;
        if (same && it) break;
    }
    const order = centroids.map((_, j) => j).sort((x, y) => labels.filter(l => l === y).length - labels.filter(l => l === x).length || x - y);
    const rank = new Map(order.map((j, r) => [j, r]));
    return { labels: labels.map(l => rank.get(l)), centroids: order.map(j => centroids[j]) };
}

/** The nearest centroid of a position: a point placed by its neighbours joins that cluster. */
export function clusterOf(position, centroids) {
    let best = 0, bs = -Infinity;
    centroids.forEach((c, j) => { const s = dot(position, c); if (s > bs) { bs = s; best = j; } });
    return best;
}

/**
 * Trustworthiness (Venna and Kaski, 2001) of a layout at `k`: 1 when every point's `k` nearest on the sphere are among
 * its `k` nearest in the model's space; it falls with each intruder by how far down the model's ranking it is. The
 * model's distance is cosine; the sphere's is the angle (any distance that falls as the dot product rises ranks the
 * same). `vectors` and `positions` in the same order.
 */
export function trustworthiness(vectors, positions, k = NEIGHBOURS) {
    const n = vectors.length;
    k = Math.min(k, Math.floor((n - 1) / 2));
    if (k < 1) return 1;
    let penalty = 0;
    for (let i = 0; i < n; i++) {
        const high = [];
        for (let j = 0; j < n; j++) if (j !== i) high.push([j, dot(vectors[i], vectors[j])]);
        high.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
        const rank = new Map(high.map(([j], r) => [j, r + 1]));
        const low = [];
        for (let j = 0; j < n; j++) if (j !== i) low.push([j, dot(positions[i], positions[j])]);
        low.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
        for (const [j] of low.slice(0, k)) { const r = rank.get(j); if (r > k) penalty += r - k; }
    }
    return 1 - (2 / (n * k * (2 * n - 3 * k - 1))) * penalty;
}

/**
 * What a model is asked to name a cluster by (docs/embeddings.md § the sphere): its members' titles and names. The
 * answer is the model's; no code reads meaning from these words. At most 24 members, the nearest the centroid first.
 */
export function clusterLabelPrompt(members) {
    const lines = members.slice(0, 24).map(m => `- ${[m.title, m.name].filter(Boolean).filter((s, i, a) => a.indexOf(s) === i).join(' — ')}`);
    return [
        'These files were grouped together because what they say is alike.',
        'Name the group in two to five plain words a person would use. Answer with the name only.',
        '',
        ...lines,
    ].join('\n');
}

/**
 * The prompt again with the names the map's other clusters wear: the model must give this one another (the map shows
 * every cluster by its name, so two equal names tell nothing). The model decides the name; no rule picks it.
 */
export function withTaken(prompt, taken) {
    const [ask, ...rest] = String(prompt).split('\n\n');
    return [`${ask}\nThe other groups of this map are already named: ${taken.join('; ')}. Your name must differ from each of them and say what sets this group apart.`, ...rest].join('\n\n');
}

/** Two labels name the same cluster when they differ only in case and spacing: the map never shows both. */
export const sameLabel = (a, b) => String(a ?? '').trim().toLowerCase().replace(/\s+/g, ' ') === String(b ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** A cluster's cache key: its members' ids, in any order. The same members keep their label. */
export const membersSum = ids => textSum([...ids].sort().join('\n'));

/** A model's answer as a label: its first line, without quotes or a trailing stop, at most 60 characters. */
export const labelOf = answer => String(answer ?? '').trim().split('\n')[0].replace(/^["'“”‘’`*\s]+|["'“”‘’`*.\s]+$/g, '').slice(0, 60);
