/**
 * THE UNITREE G1 IN A SIMULATION (docs/g1.md): its interfaces as Unitree's SDK2 gives them, and what it senses.
 *
 * - Low level: LowCmd (unitree_hg, 35 slots, 29 of them the body: G1_MOTORS) and Dex3-1 HandCmd (7 slots a hand), the
 *   messages the robot reads on rt/lowcmd and rt/dex3/{left,right}/cmd, admitted by the definition's declared bounds
 *   (protocols/unitree-sdk2.js admitTargets, the hardware driver's own check) and turned into the engine's joint
 *   actuators' PD goals (`pd`). The engine runs each motor's PD law every physics step, at most its torque.
 * - High level: the loco service ("sport", g1_loco_client.hpp): its FSM (zero torque, damp, stand, start = walk,
 *   release = the user controls the joints) and SetVelocity(vx, vy, omega, duration), and the arm SDK (rt/arm_sdk: a
 *   LowCmd for the waist and arms whose slot 29 `q` is its weight, blended over the walking controller's).
 * - Sensing: what the robot's own sensors give, never the simulation's truth: the pelvis IMU (gyroscope, accelerometer,
 *   its quaternion), the joint encoders (q, dq, tau_est), the BMS, a localizer's pose on the factory's map (the MID-360
 *   lidar against the map), and the lidar's ranges. Each with its noise, bias and latency, drawn from a seeded
 *   generator so a run of the same file gives the same bytes. `groundTruth` is the simulation's own state, given to a
 *   controller only in a run that says so (`observation: "ground-truth"`, recorded in the run's settings).
 * - ROS 2: the topic names and message types the host's bridge (packages/runtime/local-host/g1-bridge.mjs) carries.
 *
 * Pure: no DOM, no network, no engine. Sources (each fetched): unitree_sdk2@b7fec60 include/unitree/robot/g1/loco/
 * g1_loco_client.hpp and g1_loco_api.hpp, include/unitree/idl/hg/{LowCmd_,LowState_,HandCmd_,HandState_,IMUState_,
 * BmsState_}.hpp, example/g1/dex3/g1_dex3_example.cpp; unitree_rl_gym@276801e deploy/deploy_real/configs/g1.yaml.
 */
import { G1_MOTORS, admitTargets } from './protocols/unitree-sdk2.js';
import { bodyId } from './sim-bodies.js';

export { G1_MOTORS };
/** Dex3-1 slots 0..6 of one hand (rt/dex3/<side>/cmd), as Unitree's g1_29dof_with_hand URDF lists the hand's joints. */
export const DEX3_JOINTS = Object.freeze(['thumb_0', 'thumb_1', 'thumb_2', 'middle_0', 'middle_1', 'index_0', 'index_1']);
export const dex3Joint = (side, j) => `${side}_hand_${j}_joint`;
/** The unitree_hg LowCmd's slot count, and the arm SDK's weight slot (G1JointIndex kNotUsedJoint = 29). */
export const HG_SLOTS = 35;
export const ARM_SDK_WEIGHT_SLOT = 29;
/** The waist and arms (LowCmd slots 12..28): what the arm SDK may move while the legs walk. */
export const UPPER_MOTORS = Object.freeze(G1_MOTORS.slice(12));

/** g1_loco_client.hpp's FSM ids (SetFsmId) by the names this interface gives them, and the user-control mode. */
export const LOCO_FSM = Object.freeze({ zero_torque: 0, damp: 1, squat: 2, sit: 3, stand_up: 4, start: 500 });
/** The modes a `loco` command may set: the FSM's (stand = BalanceStand after StandUp; walk = Start) and `release`
 *  (SwitchToUserCtrl: the loco service sends nothing, and LowCmd from a principal drives the joints). */
export const LOCO_MODES = Object.freeze(['zero_torque', 'damp', 'stand', 'walk', 'release']);
/** deploy_real/configs/g1.yaml max_cmd: the velocities the walking policy is given at most (m/s, m/s, rad/s). */
export const MAX_VELOCITY = Object.freeze([0.8, 0.5, 1.57]);
/** The most the two hands' payload may weigh (kg): about the G1 EDU's arm payload, 3 kg an arm. */
export const MAX_PAYLOAD_KG = 6;

