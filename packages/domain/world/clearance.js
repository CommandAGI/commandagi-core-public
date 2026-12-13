/**
 * Clearance between a machine's links (docs/formats.md § coupled limits, clearance). Pure: no DOM.
 *
 * A device definition that declares `links` (docs/devices.md § links) and collision hulls for them (`dynamics.bodies[]
 * .hulls_mm` for each jointed link, `dynamics.base_hulls_mm` for the fixed base; convex point sets in the model's frame
 * as drawn, each containing its CAD part) can declare a limit as a distance: two sets of links must stay at least
 * `min_mm` apart. The distance at a pose is forward kinematics (pose.js linkTransforms) and GJK between every hull of one
 * set and every hull of the other.
 *
 * Over a box of poses (each joint anywhere in a span: where a joint may be on its way), the least distance is bounded
 * from below: at the box's centre the distance is d, and no point of a hull moves further than Σ |half span| × reach
 * (the reach of a hull from a joint: its bounding sphere's radius plus the fixed lengths from the joint's origin down
 * the chain to it). A joint that both sets hang from moves both rigidly and is left out. A box whose bound is below
 * `min_mm` is split along the joint that moves the hulls most, until every piece clears or a piece's centre does not
 * (it breaks), or the budget of pieces is spent (it may break: the safe side, a refusal, never a pass).
 */
import { linkTransforms } from './pose.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const norm = a => Math.hypot(a[0], a[1], a[2]);

/** The point of a convex set (its points) farthest along d. */
function support(points, d) {
    let best = points[0], bd = dot(best, d);
    for (let i = 1; i < points.length; i++) {
        const v = dot(points[i], d);
        if (v > bd) {
            bd = v;
            best = points[i];
        }
    }
    return best;
}
/** The point of segment ab closest to the origin, and the vertices it needs. */
function onSegment(a, b) {
    const ab = sub(b, a), t = -dot(a, ab) / (dot(ab, ab) || 1);
    if (t <= 0)
        return [a, [a]];
    if (t >= 1)
        return [b, [b]];
    return [add(a, scale(ab, t)), [a, b]];
}
/** The point of triangle abc closest to the origin, and the vertices it needs (Ericson, Real-Time Collision Detection 5.1.5). */
function onTriangle(a, b, c) {
    const ab = sub(b, a), ac = sub(c, a), ap = scale(a, -1);
    const d1 = dot(ab, ap), d2 = dot(ac, ap);
    if (d1 <= 0 && d2 <= 0)
        return [a, [a]];
    const bp = scale(b, -1), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3)
        return [b, [b]];
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0)
        return [add(a, scale(ab, d1 / (d1 - d3))), [a, b]];
    const cp = scale(c, -1), d5 = dot(ab, cp), d6 = dot(ac, cp);
    if (d6 >= 0 && d5 <= d6)
        return [c, [c]];
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0)
        return [add(a, scale(ac, d2 / (d2 - d6))), [a, c]];
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0)
        return [add(b, scale(sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)))), [b, c]];
    const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
    return [add(a, add(scale(ab, v), scale(ac, w))), [a, b, c]];
}
/** The point of tetrahedron abcd closest to the origin (null: the origin is inside), and the vertices it needs. */
function onTetrahedron(a, b, c, d) {
    // The origin is outside a face when it is on the other side of it from the fourth vertex.
    const outside = (p, q, r, s) => {
        const n = cross(sub(q, p), sub(r, p));
        return dot(scale(p, -1), n) * dot(sub(s, p), n) < 0;
    };
    let best = null;
    for (const [p, q, r, s] of [[a, b, c, d], [a, c, d, b], [a, d, b, c], [b, d, c, a]]) {
        if (!outside(p, q, r, s))
            continue;
        const got = onTriangle(p, q, r);
        if (!best || dot(got[0], got[0]) < dot(best[0], best[0]))
            best = got;
    }
    return best;
}
/**
 * The distance between two convex sets given by their points (GJK on their Minkowski difference). 0 when they meet;
 * never more than the true distance by more than `tol` (mm).
 */
