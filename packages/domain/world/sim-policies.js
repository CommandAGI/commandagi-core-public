/**
 * Control policies of a simulation scene (docs/formats.md § simulations, policies). A policy is a controller that a
 * run of the scene starts with: an agent of the run (`agent:policy-<id>`) that reads the world and gives the verbs a
 * person or any other agent gives (`ctrl`, `grip`, `motor` …). It runs beside the engine, in lockstep with it
 * (runtime/adapters/sim-policy-step.js, in the session's host): at each step its time has come it reads the world as it
 * is and its commands take effect at that step, so a page that lags or stops does not make it late. Each command is
 * recorded with the policy as its principal; the engine does not run policies, so the same file and the same commands
 * still give the same bytes, and a replay of the run needs no policy. A force drag, another agent or a person acts on
 * the same scene at the same time; the policy sees what happened at its next decision and reacts to it.
 *
 * Each step of a policy also says what it predicts: the pose it plans for its robots and bodies `lookahead` seconds
 * ahead. A view draws that as a ghost (scene.js setGhost), so a person sees where the machine is about to go.
 *
 *   scene.policies: [{ id, kind, hz?, lookahead?, … }]
 *     pick-place  { robot, moves: [{ body, to: [x, y, z], yaw?, lower?, not_before?, when?, after?, then? }], repeat?, centered?, align?, then?, park? }
 *                  take each body from above and set it down at `to` (its centre, metres); the moves of an assembly put
 *                  each part where its mate engages. `align`: the fingers close across the body's shorter side (a
 *                  plate's 85.48 mm), and the hand keeps that grasp turned to the move's `yaw` (radians; none: the yaw
 *                  it was taken at) as it sets the body down. A move starts once `when` holds and `after` seconds have passed
 *                  since the move before it ended; its `then` (steps) begin when it ends
 *     conveyor    { robot, joint, speed, stop_when?, run_when? }   a speed joint (a belt) runs at `speed` while
 *                  `run_when` holds and `stop_when` does not, else stands; it says so again whenever the robot's target
 *                  is not what it should be (a stop it was given, a refusal)
 *     jump        { root, joints: { <constraint>: { crouch, push, tuck } }, balance?: { feet, ankles }, every? }
 *                  a body jointed to its root by motorized revolute constraints: crouch, push off, tuck in flight,
 *                  land soft, stand; `balance` keeps the centre of mass over the `feet` (bodies) with the `ankles`
 *                  (constraints of joints) on the ground, and the feet flat in the air
 *     drive       { body, wheels: { left: [<constraint>], right: [<constraint>] }, radius, speed, track,
 *                  from: [x, y], to: [x, y] }   a wheeled body that drives from `from` to `to` and back, steering by
 *                  the speed difference of its wheels
 *     gait        { root, legs: [{ hip, knee, phase, bend? }], thigh, shin, height, stride, lift, period, duty?,
 *                  from: [x, y], to: [x, y], gains? }   a body on legs of two motorized revolute joints each walks
 *                  from `from` to `to` (a trot when diagonal legs share a phase): each foot's path is solved to hip and
 *                  knee angles; it steers back to its line by the stride of each side
 *     skills      { unit, program, observation? }   a G1's program of skills (g1-skills.js compilePlan) run through its arm
 *                  SDK, its hands' commands and its loco service (sim-skills.js)
 *     follow      { robot, leader?, map?, maxSpeed?, maxAccel?, divergence?, divergenceMs?, leaderTimeoutMs?, onStop? }
 *                  the robot's chain joints track a leader's angles (docs/follow.md; follow.js createFollower): the
 *                  runner gives the leader's newest sample as `ctx.leader()`; the policy sets the joints' targets (`ctrl`)
 *
 * Pure: no DOM, no network, no engine. `createPolicy(spec, ctx)` → { id, by, hz, act({ t, frame }) → { commands,
 * predict: { robots: { <id>: q (model order) }, bodies: { <id>: { p, q } } }, phase }, save() → state, load(state) }.
 */
import { forward, inverse } from './sim-robots.js';
import { createFollower, FOLLOW_DEFAULTS } from './follow.js';
import { humanoid, humanoidProblems, HUMANOID_JOINTS } from './sim-humanoid.js';
import { vehicle, vehicleProblems } from './sim-vehicles.js';
import { floor, floorProblems } from './sim-floor.js';
import { bodyId } from './sim-bodies.js';
import { bodyPose as poseOfBody } from './sim.js';
import { locomotion, locomotionProblems, RL_GYM_G1 } from './sim-locomotion.js';
import { skills, skillsProblems } from './sim-skills.js';
import { animalPolicy, animalProblems } from './sim-animals.js';

export const POLICY_KINDS = Object.freeze(['pick-place', 'conveyor', 'jump', 'drive', 'follow', 'gait', 'humanoid', 'animal', 'locomotion', 'vehicle', 'floor', 'skills']);
/**
 * A condition a policy waits on: `{ robot, channel, field, <op> }`, a value a robot's sensing channel reads (the
 * runner's `sensors`, the engine's sensors()), or `{ body, axis: 0 | 1 | 2, <op> }`, where a body is (m); <op> one of
 * eq, ne, lt, lte, gt, gte. A list holds when each of it does. A step of `then`: a command `{ verb, … }` given once,
 * `after` seconds after the step before it (or the move's end) and once its `when` holds.
 */
const COND_OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'];
function conditionProblem(c, where, { bodies, robots }) {
    const list = Array.isArray(c) ? c : [c];
    for (const x of list) {
        if (!x || typeof x !== 'object')
            return `${where}: a condition is { robot, channel, field, <op> } or { body, axis, <op> }`;
        const ops = COND_OPS.filter(k => x[k] !== undefined);
        if (ops.length !== 1 || !finite(x[ops[0]]))
            return `${where}: a condition has one of ${COND_OPS.join(', ')}, a number`;
        if (x.body !== undefined ? !(bodies.has(x.body) && [0, 1, 2].includes(x.axis)) : !(robots.has(x.robot) && typeof x.channel === 'string' && typeof x.field === 'string'))
            return `${where}: a condition names a robot of the scene with its channel and field, or a body of it with an axis`;
    }
    return null;
}
/** Whether condition `c` (or each of a list) holds on what the runner gave the policy: its frame and its sensors. */
export function holds(c, { layout, frame, sensors = [] }) {
    if (c === undefined)
        return true;
    return (Array.isArray(c) ? c : [c]).every(x => {
        const v = x.body !== undefined ? bodyPose(layout, frame, x.body).p[x.axis] : sensors.find(r => r.robot === x.robot && r.channel === x.channel)?.values?.[x.field];
        if (!finite(v))
            return false;
        return x.eq !== undefined ? v === x.eq : x.ne !== undefined ? v !== x.ne : x.lt !== undefined ? v < x.lt : x.lte !== undefined ? v <= x.lte : x.gt !== undefined ? v > x.gt : v >= x.gte;
    });
}
function stepsProblem(steps, where, ctx) {
    if (!Array.isArray(steps) || !steps.every(c => c && typeof c === 'object' && typeof c.verb === 'string'))
        return `${where}: then is a list of commands ({ verb, …, after?, when? })`;
    for (const c of steps) {
        if (c.after !== undefined && !(finite(c.after) && c.after >= 0))
            return `${where}: a step's after is seconds, 0 or more`;
        const no = c.when === undefined ? null : conditionProblem(c.when, `${where} step ${c.verb}`, ctx);
        if (no)
            return no;
    }
    return null;
}
/**
 * A list of steps given in order (see conditions above), as plain data (a policy's state is saved with its world):
 * `sequence(steps, t)` starts it at `t`; `due(q, t, input)` → the commands due now.
 */
function sequence(steps, t) {
    return { steps, i: 0, since: t };
}
function due(q, t, input) {
    const out = [];
    while (q.i < q.steps.length && t - q.since >= (q.steps[q.i].after ?? 0) && holds(q.steps[q.i].when, input)) {
        const { after: _a, when: _w, ...command } = q.steps[q.i++];
        out.push(structuredClone(command));
        q.since = t;
    }
    return out;
}
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(finite);
const unknown = (obj, allowed, where) => { for (const k of Object.keys(obj))
    if (!allowed.includes(k))
        throw Error(`${where}: unknown field ${k}`); };
/** The principal a policy acts as: every command it gives is recorded with it. */
export const policyPrincipal = spec => `agent:policy-${spec.id}`;
/** A humanoid's joints as its unit's constraints, before the unit is placed (its robots entry is not lowered yet). */
const HUMANOID_IDS = unit => HUMANOID_JOINTS.map(j => bodyId(unit, j));