/**
 * A `loco` command's problem, or null. `{ unit, mode?, velocity?: [vx, vy, omega], duration?, route?: [[x, y], …],
 * speed?, heading?, stand_height? }`: a mode; a velocity in the robot's heading frame (m/s, m/s, rad/s, within
 * MAX_VELOCITY) held `duration` seconds (SetVelocity's, 1 s when none, as the SDK's Move gives it); or a route of
 * points on the map (m) it walks at `speed` (m/s) avoiding what it senses, ending facing `heading` when one is given;
 * `balance_mode` (SetBalanceMode): how it stands when it is not walking, 0 its feet planted (BalanceStand: what a robot
 * that works with its hands stands in), 1 stepping in place (the continuous gait); `payload`: what the hands hold, which
 * the waist's lean adds to the upper body's centre of mass, `{ right?: { mass_kg, at_mm }, left? }` (each holding
 * hand's share of its part's mass, at the part's mass centre in mm of that hand's frame: the MJCF wrist yaw link's, as
 * a point_mm), or null when they hold nothing.
 */
export function locoProblem(c) {
    const allowed = ['verb', 'unit', 'mode', 'velocity', 'duration', 'route', 'speed', 'heading', 'balance_mode', 'plan', 'at', 'payload'];
    for (const k of Object.keys(c))
        if (!allowed.includes(k))
            return `loco has no field ${k} (it has ${allowed.slice(1).join(', ')})`;
    if (typeof c.unit !== 'string')
        return 'loco names its unit';
    if (c.mode !== undefined && !LOCO_MODES.includes(c.mode))
        return `loco mode is one of ${LOCO_MODES.join(', ')}`;
    if (c.velocity !== undefined) {
        if (!(Array.isArray(c.velocity) && c.velocity.length === 3 && c.velocity.every(Number.isFinite)))
            return 'loco velocity is [vx, vy, omega] (m/s, m/s, rad/s)';
        const over = c.velocity.findIndex((v, i) => Math.abs(v) > MAX_VELOCITY[i] + 1e-9);
        if (over >= 0)
            return `loco velocity ${['vx', 'vy', 'omega'][over]} ${c.velocity[over]} is beyond ${MAX_VELOCITY[over]} (the walking policy's max_cmd)`;
    }
    if (c.duration !== undefined && !(Number.isFinite(c.duration) && c.duration > 0))
        return 'loco duration is seconds above 0';
    if (c.route !== undefined && !(Array.isArray(c.route) && c.route.length >= 1 && c.route.length <= 256 && c.route.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))))
        return 'loco route is 1 to 256 points [x, y] (m)';
    if (c.speed !== undefined && !(Number.isFinite(c.speed) && c.speed > 0 && c.speed <= MAX_VELOCITY[0]))
        return `loco speed is m/s above 0 and at most ${MAX_VELOCITY[0]}`;
    if (c.heading !== undefined && !Number.isFinite(c.heading))
        return 'loco heading is radians about z, from +x';
    if (c.at !== undefined && !(c.mode === 'stand' && Array.isArray(c.at) && c.at.length === 2 && c.at.every(Number.isFinite)))
        return 'loco at is the place [x, y] (m) a stand holds';
    if (c.velocity && c.route)
        return 'loco gives a velocity or a route, not both';
    if (c.balance_mode !== undefined && ![0, 1].includes(c.balance_mode))
        return 'loco balance_mode is 0 (BalanceStand: the feet planted) or 1 (continuous gait: it steps in place)';
    if (c.plan !== undefined && !(c.plan && typeof c.plan.policy === 'string' && Number.isInteger(c.plan.step)))
        return 'plan is { policy, step }';
    if (c.payload !== undefined && c.payload !== null) {
        const sides = typeof c.payload === 'object' ? Object.keys(c.payload) : [];
        if (!sides.length || !sides.every(h => ['right', 'left'].includes(h)))
            return 'loco payload is { right?, left? }: what each hand holds, or null';
        for (const h of sides) {
            const x = c.payload[h];
            if (!(x && Number.isFinite(x.mass_kg) && x.mass_kg >= 0 && x.mass_kg <= MAX_PAYLOAD_KG / 2))
                return `loco payload ${h}.mass_kg is the hand's share of what it holds, kg from 0 to ${MAX_PAYLOAD_KG / 2}`;
            if (!(Array.isArray(x.at_mm) && x.at_mm.length === 3 && x.at_mm.every(Number.isFinite)))
                return `loco payload ${h}.at_mm is the held part's mass centre in the hand's frame (mm, [x, y, z])`;
        }
    }
    return null;
}

