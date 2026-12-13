/**
 * Manufacturability checks (DFM): can this process make this part (docs/formats.md § manufacturability checks;
 * docs/research/manufacturability.md). Pure: no DOM, no network, no files.
 *
 * Every check is a plain function of the part's geometry, the process limits a device definition declares
 * (`process.<print|mill|laser|sheet>`) and, for a setup, its tools. Each returns findings of one shape:
 *
 *   { check, status: 'pass' | 'fail' | 'unknown', value, limit, unit, where: [{ part, body?, faces?, at? }], message }
 *
 * and a check set returns `{ process, part, findings, verdict, limits }`. A check that could not run (a limit the
 * device does not declare, a mesh that is not closed) is `unknown`, never `pass`. A threshold comes from the limits
 * it is given, never from a constant here: the limits name their source in the definition.
 *
 * Geometry is a body's tessellation as the 3D kernel sends it (`positions`, `indices`, and `faceGroups`: the span of
 * each B-rep face in `indices`), so a finding names the faces the editor paints. The part's Z is the build (or the
 * spindle) axis.
 */

const EPS = 1e-6;
const WELD = 1e-4;

// ── vectors ───────────────────────────────────────────────────────────────────────────────────────────────────────
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const round3 = v => v.map(x => Math.round(x * 1000) / 1000);
const r3 = x => Math.round(x * 1000) / 1000;

// ── the mesh ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A body's tessellation → the indexed, welded mesh the checks walk. The kernel tessellates each B-rep face on its
 * own, so the faces' copies of a shared vertex are welded here (within 1e-4 mm) to find which triangles touch.
 * `body`: { part?, body?, positions, indices, faceGroups? }.
 */
export function meshOf(body) {
    const pos = body.positions, idx = body.indices;
    if (!pos || !idx || idx.length % 3 !== 0)
        throw Error('a body is { positions, indices }: 3 numbers per vertex and 3 indices per triangle');
    const key = new Map(), P = [], weld = new Int32Array(pos.length / 3);
    for (let i = 0; i < pos.length / 3; i++) {
        const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
        const k = `${Math.round(x / WELD)},${Math.round(y / WELD)},${Math.round(z / WELD)}`;
        let w = key.get(k);
        if (w === undefined) {
            w = P.length;
            key.set(k, w);
            P.push([x, y, z]);
        }
        weld[i] = w;
    }
    const nT = idx.length / 3, T = new Int32Array(idx.length), face = new Int32Array(nT).fill(-1);
    for (let i = 0; i < idx.length; i++)
        T[i] = weld[idx[i]];
    (body.faceGroups ?? []).forEach((g, f) => {
        for (let i = g.start; i < g.start + g.count; i += 3)
            face[i / 3] = f;
    });
    const N = [], A = new Float64Array(nT), C = [];
    for (let t = 0; t < nT; t++) {
        const a = P[T[3 * t]], b = P[T[3 * t + 1]], c = P[T[3 * t + 2]];
        const n = cross(sub(b, a), sub(c, a)), l = len(n);
        A[t] = l / 2;
        N.push(l > 0 ? [n[0] / l, n[1] / l, n[2] / l] : [0, 0, 0]);
        C.push([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]);
    }
    // Each undirected edge → the triangles on it, and the directed count (a closed, oriented surface uses every edge
    // once in each direction).
    const edges = new Map();
    for (let t = 0; t < nT; t++)
        for (let e = 0; e < 3; e++) {
            const u = T[3 * t + e], v = T[3 * t + (e + 1) % 3];
            if (u === v)
                continue;
            const k = u < v ? `${u}_${v}` : `${v}_${u}`;
            let rec = edges.get(k);
            if (!rec)
                edges.set(k, rec = { u: Math.min(u, v), v: Math.max(u, v), tris: [], forward: 0 });
            rec.tris.push(t);
            if (u < v)
                rec.forward++;
        }
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const p of P)
        for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], p[i]);
            max[i] = Math.max(max[i], p[i]);
        }
    return { part: body.part ?? null, body: body.body ?? body.id ?? null, P, T, face, N, A, C, edges, nT, bounds: { min, max }, hasFaces: !!body.faceGroups?.length };
}

/** The faces (B-rep face indices) of a set of triangles, sorted; empty when the mesh carries no face groups. */
const facesOf = (m, tris) => [...new Set(tris.map(t => m.face[t]).filter(f => f >= 0))].sort((a, b) => a - b);
const placeOf = (m, tris, at) => ({ ...(m.part ? { part: m.part } : {}), ...(m.body ? { body: m.body } : {}), ...(m.hasFaces ? { faces: facesOf(m, tris) } : {}), at: round3(at) });

/** Connected components of the triangles `keep` selects, joined across shared edges. */
function regions(m, keep) {
    const seen = new Uint8Array(m.nT), out = [];
    const nbr = Array.from({ length: m.nT }, () => []);
    for (const e of m.edges.values())
        if (e.tris.length === 2) {
            nbr[e.tris[0]].push(e.tris[1]);
            nbr[e.tris[1]].push(e.tris[0]);
        }
    for (let t = 0; t < m.nT; t++) {
        if (seen[t] || !keep(t))
            continue;
        const comp = [], stack = [t];
        seen[t] = 1;
        while (stack.length) {
            const s = stack.pop();
            comp.push(s);
            for (const n of nbr[s])
                if (!seen[n] && keep(n)) {
                    seen[n] = 1;
                    stack.push(n);
                }
        }
        out.push(comp);
    }
    return out;
}

function regionStats(m, tris) {
    let area = 0;
    const c = [0, 0, 0], min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const t of tris) {
        area += m.A[t];
        for (let i = 0; i < 3; i++)
            c[i] += m.C[t][i] * m.A[t];
        for (let k = 0; k < 3; k++) {
            const p = m.P[m.T[3 * t + k]];
            for (let i = 0; i < 3; i++) {
                min[i] = Math.min(min[i], p[i]);
                max[i] = Math.max(max[i], p[i]);
            }
        }
    }
    return { area, at: area > 0 ? c.map(x => x / area) : m.C[tris[0]], min, max };
}

// ── rays: a bounding-volume tree over the triangles ───────────────────────────────────────────────────────────────

function bvhOf(m) {
    if (m.bvh)
        return m.bvh;
    const box = t => {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let k = 0; k < 3; k++) {
            const p = m.P[m.T[3 * t + k]];
            for (let i = 0; i < 3; i++) {
                lo[i] = Math.min(lo[i], p[i]);
                hi[i] = Math.max(hi[i], p[i]);
            }
        }
        return [lo, hi];
    };
    const boxes = Array.from({ length: m.nT }, (_, t) => box(t));
    const build = tris => {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const t of tris)
            for (let i = 0; i < 3; i++) {
                lo[i] = Math.min(lo[i], boxes[t][0][i]);
                hi[i] = Math.max(hi[i], boxes[t][1][i]);
            }
        if (tris.length <= 6)
            return { lo, hi, tris };
        const ext = sub(hi, lo), ax = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
        const sorted = [...tris].sort((a, b) => m.C[a][ax] - m.C[b][ax]), half = sorted.length >> 1;
        return { lo, hi, a: build(sorted.slice(0, half)), b: build(sorted.slice(half)) };
    };
    return m.bvh = build(Array.from({ length: m.nT }, (_, t) => t));
}

const hitsBox = (o, inv, lo, hi, best) => {
    let t0 = 0, t1 = best;
    for (let i = 0; i < 3; i++) {
        let a = (lo[i] - o[i]) * inv[i], b = (hi[i] - o[i]) * inv[i];
        if (a > b)
            [a, b] = [b, a];
        t0 = Math.max(t0, a);
        t1 = Math.min(t1, b);
        if (t0 > t1 + EPS)
            return false;
    }
    return true;
};

/** The nearest hit of the ray o + s·d (s > minS) on the mesh → { s, t } or null (Möller–Trumbore). */
export function rayHit(m, o, d, minS = 1e-5, skip = -1) {
    const inv = d.map(x => (Math.abs(x) < 1e-12 ? 1e12 : 1 / x));
    let best = Infinity, tri = -1;
    const stack = [bvhOf(m)];
    while (stack.length) {
        const n = stack.pop();
        if (!hitsBox(o, inv, n.lo, n.hi, best))
            continue;
        if (!n.tris) {
            stack.push(n.a, n.b);
            continue;
        }
        for (const t of n.tris) {
            if (t === skip)
                continue;
            const a = m.P[m.T[3 * t]], b = m.P[m.T[3 * t + 1]], c = m.P[m.T[3 * t + 2]];
            const e1 = sub(b, a), e2 = sub(c, a), p = cross(d, e2), det = dot(e1, p);
            if (Math.abs(det) < 1e-14)
                continue;
            const f = 1 / det, s0 = sub(o, a), u = f * dot(s0, p);
            if (u < -1e-9 || u > 1 + 1e-9)
                continue;
            const q = cross(s0, e1), v = f * dot(d, q);
            if (v < -1e-9 || u + v > 1 + 1e-9)
                continue;
            const s = f * dot(e2, q);
            if (s > minS && s < best) {
                best = s;
                tri = t;
            }
        }
    }
    return tri < 0 ? null : { s: best, t: tri };
}

// ── shared measurements ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether the surface is closed and oriented: every edge has exactly two triangles, one in each direction. The
 * open and the over-shared edges are listed (a mesh that is not closed has no inside, so no thickness).
 */
export function closedness(m) {
    const open = [], shared = [];
    for (const e of m.edges.values()) {
        if (e.tris.length === 1)
            open.push(e);
        else if (e.tris.length > 2 || e.forward !== 1)
            shared.push(e);
    }
    return { closed: !open.length && !shared.length, open, shared };
}

/**
 * The local thickness of the part at each triangle: the distance from its centre, straight in (against its normal),
 * to the first surface met. Long meshes are sampled (the largest triangles first, then evenly).
 */
