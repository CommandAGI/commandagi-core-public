/**
 * THE G1'S LOCOMOTION CONTROLLER (docs/g1.md § the controller): a policy of the scene (`kind: "locomotion"`, an agent
 * of the run, `agent:policy-<id>`) that is the robot's loco service. It reads only what the robot senses (g1.js
 * createSensing: the IMU, the encoders, the BMS, the localizer, the lidar), unless its run evaluates it with the
 * simulation's truth (`observation: "ground-truth"`, recorded in the run's settings), and drives the joints only by
 * Unitree SDK2 LowCmd messages (`lowcmd`), recorded before the engine has them. Its modes, as the loco service's:
 *
 *   zero_torque  every motor Disabled                 damp   every motor kp 0 and Unitree's damping kd
 *   stand        the standing pose, balanced by the ankles and hips on the IMU's tilt and turn (model-based)
 *   walk         Unitree's walking policy (unitree_rl_gym's G1, the ONNX file `model`), at 50 Hz, its legs' targets
 *                at its PD gains; the waist and arms held as deploy_real holds them, or by the arm SDK's weight
 *   release      nothing: a principal's LowCmd drives the joints (SwitchToUserCtrl)
 *
 * What it does comes from its unit's `loco` channel (a command of anyone with a grant on the unit: a velocity for a
 * duration, a route on the map, a mode) or its own `routine` (each a loco command, given as its own `loco` command, with
 * `wait` seconds after it is done). A route is walked by the navigation module: the floor's map from the scene (its
 * fixed bodies, `map.walkable`, `map.keepout`), round what the lidar sees, replanned every second and when the way
 * ahead closes; with no way it stands and waits. A push it cannot stand against (tilt or speed past its bounds) makes
 * it step (walk with no velocity) until it is still again; past 1 rad of tilt it has fallen and it damps.
 *
 * Pure: no DOM, no network, no engine. The ONNX file's bytes come in `ctx.models` ({ <ref>: bytes }).
 */
import { loadOnnx } from './onnx.js';
import { G1_MOTORS, UPPER_MOTORS, g1Model, createSensing, groundTruth, truthAsObservation, lowCmdOf, locoProblem, MAX_VELOCITY } from './g1.js';
import { G1_DAMPING_KD } from './protocols/unitree-sdk2.js';
import { floorMap, createLocalMap, planPath, pursue, freeAt } from './navigation.js';
import { bodyModel, fk, comOf, rotv, upperComOf } from './g1-body.js';

/**
 * Unitree's walking policy as unitree_rl_gym@276801e deploy/deploy_real/configs/g1.yaml runs it: its 12 legs' default
 * angles, PD gains, the waist's and arms' gains and targets, the observation's scales, the action's scale and the gait
 * phase's period (deploy_mujoco.py: 0.8 s). Observation (47): ω·0.25, gravity in the pelvis's axes, the command·
 * cmd_scale, q − default, dq·0.05, the last action, sin and cos of the phase.
 */
export const RL_GYM_G1 = Object.freeze({
    legs: G1_MOTORS.slice(0, 12),
    kps: [100, 100, 100, 150, 40, 40, 100, 100, 100, 150, 40, 40], kds: [2, 2, 2, 4, 2, 2, 2, 2, 2, 4, 2, 2],
    defaults: [-0.1, 0, 0, 0.3, -0.2, 0, -0.1, 0, 0, 0.3, -0.2, 0],
    upper_kps: [300, 300, 300, 100, 100, 50, 50, 20, 20, 20, 100, 100, 50, 50, 20, 20, 20],
    upper_kds: [3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 1, 1, 1],
    ang_vel_scale: 0.25, dof_pos_scale: 1, dof_vel_scale: 0.05, action_scale: 0.25, cmd_scale: [2, 2, 0.25], period: 0.8, hz: 50,
});
/**
 * The terrain policy: G1DWAQ_Lab's (liuyufei-nubot/G1DWAQ_Lab@bebb0ea, BSD-3-Clause, TienKung-Lab's DWAQ), trained in
 * Isaac Lab on stairs up and down (risers to 23 cm, goings 28 to 34 cm), slopes to 17°, rough ground and pits, with
 * pushes. Blind: a terrain height scan went to its critic only; it feels a step with its feet. It drives all 29 joints.
 * Observation (100 a frame, 5 frames, oldest first; all scales 1, clipped to ±100): ω, gravity in the pelvis's axes,
 * the command, q − default and dq of the 29 joints in Isaac Lab's order, its last action, and sin and cos of two gait
 * phases half a cycle apart (0.8 s). Target = default + 0.25 action, at its PD gains.
 */
export const G1_DWAQ = Object.freeze({
    joints: ['left_hip_pitch_joint', 'right_hip_pitch_joint', 'waist_yaw_joint', 'left_hip_roll_joint', 'right_hip_roll_joint', 'waist_roll_joint', 'left_hip_yaw_joint', 'right_hip_yaw_joint', 'waist_pitch_joint', 'left_knee_joint', 'right_knee_joint', 'left_shoulder_pitch_joint', 'right_shoulder_pitch_joint', 'left_ankle_pitch_joint', 'right_ankle_pitch_joint', 'left_shoulder_roll_joint', 'right_shoulder_roll_joint', 'left_ankle_roll_joint', 'right_ankle_roll_joint', 'left_shoulder_yaw_joint', 'right_shoulder_yaw_joint', 'left_elbow_joint', 'right_elbow_joint', 'left_wrist_roll_joint', 'right_wrist_roll_joint', 'left_wrist_pitch_joint', 'right_wrist_pitch_joint', 'left_wrist_yaw_joint', 'right_wrist_yaw_joint'],
    defaults: { hip_pitch: -0.2, knee: 0.42, ankle_pitch: -0.23, elbow: 0.87, shoulder_pitch: 0.35, left_shoulder_roll: 0.18, right_shoulder_roll: -0.18 },
    kps: { hip_yaw: 150, hip_roll: 150, hip_pitch: 200, knee: 200, waist: 200, ankle: 20, shoulder_pitch: 100, shoulder_roll: 100, shoulder_yaw: 50, elbow: 50, wrist: 40 },
    kds: { hip: 5, knee: 5, waist: 5, other: 2 },
    frames: 5, frame: 100, action_scale: 0.25, period: 0.8, hz: 50, clip: 100,
});
/** A joint's entry in a table keyed by the part of its name after left_/right_ (or the whole name, or its group). */
const partOf = name => name.replace(/^(left|right)_/, '').replace(/_joint$/, '');
const dwaqDefault = n => G1_DWAQ.defaults[n.replace(/_joint$/, '')] ?? G1_DWAQ.defaults[partOf(n)] ?? 0;
const dwaqKp = n => { const p = partOf(n); return G1_DWAQ.kps[p] ?? G1_DWAQ.kps[p.split('_')[0]] ?? G1_DWAQ.kps[p.startsWith('waist') ? 'waist' : p.startsWith('wrist') ? 'wrist' : 'ankle']; };
const dwaqKd = n => { const p = partOf(n); return p.startsWith('hip') ? G1_DWAQ.kds.hip : p.startsWith('knee') ? G1_DWAQ.kds.knee : p.startsWith('waist') ? G1_DWAQ.kds.waist : G1_DWAQ.kds.other; };
/** The terrain speed: on a step or a slope it senses ahead it walks no faster than this (m/s; the policy fails at 0.7 on a 175 mm stair). */
export const TERRAIN = Object.freeze({ step_m: 0.04, ahead_m: 1.6, corridor_m: 0.35, speed: 0.4 });