// ── the unit's joints as the engine has them ─────────────────────────────────────────────────────────────────────────
/**
 * The G1 placed as unit `unit` of a scene, from its definition: each joint's constraint (`<unit>-<joint>`), its home
 * (rad: the engine's angle 0, where the model is drawn), its range; the bodies the IMU, the feet, the hands and the
 * head are on. → { unit, joints: Map(name → { constraint, home, min, max, max_nm }), body: { pelvis, torso, feet:
 * [l, r], hands: [l, r], head }, hands: { left: [7 names] | null, right }, channel (the joints channel) }.
 */
export function g1Model(definition, unit) {
    const links = definition.links ?? [], ch = (definition.channels ?? []).find(c => c.id === 'joints');
    const dyn = ch?.dynamics ?? definition.dynamics;
    if (!dyn?.floating)
        throw Error(`unit ${unit}: its definition is no floating G1 (no joints channel with dynamics.floating)`);
    const range = new Map((ch?.joints ?? []).map(j => [j.name, j]));
    const joints = new Map();
    for (const l of links.filter(x => x.joint)) {
        const name = l.joint.name, r = range.get(name), dj = dyn.joints?.[name] ?? {};
        joints.set(name, { constraint: bodyId(unit, name), node: l.node, home: (l.joint.home ?? 0) * Math.PI / 180, min: r?.min ?? dj.range_rad?.[0], max: r?.max ?? dj.range_rad?.[1], max_nm: dj.max_torque_nm });
    }
    for (const m of G1_MOTORS)
        if (!joints.has(m))
            throw Error(`unit ${unit}: its definition has no joint ${m} (a G1 LowCmd motor)`);
    const has = n => links.some(l => l.node === n), hand = side => DEX3_JOINTS.every(j => joints.has(dex3Joint(side, j))) ? DEX3_JOINTS.map(j => dex3Joint(side, j)) : null;
    const carrier = node => { const byNode = new Map(links.map(l => [l.node, l])), own = new Set((dyn.bodies ?? []).map(b => b.node)); for (let l = byNode.get(node); l; l = byNode.get(l.parent))
        if (own.has(l.node))
            return bodyId(unit, l.node); return null; };
    return {
        unit, joints, channel: ch, carrierOf: carrier,
        body: {
            pelvis: bodyId(unit, 'pelvis'), torso: carrier('torso_link'),
            feet: ['left_ankle_roll_link', 'right_ankle_roll_link'].map(carrier),
            hands: ['left', 'right'].map(s => carrier(has(`${s}_hand_palm_link`) ? `${s}_hand_palm_link` : `${s}_wrist_yaw_link`)),
            // a Dex3-1's tactile pads: the tips of its thumb and two fingers, each its own link
            fingers: ['left', 'right'].flatMap(s => ['thumb_2', 'index_1', 'middle_1'].filter(k => has(`${s}_hand_${k}_link`)).map(k => bodyId(unit, `${s}_hand_${k}_link`))),
            head: carrier('torso_link'),
        },
        hands: { left: hand('left'), right: hand('right') },
    };
}

/**
 * A LowCmd (unitree_hg, as rosbridge carries it: { mode_pr?, mode_machine?, motor_cmd: [35 × { mode, q, dq, tau,
 * kp, kd }] }) → the engine's `pd` set for the unit's body joints. A slot in mode 0 (Disable) gives no torque. Every
 * slot of the body is checked by the definition's declared bounds (admitTargets, as the hardware driver checks them)
 * before anything is set; a refusal says why and sets nothing. `only`: the motors this command may move (the arm SDK
 * moves the waist and arms). → { set } | { refusal }.
 */
