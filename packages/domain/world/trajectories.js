/**
 * A planned motion: one shape for every place that holds one (docs/formats.md § planned motion). The engine's `track`
 * path, a 3D document's state of motion, a robot program written or read back, and a run's planned `trajectory`
 * command all hold it.
 *
 *   { frame, path: [{ at, targets? } | { at, to, q? }] }
 *
 *   at       seconds from the motion's start, never before the waypoint before it
 *   targets  a joint target, { <joint>: radians }: the chain's angles as a robot's servos take them (a definition's
 *            joint values map to them through each link's sign and zero, pose.js jointAngle). A joint a waypoint
 *            leaves out keeps the value it had at the waypoint before
 *   to, q    a pose target: a point [x, y, z] in metres and an orientation [x, y, z, w], in `frame`
 *   frame    where a pose target is: 'world' (the simulation's frame, z up) or 'base' (the robot's base frame, where a
 *            program states its E6POS and robtargets). A joint target is in no frame
 *
 * One path holds one kind of target. Between its waypoints a motion runs on one curve (`smoothAt`): the engine pulls a
 * body or drives an arm's servos along it, and a program is sampled from it. A run's `trajectory` command is a path of
 * joint targets that the engine holds step by step (dense, as a planner records it); a `track` runs smoothly through
 * sparse waypoints (a program's targets, a document's state).
 */

export const FRAMES = Object.freeze(['world', 'base']);
const finite = x => typeof x === 'number' && Number.isFinite(x);

/** A waypoint's kind: 'joints' (targets) or 'pose' (to, q). */
export const waypointKind = w => (w?.targets !== undefined ? 'joints' : 'pose');

/**
 * A path checked: each waypoint has a finite `at` (never before the one before it) and one kind of target. → the
 * path's kind, 'joints' or 'pose'. Throws, naming the waypoint, for what is not a planned motion.
 */
export function checkPath(path, where = 'the path') {
    if (!Array.isArray(path) || !path.length)
        throw Error(`${where} needs a path of waypoints: [{ at, targets }] or [{ at, to, q? }]`);
    let last = 0, kind = null;
    path.forEach((w, i) => {
        const at = `${where}'s waypoint ${i}`;
        if (!(finite(w?.at) && w.at >= last))
            throw Error(`${at} needs a finite at (seconds, not before the one before it)`);
        last = w.at;
        const k = waypointKind(w);
        if (k === 'joints' && (w.to !== undefined || w.q !== undefined))
            throw Error(`${at} gives joint targets and a pose: a waypoint is one or the other`);
        if (kind && k !== kind)
            throw Error(`${at} is a ${k === 'joints' ? 'joint' : 'pose'} target in a path of ${kind === 'joints' ? 'joint' : 'pose'} targets: one path holds one kind`);
        kind = k;
        if (k === 'joints') {
            const t = w.targets;
            if (!t || typeof t !== 'object' || !Object.keys(t).length || !Object.values(t).every(finite))
                throw Error(`${at}: targets is { <joint>: radians }, each finite`);
        }
        else {
            if (!(Array.isArray(w.to) && w.to.length === 3 && w.to.every(finite)))
                throw Error(`${at} needs a finite to [x, y, z] (metres) or targets { <joint>: radians }`);
            if (w.q !== undefined && !(Array.isArray(w.q) && w.q.length === 4 && w.q.every(finite) && Math.hypot(...w.q) > 0))
                throw Error(`${at}: q is a quaternion [x, y, z, w]`);
        }
    });
    return kind;
}

/** The time `s` (from the start) as a looping path reads it: after the last waypoint, round from the first again. */
export function pathTime(points, s, loop) {
    const end = points[points.length - 1].at;
    if (loop && points.length > 1 && end > points[1].at && s > end)
        return points[1].at + (s - end) % (end - points[1].at);
    return s;
}

/**
 * Where a motion is at time `s`: on a smooth curve through `points` ([{ at, v: number[] }], `at` increasing). Between
 * two waypoints a cubic whose speed at a waypoint is its neighbours' harmonic slope (Fritsch and Butland), zero at the
 * first and the last and where a coordinate turns back, so it never overshoots a waypoint and two waypoints alone ease
 * in and out; before the first it is at the first, after the last it holds there. `key` names each point's value (a
 * body track's points hold it as `to`). → { v, i, x }: the value, the segment's end index and how far along it (0 … 1).
 */
