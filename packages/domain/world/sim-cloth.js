/**
 * Cloth (world/sim.js `particles`, kind `cloth`): a membrane of triangles in SI units, stepped by implicit Euler in
 * sub-steps, each solved per particle (vertex block descent, Chen et al. 2024: solvePoint), its contacts met together
 * in the particle's own metric (meetPoint). A cloth at rest rests at its fabric's own stiffness at any sub-step; the
 * sub-steps are fine enough that its motion between rests is too (CLOTH_COUPLING).
 *
 * The fabric (`cloth.fabric`, SI):
 *   density   areal density, kg/m²; each particle carries a third of its triangles' rest area
 *   stretch   tension per metre of rest width (N/m) against strain, along the two material directions [u, v]: a
 *             number (linear), a table [[strain, N/m], …] (piecewise linear through 0, the last slope beyond it) or
 *             { poly: [c1, c2, …] } (T = c1 ε + c2 ε² + …). Below zero strain the tension is the slope at zero × ε.
 *   shear     in-plane shear stiffness, N/m (per radian of the angle between u and v)
 *   bend      bending stiffness, N·m (discrete hinges, Grinspun et al. 2003)
 *   yield     { curvature (1/m) }: past it a fold sets (paper's crease, sheet metal's bend); hardening the slope past it
 *             over the elastic one (0: perfectly plastic). Absent: elastic.
 * A triangle's strain is measured in its material frame: u is the mesh's `uv` u axis (the uv of its own three corners,
 * so a seam or a repeated pole needs no split particles), else `direction` projected onto the triangle, else +x; v is
 * the normal × u. The rest state is the rest mesh (`mesh.rest`) or the mesh, scaled by
 * `rest_scale` [su, sv] along u and v: a garment smaller than what it is pulled over has rest_scale below 1.
 *
 * Forces are read from the fabric's law at the step's end, not from the solver's multipliers: each particle's
 * contact force is what holds it against its tension, gravity, loads, damping and inertia; a pin's reaction the
 * same; an edge's tension the membrane force its triangles carry along it (a constant-strain triangle's nodal forces
 * split exactly into three edge forces). Pure: typed arrays, no DOM, no network.
 */
import { convexHull } from './convex.js';
/** The fabric a cloth that states none is: plain-woven cotton's typical numbers (not the materials table's COTTON-PLAIN, which is a cited KES-FB reading). */
export const DEFAULT_FABRIC = Object.freeze({ density: 0.15, stretch: [8000, 10000], shear: 60, bend: 1e-5 });
/** Standard gravity (m/s²): a fabric's bending length is read at its weight here (buildCloth). */
const STANDARD_GRAVITY = 9.80665;
/** The most sub-steps a cloth takes in one engine step unless it says (`max_substeps`); a set held below its speed's sub-steps is `limited`. */
export const MAX_CLOTH_SUBSTEPS = 64;
/**
 * The most a sub-step's coupling κ = h² k G/m may be at the stiffest particle (k the tangent stiffness at the last
 * step's largest strain, G/m the particle's Σ A |∇F|² over its mass): the motion's bound, not the rest's. A sub-step's
 * passes move each particle by a Newton step on its own energy (solvePoint), which lowers the energy at any κ and
 * leaves a cloth at rest where it rests: the knit cap with a crown of needles rests within 0.3 % (its largest strain),
 * 0.0 % (its median) and 0.03 % (its force on the ball) of 1200 Hz at κ ≈ 20 (16 sub-steps a 240 Hz step) and at
 * κ ≈ 5100 (one), its knit nine times stiffer within 0.02 % at κ ≈ 180 to 2900 (2026-11-08). Past κ ≈ 1 two passes
 * answer a fraction of a smooth mode's force each sub-step, so the cloth moves more slowly between rests: the cap's
 * first bounce on the ball swings half as far at κ ≈ 20 as at 1200 Hz, and as far within 2 % at κ ≈ 1.4.
 */
export const CLOTH_COUPLING = 1;
/** The most edges a frame records the tension of (`forces: { edges: false }` records none). */
export const MAX_RECORDED_EDGES = 8192;
// ---- the fabric's law ---------------------------------------------------------------------------------------------
/** A tension curve's checks: a number ≥ 0, a table of rising [strain > 0, tension ≥ 0] rows, or { poly }. Returns an error or null. */
export function curveError(c) {
    if (typeof c === 'number')
        return Number.isFinite(c) && c >= 0 ? null : 'a tension stiffness is a number of N/m, 0 or more';
    if (Array.isArray(c)) {
        let e0 = 0, t0 = 0;
        for (const r of c) {
            if (!(Array.isArray(r) && r.length === 2 && Number.isFinite(r[0]) && Number.isFinite(r[1])))
                return 'a tension table is [[strain, N/m], …]';
            if (!(r[0] > e0 && r[1] >= t0))
                return 'a tension table rises: each strain above the one before (from 0), each tension at least the one before';
            e0 = r[0];
            t0 = r[1];
        }
        return c.length ? null : 'a tension table has a row';
    }
    if (c && typeof c === 'object' && Array.isArray(c.poly) && c.poly.length >= 1 && c.poly.every(Number.isFinite))
        return c.poly[0] >= 0 ? null : 'a tension polynomial starts with a slope (c1) of 0 or more';
    return 'a tension is a number (N/m), a table [[strain, N/m], …] or { poly: [c1, c2, …] }';
}
/** A curve as { T(ε) (N/m), slope(ε) (N/m, the tangent), k0 (the slope at zero) }; `tensionAt` and `slopeAt` read it in a loop. */
export function tensionCurve(c) {
    const kind = typeof c === 'number' ? 0 : Array.isArray(c) ? 1 : 2;
    const E = Float64Array.from(kind === 1 ? [0, ...c.map(r => r[0])] : [0]), Tv = Float64Array.from(kind === 1 ? [0, ...c.map(r => r[1])] : [0]);
    const P = Float64Array.from(kind === 2 ? c.poly : [kind === 0 ? c : 0]);
    const k0 = kind === 1 ? (Tv[1] - Tv[0]) / (E[1] - E[0]) : P[0];
    const curve = { kind, k0, E, Tv, P, T: null, slope: null };
    curve.T = e => tensionAt(curve, e);
    curve.slope = e => slopeAt(curve, e);
    return curve;
}
/** The tension (N/m) at strain e. */
export function tensionAt(c, e) {
    if (e <= 0 || c.kind === 0)
        return c.k0 * e;
    if (c.kind === 1) {
        const E = c.E, T = c.Tv, n = E.length;
        let k = 1;
        while (k < n - 1 && e > E[k])
            k++;
        return T[k - 1] + (T[k] - T[k - 1]) / (E[k] - E[k - 1]) * (e - E[k - 1]);
    }
    const P = c.P;
    let s = 0, x = e;
    for (let i = 0; i < P.length; i++) {
        s += P[i] * x;
        x *= e;
    }
    return s;
}
/** The tangent stiffness (N/m) at strain e. */
export function slopeAt(c, e) {
    if (e <= 0 || c.kind === 0)
        return c.k0;
    if (c.kind === 1) {
        const E = c.E, T = c.Tv, n = E.length;
        let k = 1;
        while (k < n - 1 && e > E[k])
            k++;
        return (T[k] - T[k - 1]) / (E[k] - E[k - 1]);
    }
    const P = c.P;
    let s = 0, x = 1;
    for (let i = 0; i < P.length; i++) {
        s += (i + 1) * P[i] * x;
        x *= e;
    }
    return s;
}
const isTableRow = v => v.every(r => Array.isArray(r) && r.length === 2 && typeof r[0] === 'number' && typeof r[1] === 'number');
/** `stretch` as [u, v]: one curve for both, or a pair. A table is a list of pairs, so a two-row table is one curve. */
export function stretchPair(s) {
    if (Array.isArray(s) && s.length === 2 && !isTableRow(s))
        return s;
    return [s, s];
}
// ---- counts a layout needs (pure, from the spec) -------------------------------------------------------------------
/** The triangles of a spec: a mesh's indices, or a grid's two per cell. */
export function clothTriangles(cloth) {
    if (cloth.mesh)
        return cloth.mesh.indices;
    const [nx, ny] = cloth.n, out = [];
    for (let j = 0; j + 1 < ny; j++)
        for (let i = 0; i + 1 < nx; i++) {
            const a = j * nx + i, b = a + 1, c = a + nx + 1, d = a + nx;
            out.push(a, b, c, a, c, d);
        }
    return out;
}
/** The pinned vertices of a spec, in order, and after them those held on a body (`hold`: they too move only as told). */
export function clothPins(cloth) {
    const held = (cloth.hold ?? []).flatMap(h => h.vertices);
    return [...new Set([...fixedPins(cloth), ...held])];
}
function fixedPins(cloth) {
    const pin = cloth.pin ?? (cloth.mesh ? 'none' : 'top');
    if (Array.isArray(pin))
        return [...new Set(pin)];
    if (cloth.mesh || pin === 'none')
        return [];
    const [nx, ny] = cloth.n;
    return pin === 'top' ? Array.from({ length: nx }, (_, i) => (ny - 1) * nx + i) : pin === 'corners' ? [(ny - 1) * nx, ny * nx - 1] : pin === 'edge' ? Array.from({ length: ny }, (_, j) => j * nx) : [];
}
/** The unique edges of triangles: { a, b (Int32Array), of (Int32Array, 3 per triangle: its edges ab, bc, ca) }. */
export function clothEdges(tris) {
    const key = new Map(), a = [], b = [], of = new Int32Array(tris.length);
    for (let t = 0; t < tris.length; t += 3)
        for (let k = 0; k < 3; k++) {
            const i = tris[t + k], j = tris[t + (k + 1) % 3], lo = Math.min(i, j), hi = Math.max(i, j), id = lo * 1048576 + hi;
            let e = key.get(id);
            if (e === undefined) {
                e = a.length;
                key.set(id, e);
                a.push(lo);
                b.push(hi);
            }
            of[t + k] = e;
        }
    return { a: Int32Array.from(a), b: Int32Array.from(b), of, n: a.length };
}
/** What a cloth's force record holds: the pins and, unless `forces.edges` is false, the edges. */
export function clothForceCounts(cloth) {
    const f = cloth.forces;
    if (!f)
        return null;
    const edges = f === true || f.edges !== false ? clothEdges(clothTriangles(cloth)).n : 0;
    return { pins: clothPins(cloth).length, edges };
}
// ---- building a set --------------------------------------------------------------------------------------------------
const sub3 = (P, i, j, o) => { o[0] = P[3 * i] - P[3 * j]; o[1] = P[3 * i + 1] - P[3 * j + 1]; o[2] = P[3 * i + 2] - P[3 * j + 2]; return o; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b, o) => { o[0] = a[1] * b[2] - a[2] * b[1]; o[1] = a[2] * b[0] - a[0] * b[2]; o[2] = a[0] * b[1] - a[1] * b[0]; return o; };
/**
 * Fill a cloth set: its particles (set.x, set.w), its triangles' material frames and its hinges. `add(x, y, z)` adds
 * a particle (sim-particles.js reset).
 */
