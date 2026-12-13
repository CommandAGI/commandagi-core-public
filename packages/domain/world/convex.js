/**
 * Convex hulls, and a concave collider as convex pieces (docs/formats.md § simulations, the `hulls` shape). Rapier, like
 * every rigid-body engine, collides a moving body as convex shapes. One hull of a U-bracket fills its gap, so an object
 * set in the gap is pushed out. `convexDecomposition` splits such a mesh into at most `maxPieces` convex pieces and
 * states the error of the result: how much the pieces' volume exceeds the solid's.
 *
 * The method (after V-HACD): the mesh is voxelized (its surface, then the inside by a flood fill from outside, so an
 * open seam does not leak unless it is wider than a voxel). The piece whose hull exceeds its voxels the most is cut by
 * the axis-aligned plane that leaves the least excess in its two halves, and each half splits into its connected
 * parts. This repeats until each piece's excess is under `concavity` of the solid or the piece budget is spent. Each
 * piece's hull is then made of the mesh's own triangles clipped to the piece's box, not of voxels, so its faces lie on
 * the mesh's surface.
 *
 * Pure: no DOM, no engine. Lengths are the caller's unit.
 */

// ---- the convex hull ----------------------------------------------------------------------------------------------

/** Points as one flat array of x, y, z. */
function flat(points) {
    if (!points.length || typeof points[0] === 'number')
        return Float64Array.from(points);
    const out = new Float64Array(points.length * 3);
    points.forEach((p, i) => { out[3 * i] = p[0]; out[3 * i + 1] = p[1]; out[3 * i + 2] = p[2]; });
    return out;
}

/**
 * Quickhull of the flat points `P`: each face keeps the points outside it, and the farthest of them is added next, its
 * visible faces found by walking from that face across their edges. → [a, b, c][] (outward) | null when flat.
 */
