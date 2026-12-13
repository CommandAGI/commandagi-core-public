/**
 * Robots in a simulation (docs/formats.md § simulation robots). A scene's `robots` place device definitions as
 * articulated chains: `{ id, device: <ref to a definition.tsx>, at: [x, y, z] m, yaw?: rad, tilt?: rad, joints: { <name>: rad },
 * load?: { mass: kg at the tool point } }`. `tilt` turns the model frame's front up about its own x before `yaw` turns
 * it about z: a unit's `tilt_deg` (geometry.js transform, the rule its model is drawn by). The base stands where the
 * placement puts it: a scene robot is a bolted arm, its base the definition's mount; a definition whose base floats
 * (`floating`) is a robot of bodies, not a scene robot (robotModel refuses it).
 * The engine simulates only what the definition declares: a channel with `kinematics` (the chain: pose.js) and
 * `dynamics` (each joint's range, its position servo's gains and limits, each link's mass, inertia and convex collision
 * pieces; written from the maker's published model by scripts/workbench/cad/robot_dynamics.py), or the definition's
 * own `dynamics` over its link tree (a body on several channels; written from the product's CAD, robotModel). A
 * definition that declares no dynamics is not simulated, and the engine says so: it never invents a machine.
 *
 * Joint angles are the chain's own (a URDF joint's angle, radians), the same angle pose.js poses a chain by. Each joint
 * is a position servo: torque = clamp(kp·(target − q) − kv·q̇, ±max torque), less its damping and friction loss, plus
 * the torque gravity puts on what it carries; it accelerates its own effective inertia (armature, and the links beyond
 * it about its axis). The joints are not coupled to each other beyond that (no Coriolis or cross inertia terms): a
 * servo-driven arm moving at its rated speeds. A joint stops at the ends of its range. The engine steps it in substeps
 * short enough for the servo's stiffness, so a scene with the same commands steps the same way every time.
 *
 * Pure: matrices and numbers. The engine (runtime/adapters/sim-engine.js) poses the links in the rigid-body world.
 */
import { checkInertials, checkKinematics, checkLinks, jointAngle, jointPosition, jointValueAt, wrapTravel } from './pose.js';
import { jointAngles } from './calibration.js';
import { rateOf, rateValue } from './motion.js';
const finite = x => typeof x === 'number' && Number.isFinite(x);
const RAD = Math.PI / 180;
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
export const ROBOT_FIELDS = ['id', 'device', 'at', 'yaw', 'tilt', 'joints', 'load'];
const I3 = () => [1, 0, 0, 0, 1, 0, 0, 0, 1];
/** 3×3 row-major helpers (arrays of 9). */
// Written out: the inverse kinematics calls it millions of times in a study's sweep, and the closures cost half of it.
const mul = (A, B) => [
    A[0] * B[0] + A[1] * B[3] + A[2] * B[6], A[0] * B[1] + A[1] * B[4] + A[2] * B[7], A[0] * B[2] + A[1] * B[5] + A[2] * B[8],
    A[3] * B[0] + A[4] * B[3] + A[5] * B[6], A[3] * B[1] + A[4] * B[4] + A[5] * B[7], A[3] * B[2] + A[4] * B[5] + A[5] * B[8],
    A[6] * B[0] + A[7] * B[3] + A[8] * B[6], A[6] * B[1] + A[7] * B[4] + A[8] * B[7], A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
];
const mv = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
const tr = A => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
function axisOf(a) {
    const v = typeof a === 'string' ? AXES[a] : a, n = Math.hypot(...(v ?? []));
    if (!v || !(n > 0))
        throw Error(`axis must be x, y, z or a vector, not ${JSON.stringify(a)}`);
    return v.map(x => x / n);
}
/** Rotation about a unit axis by t (Rodrigues). */
export function axisAngle([x, y, z], t) {
    const c = Math.cos(t), s = Math.sin(t), k = 1 - c;
    return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
}
/** URDF rpy (degrees): Rz(yaw)·Ry(pitch)·Rx(roll). */
function rpy(r) {
    if (r === undefined || r === null)
        return I3();
    return mul(mul(axisAngle([0, 0, 1], r[2] * RAD), axisAngle([0, 1, 0], r[1] * RAD)), axisAngle([1, 0, 0], r[0] * RAD));
}
const mm = v => (v ?? [0, 0, 0]).map(x => x / 1000);
/** A rotation matrix as a quaternion [x, y, z, w]. */
export function quatOf(R) {
    const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = R, t = m00 + m11 + m22;
    let x, y, z, w;
    if (t > 0) {
        const s = Math.sqrt(t + 1) * 2;
        w = s / 4; x = (m21 - m12) / s; y = (m02 - m20) / s; z = (m10 - m01) / s;
    }
    else if (m00 > m11 && m00 > m22) {
        const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
        w = (m21 - m12) / s; x = s / 4; y = (m01 + m10) / s; z = (m02 + m20) / s;
    }
    else if (m11 > m22) {
        const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
        w = (m02 - m20) / s; x = (m01 + m10) / s; y = s / 4; z = (m12 + m21) / s;
    }
    else {
        const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
        w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = s / 4;
    }
    return [x, y, z, w];
}
/** A quaternion [x, y, z, w] as a rotation matrix. */
export function matrixOf([x, y, z, w]) {
    const n = Math.hypot(x, y, z, w) || 1;
    x /= n; y /= n; z /= n; w /= n;
    return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
}
/** A link joint's position (pose.js jointPosition: degrees, or mm for a slide) as the model's (radians, or metres), and back. */
const toModel = (joint, deg) => deg * (joint.type === 'prismatic' ? 0.001 : RAD);
const fromModel = (joint, x) => x / (joint.type === 'prismatic' ? 0.001 : RAD);
const JOINT_DYN = ['range_rad', 'kp', 'kv', 'damping', 'friction', 'armature', 'max_torque_nm', 'max_velocity_rad_s'];
/**
 * A joint's servo and range as the engine steps it, or a refusal naming what it lacks. In the tree form a joint may
 * be `continuous` (no stops: a wheel, a base's slide) in place of `range_rad`, and `drive: "velocity"` (a speed servo,
 * kv·(target − q̇), its target a speed: MuJoCo's velocity actuator) in place of a position servo's kp.
 */
