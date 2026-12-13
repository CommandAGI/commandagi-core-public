/**
 * Parametric Sketch / B-Rep Solid & Organic Procedural Mesh Kernel for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module (zero DOM, zero external dependencies, deterministic, metres, Z-up):
 *   - 2D Sketch primitives with true tangent circular-arc fillets (`r > 0`) & chamfers (`r < 0`)
 *   - Ear-clipping triangulation with arbitrary interior holes (window frames, perforated 42U rack frames,
 *     monitor bezels, HVAC louvered vents, keyboard switch plates, recessed grommets)
 *   - `extrudeSketch`: holed 2D sketch extrusion with optional chamfer bevels, draft angles & arbitrary datum frames
 *   - `revolveProfile`: lathe-revolved B-rep solids (hollow ceramic mugs, fluted planters, ribbed 208L steel drums,
 *     domed bollards, spun-copper speaker cones, lab flasks, brass sprinkler heads)
 *   - `sweepTube`: Bishop parallel-transport swept tubes with smooth corner bend fillets & variable-radius taper
 *     (coiled USB-C aviator cables, braided mouse cords, mug handles, lamp goosenecks, datacenter cable looms)
 *   - `loftSections`: multi-section parametric B-rep lofting (Cherry-profile concave-dish PBT keycaps, sculpted
 *     multi-piece ergonomic mice & cantilevered paddles, ergonomic chair seat pans & lumbar backrests)
 *   - `generateParametricTree`: recursive botanical organic solid-body tree generator (tapered branching wood
 *     trunk/limbs + hundreds of individually curved, tapered, midrib-creased leaves arranged by phyllotaxis —
 *     ZERO sphere-lollipop trees!)
 *
 * Output format `{ positions: Float32Array, normals: Float32Array }` plugs directly into CommandAGI's
 * `scene-render.js` `bodyLooks` AND Three.js PBR WebGL (`webgl_renderer.mjs`).
 */

const TAU = Math.PI * 2;

export function makeRng(seed = 1) {
    let s = (seed | 0) || 1;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const norm3 = a => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
};

export const FRAME_XY = (o = [0, 0, 0]) => ({ o, u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1] });
export const FRAME_YZ = (o = [0, 0, 0]) => ({ o, u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0] });
export const FRAME_ZX = (o = [0, 0, 0]) => ({ o, u: [0, 0, 1], v: [1, 0, 0], n: [0, 1, 0] });

export function makeFrame(o, u, v) {
    const uu = norm3(u);
    const nn = norm3(cross3(uu, v));
    const vv = norm3(cross3(nn, uu));
    return { o, u: uu, v: vv, n: nn };
}

function evalFrame(frame, x, y, z) {
    const { o, u, v, n } = frame;
    return [
        o[0] + u[0] * x + v[0] * y + n[0] * z,
        o[1] + u[1] * x + v[1] * y + n[1] * z,
        o[2] + u[2] * x + v[2] * y + n[2] * z,
    ];
}

function evalFrameDir(frame, x, y, z) {
    const { u, v, n } = frame;
    return norm3([
        u[0] * x + v[0] * y + n[0] * z,
        u[1] * x + v[1] * y + n[1] * z,
        u[2] * x + v[2] * y + n[2] * z,
    ]);
}

function pushTri(posArr, nrmArr, a, b, c, na = null, nb = null, nc = null) {
    let fn = na;
    if (!fn) {
        const ab = sub3(b, a);
        const ac = sub3(c, a);
        const cr = cross3(ab, ac);
        const len = Math.hypot(cr[0], cr[1], cr[2]);
        if (len < 1e-12) return;
        fn = [cr[0] / len, cr[1] / len, cr[2] / len];
    }
    const n1 = na ?? fn, n2 = nb ?? fn, n3 = nc ?? fn;
    posArr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    nrmArr.push(n1[0], n1[1], n1[2], n2[0], n2[1], n2[2], n3[0], n3[1], n3[2]);
}

export function mergeMeshes(meshes) {
    let total = 0;
    for (const m of meshes) if (m?.positions?.length) total += m.positions.length;
    const positions = new Float32Array(total);
    const normals = new Float32Array(total);
    let off = 0;
    for (const m of meshes) {
        if (!m?.positions?.length) continue;
        positions.set(m.positions, off);
        normals.set(m.normals, off);
        off += m.positions.length;
    }
    return { positions, normals };
}

export function transformMesh(mesh, { at = [0, 0, 0], rot = null, scale = 1 } = {}) {
    const srcP = mesh.positions;
    const srcN = mesh.normals;
    const positions = new Float32Array(srcP.length);
    const normals = new Float32Array(srcN.length);
    const sx = Array.isArray(scale) ? scale[0] : scale;
    const sy = Array.isArray(scale) ? scale[1] : scale;
    const sz = Array.isArray(scale) ? scale[2] : scale;
    const rotVec = (q, x, y, z) => {
        const [qx, qy, qz, qw] = q;
        const tx = 2 * (qy * z - qz * y);
        const ty = 2 * (qz * x - qx * z);
        const tz = 2 * (qx * y - qy * x);
        return [
            x + qw * tx + qy * tz - qz * ty,
            y + qw * ty + qz * tx - qx * tz,
            z + qw * tz + qx * ty - qy * tx,
        ];
    };
    for (let i = 0; i < srcP.length; i += 3) {
        let x = srcP[i] * sx, y = srcP[i + 1] * sy, z = srcP[i + 2] * sz;
        let nx = srcN[i], ny = srcN[i + 1], nz = srcN[i + 2];
        if (rot) {
            [x, y, z] = rotVec(rot, x, y, z);
            [nx, ny, nz] = rotVec(rot, nx, ny, nz);
        }
        positions[i] = x + at[0];
        positions[i + 1] = y + at[1];
        positions[i + 2] = z + at[2];
        const nl = Math.hypot(nx, ny, nz) || 1;
        normals[i] = nx / nl;
        normals[i + 1] = ny / nl;
        normals[i + 2] = nz / nl;
    }
    return { positions, normals };
}

/** 2D signed area of a closed ring (positive = CCW). */
function ringArea(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) {
        const p = pts[i], q = pts[(i + 1) % n];
        a += p[0] * q[1] - q[0] * p[1];
    }
    return 0.5 * a;
}

/**
 * Sample a closed 2D sketch polygon `[[x, y, r?], ...]` where `r > 0` creates a tangent circular fillet arc
 * and `r < 0` creates a symmetric linear chamfer of size `|r|`. Returns CCW `[[x, y], ...]`.
 */
