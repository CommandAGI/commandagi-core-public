/**
 * Open-loop pick plans of a two-jaw arm, and a planner that ranks them by a surrogate's rollout (docs/formats.md §
 * graphs, "a planned surrogate"; the measurements in docs/research/social-sim-surrogate.md § a pick planner).
 *
 *   a plan      from the arm's set point now and a body's centre seen now: a minimum-jerk path in joint space to a
 *               point over the body, down to it, the jaws closed, a lift; every joint's set point is a function of the
 *               time since the plan began (`planTargets`), and the plan as commands is one `trajectory` and two `grip`s
 *               (`planCommands`). Its parameters: `dz` (how far above the pick point the tool stops), `off` (how far
 *               beyond the body's half width the fixed jaw stops), `pace` (the durations' scale) and `lift` (metres)
 *   candidates  plans drawn from PICK_PARAMS with a seeded draw: the same draw makes the training runs and the
 *               planner's proposals, so the surrogate has seen plans like the ones it ranks
 *   ranking     a surrogate that reads a plan (its `plan` inputs: the set points at observations ahead) predicts the
 *               arm and the body at its horizons; a candidate's score is the body's predicted rise at the farthest
 *   the check   is the engine's, never this module's: a plan is proposed here and verified by a recorded simulated run
 *               (runtime/local-host/pick-planner.mjs)
 *
 * Pure: no engine, no files. The inverse kinematics is the robot model's own (./sim-robots.js).
 */
import { forward, inverse } from './sim-robots.js';

/** The ranges a candidate's parameters are drawn from (uniform). */
export const PICK_PARAMS = Object.freeze({ dz: [-0.004, 0.026], off: [-0.008, 0.014], pace: [0.5, 1.1], lift: [0.03, 0.08] });
/** How long one plan may take (s): the surrogate's farthest horizon is 3 s, and a plan ends before it. */
export const PLAN_SECONDS = 3;
/** The body's rise (m) at PLAN_SECONDS that counts as picked, with the jaws holding it. */
export const PICKED_RISE = 0.02;

const minjerk = s => { const x = Math.min(1, Math.max(0, s)); return x * x * x * (10 - 15 * x + 6 * x * x); };
const DOWN = { axis: '-z', along: [0, 0, -1] };