export function hullDistance(A, B, tol = 1e-6) {
    const s = d => sub(support(A, d), support(B, scale(d, -1)));
    let simplex = [sub(A[0], B[0])], v = simplex[0];
    for (let i = 0; i < 64; i++) {
        const vv = dot(v, v);
        if (vv < 1e-18)
            return 0;
        const w = s(scale(v, -1));
        // v · w bounds the distance from below (w is on the set's surface toward the origin): converged when they agree.
        if (vv - dot(v, w) <= tol * Math.max(1, Math.sqrt(vv)))
            return Math.sqrt(vv);
        simplex.push(w);
        const got = simplex.length === 2 ? onSegment(simplex[0], simplex[1]) : simplex.length === 3 ? onTriangle(simplex[0], simplex[1], simplex[2]) : onTetrahedron(simplex[0], simplex[1], simplex[2], simplex[3]);
        if (!got)
            return 0;
        const next = got[0];
        if (dot(next, next) >= vv)
            return Math.sqrt(vv);
        [v, simplex] = [next, got[1]];
    }
    return Math.sqrt(dot(v, v));
}
/** A point set's bounding sphere (the centre of its box, the farthest point): { c, r }. */
export function sphereOf(points) {
    const lo = [0, 1, 2].map(k => Math.min(...points.map(p => p[k]))), hi = [0, 1, 2].map(k => Math.max(...points.map(p => p[k])));
    const c = lo.map((v, k) => (v + hi[k]) / 2);
    return { c, r: Math.max(...points.map(p => norm(sub(p, c)))) };
}

/**
 * The collision geometry a definition declares: { links (its `links`), hulls: Map(node -> [{ points, c, r }]) }, or
 * null when it declares no hull.
 */
export function geometryOf(def) {
    const links = Array.isArray(def?.links) ? def.links : [];
    const hulls = new Map();
    const put = (node, list, where) => {
        if (list === undefined)
            return;
        if (!Array.isArray(list) || !list.every(h => Array.isArray(h) && h.length >= 4 && h.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))))
            throw Error(`${where}: each hull is 4 or more points [x, y, z] in mm`);
        hulls.set(node, list.map(points => ({ points, ...sphereOf(points) })));
    };
    for (const [i, b] of (def?.dynamics?.bodies ?? []).entries())
        put(b?.node, b?.hulls_mm, `dynamics.bodies[${i}] (${b?.node})`);
    const root = links.find(l => l.parent === undefined)?.node;
    if (root !== undefined)
        put(root, def?.dynamics?.base_hulls_mm, 'dynamics.base_hulls_mm');
    return links.length && hulls.size ? { links, hulls } : null;
}

/**
 * A clearance rule made ready to check: `between` is two lists of link nodes, `min_mm` the least distance. `channels`
 * are the unit's channels (their joint maps give each joint's home steps). → { pairs, joints: ['<channel>.<joint>'],
 * at(pose), over(box) } where a pose is { '<channel>.<joint>': steps } and a box { '<channel>.<joint>': [lo, hi] }.
 */