export function sketchPolygon(points, arcSegs = 6) {
    const raw = ringArea(points) < 0 ? points.slice().reverse() : points.slice();
    const n = raw.length;
    const out = [];
    for (let i = 0; i < n; i++) {
        const A = raw[(i - 1 + n) % n];
        const P = raw[i];
        const B = raw[(i + 1) % n];
        const r = P[2] || 0;
        if (Math.abs(r) < 1e-7) {
            out.push([P[0], P[1]]);
            continue;
        }
        const v1x = A[0] - P[0], v1y = A[1] - P[1];
        const v2x = B[0] - P[0], v2y = B[1] - P[1];
        const l1 = Math.hypot(v1x, v1y) || 1;
        const l2 = Math.hypot(v2x, v2y) || 1;
        const u1x = v1x / l1, u1y = v1y / l1;
        const u2x = v2x / l2, u2y = v2y / l2;
        if (r < 0) {
            const c = Math.min(-r, l1 * 0.45, l2 * 0.45);
            out.push([P[0] + u1x * c, P[1] + u1y * c]);
            out.push([P[0] + u2x * c, P[1] + u2y * c]);
            continue;
        }
        const cosAng = Math.max(-0.999, Math.min(0.999, u1x * u2x + u1y * u2y));
        const half = Math.acos(cosAng) * 0.5;
        const maxT = Math.min(l1 * 0.48, l2 * 0.48);
        const t = Math.min(r / Math.tan(half), maxT);
        const effR = t * Math.tan(half);
        const pStart = [P[0] + u1x * t, P[1] + u1y * t];
        const pEnd = [P[0] + u2x * t, P[1] + u2y * t];
        const bx = u1x + u2x, by = u1y + u2y;
        const bl = Math.hypot(bx, by) || 1;
        const distC = effR / Math.sin(half);
        const cx = P[0] + (bx / bl) * distC;
        const cy = P[1] + (by / bl) * distC;
        const a0 = Math.atan2(pStart[1] - cy, pStart[0] - cx);
        const a1 = Math.atan2(pEnd[1] - cy, pEnd[0] - cx);
        let da = a1 - a0;
        const cross = u1x * u2y - u1y * u2x; // < 0 for convex CCW turn
        if (cross < 0 && da < 0) da += TAU;
        if (cross > 0 && da > 0) da -= TAU;
        for (let k = 0; k <= arcSegs; k++) {
            const ang = a0 + (da * k) / arcSegs;
            out.push([cx + Math.cos(ang) * effR, cy + Math.sin(ang) * effR]);
        }
    }
    // Deduplicate near-identical consecutive points
    const clean = [];
    for (const p of out) {
        const prev = clean[clean.length - 1];
        if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-6) clean.push(p);
    }
    if (clean.length > 2) {
        const f = clean[0], l = clean[clean.length - 1];
        if (Math.hypot(f[0] - l[0], f[1] - l[1]) < 1e-6) clean.pop();
    }
    return clean;
}

export function sketchRect(cx, cy, w, h, filletR = 0, arcSegs = 5) {
    const hw = w * 0.5, hh = h * 0.5;
    const r = Array.isArray(filletR) ? filletR : [filletR, filletR, filletR, filletR];
    return sketchPolygon([
        [cx - hw, cy - hh, r[0]],
        [cx + hw, cy - hh, r[1]],
        [cx + hw, cy + hh, r[2]],
        [cx - hw, cy + hh, r[3]],
    ], arcSegs);
}