function servoOf(j, name, where, tree = false) {
    if (!j)
        throw Error(`${where}: dynamics declares no joint ${name}, so it is not simulated`);
    const free = tree && j.continuous === true, velocity = tree && j.drive === 'velocity';
    if (j.drive !== undefined && !velocity)
        throw Error(`${where}: joint ${name}: drive must be velocity${tree ? '' : ' (in the tree form)'}, or none for a position servo`);
    for (const f of JOINT_DYN)
        if (j[f] === undefined && !(f === 'range_rad' && free) && !(f === 'kp' && velocity))
            throw Error(`${where}: joint ${name} declares no ${f}, so it is not simulated`);
    if (!free && !(Array.isArray(j.range_rad) && j.range_rad.length === 2 && j.range_rad.every(finite) && j.range_rad[0] < j.range_rad[1]))
        throw Error(`${where}: joint ${name}: range_rad must be [low, high] radians`);
    for (const f of [...(velocity ? [] : ['kp']), 'max_torque_nm', 'max_velocity_rad_s', 'armature', ...(velocity ? ['kv'] : [])])
        if (!(finite(j[f]) && j[f] > 0))
            throw Error(`${where}: joint ${name}: ${f} must be a positive number`);
    for (const f of ['kv', 'damping', 'friction'])
        if (!(finite(j[f]) && j[f] >= 0))
            throw Error(`${where}: joint ${name}: ${f} must be a non-negative number`);
    return { lo: free ? -Infinity : j.range_rad[0], hi: free ? Infinity : j.range_rad[1], kp: velocity ? 0 : j.kp, kv: j.kv, damping: j.damping, friction: j.friction, armature: j.armature, maxTorque: j.max_torque_nm, maxVelocity: j.max_velocity_rad_s, ...(velocity ? { velocity: true } : {}) };
}
/** A dynamics link's mass, centre, inertia and collision pieces, checked (`what` names it in messages). */
function bodyOf(l, joint, what, where) {
    if (!(finite(l.mass_kg) && l.mass_kg > 0))
        throw Error(`${where}: ${what}: mass_kg must be positive`);
    if (!(Array.isArray(l.com_mm) && l.com_mm.length === 3 && l.com_mm.every(finite)))
        throw Error(`${where}: ${what}: com_mm must be [x, y, z]`);
    if (!(Array.isArray(l.inertia_kg_m2) && l.inertia_kg_m2.length === 6 && l.inertia_kg_m2.every(finite)))
        throw Error(`${where}: ${what}: inertia_kg_m2 must be [ixx, iyy, izz, ixy, ixz, iyz]`);
    const hulls = (l.hulls_mm ?? []).map(h => h.map(p => mm(p)));
    if (!hulls.every(h => h.length >= 4 && h.every(p => p.length === 3 && p.every(finite))))
        throw Error(`${where}: ${what}: each of hulls_mm is at least 4 points [x, y, z]`);
    const [ixx, iyy, izz, ixy, ixz, iyz] = l.inertia_kg_m2;
    const bad = checkInertials({ links: [l] }).errors;
    if (bad.length)
        throw Error(`${where}: ${what}: ${bad[0].replace(/^[^:]*: /, '')}`);
    if (l.friction !== undefined && !(finite(l.friction) && l.friction >= 0))
        throw Error(`${where}: ${what}: friction must be a number 0 or more`);
    if (l.gravcomp !== undefined && !(finite(l.gravcomp) && l.gravcomp >= 0 && l.gravcomp <= 1))
        throw Error(`${where}: ${what}: gravcomp must be a number from 0 to 1`);
    return { joint, mass: l.mass_kg, com: mm(l.com_mm), inertia: [ixx, ixy, ixz, ixy, iyy, iyz, ixz, iyz, izz], hulls, ...(l.friction !== undefined ? { friction: l.friction } : {}), ...(l.gravcomp ? { gravcomp: l.gravcomp } : {}) };
}
/**
 * The collision pieces of the parts no joint moves (`dynamics.base_hulls_mm`, convex point sets in the base's frame:
 * the frame `kinematics.base_mm` and `base_rpy_deg` place in the chain form, the model's frame in the tree form), in
 * metres; none declared is [].
 */
function baseHullsOf(d, where) {
    const hulls = (d.base_hulls_mm ?? []).map(h => (Array.isArray(h) ? h : []).map(p => mm(p)));
    if (!hulls.every(h => h.length >= 4 && h.every(p => p.length === 3 && p.every(finite))))
        throw Error(`${where}: dynamics.base_hulls_mm: each piece is at least 4 points [x, y, z]`);
    return hulls;
}
/**
 * The simulated machine a definition declares, or a refusal naming what it lacks. `where` names it in messages (its
 * address). Two forms (docs/formats.md § simulation robots):
 *   - chain: a channel with `kinematics` (a serial chain, pose.js) and `dynamics` (each joint's servo, an optional
 *     gripper, each link's body). An arm on one servo bus (the SO-101).
 *   - tree: `dynamics` with `bodies` over the definition's `links` (docs/devices.md § links), on the definition when its
 *     joints are on more than one channel (DeskAssistant-002: two arms and a neck on three buses), else on the channel
 *     (as the mjcf recipe writes it). The joints are the links' joints, each axis and origin as the model is drawn;
 *     `dynamics.joints` gives each one's servo and range by name, `{ channel?, joint? }` saying which link joint it is
 *     when that is not the dynamics' own channel and its name. `dynamics.bodies` gives the body of each jointed link by
 *     its `node` (centre and hulls in the model's frame as drawn), and `dynamics.tool` the point the chain to
 *     `tool.node` ends at (`at_mm`, the model's frame). A floating base (`floating`) is a robot of bodies, not this.
 * Each joint's angle is the link's position in radians (its `home` degrees are where the model is drawn), so the model
 * and the simulation are one machine. When the definition has `links`, each model link names the model nodes it
 * carries (`nodes`: the nodes its joint moves, through links with no joint of their own), `nodes` maps every linked
 * node to the joint that carries it (-1: the base) and `drawn` holds the joint angles the model is drawn at: how a view
 * draws the robot from its model (sim-mesh.js robotLook).
 * → { address, name, joints: [{ name, index, origin, R0, axis, parent, lo, hi, kp, kv, damping, friction, armature,
 * maxTorque, maxVelocity }], chain: count of the joints to the tool (first), gripper, links, base, baseHulls (dynamics.base_hulls_mm in m), tip, nodes?, drawn? }
 */