function quickhull(P, eps) {
    const n = P.length / 3, x = i => P[3 * i], y = i => P[3 * i + 1], z = i => P[3 * i + 2];
    // The first simplex: the two points farthest apart along the widest axis, the point farthest from their line and
    // the point farthest from their plane.
    let axis = 0, best = -1;
    for (let d = 0; d < 3; d++) {
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < n; i++) { lo = Math.min(lo, P[3 * i + d]); hi = Math.max(hi, P[3 * i + d]); }
        if (hi - lo > best) { best = hi - lo; axis = d; }
    }
    if (best <= eps) return null;
    let i0 = 0, i1 = 0;
    for (let i = 0; i < n; i++) {
        if (P[3 * i + axis] < P[3 * i0 + axis]) i0 = i;
        if (P[3 * i + axis] > P[3 * i1 + axis]) i1 = i;
    }
    const ux = x(i1) - x(i0), uy = y(i1) - y(i0), uz = z(i1) - z(i0);
    let i2 = -1, far = eps;
    for (let i = 0; i < n; i++) {
        const vx = x(i) - x(i0), vy = y(i) - y(i0), vz = z(i) - z(i0);
        const d = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / best;
        if (d > far) { far = d; i2 = i; }
    }
    if (i2 < 0) return null;
    const wx = x(i2) - x(i0), wy = y(i2) - y(i0), wz = z(i2) - z(i0);
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const nl = Math.hypot(nx, ny, nz);
    nx /= nl; ny /= nl; nz /= nl;
    let i3 = -1;
    far = eps;
    for (let i = 0; i < n; i++) {
        const d = Math.abs((x(i) - x(i0)) * nx + (y(i) - y(i0)) * ny + (z(i) - z(i0)) * nz);
        if (d > far) { far = d; i3 = i; }
    }
    if (i3 < 0) return null;
    const N = n + 1, edge = new Map(); // directed edge a → b: the face that holds it
    const make = (a, b, c) => {
        const ax = x(b) - x(a), ay = y(b) - y(a), az = z(b) - z(a), bx = x(c) - x(a), by = y(c) - y(a), bz = z(c) - z(a);
        let fx = ay * bz - az * by, fy = az * bx - ax * bz, fz = ax * by - ay * bx;
        const l = Math.hypot(fx, fy, fz) || 1;
        fx /= l; fy /= l; fz /= l;
        const f = { v: [a, b, c], nx: fx, ny: fy, nz: fz, d: fx * x(a) + fy * y(a) + fz * z(a), alive: true, out: [] };
        edge.set(a * N + b, f).set(b * N + c, f).set(c * N + a, f);
        return f;
    };
    const above = (f, i) => f.nx * x(i) + f.ny * y(i) + f.nz * z(i) - f.d;
    const cx = (x(i0) + x(i1) + x(i2) + x(i3)) / 4, cy = (y(i0) + y(i1) + y(i2) + y(i3)) / 4, cz = (z(i0) + z(i1) + z(i2) + z(i3)) / 4;
    const tet = [[i0, i1, i2], [i0, i1, i3], [i0, i2, i3], [i1, i2, i3]].map(([a, b, c]) => {
        // Outward: the simplex's centre is behind the face.
        const ax = x(b) - x(a), ay = y(b) - y(a), az = z(b) - z(a), bx = x(c) - x(a), by = y(c) - y(a), bz = z(c) - z(a);
        const s = (ay * bz - az * by) * (cx - x(a)) + (az * bx - ax * bz) * (cy - y(a)) + (ax * by - ay * bx) * (cz - z(a));
        return s > 0 ? make(a, c, b) : make(a, b, c);
    });
    const faces = [...tet];
    const assign = (list, i) => {
        for (const f of list) if (above(f, i) > eps) { f.out.push(i); return; }
    };
    for (let i = 0; i < n; i++) if (i !== i0 && i !== i1 && i !== i2 && i !== i3) assign(tet, i);
    const stack = tet.filter(f => f.out.length);
    while (stack.length) {
        const f = stack.pop();
        if (!f.alive || !f.out.length) continue;
        let p = f.out[0], top = -Infinity;
        for (const i of f.out) { const s = above(f, i); if (s > top) { top = s; p = i; } }
        // The faces p sees, reached across edges from f; the edges where that region ends are the horizon.
        const visible = [f], seen = new Set([f]);
        for (let k = 0; k < visible.length; k++) {
            const g = visible[k], [a, b, c] = g.v;
            for (const [s, t] of [[a, b], [b, c], [c, a]]) {
                const h = edge.get(t * N + s);
                if (h && !seen.has(h) && above(h, p) > eps) { seen.add(h); visible.push(h); }
            }
        }
        const horizon = [];
        for (const g of visible) {
            const [a, b, c] = g.v;
            for (const [s, t] of [[a, b], [b, c], [c, a]]) {
                const h = edge.get(t * N + s);
                if (!h || !seen.has(h)) horizon.push([s, t]);
            }
        }
        const orphans = [];
        for (const g of visible) {
            g.alive = false;
            const [a, b, c] = g.v;
            for (const [s, t] of [[a, b], [b, c], [c, a]]) if (edge.get(s * N + t) === g) edge.delete(s * N + t);
            for (const i of g.out) if (i !== p) orphans.push(i);
        }
        const made = horizon.map(([s, t]) => make(s, t, p));
        faces.push(...made);
        for (const i of orphans) assign(made, i);
        for (const g of made) if (g.out.length) stack.push(g);
    }
    return faces.filter(f => f.alive).map(f => f.v);
}

/**
 * The convex hull of points (flat x, y, z, or [x, y, z] each). → { points: [x, y, z][] (its vertices), faces: [a, b, c][]
 * (into `points`, counter-clockwise seen from outside), volume } | null when the points lie on a plane or a line.
 */
