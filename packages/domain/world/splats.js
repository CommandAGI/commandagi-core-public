/**
 * Sets of Gaussian splats as data (docs/formats.md § simulations, "splats"): the 32-byte .splat records (the layout of
 * geo-core splats.ts), and how two sets are compared: the Chamfer distance of their points, and the SSIM of their
 * renders from one camera. The trainer of a set surrogate measures the same way (scripts/surrogates/train_set.py), and
 * the host checks its numbers with these. Pure: arithmetic over typed arrays.
 */
import { SPLAT_RECORD } from './bytes.js';

const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
// ── the .splat records (the layout of geo-core splats.ts encodeSplat / decodeSplat) ──────────────────────────────

/** Splats as columns: positions (m), scales (m), rotations (w, x, y, z), colours RGBA 0–1. */
export function emptySplats(n) {
    return { count: n, positions: new Float32Array(n * 3), scales: new Float32Array(n * 3), rotations: new Float32Array(n * 4), colors: new Float32Array(n * 4) };
}
const byte = v => Math.max(0, Math.min(255, Math.round(v)));
/** Columns → count × 32 bytes (position, scale 3 × f32 LE; RGBA 4 × u8; rotation w, x, y, z as q × 128 + 128, w ≥ 0). */
export function encodeSplats(c) {
    const out = new Uint8Array(c.count * SPLAT_RECORD), dv = new DataView(out.buffer);
    for (let i = 0; i < c.count; i++) {
        const o = i * SPLAT_RECORD;
        for (let k = 0; k < 3; k++) {
            dv.setFloat32(o + 4 * k, c.positions[i * 3 + k], true);
            dv.setFloat32(o + 12 + 4 * k, c.scales[i * 3 + k], true);
        }
        for (let k = 0; k < 4; k++)
            out[o + 24 + k] = byte(c.colors[i * 4 + k] * 255);
        const q = [0, 1, 2, 3].map(k => c.rotations[i * 4 + k]), m = Math.hypot(...q) || 1, s = q[0] < 0 ? -1 / m : 1 / m;
        for (let k = 0; k < 4; k++)
            out[o + 28 + k] = byte(q[k] * s * 128 + 128);
    }
    return out;
}
/** count × 32 bytes → columns. */
export function decodeSplats(bytes) {
    if (bytes.byteLength % SPLAT_RECORD)
        throw Error(`splats are whole 32-byte records, not ${bytes.byteLength} bytes`);
    const n = bytes.byteLength / SPLAT_RECORD, c = emptySplats(n), dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < n; i++) {
        const o = i * SPLAT_RECORD;
        for (let k = 0; k < 3; k++) {
            c.positions[i * 3 + k] = dv.getFloat32(o + 4 * k, true);
            c.scales[i * 3 + k] = dv.getFloat32(o + 12 + 4 * k, true);
        }
        for (let k = 0; k < 4; k++)
            c.colors[i * 4 + k] = bytes[o + 24 + k] / 255;
        const q = [0, 1, 2, 3].map(k => (bytes[o + 28 + k] - 128) / 128), m = Math.hypot(...q) || 1;
        for (let k = 0; k < 4; k++)
            c.rotations[i * 4 + k] = q[k] / m;
    }
    return c;
}

// ── the metrics: Chamfer distance, a rendered image, SSIM ────────────────────────────────────────────────────────

/** Symmetric Chamfer distance of two point sets (flat xyz, metres): ½ (mean nearest a→b + mean nearest b→a). */
export function chamfer(a, b) {
    const na = a.length / 3, nb = b.length / 3, near = (x, nx, y, ny) => {
        let s = 0;
        for (let i = 0; i < nx; i++) {
            let best = Infinity;
            for (let j = 0; j < ny; j++) {
                const dx = x[3 * i] - y[3 * j], dy = x[3 * i + 1] - y[3 * j + 1], dz = x[3 * i + 2] - y[3 * j + 2], d = dx * dx + dy * dy + dz * dz;
                if (d < best)
                    best = d;
            }
            s += Math.sqrt(best);
        }
        return s / nx;
    };
    return (near(a, na, b, nb) + near(b, nb, a, na)) / 2;
}
/**
 * A pinhole camera looking at `target` from `distance` along yaw and pitch (radians; yaw about z from +x, pitch up),
 * `fov` the vertical field of view (radians). → { eye, right, up, fwd, f, width, height }.
 */