export function buildCloth(set, spec, add) {
    const c = spec.cloth, fab = { ...DEFAULT_FABRIC, ...(c.fabric ?? {}) };
    let rest;
    if (c.mesh) {
        const V = c.mesh.vertices;
        for (let i = 0; i < V.length; i += 3)
            add(V[i], V[i + 1], V[i + 2]);
        rest = Float64Array.from(c.mesh.rest ?? V);
    }
    else {
        const [nx, ny] = c.n, axes = c.axes ?? 'xz', [w, hgt] = c.size;
        for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++) {
                const a = i / (nx - 1) * w, b = j / (ny - 1) * hgt;
                const d = axes === 'xy' ? [a, b, 0] : axes === 'xz' ? [a, 0, b] : [0, a, b];
                add(c.at[0] + d[0], c.at[1] + d[1], c.at[2] + d[2]);
            }
        rest = Float64Array.from(set.x.subarray(0, 3 * set.count));
    }
    const n = set.count, tris = Int32Array.from(clothTriangles(c)), nT = tris.length / 3;
    // A grid's u runs along its first size axis; a mesh's along its uv's u (six numbers a triangle, its corners in
    // `indices` order), its direction, or +x.
    const uv = c.mesh ? c.mesh.uv : null, gridDir = c.mesh ? null : ({ xy: [1, 0, 0], xz: [1, 0, 0], yz: [0, 1, 0] })[c.axes ?? 'xz'];
    const dir = c.direction ?? gridDir ?? [1, 0, 0], [su, sv] = c.rest_scale ?? [1, 1];
    const S = new Float64Array(3 * nT), T = new Float64Array(3 * nT), A = new Float64Array(nT), mass = new Float64Array(n), G = new Float64Array(n);
    const e1 = [0, 0, 0], e2 = [0, 0, 0], nn = [0, 0, 0], u = [0, 0, 0], v = [0, 0, 0];
    for (let t = 0; t < nT; t++) {
        const i0 = tris[3 * t], i1 = tris[3 * t + 1], i2 = tris[3 * t + 2];
        sub3(rest, i1, i0, e1);
        sub3(rest, i2, i0, e2);
        cross(e1, e2, nn);
        const nl = Math.hypot(nn[0], nn[1], nn[2]);
        if (nl < 1e-18)
            continue; // a degenerate triangle carries nothing
        nn[0] /= nl;
        nn[1] /= nl;
        nn[2] /= nl;
        let d = dir;
        if (uv) {
            const o = 6 * t, du1 = uv[o + 2] - uv[o], dv1 = uv[o + 3] - uv[o + 1], du2 = uv[o + 4] - uv[o], dv2 = uv[o + 5] - uv[o + 1], det = du1 * dv2 - du2 * dv1;
            if (Math.abs(det) > 1e-30)
                d = [(dv2 * e1[0] - dv1 * e2[0]) / det, (dv2 * e1[1] - dv1 * e2[1]) / det, (dv2 * e1[2] - dv1 * e2[2]) / det];
        }
        const dn = dot(d, nn);
        u[0] = d[0] - dn * nn[0];
        u[1] = d[1] - dn * nn[1];
        u[2] = d[2] - dn * nn[2];
        let ul = Math.hypot(u[0], u[1], u[2]);
        if (ul < 1e-9 * (Math.hypot(d[0], d[1], d[2]) || 1)) {
            // The direction is along the normal here (a pole): this triangle's u is its first edge.
            u[0] = e1[0];
            u[1] = e1[1];
            u[2] = e1[2];
            ul = Math.hypot(u[0], u[1], u[2]);
        }
        u[0] /= ul;
        u[1] /= ul;
        u[2] /= ul;
        cross(nn, u, v);
        const p1u = dot(e1, u) * su, p1v = dot(e1, v) * sv, p2u = dot(e2, u) * su, p2v = dot(e2, v) * sv, det = p1u * p2v - p2u * p1v;
        if (Math.abs(det) < 1e-24)
            continue;
        // F = [x1 − x0, x2 − x0] · Dm⁻¹: F_u = Σ s_k x_k, F_v = Σ t_k x_k.
        const a = p2v / det, b = -p2u / det, cc = -p1v / det, dd = p1u / det;
        S[3 * t] = -(a + cc);
        S[3 * t + 1] = a;
        S[3 * t + 2] = cc;
        T[3 * t] = -(b + dd);
        T[3 * t + 1] = b;
        T[3 * t + 2] = dd;
        A[t] = Math.abs(det) / 2;
        for (let k = 0; k < 3; k++)
            mass[tris[3 * t + k]] += fab.density * A[t] / 3;
    }
    for (let t = 0; t < nT; t++)
        for (let k = 0; k < 3; k++) {
            const i = tris[3 * t + k];
            G[i] += A[t] * (S[3 * t + k] ** 2 + T[3 * t + k] ** 2);
        }
    const pins = clothPins(c);
    for (let i = 0; i < n; i++)
        set.w[i] = mass[i] > 0 ? 1 / mass[i] : 0;
    for (const i of pins)
        set.w[i] = 0;
    let gMax = 0;
    for (let i = 0; i < n; i++)
        if (set.w[i])
            gMax = Math.max(gMax, G[i] / mass[i]);
    const [cu, cv] = stretchPair(fab.stretch).map(tensionCurve);
    // Hinges: each edge two triangles share, with the vertex opposite it in each.
    const edges = clothEdges(tris), first = new Int32Array(edges.n).fill(-1), hinge = [];
    for (let t = 0; t < nT; t++)
        for (let k = 0; k < 3; k++) {
            const e = edges.of[3 * t + k], opp = tris[3 * t + (k + 2) % 3];
            if (first[e] === -1)
                first[e] = opp;
            else if (first[e] >= 0) {
                hinge.push(first[e], opp, edges.a[e], edges.b[e]);
                first[e] = -2;
            }
        }
    // The mesh draws no fold tighter than its cells. A fabric whose bending length (B / w)^⅓ (w its weight per area,
    // Peirce 1930) is shorter than a cell would wrinkle finer than the mesh can bend, and its hinges, nearly free, fold
    // at every one: a sawtooth of creases a spacing apart where the cloth lies on a body or hangs from its edge
    // (bunker's top sheet, 50 mm cells of a shirting whose bending length is 13 mm, 2026-11-06). So its hinges bend as a
    // fabric of that weight whose bending length is one cell, w L³ (L the side of a square of a mean triangle's double
    // area), unless it states `fold: "fabric"`; `bendMesh` is the bending they carry (N·m), `bend` the fabric's.
    let areaSum = 0, areaN = 0;
    for (let t = 0; t < nT; t++)
        if (A[t] > 0) {
            areaSum += A[t];
            areaN++;
        }
    const cell = areaN ? Math.sqrt(2 * areaSum / areaN) : 0, bendMesh = c.fold === 'fabric' ? fab.bend : Math.max(fab.bend, fab.density * STANDARD_GRAVITY * cell ** 3);
    const nH = hinge.length / 4, H = Int32Array.from(hinge), H0 = new Float64Array(nH), HK = new Float64Array(nH), HD = new Float64Array(nH), grad = new Float64Array(12);
    for (let h = 0; h < nH; h++) {
        H0[h] = dihedral(rest, H, h, grad);
        const [x1, x2, x3, x4] = [H[4 * h], H[4 * h + 1], H[4 * h + 2], H[4 * h + 3]];
        const el2 = (rest[3 * x4] - rest[3 * x3]) ** 2 + (rest[3 * x4 + 1] - rest[3 * x3 + 1]) ** 2 + (rest[3 * x4 + 2] - rest[3 * x3 + 2]) ** 2;
        const area = triArea(rest, x1, x3, x4) + triArea(rest, x2, x4, x3);
        HK[h] = area > 0 ? bendMesh * 3 * el2 / area : 0;
        // The distance between the two triangles' centroids across the edge: a hinge's turn over it is a curvature.
        HD[h] = el2 > 0 ? 2 * area / (3 * Math.sqrt(el2)) : 0;
    }
    let spacing = Infinity;
    for (let e = 0; e < edges.n; e++) {
        const l = Math.sqrt((rest[3 * edges.a[e]] - rest[3 * edges.b[e]]) ** 2 + (rest[3 * edges.a[e] + 1] - rest[3 * edges.b[e] + 1]) ** 2 + (rest[3 * edges.a[e] + 2] - rest[3 * edges.b[e] + 2]) ** 2);
        if (l > 0)
            spacing = Math.min(spacing, l);
    }
    // Each particle's triangles (3 t + its corner) and hinges (4 h + its slot), for the solve per particle (solvePoint).
    const ptAt = new Int32Array(n + 1), phAt = new Int32Array(n + 1);
    for (let t = 0; t < nT; t++)
        if (A[t])
            for (let k = 0; k < 3; k++)
                ptAt[tris[3 * t + k] + 1]++;
    for (let h = 0; h < nH; h++)
        if (HK[h])
            for (let q = 0; q < 4; q++)
                phAt[H[4 * h + q] + 1]++;
    for (let i = 0; i < n; i++) {
        ptAt[i + 1] += ptAt[i];
        phAt[i + 1] += phAt[i];
    }
    const pt = new Int32Array(ptAt[n]), ph = new Int32Array(phAt[n]), ptFill = ptAt.slice(0, n), phFill = phAt.slice(0, n);
    for (let t = 0; t < nT; t++)
        if (A[t])
            for (let k = 0; k < 3; k++)
                pt[ptFill[tris[3 * t + k]]++] = 3 * t + k;
    for (let h = 0; h < nH; h++)
        if (HK[h])
            for (let q = 0; q < 4; q++)
                ph[phFill[H[4 * h + q]]++] = 4 * h + q;
    const load = new Float64Array(3 * n);
    for (const l of c.loads ?? [])
        for (const i of l.vertices)
            for (let d = 0; d < 3; d++)
                load[3 * i + d] += l.force[d];
    set.spacing = Number.isFinite(spacing) ? spacing : spec.radius;
    set.cloth = {
        nT, tris, S, T, A, mass, gMax, cu, cv, shear: fab.shear, nH, H, H0, HK, HD, edges, bend: fab.bend, bendMesh, cell,
        // A fold sets past its yield curvature (the hinge's rest turn moves, linear hardening), as a rod's bend does.
        hy: fab.yield ? new Float64Array(nH).fill(fab.yield.curvature) : null, hard: fab.hardening ?? 0, pins: Int32Array.from(pins), load,
        ptAt, pt, phAt, ph, y: new Float64Array(3 * n), vStart: new Float64Array(3 * n), cmove: new Float64Array(3 * n),
        // The forces at the last step's end (N): on each particle from what it touches, each pin's reaction, each edge's tension.
        fc: new Float64Array(3 * n), press: new Float64Array(n), touch: new Int32Array(n).fill(-2), normal: new Float64Array(3 * n),
        pinR: new Float64Array(3 * pins.length), edgeT: new Float64Array(edges.n), vPrev: new Float64Array(3 * n), fe: new Float64Array(3 * n),
        on: [], limited: false, substepsAsked: 1, strainMax: 0,
    };
    for (let i = 0; i < n; i++) {
        set.s[i] = 0;
        set.tag[i] = -2;
    }
}
function triArea(P, a, b, c) {
    const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2], vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
    return 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
}
/**
 * The dihedral angle of hinge h (x1 and x2 the vertices opposite the shared edge x3–x4), and its gradient in `g`
 * (12 numbers: ∂θ/∂x1 … ∂θ/∂x4; Bridson, Marino and Fedkiw 2003). θ is 0 when the two triangles are flat.
 */
export function dihedral(P, H, h, g) {
    const x1 = 3 * H[4 * h], x2 = 3 * H[4 * h + 1], x3 = 3 * H[4 * h + 2], x4 = 3 * H[4 * h + 3];
    const ax = P[x1] - P[x3], ay = P[x1 + 1] - P[x3 + 1], az = P[x1 + 2] - P[x3 + 2], bx = P[x1] - P[x4], by = P[x1 + 1] - P[x4 + 1], bz = P[x1 + 2] - P[x4 + 2];
    const cx = P[x2] - P[x4], cy = P[x2 + 1] - P[x4 + 1], cz = P[x2 + 2] - P[x4 + 2], dx = P[x2] - P[x3], dy = P[x2 + 1] - P[x3 + 1], dz = P[x2 + 2] - P[x3 + 2];
    const n1x = ay * bz - az * by, n1y = az * bx - ax * bz, n1z = ax * by - ay * bx, n2x = cy * dz - cz * dy, n2y = cz * dx - cx * dz, n2z = cx * dy - cy * dx;
    const ex = P[x4] - P[x3], ey = P[x4 + 1] - P[x3 + 1], ez = P[x4 + 2] - P[x3 + 2], el = Math.hypot(ex, ey, ez);
    const q1 = n1x * n1x + n1y * n1y + n1z * n1z, q2 = n2x * n2x + n2y * n2y + n2z * n2z;
    if (el < 1e-18 || q1 < 1e-36 || q2 < 1e-36) {
        g.fill(0);
        return 0;
    }
    const l1 = Math.sqrt(q1), l2 = Math.sqrt(q2), cosT = (n1x * n2x + n1y * n2y + n1z * n2z) / (l1 * l2);
    const sinT = ((n1y * n2z - n1z * n2y) * ex + (n1z * n2x - n1x * n2z) * ey + (n1x * n2y - n1y * n2x) * ez) / (l1 * l2 * el);
    const theta = Math.atan2(sinT, cosT);
    const ux = ex / el, uy = ey / el, uz = ez / el;
    const m1x = n1x / q1, m1y = n1y / q1, m1z = n1z / q1, m2x = n2x / q2, m2y = n2y / q2, m2z = n2z / q2;
    const s13 = bx * ux + by * uy + bz * uz, s23 = cx * ux + cy * uy + cz * uz, s14 = ax * ux + ay * uy + az * uz, s24 = dx * ux + dy * uy + dz * uz;
    g[0] = el * m1x; g[1] = el * m1y; g[2] = el * m1z;
    g[3] = el * m2x; g[4] = el * m2y; g[5] = el * m2z;
    g[6] = s13 * m1x + s23 * m2x; g[7] = s13 * m1y + s23 * m2y; g[8] = s13 * m1z + s23 * m2z;
    g[9] = -s14 * m1x - s24 * m2x; g[10] = -s14 * m1y - s24 * m2y; g[11] = -s14 * m1z - s24 * m2z;
    // Bridson's gradients are of the angle measured the other way round.
    return -theta;
}
// ---- colliders: the bodies a cloth names, exactly ------------------------------------------------------------------
const meshCache = new WeakMap();
/** A shape's triangles in its body frame, with a uniform grid over them: a mesh's own, a hull's or each hull piece's hull. */
export function triangleCollider(shape) {
    let m = meshCache.get(shape);
    if (m !== undefined)
        return m;
    let V = null, I = null;
    if (shape.type === 'mesh') {
        V = Float64Array.from(shape.vertices);
        I = Int32Array.from(shape.indices);
    }
    else if (shape.type === 'hull' || shape.type === 'hulls') {
        const vs = [], is = [];
        for (const piece of shape.type === 'hull' ? [shape.points] : shape.pieces) {
            const h = convexHull(piece);
            if (!h)
                continue;
            const base = vs.length / 3;
            for (const p of h.points)
                vs.push(p[0], p[1], p[2]);
            for (const f of h.faces)
                is.push(base + f[0], base + f[1], base + f[2]);
        }
        V = Float64Array.from(vs);
        I = Int32Array.from(is);
    }
    // A triangle of no area (two corners at one point, or three on a line: a kernel's tessellation of a STEP shell has
    // them) has no surface and no normal, and its closest point divides by zero: it is left out. Its edges are its
    // neighbours' edges.
    if (I && V) {
        const kept = [];
        for (let t = 0; t < I.length; t += 3) {
            const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
            const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
            const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
            if (cx * cx + cy * cy + cz * cz > 1e-12 * (ux * ux + uy * uy + uz * uz) * (vx * vx + vy * vy + vz * vz))
                kept.push(I[t], I[t + 1], I[t + 2]);
        }
        if (kept.length !== I.length)
            I = Int32Array.from(kept);
    }
    if (!V || !I.length) {
        meshCache.set(shape, null);
        return null;
    }
    m = triangleIndex(V, I);
    meshCache.set(shape, m);
    return m;
}
/** Triangles in a tree a leaf holds at most this many of. */
const LEAF = 4;
/**
 * Triangles (V, I) with their unit normals and a bounding volume hierarchy over them: { V, I, N, lo, hi, cell (the mean
 * edge), box, first, count, order, stack (the queries' own) }. A node's box is 6 numbers of `box`; a leaf (`count` > 0) holds `order[first … first + count)`, an
 * inner node's children are `first` and `first + 1`. Split at the median of the longest axis of its triangles' centres,
 * so a query's cost is the triangles near it and a short descent, whatever the triangles' sizes (a uniform grid's cells
 * were sized by the mean triangle, and a query of a few millimetres on the helmet's shells read hundreds of them).
 */
