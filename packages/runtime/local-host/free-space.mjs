/**
 * THE FREE SPACE OF AN ASSEMBLY, AS A GRID: what the board-fit gate's cables check (./board-fit.mjs) runs a lead
 * through. Pure: it reads triangles (the kernel's own tessellation, a 3MF's objects) and answers cells.
 *
 *   grid        cubic cells of `h` mm over a box; a cell is taken when its centre is inside a solid (each column's
 *               crossings, counted by the faces' outward normals, so two solids that overlap are both kept) or when
 *               a face passes through it (a wall thinner than a cell is never a gap)
 *   distance    the exact Euclidean distance transform (Felzenszwalb and Huttenlocher, "Distance Transforms of Sampled
 *               Functions", 2012): each free cell's distance to the nearest taken cell
 *   clearance   a free cell's distance less half a cell: the radius of a round cable whose axis runs through the
 *               cell's centre and touches nothing (exact on a cell's faces, at most half a cell short elsewhere)
 *   widest way  among the ways from one set of cells to another through free cells, the one whose least clearance is
 *               greatest (a maximin path: a bucket queue on clearance in 0.1 mm steps), and that least clearance
 */

/** A grid over `box` (min, max in mm) of cells at most `h` mm, at most `maxCells` of them (the cells grow to fit). */
export function gridOver(box, { h = 0.5, maxCells = 4e6 } = {}) {
    const span = [0, 1, 2].map(i => box.max[i] - box.min[i]);
    const step = Math.max(h, Math.ceil(Math.cbrt((span[0] * span[1] * span[2]) / maxCells) * 10) / 10);
    const n = span.map(s => Math.max(1, Math.ceil(s / step)));
    // A centre never lies on a face drawn at a round number: the origin is off the box by a part no model uses.
    const origin = box.min.map(v => v - step * 0.0137);
    return { h: step, n, origin, size: n[0] * n[1] * n[2] };
}
export const cellOf = (g, i, j, k) => i + g.n[0] * (j + g.n[1] * k);
export const centreOf = (g, c) => {
    const i = c % g.n[0], j = Math.floor(c / g.n[0]) % g.n[1], k = Math.floor(c / (g.n[0] * g.n[1]));
    return [g.origin[0] + (i + 0.5) * g.h, g.origin[1] + (j + 0.5) * g.h, g.origin[2] + (k + 0.5) * g.h];
};
const indexOf = (g, p, a) => Math.floor((p - g.origin[a]) / g.h);

/**
 * The cells a solid takes: `positions` (its triangles' corners, 9 numbers a triangle, outward faces counter-clockwise).
 * `mark(c)` is called for each. → the count.
 */
export function rasterize(g, positions, mark) {
    const { h, n, origin } = g;
    const cols = new Map();
    let count = 0;
    const take = c => { mark(c); count++; };
    for (let t = 0; t + 8 < positions.length; t += 9) {
        const a = [positions[t], positions[t + 1], positions[t + 2]], b = [positions[t + 3], positions[t + 4], positions[t + 5]], c = [positions[t + 6], positions[t + 7], positions[t + 8]];
        // The face itself: split at its longest edge's middle until no edge is longer than half a cell, then its
        // corners and middle (a sliver splits into as many pieces as it is long, not as its square).
        const stack = [[a, b, c]];
        while (stack.length) {
            const [p, q, r] = stack.pop();
            const e = [Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]), Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]), Math.hypot(p[0] - r[0], p[1] - r[1], p[2] - r[2])];
            const longest = Math.max(...e);
            if (longest > h / 2) {
                const [x, y, z] = e[0] === longest ? [p, q, r] : e[1] === longest ? [q, r, p] : [r, p, q];
                const m = [(x[0] + y[0]) / 2, (x[1] + y[1]) / 2, (x[2] + y[2]) / 2];
                stack.push([x, m, z], [m, y, z]);
                continue;
            }
            for (const s of [p, q, r, [(p[0] + q[0] + r[0]) / 3, (p[1] + q[1] + r[1]) / 3, (p[2] + q[2] + r[2]) / 3]]) {
                const i = indexOf(g, s[0], 0), j = indexOf(g, s[1], 1), k = indexOf(g, s[2], 2);
                if (i >= 0 && j >= 0 && k >= 0 && i < n[0] && j < n[1] && k < n[2])
                    take(cellOf(g, i, j, k));
            }
        }
        // The columns (along z) whose centres the face's shadow covers: where they cross it, and which way.
        const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
        if (Math.abs(nz) < 1e-12)
            continue;
        const i0 = Math.max(0, Math.ceil((Math.min(a[0], b[0], c[0]) - origin[0]) / h - 0.5)), i1 = Math.min(n[0] - 1, Math.floor((Math.max(a[0], b[0], c[0]) - origin[0]) / h - 0.5));
        const j0 = Math.max(0, Math.ceil((Math.min(a[1], b[1], c[1]) - origin[1]) / h - 0.5)), j1 = Math.min(n[1] - 1, Math.floor((Math.max(a[1], b[1], c[1]) - origin[1]) / h - 0.5));
        for (let i = i0; i <= i1; i++)
            for (let j = j0; j <= j1; j++) {
                const x = origin[0] + (i + 0.5) * h, y = origin[1] + (j + 0.5) * h;
                // Barycentric weights of (x, y) in the face's shadow.
                const w1 = ((b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x)) / nz;
                const w2 = ((c[0] - x) * (a[1] - y) - (c[1] - y) * (a[0] - x)) / nz;
                const w3 = 1 - w1 - w2;
                if (w1 < 0 || w2 < 0 || w3 < 0)
                    continue;
                const z = w1 * a[2] + w2 * b[2] + w3 * c[2];
                const key = i + n[0] * j;
                if (!cols.has(key))
                    cols.set(key, []);
                // An outward face that looks down is where a column going up enters the solid.
                cols.get(key).push([z, nz < 0 ? 1 : -1]);
            }
    }
    for (const [key, list] of cols) {
        list.sort((p, q) => p[0] - q[0]);
        const i = key % n[0], j = Math.floor(key / n[0]);
        let wind = 0;
        for (let e = 0; e < list.length - 1; e++) {
            wind += list[e][1];
            if (wind <= 0)
                continue;
            const k0 = Math.max(0, Math.ceil((list[e][0] - origin[2]) / h - 0.5)), k1 = Math.min(n[2] - 1, Math.floor((list[e + 1][0] - origin[2]) / h - 0.5));
            for (let k = k0; k <= k1; k++)
                take(cellOf(g, i, j, k));
        }
    }
    return count;
}

