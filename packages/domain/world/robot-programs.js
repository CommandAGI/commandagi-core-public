/**
 * A planned robot motion as the program a KUKA or ABB controller runs, and such a program read back as a planned
 * trajectory (docs/formats.md § robot programs). Pure: the grammars are ./protocols/krl.js and ./protocols/rapid.js;
 * the host's `export_robot_program` (runtime/local-host/robot-program.mjs) reads the files.
 *
 * The robot. A definition's channel of format `krl` or `rapid` is the controller, and its language. The channel's
 * `kinematics` (pose.js) is the arm's chain from the robot's base frame (KUKA's ROBROOT, ABB's base frame) to the
 * flange frame as the controller states it with no tool (KUKA's FLANGE, ABB's tool0: z out of the flange). Its six
 * links are the controller's axes in order (A1 … A6, rax_1 … rax_6), and each joint's value on the channel is the
 * controller's axis value in degrees (each link's `sign` and `zero_deg` map it to the chain's angle). Its `joints`
 * give each axis's range (`min`, `max`, degrees) and rated speed (`speed_deg_s`).
 *
 * The motion. Commands as a run records them ({ at: seconds from the start, verb: 'trajectory', waypoints: [{ at,
 * targets: { <joint>: radians } }] } and { at, verb: 'grip', close }, as sim-input streams and pick plans hold them):
 * the chain's angles in radians, which the channel maps to axis values. A later trajectory replaces what was left of
 * the one before it (the engine's rule).
 *
 * What the program states, and how:
 *   joint motion   (default) KRL PTP to E6AXIS points, RAPID MoveAbsJ to jointtargets: the plan's own axis values at
 *                  each kept waypoint, so the arm passes through the planned joint values whatever its configuration
 *   linear motion  KRL LIN to E6POS points (with Status and Turn), RAPID MoveL to robtargets (with confdata): the tool
 *                  point's pose in the base frame (forward kinematics of the chain, mm; KRL A, B, C in degrees with
 *                  R = Rz(A)·Ry(B)·Rx(C); RAPID q1 … q4 = w, x, y, z)
 *   time           RAPID `\T:=` seconds on each move (the plan's time). KRL states speed, not time: each PTP's
 *                  $VEL_AXIS is the percent of the leading axis's rated speed the plan needs (an integer, 1 … 100),
 *                  each LIN's $VEL.CP the path speed; the controller's acceleration ramps add time
 *   waypoints      kept where linear interpolation between them strays from the plan by more than `tolerance_deg`
 *                  (each axis) or, for linear motion, `tolerance_mm`; approximated (KRL C_PTP and C_DIS, RAPID z<n>)
 *                  except where the arm stops: the last point and before each gripper action
 *   the gripper    a digital output (KRL `$OUT[n]`, after `WAIT SEC 0` so the output waits for the arm; RAPID `SetDO`):
 *                  the caller's `gripper`, else the channel's `gripper_output` (KRL) or `gripper_signal` (RAPID), which
 *                  a world's unit sets for its cell (`channels={[{ id: "arm", gripper_output: 2 }]}`)
 *   the start      the program's first move goes to the plan's first waypoint at `approach_percent` (KRL) or v100
 *                  (RAPID): where the arm is before the program runs is not in the plan
 *
 * Refused by name, never approximated: an axis outside its range, a speed over an axis's rating, a configuration the
 * program cannot state (a KRL LIN whose Status changes, a RAPID MoveL whose cfx changes: the arm must pass a singularity
 * for it), a chain that is not six axes, a joint the controller has no axis for, a motion verb that is not a trajectory
 * (ik, pose, ctrl), a gripper action with no output, a RAPID tool with no load.
 */
import { axisAngle, quatOf, matrixOf } from './sim-robots.js';
import { jointAngle, jointValue } from './pose.js';
import { AXIS_NAMES, writeKrl } from './protocols/krl.js';
import { EXTERNAL_NONE, PREDEFINED_ZONES, writeRapid } from './protocols/rapid.js';
import { planTargets } from './pick-plans.js';
import { trajectoryOfTrack, trackOfTrajectory } from './trajectories.js';

