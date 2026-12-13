/**
 * FACTORY TASKS (docs/formats.md § factory tasks; docs/engineering.md § factory tasks): a task the G1 does at a station
 * of a factory, declared in the station's 3D document (`<task>.3d.tsx`): its `scene` slot is the station in the
 * simulation scene format (sim.js: fixed bodies, the parts, and the mechanisms as constraints), its `<unit>` the G1,
 * and its `task` slot what the task is:
 *
 *   id, title, factory, station   the task and where it is (a facility of docs/factories.md and a station of it)
 *   kind                          its family (machine-tending, kitting, bin-picking, tool-retrieval, …)
 *   robot                         { unit, at_m: [x, y], heading_deg }: where the G1 starts
 *   parts                         [body id]: what the task moves (the bodies a hand may hold)
 *   mechanisms                    { <body>: { friction_n?, lock? } }: what a joint has beyond the scene's constraint
 *   machines                      [{ id, kind, program?, cycle_s?, rapid_mm_s?, door?, start?, latch?, fixture?, clamp? }]
 *   affordances                   { <id>: { body, at_mm, dir, travel_mm, palm?, fingers, point?, shape?, n?, hand? } }
 *   places                        { <id>: [x, y, z] }: where parts go (m, a part's centre)
 *   movers, zones                 people and vehicles on their paths; keep-out, slow and aisle zones
 *   randomize                     [{ body, move_mm: [dx, dy], turn_deg? } | { mover, delay_s: [lo, hi] }]
 *   objectives                    [sentence]: what a person reads the task is for
 *   allowed                       [skill]: the skills a policy may plan with (g1-skills.js SKILLS)
 *   constraints                   { time_limit_s, max_collision_n?, no_violations? }
 *   expected                      { seconds?, cycle_s? }: what a run of the baseline is expected to take
 *   success                       [predicate]: every one holds at the end
 *   failure                       [predicate]: any one that holds fails the run
 *   plan?                         the baseline scripted policy's plan, when the task's kind has no planner of its own
 *
 * A predicate: `{ part, in: { centre_m, half_m } }` (its centre in a box), `{ part, processed_by: machine }`,
 * `{ machine, state }` (its state at the end), `{ machine, cycles_gte }`, `{ body, joint_le | joint_ge }` (a door, a
 * drawer), `{ robot, stood: true }`, `{ part, below_m }` (fell to the floor: a failure), `{ fell: true }`,
 * `{ violations_gt: 0 }`, `{ collisions_over_n: N }`, `{ seconds_gt: N }`, `{ refused: machine }`.
 *
 * Pure: it validates, randomizes by seed, writes the MuJoCo job (stationJob) and judges a run (evaluateRun,
 * runMeasures, benchSummary). It runs nothing (runtime: local-host/factory-bench.mjs).
 */
import { analyzeGcode } from './gcode.js';

const finite = Number.isFinite;
const round = (v, k = 1000) => Math.round(v * k) / k;
const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(finite);
export const TASK_KINDS = Object.freeze(['machine-tending', 'kitting', 'bin-picking', 'tool-retrieval', 'tool-return', 'line-replenishment', 'tote-handling',
    'pallet-handling', 'inspection', 'workstation-setup', 'fixture-placement', 'assembly', 'part-transfer', 'delivery', 'bimanual-handling',
    'handoff-human', 'handoff-robot', 'handoff-g1', 'traffic', 'recovery']);
const TASK_FIELDS = ['id', 'title', 'factory', 'station', 'kind', 'robot', 'robots', 'parts', 'mechanisms', 'machines', 'affordances', 'places', 'movers', 'zones',
    'randomize', 'objectives', 'allowed', 'work', 'constraints', 'expected', 'success', 'failure', 'camera', 'safety'];
const PREDICATES = ['part', 'in', 'processed_by', 'machine', 'state', 'cycles_gte', 'body', 'joint_le', 'joint_ge', 'robot', 'stood', 'at', 'below_m', 'fell',
    'violations_gt', 'collisions_over_n', 'seconds_gt', 'refused', 'upright_deg'];
const FACTORIES = ['electronics-assembly', 'vehicle-assembly', 'machine-shop', 'fulfilment-center'];