export function clearanceCheck(geometry, between, min_mm, channels, where = 'clearance') {
    const { links, hulls } = geometry, byNode = new Map(links.map(l => [l.node, l]));
    const chain = node => {
        const out = [];
        for (let l = byNode.get(node); l; l = l.parent === undefined ? null : byNode.get(l.parent))
            out.push(l);
        return out;
    };
    const sets = between.map(set => set.map(n => {
        if (!byNode.has(n))
            throw Error(`${where}: no link ${n} in the definition's links`);
        if (!hulls.get(n)?.length)
            throw Error(`${where}: link ${n} has no collision hull (dynamics.bodies[].hulls_mm, or dynamics.base_hulls_mm for the base)`);
        return n;
    }));
    if (sets[0].some(n => sets[1].includes(n)))
        throw Error(`${where}: a link is on both sides`);
    // A joint both sides hang from moves them together: it does not change the distance.
    const jointsOf = node => chain(node).filter(l => l.joint);
    const shared = n => new Set(jointsOf(n).map(l => l.node));
    const cj = l => channels.find(c => c.id === l.joint.channel)?.joints?.find(x => x.name === l.joint.name);
    const joints = new Map();
    const pairs = [];
    for (const a of sets[0])
        for (const b of sets[1]) {
            const common = new Set([...shared(a)].filter(x => shared(b).has(x)));
            // Each hull's reach from each joint that moves it: its sphere plus the fixed lengths down the chain.
            const reachOf = node => {
                const own = jointsOf(node).filter(l => !common.has(l.node));
                return hulls.get(node).map(h => {
                    let r = h.r + norm(sub(h.c, own[0]?.joint.origin_mm ?? h.c));
                    const out = [];
                    for (let i = 0; i < own.length; i++) {
                        const l = own[i], j = cj(l), key = `${l.joint.channel}.${l.joint.name}`;
                        // A servo-bus joint is in raw steps (per_turn); a leg bridge's joint is in radians (units rad).
                        const steps = l.joint.per_turn > 0 && j, radians = l.joint.per_turn === undefined && l.joint.units === 'rad';
                        if (l.joint.type !== 'revolute' || !(steps || radians))
                            throw Error(`${where}: ${l.node}'s joint must be revolute, in raw steps (per_turn) on a servo-bus channel's joint map or in radians (units rad)`);
                        if (i > 0)
                            r += norm(sub(own[i - 1].joint.origin_mm, l.joint.origin_mm));
                        joints.set(key, { key, perStep: steps ? 2 * Math.PI / l.joint.per_turn : 1 });
                        out.push({ key, r });
                    }
                    return { node, h, reach: out };
                });
            };
            const A = reachOf(a), B = reachOf(b);
            for (const x of A)
                for (const y of B)
                    pairs.push([x, y]);
        }
    const keys = [...joints.keys()];
    const posed = (h, m) => h.points.map(p => add(m.R.map(r => dot(r, p)), m.p));
    const values = pose => {
        const out = {};
        for (const [k, v] of Object.entries(pose)) {
            const i = k.indexOf('.');
            (out[k.slice(0, i)] ??= {})[k.slice(i + 1)] = v;
        }
        return out;
    };
    /**
     * The least distance at a pose; and, over the box around it (`half`: each joint's half span), the least distance less
     * how far the pair may move (slack) and the pair that has it. With `need` (the bound that matters), a pair whose
     * spheres keep it `need` apart is skipped and the search stops at the first pair closer than `need`.
     */
    const distance = (pose, half = {}, need = null) => {
        const { nodes } = linkTransforms(links, values(pose), channels);
        const centres = new Map(), points = new Map(), moved = new Map();
        const centre = x => {
            let c = centres.get(x.h);
            if (!c) {
                const m = nodes.get(x.node);
                centres.set(x.h, c = add(m.R.map(r => dot(r, x.h.c)), m.p));
            }
            return c;
        };
        const pointsOf = x => {
            let p = points.get(x.h);
            if (!p)
                points.set(x.h, p = posed(x.h, nodes.get(x.node)));
            return p;
        };
        const moves = x => {
            let v = moved.get(x);
            if (v === undefined)
                moved.set(x, v = x.reach.reduce((s, j) => s + (half[j.key] ?? 0) * joints.get(j.key).perStep * j.r, 0));
            return v;
        };
        let least = Infinity, slack = Infinity, worst = null;
        for (const [x, y] of pairs) {
            const m = moves(x) + moves(y);
            // The spheres alone keep this pair apart by what matters everywhere in the box.
            if (norm(sub(centre(x), centre(y))) - x.h.r - y.h.r - m >= (need ?? least))
                continue;
            const d = hullDistance(pointsOf(x), pointsOf(y));
            if (d < least)
                least = d;
            if (d - m < slack) {
                slack = d - m;
                worst = [x, y];
            }
            if (need !== null && least < need)
                break;
        }
        return { least, slack, worst };
    };
    return {
        joints: keys,
        /** The least distance at a pose (mm). */
        distanceAt: pose => distance(pose).least,
        /** Whether a pose is closer than min_mm. */
        at: pose => distance(pose, {}, min_mm).least < min_mm,
        /** Whether some pose in the box may be closer than min_mm (budget: pieces of the box tried). */
        over(box, budget = 400) {
            const stack = [box];
            let tried = 0;
            while (stack.length) {
                const b = stack.pop();
                if (++tried > budget)
                    return true;
                const centre = {}, half = {};
                for (const k of keys) {
                    const [lo, hi] = b[k];
                    centre[k] = (lo + hi) / 2;
                    half[k] = (hi - lo) / 2;
                }
                const { least, slack, worst } = distance(centre, half, min_mm);
                if (least < min_mm)
                    return true;
                if (slack >= min_mm)
                    continue;
                // Split along the joint that moves the closest pair most.
                let split = null, most = -1;
                for (const j of [...worst[0].reach, ...worst[1].reach]) {
                    const v = half[j.key] * joints.get(j.key).perStep * j.r;
                    if (v > most) {
                        most = v;
                        split = j.key;
                    }
                }
                if (!(half[split] * joints.get(split).perStep >= Math.PI / 4096))
                    return true;
                const [lo, hi] = b[split], mid = (lo + hi) / 2;
                stack.push({ ...b, [split]: [lo, mid] }, { ...b, [split]: [mid, hi] });
            }
            return false;
        }
    };
}