export const LANGUAGES = Object.freeze(['krl', 'rapid']);
const RAD = Math.PI / 180, DEG = 180 / Math.PI;
const mul = (A, B) => [0, 1, 2].flatMap(r => [0, 1, 2].map(c => A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]));
const mv = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
const tr = A => [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
const add = (a, b) => a.map((x, i) => x + b[i]), sub = (a, b) => a.map((x, i) => x - b[i]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const n = Math.hypot(...v); return v.map(x => x / n); };
const AXES = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const axisOf = a => unit(typeof a === 'string' ? AXES[a] : a);
const rpy = r => r ? mul(mul(axisAngle([0, 0, 1], r[2] * RAD), axisAngle([0, 1, 0], r[1] * RAD)), axisAngle([1, 0, 0], r[0] * RAD)) : [1, 0, 0, 0, 1, 0, 0, 0, 1];

class Refusal extends Error {
    constructor(message) { super(message); this.status = 422; }
}
const refuse = m => { throw new Refusal(m); };

// ---------------------------------------------------------------------------------------------------------- frames
/** KUKA's A, B, C (degrees) as a rotation: Rz(A)·Ry(B)·Rx(C). */
export const abcMatrix = ({ a = 0, b = 0, c = 0 }) => mul(mul(axisAngle([0, 0, 1], a * RAD), axisAngle([0, 1, 0], b * RAD)), axisAngle([1, 0, 0], c * RAD));
/** A rotation as KUKA's A, B, C in degrees (at B = ±90°, where A and C turn about one axis, A is 0). */
export function abcOf(R) {
    const cb = Math.hypot(R[0], R[3]);
    if (cb < 1e-9) {
        const b = R[6] < 0 ? 90 : -90;
        return { a: 0, b, c: (b > 0 ? Math.atan2(R[1], R[4]) : Math.atan2(-R[1], R[4])) * DEG };
    }
    return { a: Math.atan2(R[3], R[0]) * DEG, b: Math.atan2(-R[6], cb) * DEG, c: Math.atan2(R[7], R[8]) * DEG };
}
/** A rotation as RAPID's orient [q1, q2, q3, q4] = [w, x, y, z], q1 ≥ 0. */
export function rapidQuaternion(R) {
    const [x, y, z, w] = quatOf(R), s = w < 0 ? -1 : 1;
    return [w * s, x * s, y * s, z * s];
}
/** RAPID's orient [w, x, y, z] as a rotation (normalised first). */
export const rapidMatrix = ([w, x, y, z]) => matrixOf([x, y, z, w]);
/** The angle between two rotations, degrees. */
export const rotationAngle = (A, B) => { const M = mul(tr(A), B); return Math.acos(Math.min(1, Math.max(-1, (M[0] + M[4] + M[8] - 1) / 2))) * DEG; };

/**
 * The controller a definition declares: its channel of format krl or rapid with a six-axis chain. → { channel,
 * language, axes: the chain's joint names in axis order, limits: [{ name, min, max, speed }] }. Refuses by name what a
 * program cannot be written for.
 */
export function controllerOf(definition, { language = null, where = definition?.name ?? 'the definition' } = {}) {
    const chans = (definition?.channels ?? []).filter(c => LANGUAGES.includes(c?.format) && c.kinematics);
    if (!chans.length)
        refuse(`${where} has no robot controller: no channel of format krl or rapid declares the arm's kinematics, so no robot program is written for it`);
    const channel = language ? chans.find(c => c.format === language) : chans[0];
    if (!channel)
        refuse(`${where}'s controller runs ${chans.map(c => c.format.toUpperCase()).join(', ')}, not ${String(language).toUpperCase()}`);
    const links = channel.kinematics.links ?? [];
    if (links.length !== 6)
        refuse(`${where}: a ${channel.format.toUpperCase()} program states six robot axes; the chain has ${links.length}`);
    if (channel.kinematics.angle?.units !== 'deg')
        refuse(`${where}: the controller's axis values are degrees; the chain's angle is ${JSON.stringify(channel.kinematics.angle)}`);
    const limits = links.map((l, i) => {
        const j = (channel.joints ?? []).find(x => x.name === l.joint);
        const label = channel.format === 'krl' ? AXIS_NAMES[i] : `rax_${i + 1}`;
        if (!j || !Number.isFinite(j.min) || !Number.isFinite(j.max))
            refuse(`${where}: axis ${label} (${l.joint}) declares no range (min and max, degrees)`);
        if (!(Number.isFinite(j.speed_deg_s) && j.speed_deg_s > 0))
            refuse(`${where}: axis ${label} (${l.joint}) declares no rated speed (speed_deg_s)`);
        return { name: l.joint, label, min: j.min, max: j.max, speed: j.speed_deg_s };
    });
    return { channel, language: channel.format, axes: links.map(l => l.joint), limits };
}

/**
 * The chain's frames at axis values `v` (degrees, axis order), in the robot's base frame (mm): each link's origin
 * after it turns ({ p, R }) and the flange frame. The chain's own base_mm and base_rpy_deg (where it sits in the model)
 * are not part of it: a program's frame is the robot's.
 */
export function chainFrames(channel, v) {
    const k = channel.kinematics, frames = [];
    let R = [1, 0, 0, 0, 1, 0, 0, 0, 1], p = [0, 0, 0];
    k.links.forEach((l, i) => {
        const t = jointAngle(l, v[i], { angle: k.angle });
        p = add(p, mv(R, l.origin_mm ?? [0, 0, 0]));
        const origin = p;
        R = mul(mul(R, rpy(l.rpy_deg)), axisAngle(axisOf(l.axis), t));
        p = add(p, mv(R, l.offset_mm ?? [0, 0, 0]));
        frames.push({ origin, p, R, axis: mv(R, axisOf(l.axis)) });
    });
    const flange = { p: add(p, mv(R, k.tip_mm ?? [0, 0, 0])), R };
    return { frames, flange };
}
/** The flange's pose at axis values `v` (degrees): { p (mm), R } in the robot's base frame. */
export const flangePose = (channel, v) => chainFrames(channel, v).flange;
/** A pose composed: a·b, each { p, R }. */
const compose = (a, b) => ({ p: add(a.p, mv(a.R, b.p)), R: mul(a.R, b.R) });
const inverse = a => { const Rt = tr(a.R); return { p: mv(Rt, a.p).map(x => -x), R: Rt }; };
const frameOf = f => ({ p: [f?.x ?? 0, f?.y ?? 0, f?.z ?? 0], R: abcMatrix(f ?? {}) });

/**
 * Where the wrist point is (the origin of the fifth link: axes 4, 5 and 6 cross there), seen from axis 1 and from the
 * lower arm (axis 2 to axis 3): what both makers' configuration words are about.
 */
function wristOf(channel, v) {
    const { frames } = chainFrames(channel, v), w = frames[4].origin;
    const a1 = frames[0], inA1 = mv(tr(a1.R), sub(w, a1.origin));
    const a2 = frames[1], lower = sub(frames[2].origin, a2.origin), n = mv(axisAngle(a2.axis, Math.PI / 2), lower);
    return { behindAxis1: inA1[0] < 0, behindLowerArm: dot(sub(w, a2.origin), n) < 0 };
}
/**
 * The axis 3 value (degrees) at which the wrist point is on the line from axis 2 through axis 3: KUKA's Status bit 1
 * is 1 from there up.
 */
function straightArm(channel, v) {
    const zero = [...v];
    zero[2] = jointValue(channel.kinematics.links[2], 0, { angle: channel.kinematics.angle });
    const { frames } = chainFrames(channel, zero), a3 = frames[2], ax = a3.axis;
    const flat = x => sub(x, ax.map(c => c * dot(x, ax)));
    const w = flat(sub(frames[4].origin, a3.origin)), line = flat(sub(a3.origin, frames[1].origin));
    return jointValue(channel.kinematics.links[2], Math.atan2(dot(ax, cross(w, line)), dot(w, line)), { angle: channel.kinematics.angle });
}
/**
 * KUKA's Status and Turn at axis values `v` (degrees). Status: bit 0 the wrist point behind axis 1 (the overhead
 * area), bit 1 axis 3 at or past the straight arm, bit 2 axis 5 negative (−180° ≤ A5 < 0°, or A5 ≥ 180°). Turn: bit
 * n is 1 when axis n + 1 is negative.
 */
export function krlStatusTurn(channel, v) {
    const w = wristOf(channel, v), a5 = v[4];
    const S = (w.behindAxis1 ? 1 : 0) | (v[2] >= straightArm(channel, v) ? 2 : 0) | ((a5 >= -180 && a5 < 0) || a5 >= 180 ? 4 : 0);
    const T = v.reduce((t, x, i) => t | (x < 0 ? 1 << i : 0), 0);
    return { S, T };
}
/**
 * RAPID's confdata at axis values `v` (degrees): [cf1, cf4, cf6, cfx]. cf1, cf4 and cf6 are the quarter turn of axes
 * 1, 4 and 6 (0: 0° … 90°, −1: −90° … 0°); cfx is the six-axis arm's: 4 when the wrist centre is behind axis 1, 2
 * when it is behind the lower arm, 1 when axis 5 is negative.
 */
export function rapidConf(channel, v) {
    const w = wristOf(channel, v), q = x => Math.floor(x / 90);
    return [q(v[0]), q(v[3]), q(v[5]), (w.behindAxis1 ? 4 : 0) | (w.behindLowerArm ? 2 : 0) | (v[4] < 0 ? 1 : 0)];
}

// ---------------------------------------------------------------------------------------------------------- the motion
/**
 * A pick plan (pick-plans.js pickPlan: segments of the chain's set points in radians, the jaws closed at `close`) as
 * the commands a run records: one trajectory and two grips (planCommands' shape), the chain's joints named by `axes`.
 */
export function planAsCommands(plan, axes, { every = 1 / 60 } = {}) {
    if (!Array.isArray(plan?.segments) || !plan.segments.length || !Number.isFinite(plan.duration))
        refuse('a pick plan has segments [{ t0, dur, from, to }] and a duration (pick-plans.js pickPlan)');
    for (const s of plan.segments)
        if (s.from?.length !== axes.length || s.to?.length !== axes.length)
            refuse(`a pick plan's segment gives ${s.from?.length} set points; the arm has ${axes.length} axes`);
    const model = { joints: axes.map(name => ({ name, lo: -Infinity, hi: Infinity })), gripper: null }, waypoints = [];
    for (let t = 0; t <= plan.duration + 1e-9; t += every)
        waypoints.push({ at: Math.round(t * 1e6) / 1e6, targets: Object.fromEntries(axes.map((n, i) => [n, planTargets(model, plan, t)[i]])) });
    return [
        { at: 0, verb: 'grip', close: false },
        { at: 0, verb: 'trajectory', waypoints },
        ...(Number.isFinite(plan.close) ? [{ at: plan.close, verb: 'grip', close: true }] : [])
    ];
}

/**
 * The commands as samples of axis values: → { samples: [{ t, v: degrees in axis order }], grips: [{ t, close }] }.
 * Refuses a verb that is not a trajectory or a grip, and a joint the controller has no axis for.
 */
export function samplesOf(commands, ctl) {
    const { channel, axes } = ctl, k = channel.kinematics, samples = [], grips = [];
    const ordered = [...commands].sort((a, b) => a.at - b.at);
    for (const c of ordered) {
        if (!Number.isFinite(c.at) || c.at < 0)
            refuse(`a command at ${c.at}: each command has its time (seconds from the start, 0 or more)`);
        if (c.verb === 'grip') {
            grips.push({ t: c.at, close: c.close === true });
            continue;
        }
        if (c.verb !== 'trajectory')
            refuse(`the ${c.verb} command at ${c.at} s is not a planned trajectory (the engine solves ${c.verb} as it runs): a robot program is written from trajectory and grip commands only`);
        if (!Array.isArray(c.waypoints) || !c.waypoints.length)
            refuse(`the trajectory at ${c.at} s has no waypoints`);
        // A later trajectory replaces what was left of the one before it.
        while (samples.length && samples.at(-1).t > c.at + 1e-9)
            samples.pop();
        let last = samples.at(-1)?.v ?? null;
        for (const w of [...c.waypoints].sort((a, b) => a.at - b.at)) {
            for (const name of Object.keys(w.targets ?? {}))
                if (!axes.includes(name))
                    refuse(`the trajectory at ${c.at} s names ${name}, which is not an axis of the controller (its axes: ${axes.join(', ')})`);
            const v = axes.map((name, i) => {
                const rad = w.targets?.[name];
                if (Number.isFinite(rad))
                    return jointValue(k.links[i], rad, { angle: k.angle });
                if (last)
                    return last[i];
                return refuse(`the first waypoint (at ${c.at + w.at} s) gives no value of ${name}: the program starts from every axis's value`);
            });
            samples.push({ t: c.at + w.at, v });
            last = v;
        }
    }
    if (!samples.length)
        refuse('the commands hold no trajectory: there is no motion to write');
    return { samples, grips };
}

/** Each sample held to the axes' ranges and rated speeds; the first breach is refused by name. */
function holdBounds(samples, ctl) {
    const fmt = x => (Math.round(x * 1000) / 1000).toString();
    for (const s of samples)
        ctl.limits.forEach((l, i) => {
            if (s.v[i] < l.min - 1e-9 || s.v[i] > l.max + 1e-9)
                refuse(`at ${fmt(s.t)} s axis ${l.label} (${l.name}) is at ${fmt(s.v[i])}°, outside its range ${l.min}° … ${l.max}°`);
        });
    for (let k = 1; k < samples.length; k++) {
        const a = samples[k - 1], b = samples[k], dt = b.t - a.t;
        ctl.limits.forEach((l, i) => {
            const d = Math.abs(b.v[i] - a.v[i]);
            if (d > 1e-9 && (dt <= 0 || d / dt > l.speed * (1 + 1e-6)))
                refuse(`from ${fmt(a.t)} s to ${fmt(b.t)} s axis ${l.label} (${l.name}) turns ${fmt(d)}° in ${fmt(dt)} s: ${dt > 0 ? `${fmt(d / dt)}°/s` : 'at once'}, over its rated ${l.speed}°/s`);
        });
    }
}

/** The samples with an exact sample at each time in `at` (interpolated), each marked a stop. */
function withStops(samples, at) {
    const out = samples.map(s => ({ ...s }));
    for (const t of at) {
        const k = out.findIndex(s => s.t >= t - 1e-9);
        if (k < 0) {
            out.at(-1).stop = true;
            continue;
        }
        if (Math.abs(out[k].t - t) < 1e-9 || k === 0) {
            out[k].stop = true;
            continue;
        }
        const a = out[k - 1], b = out[k], f = (t - a.t) / (b.t - a.t);
        out.splice(k, 0, { t, v: a.v.map((x, i) => x + (b.v[i] - x) * f), stop: true });
    }
    out[0].stop = true;
    out.at(-1).stop = true;
    return out;
}

/** The samples a program keeps: between two kept ones the rest stray at most `error(k, i, j)` ≤ 1 (Douglas–Peucker). */
function reduce(samples, error) {
    const keep = new Set([0, samples.length - 1]);
    samples.forEach((s, k) => { if (s.stop || s.keep)
        keep.add(k); });
    const fixed = [...keep].sort((a, b) => a - b), stack = [];
    for (let n = 1; n < fixed.length; n++)
        stack.push([fixed[n - 1], fixed[n]]);
    while (stack.length) {
        const [i, j] = stack.pop();
        let worst = -1, at = -1;
        for (let k = i + 1; k < j; k++) {
            const e = error(k, i, j);
            if (e > worst) {
                worst = e;
                at = k;
            }
        }
        if (worst > 1) {
            keep.add(at);
            stack.push([i, at], [at, j]);
        }
    }
    return [...keep].sort((a, b) => a - b).map(k => samples[k]);
}
const lerp = (a, b, f) => a.map((x, i) => x + (b[i] - x) * f);

/**
 * The program of a motion. `definition` the arm's (its controller channel), `commands` as a run records them (or
 * `plan`, a pick plan), `language` krl or rapid. Options: `name` (the program's), `motion` joint | linear,
 * `tolerance_deg` (0.05), `tolerance_mm` (0.2), `zone_mm` (1: RAPID z1, KRL $APO.CDIS), `approx_percent` (1: KRL
 * $APO.CPTP), `approach_percent` (10), `tool` { x, y, z, a, b, c, mass_kg?, cog_mm? } in the flange frame, `base`
 * { x, y, z, a, b, c } in the robot's base frame, `gripper` { output: n } (KRL) or { signal: name } (RAPID), `source`
 * (a line naming where the motion came from), `keep` (times, seconds: the samples there are always moves' targets, as a
 * track's waypoints are). → { language, files: { <name>: text }, program (the grammar's data), points (kept), summary }.
 */
export function robotProgram({ definition, commands = null, plan = null, language, where, options = {} }) {
    if (!LANGUAGES.includes(language))
        refuse(`a robot program is KRL or RAPID (language krl or rapid), not ${JSON.stringify(language)}`);
    const ctl = controllerOf(definition, { language, where });
    const { motion = 'joint', tolerance_deg = 0.05, tolerance_mm = 0.2, zone_mm = 1, approx_percent = 1, approach_percent = 10, tool = null, base = null, gripper = null, source = null } = options;
    if (!['joint', 'linear'].includes(motion))
        refuse(`motion is joint or linear, not ${JSON.stringify(motion)} (circular motion is read, not planned)`);
    const cmds = commands ?? (plan ? planAsCommands(plan, ctl.axes) : refuse('a robot program is written from a run\'s commands or a pick plan'));
    const { samples, grips } = samplesOf(cmds, ctl);
    holdBounds(samples, ctl);
    // The gripper's output is the cell's wiring: the caller's, else the one the unit tunes its channel to.
    const out = language === 'krl' ? gripper?.output ?? ctl.channel.gripper_output : gripper?.signal ?? ctl.channel.gripper_signal;
    if (grips.length && (language === 'krl' ? !(Number.isInteger(out) && out >= 1 && out <= 4096) : !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(out ?? '')))
        refuse(`the motion opens or closes the gripper ${grips.length} time(s), and no ${language === 'krl' ? 'gripper output is given (gripper.output: the $OUT number)' : 'gripper signal is given (gripper.signal: the digital output\'s name)'}`);
    const toolPose = frameOf(tool), basePose = frameOf(base);
    if (language === 'rapid' && tool && !(Number.isFinite(tool.mass_kg) && tool.mass_kg > 0))
        refuse('a RAPID tool states its load: give tool.mass_kg (and cog_mm), or no tool for tool0');
    // The grips land between samples; each one stops the arm where it is then.
    const grippedAt = grips.map(g => Math.min(Math.max(g.t, samples[0].t), samples.at(-1).t));
    const dense = withStops(samples, grippedAt);
    for (const t of options.keep ?? [])
        for (const s of dense)
            if (Math.abs(s.t - t) < 1e-6)
                s.keep = true;
    const poseAt = v => compose(inverse(basePose), compose(flangePose(ctl.channel, v), toolPose));
    const jointError = (k, i, j) => { const f = (dense[k].t - dense[i].t) / (dense[j].t - dense[i].t || 1); return Math.max(...lerp(dense[i].v, dense[j].v, f).map((x, n) => Math.abs(x - dense[k].v[n]))) / tolerance_deg; };
    let error = jointError;
    if (motion === 'linear') {
        const poses = dense.map(s => poseAt(s.v));
        error = (k, i, j) => {
            const f = (dense[k].t - dense[i].t) / (dense[j].t - dense[i].t || 1);
            return Math.hypot(...sub(lerp(poses[i].p, poses[j].p, f), poses[k].p)) / tolerance_mm;
        };
    }
    const kept = reduce(dense, error);
    const events = grips.map((g, n) => ({ t: grippedAt[n], close: g.close }));
    const name = programName(options.name ?? 'cagi_motion', language);
    const head = [
        `written by CommandAGI from ${source ?? 'a planned motion'}`,
        `robot: ${definition.name ?? where}; axes ${ctl.limits.map(l => l.label === l.name ? l.label : `${l.label}=${l.name}`).join(', ')}; ${kept.length} of ${dense.length} waypoints kept (within ${motion === 'linear' ? `${tolerance_mm} mm` : `${tolerance_deg} deg`})`,
        'verified: none. No controller has run this program: run it in the maker\'s simulator (KUKA.OfficeLite, RobotStudio) and at reduced speed first'
    ];
    const r = language === 'krl'
        ? krlProgram({ name, head, kept, events, ctl, motion, poseAt, zone_mm, approx_percent, approach_percent, tool, base, out })
        : rapidProgram({ name, head, kept, events, ctl, motion, poseAt, zone_mm, approach_percent, tool, base, out });
    return { language, ...r, points: kept, summary: { name, motion, waypoints: dense.length, kept: kept.length, grips: events.length, seconds: kept.at(-1).t - kept[0].t } };
}

/** A program's name in the language's rules: KRL 24 characters, RAPID 32; letters, digits and _. */
function programName(name, language) {
    const n = String(name).replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z]+/, '');
    if (!n)
        refuse(`${JSON.stringify(name)} has no letter to begin a program's name with`);
    return n.slice(0, language === 'krl' ? 24 : 32);
}

