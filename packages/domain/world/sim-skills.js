/**
 * THE G1'S SKILLS EXECUTOR (docs/engineering.md § factory tasks, the program-step contract): a policy of the scene
 * (`kind: "skills"`, `agent:policy-<id>`) that runs a program compilePlan wrote (g1-skills.js) through the robot's own
 * interfaces, as a program on the robot would: each hand's goal through damped least squares of its arm chain
 * (g1-body.js), sent on the arm SDK at weight 1 with the torque that holds the arm and what it carries; the fingers
 * through Dex3-1 HandCmds with a guarded close; walks and turns through the loco service (velocities, so a turn is
 * steps of the feet); the robot stands in BalanceStand (its feet planted) while it works. It moves nothing itself:
 * every command goes through the run's command path with its principal, before the engine has it, and what is held is
 * held by the fingers' and palms' contacts.
 *
 *   scene.policies: [{ id, kind: "skills", unit, program, hz?, observation? }]
 *
 * A step of the program (`program.steps[]`, g1-skills.js compilePlan) holds:
 *   id, dur                         its name and its shortest time (s)
 *   right | left: {                 a hand's goal this step, reached on a minimum-jerk path from where the hand is
 *     to: { at_mm } | { body, at_mm } | { put, at_mm } | { by_mm } | { home: true }
 *                                   a world point (mm); a point of a body's frame where the body is when the step
 *                                   starts; where the held part's centre goes (the hand moves by what takes it there);
 *                                   a move from where the hand is; the arm to its rest
 *     axes: { x, y } | 'free'       the hand's link axes (fingers along x; y to the palm side), kept until changed
 *     point_mm                      which point of the hand goes to the goal (mm, the wrist yaw link's frame)
 *     open, close                   the finger shapes grip 0 and grip 1 take (joint → rad)
 *     press: { body, n, max_n }     the hand stops advancing once it presses the body with n newtons
 *     with_root: true               the arm keeps its joints: the hand rides with the robot (a walk, a turn)
 *     level: true                   a two-palm put turns both hands about the line between the palms until the part
 *                                   is level }
 *   grip: { <side>: 0 | 1 }         open, or a guarded close (the first digits to touch held under 1 N until the
 *                                   others touch, then the grip's torque ramps; the step waits for the ramp)
 *   lever_nm: { <side>: N m }       the torque the part's weight puts on that hand's grip about it (a bar held by its
 *                                   end): the digits press in further by it (`squeezeOf`)
 *   walk: { to_mm, turn_deg }       the robot's place moved in its heading's frame and its heading turned; with at_mm
 *         | { at_mm, heading_deg }   and heading_deg, the place and heading on the floor's axes (the plan's, so a walk's
 *                                   error does not carry into the next)
 *   heading_deg                     a turn on the spot to the heading where the last walk ended, plus this
 *   holds: [{ hand, body }]         what each hand holds through the step: a part that leaves the hand is reached for
 *                                   again from the last reach of it (at most program.regrasp_max times)
 *   until: { machine, state } | { machine, signal, eq } | { clear: zone, ahead_s? } | { mover } | { robot, step },
 *          wait_s                   at the step's end, until it holds (at most wait_s more; then a `timeout` event)
 *   goto: { to, if?: { machine, signal, eq } }   at the step's end, go on at step `to` (when `if` holds)
 * and the program's `pause_when` (a condition as `until` takes): while it fails the program's clock stops and every
 * goal holds where its path is (a monitored stop), recorded as `paused` and `resumed` events.
 *
 * What a policy reads of the station beside the robot comes in its input's sensors, from the run's station model
 * (factory-station.js): `{ robot: <machine>, channel: "machine", values: { state, signals } }`, `{ robot: <mover>,
 * channel: "mover", values: { held } }`, `{ robot: <zone>, channel: "zone", values: { clear_s } }` and each other robot's
 * `{ robot: <unit>, channel: "program", values: { i, step } }`.
 *
 * It evaluates with the simulation's truth (`observation: "ground-truth"`, recorded in the run's settings): the pelvis's
 * pose and the parts' poses are what a perception system would report.
 *
 * Pure: no DOM, no network, no engine.
 */
import { g1Model, lowCmdOf, UPPER_MOTORS, DEX3_JOINTS, dex3Joint } from './g1.js';
import { bodyModel, fk, handFrame, reachArm, gravityTorques, armJoints, rotv, qinv } from './g1-body.js';
import { boxOf, massCentreMm } from './g1-skills.js';
import { bodyPose } from './sim.js';