export function lowCmdSet(model, msg, { only = G1_MOTORS } = {}) {
    const cmds = msg?.motor_cmd;
    if (!Array.isArray(cmds) || cmds.length !== HG_SLOTS)
        return { refusal: `a unitree_hg LowCmd carries ${HG_SLOTS} motor_cmd slots${Array.isArray(cmds) ? `, not ${cmds.length}` : ''}` };
    const targets = {}, enabled = {};
    G1_MOTORS.forEach((name, i) => {
        const c = cmds[i] ?? {};
        enabled[name] = c.mode !== 0;
        targets[name] = c.mode === 0 ? { q: model.joints.get(name).home, dq: 0, kp: 0, kd: 0, tau: 0 } : { q: c.q, dq: c.dq, kp: c.kp, kd: c.kd, tau: c.tau };
    });
    const admitted = admitTargets('unitree-hg', model.channel, targets);
    if (admitted.refusal)
        return { refusal: admitted.refusal };
    const set = {};
    for (const name of only) {
        const t = admitted.targets[name], j = model.joints.get(name);
        set[j.constraint] = enabled[name] ? { q: t.q - j.home, dq: t.dq, tau: t.tau, kp: t.kp, kd: t.kd } : { q: 0, dq: 0, tau: 0, kp: 0, kd: 0 };
    }
    return { set };
}
/**
 * A Dex3-1 HandCmd ({ motor_cmd: [7 × { mode, q, dq, tau, kp, kd }] }) for one hand → the engine's `pd` set. A slot's
 * q must be inside its joint's range and its torque within the joint's motor (max_torque_nm); mode 0 gives no torque.
 */
export function handCmdSet(model, side, msg) {
    const names = model.hands[side];
    if (!names)
        return { refusal: `unit ${model.unit} has no Dex3-1 ${side} hand` };
    const cmds = msg?.motor_cmd;
    if (!Array.isArray(cmds) || cmds.length !== DEX3_JOINTS.length)
        return { refusal: `a Dex3-1 HandCmd carries ${DEX3_JOINTS.length} motor_cmd slots` };
    const set = {};
    for (const [i, name] of names.entries()) {
        const c = cmds[i] ?? {}, j = model.joints.get(name);
        for (const f of ['q', 'dq', 'tau', 'kp', 'kd'])
            if (c.mode !== 0 && !Number.isFinite(c[f]))
                return { refusal: `${name}.${f}: not a finite number` };
        if (c.mode !== 0 && (c.q < j.min || c.q > j.max))
            return { refusal: `${name}.q ${c.q} rad is outside its range ${j.min}..${j.max}` };
        if (c.mode !== 0 && (c.kp < 0 || c.kd < 0 || Math.abs(c.tau) > j.max_nm))
            return { refusal: `${name}: gains are 0 or more and tau at most ${j.max_nm} N·m` };
        set[j.constraint] = c.mode === 0 ? { q: 0, dq: 0, tau: 0, kp: 0, kd: 0 } : { q: c.q - j.home, dq: c.dq, tau: c.tau, kp: c.kp, kd: c.kd };
    }
    return { set };
}
/** A LowCmd of 35 slots from targets by motor name ({ q, dq?, tau?, kp, kd }), the rest Disabled (mode 0). */
export function lowCmdOf(targets, { modeMachine = 0, weight = null } = {}) {
    const motor_cmd = Array.from({ length: HG_SLOTS }, (_, i) => {
        const t = targets[G1_MOTORS[i]];
        if (i === ARM_SDK_WEIGHT_SLOT && weight !== null)
            return { mode: 1, q: weight, dq: 0, tau: 0, kp: 0, kd: 0 };
        return t ? { mode: 1, q: f32(t.q), dq: f32(t.dq ?? 0), tau: f32(t.tau ?? 0), kp: f32(t.kp), kd: f32(t.kd) } : { mode: 0, q: 0, dq: 0, tau: 0, kp: 0, kd: 0 };
    });
    return { mode_pr: 0, mode_machine: modeMachine, motor_cmd };
}
const f32 = Math.fround;