export function thicknesses(m, maxSamples = 20000) {
    const all = Array.from({ length: m.nT }, (_, t) => t).filter(t => m.A[t] > 1e-9);
    const step = Math.max(1, Math.ceil(all.length / maxSamples));
    const out = [];
    for (let i = 0; i < all.length; i += step) {
        const t = all[i], n = m.N[t];
        const d = [-n[0], -n[1], -n[2]];
        const hit = rayHit(m, m.C[t], d, 1e-5, t);
        out.push({ t, mm: hit ? hit.s : Infinity });
    }
    return out;
}

/**
 * The concave corners whose axis is the Z axis (the corners an end mill leaves round): sharp concave edges along Z,
 * and B-rep faces that are concave cylinders about a Z axis, with their radius and centre (a circle fitted to the
 * face's vertices in XY). → [{ radius, cx?, cy?, tris, at, zMin, zMax }]
 */
export function verticalConcaveCorners(m, { sharpDeg = 20 } = {}) {
    const out = [], cylFaces = new Set();
    // Curved faces (a fillet): every normal horizontal, a circle through the vertices, normals toward its centre.
    if (m.hasFaces) {
        const byFace = new Map();
        for (let t = 0; t < m.nT; t++)
            if (m.face[t] >= 0)
                (byFace.get(m.face[t]) ?? byFace.set(m.face[t], []).get(m.face[t])).push(t);
        for (const [f, tris] of byFace) {
            if (!tris.every(t => Math.abs(m.N[t][2]) < 0.05))
                continue;
            const nx = tris.map(t => Math.atan2(m.N[t][1], m.N[t][0]));
            const span = Math.max(...nx.map(a => Math.max(...nx.map(b => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))))));
            if (span < 0.1)
                continue;
            const pts = [...new Set(tris.flatMap(t => [m.T[3 * t], m.T[3 * t + 1], m.T[3 * t + 2]]))].map(i => m.P[i]);
            const fit = circleFit(pts);
            if (!fit || fit.rms > Math.max(0.02, fit.r * 0.05))
                continue;
            const inward = tris.reduce((s, t) => s + (m.N[t][0] * (fit.cx - m.C[t][0]) + m.N[t][1] * (fit.cy - m.C[t][1])), 0);
            cylFaces.add(f);
            if (inward > 0) {
                const st = regionStats(m, tris);
                out.push({ radius: fit.r, cx: fit.cx, cy: fit.cy, tris, at: st.at, zMin: st.min[2], zMax: st.max[2] });
            }
        }
    }
    // Sharp edges: two triangles of different faces meeting along Z with a concave turn.
    const cosSharp = Math.cos(sharpDeg * Math.PI / 180);
    for (const e of m.edges.values()) {
        if (e.tris.length !== 2)
            continue;
        const [a, b] = e.tris;
        if (m.hasFaces && (m.face[a] === m.face[b] || cylFaces.has(m.face[a]) || cylFaces.has(m.face[b])))
            continue;
        const pu = m.P[e.u], pv = m.P[e.v], dir = sub(pv, pu), l = len(dir);
        if (l < EPS || Math.abs(dir[2]) / l < 0.99)
            continue;
        if (dot(m.N[a], m.N[b]) > cosSharp)
            continue;
        // Concave: the far vertex of b stands on the outer side of a's plane.
        const far = [0, 1, 2].map(k => m.T[3 * b + k]).find(i => i !== e.u && i !== e.v);
        if (far === undefined || dot(sub(m.P[far], pu), m.N[a]) <= 1e-6)
            continue;
        out.push({ radius: 0, tris: [a, b], at: [(pu[0] + pv[0]) / 2, (pu[1] + pv[1]) / 2, (pu[2] + pv[2]) / 2], zMin: Math.min(pu[2], pv[2]), zMax: Math.max(pu[2], pv[2]) });
    }
    return out;
}

/** A least-squares circle through points in XY (Kåsa) → { cx, cy, r, rms } or null. */
function circleFit(pts) {
    if (pts.length < 3)
        return null;
    let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
    for (const [x, y] of pts) {
        const z = x * x + y * y;
        sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z;
    }
    const n = pts.length;
    // Solve [sxx sxy sx; sxy syy sy; sx sy n] [a b c]ᵀ = [sxz syz sz]ᵀ, circle x²+y² = a x + b y + c.
    const M = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], v = [sxz, syz, sz];
    const det3 = A => A[0][0] * (A[1][1] * A[2][2] - A[1][2] * A[2][1]) - A[0][1] * (A[1][0] * A[2][2] - A[1][2] * A[2][0]) + A[0][2] * (A[1][0] * A[2][1] - A[1][1] * A[2][0]);
    const D = det3(M);
    if (Math.abs(D) < 1e-12)
        return null;
    const col = (i) => M.map((row, r) => row.map((x, c) => (c === i ? v[r] : x)));
    const a = det3(col(0)) / D, b = det3(col(1)) / D, c = det3(col(2)) / D;
    const cx = a / 2, cy = b / 2, r = Math.sqrt(c + cx * cx + cy * cy);
    if (!Number.isFinite(r))
        return null;
    const rms = Math.sqrt(pts.reduce((s, [x, y]) => s + (Math.hypot(x - cx, y - cy) - r) ** 2, 0) / n);
    return { cx, cy, r, rms };
}

// ── findings ──────────────────────────────────────────────────────────────────────────────────────────────────────

const finding = (check, status, value, limit, unit, where, message) => ({ check, status, value: value === null || value === undefined ? null : Number.isFinite(value) ? r3(value) : value, limit: limit ?? null, unit, where, message });

/** fail when any finding fails, else unknown when any is unknown, else pass. */
export function verdictOf(findings) {
    return findings.some(f => f.status === 'fail') ? 'fail' : findings.some(f => f.status === 'unknown') ? 'unknown' : 'pass';
}

/** What each process's answer says it does not catch, so a `pass` is a bounded claim. */
export const DFM_LIMITS = {
    print: [
        'a mesh is judged, not the B-rep: a closed mesh from an open B-rep face is not caught',
        'overhangs and bridges are judged at the given resolution, not on the machine\'s path',
        'min_wall_mm measures the mesh\'s local thickness, not every cross-section',
        'a wall thinner than the resin grid\'s cell can hide a hollow: print.drain is unknown, not pass, when the part has one',
        'a limit the limits do not declare leaves its check unknown, never pass',
    ],
    mill: [
        'the setups given are the only ones judged; a shape another setup could reach still fails',
        'inside corners are judged by the largest tool given, not by the shop\'s real tool list',
        'a mesh is judged, not the B-rep: a closed mesh from an open B-rep face is not caught',
        'a limit the limits do not declare leaves its check unknown, never pass',
    ],
    laser: ['the cuts are judged as their polylines; a material the limits do not name is not caught'],
    sheet: ['the bends are judged as their lines and the given material data, not on a press brake'],
};
const set = (process, part, findings) => ({ process, part: part ?? null, findings, verdict: verdictOf(findings), limits: DFM_LIMITS[process] });
const num = x => typeof x === 'number' && Number.isFinite(x);
const need = (limits, key) => (num(limits?.[key]) ? limits[key] : null);

function bodiesOf(input) {
    const list = input.bodies ?? [input];
    return list.map(b => meshOf({ part: input.part, ...b }));
}

function extentFinding(check, ms, box, what) {
    const min = [0, 1, 2].map(i => Math.min(...ms.map(m => m.bounds.min[i])));
    const max = [0, 1, 2].map(i => Math.max(...ms.map(m => m.bounds.max[i])));
    const size = sub(max, min);
    if (!Array.isArray(box) || box.length !== 3 || !box.every(num))
        return finding(check, 'unknown', null, null, 'mm', [], `the device declares no ${what}`);
    const over = [0, 1, 2].map(i => size[i] - box[i]);
    const worst = over.indexOf(Math.max(...over));
    const fits = over.every(o => o <= 1e-6);
    return finding(check, fits ? 'pass' : 'fail', size[worst], box[worst], 'mm', fits ? [] : [{ ...(ms[0].part ? { part: ms[0].part } : {}), at: round3(max) }],
        fits ? `the part (${round3(size).join(' × ')} mm) fits the ${what} (${box.join(' × ')} mm)` : `the part is ${r3(size[worst])} mm along ${'XYZ'[worst]}; the ${what} is ${box[worst]} mm`);
}

function closedFinding(check, ms) {
    const where = [], counts = { open: 0, shared: 0 };
    for (const m of ms) {
        const c = closedness(m);
        counts.open += c.open.length;
        counts.shared += c.shared.length;
        for (const e of [...c.open, ...c.shared].slice(0, 20))
            where.push({ ...placeOf(m, e.tris, m.P[e.u]), message: c.open.includes(e) ? 'an open edge: the surface is not closed' : 'an over-shared or flipped edge: the surface is not closed' });
    }
    const bad = counts.open + counts.shared;
    return finding(check, bad ? 'fail' : 'pass', bad, 0, 'edges', where,
        bad ? `the surface is not closed: ${counts.open} open and ${counts.shared} over-shared or flipped edges; a slicer or CAM engine guesses the inside` : 'the surface is closed and oriented');
}

/**
 * The thinnest wall the mesh samples (mm), or null when a body's surface is not closed (a surface with no inside has
 * no thickness). The same `thicknesses` reading `print.wall` judges, so the two checks name one number.
 */
export function thinnestWall(ms) {
    let min = Infinity;
    for (const m of ms) {
        if (!closedness(m).closed)
            return null;
        for (const s of thicknesses(m))
            min = Math.min(min, s.mm);
    }
    return Number.isFinite(min) ? min : null;
}

