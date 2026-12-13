/**
 * THE VEHICLE CONTROLLER (docs/formats.md § a factory floor, "vehicles"): the `vehicle` policy of a scene, which drives
 * a robot of bodies on its wheels (a forklift, a reach truck, a tugger, a pallet jack, an AMR, a yard tractor) by its own
 * joints' motors: each wheel's speed servo, its steering hinges, its lift's slides. The engine does the rest: the tyres
 * push on the floor by friction, the load sits on the forks by contact, a train follows its hitch, and a vehicle that
 * brakes too hard slides.
 *
 *   { id, kind: "vehicle", unit, class, chassis?, drive: { wheels: { <joint>: [x, y] }, radius, damping?,
 *       steer?: { joint | joints: { <joint>: [x, y] }, axle: front | rear }, track?, wheelbase?, ref? },
 *     lift?: { joint | joints: [<stage>…], max?, cell? }, reach?: { joint, max? }, hitch?: { body?, at: [x, y, z],
 *     lift?: { joint, height } }, pedal?: { joint, above, spring? }, handle?: [x, y, z], capacity_kg?, driver?, seat?, hz? }
 *
 * `wheels` gives each driven wheel's joint and where it stands on the chassis (m, the chassis body's frame: x forward,
 * y left, about its centre of mass); a route's points are where its reference point goes (the middle of the axle that
 * does not steer, below, or `drive.ref` where no driven wheel is on it: a pallet jack's load rollers, a reach truck's
 * load wheels); `steer` the hinge that turns an axle (a forklift's rear axle, a tugger's front wheel, a reach truck's
 * drive unit), or the hinges of each steered wheel with where each stands (`joints`: a yard tractor's two knuckles, each
 * turned to its own Ackermann angle); none: the vehicle turns by its wheels' difference (an AMR's differential drive).
 * `lift`: the slide that raises its forks, or its mast's stages from the lowest (`joints`: they share the height, each
 * in proportion to its travel); `reach`: the slide that moves a reach truck's mast out along its outriggers. `hitch`:
 * the body that couples what it tows (default its chassis) and the point on it (m, that body's frame about its centre
 * of mass: a tugger's hitch pin, a yard tractor's fifth wheel's lock); `hitch.lift` the slide that lifts it (a fifth
 * wheel) and how high it lifts what it couples.
 *
 * `driver`: the person who drives it (a unit of the scene); the vehicle moves only while that person rides it (a fixed
 * `hold` with `ride`: seated, or standing on its platform) or holds its tiller (a walk-behind pallet jack), and every
 * command is the driver's (`by` is the driver's harness's principal). `pedal`: its presence pedal (a stand-up tugger's,
 * a stand-up reach truck's): the driver aboard is not enough, the pedal's joint must be pressed below `above` (m) by
 * the weight of the person who stands on it; the controller sets the pedal's return spring (`spring`, N/m, default 8000)
 * so it rises when no one stands on it. The engine holds the definition's interlocks besides (a tugger's drive is
 * refused while its pedal is up; a reach truck's while its mast is reached out with its forks raised): the controller
 * never bypasses them. `handle` (m, the chassis's frame): where a walk-behind truck's handler holds its tiller; it then
 * goes no faster than the hand leads it (its handler walks it). An AMR has no driver: it is its own.
 *
 * Its goals (on its unit's goal channel, like a person's):
 *
 *   { do: "drive", route: [[x, y]…], speed?, reverse? }   follow the route through each point and stop at the last
 *   { do: "dock", at: [x, y], heading, reverse?, speed? }  the last metre to a pose, slowly and straight (a pallet's
 *                                                         fork pockets, a cart's underside, a charger's contacts)
 *   { do: "lift", height, load? }                         the forks (or an AMR's top) to `height` (m, the stages'
 *                                                         sum); with `load` (a body) it first lifts until its rated
 *                                                         load would clear by 5 cm, and weighs what it carries by its
 *                                                         load cell or its lift's sag, and refuses more than
 *                                                         `capacity_kg`
 *   { do: "mast", out }                                   a reach truck's mast `out` (m) along its outriggers (0: back)
 *   { do: "couple", body, pin, axle?, legs? }             back its hitch onto `pin` (m, `body`'s frame about its centre
 *                                                         of mass: a cart's drawbar eye, a trailer's coupler plate at
 *                                                         its kingpin), raise a lifting hitch (a fifth wheel) to meet
 *                                                         it, pin the two (a ball hold through both), lift the hitch
 *                                                         and crank the towed unit's `legs` joint up (a trailer's
 *                                                         landing gear), and release the towed unit's wheel
 *                                                         brakes. `axle` (m, `body`'s frame): the middle of the towed
 *                                                         axle, which a reverse drive or dock then steers
 *   { do: "uncouple" }                                    the legs down, the brakes on, the pin out, the hitch lowered
 *   { do: "stop" }                                        stand (the brakes: every wheel's speed 0)
 *
 * Reversing with something coupled that names its `axle` (a trailer to a dock), a `drive` with `reverse` and a `dock`
 * with `reverse` steer the towed axle, not the vehicle: the route's points and the dock's `at` are where the towed axle
 * goes, and `heading` the towed body's. The controller pursues the route with the towed axle (pure pursuit), turns the
 * curvature it wants into the hitch angle that holds it (the angle between the vehicle and what it tows), and steers the
 * vehicle to hold that angle: reversing, a trailer's hitch angle grows by itself, and this feedback is what keeps it.
 *
 * The path: pure pursuit (Coulter 1992) on the route, its look-ahead growing with speed; the speed: at most the goal's,
 * the lateral acceleration a bend allows, and what it can stop in before the end and before anything in its way
 * (a protective field ahead, as an AMR's safety scanner has: what is within its stopping distance and half a metre
 * stops it, within twice that slows it). It reports each goal done or refused on its status channel.
 *
 * Pure: no DOM, no network, no engine.
 */
import { bodyId, selfMovingUnits } from './sim-bodies.js';
import { stoppingDistance, SAFETY_DEFAULTS } from './factory-safety.js';
import { MOVER_CLASSES } from './factory-traffic.js';

export const VEHICLE_GOALS = Object.freeze(['drive', 'dock', 'lift', 'mast', 'couple', 'uncouple', 'stop']);
const finite = Number.isFinite;
const xy = p => Array.isArray(p) && p.length === 2 && p.every(finite);
const xyz = p => Array.isArray(p) && p.length === 3 && p.every(finite);
/** Each vehicle goal's own fields, beside `do`, `plan` and `task`. */
export const VEHICLE_GOAL_FIELDS = Object.freeze({ drive: ['route', 'speed', 'reverse'], dock: ['at', 'heading', 'speed', 'reverse'], lift: ['height', 'load'], mast: ['out'], couple: ['body', 'pin', 'axle', 'legs'], uncouple: [], stop: [] });
/** A vehicle goal's problem, or null (the engine's goal check: sim-humanoid.js goalProblem hands vehicle goals here). */
export function vehicleGoalProblem(g) {
    const own = VEHICLE_GOAL_FIELDS[g.do] ?? [];
    for (const k of Object.keys(g))
        if (!['verb', 'unit', 'do', 'plan', 'task', ...own].includes(k))
            return `a ${g.do} goal has no field ${k} (it has ${['do', ...own, 'plan', 'task'].join(', ')})`;
    if (g.do === 'drive' && !(Array.isArray(g.route) && g.route.length >= 1 && g.route.length <= 128 && g.route.every(xy)))
        return 'drive needs a route: 1 to 128 points [x, y] (metres)';
    if (g.do === 'dock' && !(xy(g.at) && finite(g.heading)))
        return 'dock needs at [x, y] (metres) and heading (radians)';
    if (g.do === 'lift' && !(finite(g.height) && g.height >= 0))
        return 'lift needs a height (metres, 0 or more)';
    if (g.do === 'mast' && !(finite(g.out) && g.out >= 0))
        return 'mast needs out (metres, 0 or more: how far the mast reaches out)';
    if (g.do === 'couple' && !(typeof g.body === 'string' && g.body && xyz(g.pin)))
        return 'couple needs a body (what it tows) and pin [x, y, z] (metres, that body\'s frame: its drawbar eye or kingpin)';
    if (g.axle !== undefined && !xy(g.axle))
        return 'axle is [x, y] (metres, the towed body\'s frame: the middle of its axle)';
    if (g.legs !== undefined && !(typeof g.legs === 'string' && g.legs))
        return 'legs names the towed unit\'s joint that cranks its landing gear';
    if (g.speed !== undefined && !(finite(g.speed) && g.speed > 0 && g.speed <= 10))
        return 'speed is metres a second, above 0 and at most 10';
    if (g.reverse !== undefined && typeof g.reverse !== 'boolean')
        return 'reverse is true or false';
    if (g.load !== undefined && typeof g.load !== 'string')
        return 'load names a body';
    return null;
}

/**
 * The numbers of the controller: look-ahead (m, and s of speed), lateral and longitudinal accelerations (m/s²), the
 * lift's and the reach's pace (m/s), and reversing a trailer: the hitch angle's gain (1/m of travel), its largest angle
 * (rad: past it the trailer jackknifes) and the towed axle's look-ahead (a share of its length); a differential
 * drive's turn on the spot comes up and down at `spin` (rad/s²).
 */