export function robotModel(definition, where = 'device') {
    const channel = (definition?.channels ?? []).find(c => c?.kinematics && c?.dynamics);
    if (channel)
        return withNodes(chainModel(definition, channel, where), definition.links, (model, l) => model.joints.findIndex(x => x.name === l.joint.name));
    const tree = definition?.dynamics ? { d: definition.dynamics, channel: null } : (definition?.channels ?? []).filter(c => c?.dynamics?.bodies).map(c => ({ d: c.dynamics, channel: c.id }))[0];
    if (tree && Array.isArray(definition.links))
        return treeModel(definition, tree, where);
    throw Error(`${where}: no channel declares kinematics and dynamics, so it is not simulated, and the definition declares no dynamics over its links (docs/formats.md § simulation robots)`);
}
function chainModel(definition, channel, where) {
    const k = channel.kinematics, d = channel.dynamics, problems = checkKinematics(k, channel.joints ?? null);
    if (problems.length)
        throw Error(`${where}: ${problems.join('; ')}`);
    if (!d.joints || typeof d.joints !== 'object')
        throw Error(`${where}: dynamics.joints must give each joint's range and servo`);
    const joints = k.links.map((l, i) => ({ name: l.joint, index: i, origin: mm(l.origin_mm), R0: rpy(l.rpy_deg), axis: axisOf(l.axis), offset: mm(l.offset_mm), parent: i - 1, ...servoOf(d.joints[l.joint], l.joint, where) }));
    const chain = joints.length;
    let gripper = null;
    if (d.gripper) {
        const g = d.gripper, after = joints.findIndex(j => j.name === g.after);
        if (after < 0)
            throw Error(`${where}: dynamics.gripper.after must name a joint of the chain`);
        if (joints.some(j => j.name === g.joint))
            throw Error(`${where}: the gripper's joint ${g.joint} is not a joint of the chain`);
        if (g.type !== undefined && g.type !== 'prismatic' && g.type !== 'revolute')
            throw Error(`${where}: dynamics.gripper.type is revolute or prismatic`);
        // A slide's frame is at its origin when the joint is 0 (a URDF's way) and moves along its axis; its range, speed
        // and torque limit are metres, m/s and newtons.
        const finger = (spec, kind, servo) => ({ name: spec.joint, index: joints.length, origin: mm(spec.origin_mm), R0: rpy(spec.rpy_deg), axis: axisOf(spec.axis), offset: [0, 0, 0], parent: after, ...(kind === 'prismatic' ? { prismatic: true, drawnAt: 0 } : {}), ...servo });
        const jd = servoOf(d.joints[g.joint], g.joint, where);
        for (const f of ['closed_rad', 'open_rad'])
            if (!(finite(g[f]) && g[f] >= jd.lo && g[f] <= jd.hi))
                throw Error(`${where}: dynamics.gripper.${f} must be in the gripper joint's range`);
        joints.push(finger(g, g.type, jd));
        gripper = { index: chain, closed: g.closed_rad, open: g.open_rad, carrier: after, fingers: [{ index: chain, closed: g.closed_rad, open: g.open_rad, ratio: 1 }] };
        // More fingers coupled to the first (the Franka Hand's second finger mimics its first): a follower's position is
        // the leader's times its ratio. It has its own servo and stop, so a body between the fingers stops each where
        // it meets it.
        for (const [i, f] of (g.followers ?? []).entries()) {
            const at = `dynamics.gripper.followers[${i}]`, ratio = f?.ratio ?? 1;
            if (typeof f?.joint !== 'string' || joints.some(j => j.name === f.joint))
                throw Error(`${where}: ${at}.joint must name a joint that is not yet one of the chain`);
            if (!(finite(ratio) && ratio > 0))
                throw Error(`${where}: ${at}.ratio must be a positive number`);
            const fd = servoOf(d.joints[f.joint], f.joint, where), closed = g.closed_rad * ratio, open = g.open_rad * ratio;
            if (closed < fd.lo || closed > fd.hi || open < fd.lo || open > fd.hi)
                throw Error(`${where}: ${at}: the leader's closed and open times ${ratio} must be in ${f.joint}'s range`);
            joints.push(finger(f, f.type ?? g.type, fd));
            gripper.fingers.push({ index: joints.length - 1, closed, open, ratio });
        }
    }
    const links = (d.links ?? []).map((l, i) => {
        const j = joints.findIndex(x => x.name === l.after);
        if (j < 0)
            throw Error(`${where}: dynamics.links[${i}].after must name a joint`);
        return bodyOf(l, j, `dynamics.links[${i}]`, where);
    });
    if (!links.length)
        throw Error(`${where}: dynamics.links lists no link, so nothing moves`);
    return { address: where, name: definition.name ?? where, joints, chain, gripper, links, base: { p: mm(k.base_mm), R: rpy(k.base_rpy_deg) }, baseHulls: baseHullsOf(d, where), tip: mm(k.tip_mm), tipR: k.tip_rpy_deg ? rpy(k.tip_rpy_deg) : null, source: d.source ?? null };
}
function treeModel(definition, { d, channel }, where) {
    const links = definition.links, problems = checkLinks(links, definition.channels ?? []);
    if (problems.length)
        throw Error(`${where}: links: ${problems.join('; ')}`);
    if (d.floating !== undefined)
        throw Error(`${where}: its base floats (${d.floating}): it is a robot of bodies of a scene (scene_bodies.py), not a scene robot (docs/formats.md § simulation robots)`);
    // A machine no joint moves (a fence, a light curtain): its base's pieces stand in the scene and nothing else.
    if (!links.some(l => l.joint) && d.joints === undefined && d.bodies === undefined) {
        const baseHulls = baseHullsOf(d, where);
        if (!baseHulls.length)
            throw Error(`${where}: dynamics declares no joints and no base_hulls_mm, so there is nothing to simulate`);
        return withNodes({ address: where, name: definition.name ?? where, joints: [], chain: 0, gripper: null, links: [], base: { p: [0, 0, 0], R: I3() }, baseHulls, tip: [0, 0, 0], source: d.source ?? null }, links, () => -1);
    }
    if (!d.joints || typeof d.joints !== 'object')
        throw Error(`${where}: dynamics.joints must give each joint's link joint, range and servo`);
    const byNode = new Map(links.map(l => [l.node, l]));
    // The link joint each dynamics joint names ({ channel, joint }): the simulation's joint is the model's.
    const named = new Map();
    for (const [name, j] of Object.entries(d.joints)) {
        const ch = j?.channel ?? channel, jn = j?.joint ?? name, l = links.find(x => x.joint && x.joint.channel === ch && x.joint.name === jn);
        if (!l)
            throw Error(`${where}: dynamics.joints.${name} names ${ch}.${jn}, which no link's joint is`);
        if (named.has(l.node))
            throw Error(`${where}: dynamics.joints.${name} names the joint of ${l.node}, which ${named.get(l.node)} already names`);
        named.set(l.node, name);
    }
    const jointed = links.filter(l => l.joint);
    for (const l of jointed) {
        if (!named.has(l.node))
            throw Error(`${where}: dynamics.joints names no joint for link ${l.node} (${l.joint.channel}.${l.joint.name}), so it is not simulated`);
        if (l.joint.type !== 'revolute' && l.joint.type !== 'prismatic')
            throw Error(`${where}: link ${l.node}: a ${l.joint.type} joint is not simulated in the tree form (revolute or prismatic only)`);
    }
    // The link that carries a node: itself when it has a joint, else the nearest link above it with one (none: the base).
    const carrier = node => { for (let l = byNode.get(node); l; l = l.parent !== undefined ? byNode.get(l.parent) : null)
        if (l.joint)
            return l.node; return null; };
    const above = node => { const l = byNode.get(node); return l.parent === undefined ? null : carrier(l.parent); };
    const tool = d.tool;
    if (!tool || !byNode.get(tool.node)?.joint || !(Array.isArray(tool.at_mm) && tool.at_mm.length === 3 && tool.at_mm.every(finite)))
        throw Error(`${where}: dynamics.tool { node: a link with a joint, at_mm: [x, y, z] } names where the chain ends`);
    // The joints in order: the chain from the base to the tool first, then each other one after the joint it hangs from.
    const path = [];
    for (let n = tool.node; n; n = above(n))
        path.unshift(n);
    const order = [...path], placed = new Set(path);
    while (order.length < jointed.length) {
        const before = order.length;
        for (const l of jointed)
            if (!placed.has(l.node) && (above(l.node) === null || placed.has(above(l.node)))) {
                order.push(l.node);
                placed.add(l.node);
            }
        if (order.length === before)
            throw Error(`${where}: links: the joints do not form a tree`);
    }
    const index = new Map(order.map((n, i) => [n, i])), origin = n => mm(byNode.get(n).joint.origin_mm);
    const joints = order.map((n, i) => {
        const l = byNode.get(n), up = above(n), axis = axisOf(l.joint.axis), name = named.get(n), prismatic = l.joint.type === 'prismatic';
        const home = prismatic ? (l.joint.home ?? 0) / 1000 : (l.joint.home ?? 0) * RAD, jd = servoOf(d.joints[name], name, where, true);
        if (home < jd.lo || home > jd.hi)
            throw Error(`${where}: joint ${name}: the model is drawn at ${home} ${prismatic ? 'm' : 'rad'}, outside its range ${jd.lo}..${jd.hi}`);
        // The joint's frame has the model's axes at its drawn angle: R0 turns back by that angle. A slide (metres)
        // moves its frame along its axis from where it is drawn (`drawnAt`).
        const turn = prismatic ? { R0: I3(), prismatic: true, drawnAt: home } : { R0: axisAngle(axis, -home) };
        return { name, index: i, origin: sub(origin(n), up === null ? [0, 0, 0] : origin(up)), ...turn, axis, offset: [0, 0, 0], parent: up === null ? -1 : index.get(up), ...jd, ...(l.joint.wrap_mm ? { wrap: l.joint.wrap_mm / 1000 } : {}) };
    });
    const seen = new Set();
    // A body's centre and hulls are in the model's frame as drawn; the engine keeps them in its joint's frame there.
    const bodies = (d.bodies ?? []).map((b, i) => {
        const n = b?.node;
        if (!index.has(n) || seen.has(n))
            throw Error(`${where}: dynamics.bodies[${i}].node must name a link with a joint, once`);
        seen.add(n);
        const o = byNode.get(n).joint.origin_mm, at = p => Array.isArray(p) && p.length === 3 ? p.map((v, k) => v - o[k]) : p;
        return bodyOf({ ...b, com_mm: at(b.com_mm), hulls_mm: b.hulls_mm?.map(h => h.map(at)) }, index.get(n), `dynamics.bodies[${i}] (${n})`, where);
    });
    if (!bodies.length)
        throw Error(`${where}: dynamics.bodies lists no body, so nothing moves`);
    // A cutter (a mill's spindle): the point of its link that cuts (`at_mm`, as drawn) and its radius. What it touches
    // it passes through; it takes material only from stock (sim-engine.js cut).
    let cutter = null;
    if (d.cutter !== undefined) {
        const c = d.cutter;
        if (!index.has(c?.node) || !(Array.isArray(c.at_mm) && c.at_mm.length === 3 && c.at_mm.every(finite)) || !(finite(c.radius_mm) && c.radius_mm > 0))
            throw Error(`${where}: dynamics.cutter is { node: a link with a joint, at_mm: [x, y, z], radius_mm }`);
        cutter = { joint: index.get(c.node), tip: sub(mm(c.at_mm), origin(c.node)), radius: c.radius_mm / 1000 };
    }
    // A hand whose fingers are link joints (the PF400's two slides): `dynamics.gripper` names the leading finger's joint,
    // its closed and open ends, and the fingers that follow it; every finger hangs from the same jointed link.
    let gripper = null;
    if (d.gripper !== undefined) {
        const g = d.gripper, at = n => joints.findIndex(j => j.name === n), lead = at(g?.joint);
        if (lead < 0 || lead < path.length)
            throw Error(`${where}: dynamics.gripper.joint must name a joint of dynamics.joints that is not on the chain to the tool`);
        const carrierOf = i => joints[i].parent;
        const finger = (i, ratio, what) => {
            const j = joints[i], closed = g.closed_rad * ratio, open = g.open_rad * ratio;
            if (!(finite(closed) && finite(open) && closed >= j.lo && closed <= j.hi && open >= j.lo && open <= j.hi && closed !== open))
                throw Error(`${where}: ${what}: closed_rad and open_rad (times ${ratio}) must be two ends in ${j.name}'s range`);
            if (carrierOf(i) !== carrierOf(lead))
                throw Error(`${where}: ${what}: every finger hangs from the same link`);
            return { index: i, closed, open, ratio };
        };
        const fingers = [finger(lead, 1, 'dynamics.gripper')];
        for (const [k, f] of (g.followers ?? []).entries()) {
            const i = at(f?.joint), ratio = f?.ratio ?? 1;
            if (i < 0 || i < path.length || fingers.some(x => x.index === i))
                throw Error(`${where}: dynamics.gripper.followers[${k}].joint must name another finger's joint of dynamics.joints`);
            if (!(finite(ratio) && ratio > 0))
                throw Error(`${where}: dynamics.gripper.followers[${k}].ratio must be a positive number`);
            fingers.push(finger(i, ratio, `dynamics.gripper.followers[${k}]`));
        }
        gripper = { index: lead, closed: g.closed_rad, open: g.open_rad, carrier: carrierOf(lead), fingers };
    }
    const model = { address: where, name: definition.name ?? where, joints, chain: path.length, gripper, links: bodies, base: { p: [0, 0, 0], R: I3() }, baseHulls: baseHullsOf(d, where), tip: sub(mm(tool.at_mm), origin(tool.node)), cutter, source: d.source ?? null };
    return withNodes(model, links, (_, l) => index.get(l.node) ?? -1);
}
/**
 * A model with its link tree's nodes (see robotModel). `jointOf(model, link)` is the model joint a link's joint is
 * (-1: none). A definition with no links gets nothing: its view draws the collision hulls.
 */