/** A task's problems against its station's scene ([] when none). */
export function taskProblems(task, scene) {
    const out = [], where = `task ${task?.id ?? '?'}`;
    if (!task || typeof task !== 'object')
        return [`${where}: a task is an object`];
    for (const k of Object.keys(task))
        if (!TASK_FIELDS.includes(k))
            out.push(`${where}: no field ${k}`);
    for (const k of ['id', 'title', 'factory', 'station', 'kind'])
        if (typeof task[k] !== 'string' || !task[k])
            out.push(`${where}: ${k} is a text`);
    if (task.factory && !FACTORIES.includes(task.factory))
        out.push(`${where}: factory is one of ${FACTORIES.join(', ')} (docs/factories.md)`);
    if (task.kind && !TASK_KINDS.includes(task.kind))
        out.push(`${where}: kind is one of ${TASK_KINDS.join(', ')}`);
    const bodies = new Map((scene?.bodies ?? []).map(b => [b.id, b]));
    for (const r of robotsOf(task))
        if (!(r && typeof r.unit === 'string' && vec(r.at_m, 2) && finite(r.heading_deg ?? 0)))
            out.push(`${where}: a robot is { unit, at_m: [x, y], heading_deg }`);
    for (const p of task.parts ?? [])
        if (!bodies.has(p))
            out.push(`${where}: part ${p} is no body of the scene`);
    for (const [b] of Object.entries(task.mechanisms ?? {}))
        if (!(scene?.constraints ?? []).some(c => c.b === b))
            out.push(`${where}: mechanism ${b} hangs on no constraint of the scene`);
    for (const [id, a] of Object.entries(task.affordances ?? {}))
        if (!(a && bodies.has(a.body) && vec(a.at_mm, 3) && vec(a.dir, 3) && vec(a.fingers, 3) && finite(a.travel_mm)))
            out.push(`${where}: affordance ${id} is { body, at_mm, dir, fingers, travel_mm }`);
    for (const [id, p] of Object.entries(task.places ?? {}))
        if (!vec(p, 3))
            out.push(`${where}: place ${id} is [x, y, z] (m)`);
    for (const m of task.machines ?? []) {
        if (!(m && typeof m.id === 'string'))
            out.push(`${where}: a machine has an id`);
        for (const k of ['door', 'start', 'latch', 'clamp'])
            for (const b of m?.[k] ? (m[k].bodies ?? [m[k].body]) : [])
                if (!bodies.has(b))
                    out.push(`${where}: machine ${m.id}'s ${k} names ${b}, which is no body`);
        if (m && !finite(m.cycle_s) && !m.program)
            out.push(`${where}: machine ${m.id} has a program or a cycle_s`);
    }
    for (const r of task.randomize ?? [])
        if (!((r.body && bodies.has(r.body) && vec(r.move_mm, 2)) || (r.mover && vec(r.delay_s, 2)) || (Array.isArray(r.swap) && r.swap.length === 2 && r.swap.every(b => bodies.has(b)))))
            out.push(`${where}: a randomize entry is { body, move_mm: [dx, dy], turn_deg? }, { mover, delay_s: [lo, hi] } or { swap: [body, body] }`);
    for (const k of ['success', 'failure'])
        for (const p of task[k] ?? [])
            for (const f of Object.keys(p ?? {}))
                if (!PREDICATES.includes(f))
                    out.push(`${where}: ${k} predicate has no field ${f}`);
    if (!(task.success ?? []).length)
        out.push(`${where}: success lists at least one predicate`);
    if (!finite(task.constraints?.time_limit_s))
        out.push(`${where}: constraints.time_limit_s is a number of seconds`);
    return out;
}
export const robotsOf = task => task.robots ?? (task.robot ? [task.robot] : []);