export function triangleIndex(V, I) {
    const nT = I.length / 3, N = new Float64Array(3 * nT), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const tb = new Float64Array(6 * nT), cen = new Float64Array(3 * nT);
    let edge = 0;
    for (let t = 0; t < nT; t++) {
        const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
        const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
        N[3 * t] = nx / l;
        N[3 * t + 1] = ny / l;
        N[3 * t + 2] = nz / l;
        edge += Math.hypot(ux, uy, uz) + Math.hypot(vx, vy, vz);
        for (let d = 0; d < 3; d++) {
            const q0 = V[a + d], q1 = V[b + d], q2 = V[c + d], mn = Math.min(q0, q1, q2), mx = Math.max(q0, q1, q2);
            tb[6 * t + d] = mn;
            tb[6 * t + 3 + d] = mx;
            cen[3 * t + d] = (mn + mx) / 2;
            lo[d] = Math.min(lo[d], mn);
            hi[d] = Math.max(hi[d], mx);
        }
    }
    return { V, I, N, lo, hi, cell: edge / (2 * nT || 1), ...boxTree(tb, cen, nT) };
}
/**
 * A bounding volume hierarchy over n boxes (`tb`: 6 numbers each, lo then hi; `cen`: their centres): { box, first,
 * count, order, stack }, as triangleIndex describes it.
 */
export function boxTree(tb, cen, nT) {
    // A median split leaves at least two boxes a leaf (a node of more than LEAF splits in halves): at most nT leaves.
    const cap = 2 * Math.max(1, nT) + 1, box = new Float64Array(6 * cap), first = new Int32Array(cap), count = new Int32Array(cap);
    const order = new Int32Array(nT);
    for (let t = 0; t < nT; t++)
        order[t] = t;
    let nodes = 1;
    const stack = [0, 0, nT];
    while (stack.length) {
        const end = stack.pop(), start = stack.pop(), node = stack.pop(), o = 6 * node;
        const cl = [Infinity, Infinity, Infinity], ch = [-Infinity, -Infinity, -Infinity];
        box[o] = box[o + 1] = box[o + 2] = Infinity;
        box[o + 3] = box[o + 4] = box[o + 5] = -Infinity;
        for (let k = start; k < end; k++) {
            const t = order[k];
            for (let d = 0; d < 3; d++) {
                box[o + d] = Math.min(box[o + d], tb[6 * t + d]);
                box[o + 3 + d] = Math.max(box[o + 3 + d], tb[6 * t + 3 + d]);
                cl[d] = Math.min(cl[d], cen[3 * t + d]);
                ch[d] = Math.max(ch[d], cen[3 * t + d]);
            }
        }
        if (end - start <= LEAF) {
            first[node] = start;
            count[node] = end - start;
            continue;
        }
        const axis = ch[0] - cl[0] >= ch[1] - cl[1] && ch[0] - cl[0] >= ch[2] - cl[2] ? 0 : ch[1] - cl[1] >= ch[2] - cl[2] ? 1 : 2;
        const mid = (start + end) >> 1;
        selectNth(order, cen, axis, start, end - 1, mid);
        first[node] = nodes;
        count[node] = 0;
        stack.push(nodes, start, mid, nodes + 1, mid, end);
        nodes += 2;
    }
    return { box, first, count, order, stack: new Int32Array(128) };
}
/** Put the k-th smallest of order[l … r] by centre along `axis` at k, the smaller before it and the larger after (Hoare). */
function selectNth(order, cen, axis, l, r, k) {
    while (r > l) {
        const pv = cen[3 * order[(l + r) >> 1] + axis];
        let i = l, j = r;
        while (i <= j) {
            while (cen[3 * order[i] + axis] < pv)
                i++;
            while (cen[3 * order[j] + axis] > pv)
                j--;
            if (i <= j) {
                const t = order[i];
                order[i] = order[j];
                order[j] = t;
                i++;
                j--;
            }
        }
        if (k <= j)
            r = j;
        else if (k >= i)
            l = i;
        else
            return;
    }
}
export const rot = (q, x, y, z, o) => { const tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x); o[0] = x + q[3] * tx + q[1] * tz - q[2] * ty; o[1] = y + q[3] * ty + q[2] * tx - q[0] * tz; o[2] = z + q[3] * tz + q[0] * ty - q[1] * tx; return o; };
/** A posed body's bounds in the world (its shape's local bounds turned and moved), into `out` [lo..., hi...]. */
export function bodyBounds(body, localHalf, out) {
    const { p, q } = body, c = localHalf.centre, h = localHalf.half, t = [0, 0, 0];
    out[0] = out[1] = out[2] = Infinity;
    out[3] = out[4] = out[5] = -Infinity;
    for (let k = 0; k < 8; k++) {
        rot(q, c[0] + (k & 1 ? h[0] : -h[0]), c[1] + (k & 2 ? h[1] : -h[1]), c[2] + (k & 4 ? h[2] : -h[2]), t);
        for (let d = 0; d < 3; d++) {
            out[d] = Math.min(out[d], t[d] + p[d]);
            out[3 + d] = Math.max(out[3 + d], t[d] + p[d]);
        }
    }
    return out;
}
const cp = [0, 0, 0];
/** The closest point of triangle (a, b, c) to p, into cp (Ericson, Real-Time Collision Detection 5.1.5). */
const setCp = (x, y, z) => { cp[0] = x; cp[1] = y; cp[2] = z; };
function closestOnTriangle(V, a, b, c, px, py, pz) {
    const abx = V[b] - V[a], aby = V[b + 1] - V[a + 1], abz = V[b + 2] - V[a + 2], acx = V[c] - V[a], acy = V[c + 1] - V[a + 1], acz = V[c + 2] - V[a + 2];
    const apx = px - V[a], apy = py - V[a + 1], apz = pz - V[a + 2];
    const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
    if (d1 <= 0 && d2 <= 0)
        return setCp(V[a], V[a + 1], V[a + 2]);
    const bpx = px - V[b], bpy = py - V[b + 1], bpz = pz - V[b + 2], d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    if (d3 >= 0 && d4 <= d3)
        return setCp(V[b], V[b + 1], V[b + 2]);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        // A zero-length edge (a cloth's own triangle crushed to a point, as a rod meets it) divides by zero: its end.
        const v = d1 - d3 ? d1 / (d1 - d3) : 0;
        return setCp(V[a] + v * abx, V[a + 1] + v * aby, V[a + 2] + v * abz);
    }
    const qx = px - V[c], qy = py - V[c + 1], qz = pz - V[c + 2], d5 = abx * qx + aby * qy + abz * qz, d6 = acx * qx + acy * qy + acz * qz;
    if (d6 >= 0 && d5 <= d6)
        return setCp(V[c], V[c + 1], V[c + 2]);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        const w = d2 - d6 ? d2 / (d2 - d6) : 0;
        return setCp(V[a] + w * acx, V[a + 1] + w * acy, V[a + 2] + w * acz);
    }
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        const w = (d4 - d3) + (d5 - d6) ? (d4 - d3) / ((d4 - d3) + (d5 - d6)) : 0;
        return setCp(V[b] + w * (V[c] - V[b]), V[b + 1] + w * (V[c + 1] - V[b + 1]), V[b + 2] + w * (V[c + 2] - V[b + 2]));
    }
    if (!(va + vb + vc > 0))
        return setCp(V[a], V[a + 1], V[a + 2]);
    const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
    return setCp(V[a] + abx * v + acx * w, V[a + 1] + aby * v + acy * w, V[a + 2] + abz * v + acz * w);
}
/** Push a particle (local p, from local x) out of triangle t of collider m (pushOutOfTriangles); true when it touched. */
function pushOutOfTriangle(m, t, p, x, r, nOut) {
    const { V, I, N } = m;
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2], nx = N[3 * t], ny = N[3 * t + 1], nz = N[3 * t + 2];
    // Through the triangle this sub-step: back to the side x is on.
    const sx = (x[0] - V[a]) * nx + (x[1] - V[a + 1]) * ny + (x[2] - V[a + 2]) * nz, sp = (p[0] - V[a]) * nx + (p[1] - V[a + 1]) * ny + (p[2] - V[a + 2]) * nz;
    if (sx * sp < 0) {
        const f = sx / (sx - sp), hx = x[0] + (p[0] - x[0]) * f, hy = x[1] + (p[1] - x[1]) * f, hz = x[2] + (p[2] - x[2]) * f;
        closestOnTriangle(V, a, b, c, hx, hy, hz);
        if ((cp[0] - hx) ** 2 + (cp[1] - hy) ** 2 + (cp[2] - hz) ** 2 < 1e-20) {
            const s = sx > 0 ? 1 : -1;
            p[0] = hx + s * nx * r;
            p[1] = hy + s * ny * r;
            p[2] = hz + s * nz * r;
            nOut[0] = s * nx;
            nOut[1] = s * ny;
            nOut[2] = s * nz;
            return true;
        }
    }
    // Farther than r from the triangle's plane, on the side it came from: it cannot touch the triangle.
    if (sp >= r && sx >= 0 || sp <= -r && sx <= 0)
        return false;
    closestOnTriangle(V, a, b, c, p[0], p[1], p[2]);
    const dx = p[0] - cp[0], dy = p[1] - cp[1], dz = p[2] - cp[2], d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= r * r)
        return false;
    // Out from the closest point, the way the particle is from it, unless its closest point is inside the triangle and
    // it is behind the plane from where it came (it went through this sheet): then back to the side it came from. Near
    // an edge the closest point is on the edge, and the push rounds it. (Put at r on the side it came from at an edge
    // too, a particle on top of a thin wall was thrown r sideways each time it crossed the wall's plane above the edge:
    // the exocortex beanie's points on its shells' ribs jumped 2.8 mm a step at 9 to 16 m/s, and it never slept.)
    const side = (x[0] - cp[0]) * nx + (x[1] - cp[1]) * ny + (x[2] - cp[2]) * nz, s = side > 0 ? 1 : side < 0 ? -1 : ((dx * nx + dy * ny + dz * nz) >= 0 ? 1 : -1);
    const d = Math.sqrt(d2), dn = dx * nx + dy * ny + dz * nz;
    let ux, uy, uz;
    if (d > 1e-12 && (dn * s > 0 || Math.abs(dn) < (1 - 1e-6) * d)) {
        ux = dx / d;
        uy = dy / d;
        uz = dz / d;
    }
    else {
        ux = s * nx;
        uy = s * ny;
        uz = s * nz;
    }
    p[0] = cp[0] + ux * r;
    p[1] = cp[1] + uy * r;
    p[2] = cp[2] + uz * r;
    nOut[0] = ux;
    nOut[1] = uy;
    nOut[2] = uz;
    return true;
}
/**
 * Keep a particle (local p, from local x) at least r from a triangle collider: a move through a triangle comes back
 * to the side it came from, and a particle nearer than r to a triangle is put at r from it, out from its closest point
 * (so a thin shell is two-sided, and a thin wall's edge is round). Returns false when nothing touched; else p is moved
 * and `nOut` holds the push's direction (local). Every triangle whose box meets the move's box grown by r is tried, in
 * the tree's order.
 */
export function pushOutOfTriangles(m, p, x, r, nOut) {
    const { box, first, count, order, stack } = m;
    const l0 = Math.min(p[0], x[0]) - r, l1 = Math.min(p[1], x[1]) - r, l2 = Math.min(p[2], x[2]) - r;
    const h0 = Math.max(p[0], x[0]) + r, h1 = Math.max(p[1], x[1]) + r, h2 = Math.max(p[2], x[2]) + r;
    // A move this long is not a sub-step's (a blow-up): it would read every triangle.
    if ((h0 - l0) * (h1 - l1) * (h2 - l2) > 4096 * m.cell ** 3 && Math.max(h0 - l0, h1 - l1, h2 - l2) > 16 * m.cell)
        return false;
    let touched = false, sp = 0;
    stack[sp++] = 0;
    while (sp) {
        const node = stack[--sp], o = 6 * node;
        if (box[o] > h0 || box[o + 1] > h1 || box[o + 2] > h2 || box[o + 3] < l0 || box[o + 4] < l1 || box[o + 5] < l2)
            continue;
        const c = count[node];
        if (!c) {
            stack[sp++] = first[node];
            stack[sp++] = first[node] + 1;
            continue;
        }
        for (let k = first[node]; k < first[node] + c; k++)
            if (pushOutOfTriangle(m, order[k], p, x, r, nOut))
                touched = true;
    }
    return touched;
}
/**
 * The triangles of collider m within `R` of local point c, nearest first: { t (their indices), d (their distances) }.
 * What a particle there can touch while it stays within R − r of c (pushOutOfNear).
 */