export function convexHull(points) {
    const P = flat(points);
    if (P.length < 12) return null;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < P.length; i++) { lo = Math.min(lo, P[i]); hi = Math.max(hi, P[i]); }
    const tri = quickhull(P, Math.max(hi - lo, 1e-300) * 1e-9);
    if (!tri || !tri.length) return null;
    const map = new Map(), out = [];
    const faces = tri.map(f => f.map(i => {
        if (!map.has(i)) { map.set(i, out.length); out.push([P[3 * i], P[3 * i + 1], P[3 * i + 2]]); }
        return map.get(i);
    }));
    const c = out.reduce((s, p) => [s[0] + p[0] / out.length, s[1] + p[1] / out.length, s[2] + p[2] / out.length], [0, 0, 0]);
    let volume = 0;
    for (const [a, b, cc] of faces) {
        const A = out[a], B = out[b], C = out[cc];
        const ax = A[0] - c[0], ay = A[1] - c[1], az = A[2] - c[2], bx = B[0] - c[0], by = B[1] - c[1], bz = B[2] - c[2], cx = C[0] - c[0], cy = C[1] - c[1], cz = C[2] - c[2];
        volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
    return { points: out, faces, volume };
}

// ---- the solid as voxels ------------------------------------------------------------------------------------------

/** A mesh's signed volume, and whether it is closed (every edge, once the vertices are welded, shared by two triangles). */
export function meshVolume(positions, indices) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < positions.length; i++) { lo = Math.min(lo, positions[i]); hi = Math.max(hi, positions[i]); }
    const tol = Math.max(hi - lo, 1e-300) * 1e-7, weld = new Map(), id = new Int32Array(positions.length / 3);
    for (let i = 0; i < id.length; i++) {
        const k = `${Math.round(positions[3 * i] / tol)},${Math.round(positions[3 * i + 1] / tol)},${Math.round(positions[3 * i + 2] / tol)}`;
        if (!weld.has(k)) weld.set(k, weld.size);
        id[i] = weld.get(k);
    }
    const edges = new Map();
    let volume = 0;
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const a = indices[t], b = indices[t + 1], c = indices[t + 2];
        const ax = positions[3 * a], ay = positions[3 * a + 1], az = positions[3 * a + 2];
        const bx = positions[3 * b], by = positions[3 * b + 1], bz = positions[3 * b + 2];
        const cx = positions[3 * c], cy = positions[3 * c + 1], cz = positions[3 * c + 2];
        volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
        const w = [id[a], id[b], id[c]];
        if (w[0] === w[1] || w[1] === w[2] || w[0] === w[2]) continue;
        for (let e = 0; e < 3; e++) {
            const u = w[e], v = w[(e + 1) % 3], k = u < v ? `${u},${v}` : `${v},${u}`;
            edges.set(k, (edges.get(k) ?? 0) + 1);
        }
    }
    let closed = edges.size > 0;
    for (const n of edges.values()) if (n !== 2) { closed = false; break; }
    return { volume, closed };
}

const OUTSIDE = 2, SURFACE = 1;

/** The mesh as voxels of side `h` over a grid padded by one voxel: SURFACE, OUTSIDE (reached from the border) or 0, inside. */
function voxelize(positions, indices, lo, h, dims) {
    const [nx, ny, nz] = dims, grid = new Uint8Array(nx * ny * nz);
    const cell = (x, y, z) => {
        const i = Math.min(nx - 1, Math.max(0, Math.floor((x - lo[0]) / h))), j = Math.min(ny - 1, Math.max(0, Math.floor((y - lo[1]) / h))), k = Math.min(nz - 1, Math.max(0, Math.floor((z - lo[2]) / h)));
        grid[(k * ny + j) * nx + i] = SURFACE;
    };
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const a = 3 * indices[t], b = 3 * indices[t + 1], c = 3 * indices[t + 2];
        const ab = Math.hypot(positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]);
        const ac = Math.hypot(positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]);
        const bc = Math.hypot(positions[c] - positions[b], positions[c + 1] - positions[b + 1], positions[c + 2] - positions[b + 2]);
        // Samples no farther apart than half a voxel along both edges from a.
        const m = Math.max(1, Math.ceil((2 * Math.max(ab, ac, bc)) / h));
        for (let u = 0; u <= m; u++)
            for (let v = 0; u + v <= m; v++) {
                const s = u / m, r = v / m;
                cell(positions[a] + s * (positions[b] - positions[a]) + r * (positions[c] - positions[a]),
                    positions[a + 1] + s * (positions[b + 1] - positions[a + 1]) + r * (positions[c + 1] - positions[a + 1]),
                    positions[a + 2] + s * (positions[b + 2] - positions[a + 2]) + r * (positions[c + 2] - positions[a + 2]));
            }
    }
    const stack = [0];
    grid[0] = OUTSIDE;
    while (stack.length) {
        const v = stack.pop(), i = v % nx, j = Math.floor(v / nx) % ny, k = Math.floor(v / (nx * ny));
        const visit = w => { if (grid[w] === 0) { grid[w] = OUTSIDE; stack.push(w); } };
        if (i > 0) visit(v - 1);
        if (i < nx - 1) visit(v + 1);
        if (j > 0) visit(v - nx);
        if (j < ny - 1) visit(v + nx);
        if (k > 0) visit(v - nx * ny);
        if (k < nz - 1) visit(v + nx * ny);
    }
    return grid;
}