export function smoothAt(points, s, key = 'v') {
    let i = 1;
    while (i < points.length - 1 && points[i].at <= s)
        i++;
    if (points.length === 1)
        return { v: points[0][key], i: 0, x: 1 };
    const a = points[i - 1], b = points[i], av = a[key], bv = b[key];
    if (s >= b.at)
        return { v: bv, i, x: 1 };
    const span = b.at - a.at, x = span > 0 ? Math.max(0, Math.min(1, (s - a.at) / span)) : 1;
    const va = slopes(points, i - 1, key), vb = slopes(points, i, key), x2 = x * x, x3 = x2 * x;
    const h00 = 2 * x3 - 3 * x2 + 1, h10 = x3 - 2 * x2 + x, h01 = -2 * x3 + 3 * x2, h11 = x3 - x2;
    return { v: av.map((_, d) => h00 * av[d] + h10 * span * va[d] + h01 * bv[d] + h11 * span * vb[d]), i, x };
}
/** A curve's speed at waypoint `i` (per coordinate): its neighbours' slope, zero at an end or where it turns back. */
function slopes(points, i, key) {
    if (i <= 0 || i >= points.length - 1)
        return points[i][key].map(() => 0);
    const p = points[i - 1][key], c = points[i][key], n = points[i + 1][key], tp = points[i - 1].at, tc = points[i].at, tn = points[i + 1].at;
    return c.map((_, d) => {
        const before = (c[d] - p[d]) / Math.max(tc - tp, 1e-9), after = (n[d] - c[d]) / Math.max(tn - tc, 1e-9);
        if (before * after <= 0)
            return 0;
        return 2 * before * after / (before + after);
    });
}

/**
 * A path of joint targets as curve points over its joints: → { joints: names in first-seen order, points: [{ at, v }] }.
 * `from` ({ <joint>: radians }) is where the motion starts at time 0, ahead of the first waypoint; without it the
 * curve starts at the first waypoint, which then names every joint. A joint a waypoint leaves out keeps its value.
 */
export function jointCurve(path, from = null) {
    checkPath(path);
    if (waypointKind(path[0]) !== 'joints')
        throw Error('a joint curve is of joint targets (targets { <joint>: radians })');
    const joints = [...new Set([...(from ? Object.keys(from) : []), ...path.flatMap(w => Object.keys(w.targets))])];
    const start = from ?? path[0].targets;
    const missing = joints.filter(n => !finite(start[n]));
    if (missing.length)
        throw Error(`the motion's start gives no value of ${missing.join(', ')}: a path that starts at its first waypoint names every joint there`);
    let cur = joints.map(n => start[n]);
    const points = from ? [{ at: 0, v: cur }] : [];
    for (const w of path) {
        cur = joints.map((n, i) => finite(w.targets[n]) ? w.targets[n] : cur[i]);
        points.push({ at: w.at, v: cur });
    }
    return { joints, points };
}

/**
 * A path of joint targets sampled on its curve every `every` seconds and at each waypoint's own time: the dense
 * waypoints a run's `trajectory` command holds and a robot program is written from. The samples start at the first
 * waypoint (or at 0 from `from`) and end at the last. → [{ at, targets }].
 */
export function sampleJoints(path, { every = 1 / 60, from = null } = {}) {
    if (!(finite(every) && every > 0))
        throw Error('every is seconds, more than 0');
    const { joints, points } = jointCurve(path, from), t0 = points[0].at, end = points.at(-1).at;
    const times = new Set(points.map(p => round(p.at)));
    for (let t = t0; t < end; t += every)
        times.add(round(t));
    return [...times].sort((a, b) => a - b).map(at => ({ at, targets: Object.fromEntries(joints.map((n, i) => [n, smoothAt(points, at).v[i]])) }));
}
const round = t => Math.round(t * 1e6) / 1e6;

/**
 * A planned trajectory as the engine plays it on a robot: the commands a robot program reads back as
 * (robot-programs.js programTrajectory: one `trajectory` and its grips) → { track, grips }: the engine's `track`
 * through the trajectory's waypoints on robot `robot`, and each grip as the engine's `grip` at its time from the
 * track's start (each `at` seconds after it; a caller applies each at its time). `delay` (seconds) is added to every
 * time: the arm's way from where it is to the first target (a program's first move goes there at the approach speed,
 * which is not in the plan).
 */
export function trackOfTrajectory(commands, { id, robot, delay = 0, loop = false }) {
    const trajectories = commands.filter(c => c.verb === 'trajectory');
    if (trajectories.length !== 1)
        throw Error(`a track is of one planned trajectory; the commands hold ${trajectories.length}`);
    if (!(finite(delay) && delay >= 0))
        throw Error('delay is seconds, 0 or more');
    const t = trajectories[0], path = t.waypoints.map(w => ({ at: round(t.at + w.at + delay), targets: { ...w.targets } }));
    checkPath(path, 'the trajectory');
    return {
        track: { verb: 'track', id, robot, path, ...(loop ? { loop: true } : {}) },
        grips: commands.filter(c => c.verb === 'grip').map(g => ({ at: round(g.at + delay), verb: 'grip', robot, close: g.close === true }))
    };
}

/**
 * A track of joint targets (an engine command, or a 3D document's state's track of a robot) as the commands a run
 * records: one `trajectory` of the track's curve sampled every `every` seconds (sampleJoints), so a program written
 * from it follows the curve the engine drives. `from` is where the arm is when the track begins; without it the
 * motion starts at the first waypoint (a program's first move goes there).
 */
export function trajectoryOfTrack(track, { every = 1 / 60, from = null } = {}) {
    if (checkPath(track?.path, `track ${track?.id ?? ''}`.trim()) !== 'joints')
        throw Error(`track ${track.id ?? ''}: its path is of pose targets; a robot program is written from joint targets (a pose needs the arm's inverse kinematics with its configuration)`);
    return [{ at: 0, verb: 'trajectory', waypoints: sampleJoints(track.path, { every, from }) }];
}