export function splatCamera({ target, distance, yaw, pitch, fov = 0.8, width = 128, height = 96 }) {
    const eye = [target[0] + distance * Math.cos(pitch) * Math.cos(yaw), target[1] + distance * Math.cos(pitch) * Math.sin(yaw), target[2] + distance * Math.sin(pitch)];
    const fwd = unit(target.map((t, k) => t - eye[k])), right = unit([fwd[1], -fwd[0], 0]);
    const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
    return { eye, right, up, fwd, f: height / 2 / Math.tan(fov / 2), width, height };
}
/** The camera that frames a cloud's points (their bounding box's centre, far enough for its diagonal) from yaw and pitch. */
export function cameraFor(positions, { yaw = -2.2, pitch = 0.42, fov = 0.8, width = 128, height = 96, margin = 0.8 } = {}) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i += 3)
        for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], positions[i + k]);
            hi[k] = Math.max(hi[k], positions[i + k]);
        }
    const target = lo.map((v, k) => (v + hi[k]) / 2), radius = Math.hypot(...hi.map((v, k) => v - lo[k])) / 2;
    return splatCamera({ target, distance: margin * radius / Math.tan(fov / 2), yaw, pitch, fov, width, height });
}
export const SPLAT_BACKGROUND = 0.08;
/**
 * A grey image of splats (Float64Array, row-major, values 0–1): each splat an isotropic Gaussian of its largest scale
 * on the screen, its alpha its colour's alpha (at most 0.99) cut at 3 σ, composited front to back over
 * SPLAT_BACKGROUND, its grey the luma of its colour (0.299 R + 0.587 G + 0.114 B). The trainer renders the same way
 * (scripts/surrogates/train.py render).
 */
export function renderSplats(c, cam) {
    const { width: W, height: H, f, eye, right, up, fwd } = cam, n = c.count, z = new Float64Array(n), order = [];
    for (let i = 0; i < n; i++) {
        const d = [0, 1, 2].map(k => c.positions[i * 3 + k] - eye[k]);
        z[i] = d[0] * fwd[0] + d[1] * fwd[1] + d[2] * fwd[2];
        if (z[i] > 0.01)
            order.push(i);
    }
    order.sort((a, b) => z[a] - z[b] || a - b);
    const img = new Float64Array(W * H), T = new Float64Array(W * H).fill(1);
    for (const i of order) {
        const d = [0, 1, 2].map(k => c.positions[i * 3 + k] - eye[k]);
        const u = W / 2 + f * (d[0] * right[0] + d[1] * right[1] + d[2] * right[2]) / z[i], v = H / 2 - f * (d[0] * up[0] + d[1] * up[1] + d[2] * up[2]) / z[i];
        const s = Math.max(0.5, f * Math.max(c.scales[i * 3], c.scales[i * 3 + 1], c.scales[i * 3 + 2]) / z[i]), a = Math.min(0.99, c.colors[i * 4 + 3]);
        const lum = 0.299 * c.colors[i * 4] + 0.587 * c.colors[i * 4 + 1] + 0.114 * c.colors[i * 4 + 2];
        const x0 = Math.max(0, Math.floor(u - 3 * s)), x1 = Math.min(W - 1, Math.ceil(u + 3 * s)), y0 = Math.max(0, Math.floor(v - 3 * s)), y1 = Math.min(H - 1, Math.ceil(v + 3 * s));
        for (let y = y0; y <= y1; y++)
            for (let x = x0; x <= x1; x++) {
                const dx = x + 0.5 - u, dy = y + 0.5 - v, q = (dx * dx + dy * dy) / (s * s);
                if (q > 9)
                    continue;
                const al = a * Math.exp(-0.5 * q), p = y * W + x;
                img[p] += lum * al * T[p];
                T[p] *= 1 - al;
            }
    }
    for (let p = 0; p < W * H; p++)
        img[p] += SPLAT_BACKGROUND * T[p];
    return img;
}
/**
 * Structural similarity of two grey images (values 0–1) of one size: the mean over every 7 × 7 window inside the
 * image (no padding) of Wang et al.'s SSIM with population statistics, C1 = 0.01², C2 = 0.03².
 */
export function ssim(a, b, W, H, win = 7) {
    const C1 = 1e-4, C2 = 9e-4, n = win * win;
    let total = 0, count = 0;
    for (let y = 0; y + win <= H; y++)
        for (let x = 0; x + win <= W; x++) {
            let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
            for (let j = 0; j < win; j++)
                for (let i = 0; i < win; i++) {
                    const p = (y + j) * W + x + i, u = a[p], v = b[p];
                    sa += u; sb += v; saa += u * u; sbb += v * v; sab += u * v;
                }
            const ma = sa / n, mb = sb / n, va = saa / n - ma * ma, vb = sbb / n - mb * mb, cov = sab / n - ma * mb;
            total += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
            count++;
        }
    return total / count;
}


