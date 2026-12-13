/**
 * THE G1'S OWN MODEL OF ITS BODY (docs/g1.md § the controller, § the skills' executor): what its controllers compute from
 * its encoders and its IMU, as Unitree's own controllers do from the robot's URDF. It is read from the scene's lowered
 * robot (sim-bodies.js lowerBodyRobot: one body per link at its centre of mass, one revolute constraint per joint), so
 * the controller's model and the engine's body are the same numbers.
 *
 *   fk(root, angles)        where every link is for the pelvis's pose and the joints' angles (the engine's: 0 where the
 *                           model is drawn)
 *   com(poses)              the whole body's centre of mass, and each foot's sole
 *   gravity(poses, side)    the torque each arm joint needs to hold the arm (and what its hand holds) against gravity
 *   hand(poses, side, pt)   a hand's frame: a point of the hand (mm, the wrist yaw link's MJCF frame) and its axes
 *   reachArm(...)           damped least squares of the arm chain to a hand point (and its axes), within the joints' ranges
 *
 * Pure: no DOM, no network, no engine.
 */
import { bodyId } from './sim-bodies.js';

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.hypot(a[0], a[1], a[2]);
export const rotv = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
export const qmul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
const qaxis = ([x, y, z], t) => { const n = Math.hypot(x, y, z) || 1, s = Math.sin(t / 2) / n; return [x * s, y * s, z * s, Math.cos(t / 2)]; };
export const qinv = q => [-q[0], -q[1], -q[2], q[3]];
const G = 9.81;

/** The arm's joints, shoulder to wrist (the chain the arm SDK moves for a hand), and the waist's. */
export const ARM = Object.freeze(['shoulder_pitch', 'shoulder_roll', 'shoulder_yaw', 'elbow', 'wrist_roll', 'wrist_pitch', 'wrist_yaw']);
export const armJoints = side => ARM.map(j => `${side}_${j}_joint`);
/** A Dex3-1's links a guarded close reads (the tips of its thumb and two fingers) and its palm. */
export const FINGER_TIPS = Object.freeze({ thumb: 'hand_thumb_2_link', index: 'hand_index_1_link', middle: 'hand_middle_1_link' });

/**
 * The model of unit `unit` from a resolved scene (its robot lowered as bodies) and its definition (the joints' MJCF
 * axes). → { unit, root, cons (parent first), byChild, mass, total, hand: { <side>: { body, R0, origin } } }.
 */
export function bodyModel(scene, definition, unit) {
    const prefix = `${unit}-`, bodies = new Map((scene.bodies ?? []).filter(b => b.id.startsWith(prefix) && b.nodes).map(b => [b.id, b]));
    const all = (scene.constraints ?? []).filter(c => c.type === 'revolute' && bodies.has(c.a) && bodies.has(c.b));
    const root = bodyId(unit, 'pelvis');
    if (!bodies.has(root))
        throw Error(`unit ${unit}: the scene has no ${root} (its robot is not lowered as bodies)`);
    const cons = [], byChild = new Map(), seen = new Set([root]);
    const walk = parent => { for (const c of all)
        if (c.a === parent && !seen.has(c.b)) {
            seen.add(c.b);
            cons.push(c);
            byChild.set(c.b, c);
            walk(c.b);
        } };
    walk(root);
    const mass = new Map([...bodies].map(([id, b]) => [id, b.mass ?? 0]));
    const total = [...mass.values()].reduce((a, b) => a + b, 0);
    const links = new Map((definition.links ?? []).filter(l => l.joint).map(l => [l.node, l]));
    const dyn = (definition.channels ?? []).find(c => c.id === 'joints')?.dynamics ?? definition.dynamics;
    const com = node => (dyn.bodies ?? []).find(b => b.node === node)?.com_mm?.map(v => v / 1000);
    // A hand's link frame (the MJCF's wrist yaw link) in the drawn pose: its x along the wrist's roll axis, y its pitch
    // axis, z its yaw axis, as Unitree's MJCF has them; its origin the yaw joint's
    const hand = {};
    for (const side of ['left', 'right']) {
        const ax = j => links.get(`${side}_wrist_${j}_link`)?.joint?.axis;
        const x = ax('roll'), y = ax('pitch'), z = ax('yaw'), o = links.get(`${side}_wrist_yaw_link`)?.joint?.origin_mm?.map(v => v / 1000);
        const c = com(`${side}_wrist_yaw_link`);
        if (x && y && z && o && c)
            hand[side] = { body: bodyId(unit, `${side}_wrist_yaw_link`), cols: [x, y, z], origin: sub(o, c) };
    }
    return { unit, root, cons, byChild, mass, total, hand, prefix };
}