/** The cells of an axis-aligned box (min, max, mm) whose centres are in it. */
export function cellsInBox(g, box) {
    const out = [];
    const lo = [0, 1, 2].map(a => Math.max(0, Math.ceil((box.min[a] - g.origin[a]) / g.h - 0.5)));
    const hi = [0, 1, 2].map(a => Math.min(g.n[a] - 1, Math.floor((box.max[a] - g.origin[a]) / g.h - 0.5)));
    for (let k = lo[2]; k <= hi[2]; k++)
        for (let j = lo[1]; j <= hi[1]; j++)
            for (let i = lo[0]; i <= hi[0]; i++)
                out.push(cellOf(g, i, j, k));
    return out;
}

/** Far: no seed on the line. Finite, so the parabolas' crossings stay numbers. */
const FAR = 1e20;
/** One line of the squared distance transform (Felzenszwalb's lower envelope of parabolas): `f` in, `d` out, `n` long. */
function line(f, d, n, v, z) {
    let k = 0;
    v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < n; q++) {
        let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        while (s <= z[k]) {
            k--;
            s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        }
        k++;
        v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
        while (z[k + 1] < q)
            k++;
        d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
}

/** The squared distance, in cells, from each cell to the nearest cell `seed(c)` holds (0 on a seed; Infinity with no seed). → Float32Array */
export function distanceTransform(g, seed) {
    const { n, size } = g;
    const out = new Float32Array(size);
    for (let c = 0; c < size; c++)
        out[c] = seed(c) ? 0 : FAR;
    const longest = Math.max(...n);
    const f = new Float64Array(longest), d = new Float64Array(longest), v = new Int32Array(longest), z = new Float64Array(longest + 1);
    const strides = [1, n[0], n[0] * n[1]];
    for (let a = 0; a < 3; a++) {
        const [b, c2] = [0, 1, 2].filter(x => x !== a);
        for (let p = 0; p < n[b]; p++)
            for (let q = 0; q < n[c2]; q++) {
                const base = p * strides[b] + q * strides[c2];
                for (let t = 0; t < n[a]; t++)
                    f[t] = out[base + t * strides[a]];
                line(f, d, n[a], v, z);
                for (let t = 0; t < n[a]; t++)
                    out[base + t * strides[a]] = d[t];
            }
    }
    for (let c = 0; c < size; c++)
        if (out[c] >= FAR / 2)
            out[c] = Infinity;
    return out;
}

/** A free cell's clearance in mm from its squared distance in cells (half a cell less, never below 0). */
export const clearanceOf = (g, d2) => Math.max(0, Math.sqrt(d2) * g.h - g.h / 2);

/**
 * The widest way from `from` (cells) to `to` (a Set of cells) through the cells `open(c)` allows, where each cell's
 * clearance is `clear[c]` (mm), given as the shortest way of that least clearance. → null when no way joins them,
 * else { leastMm, at (the cell of the least), cells (the way, from → to) }
 */