// ── what the robot senses ────────────────────────────────────────────────────────────────────────────────────────────
/**
 * The sensing model's numbers, each the standard deviation of its white noise unless named otherwise. Published:
 * the lidar's (Livox MID-360 specification: range precision 2 cm at 10 m, 1 sigma; angular precision 0.15 degrees,
 * 1 sigma; 0.1 m blind zone; 40 m at 10 % reflectivity) and the head depth camera's (Intel RealSense D435i: depth
 * accuracy under 2 % at 2 m; drawn as 1 % of the distance, 1 sigma, growing with its square as a stereo pair's
 * does). Assumed (Unitree publishes no figure for the G1's pelvis IMU, its joint encoders, its localizer or its state
 * estimator): the rest, a MEMS IMU's and an absolute encoder's typical figures. Change them per run.
 *   gyro (rad/s), gyro_bias (rad/s, drawn once per run), accel (m/s²), quat (rad, the attitude filter's error),
 *   q (rad), dq (rad/s), q_step (rad, the encoder's resolution), tau (N m), latency_s (the age of what a controller
 *   reads), pose (m, the localizer's), yaw (rad), velocity (m/s, the state estimator's), lidar (m), lidar_deg (deg),
 *   lidar_min_m (m), depth_rel (the depth camera's relative error at 2 m).
 */
export const SENSING = Object.freeze({ gyro: 0.005, gyro_bias: 0.002, accel: 0.02, quat: 0.002, q: 0.0005, dq: 0.02, q_step: 2 * Math.PI / 32768, tau: 0.1, latency_s: 0.002, pose: 0.02, yaw: 0.008, velocity: 0.03, lidar: 0.02, lidar_deg: 0.15, lidar_min_m: 0.1, depth_rel: 0.01, seed: 1 });
/** A seeded normal generator (xorshift32 and Box–Muller): the same seed draws the same noise. */
export function gaussian(seed = 1) {
    let s = (seed >>> 0) || 1, spare = null;
    const u = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return (s + 0.5) / 4294967296; };
    // Its state as plain data, and back (a world's save carries a policy's sensing).
    return Object.assign((sigma = 1) => {
        if (!sigma)
            return 0;
        if (spare !== null) {
            const v = spare;
            spare = null;
            return v * sigma;
        }
        const a = u(), b = u(), r = Math.sqrt(-2 * Math.log(a));
        spare = r * Math.sin(2 * Math.PI * b);
        return r * Math.cos(2 * Math.PI * b) * sigma;
    }, { save: () => ({ s, spare }), load(x) { ({ s, spare } = x); } });
}
const conj = q => [-q[0], -q[1], -q[2], q[3]];
export const rotq = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
export const yawOfQ = q => { const f = rotq(q, [1, 0, 0]); return Math.atan2(f[1], f[0]); };
const qmulA = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qsmall = r => { const a = Math.hypot(...r); if (a < 1e-12)
    return [0, 0, 0, 1]; const s = Math.sin(a / 2) / a; return [r[0] * s, r[1] * s, r[2] * s, Math.cos(a / 2)]; };

/**
 * The simulation's own state of the unit (never what a controller reads in a sensed run): the pelvis's pose and
 * velocities, each joint's angle, speed and torque, the battery, and each foot's contact force. `input`: { t, frame,
 * sensors } as a policy is given it; `layout`: the frame's layout.
 */
export function groundTruth(model, layout, { t, frame, sensors = [] }) {
    const at = layout.bodies.find(b => b.id === model.body.pelvis)?.at;
    if (at === undefined)
        throw Error(`unit ${model.unit}: its pelvis is not in the frame`);
    const act = sensors.find(s => s.robot === model.unit && s.channel === 'actuators')?.values ?? {};
    const contact = sensors.find(s => s.robot === model.unit && s.channel === 'contacts')?.values ?? {};
    const battery = sensors.find(s => s.robot === model.unit && s.channel === 'battery')?.values ?? null;
    const joints = {};
    for (const [name, j] of model.joints) {
        const a = act[j.constraint];
        joints[name] = a ? { q: a.q + j.home, dq: a.dq, tau: a.tau } : { q: NaN, dq: NaN, tau: NaN };
    }
    return {
        t, joints, battery,
        pelvis: { p: [frame[at], frame[at + 1], frame[at + 2]], q: [frame[at + 3], frame[at + 4], frame[at + 5], frame[at + 6]], v: [frame[at + 7], frame[at + 8], frame[at + 9]], w: [frame[at + 10], frame[at + 11], frame[at + 12]] },
        feet: model.body.feet.map(id => contact[id] ?? 0),
        lidar: sensors.find(s => s.robot === model.unit && s.channel === 'lidar')?.values ?? null,
    };
}

