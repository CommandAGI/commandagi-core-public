/**
 * A simulation's renderer as Gaussian splats (docs/formats.md § simulations, "splats"): the scene's bodies and its
 * robots' links, each a shape the viewer draws, covered by splats at a seeded sample of its surface and posed by each
 * frame. A run records them as a `splats` stream (bytes.js), one frame per recorded step, in the .splat layout
 * (geo-core splats.ts); a graph reads that stream as a node's set-valued history (node-history.js) and a surrogate
 * predicts it (surrogates.js, kind `set`). Pure: arithmetic over typed arrays.
 *
 * What a splat is here, and what it is not:
 *   - the shape a viewer draws: a body's `shape` (sim-mesh.js shapeMesh), a robot link's collision pieces (linkPieces,
 *     the pieces a viewer draws when no look is read). Not a photoreal capture: no view-dependent colour, no fitted
 *     opacity, no learnt Gaussians.
 *   - a flat disc on the surface: its normal is the triangle's, its two tangent standard deviations are half the
 *     spacing of the piece's splats (√(area / splats) / 2), its thickness a tenth of that.
 *   - its colour is the piece's colour lit by one fixed light (a Lambert term, `SPLAT_LIGHT`), as a capture bakes the
 *     light it was taken in; the arm, which declares no colour, is `ROBOT_COLOR`.
 *   - the same splats every frame: each is attached to one piece at one point, so splat i of one frame is splat i of
 *     the next. A surrogate may read that correspondence; a capture's splats would have none.
 *   - which splats: `count` in all, spread over the pieces by area, each piece at least `floor`; a fixed body is cut to
 *     `bounds` (the ground is not the scene's subject).
 *
 * The records, and the metrics a set surrogate is scored by, are in ./splats.js.
 */
import { shapeMesh, linkPieces } from './sim-mesh.js';
import { forward, quatOf, matrixOf } from './sim-robots.js';
import { rng } from './sim-particles.js';
import { emptySplats } from './splats.js';

const unit = a => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
export const SPLAT_LIGHT = Object.freeze(unit([0.35, -0.45, 0.82]));
export const SPLAT_AMBIENT = 0.4;
export const ROBOT_COLOR = Object.freeze([0.95, 0.62, 0.18]);

// ── the scene's pieces, the template, a frame's splats ───────────────────────────────────────────────────────────

/** Triangles of a { positions, normals } mesh with their areas. */
function triangles(mesh) {
    const P = mesh.positions, out = [];
    for (let i = 0; i + 8 < P.length; i += 9) {
        const a = [P[i], P[i + 1], P[i + 2]], b = [P[i + 3], P[i + 4], P[i + 5]], c = [P[i + 6], P[i + 7], P[i + 8]];
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n);
        if (l > 1e-12)
            out.push({ a, b, c, n: n.map(v => v / l), area: l / 2 });
    }
    return out;
}
/**
 * What a scene's renderer draws: each body (its shape, posed by `body.<id>.*`) and each link of each robot (its
 * pieces merged, posed by the robot's forward kinematics at `robot.<id>.<joint>.q`). `robots`: [{ id, model, place }]
 * (sim-robots.js robotModel and placement). → [{ key, fixed, color, tris, body? | robot + joint }].
 */
export function splatPieces(scene, robots = []) {
    const out = [];
    for (const b of scene.bodies ?? [])
        out.push({ key: `body:${b.id}`, body: b.id, fixed: b.type === 'fixed', color: b.color ?? [0.7, 0.7, 0.7], tris: triangles(shapeMesh(b.shape)) });
    for (const r of robots)
        r.model.links.forEach((l, li) => {
            const tris = linkPieces(r.model, l).flatMap(h => triangles(shapeMesh({ type: 'hull', points: h })));
            out.push({ key: `robot:${r.id}:${li}`, robot: r.id, joint: l.joint, fixed: false, color: ROBOT_COLOR, tris });
        });
    return out;
}
/** Each piece's pose at a frame (`get(name)` reads a field): [{ p, R }] (R row-major, the piece's frame in the world). */
export function piecePoses(pieces, robots, get) {
    const fk = new Map();
    for (const r of robots) {
        const q = Float64Array.from(r.model.joints.map(j => get(`robot.${r.id}.${j.name}.q`)));
        fk.set(r.id, forward(r.model, q, r.place));
    }
    return pieces.map(p => {
        if (p.body !== undefined) {
            const f = k => get(`body.${p.body}.${k}`);
            return { p: [f('x'), f('y'), f('z')], R: matrixOf([f('qx'), f('qy'), f('qz'), f('qw')]) };
        }
        const f = fk.get(p.robot).frames[p.joint];
        return { p: f.p, R: f.R };
    });
}
const mv = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
const inside = (b, p) => !b || p.every((v, k) => v >= b.min[k] && v <= b.max[k]);
/** The quaternion (w, x, y, z) that turns z onto the unit vector n. */
function zTo(n) {
    const d = n[2];
    if (d < -1 + 1e-9)
        return [0, 1, 0, 0];
    const w = 1 + d, q = [w, -n[1], n[0], 0], m = Math.hypot(...q);
    return q.map(v => v / m);
}
const qmul = (a, b) => [a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3], a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2], a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1], a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0]];
/**
 * Which splats a scene is drawn with: `count` points on its pieces' surfaces, by area, each piece at least `floor`
 * (none for a piece with no surface in `bounds`), a fixed piece cut to `bounds` ({ min, max }, world metres) at its
 * pose `poses` (the first frame's). The same `seed` gives the same splats. → { count, splats: [{ piece, p, n, q, sigma }] }
 * (p, n, q in the piece's own frame).
 */