/** The timeline of moves and actions: [{ move: from → to sample } | { grip }] in order. */
function timeline(kept, events) {
    const out = [];
    let e = 0;
    const flush = t => { while (e < events.length && events[e].t <= t + 1e-9)
        out.push({ grip: events[e++] }); };
    flush(kept[0].t);
    for (let k = 1; k < kept.length; k++) {
        out.push({ from: kept[k - 1], to: kept[k], last: k === kept.length - 1 });
        flush(kept[k].t);
    }
    while (e < events.length)
        out.push({ grip: events[e++] });
    return out;
}
const still = (a, b) => a.v.every((x, i) => Math.abs(x - b.v[i]) < 1e-6);

function krlProgram({ name, head, kept, events, ctl, motion, poseAt, zone_mm, approx_percent, approach_percent, tool, base, out }) {
    const points = {}, steps = [{ op: 'call', name: 'BAS', args: ['#INITMOV', 0] }];
    const frame = f => f ? { type: 'FRAME', value: { X: f.x ?? 0, Y: f.y ?? 0, Z: f.z ?? 0, A: f.a ?? 0, B: f.b ?? 0, C: f.c ?? 0 } } : { system: '$NULLFRAME' };
    steps.push({ op: 'set', name: '$BASE', value: frame(base) }, { op: 'set', name: '$TOOL', value: frame(tool) });
    steps.push({ op: 'set', name: '$APO.CPTP', value: approx_percent }, { op: 'set', name: '$APO.CDIS', value: zone_mm });
    let n = 0, pct = null;
    const axisPoint = v => { const p = `XP${++n}`; points[p] = { type: 'E6AXIS', value: { ...Object.fromEntries(AXIS_NAMES.map((a, i) => [a, v[i]])), E1: 0, E2: 0, E3: 0, E4: 0, E5: 0, E6: 0 } }; return p; };
    const posPoint = v => {
        const pose = poseAt(v), abc = abcOf(pose.R), { S, T } = krlStatusTurn(ctl.channel, v), p = `XP${++n}`;
        points[p] = { type: 'E6POS', value: { X: pose.p[0], Y: pose.p[1], Z: pose.p[2], A: abc.a, B: abc.b, C: abc.c, S, T, E1: 0, E2: 0, E3: 0, E4: 0, E5: 0, E6: 0 } };
        return { p, S };
    };
    const setVel = p => { if (p !== pct) {
        for (let i = 1; i <= 6; i++)
            steps.push({ op: 'set', name: `$VEL_AXIS[${i}]`, value: p });
        pct = p;
    } };
    setVel(Math.max(1, Math.min(100, Math.round(approach_percent))));
    steps.push({ op: 'PTP', to: axisPoint(kept[0].v), approx: null });
    let lastS = motion === 'linear' ? krlStatusTurn(ctl.channel, kept[0].v).S : null;
    for (const item of timeline(kept, events)) {
        if (item.grip) {
            steps.push({ op: 'wait', sec: 0 }, { op: 'set', name: `$OUT[${out}]`, value: item.grip.close });
            continue;
        }
        const { from, to } = item, dt = to.t - from.t;
        if (still(from, to)) {
            steps.push({ op: 'wait', sec: dt });
            continue;
        }
        const approx = to.stop ? null : motion === 'linear' ? 'C_DIS' : 'C_PTP';
        if (motion === 'joint') {
            // The leading axis sets a PTP's time: the percent of its rated speed that covers its turn in dt.
            const need = Math.max(...ctl.limits.map((l, i) => Math.abs(to.v[i] - from.v[i]) / dt / l.speed)) * 100;
            setVel(Math.max(1, Math.min(100, Math.round(need))));
            steps.push({ op: 'PTP', to: axisPoint(to.v), approx });
            continue;
        }
        const a = poseAt(from.v), b = poseAt(to.v), { p, S } = posPoint(to.v);
        if (S !== lastS)
            refuse(`a LIN cannot change the arm's configuration: from ${from.t.toFixed(3)} s to ${to.t.toFixed(3)} s the Status goes from ${lastS} to ${S} (the arm passes a singularity); write this motion as joint motion`);
        lastS = S;
        steps.push({ op: 'set', name: '$VEL.CP', value: Math.max(1e-4, Math.hypot(...sub(b.p, a.p)) / 1000 / dt) });
        steps.push({ op: 'set', name: '$VEL.ORI1', value: Math.max(1, rotationAngle(a.R, b.R) / dt) });
        steps.push({ op: 'LIN', to: p, approx });
    }
    const program = { name, comments: head, points, steps };
    const { src, dat } = writeKrl(program);
    return { program, files: { [`${name}.src`]: src, [`${name}.dat`]: dat } };
}