/**
 * The robot's senses, sampled from the truth each time a controller reads them: `observe(truth)` → what the robot
 * itself reports, at the age `latency_s`, never a field the robot has no sensor for. The fields:
 *   imu { quaternion [w, x, y, z], gyroscope (body, rad/s), accelerometer (body, m/s², specific force), rpy }
 *   motors { <joint>: { q, dq, tau_est } }  the encoders, quantized to q_step
 *   bms { soc (%), voltage (V), current (A) }   when the unit has a battery
 *   pose { x, y, yaw }   the localizer's (the lidar on the map), velocity { vx, vy, omega } the state estimator's,
 *                        in the heading frame
 *   lidar { ranges (m), angles }   when the unit's lidar scans
 * `config`: SENSING's fields to change. The gyroscope's bias is drawn once, from the seed.
 */
export function createSensing(config = {}) {
    const c = { ...SENSING, ...config }, n = gaussian(c.seed), bias = [n(c.gyro_bias), n(c.gyro_bias), n(c.gyro_bias)];
    const past = [];
    let lastV = null, lastT = null;
    const sample = truth => {
        const P = truth.pelvis, qi = conj(P.q), w = rotq(qi, P.w);
        // Specific force: the body's acceleration less gravity, in its axes (the acceleration from the last sample).
        const a = lastV && truth.t > lastT ? P.v.map((v, i) => (v - lastV[i]) / (truth.t - lastT)) : [0, 0, 0];
        lastV = P.v;
        lastT = truth.t;
        const f = rotq(qi, [a[0], a[1], a[2] + 9.81]);
        const qn = qmulA(P.q, qsmall([n(c.quat), n(c.quat), n(c.quat)]));
        const [x, y, z, ww] = qn;
        const motors = {};
        for (const [name, j] of Object.entries(truth.joints))
            motors[name] = { q: Math.round((j.q + n(c.q)) / c.q_step) * c.q_step, dq: j.dq + n(c.dq), tau_est: j.tau + n(c.tau) };
        const yaw = yawOfQ(P.q), cy = Math.cos(yaw), sy = Math.sin(yaw);
        return {
            t: truth.t,
            imu: {
                quaternion: [ww, x, y, z], gyroscope: w.map((v, i) => v + bias[i] + n(c.gyro)), accelerometer: f.map(v => v + n(c.accel)),
                rpy: [Math.atan2(2 * (ww * x + y * z), 1 - 2 * (x * x + y * y)), Math.asin(Math.max(-1, Math.min(1, 2 * (ww * y - z * x)))), Math.atan2(2 * (ww * z + x * y), 1 - 2 * (y * y + z * z))],
            },
            motors,
            ...(truth.battery ? { bms: { soc: truth.battery.soc, voltage: truth.battery.voltage, current: truth.battery.current } } : {}),
            pose: { x: P.p[0] + n(c.pose), y: P.p[1] + n(c.pose), yaw: yaw + n(c.yaw) },
            velocity: { vx: cy * P.v[0] + sy * P.v[1] + n(c.velocity), vy: -sy * P.v[0] + cy * P.v[1] + n(c.velocity), omega: P.w[2] + n(c.gyro) },
            // The lidar's ranges, and its height (its mount's, from the robot's own legs: what its kinematics give).
            ...(truth.lidar ? { lidar: { angles: truth.lidar.angles, elevations: truth.lidar.elevations, level_az: truth.lidar.level_az?.map(a => a + n(c.lidar_deg * Math.PI / 180)), level_el: truth.lidar.level_el?.map(e => e + n(c.lidar_deg * Math.PI / 180)), ranges: truth.lidar.ranges.map(r => r === null || r < c.lidar_min_m ? null : r + n(c.lidar)), max_m: truth.lidar.max_m, height_m: truth.lidar.origin[2] } } : {}),
        };
    };
    return {
        config: c,
        /** What the robot reports now: the newest sample at least `latency_s` old (the first one until there is one). */
        observe(truth) {
            past.push(sample(truth));
            while (past.length > 1 && past[1].t <= truth.t - c.latency_s + 1e-9)
                past.shift();
            return past[0];
        },
        /** Its state as plain data, and back: the samples it holds, its last velocity and its noise's draw. */
        save: () => structuredClone({ past, lastV, lastT, noise: n.save() }),
        load(x) {
            past.splice(0, past.length, ...structuredClone(x.past));
            ({ lastV, lastT } = structuredClone(x));
            n.load(x.noise);
        },
    };
}
/** The truth in the observation's shape, for a run that says it evaluates with ground truth (`observation: "ground-truth"`). */
export function truthAsObservation(truth) {
    const P = truth.pelvis, qi = conj(P.q), [x, y, z, w] = P.q, yaw = yawOfQ(P.q), cy = Math.cos(yaw), sy = Math.sin(yaw);
    return {
        t: truth.t, ground_truth: true,
        imu: { quaternion: [w, x, y, z], gyroscope: rotq(qi, P.w), accelerometer: [0, 0, 0], rpy: [Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)), Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x)))), yaw] },
        motors: Object.fromEntries(Object.entries(truth.joints).map(([k, j]) => [k, { q: j.q, dq: j.dq, tau_est: j.tau }])),
        ...(truth.battery ? { bms: { soc: truth.battery.soc, voltage: truth.battery.voltage, current: truth.battery.current } } : {}),
        pose: { x: P.p[0], y: P.p[1], yaw }, velocity: { vx: cy * P.v[0] + sy * P.v[1], vy: -sy * P.v[0] + cy * P.v[1], omega: P.w[2] },
        ...(truth.lidar ? { lidar: { ...truth.lidar, height_m: truth.lidar.origin[2] } } : {}),
    };
}
/** The fields an observation of the robot's senses has (a test holds every observation to them). */
export const OBSERVED = Object.freeze(['t', 'imu', 'motors', 'bms', 'pose', 'velocity', 'lidar']);