export function sketchCircle(cx, cy, r, segs = 24) {
    const pts = [];
    for (let i = 0; i < segs; i++) {
        const a = (i / segs) * TAU;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    return pts;
}

/** Connect interior holes to the outer CCW polygon via clean non-intersecting bridges, then ear-clip. */
function bridgeHoles(outerCCW, holes) {
    if (!holes || !holes.length) return outerCCW.slice();
    // Ensure holes are CW and sorted by rightmost X descending so bridges never cross
    const ordered = holes.map(h => {
        const ring = ringArea(h) > 0 ? h.slice().reverse() : h.slice();
        let maxIdx = 0;
        for (let i = 1; i < ring.length; i++) if (ring[i][0] > ring[maxIdx][0]) maxIdx = i;
        return { ring, maxIdx, maxX: ring[maxIdx][0] };
    }).sort((a, b) => b.maxX - a.maxX);

    let poly = outerCCW.slice();
    for (const { ring, maxIdx } of ordered) {
        const M = ring[maxIdx];
        // Cast horizontal ray +X from M to find closest intersection with poly edges
        let bestX = Infinity;
        let bridgeIdx = 0;
        const n = poly.length;
        for (let i = 0; i < n; i++) {
            const A = poly[i], B = poly[(i + 1) % n];
            if ((A[1] > M[1]) === (B[1] > M[1])) continue;
            const t = (M[1] - A[1]) / (B[1] - A[1]);
            const ix = A[0] + t * (B[0] - A[0]);
            if (ix >= M[0] - 1e-7 && ix < bestX) {
                bestX = ix;
                bridgeIdx = A[0] >= B[0] ? i : (i + 1) % n;
            }
        }
        // Fallback: closest vertex with x >= M.x
        if (!Number.isFinite(bestX)) {
            let bestD = Infinity;
            for (let i = 0; i < n; i++) {
                const d = Math.hypot(poly[i][0] - M[0], poly[i][1] - M[1]);
                if (d < bestD) { bestD = d; bridgeIdx = i; }
            }
        }
        // Splice: poly[0..bridgeIdx] + hole[maxIdx..maxIdx] + poly[bridgeIdx..end]
        const spliced = [];
        for (let i = 0; i <= bridgeIdx; i++) spliced.push(poly[i]);
        for (let k = 0; k <= ring.length; k++) spliced.push(ring[(maxIdx + k) % ring.length]);
        for (let i = bridgeIdx; i < poly.length; i++) spliced.push(poly[i]);
        poly = spliced;
    }
    return poly;
}

function pointInTri2D(p, a, b, c) {
    const s1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const s2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
    const s3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
    return s1 >= -1e-9 && s2 >= -1e-9 && s3 >= -1e-9;
}

/** Robust ear-clipping triangulation of a CCW 2D polygon with optional interior holes. */
export function triangulatePolygon(outer, holes = []) {
    const outerCCW = ringArea(outer) < 0 ? outer.slice().reverse() : outer.slice();
    const pts = bridgeHoles(outerCCW, holes);
    const idx = pts.map((_, i) => i);
    const tris = [];
    let guard = pts.length * pts.length + 100;
    while (idx.length > 3 && guard-- > 0) {
        let earFound = false;
        const m = idx.length;
        for (let i = 0; i < m; i++) {
            const ia = idx[(i - 1 + m) % m], ib = idx[i], ic = idx[(i + 1) % m];
            const A = pts[ia], B = pts[ib], C = pts[ic];
            const cross = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
            if (cross <= 1e-10) continue;
            let inside = false;
            for (let j = 0; j < m; j++) {
                const ij = idx[j];
                if (ij === ia || ij === ib || ij === ic) continue;
                const P = pts[ij];
                if ((Math.abs(P[0] - A[0]) < 1e-8 && Math.abs(P[1] - A[1]) < 1e-8) ||
                    (Math.abs(P[0] - B[0]) < 1e-8 && Math.abs(P[1] - B[1]) < 1e-8) ||
                    (Math.abs(P[0] - C[0]) < 1e-8 && Math.abs(P[1] - C[1]) < 1e-8)) continue;
                if (pointInTri2D(P, A, B, C)) { inside = true; break; }
            }
            if (!inside) {
                tris.push([A, B, C]);
                idx.splice(i, 1);
                earFound = true;
                break;
            }
        }
        if (!earFound) {
            // Degenerate vertex fallback: clip sharpest positive/zero corner
            tris.push([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
            idx.splice(1, 1);
        }
    }
    if (idx.length === 3) tris.push([pts[idx[0]], pts[idx[1]], pts[idx[2]]]);
    return tris;
}

/**
 * Extrude a 2D sketch (outer CCW loop + optional interior holes) along `frame.n` from `z0` to `z0 + depth`,
 * with optional top/bottom chamfer `bevel` and wall `draft` inward inset.
 */
export function extrudeSketch({
    outer,
    holes = [],
    depth = 0.02,
    z0 = 0,
    bevel = 0,
    draft = 0,
    frame = FRAME_XY(),
}) {
    const outerCCW = ringArea(outer) < 0 ? outer.slice().reverse() : outer.slice();
    const holesCW = holes.map(h => (ringArea(h) > 0 ? h.slice().reverse() : h.slice()));
    const insetRing = (ring, d, sign = 1) => {
        if (Math.abs(d) < 1e-7) return ring;
        const n = ring.length;
        return ring.map((P, i) => {
            const A = ring[(i - 1 + n) % n], B = ring[(i + 1) % n];
            const e1 = [P[0] - A[0], P[1] - A[1]], e2 = [B[0] - P[0], B[1] - P[1]];
            const l1 = Math.hypot(e1[0], e1[1]) || 1, l2 = Math.hypot(e2[0], e2[1]) || 1;
            const n1 = [-e1[1] / l1 * sign, e1[0] / l1 * sign]; // inward for CCW
            const n2 = [-e2[1] / l2 * sign, e2[0] / l2 * sign];
            let bx = n1[0] + n2[0], by = n1[1] + n2[1];
            const bl = Math.hypot(bx, by) || 1;
            bx /= bl; by /= bl;
            const denom = Math.max(0.45, bx * n1[0] + by * n1[1]);
            return [P[0] + (bx * d) / denom, P[1] + (by * d) / denom];
        });
    };

    const z1 = z0 + depth;
    const bev = Math.min(bevel, Math.abs(depth) * 0.35);
    const levels = [];
    if (bev > 1e-6) {
        levels.push({ z: z0, ins: bev });
        levels.push({ z: z0 + bev, ins: 0 });
        levels.push({ z: z1 - bev, ins: draft });
        levels.push({ z: z1, ins: draft + bev });
    } else {
        levels.push({ z: z0, ins: 0 });
        levels.push({ z: z1, ins: draft });
    }

    const pos = [], nrm = [];
    const topOuter = insetRing(outerCCW, levels[levels.length - 1].ins, 1);
    const topHoles = holesCW.map(h => insetRing(h, -levels[levels.length - 1].ins, 1));
    const botOuter = insetRing(outerCCW, levels[0].ins, 1);
    const botHoles = holesCW.map(h => insetRing(h, -levels[0].ins, 1));

    const nTop = evalFrameDir(frame, 0, 0, 1);
    const nBot = evalFrameDir(frame, 0, 0, -1);

    for (const [A, B, C] of triangulatePolygon(topOuter, topHoles)) {
        pushTri(pos, nrm, evalFrame(frame, A[0], A[1], z1), evalFrame(frame, B[0], B[1], z1), evalFrame(frame, C[0], C[1], z1), nTop, nTop, nTop);
    }
    for (const [A, B, C] of triangulatePolygon(botOuter, botHoles)) {
        pushTri(pos, nrm, evalFrame(frame, A[0], A[1], z0), evalFrame(frame, C[0], C[1], z0), evalFrame(frame, B[0], B[1], z0), nBot, nBot, nBot);
    }

    const stitchWall = (ringBase, isHole) => {
        const rings = levels.map(lv => insetRing(ringBase, isHole ? -lv.ins : lv.ins, 1));
        for (let li = 0; li < levels.length - 1; li++) {
            const za = levels[li].z, zb = levels[li + 1].z;
            const ra = rings[li], rb = rings[li + 1];
            const n = ra.length;
            for (let i = 0; i < n; i++) {
                const j = (i + 1) % n;
                const p00 = evalFrame(frame, ra[i][0], ra[i][1], za);
                const p10 = evalFrame(frame, ra[j][0], ra[j][1], za);
                const p11 = evalFrame(frame, rb[j][0], rb[j][1], zb);
                const p01 = evalFrame(frame, rb[i][0], rb[i][1], zb);
                pushTri(pos, nrm, p00, p10, p11);
                pushTri(pos, nrm, p00, p11, p01);
            }
        }
    };
    stitchWall(outerCCW, false);
    for (const h of holesCW) stitchWall(h, true);

    return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
}

/**
 * Revolve a 2D `[radius, z]` profile around `axis` through `origin` (lathe B-rep solid).
 * Supports crisp crease angles when adjacent profile segments turn > 38 deg, and smooth curvature normals otherwise!
 */
export function revolveProfile({
    profile,
    origin = [0, 0, 0],
    axis = [0, 0, 1],
    segments = 28,
    angle = TAU,
}) {
    const ax = norm3(axis);
    const guess = Math.abs(ax[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const ux = norm3(cross3(guess, ax));
    const vy = norm3(cross3(ax, ux));
    const full = Math.abs(angle - TAU) < 1e-5;
    const pos = [], nrm = [];

    const segNorms = [];
    for (let i = 0; i < profile.length - 1; i++) {
        const dr = profile[i + 1][0] - profile[i][0];
        const dz = profile[i + 1][1] - profile[i][1];
        const len = Math.hypot(dr, dz) || 1;
        // Outward normal in (r, z) plane assuming profile goes bottom->top along outer wall
        segNorms.push([dz / len, -dr / len]);
    }

    const pt3 = (r, z, a) => {
        const ca = Math.cos(a), sa = Math.sin(a);
        return [
            origin[0] + (ux[0] * ca + vy[0] * sa) * r + ax[0] * z,
            origin[1] + (ux[1] * ca + vy[1] * sa) * r + ax[1] * z,
            origin[2] + (ux[2] * ca + vy[2] * sa) * r + ax[2] * z,
        ];
    };
    const nm3 = (nr, nz, a) => {
        const ca = Math.cos(a), sa = Math.sin(a);
        return norm3([
            (ux[0] * ca + vy[0] * sa) * nr + ax[0] * nz,
            (ux[1] * ca + vy[1] * sa) * nr + ax[1] * nz,
            (ux[2] * ca + vy[2] * sa) * nr + ax[2] * nz,
        ]);
    };

    for (let i = 0; i < profile.length - 1; i++) {
        const [r0, z0] = profile[i];
        const [r1, z1] = profile[i + 1];
        if (Math.hypot(r1 - r0, z1 - z0) < 1e-7) continue;
        const sn = segNorms[i];
        // Smooth vertex normal across gentle bends, crisp crease across sharp corners
        const prevN = i > 0 ? segNorms[i - 1] : sn;
        const nextN = i < segNorms.length - 1 ? segNorms[i + 1] : sn;
        const n0_2d = (sn[0] * prevN[0] + sn[1] * prevN[1]) > 0.78
            ? [sn[0] + prevN[0], sn[1] + prevN[1]] : sn;
        const n1_2d = (sn[0] * nextN[0] + sn[1] * nextN[1]) > 0.78
            ? [sn[0] + nextN[0], sn[1] + nextN[1]] : sn;

        for (let s = 0; s < segments; s++) {
            const a0 = (s / segments) * angle;
            const a1 = full && s === segments - 1 ? 0 : ((s + 1) / segments) * angle;
            const p00 = pt3(r0, z0, a0), p10 = pt3(r0, z0, a1);
            const p11 = pt3(r1, z1, a1), p01 = pt3(r1, z1, a0);
            const nn00 = nm3(n0_2d[0], n0_2d[1], a0), nn10 = nm3(n0_2d[0], n0_2d[1], a1);
            const nn11 = nm3(n1_2d[0], n1_2d[1], a1), nn01 = nm3(n1_2d[0], n1_2d[1], a0);
            if (r0 > 1e-6) pushTri(pos, nrm, p00, p10, p11, nn00, nn10, nn11);
            if (r1 > 1e-6) pushTri(pos, nrm, p00, p11, p01, nn00, nn11, nn01);
        }
    }
    return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
}

/** Round sharp bends along a 3D polyline with circular corner fillets of radius `bendRadius`. */
function filletPath3D(points, bendRadius = 0, arcSegs = 5) {
    if (!bendRadius || points.length < 3) return points.slice();
    const out = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
        const A = points[i - 1], P = points[i], B = points[i + 1];
        const v1 = sub3(A, P), v2 = sub3(B, P);
        const l1 = Math.hypot(...v1), l2 = Math.hypot(...v2);
        if (l1 < 1e-6 || l2 < 1e-6) { out.push(P); continue; }
        const u1 = scale3(v1, 1 / l1), u2 = scale3(v2, 1 / l2);
        const cosA = Math.max(-0.999, Math.min(0.999, dot3(u1, u2)));
        const half = Math.acos(cosA) * 0.5;
        if (Math.abs(Math.PI - half * 2) < 0.04) { out.push(P); continue; }
        const t = Math.min(bendRadius / Math.tan(half), l1 * 0.44, l2 * 0.44);
        const p0 = add3(P, scale3(u1, t));
        const p2 = add3(P, scale3(u2, t));
        // Quadratic Bezier fillet through p0 -> P -> p2 (tangent-continuous & rock-solid in 3D!)
        for (let k = 0; k <= arcSegs; k++) {
            const s = k / arcSegs, u = 1 - s;
            out.push([
                u * u * p0[0] + 2 * u * s * P[0] + s * s * p2[0],
                u * u * p0[1] + 2 * u * s * P[1] + s * s * p2[1],
                u * u * p0[2] + 2 * u * s * P[2] + s * s * p2[2],
            ]);
        }
    }
    out.push(points[points.length - 1]);
    return out;
}

/**
 * Sweep a circular (or variable-radius tapered) tube along a 3D path using twist-free Bishop parallel transport.
 */
export function sweepTube({
    points,
    radius = 0.004,
    radii = null,
    bendRadius = 0,
    sides = 12,
    capStart = true,
    capEnd = true,
}) {
    const pts = bendRadius > 0 && !radii ? filletPath3D(points, bendRadius, 5) : points;
    const n = pts.length;
    if (n < 2) return { positions: new Float32Array(0), normals: new Float32Array(0) };

    const tangents = [];
    for (let i = 0; i < n; i++) {
        const a = pts[Math.max(0, i - 1)];
        const b = pts[Math.min(n - 1, i + 1)];
        tangents.push(norm3(sub3(b, a)));
    }

    // Parallel-transport frames
    const refGuess = Math.abs(tangents[0][2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let U = norm3(cross3(refGuess, tangents[0]));
    let V = norm3(cross3(tangents[0], U));
    const rings = [];
    const ringNorms = [];

    for (let i = 0; i < n; i++) {
        const T = tangents[i];
        if (i > 0) {
            // Project previous U orthogonal to new T (Bishop transport -> zero twist!)
            const d = dot3(U, T);
            U = norm3(sub3(U, scale3(T, d)));
            V = norm3(cross3(T, U));
        }
        const r = radii ? radii[Math.min(i, radii.length - 1)] : radius;
        const ring = [], rN = [];
        for (let s = 0; s < sides; s++) {
            const a = (s / sides) * TAU;
            const ca = Math.cos(a), sa = Math.sin(a);
            const dir = [U[0] * ca + V[0] * sa, U[1] * ca + V[1] * sa, U[2] * ca + V[2] * sa];
            rN.push(dir);
            ring.push(add3(pts[i], scale3(dir, r)));
        }
        rings.push(ring);
        ringNorms.push(rN);
    }

    const pos = [], nrm = [];
    for (let i = 0; i < n - 1; i++) {
        const ra = rings[i], rb = rings[i + 1];
        const na = ringNorms[i], nb = ringNorms[i + 1];
        for (let s = 0; s < sides; s++) {
            const s1 = (s + 1) % sides;
            pushTri(pos, nrm, ra[s], ra[s1], rb[s1], na[s], na[s1], nb[s1]);
            pushTri(pos, nrm, ra[s], rb[s1], rb[s], na[s], nb[s1], nb[s]);
        }
    }
    if (capStart) {
        const c = pts[0], cn = scale3(tangents[0], -1);
        for (let s = 0; s < sides; s++) {
            const s1 = (s + 1) % sides;
            pushTri(pos, nrm, c, rings[0][s1], rings[0][s], cn, cn, cn);
        }
    }
    if (capEnd) {
        const c = pts[n - 1], cn = tangents[n - 1];
        for (let s = 0; s < sides; s++) {
            const s1 = (s + 1) % sides;
            pushTri(pos, nrm, c, rings[n - 1][s], rings[n - 1][s1], cn, cn, cn);
        }
    }
    return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
}

/**
 * Multi-section B-rep Loft: skins an ordered list of 3D closed rings (`sections[i]` all same vertex count)
 * with smooth curvature normals across sections and optional flat/dished end caps!
 */
export function loftSections({ sections, capStart = true, capEnd = true, smooth = true }) {
    const m = sections.length;
    if (m < 2) return { positions: new Float32Array(0), normals: new Float32Array(0) };
    const k = sections[0].length;
    const pos = [], nrm = [];

    // Compute smooth per-grid-vertex normals if requested
    let vNorms = null;
    if (smooth) {
        vNorms = Array.from({ length: m }, () => Array.from({ length: k }, () => [0, 0, 0]));
        for (let i = 0; i < m - 1; i++) {
            for (let j = 0; j < k; j++) {
                const j1 = (j + 1) % k;
                const a = sections[i][j], b = sections[i][j1], c = sections[i + 1][j1], d = sections[i + 1][j];
                const fn = norm3(cross3(sub3(b, a), sub3(c, a)));
                for (const [si, sj] of [[i, j], [i, j1], [i + 1, j1], [i + 1, j]]) {
                    vNorms[si][sj][0] += fn[0];
                    vNorms[si][sj][1] += fn[1];
                    vNorms[si][sj][2] += fn[2];
                }
            }
        }
        for (let i = 0; i < m; i++) for (let j = 0; j < k; j++) vNorms[i][j] = norm3(vNorms[i][j]);
    }

    for (let i = 0; i < m - 1; i++) {
        for (let j = 0; j < k; j++) {
            const j1 = (j + 1) % k;
            const a = sections[i][j], b = sections[i][j1];
            const c = sections[i + 1][j1], d = sections[i + 1][j];
            if (smooth) {
                pushTri(pos, nrm, a, b, c, vNorms[i][j], vNorms[i][j1], vNorms[i + 1][j1]);
                pushTri(pos, nrm, a, c, d, vNorms[i][j], vNorms[i + 1][j1], vNorms[i + 1][j]);
            } else {
                pushTri(pos, nrm, a, b, c);
                pushTri(pos, nrm, a, c, d);
            }
        }
    }
    if (capStart) {
        const ring = sections[0];
        const c = ring.reduce((acc, p) => add3(acc, p), [0, 0, 0]).map(v => v / k);
        for (let j = 0; j < k; j++) pushTri(pos, nrm, c, ring[(j + 1) % k], ring[j]);
    }
    if (capEnd) {
        const ring = sections[m - 1];
        const c = ring.reduce((acc, p) => add3(acc, p), [0, 0, 0]).map(v => v / k);
        for (let j = 0; j < k; j++) pushTri(pos, nrm, c, ring[j], ring[(j + 1) % k]);
    }
    return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
}

/**
 * Generate a single curved, tapered, midrib-creased organic botanical leaf blade mesh!
 * Oriented locally from petiole at `(0, 0, 0)` outward along `+X`, with natural transverse V-fold & longitudinal arch.
 */
function buildBotanicalLeaf({ length = 0.11, width = 0.055, droop = 0.022, vFold = 0.008 }) {
    const segs = 5;
    const pos = [], nrm = [];
    // Profile rows: [leftEdge, midrib, rightEdge]
    const rows = [];
    for (let i = 0; i <= segs; i++) {
        const t = i / segs;
        const x = t * length;
        // Botanical ovate/lanceolate silhouette: widest around t = 0.38, tapered pointed tip!
        const w = width * Math.sin(Math.pow(t, 0.72) * Math.PI) * (1 - 0.15 * t);
        const archZ = Math.sin(t * Math.PI * 0.85) * droop * 0.55 - t * t * droop;
        const foldZ = vFold * Math.sin(t * Math.PI);
        rows.push([
            [x, -w * 0.5, archZ + foldZ],
            [x, 0, archZ],
            [x, w * 0.5, archZ + foldZ],
        ]);
    }
    for (let i = 0; i < segs; i++) {
        const r0 = rows[i], r1 = rows[i + 1];
        // Left lamina half (top & bottom double-sided via crisp offset so leaves look solid from below too!)
        pushTri(pos, nrm, r0[0], r0[1], r1[1]);
        pushTri(pos, nrm, r0[0], r1[1], r1[0]);
        pushTri(pos, nrm, r0[1], r1[0], r0[0]);
        pushTri(pos, nrm, r0[1], r1[1], r1[0]);
        // Right lamina half
        pushTri(pos, nrm, r0[1], r0[2], r1[2]);
        pushTri(pos, nrm, r0[1], r1[2], r1[1]);
        pushTri(pos, nrm, r0[2], r1[1], r0[1]);
        pushTri(pos, nrm, r0[2], r1[2], r1[1]);
    }
    return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
}

/**
 * PARAMETRIC ORGANIC TREE GENERATOR (ZERO sphere-trees / box-bushes!).
 * Generates a realistic multi-order recursively branching woody trunk & twigs (swept tapered splines
 * with root flare) + 160-240 individually curved, midrib-creased botanical leaves arranged by
 * golden-angle phyllotaxis (`137.508 deg`) and phototropism!
 *
 * Returns `{ woodMesh, leafMeshes: [darkGreenMesh, midGreenMesh, freshGreenMesh] }` in metres (base at `z = 0`).
 */
export function generateParametricTree({
    species = 'ficus',
    height = 1.15,
    seed = 101,
} = {}) {
    const rng = makeRng(seed);
    const woodParts = [];
    const leafBuckets = [[], [], []];
    const goldenAngle = 2.399963229728653;

    const leafDims = species === 'fiddle_leaf'
        ? { len: 0.19, wid: 0.145, droop: 0.032, vFold: 0.012 }
        : species === 'olive'
            ? { len: 0.095, wid: 0.032, droop: 0.014, vFold: 0.005 }
            : { len: 0.135, wid: 0.072, droop: 0.022, vFold: 0.008 };

    const addBranch = (origin, dir, len, rStart, rEnd, order) => {
        const steps = order === 0 ? 7 : 5;
        const pts = [origin];
        const rads = [order === 0 ? rStart * 1.45 : rStart]; // root flare at trunk base!
        let cur = origin;
        let d = norm3(dir);
        for (let s = 1; s <= steps; s++) {
            const frac = s / steps;
            // Subtle organic bend + phototropic lift
            d = norm3([
                d[0] + (rng() - 0.5) * (order === 0 ? 0.14 : 0.28),
                d[1] + (rng() - 0.5) * (order === 0 ? 0.14 : 0.28),
                d[2] + (order === 0 ? 0.08 : 0.16),
            ]);
            cur = add3(cur, scale3(d, len / steps));
            pts.push(cur);
            const r = rStart + (rEnd - rStart) * frac;
            rads.push(s === 1 && order === 0 ? rStart * 1.08 : r);
        }
        woodParts.push(sweepTube({ points: pts, radii: rads, sides: order === 0 ? 10 : 7, capStart: true, capEnd: true }));

        if (order < 2) {
            const nSub = order === 0 ? 5 : 4;
            const az0 = rng() * TAU;
            for (let b = 0; b < nSub; b++) {
                const startFrac = order === 0 ? (0.42 + 0.52 * (b / (nSub - 1))) : (0.35 + 0.62 * (b / (nSub - 1)));
                const pi = Math.min(pts.length - 1, Math.max(1, Math.round(startFrac * (pts.length - 1))));
                const az = az0 + b * goldenAngle + (rng() - 0.5) * 0.35;
                const spread = order === 0 ? (0.58 + rng() * 0.28) : (0.48 + rng() * 0.35);
                const subDir = norm3([
                    Math.cos(az) * Math.sin(spread),
                    Math.sin(az) * Math.sin(spread),
                    Math.cos(spread),
                ]);
                const subLen = len * (order === 0 ? (0.46 + rng() * 0.16) : (0.52 + rng() * 0.18));
                addBranch(pts[pi], subDir, subLen, rads[pi] * 0.72, Math.max(0.0022, rads[pi] * 0.28), order + 1);
            }
        }

        // Populate terminal & secondary shoots with lush curved phyllotaxis leaf clusters!
        if (order >= 1) {
            const nLeaves = order === 1 ? (species === 'fiddle_leaf' ? 9 : 12) : (species === 'fiddle_leaf' ? 13 : 18);
            const az0 = rng() * TAU;
            for (let l = 0; l < nLeaves; l++) {
                const frac = 0.25 + 0.75 * (l / Math.max(1, nLeaves - 1));
                const idx = Math.min(pts.length - 1, Math.floor(frac * (pts.length - 1)));
                const basePt = pts[idx];
                const az = az0 + l * goldenAngle;
                const pitch = -0.18 + rng() * 0.62;
                const sc = 0.78 + rng() * 0.44;
                const leaf = buildBotanicalLeaf({
                    length: leafDims.len * sc,
                    width: leafDims.wid * sc,
                    droop: leafDims.droop * sc,
                    vFold: leafDims.vFold * sc,
                });
                // Rotate leaf by azimuth + pitch around local Y then Z
                const cy = Math.cos(pitch * 0.5), sy = Math.sin(pitch * 0.5);
                const cz = Math.cos(az * 0.5), sz = Math.sin(az * 0.5);
                // q = qz * qy
                const q = [
                    -sz * sy,
                    cz * sy,
                    sz * cy,
                    cz * cy,
                ];
                const placed = transformMesh(leaf, { at: basePt, rot: q });
                const bucket = (l + order) % 3;
                leafBuckets[bucket].push(placed);
            }
        }
    };

    addBranch([0, 0, 0], [0.04 * (rng() - 0.5), 0.04 * (rng() - 0.5), 1], height * 0.62, 0.022, 0.0085, 0);

    return {
        woodMesh: mergeMeshes(woodParts),
        leafMeshes: leafBuckets.map(b => mergeMeshes(b)),
    };
}

/**
 * Exact closed-surface divergence-theorem (signed tetrahedron) mass & inertia integration over `mesh.positions`.
 *
 * Computes mutually consistent volume (m³), mass (kg), centre of mass (m), symmetric 3×3 inertia tensor
 * `[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]` about `com` (kg·m²), and axis-aligned bounding box.
 * Uses a bounding-box-centered reference shift to prevent catastrophic cancellation on translated meshes.
 */
export function computeMeshMassProperties(mesh, density = 1000) {
    const pos = mesh?.positions;
    if (!pos || pos.length < 9) {
        return {
            volume: 0,
            mass: 0,
            com: [0, 0, 0],
            inertia: [0, 0, 0, 0, 0, 0],
            bbox: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
        };
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const bbox = {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        size: [maxX - minX, maxY - minY, maxZ - minZ],
    };
    const rx = (minX + maxX) * 0.5;
    const ry = (minY + maxY) * 0.5;
    const rz = (minZ + maxZ) * 0.5;

    let vol6 = 0;
    let mx24 = 0, my24 = 0, mz24 = 0;
    let mxx60 = 0, myy60 = 0, mzz60 = 0;
    let mxy120 = 0, mxz120 = 0, myz120 = 0;

    for (let i = 0; i + 8 < pos.length; i += 9) {
        const x0 = pos[i] - rx,     y0 = pos[i + 1] - ry, z0 = pos[i + 2] - rz;
        const x1 = pos[i + 3] - rx, y1 = pos[i + 4] - ry, z1 = pos[i + 5] - rz;
        const x2 = pos[i + 6] - rx, y2 = pos[i + 7] - ry, z2 = pos[i + 8] - rz;

        const det = x0 * (y1 * z2 - z1 * y2)
                  + y0 * (z1 * x2 - x1 * z2)
                  + z0 * (x1 * y2 - y1 * x2);

        vol6 += det;
        mx24 += det * (x0 + x1 + x2);
        my24 += det * (y0 + y1 + y2);
        mz24 += det * (z0 + z1 + z2);

        mxx60 += det * (x0 * x0 + x1 * x1 + x2 * x2 + x0 * x1 + x1 * x2 + x2 * x0);
        myy60 += det * (y0 * y0 + y1 * y1 + y2 * y2 + y0 * y1 + y1 * y2 + y2 * y0);
        mzz60 += det * (z0 * z0 + z1 * z1 + z2 * z2 + z0 * z1 + z1 * z2 + z2 * z0);

        mxy120 += det * (2 * (x0 * y0 + x1 * y1 + x2 * y2) + x0 * y1 + x1 * y0 + x0 * y2 + x2 * y0 + x1 * y2 + x2 * y1);
        mxz120 += det * (2 * (x0 * z0 + x1 * z1 + x2 * z2) + x0 * z1 + x1 * z0 + x0 * z2 + x2 * z0 + x1 * z2 + x2 * z1);
        myz120 += det * (2 * (y0 * z0 + y1 * z1 + y2 * z2) + y0 * z1 + z0 * y1 + y0 * z2 + z0 * y2 + y1 * z2 + z1 * y2);
    }

    if (Math.abs(vol6) < 1e-18) {
        return {
            volume: 0,
            mass: 0,
            com: [rx, ry, rz],
            inertia: [0, 0, 0, 0, 0, 0],
            bbox,
        };
    }

    const sign = vol6 < 0 ? -1 : 1;
    const volume = (vol6 * sign) / 6;
    const cxLocal = mx24 / (4 * vol6);
    const cyLocal = my24 / (4 * vol6);
    const czLocal = mz24 / (4 * vol6);
    const com = [rx + cxLocal, ry + cyLocal, rz + czLocal];

    // Central second moments about centre of mass via parallel-axis theorem
    const cxx = (mxx60 * sign) / 60 - volume * cxLocal * cxLocal;
    const cyy = (myy60 * sign) / 60 - volume * cyLocal * cyLocal;
    const czz = (mzz60 * sign) / 60 - volume * czLocal * czLocal;
    const cxy = (mxy120 * sign) / 120 - volume * cxLocal * cyLocal;
    const cxz = (mxz120 * sign) / 120 - volume * cxLocal * czLocal;
    const cyz = (myz120 * sign) / 120 - volume * cyLocal * czLocal;

    const mass = volume * density;
    const Ixx = Math.max(0, density * (cyy + czz));
    const Iyy = Math.max(0, density * (cxx + czz));
    const Izz = Math.max(0, density * (cxx + cyy));
    const Ixy = -density * cxy;
    const Ixz = -density * cxz;
    const Iyz = -density * cyz;

    return {
        volume,
        mass,
        com,
        inertia: [Ixx, Iyy, Izz, Ixy, Ixz, Iyz],
        bbox,
    };
}

function bernstein3(t) {
    const u = 1 - t;
    return [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
}

function dBernstein3(t) {
    const u = 1 - t;
    return [-3 * u * u, 3 * u * (1 - 3 * t), 3 * t * (2 - 3 * t), 3 * t * t];
}

/**
 * Smooth parametric bicubic Bezier / tensor-product NURBS surface patch generator with exact analytical
 * tangent-cross surface normals and optional watertight solid shell thickening (`thickness > 0`).
 *
 * `controlGrid4x4` is a 4×4 array of 3D control points `controlGrid4x4[i][j] = [x, y, z]`.
 */
export function bicubicPatchMesh(controlGrid4x4, { segsU = 14, segsV = 14, thickness = 0 } = {}) {
    if (!Array.isArray(controlGrid4x4) || controlGrid4x4.length !== 4) {
        return { positions: new Float32Array(0), normals: new Float32Array(0) };
    }
    const nu = Math.max(1, Math.round(segsU));
    const nv = Math.max(1, Math.round(segsV));

    const evalPatch = (u, v) => {
        const bu = bernstein3(u), dbu = dBernstein3(u);
        const bv = bernstein3(v), dbv = dBernstein3(v);
        let px = 0, py = 0, pz = 0;
        let dux = 0, duy = 0, duz = 0;
        let dvx = 0, dvy = 0, dvz = 0;
        for (let i = 0; i < 4; i++) {
            const row = controlGrid4x4[i];
            for (let j = 0; j < 4; j++) {
                const p = row[j];
                const w = bu[i] * bv[j];
                const wu = dbu[i] * bv[j];
                const wv = bu[i] * dbv[j];
                px += w * p[0]; py += w * p[1]; pz += w * p[2];
                dux += wu * p[0]; duy += wu * p[1]; duz += wu * p[2];
                dvx += wv * p[0]; dvy += wv * p[1]; dvz += wv * p[2];
            }
        }
        const cr = cross3([dux, duy, duz], [dvx, dvy, dvz]);
        const len = Math.hypot(cr[0], cr[1], cr[2]);
        return { p: [px, py, pz], n: len > 1e-10 ? [cr[0] / len, cr[1] / len, cr[2] / len] : null };
    };

    const gridP = Array.from({ length: nu + 1 }, () => new Array(nv + 1));
    const gridN = Array.from({ length: nu + 1 }, () => new Array(nv + 1));

    for (let iu = 0; iu <= nu; iu++) {
        const u = iu / nu;
        for (let iv = 0; iv <= nv; iv++) {
            const v = iv / nv;
            const res = evalPatch(u, v);
            gridP[iu][iv] = res.p;
            if (res.n) {
                gridN[iu][iv] = res.n;
            } else {
                // Degenerate/pinched corner tangent: nudge slightly inward to recover smooth analytical normal
                const u2 = Math.min(1 - 1e-3, Math.max(1e-3, u));
                const v2 = Math.min(1 - 1e-3, Math.max(1e-3, v));
                gridN[iu][iv] = evalPatch(u2, v2).n ?? [0, 0, 1];
            }
        }
    }

    const pos = [], nrm = [];
    if (!(thickness > 1e-9)) {
        for (let iu = 0; iu < nu; iu++) {
            for (let iv = 0; iv < nv; iv++) {
                const p00 = gridP[iu][iv], p10 = gridP[iu + 1][iv];
                const p11 = gridP[iu + 1][iv + 1], p01 = gridP[iu][iv + 1];
                const n00 = gridN[iu][iv], n10 = gridN[iu + 1][iv];
                const n11 = gridN[iu + 1][iv + 1], n01 = gridN[iu][iv + 1];
                pushTri(pos, nrm, p00, p10, p11, n00, n10, n11);
                pushTri(pos, nrm, p00, p11, p01, n00, n11, n01);
            }
        }
        return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
    }

    // Thickened watertight solid shell: top surface (+half*N), bottom surface (-half*N), and 4 perimeter skirt walls
    const half = thickness * 0.5;
    const topP = Array.from({ length: nu + 1 }, (_, iu) =>
        Array.from({ length: nv + 1 }, (_, iv) => add3(gridP[iu][iv], scale3(gridN[iu][iv], half))),
    );
    const botP = Array.from({ length: nu + 1 }, (_, iu) =>
        Array.from({ length: nv + 1 }, (_, iv) => add3(gridP[iu][iv], scale3(gridN[iu][iv], -half))),
    );

    for (let iu = 0; iu < nu; iu++) {
        for (let iv = 0; iv < nv; iv++) {
            const n00 = gridN[iu][iv], n10 = gridN[iu + 1][iv];
            const n11 = gridN[iu + 1][iv + 1], n01 = gridN[iu][iv + 1];
            // Top (+N)
            pushTri(pos, nrm, topP[iu][iv], topP[iu + 1][iv], topP[iu + 1][iv + 1], n00, n10, n11);
            pushTri(pos, nrm, topP[iu][iv], topP[iu + 1][iv + 1], topP[iu][iv + 1], n00, n11, n01);
            // Bottom (-N, reversed winding)
            const bn00 = scale3(n00, -1), bn10 = scale3(n10, -1);
            const bn11 = scale3(n11, -1), bn01 = scale3(n01, -1);
            pushTri(pos, nrm, botP[iu][iv], botP[iu + 1][iv + 1], botP[iu + 1][iv], bn00, bn11, bn10);
            pushTri(pos, nrm, botP[iu][iv], botP[iu][iv + 1], botP[iu + 1][iv + 1], bn00, bn01, bn11);
        }
    }

    // 4 boundary skirt walls with strictly outward winding
    for (let iu = 0; iu < nu; iu++) {
        // iv = 0 edge (outward -v)
        pushTri(pos, nrm, botP[iu][0], botP[iu + 1][0], topP[iu + 1][0]);
        pushTri(pos, nrm, botP[iu][0], topP[iu + 1][0], topP[iu][0]);
        // iv = nv edge (outward +v)
        pushTri(pos, nrm, botP[iu + 1][nv], botP[iu][nv], topP[iu][nv]);
        pushTri(pos, nrm, botP[iu + 1][nv], topP[iu][nv], topP[iu + 1][nv]);
    }
    for (let iv = 0; iv < nv; iv++) {
        // iu = 0 edge (outward -u)
        pushTri(pos, nrm, botP[0][iv + 1], botP[0][iv], topP[0][iv]);
        pushTri(pos, nrm, botP[0][iv + 1], topP[0][iv], topP[0][iv + 1]);
        // iu = nu edge (outward +u)
        pushTri(pos, nrm, botP[nu][iv], botP[nu][iv + 1], topP[nu][iv + 1]);
        pushTri(pos, nrm, botP[nu][iv], topP[nu][iv + 1], topP[nu][iv]);
    }

    return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
}

/**
 * Clean Loop triangle midpoint subdivision with Loop vertex smoothing for organic/sculpted shells.
 * Welds triangle-soup vertices automatically, preserves watertight manifold topology and smooth boundaries,
 * and recomputes smooth area-weighted vertex normals.
 */
export function subdivideLoop(mesh, iterations = 1) {
    const srcP = mesh?.positions;
    if (!srcP || srcP.length < 9) {
        return { positions: new Float32Array(0), normals: new Float32Array(0) };
    }
    const iters = Math.max(0, Math.round(iterations));
    if (iters === 0) {
        return {
            positions: new Float32Array(srcP),
            normals: new Float32Array(mesh.normals ?? srcP.length),
        };
    }

    // Compute bounding diagonal for scale-invariant spatial vertex welding
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < srcP.length; i += 3) {
        const x = srcP[i], y = srcP[i + 1], z = srcP[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
    const invTol = 1 / Math.max(1e-7, diag * 1e-5);

    let verts = [];
    const weldMap = new Map();
    const getVert = (x, y, z) => {
        const key = `${Math.round(x * invTol)},${Math.round(y * invTol)},${Math.round(z * invTol)}`;
        let idx = weldMap.get(key);
        if (idx === undefined) {
            idx = verts.length;
            verts.push([x, y, z]);
            weldMap.set(key, idx);
        }
        return idx;
    };

    let faces = [];
    for (let i = 0; i + 8 < srcP.length; i += 9) {
        const a = getVert(srcP[i], srcP[i + 1], srcP[i + 2]);
        const b = getVert(srcP[i + 3], srcP[i + 4], srcP[i + 5]);
        const c = getVert(srcP[i + 6], srcP[i + 7], srcP[i + 8]);
        if (a !== b && b !== c && c !== a) faces.push([a, b, c]);
    }

    for (let iter = 0; iter < iters; iter++) {
        const nV = verts.length;
        const edges = new Map(); // "lo_hi" -> { a, b, opp: [], midIdx }
        const neighbors = Array.from({ length: nV }, () => new Set());
        const bNeighbors = Array.from({ length: nV }, () => new Set());

        const addEdge = (u, v, opp) => {
            const lo = u < v ? u : v;
            const hi = u < v ? v : u;
            const key = `${lo}_${hi}`;
            let e = edges.get(key);
            if (!e) {
                e = { a: lo, b: hi, opp: [], midIdx: -1 };
                edges.set(key, e);
            }
            e.opp.push(opp);
            neighbors[u].add(v);
            neighbors[v].add(u);
        };

        for (const [a, b, c] of faces) {
            addEdge(a, b, c);
            addEdge(b, c, a);
            addEdge(c, a, b);
        }

        // Identify boundary edges (only 1 incident face)
        for (const e of edges.values()) {
            if (e.opp.length === 1) {
                bNeighbors[e.a].add(e.b);
                bNeighbors[e.b].add(e.a);
            }
        }

        // 1. Even (original) vertex smoothing via Loop weights
        const nextVerts = new Array(nV);
        for (let i = 0; i < nV; i++) {
            const p = verts[i];
            const bn = bNeighbors[i];
            if (bn.size === 2) {
                const it = bn.values();
                const q0 = verts[it.next().value];
                const q1 = verts[it.next().value];
                nextVerts[i] = [
                    0.75 * p[0] + 0.125 * (q0[0] + q1[0]),
                    0.75 * p[1] + 0.125 * (q0[1] + q1[1]),
                    0.75 * p[2] + 0.125 * (q0[2] + q1[2]),
                ];
            } else if (bn.size > 0 || neighbors[i].size < 3) {
                nextVerts[i] = [p[0], p[1], p[2]];
            } else {
                const k = neighbors[i].size;
                const beta = k === 3
                    ? 3 / 16
                    : (1 / k) * (5 / 8 - Math.pow(3 / 8 + 0.25 * Math.cos(TAU / k), 2));
                const selfW = 1 - k * beta;
                let sx = selfW * p[0], sy = selfW * p[1], sz = selfW * p[2];
                for (const nb of neighbors[i]) {
                    const q = verts[nb];
                    sx += beta * q[0];
                    sy += beta * q[1];
                    sz += beta * q[2];
                }
                nextVerts[i] = [sx, sy, sz];
            }
        }

        // 2. Odd (edge midpoint) vertices via Loop stencil
        for (const e of edges.values()) {
            const pa = verts[e.a], pb = verts[e.b];
            e.midIdx = nextVerts.length;
            if (e.opp.length === 2) {
                const pc = verts[e.opp[0]], pd = verts[e.opp[1]];
                nextVerts.push([
                    0.375 * (pa[0] + pb[0]) + 0.125 * (pc[0] + pd[0]),
                    0.375 * (pa[1] + pb[1]) + 0.125 * (pc[1] + pd[1]),
                    0.375 * (pa[2] + pb[2]) + 0.125 * (pc[2] + pd[2]),
                ]);
            } else {
                nextVerts.push([
                    0.5 * (pa[0] + pb[0]),
                    0.5 * (pa[1] + pb[1]),
                    0.5 * (pa[2] + pb[2]),
                ]);
            }
        }

        // 3. 1-to-4 triangle refinement preserving CCW orientation
        const edgeMid = (u, v) => edges.get(u < v ? `${u}_${v}` : `${v}_${u}`).midIdx;
        const nextFaces = [];
        for (const [a, b, c] of faces) {
            const ab = edgeMid(a, b);
            const bc = edgeMid(b, c);
            const ca = edgeMid(c, a);
            nextFaces.push([a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]);
        }
        verts = nextVerts;
        faces = nextFaces;
    }

    // Recompute smooth area-weighted vertex normals
    const vNorms = Array.from({ length: verts.length }, () => [0, 0, 0]);
    for (const [a, b, c] of faces) {
        const cr = cross3(sub3(verts[b], verts[a]), sub3(verts[c], verts[a]));
        for (const idx of [a, b, c]) {
            vNorms[idx][0] += cr[0];
            vNorms[idx][1] += cr[1];
            vNorms[idx][2] += cr[2];
        }
    }
    for (let i = 0; i < vNorms.length; i++) {
        const l = Math.hypot(vNorms[i][0], vNorms[i][1], vNorms[i][2]);
        vNorms[i] = l > 1e-12 ? [vNorms[i][0] / l, vNorms[i][1] / l, vNorms[i][2] / l] : [0, 0, 1];
    }

    const pos = [], nrm = [];
    for (const [a, b, c] of faces) {
        pushTri(pos, nrm, verts[a], verts[b], verts[c], vNorms[a], vNorms[b], vNorms[c]);
    }
    return { positions: new Float32Array(pos), normals: new Float32Array(nrm) };
}

/**
 * Extracts well-distributed extreme boundary support points (`[[x, y, z], ...]`) from any B-rep mesh
 * (or array of `{ local: { positions } }` CAD parts) for valid non-degenerate Rapier convex-hull colliders
 * matching the visual geometry.
 */
export function convexHullPoints(mesh, maxPoints = 48) {
    const buffers = [];
    if (Array.isArray(mesh)) {
        for (const item of mesh) {
            const p = item?.local?.positions ?? item?.positions;
            if (p?.length) buffers.push(p);
        }
    } else if (mesh instanceof Float32Array) {
        if (mesh.length) buffers.push(mesh);
    } else if (mesh?.positions?.length) {
        buffers.push(mesh.positions);
    }
    if (!buffers.length) return [];

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const buf of buffers) {
        for (let i = 0; i + 2 < buf.length; i += 3) {
            const x = buf[i], y = buf[i + 1], z = buf[i + 2];
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
        }
    }
    if (!Number.isFinite(minX)) return [];
    const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
    const cap = Math.max(4, Math.round(maxPoints));

    // Deterministic support probe directions: 6 cardinal + 8 octant diagonals + Fibonacci sphere
    const dirs = [
        [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
    ];
    const invSqrt3 = 1 / Math.sqrt(3);
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        dirs.push([sx * invSqrt3, sy * invSqrt3, sz * invSqrt3]);
    }
    const nFib = Math.max(cap * 3, 96);
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < nFib; i++) {
        const y = 1 - (i / (nFib - 1)) * 2;
        const r = Math.sqrt(Math.max(0, 1 - y * y));
        const th = golden * i;
        dirs.push([Math.cos(th) * r, y, Math.sin(th) * r]);
    }

    const epsSq = Math.pow(Math.max(1e-6, diag * 1e-4), 2);
    const candidates = [];
    for (const [dx, dy, dz] of dirs) {
        let bestDot = -Infinity;
        let bx = 0, by = 0, bz = 0;
        let found = false;
        for (const buf of buffers) {
            for (let i = 0; i + 2 < buf.length; i += 3) {
                const x = buf[i], y = buf[i + 1], z = buf[i + 2];
                const d = x * dx + y * dy + z * dz;
                if (d > bestDot) {
                    bestDot = d;
                    bx = x; by = y; bz = z;
                    found = true;
                }
            }
        }
        if (!found) continue;
        let dup = false;
        for (let k = 0; k < candidates.length; k++) {
            const c = candidates[k];
            const d2 = (bx - c[0]) ** 2 + (by - c[1]) ** 2 + (bz - c[2]) ** 2;
            if (d2 <= epsSq) { dup = true; break; }
        }
        if (!dup) candidates.push([bx, by, bz]);
    }

    if (candidates.length <= cap) return candidates;

    // Farthest-point sampling from diameter pair for maximal spatial coverage of the convex boundary
    let bestI = 0, bestJ = 1, bestPairD2 = -1;
    for (let i = 0; i < candidates.length; i++) {
        const a = candidates[i];
        for (let j = i + 1; j < candidates.length; j++) {
            const b = candidates[j];
            const d2 = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
            if (d2 > bestPairD2) { bestPairD2 = d2; bestI = i; bestJ = j; }
        }
    }

    const chosen = [candidates[bestI], candidates[bestJ]];
    const used = new Uint8Array(candidates.length);
    used[bestI] = 1; used[bestJ] = 1;
    const minD2 = new Float64Array(candidates.length);
    for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const a = candidates[bestI], b = candidates[bestJ];
        const da = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2 + (c[2] - a[2]) ** 2;
        const db = (c[0] - b[0]) ** 2 + (c[1] - b[1]) ** 2 + (c[2] - b[2]) ** 2;
        minD2[i] = Math.min(da, db);
    }

    while (chosen.length < cap) {
        let farIdx = -1, farD2 = -1;
        for (let i = 0; i < candidates.length; i++) {
            if (!used[i] && minD2[i] > farD2) { farD2 = minD2[i]; farIdx = i; }
        }
        if (farIdx < 0) break;
        used[farIdx] = 1;
        const p = candidates[farIdx];
        chosen.push(p);
        for (let i = 0; i < candidates.length; i++) {
            if (used[i]) continue;
            const c = candidates[i];
            const d2 = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2;
            if (d2 < minD2[i]) minD2[i] = d2;
        }
    }
    return chosen;
}