/** Where each link is ({ <body>: { p, q } }) for the pelvis's pose and the joints' angles ({ <constraint>: rad }). */
export function fk(model, rootPose, angles, { from = null, only = null } = {}) {
    const out = from ? new Map(from) : new Map([[model.root, rootPose]]);
    for (const c of model.cons) {
        if (only && !only.has(c.b))
            continue;
        const P = out.get(c.a);
        if (!P)
            continue;
        const q = qmul(P.q, qaxis(c.axis, angles[c.id] ?? 0)), anchor = add(P.p, rotv(P.q, c.anchor_a));
        out.set(c.b, { p: sub(anchor, rotv(q, c.anchor_b)), q });
    }
    return out;
}

/** The centre of mass (m, in the frame of the poses) and the soles' centres (each foot's body, as placed). */
export function comOf(model, poses, extra = []) {
    let c = [0, 0, 0], m = 0;
    for (const [id, k] of model.mass) {
        const p = poses.get(id)?.p;
        if (p) {
            c = add(c, scale(p, k));
            m += k;
        }
    }
    for (const e of extra) {
        c = add(c, scale(e.p, e.mass));
        m += e.mass;
    }
    return scale(c, 1 / m);
}

/**
 * The upper body's centre of mass (everything but the legs: the pelvis, waist, torso, arms and hands) in the pelvis's
 * axes, from the middle of the two hip pitch joints, for the joints' angles ({ <constraint>: rad }): what the walking
 * policy was trained with as one rigid body (docs/g1.md § the controller, the upper body's centre of mass). `payload`:
 * what the hands hold, [{ body (a hand's link), local (m, in that link's frame), kg }], weighed in with the links.
 */
export function upperComOf(model, angles, payload = []) {
    const poses = fk(model, { p: [0, 0, 0], q: [0, 0, 0, 1] }, angles), hips = model.cons.filter(c => c.a === model.root && /-hip-pitch-/.test(c.b));
    const legs = new Set(hips.flatMap(c => [...below(model, c.b)]));
    let c = [0, 0, 0], m = 0;
    for (const [id, k] of model.mass)
        if (!legs.has(id) && poses.get(id)) {
            c = add(c, scale(poses.get(id).p, k));
            m += k;
        }
    for (const { body, local, kg } of payload) {
        const P = poses.get(body);
        if (P && kg > 0) {
            c = add(c, scale(add(P.p, rotv(P.q, local)), kg));
            m += kg;
        }
    }
    const mid = scale(hips.reduce((a, h) => add(a, h.anchor_a), [0, 0, 0]), 1 / (hips.length || 1));
    return sub(scale(c, 1 / m), mid);
}

/** A hand's frame: a point of it (mm, its MJCF wrist yaw link's frame) in the poses' frame, and the link's axes. */
export function handFrame(model, poses, side, point_mm = [0, 0, 0]) {
    const h = model.hand[side], P = poses.get(h.body);
    const local = add(h.origin, h.cols.reduce((a, col, i) => add(a, scale(col, point_mm[i] / 1000)), [0, 0, 0]));
    return { p: add(P.p, rotv(P.q, local)), x: rotv(P.q, h.cols[0]), y: rotv(P.q, h.cols[1]), z: rotv(P.q, h.cols[2]) };
}

/** The bodies that hang below a link (itself and all after it in the tree). */
function below(model, body) {
    const out = new Set([body]);
    for (const c of model.cons)
        if (out.has(c.a))
            out.add(c.b);
    return out;
}

/**
 * The torque (N m) each joint of a chain needs to hold what hangs from it still against gravity, in the poses' frame
 * (z up): the links below it and `load` ({ body, p, mass }: a part a hand holds, at its centre), and with a load's
 * `push` (N, a vector) the torque that pushes with that force at p (a palm's squeeze).
 */
export function gravityTorques(model, poses, joints, loads = []) {
    const out = {};
    for (const id of joints) {
        const c = model.cons.find(x => x.id === id);
        if (!c)
            continue;
        const P = poses.get(c.a), axis = rotv(P.q, c.axis), at = add(P.p, rotv(P.q, c.anchor_a));
        const set = below(model, c.b);
        let tau = 0;
        for (const b of set) {
            const p = poses.get(b)?.p;
            if (p)
                tau += dot(cross(sub(p, at), [0, 0, -G * model.mass.get(b)]), axis);
        }
        for (const l of loads)
            if (set.has(l.body)) {
                tau += dot(cross(sub(l.p, at), [0, 0, -G * (l.mass ?? 0)]), axis);
                // a push the link gives at p (N, the world's axes): the joint's share of Jᵀ F
                if (l.push)
                    tau -= dot(cross(sub(l.p, at), l.push), axis);
            }
        out[id] = -tau;
    }
    return out;
}