// ── matching two captures of one place ───────────────────────────────────────────────────────────────────────────

/** Points (flat xyz) by cells of `cellM`. `near(x, y, z, r)`: the nearest point within r, or -1; `within(…)`: all of them. */
function pointGrid(p, idx, cellM) {
    // A cell's key as one number: ±16 384 cells a side (±4 km at 0.25 m) fit in 45 bits.
    const cells = new Map(), key = (i, j, k) => ((i + 16384) * 32768 + (j + 16384)) * 32768 + (k + 16384);
    for (const i of idx) {
        const k = key(Math.floor(p[i * 3] / cellM), Math.floor(p[i * 3 + 1] / cellM), Math.floor(p[i * 3 + 2] / cellM));
        (cells.get(k) ?? cells.set(k, []).get(k)).push(i);
    }
    const visit = (x, y, z, r, fn) => {
        const span = Math.ceil(r / cellM), ci = Math.floor(x / cellM), cj = Math.floor(y / cellM), ck = Math.floor(z / cellM);
        for (let di = -span; di <= span; di++)
            for (let dj = -span; dj <= span; dj++)
                for (let dk = -span; dk <= span; dk++) {
                    const list = cells.get(key(ci + di, cj + dj, ck + dk));
                    if (list) for (const j of list) fn(j, (p[j * 3] - x) ** 2 + (p[j * 3 + 1] - y) ** 2 + (p[j * 3 + 2] - z) ** 2);
                }
    };
    return {
        near(x, y, z, r) { let best = -1, bd = r * r; visit(x, y, z, r, (j, d) => { if (d <= bd) bd = d, best = j; }); return best; },
        within(x, y, z, r) { const out = []; visit(x, y, z, r, (j, d) => { if (d <= r * r) out.push(j); }); return out; },
    };
}
/** The eigenvector of the smallest eigenvalue of a symmetric 3 × 3 matrix [xx, xy, xz, yy, yz, zz] (Jacobi), and the eigenvalues ascending. */
function smallestAxis(c) {
    const A = [[c[0], c[1], c[2]], [c[1], c[3], c[4]], [c[2], c[4], c[5]]], V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 12; sweep++)
        for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
            if (Math.abs(A[p][q]) < 1e-15) continue;
            const th = (A[q][q] - A[p][p]) / (2 * A[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
            for (let k = 0; k < 3; k++) { const akp = A[k][p], akq = A[k][q]; A[k][p] = cs * akp - sn * akq; A[k][q] = sn * akp + cs * akq; }
            for (let k = 0; k < 3; k++) { const apk = A[p][k], aqk = A[q][k]; A[p][k] = cs * apk - sn * aqk; A[q][k] = sn * apk + cs * aqk; }
            for (let k = 0; k < 3; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = cs * vkp - sn * vkq; V[k][q] = sn * vkp + cs * vkq; }
        }
    const order = [0, 1, 2].sort((i, j) => A[i][i] - A[j][j]);
    return { axis: [V[0][order[0]], V[1][order[0]], V[2][order[0]]], values: order.map(i => A[i][i]) };
}
/** Solve the 4 × 4 system H x = g (Gaussian elimination, partial pivots); null when it is singular. */
function solve4(H, g) {
    const M = H.map((r, i) => [...r, g[i]]);
    for (let c = 0; c < 4; c++) {
        let p = c;
        for (let r = c + 1; r < 4; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
        if (Math.abs(M[p][c]) < 1e-12) return null;
        [M[c], M[p]] = [M[p], M[c]];
        for (let r = 0; r < 4; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < 5; k++) M[r][k] -= f * M[c][k]; }
    }
    return M.map((r, i) => r[4] / M[i][i]);
}
const quantile = (sorted, q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : null);
const r4 = v => (v === null ? null : +v.toFixed(4));