function wallFinding(check, ms, limit, source) {
    if (!num(limit))
        return finding(check, 'unknown', null, null, 'mm', [], 'the device declares no minimum wall (min_wall_mm)');
    let min = Infinity;
    const where = [];
    for (const m of ms) {
        if (!closedness(m).closed)
            return finding(check, 'unknown', null, limit, 'mm', [], 'the surface is not closed, so it has no thickness');
        const samples = thicknesses(m);
        // A tessellation's coordinates are float32 (the kernel's, and the fixtures'): a wall between two faces at 175 mm
        // from the origin measures up to 2 of their ulps off (6e-6 mm), so a wall at the limit is held to the limit
        // within that, wherever the part lies, not within 1e-6 mm, which only holds near the origin.
        const reach = m.P.reduce((r, p) => Math.max(r, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2])), 0);
        const thin = samples.filter(s => s.mm < limit - Math.max(1e-6, reach * 2 ** -22));
        for (const s of samples)
            min = Math.min(min, s.mm);
        // One place per face (or per connected thin region without faces), at its thinnest sample.
        const groups = new Map();
        for (const s of thin) {
            const k = m.hasFaces ? m.face[s.t] : 0;
            const g = groups.get(k);
            if (!g || s.mm < g.mm)
                groups.set(k, s);
        }
        for (const s of groups.values())
            where.push({ ...placeOf(m, m.hasFaces ? thin.filter(x => m.face[x.t] === m.face[s.t]).map(x => x.t) : thin.map(x => x.t), m.C[s.t]), mm: r3(s.mm), message: `a wall ${r3(s.mm)} mm thick, thinner than ${limit} mm${source ? `; limit: ${source}` : ''}` });
    }
    return finding(check, where.length ? 'fail' : 'pass', min, limit, 'mm', where,
        where.length ? `${where.length} place(s) thinner than ${limit} mm (thinnest ${r3(min)} mm)${source ? `; limit: ${source}` : ''}` : `every wall is at least ${limit} mm (thinnest ${r3(min)} mm)`);
}