/** Check `scene.policies` against what the scene declares. Repairs nothing. */
export function validatePolicies(s, { bodies, constraints, robots }) {
    if (s.policies === undefined)
        return;
    if (!Array.isArray(s.policies))
        throw Error('simulation: policies is a list');
    const ids = new Set(), joint = (id, where) => { if (!constraints.has(id))
        throw Error(`${where}: ${id} is not a constraint of this scene`); return (s.constraints ?? []).find(c => c.id === id); };
    for (const p of s.policies) {
        if (!p || !ID.test(p.id ?? '') || ids.has(p.id))
            throw Error(`policy ${p?.id}: missing, malformed or duplicate id`);
        ids.add(p.id);
        const where = `policy ${p.id}`;
        if (!POLICY_KINDS.includes(p.kind))
            throw Error(`${where}: kind must be one of ${POLICY_KINDS.join(', ')}`);
        if (p.hz !== undefined && !(finite(p.hz) && p.hz > 0 && p.hz <= 120))
            throw Error(`${where}: hz must be a number from 0 to 120`);
        if (p.lookahead !== undefined && !(finite(p.lookahead) && p.lookahead >= 0 && p.lookahead <= 5))
            throw Error(`${where}: lookahead must be 0 to 5 seconds`);
        const common = ['id', 'kind', 'hz', 'lookahead'];
        if (p.kind === 'locomotion') {
            // A G1's loco service (sim-locomotion.js): its unit a robot of bodies, placed or still a `robots` entry.
            const units = new Set([...[...bodies.values()].filter(b => b.unit && b.nodes).map(b => b.unit), ...robots]);
            const problems = locomotionProblems(p, { units });
            if (problems.length)
                throw Error(problems[0]);
        }
        else if (p.kind === 'skills') {
            // A G1's skills executor (sim-skills.js): a program of compilePlan's steps on a robot of bodies.
            const units = new Set([...[...bodies.values()].filter(b => b.unit && b.nodes).map(b => b.unit), ...robots]);
            const problems = skillsProblems(p, { units });
            if (problems.length)
                throw Error(problems[0]);
        }
        else if (p.kind === 'animal') {
            const units = new Set([...[...bodies.values()].filter(b => b.unit && b.nodes).map(b => b.unit), ...robots]);
            const problems = animalProblems(p, { units });
            if (problems.length)
                throw Error(problems[0]);
        }
        else if (p.kind === 'humanoid') {
            // Its unit: a robot of bodies, placed (its bodies name it) or still a `robots` entry of the scene.
            const units = new Set([...[...bodies.values()].filter(b => b.unit && b.nodes).map(b => b.unit), ...robots]);
            const placed = [...bodies.values()].some(b => b.unit === p.unit && b.nodes);
            const problems = humanoidProblems(p, { constraints: placed ? constraints : new Set([...constraints, ...HUMANOID_IDS(p.unit)]), units });
            if (problems.length)
                throw Error(problems[0]);
        }
        else if (p.kind === 'vehicle' || p.kind === 'floor') {
            // A vehicle's unit and a floor's people and vehicles: robots of bodies, placed or still `robots` entries.
            const units = new Set([...[...bodies.values()].filter(b => b.unit && b.nodes).map(b => b.unit), ...robots]);
            const problems = p.kind === 'vehicle' ? vehicleProblems(p, { constraints, units, bodies }) : floorProblems(p, { units, bodies, policies: s.policies });
            if (problems.length)
                throw Error(problems[0]);
        }
        else if (p.kind === 'pick-place') {
            unknown(p, [...common, 'robot', 'moves', 'repeat', 'then', 'centered', 'align', 'park'], where);
            if (p.align !== undefined && typeof p.align !== 'boolean')
                throw Error(`${where}: align is true or false`);
            if (p.park !== undefined && !vec(p.park, 3))
                throw Error(`${where}: park is [x, y, z] (metres): where the tool goes once the moves are done`);
            if (p.centered !== undefined && typeof p.centered !== 'boolean')
                throw Error(`${where}: centered is true or false`);
            const ctx = { bodies, robots };
            if (p.then !== undefined && stepsProblem(p.then, where, ctx))
                throw Error(stepsProblem(p.then, where, ctx));
            if (!robots.has(p.robot))
                throw Error(`${where}: robot must name a robot of this scene`);
            if (!Array.isArray(p.moves) || !p.moves.length)
                throw Error(`${where}: moves [{ body, to: [x, y, z] }] required`);
            for (const m of p.moves) {
                unknown(m ?? {}, ['body', 'to', 'yaw', 'lower', 'not_before', 'when', 'after', 'then'], `${where} move`);
                if (m?.yaw !== undefined && !(finite(m.yaw) && p.align === true))
                    throw Error(`${where}: move ${m?.body}: yaw is radians, for a policy that aligns its grasp (align: true)`);
                const no = (m?.when !== undefined ? conditionProblem(m.when, `${where} move ${m.body}`, { bodies, robots }) : null)
                    ?? (m?.then !== undefined ? stepsProblem(m.then, `${where} move ${m.body}`, { bodies, robots }) : null)
                    ?? (m?.after !== undefined && !(finite(m.after) && m.after >= 0) ? `${where} move ${m.body}: after is seconds, 0 or more` : null);
                if (no)
                    throw Error(no);
                if (!bodies.has(m?.body))
                    throw Error(`${where}: move body ${m?.body} is not a body of this scene`);
                if (!vec(m.to, 3))
                    throw Error(`${where}: move ${m.body}: to [x, y, z] (metres) required`);
                if (m.lower !== undefined && !finite(m.lower))
                    throw Error(`${where}: move ${m.body}: lower is metres above to`);
            }
            if (p.repeat !== undefined && typeof p.repeat !== 'boolean')
                throw Error(`${where}: repeat is true or false`);
        }
        else if (p.kind === 'conveyor') {
            unknown(p, [...common, 'robot', 'joint', 'speed', 'stop_when', 'run_when'], where);
            if (!robots.has(p.robot) || typeof p.joint !== 'string' || !finite(p.speed))
                throw Error(`${where}: robot, joint (its speed joint) and speed are required`);
            for (const k of ['stop_when', 'run_when'])
                if (p[k] !== undefined && conditionProblem(p[k], `${where} ${k}`, { bodies, robots }))
                    throw Error(conditionProblem(p[k], `${where} ${k}`, { bodies, robots }));
        }
        else if (p.kind === 'jump') {
            unknown(p, [...common, 'root', 'joints', 'balance', 'every', 'gains'], where);
            if (!bodies.has(p.root))
                throw Error(`${where}: root must name a body`);
            if (!p.joints || typeof p.joints !== 'object' || !Object.keys(p.joints).length)
                throw Error(`${where}: joints { <constraint>: { crouch, push, tuck } } required`);
            for (const [id, a] of Object.entries(p.joints)) {
                const c = joint(id, where);
                if (c.type !== 'revolute' || !c.motor || 'torque' in c.motor)
                    throw Error(`${where}: ${id} must be a revolute constraint with a motor { target, stiffness, damping }`);
                unknown(a ?? {}, ['crouch', 'push', 'tuck'], `${where} joint ${id}`);
                if (!['crouch', 'push', 'tuck'].every(k => finite(a?.[k])))
                    throw Error(`${where}: joint ${id} needs crouch, push and tuck (radians)`);
            }
            if (p.balance !== undefined) {
                unknown(p.balance ?? {}, ['feet', 'ankles'], `${where} balance`);
                if (!(Array.isArray(p.balance.feet) && p.balance.feet.length && p.balance.feet.every(id => bodies.has(id))))
                    throw Error(`${where}: balance.feet names the bodies it stands on`);
                for (const k of ['ankles'])
                    if (!(Array.isArray(p.balance[k] ?? []) && (p.balance[k] ?? []).every(id => id in p.joints)))
                        throw Error(`${where}: balance.${k} names joints of joints`);
            }
            if (p.gains !== undefined) {
                unknown(p.gains ?? {}, Object.keys(JUMP_GAINS), `${where} gains`);
                for (const [k, v] of Object.entries(p.gains))
                    if (!(finite(v) && v >= 0))
                        throw Error(`${where}: gains.${k} must be a number 0 or more`);
            }
            if (p.every !== undefined && !(finite(p.every) && p.every >= 1))
                throw Error(`${where}: every is the seconds from one jump to the next, 1 or more`);
        }
        else if (p.kind === 'gait') {
            unknown(p, [...common, 'root', 'legs', 'thigh', 'shin', 'height', 'stride', 'lift', 'period', 'duty', 'from', 'to', 'gains'], where);
            if (!bodies.has(p.root))
                throw Error(`${where}: root must name a body`);
            if (!Array.isArray(p.legs) || !p.legs.length)
                throw Error(`${where}: legs [{ hip, knee, phase }] required`);
            for (const leg of p.legs) {
                unknown(leg ?? {}, ['hip', 'knee', 'phase', 'bend'], `${where} leg`);
                for (const k of ['hip', 'knee']) {
                    const c = joint(leg?.[k], where);
                    if (c.type !== 'revolute' || !c.motor || 'torque' in c.motor || c.motor.velocity !== undefined)
                        throw Error(`${where}: ${leg[k]} must be a revolute constraint with a motor { target, stiffness, damping }`);
                }
                if (!(finite(leg.phase) && leg.phase >= 0 && leg.phase < 1))
                    throw Error(`${where}: leg ${leg.hip}: phase is a fraction of the period, 0 to under 1`);
                if (leg.bend !== undefined && leg.bend !== 1 && leg.bend !== -1)
                    throw Error(`${where}: leg ${leg.hip}: bend is 1 (knee forward) or -1 (knee back)`);
            }
            for (const k of ['thigh', 'shin', 'height', 'stride', 'lift', 'period'])
                if (!(finite(p[k]) && p[k] > 0))
                    throw Error(`${where}: ${k} must be a positive number (metres, seconds)`);
            if (!(p.height < p.thigh + p.shin))
                throw Error(`${where}: height must be less than thigh + shin (the knees bend)`);
            if (p.duty !== undefined && !(finite(p.duty) && p.duty > 0 && p.duty < 1))
                throw Error(`${where}: duty is the stance's fraction of the period, between 0 and 1`);
            if (!vec(p.from, 2) || !vec(p.to, 2))
                throw Error(`${where}: from and to [x, y] (metres) required`);
            if (p.gains !== undefined) {
                unknown(p.gains ?? {}, Object.keys(GAIT_GAINS), `${where} gains`);
                for (const [k, v] of Object.entries(p.gains))
                    if (!(finite(v) && v >= 0))
                        throw Error(`${where}: gains.${k} must be a number 0 or more`);
            }
        }
        else if (p.kind === 'follow') {
            unknown(p, [...common, 'robot', 'channel', 'reality', 'leader', 'map', ...Object.keys(FOLLOW_DEFAULTS)], where);
            if (!robots.has(p.robot))
                throw Error(`${where}: robot must name a robot of this scene`);
            if (p.reality !== undefined && p.reality !== 'simulation')
                throw Error(`${where}: a scene's follower is simulated: reality is simulation`);
            // Where the leader comes from is the runner's (ctx.leader()); a world's declaration names it (follow.js).
            if (p.leader !== undefined && !(p.leader && typeof p.leader === 'object' && typeof p.leader.unit === 'string' && typeof p.leader.run === 'string'))
                throw Error(`${where}: leader is { unit, run, channel? }`);
            if (p.map !== undefined && !(p.map && typeof p.map === 'object' && !Array.isArray(p.map) && Object.values(p.map).every(v => typeof v === 'string')))
                throw Error(`${where}: map must be { <robot joint>: <leader joint> }`);
            for (const k of ['maxSpeed', 'maxAccel', 'divergence', 'divergenceMs', 'leaderTimeoutMs'])
                if (p[k] !== undefined && !(finite(p[k]) && p[k] > 0))
                    throw Error(`${where}: ${k} must be a positive number`);
            if (p.onStop !== undefined && p.onStop !== 'hold' && p.onStop !== 'torque-off')
                throw Error(`${where}: onStop must be hold or torque-off`);
        }
        else {
            unknown(p, [...common, 'body', 'wheels', 'radius', 'speed', 'track', 'from', 'to'], where);
            if (!bodies.has(p.body))
                throw Error(`${where}: body must name a body`);
            for (const side of ['left', 'right']) {
                const list = p.wheels?.[side];
                if (!Array.isArray(list) || !list.length)
                    throw Error(`${where}: wheels.${side} [<constraint>] required`);
                for (const id of list) {
                    const c = joint(id, where);
                    if (c.type !== 'revolute' || !c.motor || 'torque' in c.motor)
                        throw Error(`${where}: wheel ${id} must be a revolute constraint with a motor { velocity, stiffness, damping }`);
                }
            }
            for (const k of ['radius', 'speed', 'track'])
                if (!(finite(p[k]) && p[k] > 0))
                    throw Error(`${where}: ${k} must be a positive number (metres, m/s)`);
            if (!vec(p.from, 2) || !vec(p.to, 2))
                throw Error(`${where}: from and to [x, y] (metres) required`);
        }
    }
}

