/**
 * THE HUMANOID HARNESS (docs/formats.md § a person in the scene): the controller of a person (or any humanoid of
 * bodies with the joints below), a policy of the scene (`kind: "humanoid"`, an agent of the run, `agent:policy-<id>`).
 * It reads its unit's goal channel and does what the goal says, by motor targets of its unit's joints (`motors`) and
 * the heading of its balance aid (`assist`): nothing else moves the person. The goals:
 *
 *   { do: "walk",  route: [[x, y], …], speed? }     walk through each point (metres), and stop at the last
 *   { do: "step",  to: [x, y], heading? }             step there without turning (sideways, back): a side-step
 *   { do: "turn",  heading }                          turn on the spot to face `heading` (radians about z, from +x)
 *   { do: "sit",   seat: [x, y, z], facing }          stand in front of the seat with its back to it, then sit down
 *   { do: "stand" }                                   stand up (from a seat) and stand
 *   { do: "idle",  activity?: type | look | still | talk | assemble | examine | pick, seconds?, at?: [x, y, z],
 *                  with?: unit, to?: [x, y, z] }
 *                                                     type at a keyboard (`at`: its hands reach it, seated or
 *                                                     standing), look about (or at `at`), keep still, talk with
 *                                                     someone (`with`: it faces and looks at them, its hands moving
 *                                                     as it speaks); at a bench: assemble (both hands at `at`, the
 *                                                     right driving a tool, the head down to the work), examine (a
 *                                                     part held up at `at`, turned and looked over), pick (the
 *                                                     right hand into the bin at `at` and back to `to`, again);
 *                                                     at a desk: write (a pen in the right hand along lines on the
 *                                                     pad at `at`, the left hand holding it), page (reading the
 *                                                     papers at `at`, the right hand turning a page now and then)
 *   { do: "reach", at: [x, y, z], hand?: left | right | both, seconds? }   reach a point with a hand, leaning to it
 *   { do: "steer", forward?, side?, heading, pitch?, crouch?, seconds? }
 *                                                     walk as a hand steers it (the walker, docs/fpv-walker.md): forward
 *                                                     (−0.5 to 1.6 m/s) and to its left (−0.3 to 0.3 m/s) along
 *                                                     `heading`, the head nodded by `pitch`, knees bent when `crouch`;
 *                                                     after `seconds` (0.5 when none, at most 2) with no newer steer, it
 *                                                     stands and the goal is done
 *
 * Its joints are a person's (the avatar's ball joints at the shoulders and hips, a spine and a neck that bend, lean
 * and twist, wrists and ankles of two axes): walking steps aside past someone coming the other way or standing in its
 * way, its head turns to what it looks at, its arms reach by inverse kinematics.
 *
 * A goal comes from its own `routine` (the scripted harness: each goal in turn, the next when one is done, again when
 * `repeat`), each given as a `goal` command it records with `plan: { policy, step }`; or from anyone else with a grant
 * on the unit (a scene agent, a person). A goal that is not its own takes the person over: the routine waits, the goal
 * is done, and the person stands (or sits) where it is. Every act is recorded as the policy's command before the
 * engine has it, so a replay needs no policy.
 *
 * Balance: the person's pelvis declares a balance aid (sim-engine.js applyAssists): a torque that keeps it upright and
 * turns it to the heading the harness gives. Legs, contacts and friction do the rest: the feet push the body along.
 *
 * Pure: no DOM, no network, no engine.
 */
import { bodyId, selfMovingUnits } from './sim-bodies.js';
import { bodyIndex } from './sim.js';
import { mapFor, planWalk, clearance, routineProblems } from './sim-paths.js';
import { VEHICLE_GOALS, vehicleGoalProblem } from './sim-vehicles.js';
import { programProblem } from './sim-skills.js';
import { emotionFaceWeights, breathPostureDelta } from './sim-human-state.js';

export const GOAL_KINDS = Object.freeze(['walk', 'step', 'steer', 'turn', 'sit', 'stand', 'idle', 'reach', 'take', 'put', 'push', 'jack', 'press', 'inspect', 'hand', 'ride', 'get-off']);
/** The goals of a person's work (docs/formats.md § a factory floor, "a worker's actions"): each needs a body to act on. */
export const JOB_GOALS = Object.freeze(['take', 'push', 'jack', 'inspect', 'hand', 'ride']);
const ACTIVITIES = ['type', 'look', 'still', 'talk', 'assemble', 'examine', 'pick', 'write', 'page'];
/** The fields each goal may have (besides `do`, `plan` and `task`, the dispatcher's token said back on its status). */
const GOAL_FIELDS = { walk: ['route', 'speed'], step: ['to', 'heading'], steer: ['forward', 'side', 'heading', 'pitch', 'crouch', 'seconds'], turn: ['heading'], sit: ['seat', 'facing'], stand: [], idle: ['activity', 'seconds', 'at', 'with', 'to'], reach: ['at', 'hand', 'seconds'],
    take: ['body', 'hands', 'level'], put: ['at'], push: ['body', 'handle'], jack: ['body', 'handle'], press: ['at'], inspect: ['body', 'seconds'], hand: ['body', 'to'], ride: ['body', 'at', 'standing'], 'get-off': ['to'] };
const finite = Number.isFinite;
const xy = p => Array.isArray(p) && p.length === 2 && p.every(finite);
const xyz = p => Array.isArray(p) && p.length === 3 && p.every(finite);
/** A goal's problem (the `goal` command's fields but `verb` and `unit`), or null. */
export function goalProblem(g) {
    // A G1's program of skills (a floor's task for it) is its skills executor's: sim-skills.js.
    if (g.do === 'program')
        return Object.keys(g).every(k => ['verb', 'unit', 'do', 'program', 'task', 'plan'].includes(k)) ? programProblem(g.program) && `program goal: ${programProblem(g.program)}` : 'a program goal has do, program and task';
    // A vehicle's goals (drive, dock, lift, stop) are its controller's: sim-vehicles.js.
    if (VEHICLE_GOALS.includes(g.do))
        return vehicleGoalProblem(g);
    if (!GOAL_KINDS.includes(g.do))
        return `goal do is one of ${GOAL_KINDS.join(', ')}`;
    for (const k of Object.keys(g))
        if (!['verb', 'unit', 'do', 'plan', 'task', ...GOAL_FIELDS[g.do]].includes(k))
            return `a ${g.do} goal has no field ${k} (it has ${['do', ...GOAL_FIELDS[g.do], 'plan', 'task'].join(', ')})`;
    if (g.do === 'walk' && !(Array.isArray(g.route) && g.route.length >= 1 && g.route.length <= 64 && g.route.every(xy)))
        return 'walk needs a route: 1 to 64 points [x, y] (metres)';
    if (g.speed !== undefined && !(finite(g.speed) && g.speed > 0 && g.speed <= 1.6))
        return 'walk speed is metres a second, above 0 and at most 1.6';
    if (g.do === 'step' && !xy(g.to))
        return 'step needs to [x, y] (metres): where it steps without turning';
    if ((g.do === 'turn' || (g.do === 'step' && g.heading !== undefined)) && !finite(g.heading))
        return `${g.do === 'turn' ? 'turn needs' : 'step\'s'} a heading (radians about z, from +x)`;
    if (g.do === 'steer') {
        const p = steerProblem(g);
        if (p)
            return p;
    }
    if (g.do === 'sit' && !(xyz(g.seat) && finite(g.facing)))
        return 'sit needs a seat [x, y, z] (where it sits, metres) and facing (the heading it sits facing, radians)';
    if (g.activity !== undefined && !ACTIVITIES.includes(g.activity))
        return `idle activity is one of ${ACTIVITIES.join(', ')}`;
    if (g.do === 'idle' && g.at !== undefined && !xyz(g.at))
        return 'idle at is [x, y, z] (metres): the keyboard it types at, the point it looks at, or where its hands work';
    if (g.do === 'idle' && ['assemble', 'examine', 'pick', 'write', 'page'].includes(g.activity) && !xyz(g.at))
        return `idle ${g.activity} needs at [x, y, z] (metres): ${{ pick: 'the bin it picks from', write: 'the pad it writes on', page: 'the papers it reads' }[g.activity] ?? 'where its hands work'}`;
    if (g.do === 'idle' && g.to !== undefined && !(g.activity === 'pick' && xyz(g.to)))
        return 'idle to belongs to pick (activity: "pick"): [x, y, z], where it puts what it picks';
    if (g.with !== undefined && !(typeof g.with === 'string' && g.with))
        return 'idle with names the unit it talks with';
    if (g.with !== undefined && g.activity !== 'talk')
        return 'idle with belongs to talk (activity: "talk")';
    if (g.do === 'reach' && !xyz(g.at))
        return 'reach needs at [x, y, z] (metres): the point its hand goes to';
    if (g.hand !== undefined && !['left', 'right', 'both'].includes(g.hand))
        return 'reach hand is left, right or both';
    if (g.seconds !== undefined && !(finite(g.seconds) && g.seconds > 0))
        return 'seconds is a positive number';
    if (g.plan !== undefined && !(g.plan && typeof g.plan.policy === 'string' && Number.isInteger(g.plan.step)))
        return 'plan is { policy, step }';
    if (JOB_GOALS.includes(g.do) && typeof g.body !== 'string')
        return `${g.do} needs a body (what it takes, pushes, steers, inspects, hands over or rides on)`;
    if (g.hands !== undefined && !['both', 'left', 'right'].includes(g.hands))
        return 'hands is both, left or right';
    if (g.level !== undefined && typeof g.level !== 'boolean')
        return 'take level is true or false (two palms bring it in hanging and hold it level)';
    if (g.do === 'press' && !(Array.isArray(g.at) && g.at.length === 3 && g.at.every(finite)))
        return 'press needs at [x, y, z] (metres): the button';
    if (g.do === 'put' && g.at !== undefined && !xyz(g.at))
        return 'at is [x, y, z] (metres)';
    if (g.handle !== undefined && !(Array.isArray(g.handle) && g.handle.length === 3 && g.handle.every(finite)))
        return 'handle is [x, y, z] (metres): where the hands close on it';
    if (g.do === 'hand' && typeof g.to !== 'string')
        return 'hand needs to (the unit it hands the body to)';
    if (g.do === 'ride' && g.at !== undefined && !xyz(g.at))
        return 'ride at is [x, y, z] (metres): where its hips go on the seat or above the platform';
    if (g.standing !== undefined && typeof g.standing !== 'boolean')
        return 'ride standing is true or false (on a stand-up platform)';
    if (g.do === 'get-off' && !xy(g.to))
        return 'get-off needs to [x, y] (metres): where it steps down to, beside its vehicle';
    return null;
}

/**
 * The ranges of a steer goal (docs/fpv-walker.md § the `steer` goal): its speeds (m/s, along its heading and to its
 * left) and how long it holds (s). Its pitch's range is its neck's (`neck_nod`), which the engine checks against the
 * unit it steers (sim-engine.js).
 */
export const STEER = Object.freeze({ forward: [-0.5, 1.6], side: [-0.3, 0.3], seconds: 2, hold: 0.5 });
function steerProblem(g) {
    if (!finite(g.heading))
        return 'steer needs a heading (radians about z, from +x): where the body faces';
    for (const k of ['forward', 'side'])
        if (g[k] !== undefined && !(finite(g[k]) && g[k] >= STEER[k][0] && g[k] <= STEER[k][1]))
            return `steer ${k} is metres a second ${k === 'side' ? 'to its left ' : 'along its heading '}from ${STEER[k][0]} to ${STEER[k][1]}`;
    if (g.pitch !== undefined && !finite(g.pitch))
        return 'steer pitch is the head\'s nod (radians, positive down), within its neck\'s range';
    if (g.crouch !== undefined && typeof g.crouch !== 'boolean')
        return 'steer crouch is true or false (walk and stand with bent knees)';
    if (g.seconds !== undefined && !(finite(g.seconds) && g.seconds > 0 && g.seconds <= STEER.seconds))
        return `steer seconds is how long it holds: over 0, at most ${STEER.seconds}`;
    return null;
}

/** The joints a humanoid of this harness has (each `<unit>-<joint>`), and its bodies. */
export const HUMANOID_JOINTS = Object.freeze(['spine_lower', 'spine_lower_lean', 'spine_lower_twist', 'spine_upper', 'spine_upper_lean', 'spine_upper_twist', 'neck_turn', 'neck_nod', 'neck_lean',
    ...['l', 'r'].flatMap(s => [`shoulder_${s}`, `shoulder_${s}_abduct`, `shoulder_${s}_twist`, `elbow_${s}`, `wrist_${s}`, `wrist_${s}_deviate`, `hip_${s}`, `hip_${s}_abduct`, `hip_${s}_twist`, `knee_${s}`, `ankle_${s}`, `ankle_${s}_roll`])]);
/** Problems of a humanoid policy's spec against the scene's units of bodies and constraints. */
export function humanoidProblems(p, { constraints, units }) {
    const out = [];
    for (const k of Object.keys(p))
        if (!['id', 'kind', 'hz', 'lookahead', 'unit', 'routine', 'repeat'].includes(k))
            out.push(`policy ${p.id}: unknown field ${k}`);
    if (!units.has(p.unit))
        out.push(`policy ${p.id}: unit ${p.unit} is no robot of bodies of this scene`);
    else
        for (const j of HUMANOID_JOINTS)
            if (!constraints.has(bodyId(p.unit, j)))
                out.push(`policy ${p.id}: ${p.unit} has no joint ${j} (a humanoid harness drives ${HUMANOID_JOINTS.join(', ')})`);
    if (p.routine !== undefined) {
        if (!Array.isArray(p.routine) || !p.routine.length)
            out.push(`policy ${p.id}: routine is a list of goals`);
        else
            p.routine.forEach((g, i) => {
                // A step of the routine is a goal, and how long to wait once it is done (`wait`, seconds).
                const { wait, ...goal } = g && typeof g === 'object' ? g : {};
                const no = !g || typeof g !== 'object' ? 'a goal is an object' : wait !== undefined && !(finite(wait) && wait >= 0) ? 'wait is seconds, 0 or more' : goalProblem(goal);
                if (no)
                    out.push(`policy ${p.id}: routine[${i}]: ${no}`);
            });
    }
    if (p.repeat !== undefined && typeof p.repeat !== 'boolean')
        out.push(`policy ${p.id}: repeat is true or false`);
    return out;
}

// ── the controller ─────────────────────────────────────────────────────────────────────────────────────────────────
/** How far ahead along its way (m) a walker steers to. */
const WAY_LOOK = 0.45;
/** Which map a way was planned on (a map is made again when furniture moves): a way round people is its own. */
const mapKeyOf = m => m.key ?? 'aside';
const minjerk = s => { const x = Math.min(1, Math.max(0, s)); return x * x * x * (10 - 15 * x + 6 * x * x); };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const lerp = (a, b, k) => a + (b - a) * k;
const rotq = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
/** The harness's numbers: the gait's cycle (s), the share of it a foot is down, the foot's lift (m), how fast it turns
 *  (rad/s), the walking speed when a goal gives none (m/s), how long sitting down, standing up, leaning to rise and a
 *  reach take (s), and how fast it side-steps (m/s). */
export const HUMANOID_GAIT = Object.freeze({ period: 1.1, duty: 0.6, lift: 0.07, turn: 1.4, speed: 0.7, sit: 2.2, rise: 2.4, lean: 0.8, side: 0.3, reach: 1.2 });
/**
 * Where a sitter stands before it sits (`goal`: a `sit`; `thigh`: its thigh's length, m): `stand`, its place with its back
 * to the seat (its calves at the seat's front), and `pre`, 30 cm further out, where it walks to and turns round.
 */
export function seatApproach(goal, thigh) {
    const f = [Math.cos(goal.facing), Math.sin(goal.facing)], stand = [goal.seat[0] + f[0] * thigh * 0.95, goal.seat[1] + f[1] * thigh * 0.95];
    return { stand, pre: [stand[0] + f[0] * 0.3, stand[1] + f[1] * 0.3] };
}
/** A person's thigh (m): from its hip joint to its knee joint, as its constraints place them. */
export function thighOf(scene, unit) {
    const c = name => (scene.constraints ?? []).find(x => x.id === bodyId(unit, name));
    const k = c('knee_l'), h = c('hip_l');
    return k && h ? Math.hypot(k.anchor_a[0] - h.anchor_b[0], k.anchor_a[1] - h.anchor_b[1], k.anchor_a[2] - h.anchor_b[2]) : null;
}
/**
 * The people of a placed scene sent where they cannot go (docs/formats.md § a person in the scene, "a check when it is
 * built"): each humanoid routine walked on the floor's map from where its person stands, its walks' points and the place
 * in front of each seat it sits on. → [{ person, policy, goal, do, at, why: 'inside' | 'no way' }].
 */
export function humanoidRouteProblems(scene) {
    const pelvis = new Map((scene.bodies ?? []).filter(b => b.assist && b.unit).map(b => [b.unit, b.at]));
    return routineProblems(scene, { startOf: unit => pelvis.get(unit) ?? null, seatApproach: (g, unit) => seatApproach(g, thighOf(scene, unit)) });
}
/** The standing pose (rad): knees a little bent, the feet flat, every other turn at its rest. */
const STAND = { ...Object.fromEntries(HUMANOID_JOINTS.map(j => [j, 0])), spine_lower: 0.02, shoulder_l: 0.03, elbow_l: 0.18, hip_l: 0.08, knee_l: 0.16, ankle_l: 0.08, shoulder_r: 0.03, elbow_r: 0.18, hip_r: 0.08, knee_r: 0.16, ankle_r: 0.08 };
/** Seated (rad): hips and knees at about a right angle, the feet flat, the torso upright. */
const SEATED = { ...STAND, spine_lower: 0.05, hip_l: 1.45, knee_l: 1.45, ankle_l: 0, hip_r: 1.45, knee_r: 1.45, ankle_r: 0, shoulder_l: 0.1, elbow_l: 0.5, shoulder_r: 0.1, elbow_r: 0.5 };
/** At a keyboard (rad), seated: the forearms level and forward, the head a little down. */
const TYPING = { spine_lower: 0.08, spine_upper: 0.04, shoulder_l: 0.85, elbow_l: 0.75, shoulder_r: 0.85, elbow_r: 0.75 };
/**
 * How far a person started seated holds its hips short of their starting angle, so it leans back on a backrest (rad).
 * Further (0.15 rad and more, or a softer spring wound further), its pelvis turned back on the seat and lifted off it.
 */
const SEAT_RECLINE = 0.1;
/** A step's slowest pace toward its point (m/s), and how near the point it is there (m). */
const STEP_MIN = 0.2, STEP_THERE = 0.04;
const FEET = ['foot_l', 'foot_r'];
/**
 * A steered walk's cadence: its strides come faster as it goes faster (rate = (speed / G.speed)^power, at least 1, so
 * at 1.6 m/s about 1.5 strides for each of the gait's own); kept at G.period, a stride at 1.6 m/s would ask a step of
 * 0.9 m, past what a leg reaches. `ramp`: how fast the rate changes (per second).
 */
const CADENCE = Object.freeze({ power: 0.5, ramp: 1 });
/** How fast a steered walk changes its speed (m/s²) and turns to its heading (rad/s). */
const STEER_ACCEL = 1.5, STEER_TURN = 1.4;
/** A steered walk's drift across its heading: read over `tau` seconds, stepped back by `gain` of it. */
const DRIFT = Object.freeze({ tau: 1, gain: 1 });
/** A crouch: the hips `drop` lower (m), the trunk leaning `lean` (rad) over the feet, reached at `ramp` a second. */
const CROUCH = Object.freeze({ drop: 0.15, lean: 0.25, ramp: 1.5 });
/**
 * Two people passing (m): it never steps nearer to anyone within `space` of it (`work` stepping to where it works). One
 * coming toward it in its lane (from `ahead` until `behind` it, under `across` to the side) is passed; of two, the later
 * unit by name stands still from `stand` ahead while the other comes nearer (5 cm in `wait_s`), and the other steps
 * across to `gap` apart (into `room` only), slowing, and within `near` of them only stepping across. Someone close ahead
 * it edges past, and within `close` of them only steps across until `clear` of them. Another whose way crosses its own
 * within `cross_s` seconds, coming nearer than `miss`, is given way to by the one behind. A walk that ends where someone
 * stands ends `end` short of them.
 */
const PASS = Object.freeze({ space: 0.8, work: 0.55, ahead: 4, behind: 0.6, across: 0.9, stand: 3, wait_s: 2, gap: 0.8, near: 1.2, room: 0.45, close: 0.9, clear: 0.5, end: 1.0, cross_s: 2.5, miss: 0.7 });
/** How far behind the near face of what it put the palms come back to before the arms go down (m). */
const PUT_CLEAR = 0.1;
/** The furthest in front of its hips its palms come back to before they go down (m). */
const PUT_CLOSE = 0.12;
/** Where its palms come down to after a put: beside its hips, out from its middle and up from its pelvis (m). */
const PUT_HIPS = [0.24, -0.08];
/**
 * How far below its shoulders a person's palms put what they carry without a squat (m: a place's centre 0.9 m high
 * standing), and its deepest knee bend in a squat (rad).
 */
const PUT_REACH = 0.45, SQUAT_KNEE = 2.1, SQUAT_LEAN = 0.3, SQUAT_ANKLE = 0.45, SPINE_LEAN = 0.9;
/** The deepest a take squats (m of the shoulders): a load lower than that is a lift from the floor, not a take. */
const TAKE_DROP_MAX = 0.55;
/**
 * How much of a low take's drop its knees take (the rest a stoop from the hips): squatting whole in front of a flow
 * rack's bottom bed, the knees met the bed's front and pushed the person back out of reach.
 */
const TAKE_KNEES = 0.4;
/**
 * A take squats only for a load more than TAKE_SQUAT_DROP (m) below what its palms reach standing: a parcel on a lane
 * 0.8 m up, taken squatting, was carried and put lower than the put's own squat and half-kneel reached.
 */
const TAKE_SQUAT_DROP = 0.3;
/**
 * A take from inside a slot (the bed above over the load's near face): from the half-kneel when its shoulders come down
 * more than TAKE_KNEEL_DROP (m) for it, the right foot swung TAKE_KNEEL_BACK (m at a 0.9 m leg) back; out of the slot
 * over its lip, drawn in for TAKE_PULL s, then stood up and backed out (TAKE_BACK_MAX m at most) until it is TAKE_CLEAR (m)
 * past the face of what is over it.
 */
const TAKE_KNEEL_DROP = 0.15, TAKE_KNEEL_BACK = 0.35, TAKE_CLEAR = 0.03, TAKE_PULL = 1.6, TAKE_BACK_MAX = 0.8;
/**
 * A case whose middle is more than DRAW_FROM (m) inside its slot's lip is first drawn toward the person by its front, as a
 * picker slides a case to the front of a flow bed before lifting it: gripped DRAW_AT (m) behind its near face, drawn over
 * the lip until its middle is DRAW_KEEP (m) behind the lip's face (its back still on the bed), and gripped again at its
 * middle one hand at a time (REGRIP_T s each), the other holding it. Gripped at its middle where it stood, a 0.6 m
 * case's grips were 0.3 m inside the face: the forearms came down on its near top edge, and the palms stopped 8 to 9 cm
 * wide of it. Let go with both hands on the lip, a case slid 0.17 m back along the bed.
 */
const DRAW_AT = 0.1, DRAW_KEEP = 0.15, DRAW_FROM = 0.25, DRAW_T = 1.4, REGRIP_T = 1.2;
/** How far out of its grip a palm comes in from, at most (m). */
const TAKE_WIDE = 0.07;
/** How far back of a slot's lip face the hips stand to kneel for it (m at a 0.9 m leg): the left knee comes down at the face. */
const KNEEL_STANCE = 0.38;
/**
 * The half-kneel of a low put, as loaders set down a trailer's bottom layer. A place whose centre is lower than
 * KNEEL_BELOW (m) is put from it, not from a squat: a squat reached a centre 17.5 cm up, deeper it threw the person, and
 * at 17.5 cm it threw the shortest look. Its timing (s): the lunge (the right foot's one swing back, on the left foot
 * alone) and down to the kneel. Knelt (rad): the right thigh leans KNEEL_THIGH forward of upright, the right foot is
 * pitched KNEEL_TOES (its toes back, under it), and the back leans KNEEL_HOLD_LEAN holding the load and KNEEL_LEAN
 * putting it. The place is KNEEL_SIDE (m) to the right of straight ahead, before the right knee and clear of the left
 * shin, and the right knee comes down KNEEL_GAP (m, at a 0.9 m leg) short of the load's near face. The arms may end
 * KNEEL_SHORT (m) above the place: the load drops that far.
 */
const KNEEL_BELOW = 0.2, KNEEL_LUNGE = 1.1, KNEEL_DOWN = 1.5, KNEEL_THIGH = 0.45, KNEEL_GAP = 0.11, KNEEL_SHORT = 0.04, KNEEL_SIDE = 0.1, KNEEL_TOES = -2.27, KNEEL_HOLD_LEAN = 0.15, KNEEL_LEAN = 0.9;
/** How high the bottom of what two hands carry is held, at least (m): over a cart's deck (0.97 m) and a bench, with the arms' sag. */
const CARRY_CLEAR = 1.05;
/** A load taken `level` is fixed in the right palm as it swings within LEVEL_TILT (rad) of upright, or after LEVEL_WAIT s. */
const LEVEL_TILT = 0.04, LEVEL_WAIT = 1.2;
/** Every turn of an arm, shoulder to hand. */
const ARM_JOINTS = ['l', 'r'].flatMap(sd => [`shoulder_${sd}`, `shoulder_${sd}_abduct`, `shoulder_${sd}_twist`, `elbow_${sd}`, `wrist_${sd}`, `wrist_${sd}_deviate`]);
/**
 * The palm of each hand (its own frame, m): the middle of its inner face, a centimetre toward the fingertips, where it
 * closes on a handle or a tote's side. The avatar's hand is one rigid piece (its rig has no finger joints), so a grip
 * is the palm turned to the grip and held there; nothing closes.
 */
const PALM = { l: [0, -0.038, -0.01], r: [0, 0.038, -0.01] };
/** Seated at a vehicle's controls (rad): hands forward on steering wheel rim & hydraulic lever, upright torso. */
const RIDING = { shoulder_l: 1.02, shoulder_l_abduct: 0.06, elbow_l: 0.68, wrist_l: 0.05, shoulder_r: 0.96, shoulder_r_abduct: 0.10, elbow_r: 0.74, wrist_r: 0, spine_lower: 0.04, spine_upper: 0.04 };
/** Seated leg angles while riding a vehicle: firm thigh/knee flexion keeping thighs cleanly on seat and boots on floorboard. */
const RIDE_LEGS = { hip_l: 1.54, knee_l: 1.34, hip_l_abduct: 0.12, ankle_l: -0.16, hip_r: 1.54, knee_r: 1.34, hip_r_abduct: 0.12, ankle_r: -0.16 };

/**
 * A humanoid harness, ready to act (sim-policies.js createPolicy). `ctx`: { scene (placed and resolved), layout }.
 * act({ t, frame, sensors }) → { commands, predict: {}, phase }.
 */