// ── printing: FDM and resin ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Printability on an FDM or a resin (SLA, MSLA) printer. `input`: { part, bodies: [{ body, positions, indices, faceGroups? }] } in the build
 * frame (Z up, the lowest point on the bed). `limits`: the device's `process.print` with the slicing profile's
 * values:
 *
 *   build_mm [x, y, z]       the build volume
 *   overhang_deg             the slope from horizontal under which a face gets support (the slicer's threshold)
 *   extrusion_width_mm       one line; an overhang no wider than one line is printed as a lip
 *   min_wall_mm              the thinnest wall that prints with strength
 *   max_bridge_mm            the longest bridge measured on this unit (absent: a bridge is `unknown`)
 *   min_hole_mm              the smallest vertical hole that prints open (absent: a part with a vertical hole is `unknown`)
 *   technology               "sla" for a resin printer (absent: FDM)
 *   min_drain_hole_mm        resin: the smallest drain hole that lets resin out of a hollow
 *
 * Checks: print.build-volume, print.mesh, print.overhang, print.bridge (FDM), print.wall, print.hole, and on a resin
 * printer print.drain and print.cup (`resinFindings`). On a resin printer a bridge needs supports as an overhang does.
 */
export function printChecks(input, limits = {}) {
    const ms = bodiesOf(input);
    const findings = [extentFinding('print.build-volume', ms, limits.build_mm, 'build volume'), closedFinding('print.mesh', ms)];
    const deg = need(limits, 'overhang_deg'), width = need(limits, 'extrusion_width_mm') ?? 0;
    if (deg === null) {
        findings.push(finding('print.overhang', 'unknown', null, null, 'deg', [], 'no overhang threshold: the slicing profile names one (overhang_deg)'));
        findings.push(finding('print.bridge', 'unknown', null, null, 'mm', [], 'no overhang threshold, so no bridges are found'));
    }
    else {
        const regions = downwardRegions(ms, deg, width);
        const sla = limits.technology === 'sla';
        // A resin part hangs from the plate and peels from the vat: whatever faces the vat flat is held by supports.
        const overhangs = sla ? [...regions.overhangs, ...regions.bridges.map(b => ({ area: b.area, where: b.where, what: `${r3(b.area)} mm² held at both ends, ${r3(b.span)} mm across` }))] : regions.overhangs;
        const bridges = sla ? [] : regions.bridges;
        const area = overhangs.reduce((s, r) => s + r.area, 0);
        findings.push(finding('print.overhang', overhangs.length ? 'fail' : 'pass', area, 0, 'mm2', overhangs.map(r => ({ ...r.where, message: `a downward region flatter than ${deg}° from horizontal needs support: ${r.what}` })),
            overhangs.length ? `${overhangs.length} downward region(s) flatter than ${deg}° from horizontal need support (${r3(area)} mm²): ${overhangs.map(r => r.what).join('; ')}` : `no face is flatter than ${deg}° from horizontal above the bed`));
        const span = Math.max(0, ...bridges.map(b => b.span)), maxBridge = need(limits, 'max_bridge_mm');
        if (!sla)
            findings.push(!bridges.length ? finding('print.bridge', 'pass', 0, maxBridge, 'mm', [], 'no bridges')
            : maxBridge === null ? finding('print.bridge', 'unknown', span, null, 'mm', bridges.map(b => b.where), `${bridges.length} bridge(s), the longest ${r3(span)} mm; this unit has no measured bridge length (max_bridge_mm)`)
                : finding('print.bridge', span > maxBridge ? 'fail' : 'pass', span, maxBridge, 'mm', bridges.filter(b => b.span > maxBridge).map(b => ({ ...b.where, message: `a bridge of ${r3(b.span)} mm; this unit bridges ${maxBridge} mm` })), span > maxBridge ? `a bridge of ${r3(span)} mm; this unit bridges ${maxBridge} mm` : `every bridge is at most ${maxBridge} mm`));
    }
    findings.push(wallFinding('print.wall', ms, need(limits, 'min_wall_mm'), limits.source?.min_wall_mm));
    // Every check is in the set: a check that was not judged is `unknown`, so the verdict can never pass over it.
    const minHole = need(limits, 'min_hole_mm');
    const holes = ms.flatMap(m => verticalConcaveCorners(m).filter(c => c.radius > 0 && isFullHole(m, c)).map(c => ({ ...c, m })));
    const smallest = holes.length ? 2 * Math.min(...holes.map(h => h.radius)) : null;
    if (!holes.length)
        findings.push(finding('print.hole', 'pass', null, minHole, 'mm', [], 'no vertical hole'));
    else if (minHole === null)
        findings.push(finding('print.hole', 'unknown', smallest, null, 'mm', holes.map(h => ({ ...placeOf(h.m, h.tris, h.at), diameter_mm: r3(2 * h.radius) })),
            `${holes.length} vertical hole(s), the smallest ${r3(smallest)} mm; the device declares no smallest hole that prints open (min_hole_mm), so they are not judged`));
    else {
        const small = holes.filter(h => 2 * h.radius < minHole);
        findings.push(finding('print.hole', small.length ? 'fail' : 'pass', smallest, minHole, 'mm', small.map(h => ({ ...placeOf(h.m, h.tris, h.at), diameter_mm: r3(2 * h.radius), message: `a vertical hole of ${r3(2 * h.radius)} mm, under ${minHole} mm, prints closed or undersize` })),
            small.length ? `${small.length} vertical hole(s) under ${minHole} mm print closed or undersize` : 'no vertical hole is under the smallest that prints open'));
    }
    if (limits.technology === 'sla')
        findings.push(...resinFindings(ms, limits, thinnestWall(ms)));
    return set('print', input.part, findings);
}

/**
 * Where a resin part holds resin it should not, on a grid of cells (the longest side / 160, at least 0.2 mm). A column
 * of cells is solid between the surface's crossings. The build plate closes the part's bottom; the vat closes the
 * layer being cured.
 *
 *   print.drain  a closed hollow: air no path reaches from outside, or air that reaches it only through a passage
 *                narrower than min_drain_hole_mm, which the printer closes as it cures. Either way it traps uncured
 *                resin: give it a drain hole of min_drain_hole_mm or more (and a vent).
 *   print.cup    a cup: while some layer is cured, air enclosed by the part on every side and below, sealed by the vat
 *                above it. Each peel pulls against a vacuum (a blowout, a part torn from the plate): turn the opening
 *                toward the plate, or vent it.
 *
 * A wall thinner than a cell can be missed, so a hollow behind it is not found: when the part has such a wall,
 * `print.drain` says it cannot tell (`unknown`, the wall and the cell named) instead of calling the part dry.
 * `thinnest` is the part's thinnest wall (`thinnestWall`, null when the mesh is not closed).
 */
export function resinFindings(ms, limits = {}, thinnest = null) {
    const min = [0, 1, 2].map(i => Math.min(...ms.map(m => m.bounds.min[i]))), max = [0, 1, 2].map(i => Math.max(...ms.map(m => m.bounds.max[i])));
    const cell = Math.max(0.2, Math.max(...sub(max, min)) / 160);
    const drain = need(limits, 'min_drain_hole_mm');
    // The closing's cube is the smallest drain hole that clears: its half-width in cells.
    const close = drain !== null && drain > 0 ? Math.max(1, Math.round(drain / 2 / cell)) : 0;
    // Air round the sides, one cell of it and as many more as the closing reaches, so the edge of the grid is never
    // read as a passage the part closes; none above or below (the vat and the plate).
    const margin = 1 + close;
    const nx = Math.ceil((max[0] - min[0]) / cell) + 2 * margin, ny = Math.ceil((max[1] - min[1]) / cell) + 2 * margin, nz = Math.max(1, Math.ceil((max[2] - min[2]) / cell));
    const x0 = min[0] - margin * cell, y0 = min[1] - margin * cell, z0 = min[2];
    const idx = (i, j, k) => (k * ny + j) * nx + i;
    const solid = new Uint8Array(nx * ny * nz);
    for (let i = 0; i < nx; i++)
        for (let j = 0; j < ny; j++) {
            // A little off the cell's centre, so a column does not run down an edge of the tessellation.
            const x = x0 + (i + 0.5013) * cell, y = y0 + (j + 0.4987) * cell;
            const zs = [];
            for (const m of ms) {
                let o = [x, y, min[2] - 1], skip = -1;
                for (let n = 0; n < 10000; n++) {
                    const h = rayHit(m, o, [0, 0, 1], 1e-7, skip);
                    if (!h)
                        break;
                    o = [x, y, o[2] + h.s];
                    skip = h.t;
                    zs.push(o[2]);
                }
            }
            zs.sort((a, b) => a - b);
            for (let q = 0; q + 1 < zs.length; q += 2)
                for (let k = Math.max(0, Math.ceil((zs[q] - z0) / cell - 0.5)); k < nz && z0 + (k + 0.5) * cell < zs[q + 1]; k++)
                    solid[idx(i, j, k)] = 1;
        }
    const side = (i, j) => i === 0 || j === 0 || i === nx - 1 || j === ny - 1;
    // Cups: layer by layer from the plate, air joined to the air beside and below it. Air whose group reaches no side
    // when its own layer is cured is sealed.
    const parent = new Int32Array(nx * ny * nz).fill(-1), open = new Uint8Array(nx * ny * nz), sealed = new Uint8Array(nx * ny * nz);
    const find = a => {
        while (parent[a] !== a) {
            parent[a] = parent[parent[a]];
            a = parent[a];
        }
        return a;
    };
    const join = (a, b) => {
        a = find(a);
        b = find(b);
        if (a !== b) {
            parent[b] = a;
            open[a] |= open[b];
        }
    };
    for (let k = 0; k < nz; k++) {
        for (let j = 0; j < ny; j++)
            for (let i = 0; i < nx; i++) {
                const c = idx(i, j, k);
                if (solid[c])
                    continue;
                parent[c] = c;
                open[c] = side(i, j) ? 1 : 0;
                if (i > 0 && !solid[c - 1])
                    join(c, c - 1);
                if (j > 0 && !solid[c - nx])
                    join(c, c - nx);
                if (k > 0 && !solid[c - nx * ny])
                    join(c, c - nx * ny);
            }
        for (let c = k * nx * ny; c < (k + 1) * nx * ny; c++)
            if (!solid[c] && !open[find(c)])
                sealed[c] = 1;
    }
    // Hollows: air no path reaches from the sides or from above the part.
    const around = c => {
        const i = c % nx, j = Math.floor(c / nx) % ny, k = Math.floor(c / (nx * ny)), out = [];
        if (i > 0) out.push(c - 1);
        if (i < nx - 1) out.push(c + 1);
        if (j > 0) out.push(c - nx);
        if (j < ny - 1) out.push(c + nx);
        if (k > 0) out.push(c - nx * ny);
        if (k < nz - 1) out.push(c + nx * ny);
        return out;
    };
    /** The air the outside reaches: from the sides, from above the part, and through every passage of any width. */
    const airReached = mask => {
        const reached = new Uint8Array(nx * ny * nz), stack = [];
        for (let k = 0; k < nz; k++)
            for (let j = 0; j < ny; j++)
                for (let i = 0; i < nx; i++)
                    if ((side(i, j) || k === nz - 1) && !mask[idx(i, j, k)]) {
                        reached[idx(i, j, k)] = 1;
                        stack.push(idx(i, j, k));
                    }
        while (stack.length)
            for (const n of around(stack.pop()))
                if (!mask[n] && !reached[n]) {
                    reached[n] = 1;
                    stack.push(n);
                }
        return reached;
    };
    const reached = airReached(solid);
    // Each hollow and each cup is one place: its cells joined, its volume and its middle.
    const groups = keep => {
        const seen = new Uint8Array(nx * ny * nz), out = [];
        for (let c = 0; c < keep.length; c++) {
            if (!keep[c] || seen[c])
                continue;
            const cells = [c];
            seen[c] = 1;
            for (let q = 0; q < cells.length; q++)
                for (const n of around(cells[q]))
                    if (keep[n] && !seen[n]) {
                        seen[n] = 1;
                        cells.push(n);
                    }
            const at = [0, 0, 0], lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
            for (const x of cells) {
                const p = [x0 + (x % nx + 0.5) * cell, y0 + (Math.floor(x / nx) % ny + 0.5) * cell, z0 + (Math.floor(x / (nx * ny)) + 0.5) * cell];
                for (let a = 0; a < 3; a++) {
                    at[a] += p[a] / cells.length;
                    lo[a] = Math.min(lo[a], p[a] - cell / 2);
                    hi[a] = Math.max(hi[a], p[a] + cell / 2);
                }
            }
            out.push({ volume: cells.length * cell ** 3, at, lo, hi });
        }
        return out.sort((a, b) => b.volume - a.volume);
    };
    const hollowCells = new Uint8Array(nx * ny * nz), cupCells = new Uint8Array(nx * ny * nz);
    for (let c = 0; c < solid.length; c++)
        if (!solid[c]) {
            if (!reached[c])
                hollowCells[c] = 1;
            else if (sealed[c])
                cupCells[c] = 1;
        }
    // A passage narrower than the smallest drain hole the resin printer clears prints closed, so air that reaches the
    // outside only through one is a hollow as well. Closing the solid with a cube of the hole's half-width fills every
    // air gap that narrow, and the air that then stands enclosed is what that passage would trap.
    const narrowCells = new Uint8Array(nx * ny * nz);
    if (close) {
        const closed = closeSolid(solid, nx, ny, nz, close), through = airReached(closed);
        for (let c = 0; c < solid.length; c++)
            if (reached[c] && !through[c])
                narrowCells[c] = 1;
    }
    const part = ms[0]?.part;
    const place = g => ({ ...(part ? { part } : {}), at: round3(g.at), volume_mm3: r3(g.volume), box: [round3(g.lo), round3(g.hi)] });
    const hollows = groups(hollowCells), cups = groups(cupCells), narrow = groups(narrowCells);
    const trapped = hollows.length || narrow.length;
    // A wall thinner than a cell can fall between the sample columns, so air can appear reached from outside through
    // it and a hollow behind it goes unfound: the check says it cannot tell, with the wall and the cell it cannot
    // resolve, instead of calling the part dry.
    const missed = !trapped && thinnest !== null && thinnest < cell - 1e-9;
    const message = trapped
        ? `${hollows.length + narrow.length} place(s) trap uncured resin (${[...hollows, ...narrow].map(g => `${r3(g.volume)} mm³`).join(', ')}): ${drain === null ? 'a drain hole' : `a drain hole of at least ${r3(drain)} mm`} and a vent each${narrow.length ? `; ${narrow.length} of them reach the outside only through a narrower passage, which prints closed` : ''}`
        : missed
            ? `no closed hollow is found in cells of ${r3(cell)} mm, but the thinnest wall (${r3(thinnest)} mm) is thinner than a cell: a hollow behind it can fall between the samples, so this part is not called dry; thicken that wall to ${r3(cell)} mm or more, or check the hollow another way`
            : `no closed hollow (cells of ${r3(cell)} mm)`;
    return [
        finding('print.drain', trapped ? 'fail' : missed ? 'unknown' : 'pass', hollows.length + narrow.length, 0, 'hollows', [
            ...hollows.map(g => ({ ...place(g), message: `a closed hollow of ${r3(g.volume)} mm³ traps uncured resin: ${drain === null ? 'a drain hole' : `a drain hole of at least ${drain} mm`} and a vent` })),
            ...narrow.map(g => ({ ...place(g), message: `a cavity of ${r3(g.volume)} mm³ reaches the outside only through a passage narrower than ${r3(drain)} mm (min_drain_hole_mm), which prints closed: it keeps its resin; give it a drain hole of at least ${r3(drain)} mm and a vent` })),
        ],
            message),
        finding('print.cup', cups.length ? 'fail' : 'pass', cups.length, 0, 'cups', cups.map(g => ({ ...place(g), message: `a cup of ${r3(g.volume)} mm³ at z ${r3(g.lo[2])}–${r3(g.hi[2])}, open toward the vat, seals against it while it is cured: each peel pulls against a vacuum; turn the opening toward the plate, or vent the cup` })),
            cups.length ? `${cups.length} cup(s) open toward the vat seal against it while they are cured (${cups.map(g => `${r3(g.volume)} mm³ at z ${r3(g.lo[2])}–${r3(g.hi[2])}`).join(', ')}): each peel pulls against a vacuum; turn the opening toward the plate, or vent the cup` : 'no cup seals against the vat'),
    ];
}

/**
 * The solid grid with every air gap under 2k cells across filled: a cube of half-width k is added to the part and taken
 * away again, and an air gap it cannot enter stays filled. A passage that narrow is what a resin printer closes when it
 * cures (its smallest drain hole, min_drain_hole_mm).
 */
function closeSolid(solid, nx, ny, nz, k) {
    const spread = (src, axis, widest) => {
        const out = new Uint8Array(src.length);
        const step = axis === 0 ? 1 : axis === 1 ? nx : nx * ny, count = axis === 0 ? nx : axis === 1 ? ny : nz;
        for (let c = 0; c < src.length; c++) {
            const at = Math.floor(c / step) % count;
            let v = src[c];
            for (let d = 1; d <= k; d++) {
                const a = src[c - Math.min(d, at) * step], b = src[c + Math.min(d, count - 1 - at) * step];
                v = widest ? Math.max(v, a, b) : Math.min(v, a, b);
            }
            out[c] = v;
        }
        return out;
    };
    let closed = solid;
    for (const axis of [0, 1, 2]) closed = spread(closed, axis, true);
    for (const axis of [0, 1, 2]) closed = spread(closed, axis, false);
    return closed;
}

/** Whether a concave cylinder about Z is a whole hole (its normals turn all the way round), not a corner fillet. */
function isFullHole(m, c) {
    const a = c.tris.map(t => Math.atan2(m.N[t][1], m.N[t][0])).sort((x, y) => x - y);
    let gap = 2 * Math.PI - (a[a.length - 1] - a[0]);
    for (let i = 1; i < a.length; i++)
        gap = Math.max(gap, a[i] - a[i - 1]);
    return gap < Math.PI / 2;
}

/**
 * The faces a print must hold up: downward regions flatter than the threshold, above the bed. A region held at two
 * or more separate places from below is a bridge (its span: the shortest distance between two holds); one held at one
 * place is an overhang (its reach: the farthest point from the hold); one held nowhere floats.
 */
function downwardRegions(ms, deg, width) {
    const cosT = Math.cos(deg * Math.PI / 180), flat = Math.cos(5 * Math.PI / 180);
    const overhangs = [], bridges = [];
    for (const m of ms) {
        const bed = m.bounds.min[2] + 1e-3;
        const onBed = t => [0, 1, 2].every(k => m.P[m.T[3 * t + k]][2] <= bed);
        const down = t => m.A[t] > 1e-12 && -m.N[t][2] > cosT && !onBed(t);
        for (const tris of regions(m, down)) {
            const st = regionStats(m, tris);
            const w = st.max[0] - st.min[0], d = st.max[1] - st.min[1];
            if (Math.min(w, d) <= width + 1e-6)
                continue; // a lip no wider than one line: the outer perimeter prints it
            const inRegion = new Set(tris), held = [];
            for (const e of m.edges.values()) {
                const mine = e.tris.filter(t => inRegion.has(t));
                if (mine.length !== 1 || e.tris.length !== 2)
                    continue;
                const other = e.tris.find(t => !inRegion.has(t));
                const far = [0, 1, 2].map(k => m.T[3 * other + k]).find(i => i !== e.u && i !== e.v);
                const zEdge = Math.max(m.P[e.u][2], m.P[e.v][2]);
                if (far !== undefined && m.P[far][2] < zEdge - 1e-4)
                    held.push(e);
            }
            const holds = chains(held);
            const flatRegion = tris.every(t => -m.N[t][2] > flat);
            const where = placeOf(m, tris, st.at);
            if (flatRegion && holds.length >= 2) {
                let span = Infinity;
                for (let i = 0; i < holds.length; i++)
                    for (let j = i + 1; j < holds.length; j++)
                        span = Math.min(span, chainDistance(m, holds[i], holds[j]));
                bridges.push({ span, area: st.area, where: { ...where, span_mm: r3(span) } });
                continue;
            }
            const pts = [...new Set(tris.flatMap(t => [m.T[3 * t], m.T[3 * t + 1], m.T[3 * t + 2]]))].map(i => m.P[i]);
            const reach = holds.length ? Math.max(...pts.map(p => Math.min(...holds.flatMap(h => h.map(e => pointSegment(p, m.P[e.u], m.P[e.v])))))) : Infinity;
            const slope = Math.acos(Math.min(1, Math.max(...tris.map(t => -m.N[t][2])))) * 180 / Math.PI;
            overhangs.push({
                area: st.area,
                where: { ...where, area_mm2: r3(st.area), slope_deg: r3(slope), ...(Number.isFinite(reach) ? { reach_mm: r3(reach) } : { floating: true }) },
                what: holds.length ? `${r3(st.area)} mm² at z ${r3(st.at[2])}, ${r3(slope)}° from horizontal, reaching ${r3(reach)} mm out` : `${r3(st.area)} mm² at z ${r3(st.at[2])} with nothing under it`
            });
        }
    }
    return { overhangs, bridges };
}

/** Edges joined into chains that share a vertex. */
function chains(edges) {
    const out = [], left = new Set(edges);
    while (left.size) {
        const [first] = left;
        left.delete(first);
        const chain = [first], verts = new Set([first.u, first.v]);
        let grew = true;
        while (grew) {
            grew = false;
            for (const e of left)
                if (verts.has(e.u) || verts.has(e.v)) {
                    left.delete(e);
                    chain.push(e);
                    verts.add(e.u);
                    verts.add(e.v);
                    grew = true;
                }
        }
        out.push(chain);
    }
    return out;
}

function pointSegment(p, a, b) {
    const ab = sub(b, a), l2 = dot(ab, ab);
    const s = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
    return len(sub(p, [a[0] + s * ab[0], a[1] + s * ab[1], a[2] + s * ab[2]]));
}

function chainDistance(m, a, b) {
    let best = Infinity;
    for (const e of a)
        for (const f of b)
            for (const p of [m.P[e.u], m.P[e.v]])
                best = Math.min(best, pointSegment(p, m.P[f.u], m.P[f.v]));
    for (const f of b)
        for (const e of a)
            for (const p of [m.P[f.u], m.P[f.v]])
                best = Math.min(best, pointSegment(p, m.P[e.u], m.P[e.v]));
    return best;
}

// ── 3-axis milling ────────────────────────────────────────────────────────────────────────────────────────────────

/** The six sides of a part, in the order a tie between setups is broken: +Z first (the part as modelled). */
export const SIDES = Object.freeze([[0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0]]);
const VERTICAL = 0.02; // |n·z| under this is a wall: a tessellated cylinder's facets lean by a fraction of a degree

/** A setup's name: `+Z` for a side of the part, else its direction. */
export function setupName(d) {
    const i = d.findIndex(x => Math.abs(Math.abs(x) - 1) < 1e-9);
    return i >= 0 && d.every((x, j) => j === i || Math.abs(x) < 1e-9) ? `${d[i] > 0 ? '+' : '-'}${'XYZ'[i]}` : `[${round3(d).join(', ')}]`;
}

/**
 * The frame of a setup whose tool comes down along -d (the spindle axis is d): its Z is d. +Z is the part's own frame
 * and -Z the part turned over about X, so a plate keeps its X along the machine's X.
 */
function setupFrame(d) {
    const l = len(d);
    if (!(l > 0))
        throw Error('a setup is a direction [x, y, z], not zero');
    const z = d.map(v => v / l);
    let x;
    if (Math.abs(z[2]) > 1 - 1e-9)
        x = [1, 0, 0];
    else {
        const c = cross([0, 0, 1], z), lc = len(c);
        x = c.map(v => v / lc);
    }
    const y = cross(z, x);
    return { d: z, to: p => [dot(p, x), dot(p, y), dot(p, z)], back: p => [p[0] * x[0] + p[1] * y[0] + p[2] * z[0], p[0] * x[1] + p[1] * y[1] + p[2] * z[1], p[0] * x[2] + p[1] * y[2] + p[2] * z[2]] };
}

/** A body's mesh in a setup's frame. Triangle t is the same triangle in every frame. */
function meshIn(body, frame) {
    const P = body.positions, out = new Float64Array(P.length);
    for (let i = 0; i < P.length; i += 3) {
        const q = frame.to([P[i], P[i + 1], P[i + 2]]);
        out[i] = q[0]; out[i + 1] = q[1]; out[i + 2] = q[2];
    }
    return meshOf({ ...body, positions: out });
}

/**
 * Which triangles a tool coming down the setup's Z reaches: nothing of the part above them. The face on the table is
 * the stock's own. A wall (a facet within about 1° of vertical) is reached when nothing stands above its top edge:
 * a tessellated cylinder's facets lean by a fraction of a degree, so a ray from their middle can graze the face they
 * meet at the top.
 */
function reachFromAbove(m) {
    const out = new Uint8Array(m.nT), bottom = m.bounds.min[2] + 1e-3;
    for (let t = 0; t < m.nT; t++) {
        const n = m.N[t];
        if (m.A[t] < 1e-12 || ([0, 1, 2].every(k => m.P[m.T[3 * t + k]][2] <= bottom) && n[2] < -0.99)) {
            out[t] = 1;
            continue;
        }
        if (n[2] < -VERTICAL)
            continue;
        let o;
        if (Math.abs(n[2]) < VERTICAL) {
            const vs = [0, 1, 2].map(k => m.P[m.T[3 * t + k]]), zTop = Math.max(...vs.map(v => v[2]));
            const top = vs.filter(v => v[2] > zTop - 1e-4), h = Math.hypot(n[0], n[1]) || 1;
            o = [0, 1].map(i => top.reduce((s, v) => s + v[i], 0) / top.length + n[i] / h * 1e-3).concat(zTop);
        }
        else
            o = [m.C[t][0] + n[0] * 1e-3, m.C[t][1] + n[1] * 1e-3, m.C[t][2] + n[2] * 1e-3];
        out[t] = rayHit(m, o, [0, 0, 1], 1e-5, t) ? 0 : 1;
    }
    return out;
}

/** The setup's size on the table, turned the way that fits the travel best → { size, turned, over }. */
function onTable(ms, travel) {
    const min = [0, 1, 2].map(i => Math.min(...ms.map(m => m.bounds.min[i])));
    const max = [0, 1, 2].map(i => Math.max(...ms.map(m => m.bounds.max[i])));
    const size = sub(max, min);
    if (!Array.isArray(travel) || travel.length !== 3 || !travel.every(num))
        return { size, turned: false, over: null, top: max[2] };
    const over = s => Math.max(...[0, 1, 2].map(i => s[i] - travel[i]));
    const turned = [size[1], size[0], size[2]], straight = over(size), turn = over(turned);
    return turn < straight - 1e-9 ? { size: turned, turned: true, over: turn, top: max[2] } : { size, turned: false, over: straight, top: max[2] };
}

/** Round holes along the setup's Z: concave cylinders (one or more faces on one circle) whose normals go all round. */
function roundHoles(m, corners) {
    const groups = [];
    for (const c of corners) {
        if (!(c.radius > 0) || c.cx === undefined)
            continue;
        const g = groups.find(h => Math.hypot(h.cx - c.cx, h.cy - c.cy) < 0.01 && Math.abs(h.radius - c.radius) < 0.01);
        if (g) {
            g.parts.push(c);
            g.tris = g.tris.concat(c.tris);
        }
        else
            groups.push({ cx: c.cx, cy: c.cy, radius: c.radius, tris: [...c.tris], parts: [c] });
    }
    return groups.filter(g => isFullHole(m, g)).map(g => {
        const st = regionStats(m, g.tris);
        return { ...g, zMin: st.min[2], zMax: st.max[2], at: st.at };
    });
}

const normName = s => String(s).trim().toLowerCase().replace(/[\s_]+/g, '-');

/** mill.material: the part's material (its id, or its family in the materials table) among the device's. */
function materialFinding(material, part, limits) {
    const list = Array.isArray(limits.materials) ? limits.materials.filter(x => typeof x === 'string') : null;
    const m = typeof material === 'string' ? { id: material } : material;
    if (!list?.length)
        return finding('mill.material', 'unknown', null, null, 'material', [], 'the device declares no materials it cuts (materials)');
    if (!m?.id)
        return finding('mill.material', 'unknown', null, null, 'material', [], `the part names no material (engineering.material); this machine cuts ${list.join(', ')}`);
    const names = new Set(list.map(normName)), what = m.family ? `${m.id} (${m.family})` : m.id;
    if (names.has(normName(m.id)) || (m.family && names.has(normName(m.family))))
        return finding('mill.material', 'pass', null, null, 'material', [], `${what} is a material this machine cuts`);
    if (!m.family)
        return finding('mill.material', 'unknown', null, null, 'material', [], `${m.id} is not in the materials table, so its family is not known; this machine cuts ${list.join(', ')}`);
    return finding('mill.material', 'fail', null, null, 'material', [{ ...(part ? { part } : {}), material: m.id, family: m.family }],
        `${what} is not a material this machine cuts (${list.join(', ')}): a machine that cuts it, or a shop`);
}

/**
 * Whether a 3-axis machine can cut the part, and in which setups. `input`: { part, bodies, material? } in the part's
 * own frame (`material`: { id, family } or an id: the part's engineering material). `setup`:
 *
 *   setups [[x, y, z], …]     the approach directions, in order (the spindle axis of each; [0, 0, 1] cuts from above).
 *                             Absent: the six sides of the part are tried, and the fewest that reach every face are
 *                             chosen, those that fit the travel first, then the flattest on the table.
 *   tools [{ id?, diameter_mm }]  the setup's end mills (the smallest makes the corners)
 *   stock_top_z               the stock's top in the +Z setup (default: the part's top)
 *
 * Each face is judged from the first setup that reaches it, and each finding names that setup (`where.setup`).
 * `limits`: the device's `process.mill`:
 *
 *   travel_mm [x, y, z]            the machine's travel (a setup may turn the part 90° on the table)
 *   max_depth_to_diameter          the deepest cut, in end-mill diameters
 *   max_drill_depth_to_diameter    the deepest drilled hole, in its diameters
 *   max_drill_mm                   the largest drill the spindle holds; a larger round hole is milled (absent: every
 *                                  round hole is drilled)
 *   min_wall_mm                    the thinnest wall it cuts without chatter
 *   materials [name, …]            what it cuts: material ids or families of the materials table
 *
 * Checks: mill.setups, mill.travel, mill.mesh, mill.access, mill.corner, mill.depth, mill.drill, mill.wall,
 * mill.material.
 */
export function millChecks(input, setup = {}, limits = {}) {
    const list = input.bodies ?? [input];
    const ms = bodiesOf(input);
    const declared = Array.isArray(setup.setups) && setup.setups.length ? setup.setups : null;
    const candidates = (declared ?? SIDES).map(d => {
        const frame = setupFrame(d), rms = list.map(b => meshIn({ part: input.part, ...b }, frame));
        const table = onTable(rms, limits.travel_mm);
        const top = frame.d[2] > 1 - 1e-9 && num(setup.stock_top_z) ? setup.stock_top_z : table.top;
        return { d: frame.d, name: setupName(frame.d), frame, rms, reach: rms.map(reachFromAbove), table, top };
    });
    const reachArea = (c, done) => c.reach.reduce((s, r, b) => {
        for (let t = 0; t < r.length; t++)
            if (r[t] && !done[b][t])
                s += ms[b].A[t];
        return s;
    }, 0);
    // The setups: as declared, or the fewest sides that reach every face (each pick reaches the most of what is left).
    const done = ms.map(m => new Uint8Array(m.nT)), chosen = [];
    const take = c => {
        chosen.push(c);
        c.reach.forEach((r, b) => r.forEach((v, t) => { if (v) done[b][t] = 1; }));
    };
    if (declared)
        candidates.forEach(take);
    else {
        const fit = candidates.filter(c => c.table.over === null || c.table.over <= 1e-6);
        const pool = fit.length ? fit : candidates;
        for (;;) {
            const scored = pool.filter(c => !chosen.includes(c)).map(c => ({ c, a: reachArea(c, done) }));
            if (!scored.length)
                break;
            const best = Math.max(...scored.map(s => s.a));
            if (best <= 1e-3 && chosen.length)
                break;
            const pick = scored.filter(s => s.a >= best - 1e-6 * Math.max(1, best)).sort((p, q) => p.c.table.size[2] - q.c.table.size[2])[0].c;
            take(pick);
            if (best <= 1e-3)
                break;
        }
    }
    const names = chosen.map(c => c.name).join(', ');
    const findings = [finding('mill.setups', 'pass', chosen.length, null, 'setups', chosen.map(c => ({ setup: c.name, direction: round3(c.d), ...(c.table.turned ? { turned: true } : {}) })), `${chosen.length} setup(s): ${chosen.map(c => `${c.name}${c.table.turned ? ' (turned 90° on the table)' : ''}`).join(', ')}${declared ? ' (declared)' : ' (the fewest sides of the part that reach every face)'}`)];
    // The place of a finding: in the part's frame, with the setup it is judged from.
    const placeIn = (c, b, tris, at, extra = {}) => ({ ...placeOf(ms[b], tris, c.frame.back(at)), setup: c.name, ...extra });
    // A feature belongs to the first chosen setup that reaches at least half of it.
    const owner = (b, tris) => {
        const total = tris.reduce((s, t) => s + ms[b].A[t], 0);
        return chosen.find(c => tris.reduce((s, t) => s + (c.reach[b][t] ? ms[b].A[t] : 0), 0) >= total / 2 - 1e-12) ?? null;
    };
    // Travel: each setup on its own, turned on the table when that fits.
    const travel = limits.travel_mm;
    if (!Array.isArray(travel) || travel.length !== 3 || !travel.every(num))
        findings.push(finding('mill.travel', 'unknown', null, null, 'mm', [], 'the device declares no travel'));
    else {
        const over = chosen.filter(c => c.table.over > 1e-6);
        const worst = over.length ? over.reduce((a, c) => (c.table.over > a.table.over ? c : a)) : null;
        if (!worst)
            findings.push(finding('mill.travel', 'pass', Math.max(...chosen.map(c => Math.max(...c.table.size))), null, 'mm', [], `each setup fits the travel (${travel.join(' × ')} mm): ${chosen.map(c => `${c.name} ${round3(c.table.size).join(' × ')} mm${c.table.turned ? ' turned 90°' : ''}`).join('; ')}`));
        else {
            const i = [0, 1, 2].reduce((a, k) => (worst.table.size[k] - travel[k] > worst.table.size[a] - travel[a] ? k : a), 0);
            findings.push(finding('mill.travel', 'fail', worst.table.size[i], travel[i], 'mm', over.map(c => ({ ...(ms[0].part ? { part: ms[0].part } : {}), at: round3(c.frame.back([0, 0, c.table.top])), setup: c.name, size_mm: round3(c.table.size), message: `from ${c.name} the part is ${round3(c.table.size).join(' × ')} mm${c.table.turned ? ' (turned 90°)' : ''}; the travel is ${travel.join(' × ')} mm` })),
                `from ${worst.name} the part is ${r3(worst.table.size[i])} mm along ${'XYZ'[i]}${worst.table.turned ? ' (turned 90°)' : ''}; the travel is ${travel[i]} mm`));
        }
    }
    findings.push(closedFinding('mill.mesh', ms));
    // Access: faces no setup reaches, one place per B-rep face (or connected region where the mesh names no faces).
    const hidden = [];
    for (let b = 0; b < ms.length; b++) {
        const m = ms[b], comps = regions(m, t => m.A[t] > 1e-12 && !done[b][t]);
        const merged = [];
        for (const tris of comps) {
            const fs = new Set(m.hasFaces ? tris.map(t => m.face[t]).filter(f => f >= 0) : []);
            const into = merged.find(g => [...fs].some(f => g.faces.has(f)));
            if (into) {
                into.tris.push(...tris);
                fs.forEach(f => into.faces.add(f));
            }
            else
                merged.push({ tris: [...tris], faces: fs });
        }
        for (const g of merged) {
            const st = regionStats(m, g.tris);
            if (st.area > 1e-3)
                hidden.push({ ...placeOf(m, g.tris, st.at), area_mm2: r3(st.area), message: `a region of ${r3(st.area)} mm² cannot be reached from ${declared ? `the setups (${names})` : 'any side of the part'}: an undercut${declared ? ', or another setup' : ''}` });
        }
    }
    findings.push(finding('mill.access', hidden.length ? 'fail' : 'pass', hidden.length, 0, 'regions', hidden,
        hidden.length ? `${hidden.length} region(s) cannot be reached from ${declared ? `the setups (${names})` : 'any side of the part'}: an undercut${declared ? ', or another setup' : ''}` : `every face is reached from ${names}`));
    // Corners, floors and round holes, each in the frame of the setup it belongs to.
    const tools = (setup.tools ?? []).filter(t => num(t?.diameter_mm) && t.diameter_mm > 0).map(t => t.diameter_mm).sort((a, b) => a - b);
    const maxDrill = need(limits, 'max_drill_mm');
    const corners = [], floors = [], holes = [];
    for (const c of chosen)
        c.rms.forEach((rm, b) => {
            const all = verticalConcaveCorners(rm);
            const round = roundHoles(rm, all).filter(h => owner(b, h.tris) === c);
            const drilled = round.filter(h => maxDrill === null || 2 * h.radius <= maxDrill + 1e-6);
            const drilledTris = new Set(drilled.flatMap(h => h.tris));
            for (const h of drilled)
                holes.push({ c, b, h, depth: c.top - h.zMin });
            for (const k of all)
                if (!k.tris.some(t => drilledTris.has(t)) && owner(b, k.tris) === c)
                    corners.push({ c, b, k });
            for (const tris of regions(rm, t => rm.N[t][2] > 0.999 && rm.C[t][2] < c.top - 1e-3)) {
                if (owner(b, tris) !== c)
                    continue;
                const st = regionStats(rm, tris);
                // The bottom of a drilled hole is the drill's (a blind hole's floor, a drilled counterbore's seat). A
                // seat wider than the drill under it is a milled floor (a counterbore larger than max_drill_mm).
                if (drilled.some(h => Math.hypot(st.at[0] - h.cx, st.at[1] - h.cy) < h.radius + 1e-3 && Math.abs(st.at[2] - h.zMin) < 1e-3))
                    continue;
                floors.push({ c, b, tris, st, depth: c.top - st.at[2], width: Math.min(st.max[0] - st.min[0], st.max[1] - st.min[1]) });
            }
        });
    const from = xs => (chosen.length > 1 ? ` (from ${[...new Set(xs.map(x => x.c.name))].join(', ')})` : '');
    if (!tools.length) {
        findings.push(finding('mill.corner', 'unknown', null, null, 'mm', [], 'the setup names no tool, so no corner radius can be judged'));
        findings.push(finding('mill.depth', 'unknown', null, null, 'xD', [], 'the setup names no tool'));
    }
    else {
        const d = tools[0], r = d / 2;
        const tight = corners.filter(x => x.k.radius < r - 1e-6);
        const minR = corners.length ? Math.min(...corners.map(x => x.k.radius)) : null;
        findings.push(finding('mill.corner', tight.length ? 'fail' : 'pass', minR, r3(r), 'mm', tight.map(x => placeIn(x.c, x.b, x.k.tris, x.k.at, { radius_mm: r3(x.k.radius), message: `an inside corner${from([x])} ${x.k.radius ? `of R${r3(x.k.radius)}` : 'that is sharp'} is tighter than the smallest tool's radius (${r3(r)} mm, a ${d} mm tool); a round of at least ${r3(r)} mm (guidance: 10% more) cuts` })),
            tight.length ? `${tight.length} inside corner(s)${from(tight)} tighter than the smallest tool's radius (${r3(r)} mm, a ${d} mm tool): ${tight.map(x => (x.k.radius ? `R${r3(x.k.radius)}` : 'sharp')).join(', ')}; a round of at least ${r3(r)} mm (guidance: 10% more) cuts` : `every inside corner along a spindle axis is at least the tool radius (${r3(r)} mm)`));
        const maxRatio = need(limits, 'max_depth_to_diameter');
        // Each floor is judged with the largest tool no wider than it.
        const judged = floors.map(f => {
            const tool = [...tools].reverse().find(x => x <= f.width + 1e-6) ?? d;
            return { ...f, tool, ratio: f.depth / tool };
        });
        const worst = judged.length ? judged.reduce((a, f) => (f.ratio > a.ratio ? f : a)) : null;
        const deep = maxRatio === null ? [] : judged.filter(f => f.ratio > maxRatio + 1e-9);
        findings.push(!worst ? finding('mill.depth', 'pass', 0, maxRatio, 'xD', [], 'no milled floor below the top')
            : maxRatio === null ? finding('mill.depth', 'unknown', worst.ratio, null, 'xD', [], `the deepest floor is ${r3(worst.depth)} mm (${r3(worst.ratio)} × D of a ${worst.tool} mm tool); the device declares no max_depth_to_diameter`)
                : finding('mill.depth', deep.length ? 'fail' : 'pass', worst.ratio, maxRatio, 'xD', deep.map(f => placeIn(f.c, f.b, f.tris, f.st.at, { depth_mm: r3(f.depth), tool_mm: f.tool, message: `a floor ${r3(f.depth)} mm deep${from([f])} is ${r3(f.ratio)} × the ${f.tool} mm tool; this machine holds ${maxRatio} × D` })),
                    deep.length ? `${deep.map(f => `a floor ${r3(f.depth)} mm deep${chosen.length > 1 ? ` from ${f.c.name}` : ''} is ${r3(f.ratio)} × the ${f.tool} mm tool`).join('; ')}; this machine holds ${maxRatio} × D` : `the deepest floor is ${r3(worst.ratio)} × D of the tool that fits it (limit ${maxRatio})`));
    }
    // A through hole that the opposite setup also reaches is drilled from the end nearer its stock face, or from both
    // ends to its middle, whichever is shallower.
    for (const x of holes) {
        const back = chosen.find(o => dot(o.d, x.c.d) < -1 + 1e-9);
        const rm = x.c.rms[x.b], axis = [x.h.cx, x.h.cy, (x.h.zMin + x.h.zMax) / 2];
        if (!back || rayHit(rm, axis, [0, 0, 1]) || rayHit(rm, axis, [0, 0, -1]))
            continue;
        // The back setup's Z is this one's turned over: the hole's ends are at -zMax and -zMin there.
        const half = (x.h.zMax - x.h.zMin) / 2, fromBack = back.top + x.h.zMax, fromBoth = Math.max(x.c.top - x.h.zMax, back.top + x.h.zMin) + half;
        if (Math.min(fromBack, fromBoth) >= x.depth - 1e-9)
            continue;
        if (fromBoth < fromBack - 1e-9)
            [x.depth, x.both] = [fromBoth, back];
        else
            [x.depth, x.from] = [fromBack, back];
    }
    const maxDrillRatio = need(limits, 'max_drill_depth_to_diameter');
    const drillRatio = x => x.depth / (2 * x.h.radius);
    // The setup a hole is drilled from (`from`: the back one) and how the finding names it.
    const drillFrom = x => (x.both ? ` from each of ${x.c.name} and ${x.both.name}` : chosen.length > 1 ? ` from ${(x.from ?? x.c).name}` : '');
    const deepest = holes.length ? holes.reduce((a, x) => (drillRatio(x) > drillRatio(a) ? x : a)) : null;
    const tooDeep = maxDrillRatio === null ? [] : holes.filter(x => drillRatio(x) > maxDrillRatio + 1e-9);
    findings.push(!deepest ? finding('mill.drill', 'pass', 0, maxDrillRatio, 'xD', [], 'no drilled hole')
        : maxDrillRatio === null ? finding('mill.drill', 'unknown', drillRatio(deepest), null, 'xD', [], `${holes.length} drilled hole(s), the deepest ${r3(drillRatio(deepest))} × its diameter; the device declares no max_drill_depth_to_diameter`)
            : finding('mill.drill', tooDeep.length ? 'fail' : 'pass', drillRatio(deepest), maxDrillRatio, 'xD', tooDeep.map(x => placeIn(x.c, x.b, x.h.tris, x.h.at, { diameter_mm: r3(2 * x.h.radius), depth_mm: r3(x.depth), setup: (x.from ?? x.c).name, ...(x.both ? { from_both: [x.c.name, x.both.name] } : {}), message: `a drilled hole Ø${r3(2 * x.h.radius)} × ${r3(x.depth)} mm${drillFrom(x)} is ${r3(drillRatio(x))} × its diameter, deeper than ${maxDrillRatio} × D` })),
                tooDeep.length ? `${tooDeep.length} drilled hole(s) deeper than ${maxDrillRatio} × their diameter: ${tooDeep.map(x => `Ø${r3(2 * x.h.radius)} × ${r3(x.depth)} mm${drillFrom(x)}`).join(', ')}` : `${holes.length} drilled hole(s)${from(holes)}, the deepest ${r3(drillRatio(deepest))} × its diameter${drillFrom(deepest)} (limit ${maxDrillRatio})`));
    findings.push(wallFinding('mill.wall', ms, need(limits, 'min_wall_mm'), limits.source?.min_wall_mm));
    findings.push(materialFinding(input.material ?? list.find(b => b.material)?.material, input.part, limits));
    return set('mill', input.part, findings);
}

// ── laser cutting (2D) ────────────────────────────────────────────────────────────────────────────────────────────

const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function segSeg2(a, b, c, d) {
    const ps = (p, s0, s1) => {
        const ab = [s1[0] - s0[0], s1[1] - s0[1]], l2 = ab[0] ** 2 + ab[1] ** 2;
        const s = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - s0[0]) * ab[0] + (p[1] - s0[1]) * ab[1]) / l2)) : 0;
        return dist2(p, [s0[0] + s * ab[0], s0[1] + s * ab[1]]);
    };
    const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
    if (o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0)
        return 0;
    return Math.min(ps(a, c, d), ps(b, c, d), ps(c, a, b), ps(d, a, b));
}