/**
 * Two splat sets of one place in one frame (ENU metres: two captures, each georeferenced on its own), matched: B moved
 * onto A by a motion of the plane and the height (dx, dy, dz and a yaw; both sets are levelled, so no tilt), then each
 * splat of B paired with its nearest splat of A.
 *
 *   The overlap   only splats of opacity ≥ `minOpacity` whose `cellM` square (east, north), or one beside it, holds
 *                 splats of the other set; `overlap.cells` counts the squares both hold
 *   The motion    point-to-plane ICP: each splat of B paired with its nearest of A within each radius of `radiiM` in
 *                 turn, the distance taken along A's surface normal there (the smallest axis of A's splats within
 *                 `normalM`, where they lie flat), the motion solved by least squares a step, at most `iterations` steps a
 *                 radius. Two captures sample one surface at different points, so a point-to-point fit would pull the
 *                 sets together along the surface and bias the yaw
 *   The cost      before and after the motion, over B's splats in the overlap: the distance to the nearest splat of A,
 *                 found within `capM` (one farther counts as `capM`): its median, its 90th percentile and its mean;
 *                 `matchedShare` the share within `matchM`; `mutualShare` the pairs within `matchM` that are each other's
 *                 nearest, over the smaller set; `colourDelta` the mean absolute RGB difference (0–1) of those pairs;
 *                 `planeRmsM` the rms of the point-to-plane distances of the last step's pairs
 *
 *   The guard     the motion is `taken` only when the last radius converged, the shift is within `maxShiftM` and the yaw
 *                 within `maxYawDeg`, and the median fell; else `motion` is none, `after` is `before` and `tried` keeps
 *                 what the fit found. Each pair's step is Huber-weighted past `huberM`, so a car one capture holds and
 *                 the other does not pulls little
 *
 * → { motion: { dxM, dyM, dzM, yawDeg, pivot }, taken, tried, before, after, pairs, iterations, converged,
 *     overlap: { cells, a, b } }.
 * What stays unmatched after the motion is what differs between the captures: parked cars, people, the trainer's
 * floaters, and what one capture saw and the other did not.
 */