function rapidProgram({ name, head, kept, events, ctl, motion, poseAt, zone_mm, approach_percent, tool, base, out }) {
    const zone = `z${zone_mm}`;
    if (!PREDEFINED_ZONES.includes(zone))
        refuse(`zone_mm ${zone_mm}: RAPID's predefined zones are ${PREDEFINED_ZONES.filter(z => z !== 'fine').map(z => z.slice(1)).join(', ')} mm`);
    const data = {}, steps = [], none = Array(6).fill(EXTERNAL_NONE), q = f => rapidQuaternion(abcMatrix(f));
    let toolName = 'tool0', wobjName = null, n = 0;
    if (tool) {
        toolName = 'cagi_tool';
        data[toolName] = { storage: 'PERS', type: 'tooldata', value: { robhold: true, tframe: { trans: [tool.x ?? 0, tool.y ?? 0, tool.z ?? 0], rot: q(tool) }, tload: { mass: tool.mass_kg, cog: tool.cog_mm ?? [0, 0, 0], aom: [1, 0, 0, 0], ix: 0, iy: 0, iz: 0 } } };
    }
    if (base) {
        wobjName = 'cagi_wobj';
        data[wobjName] = { storage: 'PERS', type: 'wobjdata', task: true, value: { robhold: false, ufprog: true, ufmec: '', uframe: { trans: [base.x ?? 0, base.y ?? 0, base.z ?? 0], rot: q(base) }, oframe: { trans: [0, 0, 0], rot: [1, 0, 0, 0] } } };
    }
    const joint = v => { const p = `cagi_j${++n}`; data[p] = { storage: 'CONST', type: 'jointtarget', value: { robax: [...v], extax: none } }; return p; };
    const rob = v => { const pose = poseAt(v), p = `cagi_p${++n}`; data[p] = { storage: 'CONST', type: 'robtarget', value: { trans: pose.p, rot: rapidQuaternion(pose.R), robconf: rapidConf(ctl.channel, v), extax: none } }; return p; };
    const approach = `v${[5, 10, 20, 30, 40, 50, 60, 80, 100, 150, 200].reduce((a, b) => Math.abs(b - approach_percent * 10) < Math.abs(a - approach_percent * 10) ? b : a)}`;
    steps.push({ op: 'ConfJ', on: true }, { op: 'ConfL', on: true });
    steps.push({ op: 'MoveAbsJ', to: joint(kept[0].v), speed: approach, zone: 'fine', tool: toolName });
    let lastX = motion === 'linear' ? rapidConf(ctl.channel, kept[0].v)[3] : null;
    for (const item of timeline(kept, events)) {
        if (item.grip) {
            steps.push({ op: 'SetDO', signal: out, value: item.grip.close ? 1 : 0 });
            continue;
        }
        const { from, to } = item, dt = to.t - from.t, z = to.stop ? 'fine' : zone;
        if (still(from, to)) {
            steps.push({ op: 'WaitTime', sec: dt });
            continue;
        }
        if (motion === 'joint') {
            steps.push({ op: 'MoveAbsJ', to: joint(to.v), speed: 'v1000', time: dt, zone: z, tool: toolName });
            continue;
        }
        const cfx = rapidConf(ctl.channel, to.v)[3];
        if (cfx !== lastX)
            refuse(`a MoveL cannot change the arm's configuration: from ${from.t.toFixed(3)} s to ${to.t.toFixed(3)} s cfx goes from ${lastX} to ${cfx} (the arm passes a singularity); write this motion as joint motion`);
        lastX = cfx;
        steps.push({ op: 'MoveL', to: rob(to.v), speed: 'v1000', time: dt, zone: z, tool: toolName, ...(wobjName ? { wobj: wobjName } : {}) });
    }
    const program = { module: name, comments: head, data, procs: [{ name: 'main', steps }] };
    return { program, files: { [`${name}.mod`]: writeRapid(program) } };
}