/** The hull volume (voxel units) of a set of voxels: the hull of their corners that are extreme along every axis' column. */
function voxelHullVolume(vox, dims) {
    const [nx, ny] = dims;
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const ijk = new Int32Array(vox.length * 3);
    vox.forEach((v, n) => {
        const c = [v % nx, Math.floor(v / nx) % ny, Math.floor(v / (nx * ny))];
        for (let d = 0; d < 3; d++) { ijk[3 * n + d] = c[d]; lo[d] = Math.min(lo[d], c[d]); hi[d] = Math.max(hi[d], c[d] + 1); }
    });
    const size = [hi[0] - lo[0] + 1, hi[1] - lo[1] + 1, hi[2] - lo[2] + 1];
    // For each axis d, the least and the most corner coordinate along d over each column (the other two coordinates).
    const cols = [0, 1, 2].map(d => {
        const [e, f] = [(d + 1) % 3, (d + 2) % 3], n = size[e] * size[f];
        return { e, f, min: new Int32Array(n).fill(2 ** 30), max: new Int32Array(n).fill(-1) };
    });
    const corners = (fn) => {
        for (let n = 0; n < vox.length; n++)
            for (let o = 0; o < 8; o++) {
                const c = [ijk[3 * n] + (o & 1) - lo[0], ijk[3 * n + 1] + ((o >> 1) & 1) - lo[1], ijk[3 * n + 2] + ((o >> 2) & 1) - lo[2]];
                fn(c);
            }
    };
    corners(c => {
        for (let d = 0; d < 3; d++) {
            const col = cols[d], k = c[col.e] * size[col.f] + c[col.f];
            if (c[d] < col.min[k]) col.min[k] = c[d];
            if (c[d] > col.max[k]) col.max[k] = c[d];
        }
    });
    const seen = new Set(), pts = [];
    corners(c => {
        for (let d = 0; d < 3; d++) {
            const col = cols[d], k = c[col.e] * size[col.f] + c[col.f];
            if (c[d] !== col.min[k] && c[d] !== col.max[k]) return;
        }
        const key = (c[2] * size[1] + c[1]) * size[0] + c[0];
        if (seen.has(key)) return;
        seen.add(key);
        pts.push(c[0], c[1], c[2]);
    });
    return convexHull(pts)?.volume ?? vox.length;
}

/** The connected parts (6-neighbours) of a set of voxels. */
function components(vox, dims) {
    const [nx, ny] = dims, inSet = new Map(vox.map((v, i) => [v, i])), seen = new Uint8Array(vox.length), out = [];
    for (let s = 0; s < vox.length; s++) {
        if (seen[s]) continue;
        const part = [], stack = [s];
        seen[s] = 1;
        while (stack.length) {
            const n = stack.pop(), v = vox[n];
            part.push(v);
            const i = v % nx, j = Math.floor(v / nx) % ny;
            for (const w of [i > 0 ? v - 1 : -1, i < nx - 1 ? v + 1 : -1, j > 0 ? v - nx : -1, j < ny - 1 ? v + nx : -1, v - nx * ny, v + nx * ny]) {
                const m = w < 0 ? undefined : inSet.get(w);
                if (m !== undefined && !seen[m]) { seen[m] = 1; stack.push(m); }
            }
        }
        out.push(part);
    }
    return out;
}