/**
 * The upper body as the walking policy was trained with it. unitree_rl_gym trained it on `g1_12dof.urdf`, whose waist,
 * arms and hands are one rigid body with the pelvis. Here they are joints held by PD, and the Dex3-1 hands put the upper
 * body's centre of mass 15 mm further forward than the hands-less G1's (Menagerie: 37.9 against 22.6 mm ahead of the
 * hips' middle). A policy that senses no linear velocity reads that as a lean, and walks: 0.25 m/s forward under no
 * command, sideways commands walked it forward, backward 0.2 m/s walked it forward (measured 2026-11-21, docs/g1.md §
 * the walking policy against its training). So while the policy runs the loco service holds the upper body as one
 * stiff body at that centre of mass: the waist's pitch and roll are leaned (computed from the encoders through the
 * robot's own model, at most `lean_rate` rad/s, within the joints' ranges) so the upper body's centre of mass stays
 * `com_m` ahead of the hips' middle (the hands-less G1's, at which the policy tracks its command in MuJoCo and here),
 * and the waist is damped at `waist_kd` (the most a LowCmd's kd may be, the definition's bound; deploy_real's 3
 * leaves the heavier upper body swaying on it, which the policy also reads as walking). Planted, the waist goes back
 * to its zero at deploy_real's gains: the ankles hold the centre of mass and the hands work.
 */
export const UPPER = Object.freeze({ com_m: [0.0226, 0], lean_rate: 0.5, waist_kd: 5 });
/**
 * Standing: the walking policy with its place held (it steps in place, as it was trained to, back to where it stood
 * when it began to stand: `hold` m/s per metre and rad/s per radian, at most `hold_max` m/s, nothing within
 * `deadband_m`) — so a push it cannot stand against is met by steps, not by a balance aid. Past `fallen` rad of tilt
 * it is down; it damps. `rise_s`: how long it takes the waist and arms from where they are to the policy's hold. On a
 * route, something not on its map within `give_way_m` is stepped back from at `give_way_speed`, and something moving
 * faster than `cross_speed` that would come within `cross_m` in the next `cross_s` is waited for.
 */
export const STAND = Object.freeze({ give_way_m: 0.6, give_way_speed: 0.3, cross_m: 1.0, cross_s: 3, cross_speed: 0.3, hold: 0.8, hold_turn: 1.0, hold_max: 0.3, deadband_m: 0.01, fallen: 1.0, rise_s: 1.5 });
/** How walking tracks its command: the policy walks 30 to 60 % faster than a slow command and turns slower, so the measured speed's and turn rate's errors are integrated (k_i and k_w, 1/s) up to `trim` m/s and `trim_w` rad/s. */
export const TRACK = Object.freeze({ k_i: 1.2, trim: 0.45, k_w: 1.5, trim_w: 0.5 });
/**
 * BalanceStand (`balance_mode: 0`): the feet planted where the last steps left them, the legs held at those angles,
 * and the whole body's centre of mass (from the encoders and the IMU through the robot's own model, g1-body.js) kept
 * over the middle of the soles by the ankles: a torque `k_p` (m g / 2 per metre of the error) and `k_v` (per m/s of
 * the body's speed), and a lean `k_lean` (rad per metre-second of error, at most `lean_max`) that moves the body over
 * its feet when the arms hold something out. An error past `step_m` (the centre of mass past the soles) is met by
 * steps: the walking policy holds its place until it is still, and the feet are planted again. The feet are planted
 * only square (one at most `square_m` ahead of the other, `width_m` apart), or after `square_s` of stepping toward it.
 * An ankle pushes, its PD and its push together, no more than its foot can bear flat: its load (the body's weight,
 * shared by where the centre of mass is between the feet) times the lever from the ankle to the sole's edge (`sole`,
 * the foot's hull in the definition: 55 mm behind the ankle, 125 mm ahead, 34 mm to each side). Past that the centre
 * of pressure leaves the sole and the foot rolls onto its edge: on 2026-11-21 a plant pushed 15 N·m sideways where a
 * foot bears 6 and 19 N·m back where its heel bears 9, both feet rolled 20 degrees onto their edges, the ankles' roll
 * ran to their stops and the body went over sideways (measured per foot on traffic at seed 3). The sideways lean past
 * `hips_from` rad is also the hips' roll (a parallelogram of the hips and ankles: the ankles alone only roll the feet in
 * double support), and a foot planted more than `flat_rad` rolled is brought flat over `settle_s`; within both the stand
 * is as it was, so a stand on flat feet with a small lean moves no differently.
 */
export const BALANCE = Object.freeze({ k_p: 1.5, k_v: 0.3, k_lean: 1.0, lean_max: 0.3, flat_rad: 0.03, hips_from: 0.05, tau_max: 19,
    sole: { heel_m: 0.055, toe_m: 0.125, side_m: 0.034 }, step_m: 0.1, plant_dz: 0.012, still: 0.08, capture_m: 0.04, settle_s: 1.0, square_m: 0.05, width_m: [0.16, 0.30], square_s: 5,
    kp: [200, 200, 200, 300, 40, 40], kd: [4, 4, 4, 4, 3, 3] });
export const LOCOMOTION_FIELDS = Object.freeze(['id', 'kind', 'unit', 'model', 'hz', 'lookahead', 'observation', 'sensing', 'mode', 'routine', 'repeat', 'map', 'speed', 'balance_mode']);