function withNodes(model, links, jointOf) {
    if (!links?.length)
        return model;
    const byNode = new Map(links.map(l => [l.node, l])), drawn = new Float64Array(model.joints.length), nodes = new Map();
    const own = l => l.joint ? jointOf(model, l) : -1;
    for (const l of links) {
        const j = own(l);
        if (j >= 0)
            drawn[j] = (l.joint.home ?? 0) * (l.joint.type === 'prismatic' ? 0.001 : RAD);
    }
    for (const l of links) {
        let j = -1;
        for (let x = l; x && j < 0; x = x.parent !== undefined ? byNode.get(x.parent) : null)
            j = own(x);
        nodes.set(l.node, j);
    }
    for (const b of model.links)
        b.nodes = [...nodes].filter(([, j]) => j === b.joint).map(([n]) => n);
    return { ...model, nodes, drawn };
}
/**
 * The robot entry of a scene, checked against its machine: every joint named once with an angle in range, nothing
 * else. → { id, at, yaw, q: Float64Array }.
 */
export function placeRobot(entry, model) {
    const names = model.joints.map(j => j.name), given = Object.keys(entry.joints ?? {});
    for (const n of given)
        if (!names.includes(n))
            throw Error(`robot ${entry.id}: ${model.name} has no joint ${n} (its joints: ${names.join(', ')})`);
    const q = new Float64Array(names.length);
    model.joints.forEach((j, i) => {
        const v = entry.joints?.[j.name];
        if (!finite(v))
            throw Error(`robot ${entry.id}: joints.${j.name} (radians) is required: a scene gives every joint its starting angle`);
        if (v < j.lo || v > j.hi)
            throw Error(`robot ${entry.id}: joints.${j.name} ${v} is outside ${j.lo}..${j.hi}`);
        q[i] = v;
    });
    for (const f of model.gripper?.fingers.slice(1) ?? []) {
        const want = q[model.gripper.index] * f.ratio;
        if (Math.abs(q[f.index] - want) > 1e-9)
            throw Error(`robot ${entry.id}: joints.${model.joints[f.index].name} ${q[f.index]} must be ${want}: it follows ${model.joints[model.gripper.index].name} (times ${f.ratio})`);
    }
    return { id: entry.id, at: entry.at, yaw: entry.yaw ?? 0, tilt: entry.tilt ?? 0, q };
}
/**
 * Where the robot's model frame is in the world: at `at`, its front tilted up by `tilt` (about its own x), then turned
 * by `yaw` about z: R = Rz(yaw)·Rx(−tilt), the order and sign geometry.js `transform` places a unit's model by.
 */
export const placement = ({ at, yaw = 0, tilt = 0 }) => ({ p: [...at], R: tilt ? mul(axisAngle([0, 0, 1], yaw), axisAngle([1, 0, 0], -tilt)) : axisAngle([0, 0, 1], yaw) });
/**
 * Forward kinematics: each joint's frame after it turns ({ p, R }, world), each joint's axis and origin in the world (for
 * the Jacobian), and the tool point and frame. `q` in joint order (the chain, then the gripper).
 */