export function widestWay(g, from, to, open, clear) {
    const { n, size } = g;
    const STEP = 0.1, TOP = 400;
    const key = c => Math.min(TOP, Math.floor(clear[c] / STEP));
    const best = new Int16Array(size).fill(-1);
    const buckets = Array.from({ length: TOP + 1 }, () => []);
    for (const c of from)
        if (open(c) && key(c) > best[c]) { best[c] = key(c); buckets[best[c]].push(c); }
    const strides = [1, -1, n[0], -n[0], n[0] * n[1], -n[0] * n[1]];
    for (let b = TOP; b >= 0; b--) {
        const list = buckets[b];
        while (list.length) {
            const c = list.pop();
            if (best[c] !== b)
                continue;
            if (to.has(c))
                return shortestWithin(g, from, to, x => open(x) && key(x) >= b, clear);
            const i = c % n[0], j = Math.floor(c / n[0]) % n[1], k = Math.floor(c / (n[0] * n[1]));
            for (let s = 0; s < 6; s++) {
                if ((s === 0 && i === n[0] - 1) || (s === 1 && i === 0) || (s === 2 && j === n[1] - 1) || (s === 3 && j === 0) || (s === 4 && k === n[2] - 1) || (s === 5 && k === 0))
                    continue;
                const m = c + strides[s];
                if (!open(m))
                    continue;
                const w = Math.min(b, key(m));
                if (w > best[m]) { best[m] = w; buckets[w].push(m); }
            }
        }
    }
    return null;
}

/** The shortest way (in cells) from `from` to `to` through the cells `open(c)` allows; its least clearance and where. */
function shortestWithin(g, from, to, open, clear) {
    const { n, size } = g;
    const back = new Int32Array(size).fill(-2), queue = new Int32Array(size);
    let head = 0, tail = 0;
    for (const c of from)
        if (open(c) && back[c] === -2) { back[c] = -1; queue[tail++] = c; }
    const strides = [1, -1, n[0], -n[0], n[0] * n[1], -n[0] * n[1]];
    while (head < tail) {
        const c = queue[head++];
        if (to.has(c)) {
            const cells = [];
            let least = c;
            for (let x = c; x >= 0; x = back[x]) { cells.push(x); if (clear[x] < clear[least]) least = x; }
            return { leastMm: Math.round(clear[least] * 100) / 100, at: least, cells: cells.reverse() };
        }
        const i = c % n[0], j = Math.floor(c / n[0]) % n[1], k = Math.floor(c / (n[0] * n[1]));
        for (let s = 0; s < 6; s++) {
            if ((s === 0 && i === n[0] - 1) || (s === 1 && i === 0) || (s === 2 && j === n[1] - 1) || (s === 3 && j === 0) || (s === 4 && k === n[2] - 1) || (s === 5 && k === 0))
                continue;
            const m = c + strides[s];
            if (back[m] === -2 && open(m)) { back[m] = c; queue[tail++] = m; }
        }
    }
    return null;
}

/**
 * Which free cells are inside the body: those a ball of `radiusMm` rolled in from the grid's border never reaches
 * (morphological closing: an opening narrower than the ball's diameter closes). `free(c)`, `dist2` (the squared
 * distance in cells to the nearest taken cell). → { outside: Uint8Array, label: Int32Array (0 outside, else the
 * inside region's number) }
 */
export function insideOf(g, free, dist2, radiusMm) {
    const { n, size } = g;
    const r2 = (radiusMm / g.h) ** 2;
    // Where the ball's centre can be, joined to the border.
    const reach = new Uint8Array(size), queue = new Int32Array(size);
    let head = 0, tail = 0;
    const border = c => { const i = c % n[0], j = Math.floor(c / n[0]) % n[1], k = Math.floor(c / (n[0] * n[1])); return i === 0 || j === 0 || k === 0 || i === n[0] - 1 || j === n[1] - 1 || k === n[2] - 1; };
    for (let c = 0; c < size; c++)
        if (border(c) && free(c) && dist2[c] >= r2) { reach[c] = 1; queue[tail++] = c; }
    const strides = [1, -1, n[0], -n[0], n[0] * n[1], -n[0] * n[1]];
    const step = (c, s) => {
        const i = c % n[0], j = Math.floor(c / n[0]) % n[1], k = Math.floor(c / (n[0] * n[1]));
        if ((s === 0 && i === n[0] - 1) || (s === 1 && i === 0) || (s === 2 && j === n[1] - 1) || (s === 3 && j === 0) || (s === 4 && k === n[2] - 1) || (s === 5 && k === 0))
            return -1;
        return c + strides[s];
    };
    while (head < tail) {
        const c = queue[head++];
        for (let s = 0; s < 6; s++) {
            const m = step(c, s);
            if (m >= 0 && !reach[m] && free(m) && dist2[m] >= r2) { reach[m] = 1; queue[tail++] = m; }
        }
    }
    // Everything the ball covers from there is outside.
    const near = distanceTransform(g, c => reach[c] === 1);
    const outside = new Uint8Array(size);
    for (let c = 0; c < size; c++)
        if (free(c) && near[c] <= r2)
            outside[c] = 1;
    const label = new Int32Array(size);
    let regions = 0;
    for (let c0 = 0; c0 < size; c0++) {
        if (label[c0] || outside[c0] || !free(c0))
            continue;
        label[c0] = ++regions;
        head = 0; tail = 0; queue[tail++] = c0;
        while (head < tail) {
            const c = queue[head++];
            for (let s = 0; s < 6; s++) {
                const m = step(c, s);
                if (m >= 0 && !label[m] && !outside[m] && free(m)) { label[m] = regions; queue[tail++] = m; }
            }
        }
    }
    return { outside, label };
}