/**
 * Whether a laser cuts the part as drawn. `input`: { part, cuts: [{ id?, points: [[x, y], …], closed? }] } in mm
 * (a cut is closed when it says so or ends where it starts). `limits`: the device's `process.laser` with the
 * material's values:
 *
 *   bed_mm [x, y]          the work area
 *   min_feature_mm         the narrowest web or slot that survives (about the material's thickness)
 *   kerf_mm                the beam's width (a slot narrower than it is not cut)
 *
 * Checks: laser.bed, laser.closed, laser.duplicate, laser.feature.
 */
export function laserChecks(input, limits = {}) {
    const cuts = (input.cuts ?? []).map((c, i) => ({ id: c.id ?? `cut ${i + 1}`, pts: c.points, closed: c.closed === true || (c.points.length > 2 && dist2(c.points[0], c.points[c.points.length - 1]) < 1e-3) }));
    const segs = cuts.flatMap((c, ci) => {
        const p = c.closed && dist2(c.pts[0], c.pts[c.pts.length - 1]) >= 1e-3 ? [...c.pts, c.pts[0]] : c.pts;
        return p.slice(1).map((q, i) => ({ ci, i, a: p[i], b: q, n: p.length - 1, closed: c.closed }));
    });
    const at = p => ({ ...(input.part ? { part: input.part } : {}), at: [r3(p[0]), r3(p[1])] });
    const findings = [];
    const bed = limits.bed_mm;
    if (!Array.isArray(bed) || bed.length !== 2)
        findings.push(finding('laser.bed', 'unknown', null, null, 'mm', [], 'the device declares no work area (bed_mm)'));
    else {
        const xs = segs.flatMap(s => [s.a[0], s.b[0]]), ys = segs.flatMap(s => [s.a[1], s.b[1]]);
        const size = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
        const fits = size[0] <= bed[0] + 1e-6 && size[1] <= bed[1] + 1e-6;
        findings.push(finding('laser.bed', fits ? 'pass' : 'fail', Math.max(size[0] - bed[0], size[1] - bed[1]), 0, 'mm over', [], fits ? `the cuts (${round3(size).slice(0, 2).join(' × ')} mm) fit the work area` : `the cuts are ${r3(size[0])} × ${r3(size[1])} mm; the work area is ${bed.join(' × ')} mm`));
    }
    const open = cuts.filter(c => !c.closed);
    findings.push(finding('laser.closed', open.length ? 'fail' : 'pass', open.length, 0, 'cuts', open.map(c => ({ ...at(c.pts[c.pts.length - 1]), cut: c.id })),
        open.length ? `${open.length} cut(s) do not close, so they free nothing: ${open.map(c => c.id).join(', ')}` : 'every cut is closed'));
    const dup = [];
    for (let i = 0; i < segs.length; i++)
        for (let j = i + 1; j < segs.length; j++) {
            const s = segs[i], t = segs[j];
            const da = [s.b[0] - s.a[0], s.b[1] - s.a[1]], db = [t.b[0] - t.a[0], t.b[1] - t.a[1]];
            const crossAB = da[0] * db[1] - da[1] * db[0], la = Math.hypot(...da), lb = Math.hypot(...db);
            if (la < 1e-9 || lb < 1e-9 || Math.abs(crossAB) / (la * lb) > 1e-6)
                continue;
            // Collinear and overlapping by more than a point: the beam passes twice.
            const u = [da[0] / la, da[1] / la], off = Math.abs((t.a[0] - s.a[0]) * u[1] - (t.a[1] - s.a[1]) * u[0]);
            if (off > 1e-3)
                continue;
            const p0 = (t.a[0] - s.a[0]) * u[0] + (t.a[1] - s.a[1]) * u[1], p1 = (t.b[0] - s.a[0]) * u[0] + (t.b[1] - s.a[1]) * u[1];
            const overlap = Math.min(la, Math.max(p0, p1)) - Math.max(0, Math.min(p0, p1));
            if (overlap > 1e-3)
                dup.push({ ...at([(s.a[0] + s.b[0]) / 2, (s.a[1] + s.b[1]) / 2]), cuts: [cuts[s.ci].id, cuts[t.ci].id], overlap_mm: r3(overlap) });
        }
    findings.push(finding('laser.duplicate', dup.length ? 'fail' : 'pass', dup.length, 0, 'segments', dup, dup.length ? `${dup.length} line(s) are drawn twice: the beam burns them twice` : 'no line is drawn twice'));
    const minF = need(limits, 'min_feature_mm');
    if (minF === null)
        findings.push(finding('laser.feature', 'unknown', null, null, 'mm', [], 'no minimum feature for this material (min_feature_mm)'));
    else {
        let narrowest = Infinity;
        const narrow = [];
        for (let i = 0; i < segs.length; i++)
            for (let j = i + 1; j < segs.length; j++) {
                const s = segs[i], t = segs[j];
                if (s.ci === t.ci) {
                    // Neighbours along one cut meet at a vertex: their distance is not a feature.
                    const gap = Math.abs(s.i - t.i);
                    if (gap <= 1 || (s.closed && gap === s.n - 1))
                        continue;
                }
                const dd = segSeg2(s.a, s.b, t.a, t.b);
                if (dd < 1e-6)
                    continue; // touching or duplicate lines are their own finding
                narrowest = Math.min(narrowest, dd);
                if (dd < minF - 1e-9)
                    narrow.push({ ...at([(s.a[0] + s.b[0] + t.a[0] + t.b[0]) / 4, (s.a[1] + s.b[1] + t.a[1] + t.b[1]) / 4]), width_mm: r3(dd), cuts: [...new Set([cuts[s.ci].id, cuts[t.ci].id])] });
            }
        findings.push(finding('laser.feature', narrow.length ? 'fail' : 'pass', Number.isFinite(narrowest) ? narrowest : null, minF, 'mm', narrow.slice(0, 50),
            narrow.length ? `${narrow.length} web(s) or slot(s) narrower than ${minF} mm (narrowest ${r3(narrowest)} mm) char or break` : `every web and slot is at least ${minF} mm`));
        const kerf = need(limits, 'kerf_mm');
        if (kerf !== null && Number.isFinite(narrowest) && narrowest < kerf)
            findings.push(finding('laser.kerf', 'fail', narrowest, kerf, 'mm', [], `a gap of ${r3(narrowest)} mm is narrower than the kerf (${kerf} mm): the beam removes it`));
    }
    return set('laser', input.part, findings);
}

