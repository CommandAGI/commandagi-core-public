/**
 * A SCENE AS A GPU BATCH (docs/formats.md § where a session runs, "a branch"): a scene and a saved state compiled into
 * what the GPU job's program builds an Alloy batch from (deployments/workloads/gpu-job/sim_branch.py). The batch
 * starts where the save is: each body at its saved pose, each robot built at its saved joints with its saved targets.
 *
 *   alloyBranch(scene, { devices, saved, seconds, worlds, vary? }) → branch.json's object
 *
 * Held: bodies of every shape (a hull as a convex mesh, a heightfield or a mesh fixed) with their saved speeds; robots,
 * each written as MJCF from its definition (sim-robots.js robotModel): a body a joint, its links' hulls as convex
 * meshes, its servos as position or speed actuators, with their saved rates; and the bodies constraints join, as one
 * MJCF model each (`groupMjcf`). Refused by name, each with its reason (`alloyGaps`): what the batch cannot represent.
 * The batch answers frames in the scene's own layout (world/sim.js simLayout), so its run reads as any run of the
 * scene; what it does not measure (a body's spin, the tool's pose) is NaN.
 */
import { resolveSim, simLayout, bodyPose, bodyIndex } from '../../domain/world/sim.js';
import { convexHull } from '../../domain/world/convex.js';
import { forward, placement, quatOf, robotModel } from '../../domain/world/sim-robots.js';
import { savedFrame, typed } from './sim-save.js';