export function forward(model, q, place) {
    const P = place.R, base = { p: add(place.p, mv(P, model.base.p)), R: mul(P, model.base.R) };
    const frames = new Array(model.joints.length), axes = new Array(model.joints.length), origins = new Array(model.joints.length);
    for (const j of model.joints) {
        const parent = j.parent < 0 ? base : frames[j.parent], o = add(parent.p, mv(parent.R, j.origin)), Rf = mul(parent.R, j.R0);
        axes[j.index] = mv(Rf, j.axis);
        origins[j.index] = o;
        if (j.prismatic) {
            frames[j.index] = { p: add(o, mv(Rf, add(j.offset, scale(j.axis, q[j.index] - j.drawnAt)))), R: Rf };
            continue;
        }
        const R = mul(Rf, axisAngle(j.axis, q[j.index]));
        frames[j.index] = { p: add(o, mv(R, j.offset)), R };
    }
    const last = model.chain ? frames[model.chain - 1] : base, tool = { p: add(last.p, mv(last.R, model.tip)), R: model.tipR ? mul(last.R, model.tipR) : last.R };
    return { base, frames, axes, origins, tool };
}
/** Points a chain is drawn by (world, metres): the base, each chain joint, the tool point. */
export function chainPoints(fk, model) { return [fk.base.p, ...fk.frames.slice(0, model.chain).map(f => f.p), fk.tool.p]; }
/** Whether joint j moves link (or point) carried by joint c: c is j or after it in the chain. */
function carries(model, j, c) {
    for (let x = c; x >= 0; x = model.joints[x].parent)
        if (x === j)
            return true;
    return false;
}
/**
 * The torque gravity puts on each joint, and each joint's effective inertia about its axis, from the links it carries
 * (and a held load: { mass, at } world point carried by the gripper's carrier). A slide's are a force along its axis
 * and the mass it carries.
 */
export function loads(model, fk, gravity, held = null) {
    const n = model.joints.length, tau = new Float64Array(n), inertia = new Float64Array(n);
    // A link's `gravcomp` (MuJoCo's body gravcomp) is the share of its weight the robot cancels by itself, outside its servos' limits.
    const masses = model.links.map(l => { const f = fk.frames[l.joint]; return { joint: l.joint, mass: l.mass, weight: l.mass * (1 - (l.gravcomp ?? 0)), c: add(f.p, mv(f.R, l.com)), I: mul(mul(f.R, l.inertia), tr(f.R)) }; });
    if (held)
        masses.push({ joint: model.gripper?.carrier ?? model.chain - 1, mass: held.mass, weight: held.mass, c: held.at, I: [0, 0, 0, 0, 0, 0, 0, 0, 0] });
    for (const j of model.joints) {
        const z = fk.axes[j.index], o = fk.origins[j.index];
        let t = 0, I = j.armature;
        for (const m of masses) {
            if (!carries(model, j.index, m.joint))
                continue;
            if (j.prismatic) {
                t += m.weight * dot(z, gravity);
                I += m.mass;
                continue;
            }
            const r = sub(m.c, o);
            t += dot(z, cross(r, scale(gravity, m.weight)));
            const perp = cross(z, r);
            I += m.mass * dot(perp, perp) + dot(z, mv(m.I, z));
        }
        tau[j.index] = t;
        inertia[j.index] = I;
    }
    return { tau, inertia };
}
/** Sets each coupled finger of `v` (joint-order array) to its leader's value times its ratio. */
export function coupleFingers(model, v) {
    const g = model.gripper;
    for (const f of g?.fingers.slice(1) ?? [])
        v[f.index] = v[g.index] * f.ratio;
}
/** The substeps a step of `dt` seconds takes so that the stiffest servo stays stable (ω·dt ≤ 0.25; a speed servo's rate kv/armature). */
export function substepsFor(model, dt) {
    const w = Math.max(...model.joints.map(j => j.velocity ? j.kv / j.armature : Math.sqrt(j.kp / j.armature)));
    return Math.max(1, Math.ceil(dt * w / 0.25));
}
/**
 * One step of `dt` seconds of a robot's joints toward their targets (see the top). `state`: { q, qd, target, ext,
 * stopAt, stopLoad } (Float64Arrays; ext[j] the torque, or force on a slide, that what its links touch put on joint j
 * in the last step: contactTorques; stopAt[j] where a finger met the body it grips, NaN for none; stopLoad[j] the
 * torque that stop took in the last substep, 0 without one: what the finger presses with; `limp`: true while its
 * torque is off); `held`: a declared load at the tool point; `pull`: a force drag on one of its links (pullTorques).
 * Mutates the state.
 */
export function stepRobot(model, state, place, dt, gravity, held = null, substeps = substepsFor(model, dt), pull = null) {
    const h = dt / substeps, { q, qd, target, ext, stopAt } = state;
    coupleFingers(model, target);
    for (let s = 0; s < substeps; s++) {
        const fk = forward(model, q, place), { tau: tg, inertia } = loads(model, fk, gravity, held && held(fk));
        if (pull)
            pullTorques(model, fk, qd, pull, tg);
        for (const j of model.joints) {
            const i = j.index;
            // A robot whose torque is off (`limp`) has no servo: only gravity, damping and friction act on its joints.
            // A speed servo's target is a speed (MuJoCo's velocity actuator); a position servo's a position.
            let servo = state.limp || state.limpAt?.[i] ? 0 : j.velocity ? j.kv * (target[i] - qd[i]) : j.kp * (target[i] - q[i]) - j.kv * qd[i];
            if (servo > j.maxTorque)
                servo = j.maxTorque;
            else if (servo < -j.maxTorque)
                servo = -j.maxTorque;
            if (state.servoEffort) state.servoEffort[i] = servo;
            // What the links touch (ext) slows the joint, and a load beyond its torque limit stalls it or drives it back.
            const own = servo - j.damping * qd[i] + tg[i], e = ext ? ext[i] : 0, t0 = own + e;
            // What presses a finger on the body it grips: the torque its stop takes, less what the joint's friction holds.
            if (state.stopLoad)
                state.stopLoad[i] = Number.isNaN(stopAt[i]) || Math.abs(t0) <= j.friction ? 0 : t0 - Math.sign(t0) * j.friction;
            // Friction loss: a joint at rest stays at rest under less than it; a moving one loses it against its
            // motion, and friction alone never turns it the other way.
            let v;
            if (qd[i] === 0) {
                if (Math.abs(t0) <= j.friction)
                    continue;
                v = h * (t0 - Math.sign(t0) * j.friction) / inertia[i];
            }
            else {
                v = qd[i] + h * (t0 - Math.sign(qd[i]) * j.friction) / inertia[i];
                if (Math.sign(v) !== Math.sign(qd[i]) && Math.abs(t0) <= j.friction)
                    v = 0;
                // A contact against the motion stops the joint; it turns it back only when it is more than the joint's
                // own torque. The contact's force was measured with the link held at its speed, so on a light joint
                // it is more than the joint takes to stop, and would throw it back.
                else if (e && Math.sign(e) !== Math.sign(qd[i]) && Math.sign(own) !== Math.sign(e) && Math.sign(v) !== Math.sign(qd[i]))
                    v = Math.abs(e) <= Math.abs(own) ? 0 : h * (t0 - Math.sign(t0) * j.friction) / inertia[i];
            }
            if (v > j.maxVelocity)
                v = j.maxVelocity;
            else if (v < -j.maxVelocity)
                v = -j.maxVelocity;
            let x = q[i] + h * v;
            const lo = j.lo, hi = j.hi, stop = stopAt[i];
            if (!Number.isNaN(stop)) {
                // A gripped body stops the finger where it closed on it.
                const finger = model.gripper?.fingers.find(f => f.index === i), closing = finger ? Math.sign(finger.closed - stop) : 0;
                if (closing && Math.sign(x - stop) === closing) {
                    x = stop;
                    v = 0;
                }
            }
            if (x < lo) {
                x = lo;
                v = Math.max(0, v);
            }
            else if (x > hi) {
                x = hi;
                v = Math.min(0, v);
            }
            // A belt's surface repeats every pitch: the joint stays within it, and `wrapped` says how far it was put back,
            // so the engine moves the surface's body with it and its contacts still see the belt's whole speed.
            if (j.wrap) {
                const inside = wrapTravel(x, j.wrap);
                state.wrapped[i] += x - inside;
                x = inside;
            }
            q[i] = x;
            qd[i] = v;
        }
    }
}
/**
 * A force drag on a link (`pull`: { joint: the index its link turns with, local: the grabbed point in that joint's frame,
 * m; target: world, m; stiffness N/m; damping N·s/m; max_force N }): a spring from the point to the target, less damping
 * on the point's speed, at most max_force, acts through the chain as torque on each joint that carries the link
 * (τ = axis · (r × F)). It adds to `tau`, so the servos, their torque limits and the joint stops resist it like any
 * other load. Sets pull.point and pull.force (what the view draws as the tether).
 */