// ── reading a frame ────────────────────────────────────────────────────────────────────────────────────────────────
/** A body's pose in a frame: { p, q, v, w } (a fixed body's is its recorded pose, still; world/sim.js bodyPose). */
export function bodyPose(layout, frame, id) {
    const b = poseOfBody(layout, frame, id);
    if (!b)
        throw Error(`no body ${id} in this frame`);
    return b;
}
/** A robot's joints in a frame, in its model's order: { q, target, held }. */
export function robotPose(layout, frame, id, model) {
    const r = layout.robots.find(x => x.id === id), q = new Float64Array(model.joints.length), target = new Float64Array(model.joints.length);
    r.joints.forEach((name, k) => { const i = model.joints.findIndex(j => j.name === name); q[i] = frame[r.at + 3 * k]; target[i] = frame[r.at + 3 * k + 2]; });
    return { q, target, held: frame[r.at + 3 * r.joints.length + 7] };
}

// ── small maths ────────────────────────────────────────────────────────────────────────────────────────────────────
const minjerk = s => { const x = Math.min(1, Math.max(0, s)); return x * x * x * (10 - 15 * x + 6 * x * x); };
const rot = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
const qmul = ([ax, ay, az, aw], [bx, by, bz, bw]) => [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
const qaxis = ([x, y, z], t) => { const n = Math.hypot(x, y, z) || 1, s = Math.sin(t / 2) / n; return [x * s, y * s, z * s, Math.cos(t / 2)]; };
const add = (a, b) => a.map((v, i) => v + b[i]);
/** The pitch of a body about its own y axis from upright (radians; positive leans its top toward +x). */
const pitchOf = q => { const up = rot(q, [0, 0, 1]); return Math.atan2(up[0], up[2]); };
const yawOf = q => { const f = rot(q, [1, 0, 0]); return Math.atan2(f[1], f[0]); };

/**
 * Where each body of a tree of revolute constraints is when its joints are at `angles` and its root at `rootPose`
 * (every body of the tree starts upright and aligned, so a joint at 0 leaves its child as the scene placed it).
 * → { <body>: { p, q } }. What a policy predicts for an articulated body: its planned joints on its root's predicted pose.
 */
export function treePoses(scene, root, rootPose, angles) {
    const out = { [root]: rootPose }, cons = scene.constraints ?? [];
    const walk = parent => {
        for (const c of cons) {
            if (c.a !== parent || out[c.b] || c.type !== 'revolute')
                continue;
            const P = out[parent], q = qmul(P.q, qaxis(c.axis, angles[c.id] ?? 0)), anchor = add(P.p, rot(P.q, c.anchor_a));
            out[c.b] = { p: add(anchor, rot(q, c.anchor_b.map(v => -v))), q };
            walk(c.b);
        }
    };
    walk(root);
    return out;
}

// ── pick-place ─────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Take each body from above and set it down at its `to`. Every move is a sequence of joint-space segments, each a
 * minimum-jerk path from the joints' set point now to a goal the policy solves for (inverse kinematics on the robot's
 * own model), streamed as `ctrl` set points at the policy's rate, with `grip` between them. It reacts to what it sees:
 * a body that moved before the grasp is followed (the approach is solved again), a body that leaves the jaws sends the
 * arm back for it, and a goal out of reach makes it wait and say so (`lost` after 2 s). The path goes to the engine as a
 * `trajectory` of the next 0.3 s, so the arm moves smoothly even when the policy's next decision comes late.
 */