/** mulberry32: the task's draws from its seed. */
export function rng(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/**
 * The scene and task of one trial (pure): each `randomize` entry drawn from the seed, in order (a body moved within
 * ±move_mm and turned within ±turn_deg about z; a mover's path delayed within its range). The same seed gives the same
 * trial. → { scene, task, draws: [{ what, value }] }.
 */
export function instantiate(task, scene, seed) {
    const r = rng(seed * 2654435761 + 7), draws = [];
    const s = structuredClone(scene), t = structuredClone(task);
    for (const e of task.randomize ?? []) {
        if (e.swap) {
            // two bodies trade places, or not, by the seed's coin
            const heads = r() < 0.5;
            if (heads) {
                const [a, b] = e.swap.map(id => s.bodies.find(x => x.id === id));
                [a.at, b.at] = [[b.at[0], b.at[1], a.at[2]], [a.at[0], a.at[1], b.at[2]]];
            }
            draws.push({ what: `${e.swap.join('/')}.swapped`, value: heads });
        }
        else if (e.body) {
            const b = s.bodies.find(x => x.id === e.body);
            const d = e.move_mm.map(m => (r() * 2 - 1) * m / 1000);
            b.at = [round(b.at[0] + d[0], 1e5), round(b.at[1] + d[1], 1e5), b.at[2]];
            if (e.turn_deg) {
                const yaw = (r() * 2 - 1) * e.turn_deg * Math.PI / 180;
                b.rot = [0, 0, round(Math.sin(yaw / 2), 1e6), round(Math.cos(yaw / 2), 1e6)];
                draws.push({ what: `${e.body}.turn_deg`, value: round(yaw * 180 / Math.PI, 10) });
            }
            draws.push({ what: `${e.body}.move_mm`, value: d.map(v => round(v * 1000, 10)) });
        }
        else {
            const mv = t.movers.find(x => x.id === e.mover);
            const delay = e.delay_s[0] + r() * (e.delay_s[1] - e.delay_s[0]);
            mv.path = mv.path.map(([at, ...rest]) => [round(at + delay, 1000), ...rest]);
            // its holds are times of its path, so they move with it: held at the undelayed time, an AMR stopped short of
            // its dock and the parcel set on its deck's place fell to the floor
            if (mv.holds)
                mv.holds = mv.holds.map(h => ({ ...h, at_s: round(h.at_s + delay, 1000) }));
            draws.push({ what: `${e.mover}.delay_s`, value: round(delay, 100) });
        }
    }
    return { scene: s, task: t, draws };
}

/**
 * A machine's cycle (s) from its program (pure): its feed moves at their feeds and its rapids at the machine's rapid
 * rate, its dwells, and the spindle's start (`spinup_s`, 1 s). `analyzeGcode`'s estimate is the feed moves alone; this
 * adds what it leaves out. → { cycle_s, feed_s, rapid_s, dwell_s }.
 */
export function cycleOf(gcode, { rapid_mm_s = 200, spinup_s = 1 } = {}) {
    const a = analyzeGcode(gcode);
    if (a.estimate?.seconds === null || a.estimate?.seconds === undefined)
        throw Error('the program has a feed move before any F: its time is not known');
    const rapid = a.estimate.length?.rapid ?? 0;
    const dwell = [...gcode.matchAll(/G0?4\s*P\s*([\d.]+)/gi)].reduce((s, m) => s + Number(m[1]), 0);
    const feed_s = a.estimate.seconds, rapid_s = rapid / rapid_mm_s;
    return { cycle_s: round(feed_s + rapid_s + dwell + spinup_s, 100), feed_s: round(feed_s, 100), rapid_s: round(rapid_s, 100), dwell_s: dwell };
}

// ── the MuJoCo job ──────────────────────────────────────────────────────────────────────────────────────────────────
const corners = ([x0, y0, z0], [x1, y1, z1]) => [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
const qrot = (q, [x, y, z]) => {
    const [qx, qy, qz, qw] = q, ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
    return [ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx];
};
/** A scene body's pieces in the world (m): a box's eight corners, or each hull piece, turned by its `rot` and placed at `at`. */
export function piecesOf(b) {
    const q = b.rot ?? [0, 0, 0, 1], at = b.at;
    const place = p => qrot(q, p).map((v, i) => round(v + at[i], 1e6));
    const sh = b.shape;
    if (sh.type === 'box')
        return [corners([-sh.hx, -sh.hy, -sh.hz], [sh.hx, sh.hy, sh.hz]).map(place)];
    if (sh.type === 'hull')
        return [sh.points.map(place)];
    if (sh.type === 'hulls')
        return sh.pieces.map(p => p.map(place));
    throw Error(`body ${b.id}: a ${sh.type} is not lowered into the MuJoCo job (a box, a hull or hulls)`);
}
const rgba = c => (Array.isArray(c) && c.length >= 3 ? [...c.slice(0, 3), 1] : undefined);

/**
 * The MuJoCo job of a trial (pure): what physics_run.py steps. `scene` and `task` are one trial's (instantiate);
 * `units`: { <unit id>: { mjcf, frame_m } } (the G1's maker MJCF where the CAD cache holds it); `programs`: the robots'
 * programs (a policy's, compiled by g1-skills.js); `cycles`: { <machine>: cycle_s } (cycleOf of each program).
 */
export function stationJob({ scene, task, units, programs, cycles = {}, of, started, by, seconds }) {
    const constraints = new Map((scene.constraints ?? []).map(c => [c.b, c]));
    const ids = new Set((scene.bodies ?? []).map(b => b.id));
    const parts = new Set(task.parts ?? []);
    // a mechanism's parent first: a body is listed after the body its joint hangs from
    const order = [], seen = new Set();
    const visit = b => {
        if (seen.has(b.id))
            return;
        const c = constraints.get(b.id);
        if (c && ids.has(c.a))
            visit(scene.bodies.find(x => x.id === c.a));
        seen.add(b.id);
        order.push(b);
    };
    (scene.bodies ?? []).forEach(visit);
    const bodies = order.map(b => {
        const pieces = piecesOf(b), c = constraints.get(b.id), fixed = (b.type ?? 'dynamic') === 'fixed';
        const lo = [0, 1, 2].map(k => Math.min(...pieces.flat().map(p => p[k]))), hi = [0, 1, 2].map(k => Math.max(...pieces.flat().map(p => p[k])));
        const out = { id: b.id, fixed, mass: fixed ? 0 : b.mass ?? 1, friction: b.friction ?? 0.6, pieces, meshes: [], members: [b.id], centre_m: fixed && !c ? lo.map((v, k) => round((v + hi[k]) / 2, 1e6)) : b.at, ...(rgba(b.color) ? { rgba: rgba(b.color) } : {}) };
        if (c) {
            const mech = task.mechanisms?.[b.id] ?? {};
            const driven = (task.machines ?? []).some(m => m.clamp?.body === b.id);
            const spring = c.motor && !driven ? { stiffness: c.motor.stiffness, springref: c.motor.target ?? 0 } : {};
            out.joint = {
                type: c.type === 'prismatic' ? 'slide' : c.type === 'revolute' ? 'hinge' : (() => { throw Error(`constraint ${c.id}: a ${c.type} joint is not lowered (prismatic or revolute)`); })(),
                parent: c.a, axis: c.axis, anchor_m: b.at.map((v, i) => round(v + c.anchor_b[i], 1e6)), ...(c.limits ? { range: c.limits } : {}),
                damping: c.motor?.damping ?? mech.damping ?? 0, frictionloss: mech.friction_n ?? 0, ...spring,
                ...(driven ? { drive: { kp: c.motor?.stiffness ?? 3000, kv: c.motor?.damping ?? 60, force_n: mech.force_n ?? 150 } } : {}),
                ...((task.machines ?? []).some(m => m.door?.lock && (m.door.bodies ?? [m.door.body]).includes(b.id)) ? { lock: true } : {}),
            };
            out.fixed = false;
            out.mass = b.mass ?? 1;
        }
        return out;
    });
    const machines = (task.machines ?? []).map(({ operate, ...m }) => ({ ...m, cycle_s: cycles[m.id] ?? m.cycle_s, ...(m.fixture ? { fixture: { ...m.fixture, parts: m.fixture.parts ?? [...parts] } } : {}) }));
    const contacts = [];
    for (const r of robotsOf(task))
        for (const side of ['right', 'left'])
            if (parts.size)
                contacts.push({ id: `${r.unit}-${side}-hand`, a: [`${r.unit}/${side}_hand_*`, `${r.unit}/${side}_wrist_yaw_link`], b: [...parts], friction: 1.0 });
    return {
        of, title: task.title, started, by, controller_note: 'the G1 skills of packages/domain/world/g1-skills.js, compiled into a program for the whole-body controller (scripts/hardware/wbc.py)',
        seconds: seconds ?? 0, record_hz: 30,
        options: { timestep: 0.001, integrator: 'implicitfast', cone: 'elliptic', solver: 'newton', impratio: 10, iterations: 100 },
        ground: { z: 0, friction: 0.9 },
        // the task's camera, and one nearer the first robot's hands from its right and front
        ...(task.camera ? { camera: [...task.camera, nearCamera(robotsOf(task)[0])] } : {}),
        units: robotsOf(task).map(r => ({ id: r.unit, mjcf: units[r.unit].mjcf, position_m: [...r.at_m, 0], yaw_rad: (r.heading_deg ?? 0) * Math.PI / 180, frame_m: units[r.unit].frame_m })),
        bodies, soft: [], contacts, machines, movers: task.movers ?? [], zones: task.zones ?? [], safety: task.safety ?? { person_m: 0.5 },
        programs,
    };
}

/** A camera 1.4 m from a robot's work, from its right and front, as wide as the task's. */
function nearCamera(r) {
    const yaw = (r.heading_deg ?? 0) * Math.PI / 180, at = [r.at_m[0] + 0.3 * Math.cos(yaw), r.at_m[1] + 0.3 * Math.sin(yaw), 0.9];
    return { lookat_m: at.map(v => round(v, 1000)), distance_m: 1.4, azimuth_deg: round(((r.heading_deg ?? 0) + 135) % 360, 10), elevation_deg: -20, width: 960, height: 540 };
}

// ── judging a run ───────────────────────────────────────────────────────────────────────────────────────────────────
const inBox = (p, z) => p && z.centre_m.every((c, i) => Math.abs(p[i] - c) <= z.half_m[i] + 1e-9);
/**
 * Each predicate of a task judged against a run's result (physics_run.py's `result`) (pure). → [{ predicate, holds,
 * value }].
 */
export function judge(predicates, result) {
    const fin = result.final ?? {}, mach = result.machines ?? {}, robots = result.robots ?? {}, measures = result.measures ?? {};
    return (predicates ?? []).map(p => {
        let holds = false, value = null;
        if (p.part !== undefined && p.in) {
            // in a box, or in any of a list of boxes
            value = fin[p.part]?.at_m ?? null;
            holds = (Array.isArray(p.in) ? p.in : [p.in]).some(z => inBox(value, z));
        }
        else if (p.robot !== undefined && p.at) {
            value = measures[p.robot]?.root_end_m ?? null;
            holds = !!value && p.at.centre_m.every((c, i) => Math.abs(value[i] - c) <= p.at.half_m[i]);
        }
        else if (p.part !== undefined && p.processed_by) {
            value = (mach[p.processed_by]?.processed ?? []).map(x => x.part);
            holds = value.includes(p.part);
        }
        else if (p.part !== undefined && finite(p.below_m)) {
            value = fin[p.part]?.at_m?.[2] ?? null;
            holds = value !== null && value < p.below_m;
        }
        else if (p.part !== undefined && finite(p.upright_deg)) {
            const q = fin[p.part]?.q;
            value = q ? round(Math.acos(Math.min(1, 1 - 2 * (q[0] * q[0] + q[1] * q[1]))) * 180 / Math.PI, 10) : null;
            holds = value !== null && value <= p.upright_deg;
        }
        else if (p.machine !== undefined && p.state !== undefined) {
            value = mach[p.machine]?.state ?? null;
            holds = (Array.isArray(p.state) ? p.state : [p.state]).includes(value);
        }
        else if (p.machine !== undefined && finite(p.cycles_gte)) {
            value = mach[p.machine]?.cycles ?? 0;
            holds = value >= p.cycles_gte;
        }
        else if (p.refused !== undefined) {
            value = (mach[p.refused]?.refusals ?? []).length;
            holds = value > 0;
        }
        else if (p.body !== undefined) {
            value = fin[p.body]?.joint ?? null;
            holds = value !== null && (p.joint_le === undefined || value <= p.joint_le) && (p.joint_ge === undefined || value >= p.joint_ge);
        }
        else if (p.robot !== undefined && p.stood !== undefined) {
            value = robots[p.robot]?.stood ?? null;
            holds = value === p.stood;
        }
        else if (p.fell) {
            value = result.fell ?? null;
            holds = !!result.fell;
        }
        else if (finite(p.violations_gt)) {
            value = Object.values(measures).reduce((s, m) => s + (m.violations?.length ?? 0), 0);
            holds = value > p.violations_gt;
        }
        else if (finite(p.collisions_over_n)) {
            value = Object.values(measures).reduce((s, m) => s + (m.collisions ?? []).filter(c => c.n > p.collisions_over_n).length, 0);
            holds = value > 0;
        }
        else if (finite(p.seconds_gt)) {
            value = result.seconds ?? null;
            holds = value !== null && value > p.seconds_gt;
        }
        else
            throw Error(`a predicate the judge does not know: ${JSON.stringify(p)}`);
        return { predicate: p, holds, value };
    });
}
/**
 * A run of a task judged (pure): it succeeds when every success predicate holds, no failure predicate holds, no robot
 * fell, and it ended within the task's time limit. → { success, checks, failures, why }.
 */
export function evaluateRun(task, result) {
    const checks = judge(task.success, result);
    const failures = judge([...(task.failure ?? []), { fell: true }, { seconds_gt: task.constraints.time_limit_s }, ...(task.constraints.no_violations ? [{ violations_gt: 0 }] : []),
        ...(finite(task.constraints.max_collision_n) ? [{ collisions_over_n: task.constraints.max_collision_n }] : [])], result);
    const missed = checks.filter(c => !c.holds), hit = failures.filter(f => f.holds);
    const why = [...missed.map(c => `not ${JSON.stringify(c.predicate)} (it was ${JSON.stringify(c.value)})`), ...hit.map(f => `${JSON.stringify(f.predicate)} (it was ${JSON.stringify(f.value)})`)];
    return { success: !missed.length && !hit.length, checks, failures, why };
}

/**
 * What a run measured, for the benchmark (pure): simulated seconds, collisions (count and peak force), safety
 * violations, energy (J, the motors' |τ q̇| integrated), trajectory efficiency (the straight line between where the
 * root started and ended over the path it walked, and each hand's path length), handling failures (holds that slipped
 * or lost their part, regrasps, drops), and throughput (parts processed or placed per hour of simulated time).
 */
export function runMeasures(task, result, evaluation) {
    const ms = Object.values(result.measures ?? {}), robots = Object.values(result.robots ?? {});
    const holds = result.holds ?? [];
    const lost = holds.filter(h => !h.superseded && h.held === false).length;
    const done = (task.success ?? []).filter(p => p.part !== undefined && (p.in || p.processed_by)).length;
    const seconds = result.seconds ?? 0;
    const root = ms.reduce((s, m) => s + (m.root_path_m ?? 0), 0);
    const straight = ms.reduce((s, m) => s + (m.root_travel_m ?? 0), 0);
    return {
        success: evaluation.success,
        seconds: round(seconds, 100),
        collisions: ms.reduce((s, m) => s + (m.collisions?.length ?? 0), 0),
        peak_collision_n: Math.max(0, ...ms.map(m => m.peak_collision_n ?? 0)),
        violations: ms.reduce((s, m) => s + (m.violations?.length ?? 0), 0),
        energy_j: round(ms.reduce((s, m) => s + (m.energy_j ?? 0), 0), 10),
        root_path_m: round(root, 1000),
        hand_path_m: round(ms.reduce((s, m) => s + Object.values(m.hand_path_m ?? {}).reduce((a, b) => a + b, 0), 0), 1000),
        trajectory_efficiency: root > 0.05 ? round(Math.min(1, straight / root), 1000) : null,
        handling_failures: lost + robots.reduce((s, r) => s + (r.regrasps ?? 0), 0) + robots.reduce((s, r) => s + (r.events ?? []).filter(e => e.event === 'dropped').length, 0),
        throughput_per_h: evaluation.success && seconds > 0 ? round(done * 3600 / seconds, 10) : 0,
    };
}

/** A benchmark's summary over its runs (pure): per task and over all, the success rate and the mean of each measure. */
export function benchSummary(runs) {
    const mean = xs => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 100) : null);
    const group = rs => {
        const ok = rs.filter(r => r.measures.success);
        return {
            runs: rs.length, successes: ok.length, success_rate: rs.length ? round(ok.length / rs.length, 1000) : 0,
            seconds: mean(rs.map(r => r.measures.seconds)), collisions: mean(rs.map(r => r.measures.collisions)), violations: mean(rs.map(r => r.measures.violations)),
            energy_j: mean(rs.map(r => r.measures.energy_j)), trajectory_efficiency: mean(rs.map(r => r.measures.trajectory_efficiency).filter(finite)),
            handling_failures: mean(rs.map(r => r.measures.handling_failures)), throughput_per_h: mean(ok.map(r => r.measures.throughput_per_h)),
        };
    };
    const tasks = {};
    for (const r of runs)
        (tasks[r.task] ??= []).push(r);
    return { all: group(runs), tasks: Object.fromEntries(Object.entries(tasks).map(([k, rs]) => [k, group(rs)])) };
}