export function pullTorques(model, fk, qd, pull, tau) {
    const f = fk.frames[pull.joint], p = add(f.p, mv(f.R, pull.local));
    let v = [0, 0, 0];
    // A slide moves the point along its axis; a hinge turns it about its axis.
    const along = (j, x) => j.prismatic ? fk.axes[j.index] : cross(fk.axes[j.index], sub(x, fk.origins[j.index]));
    for (const j of model.joints)
        if (carries(model, j.index, pull.joint))
            v = add(v, scale(along(j, p), qd[j.index]));
    let F = sub(scale(sub(pull.target, p), pull.stiffness), scale(v, pull.damping));
    const m = Math.hypot(...F);
    if (m > pull.max_force)
        F = scale(F, pull.max_force / m);
    for (const j of model.joints)
        if (carries(model, j.index, pull.joint))
            tau[j.index] += dot(along(j, p), F);
    pull.point = p;
    pull.force = F;
}
/**
 * What the forces one body puts on a robot's links ([{ joint: the joint whose link it touches, p: world point (m), F:
 * world force (N) }]) put on each joint that carries a link they touch: τ = axis · (r × F), or axis · F on a slide. A
 * joint that carries every link the body touches (the wrist above two fingers that squeeze a part) takes their sum at
 * their mean point: the squeeze is the fingers' own, and cancels there. Adds to `tau` (the state's `ext`).
 */
export function contactTorques(model, fk, contacts, tau) {
    const links = new Set(contacts.map(c => c.joint));
    for (const j of model.joints) {
        const x = j.index, on = contacts.filter(c => carries(model, x, c.joint)), z = fk.axes[x], o = fk.origins[x];
        if (!on.length)
            continue;
        const along = p => j.prismatic ? z : cross(z, sub(p, o));
        if (links.size > 1 && on.length === contacts.length) {
            const F = on.reduce((a, c) => add(a, c.F), [0, 0, 0]), w = on.reduce((a, c) => a + Math.hypot(...c.F), 0) || 1;
            const p = on.reduce((a, c) => add(a, scale(c.p, Math.hypot(...c.F) / w)), [0, 0, 0]);
            tau[x] += dot(along(w > 1e-12 ? p : on[0].p), F);
        }
        else
            for (const c of on)
                tau[x] += dot(along(c.p), c.F);
    }
}
/** A new state at `q` (its targets the same angles: the robot holds where it starts; a speed servo's target is 0). */
export function robotState(model, q) {
    const n = model.joints.length;
    return { q: Float64Array.from(q), qd: new Float64Array(n), target: holdTargets(model, q), ext: new Float64Array(n), stopAt: new Float64Array(n).fill(NaN), stopLoad: new Float64Array(n), wrapped: new Float64Array(n) };
}
/** The targets that hold a robot where it is (`q`): each position servo's angle, each speed servo's 0. */
export function holdTargets(model, q) {
    return Float64Array.from(model.joints, j => j.velocity ? 0 : q[j.index]);
}
/**
 * The chain's angles that put the tool point at `to` (world, metres), and its frame's `axis` (an axis of the tool frame,
 * 'x' | 'y' | 'z', with a sign: '-z') along `along` (world) when given: damped least squares over the chain's joints
 * from `seed`, kept in their ranges. → { q, error (m), angle (rad, 0 without `along`), iterations }. The gripper's
 * angle is kept as it is.
 */