export function trianglesNear(m, c, R) {
    const { V, I, box, first, count, order, stack } = m, R2 = R * R, ts = [], ds = [];
    let sp = 0;
    stack[sp++] = 0;
    while (sp) {
        const node = stack[--sp], o = 6 * node;
        // The squared distance from c to the node's box.
        let q = 0;
        for (let d = 0; d < 3; d++) {
            const e = c[d] < box[o + d] ? box[o + d] - c[d] : c[d] > box[o + 3 + d] ? c[d] - box[o + 3 + d] : 0;
            q += e * e;
        }
        if (q > R2)
            continue;
        const n = count[node];
        if (!n) {
            stack[sp++] = first[node];
            stack[sp++] = first[node] + 1;
            continue;
        }
        for (let k = first[node]; k < first[node] + n; k++) {
            const t = order[k];
            closestOnTriangle(V, 3 * I[3 * t], 3 * I[3 * t + 1], 3 * I[3 * t + 2], c[0], c[1], c[2]);
            const d2 = (cp[0] - c[0]) ** 2 + (cp[1] - c[1]) ** 2 + (cp[2] - c[2]) ** 2;
            if (d2 > R2)
                continue;
            // Insertion by distance: a list is tens of triangles.
            const d = Math.sqrt(d2);
            let j = ts.length;
            ts.push(t);
            ds.push(d);
            while (j > 0 && ds[j - 1] > d) {
                ts[j] = ts[j - 1];
                ds[j] = ds[j - 1];
                j--;
            }
            ts[j] = t;
            ds[j] = d;
        }
    }
    return { t: Int32Array.from(ts), d: Float64Array.from(ds) };
}
/**
 * pushOutOfTriangles over a near list (trianglesNear about `at`) for a particle whose move (local x to p) stays within
 * `moved` of `at`: a triangle `d` from `at` is at least d − moved from every point of the move, so the list is read
 * nearest first and stops at the first triangle farther than r + moved. A particle at rest on a shell tries the few
 * triangles under it, not every one within the list's reach.
 */
export function pushOutOfNear(m, list, at, p, x, r, nOut, moved) {
    const { t, d } = list;
    let touched = false;
    for (let k = 0; k < t.length; k++) {
        if (d[k] - moved >= r)
            break;
        if (pushOutOfTriangle(m, t[k], p, x, r, nOut)) {
            touched = true;
            moved = Math.max(moved, Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2]));
        }
    }
    return touched;
}
/**
 * The bodies whose bounds come within `reach` of the particles [0, n) of `x` this step: { b, bi (its index in
 * `bodies`), tri (its triangle collider, or null for a primitive), bounds, near, at }. Shared by the cloth and the rod
 * kernels. `kept` (a WeakMap the set holds) keeps each particle's near list and the point it is about from step to step:
 * both are in the body's frame, so they hold while the particle stays near that point, however the body moves.
 */
export function nearBodies(bodies, x, n, reach, boxOf, kept) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++)
        for (let d = 0; d < 3; d++) {
            lo[d] = Math.min(lo[d], x[3 * i + d]);
            hi[d] = Math.max(hi[d], x[3 * i + d]);
        }
    const near = [];
    for (let bi = 0; bi < bodies.length; bi++) {
        const b = bodies[bi], t = b.shape.type, tri = t === 'mesh' || t === 'hull' || t === 'hulls' ? triangleCollider(b.shape) : null;
        const local = tri ? { centre: tri.lo.map((q, d) => (q + tri.hi[d]) / 2), half: tri.lo.map((q, d) => (tri.hi[d] - q) / 2) } : t === 'sphere' ? { centre: [0, 0, 0], half: [b.shape.r, b.shape.r, b.shape.r] } : t === 'capsule' || t === 'cylinder' ? { centre: [0, 0, 0], half: [b.shape.r, b.shape.r, b.shape.half + (t === 'capsule' ? b.shape.r : 0)] } : t === 'box' ? { centre: [0, 0, 0], half: [b.shape.hx, b.shape.hy, b.shape.hz] } : boxOf(b.shape);
        bodyBounds(b, local, bb);
        if (bb[0] > hi[0] + reach || bb[1] > hi[1] + reach || bb[2] > hi[2] + reach || bb[3] < lo[0] - reach || bb[4] < lo[1] - reach || bb[5] < lo[2] - reach)
            continue;
        // `near`: per particle, the triangles it can touch (trianglesNear, found at its first contact test), about `at`.
        let lists = null;
        if (tri) {
            lists = kept?.get(b.shape);
            if (!lists || lists.at.length !== 3 * n) {
                lists = { near: new Array(n), at: new Float64Array(3 * n) };
                kept?.set(b.shape, lists);
            }
        }
        near.push({ b, bi, tri, bounds: bb.slice(), near: lists?.near ?? null, at: lists?.at ?? null });
    }
    return near;
}
// ---- a force drag ----------------------------------------------------------------------------------------------------
/** A force drag: the grabbed particle pulled toward `target` by a spring of `stiffness` (N/m), at most `max_force` (N). */
export function solveGrab(gr, p, w, h2) {
    const i = gr.index, o = 3 * i, wi = w[i];
    if (!wi)
        return;
    const at = 1 / (gr.stiffness * h2), cap = gr.max_force * h2;
    let lx = 0, ly = 0, lz = 0;
    const L = gr.lam;
    for (let d = 0; d < 3; d++) {
        const C = p[o + d] - gr.target[d], dl = (-C - at * L[d]) / (wi + at);
        L[d] += dl;
    }
    // At most the force limit: the multiplier scaled back onto its cap.
    const m = Math.hypot(L[0], L[1], L[2]);
    if (m > cap) {
        const s = cap / m;
        lx = L[0] * s;
        ly = L[1] * s;
        lz = L[2] * s;
    }
    else {
        lx = L[0];
        ly = L[1];
        lz = L[2];
    }
    const pl = gr.applied ?? [0, 0, 0];
    p[o] += wi * (lx - pl[0]);
    p[o + 1] += wi * (ly - pl[1]);
    p[o + 2] += wi * (lz - pl[2]);
    gr.applied = [lx, ly, lz];
    L[0] = lx;
    L[1] = ly;
    L[2] = lz;
    gr.force = [lx / h2, ly / h2, lz / h2];
}
// ---- stepping --------------------------------------------------------------------------------------------------------
const tA = [0, 0, 0], tB = [0, 0, 0], tN = [0, 0, 0], lp = [0, 0, 0], lx = [0, 0, 0], hit6 = [0, 0, 0, 0, 0, 0], bb = [0, 0, 0, 0, 0, 0];
/**
 * Advance a cloth by `total` seconds. `pushOut(body, px, py, pz, r, out)` is the primitive shapes' push (sim-particles.js);
 * `boxOf(shape)` a shape's local bounds. Returns the sub-steps taken.
 */
export function stepCloth(set, total, env, pushOut, boxOf) {
    const { spec, x, v, p, w } = set, C = set.cloth, g = env.gravity ?? [0, 0, -9.81], n = set.count, r = spec.radius;
    let vmax = 1e-9;
    for (let i = 0; i < 3 * n; i += 3)
        vmax = Math.max(vmax, Math.sqrt(v[i] * v[i] + v[i + 1] * v[i + 1] + v[i + 2] * v[i + 2]));
    // Fine enough that the passes keep up with the fabric (h² k G/m ≤ CLOTH_COUPLING at the stiffest particle, k the
    // tangent stiffness at the largest strain of the last step) and that no particle moves farther than the spacing.
    const k = Math.max(slopeAt(C.cu, C.strainMax), slopeAt(C.cv, C.strainMax), C.shear, 1e-12), hStiff = Math.sqrt(CLOTH_COUPLING / (k * C.gMax || 1e-30));
    const fast = Math.ceil(total * vmax / set.spacing), want = Math.max(fast, Math.ceil(total / hStiff), 1), cap = spec.cloth.max_substeps ?? MAX_CLOTH_SUBSTEPS, sub = Math.min(cap, want), h = total / sub;
    // Passes: the set's (2), and κ^¼ at the sub-steps taken past that. Two passes at κ ≈ 1600 answer so little of a
    // paper sheet's smooth modes that a load at its edge curled it 2.7 rad (1.56 at its rule's sub-steps) and, let go,
    // it flailed for seconds; 6 passes keep it (and 16 at κ ≈ 25 000, where 8 did not). A cloth that rests on what it
    // meets needs no more than 2: the knit cap at κ ≈ 180 rests within 0.02 % of 1200 Hz at 2 (2026-11-08).
    const iters = Math.max(spec.iterations ?? 2, Math.round((k * C.gMax * (total / sub) ** 2) ** 0.25)), damp = spec.damping ?? 0, friction = spec.friction ?? 0.3, ground = spec.ground !== false;
    // limited: fewer sub-steps than its speed asks, so a point may move past what it meets in one. Fewer than its
    // stiffness asks only slows its motion between rests (CLOTH_COUPLING): where it rests, and its forces there, are
    // its fabric's.
    C.limited = fast > cap;
    C.substepsAsked = want;
    C.substeps = sub;
    // Broad phase: the bodies whose bounds come within reach of the cloth this step.
    const reach = vmax * total + 2 * r, near = nearBodies(env.bodies ?? [], x, n, reach, boxOf, set.nearKept ??= new WeakMap());
    // A body that moves (its `v` m/s and `w` rad/s, both in the world) is met where it is at each sub-step's end, so it
    // pushes the cloth at its own speed: met where it was, a step's motion entered the cloth in one sub-step (depth
    // over h). Its bounds grow by the sweep.
    const swept = [];
    for (const nb of near) {
        const b = nb.b, sv = b.v ? Math.hypot(b.v[0], b.v[1], b.v[2]) : 0, sw = b.w ? Math.hypot(b.w[0], b.w[1], b.w[2]) : 0;
        if (!(sv > 0 || sw > 0))
            continue;
        const B = nb.bounds, ext = Math.max(Math.abs(B[0] - b.p[0]), Math.abs(B[3] - b.p[0]), Math.abs(B[1] - b.p[1]), Math.abs(B[4] - b.p[1]), Math.abs(B[2] - b.p[2]), Math.abs(B[5] - b.p[2])), grow = (sv + sw * Math.sqrt(3) * ext) * total;
        for (let d = 0; d < 3; d++) {
            B[d] -= grow;
            B[d + 3] += grow;
        }
        nb.b = { ...b, p: b.p.slice(), q: b.q.slice(), sweep: true };
        swept.push({ nb, p0: b.p, q0: b.q, v: b.v ?? [0, 0, 0], w: b.w ?? [0, 0, 0] });
    }
    // The contact impulses this step, per body (accumulateContact): the force the cloth puts on each body, and what a
    // rigid solver applies to it (sim-engine.js).
    const acc = C.contact ??= { h: 0, J: null };
    const nBodies = (env.bodies ?? []).length;
    if (!acc.J || acc.J.length !== 7 * nBodies)
        acc.J = new Float64Array(7 * nBodies);
    acc.J.fill(0);
    acc.time = total;
    // The rods it names, where they are now (one way: each set steps on its own), and each particle's segments near it.
    const meets = new Set((env.bodies ?? []).map(b => b.id)), rods = (env.sets ?? []).filter(o => o.set.rod && o.set !== set).map(o => rodSegments(o.set, r, reach, x, n, w, meets));
    C.vPrev.set(v.subarray(0, 3 * n));
    if (!C.started) {
        // A cloth placed inside what it meets (a beanie drawn through the ribbons that rise off a helmet) is moved out
        // of it before its first step, as positions only: pushed out within a sub-step, a point leaves at its depth
        // over h, and that kick, four times as fast at 61 sub-steps as at 16, chose where it came to rest
        // (2026-11-08).
        C.started = true;
        PH.fill(0);
        PH[0] = PH[1] = PH[2] = 1;
        for (let i = 0; i < n; i++)
            if (w[i]) {
                const o = 3 * i;
                p[o] = x[o], p[o + 1] = x[o + 1], p[o + 2] = x[o + 2];
                meetPoint(set, i, near, rods, 0, ground, r, pushOut);
                x[o] = p[o], x[o + 1] = p[o + 1], x[o + 2] = p[o + 2];
            }
        C.touch.fill(-2);
    }
    const { load, touch, y } = C, grab = set.grab;
    for (let s = 0; s < sub; s++) {
        // y: where inertia, gravity, the loads and the damping take each point (the sub-step's target); p starts at its
        // inertia alone. A cloth at rest starts where it rests, whose energy has no slope there, so the passes leave it.
        for (let i = 0; i < n; i++) {
            const o = 3 * i;
            if (w[i] === 0) {
                p[o] = y[o] = x[o];
                p[o + 1] = y[o + 1] = x[o + 1];
                p[o + 2] = y[o + 2] = x[o + 2];
                continue;
            }
            for (let d = 0; d < 3; d++) {
                C.vStart[o + d] = v[o + d];
                p[o + d] = x[o + d] + v[o + d] * h / (1 + damp * h);
                v[o + d] = (v[o + d] + (g[d] + load[o + d] * w[i]) * h) / (1 + damp * h);
                y[o + d] = x[o + d] + v[o + d] * h;
            }
        }
        acc.h = h;
        for (const sb of swept)
            sweepTo(sb, (s + 1) * h);
        touch.fill(-2);
        C.cmove.fill(0);
        if (grab)
            grab.force = [0, 0, 0];
        // Friction holds the sub-step's slide once, in its last pass: a pass's step takes back only a part of what the
        // last pass's friction held (its neighbours resist), so held at every pass a knit on a 35° ramp slid as at μ ≈ 0.66
        // where it is 0.5 (146 mm in a second, 710 at Coulomb's; 2026-11-08).
        for (let it = 0; it < iters; it++)
            for (let i = 0; i < n; i++)
                if (w[i]) {
                    solvePoint(C, i, p, h, grab, r);
                    meetPoint(set, i, near, rods, it === iters - 1 ? friction : 0, ground, r, pushOut, h);
                }
        // Two-way: a point on a body took from it what its sub-step's balance at its end asks, m (p − y) / h² less its
        // fabric's force there (solvePoint, still), and the body takes the opposite, h times that. Read from the
        // contacts' moves instead (the point's metric times its last pass's contact move), a step held to STEP_SHARE
        // read part of the push: a membrane on a ball pressed 210 Pa where Laplace's 2T/R is 378 (2026-11-08).
        if (near.length)
            for (let i = 0; i < n; i++)
                if (w[i] && touch[i] >= 0) {
                    solvePoint(C, i, p, h, grab, r, true);
                    let b = null;
                    for (const nb of near)
                        if (nb.bi === touch[i])
                            b = nb.b;
                    if (b)
                        accumulateContact(acc, touch[i], b, p, 3 * i, h * PF[0], h * PF[1], h * PF[2], C.normal, r);
                }
        for (let i = 0; i < n; i++) {
            const o = 3 * i;
            for (let d = 0; d < 3; d++) {
                v[o + d] = (p[o + d] - x[o + d]) / h;
                x[o + d] = p[o + d];
            }
            set.age[i] += h;
            // A contact moves a point out of what it overlaps but does not launch it: its speed out along the contacts'
            // move this sub-step (every pass's, summed: cmove) is at most what it had at the sub-step's start. Pushed out
            // within a sub-step, a point leaves at its depth over h; a knit point a flex's middle had passed under, read on
            // the flex's top at the next step, left at metres a second, and the knit over flexes on a dome never slept.
            // Along the last pass's push alone, a point in a 42° wedge between two crossed flexes kept the first pass's
            // throw out of it, and cycled 60 µm every three sub-steps (1.2 m/s at 16 rod sub-steps; 2026-11-08).
            if (touch[i] !== -2 && w[i]) {
                const cm = C.cmove, N = C.normal, cl = Math.hypot(cm[o], cm[o + 1], cm[o + 2]);
                const nx = cl > 0 ? cm[o] / cl : N[o], ny = cl > 0 ? cm[o + 1] / cl : N[o + 1], nz = cl > 0 ? cm[o + 2] / cl : N[o + 2], vs = C.vStart;
                const out = v[o] * nx + v[o + 1] * ny + v[o + 2] * nz, most = Math.max(vs[o] * nx + vs[o + 1] * ny + vs[o + 2] * nz, 0);
                // At most the speed the contacts gave it (their move over h): uncapped, a knit cap sliding on a ball
                // (its contact moves turned off the normal by its metric) lost speed its contacts never gave, and its
                // crown of needle triangles flailed at 2 m/s (live-sim.test.ts; 2026-11-08).
                const cut = cl > 0 ? Math.min(out - most, cl / h) : out - most;
                if (cut > 0) {
                    v[o] -= cut * nx;
                    v[o + 1] -= cut * ny;
                    v[o + 2] -= cut * nz;
                }
            }
        }
        if (C.hy)
            foldStep(C, x, PG);
        set.t += h;
    }
    clothForces(set, g, total);
    return sub;
}
/** A swept body's pose `t` seconds into the step: moved by its velocity, turned by its angular velocity (q̇ = ½ ω q). */
function sweepTo(s, t) {
    const b = s.nb.b, { p0, q0, v, w } = s;
    for (let d = 0; d < 3; d++)
        b.p[d] = p0[d] + v[d] * t;
    const a = Math.hypot(w[0], w[1], w[2]) * t;
    if (!(a > 0))
        return;
    const k = Math.sin(a / 2) / (a / t), rx = w[0] * k, ry = w[1] * k, rz = w[2] * k, rw = Math.cos(a / 2);
    b.q[0] = rw * q0[0] + rx * q0[3] + ry * q0[2] - rz * q0[1];
    b.q[1] = rw * q0[1] - rx * q0[2] + ry * q0[3] + rz * q0[0];
    b.q[2] = rw * q0[2] + rx * q0[1] - ry * q0[0] + rz * q0[3];
    b.q[3] = rw * q0[3] - rx * q0[0] - ry * q0[1] - rz * q0[2];
}
/**
 * A rod set's segments as a cloth of radius r meets them this step, where the rod is now (one way: the rod steps on
 * its own): each edge's start, its run, d1 (across a ribbon's width) and d2 (out of its face), and a tree over their
 * bounds grown by half its width (boxTree, as a triangle collider's). Then, per particle of `x`, the edges within the
 * capsule's radius and `reach` of it, nearest first, with their distances (`at` offsets into `list` and `dist`), found
 * once a step: a contact test of an iteration reads only those, stops at the first farther than the radius and the
 * particle's move since the step began (as pushOutOfNear does), and a cloth far from every rod reads none. An edge
 * near an end held on a body the cloth does not meet (`meets`: its bodies' ids) is not met either: that end is inside
 * the body that holds it (sim-rod.js skipBodies), and the cloth passes through that body. The helmet's ribbon from tile
 * R1-03 rises 5 mm into the hub's connector, which the beanie does not meet; met there, the knit was pinned against the
 * cable inside the hub and a dozen of its points cycled at up to 3 m/s for ever. A rod's grid was built every step
 * with cells as large as the step's reach and read whole per point: 0.12 s a step for the helmet's 800 hair guides its
 * beanie never touches, 0.5 s with its 71 ribbons.
 */