/** Solve a small symmetric positive system (Gaussian elimination with pivoting). */
function solve(A, b) {
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let r = i + 1; r < n; r++)
            if (Math.abs(M[r][i]) > Math.abs(M[p][i]))
                p = r;
        [M[i], M[p]] = [M[p], M[i]];
        const d = M[i][i] || 1e-12;
        for (let r = 0; r < n; r++) {
            if (r === i)
                continue;
            const f = M[r][i] / d;
            for (let k = i; k <= n; k++)
                M[r][k] -= f * M[i][k];
        }
    }
    return M.map((r, i) => r[n] / (r[i] || 1e-12));
}

/**
 * Damped least squares of an arm (pure). `poses`: the body's links now (fk); `angles`: the joints' angles now; `side`;
 * `goal`: { p (m), point_mm, axes?: { x?, y? } (unit vectors the link's x and y are turned to) }, in the poses' frame;
 * `limits`: { <constraint>: [lo, hi] } (engine angles). → { angles: { <constraint>: rad }, err_m, err_rad }.
 */
export function reachArm(model, poses, angles, side, goal, { limits = {}, iterations = 30, lambda = 0.04, w_rot = 0.25, rest = null, w_rest = 0.1 } = {}) {
    const chain = armJoints(side).map(n => bodyId(model.unit, n));
    const cons = chain.map(id => model.cons.find(c => c.id === id));
    const only = below(model, cons[0].b);
    const base = new Map([...poses].filter(([id]) => !only.has(id)));
    const q = Object.fromEntries(chain.map(id => [id, angles[id] ?? 0]));
    const clamp = (id, v) => { const r = limits[id]; return r ? Math.min(r[1], Math.max(r[0], v)) : v; };
    const errOf = Q => {
        const P = fk(model, null, { ...angles, ...Q }, { from: base, only }), f = handFrame(model, P, side, goal.point_mm ?? [0, 0, 0]);
        const e = sub(goal.p, f.p);
        let r = [0, 0, 0];
        if (goal.axes?.x)
            r = add(r, cross(f.x, goal.axes.x));
        if (goal.axes?.y)
            r = add(r, cross(f.y, goal.axes.y));
        return { e, r, f };
    };
    let cur = errOf(q);
    for (let it = 0; it < iterations; it++) {
        const ev = [...cur.e, ...(goal.axes ? cur.r.map(v => v * w_rot) : [])];
        if (norm(cur.e) < 2e-4 && (!goal.axes || norm(cur.r) < 2e-3))
            break;
        // the Jacobian by each joint's own axis: d(point)/dq = axis × (point − anchor), d(turn)/dq = axis
        const P = fk(model, null, { ...angles, ...q }, { from: base, only });
        const J = cons.map(c => {
            const A = P.get(c.a), axis = rotv(A.q, c.axis), at = add(A.p, rotv(A.q, c.anchor_a));
            const dp = cross(axis, sub(cur.f.p, at));
            return goal.axes ? [...dp, ...axis.map(v => v * w_rot)] : dp;
        });
        // (J Jᵀ + λ² I) y = e, dq = Jᵀ y; a joint at its range's end that the step would push past it is taken out of
        // the Jacobian and the step solved again with the others (clamped, it would stall the solve there)
        const m = ev.length, out = new Set();
        let d = null;
        for (let pass = 0; pass < 3; pass++) {
            const Jx = J.map((col, j) => (out.has(j) ? col.map(() => 0) : col));
            const JJt = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, k) => Jx.reduce((s, col) => s + col[i] * col[k], 0) + (i === k ? lambda * lambda : 0)));
            const y = solve(JJt, ev);
            // a pull toward the rest pose in the task's null space: it keeps the arm in its natural branch (away from
            // its joints' ends) without moving the hand
            const z = chain.map((id, j) => (rest && !out.has(j) ? w_rest * ((rest[id] ?? 0) - q[id]) : 0));
            const y2 = rest ? solve(JJt, Array.from({ length: m }, (_, i) => Jx.reduce((s, col, j) => s + col[i] * z[j], 0))) : null;
            d = chain.map((id, j) => {
                let v = Jx[j].reduce((s, x, i) => s + x * y[i], 0);
                if (y2)
                    v += z[j] - Jx[j].reduce((s, x, i) => s + x * y2[i], 0);
                return Math.max(-0.3, Math.min(0.3, v));
            });
            const blocked = chain.map((id, j) => j).filter(j => { const r = limits[chain[j]], v = q[chain[j]] + d[j]; return !out.has(j) && r && (v < r[0] || v > r[1]); });
            if (!blocked.length)
                break;
            blocked.forEach(j => out.add(j));
        }
        chain.forEach((id, j) => { q[id] = clamp(id, q[id] + d[j]); });
        cur = errOf(q);
    }
    return { angles: q, err_m: norm(cur.e), err_rad: norm(cur.r), at: cur.f.p };
}