/** Problems of a locomotion policy's spec. `units`: the robots of bodies the scene places (ids). */
export function locomotionProblems(p, { units }) {
    const out = [];
    for (const k of Object.keys(p))
        if (!LOCOMOTION_FIELDS.includes(k))
            out.push(`policy ${p.id}: unknown field ${k}`);
    if (!units.has(p.unit))
        out.push(`policy ${p.id}: unit ${p.unit} is no robot of bodies of this scene`);
    if (typeof p.model !== 'string' || !p.model.endsWith('.onnx'))
        out.push(`policy ${p.id}: model is a ref to the walking policy's .onnx file`);
    if (p.hz !== undefined && p.hz !== RL_GYM_G1.hz)
        out.push(`policy ${p.id}: hz is ${RL_GYM_G1.hz}, the rate its walking policy was trained at`);
    if (p.observation !== undefined && !['sensed', 'ground-truth'].includes(p.observation))
        out.push(`policy ${p.id}: observation is sensed (what the robot senses) or ground-truth (an evaluation with the simulation's state)`);
    if (p.mode !== undefined && !['zero_torque', 'damp', 'stand', 'walk', 'release'].includes(p.mode))
        out.push(`policy ${p.id}: mode is zero_torque, damp, stand, walk or release`);
    if (p.sensing !== undefined && (typeof p.sensing !== 'object' || Array.isArray(p.sensing)))
        out.push(`policy ${p.id}: sensing is { <SENSING field>: number }`);
    if (p.repeat !== undefined && typeof p.repeat !== 'boolean')
        out.push(`policy ${p.id}: repeat is true or false`);
    if (p.balance_mode !== undefined && ![0, 1].includes(p.balance_mode))
        out.push(`policy ${p.id}: balance_mode is 0 (BalanceStand) or 1 (continuous gait)`);
    if (p.speed !== undefined && !(Number.isFinite(p.speed) && p.speed > 0 && p.speed <= MAX_VELOCITY[0]))
        out.push(`policy ${p.id}: speed is m/s above 0 and at most ${MAX_VELOCITY[0]}`);
    if (p.map !== undefined) {
        const m = p.map;
        if (!m || typeof m !== 'object' || Object.keys(m).some(k => !['walkable', 'keepout', 'bounds'].includes(k)))
            out.push(`policy ${p.id}: map is { walkable?: [body], keepout?: [{ id?, polygon }], bounds? }`);
        else if ((m.keepout ?? []).some(z => !(Array.isArray(z?.polygon) && z.polygon.length >= 3 && z.polygon.every(q => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite)))))
            out.push(`policy ${p.id}: a keep-out zone is { id?, polygon: [[x, y], …] } of 3 points or more`);
    }
    for (const [i, g] of (p.routine ?? []).entries()) {
        const { wait, ...loco } = g ?? {};
        const no = wait !== undefined && !(Number.isFinite(wait) && wait >= 0) ? 'wait is seconds, 0 or more' : locoProblem({ ...loco, unit: p.unit });
        if (no)
            out.push(`policy ${p.id}: routine[${i}]: ${no}`);
    }
    return out;
}

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
/** The gravity direction in the pelvis's axes from the IMU's quaternion [w, x, y, z] (deploy_mujoco.py get_gravity_orientation). */
export const gravityOf = ([w, x, y, z]) => [2 * (-z * x + w * y), -2 * (z * y + w * x), 1 - 2 * (w * w + z * z)];

/**
 * A locomotion controller, ready to act (sim-policies.js createPolicy). `ctx`: { scene, layout, devices | definitions,
 * models }. act({ t, frame, sensors }) → { commands, predict: {}, phase (its mode, as a view says it), state: { mode, … } }.
 */