export function rodSegments(rod, r, reach, x, n, w, meets) {
    const R = rod.rod, X = rod.x, nE = R.nE, hw = R.halfWidth ?? 0, rr = r + R.radius, g = hw + rr + reach;
    const A = new Float64Array(3 * nE), AB = new Float64Array(3 * nE), L2 = new Float64Array(nE), D1 = new Float64Array(3 * nE), D2 = new Float64Array(3 * nE);
    const tb = new Float64Array(6 * nE), cen = new Float64Array(3 * nE), lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], d = [0, 0, 0];
    for (let e = 0; e < nE; e++) {
        const a = 3 * R.ea[e], k = 3 * e;
        let l2 = 0;
        for (let c = 0; c < 3; c++) {
            A[k + c] = X[a + c];
            AB[k + c] = X[a + 3 + c] - X[a + c];
            l2 += AB[k + c] * AB[k + c];
        }
        L2[e] = l2;
        if (hw > 0) {
            frameAxis(R.q, 4 * e, 0, d);
            D1[k] = d[0], D1[k + 1] = d[1], D1[k + 2] = d[2];
            frameAxis(R.q, 4 * e, 1, d);
            D2[k] = d[0], D2[k + 1] = d[1], D2[k + 2] = d[2];
        }
        for (let c = 0; c < 3; c++) {
            const mn = Math.min(X[a + c], X[a + 3 + c]) - hw, mx = Math.max(X[a + c], X[a + 3 + c]) + hw;
            tb[6 * e + c] = mn;
            tb[6 * e + 3 + c] = mx;
            cen[k + c] = (mn + mx) / 2;
            lo[c] = Math.min(lo[c], mn);
            hi[c] = Math.max(hi[c], mx);
        }
    }
    const tree = boxTree(tb, cen, nE), { box, first, count, order, stack } = tree, at = new Int32Array(n + 1), list = [], dist = [];
    const S = { A, AB, L2, D1, D2, hw, rr, at, list: null, dist: null, x0: Float64Array.from(x.subarray(0, 3 * n)) }, near = [0, 0, 0];
    for (let i = 0; i < n; i++) {
        at[i] = list.length;
        const o = 3 * i;
        if (!w[i] || x[o] < lo[0] - g || x[o + 1] < lo[1] - g || x[o + 2] < lo[2] - g || x[o] > hi[0] + g || x[o + 1] > hi[1] + g || x[o + 2] > hi[2] + g)
            continue;
        let sp = 0;
        stack[sp++] = 0;
        while (sp) {
            const node = stack[--sp], b = 6 * node;
            if (box[b] > x[o] + g || box[b + 1] > x[o + 1] + g || box[b + 2] > x[o + 2] + g || box[b + 3] < x[o] - g || box[b + 4] < x[o + 1] - g || box[b + 5] < x[o + 2] - g)
                continue;
            const c = count[node];
            if (!c) {
                stack[sp++] = first[node];
                stack[sp++] = first[node] + 1;
                continue;
            }
            for (let k = first[node]; k < first[node] + c; k++) {
                const e = order[k], a = R.ea[e], ka = R.skip[a], kb = R.skip[a + 1];
                if ((ka !== null && !meets.has(ka)) || (kb !== null && !meets.has(kb)))
                    continue;
                const d = segmentGap(S, e, x, o, near);
                if (d >= rr + reach)
                    continue;
                // Insertion by distance: a list is a few edges.
                let j = list.length;
                list.push(e);
                dist.push(d);
                while (j > at[i] && dist[j - 1] > d) {
                    list[j] = list[j - 1];
                    dist[j] = dist[j - 1];
                    j--;
                }
                list[j] = e;
                dist[j] = d;
            }
        }
    }
    at[n] = list.length;
    S.list = Int32Array.from(list);
    S.dist = Float64Array.from(dist);
    return S;
}
/**
 * The nearest point to P[o..] of edge e of S (its middle line, or a ribbon's face across its width) into c; returns its
 * distance and sets S.face (whether the point is on the face, not an end or a side) and S.t.
 */
function segmentGap(S, e, P, o, c) {
    const { A, AB, L2, D1, hw } = S, q = 3 * e, l2 = L2[e];
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((P[o] - A[q]) * AB[q] + (P[o + 1] - A[q + 1]) * AB[q + 1] + (P[o + 2] - A[q + 2]) * AB[q + 2]) / l2)) : 0;
    c[0] = A[q] + AB[q] * t;
    c[1] = A[q + 1] + AB[q + 1] * t;
    c[2] = A[q + 2] + AB[q + 2] * t;
    S.face = false;
    if (hw > 0) {
        // Across the width: the nearest point of the rectangle.
        const s = (P[o] - c[0]) * D1[q] + (P[o + 1] - c[1]) * D1[q + 1] + (P[o + 2] - c[2]) * D1[q + 2], sc = s < -hw ? -hw : s > hw ? hw : s;
        c[0] += D1[q] * sc;
        c[1] += D1[q + 1] * sc;
        c[2] += D1[q + 2] * sc;
        S.face = sc === s && t > 0 && t < 1;
    }
    return Math.hypot(P[o] - c[0], P[o + 1] - c[1], P[o + 2] - c[2]);
}
/** d_axis of the quaternion at k (sim-rod.js `director`: 0 d1, 1 d2), into o. */
function frameAxis(q, k, axis, o) {
    const x = q[k], y = q[k + 1], z = q[k + 2], w = q[k + 3];
    if (axis === 0) {
        o[0] = 1 - 2 * (y * y + z * z);
        o[1] = 2 * (x * y + w * z);
        o[2] = 2 * (x * z - w * y);
    }
    else {
        o[0] = 2 * (x * y - w * z);
        o[1] = 1 - 2 * (x * x + z * z);
        o[2] = 2 * (y * z + w * x);
    }
}
/**
 * The contacts of particle i of p with the segments near it (rodSegments), into `out` (meetPoint): a round rod's
 * capsule of its radius plus r; a ribbon's face, a rectangle along the edge and its width across d1, thickened by half
 * its h plus r, with round edges. One per segment, read out to `slack` past its reach (a contact cleared by less is a
 * plane of negative depth). A point is clear of a strand where it is clear of each segment; met as its nearest segment
 * alone, a point in a ribbon's bend lost the face it was not nearest and rang between the two (0.7 m/s at 16
 * sub-steps). Over a ribbon's face the normal is ±d2, to the side the particle began the step on, so a cloth that lies
 * on a ribbon is pushed straight off it, as the shell under the ribbon pushes it, and not sideways off its middle line
 * (a ribbon met as its line, of its thinner half-width, threw the beanie at 3 m/s at every step); not the sub-step's
 * start: a point pressed between two ribbons nearer than its radius ends a sub-step inside one of them, and was pushed
 * out of it to the other side by turns (the crossing flexes under a knit, 2026-11-05). `key` tells this rod set's
 * segments from another's. Returns whether it met one.
 */
export function rodContacts(S, p, i, out, key, slack) {
    const o = 3 * i, { D2, rr, at, list, dist, x0 } = S, c = RC, reach = rr + slack;
    let met = false;
    const moved = Math.hypot(p[o] - x0[o], p[o + 1] - x0[o + 1], p[o + 2] - x0[o + 2]);
    for (let k = at[i]; k < at[i + 1]; k++) {
        // An edge d from where the particle began the step is at least d − moved from it now: none nearer is left.
        if (dist[k] - moved >= reach)
            break;
        const e = list[k], q = 3 * e, d = segmentGap(S, e, p, o, c);
        let nx, ny, nz, depth;
        if (S.face) {
            const hp = (p[o] - c[0]) * D2[q] + (p[o + 1] - c[1]) * D2[q + 1] + (p[o + 2] - c[2]) * D2[q + 2];
            const hx = (x0[o] - c[0]) * D2[q] + (x0[o + 1] - c[1]) * D2[q + 1] + (x0[o + 2] - c[2]) * D2[q + 2], side = (hx !== 0 ? hx : hp) < 0 ? -1 : 1;
            if (side * hp >= reach || side * hp <= -rr)
                continue;
            nx = side * D2[q];
            ny = side * D2[q + 1];
            nz = side * D2[q + 2];
            depth = rr - side * hp;
        }
        else {
            if (d >= reach || d < 1e-12)
                continue;
            nx = (p[o] - c[0]) / d;
            ny = (p[o + 1] - c[1]) / d;
            nz = (p[o + 2] - c[2]) / d;
            depth = rr - d;
        }
        out.put(nx, ny, nz, depth, rr, key + e);
        met ||= depth > 0;
    }
    return met;
}
const RC = [0, 0, 0];
/**
 * The solve per particle (vertex block descent; Chen, Macklin et al., "Vertex Block Descent", 2024): particle i moved by
 * one Newton step on the sub-step's energy with every other particle held, E_i = m |p − y|² / 2h² (y: where inertia,
 * gravity, its load and the damping take it) + its triangles' stretch and shear + its hinges' bending + a force drag on
 * it. The gradient is the fabric's own law (tension curves, shear, bending), as clothForces reads it; the Hessian its
 * tangent, held positive (a compressed triangle's turn and a hinge's curvature term left out). Each move lowers the
 * energy, so no stiffness makes the passes ring, and where the cloth rests the energy's slope is zero, so it rests at
 * its own stiffness at any κ: an XPBD pass moves a point to rebuild a multiplier the last sub-step had, and started
 * warm the carried multipliers are a force a sub-step late, which rang past κ ≈ 40 at two passes (2026-11-08).
 * The point's 3 × 3 Hessian is left in PH (meetPoint pushes in its metric).
 */