const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const norm = a => Math.hypot(a[0], a[1], a[2]);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const minjerk = s => { const x = Math.min(1, Math.max(0, s)); return x * x * x * (10 - 15 * x + 6 * x * x); };
const yawOf = q => { const f = rotv(q, [1, 0, 0]); return Math.atan2(f[1], f[0]); };
/** A rotation's turn about the vertical alone (a quaternion). */
const headingOf = q => { const a = yawOf(q) / 2; return [0, 0, Math.sin(a), Math.cos(a)]; };
const SIDES = ['right', 'left'];
const unit = a => { const n = norm(a) || 1; return scale(a, 1 / n); };
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** A vector turned by a turn `w` (axis × angle, rad): Rodrigues' formula. */
function turnBy(w, v) {
    const th = norm(w);
    if (th < 1e-12)
        return v;
    const k = scale(w, 1 / th), c = Math.cos(th), sn = Math.sin(th);
    return add(add(scale(v, c), scale(cross(k, v), sn)), scale(k, dot3(k, v) * (1 - c)));
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Where a point is in a hand's frame ({ p, x, y }, handFrame): a held part's place in the hand, whichever way the robot turns. */
const inHand = (f, p) => { const d = sub(p, f.p); return [dot(d, f.x), dot(d, f.y), dot(d, cross(f.x, f.y))]; };
const mm = v => Math.round(v * 1000);
/**
 * A walk's arrival: where the plan stands the pelvis (`to`, `yaw`) and where it stands, and the error in the plan's
 * heading (along it, across it; mm) and in its heading (deg).
 */
function arrival(walk, pelvis, yaw) {
    const dx = pelvis.p[0] - walk.to[0], dy = pelvis.p[1] - walk.to[1], c = Math.cos(walk.yaw), s = Math.sin(walk.yaw);
    return { to_mm: walk.to.map(mm), at_mm: [mm(pelvis.p[0]), mm(pelvis.p[1])], along_mm: mm(c * dx + s * dy), across_mm: mm(-s * dx + c * dy),
        err_mm: mm(Math.hypot(dx, dy)), err_deg: Math.round(wrap(yaw - walk.yaw) * 1800 / Math.PI) / 10,
        ...(walk.stop ? { settle_mm: mm(Math.hypot(pelvis.p[0] - walk.stop[0], pelvis.p[1] - walk.stop[1])) } : {}) };
}
/** How far the pelvis and the feet moved while it stood and worked, from where its last walk planted it (mm). */
function drift(stood, now, U) {
    const p = now.pelvis.p, feet = ['left', 'right'].map((sd, k) => { const f = now.poses.get(`${U}-${sd}-ankle-roll-link`)?.p ?? stood.feet[k]; return mm(Math.hypot(f[0] - stood.feet[k][0], f[1] - stood.feet[k][1])); });
    return { pelvis_mm: mm(Math.hypot(p[0] - stood.at[0], p[1] - stood.at[1])), feet_mm: feet, turn_deg: Math.round(wrap(yawOf(now.pelvis.q) - stood.yaw) * 1800 / Math.PI) / 10 };
}
/** A hand's axes a share `u` of the way from `a` to `b` (each { x, y }; y kept square to x). */
function turnAxes(a, b, u) {
    if (!a || u >= 1)
        return b;
    const x = b.x ? unit(add(scale(a.x, 1 - u), scale(b.x, u))) : null;
    let y = b.y ? unit(add(scale(a.y, 1 - u), scale(b.y, u))) : null;
    if (x && y)
        y = unit(cross(cross(x, y), x));
    return { ...(x ? { x } : {}), ...(y ? { y } : {}) };
}

/**
 * The executor's numbers. Arm gains (kp, kd) by joint of the chain; the hand's speed limit along a path is
 * the program's; `grasp`: the finger gains while a close comes to the part (`seek`), the force a first digit is held
 * under (`guard_n`), the grip's gains once both have touched (ramped over `ramp_s`); `lost_m`: how far a held part may
 * move in the hand before it is lost; `walk`: the place's gains and limits and when it is there; `track`: how fast the
 * hand's goal is corrected for what the arm's servo leaves (1/s, at most `track_max` m).
 */
export const EXECUTOR = Object.freeze({
    arm_kp: [80, 80, 60, 60, 30, 20, 20], arm_kd: [3, 3, 2, 2, 1, 0.8, 0.8],
    grasp: { seek_kp: 2.5, seek_kd: 0.05, soft_kp: 0.3, soft_s: 0.4, let_go_wait_s: 1.5, guard_n: 1, touch_n: 0.3, grip_kp: 12.0, grip_kd: 0.08, let_go_s: 1.0, ramp_s: 0.4, close_s: 1.2, max_wait_s: 2.5, squeeze_rad: 0.1, squeeze_per_kg: 0.08, squeeze_max_rad: 0.15, squeeze_walk_rad: 0.05, squeeze_per_nm: 0.2, light_kg: 0.4, follow_rad_s: 0.5 },
    lost_m: 0.06, regrasp_max: 2,
    walk: { k: 0.8, k_yaw: 1.0, v: 0.25, v_min: 0.2, w: 0.35, w_min: 0.2, every_s: 0.2, at_m: 0.04, at_rad: 0.08, again_m: 0.12, again_rad: 0.15, stop_s: 0.3, stop_avg_s: 0.5, settle_s: 0.8, still: 0.05, feet_m: 0.004, max_s: 30 },
    track: 1.5, track_max: 0.05, arrive_m: 0.004, arrive_s: 1.5, guard_hold_s: 0.4, rate: 2.5, resolve_m: 0.02, resolve_rad: 0.2, upright: 2.0, upright_max: 0.7, upright_pitch: 0,
    squeeze: { k: 0.0015, max_m: 0.09 },
    set: { down_m: 0.004, still: 0.02, level_rad: 0.035, rate: 0.04, press_m: 0.025 },
});
export const SKILLS_POLICY_FIELDS = Object.freeze(['id', 'kind', 'unit', 'program', 'hz', 'lookahead', 'observation']);

/** Problems of a skills policy's spec. */
export function skillsProblems(p, { units }) {
    const out = [];
    for (const k of Object.keys(p))
        if (!SKILLS_POLICY_FIELDS.includes(k))
            out.push(`policy ${p.id}: unknown field ${k}`);
    if (!units.has(p.unit))
        out.push(`policy ${p.id}: unit ${p.unit} is no robot of bodies of this scene`);
    // No program: it waits for one (a floor hands it a `program` goal, sim-policies.js).
    if (p.program !== undefined && programProblem(p.program))
        out.push(`policy ${p.id}: ${programProblem(p.program)}`);
    if (p.observation !== undefined && p.observation !== 'ground-truth')
        out.push(`policy ${p.id}: observation is ground-truth (the parts' poses as a perception system reports them)`);
    if (p.hz !== undefined && !(Number.isFinite(p.hz) && p.hz > 0 && p.hz <= 120))
        out.push(`policy ${p.id}: hz is 1 to 120`);
    return out;
}

/** Where a body is in a frame ({ p, q }), from the layout. */
function poseIn(layout, frame, id) {
    return bodyPose(layout, frame, id);
}

/** What is wrong with a program of steps (null when nothing): its steps are compilePlan's `{ id, dur, … }`. */
export function programProblem(program) {
    return program && Array.isArray(program.steps) && program.steps.length && program.steps.every(s => s && typeof s.id === 'string' && Number.isFinite(s.dur)) ? null : 'program is a program of steps ({ id, dur, … }: g1-skills.js compilePlan)';
}
/** A skills executor, ready to act (sim-policies.js createPolicy). */
export function skills(spec, ctx) {
    const U = spec.unit, entry = (ctx.scene.robots ?? []).find(r => r.id === U);
    const definition = ctx.definitions?.[U] ?? (entry && ctx.devices?.[entry.device]);
    if (!definition)
        throw Error(`policy ${spec.id}: no definition of ${U} was given`);
    const P = spec.program, steps = P.steps, layout = ctx.layout, X = EXECUTOR;
    const model = g1Model(definition, U), body = bodyModel(ctx.scene, definition, U), by = `agent:policy-${spec.id}`;
    const ids = new Map(steps.map((s, i) => [s.id, i]));
    const limits = Object.fromEntries([...model.joints.values()].map(j => [j.constraint, [j.min - j.home, j.max - j.home]]));
    const homeOf = name => model.joints.get(name).home;
    const chain = side => armJoints(side).map(n => model.joints.get(n).constraint);
    const hands = P.hands ?? {};
    // the arm's rest for its solves (joint angles): forward and a little out, the elbow bent, the wrist straight
    const REST = { shoulder_pitch: -0.4, shoulder_roll: -0.3, shoulder_yaw: 0, elbow: 0.4, wrist_roll: 0, wrist_pitch: 0, wrist_yaw: 0 };
    const restOf = side => Object.fromEntries(Object.entries(REST).map(([k, v]) => { const n = `${side}_${k}_joint`, j = model.joints.get(n), mirrored = side === 'left' && /roll|yaw/.test(k) ? -v : v; return [j.constraint, mirrored - j.home]; }));
    const massOf = id => (ctx.scene.bodies ?? []).find(b => b.id === id)?.mass ?? 0;
    const centres = new Map();
    /** Where a part's mass centre is (world): its pieces' centres weighed by their volumes, from its pose. */
    const centreOf = (id, pose) => {
        if (!centres.has(id)) {
            const b = (ctx.scene.bodies ?? []).find(x => x.id === id);
            centres.set(id, b ? massCentreMm(b).map(v => v / 1000) : [0, 0, 0]);
        }
        return add(pose.p, rotv(pose.q, centres.get(id)));
    };
    /**
     * What the hands hold, as the loco service's payload (g1.js locoProblem): a part both hands hold, each hand's half of
     * its mass at its mass centre in the hand's frame, where it sits as the hold begins; null when they hold none. With
     * it the four two-hand carries pass 22 of their 48 trials at seeds 1 to 12, against 7 (line-replenishment 11 from 2,
     * tote-handling 8 from 5, bimanual-handling 3 from 0). A part one hand holds is left out: held out at the side and
     * weighed in, it rolled the lean sideways, delivery's walks ended 54 to 114 mm off their stand and its hip met the
     * dock shelf (1 of 12 seeds from 12; docs/verification.md 2026-11-22).
     */
    const payloadOf = now => {
        const out = {};
        for (const sd of SIDES) {
            const part = H[sd].held?.body;
            if (!part || SIDES.filter(x => H[x].held?.body === part).length < 2)
                continue;
            const f = handFrame(body, now.poses, sd), d = sub(centreOf(part, poseIn(layout, now.layoutFrame, part)), f.p);
            out[sd] = { mass_kg: Math.round(massOf(part) / SIDES.filter(x => H[x].held?.body === part).length * 1000) / 1000, at_mm: [dot(d, f.x), dot(d, f.y), dot(d, f.z)].map(mm) };
        }
        return Object.keys(out).length ? out : null;
    };
    const boxes = new Map();
    /**
     * How far a part leans from upright, as a turn (axis × angle, rad): the turn that brings its face nearest to level
     * back to level.
     */
    const tiltOf = (id, q) => {
        let best = null;
        for (const a of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
            const w = rotv(q, a), v = w[2] < 0 ? scale(w, -1) : w;
            if (!best || v[2] > best[2])
                best = v;
        }
        const ax = cross(best, [0, 0, 1]), sn = norm(ax), ang = Math.atan2(sn, best[2]);
        return sn < 1e-9 ? [0, 0, 0] : scale(ax, ang / sn);
    };
    /**
     * Where a part's centre comes to rest across (x, y) when it is set down as it is held now: a part that turned in the
     * hand lands on the lowest corner of the face that faces down, and falls flat about it (a fixture held 20 degrees
     * over, set down with its centre on its mark, stood 16 mm off it once the fingers let go). A put steers by this.
     */
    const landsAt = (id, pose) => {
        if (!boxes.has(id)) {
            const b = (ctx.scene.bodies ?? []).find(x => x.id === id);
            boxes.set(id, b?.shape ? boxOf({ ...b, at: [0, 0, 0], rot: undefined }) : null);
        }
        const bx = boxes.get(id);
        if (!bx)
            return pose.p;
        const R = v => rotv(pose.q, v), centre = add(pose.p, R(bx.at)), h = bx.half;
        let k = 2, sg = -1, lowest = Infinity;
        for (const i of [0, 1, 2])
            for (const s of [-1, 1]) {
                const n = R(i === 0 ? [s, 0, 0] : i === 1 ? [0, s, 0] : [0, 0, s]);
                if (n[2] < lowest) {
                    lowest = n[2];
                    k = i;
                    sg = s;
                }
            }
        const [a, b] = [0, 1, 2].filter(i => i !== k), local = [0, 0, 0];
        local[k] = sg * h[k];
        const face = add(centre, R(local));
        let low = null;
        for (const u of [-1, 1])
            for (const w of [-1, 1]) {
                const c = [...local];
                c[a] = u * h[a];
                c[b] = w * h[b];
                const p = add(centre, R(c));
                if (!low || p[2] < low[2])
                    low = p;
            }
        // its height: the face's half height over the corner it lands on
        const d = sub(face, low), across = Math.hypot(d[0], d[1]), L = norm(d), z = low[2] + h[k];
        if (across < 1e-6)
            return [face[0], face[1], z];
        return [low[0] + d[0] / across * L, low[1] + d[1] / across * L, z];
    };
    // each hand: its point, its axes, its shapes and grip, its arm's commanded angles, its path this step
    const H = Object.fromEntries(SIDES.map(s => [s, { point_mm: hands[s]?.point_mm ?? [0, 0, 0], axes: null, open: hands[s]?.open ?? {}, close: hands[s]?.close ?? {}, grip: 0,
        guard_n: hands[s]?.guard_n ?? 15, q: null, path: null, corr: [0, 0, 0], grasp: null, sentHand: null, held: null }]));
    const S = { i: -1, start: 0, events: [], regrasps: {}, done: false, walk: null, stood: null, standYaw: null, waitFrom: null, sentArm: null, lastLoco: -Infinity, started: false, timeouts: 0, holding: '', payload: null };
    const event = (t, e) => S.events.push({ t: Math.round(t * 1000) / 1000, step: steps[S.i]?.id ?? null, ...e });

    const angles0 = sensors => {
        const act = sensors.find(s => s.robot === U && s.channel === 'actuators')?.values ?? {};
        return Object.fromEntries(Object.entries(act).map(([k, v]) => [k, v.q]));
    };
    const contactOf = (sensors, side) => {
        const c = sensors.find(s => s.robot === U && s.channel === 'contacts')?.values ?? {};
        const tip = k => c[`${U}-${side}-hand-${k}-link`] ?? 0;
        return { palm: c[`${U}-${side}-wrist-yaw-link`] ?? 0, thumb: tip('thumb-2'), fingers: Math.max(tip('index-1'), tip('middle-1')), total: (c[`${U}-${side}-wrist-yaw-link`] ?? 0) + tip('thumb-2') + tip('index-1') + tip('middle-1') };
    };
    const station = (sensors, robot, channel) => sensors.find(s => s.robot === robot && s.channel === channel)?.values ?? null;
    const holdsCond = (u, sensors) => {
        if (u.clear !== undefined)
            return (station(sensors, u.clear, 'zone')?.clear_s ?? 0) >= (u.ahead_s ?? 0);
        if (u.mover !== undefined)
            return !!station(sensors, u.mover, 'mover')?.held;
        if (u.robot !== undefined) {
            const p = station(sensors, u.robot, 'program');
            return !!p && p.reached?.some(id => id === u.step || id.endsWith(u.step));
        }
        const m = station(sensors, u.machine, 'machine');
        if (!m)
            return false;
        if (u.state !== undefined)
            return (Array.isArray(u.state) ? u.state : [u.state]).includes(m.state);
        return m.signals?.[u.signal] === (u.eq ?? true);
    };
    const reached = [];
    /**
     * Where a held part is from what holds it: in its hand's frame, or, held by both hands, from their middle in the
     * frame of the line between them (a palm that rolls a little on the part turns its own frame, and 120 mm out from
     * the palm that turn read as a part lost)
     */
    const whereHeld = (side, holds, part, poses, p) => {
        const f = handFrame(body, poses, side, H[side].point_mm);
        if (!(holds ?? []).some(x => x.body === part && x.hand !== side))
            return inHand(f, p);
        const o = SIDES.find(x => x !== side), g = handFrame(body, poses, o, H[o].point_mm), r = side === 'right' ? f.p : g.p, l = side === 'right' ? g.p : f.p;
        const x = unit([l[0] - r[0], l[1] - r[1], 0]), y = [-x[1], x[0], 0], d = sub(p, scale(add(r, l), 0.5));
        return [dot(d, x), dot(d, y), d[2]];
    };
    /** Toward the other hand (world, level): the way a palm of a two-palm hold presses. */
    const inwardOf = (side, poses) => {
        const a = handFrame(body, poses, side, H[side].point_mm).p, o = SIDES.find(x => x !== side), b = handFrame(body, poses, o, H[o].point_mm).p;
        return unit([b[0] - a[0], b[1] - a[1], 0]);
    };
    /** How far the hand's commanded place is in past where it is, toward the other hand (m): what its servo presses with. */
    const pressDepth = (side, now) => {
        const f = handFrame(body, now.poses, side, H[side].point_mm).p;
        const c = handFrame(body, fk(body, { p: now.pelvis.p, q: now.pelvis.q }, { ...now.angles, ...H[side].q }), side, H[side].point_mm).p;
        const n = inwardOf(side, now.poses);
        return (c[0] - f[0]) * n[0] + (c[1] - f[1]) * n[1];
    };

    /** A hand's goal for this step, as a world point (and the path from where the hand is). */
    const beginHand = (side, g, now, s) => {
        const h = H[side], { poses, layoutFrame } = now, lastAxes = h.axes;
        // a two-palm hold goes on through the step: the depth the palm presses in (from its arm's commanded pose, so a
        // walk's joints carry it) is where its squeeze starts
        const holding = g.press && (s.holds ?? []).some(x => x.hand === side && x.body === g.press.body), still = holding && h.squeeze?.body === g.press.body;
        // and its hand turns from the axes the last step gave it, not from where the press turned the hand: a palm pressed
        // at 25 N sits 10 to 15 degrees off its goal, and a path started there asked the wrist for that turn again, the
        // press rose to 110 N, the squeeze let go, and a tote set over the conveyor slid out of one palm (2026-11-21)
        const axesFrom = f => still && lastAxes ? lastAxes : { x: f.x, y: f.y };
        if (still) { /* the squeeze goes on as it was */ }
        else {
            h.squeeze = holding ? { body: g.press.body, m: Math.max(0, pressDepth(side, now)) } : null;
            h.level = null;
        }
        h.levels = !!g.level;
        if (g.point_mm)
            h.point_mm = g.point_mm;
        if (g.open) {
            h.open = g.open;
            h.letGo = null;
        }
        if (g.close)
            h.close = g.close;
        if (g.axes === 'free')
            h.axes = null;
        else if (g.axes)
            h.axes = { x: g.axes.x, y: g.axes.y };
        const f = handFrame(body, poses, side, h.point_mm);
        h.press = g.press ?? null;
        h.frozen = 0;
        // what the last path's correction held (a put pressed onto its place, a press) is not this path's; a two-palm
        // hold's is (it holds the part up: dropped, the hands sagged 20 mm and the part swung out of them)
        if (!still && (h.path?.kind === 'put' || h.press || contactOf(now.sensors, side).total > 1))
            h.corr = [0, 0, 0];
        // a two-palm hold through a walk or a turn: each hand rides where it is from the root (turned with its heading), its
        // squeeze going on (with the joints kept, a palm that the steps shook off the part stayed off it)
        if (g.with_root && h.squeeze) {
            // in the root's heading only: the walking policy pitches the root 10 to 15 degrees, and a hold that pitched
            // with it set the part 60 mm lower, on what it passed over
            const qi = headingOf(qinv(now.pelvis.q));
            h.path = { kind: 'ride', rel: rotv(qi, sub(h.want ?? f.p, now.pelvis.p)), axesRel: h.axes ? { x: rotv(qi, h.axes.x), y: rotv(qi, h.axes.y) } : null };
            return;
        }
        // a move of nothing (a close, a let-go, a give's hold): the arm keeps the joints it was given, so nothing that
        // loaded the hand (a part pressed onto its place) moves it as it lets go
        if (g.with_root || (g.to?.by_mm && g.to.by_mm.every(v => v === 0) && !g.press)) {
            // after a put, the hand held where it is, as it is turned, its sag taken out as the arm unloads (held by its
            // joints, a hand that let go of a driver sank 25 mm onto its top and pushed it over)
            if (h.path?.kind === 'put' && !g.with_root) {
                h.axes = { x: f.x, y: f.y };
                h.corr = [0, 0, 0];
                h.path = { kind: 'point', from: f.p, to: f.p, axesFrom: { x: f.x, y: f.y } };
                return;
            }
            h.path = { kind: 'joints', from: { ...h.q }, to: { ...h.q } };
            return;
        }
        const to = g.to ?? {};
        if (to.home) {
            // home: the arm hanging by the side as the robot is drawn (g1-skills.js STANCE_PAD); the hand to where that
            // puts it, on a straight path (a sweep of the joints swept the hand
            // through what stood beside it), the arm drawn to its rest on the way, then the joints to it
            const home = Object.fromEntries(armJoints(side).map(n => [model.joints.get(n).constraint, 0]));
            const at = handFrame(body, fk(body, poses.get(body.root), { ...now.angles, ...home }), side, h.point_mm).p;
            h.axes = null;
            h.path = { kind: 'point', from: f.p, to: at, axesFrom: { x: f.x, y: f.y }, home };
            return;
        }
        let goal;
        if (to.at_mm && to.body === undefined && to.put === undefined)
            goal = scale(to.at_mm, 1 / 1000);
        else if (to.body !== undefined) {
            const b = poseIn(layout, layoutFrame, to.body);
            goal = add(b.p, rotv(b.q, scale(to.at_mm ?? [0, 0, 0], 1 / 1000)));
        }
        else if (to.put !== undefined) {
            // a put moves the part's own centre on its path: each tick the hand goes where the part's place on the path
            // is, less where the part sits from the hand now (a part that shifts in the hand is still put on its place)
            const b = poseIn(layout, layoutFrame, to.put);
            h.set = null;
            h.path = { kind: 'put', part: to.put, from: b.p, to: scale(to.at_mm, 1 / 1000), hand: still && h.want ? h.want : f.p, axesFrom: axesFrom(f) };
            return;
        }
        else if (to.by_mm)
            goal = add(f.p, scale(to.by_mm, 1 / 1000));
        else
            goal = f.p;
        // a hold that goes on starts its path where the last one's goal was (from where the hand is, the arm's sag under
        // the part was taken twice)
        const from = still && h.want ? h.want : f.p;
        if (to.by_mm && still && h.want)
            goal = add(from, scale(to.by_mm, 1 / 1000));
        h.path = { kind: 'point', from, to: goal, axesFrom: axesFrom(f) };
        swingIfStuck(side, h, now);
    };
    /**
     * A hand's straight path that the arm cannot follow (tracked from where the arm is, its solve stops at a joint's
     * end: a right hand brought across the body over a presetter pinned its shoulder's roll 290 mm short of the goal)
     * becomes a swing of the joints to the goal solved from the arm's rest, when that reaches it.
     */
    const swingIfStuck = (side, h, now) => {
        const p = h.path, rest = restOf(side), root = { p: now.pelvis.p, q: now.pelvis.q };
        let q = { ...now.angles, ...h.q }, r = null;
        for (let k = 1; k <= 8; k++) {
            const u = k / 8, goal = { p: add(p.from, scale(sub(p.to, p.from), u)), point_mm: h.point_mm, ...(h.axes ? { axes: turnAxes(p.axesFrom, h.axes, u) } : {}) };
            r = reachArm(body, fk(body, root, q), q, side, goal, { limits, iterations: 25, rest });
            q = { ...q, ...r.angles };
        }
        if (r.err_m <= X.resolve_m && r.err_rad <= X.resolve_rad)
            return;
        const q0 = { ...now.angles, ...rest };
        const r2 = reachArm(body, fk(body, root, q0), q0, side, { p: p.to, point_mm: h.point_mm, ...(h.axes ? { axes: h.axes } : {}) }, { limits, iterations: 120, rest });
        if (r2.err_m <= X.resolve_m && r2.err_rad <= X.resolve_rad)
            h.path = { kind: 'joints', from: { ...h.q }, to: r2.angles, swing: true };
    };

    /** The step's begin: each hand's path, its grip, its walk. */
    const begin = (t, now, sensors) => {
        const s = steps[S.i];
        S.start = t;
        S.waitFrom = null;
        reached.push(s.id);
        event(t, { event: 'step' });
        for (const side of SIDES) {
            if (s[side])
                beginHand(side, s[side], now, s);
            else {
                H[side].squeeze = null;
                if (H[side].path?.kind !== 'joints' || H[side].path.done)
                    H[side].path = { kind: 'joints', from: { ...H[side].q }, to: { ...H[side].q } };
            }
        }
        for (const [side, g] of Object.entries(s.grip ?? {})) {
            const h = H[side];
            // a let-go of a grip: the thumb swings back first while the fingers hold (fingers that let go first left the
            // thumb pressing alone, and it pushed the part 10 mm along the bench), then the fingers open
            if (!g && h.grip && h.grasp?.phase === 'grip')
                h.letGo = { t, close: { ...h.close, ...h.grasp.q } };
            else if (g)
                h.letGo = null;
            h.grip = g;
            h.rot = null;
            h.grasp = g ? { phase: 'seek', since: t, frozen: {}, ramp: 0 } : null;
            if (!g)
                h.held = null;
        }
        if ((s.walk || s.heading_deg !== undefined) && S.stood) {
            event(t, { event: 'left', ...drift(S.stood, now, U) });
            S.stood = null;
        }
        if (s.walk || s.heading_deg !== undefined) {
            const pel = now.pelvis, yaw = yawOf(pel.q);
            S.standYaw ??= yaw;
            if (s.walk?.at_mm) {
                // where the plan has the robot stand, on the floor's axes: a walk's error does not carry into the next
                S.walk = { to: s.walk.at_mm.map(v => v / 1000), yaw: wrap((s.walk.heading_deg ?? 0) * Math.PI / 180), done: null };
                S.standYaw = S.walk.yaw;
            }
            else if (s.walk) {
                const base = S.standYaw, d = s.walk.to_mm.map(v => v / 1000);
                const to = [pel.p[0] + Math.cos(base) * d[0] - Math.sin(base) * d[1], pel.p[1] + Math.sin(base) * d[0] + Math.cos(base) * d[1]];
                S.walk = { to, yaw: wrap(base + (s.walk.turn_deg ?? 0) * Math.PI / 180), done: null };
                S.standYaw = S.walk.yaw;
            }
            else
                S.walk = { to: [pel.p[0], pel.p[1]], yaw: wrap(S.standYaw + s.heading_deg * Math.PI / 180), done: null };
            // a step to the side: its way more across the heading than along it
            const d = [S.walk.to[0] - pel.p[0], S.walk.to[1] - pel.p[1]], cy = Math.cos(S.walk.yaw), sy = Math.sin(S.walk.yaw);
            S.walk.aside = Math.abs(-sy * d[0] + cy * d[1]) > Math.abs(cy * d[0] + sy * d[1]);
        }
        // what the hands hold: where each part sits in its hand when the hold begins
        for (const hd of s.holds ?? []) {
            const h = H[hd.hand];
            if (h.held?.body !== hd.body) {
                const b = poseIn(layout, now.layoutFrame, hd.body);
                h.held = { body: hd.body, offset: whereHeld(hd.hand, s.holds, hd.body, now.poses, b.p) };
            }
        }
        for (const side of SIDES)
            if (!(s.holds ?? []).some(hd => hd.hand === side) && !(s.grip?.[side] === 1))
                if (!H[side].grasp)
                    H[side].held = null;
    };

    /**
     * How far a grip presses each digit in past where it touched (rad): squeeze_rad for a part up to light_kg, more by
     * squeeze_per_kg for a heavier one and by squeeze_per_nm for the torque its weight puts on the grip (the step's
     * `lever_nm`: a 0.4 kg shaft held by its end, 60 mm from its middle, turned out of a grip pressed for its weight
     * alone), at most squeeze_max_rad (at grip_kp, the digit's motor at its 1.4 N m limit: a 1.1 kg fixture slipped from
     * a grip pressed 0.1 rad in).
     */
    const squeezeOf = side => {
        const G = X.grasp, part = (steps[S.i + 1]?.holds ?? []).find(x => x.hand === side)?.body ?? H[side].held?.body;
        return Math.min(G.squeeze_max_rad, G.squeeze_rad + G.squeeze_per_kg * Math.max(0, massOf(part) - G.light_kg) + G.squeeze_per_nm * (steps[S.i]?.lever_nm?.[side] ?? 0));
    };
    /** The fingers' targets for a hand now (its shape and the guarded close). */
    const fingerCmd = (side, t, sensors) => {
        const h = H[side], G = X.grasp;
        const names = DEX3_JOINTS.map(j => dex3Joint(side, j));
        const msg = { motor_cmd: names.map(n => ({ mode: 1, q: h.open[n] ?? 0, dq: 0, tau: 0, kp: 2.5, kd: 0.05 })) };
        if (h.grip && h.grasp) {
            const c = contactOf(sensors, side), gr = h.grasp, k = Math.min(1, (t - gr.since) / G.close_s);
            const thumbOn = c.thumb > G.touch_n, fingersOn = c.fingers > G.touch_n || c.palm > G.touch_n;
            const act = sensors.find(s => s.robot === U && s.channel === 'actuators')?.values ?? {};
            if (gr.phase === 'seek' && thumbOn && fingersOn) {
                gr.phase = 'grip';
                gr.gripAt = t;
                gr.touch = Object.fromEntries(names.map(n => { const j = model.joints.get(n); return [n, (act[j.constraint]?.q ?? 0) + j.home]; }));
                gr.q = {};
            }
            names.forEach((n, i) => {
                const j = model.joints.get(n), group = n.includes('thumb') ? 'thumb' : 'fingers';
                const open = h.open[n] ?? 0, close = h.close[n] ?? 0;
                let q = open + (close - open) * minjerk(k), kp = G.seek_kp, kd = G.seek_kd;
                if (gr.phase === 'seek') {
                    // the first digits to touch are held where they touched, under the guard's force, until the others touch
                    const on = group === 'thumb' ? c.thumb : Math.max(c.fingers, c.palm);
                    if (on > G.guard_n && !gr.frozen[n])
                        gr.frozen[n] = (act[j.constraint]?.q ?? 0) + j.home;
                    if (gr.frozen[n] !== undefined)
                        q = gr.frozen[n];
                }
                else {
                    // both have touched: each digit pressed in from where it touched, by at most its squeeze toward the
                    // closed shape, its stiffness ramped: its force from the squeeze and its stiffness, its tip staying
                    // where it touched (driven on to the closed shape, the thumb's tip slid 22 mm up the near face and
                    // the index's down the far face, and a 40 mm part turned 20 degrees in the hand)
                    const r = Math.min(1, (t - gr.gripAt) / G.ramp_s);
                    gr.ramp = r;
                    gr.squeeze ??= squeezeOf(side);
                    // through a walk or a turn the gait shakes the hand at 2 Hz: the digits press in further, to the
                    // motors' limit (a part carried through a walk turned 15 to 40 degrees in a grip of 0.1 rad)
                    const sq = steps[S.i]?.walk || steps[S.i]?.turn ? Math.max(gr.squeeze, Math.min(G.squeeze_max_rad, gr.squeeze + G.squeeze_walk_rad)) : gr.squeeze;
                    // a digit that comes within half its squeeze of its target met nothing that holds it (the part
                    // gave way, or it touched only an edge): where it presses from follows it on toward the closed
                    // shape, at most follow_rad_s (pressed from where it first touched, a blank that slid on its nest
                    // was held at 1 to 5 N and fell out at the lift)
                    const qa = (act[j.constraint]?.q ?? 0) + j.home, way = Math.sign(close - gr.touch[n]);
                    if (way * ((gr.q[n] ?? Infinity * way) - qa) < sq / 2 && way * (close - gr.touch[n]) > sq)
                        gr.touch[n] += way * Math.min(G.follow_rad_s / (spec.hz ?? 50), Math.abs(close - sq * way - gr.touch[n]));
                    q = gr.touch[n] + Math.max(-sq, Math.min(sq, close - gr.touch[n]));
                    gr.q[n] = q;
                    kp = G.seek_kp + (G.grip_kp - G.seek_kp) * r;
                    kd = G.grip_kd;
                }
                msg.motor_cmd[i] = { mode: 1, q: Math.min(j.max - 1e-4, Math.max(j.min + 1e-4, q)), dq: 0, tau: 0, kp, kd };
            });
        }
        else
            names.forEach((n, i) => {
                const j = model.joints.get(n);
                // a let-go: the fingers hold until the thumb has swung off the part (at most let_go_s), then open
                // (fingers that opened while the thumb still pressed left it pushing the part 25 mm along the bench)
                if (h.letGo && !h.letGo.thumbOff && (contactOf(sensors, side).thumb < X.grasp.touch_n || t - h.letGo.t > X.grasp.let_go_s))
                    h.letGo.thumbOff = t;
                if (h.letGo && !n.includes('thumb') && !h.letGo.thumbOff)
                    msg.motor_cmd[i] = { mode: 1, q: h.letGo.close[n] ?? 0, dq: 0, tau: 0, kp: X.grasp.grip_kp, kd: X.grasp.grip_kd };
                // then the fingers open soft: what they still touch they slide along, not shove (fingers that opened
                // stiff pushed a 100 mm driver over and pulled a fixture back off its mark)
                else if (h.letGo && !n.includes('thumb') && t - h.letGo.thumbOff < X.grasp.soft_s)
                    msg.motor_cmd[i] = { ...msg.motor_cmd[i], kp: X.grasp.soft_kp, kd: X.grasp.seek_kd };
                msg.motor_cmd[i].q = Math.min(j.max - 1e-4, Math.max(j.min + 1e-4, msg.motor_cmd[i].q));
            });
        return msg;
    };

    return {
        id: spec.id, by, hz: spec.hz ?? 50, kind: 'skills', observation: 'ground-truth',
        /** Its state as plain data, and back (a world's save carries it): where the program is and each hand's path. */
        save: () => structuredClone({ S, H, reached }),
        load(x) {
            const y = structuredClone(x);
            Object.assign(S, y.S);
            for (const side of SIDES)
                Object.assign(H[side], y.H[side]);
            reached.splice(0, reached.length, ...y.reached);
        },
        act(input) {
            const t = input.t, sensors = input.sensors ?? [], commands = [];
            const pelvis = poseIn(layout, input.frame, model.body.pelvis);
            const angles = angles0(sensors);
            const poses = fk(body, { p: pelvis.p, q: pelvis.q }, angles);
            const now = { poses, pelvis, angles, sensors, layoutFrame: input.frame };
            if (!S.started) {
                S.started = true;
                for (const side of SIDES)
                    H[side].q = Object.fromEntries(chain(side).map(id => [id, angles[id] ?? 0]));
                commands.push({ verb: 'loco', unit: U, mode: 'stand', balance_mode: 0 });
                S.standYaw = yawOf(pelvis.q);
                S.i = 0;
                if (steps.length)
                    begin(t, now, sensors);
            }
            // an interruption (`pause_when`: a person in the work zone): the program's clock stops, every goal holds
            // where its path is, and the robot stands until the condition holds again (a monitored stop)
            if (P.pause_when && !S.done && !S.walk && S.i >= 0) {
                if (!holdsCond(P.pause_when, sensors)) {
                    S.start += 1 / (spec.hz ?? 50);
                    if (S.waitFrom !== null)
                        S.waitFrom += 1 / (spec.hz ?? 50);
                    if (!S.paused) {
                        S.paused = true;
                        event(t, { event: 'paused', until: P.pause_when });
                    }
                }
                else if (S.paused) {
                    S.paused = false;
                    event(t, { event: 'resumed' });
                }
            }
            // the step's end: its time, its walk, its grip's ramp, its until, then its goto
            const s = steps[S.i];
            if (s && !S.done) {
                let end = t - S.start >= s.dur - 1e-9;
                if (end && S.walk && !S.walk.done)
                    end = false;
                if (end)
                    for (const [side, g] of Object.entries(s.grip ?? {}))
                        if (g && H[side].grasp && H[side].grasp.phase !== 'grip' && t - S.start < X.grasp.max_wait_s)
                            end = false;
                        else if (g && H[side].grasp?.phase === 'grip' && H[side].grasp.ramp < 1)
                            end = false;
                        // a let-go ends when the fingers are off the part (at most let_go_wait_s more): a hand that rose
                        // while its fingers still pressed the far face at 10 N pulled a fixture over
                        else if (!g && H[side].letGo && contactOf(sensors, side).fingers > X.grasp.touch_n && t - S.start < s.dur + X.grasp.let_go_wait_s)
                            end = false;
                // a hand's path ends where it goes: the step waits (at most `arrive_s` more) until the hand is within
                // `arrive_m` across of its goal, or a put's part within it (a part set down while its hand still lagged
                // came to rest 25 mm off its place)
                if (end && t - S.start < s.dur + X.arrive_s)
                    for (const side of SIDES) {
                        const h = H[side], path = h.path;
                        if (!path || path.home || (path.kind !== 'point' && path.kind !== 'put') || h.press || (path.kind === 'point' && contactOf(sensors, side).total > 1))
                            continue;
                        const at = path.kind === 'put' ? landsAt(path.part, poseIn(layout, input.frame, path.part)) : handFrame(body, poses, side, h.point_mm).p;
                        if (Math.hypot(at[0] - path.to[0], at[1] - path.to[1]) > X.arrive_m)
                            end = false;
                    }
                if (end && s.until) {
                    S.waitFrom ??= t;
                    if (!holdsCond(s.until, sensors)) {
                        end = false;
                        if (t - S.waitFrom > (s.until.wait_s ?? 60)) {
                            event(t, { event: 'timeout', until: s.until });
                            S.timeouts++;
                            end = true;
                        }
                    }
                }
                if (end) {
                    for (const side of SIDES)
                        if (H[side].grasp && s.grip?.[side]) {
                            // the hold begins where the part sits in the closed hand
                            const hd = (steps[S.i + 1]?.holds ?? []).find(x => x.hand === side);
                            if (hd) {
                                const b = poseIn(layout, input.frame, hd.body);
                                H[side].held = { body: hd.body, offset: whereHeld(side, steps[S.i + 1].holds, hd.body, poses, b.p) };
                            }
                        }
                    let next = S.i + 1;
                    if (s.goto && (!s.goto.if || holdsCond(s.goto.if, sensors)))
                        next = ids.get(s.goto.to) ?? next;
                    S.walk = null;
                    S.i = next;
                    if (S.i >= steps.length) {
                        S.done = true;
                        if (S.stood)
                            event(t, { event: 'left', ...drift(S.stood, now, U) });
                        S.stood = null;
                        event(t, { event: 'done' });
                    }
                    else
                        begin(t, now, sensors);
                }
            }
            const cur = steps[S.i];
            // a held part that left its hand is reached for again from the last reach of it
            if (cur && !S.done)
                for (const side of SIDES) {
                    const h = H[side];
                    if (!h.held || !(cur.holds ?? []).some(hd => hd.hand === side && hd.body === h.held.body))
                        continue;
                    const b = poseIn(layout, input.frame, h.held.body);
                    if (norm(sub(whereHeld(side, cur.holds, h.held.body, poses, b.p), h.held.offset)) > X.lost_m) {
                        const part = h.held.body;
                        event(t, { event: 'lost', part, hand: side });
                        h.held = null;
                        S.regrasps[part] = (S.regrasps[part] ?? 0) + 1;
                        if (S.regrasps[part] <= (P.regrasp_max ?? X.regrasp_max)) {
                            let k = S.i;
                            while (k >= 0 && !(steps[k][side]?.to?.body === part && /-(above|reach)$/.test(steps[k].id)))
                                k--;
                            if (k >= 0) {
                                event(t, { event: 'regrasp', part, from: steps[k].id });
                                // the hand opens before it reaches again
                                for (const sd of SIDES)
                                    if (H[sd].grip) {
                                        H[sd].grip = 0;
                                        H[sd].grasp = null;
                                    }
                                S.walk = null;
                                S.i = k;
                                begin(t, now, sensors);
                            }
                        }
                    }
                }
            // walks and turns: the place and heading by velocities to the loco service
            if (S.walk && !S.walk.done) {
                const W = X.walk, yaw = yawOf(pelvis.q), c = Math.cos(yaw), sn = Math.sin(yaw);
                const dx = S.walk.to[0] - pelvis.p[0], dy = S.walk.to[1] - pelvis.p[1], ex = c * dx + sn * dy, ey = -sn * dx + c * dy, ew = wrap(S.walk.yaw - yaw);
                // there within at_m and at_rad; once it stands there, it walks again only past again_m or again_rad (the
                // walking policy sways its root as it comes to rest, and a walk again at each sway kept it stepping)
                // (coming in, it stops where its speed will carry it on to: stop_s of it; stopped at its place, the walking
                // policy's steps took it on 70 mm past) (its speed is how far it came toward the place over the walk's
                // last stop_avg_s, none before the walk began: within a step the pelvis swings 0 to 0.6 m/s, and the
                // first step's swing stopped a 64 mm sidestep at 0.14 s, 60 mm short, from where the stand stepped
                // about and drifted 80 mm forward into the bench)
                const e = Math.hypot(ex, ey), toward = e > 1e-6 ? (pelvis.v[0] * dx + pelvis.v[1] * dy) / e : 0;
                S.walk.speeds = [...(S.walk.speeds ?? []).filter(([at]) => t - at < W.stop_avg_s), [t, toward]];
                const coming = S.walk.speeds.reduce((a, [, v]) => a + v, 0) / Math.max(S.walk.speeds.length, W.stop_avg_s * (spec.hz ?? 50));
                const there = S.walk.arrived ? e < W.again_m && Math.abs(ew) < W.again_rad : e - Math.max(0, coming) * W.stop_s < W.at_m && Math.abs(ew) < W.at_rad;
                // a walk that another walk or turn follows goes on into it without standing: planted, the walking policy
                // starts again from rest, and its first steps lurched 0.2 m (a G1 with a tote walked into the pallet)
                const on = steps[S.i + 1]?.walk || steps[S.i + 1]?.heading_deg !== undefined;
                if (on && there)
                    S.walk.done = t;
                else if (there || t - S.start > W.max_s) {
                    if (!S.walk.arrived) {
                        S.walk.arrived = t;
                        S.walk.stop = [pelvis.p[0], pelvis.p[1]];
                        // a sidestep stands at its place, not where it stopped: stopped where its speed would carry it
                        // on, it was held back there, 50 to 75 mm short, and the steps that held it drifted it forward onto
                        // the bench (kitting); a walk along its heading stands where it stopped (a carry held at its
                        // place stepped on past it)
                        commands.push({ verb: 'loco', unit: U, mode: 'stand', balance_mode: 0, ...(S.walk.aside ? { at: S.walk.to, heading: S.walk.yaw } : {}) });
                        if (!there)
                            event(t, { event: 'timeout', walk: S.walk.to });
                    }
                    // done once the body is still and the feet have stayed where they are for settle_s: planted (the arms
                    // began to work while the walking policy still stepped the feet square, and the robot fell)
                    const still = Math.hypot(pelvis.v[0], pelvis.v[1]) < W.still;
                    const feet = ['left', 'right'].map(sd => poses.get(`${U}-${sd}-ankle-roll-link`)?.p ?? [0, 0, 0]);
                    if (!S.walk.feet || Math.max(...feet.map((f, k) => norm(sub(f, S.walk.feet.at[k])))) > W.feet_m)
                        S.walk.feet = { at: feet, since: t };
                    if (t - S.walk.arrived > W.settle_s && still && t - S.walk.feet.since > W.settle_s) {
                        S.walk.done = t;
                        // where it stands against where the plan stands it, in the plan's heading (along, across), recorded
                        // in the run's result (docs/next/factories.md § the walk's arrival measures every walk by it)
                        S.stood = { at: [pelvis.p[0], pelvis.p[1]], yaw, feet: feet.map(f => [f[0], f[1]]), t };
                        event(t, { event: 'arrived', ...arrival(S.walk, pelvis, yaw) });
                    }
                }
                else if (t - S.lastLoco >= W.every_s - 1e-9) {
                    S.walk.arrived = null;
                    S.lastLoco = t;
                    // toward the place at no less than v_min (the walking policy was trained to stand still under a command
                    // slower than 0.2 m/s: under one it stepped in place short of its place), turned at no less than w_min
                    const v = e < W.at_m ? 0 : Math.max(W.v_min, Math.min(W.v, W.k * e)), w = Math.abs(ew) < W.at_rad ? 0 : Math.sign(ew) * Math.max(W.w_min, Math.min(W.w, W.k_yaw * Math.abs(ew)));
                    commands.push({ verb: 'loco', unit: U, mode: 'walk', velocity: [v * ex / Math.max(e, 1e-9), v * ey / Math.max(e, 1e-9), w], duration: W.every_s * 2 });
                }
            }
            // what the hands hold goes to the loco service as it changes, with every loco command after (it keeps the
            // newest command only: a command of its own would have taken the place of a walk's sent at the same tick)
            const holding = SIDES.map(sd => H[sd].held?.body ?? '').join('|');
            if (holding !== S.holding) {
                S.holding = holding;
                const was = S.payload;
                S.payload = payloadOf(now);
                if (JSON.stringify(S.payload) !== JSON.stringify(was) && !commands.some(c => c.verb === 'loco'))
                    commands.push({ verb: 'loco', unit: U, payload: S.payload });
            }
            for (const c of commands)
                if (c.verb === 'loco')
                    c.payload = S.payload;
            // each hand: its goal on its path now, solved for its arm's joints
            const s2 = steps[S.i], since = t - S.start, armTargets = {}, loads = [];
            for (const side of SIDES) {
                const h = H[side];
                if (h.held) {
                    const b = poseIn(layout, input.frame, h.held.body);
                    loads.push({ body: model.body.hands[side === 'left' ? 0 : 1], p: b.p, mass: massOf(h.held.body) / ((s2?.holds ?? []).filter(x => x.body === h.held.body).length || 1) });
                }
                // a two-palm hold squeezes with its press's force from the arm's torques (the arm's servo is soft: a palm
                // pressed by position alone sat 80 mm short of its goal at 25 N, its wrist turned, and the part swung off)
                if (h.squeeze)
                    loads.push({ body: model.body.hands[side === 'left' ? 0 : 1], p: handFrame(body, poses, side, h.point_mm).p, push: scale(inwardOf(side, poses), h.press.n) });
                const c = contactOf(sensors, side);
                // the arm's guard: pressing something it was not asked to press past guard_n, its path waits
                if (h.path && !h.path.done && (h.path.kind === 'point' || h.path.kind === 'put')) {
                    const pressing = h.squeeze ? false : h.press ? c.total >= h.press.n : c.total > h.guard_n && !h.grip && !(s2?.holds ?? []).some(x => x.hand === side);
                    if (pressing)
                        h.frozen += 1 / (spec.hz ?? 50);
                }
                const u = h.path ? minjerk(Math.max(0, since - (h.frozen ?? 0)) / Math.max(1e-3, s2?.dur ?? 1)) : 1;
                if (h.path?.kind === 'joints') {
                    for (const id of chain(side))
                        h.q[id] = h.path.from[id] + (h.path.to[id] - h.path.from[id]) * u;
                    h.corr = [0, 0, 0];
                }
                else if (h.path?.kind === 'point' && h.path.home && u >= 1) {
                    const lim = X.rate / (spec.hz ?? 50);
                    for (const id of chain(side))
                        h.q[id] += Math.max(-lim, Math.min(lim, h.path.home[id] - h.q[id]));
                    h.corr = [0, 0, 0];
                }
                else if (h.path?.kind === 'point' || h.path?.kind === 'put' || h.path?.kind === 'ride') {
                    const f = handFrame(body, poses, side, h.point_mm);
                    const hq = headingOf(pelvis.q);
                    let want = h.path.kind === 'ride' ? add(pelvis.p, rotv(hq, h.path.rel)) : add(h.path.from, scale(sub(h.path.to, h.path.from), u));
                    // a put: the hand moves by what moves the part's centre along its path (two palms on one part both
                    // move by it), and what it tracks is the part's own error
                    // (where the part will land, across: its lowest corner, fallen flat; a part set down tilted in the
                    // pinch falls flat about that corner when it is let go, 16 mm for a fixture 20 degrees over)
                    const lands = h.path.kind === 'put' ? landsAt(h.path.part, poseIn(layout, input.frame, h.path.part)) : null;
                    const partErr = lands ? sub(want, lands) : null;
                    if (h.path.kind === 'put')
                        want = add(h.path.hand, sub(want, h.path.from));
                    // a one-hand put, once its part is as low as the put's goal and still (over its place, or set down on
                    // it), lowers the hand while the part leans, a little at a time, up to set.press_m: a part that leans
                    // in the pinch is pressed flat as it is set down (a fixture that stood 5 degrees over fell flat 6 mm
                    // off its mark as it was let go; a module stood in its slot 12 to 18 degrees over); level, the hand
                    // stays where it is
                    if (h.path.kind === 'put' && !h.squeeze && u > 0.5) {
                        const pp = poseIn(layout, input.frame, h.path.part);
                        if (h.set || (pp.p[2] <= h.path.to[2] + X.set.down_m && Math.abs(pp.v[2]) < X.set.still))
                            h.set ??= { m: 0 };
                        if (h.set && norm(tiltOf(h.path.part, pp.q)) > X.set.level_rad)
                            h.set.m = Math.min(X.set.press_m, h.set.m + X.set.rate / (spec.hz ?? 50));
                        if (h.set)
                            want = [want[0], want[1], want[2] - h.set.m];
                    }
                    h.want = want;
                    // a two-palm hold: the palm pressed in toward the other by what keeps its press at n newtons
                    if (h.squeeze) {
                        const Q = X.squeeze;
                        h.squeeze.m = Math.min(Q.max_m, Math.max(0, h.squeeze.m + Q.k * (h.press.n - c.total) / (spec.hz ?? 50)));
                        want = add(want, scale(inwardOf(side, poses), h.squeeze.m));
                    }
                    // the hand's error from what the arm's servo leaves, taken out slowly; a put's across only (what it is
                    // set down on stops it, and a correction that pressed on wound the arm 50 mm into the place)
                    const e = partErr ?? sub(want, f.p);
                    if (h.path.kind === 'put')
                        e[2] = 0;
                    // what a squeeze presses in is its own: the tracking takes out the rest
                    if (h.squeeze) {
                        const n = inwardOf(side, poses), k = e[0] * n[0] + e[1] * n[1];
                        e[0] -= k * n[0];
                        e[1] -= k * n[1];
                    }
                    h.corr = add(h.corr, scale(e, X.track / (spec.hz ?? 50)));
                    const n = norm(h.corr);
                    if (n > X.track_max)
                        h.corr = scale(h.corr, X.track_max / n);
                    // the hand turns along its path as it moves: its axes from where they were to the goal's
                    let axes = h.path.kind === 'ride' ? h.path.axesRel && { x: rotv(hq, h.path.axesRel.x), y: rotv(hq, h.path.axesRel.y) } : h.axes ? turnAxes(h.path.axesFrom, h.axes, u) : null;
                    // a ride turns the hand's axes with the root: what the next step keeps is where they are now
                    if (h.path.kind === 'ride' && axes)
                        h.axes = axes;
                    const target = h.axes;
                    // a put sets its part down upright: the part's roll in the fingers (it hangs about the line from the
                    // thumb to the one finger that holds its far edge: a 40 mm housing rolled 24 degrees) is taken out
                    // by rolling the hand, slowly, the other way (a part set down 27 degrees over fell)
                    // (a pinch's only: two palms hold the part flat between them, and each hand rolled about its own
                    // axis peeled one palm off the tote)
                    if (lands && !h.squeeze && target?.x && target?.y && axes?.x && axes?.y) {
                        // its roll about the fingers' line up to upright_max; its pitch only up to upright_pitch (a hand
                        // pitched 18 degrees further down let a 1.1 kg fixture slip from the pinch): what is left of it
                        // is where the part lands
                        const f0 = handFrame(body, poses, side, h.point_mm), tilt = tiltOf(h.path.part, poseIn(layout, input.frame, h.path.part).q);
                        h.rot = add(h.rot ?? [0, 0, 0], scale(tilt, X.upright / (spec.hz ?? 50)));
                        const roll = dot3(h.rot, f0.x), pitch = sub(h.rot, scale(f0.x, roll)), np = norm(pitch);
                        h.rot = add(scale(f0.x, Math.max(-X.upright_max, Math.min(X.upright_max, roll))), np > X.upright_pitch ? scale(pitch, X.upright_pitch / np) : pitch);
                        // from where the hand's axes were at the step's start, toward its goal turned by the correction
                        axes = turnAxes(h.path.axesFrom, { x: turnBy(h.rot, target.x), y: turnBy(h.rot, target.y) }, u);
                    }
                    // two palms set their part down level (`level`): the part's pitch about the line between the palms
                    // (a panel carried 24 to 30 degrees over came down on its edge, fell flat as the palms let go and
                    // slid off the fixture's near edge: bimanual-handling) is taken out by turning both hands about that
                    // line the same way, the part turning with them by the palms' grip
                    else if (lands && h.squeeze && h.levels && target?.x && target?.y && axes?.x && axes?.y) {
                        const n = inwardOf(side, poses), tilt = tiltOf(h.path.part, poseIn(layout, input.frame, h.path.part).q);
                        h.level = add(h.level ?? [0, 0, 0], scale(n, dot3(tilt, n) * X.upright / (spec.hz ?? 50)));
                        const nl = norm(h.level);
                        if (nl > X.upright_max)
                            h.level = scale(h.level, X.upright_max / nl);
                        axes = turnAxes(h.path.axesFrom, { x: turnBy(h.level, target.x), y: turnBy(h.level, target.y) }, u);
                    }
                    const goal = { p: add(want, h.corr), point_mm: h.point_mm, ...(axes ? { axes } : {}) };
                    const seed = { ...angles, ...h.q }, cmdPoses = fk(body, { p: pelvis.p, q: pelvis.q }, seed);
                    const r = reachArm(body, cmdPoses, seed, side, goal, { limits, iterations: 25, rest: h.path.home ?? restOf(side) });
                    h.ik = [r.err_m, r.err_rad];
                    const lim = X.rate / (spec.hz ?? 50);
                    h.q = Object.fromEntries(Object.entries(r.angles).map(([id, v]) => [id, h.q[id] + Math.max(-lim, Math.min(lim, v - h.q[id]))]));
                    if (u >= 1)
                        h.path.err_m = r.err_m;
                }
                Object.assign(armTargets, h.q);
            }
            // the arm SDK: each arm at its angles with the torque that holds it and its load; the waist is the loco
            // service's (it leans it to keep the upper body's centre of mass where the walking policy was trained with it)
            const cmdPoses = fk(body, { p: pelvis.p, q: pelvis.q }, { ...angles, ...armTargets });
            const tau = gravityTorques(body, cmdPoses, [...chain('right'), ...chain('left')], loads);
            const targets = {};
            for (const n of UPPER_MOTORS) {
                const j = model.joints.get(n);
                if (n.startsWith('waist'))
                    continue;
                const k = armJoints(n.startsWith('left') ? 'left' : 'right').indexOf(n), id = j.constraint;
                const lim = model.joints.get(n).max_nm ?? 5;
                targets[n] = { q: Math.min(j.max - 1e-4, Math.max(j.min + 1e-4, (armTargets[id] ?? 0) + j.home)), kp: X.arm_kp[k], kd: X.arm_kd[k], tau: Math.max(-lim, Math.min(lim, tau[id] ?? 0)) };
            }
            commands.push({ verb: 'arm_sdk', unit: U, msg: lowCmdOf(targets, { weight: 1 }) });
            for (const side of SIDES) {
                const msg = fingerCmd(side, t, sensors), key = JSON.stringify(msg);
                if (key !== H[side].sentHand) {
                    H[side].sentHand = key;
                    commands.push({ verb: 'handcmd', unit: U, side, msg });
                }
            }
            const hands_ = Object.fromEntries(SIDES.map(sd => { const f = handFrame(body, poses, sd, H[sd].point_mm), c = contactOf(sensors, sd); const fc = handFrame(body, fk(body, { p: pelvis.p, q: pelvis.q }, { ...angles, ...H[sd].q }), sd, H[sd].point_mm); return [sd, { atLimit: Object.entries(H[sd].q).filter(([id, v]) => v - limits[id][0] < 0.03 || limits[id][1] - v < 0.03).map(([id]) => id.replace(`${U}-`, '')), q: Object.values(H[sd].q).map(v => Math.round(v * 100) / 100), ik: H[sd].ik, cmdAt: fc.p, corr: H[sd].corr, squeeze: H[sd].squeeze?.m ?? null, x: f.x, y: f.y, axes: H[sd].axes, at: f.p, want: (H[sd].path?.kind === 'point' || H[sd].path?.kind === 'put') && !H[sd].path.home ? H[sd].path.to : null, grasp: H[sd].grasp?.phase ?? null, contact: c, held: H[sd].held?.body ?? null }]; }));
            return { commands, predict: {}, phase: S.done ? 'done' : `${steps[S.i]?.id ?? ''}${S.paused ? ' (paused)' : ''}`, state: { hands: hands_, i: S.i, step: steps[S.i]?.id ?? null, done: S.done, reached: [...reached], events: S.events, regrasps: Object.values(S.regrasps).reduce((a, b) => a + b, 0), timeouts: S.timeouts } };
        },
    };
}