export function splatTemplate(pieces, poses, { count, seed = 1, floor = 12, bounds = null } = {}) {
    if (!(Number.isInteger(count) && count >= 1))
        throw Error('a splat template needs a whole count of splats');
    const r = rng(seed), point = t => { let u = r(), v = r(); if (u + v > 1) { u = 1 - u; v = 1 - v; } return t.a.map((a, k) => a + u * (t.b[k] - a) + v * (t.c[k] - a)); };
    const pick = (cum, total) => { const x = r() * total; let lo = 0, hi = cum.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < x) lo = m + 1; else hi = m; } return lo; };
    const draws = pieces.map((pc, i) => {
        const cum = [];
        let total = 0;
        for (const t of pc.tris)
            cum.push(total += t.area);
        const world = p => { const w = mv(poses[i].R, p); return [w[0] + poses[i].p[0], w[1] + poses[i].p[1], w[2] + poses[i].p[2]]; };
        const sample = () => { const t = pc.tris[pick(cum, total)]; return { p: point(t), n: t.n }; };
        if (!pc.fixed || !bounds || !total)
            return { area: total, sample };
        // A fixed piece: the share of its surface inside the bounds, by a seeded estimate.
        let kept = 0;
        for (let k = 0; k < 2000; k++)
            kept += inside(bounds, world(sample().p));
        return { area: total * kept / 2000, sample: () => { for (let k = 0; k < 10000; k++) { const s = sample(); if (inside(bounds, world(s.p))) return s; } throw Error(`${pc.key}: no point of it inside the bounds`); } };
    });
    const live = draws.map((d, i) => (d.area > 0 ? i : -1)).filter(i => i >= 0);
    if (live.length * floor > count)
        throw Error(`${count} splats are fewer than ${floor} for each of the ${live.length} pieces`);
    const total = live.reduce((s, i) => s + draws[i].area, 0), spare = count - live.length * floor;
    const share = live.map(i => spare * draws[i].area / total), n = new Map(live.map((i, k) => [i, floor + Math.floor(share[k])]));
    // Largest remainders take the splats rounding left over, so the count is exact.
    const left = count - [...n.values()].reduce((a, b) => a + b, 0);
    live.map((i, k) => [i, share[k] - Math.floor(share[k])]).sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, left).forEach(([i]) => n.set(i, n.get(i) + 1));
    const splats = [];
    for (const i of live) {
        const k = n.get(i), sigma = Math.sqrt(draws[i].area / k) / 2;
        for (let j = 0; j < k; j++) {
            const s = draws[i].sample();
            splats.push({ piece: i, p: s.p, n: s.n, q: zTo(s.n), sigma });
        }
    }
    return { count, splats };
}
/** A frame's splats: the template posed by `poses` (piecePoses), each lit by SPLAT_LIGHT. → columns (emptySplats). */
export function poseSplats(template, pieces, poses) {
    const c = emptySplats(template.count), rq = poses.map(x => { const [qx, qy, qz, qw] = quatOf(x.R); return [qw, qx, qy, qz]; });
    template.splats.forEach((s, i) => {
        const P = poses[s.piece], w = mv(P.R, s.p), n = mv(P.R, s.n), q = qmul(rq[s.piece], s.q), lit = SPLAT_AMBIENT + (1 - SPLAT_AMBIENT) * Math.max(0, n[0] * SPLAT_LIGHT[0] + n[1] * SPLAT_LIGHT[1] + n[2] * SPLAT_LIGHT[2]);
        const col = pieces[s.piece].color;
        for (let k = 0; k < 3; k++) {
            c.positions[i * 3 + k] = w[k] + P.p[k];
            c.colors[i * 4 + k] = Math.min(1, col[k] * lit);
        }
        c.colors[i * 4 + 3] = 1;
        c.scales.set([s.sigma, s.sigma, s.sigma / 10], i * 3);
        c.rotations.set(q, i * 4);
    });
    return c;
}