const PH = new Float64Array(6), PG = new Float64Array(12), PF = new Float64Array(3);
/**
 * The most a particle's step moves it in one pass, as a share of the cloth's radius. A step is a Newton step on the
 * fabric and the inertia alone; what the point meets comes after it (meetPoint). Where a knit is pulled hard over a stack
 * of flexes nearer each other than its thickness, a whole step took a point half a millimetre into the stack at every
 * pass, which contacts no position clears then threw back out: the knit over flexes crossing on a dome flailed at
 * 0.5 m/s for seconds (it rests at 1 mm/s from 0.25 s held to a tenth). A cloth at rest steps by micrometres, so its
 * rest is not changed (2026-11-08).
 */
const STEP_SHARE = 0.1;
function solvePoint(C, i, p, h, grab, reach, still = false) {
    const { tris, S, T, A, cu, cv, shear, pt, ptAt, ph, phAt, H, H0, HK, y, mass } = C, o = 3 * i, m = mass[i] / (h * h);
    let fx = m * (y[o] - p[o]), fy = m * (y[o + 1] - p[o + 1]), fz = m * (y[o + 2] - p[o + 2]);
    let hxx = m, hyy = m, hzz = m, hxy = 0, hxz = 0, hyz = 0;
    for (let e = ptAt[i]; e < ptAt[i + 1]; e++) {
        const t = (pt[e] / 3) | 0, k = pt[e] - 3 * t, i0 = 3 * tris[3 * t], i1 = 3 * tris[3 * t + 1], i2 = 3 * tris[3 * t + 2];
        const s0 = S[3 * t], s1 = S[3 * t + 1], s2 = S[3 * t + 2], t0 = T[3 * t], t1 = T[3 * t + 1], t2 = T[3 * t + 2], sk = S[3 * t + k], tk = T[3 * t + k], a = A[t];
        const ux = s0 * p[i0] + s1 * p[i1] + s2 * p[i2], uy = s0 * p[i0 + 1] + s1 * p[i1 + 1] + s2 * p[i2 + 1], uz = s0 * p[i0 + 2] + s1 * p[i1 + 2] + s2 * p[i2 + 2];
        const vx = t0 * p[i0] + t1 * p[i1] + t2 * p[i2], vy = t0 * p[i0 + 1] + t1 * p[i1 + 1] + t2 * p[i2 + 1], vz = t0 * p[i0 + 2] + t1 * p[i1 + 2] + t2 * p[i2 + 2];
        const lu = Math.sqrt(ux * ux + uy * uy + uz * uz), lv = Math.sqrt(vx * vx + vy * vy + vz * vz);
        if (!(lu > 1e-12 && lv > 1e-12))
            continue;
        const ax = ux / lu, ay = uy / lu, az = uz / lu, bx = vx / lv, by = vy / lv, bz = vz / lv, cs = ax * bx + ay * by + az * bz;
        const eu = lu - 1, ev = lv - 1, Tu = tensionAt(cu, eu), Tv = tensionAt(cv, ev), ku = slopeAt(cu, eu), kv = slopeAt(cv, ev);
        // ∂γ/∂x_k (γ the cosine between u and v), through F: s_k ∂γ/∂F_u + t_k ∂γ/∂F_v.
        const gx = sk * (bx - cs * ax) / lu + tk * (ax - cs * bx) / lv, gy = sk * (by - cs * ay) / lu + tk * (ay - cs * by) / lv, gz = sk * (bz - cs * az) / lu + tk * (az - cs * bz) / lv;
        const G = shear * a, su = a * sk * Tu, sv = a * tk * Tv;
        fx -= su * ax + sv * bx + G * cs * gx;
        fy -= su * ay + sv * by + G * cs * gy;
        fz -= su * az + sv * bz + G * cs * gz;
        // Along u: s_k² (k ûûᵀ + T/|F_u| (I − ûûᵀ)), the second while it pulls; the same along v; shear G ∇γ ∇γᵀ.
        const pu = a * sk * sk, pv = a * tk * tk, qu = pu * Math.max(Tu, 0) / lu, qv = pv * Math.max(Tv, 0) / lv, ru = pu * ku - qu, rv = pv * kv - qv;
        hxx += qu + qv + ru * ax * ax + rv * bx * bx + G * gx * gx;
        hyy += qu + qv + ru * ay * ay + rv * by * by + G * gy * gy;
        hzz += qu + qv + ru * az * az + rv * bz * bz + G * gz * gz;
        hxy += ru * ax * ay + rv * bx * by + G * gx * gy;
        hxz += ru * ax * az + rv * bx * bz + G * gx * gz;
        hyz += ru * ay * az + rv * by * bz + G * gy * gz;
    }
    for (let e = phAt[i]; e < phAt[i + 1]; e++) {
        const hh = ph[e] >> 2, q = 3 * (ph[e] & 3), K = HK[hh];
        // A hinge that does not bend (a fabric of no bending, `fold: "fabric"`) adds nothing.
        if (!K)
            continue;
        let dth = dihedral(p, H, hh, PG) - H0[hh];
        if (dth > Math.PI)
            dth -= 2 * Math.PI;
        else if (dth < -Math.PI)
            dth += 2 * Math.PI;
        const gx = PG[q], gy = PG[q + 1], gz = PG[q + 2];
        fx -= K * dth * gx;
        fy -= K * dth * gy;
        fz -= K * dth * gz;
        hxx += K * gx * gx;
        hyy += K * gy * gy;
        hzz += K * gz * gz;
        hxy += K * gx * gy;
        hxz += K * gx * gz;
        hyz += K * gy * gz;
    }
    if (grab && grab.index === i) {
        // A spring of `stiffness` toward the target, its force at most `max_force` (past it, a constant pull).
        const dx = grab.target[0] - p[o], dy = grab.target[1] - p[o + 1], dz = grab.target[2] - p[o + 2], d = Math.hypot(dx, dy, dz);
        const k = d * grab.stiffness > grab.max_force ? grab.max_force / d : grab.stiffness;
        fx += k * dx;
        fy += k * dy;
        fz += k * dz;
        hxx += k;
        hyy += k;
        hzz += k;
        grab.force = [k * dx, k * dy, k * dz];
    }
    PH[0] = hxx, PH[1] = hyy, PH[2] = hzz, PH[3] = hxy, PH[4] = hxz, PH[5] = hyz;
    PF[0] = fx, PF[1] = fy, PF[2] = fz;
    if (still)
        return;
    const c0 = hyy * hzz - hyz * hyz, c1 = hxz * hyz - hxy * hzz, c2 = hxy * hyz - hxz * hyy, det = hxx * c0 + hxy * c1 + hxz * c2;
    if (!(det > 0))
        return;
    const c4 = hxx * hzz - hxz * hxz, c5 = hxy * hxz - hxx * hyz, c8 = hxx * hyy - hxy * hxy;
    const dx = (c0 * fx + c1 * fy + c2 * fz) / det, dy = (c1 * fx + c4 * fy + c5 * fz) / det, dz = (c2 * fx + c5 * fy + c8 * fz) / det;
    // At most STEP_SHARE of the cloth's radius a pass (a step ignores what the point meets: see STEP_SHARE).
    const most = STEP_SHARE * reach, step = Math.hypot(dx, dy, dz), s = step > most ? most / step : 1;
    p[o] += dx * s;
    p[o + 1] += dy * s;
    p[o + 2] += dz * s;
}
/**
 * Particle i against what it meets (the ground, the walls, the near bodies, the rods), after its own move (solvePoint).
 * Each contact is a half-space, its normal and the depth the point must move along it, read where the point is; they
 * are met together, in the point's metric (PH): the least move from where its own step left it (p′) in that metric that
 * clears each, so a contact and the point's step agree where it rests (pushed along the normal alone, a point whose
 * Hessian couples its normal with its plane slid by the part of its step across the normal at every pass). Then the
 * contacts are read again where that move takes it, and met again from p′, until the move settles (MEET_ROUNDS): a
 * ribbon's face and the joint to its next segment, read at p′, are two planes that together push a point at a bend
 * twice as far as clearing the ribbon needs (5 m/s at 16 sub-steps). A contact read in an earlier round and not now
 * keeps its plane, so the move that cleared it does not cross back; ribbons are read a little past their reach
 * (MEET_SLACK), so a plane the move left the point on is read again where it is (read only at p′, its tilt followed the
 * size of the point's own step, and a point in a groove between two ribbons rang). Contacts that no position clears (a point
 * between two ribbons nearer each other than its diameter) leave it where their overlaps' squares sum least, which the
 * ribbons alone decide: met in turn, it ended a pass in whichever came last, and rested where the step's size left it
 * (the beanie over flexes drawn off their sockets, −18 % at 16 sub-steps; 2026-11-08). Then Coulomb's friction against
 * the whole move (`coulomb`). Marks what pushed it (set.cloth.touch) and the normal.
 */
const MAX_MEETS = 16, MEET_ROUNDS = 4;
/** A ribbon is read out to this share of its reach past it: where a move leaves a point on it, its plane is read again there. */
const MEET_SLACK = 0.3;
/** Each contact's normal, depth and the part of its depth that is the cloth's and the surface's half thickness (`rr`). */
const MEETS = {
    n: 0, N: new Float64Array(3 * MAX_MEETS), D: new Float64Array(MAX_MEETS), R: new Float64Array(MAX_MEETS), key: new Float64Array(MAX_MEETS), fresh: new Uint8Array(MAX_MEETS),
    /** A contact read now, by its key (the bodies' push, a rod's segment): one read in an earlier round of this meet is read again. */
    put(nx, ny, nz, d, rr, key) {
        let j = 0;
        while (j < this.n && this.key[j] !== key)
            j++;
        if (j === MAX_MEETS || (j < this.n && this.fresh[j] && this.D[j] >= d))
            return;
        if (j === this.n)
            this.n++;
        this.N[3 * j] = nx, this.N[3 * j + 1] = ny, this.N[3 * j + 2] = nz, this.D[j] = d, this.R[j] = rr, this.key[j] = key, this.fresh[j] = 1;
    },
};
/**
 * Where several contacts are met together, each is a row of stiffness K times the point's metric (its largest
 * diagonal): a reach MEET_STIFF, a rod's core (its centre MEET_CORE of its reach off the ribbon's middle) MEET_CORE_K
 * times a reach, a body MEET_BODY times a reach. A body then yields a thousandth of an overlap to a reach, and a core
 * a thirtieth. Stiffer, they lose digits: a body at 10⁸ times the metric shook the knit cap on its ball at 3 cm/s, at
 * 10¹⁰ at 1 m/s (2026-11-08).
 */