export function humanoid(spec, { layout, scene, grounds = null }) {
    const U = spec.unit, J = name => bodyId(U, name), G = HUMANOID_GAIT;
    // Each joint's turn by its id: a constraint's own, and each of its further turns (`dofs`) with its own limits and servo.
    const cons = new Map((scene.constraints ?? []).flatMap(c => [[c.id, c], ...(c.dofs ?? []).map(d => [d.id, { ...d, a: c.a, b: c.b }])])), C = name => cons.get(J(name));
    const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const L1 = len(C('knee_l').anchor_a, C('hip_l').anchor_b), L2 = len(C('ankle_l').anchor_a, C('knee_l').anchor_b);
    const legLen = L1 + L2, at = new Map(layout.bodies.map(b => [b.id, b.at])), jat = new Map((layout.joints ?? []).map(j => [j.id, j.at]));
    // Any body's pose in a frame, [x, y, z, qx, qy, qz, qw]: a body that moves by its columns, a fixed body (a shelf, a
    // rack's bed, a chair bolted down) by the pose the layout holds for it (world/sim.js simLayout); null for neither.
    const fixedPose = bodyIndex(layout).fixed;
    const poseIn = (fr, id) => { const o = at.get(id); return o !== undefined ? [fr[o], fr[o + 1], fr[o + 2], fr[o + 3], fr[o + 4], fr[o + 5], fr[o + 6]] : fixedPose.get(id) ?? null; };
    /**
     * The right foot's toe (forward, up; m) from its ankle, the foot flat: the front of its sole, where it stands knelt.
     * The foot's hull is in its own frame, which stands as the person's does.
     */
    const TOE = (() => {
        const sh = (scene.bodies ?? []).find(b => b.id === J('foot_r'))?.shape, a = C('ankle_r').anchor_b;
        const pts = sh?.type === 'hulls' ? sh.pieces.flat() : sh?.type === 'hull' ? sh.points : null;
        if (!pts?.length)
            return [0.2 * legLen / 0.9, -0.1 * legLen / 0.9];
        const low = Math.min(...pts.map(p => p[2])), toe = pts.filter(p => p[2] < low + 0.01).reduce((m, p) => (p[0] > m[0] ? p : m));
        return [toe[0] - a[0], toe[2] - a[2]];
    })();
    // The arm: upper arm and forearm to the palm (the hand's own length past the wrist, about 8 cm).
    const A1 = len(C('elbow_l').anchor_a, C('shoulder_l').anchor_b), A2 = len(C('wrist_l').anchor_a, C('elbow_l').anchor_b) + 0.08;
    // Each arm: its upper arm (shoulder to elbow) and its forearm to the middle of the hand (the hand's node, and a palm
    // further on: the hold reaches 14 cm), from the joints' anchors as the look placed them.
    const ARM = Object.fromEntries(['l', 'r'].map(sd => {
        const sh = C(`shoulder_${sd}`), el = C(`elbow_${sd}`), u = len(el.anchor_a, sh.anchor_b);
        return [sd, { u, f: u * 1.04 + 0.05 }];
    }));
    const bodySpec = new Map((scene.bodies ?? []).map(b => [b.id, b]));
    /** A body's size (m: along x, y, z of its own frame), from its shape. */
    const sizeOf = id => {
        const sh = bodySpec.get(id)?.shape;
        if (!sh)
            return [0, 0, 0];
        if (sh.type === 'box')
            return [2 * sh.hx, 2 * sh.hy, 2 * sh.hz];
        const pts = sh.type === 'hull' ? sh.points : sh.type === 'hulls' ? sh.pieces.flat() : [];
        if (!pts.length)
            return [2 * (sh.r ?? 0), 2 * (sh.r ?? 0), 2 * (sh.half ?? sh.r ?? 0)];
        return [0, 1, 2].map(i => Math.max(...pts.map(p => p[i])) - Math.min(...pts.map(p => p[i])));
    };
    /** How far a body reaches from its centre along the floor direction u (m), as it is turned now. */
    const reachOf = (id, u) => {
        const sh = bodySpec.get(id)?.shape, b = lastFrame && poseIn(lastFrame, id);
        if (!sh || !b)
            return 0;
        const pts = sh.type === 'box' ? [-1, 1].flatMap(a => [-1, 1].flatMap(b => [-1, 1].map(c => [a * sh.hx, b * sh.hy, c * sh.hz]))) : sh.type === 'hull' ? sh.points : sh.type === 'hulls' ? sh.pieces.flat() : [[sh.r ?? 0, 0, 0], [-(sh.r ?? 0), 0, 0], [0, sh.r ?? 0, 0], [0, -(sh.r ?? 0), 0]];
        return Math.max(...pts.map(p => { const w = rotq(b.slice(3), p); return w[0] * u[0] + w[1] * u[1]; }));
    };
    /**
     * How far from `p` (world) along `dir` (world, unit, level) nothing but `self` and the person's own bodies stands,
     * up to `max` (m): the room beside a case in a flow lane, between it and the next lane's case.
     */
    const clearAlong = (p, dir, self, max) => {
        // each body as the box round its shape in its own frame (a carton unit is a hull)
        const boxOf = sh => {
            if (sh?.type === 'box')
                return { c: [0, 0, 0], h: [sh.hx, sh.hy, sh.hz] };
            const pts = sh?.type === 'hull' ? sh.points : sh?.type === 'hulls' ? sh.pieces.flat() : null;
            if (!pts?.length)
                return null;
            const lo = [0, 1, 2].map(i => Math.min(...pts.map(q => q[i]))), hi = [0, 1, 2].map(i => Math.max(...pts.map(q => q[i])));
            return { c: lo.map((v, i) => (v + hi[i]) / 2), h: lo.map((v, i) => (hi[i] - v) / 2) };
        };
        const near = (scene.bodies ?? []).filter(b => b.id !== self && !b.id.startsWith(`${U}-`)).map(b => ({ id: b.id, at: poseIn(lastFrame, b.id), box: boxOf(b.shape) }))
            .filter(b => b.at && b.box && Math.hypot(b.at[0] - p[0], b.at[1] - p[1]) < max + 1);
        const inside = w => near.some(({ at: b, box }) => {
            const q = b.slice(3);
            const l = rotq([-q[0], -q[1], -q[2], q[3]], [w[0] - b[0], w[1] - b[1], w[2] - b[2]]);
            return [0, 1, 2].every(i => Math.abs(l[i] - box.c[i]) <= box.h[i]);
        });
        for (let d = 0.005; d <= max; d += 0.005)
            if (inside([p[0] + dir[0] * d, p[1] + dir[1] * d, p[2]]))
                return d - 0.005;
        return max;
    };
    /** The lowest point of a body's face toward a person facing `f` ([x, y]), as it is turned now (world z, m). */
    const nearBottomOf = (id, f) => {
        const sh = bodySpec.get(id)?.shape, b = lastFrame && poseIn(lastFrame, id);
        const pts = !sh ? [] : sh.type === 'box' ? [-1, 1].flatMap(a => [-1, 1].flatMap(b => [-1, 1].map(c => [a * sh.hx, b * sh.hy, c * sh.hz]))) : sh.type === 'hull' ? sh.points : sh.type === 'hulls' ? sh.pieces.flat() : [];
        if (!pts.length || !b)
            return -Infinity;
        const q = b.slice(3);
        const cs = pts.map(p => rotq(q, p));
        const along = w => -(w[0] * f[0] + w[1] * f[1]), most = Math.max(...cs.map(along));
        return b[2] + Math.min(...cs.filter(w => along(w) > most - 0.03).map(w => w[2]));
    };
    /** How far a body reaches below its centre (m), as it is turned now. */
    const downOf = id => {
        const sh = bodySpec.get(id)?.shape, b = lastFrame && poseIn(lastFrame, id);
        if (!sh || !b)
            return 0;
        const pts = sh.type === 'box' ? [-1, 1].flatMap(a => [-1, 1].flatMap(b => [-1, 1].map(c => [a * sh.hx, b * sh.hy, c * sh.hz]))) : sh.type === 'hull' ? sh.points : sh.type === 'hulls' ? sh.pieces.flat() : [[0, 0, -(sh.half ?? sh.r ?? 0)]];
        return Math.max(...pts.map(p => -rotq(b.slice(3), p)[2]));
    };
    /** The fixed boxes of the scene (a rack's beds and stops, a shelf): what a take from inside a slot works under. */
    const fixedBoxes = (scene.bodies ?? []).filter(b => b.type === 'fixed' && b.shape?.type === 'box' && Math.max(b.shape.hx, b.shape.hy) < 20);
    const inFixed = p => fixedBoxes.some(b => {
        const q = b.rot ?? [0, 0, 0, 1], l = rotq([-q[0], -q[1], -q[2], q[3]], [p[0] - b.at[0], p[1] - b.at[1], p[2] - b.at[2]]);
        return Math.abs(l[0]) <= b.shape.hx && Math.abs(l[1]) <= b.shape.hy && Math.abs(l[2]) <= b.shape.hz;
    });
    /**
     * The slot a body stands in, seen from a person facing `f` ([x, y]): what is over its near face, lower than `under`
     * (m: the bed above in a carton flow rack), the top of what stands just in front of it (its lip: the bed's stop) and
     * where that lip's face is (world [x, y]). Null when nothing is over it: a take from an open shelf, a lane or a stack.
     */
    const slotOf = (id, f, under) => {
        const b = lastFrame && poseIn(lastFrame, id);
        if (!b)
            return null;
        const c = b.slice(0, 3), near = reachOf(id, [-f[0], -f[1]]), top = c[2] + sizeOf(id)[2] / 2;
        const N = [c[0] - f[0] * (near - 0.02), c[1] - f[1] * (near - 0.02)];
        let over = null;
        for (let z = top + 0.02; z < under; z += 0.01)
            if (inFixed([N[0], N[1], z])) { over = z; break; }
        if (over === null)
            return null;
        // The lip: the highest fixed top in a band just in front of the near face (a case that has rolled to its stop
        // stands a few millimetres off it: probed 1 cm out alone, a tall case's stop was missed, and it was drawn out
        // through its stop).
        let lip = 0, L = [c[0] - f[0] * (near + 0.01), c[1] - f[1] * (near + 0.01)];
        for (const k of [0.005, 0.01, 0.02, 0.03, 0.04])
            for (let z = 0.15; z < c[2]; z += 0.01) {
                const P = [c[0] - f[0] * (near + k), c[1] - f[1] * (near + k)];
                if (inFixed([P[0], P[1], z]) && z > lip) { lip = z; L = P; }
            }
        let k = 0;
        while (k < 0.3 && inFixed([L[0] - f[0] * k, L[1] - f[1] * k, Math.max(0.16, lip - 0.02)])) k += 0.005;
        return { over, lip, face: [L[0] - f[0] * k, L[1] - f[1] * k] };
    };
    let lastFrame = null;
    /** Where its shoulder joint is now (world, m): the upper arm's anchor, as its body carries it. */
    const shoulderAt = (frame, sd) => {
        const b = pose(frame, `upper_arm_${sd}`), a = C(`shoulder_${sd}`).anchor_b, w = rotq(b.q, a);
        return [b.p[0] + w[0], b.p[1] + w[1], b.p[2] + w[2]];
    };
    /** Where a joint is now (world, m): its anchor on its second body, as that body carries it. */
    const jointAt = (frame, name) => {
        const c = C(name), b = pose(frame, c.b.slice(U.length + 1).replace(/-/g, '_')), w = rotq(b.q, c.anchor_b);
        return [b.p[0] + w[0], b.p[1] + w[1], b.p[2] + w[2]];
    };
    /** How far its chest leans forward (rad). */
    const chestPitch = frame => { const q = pose(frame, 'chest').q, up = rotq(q, [0, 0, 1]), f = rotq(q, [1, 0, 0]), h = Math.hypot(f[0], f[1]) || 1; return Math.atan2(up[0] * f[0] / h + up[1] * f[1] / h, up[2]); };
    const pose = (frame, name) => { const o = at.get(J(name)); return { p: [frame[o], frame[o + 1], frame[o + 2]], q: [frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]], v: [frame[o + 7], frame[o + 8], frame[o + 9]] }; };
    const angle = (frame, name) => frame[jat.get(J(name))];
    const limits = name => C(name).limits ?? [-Math.PI, Math.PI];
    /** Any body's pose now (a tiller's chassis), by its id. */
    const bodyPose = (frame, id) => { const b = poseIn(frame, id); return { p: b.slice(0, 3), q: b.slice(3) }; };
    const yawOf = q => { const f = rotq(q, [1, 0, 0]); return Math.atan2(f[1], f[0]); };
    // The other people of the scene (each unit's body with a balance aid). One coming toward it in its lane makes both
    // keep to the right and pass; it stands for one close ahead going its way or standing (two who stood for each
    // other head-on stood for ever). A ghost (docs/fpv-walker.md § decisions 5: its `ghost` reading) is no one to them:
    // it touches no one, so they neither pass it, give way to it, stand for it, nor find it at their way's end.
    const people = (scene.bodies ?? []).filter(b => b.assist && b.unit !== U && at.has(b.id));
    let others = people.map(b => at.get(b.id)), othersIds = people.map(b => b.id), ghostIds = [], ghostKey = '';
    const unitAt = new Map(people.map(b => [at.get(b.id), b.unit]));
    /** The ghosts of the frame (each a unit with a `ghost` reading): the others are the people who are not. */
    const seeGhosts = sensors => {
        const ghosts = new Set(sensors.filter(r => r.channel === 'ghost' && r.values?.on).map(r => r.robot)), key = [...ghosts].sort().join(' ');
        if (key === ghostKey)
            return;
        ghostKey = key;
        const shown = people.filter(b => !ghosts.has(b.unit));
        others = shown.map(b => at.get(b.id));
        othersIds = shown.map(b => b.id);
        ghostIds = people.filter(b => ghosts.has(b.unit)).map(b => b.id);
    };
    const near = (frame, p, yaw, o) => {
        const d = [frame[o] - p[0], frame[o + 1] - p[1]];
        return { ahead: d[0] * Math.cos(yaw) + d[1] * Math.sin(yaw), across: -d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw), facing: Math.cos(wrap(yawOf([frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]]) - yaw)), moving: Math.hypot(frame[o + 7], frame[o + 8]) > 0.2 };
    };
    /**
     * The nearest one coming toward it in its lane, from PASS.ahead until PASS.behind it: one walking, or one that stood
     * still once it was passing them (it stands for this one).
     */
    const passing = (frame, p, yaw) => {
        let best = null;
        for (const o of others) {
            const n = near(frame, p, yaw, o);
            if (n.ahead > -PASS.behind && n.ahead < PASS.ahead && Math.abs(n.across) < PASS.across && n.facing < -0.5 && (!best || Math.abs(n.ahead) < Math.abs(best.ahead)))
                best = { ...n, o };
        }
        S.passWith = best && (best.moving || S.passWith === best.o) ? best.o : null;
        return S.passWith === null ? null : best;
    };
    /** Whether it gives way to another walking across its way (see `walking`). */
    const giveWay = (frame, root, yaw) => {
        for (const o of others) {
            const r = [frame[o] - root.p[0], frame[o + 1] - root.p[1]], v = [frame[o + 7] - root.v[0], frame[o + 8] - root.v[1]], vv = v[0] * v[0] + v[1] * v[1];
            if (Math.hypot(...r) > 3 || Math.hypot(frame[o + 7], frame[o + 8]) < 0.2 || vv < 0.01)
                continue;
            const tc = -(r[0] * v[0] + r[1] * v[1]) / vv;
            if (tc <= 0 || tc > PASS.cross_s || Math.hypot(r[0] + v[0] * tc, r[1] + v[1] * tc) > PASS.miss)
                continue;
            const n = near(frame, root.p, yaw, o);
            if (n.facing < -0.5 && Math.abs(n.across) < PASS.across)
                continue;
            const oy = yawOf([frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]]), mine = -r[0] * Math.cos(oy) - r[1] * Math.sin(oy);
            if (n.ahead > mine + 0.1 || (Math.abs(n.ahead - mine) <= 0.1 && U > unitAt.get(o)))
                return true;
        }
        return false;
    };
    /** Someone close ahead in its lane (going its way, standing, or coming at it), or null. */
    const blocker = (frame, p, yaw) => {
        for (const o of others) {
            const n = near(frame, p, yaw, o);
            if (n.ahead > 0 && n.ahead < 1.2 && Math.abs(n.across) < 0.65)
                return n;
        }
        return null;
    };
    const blocked = (frame, p, yaw) => !!blocker(frame, p, yaw);
    // The floor's map (sim-paths.js), with the furniture where the frame has it: the people of the scene share it.
    const bodyAt = frame => id => { const b = poseIn(frame, id); return b && { p: b.slice(0, 3), q: b.slice(3) }; };
    // The scene's time of the frame it plans on: a loose body that has stood still a second joins the map (sim-paths.js).
    let planT, heldAll = new Set(), heldMine = [];
    const ownAssist = (scene.bodies ?? []).filter(b => b.assist && b.unit === U).map(b => b.id);
    // The map holds the session's ground sets now (`grounds()`, the engine's: sim-policy-step.js) and the way's ends.
    const mapOf = (frame, ends = null) => mapFor(scene, bodyAt(frame), planT, { held: heldAll, ground: grounds?.() ?? null, ends });
    /**
     * The way to `dest` ([x, y]) from `p`, planned round the furniture when the destination is new or the furniture
     * moved; `aside`: the people standing in the way too (a way round them). → the corner to walk to next and whether it
     * is the last, or null when there is no way (`x.way.error` says why). Its state is plain data in the goal's execution.
     */
    const wayTo = (x, dest, frame, p, aside = null) => {
        const map = mapOf(frame, [[p[0], p[1]], dest]), w = x.way;
        // Planned again: a new destination, the furniture moved, or (every 2 s) something moving within 1.5 m of the
        // way still ahead of it: the moving obstacles of the plan were where they were then.
        const crowded = () => w?.pts && planT - (w.at ?? 0) >= 2 && map.moving(heldMine).some(poly => poly.some(q => w.pts.slice(w.k - 1).some(a => Math.hypot(q[0] - a[0], q[1] - a[1]) < 1.5)));
        if (aside || !w || w.dest[0] !== dest[0] || w.dest[1] !== dest[1] || (w.map !== mapKeyOf(map) && !w.aside) || crowded()) {
            // No way round the people where they stand (open floor beyond its map): planned through them, and they are
            // passed by the steps aside (two at each other on open floor, one standing for the other, found no way).
            let r = planWalk(map, [p[0], p[1]], dest, { aside: aside ?? [], mine: heldMine });
            if (r.error && !aside)
                r = planWalk(map, [p[0], p[1]], dest, { mine: [...heldMine, ...othersIds] });
            x.way = r.error ? { dest: [dest[0], dest[1]], error: r.error, map: mapKeyOf(map), at: planT } : { dest: [dest[0], dest[1]], pts: r.points, k: 1, map: mapKeyOf(map), aside: !!aside, at: planT };
        }
        const way = x.way;
        if (way.error)
            return null;
        // Along the way: where it is across the leg it walks (a leg passed, or its end near, is behind it), and the point
        // LOOK metres further along the way, which it steers to, so it comes back to the way when a step sways it off.
        const along = k => { const a = way.pts[k - 1], b = way.pts[k], d = [b[0] - a[0], b[1] - a[1]], l2 = d[0] * d[0] + d[1] * d[1] || 1e-9; return { a, b, d, l: Math.sqrt(l2), u: Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2)) }; };
        while (way.k < way.pts.length - 1 && (along(way.k).u >= 1 || Math.hypot(way.pts[way.k][0] - p[0], way.pts[way.k][1] - p[1]) < 0.25))
            way.k++;
        let { a, d, l, u } = along(way.k), k = way.k, left = WAY_LOOK;
        for (;;) {
            const rest = l * (1 - u);
            if (left <= rest)
                return { target: [a[0] + d[0] * (u + left / l), a[1] + d[1] * (u + left / l)], last: false };
            left -= rest;
            if (k === way.pts.length - 1)
                return { target: way.pts[k], last: true };
            k++;
            ({ a, d, l } = along(k));
            u = 0;
        }
    };
    /** The people who stand close round `p` (within 3 m), as discs a way goes round. */
    const standing = (frame, p) => others.flatMap(o => (Math.hypot(frame[o] - p[0], frame[o + 1] - p[1]) < 3 && Math.hypot(frame[o + 7], frame[o + 8]) < 0.2 ? [[frame[o], frame[o + 1], 0.35]] : []));
    // The vehicles of the scene (the first body of every other unit with no balance aid: a chassis; a person is not one): a person stands
    // for one close ahead, whichever way it goes, until it has passed.
    const balanced = new Set((scene.bodies ?? []).filter(b => b.assist).map(b => b.unit));
    const movers = selfMovingUnits(scene);
    const vehicles = [...new Map((scene.bodies ?? []).filter(b => b.unit && b.nodes && movers.has(b.unit) && !balanced.has(b.unit) && b.unit !== U).reverse().map(b => [b.unit, b.id]))].map(([unit, id]) => ({ unit, o: at.get(id) })).filter(v => v.o !== undefined);
    // A moving one within 2.2 m ahead of it, or a standing one it would walk into (0.9 m); not one it steers or rides.
    let steering = new Set();
    // The vehicles it drives (their policies name it their driver): it walks up to one standing, to its seat's side or to
    // its tiller, where a standing vehicle 0.9 m ahead would stop it.
    const mine = new Set((scene.policies ?? []).filter(x => x.kind === 'vehicle' && x.driver === U).map(x => x.unit));
    const vehicleAhead = (frame, p, yaw) => vehicles.some(({ unit, o }) => {
        if (steering.has(unit))
            return false;
        const n = near(frame, p, yaw, o), moving = Math.hypot(frame[o + 7], frame[o + 8]) > 0.1;
        if (mine.has(unit) && !moving)
            return false;
        return n.ahead > -0.3 && n.ahead < (moving ? 2.2 : 0.9) && Math.abs(n.across) < (moving ? 1.3 : 0.8);
    });
    /** Hip, knee and ankle angles that put the ankle at (x forward, z up) from the hip, the foot flat (pelvis upright). */
    const leg = (x, z, toe = 0) => {
        const D = Math.min(legLen - 1e-4, Math.max(0.2 * legLen, Math.hypot(x, z)));
        const knee = Math.PI - Math.acos(Math.min(1, Math.max(-1, (L1 * L1 + L2 * L2 - D * D) / (2 * L1 * L2))));
        const hip = Math.atan2(x, -z) + Math.asin(Math.min(1, L2 * Math.sin(knee) / D));
        return { hip, knee, ankle: knee - hip + toe };
    };
    const S = { k: -1, own: null, ext: null, extStep: -1, exec: null, posture: 'standing', sent: {}, stiff: {}, heading: null, sentHeading: null, sentVx: 0, sentVy: 0, sentGait: 0, sentCrouch: 0, sentFreeArms: true, gait: 0, cycle: 0, rate: 1, crouch: 0, t: null, z0: null, done: false, arms: null, held: [], carry: null, jack: null, riding: null, reported: -1 };
    // A person its scene starts seated (its entry's starting joints: hips and knees bent past a radian, sim-bodies.js
    // startingPose) is seated from its first tick, its legs held where they start, and its trunk as it starts (leant
    // back on a chair's backrest, say) while it stays seated: its work moves its arms and its head.
    {
        const start = name => C(name)?.motor?.target ?? 0;
        if (['hip_l', 'hip_r', 'knee_l', 'knee_r'].every(n => start(n) > 1)) {
            S.posture = 'seated';
            S.legs = Object.fromEntries(['hip_l', 'knee_l', 'ankle_l', 'hip_r', 'knee_r', 'ankle_r', 'hip_l_abduct', 'hip_r_abduct'].map(n => [n, start(n)]));
            S.trunk = { spine_lower: start('spine_lower'), spine_upper: start('spine_upper') };
            // It leans back into the chair: its hips held SEAT_RECLINE short of where they start, so its pelvis turns
            // back until the backrest takes it (on a stool, until its weight's lever meets its hips' hold).
            S.legs.hip_l -= SEAT_RECLINE;
            S.legs.hip_r -= SEAT_RECLINE;
        }
    }
    const commands = [];
    const give = c => commands.push(c);
    const setAssist = (h, vx = S.sentVx, vy = S.sentVy, gait = S.sentGait, crouch = S.sentCrouch, freeArms = S.sentFreeArms) => {
        if (h !== undefined)
            S.heading = h;
        const hh = h !== undefined ? h : S.heading;
        const hChanged = hh !== null && (S.sentHeading === null || Math.abs(wrap(hh - S.sentHeading)) > 0.015);
        const vChanged = Math.abs(vx - S.sentVx) > 0.02 || Math.abs(vy - S.sentVy) > 0.02 || Math.abs(gait - S.sentGait) > 0.03 || Math.abs(crouch - S.sentCrouch) > 0.03 || freeArms !== S.sentFreeArms;
        if (hChanged || vChanged) {
            if (hh !== null)
                S.sentHeading = hh;
            S.sentVx = vx;
            S.sentVy = vy;
            S.sentGait = gait;
            S.sentCrouch = crouch;
            S.sentFreeArms = freeArms;
            give({ verb: 'assist', body: J('pelvis'), ...(hh !== null ? { heading: hh } : {}), vx, vy, gait, crouch, free_arms: freeArms });
        }
    };
    const setHeading = h => setAssist(h);
    const nextOwn = t => {
        const list = spec.routine ?? [];
        if (!list.length)
            return null;
        S.k = S.k + 1 >= list.length ? (spec.repeat ? 0 : -2) : S.k + 1;
        if (S.k < 0)
            return null;
        const { wait, ...g } = list[S.k];
        // The goal as given (its own fields: a goal's `at` is a point), and how long to wait once it is done.
        S.own = { ...g, plan: { policy: spec.id, step: S.k } };
        S.wait = wait ?? 0;
        give({ verb: 'goal', unit: U, ...g, plan: { policy: spec.id, step: S.k } });
        return S.own;
    };
    /**
     * The joints toward `want` (rad, by joint name; or a function of the seconds ahead → such angles), each within its
     * range. A function is sent as a path of the next 1.2 s from the frame's time (`motors { path, since }`, a point every 0.1 s), which the
     * engine follows on its own between decisions; a pose is sent as targets. Only joints that changed are sent; a change
     * of stiffness goes as targets with their gains.
     */
    const HORIZON = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2];
    const drive = (want, stiffness = 1) => {
        const vit = S.vitality;
        const addVit = (pose, dtAhead) => {
            if (!vit)
                return pose;
            const d = dtAhead === 0 ? vit.joints : breathPostureDelta(S.phys ? { ...S.phys, breath_phase: (S.phys.breath_phase ?? 0) + 2 * Math.PI * ((S.phys.breath_rate ?? 14) / 60) * dtAhead } : null, S.mind, (S.t ?? 0) + dtAhead).joints;
            const out = { ...pose };
            for (const [k, delta] of Object.entries(d))
                if (k in out)
                    out[k] = out[k] + delta * vit.scale;
            return out;
        };
        const at = typeof want === 'function' ? a => addVit(want(a), a) : vit ? a => addVit(want, a) : () => want;
        const now = at(0), set = {}, path = HORIZON.map(a => ({ at: a, set: {} }));
        const clamp = (name, v) => { const [lo, hi] = limits(name); return Math.round(Math.min(hi, Math.max(lo, v)) * 1e4) / 1e4; };
        const ahead = typeof want === 'function' || vit ? HORIZON.map(a => at(a)) : null;
        for (const name of Object.keys(now)) {
            const stiff = typeof stiffness === 'function' ? stiffness(name) : stiffness, v = clamp(name, now[name]), c = C(name).motor, id = J(name);
            const gains = stiff === 1 ? {} : { stiffness: c.stiffness * stiff, damping: c.damping * Math.sqrt(stiff) };
            if (S.stiff[name] !== stiff) {
                S.stiff[name] = stiff;
                set[id] = { target: v, ...(stiff === 1 ? { stiffness: c.stiffness, damping: c.damping } : gains) };
                S.sent[name] = String(v);
                continue;
            }
            const vs = ahead ? ahead.map(p => clamp(name, p[name])) : [v], key = vs.join(',');
            if (S.sent[name] === key)
                continue;
            S.sent[name] = key;
            if (vs.length === 1 || vs.every(x => x === vs[0]))
                set[id] = { target: v };
            else
                vs.forEach((x, i) => { path[i].set[id] = x; });
        }
        const moving = path.filter(p => Object.keys(p.set).length);
        if (Object.keys(set).length || moving.length)
            give({ verb: 'motors', ...(Object.keys(set).length ? { set } : {}), ...(moving.length ? { path: moving, since: S.t } : {}) });
    };
    /**
     * The gait at cycle time `c` (s) and strength `g` (0 stands, 1 walks) with stride `sd` (m, forward) and `sy` (m,
     * to its left: a side-step): leg and arm angles. A foot goes sideways by the hip's abduction, the ankle rolling to
     * keep the sole flat, and the trunk leans a little over the way it steps.
     */
    const gaitPose = (c, g, sd, sy = 0, down = 0) => {
        const out = { ...STAND };
        // The stance leg nearly straight (1.2 cm short of its length: about 20 degrees at the knee mid-stance), so the
        // person walks tall; the swing foot clears the floor by the lift. Crouched (`down`, 0 to 1), the hips are
        // CROUCH.drop lower, the knees bent under them, and the trunk leans over the feet.
        const H = legLen - 0.012 - CROUCH.drop * down, lift = Math.min(1, g * 2) * (Math.abs(sd) + Math.abs(sy) > 0.002 || g > 0.5 ? 1 : 0);
        for (const [side, off, k] of [['l', 0, 1], ['r', 0.5, -1]]) {
            const p = (((c / G.period + off) % 1) + 1) % 1;
            let f, z, toe = 0;
            if (p < G.duty) {
                f = 0.5 - p / G.duty;
                z = -H;
                // Push off the toes late in the stance.
                toe = -0.25 * g * Math.max(0, (p / G.duty - 0.7) / 0.3) * Math.min(1, Math.abs(sd) / Math.max(1e-3, Math.abs(sd) + Math.abs(sy)) * 2);
            }
            else {
                const w = (p - G.duty) / (1 - G.duty);
                f = minjerk(w) - 0.5;
                z = -H + G.lift * lift * Math.sin(Math.PI * w);
            }
            const x = sd * g * f, y = sy * g * f, a = leg(x, z, toe);
            out[`hip_${side}`] = a.hip;
            out[`knee_${side}`] = a.knee;
            out[`ankle_${side}`] = a.ankle;
            const ab = Math.atan2(k * y, -z);
            out[`hip_${side}_abduct`] = ab;
            out[`ankle_${side}_roll`] = -ab;
            // The arm swings against the leg of its side.
            out[`shoulder_${side}`] = 0.03 - 0.5 * g * (x / Math.max(0.05, Math.abs(sd)));
            out[`elbow_${side}`] = 0.25 + 0.15 * g;
        }
        out.spine_lower = 0.02 + 0.04 * g + CROUCH.lean * down;
        out.spine_lower_lean = Math.max(-0.12, Math.min(0.12, 0.5 * sy * g));
        return out;
    };
    /**
     * An arm's joints that put its palm at `p` (the chest's frame, metres, from the shoulder): the shoulder's flexion and
     * abduction point the arm, the elbow bends in the plane they leave it in, the wrist keeps the hand level. Out of
     * reach, the arm points at it straight. → { shoulder, abduct, elbow, wrist, short (how far it is out of reach, m) }.
     */
    const arm = (p, k) => {
        const D = Math.hypot(...p), d = Math.min(A1 + A2 - 1e-3, Math.max(0.12, D));
        const elbow = Math.PI - Math.acos(Math.min(1, Math.max(-1, (A1 * A1 + A2 * A2 - d * d) / (2 * A1 * A2))));
        const beta = Math.acos(Math.min(1, Math.max(-1, (A1 * A1 + d * d - A2 * A2) / (2 * A1 * d))));
        const abduct = Math.atan2(k * p[1], Math.hypot(p[0], p[2])), gamma = Math.atan2(p[0], -p[2]);
        const shoulder = gamma - beta, wrist = Math.PI / 2 - (shoulder + elbow);
        return { shoulder, abduct, elbow, wrist, short: Math.max(0, D - (A1 + A2)) };
    };
    /** A point of the world in a body's frame (its position and turn now; the body by its node's name). */
    const local = (frame, body, w) => { const b = pose(frame, body), q = b.q, d = [w[0] - b.p[0], w[1] - b.p[1], w[2] - b.p[2]]; return rotq([-q[0], -q[1], -q[2], q[3]], d); };
    /** The head's joints (and the spine's twist, past what a neck turns) that face a point of the world. */
    const lookAt = (frame, w) => {
        const d = local(frame, 'chest', w), head = local(frame, 'chest', pose(frame, 'head').p);
        const yaw = Math.atan2(d[1] - head[1], d[0] - head[0]), pitch = Math.atan2(head[2] + 0.08 - d[2], Math.hypot(d[0] - head[0], d[1] - head[1]));
        const twist = Math.max(-0.35, Math.min(0.35, yaw - Math.max(-1.1, Math.min(1.1, yaw))));
        return { neck_turn: Math.max(-1.1, Math.min(1.1, yaw)), neck_nod: Math.max(-0.4, Math.min(0.6, pitch)), spine_upper_twist: twist };
    };
    /** Both arms (or one) to a point of the world: { joints, short }. */
    const reachTo = (frame, w, hand) => {
        const out = {}, sides = hand === 'both' ? [['l', 1], ['r', -1]] : hand === 'left' ? [['l', 1]] : [['r', -1]];
        let short = 0;
        for (const [sd, k] of sides) {
            const sh = C(`shoulder_${sd}`), from = sh.a === J('chest') ? sh.anchor_a : [0, k * 0.18, 0.2];
            const off = hand === 'both' ? [0, k * 0.11, 0] : [0, 0, 0], t = local(frame, 'chest', [w[0], w[1], w[2]]), p = [t[0] - from[0] + off[0], t[1] - from[1] + off[1], t[2] - from[2] + off[2]];
            const a = arm(p, k);
            out[`shoulder_${sd}`] = a.shoulder;
            out[`shoulder_${sd}_abduct`] = a.abduct;
            out[`elbow_${sd}`] = a.elbow;
            out[`wrist_${sd}`] = a.wrist;
            short = Math.max(short, a.short);
        }
        return { joints: out, short };
    };
    /** Seated, the legs are held where they came to rest, softly (they do not push the body off the seat), the rest firmer. */
    const LEGS = /^(hip|knee|ankle)_/;
    const seatedPose = (extra = {}) => ({ ...SEATED, ...S.legs, ...S.trunk, ...extra });
    // Started seated (S.trunk), it never lowers itself onto its seat: its knees and ankles hold its feet where they are
    // (softly held, a typist's arms walked its feet along the floor), its hips stay soft so it leans back on the chair.
    const seatedStiff = name => (LEGS.test(name) ? (S.trunk && !/^hip_[lr]$/.test(name) ? 0.4 : 0.12) : 0.5);
    /**
     * Its own way of standing at work, the same each time (from its unit's name): its feet a little apart, its weight
     * more on one leg (that knee straighter, the other bent and its hip down), the trunk leaning a little that way.
     * Twenty people at their stations do not stand alike.
     */
    const stance = (() => {
        let h = 2166136261;
        for (const ch of U) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
        const r = k => ((h >>> (k * 5)) & 31) / 31, apart = 0.03 + 0.05 * r(0), side = r(1) < 0.5 ? 'l' : 'r', other = side === 'l' ? 'r' : 'l', rest = 0.04 + 0.06 * r(2);
        // Contrapposto balanced under real gravity: torso leans slightly over the straight weight-bearing leg (`side`),
        // not toward the relaxed bent leg (`other`).
        return { [`hip_l_abduct`]: apart, [`ankle_l_roll`]: -apart, [`hip_r_abduct`]: apart, [`ankle_r_roll`]: -apart, [`knee_${side}`]: 0.10, [`hip_${side}`]: 0.05, [`ankle_${side}`]: 0.05,
            [`knee_${other}`]: 0.14 + rest, [`hip_${other}`]: 0.07 + rest / 2, [`ankle_${other}`]: 0.07 + rest / 2, spine_lower_lean: -(side === 'l' ? 1 : -1) * (0.01 + 0.02 * r(3)), neck_lean: (r(4) - 0.5) * 0.08 };
    })();
    /**
     * Its hands' work at a bench (an idle goal's assemble, examine or pick, `x` its goal's state): → { pose(u) (the
     * arms, the head and their moves u seconds into the goal), lean (rad forward, what the arms lack, only ever more) }.
     */
    const benchWork = (frame, act, g, x, T) => {
        // The hands come up first, near the chest and over the bench, and then go down to the work: swung straight
        // out from where they hung, they met the bench's front edge and pushed the person back from it.
        const chest = pose(frame, 'chest').p, over = (w, k) => [lerp(chest[0], w[0], 0.4 + 0.6 * k), lerp(chest[1], w[1], 0.4 + 0.6 * k), w[2] + 0.22 * (1 - k)];
        const k = minjerk((T - 0.6) / 1.2), work = act === 'examine' ? [g.at[0], g.at[1], g.at[2] + 0.25] : g.at, up = over(work, k), both = reachTo(frame, up, 'both');
        x.lean = Math.min(0.3, (x.lean ?? 0.06) + Math.min(0.02, (act === 'pick' ? reachTo(frame, over(g.at, k), local(frame, 'chest', g.at)[1] >= 0 ? 'left' : 'right') : both).short));
        if (act === 'assemble') {
            const look = lookAt(frame, g.at);
            return { lean: x.lean, pose: u => {
                // The right hand drives a tool in bursts (a screw a few seconds, then a pause), the left holds the part.
                const on = Math.max(0, Math.sin(2 * Math.PI * u / 7 + 0.5)), turn = Math.sin(2 * Math.PI * 2.1 * u) * on;
                return { ...both.joints, ...look, wrist_r_deviate: 0.3 * turn, shoulder_r_twist: 0.18 * turn, elbow_r: both.joints.elbow_r + 0.05 * Math.sin(2 * Math.PI * u / 3.1),
                    elbow_l: both.joints.elbow_l + 0.02 * Math.sin(2 * Math.PI * u / 5.3), neck_nod: look.neck_nod + 0.05 * Math.sin(2 * Math.PI * u / 9) };
            } };
        }
        if (act === 'examine') {
            const look = lookAt(frame, work);
            return { lean: Math.min(x.lean, 0.15), pose: u => ({ ...both.joints, ...look, wrist_l: both.joints.wrist_l + 0.3 * Math.sin(2 * Math.PI * u / 6.5), wrist_r: both.joints.wrist_r - 0.3 * Math.sin(2 * Math.PI * u / 6.5),
                wrist_l_deviate: 0.2 * Math.sin(2 * Math.PI * u / 4.1), wrist_r_deviate: 0.2 * Math.sin(2 * Math.PI * u / 4.1), neck_lean: 0.12 * Math.sin(2 * Math.PI * u / 6.5) }) };
        }
        // Picking, with the hand on the bin's side: into the bin (1.4 s), a moment there, back to where it puts it
        // (1.4 s), and a moment there; the other hand waits at the place it puts to.
        const hand = local(frame, 'chest', g.at)[1] >= 0 ? 'left' : 'right', other = hand === 'left' ? 'right' : 'left';
        const to = over(g.to ?? g.at, k), bin = reachTo(frame, over(g.at, k), hand).joints, put = reachTo(frame, to, hand).joints, left = reachTo(frame, to, other).joints;
        const lookBin = lookAt(frame, g.at), lookPut = lookAt(frame, to);
        return { lean: x.lean, pose: u => {
            const c = u % 4.6, w = c < 1.4 ? minjerk(c / 1.4) : c < 2 ? 1 : c < 3.4 ? 1 - minjerk((c - 2) / 1.4) : 0, out = { ...left };
            for (const n of Object.keys(bin))
                out[n] = lerp(put[n], bin[n], w);
            return Object.assign(out, w > 0.5 ? lookBin : lookPut);
        } };
    };
    /**
     * Its hands' work at a desk (an idle goal's write or page; `g.at` the pad or the papers): → pose(u),
     * the arms and the head u seconds into the goal. Each point its hands go is reached once (reachTo) and the joints
     * are blended between them, as picking does; only the arms, the wrists and the neck move.
     */
    const deskWork = (frame, act, g) => {
        const q = pose(frame, 'pelvis').q, f0 = rotq(q, [1, 0, 0]), fl = Math.hypot(f0[0], f0[1]) || 1, F = [f0[0] / fl, f0[1] / fl, 0], L = [-F[1], F[0], 0];
        const off = (w, l, f = 0, z = 0) => [w[0] + L[0] * l + F[0] * f, w[1] + L[1] * l + F[1] * f, w[2] + z];
        const look = lookAt(frame, g.at), mix = (a, b, w) => { const o = { ...a }; for (const n of Object.keys(b)) o[n] = lerp(a[n] ?? 0, b[n], w); return o; };
        if (act === 'write') {
            // The pen along a line of the pad (4.5 s), back to the next line's start (0.8 s); the left hand flat on the
            // pad's left; the pen's strokes are the wrist's.
            const a = reachTo(frame, off(g.at, 0.05, 0, 0.03), 'right').joints, b = reachTo(frame, off(g.at, -0.07, 0, 0.03), 'right').joints;
            const hold = reachTo(frame, off(g.at, 0.17, -0.02, 0.03), 'left').joints;
            return u => {
                const c = u % 5.3, w = c < 4.5 ? c / 4.5 : 1 - minjerk((c - 4.5) / 0.8), out = { ...hold, ...mix(a, b, w), ...look };
                out.wrist_r_deviate = 0.1 * Math.sin(2 * Math.PI * 3.1 * u) * (c < 4.5 ? 1 : 0);
                out.wrist_r = (out.wrist_r ?? 0) + 0.05 * Math.sin(2 * Math.PI * 2.3 * u);
                out.neck_nod = (out.neck_nod ?? 0) + 0.1;
                return out;
            };
        }
        if (act === 'page') {
            // Reading, both hands on the papers; every 7 s the right hand lifts the page's corner at the right, carries
            // it over (1.4 s) and comes back (1 s).
            const rest = reachTo(frame, off(g.at, -0.13, -0.04, 0.03), 'right').joints, lift = reachTo(frame, off(g.at, -0.02, 0, 0.09), 'right').joints, over = reachTo(frame, off(g.at, 0.1, -0.02, 0.04), 'right').joints;
            const hold = reachTo(frame, off(g.at, 0.15, -0.05, 0.03), 'left').joints;
            return u => {
                const c = u % 7, w = c < 0.7 ? minjerk(c / 0.7) : c < 1.4 ? 1 + minjerk((c - 0.7) / 0.7) : c < 2.4 ? 2 * (1 - minjerk((c - 1.4) / 1)) : 0;
                const arm = w <= 1 ? mix(rest, lift, w) : mix(lift, over, w - 1);
                return { ...hold, ...arm, ...look, neck_turn: (look.neck_turn ?? 0) + 0.06 * Math.sin(2 * Math.PI * u / 5) };
            };
        }
        throw Error(`deskWork: ${act} is no desk activity`);
    };
    // Lowering onto a seat, the ankles are soft: a foot stiffly held against the floor and a stool's foot at once rang
    // and threw the person (the 1970s office, 2026-11-21).
    const LOWER_STIFF = name => (/^ankle_/.test(name) ? 0.3 : 1);
    /** Starts doing goal `g` (a fresh execution). */
    const start = (g, t) => { S.exec = { g, phase: null, t0: t, i: 0 }; S.squatting = false; S.kneeling = false; if (g.do !== 'steer')
        S.steerV = null; };
    /**
     * Its face (the scene's `faces` for its unit: ARKit's units): it blinks every few seconds; typing, it frowns a
     * little in focus and narrows its eyes; talking, its jaw and lips move through a speaker's shapes and it smiles a
     * little. Each is the next 1.2 s as a `face` path, sent again when the mood changes or the path runs out.
     */
    const faceNames = new Set((scene.faces ?? []).find(f => f.unit === U)?.names ?? []);
    const express = (t, what, mind = null, phys = null) => {
        if (!faceNames.size)
            return;
        if (mind || phys) {
            const e = mind?.emotions ?? {};
            const sig = `${what}|${Math.round((e.joy ?? 0) * 10)}|${Math.round((e.sadness ?? 0) * 10)}|${Math.round((e.anger ?? 0) * 10)}|${Math.round((e.fear ?? 0) * 10)}|${Math.round((e.surprise ?? 0) * 10)}|${Math.round((e.stress ?? 0) * 10)}|${Math.round((phys?.fatigue ?? 0) * 10)}|${mind?.gaze?.mode ?? 'auto'}`;
            if (S.mood === sig && t - S.faceAt < 0.9)
                return;
            S.mood = sig;
            S.faceAt = t;
            const zeroAll = Object.fromEntries([...faceNames].map(n => [n, 0]));
            const path = [];
            for (let a = 0; a <= 1.2 + 1e-9; a += 0.05) {
                const physAhead = phys ? { ...phys, breath_phase: (phys.breath_phase ?? 0) + 2 * Math.PI * ((phys.breath_rate ?? 14) / 60) * a } : null;
                path.push({ at: Math.round(a * 100) / 100, set: { ...zeroAll, ...emotionFaceWeights(mind, physAhead, t + a, what, faceNames) } });
            }
            give({ verb: 'face', unit: U, path, since: t });
            return;
        }
        const mood = /talk/.test(what) ? 'talk' : /type|reach/.test(what) ? 'focus' : 'calm';
        if (S.mood === mood && t - S.faceAt < 0.9)
            return;
        S.mood = mood;
        S.faceAt = t;
        // A blink: 0.15 s closed every 3 to 5 s, its times fixed by the scene's clock.
        const blink = u => { const period = 3.7, ph = ((u % period) + period) % period; return ph < 0.15 ? Math.sin(Math.PI * ph / 0.15) : 0; };
        const shape = u => {
            const w = { eyeBlinkLeft: blink(u), eyeBlinkRight: blink(u) };
            if (mood === 'focus')
                Object.assign(w, { browDownLeft: 0.35, browDownRight: 0.35, eyeSquintLeft: 0.25, eyeSquintRight: 0.25, mouthPressLeft: 0.2, mouthPressRight: 0.2 });
            else if (mood === 'talk') {
                // Syllables about 4 a second, each open and round by turns.
                const syl = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4.1 * u), round = 0.5 + 0.5 * Math.sin(2 * Math.PI * 1.3 * u + 1);
                Object.assign(w, { jawOpen: 0.35 * syl, mouthFunnel: 0.3 * syl * round, mouthPucker: 0.15 * (1 - syl) * round, mouthSmileLeft: 0.2, mouthSmileRight: 0.2, browInnerUp: 0.15 * round });
            }
            return Object.fromEntries(Object.entries(w).filter(([n]) => faceNames.has(n)).map(([n, v]) => [n, Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000]));
        };
        const all = [...new Set(['eyeBlinkLeft', 'eyeBlinkRight', 'browDownLeft', 'browDownRight', 'eyeSquintLeft', 'eyeSquintRight', 'mouthPressLeft', 'mouthPressRight', 'jawOpen', 'mouthFunnel', 'mouthPucker', 'mouthSmileLeft', 'mouthSmileRight', 'browInnerUp'])].filter(n => faceNames.has(n));
        const path = [];
        for (let a = 0; a <= 1.2 + 1e-9; a += 0.05)
            path.push({ at: Math.round(a * 100) / 100, set: { ...Object.fromEntries(all.map(n => [n, 0])), ...shape(t + a) } });
        give({ verb: 'face', unit: U, path, since: t });
    };
    function step(t, frame, sensors = []) {
        const x = S.exec, g = x?.g, root = pose(frame, 'pelvis'), yaw = yawOf(root.q), dt = Math.min(1, t - (S.t ?? t));
        // The gait's cycle keeps the scene's time (its plan ran on in the engine while no decision came); what it ramps (its
        // stride, its heading) moves no more in one decision than in a tenth of a second, however late the decision.
        const ramp = Math.min(0.1, dt);
        S.t = t;
        const phase = (name, t0 = t) => { x.phase = name; x.t0 = t0; };
        const walkTo = (target, speed, last) => {
            const dx = target[0] - root.p[0], dy = target[1] - root.p[1], dist = Math.hypot(dx, dy);
            // Passing one who stands for it, it does not steer back toward them until they are behind it.
            const want = S.passSide && wrap(Math.atan2(dy, dx) - yaw) * S.passSide < 0 ? yaw : Math.atan2(dy, dx);
            const head = S.heading ?? yaw, turn = wrap(want - head), rate = G.turn * ramp;
            // Close to it, the way to it turns too fast to follow: it keeps its heading and steps the rest.
            if (dist > 0.3)
                setHeading(head + Math.max(-rate, Math.min(rate, turn)));
            // Passing someone it slows down, so the turn has room to take it aside.
            const ahead = Math.cos(Math.min(Math.PI / 2, Math.abs(wrap(want - yaw)) * 1.3)) * (Math.abs(want - Math.atan2(dy, dx)) > 0.5 ? 0.6 : 1);
            const goal = last && dist < 0.12 ? 0 : Math.max(0.15, ahead) * Math.min(1, (last ? dist / 0.5 : 1) + 0.25);
            return { dist, goal };
        };
        const walking = (gGoal, speed, side = 0, extra = null, to = Infinity, pace = null) => {
            // Someone close ahead, nearer than where it goes (`to`, m): it side-steps to its right (to its left when they
            // are on its right) and edges on past them; with no room it stands until they have passed. Someone beyond
            // where it stops (a neighbour seated at the next desk) is not in its way.
            // A vehicle in its way: it stands until the vehicle has passed.
            // Steered (`steer`), the hand that steers it decides where it goes: it passes, gives way and keeps its distance
            // only as that hand does.
            const steered = g?.do === 'steer';
            if (speed > 0 && !steered && g?.do !== 'ride' && g?.do !== 'get-off' && vehicleAhead(frame, root.p, yaw))
                gGoal = 0;
            // One coming at it in its lane: of two, the later unit by name stands still for the other from PASS.stand
            // ahead until it is by, and the other walks round it (its way planned round them, stepping across).
            // Both stepping aside as they walked, each to the side it read the other's offset by (then each to its right,
            // then each by a side read along its own heading), they met head-on (driver 1 and the supervisor beside the
            // kitting cell, 487 s; the technician and handler 2, 326 s).
            const pass = speed > 0 && g?.do === 'walk' ? passing(frame, root.p, yaw) : null;
            S.passSide = 0;
            // It stands for them while they come nearer; one that has not come 5 cm nearer in PASS.wait_s is not coming (a
            // picker working at its cart, which a picker behind it stood for until the first stepped back into it).
            const w = pass && pass.ahead < PASS.stand && U > unitAt.get(pass.o) ? (S.waitFor?.o === pass.o ? S.waitFor : (S.waitFor = { o: pass.o, d: pass.ahead, t })) : (S.waitFor = null);
            if (w && pass.ahead < w.d - 0.05) {
                w.d = pass.ahead;
                w.t = t;
            }
            if (w && t - w.t < PASS.wait_s) {
                speed = 0;
                gGoal = 0;
                side = 0;
            }
            else if (pass && pass.ahead < PASS.stand && !pass.moving) {
                // It passes the one standing for it: steps across away from them (to the other side where that side has
                // no room, PASS.room clear 30 cm aside), and, until PASS.gap apart across, slows, and within PASS.near
                // of them only steps across.
                const room = sd => clearance(mapOf(frame), [root.p[0] - Math.sin(yaw) * sd * 0.3, root.p[1] + Math.cos(yaw) * sd * 0.3]) >= PASS.room;
                let sd = pass.across > 0 ? -1 : 1;
                sd = room(sd) ? sd : room(-sd) ? -sd : 0;
                S.passSide = sd;
                side = sd * G.side;
                if (pass.ahead > 0 && Math.abs(pass.across) < PASS.gap)
                    speed *= pass.ahead < PASS.near ? 0 : 0.5;
                gGoal = Math.max(gGoal, 0.6);
            }
            let by = speed > 0 && !S.passSide && !steered ? blocker(frame, root.p, yaw) : null;
            if (by && by.ahead > to)
                by = null;
            if (by) {
                // One coming at it keeps to its right, whichever side the other stands a few centimetres to: each read the
                // other's offset, both stepped to the same side of the walkway beside the kitting cell, and they met again
                // and again (the logistics hall, 488 s).
                side = (by.facing < -0.5 && by.moving ? -1 : by.across < -0.05 ? 1 : -1) * G.side;
                // Nearer than PASS.close and not yet PASS.clear of them across, it only steps across: edging on, a picker
                // setting off from where it had stood walked into a handler 0.8 m off it (the logistics hall, 310 s).
                speed *= by.ahead < PASS.close && Math.abs(by.across) < PASS.clear ? 0 : 0.25;
                gGoal = Math.max(gGoal, 0.6);
            }
            // Another whose way crosses its own (both moving, nearer than PASS.miss within PASS.cross_s), not one coming at
            // it in its lane: the one behind (the other further ahead of it than it is ahead of the other) stands until
            // they are by; level, the later unit by name. Two walking to one walkway node from either side met at it (the
            // technician and the operator going to their break, 334 s), each beside the other's lane.
            if (speed > 0 && g?.do === 'walk' && giveWay(frame, root, yaw)) {
                speed = 0;
                gGoal = Math.max(gGoal, 0.6);
            }
            // It never steps nearer to anyone within PASS.space of it (PASS.work on a step to where it works), whichever way
            // it steps: the part of its stride toward them is dropped (walking side by side 0.65 m apart, the technician's
            // and the operator's arms met; a picker stepping back from its cart stepped into the one behind it). Held to
            // PASS.space on its step to its stand, the assembler stood 10 cm short of it, 0.6 m from the picker who had
            // put its tote there.
            const space = g?.do === 'walk' ? PASS.space : PASS.work;
            if (!steered && (speed !== 0 || side !== 0)) {
                const f = [Math.cos(yaw), Math.sin(yaw)], l = [-f[1], f[0]], v = [speed * f[0] + side * l[0], speed * f[1] + side * l[1]];
                for (const o of others) {
                    const d = [frame[o] - root.p[0], frame[o + 1] - root.p[1]], n = Math.hypot(d[0], d[1]), toward = n > 1e-3 ? (v[0] * d[0] + v[1] * d[1]) / n : 0;
                    if (n < space && toward > 0) {
                        v[0] -= toward * d[0] / n;
                        v[1] -= toward * d[1] / n;
                    }
                }
                speed = v[0] * f[0] + v[1] * f[1];
                side = Math.max(-G.side, Math.min(G.side, v[0] * l[0] + v[1] * l[1]));
            }
            S.gait += Math.max(-1.2 * ramp, Math.min(1.2 * ramp, gGoal - S.gait));
            // Its cadence (`rate`, cycles a second over 1 / G.period) and how far it crouches (0 to 1) come to what this
            // goal asks a little at a time; every goal but a steer asks the gait's own cadence, standing tall. The cycle
            // runs on: a new cadence never starts a stride again.
            const { rate = 1, crouch = 0 } = pace ?? {};
            S.rate += Math.max(-CADENCE.ramp * ramp, Math.min(CADENCE.ramp * ramp, rate - S.rate));
            S.crouch += Math.max(-CROUCH.ramp * ramp, Math.min(CROUCH.ramp * ramp, crouch - S.crouch));
            S.cycle += dt * S.rate;
            S.side = (S.side ?? 0) + Math.max(-0.3 * ramp, Math.min(0.3 * ramp, side - (S.side ?? 0)));
            // Carrying, pushing or steering something, its arms keep the pose they hold it in, and it walks slower.
            const effSpeed = speed * (S.arms ? 0.8 : 1);
            S.walkedThisTick = true;
            // When `gGoal` drops to 0 (arriving at a destination or stopping), command 0 velocity immediately so the
            // capture-point stepper brakes cleanly on the spot instead of coasting past the target while `S.gait` decays.
            const cmdVx = gGoal > 0 ? effSpeed * S.gait : 0;
            const cmdVy = gGoal > 0 ? S.side * S.gait : 0;
            setAssist(undefined, cmdVx, cmdVy, S.gait, S.crouch, !S.arms);
            const per = G.period / S.rate, sd = effSpeed * G.duty * per, sy = S.side * G.duty * per, g0 = S.gait, c0 = S.cycle, arms = S.arms, r0 = S.rate, d0 = S.crouch;
            drive(tau => ({ ...gaitPose(c0 + tau * r0, g0, sd, sy, d0), ...(arms ?? {}), ...(extra ?? {}) }));
        };
        /**
         * Held to a tiller: how far to step across (the side stride's share, + left) to bring its hand back to the grip,
         * and its pace (a share of its speed: less while its hand is ahead of the grip, the truck not yet following).
         * Null when it holds no tiller (the hold gone, it lets go of the record).
         */
        const jackSide = fr => {
            if (!S.jack)
                return null;
            if (!heldNow().some(h => h.by === S.jack.by && h.body === S.jack.body)) {
                S.jack = null;
                return null;
            }
            const b = bodyPose(fr, S.jack.body), gw = rotq(b.q, S.jack.grip), c = Math.cos(yaw), sn = Math.sin(yaw);
            // Where its hips belong: the grip less where its hand is from its hips.
            const want = [b.p[0] + gw[0] - (S.jack.hand[0] * c - S.jack.hand[1] * sn), b.p[1] + gw[1] - (S.jack.hand[0] * sn + S.jack.hand[1] * c)];
            const e = [want[0] - root.p[0], want[1] - root.p[1]], fwd = e[0] * c + e[1] * sn, left = -e[0] * sn + e[1] * c;
            return { left, side: Math.max(-G.side, Math.min(G.side, 1.5 * left)), pace: Math.max(0, Math.min(1, 0.65 + 5.5 * fwd)), heading: yawOf(b.q) };
        };
        // ── the work of its hands (take, put, push, jack, press, inspect, hand, ride) ──
        const heldNow = () => (sensors.find(r => r.robot === U && r.channel === 'holds')?.values?.holds ?? []);
        const facing = target => {
            const want = Math.atan2(target[1] - root.p[1], target[0] - root.p[0]), e = wrap(want - (S.heading ?? yaw)), rate = G.turn * 0.7 * ramp;
            setHeading((S.heading ?? yaw) + Math.max(-rate, Math.min(rate, e)));
            const left = Math.abs(wrap(want - yaw));
            walking(left > 0.12 ? 0.6 : 0, 0.0001);
            return left < 0.15 && S.gait < 0.02;
        };
        /** Arm angles (shoulder, elbow) that put the hand of `side` at the world point `w`, its chest as it is. */
        // A point too far or too low for the arms alone is reached by leaning from the lower spine as well (up to half a
        // radian, the shoulder swinging forward and down about that joint).
        const armTo = (side, w) => {
            const sh0 = shoulderAt(frame, side), c = Math.cos(yaw), sn = Math.sin(yaw), A = ARM[side], lean0 = chestPitch(frame);
            const hinge = jointAt(frame, 'spine_lower'), r0 = [(sh0[0] - hinge[0]) * c + (sh0[1] - hinge[1]) * sn, sh0[2] - hinge[2]];
            for (let lean = 0; lean <= 0.5 + 1e-9; lean += 0.05) {
                // The shoulder about the spine's hinge, leaned forward by `lean` more than it is.
                const fx0 = r0[0] * Math.cos(lean) + r0[1] * Math.sin(lean), fz0 = -r0[0] * Math.sin(lean) + r0[1] * Math.cos(lean);
                const sx = (hinge[0] - sh0[0]) * c + (hinge[1] - sh0[1]) * sn + fx0, sz = hinge[2] - sh0[2] + fz0;
                const fx = (w[0] - sh0[0]) * c + (w[1] - sh0[1]) * sn - sx, fz = w[2] - sh0[2] - sz, D = Math.hypot(fx, fz);
                if (D > (A.u + A.f) * 0.97 || fx < 0.05)
                    continue;
                const ce = Math.max(-1, Math.min(1, (D * D - A.u ** 2 - A.f ** 2) / (2 * A.u * A.f))), e = Math.acos(ce);
                const sAng = Math.atan2(fx, -fz) - Math.atan2(A.f * Math.sin(e), A.u + A.f * Math.cos(e)) - lean0 - lean;
                return { [`shoulder_${side}`]: sAng, [`elbow_${side}`]: e, ...(lean > 0 ? { spine_lower: STAND.spine_lower + lean } : {}) };
            }
            return null;
        };
        const sidesOf = g2 => g2.hands === 'left' ? ['l'] : g2.hands === 'right' ? ['r'] : ['l', 'r'];
        /** Over `T` seconds from `t0`, the arms from where they are to `to` (and back when `to` is null). */
        const armsToward = (from, to, t0, T) => tau => {
            const k = minjerk((t + tau - t0) / T), out = { ...STAND };
            for (const n of [...ARM_JOINTS, 'spine_lower'])
                out[n] = lerp(from?.[n] ?? STAND[n], to?.[n] ?? STAND[n], k);
            return out;
        };
        const armsNow = () => Object.fromEntries([...ARM_JOINTS, 'spine_lower'].map(n => [n, angle(frame, n)]));
        const bodyAt = id => poseIn(frame, id)?.slice(0, 3) ?? null;
        /** Where the palm of hand `sd` is now (world, m). */
        const palmAt = sd => { const b = pose(frame, `hand_${sd}`), w = rotq(b.q, PALM[sd]); return [b.p[0] + w[0], b.p[1] + w[1], b.p[2] + w[2]]; };
        /** The arm's turns (all of them) that put the palm of `sd` at the world point `w`, from the chest as it is now. */
        const palmJoints = (sd, w) => {
            const k = sd === 'l' ? 1 : -1, sh = C(`shoulder_${sd}`), from = sh.a === J('chest') ? sh.anchor_a : [0, k * 0.18, 0.2];
            const p = local(frame, 'chest', w), a = arm([p[0] - from[0], p[1] - from[1], p[2] - from[2]], k);
            return { joints: { [`shoulder_${sd}`]: a.shoulder, [`shoulder_${sd}_abduct`]: a.abduct, [`shoulder_${sd}_twist`]: 0, [`elbow_${sd}`]: a.elbow, [`wrist_${sd}`]: a.wrist, [`wrist_${sd}_deviate`]: 0 }, short: a.short };
        };
        /**
         * Where the hands close on a body to carry it (`sides`: the hands): on its two faces toward the person's sides,
         * 5 cm under its top (a tote's rim, its end handles), halfway along them (over its centre: it hangs level). Each grip in the
         * body's own frame (`local`: where the hold attaches) and in the world now (`world`), and the way out of the
         * body from each grip (`out`, world).
         */
        const gripsOf = (id, sides, along = null) => {
            const b = bodyPose(frame, id), sh = bodySpec.get(id)?.shape, inv = [-b.q[0], -b.q[1], -b.q[2], b.q[3]];
            const pts = sh.type === 'box' ? [[-sh.hx, -sh.hy, -sh.hz], [sh.hx, sh.hy, sh.hz]] : sh.type === 'hull' ? sh.points : sh.type === 'hulls' ? sh.pieces.flat() : [[-(sh.r ?? 0), -(sh.r ?? 0), -(sh.half ?? sh.r ?? 0)], [sh.r ?? 0, sh.r ?? 0, sh.half ?? sh.r ?? 0]];
            const lo = [0, 1, 2].map(i => Math.min(...pts.map(p => p[i]))), hi = [0, 1, 2].map(i => Math.max(...pts.map(p => p[i])));
            const left = rotq(inv, [-Math.sin(yaw), Math.cos(yaw), 0]), fwd = rotq(inv, [Math.cos(yaw), Math.sin(yaw), 0]), up = rotq(inv, [0, 0, 1]);
            const big = v => [0, 1, 2].reduce((m, i) => Math.abs(v[i]) > Math.abs(v[m]) ? i : m, 0);
            const v = big(up), i = [0, 1, 2].filter(n => n !== v).reduce((m, n) => Math.abs(left[n]) > Math.abs(left[m]) ? n : m), j = 3 - v - i;
            const top = up[v] > 0 ? hi[v] - Math.min(0.05, (hi[v] - lo[v]) / 2) : lo[v] + Math.min(0.05, (hi[v] - lo[v]) / 2);
            const near = fwd[j] > 0 ? lo[j] : hi[j], deep = Math.sign(fwd[j] || 1) * (hi[j] - lo[j]) / 2;
            const out = { local: {}, world: {}, out: {} };
            for (const sd of sides) {
                const toLeft = sd === 'l' ? 1 : -1, l = [0, 0, 0];
                l[i] = Math.sign(left[i] || 1) * toLeft > 0 ? hi[i] : lo[i];
                l[j] = near + (along === null ? deep : Math.sign(deep) * Math.min(Math.abs(deep), along));
                l[v] = top;
                const w = rotq(b.q, l);
                out.local[sd] = l;
                out.world[sd] = [b.p[0] + w[0], b.p[1] + w[1], b.p[2] + w[2]];
                out.out[sd] = [-Math.sin(yaw) * toLeft, Math.cos(yaw) * toLeft, 0];
            }
            return out;
        };
        /**
         * The arms along a path of the palms (`palms(s)`: world points by hand at the scene's time s), each palm brought
         * onto its point: once the path has ended, the arms correct what their angles miss (gravity's sag, the hand's own
         * length) from where the palms are. Where the path's end is out of the arms' reach, the trunk leans toward it
         * from the lower spine (up to half a radian; `lean(s)`, a lean of its own instead).
         * → how far out of reach the path's end is (m) once it leans all it can.
         */
        const palmsAlong = (x, sides, palms, end, { lean = null, maxLean = 0.5, legs = null } = {}) => {
            x.corr ??= {};
            if (t >= end)
                for (const sd of sides) {
                    const want = palms(t)[sd], p = palmAt(sd), c = x.corr[sd] ?? [0, 0, 0];
                    const n = c.map((v, i) => v + 0.6 * (want[i] - p[i])), m = Math.hypot(...n);
                    x.corr[sd] = m > 0.12 ? n.map(v => v * 0.12 / m) : n;
                }
            const short = Math.max(...sides.map(sd => palmJoints(sd, palms(end)[sd]).short));
            if (lean === null && short > 0.005 && (x.lean ?? 0) < maxLean)
                x.lean = Math.min(maxLean, (x.lean ?? 0) + Math.min(0.04, short));
            const bend = typeof lean === 'function' ? lean : () => x.lean ?? 0;
            const jointsAt = s => { const { lean: squatLean = 0, ...legJoints } = legs ? legs(s) : {}; return Object.assign({ spine_lower: STAND.spine_lower + bend(s) + squatLean }, legJoints, ...sides.map(sd => { const w = palms(s)[sd], c = x.corr[sd] ?? [0, 0, 0]; return palmJoints(sd, [w[0] + c[0], w[1] + c[1], w[2] + c[2]]).joints; })); };
            drive(tau => ({ ...STAND, ...(S.arms ?? {}), ...jointsAt(t + tau) }));
            x.arms = jointsAt(t);
            return (x.lean ?? 0) >= maxLean || lean !== null ? short : 0;
        };
        /**
         * A squat that brings the shoulders `drop` m down, at `u` of the way (0 standing, 1 down). The balance aid holds the
         * pelvis upright, so the legs carry it: the shins tilt forward as far as the ankles bend (SQUAT_ANKLE), the feet
         * flat (hip = knee − ankle), the thighs toward level, and the pelvis comes down behind the ankles. The back, kept
         * straight, leans forward from the spine: enough to bring the weight of the back, the arms and the load forward
         * over the feet as the pelvis goes back (2.5 times how far behind the ankles it is), to bring the shoulders down
         * what the knees cannot, and at least SQUAT_LEAN to reach out over the place. Asked for an ankle of a rad, beyond
         * its half radian, the pelvis sat back on the heels and the legs could not lift it again.
         * → its leg and spine joints.
         */
        const squat = (drop, u) => {
            const k0 = STAND.knee_l, ankle = k => Math.min(SQUAT_ANKLE, k / 2);
            const hipAt = k => { const a = ankle(k); return { z: L2 * Math.cos(a) + L1 * Math.cos(k - a), x: L2 * Math.sin(a) - L1 * Math.sin(k - a) }; };
            const z0 = hipAt(k0).z;
            let lo = k0, hi = SQUAT_KNEE;
            for (let n = 0; n < 30; n++) { const m = (lo + hi) / 2; if (z0 - hipAt(m).z < drop) lo = m; else hi = m; }
            const kq = lo, rest = Math.max(0, drop - (z0 - hipAt(kq).z)), behind = Math.max(0, -hipAt(kq).x);
            const lean = Math.min(SPINE_LEAN, Math.max(SQUAT_LEAN, 2.5 * behind, Math.acos(Math.max(0, 1 - rest / 0.45))));
            const k = lerp(k0, kq, u), a = lerp(STAND.ankle_l, ankle(kq), u), h = k - a, b = lerp(0, lean, u), lower = Math.min(b, 0.55);
            return { hip_l: h, hip_r: h, knee_l: k, knee_r: k, ankle_l: a, ankle_r: a, lean: lower, spine_upper: b - lower };
        };
        /**
         * The half-kneel's legs at `v` of its way: 0 standing, 1 at the end of the lunge, 2 knelt. The lunge: the right
         * foot comes up, swings back about half a metre and lands on its ball, while the left knee bends (each ankle
         * placed by `leg`, as the gait places them; `back0`, how far back the right ankle goes, m). Down (`kp`, the plan
         * made where the lunge ended): the left foot and the right toe stay where they stand, the hips go down until the
         * right knee is on the floor, and the right foot rolls over its toes. The way up is the same, backward.
         */
        const kneelLegs = (v, kp, back0 = -0.6 * legLen / 0.9) => {
            const r = legLen / 0.9, Hs = legLen * Math.cos(STAND.hip_l), h1 = 0.66 * r, w = minjerk(Math.min(1, v));
            // The right foot comes up first, so the weight is on the left before it goes back; its toes come down only as
            // it lands: pointed down on the way back, they dragged on the floor and stopped the foot 10 cm back, and the
            // leg pushed the person forward over its left foot.
            const up = minjerk(v / 0.3) * (1 - minjerk((v - 0.8) / 0.2)), back = minjerk((v - 0.1) / 0.7), drop = minjerk((v - 0.3) / 0.7);
            const l = leg(lerp(0, 0.15 * r, w), -lerp(Hs, h1, drop)), rt = leg(lerp(0, back0, back), -lerp(Hs, h1 - 0.05 * r, drop) + 0.15 * up, -0.45 * minjerk((v - 0.7) / 0.3));
            const lunge = { hip_l: l.hip, knee_l: l.knee, ankle_l: l.ankle, hip_r: rt.hip, knee_r: rt.knee, ankle_r: rt.ankle };
            if (v <= 1 || !kp)
                return lunge;
            const u = minjerk(v - 1), P = [lerp(kp.P0[0], kp.Pf[0], u), lerp(kp.P0[1], kp.Pf[1], u)], phi = lerp(kp.phi0, KNEEL_TOES, u), tv = toeAt(phi);
            const a = leg(kp.AL[0] - P[0], kp.AL[1] - P[1]), b = leg(kp.T[0] - tv[0] - P[0], kp.T[1] - tv[1] - P[1], phi);
            const plan = { hip_l: a.hip, knee_l: a.knee, ankle_l: a.ankle, hip_r: b.hip, knee_r: b.knee, ankle_r: b.ankle }, k = minjerk((v - 1) / 0.3);
            return Object.fromEntries(Object.keys(plan).map(n => [n, lerp(lunge[n], plan[n], k)]));
        };
        /** The whole pose of the half-kneel at `u.v` of its way (kneelLegs), the back leant `u.lean`, the arms `u.arms` (or as they hold). */
        const kneelFor = u => {
            const legs = kneelLegs(u.v, x.kp, x.kback), arms = { ...STAND, ...(u.arms ?? S.arms) }, lower = Math.min(u.lean, 0.45);
            return { ...arms, ...legs, spine_lower: arms.spine_lower + lower, spine_upper: u.lean - lower };
        };
        /** The half-kneel's way at `s` seconds into it: 0 to 1 the lunge, 1 to 2 down. */
        const kneelWay = s => s < KNEEL_LUNGE ? s / KNEEL_LUNGE : Math.min(2, 1 + (s - KNEEL_LUNGE) / KNEEL_DOWN);
        /** The toe from the ankle (forward, up; m), the foot pitched `phi` (rad, toes up). */
        const toeAt = phi => [TOE[0] * Math.cos(phi) - TOE[1] * Math.sin(phi), TOE[0] * Math.sin(phi) + TOE[1] * Math.cos(phi)];
        /**
         * Where the half-kneel goes down to, from where the lunge stands now (forward along its heading, up; m): the hips,
         * the left ankle and the right toe now, the right foot's pitch, and the hips knelt: the right knee on the floor
         * (its shin from the toe's ankle), the thigh KNEEL_THIGH forward of upright.
         */
        const kneelPlan = () => {
            const c = Math.cos(yaw), sn = Math.sin(yaw), sag = p => [p[0] * c + p[1] * sn, p[2]];
            const hl = sag(jointAt(frame, 'hip_l')), hr = sag(jointAt(frame, 'hip_r')), AL = sag(jointAt(frame, 'ankle_l')), AR = sag(jointAt(frame, 'ankle_r'));
            const f = rotq(pose(frame, 'foot_r').q, [1, 0, 0]), phi0 = Math.atan2(f[2], f[0] * c + f[1] * sn), t0 = toeAt(phi0), T = [AR[0] + t0[0], AR[1] + t0[1]];
            const floor = AL[1] + TOE[1], tf = toeAt(KNEEL_TOES), A = [T[0] - tf[0], T[1] - tf[1]], kz = floor + 0.06 * legLen / 0.9;
            const kx = A[0] + Math.sqrt(Math.max(0, L2 * L2 - (A[1] - kz) ** 2));
            return { P0: [(hl[0] + hr[0]) / 2, (hl[1] + hr[1]) / 2], Pf: [kx - L1 * Math.sin(KNEEL_THIGH), kz + L1 * Math.cos(KNEEL_THIGH)], AL, T, phi0 };
        };
        const tell = (state, extra = {}) => {
            if (S.reported === S.extStep)
                return;
            S.reported = S.extStep;
            give({ verb: 'status', unit: U, state, of: S.extStep, do: g?.do, ...(g?.task ? { task: g.task } : {}), ...extra });
        };
        // A rider placed in its seat (the scene's holds seat it from the start: sim-bodies.js `seat`) rides from its
        // first tick, seated or standing on a platform as its hold says, until a goal of its own says otherwise.
        if (!S.riding) {
            const aboard = sensors.flatMap(r => r.channel === 'holds' ? r.values.holds : []).find(h => h.body === J('pelvis') && h.ride && h.kind === 'fixed');
            if (aboard) {
                S.riding = aboard.by;
                S.standing = !!aboard.standing;
                S.posture = aboard.standing ? 'standing' : 'seated';
                S.legs = { ...RIDE_LEGS };
            }
        }
        if (!g) {
            drive(S.riding && S.standing ? { ...STAND, ...RIDING } : S.riding ? seatedPose(RIDING) : S.posture === 'seated' ? seatedPose({}) : S.arms ? { ...STAND, ...S.arms } : STAND, S.riding ? (name => (/^ankle_/.test(name) ? 0.5 : 1)) : S.posture === 'seated' ? seatedStiff : 1);
            return S.riding ? 'riding' : S.posture;
        }
        // A goal that walks or turns from a seat stands up first.
        if (S.posture === 'seated' && (g.do === 'walk' || g.do === 'stand')) {
            if (x.phase !== 'rise' && x.phase !== 'lean')
                phase('lean');
            const tall = L1 > 0.40;
            const dHip = tall ? 0.34 : 0.42, dKnee = tall ? 0.32 : 0.18, dAnk = tall ? 0.22 : 0.28, dSp = tall ? 0.60 : 0.65;
            if (x.phase === 'lean') {
                const L = S.legs ?? SEATED, t0 = x.t0, lean = tau => { const k = minjerk((t + tau - t0) / G.lean); return { ...seatedPose(), spine_lower: dSp * k, spine_upper: 0.22 * k, hip_l: L.hip_l + dHip * k, hip_r: L.hip_r + dHip * k, knee_l: Math.min(2.1, L.knee_l + dKnee * k), knee_r: Math.min(2.1, L.knee_r + dKnee * k), ankle_l: L.ankle_l + dAnk * k, ankle_r: L.ankle_r + dAnk * k }; };
                drive(lean);
                if (t - t0 >= G.lean)
                    phase('rise');
                return 'stand up: lean';
            }
            const L = S.legs ?? SEATED, t0 = x.t0, from = { ...seatedPose(), spine_lower: dSp, spine_upper: 0.22, hip_l: L.hip_l + dHip, hip_r: L.hip_r + dHip, knee_l: Math.min(2.1, L.knee_l + dKnee), knee_r: Math.min(2.1, L.knee_r + dKnee), ankle_l: L.ankle_l + dAnk, ankle_r: L.ankle_r + dAnk };
            // Knees lead the rise while the trunk stays slightly leaned over the feet until hips are over the soles.
            drive(tau => {
                const k = minjerk((t + tau - t0) / G.rise), kt = k * k;
                return Object.fromEntries(Object.entries(STAND).map(([n, v]) => [n, lerp(from[n] ?? v, v, /^spine_/.test(n) ? kt : k)]));
            });
            if (t - t0 >= G.rise) {
                S.posture = 'standing';
                S.gait = 0;
                phase(null);
                if (g.do === 'stand')
                    x.doneAt ??= t;
            }
            return 'stand up: rise';
        }
        if (g.do === 'stand') {
            drive(S.arms ? { ...STAND, ...S.arms } : STAND);
            x.doneAt ??= t;
            return 'stand';
        }
        /** Someone standing close ahead for 3 s: the way is planned again round the people who stand there. */
        const roundPeople = dest => {
            if (!blocked(frame, root.p, yaw) || S.passSide) {
                x.stuck = null;
                return;
            }
            x.stuck ??= t;
            if (t - x.stuck > 3) {
                x.stuck = null;
                wayTo(x, dest, frame, root.p, standing(frame, root.p));
            }
        };
        if (g.do === 'walk') {
            // Each point of the route is a destination: the way to it is planned round the furniture (sim-paths.js).
            const route = g.route, speed = g.speed ?? G.speed;
            // A point on the way (not its end) where someone stands is passed by: it goes on to the next (a walkway's
            // hub where an idle person stood was a destination of each walk through it, and the walkers came up to the
            // one standing there and brushed them, three times in the logistics hall's ten minutes).
            const taken = q => others.some(o => Math.hypot(frame[o] - q[0], frame[o + 1] - q[1]) < 0.8 && Math.hypot(frame[o + 7], frame[o + 8]) < 0.2);
            while (x.i < route.length - 1 && (Math.hypot(route[x.i][0] - root.p[0], route[x.i][1] - root.p[1]) < 0.35 || taken(route[x.i])))
                x.i++;
            // Its way's end where someone stands: it stops PASS.end short of it, there (one waiting on a walkway's hub for
            // its rest spot was walked up to by the next one sent through the hub, and they touched: 335 s).
            if (x.i === route.length - 1 && taken(route[x.i]) && Math.hypot(route[x.i][0] - root.p[0], route[x.i][1] - root.p[1]) < PASS.end) {
                walking(0, speed);
                if (S.gait < 0.02)
                    x.doneAt ??= t;
                return 'walk: short of one standing at its end';
            }
            // One that stands for it in its lane (`walking`): its way is planned round them at once.
            const by = passing(frame, root.p, yaw);
            if (by && !by.moving && by.ahead > 0 && by.ahead < PASS.stand && U < unitAt.get(by.o) && x.round !== by.o) {
                x.round = by.o;
                if (!wayTo(x, route[x.i], frame, root.p, standing(frame, root.p)))
                    x.way = null;
            }
            roundPeople(route[x.i]);
            const way = wayTo(x, route[x.i], frame, root.p);
            if (!way) {
                // Nowhere it can stand, or no way there: it stops, says so, and the goal ends.
                walking(0, speed);
                if (S.gait < 0.02)
                    x.doneAt ??= t;
                return `walk: ${x.way.error}`;
            }
            // Its hand on a tiller (a walk-behind pallet jack, `jack`), it walks where the tiller goes: it faces the way the
            // truck heads, steps across to keep its hand at the grip, and goes no faster than the grip comes away from it;
            // its route says where it ends. Walking its own way, the tiller's spring pulled it sideways in a bend, and the
            // truck stood waiting for a lead that pulled across it.
            const jk = jackSide(frame);
            if (jk) {
                const last = x.i === route.length - 1 && way.last, dist = Math.hypot(way.target[0] - root.p[0], way.target[1] - root.p[1]), head = S.heading ?? yaw, rate = G.turn * ramp;
                setHeading(head + Math.max(-rate, Math.min(rate, wrap(jk.heading - head))));
                const there = last && dist < 0.15;
                walking(there ? 0 : Math.max(0.15, Math.min(1, (last ? dist / 0.5 : 1) + 0.25)), there ? 0 : speed * jk.pace, there ? 0 : jk.side);
                if (there && S.gait < 0.02)
                    x.doneAt ??= t;
                return 'walk: with the tiller';
            }
            const last = x.i === route.length - 1 && way.last, { dist, goal } = walkTo(way.target, speed, last);
            // Carrying, a turn of more than about 60 degrees is made on the spot first: walking on while it turns would
            // carry what it holds into the shelf or bench it is leaving.
            // It turns about where it began to turn: its strides keep it there (as a step does), or a turn on loaded feet
            // drifts it into what it turns beside.
            if (S.arms && dist > 0.3 && Math.abs(wrap(Math.atan2(way.target[1] - root.p[1], way.target[0] - root.p[0]) - yaw)) > 1.0) {
                x.turnAt ??= [root.p[0], root.p[1]];
                const d = [x.turnAt[0] - root.p[0], x.turnAt[1] - root.p[1]], fwd = d[0] * Math.cos(yaw) + d[1] * Math.sin(yaw), left = -d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw);
                walking(0.6, Math.max(-0.3, Math.min(0.3, fwd)), Math.max(-G.side, Math.min(G.side, 1.2 * left)));
                return 'walk: turning';
            }
            x.turnAt = null;
            // Within 30 cm of its way's end for 1.5 s and not there, empty-handed, it steps the rest as a step goal steps,
            // along its heading and across it: stepping on along its heading alone, it stood 13 to 18 cm to the side of
            // its way's end, never stopping and never saying it was there (a walk to beside a bench after a put).
            if (last && dist < 0.3 && !S.arms)
                x.creep ??= t;
            if (x.creep !== undefined && t - x.creep > 1.5 && last && dist < 0.3 && !S.arms) {
                const d = [way.target[0] - root.p[0], way.target[1] - root.p[1]], fwd = d[0] * Math.cos(yaw) + d[1] * Math.sin(yaw), left = -d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw);
                const there = dist < 0.12, v = Math.min(0.5, Math.max(STEP_MIN, 1.5 * dist)) / (dist || 1);
                walking(there ? 0 : Math.min(1, 0.4 + dist / 0.25), there ? 0 : Math.max(-0.35, Math.min(0.5, fwd * v)), there ? 0 : Math.max(-G.side, Math.min(G.side, left * v)));
                if (dist < 0.15 && S.gait < 0.02)
                    x.doneAt ??= t;
                return 'walk';
            }
            // It looks where it goes (its head ahead of its turn).
            const toward = Math.max(-0.6, Math.min(0.6, wrap(Math.atan2(way.target[1] - root.p[1], way.target[0] - root.p[0]) - yaw)));
            walking(last && dist < 0.12 ? 0 : goal, speed, 0, dist > 0.3 ? { neck_turn: toward } : null);
            if (last && dist < 0.15 && S.gait < 0.02)
                x.doneAt ??= t;
            return 'walk';
        }
        if (g.do === 'steer') {
            // As a hand steers it (docs/fpv-walker.md § the `steer` goal): its speeds along its heading and to its left
            // while the goal holds, nothing after; a newer steer replaces this one where the gait is (its cycle, its
            // speed and its heading run on, so a key held is one walk, not a stride started again ten times a second).
            const T = t - x.t0, held = T < (g.seconds ?? STEER.hold), want = held ? g.forward ?? 0 : 0;
            // Its speed comes to what is asked at STEER_ACCEL (its stride with it): the strides of 1.6 m/s dropped to
            // none in a step threw it forward.
            S.steerV ??= root.v[0] * Math.cos(yaw) + root.v[1] * Math.sin(yaw);
            S.steerV += Math.max(-STEER_ACCEL * ramp, Math.min(STEER_ACCEL * ramp, want - S.steerV));
            const head = S.heading ?? yaw, rate = STEER_TURN * ramp;
            setHeading(head + Math.max(-rate, Math.min(rate, wrap(g.heading - head))));
            // Its head turns to the heading ahead of its body (and its chest, past what a neck turns), and nods by `pitch`.
            const off = wrap(g.heading - yaw), neck = Math.max(-1.1, Math.min(1.1, off));
            const look = { neck_turn: neck, spine_upper_twist: Math.max(-0.35, Math.min(0.35, off - neck)), neck_nod: g.pitch ?? 0 };
            const moving = Math.abs(S.steerV) > 0.02 || want !== 0 || (held && (g.side ?? 0) !== 0);
            // Its way across its heading held to what is asked: its strides are not quite square to its heading, and held
            // to one it drifted to its left 5 cm a metre. The drift over about a second (DRIFT.tau) is stepped back.
            const across = -root.v[0] * Math.sin(yaw) + root.v[1] * Math.cos(yaw), wantSide = held ? g.side ?? 0 : 0;
            S.drift = (S.drift ?? 0) + (across - (S.drift ?? 0)) * Math.min(1, dt / DRIFT.tau);
            const side = moving ? Math.max(-G.side, Math.min(G.side, wantSide + DRIFT.gain * (wantSide - S.drift))) : wantSide;
            // Standing, it turns as a turn goal does: stepping on the spot; when the steer lapses, rise smoothly out of crouch while slowing.
            walking(moving ? 1 : Math.abs(off) > 0.08 ? 0.6 : 0, S.steerV, side, look, Infinity, { rate: Math.max(1, (Math.abs(S.steerV) / G.speed) ** CADENCE.power), crouch: held && g.crouch ? 1 : 0 });
            if (!held && !moving && S.gait < 0.02 && Math.abs(off) < 0.1 && Math.abs(S.side ?? 0) < 0.01)
                x.doneAt ??= t;
            return held ? `steer${g.crouch ? ': crouched' : ''}` : 'steer: stand';
        }
        if (g.do === 'step') {
            // Stepping without turning: its stride along its heading and across it, toward the point.
            // Holding a pallet jack's tiller (`S.jack`), track the straight line from start to `g.to` (cross-track
            // error, independent of `yaw` over a 5 m pull) so the right-hand tiller spring never pulls the handler
            // sideways into the rear drive wheel, and step briskly enough to lead the jack cleanly.
            const jk = jackSide(frame);
            const head = jk ? jk.heading : (g.heading ?? (x.heading ??= S.heading ?? yaw));
            setHeading(head);
            x.p0 ??= [root.p[0], root.p[1]];
            const d = [g.to[0] - root.p[0], g.to[1] - root.p[1]], fwd = d[0] * Math.cos(yaw) + d[1] * Math.sin(yaw), left = -d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw), dist = Math.hypot(...d);
            // Toward the point at a pace that falls with the distance but not below STEP_MIN: scaled down to nothing, the
            // last strides were shorter than the feet slip, and a person stood 13 to 33 cm short of its stand point.
            // Once there it stays there within twice that, while its gait settles: stopping, a person carrying a tote out
            // in front coasted 2 to 3 cm on past the point, stepped back, and never settled to say it was done.
            x.there = dist < STEP_THERE || (x.there && dist < 2 * STEP_THERE);
            const there = x.there, k = Math.min(1, dist / 0.25), vmax = jk && fwd < -0.05 ? 0.55 : 0.5, v = Math.min(vmax, Math.max(STEP_MIN, 1.5 * dist)) / (dist || 1);
            // Backing with a pallet jack's tiller, extend the gripping arm forward so the handler steps ~20 cm further
            // behind the chassis and their boots stay completely clear of the rear drive wheel.
            const pullArm = jk && !there && fwd < -0.05 && S.arms
                ? Object.fromEntries(Object.entries(S.arms).map(([n, val]) => [n, /^shoulder_/.test(n) ? 0.55 : /^elbow_/.test(n) ? 0.25 : val]))
                : null;
            let stepSide = Math.max(-G.side, Math.min(G.side, left * v));
            if (jk && !there) {
                const px = g.to[0] - x.p0[0], py = g.to[1] - x.p0[1], plen = Math.hypot(px, py);
                if (plen > 0.2) {
                    const ux = px / plen, uy = py / plen;
                    const errX = (g.to[0] - root.p[0]) - ((g.to[0] - root.p[0]) * ux + (g.to[1] - root.p[1]) * uy) * ux;
                    const errY = (g.to[1] - root.p[1]) - ((g.to[0] - root.p[0]) * ux + (g.to[1] - root.p[1]) * uy) * uy;
                    const lat = -errX * Math.sin(yaw) + errY * Math.cos(yaw);
                    stepSide = Math.max(-G.side, Math.min(G.side, 2.2 * lat));
                }
                else
                    stepSide = jk.side;
            }
            walking(there ? 0 : Math.min(1, 0.4 + k), there ? 0 : Math.max(jk ? -0.55 : -0.35, Math.min(0.5, fwd * v)), there ? 0 : stepSide, pullArm);
            if (there && S.gait < 0.02)
                x.doneAt ??= t;
            return 'step';
        }
        if (g.do === 'reach') {
            // A hand (the nearer one, or as asked) to the point; the trunk leans toward it for what the arm lacks.
            const near = local(frame, 'chest', g.at), hand = g.hand ?? (near[1] >= 0 ? 'left' : 'right'), T = t - x.t0;
            const base = S.posture === 'seated' ? seatedPose() : STAND, { joints, short } = reachTo(frame, g.at, hand);
            x.lean = Math.min(0.5, (x.lean ?? 0) + Math.min(0.05, short));
            const side = Math.atan2(near[1], Math.max(0.1, near[0])), k = minjerk(T / G.reach);
            drive(tau => {
                const kk = minjerk((T + tau) / G.reach), want = { ...base, ...lookAt(frame, g.at) };
                for (const [n, v] of Object.entries(joints))
                    want[n] = lerp(base[n] ?? 0, v, kk);
                want.spine_lower = (base.spine_lower ?? 0) + x.lean * kk;
                want.spine_lower_lean = Math.max(-0.3, Math.min(0.3, side * x.lean)) * kk;
                return want;
            }, S.posture === 'seated' ? seatedStiff : 1);
            if (T >= G.reach + (g.seconds ?? 1.5))
                x.doneAt ??= t;
            return `${S.posture === 'seated' ? 'seated: ' : ''}reach${k < 1 ? '' : ': there'}`;
        }
        if (g.do === 'turn' && S.posture === 'seated') {
            // Pure joint-torque seated turn on a fixed stool: unweight/rise cleanly off the stool, pivot on both feet
            // to the new heading right in front of the seat, and lower straight back onto the seat (zero external yaw
            // torque, zero sliding off sticky fixed stools). Every sub-phase reports 'seated: turn'.
            const seat = (x.seat ??= S.seat ? [...S.seat] : [root.p[0], root.p[1], 0.46]);
            const f = [Math.cos(g.heading), Math.sin(g.heading)], tall = L1 > 0.40;
            // Stand comfortably in front of the seat center (scaled with thigh length so both shorter and taller
            // people land on the front-center of the stool with feet right under their knees for clean stand-up).
            const stand = tall ? [seat[0] + L1 * 0.88 * f[0], seat[1] + L1 * 0.88 * f[1]] : seatApproach({ seat, facing: g.heading }, L1).stand;
            const dHip = tall ? 0.34 : 0.42, dKnee = tall ? 0.32 : 0.18, dAnk = tall ? 0.22 : 0.28, dSp = tall ? 0.60 : 0.65;
            if (x.phase === null || x.phase === 'lean') {
                x.phase = 'lean';
                x.legs0 ??= { ...(S.legs ?? SEATED) };
                const L = x.legs0, t0 = x.t0;
                drive(tau => {
                    const k = minjerk((t + tau - t0) / G.lean);
                    return { ...seatedPose(), spine_lower: dSp * k, spine_upper: 0.22 * k, hip_l: L.hip_l + dHip * k, hip_r: L.hip_r + dHip * k, knee_l: Math.min(2.1, L.knee_l + dKnee * k), knee_r: Math.min(2.1, L.knee_r + dKnee * k), ankle_l: L.ankle_l + dAnk * k, ankle_r: L.ankle_r + dAnk * k };
                });
                if (t - t0 >= G.lean)
                    phase('rise');
                return 'seated: turn';
            }
            if (x.phase === 'rise') {
                const L = x.legs0 ?? S.legs ?? SEATED, t0 = x.t0;
                const from = { ...seatedPose(), spine_lower: dSp, spine_upper: 0.22, hip_l: L.hip_l + dHip, hip_r: L.hip_r + dHip, knee_l: Math.min(2.1, L.knee_l + dKnee), knee_r: Math.min(2.1, L.knee_r + dKnee), ankle_l: L.ankle_l + dAnk, ankle_r: L.ankle_r + dAnk };
                drive(tau => {
                    const k = minjerk((t + tau - t0) / G.rise), kt = k * k;
                    return Object.fromEntries(Object.entries(STAND).map(([n, v]) => [n, lerp(from[n] ?? v, v, /^spine_/.test(n) ? kt : k)]));
                });
                if (t - t0 >= G.rise) {
                    S.gait = 0;
                    phase('pivot');
                }
                return 'seated: turn';
            }
            if (x.phase === 'pivot') {
                // Orbit cleanly outside the stool rim (r = 0.45 m) to the new heading, then back onto `stand` so both
                // 90° and 180° turns clear the seat and land dead-center when lowering.
                const curAng = Math.atan2(root.p[1] - seat[1], root.p[0] - seat[0]);
                const angErr = wrap(g.heading - curAng);
                const e = wrap(g.heading - (S.heading ?? yaw)), rate = G.turn * 0.9 * ramp;
                setHeading((S.heading ?? yaw) + Math.max(-rate, Math.min(rate, e)));
                const targetAng = curAng + Math.max(-0.8, Math.min(0.8, angErr));
                const aim = [seat[0] + 0.45 * Math.cos(targetAng), seat[1] + 0.45 * Math.sin(targetAng)];
                const dx = aim[0] - root.p[0], dy = aim[1] - root.p[1];
                const cy = Math.cos(yaw), sy = Math.sin(yaw);
                const leftYaw = Math.abs(wrap(g.heading - yaw));
                const onSide = Math.abs(angErr) < 0.28 && leftYaw < 0.16;
                const aligned = onSide || t - x.t0 > 6.5;
                const vx = aligned ? 0.0001 : Math.max(-0.36, Math.min(0.36, (dx * cy + dy * sy) * 2.0));
                const vy = aligned ? 0 : Math.max(-0.28, Math.min(0.28, (-dx * sy + dy * cy) * 2.0));
                walking(aligned ? 0 : 0.7, vx || 0.0001, vy);
                if (aligned && S.gait < 0.02) {
                    x.best = Infinity;
                    x.bestT = t;
                    x.there = false;
                    phase('back');
                }
                return 'seated: turn';
            }
            if (x.phase === 'back') {
                const d = [stand[0] - root.p[0], stand[1] - root.p[1]], behind = -(d[0] * f[0] + d[1] * f[1]), across = -d[0] * f[1] + d[1] * f[0];
                setHeading(g.heading - Math.max(-0.35, Math.min(0.35, 2.5 * across)));
                if (!(behind > (x.best ?? Infinity) - 0.01)) (x.best = behind), (x.bestT = t);
                const near = behind < 0.14 && Math.abs(across) < 0.12;
                const there = (x.there ||= (behind < 0.06 && Math.abs(across) < 0.08) || (near && t - x.bestT > 0.8) || t - x.t0 > 4.0);
                walking(there ? 0 : Math.min(1, Math.max(0, behind) / 0.2 + 0.3), there ? 0 : -G.speed * 0.5, there ? 0 : Math.max(-G.side, Math.min(G.side, 1.2 * across)));
                if (there && S.gait < 0.02) {
                    setHeading(g.heading);
                    phase('lower');
                }
                return 'seated: turn';
            }
            const t0 = x.t0;
            drive(tau => {
                const k = minjerk((t + tau - t0) / G.sit), lean = 0.45 * Math.sin(Math.PI * Math.min(1, k * 1.1));
                const bend = lerp(STAND.hip_l, SEATED.hip_l, k), knee = lerp(STAND.knee_l, SEATED.knee_l, k);
                return { ...STAND, spine_lower: 0.05 + lean, spine_upper: lean * 0.3, hip_l: bend, hip_r: bend, knee_l: knee, knee_r: knee, ankle_l: knee - bend, ankle_r: knee - bend, shoulder_l: 0.35 * lean, shoulder_r: 0.35 * lean };
            }, LOWER_STIFF);
            if (t - t0 >= G.sit && Math.abs(root.v[2]) < 0.05) {
                S.posture = 'seated';
                S.seat = [...seat];
                S.legs = Object.fromEntries(['hip_l', 'knee_l', 'ankle_l', 'hip_r', 'knee_r', 'ankle_r'].map(n => [n, angle(frame, n)]));
                x.doneAt ??= t;
            }
            return 'seated: turn';
        }
        if (g.do === 'turn') {
            const e = wrap(g.heading - (S.heading ?? yaw)), rate = G.turn * 0.7 * ramp;
            setHeading((S.heading ?? yaw) + Math.max(-rate, Math.min(rate, e)));
            const left = Math.abs(wrap(g.heading - yaw));
            if (scene.balance === 'joints') {
                x.turnAt ??= [root.p[0], root.p[1]];
                const d = [x.turnAt[0] - root.p[0], x.turnAt[1] - root.p[1]];
                const fwd = d[0] * Math.cos(yaw) + d[1] * Math.sin(yaw), across = -d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw);
                walking(left > 0.08 ? 0.6 : 0, left > 0.08 ? (Math.max(-0.25, Math.min(0.25, 1.2 * fwd)) || 0.0001) : 0.0001, left > 0.08 ? Math.max(-G.side, Math.min(G.side, 1.2 * across)) : 0);
            }
            else
                walking(left > 0.08 ? 0.6 : 0, 0.0001);
            if (left < 0.1 && S.gait < 0.02)
                x.doneAt ??= t;
            return 'turn';
        }
        if (g.do === 'sit') {
            const f = [Math.cos(g.facing), Math.sin(g.facing)], { stand, pre } = seatApproach(g, L1);
            if (S.posture === 'seated') {
                drive(seatedPose(), seatedStiff);
                x.doneAt ??= t;
                return 'seated';
            }
            // In front of the seat (30 cm out), it turns its back to it and steps back onto the place it sits
            // from, steering by its heading as it backs. The way to the place in front is planned round the furniture.
            if (x.phase === null || x.phase === 'approach') {
                x.phase = 'approach';
                roundPeople(pre);
                const way = x.near ? { target: pre, last: true } : wayTo(x, pre, frame, root.p);
                if (!way) {
                    walking(0, G.speed * 0.8);
                    if (S.gait < 0.02)
                        x.doneAt ??= t;
                    return `sit: ${x.way.error}`;
                }
                const { dist } = walkTo(way.target, G.speed * 0.8, way.last), along = Math.cos(wrap(Math.atan2(way.target[1] - root.p[1], way.target[0] - root.p[0]) - yaw)) * dist;
                // Short of it: steps on; within 15 cm, or near and past it: stops there.
                const there = (x.near ||= way.last && (dist < 0.15 || (dist < 0.25 && along < 0.05)));
                walking(there ? 0 : way.last ? Math.min(1, dist / 0.4 + 0.2) : 1, G.speed * 0.8, 0, null, way.last ? dist : Infinity);
                if (there && S.gait < 0.02)
                    phase('face');
                return 'sit: approach';
            }
            if (x.phase === 'face') {
                const e = wrap(g.facing - (S.heading ?? yaw)), rate = G.turn * 0.7 * ramp;
                setHeading((S.heading ?? yaw) + Math.max(-rate, Math.min(rate, e)));
                const left = Math.abs(wrap(g.facing - yaw));
                walking(left > 0.08 ? 0.6 : 0, 0.0001);
                if (left < 0.1 && S.gait < 0.02)
                    phase('back');
                return 'sit: turn';
            }
            if (x.phase === 'back') {
                const d = [stand[0] - root.p[0], stand[1] - root.p[1]], behind = -(d[0] * f[0] + d[1] * f[1]), across = -d[0] * f[1] + d[1] * f[0];
                // Backing along -facing: its heading leans against the offset across the line, at most 0.4 rad; it
                // steps until it is there (or for 8 s at most).
                setHeading(g.facing - Math.max(-0.4, Math.min(0.4, 3 * across)));
                // A step sways it a few centimetres either way: within 6 cm behind and 8 cm across (or past it) it is there;
                // so it is within 15 cm when a second's steps bring it no nearer (its calves are against the seat).
                if (!(behind > (x.best ?? Infinity) - 0.01)) (x.best = behind), (x.bestT = t);
                const near = behind < 0.15 && Math.abs(across) < 0.12;
                const there = (x.there ||= (behind < 0.06 && Math.abs(across) < 0.08) || (near && t - x.bestT > 1));
                // Not on its place after 8 s (something in the way, a step that went aside): it does not sit down beside
                // the seat. It walks out to the place in front again and backs on once more; a third miss ends the goal
                // with the person standing (`sit: the seat is not reached`).
                if (!there && t - x.t0 > 8) {
                    x.tries = (x.tries ?? 0) + 1;
                    if (x.tries > 2) {
                        walking(0, 0.0001);
                        if (S.gait < 0.02)
                            x.doneAt ??= t;
                        return 'sit: the seat is not reached';
                    }
                    x.near = x.there = false;
                    x.best = Infinity;
                    x.way = null;
                    phase('approach');
                    return 'sit: approach';
                }
                // Off its line, it side-steps back onto it as it backs.
                walking(there ? 0 : Math.min(1, Math.max(0, behind) / 0.2 + 0.3), -G.speed * 0.5, there ? 0 : Math.max(-G.side, Math.min(G.side, 1.2 * across)));
                if (there && S.gait < 0.02) {
                    setHeading(g.facing);
                    phase('lower');
                }
                return 'sit: step back';
            }
            // Lower: the hips and knees bend together, the shins stay upright, the torso leans to keep the weight over
            // the feet and comes up again as the seat takes it.
            const t0 = x.t0;
            drive(tau => {
                const k = minjerk((t + tau - t0) / G.sit), lean = 0.45 * Math.sin(Math.PI * Math.min(1, k * 1.1));
                const bend = lerp(STAND.hip_l, SEATED.hip_l, k), knee = lerp(STAND.knee_l, SEATED.knee_l, k);
                return { ...STAND, spine_lower: 0.05 + lean, spine_upper: lean * 0.3, hip_l: bend, hip_r: bend, knee_l: knee, knee_r: knee, ankle_l: knee - bend, ankle_r: knee - bend, shoulder_l: 0.35 * lean, shoulder_r: 0.35 * lean };
            }, LOWER_STIFF);
            if (t - t0 >= G.sit && Math.abs(root.v[2]) < 0.05) {
                S.posture = 'seated';
                S.seat = [...g.seat];
                S.legs = Object.fromEntries(['hip_l', 'knee_l', 'ankle_l', 'hip_r', 'knee_r', 'ankle_r'].map(n => [n, angle(frame, n)]));
                S.trunk = null;
                x.doneAt ??= t;
            }
            return 'sit: lower';
        }
        // A goal that stands still, taken mid-stride: the stride comes to rest first (a standing pose from the middle of a
        // step threw the person over).
        if (!x.settled && S.posture === 'standing' && !['walk', 'turn', 'sit'].includes(g.do)) {
            if (S.gait > 0.02) {
                walking(0, 0.0001);
                return `${g.do}: stop walking`;
            }
            x.t0 = t;
        }
        x.settled = true;
        // Riding: its pose on the seat (firm leg servos so boots stay cleanly atop the floorboard with zero sag),
        // or standing on the platform, hands forward on the controls.
        const rideStiff = name => (/^ankle_/.test(name) ? 0.5 : 1);
        const ridePose = () => S.standing ? drive({ ...STAND, ...RIDING }, 1) : drive(seatedPose(RIDING), rideStiff);
        if (S.riding && g.do !== 'ride' && g.do !== 'idle' && g.do !== 'get-off') {
            ridePose();
            tell('refused', { why: `${U} is riding ${S.riding}: it gets off at its vehicle's seat first` });
            return 'riding';
        }
        const allHolds = () => sensors.flatMap(r => r.channel === 'holds' ? r.values.holds : []);
        const pelvisHolds = () => allHolds().filter(h => h.body === J('pelvis'));
        const handHoldOf = (sd, body) => allHolds().some(h => h.by === J(`hand_${sd}`) && h.body === body);
        const gripHand = (sd, body) => {
            if (!handHoldOf(sd, body))
                give({ verb: 'hold', by: J(`hand_${sd}`), body, kind: 'ball', at: pose(frame, `hand_${sd}`).p, within: 0.25 });
        };
        const releaseHand = (sd, body) => {
            if (handHoldOf(sd, body))
                give({ verb: 'let_go', by: J(`hand_${sd}`), body });
        };
        const gripCab = body => { gripHand('l', body); gripHand('r', body); };
        const releaseCab = body => { releaseHand('l', body); releaseHand('r', body); };
        /** Side-mirrored pose for climbing into/out of a vehicle cab (`F`: front-side limb toward vehicle +x; `B`: rear-side limb). */
        const climbPose = (F, B, p) => {
            const out = { ...STAND, spine_lower: p.sl ?? 0.15, spine_upper: p.su ?? 0.05 };
            for (const [k, s] of [['F', F], ['B', B]]) {
                out[`shoulder_${s}`] = p[`sh${k}`] ?? p.sh ?? STAND.shoulder_l;
                out[`elbow_${s}`] = p[`el${k}`] ?? p.el ?? STAND.elbow_l;
                out[`hip_${s}`] = p[`hi${k}`] ?? p.hi ?? STAND.hip_l;
                out[`knee_${s}`] = p[`kn${k}`] ?? p.kn ?? STAND.knee_l;
                out[`ankle_${s}`] = p[`an${k}`] ?? p.an ?? STAND.ankle_l;
            }
            return out;
        };
        if (g.do === 'ride') {
            // Either already in the vehicle's seat/platform (held by the scene's initial `holds`), or climbing into a
            // seated cab strictly by its own joints' torques and passive hand ball-holds on the cab's grab handles:
            // walk to doorway → grab handles → step each foot onto floorboard → arm-couple pivot into seat → latch
            // in-place fixed seat belt (`ride: true`). No pelvis spring, track, or external torque.
            const onSeat = pelvisHolds().some(h => h.by === g.body && h.kind === 'fixed');
            if (!S.riding) {
                if (onSeat) {
                    S.riding = g.body;
                    S.standing = !!g.standing;
                    S.posture = g.standing ? 'standing' : 'seated';
                    S.legs = { ...RIDE_LEGS };
                }
                else {
                    const vb = bodyPose(frame, g.body);
                    if (!vb || g.standing || !g.at) {
                        const why = !vb ? `no body ${g.body}` : g.standing
                            ? `${U} is not on ${g.body}'s platform: stand-up platform climbing is not built; a stand-up rider starts on its platform, held by the scene's holds`
                            : `${U} is not in ${g.body}'s seat: ride needs at (the seat's position) to climb in`;
                        tell('refused', { why });
                        return 'ride: not aboard';
                    }
                    const vyaw = yawOf(vb.q), fwd = [Math.cos(vyaw), Math.sin(vyaw)], left = [-fwd[1], fwd[0]];
                    if (!x.side) {
                        const rel = [root.p[0] - g.at[0], root.p[1] - g.at[1]];
                        x.side = (rel[0] * left[0] + rel[1] * left[1]) >= 0 ? 1 : -1;
                    }
                    const sd = x.side, F = sd > 0 ? 'l' : 'r', B = sd > 0 ? 'r' : 'l';
                    const inYaw = Math.atan2(-sd * left[1], -sd * left[0]);
                    const door = [g.at[0] + 0.44 * fwd[0] + sd * 0.49 * left[0], g.at[1] + 0.44 * fwd[1] + sd * 0.49 * left[1]];
                    const stage = [door[0] + sd * 0.44 * left[0], door[1] + sd * 0.44 * left[1]];
                    const dt = t - (x.t0 ?? t);
                    if (x.phase === null || x.phase === 'approach') {
                        x.phase = 'approach';
                        const dx = stage[0] - root.p[0], dy = stage[1] - root.p[1], dStage = Math.hypot(dx, dy);
                        if (dStage < 0.24) {
                            walking(0, 0.0001);
                            if (S.gait < 0.02)
                                phase('face');
                        }
                        else {
                            const { goal } = walkTo(stage, G.speed * 0.75, true);
                            walking(goal, G.speed * 0.75, 0, null, dStage);
                        }
                        return 'ride: approach';
                    }
                    if (x.phase === 'face') {
                        const e = wrap(inYaw - (S.heading ?? yaw)), rate = G.turn * 0.7 * ramp;
                        setHeading((S.heading ?? yaw) + Math.max(-rate, Math.min(rate, e)));
                        const leftYaw = Math.abs(wrap(inYaw - yaw));
                        walking(leftYaw > 0.12 ? 0.6 : 0, 0.0001);
                        if (leftYaw < 0.15 && S.gait < 0.02)
                            phase('close');
                        return 'ride: face';
                    }
                    if (x.phase === 'close') {
                        setHeading(inYaw);
                        const rx = door[0] - root.p[0], ry = door[1] - root.p[1];
                        const ahead = rx * (-sd * left[0]) + ry * (-sd * left[1]);
                        const across = rx * (sd * fwd[0]) + ry * (sd * fwd[1]);
                        if ((ahead < 0.05 && Math.abs(across) < 0.10) || dt > 5.0) {
                            walking(0, 0.0001);
                            if (S.gait < 0.02)
                                phase('reach');
                        }
                        else {
                            const vx = Math.max(-0.25, Math.min(0.45, ahead * 1.6));
                            const vy = Math.max(-G.side, Math.min(G.side, across * 1.4));
                            walking(0.65, vx || 0.0001, vy);
                        }
                        return 'ride: step to cab';
                    }
                    if (x.phase === 'reach') {
                        setHeading(inYaw);
                        drive(climbPose(F, B, { sh: 2.0, el: 0.2, sl: 0.2, su: 0.1 }), 1);
                        if (dt >= 0.5) {
                            gripCab(g.body);
                            phase('step1a');
                        }
                        return 'ride: reach handles';
                    }
                    if (x.phase === 'step1a') {
                        gripCab(g.body);
                        drive(climbPose(F, B, { sh: 0.7, el: 1.7, hiF: 2.0, knF: 2.0, anF: -0.2, hiB: 0.1, knB: 0.2, anB: 0, sl: 0.2, su: 0.1 }), 1.8);
                        if (dt >= 0.5)
                            phase('step1b');
                        return 'ride: step up 1';
                    }
                    if (x.phase === 'step1b') {
                        drive(climbPose(F, B, { sh: 0.5, el: 1.85, hiF: 1.4, knF: 1.4, anF: 0, hiB: 0.2, knB: 0.3, anB: 0, sl: 0.2, su: 0.1 }), 1.8);
                        if (dt >= 0.4)
                            phase('step2a');
                        return 'ride: plant foot 1';
                    }
                    if (x.phase === 'step2a') {
                        drive(climbPose(F, B, { sh: 0.3, el: 2.0, hiF: 1.1, knF: 1.25, anF: 0.15, hiB: 2.0, knB: 2.0, anB: -0.2, sl: 0.25, su: 0.1 }), 2.0);
                        if (dt >= 0.6)
                            phase('step2b');
                        return 'ride: step up 2';
                    }
                    if (x.phase === 'step2b') {
                        drive(climbPose(F, B, { sh: 0.4, el: 1.8, hi: 1.05, kn: 1.25, an: 0.2, sl: 0.25, su: 0.1 }), 1.6);
                        if (dt >= 0.5)
                            phase('piv1');
                        return 'ride: on floorboard';
                    }
                    const seatFwd = (root.p[0] - g.at[0]) * fwd[0] + (root.p[1] - g.at[1]) * fwd[1];
                    const seatLat = (root.p[0] - g.at[0]) * left[0] + (root.p[1] - g.at[1]) * left[1];
                    const seatErr = Math.hypot(seatFwd, seatLat, root.p[2] - g.at[2]);
                    const yawErr = Math.abs(wrap(yaw - vyaw));
                    if (x.phase === 'piv1') {
                        setHeading(vyaw);
                        drive(climbPose(F, B, { shF: 1.7, elF: 0.2, shB: 0.1, elB: 2.1, hi: 1.35, kn: 1.45, an: 0, sl: 0.15, su: 0.05 }), 2.2);
                        if ((seatErr < 0.20 && yawErr < 0.35) || dt >= 0.85) {
                            if (seatErr < 0.25 && yawErr < 0.35) {
                                releaseCab(g.body);
                                phase('latch');
                            }
                            else {
                                // 3-point alternating re-grip: keep front hand F gripping while rear hand B reaches forward!
                                releaseHand(B, g.body);
                                phase('regripB');
                            }
                        }
                        return 'ride: pivot into seat';
                    }
                    if (x.phase === 'regripB') {
                        setHeading(vyaw);
                        drive(climbPose(F, B, { shF: 1.7, elF: 0.2, shB: 1.75, elB: 0.25, hi: 1.4, kn: 1.45, an: 0, sl: 0.15, su: 0.05 }), 1.8);
                        if (dt >= 0.22) {
                            gripHand(B, g.body);
                            releaseHand(F, g.body);
                            phase('regripF');
                        }
                        return 'ride: regrip 1';
                    }
                    if (x.phase === 'regripF') {
                        setHeading(vyaw);
                        drive(climbPose(F, B, { shF: 1.75, elF: 0.25, shB: 1.75, elB: 0.25, hi: 1.4, kn: 1.45, an: 0, sl: 0.15, su: 0.05 }), 1.8);
                        if (dt >= 0.22) {
                            gripHand(F, g.body);
                            phase('piv2');
                        }
                        return 'ride: regrip 2';
                    }
                    if (x.phase === 'piv2') {
                        setHeading(vyaw);
                        gripCab(g.body);
                        drive(climbPose(F, B, { shF: 1.9, elF: 0.15, shB: 0.45, elB: 1.85, hi: 1.3, kn: 1.45, an: 0, sl: 0.28, su: 0.1 }), 1.6);
                        if ((seatLat * sd < 0.14 && yawErr < 0.25) || (seatErr < 0.16 && yawErr < 0.18) || dt >= 0.9) {
                            if (seatFwd > 0.22) {
                                releaseHand(B, g.body);
                                phase('back1B');
                            }
                            else
                                phase('sittall');
                        }
                        return 'ride: settle on seat';
                    }
                    if (x.phase === 'sittall') {
                        // Pull gently upright onto the seat cushion before latching the fixed seat belt.
                        setHeading(vyaw);
                        gripCab(g.body);
                        drive(climbPose(F, B, { sh: 1.15, el: 1.25, hi: 1.45, kn: 1.45, an: 0, sl: 0.05, su: 0 }), 1.8);
                        if ((root.p[2] >= g.at[2] - 0.08 && yawErr < 0.38 && dt >= 0.1) || (root.p[2] >= g.at[2] - 0.04 && dt >= 0.15) || dt >= 0.45) {
                            releaseCab(g.body);
                            phase('latch');
                        }
                        return 'ride: sit tall';
                    }
                    if (x.phase === 'back1B') {
                        // Still forward of the seat after pivoting: 3-point bent-arm re-grip, then push back onto seat.
                        setHeading(vyaw);
                        drive(climbPose(F, B, { shF: 1.2, elF: 0.8, shB: 0.5, elB: 1.8, hi: 1.4, kn: 1.45, an: 0, sl: 0.1, su: 0.05 }), 1.8);
                        if (dt >= 0.25) {
                            gripHand(B, g.body);
                            releaseHand(F, g.body);
                            phase('back1F');
                        }
                        return 'ride: brace dash 1';
                    }
                    if (x.phase === 'back1F') {
                        setHeading(vyaw);
                        drive(climbPose(F, B, { shF: 0.5, elF: 1.8, shB: 0.5, elB: 1.8, hi: 1.4, kn: 1.45, an: 0, sl: 0.1, su: 0.05 }), 1.8);
                        if (dt >= 0.25) {
                            gripHand(F, g.body);
                            phase('back2');
                        }
                        return 'ride: brace dash 2';
                    }
                    if (x.phase === 'back2') {
                        setHeading(vyaw);
                        gripCab(g.body);
                        drive(climbPose(F, B, { sh: 1.8, el: 0.15, hi: 1.45, kn: 1.45, an: 0, sl: 0.05, su: 0 }), 2.4);
                        if (seatFwd < 0.08 || dt >= 0.8) {
                            releaseCab(g.body);
                            phase('latch');
                        }
                        return 'ride: slide onto seat';
                    }
                    if (x.phase === 'latch') {
                        setHeading(vyaw);
                        releaseCab(g.body);
                        if (!onSeat)
                            give({ verb: 'hold', by: g.body, body: J('pelvis'), kind: 'fixed', within: 0.45, ride: true });
                        S.riding = g.body;
                        S.standing = false;
                        S.posture = 'seated';
                        S.legs = { ...RIDE_LEGS };
                        ridePose();
                        x.doneAt ??= t;
                        tell('done', { riding: S.riding });
                        return 'riding';
                    }
                    return 'ride: climbing';
                }
            }
            ridePose();
            x.doneAt ??= t;
            tell('done', { riding: S.riding });
            return 'riding';
        }
        if (g.do === 'get-off') {
            // Pure joint-torque 3-point-contact dismount: grab cab handles → unlatch seat belt → pull off seat & pivot
            // to face cab at doorway (alternating 1-hand re-grips so pelvis never drops) → push clear of floorboard &
            // lower feet straight onto floor while still holding handles → release → stand → walk to `to`.
            if (!S.riding && x.phase === null) {
                x.doneAt ??= t;
                tell('done', { at: [root.p[0], root.p[1]] });
                return 'get-off: on foot';
            }
            const veh = (x.veh ??= S.riding);
            const vb = bodyPose(frame, veh);
            const vyaw = vb ? yawOf(vb.q) : yaw, fwd = [Math.cos(vyaw), Math.sin(vyaw)], left = [-fwd[1], fwd[0]];
            if (!x.side) {
                const rel = [g.to[0] - root.p[0], g.to[1] - root.p[1]];
                x.side = (rel[0] * left[0] + rel[1] * left[1]) >= 0 ? 1 : -1;
            }
            const sd = x.side, F = sd > 0 ? 'l' : 'r', B = sd > 0 ? 'r' : 'l';
            const inYaw = Math.atan2(-sd * left[1], -sd * left[0]);
            const inYawErr = Math.abs(wrap(yaw - inYaw));
            const sideOut = vb ? ((root.p[0] - vb.p[0]) * left[0] + (root.p[1] - vb.p[1]) * left[1]) * sd : 0;
            const dt = t - (x.t0 ?? t);
            if (x.phase === null || x.phase === 'grab') {
                x.phase = 'grab';
                drive(climbPose(F, B, { sh: 1.65, el: 0.2, hi: 1.45, kn: 1.45, an: 0, sl: 0.15, su: 0.05 }), 1.2);
                if (dt >= 0.4) {
                    gripCab(veh);
                    if (pelvisHolds().some(h => h.by === veh))
                        give({ verb: 'let_go', by: veh, body: J('pelvis') });
                    phase('unpiv1');
                }
                return 'get-off: grab handles';
            }
            if (x.phase === 'unpiv1') {
                // Exact mirror of climb-in: pull exit-side arm F in & push far-side arm B out (feet on floorboard)
                // until rotated toward facing INTO the cab (inYawErr < 0.58), then 3-point hand-over-hand regrip.
                setHeading(inYaw);
                gripCab(veh);
                drive(climbPose(F, B, { shF: 0.1, elF: 2.1, shB: 1.65, elB: 0.22, hi: 1.0, kn: 1.15, an: 0.15, sl: 0.15, su: 0.05 }), 2.2);
                if (inYawErr < 0.58) {
                    releaseHand(B, veh);
                    phase('unpiv2');
                }
                else if (dt >= 0.9) {
                    x.p1s = (x.p1s ?? 0) + 1;
                    if (x.p1s < 2) {
                        releaseCab(veh);
                        phase('rg0');
                    }
                    else {
                        releaseHand(B, veh);
                        phase('unpiv2');
                    }
                }
                return 'get-off: pivot to doorway';
            }
            if (x.phase === 'rg0') {
                setHeading(inYaw);
                drive(climbPose(F, B, { sh: 1.75, el: 0.2, hi: 1.05, kn: 1.2, an: 0.15, sl: 0.15, su: 0.05 }), 1.6);
                if (dt >= 0.25) {
                    gripCab(veh);
                    phase('unpiv1');
                }
                return 'get-off: regrip seat';
            }
            if (x.phase === 'unpiv2') {
                // 1-hand turn to face straight into the cab (yaw = inYaw = ±π/2) while folding free hand B close to chest.
                // Once within 0.35 rad of inYaw, stop pulling F and grip B immediately at dt >= 0.22 (never overspin!).
                setHeading(inYaw);
                if (inYawErr < 0.35)
                    x.aligned = true;
                const shF = !x.aligned && inYawErr > 0.45 ? -0.65 : 0.35;
                const elF = !x.aligned && inYawErr > 0.45 ? 1.25 : 1.95;
                drive(climbPose(F, B, { shF, elF, shB: 0.4, elB: 2.0, hi: 0.9, kn: 0.9, an: 0.05, sl: 0.1, su: 0.05 }), 2.0);
                if ((dt >= 0.22 && x.aligned) || dt >= 0.55) {
                    gripHand(B, veh);
                    releaseHand(F, veh);
                    phase('regrip');
                }
                return 'get-off: face cab';
            }
            if (x.phase === 'regrip') {
                // 3-point bent-arm re-grip facing straight into the cab (arms now push straight along exit axis!).
                setHeading(inYaw);
                drive(climbPose(F, B, { sh: 0.4, el: 2.0, hi: 0.9, kn: 1.05, an: 0.15, sl: 0.1, su: 0.05 }), 1.8);
                if (dt >= 0.26) {
                    gripHand(F, veh);
                    phase('pushout');
                }
                return 'get-off: regrip';
            }
            if (x.phase === 'pushout') {
                // Closed-loop differential sagittal push straight outward away from cab while tucking feet clear of floorboard edge.
                setHeading(inYaw);
                gripCab(veh);
                const eYaw = wrap(yaw - inYaw);
                const cl = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
                const shL = cl(1.85 - 0.9 * eYaw, 0.3, 2.2), elL = cl(0.15 + 0.9 * eYaw, 0.1, 1.9);
                const shR = cl(1.85 + 0.9 * eYaw, 0.3, 2.2), elR = cl(0.15 - 0.9 * eYaw, 0.1, 1.9);
                drive({ ...STAND, spine_lower: 0.08, spine_upper: 0.02,
                    shoulder_l: shL, elbow_l: elL, shoulder_r: shR, elbow_r: elR,
                    hip_l: 1.55, knee_l: 1.9, ankle_l: -0.1, hip_r: 1.55, knee_r: 1.9, ankle_r: -0.1 }, 2.3);
                if (sideOut > 0.74)
                    phase('lower');
                else if (dt >= 0.65) {
                    x.pushes = (x.pushes ?? 0) + 1;
                    if (sideOut < 0.66 && x.pushes < 2) {
                        releaseCab(veh);
                        phase('regrip2');
                    }
                    else
                        phase('lower');
                }
                return 'get-off: push out';
            }
            if (x.phase === 'regrip2') {
                setHeading(inYaw);
                drive(climbPose(F, B, { sh: 0.4, el: 2.0, hi: 1.2, kn: 1.6, an: 0.1, sl: 0.1, su: 0.05 }), 1.8);
                if (dt >= 0.25) {
                    gripCab(veh);
                    phase('pushout');
                }
                return 'get-off: regrip 2';
            }
            if (x.phase === 'lower') {
                // Feet are clear of the floorboard: lower straight down onto the floor while holding handles; once feet
                // plant on the floor, gently push off with straight arms (`sh -> 0.85`) to stand dead upright over both
                // soles before releasing the cab handles.
                setHeading(inYaw);
                const fl = pose(frame, 'foot_l').p, fr = pose(frame, 'foot_r').p;
                const feetLow = Math.min(fl[2], fr[2]) < 0.14;
                if (feetLow && dt >= 0.35)
                    x.plantedAt ??= t;
                const k = Math.min(1, dt / 0.55);
                const tp = x.plantedAt !== undefined ? t - x.plantedAt : 0;
                const u1 = Math.min(1, tp / 0.45);
                const u2 = Math.max(0, Math.min(1, (tp - 0.45) / 0.45));
                // Stage 1 (`u1`): pull upright and bring planted feet close under hips (`sh: 1.55 -> 0.65`).
                // Stage 2 (`u2`): push chest straight back over planted feet (`sh: 0.65 -> 1.45`) until `footOff < 0.08`, then release.
                const hi = u2 > 0 ? lerp(0.02, 0.0, u2) : lerp(lerp(0.9, 0.25, k), 0.02, u1);
                const kn = lerp(1.1, 0.05, k);
                const an = u2 > 0 ? lerp(0.02, 0.0, u2) : lerp(0.05, 0.02, k);
                const sh = u2 > 0 ? lerp(0.65, 1.52, u2) : lerp(lerp(1.85, 1.55, k), 0.65, u1);
                drive(climbPose(F, B, { sh, el: 0.06, hi, kn, an, sl: u2 > 0 ? lerp(-0.06, -0.08, u2) : lerp(0.05, -0.06, u1), su: 0 }), 1.8);
                const footOff = Math.hypot(0.5 * (fl[0] + fr[0]) - root.p[0], 0.5 * (fl[1] + fr[1]) - root.p[1]);
                if ((x.plantedAt !== undefined && tp >= 0.15 && footOff < 0.11) || dt >= 1.85) {
                    releaseCab(veh);
                    S.riding = null;
                    S.standing = false;
                    S.posture = 'standing';
                    S.gait = 0;
                    phase('stand');
                }
                return 'get-off: lower to floor';
            }
            if (x.phase === 'stand') {
                // Settle upright on both feet immediately after releasing the cab handles, then walk to `g.to`.
                releaseCab(veh);
                x.landYaw ??= yaw;
                setHeading(x.landYaw);
                if (dt < 0.7) {
                    drive(STAND, 1);
                }
                else if (sideOut > 1.10 || dt >= 4.5) {
                    walking(0, 0.0001, 0);
                    if (S.gait < 0.02 || dt >= 4.9)
                        phase('walk');
                }
                else {
                    const outX = sd * left[0] * 0.25, outY = sd * left[1] * 0.25;
                    const cy = Math.cos(yaw), sy = Math.sin(yaw);
                    const vx = Math.max(-0.25, Math.min(0.25, outX * cy + outY * sy));
                    const vy = Math.max(-0.20, Math.min(0.20, -outX * sy + outY * cy));
                    walking(0.7, vx || -0.20, vy);
                }
                return 'get-off: step back';
            }
            // Walk away to g.to
            if (x.doneAt !== undefined) {
                walking(0, 0.0001);
                drive(STAND, 1);
                return 'get-off: done';
            }
            const dx = g.to[0] - root.p[0], dy = g.to[1] - root.p[1], dist = Math.hypot(dx, dy);
            if (dist < 0.25) {
                walking(0, 0.0001);
                if (S.gait < 0.02) {
                    x.doneAt ??= t;
                    tell('done', { at: g.to });
                }
                return 'get-off: done';
            }
            const { goal } = walkTo(g.to, G.speed * 0.8, true);
            walking(goal, G.speed * 0.8, 0, null, dist);
            return 'get-off: walk';
        }
        if (g.do === 'take') {
            // Face it, the palms to its sides (wide of them first, then in), close on it, and bring it in to the waist;
            // the arms keep it there as it walks. The hands carry its weight: one holds it fixed at its palm, the other
            // at a point (a ball): two fixed holds would make the arms and the body a loop that fights itself.
            if (!bodyAt(g.body)) {
                tell('refused', { why: `no body ${g.body}` });
                return 'take: no body';
            }
            const sides = sidesOf(g), add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], mix = (a, b, k) => a.map((v, i) => lerp(v, b[i], k));
            if (x.phase === null || x.phase === 'face') {
                x.phase = 'face';
                const gr = gripsOf(g.body, sides), mid = sides.reduce((m, sd) => add(m, gr.world[sd], 1 / sides.length), [0, 0, 0]);
                if (facing(mid)) {
                    x.grips = gripsOf(g.body, sides);
                    x.p0 = Object.fromEntries(sides.map(sd => [sd, palmAt(sd)]));
                    phase('reach');
                }
                return 'take: face';
            }
            const G0 = x.grips, T1 = 1.0, T2 = 0.5;
            // How far out of its grip each palm comes in from: TAKE_WIDE, or less where the next lane's case stands closer
            // (half the room there): 7 cm out beside a case 10.7 cm from the next one, the hand came down on that case's
            // top and closed 16 cm off its grip.
            x.wideBy ??= {};
            for (const sd of sides)
                if (x.wideOf?.[sd] !== G0) {
                    (x.wideOf ??= {})[sd] = G0;
                    x.wideBy[sd] = Math.max(0.02, Math.min(TAKE_WIDE, clearAlong(G0.world[sd], G0.out[sd], g.body, 2 * TAKE_WIDE) / 2));
                }
            const onIt = s => {
                const u = s - x.r0;
                return Object.fromEntries(sides.map(sd => {
                    const wide = add(G0.world[sd], G0.out[sd], x.wideBy[sd]);
                    // out to the side first, then forward along it: a tote wider than the shoulders has its near face
                    // across the hands' straight way (they swept a 600 mm tote 0.3 m off its lane's far edge). Into a
                    // slot the palms come to the grips' height on the way out, then go in level: rising as they went
                    // in, they met the underside of the bed above a flow rack's case from below.
                    const o = G0.out[sd], side = add(x.p0[sd], o, (wide[0] - x.p0[sd][0]) * o[0] + (wide[1] - x.p0[sd][1]) * o[1]), beside = x.slot ? [side[0], side[1], wide[2]] : side;
                    const lift = [0, 0, x.slot ? 0 : 0.08 * Math.sin(Math.PI * Math.max(0, u) / T1)];
                    if (u < T1 / 2)
                        return [sd, add(mix(x.p0[sd], beside, minjerk(u / (T1 / 2))), lift)];
                    if (u < T1)
                        return [sd, add(mix(beside, wide, minjerk((u - T1 / 2) / (T1 / 2))), lift)];
                    return [sd, mix(wide, add(G0.world[sd], G0.out[sd], -0.004), minjerk((u - T1) / T2))];
                }));
            };
            // The way it faces as it starts to reach: what the slot's faces and the load's way out are measured along (read
            // from its yaw each tick, its sway moved a face 0.5 m along a far-off axis).
            const f = (x.f ??= [Math.cos(yaw), Math.sin(yaw)]);
            if (x.drop === undefined) {
                const sh = Math.max(...sides.map(sd => shoulderAt(frame, sd)[2])), gz = Math.max(...sides.map(sd => G0.world[sd][2]));
                x.drop = Math.min(TAKE_DROP_MAX, Math.max(0, sh - PUT_REACH - gz));
                // A low load under something (a carton flow rack's bottom bed, the bed above over its near face lower
                // than the head): taken from the half-kneel, the back leant in under what is over it. Stooped or squatted
                // to it standing, the chest and the head met the bed above's front, and the knees its stop, and pushed
                // the person 0.14 m back out of reach at every step closer.
                // So is one under a bed lower than the shoulders, however little lower than its palms reach it is: a
                // 1.65 m person stooped standing to a bottom bed's case under a bed at 1.17 m, and was 12 cm short.
                const sl = x.drop > 0.05 ? slotOf(g.body, f, sh + 0.25) : null;
                x.slot = sl && (x.drop > TAKE_KNEEL_DROP || sl.over < sh) ? sl : null;
            }
            // A take lower than its palms reach standing squats as it reaches, as a picker takes a case off an AMR's deck:
            // its knees and ankles within their limits, its pelvis held upright by the balance aid (`squat`), and stands up
            // again as it brings the load in. Its reach is judged once down.
            const knelt = () => ({ ...kneelLegs(2, x.kp, x.kback), lean: KNEEL_HOLD_LEAN });
            const takeLegs = x.slot ? knelt : x.drop > TAKE_SQUAT_DROP ? s => squat(x.drop * TAKE_KNEES, minjerk((s - (x.r0 ?? x.t0)) / (T1 + T2))) : null;
            if (x.phase === 'reach' && x.slot && !x.knelt && !x.stanced) {
                x.stanced = true;
                phase('stance');
            }
            if (x.phase === 'stance') {
                // It kneels with its hips KNEEL_STANCE (m at a 0.9 m leg) back from the lip's face, so that the left knee
                // comes down at the face: from a face place's stand (0.28 m) a 1.65 m person's knee went 0.17 m in under
                // the bottom bed, its thigh met the bed from below as it rose, and it fell onto its left shin; taller
                // people's knees met the bed's stop and pushed them back to about where this step brings them.
                const face = x.slot.face[0] * f[0] + x.slot.face[1] * f[1], want = face - KNEEL_STANCE * legLen / 0.9;
                x.stanceTo ??= [root.p[0] + f[0] * (want - (root.p[0] * f[0] + root.p[1] * f[1])), root.p[1] + f[1] * (want - (root.p[0] * f[0] + root.p[1] * f[1]))];
                setHeading(x.stanceHeading ??= S.heading ?? yaw);
                const d = [x.stanceTo[0] - root.p[0], x.stanceTo[1] - root.p[1]], dist = Math.hypot(...d);
                if (dist > 0.03 && t - x.t0 < 4) {
                    const fwd = d[0] * Math.cos(yaw) + d[1] * Math.sin(yaw), left = -d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw), v = Math.min(0.5, Math.max(STEP_MIN, 1.5 * dist)) / (dist || 1);
                    walking(Math.min(1, 0.4 + Math.min(1, dist / 0.25)), Math.max(-0.35, Math.min(0.5, fwd * v)), Math.max(-G.side, Math.min(G.side, left * v)));
                    return 'take: stance';
                }
                x.stillAt ??= t;
                walking(0, 0, 0);
                if (S.gait > 0.02 && t - x.stillAt < 1)
                    return 'take: stance';
                // The right foot swings back TAKE_KNEEL_BACK, the left stays where it stands: its knee comes down at the
                // lip's face, the hips as far in as that leaves.
                S.kneeling = true;
                x.kback = -TAKE_KNEEL_BACK * legLen / 0.9;
                phase('kneel');
            }
            if (x.phase === 'kneel') {
                const t0 = x.t0;
                if (t - t0 >= KNEEL_LUNGE && !x.kp)
                    x.kp = kneelPlan();
                drive(tau => kneelFor({ v: Math.min(x.kp ? 2 : 1, kneelWay(t + tau - t0)), lean: lerp(0, KNEEL_HOLD_LEAN, minjerk((t + tau - t0) / KNEEL_LUNGE)), arms: STAND }));
                if (t - t0 < KNEEL_LUNGE + KNEEL_DOWN + 0.4)
                    return 'take: kneel';
                x.knelt = true;
                x.p0 = Object.fromEntries(sides.map(sd => [sd, palmAt(sd)]));
                x.r0 = undefined;
                // Its middle more than DRAW_FROM inside the lip's face: drawn out by its front first.
                const c = bodyAt(g.body), face = x.slot.face[0] * f[0] + x.slot.face[1] * f[1];
                if (c[0] * f[0] + c[1] * f[1] - face > DRAW_FROM) {
                    x.drawing = true;
                    x.grips = gripsOf(g.body, sides, DRAW_AT);
                }
                phase('reach');
                return 'take: kneel';
            }
            // Down from a squat or the half-kneel before it says why it did not take it: stood up at once, the legs
            // threw the person 0.5 m up and back.
            if (x.phase === 'up') {
                const T = x.knelt ? KNEEL_LUNGE + KNEEL_DOWN : G.rise * 0.6;
                if (x.knelt)
                    drive(tau => kneelFor({ v: kneelWay(T - (t + tau - x.t0)), lean: KNEEL_HOLD_LEAN, arms: STAND }));
                else
                    drive(tau => { const { lean, ...legs } = squat(x.drop * TAKE_KNEES, 1 - minjerk((t + tau - x.t0) / T)); return { ...STAND, ...legs, spine_lower: STAND.spine_lower + lean }; });
                if (t - x.t0 < T + 0.2)
                    return 'take: up';
                S.squatting = false;
                S.kneeling = false;
                tell('refused', { why: x.why });
                drive(STAND);
                return 'take: refused';
            }
            const refuse = why => {
                x.why = why;
                for (const h of heldNow().filter(h => h.body === g.body))
                    give({ verb: 'let_go', by: h.by, body: g.body });
                if (takeLegs) {
                    phase('up');
                    return 'take: up';
                }
                tell('refused', { why });
                drive(STAND);
                return 'take: refused';
            };
            const reachOpts = { legs: takeLegs, maxLean: x.slot ? KNEEL_LEAN - KNEEL_HOLD_LEAN : takeLegs ? SPINE_LEAN : 0.5 };
            if (x.phase === 'reach') {
                x.r0 ??= x.t0;
                S.squatting = !!takeLegs && !x.slot;
                if (palmsAlong(x, sides, onIt, x.r0 + T1 + T2, reachOpts) > 0.04 && (!takeLegs || t >= x.r0 + T1 + T2 + 0.3))
                    return refuse(`${g.body} is out of ${U}'s reach`);
                const T = t - x.r0, gap = Math.max(...sides.map(sd => len(palmAt(sd), G0.world[sd])));
                if ((T >= T1 + T2 && gap < 0.03) || (T >= T1 + T2 + 1 && gap < 0.06)) {
                    for (const sd of sides)
                        give({ verb: 'hold', by: J(`hand_${sd}`), body: g.body, kind: 'ball', from: G0.world[sd], at: palmAt(sd), within: 0.08, join: true });
                    phase('grip');
                }
                else if (T >= T1 + T2 + 1.5)
                    return refuse(`${U}'s hands did not close on ${g.body} (${(gap * 100).toFixed(0)} cm off)`);
                return 'take: reach';
            }
            if (x.phase === 'grip') {
                palmsAlong(x, sides, onIt, x.r0 + T1 + T2, { ...reachOpts, legs: x.slot ? knelt : takeLegs && (() => squat(x.drop * TAKE_KNEES, 1)) });
                const mine = heldNow().filter(h => h.body === g.body);
                if (mine.length >= sides.length && t - x.t0 >= 0.25 && x.drawing) {
                    phase('draw');
                    return 'take: grip';
                }
                if (mine.length >= sides.length && t - x.t0 >= 0.25) {
                    // The palms on the grips: the right hand's hold becomes fixed (the tote turns with it), the left's
                    // stays a point. Taken `level` in two palms, both stay points while the hands bring it in, so it hangs
                    // from them as the trunk straightens, and the right one's hold becomes fixed as it swings through
                    // level (`bring`): fixed as it was taken, a parcel taken leaning out over a lane leant 0.4 rad back
                    // in the hands all the way to its put. Not for a load put low: a level load leant forward with the
                    // back as the put squatted or knelt, and met its stack (the floor asks it only for a high place).
                    const fixedBy = sides.includes('r') ? 'r' : sides[0];
                    S.carry = { body: g.body, sides, grips: G0.local };
                    // Out of a slot it is held fixed until it is out: hanging from two points as it was drawn out over the
                    // lip, it pitched 0.9 rad about them and its far end met the bed above. Out, it hangs level before it
                    // is held fixed again (`level`), wherever it goes: held as the pull had turned it, a case was carried
                    // 0.2 to 0.8 rad over and its put onto an AMR's deck was out of reach.
                    if (sides.length > 1 && x.slot) {
                        const q0 = bodyPose(frame, g.body).q;
                        x.up = rotq([-q0[0], -q0[1], -q0[2], q0[3]], [0, 0, 1]);
                        give({ verb: 'let_go', by: J(`hand_${fixedBy}`), body: g.body });
                        give({ verb: 'hold', by: J(`hand_${fixedBy}`), body: g.body, kind: 'fixed', within: 0.1, join: true });
                    }
                    else if (g.level && sides.length > 1) {
                        const q0 = bodyPose(frame, g.body).q;
                        x.fixedBy = fixedBy;
                        x.up = rotq([-q0[0], -q0[1], -q0[2], q0[3]], [0, 0, 1]);
                    }
                    else {
                        give({ verb: 'let_go', by: J(`hand_${fixedBy}`), body: g.body });
                        give({ verb: 'hold', by: J(`hand_${fixedBy}`), body: g.body, kind: 'fixed', within: 0.1, join: true });
                    }
                    S.held = sides.map(sd => J(`hand_${sd}`));
                    phase(x.slot ? 'pull' : 'bring');
                }
                else if (t - x.t0 > 0.6)
                    return refuse(`${U}'s hands did not close on ${g.body}`);
                return 'take: grip';
            }
            if (x.phase === 'draw') {
                // Knelt, by its front: up until its near face's bottom is over the lip (drawn while it was under it, its
                // bottom edge caught on the lip and the case turned nose down about it, its back up into the bed above),
                // then toward the person until its middle is DRAW_KEEP inside the lip's face, its back still on the bed;
                // then let go, and gripped again at its middle (`regrip`, `reach`).
                if (!x.d0) {
                    x.d0 = Object.fromEntries(sides.map(sd => [sd, palmAt(sd)]));
                    const c = bodyAt(g.body), face = x.slot.face[0] * f[0] + x.slot.face[1] * f[1];
                    x.dOut = Math.max(0, c[0] * f[0] + c[1] * f[1] - face - DRAW_KEEP);
                    x.dUp = 0;
                    x.corr = {};
                }
                const over = nearBottomOf(g.body, f) > x.slot.lip + 0.015;
                if (x.dAt === undefined) {
                    if (over || x.dUp >= 0.2 || t - x.t0 > 2.5)
                        x.dAt = t;
                    else
                        x.dUp = Math.min(0.2, 0.15 * (t - x.t0));
                }
                const way = s => {
                    const kb = x.dAt === undefined ? 0 : minjerk((s - x.dAt) / DRAW_T);
                    return Object.fromEntries(sides.map(sd => [sd, [x.d0[sd][0] - f[0] * x.dOut * kb, x.d0[sd][1] - f[1] * x.dOut * kb, x.d0[sd][2] + x.dUp]]));
                };
                palmsAlong(x, sides, way, x.t0, { lean: () => x.lean ?? 0, legs: knelt });
                if (x.dAt === undefined || t - x.dAt < DRAW_T + 0.3)
                    return 'take: draw';
                x.rg = 0;
                phase('regrip');
            }
            if (x.phase === 'regrip') {
                // One hand at a time: it lets go, goes out a few centimetres, back along the side to the middle grip, and
                // in; the other keeps its hold where it is.
                const sd = sides[x.rg];
                if (!x.rgFrom) {
                    give({ verb: 'let_go', by: J(`hand_${sd}`), body: g.body });
                    x.rgFrom = palmAt(sd);
                    x.rgKeep = Object.fromEntries(sides.map(s2 => [s2, palmAt(s2)]));
                    x.corr = {};
                    const g0 = gripsOf(g.body, sides);
                    x.rgWide = Math.max(0.02, Math.min(0.05, clearAlong(g0.world[sd], g0.out[sd], g.body, 0.1) / 2));
                }
                // Its grips as it stands now (it settles on the lip and the bed as the hand lets go).
                const Gm = (x.grips = gripsOf(g.body, sides)), o = Gm.out[sd], wide = add(Gm.world[sd], o, x.rgWide), outAt = add(x.rgFrom, o, x.rgWide);
                const way = s2 => {
                    const u = (s2 - x.t0) / REGRIP_T, w = { ...x.rgKeep };
                    w[sd] = u < 0.25 ? mix(x.rgFrom, outAt, minjerk(u / 0.25)) : u < 0.7 ? mix(outAt, wide, minjerk((u - 0.25) / 0.45)) : mix(wide, add(Gm.world[sd], o, -0.004), minjerk((u - 0.7) / 0.3));
                    return w;
                };
                palmsAlong(x, sides, way, x.t0 + REGRIP_T, { lean: () => x.lean ?? 0, legs: knelt });
                const gap = len(palmAt(sd), Gm.world[sd]);
                if (t - x.t0 < REGRIP_T || (gap > 0.03 && t - x.t0 < REGRIP_T + 1))
                    return 'take: regrip';
                if (gap > 0.06)
                    return refuse(`${U}'s hands did not close on ${g.body} (${(gap * 100).toFixed(0)} cm off)`);
                give({ verb: 'hold', by: J(`hand_${sd}`), body: g.body, kind: 'ball', from: Gm.world[sd], at: palmAt(sd), within: 0.08, join: true });
                x.rgFrom = null;
                if (++x.rg < sides.length) {
                    phase('regrip');
                    return 'take: regrip';
                }
                // Both at its middle: held as a take from its slot holds it (`grip`, then `pull`).
                x.drawing = false;
                x.grips = gripsOf(g.body, sides);
                x.p0 = Object.fromEntries(sides.map(s2 => [s2, palmAt(s2)]));
                x.r0 = t - T1 - T2;
                x.corr = {};
                phase('grip');
                return 'take: regrip';
            }
            if (x.phase === 'pull') {
                // Knelt, out of its slot: up over the lip, then back out along the bed until its far face is clear of
                // what is over it, the back coming up as the arms draw it in; then up off the knee with it.
                if (!x.b0) {
                    x.b0 = Object.fromEntries(sides.map(sd => [sd, palmAt(sd)]));
                    const c = bodyAt(g.body), far = reachOf(g.body, f), face = x.slot.face[0] * f[0] + x.slot.face[1] * f[1];
                    x.out = Math.max(0, c[0] * f[0] + c[1] * f[1] + far - face + TAKE_CLEAR);
                    x.rise = Math.max(0, x.slot.lip + TAKE_CLEAR - (c[2] - downOf(g.body)));
                    x.lean0 = x.lean ?? 0;
                    x.corr = {};
                }
                const T = TAKE_PULL, way = s => {
                    const u = (s - x.t0) / T, kz = minjerk(u / 0.3), kb = minjerk((u - 0.2) / 0.8);
                    return Object.fromEntries(sides.map(sd => [sd, [x.b0[sd][0] - f[0] * x.out * kb, x.b0[sd][1] - f[1] * x.out * kb, x.b0[sd][2] + x.rise * kz]]));
                };
                palmsAlong(x, sides, way, x.t0 + T, { lean: s => x.lean0 * (1 - minjerk((s - x.t0) / T)), legs: knelt });
                if (t - x.t0 < T + 0.3)
                    return 'take: pull';
                // What the arms hold it with, kept as the legs rise.
                S.arms = Object.fromEntries(ARM_JOINTS.filter(n => sides.includes(n.split('_')[1])).map(n => [n, x.arms[n]]));
                phase('rise');
            }
            if (x.phase === 'rise') {
                // Up off the knee with the back upright, the palms kept where the pull left them (the load still in its
                // slot: stood up with its arms' pose, the hands lifted it into the bed above and the chest met that
                // bed's front, and the person stood wedged there).
                const T = KNEEL_LUNGE + KNEEL_DOWN;
                // The palms where the pull left them, and higher by what the load's lowest point is still under the lip:
                // the arms sag under a 6.5 kg case, and backed out with it under the lip, its back end caught on the lip
                // and the person walked in place.
                if (!x.held) {
                    const c = bodyAt(g.body), under = Math.max(0, x.slot.lip + TAKE_CLEAR - (c[2] - downOf(g.body)));
                    x.held = Object.fromEntries(sides.map(sd => [sd, add(palmAt(sd), [0, 0, under])]));
                }
                palmsAlong(x, sides, () => x.held, x.t0 + T, { lean: () => 0, legs: s => ({ ...kneelLegs(kneelWay(T - Math.max(0, s - x.t0)), x.kp, x.kback), lean: 0 }) });
                if (t - x.t0 < T + 0.3)
                    return 'take: rise';
                S.kneeling = false;
                x.knelt = false;
                S.arms = Object.fromEntries(ARM_JOINTS.filter(n => sides.includes(n.split('_')[1])).map(n => [n, x.arms[n]]));
                x.from = [root.p[0], root.p[1]];
                phase('back');
            }
            if (x.phase === 'back') {
                // Back out with it, its arms as they hold it, until its far face is clear of what is over it: the rest
                // of a case 0.6 m deep slides out along the bed (a person knelt at the face draws it in only to the chest).
                const c = bodyAt(g.body), face = x.slot.face[0] * f[0] + x.slot.face[1] * f[1], short = c[0] * f[0] + c[1] * f[1] + reachOf(g.body, f) + TAKE_CLEAR - face;
                const went = (x.from[0] - root.p[0]) * f[0] + (x.from[1] - root.p[1]) * f[1];
                setHeading(x.backHeading ??= S.heading ?? yaw);
                // Stepped back as a step goal steps: toward a point as far behind it as the load is short, and 15 cm more
                // (a point that moved back with it as it went, the steps grew too short to move it).
                x.backTo ??= [x.from[0] - f[0] * Math.min(TAKE_BACK_MAX, short + 0.15), x.from[1] - f[1] * Math.min(TAKE_BACK_MAX, short + 0.15)];
                if (short <= 0)
                    x.outAt ??= t;
                if (x.outAt === undefined && went < TAKE_BACK_MAX && Math.hypot(x.backTo[0] - root.p[0], x.backTo[1] - root.p[1]) > 0.03) {
                    const to = x.backTo, d = [to[0] - root.p[0], to[1] - root.p[1]];
                    const fwd = d[0] * Math.cos(yaw) + d[1] * Math.sin(yaw), left = -d[0] * Math.sin(yaw) + d[1] * Math.cos(yaw), dist = Math.hypot(...d), v = Math.min(0.5, Math.max(STEP_MIN, 1.5 * dist)) / (dist || 1);
                    walking(Math.min(1, 0.4 + Math.min(1, dist / 0.25)), Math.max(-0.35, Math.min(0.5, fwd * v)), Math.max(-G.side, Math.min(G.side, left * v)));
                    return 'take: back';
                }
                // Out (once: it sways a few centimetres as it stands), it stands still before it lifts it.
                x.stopAt ??= t;
                walking(0, 0, 0);
                if (S.gait > 0.02 && t - x.stopAt < 1)
                    return 'take: back';
                if (x.outAt === undefined)
                    return refuse(`${g.body} did not come out of its slot`);
                if (x.up) {
                    // Out of the slot: the fixed palm lets it hang from both, so it swings level before it is brought in.
                    const fixedBy = sides.includes('r') ? 'r' : sides[0];
                    give({ verb: 'let_go', by: J(`hand_${fixedBy}`), body: g.body });
                    give({ verb: 'hold', by: J(`hand_${fixedBy}`), body: g.body, kind: 'ball', from: add(bodyPose(frame, g.body).p, rotq(bodyPose(frame, g.body).q, G0.local[fixedBy])), at: palmAt(fixedBy), within: 0.1, join: true });
                    x.fixedBy = fixedBy;
                    phase('level');
                    return 'take: level';
                }
                x.slot = null;
                x.drop = 0;
                x.lean = 0;
                x.b0 = undefined;
                phase('bring');
            }
            if (x.phase === 'level') {
                // Standing still, its arms as they hold it, until it hangs level: then the right palm holds it fixed (as
                // `bring` fixes a load taken level), and it is brought in.
                drive({ ...STAND, ...S.arms });
                const u = rotq(bodyPose(frame, g.body).q, x.up), fw = Math.atan2(u[0] * Math.cos(yaw) + u[1] * Math.sin(yaw), u[2]), was = x.swing;
                x.swing = fw;
                if (Math.abs(fw) < LEVEL_TILT || (was !== undefined && Math.sign(was) !== Math.sign(fw) && Math.abs(fw - was) < 0.5) || t - x.t0 >= 2 * LEVEL_WAIT) {
                    give({ verb: 'let_go', by: J(`hand_${x.fixedBy}`), body: g.body });
                    give({ verb: 'hold', by: J(`hand_${x.fixedBy}`), body: g.body, kind: 'fixed', within: 0.1, join: true });
                    x.fixedBy = null;
                    x.up = null;
                    x.slot = null;
                    x.drop = 0;
                    x.lean = 0;
                    x.b0 = undefined;
                    phase('bring');
                }
                else
                    return 'take: level';
            }
            if (x.phase === 'bring') {
                // In to the waist, up over what it stood on: two hands carry it centred, its near face 10 cm in front
                // of the hips and its bottom at least a metre up (over a cart's deck or a bench: carried lower, the walk
                // up to one pushed a cart away, and the tote was set down on the floor); one hand carries it at its side.
                if (!x.b0) {
                    x.b0 = Object.fromEntries(sides.map(sd => [sd, palmAt(sd)]));
                    const f = [Math.cos(yaw), Math.sin(yaw), 0], l = [-Math.sin(yaw), Math.cos(yaw), 0], c = bodyAt(g.body);
                    if (sides.length > 1) {
                        const want = add(root.p, f, 0.04 + reachOf(g.body, [-f[0], -f[1]]));
                        x.move = [want[0] - c[0], want[1] - c[1], Math.max(root.p[2] + 0.1, CARRY_CLEAR + downOf(g.body)) - c[2]];
                    }
                    else {
                        const want = add(add(root.p, f, 0.3), l, sides[0] === 'l' ? 0.2 : -0.2), p = x.b0[sides[0]];
                        x.move = [want[0] - p[0], want[1] - p[1], root.p[2] + 0.15 - p[2]];
                    }
                    x.corr = {};
                }
                // Hanging from two palms it is brought in slower: as fast as one hand brings a part, it swung 0.6 rad.
                // Taken from a squat it stands up as it brings it in, slower (stood up at once with a load, a person was
                // thrown back).
                const T = (x.up ? 1.8 : 1.3) + (x.drop > TAKE_SQUAT_DROP ? 0.8 : 0);
                const inWay = s => { const k = minjerk((s - x.t0) / T); return Object.fromEntries(sides.map(sd => [sd, add(add(x.b0[sd], x.move, k), [0, 0, 0.05 * Math.sin(Math.PI * Math.min(1, Math.max(0, s - x.t0) / T))])])); };
                const rise = x.drop > TAKE_SQUAT_DROP ? s => squat(x.drop * TAKE_KNEES, 1 - minjerk((s - x.t0) / T)) : null;
                if (x.doneAt === undefined)
                    palmsAlong(x, sides, inWay, x.t0 + T, { lean: s => (x.lean ?? 0) * (1 - minjerk((s - x.t0) / T)), legs: rise });
                else
                    drive({ ...STAND, ...S.arms });
                if (t - x.t0 >= T)
                    S.squatting = false;
                // Brought in, hanging between the palms: the right palm's hold becomes fixed as it swings through level
                // (within LEVEL_TILT of upright, or across upright since the decision before; it swings with no friction
                // at the palms, so it is never still), or after LEVEL_WAIT s.
                if (x.fixedBy && t - x.t0 >= T) {
                    const u = rotq(bodyPose(frame, g.body).q, x.up), fw = Math.atan2(u[0] * Math.cos(yaw) + u[1] * Math.sin(yaw), u[2]), was = x.swing;
                    x.swing = fw;
                    if (Math.abs(fw) < LEVEL_TILT || (was !== undefined && Math.sign(was) !== Math.sign(fw) && Math.abs(fw - was) < 0.5) || t - x.t0 >= T + LEVEL_WAIT) {
                        give({ verb: 'let_go', by: J(`hand_${x.fixedBy}`), body: g.body });
                        give({ verb: 'hold', by: J(`hand_${x.fixedBy}`), body: g.body, kind: 'fixed', within: 0.1, join: true });
                        x.fixedBy = null;
                        x.fixedAt = t;
                    }
                }
                if (x.doneAt === undefined && !x.fixedBy && (x.fixedAt === undefined ? t - x.t0 >= T + 0.6 : t - x.fixedAt >= 0.6)) {
                    // The arms' turns that hold it here: the pose its walks keep.
                    S.arms = Object.fromEntries(ARM_JOINTS.filter(n => sides.includes(n.split('_')[1])).map(n => [n, x.arms[n]]));
                    x.doneAt = t;
                    tell('done', { holding: g.body });
                }
                return 'carry';
            }
            drive(S.arms ? { ...STAND, ...S.arms } : STAND);
            return 'carry';
        }
        if (g.do === 'push' || g.do === 'jack') {
            // Face it, reach both hands (or one) to where they close on it, hold it, and keep it where the hands are
            // (push a cart's handle, steer a pallet jack's tiller).
            const c = bodyAt(g.body);
            if (!c) {
                tell('refused', { why: `no body ${g.body}` });
                return `${g.do}: no body`;
            }
            // Where the hands close: the handle given, else the side of the body nearest the person, 6 cm in.
            const grip = g.handle ?? g.at ?? (() => {
                const u = [c[0] - root.p[0], c[1] - root.p[1]], n = Math.hypot(...u) || 1, half = reachOf(g.body, [u[0] / n, u[1] / n]);
                return [c[0] - u[0] / n * Math.max(0, half - 0.06), c[1] - u[1] / n * Math.max(0, half - 0.06), c[2]];
            })();
            if (x.phase === null || x.phase === 'face') {
                // It faces the cart or jack whose handle it reaches for; if already facing a pallet jack within 18°,
                // reach directly without taking extra spot-turn steps beside its chassis.
                x.phase = 'face';
                const err = Math.abs(wrap(Math.atan2(c[1] - root.p[1], c[0] - root.p[0]) - yaw));
                if ((g.do === 'jack' && err < 0.32 && S.gait < 0.02) || facing(c))
                    phase('reach');
                return `${g.do}: face`;
            }
            const sides = sidesOf(g.do === 'jack' ? { hands: g.hands ?? 'right' } : g);
            if (x.phase === 'reach') {
                x.want ??= Object.assign({}, ...sides.map(sd => armTo(sd, grip) ?? { miss: true }));
                if (x.want.miss) {
                    tell('refused', { why: `${g.body} is out of ${U}'s reach` });
                    drive(STAND);
                    return `${g.do}: out of reach`;
                }
                x.from ??= armsNow();
                drive(armsToward(x.from, { ...x.from, ...x.want }, x.t0, 1.1));
                if (t - x.t0 >= 1.2) {
                    for (const sd of sides)
                        give({ verb: 'hold', by: J(`hand_${sd}`), body: g.body, kind: 'spring', within: 0.2, join: true, ...(g.handle ? { at: g.handle } : {}) });
                    phase('grip');
                }
                return `${g.do}: reach`;
            }
            if (x.phase === 'grip') {
                drive({ ...STAND, ...x.from, ...x.want });
                const mine = heldNow().filter(h => h.body === g.body);
                if (mine.length >= sides.length) {
                    S.held = mine.map(h => h.by);
                    phase('bring');
                }
                else if (t - x.t0 > 0.6) {
                    for (const h of mine)
                        give({ verb: 'let_go', by: h.by, body: g.body });
                    tell('refused', { why: `${U}'s hands did not close on ${g.body}` });
                    drive(STAND);
                    return `${g.do}: missed`;
                }
                return `${g.do}: grip`;
            }
            if (x.phase === 'bring') {
                drive({ ...STAND, ...x.from, ...x.want });
                if (t - x.t0 >= 0.1) {
                    S.arms = Object.fromEntries(Object.entries({ ...x.from, ...x.want }).filter(([n]) => sides.some(sd => n.endsWith(`_${sd}`)) || n === 'spine_lower'));
                    // A tiller in its hand: where the hand holds it (the tiller's body frame), and where the hand is
                    // from its hips (its own frame). Its walks keep the hand there (below, `jackSide`).
                    if (g.do === 'jack' && !S.jack) {
                        const hand = bodyAt(J(`hand_${sides[0]}`)), b = bodyPose(frame, g.body), c = Math.cos(yaw), sn = Math.sin(yaw), d = [hand[0] - root.p[0], hand[1] - root.p[1]];
                        S.jack = { body: g.body, by: J(`hand_${sides[0]}`), grip: rotq([-b.q[0], -b.q[1], -b.q[2], b.q[3]], [hand[0] - b.p[0], hand[1] - b.p[1], hand[2] - b.p[2]]), hand: [d[0] * c + d[1] * sn, -d[0] * sn + d[1] * c] };
                    }
                    x.doneAt ??= t;
                    tell('done', { holding: g.body });
                }
                return g.do === 'push' ? 'push' : 'steer';
            }
            drive(S.arms ? { ...STAND, ...S.arms } : STAND);
            return g.do === 'push' ? 'push' : 'steer';
        }
        if (g.do === 'put' && (x.carried ??= !!(S.carry && heldNow().some(h => h.body === S.carry.body)))) {
            // What its hands carry: up (over the edge of what it goes on), out over the place, down onto it (its centre
            // to `at`, 2 cm over), let go, the palms open off its sides, and the arms down.
            const K = (x.K ??= S.carry), sides = K.sides, add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
            if (g.at && (x.phase === null || x.phase === 'face')) {
                x.phase = 'face';
                // To kneel, it faces so the place is KNEEL_SIDE to its right: before the right knee it kneels on, clear
                // of the left leg (straight ahead, the parcel came down on the left shin).
                const d = [g.at[0] - root.p[0], g.at[1] - root.p[1]], h = Math.atan2(d[1], d[0]) + (g.at[2] < KNEEL_BELOW ? Math.asin(Math.min(1, KNEEL_SIDE / Math.max(KNEEL_SIDE, Math.hypot(...d)))) : 0);
                if (!facing([root.p[0] + Math.cos(h), root.p[1] + Math.sin(h)]))
                    return 'put: face';
                x.phase = null;
            }
            // A place on the floor: it half-kneels first, the load held as it carries it, then puts it from there.
            if (x.phase === null && g.at && g.at[2] < KNEEL_BELOW && !x.knelt) {
                S.kneeling = true;
                // How far back the right foot swings: so that its knee comes down KNEEL_GAP short of what it carries, put
                // (half its depth along the heading, and the knee's own). Swung back a fixed half metre, the knee came
                // down under the parcel's place, or the place was out of the arms' reach.
                const c = Math.cos(yaw), sn = Math.sin(yaw), b = bodyPose(frame, K.body), sz = sizeOf(K.body);
                const deep = [0, 1, 2].reduce((m, i) => { const a = rotq(b.q, [0, 1, 2].map(n => (n === i ? 1 : 0))); return m + Math.abs(a[0] * c + a[1] * sn) * sz[i] / 2; }, 0);
                const hips = [(jointAt(frame, 'hip_l')[0] + jointAt(frame, 'hip_r')[0]) / 2, (jointAt(frame, 'hip_l')[1] + jointAt(frame, 'hip_r')[1]) / 2];
                // The hips go back 0.15 legs' lengths over the left foot in the lunge.
                const ahead = (g.at[0] - hips[0]) * c + (g.at[1] - hips[1]) * sn, knee = -toeAt(KNEEL_TOES)[0] + L2, toe = toeAt(-0.45)[0];
                x.kback = Math.max(-0.65 * legLen / 0.9, Math.min(-0.35 * legLen / 0.9, ahead - deep - KNEEL_GAP * legLen / 0.9 - knee - toe + 0.15 * legLen / 0.9));
                phase('kneel');
            }
            if (x.phase === 'kneel') {
                const t0 = x.t0;
                if (t - t0 >= KNEEL_LUNGE && !x.kp)
                    x.kp = kneelPlan();
                drive(tau => kneelFor({ v: Math.min(x.kp ? 2 : 1, kneelWay(t + tau - t0)), lean: lerp(0, KNEEL_HOLD_LEAN, minjerk((t + tau - t0) / KNEEL_LUNGE)) }));
                if (t - t0 < KNEEL_LUNGE + KNEEL_DOWN + 0.4)
                    return 'put: kneel';
                x.knelt = true;
                phase(null);
            }
            if (x.phase === null) {
                x.b0 = Object.fromEntries(sides.map(sd => [sd, palmAt(sd)]));
                x.c0 = bodyAt(K.body);
                x.to = g.at ? [g.at[0], g.at[1], g.at[2] + 0.02] : x.c0;
                x.up = Math.max(x.c0[2], x.to[2] + 0.08);
                // A place lower than its palms reach standing: it squats as it lowers it, the load close in front of it.
                const sh = sides.map(sd => shoulderAt(frame, sd)[2]);
                const palmZ = x.to[2] + Math.max(...sides.map(sd => x.b0[sd][2])) - x.c0[2];
                x.drop = x.knelt ? 0 : Math.max(0, Math.max(...sh) - PUT_REACH - palmZ);
                phase('lower');
            }
            const T1 = 0.7, T2 = 1.6;
            const centre = s => {
                const u = s - x.t0, c0 = x.c0, to = x.to;
                if (u < T1)
                    return [c0[0], c0[1], lerp(c0[2], x.up, minjerk(u / T1))];
                // Across first, then down: lowered while it still moved across, it dragged a cart's deck away from under it.
                const k = (u - T1) / T2, kh = minjerk(k / 0.55), kz = minjerk((k - 0.6) / 0.4);
                return [lerp(c0[0], to[0], kh), lerp(c0[1], to[1], kh), lerp(x.up, to[2], kz)];
            };
            const palms = s => { const c = centre(s); return Object.fromEntries(sides.map(sd => [sd, add(x.b0[sd], [c[0] - x.c0[0], c[1] - x.c0[1], c[2] - x.c0[2]])])); };
            if (x.phase === 'lower') {
                // Leaning far out with what it holds, the arms sag under it and it meets what it goes on before it is
                // over it: past a small lean the place is out of reach, and the floor steps the person closer.
                const legs = x.knelt ? s => { const b = lerp(KNEEL_HOLD_LEAN, KNEEL_LEAN, minjerk((s - x.t0) / (T1 + T2))), lower = Math.min(b, 0.45); return { ...kneelLegs(2, x.kp, x.kback), lean: lower, spine_upper: b - lower }; }
                    : x.drop > 0 ? s => squat(x.drop, minjerk((s - x.t0) / (T1 + T2))) : null;
                S.squatting = x.drop > 0;
                // Squatting, its reach is judged once it is down: from where it stood the place is out of reach.
                // A load already down on its place (within 6 cm of it across and 5 cm in height) is put, whatever the
                // arms' solve still lacks: a 6.5 kg case squatted down onto an AMR's deck stood on it 4 cm short as the
                // solve called the place out of reach, and the person stood up with it again (and one held 4.3 cm over it).
                const c = bodyAt(K.body), down = c && Math.hypot(c[0] - x.to[0], c[1] - x.to[1]) < 0.06 && Math.abs(c[2] - x.to[2]) < 0.05;
                if (palmsAlong(x, sides, palms, x.t0 + T1 + T2, { maxLean: 0.15, legs }) > (x.knelt ? KNEEL_SHORT : 0.02) && (!legs || t >= x.t0 + T1 + T2 + 0.3) && !down) {
                    // Out of reach from its squat: it stands up with what it carries first (stood up at once, it was
                    // thrown half a metre back), then says so.
                    if (legs) {
                        phase(x.knelt ? 'unkneel' : 'unsquat');
                        return 'put: up';
                    }
                    tell('refused', { why: `the place at ${g.at.map(v => v.toFixed(2)).join(', ')} is out of ${U}'s reach` });
                    drive({ ...STAND, ...S.arms });
                    return 'put: out of reach';
                }
                // Knelt, the arms take longer to bring the palms onto their place: the load hangs further out.
                if (t - x.t0 >= T1 + T2 + (x.knelt ? 0.8 : 0.3)) {
                    for (const sd of sides)
                        give({ verb: 'let_go', by: J(`hand_${sd}`), body: K.body });
                    x.open = Object.fromEntries(sides.map(sd => [sd, palmAt(sd)]));
                    x.out = Object.fromEntries(sides.map(sd => { const k = sd === 'l' ? 1 : -1; return [sd, [-Math.sin(yaw) * k, Math.cos(yaw) * k, 0]]; }));
                    phase('open');
                }
                return 'put: lower';
            }
            if (x.phase === 'unkneel') {
                // Up from the half-kneel with what it carries: back along the way down, the right foot forward again.
                const t0 = x.t0, T = KNEEL_LUNGE + KNEEL_DOWN;
                drive(tau => kneelFor({ v: kneelWay(T - (t + tau - t0)), lean: KNEEL_HOLD_LEAN }));
                if (t - t0 < T + 0.3)
                    return 'put: up';
                S.kneeling = false;
                tell('refused', { why: `the place at ${g.at.map(v => v.toFixed(2)).join(', ')} is out of ${U}'s reach` });
                drive({ ...STAND, ...S.arms });
                return 'put: out of reach';
            }
            if (x.phase === 'unsquat') {
                const rise = G.rise * 0.6;
                drive(tau => {
                    const { lean, ...legs } = squat(x.drop, 1 - minjerk((t + tau - x.t0) / rise)), arms = { ...STAND, ...S.arms };
                    return { ...arms, ...legs, spine_lower: arms.spine_lower + lean };
                });
                if (t - x.t0 < rise + 0.2)
                    return 'put: up';
                S.squatting = false;
                tell('refused', { why: `the place at ${g.at.map(v => v.toFixed(2)).join(', ')} is out of ${U}'s reach` });
                drive({ ...STAND, ...S.arms });
                return 'put: out of reach';
            }
            const heldLegs = x.knelt ? () => ({ ...kneelLegs(2, x.kp, x.kback), lean: Math.min(KNEEL_LEAN, 0.45), spine_upper: KNEEL_LEAN - Math.min(KNEEL_LEAN, 0.45) }) : x.drop > 0 ? () => squat(x.drop, 1) : null;
            if (x.phase === 'open') {
                // The palms off its sides (6 cm out, 2 up), so the arms coming down do not drag it.
                const T = 0.4, palms2 = s => Object.fromEntries(sides.map(sd => [sd, add(add(x.open[sd], x.out[sd], 0.06 * minjerk((s - x.t0) / T)), [0, 0, 0.02 * minjerk((s - x.t0) / T)])]));
                palmsAlong(x, sides, palms2, Infinity, { lean: () => x.lean ?? 0, legs: heldLegs });
                if (t - x.t0 >= T + 0.1) {
                    // Then back at that height, PUT_CLEAR behind its near face and PUT_CLOSE in front of its hips at most:
                    // the arms swung down from beside it came down on what it stands on, and the step back after dragged
                    // that along. A picker's put of a tote on a cart pulled the cart (on its castors) 0.46 m off its spot,
                    // and the AMR took it without the tote (the logistics hall: its packers' four failed packs).
                    const f = [Math.cos(yaw), Math.sin(yaw), 0], b = bodyPose(frame, K.body).p, near = b[0] * f[0] + b[1] * f[1] - reachOf(K.body, [-f[0], -f[1]]), hips = root.p[0] * f[0] + root.p[1] * f[1];
                    x.back = Object.fromEntries(sides.map(sd => { const p = palms2(x.t0 + T)[sd], along = p[0] * f[0] + p[1] * f[1]; return [sd, { p, by: Math.max(0, along - Math.min(near - PUT_CLEAR, hips + PUT_CLOSE)) }]; }));
                    x.f = f;
                    phase('back');
                }
                return 'put: open';
            }
            if (x.phase === 'back') {
                const T = 0.5, palms3 = s => Object.fromEntries(sides.map(sd => [sd, add(x.back[sd].p, x.f, -x.back[sd].by * minjerk((s - x.t0) / T))]));
                palmsAlong(x, sides, palms3, Infinity, { lean: () => x.lean ?? 0, legs: heldLegs });
                if (t - x.t0 >= T + 0.1) {
                    if (x.knelt || x.drop > 0) {
                        x.from = armsNow();
                        phase('down');
                    }
                    else {
                        // Standing, down and back in a straight line to beside its hips before the arms go to its
                        // sides: swung down from out in front (the joints' way), a hand came down on the cart's end
                        // 0.27 m in front of it and pushed the cart off its spot.
                        const c = Math.cos(yaw), sn = Math.sin(yaw);
                        x.low = Object.fromEntries(sides.map(sd => { const k = sd === 'l' ? 1 : -1; return [sd, { p: palms3(x.t0 + T)[sd], to: [root.p[0] - sn * k * PUT_HIPS[0], root.p[1] + c * k * PUT_HIPS[0], root.p[2] + PUT_HIPS[1]] }]; }));
                        phase('drop');
                    }
                }
                return 'put: back';
            }
            if (x.phase === 'drop') {
                const T = 0.7, palms4 = s => Object.fromEntries(sides.map(sd => [sd, x.low[sd].p.map((v, i) => lerp(v, x.low[sd].to[i], minjerk((s - x.t0) / T)))]));
                palmsAlong(x, sides, palms4, Infinity, { lean: () => x.lean ?? 0 });
                if (t - x.t0 >= T + 0.1) {
                    x.from = armsNow();
                    phase('down');
                }
                return 'put: back';
            }
            if (x.knelt) {
                // The arms down, the back up, then up out of the half-kneel: back along the way down, and the right
                // foot's one swing forward.
                const t0 = x.t0, A = 0.9, T = KNEEL_LUNGE + KNEEL_DOWN;
                drive(tau => {
                    const u = t + tau - t0, arms = armsToward(x.from, null, t0, 0.8)(tau);
                    return kneelFor({ v: kneelWay(T - Math.max(0, u - A)), lean: lerp(KNEEL_LEAN, KNEEL_HOLD_LEAN, minjerk(u / A)), arms: { ...arms, spine_lower: STAND.spine_lower } });
                });
                if (t - t0 >= A + T + 0.3) {
                    S.arms = null;
                    S.held = [];
                    S.carry = null;
                    x.doneAt ??= t;
                    S.kneeling = false;
                    tell('done', { put: K.body });
                }
                return t - t0 < A ? 'put: arms down' : 'put: up';
            }
            // The arms down, and up out of its squat.
            const rise = x.drop > 0 ? G.rise * 0.6 : 0;
            drive(tau => {
                const arms = armsToward(x.from, null, x.t0, 0.8)(tau);
                if (!rise)
                    return arms;
                const { lean, ...legs } = squat(x.drop, 1 - minjerk((t + tau - x.t0) / rise));
                return { ...arms, ...legs, spine_lower: arms.spine_lower + lean };
            });
            if (t - x.t0 >= Math.max(0.9, rise + 0.2)) {
                S.arms = null;
                S.held = [];
                S.carry = null;
                x.doneAt ??= t;
                S.squatting = false;
                tell('done', { put: K.body });
            }
            return 'put: arms down';
        }
        if (g.do === 'put') {
            // What its hands hold by a handle (a cart, a tiller): up first (over the edge of what it goes on), out to the
            // place, let go, and its arms down; with no place, let go where it is.
            const held = heldNow();
            // It faces the place first.
            if (g.at && held.length && (x.phase === null || x.phase === 'face')) {
                x.phase = 'face';
                if (!facing(g.at))
                    return 'put: face';
                x.phase = null;
            }
            if (x.phase === null) {
                if (!held.length) {
                    S.arms = null;
                    x.doneAt ??= t;
                    tell('done', { holding: null });
                    drive(STAND);
                    return 'put: nothing held';
                }
                x.body = held[0].body;
                x.from = armsNow();
                x.sides = held.map(h => h.by.endsWith('-hand-l') ? 'l' : 'r');
                const reach = g.at ? x.sides.map(sd => armTo(sd, g.at)) : [];
                if (reach.some(r => !r)) {
                    tell('refused', { why: `the place at ${g.at.map(v => v.toFixed(2)).join(', ')} is out of ${U}'s reach` });
                    drive(S.arms ? { ...STAND, ...S.arms } : STAND);
                    return 'put: out of reach';
                }
                x.want = g.at ? Object.assign({}, ...reach) : x.from;
                phase('lower');
            }
            if (x.phase === 'lower') {
                const up = Object.fromEntries(Object.entries(x.from).map(([n, v]) => [n, /^shoulder_[lr]$/.test(n) ? v + 0.35 : v]));
                drive(t - x.t0 < 0.7 && g.at ? armsToward(x.from, up, x.t0, 0.6) : armsToward(g.at ? up : x.from, { ...x.from, ...x.want }, x.t0 + (g.at ? 0.7 : 0), g.at ? 1.0 : 0.01));
                if (t - x.t0 >= (g.at ? 1.8 : 0.05)) {
                    for (const h of held)
                        give({ verb: 'let_go', by: h.by, body: h.body });
                    phase('free');
                }
                return 'put: lower';
            }
            drive(armsToward({ ...x.from, ...x.want }, null, x.t0, 0.8));
            if (t - x.t0 >= 0.9 && !held.length) {
                S.arms = null;
                S.held = [];
                x.doneAt ??= t;
                tell('done', { put: x.body });
            }
            return 'put: arms down';
        }
        if (g.do === 'press') {
            // A control panel's button: the right hand to 2 cm past its face, held 0.6 s, and back.
            if (x.phase === null || x.phase === 'face') {
                x.phase = 'face';
                if (facing(g.at))
                    phase('reach');
                return 'press: face';
            }
            x.want ??= armTo('r', g.at);
            if (!x.want) {
                tell('refused', { why: `the button at ${g.at.map(v => v.toFixed(2)).join(', ')} is out of ${U}'s reach` });
                drive(STAND);
                return 'press: out of reach';
            }
            x.from ??= armsNow();
            const T = t - x.t0;
            drive(T < 1.6 ? armsToward(x.from, { ...x.from, ...x.want, elbow_r: x.want.elbow_r - 0.08 }, x.t0, 1.0) : armsToward({ ...x.from, ...x.want }, S.arms ?? x.from, x.t0 + 1.6, 0.8));
            if (T >= 2.5) {
                x.doneAt ??= t;
                tell('done', { pressed: g.at });
            }
            return T < 1.6 ? 'press' : 'press: back';
        }
        if (g.do === 'inspect') {
            // With a gauge in its right hand (what it took), the gauge to the part for `seconds`, then the reading.
            const c = bodyAt(g.body), gauge = heldNow().find(h => h.by === J('hand_r'));
            if (!c || !gauge) {
                tell('refused', { why: !c ? `no body ${g.body}` : `${U} holds no gauge in its right hand` });
                drive(S.arms ? { ...STAND, ...S.arms } : STAND);
                return 'inspect: refused';
            }
            if (x.phase === null || x.phase === 'face') {
                x.phase = 'face';
                if (facing(c))
                    phase('gauge');
                return 'inspect: face';
            }
            const near = [c[0] - Math.cos(yaw) * (sizeOf(g.body)[0] / 2 + 0.05), c[1] - Math.sin(yaw) * (sizeOf(g.body)[0] / 2 + 0.05), Math.max(c[2], 0.7)];
            x.want ??= armTo('r', near) ?? S.arms;
            x.from ??= armsNow();
            const hold = g.seconds ?? 4, T = t - x.t0;
            drive(T < hold + 1 ? armsToward(x.from, { ...x.from, ...x.want }, x.t0, 1.0) : armsToward({ ...x.from, ...x.want }, S.arms, x.t0 + hold + 1, 0.8));
            if (T >= hold + 1.9) {
                x.doneAt ??= t;
                const mm = sizeOf(g.body).map(v => Math.round(v * 100000) / 100);
                tell('done', { inspected: g.body, gauge: gauge.body, reading_mm: mm });
            }
            return 'inspect';
        }
        if (g.do === 'hand') {
            // What it holds, held out at chest height; once `to` holds it too, it lets go.
            const mine = heldNow().filter(h => h.body === g.body), theirs = sensors.some(r => r.robot === g.to && r.channel === 'holds' && r.values.holds.some(h => h.body === g.body));
            if (!mine.length && !theirs) {
                tell('refused', { why: `${U} does not hold ${g.body}` });
                drive(STAND);
                return 'hand: nothing held';
            }
            x.from ??= armsNow();
            if (theirs && mine.length) {
                for (const h of mine)
                    give({ verb: 'let_go', by: h.by, body: g.body });
                x.gave ??= t;
            }
            if (x.gave !== undefined && !mine.length) {
                drive(armsToward(x.from, null, x.gave, 0.8));
                if (t - x.gave > 0.9) {
                    S.arms = null;
                    S.held = [];
                    S.carry = null;
                    x.doneAt ??= t;
                    tell('done', { handed: g.body, to: g.to });
                }
                return 'hand: let go';
            }
            const out = Object.fromEntries(mine.map(h => h.by.endsWith('-hand-l') ? 'l' : 'r').flatMap(sd => [[`shoulder_${sd}`, 1.1], [`elbow_${sd}`, 0.45]]));
            drive(armsToward(x.from, { ...x.from, ...out }, x.t0, 1.0));
            if (t - x.t0 > 30) {
                tell('refused', { why: `${g.to} did not take ${g.body}` });
                return 'hand: not taken';
            }
            return 'hand: hold out';
        }
        if (g.do === 'idle') {
            const act = g.activity ?? 'still', base = S.posture === 'seated' ? seatedPose(S.riding ? RIDING : {}) : S.arms ? { ...STAND, ...S.arms } : STAND, T = t - x.t0, seated = S.posture === 'seated';
            // Whom it talks with (their head), or the point it types at or looks at.
            // One who is a ghost is not there to talk with: it talks to no one in particular.
            const other = g.with && !ghostKey.split(' ').includes(g.with) ? at.get(bodyId(g.with, 'head')) : undefined;
            const target = other !== undefined ? [frame[other], frame[other + 1], frame[other + 2]] : g.at ?? null;
            // Talking standing, it turns to face them first (a turn of more than a third of a radian, stepping round).
            if (act === 'talk' && target && !seated) {
                const want = Math.atan2(target[1] - root.p[1], target[0] - root.p[0]), e = wrap(want - (S.heading ?? yaw));
                if (Math.abs(e) > 0.35 || (x.facing && Math.abs(wrap(want - yaw)) > 0.12)) {
                    x.facing = true;
                    setHeading((S.heading ?? yaw) + Math.max(-G.turn * 0.7 * ramp, Math.min(G.turn * 0.7 * ramp, e)));
                    walking(Math.abs(wrap(want - yaw)) > 0.08 ? 0.6 : 0, 0.0001, 0, lookAt(frame, target));
                    if (Math.abs(wrap(want - yaw)) < 0.12 && S.gait < 0.02)
                        x.facing = false;
                    return 'talk: turn to them';
                }
            }
            const typing = act === 'type' && g.at ? reachTo(frame, g.at, 'both').joints : null;
            const looking = target ? lookAt(frame, target) : null;
            // At a bench: where its hands work (both at `at`; examining, held up 25 cm over it; picking, the bin and
            // the place it puts to), the trunk leaning over for what the arms lack, and its own way of standing.
            const work = ['assemble', 'examine', 'pick'].includes(act) && g.at ? benchWork(frame, act, g, x, T) : null;
            const desk = ['write', 'page'].includes(act) && g.at ? deskWork(frame, act, g) : null;
            const stand = seated || act === 'still' ? {} : stance;
            drive(tau => {
                const u = T + tau, want = { ...base, ...stand };
                if (work) {
                    Object.assign(want, work.pose(u));
                    want.spine_lower = (want.spine_lower ?? 0) + work.lean;
                }
                else if (desk)
                    Object.assign(want, desk(u));
                else if (act === 'type' && (seated || typing)) {
                    Object.assign(want, seated ? TYPING : { spine_lower: 0.1 }, seated ? S.trunk ?? {} : {}, typing ?? {});
                    // Typing: each forearm taps at its own pace, each wrist with it; the head reads, a little down.
                    want.elbow_l += 0.04 * Math.sin(u * 2 * Math.PI * 0.6) + 0.025 * Math.sin(u * 2 * Math.PI * 2.3);
                    want.elbow_r += 0.04 * Math.sin(u * 2 * Math.PI * 0.5 + 2) + 0.025 * Math.sin(u * 2 * Math.PI * 2.9 + 1.3);
                    want.wrist_l = (want.wrist_l ?? 0) + 0.08 * Math.sin(u * 2 * Math.PI * 3.1);
                    want.wrist_r = (want.wrist_r ?? 0) + 0.08 * Math.sin(u * 2 * Math.PI * 2.7 + 0.8);
                    want.neck_turn = 0.12 * Math.sin(u * 2 * Math.PI / 7);
                    want.neck_nod = 0.2;
                }
                else if (act === 'talk') {
                    // Talking: it looks at them, nods now and then, and its hands move as it speaks.
                    Object.assign(want, looking ?? {});
                    want.neck_nod = (want.neck_nod ?? 0) + 0.06 * Math.sin(u * 2 * Math.PI / 3.3);
                    want.neck_lean = 0.05 * Math.sin(u * 2 * Math.PI / 5.1);
                    want.elbow_r = (want.elbow_r ?? 0.18) + 0.5 + 0.25 * Math.max(0, Math.sin(u * 2 * Math.PI / 2.7));
                    want.shoulder_r = (want.shoulder_r ?? 0) + 0.25 + 0.1 * Math.sin(u * 2 * Math.PI / 2.7);
                    want.wrist_r = 0.2 * Math.sin(u * 2 * Math.PI / 1.9);
                    want.elbow_l = (want.elbow_l ?? 0.18) + 0.2 * Math.max(0, Math.sin(u * 2 * Math.PI / 4.3 + 1));
                }
                else if (act === 'look') {
                    if (looking)
                        Object.assign(want, looking);
                    else {
                        // Looking about: the head turns to one side, holds, turns to the other, now and then down.
                        want.neck_turn = 0.7 * Math.sin(u * 2 * Math.PI / 9) * Math.min(1, u / 2);
                        want.neck_nod = 0.15 * Math.max(0, Math.sin(u * 2 * Math.PI / 6.5));
                    }
                }
                return want;
            }, seated ? seatedStiff : 1);
            if (g.seconds !== undefined && T >= g.seconds)
                x.doneAt ??= t;
            return S.posture === 'seated' ? `seated: ${act}` : `idle: ${act}`;
        }
        return g.do;
    }
    return {
        state: S,
        act({ t, frame, sensors = [] }) {
            commands.length = 0;
            planT = t;
            heldAll = new Set(sensors.filter(r => r.channel === 'holds').flatMap(r => (r.values?.holds ?? []).map(h => h.body)));
            seeGhosts(sensors);
            // A ghost is out of its walk map too: a way is not planned round one.
            heldMine = [...(sensors.find(r => r.robot === U && r.channel === 'holds')?.values?.holds ?? []).map(h => h.body), ...ownAssist, ...ghostIds];
            lastFrame = frame;
            steering = new Set((sensors.find(r => r.robot === U && r.channel === 'holds')?.values?.holds ?? []).map(h => vehicles.find(v => h.body.startsWith(`${v.unit}-`))?.unit).filter(Boolean));
            const root = pose(frame, 'pelvis');
            // A person placed in the world first stands on it: its harness gives nothing until the floor has held it
            // still (its pelvis sinking under 5 cm/s, a quarter of a second at least, a second and a half at most). Driven from
            // the first step, before its feet had met the floor, a person standing in an office was thrown.
            S.placed ??= t;
            if (!S.settled) {
                if (t - S.placed < 0.25 || (Math.abs(root.v[2]) > 0.05 && t - S.placed < 1.5))
                    return { commands: [], predict: {}, phase: 'stand' };
                S.settled = true;
            }
            // Its heights are from the ground it was placed on (its lowest body then: a foot), not from z = 0: a person in
            // a yard 1.2 m below the hall's floor read as down from its first step.
            // On a slope its ground is where its feet are now: its hips over its lower foot (a person walking down a 10 %
            // slope read as down from where it was placed once it had gone 0.45 m lower, and stopped and fell).
            S.ground ??= Math.min(...[...at.entries()].filter(([id]) => id.startsWith(`${U}-`)).map(([, o]) => frame[o + 2])) - 0.05;
            const feet = FEET.map(n => at.get(J(n))).filter(o => o !== undefined);
            S.footUp ??= feet.length ? Math.min(...feet.map(o => frame[o + 2])) - S.ground : 0;
            const up = root.p[2] - (feet.length ? Math.min(...feet.map(o => frame[o + 2])) - S.footUp : S.ground);
            S.z0 ??= up;
            // Down (the pelvis under 55 % of its standing height, not on a seat; squatting or kneeling, under 30 %: a squat
            // to put something at 10 cm brings it to 42 %, a half-kneel to 38 %): it gives no more commands until it is up again (over 80 % for a
            // second, a push it rode out), then starts its goal again.
            const climbing = S.exec?.g?.do === 'ride' || S.exec?.g?.do === 'get-off';
            const lowering = S.exec?.g?.do === 'sit' && S.exec?.phase === 'lower';
            if (S.posture !== 'seated' && !climbing && up < (S.squatting || S.kneeling || lowering ? 0.3 : 0.55) * S.z0) {
                S.done = 'fallen';
                S.upSince = null;
            }
            if (S.done === 'fallen') {
                if (up > 0.8 * S.z0)
                    S.upSince ??= t;
                else
                    S.upSince = null;
                if (S.upSince === null || t - S.upSince < 1)
                    return { commands: [], predict: {}, phase: 'fallen' };
                S.done = false;
                S.sent = {};
                S.stiff = {};
                S.gait = 0;
                if (S.exec)
                    start(S.exec.g, t);
            }
            if (S.heading === null)
                setHeading(yawOf(root.q));
            // The goal it is to do: someone else's (a goal not of its routine takes the person over), else its own.
            const asked = sensors.find(r => r.robot === U && r.channel === 'goal')?.values ?? null;
            if (asked && asked.plan?.policy !== spec.id && asked.step !== S.extStep) {
                S.extStep = asked.step;
                S.ext = asked;
                start(asked, t);
            }
            if (!S.ext) {
                if (!S.own || (S.exec?.doneAt !== undefined && t - S.exec.doneAt >= (S.wait ?? 0) && S.k >= 0)) {
                    const g = nextOwn(t);
                    if (g)
                        start(g, t);
                }
            }
            S.phys = sensors.find(r => r.robot === U && r.channel === 'physiology')?.values ?? null;
            S.mind = sensors.find(r => r.robot === U && r.channel === 'mind')?.values ?? null;
            if (S.phys || S.mind) {
                const bp = breathPostureDelta(S.phys, S.mind, t);
                const calmTask = !S.exec || S.exec.g?.do === 'idle' || S.exec.g?.do === 'turn' || S.exec.g?.do === 'reach';
                S.vitality = { ...bp, scale: calmTask ? 1.0 : 0.35 };
            }
            else
                S.vitality = null;
            S.walkedThisTick = false;
            const what = step(t, frame, sensors);
            if (!S.walkedThisTick && (S.sentGait > 0 || S.sentVx !== 0 || S.sentVy !== 0 || S.sentCrouch > 0))
                setAssist(undefined, 0, 0, 0, 0, !S.arms);
            express(t, what, S.mind, S.phys);
            // A goal someone else gave, done: said on its status channel (with the task it was for), once.
            if (S.ext && S.exec?.doneAt !== undefined && S.reported !== S.extStep) {
                S.reported = S.extStep;
                commands.push({ verb: 'status', unit: U, state: 'done', of: S.extStep, do: S.ext.do, ...(S.ext.task ? { task: S.ext.task } : {}) });
            }
            const label = S.ext ? `taken over: ${what}` : what;
            return { commands: [...commands], predict: {}, phase: S.exec?.doneAt !== undefined && S.ext ? `taken over: ${S.ext.do} done` : label };
        }
    };
}
