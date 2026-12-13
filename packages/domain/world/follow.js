/**
 * Follow policies (docs/follow.md): one robot (the follower) tracks another robot's joints (the leader), by angle.
 * A world declares them on `<world policies={[…]}>`; the host runner (local-host/follow.mjs) drives a physical
 * follower and the scene runner (sim-policies.js kind `follow`) a simulated one, both through `createFollower`.
 *
 * Angles everywhere: the leader's joints are the chain angles its stream records (calibration.js `angleFields`), and
 * the follower's goals are chain angles its driver or its scene turns into its own values through its own calibration.
 * So two arms with different zeros line up.
 *
 * Pure: no DOM, no network, no devices.
 */
import { jointAngles } from './calibration.js';
import { isAddress } from './addresses.js';
import { realWorld } from './catalogs.js';
import { channelTreeJoints, robotModel, servoMap } from './sim-robots.js';

/** The declaration's defaults (docs/follow.md § the declaration). */
export const FOLLOW_DEFAULTS = Object.freeze({ hz: 30, maxSpeed: 2, maxAccel: 8, divergence: 0.25, divergenceMs: 400, leaderTimeoutMs: 500, onStop: 'hold' });
const FIELDS = ['id', 'kind', 'robot', 'channel', 'reality', 'leader', 'map', ...Object.keys(FOLLOW_DEFAULTS)];
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const UID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const finite = x => typeof x === 'number' && Number.isFinite(x);
const isObject = x => !!x && typeof x === 'object' && !Array.isArray(x);
/** A ref as a file holds it (worlds.js validRef: kept here so worlds.js can import this file). */
const validRef = r => typeof r === 'string' && r.length > 0 && r.length <= 1024 && !r.includes('\\') && !r.includes('\0') && (isAddress(r) || (!r.startsWith('/') && r.split('/').every(s => s !== '')));

/** The principal a follow policy acts as: every goal it gives is recorded with it. */
export const followPrincipal = spec => `agent:policy-${spec.id}`;

/** The servo-bus channel of a definition: the named one, or its one servo-bus channel. Throws naming the field. */
function servoChannel(def, id, where) {
    const buses = (def?.channels ?? []).filter(c => c?.format === 'servo-bus');
    if (id !== undefined) {
        const c = (def?.channels ?? []).find(x => x?.id === id);
        if (!c)
            throw Error(`${where}: the unit's definition has no channel ${id}`);
        if (c.format !== 'servo-bus')
            throw Error(`${where}: channel ${id} is not a servo-bus channel`);
        return c;
    }
    if (buses.length !== 1)
        throw Error(`${where}: the unit has ${buses.length ? `${buses.length} servo-bus channels (${buses.map(c => c.id).join(', ')}): name one` : 'no servo-bus channel'}`);
    return buses[0];
}

/**
 * A follow policy checked against its world → the normalized spec: the defaults filled, and, when `definitions`
 * ({ <uid>: definition }) names the units' definitions, `channel` and `leader.channel` resolved and `map` complete
 * (every follower joint that the leader's channel also has, plus those `map` names). Without a unit's definition its
 * channel stays as declared and `map` as declared (absent: same-named joints). Throws an Error naming the field.
 */