const MEET_STIFF = 1e3, MEET_CORE = 0.05, MEET_CORE_K = 30, MEET_BODY = 1e3;
/** Where a ribbon's row faces a body's (−n · n_body) it starts to give way, and where it has given way (meetMove). */
const PINCH = [0.9, 0.97];
const MP = [0, 0, 0], MV = [0, 0, 0], MA = new Uint8Array(2 * MAX_MEETS), MW = new Float64Array(2 * MAX_MEETS);
/** meetMove's scratch: the active rows, H⁻¹ n per row, d then λ, and the Cholesky factor of Nᵀ H⁻¹ N + K⁻¹. */
const MAX_ACTIVE = 2 * MAX_MEETS, MJ = new Int32Array(MAX_ACTIVE), MU = new Float64Array(3 * MAX_ACTIVE), MB = new Float64Array(MAX_ACTIVE), MG = new Float64Array(MAX_ACTIVE * MAX_ACTIVE);
function meetPoint(set, i, near, rods, friction, ground, r, pushOut, h) {
    const { p, x } = set, C = set.cloth, o = 3 * i, M = MEETS;
    MP[0] = p[o], MP[1] = p[o + 1], MP[2] = p[o + 2];
    let t = -2, mx = 0, my = 0, mz = 0, nx = 0, ny = 0, nz = 0;
    M.n = 0;
    for (let round = 0; round < MEET_ROUNDS; round++) {
        // The contacts where the point is now (p′ + m), as depths of the move from p′: d + n · m. One read in an
        // earlier round and not now keeps its plane: the move that cleared it must not cross back.
        const zx = p[o], zy = p[o + 1], zz = p[o + 2];
        M.fresh.fill(0, 0, M.n);
        const b = collideParticle(set.spec, p, x, i, near, 0, ground, r, pushOut, C.normal);
        if (b !== -2) {
            const dx = p[o] - zx, dy = p[o + 1] - zy, dz = p[o + 2] - zz, d = Math.hypot(dx, dy, dz);
            if (d > 0)
                M.put(dx / d, dy / d, dz / d, d, r, -1);
            p[o] = zx, p[o + 1] = zy, p[o + 2] = zz;
            t = b;
            nx = C.normal[o], ny = C.normal[o + 1], nz = C.normal[o + 2];
        }
        let rodMet = false;
        for (let k = 0; k < rods.length; k++)
            rodMet = rodContacts(rods[k], p, i, M, (k + 1) * 1048576, rods[k].rr * MEET_SLACK) || rodMet;
        if (rodMet && t === -2)
            t = -4;
        if (!M.n)
            break;
        for (let j = 0; j < M.n; j++)
            if (M.fresh[j])
                M.D[j] += M.N[3 * j] * mx + M.N[3 * j + 1] * my + M.N[3 * j + 2] * mz;
        const met = meetMove(M, MV), step = Math.hypot(MV[0] - mx, MV[1] - my, MV[2] - mz);
        mx = MV[0], my = MV[1], mz = MV[2];
        p[o] = MP[0] + mx, p[o + 1] = MP[1] + my, p[o + 2] = MP[2] + mz;
        if (!met || step <= 1e-3 * r)
            break;
    }
    if (t === -2)
        return;
    C.touch[i] = t;
    C.cmove[o] += mx, C.cmove[o + 1] += my, C.cmove[o + 2] += mz;
    // The contacts' force on the point is H m (one plane: along its normal), and its press the move along that force.
    // Friction holds against that press: against the whole move, which the point's metric turns off the normal and
    // lengthens, a knit on a 35° ramp held where it slides (146 mm in a second, 710 mm at Coulomb's).
    const fx = PH[0] * mx + PH[3] * my + PH[4] * mz, fy = PH[3] * mx + PH[1] * my + PH[5] * mz, fz = PH[4] * mx + PH[5] * my + PH[2] * mz, f = Math.hypot(fx, fy, fz);
    if (!(f > 0))
        return;
    const ux = fx / f, uy = fy / f, uz = fz / f, d = ux * mx + uy * my + uz * mz;
    // The pressure's normal: a body's own where it met one, else the contacts' force's.
    if (t >= -1)
        C.normal[o] = nx, C.normal[o + 1] = ny, C.normal[o + 2] = nz;
    else
        C.normal[o] = ux, C.normal[o + 1] = uy, C.normal[o + 2] = uz;
    let b = null;
    if (t >= 0)
        for (const nb of near)
            if (nb.bi === t)
                b = nb.b;
    if (friction && d > 0) {
        if (b?.sweep) {
            // A moving surface: the slide is measured against the surface's own move at the contact this sub-step.
            const cx = p[o] - nx * r - b.p[0], cy = p[o + 1] - ny * r - b.p[1], cz = p[o + 2] - nz * r - b.p[2], v = b.v ?? Z3, w = b.w ?? Z3;
            coulomb(p, x, o, ux, uy, uz, d, friction, (v[0] + w[1] * cz - w[2] * cy) * h, (v[1] + w[2] * cx - w[0] * cz) * h, (v[2] + w[0] * cy - w[1] * cx) * h);
        }
        else
            coulomb(p, x, o, ux, uy, uz, d, friction);
    }
}
/** The least move in the point's metric (PH) that meets the contacts M, into out; returns whether any is met. */
function meetMove(M, out) {
    const [hxx, hyy, hzz, hxy, hxz, hyz] = PH, n = M.n;
    let deep = 0;
    for (let j = 1; j < n; j++)
        if (M.D[j] > M.D[deep])
            deep = j;
    const most = M.D[deep];
    out[0] = out[1] = out[2] = 0;
    if (!(most > 0))
        return false;
    // min ½ mᵀHm + ½ Σ_active K_j (d_j − n_j · m)², each K far stiffer than H (their limit). Row j < n is contact j's
    // reach; row n + j a rod's core, the centre MEET_CORE of its reach off the ribbon's middle. A body is never entered,
    // a ribbon's middle is not crossed, and a ribbon's reach gives way first (MEET_BODY, MEET_CORE): a point the knit
    // took under a ribbon lying nearer its shell than the cloth's thickness was pushed by each in turn, 2 mm a step for
    // ever, where the old order (the rods last) kept it in the ribbon's reach; a point pushed across a ribbon's middle by
    // its neighbours was pushed back 2 mm from the other side at the next step. The active set starts with the deepest
    // row of the strongest kind and takes the deepest left of the strongest kind each round, and lets go of any it
    // clears: all at once, two nearly parallel planes of different depths were met as equalities and threw a point
    // started inside a ribbon 33 mm in one sub-step.
    // Solved through its dual, m = H⁻¹ N λ with (Nᵀ H⁻¹ N + K⁻¹) λ = d over the active rows, so an active row's depth
    // left is λ_j / K_j exactly and the row is let go when its λ pulls. Solved as (H + Σ K n nᵀ) m = Σ K d n, a body's
    // row (10⁶ times the metric) lost its digits: one row alone read −0.4 nm deep where it is +0.07 nm, was let go, and
    // the set cycled between the head and a flex lifted over it for all its rounds, so the move a point under a flex's
    // edge took flipped by 50 µm from sub-step to sub-step (0.37 m/s at 43 sub-steps, the knit over flexes crossing on a
    // dome; 2026-11-08).
    const K = MEET_STIFF * Math.max(hxx, hyy, hzz);
    const kind = j => j < n ? (M.key[j] < 0 ? 2 : 0) : (M.key[j - n] < 0 ? -1 : 1);
    const depth = j => j < n ? M.D[j] : M.D[j - n] - (1 - MEET_CORE) * M.R[j - n];
    const weight = [K, K * MEET_CORE_K, K * MEET_BODY];
    // H⁻¹ (PH is the point's metric: positive, its diagonal at least m/h²).
    const c0 = hyy * hzz - hyz * hyz, c1 = hxz * hyz - hxy * hzz, c2 = hxy * hyz - hxz * hyy, det = hxx * c0 + hxy * c1 + hxz * c2;
    if (!(det > 0))
        return false;
    const ixx = c0 / det, ixy = c1 / det, ixz = c2 / det, iyy = (hxx * hzz - hxz * hxz) / det, iyz = (hxy * hxz - hxx * hyz) / det, izz = (hxx * hyy - hxy * hxy) / det;
    // A ribbon's row nearly opposite a body's (a pinch: a point between the body and a flex lying on it, nearer each
    // other than the cloth's thickness) gives way to it, smoothly with the angle: its weight falls from whole at
    // 25.8° from opposite (−n · n_body = PINCH[0]) to nothing at 14.1° (PINCH[1]). At its whole weight the least move
    // used any direction in which the two planes part: a knit point pinched between the head and a flex 2.5° from
    // opposite was slid 174 µm sideways to gain 0.35 µm, by turns from pass to pass (2.1 m/s at 12 rod sub-steps a step;
    // 2026-11-08). Weakened at every angle facing a body (as (1 − o)²), the knit slid under flexes everywhere (8 m/s).
    for (let j = 0; j < 2 * n; j++) {
        const k = kind(j);
        if (k < 0)
            continue;
        let w = weight[k];
        if (k < 2) {
            const c = j < n ? j : j - n;
            let o = 0;
            for (let b = 0; b < n; b++)
                if (M.key[b] < 0)
                    o = Math.max(o, -(M.N[3 * c] * M.N[3 * b] + M.N[3 * c + 1] * M.N[3 * b + 1] + M.N[3 * c + 2] * M.N[3 * b + 2]));
            w *= o <= PINCH[0] ? 1 : o >= PINCH[1] ? 1e-9 : ((PINCH[1] - o) / (PINCH[1] - PINCH[0])) ** 2;
        }
        MW[j] = w;
    }
    MA.fill(0, 0, 2 * n);
    let first = deep;
    for (let j = 0; j < n; j++)
        if (kind(j) === 2 && M.D[j] > 0 && (kind(first) !== 2 || M.D[j] > M.D[first]))
            first = j;
    MA[first] = 1;
    for (let round = 0; round < 16; round++) {
        let na = 0;
        for (let j = 0; j < 2 * n; j++)
            if (MA[j]) {
                const c = j < n ? j : j - n, nx = M.N[3 * c], ny = M.N[3 * c + 1], nz = M.N[3 * c + 2], q = 3 * na;
                MJ[na] = j;
                MU[q] = ixx * nx + ixy * ny + ixz * nz, MU[q + 1] = ixy * nx + iyy * ny + iyz * nz, MU[q + 2] = ixz * nx + iyz * ny + izz * nz;
                MB[na++] = depth(j);
            }
        // G = Nᵀ H⁻¹ N + K⁻¹ (symmetric positive), by Cholesky in place; λ into MB.
        for (let a = 0; a < na; a++) {
            const ca = MJ[a] < n ? MJ[a] : MJ[a] - n;
            for (let b = 0; b <= a; b++) {
                const q = 3 * b;
                let g = M.N[3 * ca] * MU[q] + M.N[3 * ca + 1] * MU[q + 1] + M.N[3 * ca + 2] * MU[q + 2];
                if (a === b)
                    g += 1 / MW[MJ[a]];
                for (let k = 0; k < b; k++)
                    g -= MG[a * MAX_ACTIVE + k] * MG[b * MAX_ACTIVE + k];
                MG[a * MAX_ACTIVE + b] = a === b ? Math.sqrt(Math.max(g, 1e-300)) : g / MG[b * MAX_ACTIVE + b];
            }
        }
        for (let a = 0; a < na; a++) {
            let s = MB[a];
            for (let k = 0; k < a; k++)
                s -= MG[a * MAX_ACTIVE + k] * MB[k];
            MB[a] = s / MG[a * MAX_ACTIVE + a];
        }
        for (let a = na - 1; a >= 0; a--) {
            let s = MB[a];
            for (let k = a + 1; k < na; k++)
                s -= MG[k * MAX_ACTIVE + a] * MB[k];
            MB[a] = s / MG[a * MAX_ACTIVE + a];
        }
        out[0] = out[1] = out[2] = 0;
        for (let a = 0; a < na; a++)
            out[0] += MB[a] * MU[3 * a], out[1] += MB[a] * MU[3 * a + 1], out[2] += MB[a] * MU[3 * a + 2];
        // An active row whose λ pulls is let go, and the move solved again without it; an inactive one left deeper than
        // a thousandth of the deepest contact is not met yet. (A threshold that let go of a weaker row left deep was a
        // switch, and the point jumped across it: 0.47 m/s at 8 rod sub-steps, 2026-11-08.)
        let dropped = false;
        for (let a = 0; a < na; a++)
            if (MB[a] < 0)
                MA[MJ[a]] = 0, dropped = true;
        let add = -1, addKind = -1, worst = 0;
        for (let j = 0; j < 2 * n; j++) {
            const k = kind(j);
            if (k < 0 || MA[j])
                continue;
            const c = j < n ? j : j - n, left = depth(j) - (M.N[3 * c] * out[0] + M.N[3 * c + 1] * out[1] + M.N[3 * c + 2] * out[2]);
            if (left > 1e-3 * most && (k > addKind || (k === addKind && left > worst)))
                add = j, addKind = k, worst = left;
        }
        if (add < 0 && !dropped)
            break;
        if (add >= 0)
            MA[add] = 1;
    }
    // A move past twice the deepest contact is a plane the others nearly repeat, or two nearly opposite planes nearer
    // each other than the cloth's thickness: the first row alone (a body's where one is met, else the deepest), so a
    // body is still not entered. A knit point under a flex lying on the head, the two 2.5° from opposite and 93 µm short
    // of its thickness, was slid 1.3 mm sideways toward where they part, and pushed along the deepest (the flex's reach)
    // it went into the head: 1.4 m/s at 12 rod sub-steps a step (2026-11-08).
    if (!(Math.hypot(out[0], out[1], out[2]) <= 2 * most)) {
        const d = M.D[first];
        out[0] = M.N[3 * first] * d, out[1] = M.N[3 * first + 1] * d, out[2] = M.N[3 * first + 2] * d;
    }
    return true;
}
/**
 * Plasticity of the folds after a sub-step: a hinge whose turn from its rest, over the distance between its triangles'
 * centroids, passes its yield curvature moves its rest turn toward its turn now, keeping an elastic part of the yield
 * grown by h × the excess (a crease in paper, a bend in sheet metal).
 */
function foldStep(C, x, grad) {
    const { H, H0, HD, hy, hard } = C;
    for (let h = 0; h < C.nH; h++) {
        if (!HD[h])
            continue;
        let dth = dihedral(x, H, h, grad) - H0[h];
        if (dth > Math.PI)
            dth -= 2 * Math.PI;
        else if (dth < -Math.PI)
            dth += 2 * Math.PI;
        const k = Math.abs(dth) / HD[h];
        if (k <= hy[h])
            continue;
        const f = k - hy[h];
        H0[h] += Math.sign(dth) * f * (1 - hard) * HD[h];
        hy[h] += hard * f;
    }
}
/**
 * One particle i (p its position this iteration, x where it was) against the ground, the walls of `spec.bounds` and
 * the near bodies, each on its real surface, with friction. `nrm` takes the push's normal. Returns what pushed it: a
 * body's index, -1 the ground or a wall, -2 nothing. Shared by the cloth and the rod kernels.
 */