// ── sheet metal ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether a press brake bends the part. `input`: { part, thickness_mm, bends: [{ id, radius_mm, flange_mm, line?: [[x,
 * y, z], [x, y, z]] }], holes?: [{ id, center: [x, y, z], radius_mm }] }. `limits`: the fab's `process.sheet` rules, as
 * multiples of the thickness T:
 *
 *   min_radius_t        the inside bend radius ≥ min_radius_t × T
 *   min_flange_t        a flange ≥ min_flange_t × T
 *   hole_to_bend_t      a hole's edge ≥ hole_to_bend_t × T + R from the bend line
 *
 * Checks: sheet.radius, sheet.flange, sheet.hole-to-bend. A rule the fab does not declare is `unknown`.
 */
export function sheetChecks(input, limits = {}) {
    const T = input.thickness_mm, bends = input.bends ?? [], holes = input.holes ?? [];
    const place = (at, extra) => ({ ...(input.part ? { part: input.part } : {}), ...(at ? { at: round3(at) } : {}), ...extra });
    const mid = l => (l ? [(l[0][0] + l[1][0]) / 2, (l[0][1] + l[1][1]) / 2, (l[0][2] + l[1][2]) / 2] : null);
    const findings = [];
    if (!num(T) || T <= 0)
        return set('sheet', input.part, [finding('sheet.thickness', 'unknown', null, null, 'mm', [], 'the part declares no sheet thickness')]);
    const rule = (check, key, unit, measure, what) => {
        const k = need(limits, key);
        if (!bends.length)
            return finding(check, 'pass', null, null, unit, [], 'no bends');
        if (k === null)
            return finding(check, 'unknown', null, null, unit, [], `the fab declares no ${key}`);
        const rows = bends.map(b => ({ b, ...measure(b, k) }));
        const bad = rows.filter(r => r.value < r.limit - 1e-9);
        return finding(check, bad.length ? 'fail' : 'pass', Math.min(...rows.map(r => r.value)), r3(Math.max(...rows.map(r => r.limit))), unit, bad.map(r => place(mid(r.b.line), { bend: r.b.id, value: r3(r.value), limit: r3(r.limit) })), bad.length ? `${bad.length} bend(s): ${what} under ${k} × T` : `every bend: ${what} at least ${k} × T`);
    };
    findings.push(rule('sheet.radius', 'min_radius_t', 'mm', (b, k) => ({ value: b.radius_mm ?? T, limit: k * T }), 'inside radius'));
    findings.push(rule('sheet.flange', 'min_flange_t', 'mm', (b, k) => ({ value: b.flange_mm, limit: k * T }), 'flange length'));
    const k = need(limits, 'hole_to_bend_t');
    const lined = bends.filter(b => Array.isArray(b.line));
    if (!holes.length || !bends.length)
        findings.push(finding('sheet.hole-to-bend', 'pass', null, null, 'mm', [], 'no hole near a bend'));
    else if (k === null || lined.length < bends.length)
        findings.push(finding('sheet.hole-to-bend', 'unknown', null, null, 'mm', [], k === null ? 'the fab declares no hole_to_bend_t' : 'a bend has no line, so its distance to a hole is not known'));
    else {
        const rows = holes.flatMap(h => lined.map(b => {
            const gap = pointSegment(h.center, b.line[0], b.line[1]) - h.radius_mm;
            return { h, b, gap, limit: k * T + (b.radius_mm ?? T) };
        }));
        const bad = rows.filter(r => r.gap < r.limit - 1e-9);
        findings.push(finding('sheet.hole-to-bend', bad.length ? 'fail' : 'pass', Math.min(...rows.map(r => r.gap)), r3(Math.max(...rows.map(r => r.limit))), 'mm', bad.map(r => place(r.h.center, { hole: r.h.id, bend: r.b.id, gap_mm: r3(r.gap), limit_mm: r3(r.limit) })),
            bad.length ? `${bad.length} hole(s) too near a bend: the hole stretches` : 'every hole is clear of the bends'));
    }
    return set('sheet', input.part, findings);
}