/** The observation as a unitree_hg LowState (rosbridge's JSON of unitree_hg/msg/LowState): imu_state and 35 motor_state. */
export function lowStateOf(obs, { tick = 0, modeMachine = 0 } = {}) {
    return {
        version: [0, 0], mode_pr: 0, mode_machine: modeMachine, tick,
        imu_state: { quaternion: obs.imu.quaternion.map(f32), gyroscope: obs.imu.gyroscope.map(f32), accelerometer: obs.imu.accelerometer.map(f32), rpy: obs.imu.rpy.map(f32), temperature: 40 },
        motor_state: Array.from({ length: HG_SLOTS }, (_, i) => { const m = obs.motors[G1_MOTORS[i]]; return m ? { mode: 1, q: f32(m.q), dq: f32(m.dq), ddq: 0, tau_est: f32(m.tau_est), temperature: [40, 40], vol: obs.bms ? f32(obs.bms.voltage) : 0, sensor: [0, 0], motorstate: 0, reserve: [0, 0, 0, 0] } : { mode: 0, q: 0, dq: 0, ddq: 0, tau_est: 0, temperature: [0, 0], vol: 0, sensor: [0, 0], motorstate: 0, reserve: [0, 0, 0, 0] }; }),
        wireless_remote: Array(40).fill(0), reserve: [0, 0, 0, 0], crc: 0,
    };
}

/**
 * The ROS 2 topics of a simulated G1 (the host's bridge, rosbridge v2 JSON): the robot's own (unitree_ros2's
 * unitree_hg messages, as the robot's DDS names them without `rt/`) and the common ones a ROS stack expects. `in`:
 * what a principal publishes (each a command, recorded before it is sent); `out`: what the bridge publishes.
 */