/** How far past its dock along its heading a vehicle stops and says it missed it (m). */
const DOCK_PAST = 0.3;
export const VEHICLE_GAINS = Object.freeze({ look: 0.7, lookPerSpeed: 0.6, lateral: 0.8, accel: 0.8, brake: 1.5, dockSpeed: 0.4, field: 0.5, lift_m_s: 0.25, reach_m_s: 0.15, weighLift: 0.05, hitchGain: 0.8, hitchMax: 0.5, towLook: 0.7, towLookMin: 4, nearM: 3.2, nearSpeed: 0.9, stall_s: 3, side: 0.15, tip: 0.35, spin: 1.0 });

export function vehicleProblems(p, { constraints, units, bodies }) {
    const out = [], where = `policy ${p.id}`;
    for (const k of Object.keys(p))
        if (!['id', 'kind', 'hz', 'lookahead', 'unit', 'class', 'drive', 'lift', 'reach', 'hitch', 'pedal', 'handle', 'capacity_kg', 'driver', 'seat', 'chassis'].includes(k))
            out.push(`${where}: unknown field ${k}`);
    if (!units.has(p.unit))
        out.push(`${where}: unit ${p.unit} is no robot of bodies of this scene`);
    if (!MOVER_CLASSES[p.class]?.vehicle)
        out.push(`${where}: class is one of ${Object.keys(MOVER_CLASSES).filter(c => MOVER_CLASSES[c].vehicle).join(', ')}`);
    const placed = constraints && [...constraints].some(c => c.startsWith(`${p.unit}-`));
    const joint = (j, what) => { if (placed && !constraints.has(bodyId(p.unit, j))) out.push(`${where}: ${p.unit} has no joint ${j} (${what})`); };
    const d = p.drive;
    if (!d || typeof d !== 'object' || !d.wheels || !Object.keys(d.wheels).length || !finite(d.radius) || d.radius <= 0)
        out.push(`${where}: drive is { wheels: { <joint>: [x, y] }, radius, damping?, steer?, track? }`);
    else {
        for (const [j, at] of Object.entries(d.wheels)) {
            if (!xy(at))
                out.push(`${where}: drive.wheels.${j} is [x, y] (metres on the chassis)`);
            joint(j, 'a wheel');
        }
        const st = d.steer;
        if (st !== undefined && !(st && ['front', 'rear'].includes(st.axle) && finite(d.wheelbase) && (typeof st.joint === 'string') !== (st.joints !== undefined) && (st.joints === undefined || (typeof st.joints === 'object' && Object.keys(st.joints).length && Object.values(st.joints).every(xy)))))
            out.push(`${where}: drive.steer is { joint | joints: { <joint>: [x, y] }, axle: front | rear }, with drive.wheelbase (m)`);
        else if (st)
            for (const j of st.joints ? Object.keys(st.joints) : [st.joint])
                joint(j, 'a steering hinge');
        if (st === undefined && !finite(d.track))
            out.push(`${where}: a vehicle that turns by its wheels gives drive.track (m)`);
        if (d.damping !== undefined && !(finite(d.damping) && d.damping > 0))
            out.push(`${where}: drive.damping is its traction motors' speed loop, N m s/rad, above 0`);
        if (d.ref !== undefined && !xy(d.ref))
            out.push(`${where}: drive.ref is [x, y] (metres on the chassis)`);
    }
    if (p.lift !== undefined) {
        const L = p.lift, stages = L && (L.joints ?? (L.joint !== undefined ? [L.joint] : null));
        if (!(L && Array.isArray(stages) && stages.length && stages.every(j => typeof j === 'string') && (L.joint === undefined || L.joints === undefined) && (L.cell === undefined || typeof L.cell === 'string')))
            out.push(`${where}: lift is { joint | joints: [<stage>…], max?, cell? (a contact of its forks and its loads: its load cell) }`);
        else
            stages.forEach(j => joint(j, 'a lift stage'));
    }
    if (p.reach !== undefined && !(p.reach && typeof p.reach.joint === 'string'))
        out.push(`${where}: reach is { joint, max? } (the slide that moves its mast out)`);
    else if (p.reach)
        joint(p.reach.joint, 'its reach');
    if (p.hitch !== undefined && !(p.hitch && xyz(p.hitch.at) && (p.hitch.body === undefined || typeof p.hitch.body === 'string') && (p.hitch.lift === undefined || (typeof p.hitch.lift?.joint === 'string' && finite(p.hitch.lift.height)))))
        out.push(`${where}: hitch is { body?, at: [x, y, z] (metres, that body's frame), lift?: { joint, height } }`);
    if (p.pedal !== undefined && !(p.pedal && typeof p.pedal.joint === 'string' && finite(p.pedal.above) && (p.pedal.spring === undefined || (finite(p.pedal.spring) && p.pedal.spring > 0))))
        out.push(`${where}: pedal is { joint, above (m: pressed below it), spring? (N/m) }`);
    if (p.pedal !== undefined && p.driver === undefined)
        out.push(`${where}: a presence pedal belongs to a vehicle with a driver`);
    if (p.handle !== undefined && !(xyz(p.handle) && p.driver !== undefined))
        out.push(`${where}: handle is [x, y, z] (metres on the chassis: where its handler's hand holds its tiller), with a driver`);
    if (p.capacity_kg !== undefined && !(finite(p.capacity_kg) && p.capacity_kg > 0))
        out.push(`${where}: capacity_kg is a positive number`);
    if (p.driver !== undefined && (typeof p.driver !== 'string' || !units.has(p.driver)))
        out.push(`${where}: driver ${p.driver} is no person of this scene`);
    if (p.seat !== undefined && !(typeof p.seat === 'string' && bodies?.has?.(p.seat)) && !(typeof p.seat === 'string'))
        out.push(`${where}: seat names the body the driver sits on`);
    return out;
}

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const rot = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
const unrot = (q, v) => rot([-q[0], -q[1], -q[2], q[3]], v);
const yawOf = q => { const f = rot(q, [1, 0, 0]); return Math.atan2(f[1], f[0]); };

/**
 * A vehicle's controller, ready to act (sim-policies.js createPolicy). ctx: { scene (placed, resolved), layout }.
 * act({ t, frame, sensors }) → { commands, predict, phase }.
 */