/** A seeded draw in [0, 1) (the same mix as the surrogate's held-out shuffle). */
export function pickRng(seed) {
    let a = seed >>> 0 || 1;
    return () => { a = (Math.imul(a ^ (a >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return a / 4294967296; };
}
/** One candidate's parameters from PICK_PARAMS. */
export const drawPickParams = r => Object.fromEntries(Object.entries(PICK_PARAMS).map(([k, [lo, hi]]) => [k, lo + (hi - lo) * r()]));

/**
 * A pick plan. `set`: the chain's set points now (radians, model order); `body`: the body's centre seen now (m);
 * `half`: half its width. → { params, segments: [{ t0, dur, from, to }], close (s from the start), duration } or
 * { error } when a point is out of the arm's reach.
 */
export function pickPlan({ model, place, set, body, half = 0.0125, params }) {
    const { dz, off, pace, lift } = params, chain = model.chain;
    const solve = (to, seed, withAxis = true) => { const r = inverse(model, seed, place, { to, ...(withAxis ? DOWN : {}) }); return r.error < 0.012 ? Array.from(r.q).slice(0, chain) : null; };
    const now = Array.from(set).slice(0, chain), q0 = solve([body[0], body[1], body[2] + 0.07], now);
    if (!q0)
        return { error: 'the point over the body is out of reach' };
    // The tool point is the fixed jaw's inner face: the body's centre is half its width (and `off` more) along the jaw gap.
    const fk = forward(model, q0, place), gap = [fk.tool.R[0], fk.tool.R[3]], n = Math.hypot(...gap) || 1, d = half + 0.004 + off;
    const xy = [body[0] - gap[0] / n * d, body[1] - gap[1] / n * d], zDown = body[2] + 0.006 + dz;
    const above = solve([xy[0], xy[1], body[2] + 0.07], q0), down = above && solve([xy[0], xy[1], zDown], above);
    const up = down && (solve([xy[0], xy[1], zDown + lift], down) ?? solve([xy[0], xy[1], zDown + lift], down, false));
    if (!above || !down || !up)
        return { error: 'a point of the pick is out of reach' };
    const tA = Math.max(0.4, 1.0 * pace), tD = 0.6 * pace, wait = 0.4, tL = 0.6 * pace, close = tA + tD + 0.05;
    const segments = [
        { t0: 0, dur: tA, from: now, to: above },
        { t0: tA, dur: tD, from: above, to: down },
        { t0: close + wait, dur: tL, from: down, to: up }
    ];
    return { params, segments, close, duration: close + wait + tL };
}

/** A plan's set points `t` seconds after it began: the chain's, then the gripper's (open, then closed). */
export function planTargets(model, plan, t) {
    const seg = plan.segments.findLast(s => t >= s.t0) ?? plan.segments[0];
    // Held to each joint's range: the engine refuses a set point past it, and the path's arithmetic can land a hair
    // beyond a goal the inverse kinematics put on the stop.
    const k = minjerk((t - seg.t0) / seg.dur), out = seg.from.map((v, i) => Math.min(model.joints[i].hi, Math.max(model.joints[i].lo, v + (seg.to[i] - v) * k)));
    if (model.gripper)
        out[model.gripper.index] = t >= plan.close ? model.gripper.closed : model.gripper.open;
    return out;
}

/**
 * A plan as the engine's verbs, each with the time after the plan's start it is given at: the jaws open, one
 * `trajectory` of the whole path (a waypoint every `every` seconds), the jaws closed at `close`.
 */
export function planCommands(model, plan, { robotId, every = 1 / 60 } = {}) {
    const names = model.joints.slice(0, model.chain).map(j => j.name), waypoints = [];
    for (let t = 0; t <= plan.duration + 1e-9; t += every) {
        const q = planTargets(model, plan, t);
        waypoints.push({ at: Math.round(t * 1e6) / 1e6, targets: Object.fromEntries(names.map((n, i) => [n, q[i]])) });
    }
    return [
        { at: 0, command: { verb: 'grip', close: false, robotId } },
        { at: 0, command: { verb: 'trajectory', waypoints, robotId } },
        { at: plan.close, command: { verb: 'grip', close: true, robotId } }
    ];
}

/**
 * The values a planned surrogate reads of a plan: for each of its plan offsets (observations ahead), each plan column's
 * set point then. A plan column names a joint's set point (`<node>/<prefix><joint>.target`); `dt` is the time of one
 * observation. → [{ <column>: value }], one per offset.
 */
export function planInputs(model, plan, surrogate, dt) {
    const joint = c => { const m = /\.([^.]+)\.target$/.exec(c); const i = m ? model.joints.findIndex(j => j.name === m[1]) : -1; if (i < 0) throw Error(`a plan column names a joint's set point (…<joint>.target), not ${c}`); return i; };
    const cols = surrogate.plan.columns, at = cols.map(joint);
    return surrogate.plan.offsets.map(k => { const q = planTargets(model, plan, Math.min(k * dt, plan.duration)); return Object.fromEntries(cols.map((c, i) => [c, q[at[i]]])); });
}

/**
 * Rank candidate plans by a surrogate's rollout: `predict(plan)` → the surrogate's path ([{ ahead, values }]) for that
 * plan from the observations now; `rise(values)` the body's rise those values give. → the candidates, best first, each
 * { plan, path, rise } (the rise at the farthest horizon; a tie goes to the shorter plan).
 */
export function rankPlans(plans, { predict, rise }) {
    return plans.map(plan => { const path = predict(plan); return { plan, path, rise: rise(path.at(-1).values) }; })
        .sort((a, b) => b.rise - a.rise || a.plan.duration - b.plan.duration);
}