// ---- clipping -----------------------------------------------------------------------------------------------------

/** A triangle clipped to an axis-aligned box: the polygon's vertices (flat), or none. */
function clipTriangle(poly, lo, hi) {
    for (let d = 0; d < 3; d++)
        for (const [bound, keep] of [[lo[d], 1], [hi[d], -1]]) {
            const out = [], n = poly.length / 3;
            for (let i = 0; i < n; i++) {
                const a = poly.slice(3 * i, 3 * i + 3), b = poly.slice(3 * ((i + 1) % n), 3 * ((i + 1) % n) + 3);
                const da = (a[d] - bound) * keep, db = (b[d] - bound) * keep;
                if (da >= 0) out.push(...a);
                if ((da >= 0) !== (db >= 0)) {
                    const t = da / (da - db);
                    out.push(a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2]));
                }
            }
            poly = out;
            if (!poly.length) return poly;
        }
    return poly;
}

// ---- the decomposition --------------------------------------------------------------------------------------------

export const DECOMPOSITION_DEFAULTS = Object.freeze({
    /** Voxels along the mesh's longest side. */
    resolution: 40,
    /** The most pieces. */
    maxPieces: 32,
    /** A piece whose hull exceeds its voxels by less than this share of the whole solid is not cut. */
    concavity: 0.01,
    /** A mesh whose hull exceeds its volume by this factor or more is concave and is decomposed. */
    convexity: 1.1,
});

const cache = new Map(), CACHE_SIZE = 64;
const stats = { hits: 0, misses: 0 };
/** How often `convexDecomposition` found its answer in the cache, and how often it worked one out. */
export function decompositionCacheStats() { return { ...stats }; }