function pickPlace(spec, { layout, scene, robots }) {
    const R = robots[spec.robot], { model, place } = R, chain = model.chain, g = model.gripper, look = spec.lookahead ?? 0.5;
    const names = model.joints.slice(0, chain).map(j => j.name), down = { axis: '-z', along: [0, 0, -1] };
    const half = id => { const sh = (scene.bodies ?? []).find(b => b.id === id).shape; return sh.type === 'box' ? Math.min(sh.hx, sh.hy) : sh.r ?? 0.0125; };
    const S = { move: 0, step: 'open', seg: null, wait: 0, set: null, tries: 0, gripClosed: false, done: false, aimed: null, ended: 0, then: [], last: null, gap: null };
    // `align`: the direction the fingers close along, in the tool's frame (the leading finger's axis in its carrier's
    // frame), and the world direction it is to point (S.gap, horizontal), solved for with the tool's down.
    const R0v = (R, v) => [0, 1, 2].map(r => R[3 * r] * v[0] + R[3 * r + 1] * v[1] + R[3 * r + 2] * v[2]);
    const gapLocal = spec.align ? (g ? R0v(model.joints[g.index].R0, model.joints[g.index].axis) : null) : null;
    if (spec.align && !gapLocal)
        throw Error(`pick-place ${spec.id ?? ''}: align needs a robot with a gripper`.replace('  ', ' '));
    const turnOf = gap => gap ? { turn: { local: gapLocal, along: gap } } : {};
    /** The body's shorter horizontal axis in the world, signed to the side the fingers' axis points now (so the hand turns the least). */
    const shortSide = (pose, id, q) => {
        const sh = (scene.bodies ?? []).find(b => b.id === id).shape, [x, y, z, w] = pose.q;
        const col = sh.type === 'box' && sh.hx > sh.hy ? [2 * (x * y - z * w), 1 - 2 * (x * x + z * z)] : [1 - 2 * (y * y + z * z), 2 * (x * y + z * w)];
        const n = Math.hypot(...col) || 1, v = [col[0] / n, col[1] / n, 0], now = gapNow(q);
        return now && now[0] * v[0] + now[1] * v[1] < 0 ? v.map(c => -c) : v;
    };
    const gapNow = q => { if (!gapLocal) return null; const R = forward(model, q, place).tool.R, v = R0v(R, gapLocal), n = Math.hypot(v[0], v[1]) || 1; return [v[0] / n, v[1] / n, 0]; };
    const turnBy = (v, a) => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a), 0];
    const yawOf = q4 => { const [x, y, z, w] = q4; return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)); };
    // From where the arm is first; when that solve does not come within reach, from where it started (a solve from a pose
    // far round its base can stop at a joint's end short of a point it reaches).
    const solve = (to, seed, withAxis = true, gap = S.gap) => {
        for (const from of [seed, ...(S.home ? [S.home] : [])]) {
            const r = inverse(model, from, place, { to, ...(withAxis ? down : {}), ...turnOf(gap) });
            if (r.error < 0.012 && (!gap || r.angle < 0.02))
                return r.q;
        }
        return null;
    };
    /** The tool point over a body: the tool point is the fixed jaw's inner face, so the body's centre is half its width along the jaw gap from it (`centered`: two fingers close on the tool point, and it is over the body's centre). */
    const over = (at, id, q) => { const fk = forward(model, q, place), gap = [fk.tool.R[0], fk.tool.R[3]], n = Math.hypot(...gap) || 1, off = spec.centered ? 0 : half(id) + 0.004; return [at[0] - gap[0] / n * off, at[1] - gap[1] / n * off]; };
    const goTo = (t, q, dur, path = null) => { S.seg = { t0: t, dur, from: Float64Array.from(S.set), to: Float64Array.from(q), path }; };
    /** The set point along a segment: between its ends in joint space, or along its tool path (solved points) when it has one. */
    const setAt = (seg, t) => {
        const k = minjerk((t - seg.t0) / seg.dur), out = new Float64Array(seg.from.length);
        if (seg.path) {
            const x = k * (seg.path.length - 1), i = Math.min(seg.path.length - 2, Math.floor(x)), u = x - i, a = seg.path[i], b = seg.path[i + 1];
            for (let j = 0; j < out.length; j++)
                out[j] = a[j] + (b[j] - a[j]) * u;
            return out;
        }
        for (let i = 0; i < out.length; i++)
            out[i] = seg.from[i] + (seg.to[i] - seg.from[i]) * k;
        return out;
    };
    /**
     * The joints along the tool point's way from `a` to `b` (m), one solve every 5 cm from the last, the tool pointing
     * down: round the arm's base at a radius and a height that change evenly, so a carried body goes across level and
     * never through the arm's own column, and not on the arc a move between two poses makes. Null when a point of it is
     * out of reach.
     */
    const line = (a, b, seed, gapA = S.gap, gapB = gapA) => {
        // The fingers' direction turns evenly from `gapA` to `gapB` along the way (the least turn between them).
        const turnAt = gapA && gapB ? (() => { const a0 = Math.atan2(gapA[1], gapA[0]); let d = Math.atan2(gapB[1], gapB[0]) - a0; d = Math.atan2(Math.sin(d), Math.cos(d)); return u => [Math.cos(a0 + d * u), Math.sin(a0 + d * u), 0]; })() : () => null;
        const o = place.p, polar = p => [Math.hypot(p[0] - o[0], p[1] - o[1]), Math.atan2(p[1] - o[1], p[0] - o[0])], [ra, ta] = polar(a), [rb, tb0] = polar(b);
        let tb = tb0;
        while (tb - ta > Math.PI)
            tb -= 2 * Math.PI;
        while (tb - ta < -Math.PI)
            tb += 2 * Math.PI;
        const at = u => { const r = ra + (rb - ra) * u, th = ta + (tb - ta) * u; return [o[0] + r * Math.cos(th), o[1] + r * Math.sin(th), a[2] + (b[2] - a[2]) * u]; };
        const n = Math.max(2, Math.ceil(Math.max(Math.hypot(...b.map((v, i) => v - a[i])), Math.abs(tb - ta) * Math.max(ra, rb)) / 0.05) + 1), path = [Float64Array.from(seed)];
        for (let k = 1; k < n; k++) {
            const r = inverse(model, path[k - 1], place, { to: at(k / (n - 1)), ...down, ...turnOf(turnAt(k / (n - 1))) });
            if (r.error >= 0.012 || (gapA && r.angle >= 0.02))
                return null;
            path.push(r.q.slice(0, chain));
        }
        return path;
    };
    /** Up to the higher of the two heights, then across to where `q` puts the tool: null when a point is out of reach. */
    const overTo = q => {
        const a = forward(model, S.set, place).tool.p, b = forward(model, q, place).tool.p, up = [a[0], a[1], Math.max(a[2], b[2])];
        const now = gapNow(S.set), rise = line(a, up, S.set, now, now), across = rise && line(up, b, rise.at(-1), now, S.gap);
        return rise && across ? [...rise, ...across.slice(1)] : null;
    };
    const STEPS = ['open', 'above', 'down', 'close', 'lift', 'carry', 'lower', 'release', 'retreat'];
    /** A goal out of reach: it waits and says so; out of reach for 2 s (the body knocked off the bench), it is `lost`. */
    const unreachable = (t, commands, me) => { S.lostSince ??= t; return { commands, predict: { robots: { [spec.robot]: me.target } }, phase: t - S.lostSince > 2 ? 'lost' : 'out of reach' }; };
    return {
        state: S,
        act({ t, frame, sensors = [] }) {
            const me = robotPose(layout, frame, spec.robot, model), commands = [], input = { layout, frame, sensors };
            // What each finished move (and the last, the policy's own) said to do next, each in its own time.
            for (const q of S.then)
                commands.push(...due(q, t, input));
            if (!S.set) {
                S.set = me.target.slice(0, chain);
                S.home = Float64Array.from(me.target);
            }
            const moves = spec.moves, m = moves[S.move];
            if (S.done || !m)
                return { commands, predict: { robots: { [spec.robot]: me.target } }, phase: 'done' };
            const body = bodyPose(layout, frame, m.body), held = me.held >= 0;
            // In a multi-robot cell: another arm still holding this body, or its tool still inside the body's handoff
            // zone (retracting after a drop), holds this arm back so two arms never reach into the same pad at once.
            const bodyIndex = layout.bodies.findIndex(b => b.id === m.body);
            const otherRobotBusy = layout.robots.some(r => {
                if (r.id === spec.robot || !robots[r.id]?.model?.gripper)
                    return false;
                const toolAt = r.at + 3 * r.joints.length;
                if (frame[toolAt + 7] === bodyIndex)
                    return true;
                const tx = frame[toolAt], ty = frame[toolAt + 1];
                return Math.hypot(tx - body.p[0], ty - body.p[1]) < 0.22;
            });
            const next = step => { S.step = step; S.seg = null; S.wait = t; };
            // A segment is done when its time is up and the arm is there (each chain joint within 0.03 rad of where the
            // segment ends), or 3 s later whatever it reached: an arm slower than its plan, or stopped on the way, is not
            // taken to have arrived.
            const segDone = (extra = 0) => {
                if (!S.seg || t < S.seg.t0 + S.seg.dur + extra)
                    return false;
                if (S.seg.to.every((v, i) => Math.abs(me.q[i] - v) < 0.03))
                    return true;
                // Not there 3 s after its time: an arm whose servos stop short of a goal (friction, a load) goes on from
                // near it; one stopped far from it (on a frame in its way, held) plans the step again from where it is.
                if (t >= S.seg.t0 + S.seg.dur + 3) {
                    const off = Math.hypot(...forward(model, me.q, place).tool.p.map((v, i) => v - forward(model, S.seg.to, place).tool.p[i]));
                    if (off < 0.08)
                        return true;
                    S.set = me.q.slice(0, chain);
                    S.seg = null;
                }
                return false;
            };
            const grip = close => { if (S.gripClosed !== close) {
                commands.push({ verb: 'grip', close, robotId: spec.robot });
                S.gripClosed = close;
            } };
            // A held body that leaves the jaws (pulled out, knocked off) sends the arm back for it.
            if (['lift', 'carry', 'lower'].includes(S.step) && !held) {
                S.tries++;
                next('open');
            }
            if (S.step === 'open') {
                grip(false);
                // A machine that holds the body until its cycle ends, or a neighbour arm still holding or clearing the
                // handoff zone: the arm waits, open, for its turn.
                if (t - S.wait > 0.3 && t >= (m.not_before ?? 0) && t - S.ended >= (m.after ?? 0) && holds(m.when, input) && !otherRobotBusy)
                    next('above');
            }
            if (S.step === 'above' || S.step === 'down') {
                if (S.step === 'above' && !S.seg && otherRobotBusy)
                    return { commands, predict: { robots: { [spec.robot]: me.target } }, phase: `waiting ${m.body}` };
                const z = S.step === 'above' ? body.p[2] + 0.07 : body.p[2] + 0.006, seed = S.seg?.to ?? S.set;
                if (gapLocal)
                    S.gap = shortSide(body, m.body, seed);
                const q0 = solve([body.p[0], body.p[1], body.p[2] + 0.07], seed), xy = q0 && over(body.p, m.body, q0), q = xy && solve([xy[0], xy[1], z], q0);
                if (!q)
                    return unreachable(t, commands, me);
                S.lostSince = null;
                // The body moved since this segment was planned (a person dragged it): plan again from the set point now.
                const aim = [xy[0], xy[1], z];
                if (!S.seg || Math.hypot(...aim.map((v, i) => v - S.aimed[i])) > 0.006) {
                    // Over to the body: straight up to the height it goes over at, then across, so the arm does not
                    // sweep low through what stands between (a belt's frame) on its way from where it set the last down.
                    const path = S.step === 'above' ? overTo(q) : null;
                    if (gapLocal && S.step === 'above')
                        S.taken = { yaw: yawOf(body.q), gap: S.gap };
                    goTo(t, path ? path.at(-1) : q, S.step === 'above' ? 1.4 : 0.9, path);
                    S.aimed = aim;
                }
                if (segDone(0.15))
                    next(S.step === 'above' ? 'down' : 'close');
            }
            if (S.step === 'close') {
                grip(true);
                if (t - S.wait > 0.6) {
                    if (held)
                        next('lift');
                    else {
                        S.tries++;
                        next('open');
                    }
                }
            }
            if (S.step === 'lift' || S.step === 'carry' || S.step === 'lower' || S.step === 'retreat') {
                if (!S.seg) {
                    const tool = forward(model, S.set, place).tool.p, to = m.to;
                    // After the last move (or before a next move whose body is not yet within reach, as in a relay handoff)
                    // the arm goes back to its `park` place — or its starting `S.home` pose in a multi-arm cell when no
                    // explicit `park` is given — clearing the shared pad for a neighbour arm.
                    const hasOtherGripper = layout.robots.some(r => r.id !== spec.robot && robots[r.id]?.model?.gripper);
                    const nextMove = moves[S.move + 1];
                    const nextOutOfReach = !!nextMove && !solve(bodyPose(layout, frame, nextMove.body).p.map((v, i) => i === 2 ? v + 0.07 : v), S.set);
                    const clearPad = S.step === 'retreat' && ((S.move + 1 >= moves.length && !spec.repeat) || nextOutOfReach);
                    const parking = clearPad && (!!spec.park || hasOtherGripper);
                    const aim = S.step === 'lift' ? [tool[0], tool[1], tool[2] + 0.07] : S.step === 'carry' ? null : S.step === 'lower' ? null : parking ? (spec.park ?? null) : [tool[0], tool[1], tool[2] + 0.07];
                    let q;
                    // Where the fingers point at the place: as taken, turned by the move's yaw less the yaw it was taken at.
                    const placeGap = gapLocal && S.taken ? (m.yaw === undefined ? S.taken.gap : turnBy(S.taken.gap, m.yaw - S.taken.yaw)) : null, fromGap = gapLocal ? gapNow(S.set) : null;
                    if (gapLocal)
                        S.gap = S.step === 'lift' ? fromGap : placeGap;
                    if (parking && !spec.park)
                        q = S.home.slice(0, chain);
                    else if (aim)
                        // Straight up, the tool still pointing down: an open hand that turns as it rises sweeps its fingers through what it set down.
                        q = solve(aim, S.set) ?? solve(aim, S.set, false);
                    else {
                        // The body hangs in the jaws where it was taken: aim the tool so the body's centre comes to `to`.
                        const fk = forward(model, S.set, place), off = body.p.map((v, i) => v - fk.tool.p[i]);
                        // It carries the body over at the height it was lifted to, and lowers it at its place: so the
                        // path does not sweep it through what stands between (a belt, a machine's guard).
                        const aimAt = [to[0] - off[0], to[1] - off[1], (S.step === 'carry' ? Math.max(to[2] + 0.06, body.p[2]) : to[2] + (m.lower ?? 0.004)) - off[2]];
                        q = solve(aimAt, S.set) ?? solve(aimAt, S.set, false);
                    }
                    if (!q)
                        return unreachable(t, commands, me);
                    S.lostSince = null;
                    const path = S.step === 'carry' ? line(forward(model, S.set, place).tool.p, forward(model, q, place).tool.p, S.set, fromGap, placeGap) : parking ? overTo(q) : null;
                    goTo(t, path ? path.at(-1) : q, S.step === 'carry' || parking ? 1.6 : S.step === 'lower' ? 1.0 : 0.8, path);
                }
                if (segDone(0.2)) {
                    if (S.step === 'lift')
                        next('carry');
                    else if (S.step === 'carry')
                        next('lower');
                    else if (S.step === 'lower')
                        next('release');
                    else {
                        const after = [...(m.then ?? []), ...(S.move + 1 >= moves.length && !spec.repeat ? spec.then ?? [] : [])];
                        if (after.length) {
                            const q = sequence(after, t);
                            S.then.push(q);
                            commands.push(...due(q, t, input));
                        }
                        S.ended = t;
                        S.move++;
                        S.tries = 0;
                        if (S.move >= moves.length) {
                            if (spec.repeat)
                                S.move = 0;
                            else
                                S.done = true;
                        }
                        next('open');
                    }
                }
            }
            if (S.step === 'release') {
                grip(false);
                if (t - S.wait > 0.5)
                    next('retreat');
            }
            // Stream the set point along the segment; predict the set point `look` seconds on (the gripper as it is going).
            const ahead = new Float64Array(model.joints.length);
            if (S.seg) {
                // The next 0.3 s of the path as a trajectory, so the arm moves smoothly however late the next frame comes.
                S.set = setAt(S.seg, t);
                const waypoints = [0, 0.05, 0.1, 0.15, 0.2, 0.3].map(dt => { const q = setAt(S.seg, t + dt), targets = {}; names.forEach((n, i) => { targets[n] = q[i]; }); return { at: dt, targets }; });
                commands.push({ verb: 'trajectory', waypoints, robotId: spec.robot });
                ahead.set(setAt(S.seg, t + look));
            }
            else
                ahead.set(S.set);
            // The jaw: open while it goes, where it is once it has closed on the body.
            if (g)
                ahead[g.index] = S.gripClosed ? me.q[g.index] : g.open;
            return { commands, predict: { robots: { [spec.robot]: ahead } }, phase: `${STEPS.includes(S.step) ? S.step : ''} ${m.body}`.trim() };
        }
    };
}