export function validateFollow(spec, world, { definitions = {} } = {}) {
    if (!isObject(spec))
        throw Error('a follow policy is an object { id, kind: "follow", robot, reality, leader }');
    const where = `policy ${spec.id ?? '(no id)'}`;
    if (typeof spec.id !== 'string' || !ID.test(spec.id))
        throw Error(`${where}: id must be [a-z0-9-], at most 48 characters`);
    if (spec.kind !== 'follow')
        throw Error(`${where}: kind ${JSON.stringify(spec.kind)} is not a policy kind of a world (follow)`);
    for (const k of Object.keys(spec))
        if (!FIELDS.includes(k))
            throw Error(`${where}: unknown field ${k}`);
    const units = new Map((world?.units ?? []).map(u => [u.uid, u]));
    if (typeof spec.robot !== 'string' || !units.has(spec.robot))
        throw Error(`${where}: robot must name a unit of this world, not ${JSON.stringify(spec.robot)}`);
    if (spec.reality !== 'physical' && spec.reality !== 'simulation')
        throw Error(`${where}: reality must be physical or simulation, said explicitly`);
    if (spec.reality === 'physical' && !realWorld(world))
        throw Error(`${where}: reality physical drives hardware: only a physical world's unit has it`);
    if (spec.channel !== undefined && (typeof spec.channel !== 'string' || !spec.channel))
        throw Error(`${where}: channel must name the follower's servo-bus channel`);
    const L = spec.leader;
    if (!isObject(L))
        throw Error(`${where}: leader { unit, run, channel? } required`);
    for (const k of Object.keys(L))
        if (!['unit', 'channel', 'run'].includes(k))
            throw Error(`${where}: leader: unknown field ${k}`);
    const local = typeof L.unit === 'string' && units.has(L.unit);
    const hash = typeof L.unit === 'string' ? L.unit.lastIndexOf('#') : -1;
    if (!local && !(hash > 0 && validRef(L.unit.slice(0, hash)) && UID.test(L.unit.slice(hash + 1))))
        throw Error(`${where}: leader.unit must be a unit of this world or an address <world>#<uid>, not ${JSON.stringify(L.unit)}`);
    if (L.channel !== undefined && (typeof L.channel !== 'string' || !L.channel))
        throw Error(`${where}: leader.channel must name the leader's joint channel`);
    if (!(L.run === 'twin' || L.run === 'physical' || (validRef(L.run) && !String(L.run).includes('#'))))
        throw Error(`${where}: leader.run must be twin, physical, or a ref to a run folder, not ${JSON.stringify(L.run)}`);
    if ((L.run === 'twin' || L.run === 'physical') && local && !realWorld(world))
        throw Error(`${where}: leader.run ${L.run} names a run of a physical world's unit: this world is a simulation`);
    if (local && L.unit === spec.robot && L.run === (spec.reality === 'physical' ? 'physical' : 'twin'))
        throw Error(`${where}: leader: a robot cannot follow itself in the run it is driven in`);
    if (spec.map !== undefined && !(isObject(spec.map) && Object.entries(spec.map).every(([k, v]) => k && typeof v === 'string' && v)))
        throw Error(`${where}: map must be { <follower joint>: <leader joint> }`);
    for (const k of ['hz', 'maxSpeed', 'maxAccel', 'divergence', 'divergenceMs', 'leaderTimeoutMs'])
        if (spec[k] !== undefined && !(finite(spec[k]) && spec[k] > 0))
            throw Error(`${where}: ${k} must be a positive number`);
    if (spec.hz !== undefined && spec.hz > 1000)
        throw Error(`${where}: hz must be at most 1000`);
    if (spec.onStop !== undefined && spec.onStop !== 'hold' && spec.onStop !== 'torque-off')
        throw Error(`${where}: onStop must be hold or torque-off`);

    const out = { ...FOLLOW_DEFAULTS, ...structuredClone(spec), leader: { ...L } };
    const fdef = definitions[spec.robot], ldef = local ? definitions[L.unit] : null;
    const fch = fdef ? servoChannel(fdef, spec.channel, `${where}: channel`) : null;
    const lch = ldef ? servoChannel(ldef, L.channel, `${where}: leader.channel`) : null;
    if (fch)
        out.channel = fch.id;
    if (lch)
        out.leader.channel = lch.id;
    const fj = fch ? new Set((fch.joints ?? []).map(j => j.name)) : null, lj = lch ? new Set((lch.joints ?? []).map(j => j.name)) : null;
    for (const [f, l] of Object.entries(spec.map ?? {})) {
        if (fj && !fj.has(f))
            throw Error(`${where}: map: ${f} is not a joint of the follower's channel ${fch.id}`);
        if (lj && !lj.has(l))
            throw Error(`${where}: map: ${l} is not a joint of the leader's channel ${lch.id}`);
    }
    if (fj && lj) {
        const map = {};
        for (const f of fj)
            if (spec.map?.[f] !== undefined || lj.has(f))
                map[f] = spec.map?.[f] ?? f;
        if (!Object.keys(map).length)
            throw Error(`${where}: map: the follower's channel ${fch.id} and the leader's ${lch.id} share no joint: map them`);
        out.map = map;
    }
    return out;
}