// ── process limits ────────────────────────────────────────────────────────────────────────────────────────────────

export const PROCESSES = Object.freeze(['print', 'mill', 'laser', 'sheet']);

/**
 * A device definition's limits for one process (`definition.process[name]`), with each value's source kept beside
 * it (`source`), or null when the device declares none.
 */
export function processLimits(definition, name) {
    if (!PROCESSES.includes(name))
        throw Error(`no process "${name}": one of ${PROCESSES.join(', ')}`);
    const p = definition?.process?.[name];
    return p && typeof p === 'object' ? p : null;
}

/** Problems with a definition's `process` block (empty when it is well formed or absent). */
export function processProblems(process) {
    if (process === undefined)
        return [];
    if (!process || typeof process !== 'object' || Array.isArray(process))
        return ['process is an object keyed by process (print, mill, laser, sheet)'];
    const out = [];
    for (const [name, limits] of Object.entries(process)) {
        if (!PROCESSES.includes(name)) {
            out.push(`process.${name}: not a process (${PROCESSES.join(', ')})`);
            continue;
        }
        if (!limits || typeof limits !== 'object')
            out.push(`process.${name} is an object of limits`);
        else
            for (const [k, v] of Object.entries(limits)) {
                if (k === 'source')
                    continue;
                const ok = num(v) ? v > 0 : Array.isArray(v) ? v.length > 0 && (v.every(x => num(x) && x > 0) || v.every(x => typeof x === 'string' && x)) : typeof v === 'string';
                if (!ok)
                    out.push(`process.${name}.${k}: a positive number, a list of them, a name or a list of names`);
            }
        if (limits && typeof limits === 'object' && limits.source !== undefined && (typeof limits.source !== 'object' || Array.isArray(limits.source)))
            out.push(`process.${name}.source maps a limit to where its number was read`);
    }
    return out;
}

/** Run the checks of one process. `geometry`: bodies for print and mill, cuts for laser, bends for sheet. */
export function checkProcess(name, geometry, limits, setup) {
    if (name === 'print')
        return printChecks(geometry, limits ?? {});
    if (name === 'mill')
        return millChecks(geometry, setup ?? {}, limits ?? {});
    if (name === 'laser')
        return laserChecks(geometry, limits ?? {});
    if (name === 'sheet')
        return sheetChecks(geometry, limits ?? {});
    throw Error(`no process "${name}": one of ${PROCESSES.join(', ')}`);
}