// ---------------------------------------------------------------------------------------------------------- reading back
/**
 * A program read back as a planned trajectory of the arm (the commands a run records: one trajectory in the chain's
 * radians and the gripper's grips). `program` is readKrl's or readRapid's data. Joint targets are read as they are
 * (KRL PTP to E6AXIS or AXIS points, partial ones from the axes before; RAPID MoveAbsJ). Times: RAPID's `\T`, else
 * KRL's $VEL_AXIS percent of the leading axis's rated speed, with no acceleration ramp (so a KRL program's times are
 * the least it takes). A Cartesian target (LIN, CIRC, MoveJ, MoveL, MoveC) is refused by name: reading it needs the
 * arm's inverse kinematics with its configuration, which is not done here.
 */
export function programTrajectory({ definition, language, program, where, gripper = null }) {
    const ctl = controllerOf(definition, { language, where }), k = ctl.channel.kinematics;
    gripper ??= { output: ctl.channel.gripper_output, signal: ctl.channel.gripper_signal };
    let t = 0, cur = null;
    const waypoints = [], grips = [];
    const push = v => { waypoints.push({ at: Math.round(t * 1e6) / 1e6, targets: Object.fromEntries(ctl.axes.map((n, i) => [n, jointAngle(k.links[i], v[i], { angle: k.angle })])) }); cur = v; };
    const moveTo = (v, seconds) => { if (cur)
        t += seconds; push(v); };
    // A wait holds the arm where it is: a waypoint at the wait's end at the same targets (before the first move, the
    // program's start is later).
    const hold = sec => { t += sec; if (cur && sec > 0)
        push(cur); };
    if (language === 'krl') {
        const vel = Array(6).fill(100);
        for (const s of program.steps) {
            if (s.op === 'PTP') {
                const target = typeof s.to === 'string' ? program.points[s.to] : s.to;
                const val = target.value, axisKeys = Object.keys(val).filter(x => AXIS_NAMES.includes(x));
                if (target.type && !['E6AXIS', 'AXIS'].includes(target.type) || !axisKeys.length)
                    refuse(`PTP ${typeof s.to === 'string' ? s.to : 'to a position'}: a Cartesian target needs the arm's inverse kinematics with its Status and Turn, which is not read here; joint targets (E6AXIS) are`);
                if (Object.keys(val).some(x => /^E\d$/.test(x) && val[x] !== 0))
                    refuse(`PTP ${typeof s.to === 'string' ? s.to : ''}: an external axis (E1 … E6) moves; the arm's chain has six axes`);
                if (!cur && axisKeys.length < 6)
                    refuse('the first PTP names every axis: where the arm starts is not in the program otherwise');
                const v = AXIS_NAMES.map((a, i) => val[a] ?? cur[i]);
                const sec = cur ? Math.max(...ctl.limits.map((l, i) => Math.abs(v[i] - cur[i]) / (l.speed * vel[i] / 100))) : 0;
                moveTo(v, sec);
            }
            else if (s.op === 'LIN' || s.op === 'CIRC')
                refuse(`${s.op}: a Cartesian motion needs the arm's inverse kinematics, which is not read here; joint motion (PTP to E6AXIS) is`);
            else if (s.op === 'set' && /^\$VEL_AXIS\[(\d)\]$/.test(s.name))
                vel[Number(/\d/.exec(s.name)[0]) - 1] = s.value;
            else if (s.op === 'set' && /^\$OUT\[\d+\]$/.test(s.name) && Number(/\d+/.exec(s.name)[0]) === gripper?.output)
                grips.push({ at: Math.round(t * 1e6) / 1e6, verb: 'grip', close: s.value });
            else if (s.op === 'wait')
                hold(s.sec);
        }
    }
    else {
        const main = program.procs.find(p => p.name === 'main') ?? program.procs[0];
        if (!main)
            refuse(`module ${program.module} has no routine`);
        for (const s of main.steps) {
            if (s.op === 'MoveAbsJ') {
                const target = typeof s.to === 'string' ? program.data[s.to]?.value : s.to;
                if (!target?.robax)
                    refuse(`MoveAbsJ ${s.to}: no jointtarget of that name in the module`);
                if (target.extax.some(x => x !== EXTERNAL_NONE && x !== 0))
                    refuse(`MoveAbsJ ${s.to}: an external axis moves; the arm's chain has six axes`);
                const v = target.robax, sec = s.time ?? (cur ? Math.max(...ctl.limits.map((l, i) => Math.abs(v[i] - cur[i]) / l.speed)) : 0);
                moveTo(v, sec);
            }
            else if (['MoveJ', 'MoveL', 'MoveC'].includes(s.op))
                refuse(`${s.op}: a robtarget needs the arm's inverse kinematics with its confdata, which is not read here; MoveAbsJ to a jointtarget is`);
            else if (s.op === 'SetDO' && s.signal === gripper?.signal)
                grips.push({ at: Math.round(t * 1e6) / 1e6, verb: 'grip', close: s.value === 1 });
            else if (s.op === 'WaitTime')
                hold(s.sec);
        }
    }
    if (!waypoints.length)
        refuse('the program moves the arm to no joint target');
    return [{ at: 0, verb: 'trajectory', waypoints }, ...grips];
}