const iq = [0, 0, 0, 1], atI = [0, 0, 0], Z3 = [0, 0, 0];
/** A particle's near list holds the triangles within this many radii of the point it is about (collideParticle). */
const NEAR_R = 1.5;
export function collideParticle(spec, p, x, i, near, friction, ground, r, pushOut, nrm) {
    const o = 3 * i;
    let touched = -2;
    if (ground && p[o + 2] < r) {
        const depth = r - p[o + 2];
        p[o + 2] = r;
        touched = -1;
        nrm[o] = 0; nrm[o + 1] = 0; nrm[o + 2] = 1;
        if (friction)
            coulomb(p, x, o, 0, 0, 1, depth, friction);
    }
    if (spec.bounds) {
        const [lo, hi] = spec.bounds;
        for (let d = 0; d < 3; d++) {
            if (p[o + d] < lo[d] + r) {
                p[o + d] = lo[d] + r;
                touched = -1;
                nrm[o] = 0; nrm[o + 1] = 0; nrm[o + 2] = 0; nrm[o + d] = 1;
            }
            else if (p[o + d] > hi[d] - r) {
                p[o + d] = hi[d] - r;
                touched = -1;
                nrm[o] = 0; nrm[o + 1] = 0; nrm[o + 2] = 0; nrm[o + d] = -1;
            }
        }
    }
    for (const nb of near) {
        const { b, bi, tri, bounds } = nb;
        if (p[o] < bounds[0] - r || p[o + 1] < bounds[1] - r || p[o + 2] < bounds[2] - r || p[o] > bounds[3] + r || p[o + 1] > bounds[4] + r || p[o + 2] > bounds[5] + r)
            if (x[o] < bounds[0] - r || x[o + 1] < bounds[1] - r || x[o + 2] < bounds[2] - r || x[o] > bounds[3] + r || x[o + 1] > bounds[4] + r || x[o + 2] > bounds[5] + r)
                continue;
        let moved = false;
        if (tri) {
            iq[0] = -b.q[0];
            iq[1] = -b.q[1];
            iq[2] = -b.q[2];
            iq[3] = b.q[3];
            rot(iq, p[o] - b.p[0], p[o + 1] - b.p[1], p[o + 2] - b.p[2], lp);
            rot(iq, x[o] - b.p[0], x[o + 1] - b.p[1], x[o + 2] - b.p[2], lx);
            // The triangles within NEAR_R r of a point it was at, while its move stays within (NEAR_R − 1) r of there;
            // one that moves farther finds them again about where it is, and one that moves farther in one sub-step
            // reads the tree along its move.
            let list = nb.near[i], away = Infinity;
            const A = nb.at;
            if (list !== undefined)
                away = Math.max(Math.hypot(lp[0] - A[o], lp[1] - A[o + 1], lp[2] - A[o + 2]), Math.hypot(lx[0] - A[o], lx[1] - A[o + 1], lx[2] - A[o + 2]));
            const keep = (NEAR_R - 1) * r;
            if (away > keep) {
                away = Math.hypot(lp[0] - lx[0], lp[1] - lx[1], lp[2] - lx[2]);
                if (away <= keep) {
                    list = nb.near[i] = trianglesNear(tri, lx, NEAR_R * r);
                    A[o] = lx[0];
                    A[o + 1] = lx[1];
                    A[o + 2] = lx[2];
                }
                else
                    list = null;
            }
            atI[0] = A[o];
            atI[1] = A[o + 1];
            atI[2] = A[o + 2];
            if (list ? pushOutOfNear(tri, list, atI, lp, lx, r, tN, away) : pushOutOfTriangles(tri, lp, lx, r, tN)) {
                rot(b.q, lp[0], lp[1], lp[2], tA);
                rot(b.q, tN[0], tN[1], tN[2], tB);
                hit6[0] = tA[0] + b.p[0];
                hit6[1] = tA[1] + b.p[1];
                hit6[2] = tA[2] + b.p[2];
                hit6[3] = tB[0];
                hit6[4] = tB[1];
                hit6[5] = tB[2];
                moved = true;
            }
        }
        else
            moved = pushOut(b, p[o], p[o + 1], p[o + 2], r, hit6);
        if (!moved)
            continue;
        // How far the push moved it along its normal: what friction holds against.
        const depth = (hit6[0] - p[o]) * hit6[3] + (hit6[1] - p[o + 1]) * hit6[4] + (hit6[2] - p[o + 2]) * hit6[5];
        p[o] = hit6[0];
        p[o + 1] = hit6[1];
        p[o + 2] = hit6[2];
        touched = bi;
        nrm[o] = hit6[3];
        nrm[o + 1] = hit6[4];
        nrm[o + 2] = hit6[5];
        if (friction)
            coulomb(p, x, o, hit6[3], hit6[4], hit6[5], depth, friction);
    }
    return touched;
}
/**
 * One contact's impulse on body bi (j, world) into `acc` (the cloth's contact impulses this step, per body: { h, J }),
 * at the contact point (particle o less r along its normal `nrm`), so its moment about the body's origin is
 * (c − b.p) × j. J holds per body [jx jy jz, mx my mz, the normal impulse the particle took].
 */
function accumulateContact(acc, bi, b, p, o, jx, jy, jz, nrm, r) {
    const nx = nrm[o], ny = nrm[o + 1], nz = nrm[o + 2];
    const cx = p[o] - nx * r - b.p[0], cy = p[o + 1] - ny * r - b.p[1], cz = p[o + 2] - nz * r - b.p[2], J = acc.J, q = 7 * bi;
    J[q] += jx;
    J[q + 1] += jy;
    J[q + 2] += jz;
    J[q + 3] += cy * jz - cz * jy;
    J[q + 4] += cz * jx - cx * jz;
    J[q + 5] += cx * jy - cy * jx;
    J[q + 6] -= jx * nx + jy * ny + jz * nz;
}
/**
 * Coulomb friction on a particle a contact pushed `depth` along the unit normal n (Macklin et al. 2014, Unified Particle
 * Physics, eq. 24): its slide this sub-step (from x, across n) is undone when it is within μ × depth (it sticks), else
 * shortened by μ × depth. A pull along a surface weaker than μ times the press holds it still, as a knit pulled over a
 * shell holds; a fraction of each slide taken away instead let every point under a sideways pull creep for ever.
 */
export function coulomb(p, x, o, nx, ny, nz, depth, mu, ux = 0, uy = 0, uz = 0) {
    const dx = p[o] - x[o] - ux, dy = p[o + 1] - x[o + 1] - uy, dz = p[o + 2] - x[o + 2] - uz, dn = dx * nx + dy * ny + dz * nz;
    const tx = dx - dn * nx, ty = dy - dn * ny, tz = dz - dn * nz, t = Math.sqrt(tx * tx + ty * ty + tz * tz), hold = mu * Math.max(depth, 0);
    if (!(t > 0))
        return;
    const f = t <= hold ? 1 : hold / t;
    p[o] -= tx * f;
    p[o + 1] -= ty * f;
    p[o + 2] -= tz * f;
}
/**
 * The forces at the step's end, from the fabric's law at the particles' positions: each triangle's membrane force and
 * each hinge's bending force on its particles, and from them each particle's contact force (what its supports give it:
 * m a − the fabric's force − gravity − its load − its damping), each pin's reaction and each edge's tension. Per body,
 * the net force the cloth exerts on it is not the law's: it is what the contacts gave it (accumulateContact), the
 * force a rigid solver applies to it, so the record and the body's reaction are one number.
 */
export function clothForces(set, g, dt) {
    const { x, v, spec } = set, C = set.cloth, n = set.count, fe = C.fe, damp = spec.damping ?? 0;
    const { tris, S, T, A, edges, edgeT, H, H0, HK, mass } = C;
    fe.fill(0);
    edgeT.fill(0);
    const area = new Float64Array(n), ea = [0, 0, 0], eb = [0, 0, 0], f0 = [0, 0, 0], f1 = [0, 0, 0];
    let strainMax = 0;
    for (let t = 0; t < C.nT; t++) {
        if (!A[t])
            continue;
        const ix = [3 * tris[3 * t], 3 * tris[3 * t + 1], 3 * tris[3 * t + 2]], s = [S[3 * t], S[3 * t + 1], S[3 * t + 2]], tt = [T[3 * t], T[3 * t + 1], T[3 * t + 2]];
        const Fu = [0, 0, 0], Fv = [0, 0, 0];
        for (let q = 0; q < 3; q++)
            for (let d = 0; d < 3; d++) {
                Fu[d] += s[q] * x[ix[q] + d];
                Fv[d] += tt[q] * x[ix[q] + d];
            }
        const lu = Math.hypot(...Fu) || 1e-30, lv = Math.hypot(...Fv) || 1e-30, eu = lu - 1, ev = lv - 1, cs = dot(Fu, Fv) / (lu * lv);
        strainMax = Math.max(strainMax, eu, ev);
        // E = A (W_u(ε_u) + W_v(ε_v) + ½ G γ²), γ ≈ cos of the angle between u and v: the force on k is −∂E/∂x_k.
        const Tu = tensionAt(C.cu, eu), Tv = tensionAt(C.cv, ev), Gs = C.shear * cs;
        const nodal = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
        for (let q = 0; q < 3; q++)
            for (let d = 0; d < 3; d++) {
                const gu = (Fv[d] / lv - cs * Fu[d] / lu) / lu, gv = (Fu[d] / lu - cs * Fv[d] / lv) / lv;
                const f = -A[t] * (Tu * s[q] * Fu[d] / lu + Tv * tt[q] * Fv[d] / lv + Gs * (s[q] * gu + tt[q] * gv));
                nodal[q][d] = f;
                fe[ix[q] + d] += f;
            }
        // Split the triangle's nodal forces into tensions along its three edges (positive pulls its ends together).
        const i0 = ix[0] / 3, i1 = ix[1] / 3, i2 = ix[2] / 3;
        sub3(x, i1, i0, ea);
        sub3(x, i2, i0, eb);
        const la = Math.hypot(...ea), lb = Math.hypot(...eb);
        const cr = cross(ea, eb, [0, 0, 0]), at = 0.5 * Math.hypot(...cr);
        area[i0] += at / 3;
        area[i1] += at / 3;
        area[i2] += at / 3;
        if (la > 1e-15 && lb > 1e-15) {
            for (let d = 0; d < 3; d++) {
                ea[d] /= la;
                eb[d] /= lb;
                f0[d] = nodal[0][d];
                f1[d] = nodal[1][d];
            }
            const c = dot(ea, eb), det = 1 - c * c;
            if (det > 1e-12) {
                const pa = dot(f0, ea), pb = dot(f0, eb), t01 = (pa - c * pb) / det, t02 = (pb - c * pa) / det;
                const e12 = sub3(x, i2, i1, [0, 0, 0]), l12 = Math.hypot(...e12) || 1;
                const t12 = ((f1[0] + t01 * ea[0]) * e12[0] + (f1[1] + t01 * ea[1]) * e12[1] + (f1[2] + t01 * ea[2]) * e12[2]) / l12;
                edgeT[edges.of[3 * t]] += t01;
                edgeT[edges.of[3 * t + 1]] += t12;
                edgeT[edges.of[3 * t + 2]] += t02;
            }
        }
    }
    C.strainMax = strainMax;
    const grad = new Float64Array(12);
    for (let h = 0; h < C.nH; h++) {
        if (!HK[h])
            continue;
        let dth = dihedral(x, H, h, grad) - H0[h];
        if (dth > Math.PI)
            dth -= 2 * Math.PI;
        else if (dth < -Math.PI)
            dth += 2 * Math.PI;
        for (let q = 0; q < 4; q++)
            for (let d = 0; d < 3; d++)
                fe[3 * H[4 * h + q] + d] -= HK[h] * dth * grad[3 * q + d];
    }
    const pinOf = new Map(Array.from(C.pins, (i, k) => [i, k]));
    const on = C.on = [];
    for (let i = 0; i < n; i++) {
        const o = 3 * i, m = mass[i], R = [0, 0, 0];
        for (let d = 0; d < 3; d++) {
            const a = dt > 0 ? (v[o + d] - C.vPrev[o + d]) / dt : 0;
            R[d] = m * a - fe[o + d] - m * g[d] - C.load[o + d] + damp * m * v[o + d];
        }
        const k = pinOf.get(i);
        if (k !== undefined) {
            C.pinR[3 * k] = R[0];
            C.pinR[3 * k + 1] = R[1];
            C.pinR[3 * k + 2] = R[2];
            C.fc[o] = C.fc[o + 1] = C.fc[o + 2] = 0;
            set.s[i] = 0;
            set.tag[i] = -2;
            continue;
        }
        const b = C.touch[i];
        if (b === -2) {
            C.fc[o] = C.fc[o + 1] = C.fc[o + 2] = 0;
            set.s[i] = 0;
            set.tag[i] = -2;
            continue;
        }
        C.fc[o] = R[0];
        C.fc[o + 1] = R[1];
        C.fc[o + 2] = R[2];
        const fn = R[0] * C.normal[o] + R[1] * C.normal[o + 1] + R[2] * C.normal[o + 2];
        set.s[i] = area[i] > 0 ? fn / area[i] : 0;
        set.tag[i] = b;
        if (b >= 0)
            (on[b] ??= { fx: 0, fy: 0, fz: 0, press: 0, area: 0, tx: 0, ty: 0, tz: 0 }).area += area[i];
    }
    // Per body, what the cloth's contacts gave it this step (accumulateContact) over the step: the force a rigid solver
    // applies, so the record is the body's reaction; its moment about the body's origin; the normal force it pressed with.
    const J = C.contact?.J;
    if (J && dt > 0)
        for (let b = 0; 7 * b < J.length; b++) {
            const q = 7 * b;
            if (!on[b] && !J[q] && !J[q + 1] && !J[q + 2] && !J[q + 6])
                continue;
            const e = on[b] ??= { fx: 0, fy: 0, fz: 0, press: 0, area: 0, tx: 0, ty: 0, tz: 0 };
            e.fx = J[q] / dt;
            e.fy = J[q + 1] / dt;
            e.fz = J[q + 2] / dt;
            e.tx = J[q + 3] / dt;
            e.ty = J[q + 4] / dt;
            e.tz = J[q + 5] / dt;
            e.press = J[q + 6] / dt;
        }
    C.press = set.s;
}
/** The cloth's force record into `out` at the layout's place (world/sim.js simLayout `cloths`). */
export function writeClothForces(set, out, L) {
    const C = set.cloth;
    let o = L.at;
    for (let b = 0; b < L.bodies.length; b++) {
        const e = C.on[b];
        out[o++] = e ? e.fx : 0;
        out[o++] = e ? e.fy : 0;
        out[o++] = e ? e.fz : 0;
        out[o++] = e ? e.press : 0;
        out[o++] = e ? e.area : 0;
    }
    for (let k = 0; k < L.pins; k++) {
        out[o++] = C.pinR[3 * k];
        out[o++] = C.pinR[3 * k + 1];
        out[o++] = C.pinR[3 * k + 2];
    }
    for (let q = 0; q < L.slots; q++) {
        const i = L.pick ? L.pick[q] : q * L.every;
        out[o++] = C.fc[3 * i] ?? 0;
        out[o++] = C.fc[3 * i + 1] ?? 0;
        out[o++] = C.fc[3 * i + 2] ?? 0;
    }
    for (let e = 0; e < L.edges; e++)
        out[o++] = C.edgeT[e];
}
/** The net force the cloth exerts on each body it names, with the normal force it presses with (N) over the area it touches (m²). */
export function clothTotals(set) {
    const ids = set.spec.collide ?? [];
    return ids.map((id, b) => ({ id, ...(set.cloth.on[b] ?? { fx: 0, fy: 0, fz: 0, press: 0, area: 0 }) }));
}