/** Which named direction a policy is (docs/follow.md): a run folder leads → replay; else by the follower's reality. */
export function followDirection(spec) {
    const run = spec?.leader?.run;
    if (run !== 'twin' && run !== 'physical')
        return 'replay';
    if (spec.reality === 'simulation')
        return 'digital-twin';
    return run === 'twin' ? 'sim-control' : 'teleop';
}

/**
 * A servo-bus channel's joints with their angle range in rad: each joint's `min`..`max` (the bus's values) as chain
 * angles through the unit's calibration (`calibration`: calibration.js appliedCalibration, or null), the same
 * conversion the driver and the scene use (calibration.js jointAngles; a link-tree robot's joints through
 * sim-robots.js servoMap, given its definition `def`). A joint with no angle (a gripper) is left out: nothing follows it
 * by angle. → [{ name, min, max }], min < max.
 */
export function jointRangesRad(channel, def = null, calibration = null) {
    const tree = def ? channelTreeJoints(def, channel.id) : null;
    const toRad = tree ? (() => { const m = servoMap(channel, robotModel(def), calibration, tree); return (name, v) => m[name]?.toRad(v) ?? null; })() : (() => { const f = jointAngles(channel, calibration); return (name, v) => f.has(name) ? f.angleOf(name, v) : null; })();
    const out = [];
    for (const j of channel?.joints ?? []) {
        if (tree && !tree.some(t => t.joint.name === j.name))
            continue;
        const a = toRad(j.name, j.min), b = toRad(j.name, j.max);
        if (finite(a) && finite(b))
            out.push({ name: j.name, min: Math.min(a, b), max: Math.max(a, b) });
    }
    return out;
}

/**
 * The fastest speed from which braking by `ad` (rad/s) a step of `dt` (s) still stops within `e` (rad): from v the steps
 * cover dt·(v + (v − ad) + … + (v − n·ad)), n = ⌊v/ad⌋, so a goal never passes its target and never brakes harder than
 * maxAccel to stop on it.
 */
function brakeSpeed(e, ad, dt) {
    if (!(e > 0))
        return 0;
    let n = Math.max(0, Math.floor((Math.sqrt(1 + 8 * e / (ad * dt)) - 1) / 2));
    for (let i = 0; i < 8; i++) {
        const v = e / ((n + 1) * dt) + n * ad / 2;
        if (v < n * ad && n > 0)
            n--;
        else if (v > (n + 1) * ad)
            n++;
        else
            return v;
    }
    return Math.min(e / dt, (n + 1) * ad);
}

/**
 * The follower's controller. `spec`: a follow policy (validateFollow's, or one with its fields; defaults fill the
 * rest); `joints`: the follower's joints with their ranges in rad ([{ name, min, max }], jointRangesRad). Call
 * step({ t, leader, follower, sentAt? }) at the follower's rate (`t` ms; `sentAt`: when the last goal's send ended; `leader`/`follower` { t, angles: { <joint>: rad } } |
 * null) → { goals: { <follower joint>: rad } | null, stop: null | { reason, action }, state }.
 *
 * - waiting: no fresh leader sample yet, or the follower's own angles are not known yet (it starts from them: no jump).
 * - following: each goal moves from the last one at most maxSpeed·dt, its speed changes at most maxAccel·dt, and it
 *   brakes to stop at the leader's angle; every goal is inside its joint's range.
 * - holding: the leader's newest sample is older than leaderTimeoutMs (or none): no goals; the follower keeps its last
 *   goal, and starts again from rest when the leader is back.
 * - stopped: a follower joint was further than `divergence` from its last goal for `divergenceMs`. The stop is given
 *   once; every later step is stopped with no goals. Nothing retries: starting again is a new follower.
 */