export function locomotion(spec, ctx) {
    const U = spec.unit, entry = (ctx.scene.robots ?? []).find(r => r.id === U);
    const definition = ctx.definitions?.[U] ?? (entry && ctx.devices?.[entry.device]);
    if (!definition)
        throw Error(`policy ${spec.id}: no definition of ${U} was given`);
    const model = g1Model(definition, U), layout = ctx.layout, P = RL_GYM_G1;
    if (!layout.bodies.some(b => b.id === model.body.pelvis))
        throw Error(`policy ${spec.id}: the layout has no ${model.body.pelvis}: give the engine's layout (its robots of bodies placed)`);
    const bytes = ctx.models?.[spec.model];
    if (!bytes)
        throw Error(`policy ${spec.id}: its walking policy ${spec.model} was not given (ctx.models)`);
    const net = loadOnnx(bytes), terrain = net.inputs.some(i => i.name === 'obs_history'), sensing = createSensing(spec.sensing ?? {}), truthMode = spec.observation === 'ground-truth';
    const map = floorMap(ctx.scene, spec.map ?? {}), local = createLocalMap(map);
    const home = name => model.joints.get(name).home, by = `agent:policy-${spec.id}`, routine = spec.routine ?? [];
    let mode = spec.mode ?? 'stand', h = new Float32Array(64), c = new Float32Array(64), action = new Float64Array(terrain ? 29 : 12), phase0 = 0, running = false, hist = null;
    let trimW = 0, trim = [0, 0], anchor = null, route = null, path = null, planned = -Infinity, heading = null, waiting = false, velocity = null;
    let rough = false, taken = false, lastLoco = null, fallen = false, step = 0, stepDoneAt = null, busy = false, upperFrom = null, upperT = 0, started = false;
    let balanceMode = spec.balance_mode ?? 1, planted = null, body = null, standSince = 0, lean = null, mover = null, payload = null;
    // The robot's own model of its body (its links and masses as the scene lowered them): what BalanceStand balances.
    const bodyOf = () => body ??= bodyModel(ctx.scene, definition, U);
    const posesOf = obs => {
        const [w, x, y, z] = obs.imu.quaternion, angles = {};
        for (const [n, j] of model.joints)
            angles[j.constraint] = obs.motors[n].q - j.home;
        return fk(bodyOf(), { p: [0, 0, 0], q: [x, y, z, w] }, angles);
    };
    // A target is kept inside its joint's range: the definition's bounds refuse a LowCmd beyond them.
    // A micro-radian inside the ends: the LowCmd carries float32, which may round an end's value past it.
    const inRange = (n, q) => { const j = model.joints.get(n); return Math.min(j.max - 1e-6, Math.max(j.min + 1e-6, q)); };
    // The waist and arms: from where they were at the start to the policy's hold (0), then the arm SDK's weight over it.
    const upperHold = (arm, now) => {
        const out = {}, k = upperFrom ? Math.min(1, (now - upperT) / STAND.rise_s) : 1;
        UPPER_MOTORS.forEach((n, i) => { out[n] = { q: upperFrom ? upperFrom[n] * (1 - k) : 0, kp: P.upper_kps[i], kd: P.upper_kds[i] }; });
        // the waist leaned and damped as UPPER says while the walking policy runs; planted, at deploy_real's kd (at kd 5 a
        // fixture was set down 5.5 mm off, past its 5 mm)
        if (lean)
            for (const [n, v] of [['waist_yaw_joint', 0], ['waist_pitch_joint', lean[0]], ['waist_roll_joint', lean[1]]])
                if (out[n])
                    Object.assign(out[n], { q: out[n].q + v * k, kd: planted ? out[n].kd : UPPER.waist_kd });
        if (arm && arm.weight > 0)
            UPPER_MOTORS.forEach((n, i) => {
                const m = arm.msg.motor_cmd[12 + i], w = arm.weight;
                if (m.mode !== 0)
                    out[n] = { q: inRange(n, (1 - w) * out[n].q + w * m.q), dq: w * m.dq, tau: w * m.tau, kp: (1 - w) * out[n].kp + w * m.kp, kd: (1 - w) * out[n].kd + w * m.kd };
            });
        return out;
    };
    // The waist's pitch and roll that put the upper body's centre of mass at UPPER.com_m (the arms where the encoders
    // say they are), moved toward at UPPER.lean_rate. Two secant steps of the robot's own model: the centre moves about
    // 0.12 m per radian of pitch.
    const leanTo = obs => {
        const m = bodyOf(), wp = model.joints.get('waist_pitch_joint'), wr = model.joints.get('waist_roll_joint');
        if (!wp || !wr)
            return;
        const angles = {};
        for (const [n, j] of model.joints)
            angles[j.constraint] = obs.motors[n].q - j.home;
        // and what the hands hold (a loco command's payload): each holding hand's share at the part's mass centre
        const held = Object.entries(payload ?? {}).map(([side, x]) => { const h = m.hand[side]; return { body: h.body, local: h.cols.reduce((a, col, i) => a.map((v, k) => v + col[k] * x.at_mm[i] / 1000), [...h.origin]), kg: x.mass_kg }; });
        const at = ([p, r]) => { const c = upperComOf(m, { ...angles, [wp.constraint]: p - wp.home, [wr.constraint]: r - wr.home }, held); return [c[0] - UPPER.com_m[0], c[1] - UPPER.com_m[1]]; };
        let x = lean ? [...lean] : [0, 0];
        // planted, the ankles hold the centre of mass over the soles and the hands work: the waist goes back to its zero
        for (let it = 0; it < (planted ? 0 : 2); it++) {
            const e = at(x), h = 0.02, ep = at([x[0] + h, x[1]]), er = at([x[0], x[1] + h]);
            const dp = (ep[0] - e[0]) / h, dr = (er[1] - e[1]) / h;
            x = [x[0] - (Math.abs(dp) > 1e-4 ? e[0] / dp : 0), x[1] - (Math.abs(dr) > 1e-4 ? e[1] / dr : 0)];
        }
        x = planted ? [0, 0] : [Math.min(wp.max - 0.05, Math.max(wp.min + 0.05, x[0])), Math.min(wr.max - 0.05, Math.max(wr.min + 0.05, x[1]))];
        const step = UPPER.lean_rate / P.hz, was = lean ?? [0, 0];
        lean = x.map((v, i) => was[i] + Math.max(-step, Math.min(step, v - was[i])));
    };
    // A stand ends a walk's trim of its speed: carried on, a walk's integrated error walked the robot on past its place
    const stand = (t, obs) => { mode = 'stand'; standSince = t; anchor = { x: obs.pose.x, y: obs.pose.y, yaw: obs.pose.yaw }; route = path = null; heading = null; velocity = null; trim = [0, 0]; trimW = 0; };
    const take = (t, loco, obs) => {
        busy = true;
        if (['zero_torque', 'damp', 'release'].includes(loco.mode)) {
            mode = loco.mode;
            route = path = velocity = null;
            running = false;
            return;
        }
        if (loco.balance_mode !== undefined)
            balanceMode = loco.balance_mode;
        if (loco.payload !== undefined)
            payload = loco.payload ? structuredClone(loco.payload) : null;
        if (loco.mode === 'stand' && !loco.velocity && !loco.route) {
            stand(t, obs);
            // a stand at a place: the steps that hold it hold that place, not where the stand found the body (a walk stopped
            // where its speed would carry it on to its place was held back where it stopped, 50 to 75 mm short of it)
            if (loco.at)
                anchor = { x: loco.at[0], y: loco.at[1], yaw: loco.heading ?? anchor.yaw };
            return;
        }
        if (!loco.mode && !loco.velocity && !loco.route && loco.heading === undefined)
            return;
        mode = 'walk';
        planted = null;
        if (loco.route) {
            route = loco.route.map(p => [...p]);
            heading = loco.heading ?? null;
            path = null;
            planned = -Infinity;
            velocity = null;
        }
        else if (loco.velocity) {
            // a trim learned under one command is not the next's when the next turns the other way or stops that axis
            // (wound up in a quarter turn, it turned the robot 26 degrees past its heading)
            const was = velocity?.v ?? [0, 0, 0], flip = k => Math.sign(loco.velocity[k] ?? 0) !== Math.sign(was[k] ?? 0);
            trim = trim.map((v, k) => (flip(k) ? 0 : v));
            if (flip(2))
                trimW = 0;
            // a turn on the spot holds the place where it began, through the commands that go on with it (anchored at each
            // command, a G1 turning with a tote in both palms walked 0.2 m forward in a quarter turn)
            const spot = v => v && v[0] === 0 && v[1] === 0;
            const anchor = spot(loco.velocity) && spot(was) && velocity?.anchor ? velocity.anchor : { x: obs.pose.x, y: obs.pose.y, yaw: obs.pose.yaw };
            velocity = { v: [...loco.velocity], until: t + (loco.duration ?? 1), anchor };
        }
        else if (loco.heading !== undefined)
            heading = loco.heading;
    };
    return {
        id: spec.id, by, hz: P.hz, kind: 'locomotion',
        observation: truthMode ? 'ground-truth' : 'sensed',
        /** Its state as plain data, and back: the network's memory, its plan, what it sensed and saw (a world's save carries it). */
        save: () => structuredClone({ mode, h, c, action, phase0, running, trimW, trim, anchor, route, path, planned, heading, waiting, velocity, lastLoco, fallen, step, stepDoneAt, busy, upperFrom, upperT, started, rough, taken, hist, balanceMode, planted, standSince, lean, mover, payload, sensing: sensing.save(), local: local.save() }),
        load(x) {
            ({ mode, h, c, action, phase0, running, trimW, trim, anchor, route, path, planned, heading, waiting, velocity, lastLoco, fallen, step, stepDoneAt, busy, upperFrom, upperT, started, rough, taken, hist, balanceMode, planted, standSince = 0, lean = null, mover = null, payload = null } = structuredClone(x));
            sensing.load(x.sensing);
            local.load(x.local);
        },
        act(input) {
            const t = input.t, truth = groundTruth(model, layout, input);
            const obs = truthMode ? truthAsObservation(truth) : sensing.observe(truth);
            const commands = [];
            if (!started) {
                started = true;
                upperFrom = Object.fromEntries(UPPER_MOTORS.map(n => [n, obs.motors[n].q]));
                upperT = t;
                if (mode === 'stand')
                    stand(t, obs);
            }
            // What it is asked: a loco command of anyone (the newest), else its routine's next step once the last is done.
            const asked = (input.sensors ?? []).find(s => s.robot === U && s.channel === 'loco')?.values ?? null;
            if (asked && asked.step !== lastLoco?.step) {
                lastLoco = asked;
                if (asked.plan?.policy !== spec.id) {
                    step = routine.length; // someone else's command takes the robot over: its routine stops
                    taken = true;
                }
                take(t, asked, obs);
            }
            // A routine that repeats starts again once its last step is done and its wait is up (none taken over).
            if (spec.repeat && !taken && routine.length && step >= routine.length && !busy && stepDoneAt !== null && t - stepDoneAt >= (routine.at(-1).wait ?? 0))
                step = 0, stepDoneAt = null;
            if (step < routine.length && !busy && (stepDoneAt === null || t - stepDoneAt >= (routine[step - 1]?.wait ?? 0))) {
                const { wait: _w, ...loco } = routine[step];
                commands.push({ verb: 'loco', unit: U, ...structuredClone(loco), plan: { policy: spec.id, step } });
                step++;
                busy = true;
            }
            if (!terrain && (mode === 'stand' || mode === 'walk'))
                leanTo(obs);
            const g = gravityOf(obs.imu.quaternion), tilt = Math.acos(Math.max(-1, Math.min(1, -g[2])));
            if (tilt > STAND.fallen && (mode === 'stand' || mode === 'walk')) {
                fallen = true;
                mode = 'damp';
                running = false;
            }
            // The velocity it walks at: a route's pursuit, a command's velocity while it holds, a turn to a heading, or
            // (standing) back to its place.
            let vel = [0, 0, 0], done = false;
            if (mode === 'walk') {
                if (obs.lidar)
                    local.add(t, obs.pose, obs.lidar);
                if (route) {
                    const pose = obs.pose, blockedAhead = path && path.length > 1 && !clearAhead(map, local, pose, path);
                    if (!path || t - planned >= 1 || blockedAhead) {
                        path = planPath(map, [pose.x, pose.y], route[0], local);
                        planned = t;
                    }
                    waiting = !path;
                    // Something it senses that is not on its map, within `give_way_m` (a person, a forklift that does not
                    // stop): it steps back from the nearest such return, whatever its path says.
                    const near = nearest(local.points.filter(([x, y]) => !onMap(map, x, y)), pose);
                    // The nearest such return's velocity, from where it was at the last scan (the same thing when it moved
                    // no more than it could): something moving that will come within cross_m of it in the next cross_s,
                    // were it to walk on as it walks, makes it stand and wait (a person who walks across its way at 1.2
                    // m/s: stepping back at 0.6 m was too late, and the person walked into its hand)
                    // (its track: where it was at each new scan over the last half second, the same thing while it moves
                    // no faster than 2.5 m/s)
                    const seen = near ? { t, x: pose.x + near.dx, y: pose.y + near.dy } : null, last = mover?.track?.at(-1);
                    if (!seen)
                        mover = null;
                    else if (!last || Math.hypot(seen.x - last.x, seen.y - last.y) > 2.5 * (t - last.t) + 0.3)
                        mover = { track: [seen], v: [0, 0] };
                    else if (seen.x !== last.x || seen.y !== last.y) {
                        const track = [...mover.track.filter(p => t - p.t <= 0.5), seen], first = track[0], T = seen.t - first.t;
                        mover = { track, v: T >= 0.2 ? [(seen.x - first.x) / T, (seen.y - first.y) / T] : mover.v };
                    }
                    const m0 = mover?.track.at(-1);
                    const crossing = () => {
                        if (!mover || Math.hypot(...mover.v) < STAND.cross_speed)
                            return false;
                        const c0 = Math.cos(pose.yaw), s0 = Math.sin(pose.yaw), wv = [c0 * obs.velocity.vx - s0 * obs.velocity.vy, s0 * obs.velocity.vx + c0 * obs.velocity.vy];
                        const px = m0.x - pose.x, py = m0.y - pose.y, vx = mover.v[0] - wv[0], vy = mover.v[1] - wv[1], v2 = vx * vx + vy * vy;
                        const tc = Math.max(0, Math.min(STAND.cross_s, -(px * vx + py * vy) / (v2 || 1)));
                        return Math.hypot(px + vx * tc, py + vy * tc) < STAND.cross_m;
                    };
                    if (near && near.d < STAND.give_way_m) {
                        const c0 = Math.cos(pose.yaw), s0 = Math.sin(pose.yaw), ax = -near.dx / near.d, ay = -near.dy / near.d;
                        vel = [STAND.give_way_speed * (c0 * ax + s0 * ay), STAND.give_way_speed * (-s0 * ax + c0 * ay), 0];
                    }
                    else if (crossing())
                        waiting = true;
                    else if (path) {
                        // A step or a slope its lidar sees on the way ahead: it walks it no faster than TERRAIN.speed.
                        if (obs.lidar)
                            rough = terrainAhead(obs.lidar);
                        const r = pursue(path, pose, { speed: rough ? Math.min(spec.speed ?? 0.5, TERRAIN.speed) : spec.speed ?? 0.5 });
                        if (r.done) {
                            route.shift();
                            path = null;
                            if (!route.length) {
                                route = null;
                                done = heading === null;
                            }
                        }
                        else
                            vel = r.velocity;
                    }
                }
                else if (heading !== null) {
                    const e = wrap(heading - obs.pose.yaw);
                    if (Math.abs(e) < 0.05) {
                        heading = null;
                        done = true;
                    }
                    else
                        vel = [0, 0, Math.max(-0.8, Math.min(0.8, 1.5 * e))];
                }
                else if (velocity && t <= velocity.until) {
                    vel = [...velocity.v];
                    // A turn with no step asked of it is a turn on the spot: its place is held as standing holds it.
                    if (vel[0] === 0 && vel[1] === 0)
                        vel = [...holdPlace(obs, velocity.anchor).slice(0, 2), vel[2]];
                }
                else
                    done = true;
                if (done) {
                    stand(t, obs);
                    busy = false;
                    stepDoneAt = t;
                }
            }
            if (mode === 'stand') {
                if (!busy && step === 0 && routine.length === 0)
                    stepDoneAt = t;
                busy = false;
                vel = holdPlace(obs, anchor);
            }
            // BalanceStand: once both soles are down (the walking policy's steps stand in double support), the feet stay
            if (mode === 'stand' && balanceMode === 0 && !fallen) {
                const poses = posesOf(obs), m = bodyOf(), feet = model.body.feet.map(id => poses.get(id).p);
                // still, and its capture point (the centre of mass and its speed over ω = √(g/z)) within capture_m of the
                // feet's middle side to side: planted at a pause of a step with the body moving on sideways, it went on
                // over the planted feet and fell past them
                const still = () => {
                    if (Math.hypot(obs.velocity.vx, obs.velocity.vy) >= BALANCE.still)
                        return false;
                    const c = comOf(bodyOf(), poses), mid = [(feet[0][0] + feet[1][0]) / 2, (feet[0][1] + feet[1][1]) / 2], q = poses.get(bodyOf().root).q;
                    const f = rotv(q, [1, 0, 0]), yaw = Math.atan2(f[1], f[0]), cy = Math.cos(yaw), sy = Math.sin(yaw), w = Math.sqrt(9.81 / Math.max(0.3, c[2] - Math.min(feet[0][2], feet[1][2])));
                    const dx = c[0] - mid[0], dy = c[1] - mid[1];
                    return Math.abs(-sy * dx + cy * dy + obs.velocity.vy / w) < BALANCE.capture_m;
                };
                // square: the feet side by side (one no more than square_m ahead of the other) and apart by a stance's width
                // (planted 8 cm staggered and 0.15 to 0.18 m apart after a sidestep, the body went over sideways); the
                // walking policy steps in place toward that until square_s have passed
                const square = () => {
                    const yaw = obs.pose.yaw, dx = feet[0][0] - feet[1][0], dy = feet[0][1] - feet[1][1];
                    const along = Math.cos(yaw) * dx + Math.sin(yaw) * dy, across = -Math.sin(yaw) * dx + Math.cos(yaw) * dy;
                    return (Math.abs(along) < BALANCE.square_m && Math.abs(across) >= BALANCE.width_m[0] && Math.abs(across) <= BALANCE.width_m[1]) || t - standSince > BALANCE.square_s;
                };
                if (!planted && Math.abs(feet[0][2] - feet[1][2]) < BALANCE.plant_dz && (running ? still() && square() : true)) {
                    // the hips' pitch and the knees held where they are plus what they push with now (q + τ/kp): held at q
                    // alone, a leg that bore the body at a step's end gave way under it at once; the hips' roll and yaw at q
                    // (with what they pushed with at a step's end, they went on pushing the body sideways over its feet)
                    const legs = Object.fromEntries(P.legs.map((n, i) => [n, inRange(n, obs.motors[n].q + (i % 6 === 0 || i % 6 === 3 ? (obs.motors[n].tau_est ?? 0) / BALANCE.kp[i % 6] : 0))]));
                    // then the legs' pitch (hip, knee, ankle) brought to the stance's over settle_s, each leg by the same
                    // amount (a step's stagger kept): planted as a walk left it, the body leaned 10 degrees forward over its
                    // toes and the feet tipped
                    // and a foot that landed rolled past flat_rad (its roll through the robot's own model) brought flat over
                    // settle_s: held as the steps left them, the feet stood on their edges (0.1 to 0.26 rad) as long as the
                    // robot stood (cnc-tending seed 2: both feet 0.3 rad over for 140 s)
                    const roll = model.body.feet.map(id => Math.asin(Math.max(-1, Math.min(1, rotv(poses.get(id).q, [0, 1, 0])[2]))));
                    const shift = Object.fromEntries(P.legs.map((n, i) => { const k = i % 6, r = roll[i < 6 ? 0 : 1]; if (k === 5) return [n, Math.abs(r) > BALANCE.flat_rad ? -r : 0]; if (![0, 3, 4].includes(k)) return [n, 0]; const avg = (legs[P.legs[k]] + legs[P.legs[6 + k]]) / 2; return [n, P.defaults[k] - avg]; }));
                    planted = { legs, shift, t0: t, lean: [0, 0] };
                    running = false;
                }
                if (planted) {
                    const c = comOf(m, poses), mid = [(feet[0][0] + feet[1][0]) / 2, (feet[0][1] + feet[1][1]) / 2];
                    const yaw = Math.atan2(rotv(poses.get(m.root).q, [1, 0, 0])[1], rotv(poses.get(m.root).q, [1, 0, 0])[0]), cy = Math.cos(yaw), sy = Math.sin(yaw);
                    const dx = c[0] - mid[0], dy = c[1] - mid[1], e = [cy * dx + sy * dy, -sy * dx + cy * dy];
                    if (Math.hypot(e[0], e[1]) > BALANCE.step_m) {
                        planted = null;
                        standSince = t;
                        anchor = { x: obs.pose.x, y: obs.pose.y, yaw: obs.pose.yaw };
                    }
                    else {
                        const v = [obs.velocity.vx, obs.velocity.vy], Mg = m.total * 9.81, Mg2 = Mg / 2;
                        planted.lean = planted.lean.map((l, k) => Math.max(-BALANCE.lean_max, Math.min(BALANCE.lean_max, l + BALANCE.k_lean * e[k] / P.hz)));
                        const lim = x => Math.max(-BALANCE.tau_max, Math.min(BALANCE.tau_max, x));
                        const tp = lim(Mg2 * (BALANCE.k_p * e[0] + BALANCE.k_v * v[0])), tr = lim(-Mg2 * (BALANCE.k_p * e[1] + BALANCE.k_v * v[1]));
                        // each foot's load: the weight shared by where the centre of mass is along the line between the feet
                        const fx = feet[1][0] - feet[0][0], fy = feet[1][1] - feet[0][1], share = Math.max(0, Math.min(1, ((c[0] - feet[0][0]) * fx + (c[1] - feet[0][1]) * fy) / (fx * fx + fy * fy || 1)));
                        const load = [Mg * (1 - share), Mg * share], S = BALANCE.sole;
                        const legs = Object.fromEntries(P.legs.map((n, i) => {
                            const k = i % 6, side = i < 6 ? 0 : 1;
                            // the sideways lean past hips_from also through the hips' roll, a parallelogram with the ankles':
                            // in double support the ankles' roll alone cannot move the body (both soles on the floor hold the
                            // legs and pelvis as one body), it only rolls the feet, and the lean wound up to its end
                            const lean = k === 4 ? planted.lean[0] : k === 5 ? -planted.lean[1] : k === 1 ? planted.lean[1] - Math.max(-BALANCE.hips_from, Math.min(BALANCE.hips_from, planted.lean[1])) : 0;
                            const s_ = Math.min(1, (t - (planted.t0 ?? t)) / BALANCE.settle_s), u = s_ * s_ * (3 - 2 * s_);
                            const q = inRange(n, planted.legs[n] + (planted.shift?.[n] ?? 0) * u + lean);
                            let tau = k === 4 ? tp : k === 5 ? tr : 0;
                            if (k === 4 || k === 5) {
                                // what the ankle pushes in all (its PD and the push) kept within what its foot bears flat
                                const pd = BALANCE.kp[k] * (q - obs.motors[n].q) - BALANCE.kd[k] * obs.motors[n].dq, F = load[side];
                                const lo = k === 4 ? -F * S.heel_m : -F * S.side_m, hi = k === 4 ? F * S.toe_m : F * S.side_m;
                                tau = Math.max(lo, Math.min(hi, pd + tau)) - pd;
                            }
                            return [n, { q, tau, kp: BALANCE.kp[k], kd: BALANCE.kd[k] }];
                        }));
                        const arm = (input.sensors ?? []).find(s => s.robot === U && s.channel === 'arm_sdk')?.values ?? null;
                        commands.push({ verb: 'lowcmd', unit: U, msg: lowCmdOf({ ...legs, ...upperHold(arm, t) }) });
                        return { commands, predict: {}, phase: 'stand: planted', state: { mode, balance: 'planted', com_error_m: e, lean: planted.lean, fallen, waiting, rough, route: 0, path: null, velocity: [0, 0, 0], observation: truthMode ? 'ground-truth' : 'sensed', obs, step } };
                    }
                }
            }
            if (mode === 'stand' || mode === 'walk') {
                if (!running) {
                    running = true;
                    phase0 = t;
                    h = new Float32Array(64);
                    c = new Float32Array(64);
                    action = new Float64Array(terrain ? 29 : 12);
                    hist = null;
                    trim = [0, 0];
                    trimW = 0;
                }
                // The command, its speed trimmed by the measured speed's error (the policy overshoots its command).
                const meas = [obs.velocity.vx, obs.velocity.vy];
                trim = [0, 1].map(k => vel[k] === 0 ? 0 : Math.max(-TRACK.trim, Math.min(TRACK.trim, trim[k] + TRACK.k_i * (vel[k] - meas[k]) / P.hz)));
                trim[2] = mode === 'stand' ? 0 : Math.max(-TRACK.trim_w, Math.min(TRACK.trim_w, (trimW += TRACK.k_w * (vel[2] - obs.imu.gyroscope[2]) / P.hz)));
                const cmd = [vel[0] + trim[0], vel[1] + trim[1], Math.max(-MAX_VELOCITY[2], Math.min(MAX_VELOCITY[2], vel[2] + trim[2]))];
                const tauMax = model.channel?.limits?.tau ?? 0, arm = (input.sensors ?? []).find(s => s.robot === U && s.channel === 'arm_sdk')?.values ?? null;
                // A target past its joint's range (the policy pushes off past the ankle's stop) is sent as the target at the
                // range's end and the rest of its PD torque as feed-forward, kp (q − end): the same torque, within the
                // bounds the definition declares (q in range, |tau| ≤ limits.tau).
                const target = (n, want, kp, kd) => { const q = inRange(n, want); return [n, { q, tau: Math.max(-tauMax, Math.min(tauMax, kp * (want - q))), kp, kd }]; };
                if (terrain) {
                    const D = G1_DWAQ, f = new Float32Array(D.frame), ph = ((t - phase0) % D.period) / D.period, phases = [ph, (ph + 0.5) % 1];
                    obs.imu.gyroscope.forEach((v, i) => { f[i] = v; });
                    g.forEach((v, i) => { f[3 + i] = v; });
                    cmd.forEach((v, i) => { f[6 + i] = v; });
                    D.joints.forEach((n, i) => { f[9 + i] = obs.motors[n].q - dwaqDefault(n); f[38 + i] = obs.motors[n].dq; f[67 + i] = action[i]; });
                    phases.forEach((p, i) => { f[96 + i] = Math.sin(2 * Math.PI * p); f[98 + i] = Math.cos(2 * Math.PI * p); });
                    for (let i = 0; i < D.frame; i++)
                        f[i] = Math.max(-D.clip, Math.min(D.clip, f[i]));
                    hist = hist ? [...hist.slice(1), f] : Array.from({ length: D.frames }, () => f);
                    const x = new Float32Array(D.frames * D.frame);
                    hist.forEach((fr, k) => x.set(fr, k * D.frame));
                    action = Float64Array.from(net.run({ obs_history: { dims: [1, x.length], data: x } }).actions.data, v => Math.max(-D.clip, Math.min(D.clip, v)));
                    const all = Object.fromEntries(D.joints.map((n, i) => target(n, dwaqDefault(n) + D.action_scale * action[i], dwaqKp(n), dwaqKd(n))));
                    // The arm SDK's weight blends its waist and arm targets over the policy's.
                    if (arm && arm.weight > 0)
                        UPPER_MOTORS.forEach((n, i) => {
                            const m = arm.msg.motor_cmd[12 + i], w = arm.weight;
                            if (m.mode !== 0)
                                all[n] = { q: inRange(n, (1 - w) * all[n].q + w * m.q), dq: w * m.dq, tau: (1 - w) * all[n].tau + w * m.tau, kp: (1 - w) * all[n].kp + w * m.kp, kd: (1 - w) * all[n].kd + w * m.kd };
                        });
                    commands.push({ verb: 'lowcmd', unit: U, msg: lowCmdOf(all) });
                }
                else {
                    const x = new Float32Array(47);
                    obs.imu.gyroscope.forEach((v, i) => { x[i] = v * P.ang_vel_scale; });
                    g.forEach((v, i) => { x[3 + i] = v; });
                    cmd.forEach((v, i) => { x[6 + i] = v * P.cmd_scale[i]; });
                    P.legs.forEach((n, i) => { x[9 + i] = (obs.motors[n].q - P.defaults[i]) * P.dof_pos_scale; x[21 + i] = obs.motors[n].dq * P.dof_vel_scale; });
                    action.forEach((v, i) => { x[33 + i] = v; });
                    const ph = ((t - phase0) % P.period) / P.period;
                    x[45] = Math.sin(2 * Math.PI * ph);
                    x[46] = Math.cos(2 * Math.PI * ph);
                    const out = net.run({ obs: { dims: [1, 47], data: x }, h_in: { dims: [1, 1, 64], data: h }, c_in: { dims: [1, 1, 64], data: c } });
                    h = out.h_out.data;
                    c = out.c_out.data;
                    action = Float64Array.from(out.actions.data);
                    const legs = Object.fromEntries(P.legs.map((n, i) => target(n, action[i] * P.action_scale + P.defaults[i], P.kps[i], P.kds[i])));
                    commands.push({ verb: 'lowcmd', unit: U, msg: lowCmdOf({ ...legs, ...upperHold(arm, t) }) });
                }
            }
            else if (mode === 'damp')
                commands.push({ verb: 'lowcmd', unit: U, msg: lowCmdOf(Object.fromEntries(G1_MOTORS.map((n, i) => [n, { q: inRange(n, home(n)), kp: 0, kd: G1_DAMPING_KD[i] }]))) });
            else if (mode === 'zero_torque')
                commands.push({ verb: 'lowcmd', unit: U, msg: lowCmdOf({}) });
            return { commands, predict: {}, phase: fallen ? 'fallen' : waiting ? `${mode}: waiting for a way` : mode, state: { mode, fallen, waiting, rough, route: route ? route.length : 0, path, velocity: vel, mover, observation: truthMode ? 'ground-truth' : 'sensed', obs, step } };
        },
    };
}
/**
 * Whether the lidar sees a step or a slope on the robot's way (its heading, `ahead_m` out and `corridor_m` to each
 * side): a return whose height differs from the floor under its feet (its lidar's height less its standing height
 * above them, `LIDAR_HEIGHT_M`) by more than `step_m`.
 */