export function matchSplats(a, b, { radiiM = [2, 1, 0.5], iterations = 30, minOpacity = 0.3, cellM = 2, matchM = 0.25, capM = 3, normalM = 0.5, huberM = 0.1, maxShiftM = 3, maxYawDeg = 5 } = {}) {
    const cellOf = (p, i) => [Math.floor(p[i * 3] / cellM), Math.floor(p[i * 3 + 1] / cellM)];
    const opaque = c => { const out = []; for (let i = 0; i < c.count; i++) if (c.colors[i * 4 + 3] >= minOpacity && Number.isFinite(c.positions[i * 3] + c.positions[i * 3 + 1] + c.positions[i * 3 + 2])) out.push(i); return out; };
    // A splat is in the overlap when its square or one beside it holds splats of the other set: a wall at the edge of
    // one capture's squares stays in, though the other capture's offset puts its own copy in the next square.
    const squares = (c, idx) => new Set(idx.map(i => cellOf(c.positions, i).join(',')));
    const besideAny = (set, [x, y]) => { for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (set.has(`${x + dx},${y + dy}`)) return true; return false; };
    const ia = opaque(a), ib = opaque(b), ca = squares(a, ia), cb = squares(b, ib);
    const A = ia.filter(i => besideAny(cb, cellOf(a.positions, i))), B = ib.filter(i => besideAny(ca, cellOf(b.positions, i)));
    const overlap = { cells: [...ca].filter(k => cb.has(k)).length, cellM, a: A.length, b: B.length };
    if (!A.length || !B.length) return { motion: null, before: null, after: null, pairs: 0, iterations: 0, converged: false, overlap };
    const pa = a.positions, pb = b.positions;
    // A's normals where its splats lie flat (the smallest spread under a third of the middle one), else none.
    const normals = new Float32Array(pa.length), flat = new Uint8Array(a.count), gn = pointGrid(pa, A, normalM);
    for (const i of A) {
        const nb = gn.within(pa[i * 3], pa[i * 3 + 1], pa[i * 3 + 2], normalM);
        if (nb.length < 5) continue;
        const m = [0, 0, 0], c = [0, 0, 0, 0, 0, 0];
        for (const j of nb) for (let k = 0; k < 3; k++) m[k] += pa[j * 3 + k] / nb.length;
        for (const j of nb) {
            const x = pa[j * 3] - m[0], y = pa[j * 3 + 1] - m[1], z = pa[j * 3 + 2] - m[2];
            c[0] += x * x, c[1] += x * y, c[2] += x * z, c[3] += y * y, c[4] += y * z, c[5] += z * z;
        }
        const e = smallestAxis(c);
        if (e.values[0] < e.values[1] / 3) { normals.set(e.axis, i * 3); flat[i] = 1; }
    }
    const pivot = [0, 1, 2].map(k => B.reduce((s, i) => s + pb[i * 3 + k], 0) / B.length);
    const m = { dx: 0, dy: 0, dz: 0, yaw: 0 };
    const moved = new Float32Array(pb.length);
    const move = () => {
        const c = Math.cos(m.yaw), s = Math.sin(m.yaw);
        for (const i of B) {
            const x = pb[i * 3] - pivot[0], y = pb[i * 3 + 1] - pivot[1];
            moved[i * 3] = c * x - s * y + pivot[0] + m.dx, moved[i * 3 + 1] = s * x + c * y + pivot[1] + m.dy, moved[i * 3 + 2] = pb[i * 3 + 2] + m.dz;
        }
    };
    let planeRms = null;
    const score = grid => {
        const d = [];
        let colour = 0, mutual = 0, sum = 0;
        const back = pointGrid(moved, B, matchM);
        for (const i of B) {
            const j = grid.near(moved[i * 3], moved[i * 3 + 1], moved[i * 3 + 2], capM);
            const dist = j < 0 ? capM : Math.hypot(pa[j * 3] - moved[i * 3], pa[j * 3 + 1] - moved[i * 3 + 1], pa[j * 3 + 2] - moved[i * 3 + 2]);
            d.push(dist), (sum += dist);
            if (j >= 0 && dist <= matchM && back.near(pa[j * 3], pa[j * 3 + 1], pa[j * 3 + 2], matchM) === i) {
                mutual++;
                colour += (Math.abs(a.colors[j * 4] - b.colors[i * 4]) + Math.abs(a.colors[j * 4 + 1] - b.colors[i * 4 + 1]) + Math.abs(a.colors[j * 4 + 2] - b.colors[i * 4 + 2])) / 3;
            }
        }
        d.sort((x, y) => x - y);
        return { medianM: r4(quantile(d, 0.5)), p90M: r4(quantile(d, 0.9)), meanM: r4(sum / d.length), matchedShare: r4(d.filter(x => x <= matchM).length / d.length), mutualShare: r4(mutual / Math.min(A.length, B.length)), colourDelta: mutual ? r4(colour / mutual) : null, planeRmsM: r4(planeRms), matchM, capM };
    };
    const capGrid = pointGrid(pa, A, capM);
    move();
    const before = score(capGrid);
    let it = 0, pairs = 0, converged = false;
    for (const r of radiiM) {
        const grid = pointGrid(pa, A, r);
        converged = false;
        for (let k = 0; k < iterations; k++) {
            it++;
            // One Gauss–Newton step of the point-to-plane distances, the yaw turned about B's moved centre.
            const H = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], g = [0, 0, 0, 0], cx = pivot[0] + m.dx, cy = pivot[1] + m.dy;
            let n = 0, ss = 0;
            for (const i of B) {
                const qx = moved[i * 3], qy = moved[i * 3 + 1], qz = moved[i * 3 + 2], j = grid.near(qx, qy, qz, r);
                if (j < 0 || !flat[j]) continue;
                const nx = normals[j * 3], ny = normals[j * 3 + 1], nz = normals[j * 3 + 2];
                const res = nx * (qx - pa[j * 3]) + ny * (qy - pa[j * 3 + 1]) + nz * (qz - pa[j * 3 + 2]);
                const J = [nx * -(qy - cy) + ny * (qx - cx), nx, ny, nz], w = Math.abs(res) <= huberM ? 1 : huberM / Math.abs(res);
                for (let u = 0; u < 4; u++) { g[u] -= w * J[u] * res; for (let v = 0; v < 4; v++) H[u][v] += w * J[u] * J[v]; }
                n++, (ss += res * res);
            }
            pairs = n;
            planeRms = n ? Math.sqrt(ss / n) : null;
            const x = n >= 4 ? solve4(H, g) : null;
            if (!x) break;
            m.yaw += x[0], m.dx += x[1], m.dy += x[2], m.dz += x[3];
            move();
            if (Math.hypot(x[1], x[2], x[3]) < 1e-5 && Math.abs(x[0]) < 1e-7) { converged = true; break; }
        }
    }
    const tried = { dxM: r4(m.dx), dyM: r4(m.dy), dzM: r4(m.dz), yawDeg: r4(m.yaw * 180 / Math.PI), pivot: pivot.map(v => +v.toFixed(3)) };
    const atTried = score(capGrid);
    // The motion is taken only when it converged within the bounds and lowered the cost: each capture is already placed
    // on the footprints, so a motion past the bounds is a wrong minimum, and B stays where its own georeference put it.
    const taken = converged && Math.hypot(m.dx, m.dy, m.dz) <= maxShiftM && Math.abs(m.yaw) * 180 / Math.PI <= maxYawDeg && atTried.medianM < before.medianM;
    return { motion: taken ? tried : { dxM: 0, dyM: 0, dzM: 0, yawDeg: 0, pivot: tried.pivot }, taken, tried, before, after: taken ? atTried : before, pairs, iterations: it, converged, overlap };
}