export function createFollower(spec, { joints }) {
    const p = { ...FOLLOW_DEFAULTS, ...spec };
    const list = (joints ?? []).filter(j => j && typeof j.name === 'string' && finite(j.min) && finite(j.max) && j.min <= j.max);
    if (!list.length)
        throw Error(`policy ${spec?.id}: the follower has no joint with an angle range to follow`);
    const map = p.map ?? null, leaderOf = name => map ? map[name] : name;
    const followed = list.filter(j => leaderOf(j.name) !== undefined);
    const clamp = (j, x) => Math.max(j.min, Math.min(j.max, x));
    let state = 'waiting', goal = null, vel = null, lastT = null, since = {};
    const fresh = (leader, t) => leader && isObject(leader.angles) && finite(leader.t) && t - leader.t <= p.leaderTimeoutMs;
    const result = (goals, stop = null) => ({ goals, stop, state });
    return {
        get state() { return state; },
        /** Its state as plain data, and back (a world's save carries it). */
        save: () => structuredClone({ state, goal, vel, lastT, since }),
        load(x) { ({ state, goal, vel, lastT, since } = structuredClone(x)); },
        step({ t, leader, follower, sentAt }) {
            if (state === 'stopped')
                return result(null);
            if (!finite(t))
                throw Error('a follower step needs t (ms)');
            if (!goal) {
                const have = follower && isObject(follower.angles) && followed.every(j => finite(follower.angles[j.name]));
                if (!fresh(leader, t) || !have)
                    return result(null);
                goal = Object.fromEntries(followed.map(j => [j.name, clamp(j, follower.angles[j.name])]));
                vel = Object.fromEntries(followed.map(j => [j.name, 0]));
                lastT = t;
                state = 'following';
            }
            // Divergence: against the goal given last, before this step moves it.
            if (follower && isObject(follower.angles))
                for (const j of followed) {
                    const at = follower.angles[j.name];
                    if (!finite(at) || Math.abs(at - goal[j.name]) <= p.divergence) {
                        since[j.name] = null;
                        continue;
                    }
                    since[j.name] ??= t;
                    if (t - since[j.name] >= p.divergenceMs) {
                        state = 'stopped';
                        const off = Math.abs(at - goal[j.name]);
                        return result(null, { reason: `joint ${j.name} is at ${at.toFixed(3)} rad, ${off.toFixed(3)} rad from its goal ${goal[j.name].toFixed(3)} rad, for ${Math.round(t - since[j.name])} ms (more than ${p.divergence} rad for ${p.divergenceMs} ms)`, action: p.onStop });
                    }
                }
            if (!fresh(leader, t)) {
                state = 'holding';
                for (const k in vel)
                    vel[k] = 0;
                lastT = t;
                return result(null);
            }
            state = 'following';
            // A goal is stamped when it is written, after the step: the time since the last one is at most the time since
            // that goal's send ended (`sentAt`), so a slow send never lets two goals land closer than the cap allows.
            const dt = (t - Math.max(lastT, finite(sentAt) ? sentAt : -Infinity)) / 1000;
            lastT = t;
            if (dt > 0)
                for (const j of followed) {
                    const want = leader.angles[leaderOf(j.name)];
                    const target = finite(want) ? clamp(j, want) : goal[j.name], e = target - goal[j.name], v0 = vel[j.name];
                    const vWant = Math.sign(e) * Math.min(p.maxSpeed, brakeSpeed(Math.abs(e), p.maxAccel * dt, dt));
                    const v = Math.max(-p.maxSpeed, Math.min(p.maxSpeed, Math.max(v0 - p.maxAccel * dt, Math.min(v0 + p.maxAccel * dt, vWant))));
                    const next = clamp(j, goal[j.name] + v * dt);
                    vel[j.name] = (next - goal[j.name]) / dt;
                    goal[j.name] = next;
                }
            return result({ ...goal });
        },
    };
}