export function inverse(model, seed, place, { to, axis = null, along = null, turn = null, iterations = 300, damping = 0.02, tolerance = 1e-4 } = {}) {
    const unit = v => { const m = Math.hypot(...v); return v.map(x => x / m); };
    const q = Float64Array.from(seed), n = model.chain, wantDir = axis && along ? { s: axis.startsWith('-') ? -1 : 1, k: 'xyz'.indexOf(axis.replace('-', '')), v: unit(along) } : null;
    if (wantDir && wantDir.k < 0)
        throw Error(`axis is x, y or z (with a sign), not ${axis}`);
    // `turn`: a second direction, a vector of the tool frame (`local`) along a world direction (`along`): a SCARA's
    // hand, whose z is always down, turned so its fingers close across a plate's short side.
    const wantTurn = turn ? { local: unit(turn.local), v: unit(turn.along) } : null;
    let err = Infinity, ang = 0, it = 0;
    for (; it < iterations; it++) {
        const fk = forward(model, q, place), e = sub(to, fk.tool.p);
        const rows = [e[0], e[1], e[2]], J = [];
        let dirErr = null, turnAng = 0;
        if (wantDir) {
            const cur = scale([fk.tool.R[wantDir.k], fk.tool.R[3 + wantDir.k], fk.tool.R[6 + wantDir.k]], wantDir.s);
            dirErr = cross(cur, wantDir.v);
            ang = Math.atan2(Math.hypot(...dirErr), dot(cur, wantDir.v));
            // Orientation weighs a radian like 10 cm: a position error of millimetres is not traded for degrees.
            rows.push(dirErr[0] * 0.1, dirErr[1] * 0.1, dirErr[2] * 0.1);
        }
        if (wantTurn) {
            const R = fk.tool.R, l = wantTurn.local, cur = [0, 1, 2].map(r => R[3 * r] * l[0] + R[3 * r + 1] * l[1] + R[3 * r + 2] * l[2]), te = cross(cur, wantTurn.v);
            turnAng = Math.atan2(Math.hypot(...te), dot(cur, wantTurn.v));
            ang = Math.max(ang, turnAng);
            rows.push(te[0] * 0.1, te[1] * 0.1, te[2] * 0.1);
        }
        err = Math.hypot(...e);
        if (err < tolerance && ((!wantDir && !wantTurn) || ang < 1e-3))
            break;
        // A speed servo (a base driven by speeds) is kept where it is: a column of nothing.
        for (let c = 0; c < n; c++) {
            const j = model.joints[c], col = jacobianColumn(model, fk, c), w = scale(j.prismatic || j.velocity ? [0, 0, 0] : fk.axes[c], 0.1);
            J.push([...col, ...(wantDir ? w : []), ...(wantTurn ? w : [])]);
        }
        // Δq = Jᵀ (J Jᵀ + λ² I)⁻¹ e
        const m = rows.length, A = new Array(m);
        for (let r = 0; r < m; r++) {
            A[r] = new Array(m);
            for (let s = 0; s < m; s++) {
                let x = r === s ? damping * damping : 0;
                for (let c = 0; c < n; c++)
                    x += J[c][r] * J[c][s];
                A[r][s] = x;
            }
        }
        const y = solve(A, rows);
        for (let c = 0; c < n; c++) {
            let dq = 0;
            for (let r = 0; r < m; r++)
                dq += J[c][r] * y[r];
            const j = model.joints[c];
            q[c] = Math.min(j.hi, Math.max(j.lo, q[c] + dq));
        }
    }
    return { q, error: err, angle: ang, iterations: it };
}
/** How the tool point moves per unit of chain joint `c` at a pose (`fk`: forward's answer): m/rad, or m/m for a slide. */
function jacobianColumn(model, fk, c) {
    const j = model.joints[c], z = j.velocity ? [0, 0, 0] : fk.axes[c];
    return j.prismatic ? z : cross(z, sub(fk.tool.p, fk.origins[c]));
}
/** The tool point's Jacobian at a pose: one column [dx, dy, dz] per chain joint (m/rad), the columns inverse() solves by. */
export function positionJacobian(model, fk) {
    return Array.from({ length: model.chain }, (_, c) => jacobianColumn(model, fk, c));
}
/** Gaussian elimination with partial pivoting (small dense systems). */
function solve(A, b) {
    const n = b.length, M = A.map((r, i) => [...r, b[i]]);
    for (let c = 0; c < n; c++) {
        let p = c;
        for (let r = c + 1; r < n; r++)
            if (Math.abs(M[r][c]) > Math.abs(M[p][c]))
                p = r;
        [M[c], M[p]] = [M[p], M[c]];
        const d = M[c][c] || 1e-12;
        for (let r = c + 1; r < n; r++) {
            const f = M[r][c] / d;
            for (let k = c; k <= n; k++)
                M[r][k] -= f * M[c][k];
        }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let s = M[r][n];
        for (let k = r + 1; k < n; k++)
            s -= M[r][k] * x[k];
        x[r] = s / (M[r][r] || 1e-12);
    }
    return x;
}
/** The fields a robot records per frame (world/sim.js simLayout): each joint's q, q̇ and target, the tool's pose, what it holds. */
/**
 * A servo bus's goal by its tool point (docs/devices.md § a goal by tool point): `at` [x, y, z] in mm in the unit's
 * frame (the frame a world places the unit by: its position and rotation), solved by the channel's own kinematics (the
 * inverse kinematics the simulator and plan_pick_place's points use), from the joints where they are now (`values`, the
 * bus's last read). `down`: the tool's z axis points down, as a pick from above needs. `gripper`: 'open' | 'closed', the
 * gripper joint's end its semantics name. The solution must reach the point within 2 mm (and within 3° of down) with
 * every joint inside its range (the unit's calibrated travel), else it is refused with the reason: nothing is clamped
 * into a different point. → { joints: { <servo joint>: bus value }, error_mm, angles: { <joint>: rad } }
 */
export function toolGoal(channel, { at, down = false, gripper, values = {}, calibration = null, joints: ranges = channel.joints ?? [] } = {}) {
    if (!(Array.isArray(at) && at.length === 3 && at.every(Number.isFinite)))
        throw Error('a goal by tool point gives at: [x, y, z] in mm, in the unit\'s frame');
    if (!channel.kinematics || !channel.dynamics)
        throw Error(`channel ${channel.id} declares no kinematics and dynamics, so a goal cannot be a tool point: give joints`);
    if (gripper !== undefined && gripper !== 'open' && gripper !== 'closed')
        throw Error('gripper is open or closed');
    const model = robotModel({ channels: [channel] }, `channel ${channel.id}`), map = servoMap(channel, model, calibration);
    const seed = model.joints.map(j => map[j.name] && Number.isFinite(values[j.name]) ? map[j.name].toRad(values[j.name]) : (j.lo + j.hi) / 2);
    const r = inverse(model, seed, placement({ at: [0, 0, 0] }), { to: at.map(v => v / 1000), ...(down ? { axis: '-z', along: [0, 0, -1] } : {}) });
    const error_mm = r.error * 1000;
    if (error_mm > 2)
        throw Error(`[${at.join(', ')}] mm is out of reach: the tool point comes within ${error_mm.toFixed(1)} mm of it`);
    if (down && r.angle > 3 * Math.PI / 180)
        throw Error(`[${at.join(', ')}] mm is reached only with the tool ${(r.angle * 180 / Math.PI).toFixed(0)}° from pointing down`);
    const out = {}, angles = {};
    for (const j of model.joints.slice(0, model.chain)) {
        const v = Math.round(map[j.name].toSteps(r.q[j.index])), range = ranges.find(x => x.name === j.name);
        if (range && ((Number.isFinite(range.min) && v < range.min) || (Number.isFinite(range.max) && v > range.max)))
            throw Error(`[${at.join(', ')}] mm needs ${j.name} at ${v}, outside its range [${range.min}, ${range.max}]`);
        out[j.name] = v;
        angles[j.name] = r.q[j.index];
    }
    if (gripper !== undefined) {
        const g = (channel.joints ?? []).find(j => j.gripper || j.semantics?.min === 'closed' || j.semantics?.max === 'closed');
        const end = g && (g.semantics?.min === gripper ? 'min' : g.semantics?.max === gripper ? 'max' : null);
        if (!end)
            throw Error(`channel ${channel.id} has no gripper whose semantics name its ${gripper} end`);
        out[g.name] = (ranges.find(x => x.name === g.name) ?? g)[end];
    }
    return { joints: out, error_mm, angles };
}
/** What a command record of a goal by tool point says beside its joints: the point asked for and how the solve met it. */
export const pointFields = (record, solved) => ({ at: record.at, ...(record.down ? { down: true } : {}), ...(record.gripper ? { gripper: record.gripper } : {}), solved: { error_mm: Math.round(solved.error_mm * 100) / 100, angles: solved.angles } });
export const robotFields = joints => [...joints.flatMap(n => [`${n}.q`, `${n}.qd`, `${n}.target`]), 'tool.x', 'tool.y', 'tool.z', 'tool.qx', 'tool.qy', 'tool.qz', 'tool.qw', 'held'];
/**
 * The pose a definition declares as its home: each chain joint at its channel's `home` value (pose.js jointAngle: the
 * angle the chain is at there), the gripper open; in the tree form, each link's joint at its channel joint's `home`
 * (pose.js jointPosition). → { <joint>: radians }, or a refusal when a joint declares no home.
 */