/**
 * What a model agent is handed to plan a trial (pure): the task, what stands at the station where (each part's centre,
 * size and mass, each place, each affordance and machine), where the robot stands, the skills and their fields, the
 * limits the compiler holds a plan to, and what to write: `plan.json`, a list of skills (or { <unit>: [skills] } when
 * the task has more than one robot). The agent sees the station as a perception system would report it, the same
 * facts the scripted policy plans from.
 */
export function agentBrief(task, scene) {
    const f = v => (Array.isArray(v) ? `[${v.map(x => round(x, 1000)).join(', ')}]` : String(v));
    const parts = new Set(task.parts ?? []);
    const lines = [
        `# ${task.title}`,
        '',
        `You plan the work of a Unitree G1 humanoid with two Dex3-1 hands at a station of the ${task.factory} factory. Write the plan as JSON to plan.json in this folder, then stop. Do not run anything else.`,
        '',
        '## The task',
        ...(task.objectives ?? []).map(o => `- ${o}`),
        '',
        '## The station (metres, the world frame: x forward from the robot, y to its left, z up)',
        ...robotsOf(task).map(r => `- robot ${r.unit} stands at ${f(r.at_m)}, heading ${r.heading_deg ?? 0} degrees`),
        ...(scene.bodies ?? []).filter(b => parts.has(b.id)).map(b => `- part ${b.id}: centre ${f(b.at)}, ${b.shape.type === 'box' ? `size ${f([2 * b.shape.hx, 2 * b.shape.hy, 2 * b.shape.hz])}` : 'a tote (two palms)'}, ${b.mass} kg`),
        ...Object.entries(task.places ?? {}).map(([k, p]) => `- place "${k}" (write it as "at": "${k}"): a part's centre there is ${f(p)}`),
        ...Object.entries(task.affordances ?? {}).map(([k, a]) => `- affordance ${k}: push ${a.body} along ${f(a.dir)} by ${a.travel_mm} mm${a.hand ? ` (the ${a.hand} hand)` : ''}`),
        ...(task.machines ?? []).map(m => `- machine ${m.id} (${m.kind}): states starved, ready, active, blocked; its door must be closed to start; it is done when its state is blocked${m.operate ? `; its door opens by ${m.operate.open.join(' and ')}, closes by ${m.operate.close.join(' and ')}, starts by ${m.operate.start}, loads at place ${m.operate.load}` : ''}`),
        ...(task.zones ?? []).map(z => `- zone ${z.id} (${z.kind}): centre ${f(z.centre_m)}, half size ${f(z.half_m)}`),
        ...(task.movers ?? []).map(m => `- a ${m.kind} (${m.id}) moves through the station`),
        '',
        '## The skills (each an object with `skill` and its fields)',
        '- { "skill": "walk", "to": [x, y], "heading_deg"?: n }: walk until the feet\'s midpoint is there',
        '- { "skill": "turn", "heading_deg": n }',
        '- { "skill": "pick", "part": id, "hand"?: "right" | "left", "at_mm"?: [x, y, z] }: one hand pinches a part 20 to 55 mm across from above',
        '- { "skill": "pick_both", "part": id }: both palms press a part 120 to 420 mm across',
        '- { "skill": "place", "part": id, "at": place | [x, y, z], "hand"?, "release"?: false } and { "skill": "place_both", "part": id, "at": place | [x, y, z] }',
        '- { "skill": "push", "affordance": id }: a door leaf, a drawer, a button',
        '- { "skill": "wait", "machine": id, "state": s, "wait_s"?: n } | { "skill": "wait", "clear": zone } | { "skill": "wait", "robot": unit, "step": id }',
        '- { "skill": "branch", "if": { "machine": id, "signal": s, "eq"?: true }, "then": [skills], "else": [skills] }',
        '- { "skill": "take", "part": id, "hand"? }, { "skill": "give", "part": id, "until": { "robot": unit, "step": id } }, { "skill": "home" }',
        '',
        '## The limits',
        `- The task allows: ${(task.allowed ?? []).join(', ')}. It must end within ${task.constraints.time_limit_s} s.`,
        '- A hand reaches 0.50 m from its shoulder (0.10 m to its side of the robot, 1.065 m up). Walk nearer first when a part or a place is farther.',
        '- A pinch holds at most 1.9 kg, two palms 3.2 kg. A part must be held before it is placed.',
        '- A plan the compiler refuses is a failed trial: the refusal names the skill and the limit.',
        '',
        'Write plan.json now.',
    ];
    return lines.join('\n');
}