/** Two 32-bit hashes of the mesh's bytes and the options: the cache's key. */
function meshKey(positions, indices, o) {
    const f = Float32Array.from(positions), words = [new Uint32Array(f.buffer), Uint32Array.from(indices)];
    let a = 0x811c9dc5, b = 0x9747b28c;
    for (const w of words)
        for (let i = 0; i < w.length; i++) {
            a = Math.imul(a ^ w[i], 0x01000193);
            b = Math.imul(b ^ (w[i] >>> 16 | w[i] << 16), 0x5bd1e995);
            b ^= b >>> 13;
        }
    return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}:${f.length}:${words[1].length}:${o.resolution}:${o.maxPieces}:${o.concavity}:${o.convexity}`;
}

/**
 * A mesh (flat `positions`, triangle `indices`) as convex pieces. A convex mesh (its hull's volume under `convexity`
 * times its own) stays one hull. Cached by the mesh's bytes and the options.
 * → { pieces: [x, y, z][][] (each piece's hull vertices), concave, hullRatio (one hull's volume over the solid's),
 *     volume (the solid's: a closed mesh's own, an open mesh's signed volume when its hull holds it, else its
 *     voxels'), volumeFrom: 'mesh' | 'open mesh' | 'voxels',
 *     piecesVolume, error ((piecesVolume - volume) / volume), cached }
 */
export function convexDecomposition(positions, indices, options = {}) {
    const o = { ...DECOMPOSITION_DEFAULTS, ...options };
    const key = meshKey(positions, indices, o);
    const hit = cache.get(key);
    if (hit) {
        stats.hits++;
        return { ...hit, cached: true };
    }
    stats.misses++;
    const result = decompose(positions, indices, o);
    cache.set(key, result);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
    return { ...result, cached: false };
}

function decompose(positions, indices, o) {
    const one = convexHull(positions);
    if (!one) return { pieces: [], concave: false, hullRatio: 1, volume: 0, volumeFrom: 'mesh', piecesVolume: 0, error: 0 };
    // A closed mesh is measured as it is; an open one by its voxels, which are made only when needed.
    const own = meshVolume(positions, indices);
    if (own.closed && Math.abs(own.volume) > 0 && one.volume / Math.abs(own.volume) < o.convexity)
        return { pieces: [one.points], concave: false, hullRatio: one.volume / Math.abs(own.volume), volume: Math.abs(own.volume), volumeFrom: 'mesh', piecesVolume: one.volume, error: one.volume / Math.abs(own.volume) - 1 };
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3)
        for (let d = 0; d < 3; d++) { lo[d] = Math.min(lo[d], positions[i + d]); hi[d] = Math.max(hi[d], positions[i + d]); }
    const h = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / o.resolution;
    const origin = lo.map(x => x - h), dims = [0, 1, 2].map(d => Math.ceil((hi[d] - lo[d]) / h) + 3);
    const grid = voxelize(positions, indices, origin, h, dims);
    const solid = [];
    let surface = 0;
    for (let v = 0; v < grid.length; v++) if (grid[v] !== OUTSIDE) { solid.push(v); if (grid[v] === SURFACE) surface++; }
    // An open mesh (a seam, a T-junction, a small hole) still encloses about its signed volume when that is inside its
    // hull; else the voxels say it, a surface voxel taken as half inside.
    const signed = Math.abs(own.volume), voxels = (solid.length - surface / 2) * h ** 3;
    const volumeFrom = own.closed && signed > 0 ? 'mesh' : signed > 0 && signed < one.volume && signed < 2 * voxels ? 'open mesh' : 'voxels';
    const volume = volumeFrom === 'voxels' ? voxels : signed;
    const hullRatio = one.volume / volume;
    const whole = { pieces: [one.points], concave: false, hullRatio, volume, volumeFrom, piecesVolume: one.volume, error: hullRatio - 1 };
    if (hullRatio < o.convexity) return whole;

    // Cut the piece with the most excess, by the plane that leaves the least, until every piece is near convex.
    const piece = vox => ({ vox, excess: voxelHullVolume(vox, dims) - vox.length, final: false });
    const coord = (v, d) => (d === 0 ? v % dims[0] : d === 1 ? Math.floor(v / dims[0]) % dims[1] : Math.floor(v / (dims[0] * dims[1])));
    const parts = components(solid, dims);
    if (parts.length > o.maxPieces) return { ...whole, concave: true };
    const pieces = parts.map(piece);
    const limit = o.concavity * solid.length;
    for (;;) {
        const worst = pieces.filter(p => !p.final && p.excess > limit).sort((a, b) => b.excess - a.excess)[0];
        if (!worst) break;
        let best = null;
        for (let d = 0; d < 3; d++) {
            let a = Infinity, b = -Infinity;
            for (const v of worst.vox) { const c = coord(v, d); a = Math.min(a, c); b = Math.max(b, c); }
            const span = b - a + 1;
            if (span < 2) continue;
            // Nine planes across the piece, then every plane between the best one's neighbours.
            const step = Math.max(1, Math.floor(span / 9));
            let here = null;
            const tryCut = cut => {
                const left = worst.vox.filter(v => coord(v, d) < cut), right = worst.vox.filter(v => coord(v, d) >= cut);
                if (!left.length || !right.length) return;
                // The excess left in the two halves, and a little for an uneven cut, so a tie goes to the middle.
                const cost = voxelHullVolume(left, dims) - left.length + voxelHullVolume(right, dims) - right.length + 1e-3 * Math.abs(left.length - right.length);
                if (!here || cost < here.cost) here = { cost, cut, left, right };
            };
            for (let cut = a + step; cut <= b; cut += step) tryCut(cut);
            if (here && step > 1) {
                const at = here.cut;
                for (let cut = Math.max(a + 1, at - step + 1); cut < Math.min(b + 1, at + step); cut++) if (cut !== at) tryCut(cut);
            }
            if (here && (!best || here.cost < best.cost)) best = here;
        }
        const next = best ? [...components(best.left, dims), ...components(best.right, dims)] : [];
        if (!best || pieces.length - 1 + next.length > o.maxPieces) {
            worst.final = true;
            continue;
        }
        pieces.splice(pieces.indexOf(worst), 1, ...next.map(piece));
    }

    // Each piece's hull, of the mesh's triangles clipped to the piece's box (and the box's corners deep inside the solid).
    const label = new Int32Array(grid.length).fill(-1);
    pieces.forEach((p, n) => { for (const v of p.vox) label[v] = n; });
    const [nx, ny, nz] = dims, at = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : (k * ny + j) * nx + i);
    const near = (x, y, z, n) => {
        const i = Math.floor((x - origin[0]) / h), j = Math.floor((y - origin[1]) / h), k = Math.floor((z - origin[2]) / h);
        for (let di = -1; di <= 1; di++)
            for (let dj = -1; dj <= 1; dj++)
                for (let dk = -1; dk <= 1; dk++) {
                    const w = at(i + di, j + dj, k + dk);
                    if (w >= 0 && label[w] === n) return true;
                }
        return false;
    };
    const tris = [];
    for (let t = 0; t + 2 < indices.length; t += 3) {
        const tri = [indices[t], indices[t + 1], indices[t + 2]].flatMap(i => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]);
        tris.push({ tri, lo: [0, 1, 2].map(d => Math.min(tri[d], tri[3 + d], tri[6 + d])), hi: [0, 1, 2].map(d => Math.max(tri[d], tri[3 + d], tri[6 + d])) });
    }
    const out = [];
    let piecesVolume = 0;
    pieces.forEach((p, n) => {
        const blo = [Infinity, Infinity, Infinity], bhi = [-Infinity, -Infinity, -Infinity];
        for (const v of p.vox)
            for (let d = 0; d < 3; d++) { const c = coord(v, d); blo[d] = Math.min(blo[d], c); bhi[d] = Math.max(bhi[d], c + 1); }
        const boxLo = blo.map((c, d) => origin[d] + c * h), boxHi = bhi.map((c, d) => origin[d] + c * h);
        const pts = [];
        for (const t of tris) {
            if (t.hi[0] < boxLo[0] || t.lo[0] > boxHi[0] || t.hi[1] < boxLo[1] || t.lo[1] > boxHi[1] || t.hi[2] < boxLo[2] || t.lo[2] > boxHi[2]) continue;
            const poly = clipTriangle(t.tri, boxLo, boxHi);
            for (let i = 0; i < poly.length; i += 3) if (near(poly[i], poly[i + 1], poly[i + 2], n)) pts.push(poly[i], poly[i + 1], poly[i + 2]);
        }
        for (let o8 = 0; o8 < 8; o8++) {
            const c = [o8 & 1 ? bhi[0] : blo[0], o8 & 2 ? bhi[1] : blo[1], o8 & 4 ? bhi[2] : blo[2]];
            let deep = true;
            for (let q = 0; q < 8 && deep; q++) {
                const w = at(c[0] - 1 + (q & 1), c[1] - 1 + ((q >> 1) & 1), c[2] - 1 + ((q >> 2) & 1));
                deep = w >= 0 && grid[w] === 0;
            }
            if (deep) pts.push(...c.map((x, d) => origin[d] + x * h));
        }
        // A piece too thin for its clipped triangles to span a solid takes the hull of its voxels.
        let hull = convexHull(pts);
        if (!hull) {
            const corners = [];
            for (const v of p.vox)
                for (let o8 = 0; o8 < 8; o8++)
                    corners.push(origin[0] + (coord(v, 0) + (o8 & 1)) * h, origin[1] + (coord(v, 1) + ((o8 >> 1) & 1)) * h, origin[2] + (coord(v, 2) + ((o8 >> 2) & 1)) * h);
            hull = convexHull(corners);
        }
        if (!hull) return;
        out.push(hull.points);
        piecesVolume += hull.volume;
    });
    return { pieces: out, concave: true, hullRatio, volume, volumeFrom, piecesVolume, error: (piecesVolume - volume) / volume };
}