export function vehicle(spec, { layout, scene }) {
    const U = spec.unit, J = n => bodyId(U, n), K = VEHICLE_GAINS, cls = MOVER_CLASSES[spec.class];
    const chassis = spec.chassis ?? J('chassis');
    const at = new Map(layout.bodies.map(b => [b.id, b.at])), jat = new Map((layout.joints ?? []).map(j => [j.id, j.at]));
    const cons = new Map((scene.constraints ?? []).map(c => [c.id, c])), bodyOf = new Map((scene.bodies ?? []).map(b => [b.id, b]));
    const pose = (frame, id) => { const o = at.get(id); return { p: [frame[o], frame[o + 1], frame[o + 2]], q: [frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]], v: [frame[o + 7], frame[o + 8], frame[o + 9]] }; };
    /** A point of a body's frame (m, about its centre of mass) in the world now. */
    const world = (frame, id, p) => { const b = pose(frame, id), r = rot(b.q, p); return [b.p[0] + r[0], b.p[1] + r[1], b.p[2] + r[2]]; };
    const jointNow = (frame, id) => frame[jat.get(id)] ?? 0;
    if (!at.has(chassis))
        throw Error(`policy ${spec.id}: ${U} has no body ${chassis}`);
    const d = spec.drive, R = d.radius, wheels = Object.entries(d.wheels).map(([j, w]) => ({ id: J(j), at: w }));
    // Its traction motors' speed loop (N m s/rad a wheel): stiff enough that the speed it asks is the speed it goes, on
    // polygonal tyres and under load (`drive.damping`; default: 8 /s of its whole mass shared by its driven wheels). A
    // wheel servo's own gain is sized to hold the wheel, not to move the vehicle (sim-bodies.js): it stalled on a flat.
    const mass = (scene.bodies ?? []).filter(x => x.unit === U).reduce((t, x) => t + (x.mass ?? 0), 0);
    // Never weaker than the wheel's own drive (a definition's `kv`, a MiR 100's 20 N m s/rad): a small wheel's mass
    // rule gave a MiR 1 N m s/rad, and it crept off its charger at 2 mm/s.
    const ownKv = Math.max(0, ...wheels.map(w => cons.get(w.id)?.motor?.damping ?? 0));
    const traction = d.damping ?? Math.max(ownKv, Math.round(8 * mass * R * R / wheels.length * 1000) / 1000);
    const steer = d.steer ? { axle: d.steer.axle, joints: d.steer.joints ? Object.entries(d.steer.joints).map(([j, w]) => ({ id: J(j), at: w })) : [{ id: J(d.steer.joint), at: null }] } : null;
    const steerLimit = steer ? Math.min(...steer.joints.flatMap(s => (cons.get(s.id)?.limits ?? [-1, 1]).map(Math.abs))) * 0.95 : 0;
    // The point it steers by: the middle of the axle that does not steer (a bicycle model's reference: a rear-steered
    // forklift's front axle, a tugger's rear axle), or of its driven wheels when it turns by their difference.
    const fixedAxle = wheels.filter(w => !steer || (steer.axle === 'rear' ? w.at[0] > 0 : w.at[0] < 0));
    const ref = d.ref ?? (fixedAxle.length ? fixedAxle : wheels).reduce((a, w, _, all) => [a[0] + w.at[0] / all.length, a[1] + w.at[1] / all.length], [0, 0]);
    const refOf = (p, yaw) => [p[0] + Math.cos(yaw) * ref[0] - Math.sin(yaw) * ref[1], p[1] + Math.sin(yaw) * ref[0] + Math.cos(yaw) * ref[1]];
    // Its lift: one slide, or a mast's stages that share the height in proportion to their travel.
    const stages = spec.lift ? (spec.lift.joints ?? [spec.lift.joint]).map(n => { const c = cons.get(J(n)); return { id: J(n), c, top: c?.limits?.[1] ?? 1 }; }) : [];
    const travel = stages.reduce((t, s) => t + s.top, 0);
    const lift = stages.length ? {
        max: Math.min(spec.lift.max ?? travel, travel), c: stages.at(-1).c,
        // The stages' stiffness in series (each holds the load), and what rides on them besides the load.
        stiffness: 1 / stages.reduce((t, s) => t + 1 / (s.c?.motor?.stiffness || Infinity), 0),
        carried: stages.reduce((t, s) => t + (bodyOf.get(s.c?.b)?.mass ?? 0), 0) / stages.length,
    } : null;
    const liftNow = frame => stages.reduce((t, s) => t + jointNow(frame, s.id), 0);
    const reach = spec.reach ? { id: J(spec.reach.joint), c: cons.get(J(spec.reach.joint)) } : null;
    const pedal = spec.pedal ? { id: J(spec.pedal.joint), above: spec.pedal.above, c: cons.get(J(spec.pedal.joint)) } : null;
    const hitch = spec.hitch ? { body: spec.hitch.body ?? chassis, at: spec.hitch.at, lift: spec.hitch.lift ? { id: J(spec.hitch.lift.joint), height: spec.hitch.lift.height, c: cons.get(J(spec.hitch.lift.joint)) } : null } : null;
    if (hitch && !at.has(hitch.body))
        throw Error(`policy ${spec.id}: hitch.body ${hitch.body} is no body of this scene`);
    const cellOf = (layout.contacts ?? []).find(c => c.id === spec.lift?.cell), cell = cellOf ? cellOf.at + cellOf.values.indexOf('normal') : null;
    if (spec.lift?.cell && cell === null)
        throw Error(`policy ${spec.id}: lift.cell ${spec.lift.cell} is no contact of this scene that reports its normal force`);
    // The bodies it watches for: every other unit's root body (a person's pelvis, a vehicle's chassis) and free bodies
    // that are not its own load. Each as a circle of its size. What it tows is not in its way.
    // Only what moves by itself is watched: a person, or a unit some policy drives (a vehicle, a robot). Inventory and
    // equipment placed as units (pallets, cases, racks, a stored cart) are what it handles or drives past, not obstacles
    // in its field: a forklift watching every placed pallet stood still for 30 minutes on its first drive.
    const selfMoving = selfMovingUnits(scene);
    // A person by its body with the balance aid (a circle of 30 cm); another vehicle by every body it has (each a
    // circle of 35 cm): its forks and mast reach far past its chassis, and two forklifts whose fields saw only each
    // other's chassis touched mast to chassis in a turn.
    const people = new Set((scene.bodies ?? []).filter(b => b.assist).map(b => b.unit));
    // A body's footprint as its scanner sees it: the four corners of its shape's box across (its frame, m), or null.
    const cornersOf = sh => {
        const pts = sh?.type === 'box' ? [[-sh.hx, -sh.hy], [sh.hx, sh.hy]] : Array.isArray(sh?.pieces) ? sh.pieces.flat() : sh?.type === 'hull' ? sh.points : null;
        if (!pts?.length)
            return null;
        const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        return [[x0, y0, 0], [x0, y1, 0], [x1, y0, 0], [x1, y1, 0], [(x0 + x1) / 2, y0, 0], [(x0 + x1) / 2, y1, 0], [x0, (y0 + y1) / 2, 0], [x1, (y0 + y1) / 2, 0]];
    };
    const watch = (scene.bodies ?? []).filter(b => b.unit && b.nodes && selfMoving.has(b.unit) && b.unit !== U && b.unit !== spec.driver && (people.has(b.unit) ? b.assist : true))
        .map(b => ({ unit: b.unit, id: b.id, person: people.has(b.unit), r: people.has(b.unit) ? 0.3 : 0.35, corners: people.has(b.unit) ? null : cornersOf(b.shape) }));
    let ghosts = new Set();
    const S = { held: new Set(), slip: 1, train: new Set(), g: null, step: -1, i: 0, sent: {}, phase: 'idle', lift: null, weigh: null, doneStep: -1, reported: -1, blockedSince: null, wasBlocked: false, tow: null, x: {} };
    const commands = [];
    const set = {};
    const motor = (id, m) => {
        const key = JSON.stringify(m);
        if (S.sent[id] === key)
            return;
        S.sent[id] = key;
        set[id] = m;
    };
    const report = (state, extra = {}) => {
        const passing = ['blocked', 'moving', 'stalled'].includes(state);
        if (S.reported === S.step && !passing)
            return;
        if (!passing)
            S.reported = S.step;
        commands.push({ verb: 'status', unit: U, state, of: S.step, ...(S.g?.task ? { task: S.g.task } : {}), ...extra });
    };
    /** Wheel speeds (rad/s) for forward speed v (m/s) and curvature k (1/m), about the chassis centre. */
    const wheelSpeeds = (v, k) => {
        const w = v * k;
        S.wheelV = 0;
        for (const wh of wheels) {
            // The speed of the wheel's contact along its own heading (a steered wheel turns into its path), the turn
            // being about the reference point.
            const x = wh.at[0] - ref[0], y = wh.at[1] - ref[1], vx = v - w * y, vy = w * x;
            const steered = steer && ((steer.axle === 'rear' && wh.at[0] < 0) || (steer.axle === 'front' && wh.at[0] > 0));
            const s = steered ? Math.sign(vx || v) * Math.hypot(vx, vy) : vx;
            S.wheelV = Math.max(S.wheelV, Math.abs(s));
            motor(wh.id, { velocity: Math.round(s / R * 1000) / 1000, damping: traction });
        }
    };
    /**
     * Steering angles (rad) for curvature k about the reference point, held within their range: one hinge turns its
     * axle to the bicycle model's angle; hinges that each turn a wheel take their own (Ackermann's: each wheel's axle
     * through the turn's centre).
     */
    const steerFor = k => {
        if (!steer)
            return;
        k = Math.max(-Math.tan(steerLimit) / d.wheelbase, Math.min(Math.tan(steerLimit) / d.wheelbase, k));
        for (const s of steer.joints) {
            const a = s.at ? Math.atan2((s.at[0] - ref[0]) * k, 1 - k * (s.at[1] - ref[1])) : Math.atan(d.wheelbase * k) * (steer.axle === 'rear' ? -1 : 1);
            const a1 = s.at && Math.abs(a) > Math.PI / 2 ? wrap(a + Math.PI) : a;
            motor(s.id, { target: Math.round(Math.max(-steerLimit, Math.min(steerLimit, a1)) * 1e4) / 1e4 });
        }
    };
    /** The distance to the nearest thing ahead in its way (m), of the watched bodies. */
    // Its field is swept along the route it drives (from where it is, `reach` metres on), not along its nose: at a bend
    // what stands straight ahead of it, off its way (a vehicle parked in a bay past the corner), does not stop it.
    const clearAhead = (frame, p, route, half, reach) => {
        const path = [p];
        let len = 0;
        for (let i = S.i; i < route.length && len < reach; i++) {
            len += Math.hypot(route[i][0] - path.at(-1)[0], route[i][1] - path.at(-1)[1]);
            path.push(route[i]);
        }
        let best = Infinity;
        S.blocker = null;
        for (const w of watch) {
            if (ghosts.has(w.unit))
                continue;
            if (S.train.has(w.unit))
                continue;
            const o = at.get(w.id);
            if (o === undefined)
                continue;
            // Another vehicle's body by its own footprint's corners, against a field its own width and K.side either side
            // (a scanner's): read as a 35 cm circle against its width, a 25 cm margin and that circle again, a forklift
            // passing in the next lane 1.6 m off had its wheels in the other's field, and both stood. A person by a circle.
            const qs = w.corners ? (() => { const q4 = [frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]]; return w.corners.map(c => { const r = rot(q4, c); return [frame[o] + r[0], frame[o + 1] + r[1]]; }); })() : [[frame[o], frame[o + 1]]];
            const reach = w.corners ? 0 : w.r, side = w.corners ? K.side : w.r + K.field * 0.5;
            for (const q of qs) {
                let along = 0;
                for (let k = 0; k + 1 < path.length; k++) {
                    const a = path[k], b = path[k + 1], d = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(...d) || 1e-9, u = ((q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1]) / l;
                    const lateral = Math.abs(-(q[0] - a[0]) * d[1] + (q[1] - a[1]) * d[0]) / l;
                    if (u > (k ? 0 : 0.05) && u <= l && lateral < half + side) {
                        if (along + u - cls.length / 2 - reach < best) {
                            best = along + u - cls.length / 2 - reach;
                            S.blocker = w.unit;
                        }
                        break;
                    }
                    along += l;
                }
            }
        }
        return best;
    };
    /** The look-ahead point on `route`, `L` along from the route's point S.i, from `p`. */
    const lookAhead = (route, p, L) => {
        let target = route[S.i], acc = 0, prev = p;
        for (let i = S.i; i < route.length; i++) {
            const seg = Math.hypot(route[i][0] - prev[0], route[i][1] - prev[1]);
            if (acc + seg >= L) {
                const k = (L - acc) / seg;
                return [prev[0] + (route[i][0] - prev[0]) * k, prev[1] + (route[i][1] - prev[1]) * k];
            }
            acc += seg;
            prev = route[i];
            target = route[i];
        }
        return target;
    };
    /** The speed it may go now (m/s): the goal's, what the bends ahead and the route's end allow, and what is in its way. */
    const paced = (frame, p, yaw, v, route, k, speed, dir, left) => {
        let want = Math.min(speed, Math.sqrt((cls.lateral ?? K.lateral) / Math.max(1e-3, Math.abs(k))));
        // Walked by its handler (a walk-behind truck's tiller in a hand): it goes at the pace the hand leads it, the
        // grip's stretch along its way (from where it was when the goal began) a speed of its own.
        if (S.hand && spec.handle) {
            const h = pose(frame, S.hand), at = world(frame, chassis, spec.handle), dyaw = yaw + (dir < 0 ? Math.PI : 0), u = [Math.cos(dyaw), Math.sin(dyaw)];
            const lead = (h.p[0] - at[0]) * u[0] + (h.p[1] - at[1]) * u[1], pace = h.v[0] * u[0] + h.v[1] * u[1];
            // Its lead is measured from where the hand held the grip when it took it (its rest on the grip), whichever way
            // the truck goes: measured from where it was at each goal's start, a pull's stretch left in the arm was the
            // next goal's rest, and the truck stood waiting while its handler could not step back against it.
            if (!S.handRest) {
                const b = pose(frame, chassis);
                S.handRest = unrot(b.q, [h.p[0] - at[0], h.p[1] - at[1], h.p[2] - at[2]]);
            }
            const rest = rot(pose(frame, chassis).q, S.handRest), lead0 = Math.min(0, rest[0] * u[0] + rest[1] * u[1]);
            want = Math.min(want, Math.max(0, pace + (dir < 0 ? 22 : 12) * (lead - lead0)));
        }
        // The bends ahead: at each corner of the route within reach, the speed its turn allows, less what it can brake
        // to in the way there.
        let dist = Math.hypot(route[S.i][0] - p[0], route[S.i][1] - p[1]);
        for (let i = S.i; i + 1 < route.length && dist < 12; i++) {
            const a = i > 0 ? route[i - 1] : p, b = route[i], c = route[i + 1];
            const turn = Math.abs(wrap(Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])));
            if (turn > 0.2) {
                const radius = steer ? d.wheelbase / Math.tan(steerLimit) : 0.5, vCorner = Math.max(0.3, Math.sqrt((cls.lateral ?? K.lateral) * radius * 1.5 / Math.max(0.5, turn)));
                want = Math.min(want, Math.sqrt(vCorner * vCorner + 2 * K.brake * 0.6 * Math.max(0, dist - 0.3)));
            }
            dist += Math.hypot(c[0] - b[0], c[1] - b[1]);
        }
        want = Math.min(want, Math.sqrt(2 * K.brake * 0.6 * Math.max(0, left - 0.02)) + (left > 0.05 ? 0.05 : 0));
        // A person within K.nearM (anywhere round it, not only ahead): no faster than K.nearSpeed (a floor's speed near
        // people, factory-safety.js), with a margin.
        for (const w of watch) {
            if (ghosts.has(w.unit))
                continue;
            const o = at.get(w.id);
            if (o !== undefined && w.person && Math.hypot(frame[o] - p[0], frame[o + 1] - p[1]) < K.nearM) {
                want = Math.min(want, K.nearSpeed);
                break;
            }
        }
        // Its protective field: what is in its way within its stopping distance stops it; within twice that, slows it.
        const stop = stoppingDistance(Math.abs(v), { react_s: 0.2, brake_m_s2: K.brake }) + K.field, ahead = clearAhead(frame, p, route, cls.width / 2, 2 * stop + 1.5 + cls.length);
        let blocked = false;
        if (ahead < stop) {
            want = 0;
            blocked = true;
        }
        else if (ahead < 2 * stop + 1.5)
            want = Math.min(want, Math.max(0.15, (ahead - stop) / (stop + 1.5) * speed));
        // Speed changes no faster than its acceleration and braking allow (each decision a twentieth of a second).
        const dt = 1 / (spec.hz ?? 20), cur = S.cmd ?? Math.abs(v);
        const next = want > cur ? Math.min(want, cur + K.accel * dt) : Math.max(want, cur - K.brake * dt);
        S.cmd = next;
        return { next, blocked };
    };
    /**
     * The way its route ends (a unit vector): its last leg's, or from where the goal began to a
     * route of one point. The route is carried on past its end along it, so the point it chases stays ahead and it
     * comes in along that line: chasing the end point itself, the last half metre swung its target behind it and it
     * stopped up to 1.25 rad off the last leg (a pallet jack) or turned on the spot round its reference.
     */
    const endWay = (route, p) => {
        const end = route[route.length - 1], from = route.length > 1 ? route[route.length - 2] : (S.p0 ??= p), n = Math.hypot(end[0] - from[0], end[1] - from[1]);
        return n > 1e-3 ? [(end[0] - from[0]) / n, (end[1] - from[1]) / n] : null;
    };
    /**
     * The curvature to steer for, so that it turns as much as it wants: what it turned for the curvature it last steered
     * for (its yaw rate over its speed) is learnt as a ratio, `S.slip`. A vehicle whose wheels slide across in a bend (a
     * pallet jack's steered drive wheel scrubs at a large angle, its stabilisers drag) turns less than its geometry says;
     * steered by the geometry alone, it ran wide of a bend and came to the route's end 0.6 rad off its last leg.
     */
    const steered = (yaw, v, k) => {
        if (!steer)
            return k;
        const dt = 1 / (spec.hz ?? 20);
        if (S.yaw0 !== undefined && Math.abs(v) > 0.08 && Math.abs(S.k0) > 0.15) {
            const ratio = wrap(yaw - S.yaw0) / dt / v / S.k0;
            if (Number.isFinite(ratio))
                S.slip += 0.12 * (Math.max(0.25, Math.min(1.2, ratio)) - S.slip);
        }
        const lim = Math.tan(steerLimit) / d.wheelbase, ks = Math.max(-lim, Math.min(lim, k / S.slip));
        S.yaw0 = yaw;
        S.k0 = ks;
        return ks;
    };
    const driving = (frame, p, yaw, v, route, { speed, reverse = false, dock = false, heading }) => {
        const dir = reverse ? -1 : 1;
        // The reference: the chassis centre; reversing, the heading it drives in is the opposite of its nose.
        const head = reverse ? wrap(yaw + Math.PI) : yaw;
        while (S.i < route.length - 1 && Math.hypot(route[S.i][0] - p[0], route[S.i][1] - p[1]) < Math.max(0.6, Math.abs(v) * 0.8))
            S.i++;
        const end = route[route.length - 1], left = Math.hypot(end[0] - p[0], end[1] - p[1]);
        // A dock's last metre is its own (below; `moving` says when it is there).
        const L = dock ? 0.4 : K.look + K.lookPerSpeed * Math.abs(v), u = dock ? null : endWay(route, p);
        // How far it has to go along the way the route ends (negative: past its end).
        const along = u ? (end[0] - p[0]) * u[0] + (end[1] - p[1]) * u[1] : left;
        // The look-ahead point: on the route, `L` along from the closest point. A drive's route is carried on past its
        // end, and on its last leg it looks no further than what is left of it (80 cm at least), so it lines up with the
        // leg by its end. A dock pursues the line through its pose
        // along its heading, its look-ahead half the way still to go (40 cm to 1.5 m): it comes in square to what it
        // docks to, from the side as well (a pallet of a trailer's second row from the trailer's middle), where a point
        // pursued from the side is met at the angle it was seen at, and the forks went into the next pallet. Its point is
        // on that line past the pose in its last 40 cm too: held at the pose, a reach truck 2 cm off its line docked
        // 0.17 rad skewed in its last half metre, and its outriggers met the rack.
        let target;
        if (dock && heading !== undefined) {
            const w = [Math.cos(heading) * dir, Math.sin(heading) * dir], s = (p[0] - end[0]) * w[0] + (p[1] - end[1]) * w[1];
            const Ld = Math.min(1.5, Math.max(0.4, -s / 2)), a = s + Ld;
            target = [end[0] + w[0] * a, end[1] + w[1] * a];
        }
        else {
            const La = u && S.i >= route.length - 1 ? Math.min(L, Math.max(0.8, along)) : L;
            target = lookAhead(u ? [...route, [end[0] + u[0] * (La + 1), end[1] + u[1] * (La + 1)]] : route, p, La);
        }
        const dx = target[0] - p[0], dy = target[1] - p[1], ld = Math.max(0.05, Math.hypot(dx, dy));
        const alpha = wrap(Math.atan2(dy, dx) - head);
        // A differential drive turns on the spot toward a target behind it; a steered vehicle cannot.
        if (!steer && Math.abs(alpha) > 0.9 && !dock && along > 0.05) {
            // Its turn rate comes up and goes down no faster than K.spin, not set at once: a cart it carries swings 1.3 m
            // ahead of its wheels, and a step in its turn rate jerks what stands on the cart's deck.
            const want = Math.sign(alpha) * Math.min(0.8, Math.abs(alpha) * 1.2), was = S.spin ?? 0, dt = 1 / (spec.hz ?? 20);
            const w = S.spin = was + Math.max(-K.spin * dt, Math.min(K.spin * dt, want - was));
            S.wheelV = Math.max(...wheels.map(wh => Math.abs(w * (wh.at[1] - ref[1]))));
            for (const wh of wheels)
                motor(wh.id, { velocity: Math.round((-w * (wh.at[1] - ref[1])) / R * 1000) / 1000, damping: traction });
            return { left, along, turning: true };
        }
        // A steered vehicle whose way starts well behind it (more than 2.4 rad off where it heads, a metre or more away)
        // does not set off: it would circle on full lock for it, and a forklift in a staging lane drove that way off the
        // floor's edge with its driver. It stands and says so (its floor backs it out first).
        if (steer && !dock && !S.moved && Math.abs(alpha) > 2.4 && left > 1) {
            S.cmd = 0;
            wheelSpeeds(0, 0);
            return { left, along, behind: true };
        }
        S.moved = true;
        S.spin = 0;
        let k = 2 * Math.sin(alpha) / ld * dir;
        // Its last metre turns it onto the way the route ends as well: a vehicle that came out of a bend into a short last
        // leg met its end still turned (a forklift 0.18 rad off, its forks then met the pallet's runner, not its pocket).
        if (u && S.i >= route.length - 1 && along < 1)
            k += 3 * (1 - Math.max(0, along)) * wrap(Math.atan2(u[1], u[0]) - head) * dir;
        if (steer)
            k = Math.max(-Math.tan(steerLimit) / d.wheelbase, Math.min(Math.tan(steerLimit) / d.wheelbase, k));
        // On its last leg it slows for what is left along it (its end is a line across the way, not a point to circle).
        const { next, blocked } = paced(frame, p, yaw, v, route, k, speed, dir, S.i >= route.length - 1 && u ? Math.max(0, along) : left);
        // A dock's last metre is steered by its geometry: a pallet on its forks slid off its line in a learnt turn.
        // It steers no tighter than its speed now allows (its lateral acceleration under K.lateral); the speed falls for the
        // bend it asks for (above), and then it steers into it. Steering full lock at once while still at speed, a reach
        // truck backing round out of its bay tipped over (roll 0.35 rad).
        const kNow = (cls.lateral ?? K.lateral) / Math.max(1e-3, v * v);
        const ks = Math.max(-kNow, Math.min(kNow, dock ? k : steered(yaw, v, k)));
        steerFor(ks);
        wheelSpeeds(next * dir, ks);
        S.kLast = ks;
        S.dirLast = dir;
        return { left, along, blocked };
    };
    /** What it tows now, read: its axle's middle P, its heading psi, the hitch angle phi, its length Lt (pin to axle). */
    const towed = (frame, yaw) => {
        const tw = S.tow, b = pose(frame, tw.body), psi = yawOf(b.q), P = world(frame, tw.body, [tw.axle[0], tw.axle[1], 0]);
        return { P, psi, phi: wrap(yaw - psi), Lt: Math.hypot(tw.pin[0] - tw.axle[0], tw.pin[1] - tw.axle[1]) };
    };
    /**
     * Reversing with a trailer (or a train) coupled: the towed axle pursues the route; the curvature it wants becomes
     * the hitch angle that holds it, and the vehicle steers to hold that angle (phi' = -|v| gain (phi - phi*)).
     */
    const reversingTow = (frame, yaw, v, route, { speed, dock = false }) => {
        const T = towed(frame, yaw), P = T.P, travel = wrap(T.psi + Math.PI), hitchAt = hitchInChassis(frame);
        while (S.i < route.length - 1 && Math.hypot(route[S.i][0] - P[0], route[S.i][1] - P[1]) < Math.max(0.8, T.Lt * 0.15))
            S.i++;
        const end = route[route.length - 1], left = Math.hypot(end[0] - P[0], end[1] - P[1]), L = Math.max(K.towLookMin, T.Lt * K.towLook);
        // The route goes on past its end along its last leg, so the point it chases stays a look-ahead away and its
        // pull toward the line does not grow as it nears the end (a dock's line, met square).
        const from = route.length > 1 ? route[route.length - 2] : (S.p0 ??= P), n = Math.hypot(end[0] - from[0], end[1] - from[1]) || 1;
        // How far its axle has to go along the way the route ends (negative: past its end).
        const along = ((end[0] - P[0]) * (end[0] - from[0]) + (end[1] - P[1]) * (end[1] - from[1])) / n;
        const target = lookAhead([...route, [end[0] + (end[0] - from[0]) / n * L, end[1] + (end[1] - from[1]) / n * L]], P, L);
        const dx = target[0] - P[0], dy = target[1] - P[1], ld = Math.max(0.05, Math.hypot(dx, dy)), alpha = wrap(Math.atan2(dy, dx) - travel);
        const kt = 2 * Math.sin(alpha) / ld, a = hitchAt[0] - ref[0];
        const phiStar = Math.max(-K.hitchMax, Math.min(K.hitchMax, -Math.atan(kt * (T.Lt - a))));
        let k = (Math.sin(T.phi) / T.Lt + K.hitchGain * (T.phi - phiStar)) / Math.max(0.2, 1 - a * Math.cos(T.phi) / T.Lt);
        if (steer)
            k = Math.max(-Math.tan(steerLimit) / d.wheelbase, Math.min(Math.tan(steerLimit) / d.wheelbase, k));
        // Past its largest angle the trailer is jackknifing: it stops, and says so.
        if (Math.abs(T.phi) > K.hitchMax + 0.35)
            return { left, along, jackknife: T.phi };
        const { next, blocked } = paced(frame, P, travel, v, route, k, speed, 1, left);
        steerFor(k);
        wheelSpeeds(-next, k);
        return { left, along, blocked, P, phi: T.phi };
    };
    /** Where its hitch point is on its chassis now (m, the chassis body's frame). */
    const hitchInChassis = frame => {
        const w = world(frame, hitch.body, hitch.at), b = pose(frame, chassis);
        return unrot(b.q, [w[0] - b.p[0], w[1] - b.p[1], w[2] - b.p[2]]);
    };
    /** The lift to height h at its pace (a point each decision), each stage its share. → its height now. */
    const liftTo = (frame, h) => {
        const q = liftNow(frame), step = K.lift_m_s / (spec.hz ?? 20);
        S.lift ??= q;
        const next = Math.abs(h - S.lift) <= step ? h : S.lift + Math.sign(h - S.lift) * step;
        // It leads the lift by at most two points and the sag its load makes (else a loaded lift stalls short).
        const sag = (S.weigh?.kg ?? S.loadKg ?? spec.capacity_kg ?? 0) * 9.81 / lift.stiffness;
        S.lift = q + Math.max(-step * 2 - sag, Math.min(step * 2 + sag, next - q));
        if (Math.abs(h - S.lift) <= step)
            S.lift = h;
        const goal = Math.max(0, Math.min(lift.max, S.lift));
        for (const s of stages)
            motor(s.id, { target: Math.round(Math.max(s.c?.limits?.[0] ?? 0, Math.min(s.top, goal * s.top / travel)) * 1e4) / 1e4 });
        return q;
    };
    /** The lift's stages at once to height h (a refusal's way back down). */
    const setLift = h => {
        for (const s of stages)
            motor(s.id, { target: Math.round(Math.max(s.c?.limits?.[0] ?? 0, Math.min(s.top, h * s.top / travel)) * 1e4) / 1e4 });
    };
    /** A slide (the reach, a fifth wheel's lift, a trailer's legs) to `x` at `pace` m/s; → whether it is there. */
    const slide = (frame, id, c, x, pace, key, tol = 0.012) => {
        const q = jointNow(frame, id), step = pace / (spec.hz ?? 20), goal = Math.max(c?.limits?.[0] ?? -Infinity, Math.min(c?.limits?.[1] ?? Infinity, x));
        S.x[key] ??= q;
        S.x[key] = Math.abs(goal - S.x[key]) <= step ? goal : S.x[key] + Math.sign(goal - S.x[key]) * step;
        motor(id, { target: Math.round(S.x[key] * 1e4) / 1e4 });
        return Math.abs(q - goal) < tol;
    };
    /**
     * What stands in its way where it stalls: the nearest body of another unit (or a free body) that is not fixed, ahead
     * of it (behind, reversing) within its own length and a metre, across within its width and 30 cm. → { by?: unit or body }.
     */
    const inTheWay = (frame, b, yaw, dir) => {
        const u = [Math.cos(yaw) * dir, Math.sin(yaw) * dir];
        let best = null;
        for (const [id, o] of at) {
            const x = bodyOf.get(id);
            if (!x || x.unit === U || (x.unit && x.unit === spec.driver) || x.type === 'fixed' || S.train.has(x.unit) || S.held.has(id) || id === S.carrying)
                continue;
            const dx = frame[o] - b.p[0], dy = frame[o + 1] - b.p[1], along = dx * u[0] + dy * u[1], across = Math.abs(-dx * u[1] + dy * u[0]);
            if (along > 0 && along < cls.length + 1 && across < cls.width / 2 + 0.3 && (!best || along < best.along))
                best = { along, by: x.unit ?? id };
        }
        if (best)
            return { by: best.by };
        // Nothing ahead (a turn on the spot, what it carries swinging round): the nearest body of another unit within a
        // metre of what it holds (what swings into things as it turns), else of its chassis.
        const nearest = from => {
            let near = null;
            for (const [id, o] of at) {
                const x = bodyOf.get(id);
                if (!x || x.unit === U || (x.unit && x.unit === spec.driver) || x.type === 'fixed' || S.train.has(x.unit) || S.held.has(id) || id === S.carrying)
                    continue;
                const d = Math.min(...from.map(f => Math.hypot(frame[o] - f[0], frame[o + 1] - f[1])));
                if (d < 1 && (!near || d < near.d))
                    near = { d, by: x.unit ?? id };
            }
            return near;
        };
        const heldAt = [...S.held].filter(id => at.has(id)).map(id => [frame[at.get(id)], frame[at.get(id) + 1]]);
        const near = (heldAt.length ? nearest(heldAt) : null) ?? nearest([[b.p[0], b.p[1]]]);
        return near ? { by: near.by } : {};
    };
    /** A drive or a dock (with what it tows, reversing, its axle): its phase; done once it stands there. */
    const moving = (frame, t, b, yaw, v, g, quiet = false) => {
        const towing = !!(S.tow?.axle && g.reverse);
        // A differential drive facing more than a right angle away from its dock's heading turns to it on the spot first:
        // pursued from there, its dock behind it, a MiR come into its charger's spur nose first swung round in a circle
        // beside it (its charger faces out of the spur).
        if (g.do === 'dock' && !steer && !towing && !S.dockTurned) {
            const off = wrap(g.heading + (g.reverse ? Math.PI : 0) - yaw);
            if (Math.abs(off) > Math.PI / 2 || S.dockTurning) {
                S.dockTurning = Math.abs(off) > 0.05;
                S.dockTurned = !S.dockTurning;
                const w = S.dockTurning ? Math.sign(off) * Math.max(0.1, Math.min(0.8, Math.abs(off) * 1.2)) : 0;
                S.cmd = 0;
                S.wheelV = Math.max(...wheels.map(wh => Math.abs(w * (wh.at[1] - ref[1]))));
                for (const wh of wheels)
                    motor(wh.id, { velocity: Math.round((-w * (wh.at[1] - ref[1])) / R * 1000) / 1000, damping: traction });
                if (S.dockTurning)
                    return 'dock: turning';
            }
            else
                S.dockTurned = true;
        }
        const route = g.do === 'drive' ? g.route : towing ? [[g.at[0] + Math.cos(g.heading) * 3, g.at[1] + Math.sin(g.heading) * 3], g.at] : [g.at];
        const speed = g.do === 'dock' ? Math.min(g.speed ?? K.dockSpeed, K.dockSpeed) : Math.min(g.speed ?? cls.speed, cls.speed);
        const here = towing ? towed(frame, yaw).P : refOf(b.p, yaw);
        const r = towing ? reversingTow(frame, yaw, v, route, { speed, dock: g.do === 'dock' }) : driving(frame, here, yaw, v, route, { speed, reverse: !!g.reverse, dock: g.do === 'dock', heading: g.heading });
        if (r.behind) {
            report('refused', { why: 'its way starts behind it: it does not drive away from it on full lock' });
            S.g = { do: 'stop', step: S.step };
            return 'refused: behind';
        }
        if (r.jackknife !== undefined) {
            S.cmd = 0;
            wheelSpeeds(0, 0);
            report('refused', { why: `the hitch angle is ${round(r.jackknife)} rad: what it tows is jackknifing` });
            S.g = { do: 'stop', step: S.step };
            return 'jackknife';
        }
        // A drive is done within 5 cm of its end (or at its end along the way it ends, below); at 25 cm a reach truck
        // backing out of a bay at 0.58 m/s stopped 23 cm short. A truck its handler walks keeps 25 cm: it goes at the
        // hand's pace, and its last centimetres pushed the pallet it had set down.
        const tol = g.do === 'dock' ? 0.04 : S.hand ? 0.25 : 0.05;
        // Docking: there when its centre has reached the pose along the approach (or is within 4 cm of it).
        let there = r.left < tol;
        // A drive is there once its reference has come to its end along the way it ends (a little to the side of it).
        if (g.do === 'drive' && r.along !== undefined)
            there ||= r.along < 0.02 && r.left < 0.6;
        if (g.do === 'dock') {
            const u = [Math.cos(g.heading), Math.sin(g.heading)], along = ((g.at[0] - here[0]) * u[0] + (g.at[1] - here[1]) * u[1]) * (g.reverse ? -1 : 1);
            there ||= along < 0.01 && r.left < (towing ? 0.6 : 0.2);
            // Past its dock by DOCK_PAST and not there: it stops and says so (chasing a point carried on past the dock, a
            // MiR that came in 0.9 m to the side of its charger drove on 4 m into the hall's wall).
            if (!there && along < -DOCK_PAST && S.thereAt === undefined) {
                S.cmd = 0;
                wheelSpeeds(0, 0);
                report('refused', { why: `it passed its dock ${round(r.left)} m off it` });
                S.g = { do: 'stop', step: S.step };
                return 'dock: passed';
            }
        }
        // A vehicle that turns on the spot ends its dock square to the dock's heading: it turns there until it is within
        // 0.03 rad of it. Its last decimetre pursued from 5 cm to the side swung a MiR 0.72 rad off its cart (the
        // logistics hall, pick-2), it latched the cart skewed, and the cart, carried 40° off its nose, swept a parked AMR as
        // it turned the ring's corner.
        if (there && g.do === 'dock' && !steer && !towing) {
            const off = wrap(g.heading - yaw);
            if (Math.abs(off) > 0.03 && S.thereAt === undefined) {
                const w = Math.sign(off) * Math.max(0.1, Math.min(0.5, Math.abs(off) * 1.5));
                S.cmd = 0;
                S.wheelV = Math.max(...wheels.map(wh => Math.abs(w * (wh.at[1] - ref[1]))));
                for (const wh of wheels)
                    motor(wh.id, { velocity: Math.round((-w * (wh.at[1] - ref[1])) / R * 1000) / 1000, damping: traction });
                return 'dock: squaring';
            }
        }
        // Once there it stays stopped (its brakes on), and is done when it stands or a second has passed.
        if (there && S.thereAt === undefined)
            S.thereAt = t;
        there ||= S.thereAt !== undefined;
        if (there && (Math.abs(v) < 0.08 || t - S.thereAt > 1)) {
            S.cmd = 0;
            wheelSpeeds(0, 0);
            const T = towing ? towed(frame, yaw) : null;
            if (!quiet)
                report('done', { at: [round(here[0]), round(here[1])], heading: round(T ? T.psi : yaw), ...(T ? { hitch_angle: round(T.phi) } : {}) });
            return `${g.do}: there`;
        }
        if (there) {
            // It brakes at its rate on the bend it is on: stopped dead with its wheel turned straight at once, a reach
            // truck backing round out of its bay rolled 0.13 rad.
            S.cmd = Math.max(0, (S.cmd ?? Math.abs(v)) - K.brake / (spec.hz ?? 20));
            if (S.cmd > 0 && !towing && !S.hand) {
                steerFor(S.kLast ?? 0);
                wheelSpeeds(S.cmd * (S.dirLast ?? 1), S.kLast ?? 0);
            }
            else
                wheelSpeeds(0, 0);
            return `${g.do}: stopping`;
        }
        // What stops it is said once (and who: the unit in its field), and when it goes on.
        // A stall ends when the chassis comes 5 cm or 0.05 rad on within K.stall_s, not at a moment's speed: a MiR pressed
        // against a parked AMR rocked at more than 5 cm/s, said `moving` and `stalled` again five times a second, and the
        // floor, which fails a stall that lasts 60 s, saw each as a new one. A creep slower than that is still a stall.
        const unstuck = !!S.stalled && (Math.hypot(b.p[0] - S.stalled.at[0], b.p[1] - S.stalled.at[1]) > 0.05 || Math.abs(wrap(yaw - S.stalled.at[2])) > 0.05);
        if (S.stalled && !unstuck && t - S.stalled.at[3] > K.stall_s)
            S.stalled.at = [b.p[0], b.p[1], yaw, t];
        if (r.blocked && (!S.wasBlocked || S.blockedBy !== S.blocker))
            report('blocked', { by: S.blocker });
        else if (!r.blocked && ((S.wasBlocked && !S.stalled && Math.abs(v) > 0.05) || unstuck))
            report('moving');
        if (unstuck)
            S.stalled = null;
        S.wasBlocked = !!r.blocked;
        S.blockedBy = r.blocked ? S.blocker : null;
        // Stalled: its wheels turn at a speed for K.stall_s and its chassis does not move (forks against a load, a wheel
        // off an edge, a body its field does not watch in its way). Said once, with what stands in its way, so a vehicle
        // that stands is never silent: on 2026-11-21 a forklift stood 30 minutes with its forks against a trailer's
        // first pallet, and nothing said so.
        // Its wheels asked to roll (5 cm/s at the tread or more, turning on the spot too) and its chassis neither moves 5
        // cm nor turns 0.05 rad: a MiR turning a corner with its cart pressed against a parked one stood 500 s driving
        // its wheels, its stall unsaid, while its commanded speed was paced under the line this read before.
        const pushing = !r.blocked && (S.wheelV ?? 0) > 0.05;
        if (!pushing || !S.stallAt || Math.hypot(b.p[0] - S.stallAt[0], b.p[1] - S.stallAt[1]) > 0.05 || Math.abs(wrap(yaw - S.stallAt[3])) > 0.05)
            S.stallAt = pushing ? [b.p[0], b.p[1], t, yaw] : null;
        if (S.stallAt && t - S.stallAt[2] > K.stall_s && !S.stalled) {
            S.stalled = { ...inTheWay(frame, b, yaw, g.reverse ? -1 : 1), at: [b.p[0], b.p[1], yaw, t] };
            report('stalled', { why: S.stalled.by ? `it drives and does not move: ${S.stalled.by} is in its way` : 'it drives and does not move', ...(S.stalled.by ? { by: S.stalled.by } : {}) });
        }
        return r.blocked ? `${g.do}: blocked` : S.stalled ? `${g.do}: stalled` : `${g.do}`;
    };
    /** The joints of a unit that roll (speed motors): its wheels, whose brakes it releases once it tows them. */
    const rollingOf = unit => (scene.constraints ?? []).filter(c => c.motor && 'velocity' in c.motor && bodyOf.get(c.a)?.unit === unit && bodyOf.get(c.b)?.unit === unit);
    const couple = (frame, t, b, yaw, v, g, holds) => {
        const x = S.cp ??= { phase: 'approach', unit: bodyOf.get(g.body)?.unit };
        if (!hitch)
            return report('refused', { why: `${U} has no hitch` }), 'couple: no hitch';
        if (!at.has(g.body))
            return report('refused', { why: `no body ${g.body}` }), 'couple: no body';
        const pin = world(frame, g.body, g.pin), psi = yawOf(pose(frame, g.body).q), held = holds.some(h => h.by === hitch.body && h.body === g.body);
        if (x.phase === 'approach') {
            // Back its hitch onto the pin, heading as what it couples heads: its reference where the hitch is then.
            const h = hitchInChassis(frame), off = [h[0] - ref[0], h[1] - ref[1]];
            const goal = { do: 'dock', reverse: true, heading: psi, at: [pin[0] - Math.cos(psi) * off[0] + Math.sin(psi) * off[1], pin[1] - Math.sin(psi) * off[0] - Math.cos(psi) * off[1]] };
            const ph = moving(frame, t, b, yaw, v, goal, true);
            if (ph === 'dock: there') {
                x.phase = hitch.lift ? 'meet' : 'pin';
                x.t0 = t;
            }
            return `couple: ${ph}`;
        }
        wheelSpeeds(0, 0);
        if (x.phase === 'meet') {
            // A fifth wheel backs in under the coupler lowered, clear of it, and rises to meet it before it locks: pinned
            // where it stood, the trailer's coupler plate rode 6 cm above the plate that carried it.
            x.to ??= jointNow(frame, hitch.lift.id) + Math.max(0, pin[2] - world(frame, hitch.body, hitch.at)[2]);
            if (slide(frame, hitch.lift.id, hitch.lift.c, x.to, K.lift_m_s * 0.4, 'hitch', 0.004)) {
                x.phase = 'pin';
                x.t0 = t;
            }
            return 'couple: meet';
        }
        if (x.phase === 'pin') {
            if (!held && !x.asked) {
                commands.push({ verb: 'hold', by: hitch.body, body: g.body, kind: 'ball', at: pin.map(round), from: pin.map(round), within: 0.25 });
                x.asked = true;
            }
            if (held) {
                x.phase = hitch.lift ? 'lift' : g.legs ? 'legs' : 'brakes';
                return 'couple: pinned';
            }
            if (t - x.t0 > 2)
                return report('refused', { why: `its hitch did not come onto ${g.body}'s pin` }), 'couple: missed';
            return 'couple: pin';
        }
        if (x.phase === 'lift') {
            // There within the sag of what it now carries (a trailer's nose on a fifth wheel's servo).
            if (slide(frame, hitch.lift.id, hitch.lift.c, hitch.lift.height, K.lift_m_s * 0.4, 'hitch', 0.06))
                x.phase = g.legs ? 'legs' : 'brakes';
            return 'couple: lift';
        }
        if (x.phase === 'legs') {
            const id = bodyId(x.unit, g.legs), c = cons.get(id);
            if (!c)
                return report('refused', { why: `${x.unit} has no joint ${g.legs}` }), 'couple: no legs';
            if (slide(frame, id, c, c.limits?.[1] ?? 0, 0.1, 'legs'))
                x.phase = 'brakes';
            return 'couple: legs up';
        }
        // Its air lines on: the towed unit's wheels roll free (a hundredth of their brake: a bearing's drag; a speed
        // motor of no damping at all locks its joint in the engine's solver).
        for (const c of rollingOf(x.unit))
            motor(c.id, { velocity: 0, damping: Math.round(c.motor.damping * 0.01 * 1e3) / 1e3 || 0.001 });
        S.tow = { body: g.body, unit: x.unit, pin: g.pin, axle: g.axle ?? null, legs: g.legs ?? null };
        report('done', { coupled: g.body });
        return 'couple: coupled';
    };
    const uncouple = (frame, t, g, holds) => {
        wheelSpeeds(0, 0);
        const x = S.cp ??= { phase: S.tow?.legs ? 'legs' : 'brakes' };
        if (!S.tow)
            return report('done', { coupled: null }), 'uncouple: nothing';
        if (x.phase === 'legs') {
            const id = bodyId(S.tow.unit, S.tow.legs), c = cons.get(id);
            if (slide(frame, id, c, c?.limits?.[0] ?? 0, 0.1, 'legs'))
                x.phase = 'brakes';
            return 'uncouple: legs down';
        }
        if (x.phase === 'brakes') {
            // The towed unit's brakes on again (each wheel's own damping), and the pin out.
            for (const c of rollingOf(S.tow.unit))
                motor(c.id, { velocity: 0 });
            commands.push({ verb: 'let_go', by: hitch.body, body: S.tow.body });
            x.phase = 'lower';
            return 'uncouple: unpin';
        }
        if (holds.some(h => h.by === hitch.body && h.body === S.tow.body))
            return 'uncouple: unpin';
        if (hitch.lift && !slide(frame, hitch.lift.id, hitch.lift.c, 0, K.lift_m_s * 0.4, 'hitch'))
            return 'uncouple: lower';
        const was = S.tow.body;
        S.tow = null;
        report('done', { uncoupled: was });
        return 'uncouple: done';
    };
    return {
        act({ t, frame, sensors = [] }) {
            // A ghost (a hidden walker, docs/fpv-walker.md § decisions 5) touches nothing that moves: its field does not see it.
            ghosts = new Set(sensors.filter(r => r.channel === 'ghost' && r.values?.on).map(r => r.robot));
            commands.length = 0;
            for (const k of Object.keys(set))
                delete set[k];
            const b = pose(frame, chassis), fwd = rot(b.q, [1, 0, 0]), yaw = Math.atan2(fwd[1], fwd[0]), v = fwd[0] * b.v[0] + fwd[1] * b.v[1];
            const holds = sensors.find(r => r.robot === U && r.channel === 'holds')?.values?.holds ?? [];
            // Tipped over (its chassis's up more than K.tip off the vertical): a safety event, said once with its roll,
            // its pitch and what it touches, and it drives no more. A forklift on its side read as a stall that named
            // nothing (Factory D, 2026-11-21).
            const up = rot(b.q, [0, 0, 1]), tilt = Math.acos(Math.max(-1, Math.min(1, up[2])));
            if (tilt > K.tip || S.tipped) {
                if (!S.tipped) {
                    const [x, y, z, w] = b.q, roll = Math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)), pitch = Math.asin(Math.max(-1, Math.min(1, 2 * (w * y - z * x))));
                    S.held ??= new Set();
                    S.tipped = { roll: round(roll), pitch: round(pitch), ...inTheWay(frame, b, yaw, 1) };
                    commands.push({ verb: 'status', unit: U, state: 'tipped', of: S.step, ...(S.g?.task ? { task: S.g.task } : {}), roll: S.tipped.roll, pitch: S.tipped.pitch, ...(S.tipped.by ? { by: S.tipped.by } : {}), why: `it tipped over (roll ${S.tipped.roll} rad, pitch ${S.tipped.pitch} rad)${S.tipped.by ? `, against ${S.tipped.by}` : ''}` });
                }
                S.cmd = 0;
                wheelSpeeds(0, 0);
                if (Object.keys(set).length)
                    commands.unshift({ verb: 'motors', set: { ...set } });
                return { commands: [...commands], predict: {}, phase: 'tipped' };
            }
            // What its own bodies hold (a latched cart, a pallet): it moves with it, and is not in its way.
            S.held = new Set(holds.filter(h => bodyOf.get(h.by)?.unit === U && !h.ride).map(h => h.body));
            // Its train: what it holds by its hitch, and what that holds in turn (a cart's next cart), and what it is
            // coupling to: none is in its way.
            S.train = new Set(S.cp?.unit ? [S.cp.unit] : []);
            for (let more = holds.filter(h => h.by === hitch?.body).map(h => bodyOf.get(h.body)?.unit); more.length;) {
                const u = more.pop();
                if (!u || S.train.has(u) || u === U)
                    continue;
                S.train.add(u);
                more.push(...(sensors.find(r => r.robot === u && r.channel === 'holds')?.values?.holds ?? []).map(h => bodyOf.get(h.body)?.unit));
            }
            // Its presence pedal's return spring: up unless someone stands on it.
            if (pedal)
                motor(pedal.id, { target: pedal.c?.limits?.[1] ?? 0.012, stiffness: spec.pedal.spring ?? 8000, damping: 80 });
            // A driven vehicle moves only while its driver rides it (on its pedal, where it has one) or holds its tiller.
            if (spec.driver) {
                const hands = sensors.find(r => r.robot === spec.driver && r.channel === 'holds')?.values?.holds ?? [];
                const rides = holds.some(h => h.ride && h.kind === 'fixed' && h.body.startsWith(`${spec.driver}-`));
                const pressed = !pedal || jointNow(frame, pedal.id) < pedal.above;
                const hand = hands.find(h => h.body.startsWith(`${U}-`));
                S.hand = hand?.by ?? null;
                if (!S.hand)
                    S.handRest = null;
                const aboard = (rides && pressed) || !!hand;
                if (!aboard) {
                    S.cmd = 0;
                    wheelSpeeds(0, 0);
                    // A goal it has and cannot do yet is said once: it waits for its driver (a vehicle never stands silent).
                    const asked = sensors.find(r => r.robot === U && r.channel === 'goal')?.values ?? null;
                    if (asked && asked.do !== 'stop' && asked.step !== S.waitedFor && asked.step !== S.reported) {
                        S.waitedFor = asked.step;
                        commands.push({ verb: 'status', unit: U, state: 'waiting', of: asked.step, ...(asked.task ? { task: asked.task } : {}), why: rides && !pressed ? `its presence pedal is up` : `its driver ${spec.driver} is not aboard`, by: spec.driver });
                    }
                    const out = [...(Object.keys(set).length ? [{ verb: 'motors', set: { ...set } }] : []), ...commands];
                    return { commands: out, predict: {}, phase: rides && !pressed ? 'pedal up' : 'no driver' };
                }
            }
            const asked = sensors.find(r => r.robot === U && r.channel === 'goal')?.values ?? null;
            if (asked && asked.step !== S.step) {
                S.step = asked.step;
                S.g = asked;
                S.i = 0;
                S.moved = false;
                S.weigh = null;
                S.cmd = undefined;
                S.reported = -1;
                S.thereAt = undefined;
                S.dockTurned = false;
                S.dockTurning = false;
                S.p0 = undefined;
                S.yaw0 = undefined;
                S.cp = null;
                S.x = {};
                S.lift = null;
                // A new goal's stall is its own: a stall watch left from the last drive (its wheels last asked to roll, the
                // place it stood) said a yard tractor that had stood 4 s uncoupling was stalled the moment it drove off.
                S.stallAt = null;
                S.stalled = null;
                S.wheelV = 0;
            }
            // Its driver aboard again for the goal it waited on: it says it goes on.
            if (S.waitedFor !== undefined && S.waitedFor === S.step) {
                S.waitedFor = undefined;
                report('moving');
            }
            const g = S.g;
            let phase = 'idle';
            if (!g || g.do === 'stop') {
                S.cmd = 0;
                wheelSpeeds(0, 0);
                if (g)
                    report('done');
                phase = 'stopped';
            }
            else if (g.do === 'drive' || g.do === 'dock') {
                if (g.reverse && S.tow && !S.tow.axle && S.tow.unit && g.do === 'dock')
                    phase = (report('refused', { why: 'it backs what it tows only when the couple named its axle' }), 'refused');
                else
                    phase = moving(frame, t, b, yaw, v, g);
            }
            else if (g.do === 'couple')
                phase = couple(frame, t, b, yaw, v, g, holds);
            else if (g.do === 'uncouple')
                phase = uncouple(frame, t, g, holds);
            else if (g.do === 'mast' && reach) {
                wheelSpeeds(0, 0);
                if (slide(frame, reach.id, reach.c, Math.min(spec.reach.max ?? Infinity, g.out), K.reach_m_s, 'reach')) {
                    report('done', { out: round(jointNow(frame, reach.id)) });
                    phase = 'reach: there';
                }
                else
                    phase = 'reach';
            }
            else if (g.do === 'lift' && lift) {
                wheelSpeeds(0, 0);
                const q = liftNow(frame), goal = Math.min(lift.max, g.height);
                // What it carries (not in its way): the load it lifts, until it lowers without one (it sets it down).
                if (g.load)
                    S.carrying = g.load;
                else if (goal < q - 0.02)
                    S.carrying = null;
                // Weighing: 6 cm up, the lift's servos sag by the load's weight over their stiffness. A load that has not come
                // up off what it stood on after a second and a half is more than the lift can raise: refused too.
                const loadZ = g.load && at.has(g.load) ? frame[at.get(g.load) + 2] : null;
                // High enough that its rated load clears what it stood on, sagging as it does.
                if (g.load && S.weigh === null && goal > q + 0.01)
                    S.weigh = { target: q + K.weighLift + (spec.capacity_kg ?? 0) * 9.81 / lift.stiffness, t0: t, z0: loadZ };
                if (S.weigh && S.weigh.kg === undefined) {
                    liftTo(frame, Math.min(lift.max, S.weigh.target));
                    phase = 'lift: weigh';
                    // Its load cell's reading over the last half second (the load settles on the forks as they stop).
                    const settle = 1.5 + K.weighLift / K.lift_m_s;
                    if (cell && t - S.weigh.t0 > settle - 0.5)
                        (S.weigh.cell ??= []).push(frame[cell]);
                    if (t - S.weigh.t0 > settle) {
                        // Its load cell (a contact pair of its forks and the loads, `lift.cell`) reads the force on the forks;
                        // without one, the lift's sag under its servos' stiffness says it.
                        const sag = S.weigh.target - q;
                        S.weigh.kg = cell ? Math.max(0, S.weigh.cell.reduce((x, y) => x + y, 0) / S.weigh.cell.length / 9.81) : Math.max(0, lift.stiffness * sag / 9.81 - lift.carried);
                        S.loadKg = S.weigh.kg;
                        const clear = loadZ === null || loadZ - S.weigh.z0 > 0.005;
                        // A lift's sag weighs to about a tenth (its servo still settling: an AMR's 250 kg read 269); a
                        // load cell to a twentieth. A load is refused beyond its rating by more than the reading's error.
                        if ((spec.capacity_kg && S.weigh.kg > spec.capacity_kg * (cell ? 1 : 1.1)) || !clear) {
                            setLift(Math.max(0, q - K.weighLift));
                            report('refused', clear ? { why: `the load weighs ${Math.round(S.weigh.kg)} kg; the rated capacity is ${spec.capacity_kg} kg`, load_kg: Math.round(S.weigh.kg) } : { why: `the load does not come up off the floor at the lift's rated load (${spec.capacity_kg ?? '?'} kg): it is heavier` });
                            phase = 'lift: overload';
                            S.g = { do: 'stop', step: S.step };
                        }
                    }
                }
                else {
                    // Up or down at the lift's pace, a point each decision.
                    liftTo(frame, goal);
                    // There within its sag under what it last weighed (its load is on the forks until it sets it down). Set
                    // down (lowered to the floor), the load is off its forks and its sag with it: within that sag, a pallet
                    // jack's forks stood 24 mm up, still under the deck, and backing out it dragged the pallet and stalled.
                    if (Math.abs(q - goal) < 0.015 + (goal < 0.02 ? 0 : (S.loadKg ?? 0) * 9.81 / lift.stiffness)) {
                        if (goal < 0.02)
                            S.loadKg = 0;
                        report('done', { height: round(q), ...(S.weigh?.kg !== undefined ? { load_kg: Math.round(S.weigh.kg) } : {}) });
                        phase = 'lift: there';
                    }
                    else
                        phase = 'lift';
                }
            }
            else {
                wheelSpeeds(0, 0);
                report('refused', { why: `${g.do} is not something this vehicle does` });
                phase = 'refused';
            }
            if (Object.keys(set).length)
                commands.unshift({ verb: 'motors', set: { ...set } });
            S.phase = phase;
            return { commands: [...commands], predict: {}, phase };
        },
        /** What it reads of itself, for the floor: where, which way, how fast, and what it tows. */
        state(frame) {
            const b = pose(frame, chassis), yaw = yawOf(b.q), fwd = rot(b.q, [1, 0, 0]);
            const T = S.tow?.axle ? towed(frame, yaw) : null;
            return { p: [b.p[0], b.p[1]], ref: refOf(b.p, yaw), yaw, v: fwd[0] * b.v[0] + fwd[1] * b.v[1], ...(S.tow ? { towing: S.tow.body, ...(T ? { towed: { axle: T.P.slice(0, 2), heading: T.psi, hitch_angle: T.phi } } : {}) } : {}) };
        },
        /** The point it steers by, on the chassis (m, the chassis body's frame). */
        ref,
    };
}
const round = x => Math.round(x * 1000) / 1000;
export { SAFETY_DEFAULTS };