export const ROS_TOPICS = Object.freeze([
    { topic: '/lowcmd', type: 'unitree_hg/msg/LowCmd', dir: 'in', verb: 'lowcmd' },
    { topic: '/arm_sdk', type: 'unitree_hg/msg/LowCmd', dir: 'in', verb: 'arm_sdk' },
    { topic: '/dex3/left/cmd', type: 'unitree_hg/msg/HandCmd', dir: 'in', verb: 'handcmd', side: 'left' },
    { topic: '/dex3/right/cmd', type: 'unitree_hg/msg/HandCmd', dir: 'in', verb: 'handcmd', side: 'right' },
    { topic: '/cmd_vel', type: 'geometry_msgs/msg/Twist', dir: 'in', verb: 'loco' },
    { topic: '/lowstate', type: 'unitree_hg/msg/LowState', dir: 'out' },
    { topic: '/imu', type: 'sensor_msgs/msg/Imu', dir: 'out' },
    { topic: '/joint_states', type: 'sensor_msgs/msg/JointState', dir: 'out' },
    { topic: '/odom', type: 'nav_msgs/msg/Odometry', dir: 'out' },
    { topic: '/scan', type: 'sensor_msgs/msg/LaserScan', dir: 'out' },
    { topic: '/camera/color/image_raw', type: 'sensor_msgs/msg/Image', dir: 'out' },
    { topic: '/camera/depth/image_rect_raw', type: 'sensor_msgs/msg/Image', dir: 'out' },
    { topic: '/battery', type: 'sensor_msgs/msg/BatteryState', dir: 'out' },
]);
/** A geometry_msgs/Twist on /cmd_vel → a `loco` command (velocity in the heading frame, held 1 s as SDK2's Move). */
export function twistLoco(unit, msg) {
    const c = [msg?.linear?.x ?? 0, msg?.linear?.y ?? 0, msg?.angular?.z ?? 0].map(v => Math.max(-1e6, Math.min(1e6, Number(v))));
    return { verb: 'loco', unit, mode: 'walk', velocity: c.map((v, i) => Math.max(-MAX_VELOCITY[i], Math.min(MAX_VELOCITY[i], v))), duration: 1 };
}
/** The observation as the common ROS messages (header stamps in sim seconds; frame ids the robot's). */
export function rosMessages(obs, { unit = 'g1' } = {}) {
    const stamp = { sec: Math.floor(obs.t), nanosec: Math.round((obs.t % 1) * 1e9) }, [w, x, y, z] = obs.imu.quaternion;
    const names = Object.keys(obs.motors);
    return {
        '/imu': { header: { stamp, frame_id: `${unit}/imu_in_pelvis` }, orientation: { x, y, z, w }, angular_velocity: { x: obs.imu.gyroscope[0], y: obs.imu.gyroscope[1], z: obs.imu.gyroscope[2] }, linear_acceleration: { x: obs.imu.accelerometer[0], y: obs.imu.accelerometer[1], z: obs.imu.accelerometer[2] } },
        '/joint_states': { header: { stamp, frame_id: '' }, name: names, position: names.map(n => obs.motors[n].q), velocity: names.map(n => obs.motors[n].dq), effort: names.map(n => obs.motors[n].tau_est) },
        '/odom': { header: { stamp, frame_id: 'map' }, child_frame_id: `${unit}/pelvis`, pose: { pose: { position: { x: obs.pose.x, y: obs.pose.y, z: 0 }, orientation: { x: 0, y: 0, z: Math.sin(obs.pose.yaw / 2), w: Math.cos(obs.pose.yaw / 2) } } }, twist: { twist: { linear: { x: obs.velocity.vx, y: obs.velocity.vy, z: 0 }, angular: { x: 0, y: 0, z: obs.velocity.omega } } } },
        ...(obs.bms ? { '/battery': { header: { stamp, frame_id: '' }, voltage: obs.bms.voltage, current: obs.bms.current, percentage: obs.bms.soc / 100, present: true } } : {}),
        ...(obs.lidar ? { '/scan': { header: { stamp, frame_id: `${unit}/mid360` }, angle_min: obs.lidar.angles[0], angle_max: obs.lidar.angles[obs.lidar.angles.length - 1], angle_increment: obs.lidar.angles.length > 1 ? obs.lidar.angles[1] - obs.lidar.angles[0] : 0, range_min: 0.1, range_max: obs.lidar.max_m, ranges: obs.lidar.ranges.map(r => r ?? Infinity) } } : {}),
    };
}