// ---------------------------------------------------------------------------------------------------------- tracks
/**
 * A track of the arm's joint targets (the engine's `track { robot, path }`, or a 3D document's state's track of a robot)
 * written as the program: its curve (trajectories.js smoothAt, the one the engine drives) sampled every `every`
 * seconds into moves, each of the track's waypoints kept as a move's target, the time of each move kept (RAPID `\T`,
 * KRL's $VEL_AXIS), and every refusal of robotProgram (an axis out of range or over its rated speed, a linear move
 * through a singularity). The program starts at the first waypoint: where the arm is before is not in the track.
 */
export function trackProgram({ definition, track, language, where, every = 1 / 60, options = {} }) {
    const commands = trajectoryOfTrack(track, { every });
    return robotProgram({ definition, commands, language, where, options: { source: `track ${track.id ?? ''}`.trim(), ...options, keep: track.path.map(w => w.at) } });
}

/**
 * A program read back as the engine's track of the arm (programTrajectory, then trajectories.js trackOfTrajectory):
 * → { track: { verb: 'track', id, robot, path }, grips }. `delay` (seconds) is the arm's way to the first target.
 */
export function programTrack({ definition, language, program, where, gripper = null, id = 'program', robot, delay = 0 }) {
    return trackOfTrajectory(programTrajectory({ definition, language, program, where, gripper }), { id, robot, delay });
}