export const LIDAR_HEIGHT_M = 1.25;
export function terrainAhead(scan) {
    const az = scan.angles.length, floor = (scan.height_m ?? LIDAR_HEIGHT_M) - LIDAR_HEIGHT_M;
    for (let e = 0; e < scan.elevations.length; e++)
        for (let i = 0; i < az; i++) {
            const k = e * az + i, d = scan.ranges[k];
            if (d === null || !Number.isFinite(d))
                continue;
            const el = scan.level_el ? scan.level_el[k] : scan.elevations[e], a = scan.level_az ? scan.level_az[k] : scan.angles[i];
            const horiz = d * Math.cos(el), fwd = horiz * Math.cos(a), side = horiz * Math.sin(a), z = (scan.height_m ?? LIDAR_HEIGHT_M) + d * Math.sin(el);
            if (fwd > 0.2 && fwd < TERRAIN.ahead_m && Math.abs(side) < TERRAIN.corridor_m && Math.abs(z - floor) > TERRAIN.step_m && z - floor < 1)
                return true;
        }
    return false;
}
/** Whether a lidar return is on the floor's map (within a cell of a built obstacle): what is there was there when the map was made. */
function onMap(map, x, y) {
    for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
            const k = map.index(x + di * map.cell, y + dj * map.cell);
            if (k >= 0 && (map.blocked[k] === 1 || map.blocked[k] === 2))
                return true;
        }
    return false;
}
/** The nearest of the lidar's last returns to the robot (xy): { d, dx, dy } from it, or null. */
function nearest(points, pose) {
    let best = null;
    for (const [x, y] of points) {
        const dx = x - pose.x, dy = y - pose.y, d = Math.hypot(dx, dy);
        if (!best || d < best.d)
            best = { d, dx, dy };
    }
    return best;
}
/** The velocity (heading frame) that steps a robot back to its place `anchor` ({ x, y, yaw }) from where it senses it is. */
function holdPlace(obs, anchor) {
    const c0 = Math.cos(obs.pose.yaw), s0 = Math.sin(obs.pose.yaw), dx = anchor.x - obs.pose.x, dy = anchor.y - obs.pose.y;
    const ex = c0 * dx + s0 * dy, ey = -s0 * dx + c0 * dy, far = Math.hypot(ex, ey) > STAND.deadband_m;
    const lim = v => Math.max(-STAND.hold_max, Math.min(STAND.hold_max, v));
    return [far ? lim(STAND.hold * ex) : 0, far ? lim(STAND.hold * ey) : 0, Math.max(-0.5, Math.min(0.5, STAND.hold_turn * wrap(anchor.yaw - obs.pose.yaw)))];
}
/** Whether the path's next 1.2 m is free on the map and of what the lidar senses. */
function clearAhead(map, local, pose, path) {
    let left = 1.2, at = [pose.x, pose.y];
    for (let i = 1; i < path.length && left > 0; i++) {
        const b = path[i], L = Math.hypot(b[0] - at[0], b[1] - at[1]), n = Math.ceil(Math.min(L, left) / (map.cell / 2));
        for (let k = 1; k <= n; k++) {
            const u = Math.min(L, left) * k / n / (L || 1), x = at[0] + (b[0] - at[0]) * u, y = at[1] + (b[1] - at[1]) * u;
            // Where it stands now is no news: only the way ahead of its own radius is checked.
            if (Math.hypot(x - pose.x, y - pose.y) < 0.4)
                continue;
            if (!freeAt(map, at[0] + (b[0] - at[0]) * u, at[1] + (b[1] - at[1]) * u, local))
                return false;
        }
        left -= L;
        at = b;
    }
    return true;
}