// ── jump ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The jump's gains, unless its spec gives its own (`gains`): push and landing stiffness (times the declared), how deep
 * the landing crouch is (of the crouch), the ankles' answer to the centre of mass ahead of the feet (rad/m) and to
 * its speed (rad per m/s), how far behind the feet it keeps that centre per metre they have hopped forward (`home`),
 * and how much of a grounded foot's own tilt the ankle takes back (`flat`, rad per rad).
 * A robot's own are found by a sweep with the policy seeing frames up to 16 steps old and its commands landing as
 * late (a page's delay), at the scene's contact stiffness and at a stiff one; its world's test holds them.
 */
export const JUMP_GAINS = Object.freeze({ push: 2.5, land: 1, soft: 0.3, ax: 3, av: 0.8, home: 0, flat: 1 });
/**
 * A legged body jumps in place: stand, crouch, push off (the joints to `push` at full stiffness), tuck while in the
 * air, land into the crouch (it absorbs the fall), stand, and again `every` seconds. Balance: the `balance` joints
 * turn against the root's pitch and its pitch rate, so a push (a person's drag) is caught. It predicts its root on a
 * ballistic arc from its velocity now and its joints where its plan has them `lookahead` seconds on.
 */
function jump(spec, { layout, scene }) {
    const K = { ...JUMP_GAINS, ...spec.gains };
    const joints = Object.entries(spec.joints), every = spec.every ?? 3, look = spec.lookahead ?? 0.35, g = (scene.gravity ?? [0, 0, -9.81])[2];
    const cons = Object.fromEntries((scene.constraints ?? []).map(c => [c.id, c]));
    const S = { phase: 'stand', t0: 0, sent: {}, ground: null, foot: 0, off: false };
    // The bodies of its tree and their masses (the centre of mass the balance keeps over the feet).
    const masses = Object.keys(treePoses(scene, spec.root, { p: [0, 0, 0], q: [0, 0, 0, 1] }, {})).concat((scene.constraints ?? []).filter(c => c.type === 'fixed' && c.a === spec.root).map(c => c.b)).map(id => [id, (scene.bodies ?? []).find(b => b.id === id)?.mass ?? 1]);
    const pose = (name, k = 1) => Object.fromEntries(joints.map(([id, a]) => [id, (name === 'stand' ? 0 : a[name]) * k]));
    const plan = (phase, t) => {
        const s = t - S.t0;
        if (phase === 'crouch')
            return pose('crouch', minjerk(s / 0.45));
        if (phase === 'push')
            return pose('push');
        if (phase === 'tuck')
            return pose('tuck');
        if (phase === 'land')
            return pose('crouch', K.soft);
        if (phase === 'rise') {
            const k = minjerk(s / 0.6);
            return Object.fromEntries(joints.map(([id, a]) => [id, a.crouch * K.soft * (1 - k)]));
        }
        return pose('stand');
    };
    return {
        state: S,
        act({ t, frame }) {
            const root = bodyPose(layout, frame, spec.root), commands = [], pitch = pitchOf(root.q), rate = rot(root.q, [0, 1, 0]).reduce((s, v, i) => s + v * root.w[i], 0);
            if (S.ground === null) {
                S.ground = root.p[2];
                S.foot = spec.balance ? Math.min(...spec.balance.feet.map(id => bodyPose(layout, frame, id).p[2])) : 0;
                S.x0 = spec.balance ? spec.balance.feet.reduce((x, id) => x + bodyPose(layout, frame, id).p[0], 0) / spec.balance.feet.length : 0;
            }
            const lift = root.p[2] - S.ground, go = phase => { S.phase = phase; S.t0 = t; };
            // Down: the root has fallen to under 60 % of its standing height. It gives no more commands; a view may start again.
            if (root.p[2] < 0.6 * S.ground)
                S.phase = 'fallen';
            if (S.phase === 'fallen')
                return { commands: [], predict: { bodies: {} }, phase: 'fallen' };
            if (S.phase === 'stand' && t - S.t0 > every - 1.5 && Math.abs(pitch) < 0.12)
                go('crouch');
            else if (S.phase === 'crouch' && t - S.t0 > 0.55)
                go('push');
            else if (S.phase === 'push' && (S.off || lift > 0.2 || t - S.t0 > 0.3))
                go('tuck');
            else if (S.phase === 'tuck' && (root.v[2] < -0.2 && lift < 0.12 || t - S.t0 > 1.2))
                go('land');
            else if (S.phase === 'land' && t - S.t0 > 0.35)
                go('rise');
            else if (S.phase === 'rise' && t - S.t0 > 0.7)
                go('stand');
            const want = plan(S.phase, t), stiff = S.phase === 'push' ? K.push : S.phase === 'land' ? K.land : 1, bal = spec.balance;
            S.off = false;
            if (bal) {
                // On the ground the ankles keep the centre of mass over the feet: they turn the toes down when it is
                // ahead of them (up when behind), more for its speed that way.
                let m = 0, cx = 0, vx = 0;
                for (const [id, mass] of masses) {
                    const b = bodyPose(layout, frame, id);
                    m += mass;
                    cx += mass * b.p[0];
                    vx += mass * b.v[0];
                }
                const feet = bal.feet.map(id => bodyPose(layout, frame, id)), fx = feet.reduce((x, f) => x + f.p[0], 0) / feet.length, grounded = feet.some(f => f.p[2] - S.foot < 0.02);
                // `home`: the centre of mass is kept that far behind the feet per metre they have hopped forward of where
                // they stood (ahead when behind), so the next hop goes back toward it: it hops in place.
                const dx = cx / m - fx + K.home * (fx - S.x0), dv = vx / m;
                S.off = !grounded;
                if (S.phase === 'tuck')
                    // In the air: the feet flat, so they land flat.
                    for (const id of bal.ankles ?? [])
                        want[id] = -pitchOf(bodyPose(layout, frame, cons[id].a).q);
                else if (grounded)
                    // Less the foot's own tilt: a foot rocked onto its heel or toes on a hard floor is turned flat
                    // again (without it the ankle turned it further, and the body went over).
                    for (const id of bal.ankles ?? [])
                        want[id] += K.ax * dx + K.av * dv - K.flat * pitchOf(bodyPose(layout, frame, cons[id].b).q);
            }
            for (const [id, target] of Object.entries(want)) {
                const c = cons[id], [lo, hi] = c.limits ?? [-Math.PI, Math.PI], v = Math.min(hi, Math.max(lo, target)), key = `${v.toFixed(3)}|${stiff}`;
                if (S.sent[id] === key)
                    continue;
                S.sent[id] = key;
                commands.push({ verb: 'motor', constraint: id, target: v, stiffness: c.motor.stiffness * stiff, damping: c.motor.damping * Math.sqrt(stiff) });
            }
            // The root on its arc (in the air) or where it stands; the joints where the plan has them then.
            const h = look, air = S.phase === 'tuck' || S.phase === 'push', p = air ? [root.p[0] + root.v[0] * h, root.p[1] + root.v[1] * h, Math.max(S.ground, root.p[2] + root.v[2] * h + 0.5 * g * h * h)] : root.p;
            const ahead = S.phase === 'crouch' && t + h - S.t0 > 0.55 ? pose('push') : S.phase === 'push' ? pose('tuck') : S.phase === 'tuck' && root.v[2] < 0 ? pose('crouch', 0.8) : plan(S.phase, t + h);
            return { commands, predict: { bodies: treePoses(scene, spec.root, { p, q: root.q }, ahead) }, phase: S.phase };
        }
    };
}

// ── drive ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Drive a wheeled body from `from` to `to`, wait, and back, again and again. Speed: the wheels' velocity is the
 * speed it wants over the wheel radius, plus a correction for the speed it makes (a slope slows it; the motors push
 * harder). Steering: the two sides turn at different speeds toward the line from `from` to `to` (a push sideways is
 * corrected). It predicts the body `lookahead` seconds on along its own heading, at the speed it commands.
 */
function drive(spec, { layout, scene }) {
    const look = spec.lookahead ?? 0.6, S = { leg: 1, wait: null, sent: '' }, r = spec.radius, track = spec.track;
    return {
        state: S,
        act({ t, frame }) {
            const b = bodyPose(layout, frame, spec.body), commands = [], goal = S.leg === 1 ? spec.to : spec.from, start = S.leg === 1 ? spec.from : spec.to;
            const fwd = rot(b.q, [1, 0, 0]), dir = [goal[0] - start[0], goal[1] - start[1]], len = Math.hypot(...dir), u = [dir[0] / len, dir[1] / len];
            const along = (b.p[0] - start[0]) * u[0] + (b.p[1] - start[1]) * u[1], left = len - along;
            // How far left of the line from `from` to `to` it is (the same line both ways).
            const lu = S.leg === 1 ? u : [-u[0], -u[1]], cross = -(b.p[0] - spec.from[0]) * lu[1] + (b.p[1] - spec.from[1]) * lu[0];
            const speed = fwd[0] * b.v[0] + fwd[1] * b.v[1] + fwd[2] * b.v[2];
            let want = 0, turn = 0;
            if (S.wait !== null) {
                if (t - S.wait > 1.5) {
                    S.leg = -S.leg;
                    S.wait = null;
                }
            }
            else if (left < 0.05) {
                S.wait = t;
            }
            else {
                // Forward on the way there, backward on the way back (the body keeps facing `to`).
                const sign = S.leg === 1 ? 1 : -1, slow = Math.min(1, left / 0.35);
                want = sign * spec.speed * Math.max(0.25, slow);
                // Steer to the line: heading error plus the offset across it. On a hard floor (contact_hz 150) the
                // wheels turn the body less, and at 4 per metre a car shoved 15 cm aside drove off the ramp's edge.
                const heading = Math.atan2(fwd[1], fwd[0]), line = Math.atan2(spec.to[1] - spec.from[1], spec.to[0] - spec.from[0]);
                let e = line - heading;
                e = Math.atan2(Math.sin(e), Math.cos(e));
                turn = 2.5 * e - 8 * cross * sign;
            }
            const push = want + 1.5 * (want - speed), wl = (push - turn * track / 2) / r, wr = (push + turn * track / 2) / r, key = `${wl.toFixed(2)}|${wr.toFixed(2)}`;
            if (key !== S.sent) {
                S.sent = key;
                for (const id of spec.wheels.left)
                    commands.push({ verb: 'motor', constraint: id, velocity: wl });
                for (const id of spec.wheels.right)
                    commands.push({ verb: 'motor', constraint: id, velocity: wr });
            }
            // Ahead: along its own forward axis (up a slope too) at the speed it asks for, turned by its yaw rate.
            const h = look, yaw = turn * h * 0.5, q = qmul(qaxis([0, 0, 1], yaw), b.q), p = add(b.p, fwd.map(v => v * want * h));
            const wheelsAt = treePoses(scene, spec.body, { p, q }, {});
            return { commands, predict: { bodies: wheelsAt }, phase: S.wait !== null ? 'wait' : S.leg === 1 ? 'climb' : 'back' };
        }
    };
}

// ── follow ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The robot's chain joints follow a leader's angles (docs/follow.md): each step reads the robot's joints from the frame
 * and the leader's newest sample from the runner (`ctx.leader()` → { t, angles } | null), and sets the joints' targets
 * (`ctrl`) to the follower's rate-shaped goals, inside each joint's simulated range. A leader's `t` is on the clock of
 * `ctx.now()` (ms; the page's wall clock) when the runner gives one, else the scene's time in ms: its age is what makes
 * it stale. A divergence stops the policy (phase `stopped: <reason>`); with `onStop: torque-off` it gives `stop` (the
 * scene's robot has no torque verb: it holds where it is). It predicts the robot at its goals.
 */
function follow(spec, { layout, robots, leader = () => null, now = null }) {
    const R = robots[spec.robot], model = R.model, chain = model.chain ?? model.joints.length;
    const joints = model.joints.slice(0, chain).map(j => ({ name: j.name, min: j.lo, max: j.hi }));
    const f = createFollower(spec, { joints });
    const S = { stopped: null };
    return {
        save: () => ({ ...S, follower: f.save() }),
        load(x) { S.stopped = x.stopped; f.load(x.follower); },
        act({ t, frame }) {
            const me = robotPose(layout, frame, spec.robot, model), T = t * 1000;
            if (S.stopped)
                return { commands: [], predict: { robots: { [spec.robot]: me.target } }, phase: `stopped: ${S.stopped}` };
            const angles = Object.fromEntries(joints.map((j, i) => [j.name, me.q[model.joints.findIndex(m => m.name === j.name)]]));
            const L = leader();
            const sample = L && typeof L.t === 'number' ? { t: now ? T - (now() - L.t) : L.t, angles: L.angles } : null;
            const { goals, stop, state } = f.step({ t: T, leader: sample, follower: { t: T, angles } });
            if (stop) {
                S.stopped = stop.reason;
                return { commands: stop.action === 'torque-off' ? [{ verb: 'stop', robotId: spec.robot }] : [], predict: { robots: { [spec.robot]: me.target } }, phase: `stopped: ${stop.reason}` };
            }
            if (!goals)
                return { commands: [], predict: { robots: { [spec.robot]: me.target } }, phase: state };
            const ahead = Float64Array.from(me.target);
            for (const [name, rad] of Object.entries(goals))
                ahead[model.joints.findIndex(m => m.name === name)] = rad;
            return { commands: [{ verb: 'ctrl', targets: goals, robotId: spec.robot }], predict: { robots: { [spec.robot]: ahead } }, phase: state };
        }
    };
}

// ── gait ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The gait's gains, unless its spec gives its own (`gains`): how hard it turns back to its heading (stride fraction per
 * radian) and to its line (per metre off it).
 */
export const GAIT_GAINS = Object.freeze({ turn: 0.6, cross: 3 });
/**
 * A body on legs walks from `from` to `to` and stands. Each leg's foot goes round one cycle every `period` seconds,
 * offset by its `phase`: on the ground for `duty` of it, moving back by `stride` (that is what moves the body: the feet
 * push on the ground through friction), then up by `lift` and forward on a minimum-jerk path. The foot's place under
 * its hip is solved to hip and knee angles (two links, `thigh` and `shin` from the knee to the sole; `bend` -1 puts
 * the knee behind the foot, 1 ahead of it), sent as motor targets. It steers by stride: the legs on the outside of the
 * turn step longer. It stands a second, ramps into its stride, and stops at `to` (`done`). Down (the root under 60 % of
 * its height), it says `fallen`. It predicts its root ahead along its heading at its walking speed, and its joints where
 * its cycle has them then; with `lookahead: 0` it predicts nothing (a ghost of now would only cover the body).
 */
function gait(spec, { layout, scene }) {
    const K = { ...GAIT_GAINS, ...spec.gains }, cons = Object.fromEntries((scene.constraints ?? []).map(c => [c.id, c]));
    const { thigh: L1, shin: L2, height: H, lift, period: T } = spec, duty = spec.duty ?? 0.5, look = spec.lookahead ?? 0.3;
    // A leg on the root's left (+y, its hip's anchor) is on the inside of a left turn.
    const legs = spec.legs.map(l => ({ ...l, bend: l.bend ?? -1, side: cons[l.hip].anchor_a[1] > 0 ? -1 : 1 }));
    const dir = [spec.to[0] - spec.from[0], spec.to[1] - spec.from[1]], len = Math.hypot(...dir), u = [dir[0] / len, dir[1] / len];
    const line = Math.atan2(u[1], u[0]), speed = spec.stride / (duty * T);
    const S = { t0: null, z0: null, done: false, sent: {}, gait: 0, turn: 0 };
    /** Hip and knee angles that put the sole at (x forward, z up) from the hip, the knee to the side `bend` says. */
    const solve = (x, z, bend) => {
        const D = Math.min(L1 + L2 - 1e-5, Math.max(Math.abs(L1 - L2) + 1e-5, Math.hypot(x, z)));
        const knee = bend * Math.acos(Math.min(1, Math.max(-1, (D * D - L1 * L1 - L2 * L2) / (2 * L1 * L2))));
        return [Math.atan2(-x, -z) - Math.atan2(L2 * Math.sin(knee), L1 + L2 * Math.cos(knee)), knee];
    };
    /** The sole of a leg at time `t` of the cycle, under its hip: [x, z]. `g` scales the stride (0 stands, 1 walks). */
    const foot = (leg, t, g) => {
        const p = (((t / T + leg.phase) % 1) + 1) % 1, s = spec.stride * g * (1 + leg.side * S.turn);
        if (p < duty)
            return [s * (0.5 - p / duty), -H];
        const w = (p - duty) / (1 - duty);
        return [s * (minjerk(w) - 0.5), -H + lift * Math.min(1, g * 2) * Math.sin(Math.PI * w)];
    };
    const plan = (t, g) => {
        const out = {};
        for (const leg of legs) {
            const [x, z] = foot(leg, t, g), [a, b] = solve(x, z, leg.bend);
            out[leg.hip] = a;
            out[leg.knee] = b;
        }
        return out;
    };
    return {
        state: S,
        act({ t, frame }) {
            const root = bodyPose(layout, frame, spec.root), commands = [];
            S.t0 ??= t;
            S.z0 ??= root.p[2];
            if (root.p[2] < 0.6 * S.z0)
                S.done = 'fallen';
            if (S.done === 'fallen')
                return { commands, predict: { bodies: {} }, phase: 'fallen' };
            // The body wags at each step: it steers on the average over about a cycle, so it answers a drift, not
            // each step (and a late frame does not set it swinging).
            const k = Math.min(1, (t - (S.t ?? t)) / T), avg = (key, v) => (S[key] = S[key] === undefined ? v : S[key] + k * (v - S[key]));
            S.t = t;
            const along = (root.p[0] - spec.from[0]) * u[0] + (root.p[1] - spec.from[1]) * u[1];
            const cross = avg('cross', -(root.p[0] - spec.from[0]) * u[1] + (root.p[1] - spec.from[1]) * u[0]);
            let e = line - yawOf(root.q);
            e = avg('heading', Math.atan2(Math.sin(e), Math.cos(e)));
            const s = t - S.t0, left = len - along;
            // Stand a second, ramp into the stride over the next, and stop at `to` (a stride cut short slips more than
            // it moves, so it does not slow on the way).
            if (left < 0.02)
                S.arrived = true;
            const want = s < 1 || S.arrived ? 0 : Math.min(1, s - 1);
            S.gait += Math.max(-0.05, Math.min(0.05, want - S.gait));
            if (S.arrived && S.gait < 0.01)
                S.done = true;
            S.turn = Math.max(-0.5, Math.min(0.5, K.turn * e - K.cross * cross));
            const cycle = S.done ? 0 : s - 1, g = S.done ? 0 : S.gait, angles = plan(cycle, g);
            for (const [id, target] of Object.entries(angles)) {
                const [lo, hi] = cons[id].limits ?? [-Math.PI, Math.PI], v = Math.min(hi, Math.max(lo, target)), key = v.toFixed(3);
                if (S.sent[id] === key)
                    continue;
                S.sent[id] = key;
                commands.push({ verb: 'motor', constraint: id, target: v });
            }
            const fwd = rot(root.q, [1, 0, 0]), p = add(root.p, fwd.map(v => v * speed * g * look));
            return { commands, predict: look ? { bodies: treePoses(scene, spec.root, { p, q: root.q }, plan(cycle + look, g)) } : {}, phase: S.done ? 'done' : g > 0.01 ? 'walk' : 'stand' };
        }
    };
}

// ── conveyor ───────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * A belt (any speed joint) runs at its speed while it should and stands while it should not: a photo-eye at its end
 * stops it under the part it brings, and it runs again once the part is taken. It gives its target again whenever the
 * robot's target in the frame is not the one it wants (a safing stop it was given, a refusal), so it runs again after
 * a stop once its commands are taken.
 */
function conveyor(spec, { layout, robots }) {
    const { model } = robots[spec.robot], j = model.joints.find(x => x.name === spec.joint);
    if (!j)
        throw Error(`policy ${spec.id}: ${spec.robot} has no joint ${spec.joint}`);
    const S = { asked: null };
    return {
        state: S,
        act({ t, frame, sensors = [] }) {
            const input = { layout, frame, sensors }, me = robotPose(layout, frame, spec.robot, model);
            const run = holds(spec.run_when, input) && !(spec.stop_when !== undefined && holds(spec.stop_when, input)), want = run ? spec.speed : 0;
            const commands = Math.abs(me.target[j.index] - want) > 1e-9 && (S.asked === null || t - S.asked > 0.2) ? [{ verb: 'ctrl', robotId: spec.robot, targets: { [spec.joint]: want } }] : [];
            if (commands.length)
                S.asked = t;
            return { commands, predict: {}, phase: run ? 'run' : 'stand' };
        }
    };
}

/**
 * A G1's skills executor that takes its program from its goal channel too: a `program` goal (a floor's task) starts
 * that program (sim-skills.js), and its end is said on the unit's status channel with the task it was for.
 */
function skillsOnGoal(spec, ctx) {
    let inner = spec.program ? skills(spec, ctx) : null, step = -1, task = null, told = false, lastProgram = null;
    return {
        act(input) {
            const asked = (input.sensors ?? []).find(r => r.robot === spec.unit && r.channel === 'goal')?.values ?? null;
            if (asked?.do === 'program' && asked.step !== step) {
                step = asked.step;
                task = asked.task ?? null;
                told = false;
                lastProgram = asked.program;
                inner = skills({ ...spec, program: asked.program }, ctx);
            }
            if (!inner)
                return { commands: [], predict: {}, phase: 'waiting for a program' };
            const out = inner.act(input);
            if (step >= 0 && out.state?.done && !told) {
                told = true;
                out.commands.push({ verb: 'status', unit: spec.unit, state: 'done', of: step, do: 'program', ...(task ? { task } : {}) });
            }
            return out;
        },
        hz: spec.hz ?? 50,
        observation: 'ground-truth',
        // Its state: which goal's program it runs, and that program's executor's own (sim-skills.js save).
        save: () => structuredClone({ step, task, told, program: step >= 0 ? lastProgram : null, inner: inner?.save() ?? null }),
        load(x) {
            ({ step, task, told } = x);
            lastProgram = x.program;
            inner = x.program ? skills({ ...spec, program: x.program }, ctx) : spec.program ? skills(spec, ctx) : null;
            if (inner && x.inner)
                inner.load(x.inner);
        },
    };
}
/**
 * The refs of the files a scene's policies read besides definitions (a locomotion policy's walking network, `model`),
 * each once, as the scene writes them: a policy reads one from `ctx.models` by that ref (sim-locomotion.js).
 */
export const policyFileRefs = scene => [...new Set((scene?.policies ?? []).filter(p => p.kind === 'locomotion' && typeof p.model === 'string').map(p => p.model))];
const MAKERS = { 'pick-place': pickPlace, conveyor, jump, drive, follow, gait, humanoid, animal: animalPolicy, locomotion, vehicle, floor, skills: skillsOnGoal };
/**
 * A policy of the scene, ready to act. `ctx`: { scene (resolved), layout (simLayout), robots: { <id>: { model, place } },
 * and for a follow policy leader() → { t, angles } | null and now?() → ms }.
 * `hz` is how often it acts (sim time); `by` the principal its commands are recorded with.
 */
export function createPolicy(spec, ctx) {
    const make = MAKERS[spec.kind];
    if (!make)
        throw Error(`policy ${spec.id}: no policy of kind ${spec.kind}`);
    const p = make(spec, ctx);
    // Its state is plain data (a kind keeps it in one object, `state`): a world's save carries it, so the policy goes on
    // where it was after a restore, in this place or another (runtime/adapters/sim-policy-step.js).
    const save = p.save ?? (() => structuredClone(p.state)), load = p.load ?? (x => {
        for (const k of Object.keys(p.state))
            delete p.state[k];
        Object.assign(p.state, structuredClone(x));
    });
    // A driven vehicle's commands are its driver's: the principal of the harness of the person in its seat.
    const driver = spec.kind === 'vehicle' && spec.driver ? (ctx.scene?.policies ?? []).find(x => x.kind === 'humanoid' && x.unit === spec.driver) : null;
    const hz = spec.hz ?? (spec.kind === 'follow' ? FOLLOW_DEFAULTS.hz : (spec.kind === 'humanoid' || spec.kind === 'animal') ? 10 : spec.kind === 'locomotion' ? RL_GYM_G1.hz : spec.kind === 'floor' ? 5 : spec.kind === 'skills' ? p.hz : 20);
    return { id: spec.id, kind: spec.kind, by: policyPrincipal(driver ?? spec), hz, act: p.act, save, load, ...(p.observation ? { observation: p.observation } : {}), ...(p.state ? { state: p.state } : {}), ...(p.report ? { report: p.report } : {}) };
}
export { pitchOf, yawOf };