const T = R => [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
const mv = (R, v) => [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
const mul = (A, B) => Array.from({ length: 9 }, (_, k) => { const i = Math.floor(k / 3), j = k % 3; return A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j]; });
const sub = (a, b) => a.map((x, i) => x - b[i]);
const num = x => (Math.abs(x) < 1e-12 ? 0 : Number(x.toPrecision(10)));
const list = v => v.map(num).join(' ');
/** MJCF's quaternion (w x y z) of a rotation matrix. */
const wxyz = R => { const [x, y, z, w] = quatOf(R); return [w, x, y, z]; };
/** A name inside MJCF as Alloy keeps it: letters, digits and underscores (it turns any other character into one). */
const esc = s => String(s).replace(/[^\w]/g, '_');

/** The constraint types the batch writes as MJCF joints, each as the joints MuJoCo has (a fixed one: the child welded on). */
const JOINT_KINDS = new Set(['fixed', 'revolute', 'prismatic', 'spherical', 'universal', 'cylindrical', 'planar']);
const PARTICLE_WHY = {
    cloth: 'Alloy lays out a cloth of its own, and its saved particles cannot be written into it',
    rod: 'Alloy lays out a rod of its own, and its saved nodes and holds (solder, pins, sockets) cannot be written into it',
    fluid: 'Alloy pours a liquid of its own, and its saved particles cannot be written into it',
    granular: 'Alloy has no granular set whose saved grains can be written into it',
    soft: 'Alloy has no soft body whose saved particles can be written into it'
};
/**
 * What the batch does not hold, each by name with its reason: [{ thing, why }], empty when it holds the scene. Nothing
 * is left out silently: a branch with any of these is refused, and says which.
 */
export function alloyGaps(scene, engaged = new Set()) {
    const gaps = [], no = (thing, why) => gaps.push({ thing, why });
    for (const c of scene.constraints ?? [])
        if (c.engage && !engaged.has(c.id))
            no(`mate ${c.id}`, 'it has not engaged, and the batch engages no mate when its anchors meet');
    for (const [key, what, why] of [['contacts', 'contact pairs', 'the batch mixes friction by its own rule, not a pair\'s'], ['grids', 'grid', 'the batch steps no fields'], ['systems', 'system', 'the batch steps no equations'],
        ['entities', 'entity', 'the batch steps no entities'], ['optics', 'optics bench', 'the batch traces no rays'], ['aircraft', 'aircraft', 'the batch flies no airframes']])
        for (const x of scene[key] ?? [])
            no(`${what} ${x.id ?? ''}`.trim(), why);
    for (const p of scene.particles ?? [])
        no(`particle set ${p.id} (${p.kind})`, PARTICLE_WHY[p.kind] ?? 'Alloy has no particle set whose saved particles can be written into it');
    for (const b of scene.bodies ?? []) {
        if (b.motion)
            no(`body ${b.id}`, 'it is moved by equations, which the batch does not evaluate');
        if (b.type !== 'fixed' && b.shape.type === 'hulls' && b.shape.pieces.length > 1 && !(scene.constraints ?? []).some(c => c.a === b.id || c.b === b.id))
            no(`body ${b.id}`, 'a free body of more than one convex piece is one object, which the batch adds as one convex mesh only');
    }
    for (const c of scene.constraints ?? []) {
        if (!JOINT_KINDS.has(c.type))
            no(`constraint ${c.id} (${c.type})`, c.type === 'screw' ? 'MuJoCo couples no turn to a slide by a pitch the batch can write' : 'a spring between two bodies is a tendon the batch does not write');
        else if (c.motor && 'torque' in c.motor)
            no(`constraint ${c.id}`, 'its torque is an equation, which the batch does not evaluate');
    }
    const loops = constraintGroups(scene, engaged).loops;
    for (const id of loops)
        no(`constraint ${id}`, 'it closes a loop of joints, which MJCF nests only as a tree');
    return gaps;
}

/**
 * The bodies the constraints join, as trees: [{ root, members, edges }] (`edges` in the order a walk from the root meets
 * them, each { c, parent, child }), and the ids of the constraints that would close a loop. A mate that has not engaged
 * joins nothing yet; one that has is a fixed weld (the save says which: `engaged`).
 */
export function constraintGroups(scene, engaged = null) {
    const cs = (scene.constraints ?? []).filter(c => !c.engage || engaged?.has(c.id)), adj = new Map(), seen = new Set(), groups = [], loops = [];
    for (const c of cs)
        for (const [x, y] of [[c.a, c.b], [c.b, c.a]])
            adj.set(x, [...(adj.get(x) ?? []), { c, other: y }]);
    const fixed = new Set((scene.bodies ?? []).filter(b => b.type === 'fixed').map(b => b.id));
    const order = [...adj.keys()].sort((a, b) => Number(fixed.has(b)) - Number(fixed.has(a)));
    const used = new Set();
    for (const start of order) {
        if (seen.has(start))
            continue;
        const g = { root: start, members: [start], edges: [] }, queue = [start];
        seen.add(start);
        while (queue.length) {
            const x = queue.shift();
            for (const { c, other } of adj.get(x) ?? []) {
                if (used.has(c.id))
                    continue;
                used.add(c.id);
                if (seen.has(other)) {
                    loops.push(c.id);
                    continue;
                }
                seen.add(other);
                g.members.push(other);
                g.edges.push({ c, parent: x, child: other });
                queue.push(other);
            }
        }
        groups.push(g);
    }
    return { groups, loops };
}

/** One body's shape as the batch adds it. */
function shapeOf(sh) {
    if (sh.type === 'box')
        return { type: 'box', half_extents: [sh.hx, sh.hy, sh.hz] };
    if (sh.type === 'sphere')
        return { type: 'sphere', radius: sh.r };
    if (sh.type === 'capsule' || sh.type === 'cylinder')
        return { type: sh.type, radius: sh.r, height: 2 * sh.half };
    if (sh.type === 'hull' || sh.type === 'hulls') {
        const hull = convexHull(sh.type === 'hull' ? sh.points : sh.pieces.flat());
        return { type: 'mesh', vertices: hull.points, faces: hull.faces };
    }
    if (sh.type === 'heightfield') {
        const vertices = [], faces = [], { nx, ny } = sh;
        for (let iy = 0; iy < ny; iy++)
            for (let ix = 0; ix < nx; ix++)
                vertices.push([(ix / (nx - 1) - 0.5) * sh.sx, (iy / (ny - 1) - 0.5) * sh.sy, sh.heights[iy * nx + ix]]);
        for (let iy = 0; iy + 1 < ny; iy++)
            for (let ix = 0; ix + 1 < nx; ix++) {
                const a = iy * nx + ix, b = a + 1, c = a + nx, d = c + 1;
                faces.push([a, b, d], [a, d, c]);
            }
        return { type: 'mesh', vertices, faces, collision: 'mesh' };
    }
    return { type: 'mesh', vertices: Array.from({ length: sh.vertices.length / 3 }, (_, i) => [sh.vertices[3 * i], sh.vertices[3 * i + 1], sh.vertices[3 * i + 2]]),
        faces: Array.from({ length: sh.indices.length / 3 }, (_, i) => [sh.indices[3 * i], sh.indices[3 * i + 1], sh.indices[3 * i + 2]]), collision: 'mesh' };
}

/** The links of one joint as one inertial (their masses, centres and inertias combined about the joint's frame). */
function inertialOf(links) {
    const mass = links.reduce((a, l) => a + l.mass, 0);
    if (!links.length || !(mass > 0))
        return '<inertial pos="0 0 0" mass="1e-4" diaginertia="1e-8 1e-8 1e-8"/>';
    const c = [0, 1, 2].map(k => links.reduce((a, l) => a + l.mass * l.com[k], 0) / mass), I = new Array(9).fill(0);
    for (const l of links) {
        const d = sub(l.com, c), dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        for (let i = 0; i < 3; i++)
            for (let j = 0; j < 3; j++)
                I[3 * i + j] += l.inertia[3 * i + j] + l.mass * ((i === j ? dd : 0) - d[i] * d[j]);
    }
    return `<inertial pos="${list(c)}" mass="${num(mass)}" fullinertia="${list([I[0], I[4], I[8], I[1], I[2], I[5]])}"/>`;
}

/**
 * A robot as MJCF, built at joints `q` (the model's order) so that each joint's 0 there is `q`: the batch's angles are
 * offsets from the saved ones, and its range and targets are shifted to match. Its links do not collide with each
 * other (contype 2, conaffinity 1), as in the engine.
 */
export function robotMjcf(entry, def, q) {
    const model = robotModel(def, entry.device), fk = forward(model, q, placement(entry)), meshes = [], kids = new Map();
    for (const j of model.joints)
        kids.set(j.parent, [...(kids.get(j.parent) ?? []), j]);
    const geoms = (hulls, tag) => hulls.map((h, i) => {
        const name = `${tag}-${i}`;
        meshes.push(`<mesh name="${name}" vertex="${list(h.flat())}"/>`);
        return `<geom type="mesh" mesh="${name}" contype="2" conaffinity="1" friction="0.5"/>`;
    }).join('');
    const body = (j, parent) => {
        const f = fk.frames[j.index], Rp = T(parent.R), pos = mv(Rp, sub(f.p, parent.p)), rel = mul(Rp, f.R);
        const at = mv(T(f.R), sub(fk.origins[j.index], f.p)), lo = j.lo - q[j.index], hi = j.hi - q[j.index], links = model.links.filter(l => l.joint === j.index);
        const joint = `<joint name="${esc(j.name)}" type="${j.prismatic ? 'slide' : 'hinge'}" pos="${list(at)}" axis="${list(j.axis)}" ${Number.isFinite(lo) && Number.isFinite(hi) ? `range="${num(lo)} ${num(hi)}" limited="true" ` : 'limited="false" '}damping="${num(j.damping ?? 0)}" armature="${num(j.armature ?? 0)}" frictionloss="${num(j.friction ?? 0)}"/>`;
        return `<body name="${esc(j.name)}-link" pos="${list(pos)}" quat="${list(wxyz(rel))}">${joint}${inertialOf(links)}${geoms(links.flatMap(l => l.hulls), `j${j.index}`)}${(kids.get(j.index) ?? []).map(k => body(k, f)).join('')}</body>`;
    };
    const base = fk.base, root = (kids.get(-1) ?? []).map(j => body(j, base)).join(''), baseGeoms = geoms(model.baseHulls, 'base');
    // A position servo to its target, or a speed servo (a wheel) to its speed; each at its torque limit.
    const force = j => (j.maxTorque ? ` forcerange="${num(-j.maxTorque)} ${num(j.maxTorque)}" forcelimited="true"` : '');
    const range = j => (Number.isFinite(j.lo) && Number.isFinite(j.hi) ? ` ctrlrange="${num(j.lo - q[j.index])} ${num(j.hi - q[j.index])}" ctrllimited="true"` : '');
    const actuators = model.joints.map(j => (j.velocity ? `<velocity name="${esc(j.name)}" joint="${esc(j.name)}" kv="${num(j.kv)}"${force(j)}/>` : `<position name="${esc(j.name)}" joint="${esc(j.name)}" kp="${num(j.kp)}" kv="${num(j.kv ?? 0)}"${range(j)}${force(j)}/>`)).join('');
    const mjcf = `<mujoco model="${esc(entry.id)}"><compiler angle="radian"/><asset>${meshes.join('')}</asset><worldbody><body name="base" pos="${list(base.p)}" quat="${list(wxyz(base.R))}">${inertialOf([])}${baseGeoms}${root}</body></worldbody><actuator>${actuators}</actuator></mujoco>`;
    return { mjcf, model };
}

const qrot = ([x, y, z, w]) => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit3 = v => { const n = Math.hypot(...v) || 1; return v.map(x => x / n); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** Two unit axes square to `a` and to each other. */
function perpendiculars(a) {
    const u = unit3(cross(a, Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return [u, cross(a, u)];
}
/** A body's geom (MJCF), its mass its own. */
function geomOf(b, meshes, gid) {
    const sh = b.shape, common = `${b.mass !== undefined ? `mass="${num(b.mass)}"` : `density="${num(b.density ?? 1000)}"`} friction="${num(b.friction ?? 0.5)}"`;
    if (sh.type === 'box')
        return `<geom type="box" size="${list([sh.hx, sh.hy, sh.hz])}" ${common}/>`;
    if (sh.type === 'sphere')
        return `<geom type="sphere" size="${num(sh.r)}" ${common}/>`;
    if (sh.type === 'capsule' || sh.type === 'cylinder')
        return `<geom type="${sh.type}" size="${num(sh.r)} ${num(sh.half)}" ${common}/>`;
    const pieces = sh.type === 'hull' ? [sh.points] : sh.type === 'hulls' ? sh.pieces : null;
    if (!pieces)
        throw Error(`body ${b.id}: a ${sh.type} joined by a constraint is not written into a batch`);
    // A stated mass is the body's, shared by its pieces.
    return pieces.map((pts, k) => {
        const name = `${gid}-${esc(b.id)}-${k}`;
        meshes.push(`<mesh name="${name}" vertex="${list(pts.flat())}"/>`);
        return `<geom type="mesh" mesh="${name}" ${b.mass !== undefined ? `mass="${num(b.mass / pieces.length)}"` : `density="${num(b.density ?? 1000)}"`} friction="${num(b.friction ?? 0.5)}"/>`;
    }).join('');
}
/**
 * One group of joined bodies as one MJCF model (an Alloy robot): its root at its saved pose (fixed when the root is a
 * fixed body, else on a free joint), each other body at its saved pose relative to its parent, its joint at its anchor.
 * Each joint's 0 is where the save has it: limits and motor targets are shifted by its saved value. → { mjcf, joints,
 * free } with each joint's name, its constraint, the value it starts from and its speed now.
 */
function groupMjcf(gid, g, scene, poses, values) {
    const byId = new Map((scene.bodies ?? []).map(b => [b.id, b])), meshes = [], joints = [], actuators = [];
    const kids = new Map();
    for (const e of g.edges)
        kids.set(e.parent, [...(kids.get(e.parent) ?? []), e]);
    const rootBody = byId.get(g.root), fixedRoot = rootBody.type === 'fixed';
    const write = (id, parentPose, edge) => {
        const b = byId.get(id), P = poses(id), R = qrot(P.q);
        let pos = P.p, rel = R;
        if (parentPose) {
            const Rp = qrot(parentPose.q);
            pos = mv(T(Rp), sub(P.p, parentPose.p));
            rel = mul(T(Rp), R);
        }
        let joint = '';
        if (!parentPose && !fixedRoot)
            joint = `<freejoint name="free"/>`;
        if (edge && edge.c.type !== 'fixed') {
            const c = edge.c, childIsB = c.b === id, anchor = childIsB ? c.anchor_b : c.anchor_a, axis = unit3(c.axis ?? [0, 0, 1]), v = values(c), name = esc(c.id);
            const range = (lim, at) => (lim ? ` range="${num(lim[0] - at)} ${num(lim[1] - at)}" limited="true"` : '');
            const parentP = poses(edge.parent), wAxis = mv(qrot(parentP.q), axis);
            const rate = kind => kind === 'hinge' ? dot(sub(P.w, parentP.w), wAxis) : dot(sub(P.v, parentP.v), wAxis);
            const add = (suffix, type, ax, lim, at, kind) => {
                joints.push({ name: `${name}${suffix}`, constraint: c.id, type, q0: at, qd: kind ? rate(kind) : 0 });
                joint += `<joint name="${name}${suffix}" type="${type}" pos="${list(anchor)}" axis="${list(ax)}"${range(lim, at)}/>`;
            };
            if (c.type === 'revolute')
                add('', 'hinge', axis, c.limits, v[0] ?? 0, 'hinge');
            else if (c.type === 'prismatic')
                add('', 'slide', axis, c.limits, v[0] ?? 0, 'slide');
            else if (c.type === 'spherical') {
                joints.push({ name, constraint: c.id, type: 'ball', q0: 0, qd: mv(T(R), sub(P.w, parentP.w)) });
                joint += `<joint name="${name}" type="ball" pos="${list(anchor)}"/>`;
            }
            else if (c.type === 'cylindrical') {
                add('-turn', 'hinge', axis, c.limits, v[0] ?? 0, 'hinge');
                add('-slide', 'slide', axis, c.travel, v[1] ?? 0, 'slide');
            }
            else if (c.type === 'universal') {
                const [u1, u2] = perpendiculars(axis);
                add('-bend1', 'hinge', u1, null, 0, null);
                add('-bend2', 'hinge', u2, null, 0, null);
            }
            else if (c.type === 'planar') {
                const [u1, u2] = perpendiculars(axis);
                add('-x', 'slide', u1, null, 0, null);
                add('-y', 'slide', u2, null, 0, null);
                add('-turn', 'hinge', axis, c.limits, v[3] ?? 0, 'hinge');
            }
            if (c.motor && (c.type === 'revolute' || c.type === 'prismatic')) {
                const at = v[0] ?? 0;
                actuators.push(c.motor.velocity !== undefined
                    ? `<velocity name="${name}" joint="${name}" kv="${num(c.motor.damping ?? 1)}"/>`
                    : `<position name="${name}" joint="${name}" kp="${num(c.motor.stiffness ?? 0)}" kv="${num(c.motor.damping ?? 0)}"/>`);
                const j = joints.find(x => x.name === name);
                j.target = c.motor.velocity !== undefined ? c.motor.velocity : (c.motor.target ?? 0) - at;
            }
        }
        const inner = (kids.get(id) ?? []).map(e => write(e.child, P, e)).join('');
        return `<body name="${esc(id)}" pos="${list(pos)}" quat="${list(wxyz(rel))}">${joint}${geomOf(b, meshes, gid)}${inner}</body>`;
    };
    const tree = write(g.root, null, null);
    const mjcf = `<mujoco model="${gid}"><compiler angle="radian"/><asset>${meshes.join('')}</asset><worldbody>${tree}</worldbody>${actuators.length ? `<actuator>${actuators.join('')}</actuator>` : ''}</mujoco>`;
    const P = poses(g.root);
    return { mjcf, joints, free: fixedRoot ? null : { v: P.v, w: P.w } };
}

/**
 * The batch's input (see the top). `saved`: the session's save (sim-save.js); its frame gives every body's pose and
 * every robot's joints and targets. `vary`: [{ name, field, lo, hi }], what each world draws at build (Alloy's
 * `randomize`), so many worlds are not copies of one.
 */
export function alloyBranch(source, { devices = {}, values = {}, saved, seconds, worlds = 1, vary = [] }) {
    const scene = resolveSim(source, values).scene, mates = (scene.constraints ?? []).filter(c => c.engage);
    // Which mates have engaged: the save's own state says (a save that replays cannot say, so none is taken as engaged).
    const snap = saved.snapshot ? typed(saved.snapshot) : null, engaged = new Set(mates.filter((c, i) => snap?.mates?.[i]).map(c => c.id));
    const gaps = alloyGaps(scene, engaged);
    if (gaps.length)
        throw Object.assign(Error(`a GPU batch does not hold ${gaps.map(g => `${g.thing}: ${g.why}`).join('; ')}`), { gaps });
    const L = simLayout(scene), f = savedFrame(saved), t0 = saved.step / scene.hz;
    // A fixed body has no columns: its pose is the layout's (simLayout), and the batch writes nothing for it.
    const poseAt = id => bodyPose(L, f, id), columnOf = id => bodyIndex(L).at.get(id) ?? null;
    const valuesOf = c => { const lj = L.joints.find(x => x.id === c.id); return lj ? lj.values.map((_, i) => f[lj.at + i]) : []; };
    const { groups } = constraintGroups(scene, engaged), joined = new Set(groups.flatMap(g => g.members));
    const assemblies = groups.map((g, k) => {
        const gid = `joined-${k}`, m = groupMjcf(gid, g, scene, poseAt, valuesOf);
        return { id: gid, mjcf: m.mjcf, free: m.free, joints: m.joints, bodies: g.members.map(id => { const P = poseAt(id); return { id, at: columnOf(id), name: `${gid}/${esc(id)}`, root: id === g.root, static: (scene.bodies ?? []).find(b => b.id === id).type === 'fixed', pos: P.p, quat_wxyz: [P.q[3], P.q[0], P.q[1], P.q[2]] }; }),
            constraints: (scene.constraints ?? []).filter(c => g.edges.some(e => e.c === c)).map(c => { const lj = L.joints.find(x => x.id === c.id); return lj ? { id: c.id, at: lj.at, type: c.type, values: lj.values.length } : null; }).filter(Boolean) };
    });
    const every = Math.max(1, Math.round(scene.hz / (scene.record_hz ?? Math.min(scene.hz, 30))));
    const bodies = (scene.bodies ?? []).filter(b => !joined.has(b.id)).map(b => {
        const P = poseAt(b.id);
        return { id: b.id, at: columnOf(b.id), static: b.type === 'fixed', kinematic: b.type === 'kinematic', ...shapeOf(b.shape), pos: P.p, quat_wxyz: [P.q[3], P.q[0], P.q[1], P.q[2]],
            // Its speed and spin at the save (Rapier's: the centre of mass's velocity, world axes), set at the start.
            vel: P.v, angvel: P.w,
            ...(b.mass !== undefined ? { mass: b.mass } : { density: b.density ?? 1000 }), friction: b.friction ?? 0.5, restitution: b.restitution ?? 0, ...(b.sensor ? { sensor: true } : {}) };
    });
    const robots = (scene.robots ?? []).map(r => {
        const lr = L.robots.find(x => x.id === r.id), def = devices[r.device];
        if (!def)
            throw Error(`robot ${r.id}: the batch was not given ${r.device}`);
        const model = robotModel(def, r.device), q = new Float64Array(model.joints.length), target = new Float64Array(model.joints.length);
        // The layout's joints are the scene's names (q, qd, target each); a joint the scene leaves out stays at its home.
        for (const j of model.joints) {
            const k = lr.joints.indexOf(j.name);
            q[j.index] = k >= 0 ? f[lr.at + 3 * k] : r.joints?.[j.name] ?? 0;
            target[j.index] = k >= 0 ? f[lr.at + 3 * k + 2] : q[j.index];
        }
        const { mjcf } = robotMjcf(r, def, q);
        return { id: r.id, at: lr.at, mjcf, joints: model.joints.map(j => { const k = lr.joints.indexOf(j.name); return { name: esc(j.name), layout: k, q0: q[j.index], qd: k >= 0 ? f[lr.at + 3 * k + 1] : 0, target: j.velocity ? target[j.index] : target[j.index] - q[j.index] }; }) };
    });
    return { worlds, seconds, dt: 1 / scene.hz, every, t0, gravity: scene.gravity ?? [0, 0, -9.81], fields: L.fields.length, bodies, robots, assemblies, vary };
}