export function homeJoints(definition, model) {
    const channel = (definition?.channels ?? []).find(c => c?.kinematics && c?.dynamics), out = {};
    if (!channel) {
        const own = definition.dynamics ? null : (definition.channels ?? []).find(c => c?.dynamics?.bodies), d = definition.dynamics ?? own.dynamics;
        for (const [name, dj] of Object.entries(d.joints ?? {})) {
            const ch = dj.channel ?? own?.id, jn = dj.joint ?? name, link = definition.links.find(l => l.joint?.channel === ch && l.joint.name === jn);
            const cj = (definition.channels ?? []).find(c => c.id === ch)?.joints?.find(j => j.name === jn);
            const deg = jointPosition(link.joint, Number.isFinite(cj?.home) ? cj.home : NaN, cj ?? {});
            if (deg === null)
                throw Error(`${model.address}: joint ${name} declares no home, so a robot of it needs its joints given`);
            const t = toModel(link.joint, deg), j = model.joints.find(x => x.name === name);
            if (t < j.lo || t > j.hi)
                throw Error(`${model.address}: joint ${name}'s home (${t} rad) is outside its range ${j.lo}..${j.hi}`);
            out[name] = t;
        }
        return out;
    }
    const k = channel.kinematics;
    for (const [i, link] of k.links.entries()) {
        const joint = (channel.joints ?? []).find(j => j.name === link.joint), raw = Number.isFinite(joint?.home) ? joint.home : 0;
        const t = jointAngle(link, raw, { angle: k.angle ?? {}, joint: joint ?? {} });
        if (t === null)
            throw Error(`${model.address}: joint ${link.joint} declares no home, so a robot of it needs its joints given`);
        const j = model.joints[i];
        if (t < j.lo || t > j.hi)
            throw Error(`${model.address}: joint ${link.joint}'s home (${t} rad) is outside its range ${j.lo}..${j.hi}`);
        out[link.joint] = t;
    }
    for (const f of model.gripper?.fingers ?? [])
        out[model.joints[f.index].name] = f.open;
    return out;
}
/**
 * The scene robot a unit of a design is, when its definition declares a machine the engine steps (robotModel,
 * either form): `{ id, device, at (m), yaw (rad), joints }` at the definition's home (homeJoints),
 * each joint without a home in its range at the angle nearest 0, the gripper open. Null when the definition is not
 * simulated: placing it then places a still unit only.
 */
export function sceneRobotOf(definition, { id, device, position = [0, 0, 0], rotation = 0, tilt_deg = 0 }) {
    let model;
    try {
        model = robotModel(definition, device);
    }
    catch {
        return null;
    }
    let joints;
    try {
        joints = homeJoints(definition, model);
    }
    catch {
        joints = Object.fromEntries(model.joints.map(j => [j.name, Math.min(Math.max(0, j.lo), j.hi)]));
        for (const f of model.gripper?.fingers ?? [])
            joints[model.joints[f.index].name] = f.open;
    }
    return { id, device, at: position.map(v => v / 1000), ...(rotation ? { yaw: rotation } : {}), ...(tilt_deg ? { tilt: tilt_deg * RAD } : {}), joints };
}
/**
 * The joints of the channel `channelId` in a tree-form robot (robotModel, `dynamics` over the link tree): each
 * `{ name (the model's joint), joint (the channel's joint), link (the link joint that carries it) }`. Null when the
 * robot is the chain of one channel (the channel's joint names are the model's).
 */
export function channelTreeJoints(definition, channelId) {
    if ((definition?.channels ?? []).some(c => c?.kinematics && c?.dynamics))
        return null;
    const own = definition.dynamics ? null : (definition.channels ?? []).find(c => c?.dynamics?.bodies), d = definition.dynamics ?? own?.dynamics;
    if (!d?.joints)
        return null;
    const out = [];
    for (const [name, dj] of Object.entries(d.joints)) {
        const ch = dj.channel ?? own?.id, jn = dj.joint ?? name;
        if (ch !== channelId)
            continue;
        const link = definition.links.find(l => l.joint?.channel === ch && l.joint.name === jn);
        out.push({ name, joint: (definition.channels ?? []).find(c => c.id === ch)?.joints?.find(j => j.name === jn) ?? { name: jn }, link: link.joint });
    }
    return out;
}

/**
 * Each servo joint's map to the scene robot's joint: { toRad(steps), toSteps(rad) }, by name. `calibration`: the
 * unit's (calibration.js appliedCalibration), whose zeros offset each chain joint.
 */
export function servoMap(channel, model, calibration = null, tree = null) {
    const k = channel.kinematics ?? {}, out = {}, frames = jointAngles(channel, calibration);
    for (const joint of channel.joints ?? []) {
        // A robot of a link tree (several buses): the bus's joint is the model's joint of its name there, posed by its link
        // joint (pose.js jointPosition), less the unit's zero for that joint.
        const t = tree?.find(x => x.joint.name === joint.name);
        if (t?.link.rate) {
            // A rate joint's value is a speed: the model's (rad/s, or m/s for a slide) is a speed servo's target.
            out[joint.name] = { toRad: v => toModel(t.link, rateOf(t.link.rate, v)), toSteps: r => rateValue(t.link.rate, fromModel(t.link, r)) };
            continue;
        }
        if (t) {
            const zero = calibration?.zeros?.[t.name] ?? 0;
            out[joint.name] = { toRad: v => toModel(t.link, jointPosition(t.link, v, t.joint)) - zero, toSteps: r => jointValueAt(t.link, fromModel(t.link, r + zero), t.joint) };
            continue;
        }
        if (tree)
            throw Error(`servo joint ${joint.name} of ${channel.id} is not a joint of the scene's robot, so the scene cannot follow it`);
        if (frames.has(joint.name)) {
            out[joint.name] = { toRad: v => frames.angleOf(joint.name, v), toSteps: r => frames.valueOf(joint.name, r) };
            continue;
        }
        const g = model.gripper, gj = g ? model.joints[g.index] : null;
        if (!gj || gj.name !== joint.name)
            throw Error(`servo joint ${joint.name} is not a joint of the scene's robot, so the scene cannot follow it`);
        const ends = joint.semantics ?? {}, closed = ends.min === 'closed' ? joint.min : ends.max === 'closed' ? joint.max : null;
        const open = ends.min === 'open' ? joint.min : ends.max === 'open' ? joint.max : null;
        if (!Number.isFinite(closed) || !Number.isFinite(open))
            throw Error(`the gripper ${joint.name} does not say which end of its range is closed and which open (semantics), so the scene's gripper cannot follow it`);
        const per = (g.open - g.closed) / (open - closed);
        out[joint.name] = { toRad: v => v === closed ? g.closed : v === open ? g.open : g.closed + (v - closed) * per, toSteps: r => closed + (r - g.closed) / per };
    }
    return out;
}
/**
 * A scene robot's joints as its unit's servo-bus states: each recorded frame's joint angles (`robot.<id>.<joint>.q`,
 * radians, simLayout) as the bus's values (servoMap's toSteps), one state record per frame at the run's start plus the
 * frame's time. A unit that is a robot of a simulation's scene has no bus of its own while the scene steps it; these are
 * what its channel reads in that run, so a part that rides on the unit's frame (a world's link with a `frame`) is posed
 * by the run's own frames (pose.js modelPose). `fields`: the frames' layout; `frames`: rows with t (s) first.
 * -> records, or null when the frames hold none of the channel's joints.
 */
export function robotStates({ fields, frames, started, robot, definition, channel }) {
    const tree = channelTreeJoints(definition, channel.id), map = servoMap(channel, robotModel(definition), null, tree);
    // A rate joint's channel value is a speed, not where the joint is: its state is not a value of the channel.
    const columns = (channel.joints ?? []).filter(j => !tree?.find(t => t.joint.name === j.name)?.link.rate)
        .map(j => ({ name: j.name, at: fields.indexOf(`robot.${robot}.${tree?.find(t => t.joint.name === j.name)?.name ?? j.name}.q`) })).filter(c => c.at >= 0);
    if (!columns.length)
        return null;
    const t0 = Date.parse(started);
    return frames.map(f => ({ t: new Date(t0 + f[0] * 1000).toISOString(), src: 'sim', kind: 'state', status: 'simulated', values: Object.fromEntries(columns.map(c => [c.name, map[c.name].toSteps(f[c.at])])) }));
}
