/**
 * THE FLOOR (docs/formats.md § a factory floor): the `floor` policy of a scene, the dispatcher of a factory floor's
 * people and vehicles. It is the floor's supervisor and its fleet manager in one principal (`agent:policy-<id>`):
 * every task it hands out is a `goal` command on a worker's or a vehicle's goal channel, every safety event and every
 * traffic decision an `event` command, each recorded before the engine has it. It moves nothing itself: the people's
 * harnesses (sim-humanoid.js) and the vehicles' controllers (sim-vehicles.js) do the work, by their own joints.
 *
 *   { id, kind: "floor", hz?, clock?, shifts?, network, zones?, safety?, fleet?, places, workers, vehicles, tasks?,
 *     trucks?, jobs? }
 *
 * - `places`: where work is done, each `{ id, kind, node, at, facing?, z? }`. `node` is the network node a mover
 *   comes to it by (a vehicle's pre-dock pose, a person's stand point); `at` (m) is where the work is: the point a
 *   vehicle's reference docks to, the point a person's hands reach, a seat. `facing` (rad) is the way the mover faces
 *   there; `reach` (m) how far a reach truck reaches its mast out there (into a rack's bay, or past its outriggers' tips
 *   to a pallet on the floor). Kinds: `pallet` (a floor location for a pallet), `trailer` (a pallet position in a truck), `shelf`,
 *   `bench`, `cart` (a cart spot), `charger`, `panel`, `rest`, `park`, `inspect`, `handover`, `train` (where a tugger
 *   couples or leaves a train), `dock` (where a yard tractor docks a trailer's axle). `location` names the
 *   location of the scene's `operations` system the place is a slot of (docs/factories.md § the operations model).
 * - The operations model's moves: a move it assigns to a physical member (a forklift, an AMR, a person of the floor)
 *   is on that unit's `ops` channel with the bodies of its entities; the floor has the member carry each body from the
 *   place of its `from` location it stands at to a free place of its `to` location, and the bridge says the move is
 *   done when the bodies stand in the zone (sim-ops-bridge.js).
 * - `workers`: the people (§ workers, factory-workforce.js): `{ unit, role, shift?, breaks?, ppe?, home, vehicle? }`.
 *   A driver's `vehicle` is the unit it drives: it rides it from the start (the scene's `holds` seat it, and its
 *   harness's `ride`), and a vehicle works only while its driver is seated. A driver does not get on or off: that is a
 *   climb, and a person climbs only by its joints' torques, which no controller does yet (docs/next/sim-people.md § getting
 *   on and off a vehicle); so a seated driver takes no break.
 * - `vehicles`: `{ unit, class, home, battery?, footprint?, forks?, deck? }`; an AMR's `battery` is its fleet's
 *   (factory-fleet.js); `footprint: { length, width, ahead }` is the box it takes up (m), its middle `ahead` of its
 *   chassis body; `forks` (m): how far ahead of its reference point a load's middle stands on its forks, so it docks that
 *   far short of a place's `at` (the load's middle).
 * - `tasks`: work to do, each `{ id, kind, start? ("HH:MM:SS", or seconds from the run's start), after?, … }` with
 *   its kind's fields (§ tasks); `after`: the ids of the tasks that must be done first (a pack after its pick and the
 *   cart's delivery); a task whose `after` names one that failed for good is dropped, and says so;
 *   `trucks` make `unload-truck` tasks when they arrive; `jobs` make tasks again `every_s`.
 *
 * Pure: no DOM, no network, no engine. It reads frames and sensors and gives commands.
 */
import { readNetwork, networkProblems, planRoute, nearestNode, Traffic, MOVER_CLASSES, laneKey } from './factory-traffic.js';
import { programProblem } from './sim-skills.js';
import { SafetyMonitor, safetyProblems, stoppingDistance, toFootprint } from './factory-safety.js';
import { Fleet, batteryProblems, FLEET_DEFAULTS } from './factory-fleet.js';
import { workforceProblems, clockSeconds, dutyAt, takes, wornBy, ROLES } from './factory-workforce.js';
import { bodyId, selfMovingUnits } from './sim-bodies.js';
import { bodyPose } from './sim.js';
import { boxOf, compilePlan, planWork } from './g1-skills.js';

export const PLACE_KINDS = Object.freeze(['pallet', 'trailer', 'shelf', 'bench', 'cart', 'charger', 'panel', 'rest', 'park', 'inspect', 'handover', 'train', 'dock']);
/** The task kinds the floor runs, and who does each (a role, or a vehicle class). */
export const FLOOR_TASKS = Object.freeze({
    'move-pallet': { by: 'forklift', fields: ['pallet', 'from', 'to'] },
    'unload-truck': { by: 'forklift', fields: ['pallet', 'from', 'to'] },
    'load-truck': { by: 'forklift', fields: ['pallet', 'from', 'to'] },
    'move-cart': { by: 'amr', fields: ['cart', 'from', 'to'] },
    // A load (a case, a tote) on an AMR's deck (its `deck`): it docks at `from`, a material handler puts the load from
    // `source` onto its deck, it carries it to `to`, and one takes it to `dest`.
    'carry-load': { by: 'amr', fields: ['load', 'from', 'to', 'source', 'dest'] },
    pick: { by: 'picker', fields: ['tote', 'from', 'to'] },
    pack: { by: 'packer', fields: ['tote', 'from', 'to', 'seconds'] },
    replenish: { by: 'material-handler', fields: ['tote', 'from', 'to'] },
    inspect: { by: 'quality-inspector', fields: ['body', 'at', 'seconds'] },
    maintain: { by: 'maintenance-tech', fields: ['at', 'seconds'] },
    operate: { by: 'machine-operator', fields: ['at', 'part', 'from', 'to', 'seconds'] },
    assemble: { by: 'assembler', fields: ['part', 'from', 'to', 'seconds'] },
    patrol: { by: 'supervisor', fields: ['route', 'seconds'] },
    // A robot's program of skills (a G1 carrying a tote between stations on its own controller, sim-skills.js).
    skills: { by: 'robot', fields: ['unit', 'program'] },
    // A reach truck (its policy's `reach`) takes a pallet from a rack level and puts it away at another (§ tasks).
    'put-away': { by: 'reach-truck', fields: ['pallet', 'from', 'to'] },
    // A tugger couples a train at `from` (its first cart's drawbar `train`, its eye `pin` in that body's frame), tows it
    // to `to` and uncouples it there.
    tow: { by: 'tugger', fields: ['train', 'pin', 'from', 'to'] },
    // A yard tractor couples a trailer by its kingpin, backs it along `route` (where its axle goes) onto the dock `to`
    // (its axle's place and the trailer's heading), uncouples and drives `away`.
    'spot-trailer': { by: 'yard-tractor', fields: ['trailer', 'pin', 'axle', 'legs', 'route', 'to', 'away'] },
    // A material handler walks a pallet jack (`jack`: the unit, whose driver it is) into a pallet at `from`, lifts it,
    // pulls it back to `to` (on the line `from` faces along), sets it down and lets go of the tiller.
    'jack-pallet': { by: 'material-handler', fields: ['pallet', 'jack', 'from', 'to'] },
});
const FIELDS = ['id', 'kind', 'hz', 'lookahead', 'clock', 'shifts', 'network', 'zones', 'safety', 'traffic', 'fleet', 'places', 'workers', 'vehicles', 'robots', 'tasks', 'trucks', 'jobs'];
const xy = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const xyz = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

/** The problems of a floor policy's spec, [] when none. */
/**
 * The first of `places` free to put `body` at (null when none is): nothing standing within 45 cm across and 60 cm up or
 * down of it (`standing`: [{ id, p }], the loose things and the inventory placed as units), and no move under way or
 * queued bound for it (`bound`: place ids).
 */
export function freePlace(places, { body, standing, bound = new Set() }) {
    // A body more than 10 cm below a place is what it stands on, not in it: a trailer's second layer goes on its first.
    const taken = pl => bound.has(pl.id) || standing.some(x => { const dz = x.p[2] - (pl.at[2] ?? 0); return x.id !== body && Math.hypot(x.p[0] - pl.at[0], x.p[1] - pl.at[1]) < 0.45 && dz > -0.1 && dz < 0.6; });
    return places.find(pl => !taken(pl)) ?? null;
}
export function floorProblems(p, { units, bodies, policies = [] }) {
    const where = `policy ${p.id}`, out = [];
    for (const k of Object.keys(p))
        if (!FIELDS.includes(k))
            out.push(`${where}: unknown field ${k}`);
    out.push(...networkProblems(p.network, p.zones ?? [], where), ...safetyProblems(p.safety, where));
    if (out.length)
        return out;
    const nodes = new Set(p.network.nodes.map(n => n.id)), places = new Map(), taskIds = new Set((p.tasks ?? []).map(t => t?.id));
    for (const pl of p.places ?? []) {
        const at = `${where}: place ${pl?.id}`;
        if (!pl || typeof pl.id !== 'string' || places.has(pl.id)) {
            out.push(`${at}: missing or duplicate id`);
            continue;
        }
        places.set(pl.id, pl);
        for (const k of Object.keys(pl))
            if (!['id', 'kind', 'node', 'at', 'facing', 'label', 'location', 'stand', 'reach', 'present'].includes(k))
                out.push(`${at}: unknown field ${k}`);
        if (pl.present !== undefined && !(pl.present === true && pl.kind === 'handover'))
            out.push(`${at}: present is true, on a handover (a stop where a vehicle's load is picked from on its deck)`);
        if (!PLACE_KINDS.includes(pl.kind))
            out.push(`${at}: kind is one of ${PLACE_KINDS.join(', ')}`);
        if (!nodes.has(pl.node))
            out.push(`${at}: node ${pl.node} is no node of the network`);
        if (!(xy(pl.at) || xyz(pl.at)))
            out.push(`${at}: at is [x, y] or [x, y, z] (metres)`);
        if (pl.facing !== undefined && !Number.isFinite(pl.facing))
            out.push(`${at}: facing is radians`);
    }
    const people = new Set((p.workers ?? []).map(w => w.unit));
    out.push(...workforceProblems({ clock: p.clock, shifts: p.shifts ?? [], workers: p.workers ?? [] }, { units, where }));
    for (const w of p.workers ?? []) {
        if (w.home !== undefined && !places.has(w.home) && !nodes.has(w.home))
            out.push(`${where}: worker ${w.unit}: home ${w.home} is no place or node`);
        if (w.vehicle !== undefined && !(p.vehicles ?? []).some(v => v.unit === w.vehicle))
            out.push(`${where}: worker ${w.unit}: vehicle ${w.vehicle} is no vehicle of this floor`);
        if (!policies.some(x => x.kind === 'humanoid' && x.unit === w.unit))
            out.push(`${where}: worker ${w.unit} has no humanoid policy (its harness) in this scene`);
    }
    for (const v of p.vehicles ?? []) {
        const at = `${where}: vehicle ${v?.unit}`;
        if (!v || !units.has(v.unit))
            out.push(`${at}: no robot of bodies of this scene`);
        else if (!MOVER_CLASSES[v.class]?.vehicle)
            out.push(`${at}: class is a vehicle class`);
        if (!nodes.has(v.home))
            out.push(`${at}: home ${v.home} is no node of the network`);
        out.push(...batteryProblems(v.battery, at));
        if (!policies.some(x => x.kind === 'vehicle' && x.unit === v.unit))
            out.push(`${at}: has no vehicle policy (its controller) in this scene`);
        if (v.class === 'amr' && !v.battery)
            out.push(`${at}: an AMR states its battery`);
        if (v.forks !== undefined && !(Number.isFinite(v.forks) && v.forks >= 0))
            out.push(`${at}: forks is metres: how far ahead of its reference point a load's middle stands on its forks`);
        if (v.deck !== undefined && !xyz(v.deck))
            out.push(`${at}: deck is [x, y, z] (m): the middle of its top, in its chassis's frame`);
    }
    for (const r of p.robots ?? [])
        if (!r || !units.has(r.unit) || !policies.some(x => x.kind === 'skills' && x.unit === r.unit))
            out.push(`${where}: robot ${r?.unit}: a robot of bodies of this scene with a skills policy (its executor)`);
    const taskOk = (t, at) => {
        const kind = FLOOR_TASKS[t?.kind];
        if (!kind)
            return out.push(`${at}: kind is one of ${Object.keys(FLOOR_TASKS).join(', ')}`);
        for (const k of Object.keys(t))
            if (!['id', 'kind', 'start', 'every_s', 'label', 'priority', 'after', ...kind.fields].includes(k))
                out.push(`${at}: a ${t.kind} task has no field ${k}`);
        if (t.after !== undefined && !(Array.isArray(t.after) && t.after.every(id => typeof id === 'string' && taskIds.has(id) && id !== t.id)))
            out.push(`${at}: after names tasks of this floor (not itself)`);
        for (const f of ['from', 'to'])
            if (kind.fields.includes(f) && (t[f] !== undefined || t.kind !== 'operate') && !places.has(t[f]))
                out.push(`${at}: ${f} ${t[f]} is no place of this floor`);
        for (const f of ['pallet', 'cart', 'tote', 'body', 'part'])
            if (kind.fields.includes(f) && t[f] !== undefined && !bodies.has(t[f]))
                out.push(`${at}: ${f} ${t[f]} is no body of this scene`);
        if (kind.fields.includes('at') && t.kind !== 'patrol' && !places.has(t.at))
            out.push(`${at}: at ${t.at} is no place of this floor`);
        if (t.kind === 'skills' && !(p.robots ?? []).some(r => r?.unit === t.unit))
            out.push(`${at}: unit ${t.unit} is no robot of this floor (its robots)`);
        if (t.kind === 'skills' && programProblem(t.program))
            out.push(`${at}: ${programProblem(t.program)}`);
        if (t.kind === 'patrol' && !(Array.isArray(t.route) && t.route.every(r => places.has(r) || nodes.has(r))))
            out.push(`${at}: a patrol's route is places or nodes`);
        // A train's drawbar and a trailer's body are bodies of units (robots of bodies), lowered when the scene is placed.
        for (const f of ['train', 'trailer'])
            if (kind.fields.includes(f) && !(bodies.has(t[f]) || [...units].some(u => typeof t[f] === 'string' && t[f].startsWith(`${u}-`))))
                out.push(`${at}: ${f} ${t[f]} is no body of this scene`);
        if ((t.kind === 'tow' || t.kind === 'spot-trailer') && !xyz(t.pin))
            out.push(`${at}: pin is [x, y, z] (m, in the towed body's frame: a drawbar's eye, a kingpin)`);
        if (t.kind === 'spot-trailer' && !(xy(t.axle) && typeof t.legs === 'string' && Array.isArray(t.route) && t.route.length && t.route.every(xy) && Array.isArray(t.away) && t.away.length && t.away.every(xy)))
            out.push(`${at}: a spot-trailer task gives axle [x, y] (its towed axle, the trailer's frame), legs (its landing gear's joint), route and away (points [x, y])`);
        if (t.kind === 'jack-pallet' && !policies.some(x => x.kind === 'vehicle' && x.unit === t.jack && x.driver && x.handle))
            out.push(`${at}: jack ${t.jack} is no walk-behind truck of this scene (a vehicle policy with a driver and a handle)`);
    };
    (p.tasks ?? []).forEach((t, i) => taskOk(t, `${where}: tasks[${i}] (${t?.id})`));
    (p.jobs ?? []).forEach((t, i) => {
        if (!(Number.isFinite(t?.every_s) && t.every_s > 0))
            out.push(`${where}: jobs[${i}]: every_s is seconds`);
        taskOk(t, `${where}: jobs[${i}] (${t?.id})`);
    });
    for (const tr of p.trucks ?? []) {
        const at = `${where}: truck ${tr?.id}`;
        if (!Array.isArray(tr?.pallets) || !tr.pallets.every(b => bodies.has(b)))
            out.push(`${at}: pallets are bodies of this scene`);
        if (!Array.isArray(tr?.from) || !tr.from.every(x => places.has(x)) || !Array.isArray(tr?.to) || !tr.to.every(x => places.has(x)) || tr.from.length !== tr.pallets?.length || tr.to.length !== tr.pallets?.length)
            out.push(`${at}: from and to are a place for each pallet (its place in the trailer, its place on the floor)`);
        if (tr?.arrive !== undefined && typeof tr.arrive !== 'number')
            try { clockSeconds(tr.arrive); } catch (e) { out.push(`${at}: ${e.message}`); }
        if (tr?.after !== undefined && !(Array.isArray(tr.after) && tr.after.every(id => taskIds.has(id))))
            out.push(`${at}: after names tasks of this floor (a yard tractor's spot-trailer: the truck is at its dock when they are done)`);
    }
    void people;
    return out;
}

const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
/**
 * A person's two-palm take closes on what stands about 0.45 to 0.6 m out from its pelvis (sim-humanoid's take,
 * measured; a loader's hands missed a parcel 0.47 m out): when its hands do not close on what is nearer than TAKE_NEAR,
 * it steps back to TAKE_AT.
 */
const TAKE_NEAR = 0.5, TAKE_AT = 0.54;
/**
 * A load in two palms is taken `level` (sim-humanoid's take: it hangs from the palms as they bring it in) when it goes to a
 * place this high or higher (m), where it is put standing or from a shallow squat: on Factory D's trailers its fourth and
 * fifth layers (0.56, 0.72 m) were placed 289 of 352 times against 94, and its lower ones no better.
 */
const LEVEL_PUT = 0.5;
/** The largest a body is across in plan that a person takes in one hand (m): a board, an actuator; a parcel takes two. */
const ONE_HAND = 0.25;
const rot = ([x, y, z, w], [vx, vy, vz]) => { const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx); return [vx + w * tx + y * tz - z * ty, vy + w * ty + z * tx - x * tz, vz + w * tz + x * ty - y * tx]; };
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round = x => Math.round(x * 1000) / 1000, r3 = round;

/**
 * The floor, ready to act (sim-policies.js createPolicy). act({ t, frame, sensors }) → { commands, predict, phase }.
 * `report()` → what it has counted: tasks done by kind, throughput per hour, the traffic's and the safety monitor's
 * counts, waits, and every event it gave.
 */
/** How far an AMR's deck stops short of its footprint's edge (m: its rim; the amr's deck affordance is 60 mm smaller). */
const DECK_RIM = 0.03;
/**
 * How far from a deck's edge a person stands to put a load on it (m): 0.5 m back from the middle of a case 0.6 m deep, its
 * low put from a squat was out of reach. At 0.1 m the feet stepped on an AMR's deck (0.3 m up) on the way in.
 */
const DECK_STAND = 0.2;
/**
 * How far in from a deck's edge a load put on it goes (its near face, m): at 5 cm a 0.6 m case squatted down onto an
 * AMR's deck came down 6.5 cm short of its place, out of the arms' reach.
 */
const DECK_IN = 0.02;
/** How far beyond its exclusion a vehicle at a stop waits for a person to be before it moves (m). */
const STOP_MARGIN = 0.2;
export { DECK_STAND, DECK_IN };
export function floor(spec, { layout, scene }) {
    const N = readNetwork(spec.network, spec.zones ?? []);
    const places = new Map((spec.places ?? []).map(p => [p.id, { ...p, at: p.at.length === 2 ? [...p.at, 0] : p.at }]));
    const at = new Map(layout.bodies.map(b => [b.id, b.at]));
    // The loose things of the floor (not fixed): what stands at a place, or not. Inventory placed as a unit (a pallet,
    // a case, a parcel of bodies with no policy that moves it) is one; a person's and a vehicle's bodies are not.
    const policies = scene.policies ?? [];
    const drivenUnits = selfMovingUnits(scene);
    /** What one hand takes: a body no more than ONE_HAND across in plan (its shape's larger horizontal size). */
    const oneHanded = id => {
        const sh = specs.get(id)?.shape, pts = sh?.type === 'box' ? [[-sh.hx, -sh.hy], [sh.hx, sh.hy]] : sh?.type === 'hull' ? sh.points : sh?.type === 'hulls' ? sh.pieces.flat() : null;
        return !pts || Math.max(...[0, 1].map(i => Math.max(...pts.map(p => p[i])) - Math.min(...pts.map(p => p[i])))) <= ONE_HAND;
    };
    const specs = new Map((scene.bodies ?? []).map(b => [b.id, b])), loose = layout.bodies.filter(b => { const x = specs.get(b.id); return x && !(x.unit && drivenUnits.has(x.unit)) && x.type !== 'fixed' && x.type !== 'kinematic'; });
    const cartIds = new Set((spec.tasks ?? []).filter(x => x.kind === 'move-cart').map(x => x.cart).filter(id => specs.has(id)));
    let braked = null;
    /** The fixed body a body stands on: a fixed box whose top it is over, the highest under it. */
    const groundOf = (frame, id) => {
        const c = poseOf(frame, id);
        return c && (scene.bodies ?? []).filter(b => b.type === 'fixed' && b.shape?.type === 'box' && !b.rot && Math.abs(c.p[0] - b.at[0]) < b.shape.hx && Math.abs(c.p[1] - b.at[1]) < b.shape.hy && b.at[2] + b.shape.hz <= c.p[2] + 0.05)
            .sort((a, b) => (b.at[2] + b.shape.hz) - (a.at[2] + a.shape.hz))[0]?.id;
    };
    /** A cart's brakes on (held by the ground it stands on) or off. */
    const brake = (frame, id, on) => {
        if (!braked)
            return;
        const g = on ? groundOf(frame, id) : braked.get(id);
        if (on && g && !braked.has(id)) {
            give({ verb: 'hold', by: g, body: id, kind: 'fixed', within: 0.05 });
            braked.set(id, g);
        }
        else if (!on && g) {
            give({ verb: 'let_go', by: g, body: id });
            braked.delete(id);
        }
    };
    /** The loose bodies standing on a body's top (a cart's deck): within its outline in plan, their middles over its top. */
    const onDeck = (frame, id) => {
        const sh = specs.get(id)?.shape, c = poseOf(frame, id);
        if (!sh || !c)
            return [];
        const pts = sh.type === 'box' ? [[sh.hx, sh.hy, sh.hz], [-sh.hx, -sh.hy, -sh.hz]] : sh.type === 'hulls' ? sh.pieces.flat() : sh.type === 'hull' ? sh.points : [];
        const ex = Math.max(...pts.map(q => Math.abs(q[0]))), ey = Math.max(...pts.map(q => Math.abs(q[1]))), top = Math.max(...pts.map(q => q[2]));
        const inv = [-c.q[0], -c.q[1], -c.q[2], c.q[3]];
        return loose.filter(b => b.id !== id).filter(b => {
            const l = rot(inv, [frame[b.at] - c.p[0], frame[b.at + 1] - c.p[1], frame[b.at + 2] - c.p[2]]);
            return Math.abs(l[0]) < ex && Math.abs(l[1]) < ey && l[2] > top && l[2] < top + 0.6;
        }).map(b => b.id);
    };
    const clock0 = spec.clock !== undefined ? clockSeconds(spec.clock) : 0;
    const shifts = spec.shifts ?? [];
    const vehicleCtl = new Map(policies.filter(p => p.kind === 'vehicle').map(p => [p.unit, p]));
    // Any body's pose now: a fixed one (a shelf, a rack) by the pose its layout holds (world/sim.js bodyPose).
    const poseOf = (frame, id) => bodyPose(layout, frame, id);
    // Each vehicle: where its reference point (what its routes are for) is on its chassis.
    const refOf = new Map();
    for (const [unit, p] of vehicleCtl) {
        const d = p.drive, w = Object.values(d.wheels), fixed = w.filter(a => !d.steer || (d.steer.axle === 'rear' ? a[0] > 0 : a[0] < 0)), use = fixed.length ? fixed : w;
        refOf.set(unit, { chassis: p.chassis ?? bodyId(unit, 'chassis'), ref: d.ref ?? use.reduce((a, b) => [a[0] + b[0] / use.length, a[1] + b[1] / use.length], [0, 0]) });
    }
    const vehicles = new Map((spec.vehicles ?? []).map(v => [v.unit, { ...v, ...MOVER_CLASSES[v.class], job: null, at: v.home, driver: null, idleSince: 0 }]));
    const workers = new Map((spec.workers ?? []).map(w => [w.unit, { ...w, job: null, on: 'on', ppe: wornBy(w), at: null, idleGoal: null }]));
    for (const w of workers.values())
        if (w.vehicle)
            vehicles.get(w.vehicle).driver = w.unit;
    // Each vehicle by its own footprint where it has one (an AMR 0.8 m long, not its class's 2 m): what it holds behind
    // it is given back once it is its own length and a clearance past it.
    const traffic = new Traffic(N, [...[...vehicles.values()].map(v => ({ id: v.unit, cls: v.class, ...(v.footprint?.length ? { length: v.footprint.length } : {}), ...(v.footprint?.width ? { width: v.footprint.width } : {}) })), ...[...workers.keys()].map(id => ({ id, cls: 'person' }))], spec.traffic ?? {});
    for (const v of vehicles.values())
        traffic.occupy(v.unit, v.home);
    const amrs = [...vehicles.values()].filter(v => v.class === 'amr' || v.class === 'agv');
    // The robots with programs of skills (a G1): each takes a `skills` task that names it, one at a time.
    const robots = new Map((spec.robots ?? []).map(r => [r.unit, { ...r, job: null }]));
    const fleet = new Fleet(N, amrs.map(v => ({ id: v.unit, cls: v.class, battery: v.battery })), [...places.values()].filter(p => p.kind === 'charger').map(p => p.node), spec.fleet ?? {});
    const chargerPlace = node => [...places.values()].find(p => p.kind === 'charger' && p.node === node);
    const safety = new SafetyMonitor(spec.safety ?? {}, spec.zones ?? []);
    const queue = [];
    const opsSeen = new Set(), noPlaceSaid = new Set();
    const done = [], failed = [], events = [];
    // The tasks done, and those failed for good (no try left): what a task's `after` waits on.
    const doneIds = new Set(), lost = new Set();
    /** Whether a task may start now: its time has come and every task it comes after is done. */
    const due = (task, t) => task.ready <= t && (task.after ?? []).every(id => doneIds.has(id));
    const counts = { tasks: 0, done: 0, failed: 0, tipped: 0, pallets: 0, totes: 0, carts: 0, loads: 0, trains: 0, trailers: 0, inspections: 0, refusals: 0, goals: 0, breaks: 0 };
    let tokenN = 0, lastT = 0;
    const S = { trucksIn: new Set(), jobsNext: new Map((spec.jobs ?? []).map(j => [j.id, j.start !== undefined ? timeOf(j.start) : j.every_s])), started: false, lastThroughput: 0 };
    function timeOf(x) { return typeof x === 'number' ? x : ((clockSeconds(x) - clock0 + 86400) % 86400); }
    for (const t of spec.tasks ?? [])
        queue.push({ ...t, ready: t.start !== undefined ? timeOf(t.start) : 0, tries: 0 });

    // ── spurs: one vehicle works a dead end ───────────────────────────────────────────────────────────────────────────
    /**
     * The spur a node is in: the nodes of the chain it is on that ends in a dead end (a trailer's middle from its dock's
     * mouth to its nose, a staging lane), up to the junction it leaves from; null when the node is on no such chain.
     */
    const spurs = new Map();
    // A node's neighbours by vehicle lanes either way: a one-way lane past a node makes it a junction too (read by its
    // way out only, a lane node of D's aisle had two and the spur ran on along the aisle).
    const neighbours = new Map();
    for (const l of N.lanes.values())
        if (l.for !== 'people')
            for (const [a, b] of [[l.a, l.b], [l.b, l.a]])
                (neighbours.get(a) ?? neighbours.set(a, new Set()).get(a)).add(b);
    const degree = id => neighbours.get(id)?.size ?? 0;
    function spurOf(node) {
        if (spurs.has(node))
            return spurs.get(node);
        let out = null;
        if (N.nodes.has(node) && degree(node) <= 2) {
            const set = new Set([node]), stack = [node];
            while (stack.length)
                for (const to of neighbours.get(stack.pop()) ?? [])
                    if (!set.has(to) && degree(to) <= 2) {
                        set.add(to);
                        stack.push(to);
                    }
            out = [...set].some(id => degree(id) === 1) ? set : null;
        }
        spurs.set(node, out);
        return out;
    }
    /**
     * The other vehicle that works the spur of `node` now, or null: the first that set out into it (its claim), while it
     * has a job that stands in it or has a drive into it still to do. A second truck sent to a trailer another worked
     * waited at its mouth on the aisle, in the first one's way out, and the two stood there.
     */
    const spurClaims = new Map();
    function spurWorker(node, unit) {
        const spur = spurOf(node), v = spur && vehicles.get(spurClaims.get(spur));
        if (!v || v.unit === unit)
            return null;
        if (v.job && (spur.has(v.at) || v.job.steps.slice(v.job.i).some(st => st.drive !== undefined && spur.has(st.drive))))
            return v.unit;
        spurClaims.delete(spur);
        return null;
    }
    // ── the plans: each task is a list of steps for its mover ───────────────────────────────────────────────────────
    const approach = (pl, back = 0) => { const f = pl.facing ?? 0; return [pl.at[0] - Math.cos(f) * back, pl.at[1] - Math.sin(f) * back]; };
    /**
     * A vehicle's steps to take its load from one place to another (a pallet on forks, a cart on an AMR's top). A place's
     * height (`at[2]`, m: the deck its load stands on, a rack beam's top) is where the forks go: at a place off the
     * floor they go in at its height, take the load 15 cm over it and set it down there. A reach truck (its policy's
     * `reach`) drives in low (its mast may not travel high or out), raises its forks at the face, reaches out, takes or
     * sets the load, reaches back and lowers to its travel height before it backs out (a pallet on the floor it reaches
     * for past its outriggers' tips, and lifts over them before it reaches back); a counterbalance forklift lifts
     * before it docks and backs out with the load where it took it. Travel heights: 15 cm (a forklift), 40 cm (a reach
     * truck, over its outriggers), 4 cm (a lifting AMR).
     */
    const carrySteps = (veh, load, from, to) => {
        const A = places.get(from), B = places.get(to), ctl = vehicleCtl.get(veh.unit), lifts = !!ctl?.lift, reach = !!ctl?.reach;
        const zA = A.at[2] ?? 0, zB = B.at[2] ?? 0, travel = veh.class === 'amr' ? 0.04 : reach ? 0.4 : 0.15;
        const lift = (height, extra = {}) => ({ goal: { do: 'lift', height: round(height), ...extra } }), mast = out => ({ goal: { do: 'mast', out } });
        const outOnly = pl => [{ goal: { do: 'drive', route: [N.nodes.get(pl.node).at], reverse: true, speed: 0.6 } }, { leftPlace: pl.node }];
        const out = (pl, steps) => [...steps, ...outOnly(pl)];
        // Its reference docks `forks` short of the load's middle (the place's `at`): at the load's middle its forks went a
        // metre past it, into the next pallet.
        const dock = pl => ({ goal: { do: 'dock', at: approach(pl, veh.forks ?? 0), heading: pl.facing ?? 0 } });
        let take, set;
        if (!lifts) {
            take = [{ drive: A.node }, dock(A), { latch: load }];
            set = [{ drive: B.node }, dock(B), { unlatch: load }];
        }
        else if (reach) {
            // A lift's height is its forks' underside 4 cm under it (their tops 8 cm over it). It docks low, its outriggers'
            // tips at the rack's face (a pallet 1.2 m across on the floor is wider than the gap between them: they cannot go
            // in under it), raises its forks there, reached back, and reaches out (the place's `reach`, m): its forks go in 5
            // cm over the deck, their tops 3 cm under the pallet's top boards (in its pockets; 5 cm under them, its weighing
            // lift of 5 cm hardly raised the pallet once reached out a metre), past its outriggers' tips at the floor. It
            // takes the load 10 cm off the deck (over the level's front beam as it reaches back) and sets it down at the
            // height they went in at, so they come back out over the beam; reached back, its fork tips are out of the bay,
            // and it lowers to its travel height there (a load over its outriggers) before it backs out. It drives only low
            // and reached back (its interlock), so a level's height is the lift's to reach.
            const entry = z => lift(z + 0.01), over = z => z + 0.142, reachOf = pl => pl.reach ?? 0.6;
            // It backs out square to its spur's node, on the line it docks along: backed out by a drive, it stood 6 cm to
            // the side of it, and docking again from there over its short spur it swung 0.57 rad off and its outrigger met
            // the pallet on the bay's floor.
            const outOnly = pl => [{ goal: { do: 'dock', at: N.nodes.get(pl.node).at, heading: pl.facing ?? 0, reverse: true } }, { leftPlace: pl.node }];
            take = [{ drive: A.node }, dock(A), entry(zA), mast(reachOf(A)), lift(over(zA), { load }), ...(over(zA) < travel ? [lift(travel)] : []), mast(0), lift(travel), ...outOnly(A)];
            set = [{ drive: B.node }, dock(B), lift(Math.max(over(zB), travel)), mast(reachOf(B)), entry(zB), mast(0), lift(Math.min(zB, travel)), ...outOnly(B)];
            return [...take, ...set, { count: 'pallets' }, { moved: load, to }];
        }
        else {
            take = [{ drive: A.node }, lift(zA), dock(A), lift(zA + (veh.class === 'amr' ? 0.04 : 0.15), { load })];
            set = [{ drive: B.node }, lift(zB + (zB > 0 ? 0.15 : 0.15)), dock(B), lift(Math.max(0, zB - 0.03))];
        }
        return [...out(A, take), ...out(B, set), { count: veh.class === 'amr' ? 'carts' : 'pallets' }, { moved: load, to }];
    };
    /**
     * Where a person stands to work at a place: `stand` when the place gives it, else 0.5 m back from what it reaches
     * (its arms' reach at a bench's height), facing it. The last steps from the place's node are off the network.
     */
    const standOf = pl => pl.stand ?? [r3(pl.at[0] - Math.cos(pl.facing ?? 0) * 0.5), r3(pl.at[1] - Math.sin(pl.facing ?? 0) * 0.5)];
    /**
     * To the place it works at: walked to 45 cm in front of where it stands (clear of the shelf or bench, so the way
     * there is planned), then stepped onto it, square to the place (a tote comes straight off its shelf).
     */
    const approachTo = id => {
        const pl = places.get(id), sp = standOf(pl), f = pl.facing ?? Math.atan2(pl.at[1] - sp[1], pl.at[0] - sp[0]);
        return [{ clearOf: sp }, { goal: { do: 'walk', route: [[r3(sp[0] - Math.cos(f) * 0.45), r3(sp[1] - Math.sin(f) * 0.45)]], speed: 0.5 } }, { goal: { do: 'step', to: sp, heading: r3(f) }, near: 0.08 }];
    };
    /** A person's steps to carry a body (a tote, a part) from one place to another. */
    /** A step straight back from where it worked (60 cm), so what it carries clears the shelf or bench as it turns. */
    const stepBack = id => { const pl = places.get(id), sp = standOf(pl), f = pl.facing ?? 0; return { goal: { do: 'step', to: [r3(sp[0] - Math.cos(f) * 0.6), r3(sp[1] - Math.sin(f) * 0.6)], heading: f }, near: 0.2 }; };
    const handSteps = (from, to, body, work = 0, hands = null) => [
        { walk: places.get(from).node }, ...approachTo(from), { goal: { do: 'take', body, ...(hands ? { hands } : {}), ...(!hands && (places.get(to).at[2] ?? 0) >= LEVEL_PUT ? { level: true } : {}) } }, stepBack(from),
        { walk: places.get(to).node }, ...approachTo(to), { goal: { do: 'put', at: places.get(to).at } }, stepBack(to),
        ...(work ? [{ goal: { do: 'idle', activity: 'look', seconds: work } }] : []),
        { moved: body, to },
    ];
    /**
     * A pallet jack's work in its handler's hand (`jack-pallet`): to its tiller, the tiller in the right hand, the jack
     * driven into the pallet at `from` while its handler walks it there, the pallet lifted and weighed, pulled back to
     * `to` while its handler steps back, set down, backed out of it 1.6 m, and the tiller let go. Its handler's
     * stand point is where it stands with its right hand on the grip: 0.37 m behind it and 0.26 m to its left.
     */
    const HAND = [-0.37, 0.26];
    const jackSteps = task => {
        const ctl = vehicleCtl.get(task.jack), A = places.get(task.from), B = places.get(task.to), f = A.facing ?? 0, u = [Math.cos(f), Math.sin(f)];
        const ref = refOf.get(task.jack).ref, off = [ctl.handle[0] - ref[0] + HAND[0], ctl.handle[1] - ref[1] + HAND[1]];
        // Where its handler stands when the jack's reference is at `p` heading `f`.
        const standAt = p => [r3(p[0] + u[0] * off[0] - u[1] * off[1]), r3(p[1] + u[1] * off[0] + u[0] * off[1])];
        const jack = task.jack;
        return [
            { tiller: jack }, { grip: jack },
            { goal: { do: 'drive', route: [A.at.slice(0, 2)], speed: 0.5 }, unit: jack, also: { do: 'walk', route: [standAt(A.at)], speed: 0.8 }, limit: 120 },
            { goal: { do: 'lift', height: 0.1, load: task.pallet }, unit: jack },
            // Its handler steps back to 0.3 m past where it stands at the end: its hand leads the jack all the way there
            // (stepping to the stand itself, it stopped a few centimetres short, and the jack with it).
            { goal: { do: 'drive', route: [B.at.slice(0, 2)], reverse: true, speed: 0.4 }, unit: jack, also: { do: 'step', to: standAt([B.at[0] - u[0] * 0.3, B.at[1] - u[1] * 0.3]), heading: r3(f) }, limit: 120 },
            { goal: { do: 'lift', height: 0 }, unit: jack },
            // Out of the pallet, its forks lowered under the deck: the pallet stays where it was set down.
            { goal: { do: 'drive', route: [[r3(B.at[0] - u[0] * 1.6), r3(B.at[1] - u[1] * 1.6)]], reverse: true, speed: 0.4 }, unit: jack, also: { do: 'step', to: standAt([B.at[0] - u[0] * 1.9, B.at[1] - u[1] * 1.9]), heading: r3(f) }, limit: 120 },
            { goal: { do: 'put' } }, { count: 'pallets' }, { moved: task.pallet, to: task.to },
        ];
    };
    const plan = (task, who) => {
        switch (task.kind) {
            case 'move-pallet': case 'unload-truck': case 'load-truck': case 'move-cart': case 'put-away':
                return carrySteps(who, task.pallet ?? task.cart, task.from, task.to);
            case 'tow': {
                // Up to the train (its node: ahead of the train's first cart), its hitch backed onto the drawbar's eye and
                // pinned, towed along the network to `to`, the pin out there.
                const A = places.get(task.from), B = places.get(task.to);
                return [{ drive: A.node }, { goal: { do: 'couple', body: task.train, pin: task.pin } }, { drive: B.node }, { goal: { do: 'uncouple' } }, { count: 'trains' }, { moved: task.train, to: task.to }];
            }
            case 'spot-trailer': {
                // Coupled by its kingpin (the landing gear up, the brakes off), backed along the route (where its axle
                // goes) and onto the dock square (`to`: the axle's place, `facing` the trailer's heading), uncoupled
                // (the gear down, the brakes on) and away.
                const B = places.get(task.to);
                return [{ goal: { do: 'couple', body: task.trailer, pin: task.pin, axle: task.axle, legs: task.legs }, limit: 120 },
                    { goal: { do: 'drive', route: task.route, reverse: true, speed: 1.0 }, limit: 240 },
                    { goal: { do: 'dock', at: B.at.slice(0, 2), heading: B.facing ?? 0, reverse: true }, limit: 120 },
                    { goal: { do: 'uncouple' }, limit: 60 }, { goal: { do: 'drive', route: task.away, speed: 1.5 }, limit: 120 },
                    { count: 'trailers' }, { moved: task.trailer, to: task.to }];
            }
            case 'jack-pallet':
                return jackSteps(task);
            case 'carry-load': {
                const A = places.get(task.from), B = places.get(task.to), deck = `deck:${who.unit}`;
                const out = pl => [{ goal: { do: 'drive', route: [N.nodes.get(pl.node).at], reverse: true, speed: 0.6 } }, { leftPlace: pl.node }];
                // A handover that `present`s (a goods-to-person station's stop): the load stays on the deck there, the
                // move is done when the AMR stands at it, and it leaves once the load is gone from its deck (picked from:
                // its eaches have no bodies). Taken off at the stop by a person, a case 0.3 m up was out of a standing
                // take's reach.
                if (B.present && task.dest === B.id)
                    return [
                        { drive: A.node }, { goal: { do: 'dock', at: approach(A), heading: A.facing ?? 0 } },
                        { handoff: { load: task.load, from: task.source, to: deck } }, { until: { load: task.load, on: who.unit } }, ...out(A),
                        { drive: B.node }, { goal: { do: 'dock', at: approach(B), heading: B.facing ?? 0 } },
                        { moved: task.load, to: task.dest }, { until: { load: task.load, off: who.unit, limit_s: 900 } }, ...out(B),
                        { count: 'loads' },
                    ];
                return [
                    { drive: A.node }, { goal: { do: 'dock', at: approach(A), heading: A.facing ?? 0 } },
                    { handoff: { load: task.load, from: task.source, to: deck } }, { until: { load: task.load, on: who.unit } }, ...out(A),
                    { drive: B.node }, { goal: { do: 'dock', at: approach(B), heading: B.facing ?? 0 } },
                    { handoff: { load: task.load, from: deck, to: task.dest } }, { until: { load: task.load, off: who.unit } }, ...out(B),
                    { count: 'loads' }, { moved: task.load, to: task.dest },
                ];
            }
            case 'pick':
                return [...handSteps(task.from, task.to, task.tote), { count: 'totes' }];
            case 'pack':
                return [...handSteps(task.from, task.to, task.tote, task.seconds ?? 8), { count: 'totes' }];
            case 'assemble':
                return [...handSteps(task.from, task.to, task.part, task.seconds ?? 10)];
            case 'operate':
                return [{ walk: places.get(task.at).node }, ...approachTo(task.at), { goal: { do: 'press', at: places.get(task.at).at } },
                    ...(task.part ? handSteps(task.from, task.to, task.part, task.seconds ?? 6) : [{ goal: { do: 'idle', activity: 'look', seconds: task.seconds ?? 6 } }])];
            case 'maintain':
                return [{ walk: places.get(task.at).node }, ...approachTo(task.at), { goal: { do: 'press', at: places.get(task.at).at } },
                    { goal: { do: 'idle', activity: 'look', seconds: task.seconds ?? 20 } }, { goal: { do: 'press', at: places.get(task.at).at } }];
            case 'inspect':
                return [{ walk: places.get(task.at).node }, ...approachTo(task.at), { goal: { do: 'inspect', body: task.body, seconds: task.seconds ?? 4 } }, { count: 'inspections' }];
            case 'patrol':
                // Each stop where someone works now is looked at from where it is: a supervisor does not walk into a work place.
                return task.route.flatMap(r => { const n = places.get(r)?.node ?? r; return [{ clearOf: N.nodes.get(n).at, skip: 2 }, { walk: n }, { goal: { do: 'idle', activity: 'look', seconds: task.seconds ?? 3 } }]; });
            case 'replenish':
                return [...handSteps(task.from, task.to, task.tote), { count: 'totes' }];
        }
        return [];
    };

    /** The place of an operations location a body stands at (`from`), or a free one to put it at (`to`). */
    function placeOf(frame, location, body, from, pending = []) {
        // A location's `handover` places are where a vehicle with a deck docks for its loads, not slots of it.
        const of = [...places.values()].filter(p => p.location === location && p.kind !== 'handover');
        if (!of.length)
            return null;
        const b = poseOf(frame, body)?.p;
        if (from)
            return b ? of.sort((x, y) => dist(x.at, b) - dist(y.at, b))[0] : of[0];
        const bound = new Set([...vehicles.values(), ...workers.values()].flatMap(m => [...(m.job?.steps ?? []), ...(m.opsQueue ?? []).flatMap(q => q.steps)]).concat(pending).filter(st => st.moved && st.moved !== body).map(st => st.to));
        return freePlace(of, { body, standing: loose.map(x => ({ id: x.id, p: [frame[x.at], frame[x.at + 1], frame[x.at + 2]] })), bound });
    }
    /** The handover place of a place's location nearest it (where a vehicle with a deck docks for it), or null. */
    /** A free presenting handover of a location (one no AMR is bound for), or null. */
    function presentOf(location, pending = []) {
        const bound = new Set([...vehicles.values()].flatMap(m => [...(m.job?.steps ?? []), ...(m.opsQueue ?? []).flatMap(q => q.steps)]).concat(pending).filter(st => st.moved).map(st => st.to));
        return [...places.values()].find(p => p.kind === 'handover' && p.present && p.location === location && !bound.has(p.id)) ?? null;
    }
    function handoverOf(pl) {
        if (pl.kind === 'handover')
            return pl;
        const of = [...places.values()].filter(p => p.kind === 'handover' && p.location === pl.location);
        return of.sort((a, b) => dist(a.at, pl.at) - dist(b.at, pl.at))[0] ?? null;
    }
    /**
     * A robot's move of the operations model (a G1 of the floor's `robots`): a `skills` task whose program is compiled
     * from the move (g1-skills.js planWork, compilePlan): each body picked where it stands, carried, and set at a free
     * place of the move's `to`, the walks between planned from where the robot stands now. It is compiled against the
     * scene's bodies within 4 m of the robot or 2 m of a place it sets at, where they stand now. A move its compiler
     * refuses is said (`no-program`, with the compiler's words) and not done.
     */
    const rootOf = new Map();
    function robotMove(t, frame, unit, mv) {
        if (!rootOf.has(unit))
            rootOf.set(unit, at.has(bodyId(unit, 'pelvis')) ? bodyId(unit, 'pelvis') : (scene.bodies ?? []).find(b => b.unit === unit)?.id);
        const r = poseOf(frame, rootOf.get(unit)), f = rot(r.q, [1, 0, 0]), robot = { unit, at: [round(r.p[0]), round(r.p[1])], yaw: Math.atan2(f[1], f[0]) };
        const work = [], placesNow = {}, pending = [];
        for (const b of mv.bodies.filter(Boolean)) {
            const to = placeOf(frame, mv.to, b, false, pending);
            if (!to) {
                if (!noPlaceSaid.has(`${mv.system}/${mv.task}`))
                    event({ kind: 'no-place', at: round(t), units: [unit], task: mv.task, location: mv.to });
                noPlaceSaid.add(`${mv.system}/${mv.task}`);
                return null;
            }
            pending.push({ moved: b, to: to.id });
            placesNow[to.id] = to.at;
            work.push({ move: b, to: to.id });
        }
        const near = p => dist(p, robot.at) < 4 || work.some(w => dist(p, places.get(w.to).at) < 2);
        const bodiesNow = (scene.bodies ?? []).filter(b => b.unit !== unit && ['box', 'hulls', 'hull'].includes(b.shape?.type))
            .map(b => { const x = poseOf(frame, b.id); return x && { ...b, at: x.p, rot: x.q }; }).filter(b => b && (near(b.at) || mv.bodies.includes(b.id)));
        // A body with no side a hand pinches (20 to 55 mm across: a case, a tote) is carried in both palms.
        for (const w of work) {
            const b = bodiesNow.find(x => x.id === w.move), side = b && boxOf(b).half.map(h => 2 * h);
            if (side && !side.some(d => d >= 0.02 && d <= 0.055))
                w.hands = 2;
        }
        const station = { bodies: bodiesNow, affordances: {}, places: placesNow, machines: [], machineSpecs: [] };
        let c;
        try {
            c = compilePlan(planWork(work, { station, robot }), { station, robot });
        }
        catch (e) {
            c = { problems: [e.message] };
        }
        if (!c.program) {
            event({ kind: 'no-program', at: round(t), units: [unit], task: mv.task, why: c.problems.join('; ') });
            return null;
        }
        return { task: { id: `${mv.system}/${mv.task}`, kind: 'skills', unit, program: c.program, ops: mv }, steps: [{ goal: { do: 'program', program: c.program } }, ...work.map(w => ({ moved: w.move, to: w.to }))] };
    }
    // ── the commands it gives ────────────────────────────────────────────────────────────────────────────────────
    const commands = [];
    const give = c => commands.push(c);
    const event = e => {
        events.push(e);
        give({ verb: 'event', by_floor: spec.id, ...e });
    };
    const goal = (unit, g, job) => {
        const task = `${spec.id}:${++tokenN}`;
        give({ verb: 'goal', unit, ...g, task });
        counts.goals++;
        if (job)
            job.token = task;
        return task;
    };
    const statusOf = (sensors, unit) => sensors.find(r => r.robot === unit && r.channel === 'status')?.values ?? null;

    /** Where a mover is (m), which way it faces and how fast it goes. */
    /** How far a load reaches from its middle along the floor direction u (m), as it stands now. */
    const reachAlong = (frame, id, u) => {
        const sh = (scene.bodies ?? []).find(x => x.id === id)?.shape;
        if (!sh || sh.type !== 'box')
            return 0.15;
        const q = poseOf(frame, id)?.q ?? [0, 0, 0, 1];
        return Math.max(...[-1, 1].flatMap(a => [-1, 1].flatMap(c => [-1, 1].map(e => { const w = rot(q, [a * sh.hx, c * sh.hy, e * sh.hz]); return w[0] * u[0] + w[1] * u[1]; }))));
    };
    /** How far a load's middle stands over what it stands on (m: its shape's half height, standing as it is shaped). */
    const halfUp = id => {
        const sh = id ? (scene.bodies ?? []).find(x => x.id === id)?.shape : null;
        if (!sh)
            return 0;
        if (sh.type === 'box')
            return sh.hz;
        const pts = sh.type === 'hull' ? sh.points : sh.type === 'hulls' ? sh.pieces.flat() : [];
        return pts.length ? (Math.max(...pts.map(p => p[2])) - Math.min(...pts.map(p => p[2]))) / 2 : (sh.half ?? sh.r ?? 0);
    };
    /**
     * The deck of a vehicle as a place, where it stands now: its middle (its vehicle's `deck`, chassis frame, m), the
     * walkway node nearest it, and facing the vehicle from the side a person comes to. A load put on it is put with its
     * middle that far over the deck (`load`): put with its middle at the deck's top, a case 0.33 m tall was 0.17 m out
     * of a person's reach below its hands.
     */
    const deckPlace = (frame, unit, load = null) => {
        const v = vehicles.get(unit), b = poseOf(frame, refOf.get(unit).chassis), d = v.deck ?? [0, 0, 0.4], f = rot(b.q, d), at = [round(b.p[0] + f[0]), round(b.p[1] + f[1]), round(b.p[2] + f[2] + halfUp(load))];
        const node = nearestNode(N, at, { vehicle: false }), n = N.nodes.get(node).at, facing = Math.atan2(at[1] - n[1], at[0] - n[0]);
        // A load put on it goes on its near side, its near face DECK_IN from the deck's edge the person comes to (put at
        // the middle of an AMR's 0.8 m deck, it was 0.64 m from where the person stood, out of reach for a low put).
        if (load && v.footprint) {
            const u = [Math.cos(facing), Math.sin(facing), 0], x = rot(b.q, [1, 0, 0]), y = rot(b.q, [0, 1, 0]);
            const deep = Math.abs(u[0] * x[0] + u[1] * x[1]) * v.footprint.length / 2 + Math.abs(u[0] * y[0] + u[1] * y[1]) * v.footprint.width / 2 - DECK_RIM;
            const by = Math.max(0, deep - reachAlong(frame, load, u) - DECK_IN), stand = [round(at[0] - u[0] * (deep + DECK_STAND)), round(at[1] - u[1] * (deep + DECK_STAND))];
            at[0] = round(at[0] - u[0] * by);
            at[1] = round(at[1] - u[1] * by);
            return { id: `deck:${unit}`, kind: 'deck', node, at, facing: round(facing), stand };
        }
        return { id: `deck:${unit}`, kind: 'deck', node, at, facing: round(facing) };
    };
    /**
     * Whether a worker sits in (rides) its vehicle: a fixed ride hold of its pelvis, on the vehicle's holds channel, as
     * its controller reads it (sim-vehicles.js).
     */
    const seated = unit => { const w = workers.get(unit); return !!w?.vehicle && (sensorsNow.find(r => r.robot === w.vehicle && r.channel === 'holds')?.values?.holds ?? []).some(h => h.ride && h.kind === 'fixed' && h.body === bodyId(unit, 'pelvis')); };
    const vehicleState = (frame, unit) => {
        const r = refOf.get(unit), b = poseOf(frame, r.chassis), f = rot(b.q, [1, 0, 0]), yaw = Math.atan2(f[1], f[0]);
        return { p: [b.p[0], b.p[1]], yaw, v: f[0] * b.v[0] + f[1] * b.v[1], ref: [b.p[0] + Math.cos(yaw) * r.ref[0] - Math.sin(yaw) * r.ref[1], b.p[1] + Math.sin(yaw) * r.ref[0] + Math.cos(yaw) * r.ref[1]] };
    };
    const personState = (frame, unit) => { const b = poseOf(frame, bodyId(unit, 'pelvis')); return b ? { p: [b.p[0], b.p[1]], z: b.p[2], v: Math.hypot(b.v[0], b.v[1]) } : null; };
    /**
     * A person (not seated in a vehicle) within a vehicle's exclusion where it stands now or where its goal puts it (a
     * dock's `at` and `heading`, a back-out's end), or null: who it gives way to. The exclusion as the safety monitor
     * reads it (the distance from the footprint, less a 0.25 m body round the pelvis, under exclusion_m) and STOP_MARGIN
     * more: gone at exclusion_m from the pelvis, an AMR backed out 0.44 m from the person who had loaded it (a near
     * miss); measured square (the footprint grown on every side), the face handler's idle place on the face walk, 0.8 m
     * from the corner of the AMR's place, was in the way, and the AMR stood at its dock for the rest of the run.
     */
    const personInWay = (frame, v, g) => {
        const s = vehicleState(frame, v.unit), f = v.footprint ?? {}, L = f.length ?? MOVER_CLASSES[v.class].length, W = f.width ?? MOVER_CLASSES[v.class].width, grow = Math.max(safety.k.exclusion_m, safety.k.near_miss_m) + STOP_MARGIN;
        const poses = [{ p: [s.p[0] + Math.cos(s.yaw) * (f.ahead ?? 0), s.p[1] + Math.sin(s.yaw) * (f.ahead ?? 0)], yaw: s.yaw }];
        const end = g.do === 'dock' ? g.at : g.route?.at(-1);
        if (end)
            poses.push({ p: [end[0] + Math.cos(g.heading ?? s.yaw) * (f.ahead ?? 0), end[1] + Math.sin(g.heading ?? s.yaw) * (f.ahead ?? 0)], yaw: g.heading ?? s.yaw });
        for (const w of workers.values()) {
            if (w.vehicle && seated(w.unit))
                continue;
            const ps = personState(frame, w.unit);
            if (ps && poses.some(q => toFootprint(ps.p, q.p, q.yaw, L, W).d - 0.25 < grow))
                return w.unit;
        }
        return null;
    };
    /** The seconds each vehicle gave way to a person at a stop (`yield`), as each wait ended. */
    const yieldWaits = [];

    /**
     * What a vehicle says of a goal it cannot do now (its status `waiting`: no driver aboard; `stalled`: its wheels turn
     * and it does not move, and what is in its way): recorded once as an event and kept on its job (`waits`), so a
     * vehicle that stands is never silent. A stall that lasts STALL_S fails the step with its reason; a wait for a driver
     * does not (the driver comes back from its break).
     */
    const STALL_S = 60;
    /** How long (s) after one person sets off for its break the next may. */
    const BREAK_GAP_S = 4;
    function vehicleSays(t, v, job) {
        const st = statusOf(sensorsNow, v.unit);
        if (!st || st.task !== job.token || !['waiting', 'stalled'].includes(st.state)) {
            if (st?.task === job.token && ['moving', 'done'].includes(st.state))
                job.says = null;
            return null;
        }
        const key = `${st.task}/${st.state}/${st.step}`;
        if (job.says?.key !== key) {
            job.says = { key, state: st.state, why: st.why, since: t };
            event({ kind: st.state === 'stalled' ? 'stalled' : 'vehicle-waits', at: round(t), units: [v.unit, ...(st.by && st.by !== v.unit ? [st.by] : [])], why: st.why, task: job.task.id });
        }
        if (st.state === 'stalled' && t - job.says.since > STALL_S) {
            job.why = `stalled ${STALL_S} s: ${st.why}`;
            return 'failed';
        }
        return null;
    }
    /** How far a vehicle's body reaches ahead of its reference point (m; a forklift's forks' tips). */
    const frontOf = v => { const f = v.footprint, r = refOf.get(v.unit)?.ref; return f && r ? Math.max(0, f.ahead + f.length / 2 - r[0]) : (MOVER_CLASSES[v.class].length ?? 3) * 0.4; };
    /** How far a vehicle's body reaches behind its reference point (m), from its footprint (its chassis's frame). */
    const rearOf = v => { const f = v.footprint, r = refOf.get(v.unit)?.ref; return f && r ? Math.max(0, r[0] - (f.ahead - f.length / 2)) : (MOVER_CLASSES[v.class].length ?? 3) * 0.6; };
    /**
     * Those that gave back their grant into a truck's swing (traffic's `ceded`) stop short, on a goal of what they still
     * hold, or stand.
     */
    function ceded(t, v, how) {
        for (const h of traffic.ceded) {
            event({ kind: 'vehicle-waits', at: round(t), units: [h, v.unit], why: `${v.unit} ${how} round where it was to pass`, task: vehicles.get(h)?.job?.task?.id });
            const hv = vehicles.get(h), hx = traffic.m.get(h);
            if (hv?.job?.moving)
                hv.job.moving.goal = hx.granted > hx.i ? null : goal(h, { do: 'stop' }, hv.job);
        }
    }
    /** One step of a mover's job: start it, or see whether it is done. → 'done' | 'wait' | 'failed'. */
    function runStep(t, frame, sensors, mover, isVehicle) {
        const job = mover.job, st = job.steps[job.i];
        if (!st)
            return 'end';
        const unit = mover.unit;
        if (st.count) {
            counts[st.count] = (counts[st.count] ?? 0) + 1;
            return 'done';
        }
        // A place another person works at (within 1 m of where it would stand) is waited for, at most 60 s: two people
        // do not work shoulder to shoulder.
        if (st.clearOf) {
            const busy = [...workers.values()].filter(o => o.unit !== unit && (!o.vehicle || !seated(o.unit)) && dist(personState(frame, o.unit).p, st.clearOf) < 1.0);
            // One who stands there with nothing to do (done at that place, idle) is asked to make way: it walks to the
            // nearest walkway node clear of the place and of people. Waiting for it to move by itself lasted 60 s, and
            // then the two worked shoulder to shoulder (the kitting cell's assembler and a picker, 2026-11-21).
            for (const o of busy)
                if (!o.job && o.on === 'on' && !st.skip)
                    makeWay(t, frame, o, st.clearOf);
            job.clearSince ??= t;
            if (!busy.length) {
                job.clearSince = undefined;
                return 'done';
            }
            // Never into a place another stands in: after 60 s the step fails (the floor tries the task once more later).
            // It went on, and a picker stepped into the one left standing stuck at its stand (2026-11-21, 114 s).
            if (t - job.clearSince > 60 && !st.skip) {
                job.clearSince = undefined;
                job.why = `${busy.map(o => o.unit).join(', ')} stood there 60 s`;
                return 'failed';
            }
            // A stop of a patrol (`skip`): someone works there now, so it looks from where it is and walks on.
            if (st.skip) {
                job.clearSince = undefined;
                job.i += st.skip;
                return 'done';
            }
            return 'wait';
        }
        // A load handed over at a vehicle's deck: a material handler's task, from where the load is to where it goes (an
        // AMR's deck is a place where the AMR stands now).
        if (st.handoff) {
            const h = st.handoff;
            for (const id of [h.from, h.to])
                if (id.startsWith('deck:'))
                    places.set(id, deckPlace(frame, id.slice(5), id === h.to ? h.load : null));
            queue.push({ id: `${job.task.id}-${h.to.startsWith('deck:') ? 'load' : 'unload'}`, kind: 'replenish', tote: h.load, from: h.from, to: h.to, ready: t, tries: 1, priority: 2 });
            return 'done';
        }
        // Waiting until a load is on (or off) a vehicle's deck: within 35 cm of the deck's middle across, above it.
        if (st.until) {
            const u = st.until, d = deckPlace(frame, u.on ?? u.off), b = poseOf(frame, u.load)?.p;
            const on = !!b && Math.hypot(b[0] - d.at[0], b[1] - d.at[1]) < 0.35 && b[2] > d.at[2] - 0.05;
            if (u.on ? on : !on) {
                job.untilAt = undefined;
                return 'done';
            }
            job.untilAt ??= t;
            if (t - job.untilAt > (u.limit_s ?? 180)) {
                job.why = `${u.load} was not ${u.on ? 'put on' : 'taken off'} ${u.on ?? u.off} in ${u.limit_s ?? 180} s`;
                return 'failed';
            }
            return 'wait';
        }
        if (st.moved) {
            event({ kind: 'moved', at: round(t), units: [unit], body: st.moved, to: st.to, task: job.task.id });
            return 'done';
        }
        if (st.leftPlace) {
            // Back on its node: what it holds of the spur it left is given back as it moves on.
            return 'done';
        }
        if (st.latch || st.unlatch) {
            const chassis = refOf.get(unit).chassis;
            if (!job.sent) {
                give(st.latch ? { verb: 'hold', by: chassis, body: st.latch, kind: 'fixed', within: 0.3, join: true } : { verb: 'let_go', by: chassis, body: st.unlatch });
                // What stands on the cart's deck rides in its slot while the cart is carried, and is let go where it is
                // set down. Loose on the deck, a tote crept 0.3 m along it on the ride, out of the packer's reach, and
                // one left to rest on a cart at its pick spot stayed where it was when the cart was taken from under it.
                if (st.latch) {
                    brake(frame, st.latch, false);
                    for (const id of (job.loads = onDeck(frame, st.latch)))
                        give({ verb: 'hold', by: st.latch, body: id, kind: 'fixed', within: 0.05 });
                }
                else {
                    for (const id of job.loads ?? [])
                        give({ verb: 'let_go', by: st.unlatch, body: id });
                    brake(frame, st.unlatch, true);
                }
                job.sent = t;
            }
            return t - job.sent > 0.4 ? 'done' : 'wait';
        }
        // Its rest place: walked to off the network; one it does not come within 60 cm of (no way there: someone stands
        // in it, or between) is given up for the next free one, not stood short of on the hub.
        if (st.restAt) {
            const pl = places.get(st.restAt), here = personState(frame, unit).p;
            if (job.restToken === undefined) {
                job.restToken = goal(unit, { do: 'walk', route: [pl.at.slice(0, 2)], speed: 0.8 }, job);
                return 'wait';
            }
            const s = statusOf(sensors, unit);
            if (!(s?.task === job.restToken && ['done', 'refused'].includes(s.state)))
                return 'wait';
            job.restToken = undefined;
            if (dist(here, pl.at) < 0.6)
                return 'done';
            (mover.badRest ??= new Set()).add(pl.id);
            const next = freeRest(mover);
            if (!next)
                return 'done';
            mover.restPlace = next.id;
            job.steps.splice(job.i, 1, { walk: next.node }, { restAt: next.id });
            return 'wait';
        }
        if (st.drive !== undefined || st.walk !== undefined) {
            const to = st.drive ?? st.walk;
            if (!job.moving) {
                // A spur another vehicle works (a trailer, a staging lane) is waited for where it stands, and said once.
                const other = isVehicle && !spurOf(mover.at)?.has(to) ? spurWorker(to, unit) : null;
                if (other) {
                    if (job.spurWait !== other)
                        event({ kind: 'vehicle-waits', at: round(t), units: [unit, other], why: `${to} is in a dead end ${other} works`, task: job.task.id });
                    job.spurWait = other;
                    return 'wait';
                }
                job.spurWait = undefined;
                if (isVehicle && spurOf(to))
                    spurClaims.set(spurOf(to), unit);
                const here = isVehicle ? mover.at : nearestNode(N, personState(frame, unit).p, { vehicle: false });
                if (!traffic.go(unit, to, here)) {
                    // A way another vehicle holds for now (a dead end it stands in or is bound for) is waited for and
                    // asked again, at most 3 minutes; only a way the network does not have fails the task.
                    if (traffic.mover(unit).refused === 'held' && t - (job.heldSince ??= t) < 180)
                        return 'wait';
                    event({ kind: 'no-route', at: round(t), units: [unit], from: here, to });
                    job.why = traffic.mover(unit).refused === 'held' ? `${to} was another vehicle's for 3 minutes` : `no way from ${here} to ${to}`;
                    return 'failed';
                }
                job.heldSince = undefined;
                job.moving = { to, sent: null, crossing: null };
            }
            return isVehicle ? moveVehicle(t, frame, mover) : moveWalker(t, frame, mover);
        }
        // A walk-behind truck's tiller: its handler walks to where it stands with its right hand on the grip (`tiller`),
        // and takes the grip (`grip`): each read from where the truck stands now.
        if (st.tiller || st.grip) {
            const id = st.tiller ?? st.grip, ctl = vehicleCtl.get(id), b = poseOf(frame, refOf.get(id).chassis), g = rot(b.q, ctl.handle), grip = [b.p[0] + g[0], b.p[1] + g[1], b.p[2] + g[2]];
            const yaw = vehicleState(frame, id).yaw, c = Math.cos(yaw), sn = Math.sin(yaw);
            job.steps[job.i] = st.tiller
                ? { goal: { do: 'walk', route: [[r3(grip[0] + c * HAND[0] - sn * HAND[1]), r3(grip[1] + sn * HAND[0] + c * HAND[1])]], speed: 0.6 } }
                : { goal: { do: 'jack', body: refOf.get(id).chassis, handle: grip.map(r3) } };
            return runStep(t, frame, sensors, mover, isVehicle);
        }
        if (st.goal) {
            // A goal of another unit (a pallet jack its handler walks): given and waited for here, with the handler's own
            // goal beside it (`also`: its walk with the jack).
            const gu = st.unit ?? unit;
            // People have the right of way at a vehicle's stop: a vehicle docks at a place, or backs out of it, only once
            // no person stands within its exclusion where it is and where it goes (a material handler loading the AMR at
            // the next pick face, or still at this one's deck). Docked beside a person, an AMR came within 0.3 m of the
            // one who loaded the AMR before it, and drove off from beside the one who had just loaded it.
            if (!job.token && isVehicle && !st.unit && (st.goal.do === 'dock' || st.goal.reverse)) {
                const who = personInWay(frame, mover, st.goal);
                if (who) {
                    if (job.yieldTo !== who)
                        event({ kind: 'yield', at: round(t), units: [unit, who], do: st.goal.do, task: job.task.id });
                    // One who stands there with nothing to do is asked to make way, as at a place: the face handler, done
                    // loading, stood idle 0.7 m from the AMR it had loaded, and the AMR gave way to it for two minutes.
                    const o = workers.get(who);
                    if (o && !o.job)
                        makeWay(t, frame, o, vehicleState(frame, unit).p);
                    job.yieldTo = who;
                    job.yieldSince ??= t;
                    return 'wait';
                }
                if (job.yieldTo)
                    yieldWaits.push(round(t - job.yieldSince));
                job.yieldTo = job.yieldSince = undefined;
            }
            if (!job.token) {
                goal(gu, st.goal, job);
                if (st.also)
                    goal(unit, st.also, null);
                job.sentAt = t;
                return 'wait';
            }
            const s = statusOf(sensors, gu);
            if (st.unit) {
                if (s?.task === job.token && s.state === 'done')
                    return 'done';
                if (s?.task === job.token && s.state === 'refused') {
                    counts.refusals++;
                    event({ kind: 'refused', at: round(t), units: [gu, unit], do: st.goal.do, why: s.why, task: job.task.id });
                    job.why = `${gu} ${st.goal.do}: ${s.why}`;
                    return 'failed';
                }
                if (t - job.sentAt > (st.limit ?? 90)) {
                    job.why = `${gu} ${st.goal.do} not done in ${st.limit ?? 90} s`;
                    return 'failed';
                }
                return 'wait';
            }
            if (isVehicle && vehicleSays(t, mover, job) === 'failed')
                return 'failed';
            // The last steps to a stand point: within 0.35 m of it and two seconds on, it is there.
            if (!isVehicle && st.goal.do === 'walk' && st.goal.route.length === 1 && t - job.sentAt > 2 && dist(personState(frame, unit).p, st.goal.route[0]) < 0.35)
                return 'done';
            // A step: within its `near` of its point and three seconds on, it is there (a step's last centimetres are slow);
            // within 25 cm after six (what it carries meets the bench before its feet are there).
            const off = !isVehicle && st.goal.do === 'step' && st.near ? dist(personState(frame, unit).p, st.goal.to) : Infinity;
            if ((t - job.sentAt > 3 && off < st.near) || (t - job.sentAt > 6 && off < (st.loose ?? Math.max(2 * st.near, 0.25))))
                return 'done';
            if (s?.task === job.token && s.state === 'done') {
                if (s.reading_mm)
                    event({ kind: 'inspected', at: round(t), units: [unit], body: s.inspected, reading_mm: s.reading_mm, gauge: s.gauge, task: job.task.id });
                return 'done';
            }
            if (s?.task === job.token && s.state === 'refused') {
                // Out of reach from where it stands: a step of 20 cm toward what it reaches for and the same goal again,
                // four times at most (a stand point is a guess at a person's reach; its arm decides).
                const toward = st.goal.at ?? (st.goal.body ? poseOf(frame, st.goal.body)?.p : null);
                if (!isVehicle && /out of .*reach|did not close/.test(s.why ?? '') && (st.closer ?? 0) < 4 && toward) {
                    // Hands that did not close on what stands nearer than TAKE_NEAR: it is too near, not too far (two palms
                    // close on a parcel 0.45 to 0.6 m out and not nearer: a loader at its lane's edge stepped closer to one
                    // on the lane's near half, into the lane, and stood there; Factory D, 2026-11-21). It steps back to
                    // TAKE_AT from it; else 20 cm toward it.
                    const p = personState(frame, unit).p, d = [toward[0] - p[0], toward[1] - p[1]], n = Math.hypot(...d) || 1;
                    const by = /did not close/.test(s.why ?? '') && n < TAKE_NEAR ? n - TAKE_AT : 0.2;
                    job.steps.splice(job.i + 1, 0, { goal: { do: 'step', to: [r3(p[0] + d[0] / n * by), r3(p[1] + d[1] / n * by)], heading: r3(Math.atan2(d[1], d[0])) }, near: 0.06, loose: 0.08 }, { ...st, closer: (st.closer ?? 0) + 1 });
                    event({ kind: by < 0 ? 'back' : 'closer', at: round(t), units: [unit], do: st.goal.do, why: s.why, from_m: round(n), at_xy: [r3(p[0]), r3(p[1])], toward: [r3(toward[0]), r3(toward[1]), r3(toward[2] ?? 0)], task: job.task.id });
                    return 'done';
                }
                counts.refusals++;
                event({ kind: 'refused', at: round(t), units: [unit], do: st.goal.do, why: s.why, task: job.task.id });
                job.why = `${st.goal.do}: ${s.why}`;
                return 'failed';
            }
            // A person's walk or step that has not gained 5 cm on its point in 15 s is stuck (the way is closed): said
            // with how far short it stands, not waited on for 90 s.
            if (!isVehicle && ['walk', 'step'].includes(st.goal.do)) {
                const goalAt = st.goal.to ?? st.goal.route?.at(-1), d = goalAt ? dist(personState(frame, unit).p, goalAt) : null;
                if (d !== null && (job.best === undefined || d < job.best - 0.05)) {
                    job.best = d;
                    job.bestAt = t;
                }
                if (d !== null && t - (job.bestAt ?? t) > 15) {
                    job.why = `${st.goal.do} stuck ${round(d)} m short of [${goalAt.map(round).join(', ')}]`;
                    event({ kind: 'stuck', at: round(t), units: [unit], do: st.goal.do, short_m: round(d), task: job.task.id });
                    return 'failed';
                }
            }
            const limit = st.limit ?? (st.goal.do === 'idle' ? (st.goal.seconds ?? 5) + 20 : st.goal.do === 'program' ? st.goal.program.steps.reduce((a, x) => a + x.dur, 0) * 3 + 60 : 90);
            if (t - job.sentAt > limit) {
                job.why = `${st.goal.do} not done in ${limit} s`;
                return 'failed';
            }
            return 'wait';
        }
        return 'done';
    }
    /**
     * An idle person standing where another is to work walks out of the way: to the nearest walkway node 2 m or more
     * from that place with no one within a metre of it.
     */
    /** A rest place no other person on break has, nor one this person found no way to; the first declared first. */
    function freeRest(w) {
        return [...places.values()].find(p => p.kind === 'rest' && !w.badRest?.has(p.id) && ![...workers.values()].some(o => o !== w && o.resting && o.restPlace === p.id)) ?? null;
    }
    function makeWay(t, frame, o, from) {
        const here = personState(frame, o.unit).p, people = [...workers.values()].filter(x => x !== o).map(x => personState(frame, x.unit).p);
        const to = [...N.nodes.values()].filter(n => N.out(n.id, false).some(e => e.lane.for !== 'vehicles') && n.kind !== 'crossing' && dist(n.at, from) >= 2 && !people.some(q => dist(q, n.at) < 1.0))
            .sort((a, b) => dist(a.at, here) - dist(b.at, here))[0];
        if (to)
            startJob(t, o, { id: `${o.unit}-make-way-${Math.round(t)}`, kind: 'make-way' }, [{ goal: { do: 'walk', route: [to.at], speed: 0.8 } }], false);
    }
    /** A vehicle on its route: the stretch it holds, given as a drive goal; more asked for as it nears its end. */
    function moveVehicle(t, frame, v) {
        const job = v.job, m = job.moving, s = vehicleState(frame, v.unit);
        if (job.token && vehicleSays(t, v, job) === 'failed')
            return 'failed';
        traffic.moved(v.unit, s.ref);
        if (traffic.arrived(v.unit) && Math.abs(s.v) < 0.1 && (!m.goal || job.token === null || m.reached)) {
            if (traffic.resume(v.unit)) {
                m.goal = null;
                return 'wait';
            }
            v.at = m.to;
            job.moving = null;
            job.token = null;
            return 'done';
        }
        const x = traffic.mover(v.unit), endNode = x.route[x.granted], endAt = N.nodes.get(endNode).at;
        // Near the end of what it holds (its stopping distance and a vehicle's length), it asks for more.
        if (x.granted < x.route.length - 1 && dist(s.ref, endAt) < stoppingDistance(Math.abs(s.v)) + v.length + 2) {
            const g = traffic.grant(v.unit, t);
            if (g)
                m.goal = null;
        }
        if (x.granted === 0 && x.route.length > 1) {
            traffic.grant(v.unit, t);
            m.goal = null;
        }
        // Out of a dead end (a spur it stands in, facing its load) it backs out to the spur's mouth first: to the junction
        // the spur leaves from, as far as it holds. Backed out one node, a truck in a trailer's middle turned round in the
        // trailer and went off its side.
        const spur = spurOf(x.route[0]), mouth = spur ? x.route.findIndex(n => !spur.has(n)) : -1;
        // It backs through every node of the spur behind it (where it stands, past its start node too: a truck that had
        // rolled 2 m past its lane's end node was read as out of the spur, drove forward for the aisle behind it, and went
        // off the floor's edge with its driver).
        const behind = n => { const p = N.nodes.get(n).at; return (p[0] - s.ref[0]) * Math.cos(s.yaw) + (p[1] - s.ref[1]) * Math.sin(s.yaw) < -0.3; };
        if (x.granted >= 1 && (N.deadEnd(x.route[0]) || mouth > 0) && !m.backedOut && behind(x.route[Math.max(1, mouth > 0 ? mouth : 1)])) {
            const upto = Math.max(1, Math.min(x.granted, mouth > 0 ? mouth : 1));
            m.backedOut = true;
            // Out onto a lane it backs round, its tail along the lane away from where it goes next, so it stands on the one
            // lane it then drives off along: backed straight out to the junction, a truck stood across the aisle's two lanes.
            const pts = x.route.slice(0, upto + 1).filter((n, k) => k === upto || behind(n)).map(n => N.nodes.get(n).at), nextAt = upto === mouth && upto + 1 <= x.granted ? N.nodes.get(x.route[upto + 1])?.at : null;
            if (nextAt) {
                const j = pts.at(-1), d = [nextAt[0] - j[0], nextAt[1] - j[1]], n = Math.hypot(...d) || 1, tail = 0.4 * (MOVER_CLASSES[v.class].length ?? 3);
                const end = [r3(j[0] - d[0] / n * tail), r3(j[1] - d[1] / n * tail)];
                // Its body swings round the junction as it backs out: what that sweeps of the aisle is its while it does,
                // and it waits while another holds any of it (traffic's sweep, factory-traffic.js). Let on along the lane
                // into that swing, a truck met forklift 1 backing out of a staging lane (Factory D, 2026-11-21).
                const swept = traffic.sweptNodes(x.route, mouth - 1, v.class);
                if (!traffic.sweep(v.unit, swept)) {
                    const other = swept.map(n => traffic.holder.get(`n:${n}`)).find(h => h && h !== v.unit) ?? null;
                    if (m.backWait !== other)
                        event({ kind: 'vehicle-waits', at: round(t), units: [v.unit, ...(other ? [other] : [])], why: `${other ?? 'another'} is where it swings backing out`, task: job.task.id });
                    m.backWait = other;
                    m.backedOut = false;
                    return 'wait';
                }
                ceded(t, v, 'backs out');
                m.backWait = undefined;
                pts.push(end);
            }
            m.backing = goal(v.unit, { do: 'drive', route: pts, reverse: true, speed: 0.6 }, job);
            m.goal = m.backing;
            m.reached = false;
        }
        // Backing out, nothing else is asked of it until it is out.
        if (m.backing) {
            const st = statusOf(sensorsNow, v.unit);
            if (!(st?.task === m.backing && st.state === 'done'))
                return 'wait';
            m.backing = null;
            m.goal = null;
            traffic.unsweep(v.unit);
            traffic.moved(v.unit, s.ref);
        }
        // Turning off the aisle into a spur, its counterweight swings out over the aisle round the junction: what that
        // sweeps is its from when it nears the junction until it is past it, and while another holds any of it, it stops
        // short of the junction (traffic's sweep). Turning into dock A's spur, a forklift swept its tail over the far lane
        // as another came along it (Factory D, 2026-11-21).
        if (m.entry !== undefined && x.i > m.entry) {
            traffic.unsweep(v.unit);
            m.entry = undefined;
        }
        const e = m.entry === undefined ? x.route.findIndex((n, k) => k >= x.i && k < x.granted && traffic.sweptInto(x.route, k, v.class).length) : -1;
        if (e >= 0 && dist(s.ref, N.nodes.get(x.route[e]).at) < stoppingDistance(Math.abs(s.v)) + v.length + 2) {
            // Not the lane behind it: one following stops for it by its field.
            const swept = traffic.sweptInto(x.route, e, v.class).filter(n => !x.route.slice(0, e).includes(n));
            if (traffic.sweep(v.unit, swept)) {
                m.entry = e;
                ceded(t, v, 'turns in');
                if (m.entryWait) {
                    m.entryWait = false;
                    m.goal = null;
                }
            } else {
                if (!m.entryWait) {
                    const other = swept.map(n => traffic.holder.get(`n:${n}`)).find(h => h && h !== v.unit) ?? null;
                    event({ kind: 'vehicle-waits', at: round(t), units: [v.unit, ...(other ? [other] : [])], why: `${other ?? 'another'} is where it swings turning in`, task: job.task.id });
                    // Its way to the junction, the junction itself short by half a metre: it stops straight, before it turns.
                    const pts = x.route.slice(x.i + 1, e + 1).map(n => N.nodes.get(n).at), last = pts.at(-1), prev = pts.length > 1 ? pts.at(-2) : s.ref;
                    const d = last && [last[0] - prev[0], last[1] - prev[1]], l = d ? Math.hypot(...d) : 0;
                    if (l > 0.5)
                        pts[pts.length - 1] = [r3(last[0] - d[0] / l * 0.5), r3(last[1] - d[1] / l * 0.5)];
                    m.goal = pts.length && l > 0.5 ? goal(v.unit, { do: 'drive', route: pts, speed: MOVER_CLASSES[v.class].speed }, job) : goal(v.unit, { do: 'stop' }, job);
                    m.reached = false;
                }
                m.entryWait = true;
                return 'wait';
            }
        }
        if (!m.goal && x.granted > x.i) {
            const pts = x.route.slice(x.i + 1, x.granted + 1).map(n => N.nodes.get(n).at);
            // Its way stops short of a node another holds: it stops with its front (its forks' tips) at the last node it
            // holds, not its reference point, so nothing of it reaches into what the other holds (a truck backing round
            // out of a spur sweeps the nodes round the junction it comes out on).
            const nextHolder = x.granted + 1 < x.route.length ? traffic.holder.get(`n:${x.route[x.granted + 1]}`) : null;
            if (nextHolder && nextHolder !== v.unit) {
                const last = pts.at(-1), prev = pts.length > 1 ? pts.at(-2) : s.ref, d = [last[0] - prev[0], last[1] - prev[1]], l = Math.hypot(...d);
                const back = Math.min(frontOf(v), Math.max(0, l - 0.05));
                if (l > 0 && back > 0)
                    pts[pts.length - 1] = [r3(last[0] - d[0] / l * back), r3(last[1] - d[1] / l * back)];
            }
            // The speed limit of what it holds, and of the zones it drives through.
            let speed = MOVER_CLASSES[v.class].speed;
            for (let i = x.i; i < x.granted; i++) {
                const a = N.nodes.get(x.route[i]).at, b = N.nodes.get(x.route[i + 1]).at, lane = N.lanes.get(laneKey(x.route[i], x.route[i + 1]));
                speed = Math.min(speed, lane.speed ?? Infinity);
                for (const z of N.zones)
                    if (z.kind === 'speed' && (insideZ(a, z) || insideZ(b, z)))
                        speed = Math.min(speed, z.speed);
            }
            m.goal = goal(v.unit, { do: 'drive', route: pts, speed, ...(x.reverse ? { reverse: true } : {}) }, job);
            m.reached = false;
        }
        const st = statusOf(sensorsNow, v.unit);
        if (st?.task === job.token && st.state === 'done')
            m.reached = true;
        if (st?.task === job.token && st.state === 'done' && !traffic.arrived(v.unit) && m.doneFor !== job.token) {
            // It stopped where its goal ended: the rest of what it holds is its next goal, or the rest waits for a grant.
            m.doneFor = job.token;
            if (x.granted > x.i || traffic.grant(v.unit, t))
                m.goal = null;
        }
        return 'wait';
    }
    let sensorsNow = [];
    const insideZ = (p, z) => { let c = false; for (let i = 0, j = z.area.length - 1; i < z.area.length; j = i++) { const [xi, yi] = z.area[i], [xj, yj] = z.area[j]; if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) c = !c; } return c; };
    /** A person on its way: walk goals from crossing to crossing, each crossing taken when its rule lets it. */
    function moveWalker(t, frame, w) {
        const job = w.job, m = job.moving, here = personState(frame, w.unit), x = traffic.mover(w.unit);
        traffic.moved(w.unit, here.p);
        const route = x.route;
        // Asked to step aside (a deadlock with a vehicle, factory-traffic.js): a metre off the vehicle's way, to the side
        // it stands on; then on with its walk.
        if (x.aside) {
            if (!m.aside) {
                const v = x.aside.from.map(u => vehicleState(frame, u)).sort((a, b) => dist(a.p, here.p) - dist(b.p, here.p))[0];
                let to = here.p;
                if (v) {
                    const n = [-Math.sin(v.yaw), Math.cos(v.yaw)], side = Math.sign((here.p[0] - v.p[0]) * n[0] + (here.p[1] - v.p[1]) * n[1]) || 1;
                    to = [r3(here.p[0] + n[0] * side * 1.0), r3(here.p[1] + n[1] * side * 1.0)];
                }
                m.aside = { token: goal(w.unit, { do: 'step', to }, job), at: t };
                event({ kind: 'step-aside', at: round(t), units: [w.unit, ...x.aside.from], to });
                return 'wait';
            }
            const st = statusOf(sensorsNow, w.unit);
            if ((st?.task === m.aside.token && st.state !== undefined) || t - m.aside.at > 6) {
                x.aside = null;
                m.aside = null;
                m.sent = null;
                m.stopAt = undefined;
            }
            return 'wait';
        }
        if (m.crossing) {
            const c = N.nodes.get(m.crossing).at;
            // Past the crossing by more than a metre: it is free again.
            if (dist(here.p, c) > 1.2 && route.indexOf(m.crossing) < x.i) {
                traffic.leaveCrossing(w.unit, m.crossing);
                m.crossing = null;
            }
        }
        if (m.sent === null || m.stopAt === undefined) {
            // The stretch it may walk now: up to the next crossing (which it waits at), or to the end.
            const from = x.i, next = route.findIndex((n, k) => k > from && N.nodes.get(n).kind === 'crossing' && n !== m.passed);
            let upto = next < 0 ? route.length - 1 : next - 1;
            if (next >= 0 && next === from + 1 && traffic.wantCrossing(w.unit, route[next])) {
                // At it, and it may cross: through to the node after it.
                m.crossing = route[next];
                m.passed = route[next];
                upto = Math.min(route.length - 1, next + 1);
            }
            else if (next >= 0 && next === from + 1) {
                m.waitSince ??= t;
                return 'wait';
            }
            m.waitSince = null;
            if (upto <= from) {
                // At the stand point already: the last metre to it.
                m.stopAt = from;
            }
            else {
                const pts = route.slice(from + 1, upto + 1).map(n => N.nodes.get(n).at);
                m.sent = goal(w.unit, { do: 'walk', route: pts }, job);
                m.stopAt = upto;
            }
        }
        const s = statusOf(sensorsNow, w.unit);
        // Near its last node for 4 s (its steps there may not settle within the walk's 15 cm), it is there.
        const near = m.stopAt === route.length - 1 && dist(here.p, N.nodes.get(route[route.length - 1]).at) < 0.4;
        m.nearSince = near ? m.nearSince ?? t : null;
        const there = near && t - m.nearSince > 4;
        if ((s?.task === job.token && s.state === 'done') || m.sent === null || there) {
            if (m.stopAt >= route.length - 1 || there) {
                job.moving = null;
                job.token = null;
                if (m.crossing)
                    traffic.leaveCrossing(w.unit, m.crossing);
                return 'done';
            }
            // Reached the node before a crossing (or crossed): plan the next stretch.
            while (x.i < m.stopAt)
                traffic.moved(w.unit, N.nodes.get(route[++x.i]).at);
            m.sent = null;
            m.stopAt = undefined;
        }
        return 'wait';
    }

    // ── dispatch ─────────────────────────────────────────────────────────────────────────────────────────────────
    const who = kind => FLOOR_TASKS[kind].by;
    /** Whether the people's walks join node `a` to node `b` (each pair once). */
    const walks = new Map();
    function walkable(a, b) {
        const k = `${a}|${b}`;
        if (!walks.has(k)) {
            const seen = new Set([a]), todo = [a];
            while (todo.length && !seen.has(b))
                for (const e of N.out(todo.pop(), false))
                    if (!seen.has(e.to)) {
                        seen.add(e.to);
                        todo.push(e.to);
                    }
            walks.set(k, seen.has(b));
        }
        return walks.get(k);
    }
    function assign(t, frame) {
        queue.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.ready - b.ready);
        for (const task of [...queue]) {
            if (!due(task, t))
                continue;
            const by = who(task.kind);
            let mover = null;
            if (by === 'amr')
                continue; // the fleet's
            if (by === 'robot') {
                const r = robots.get(task.unit);
                if (r && !r.job) {
                    queue.splice(queue.indexOf(task), 1);
                    startJob(t, r, task, [{ goal: { do: 'program', program: task.program } }], false);
                }
                continue;
            }
            if (MOVER_CLASSES[by]?.vehicle) {
                // A forklift with its driver on duty, nearest the task's first place.
                // (A spot-trailer task has a place to go to and none it comes from.)
                const from = places.get(task.from) ?? places.get(task.to), to = places.get(task.to);
                // A dead end another vehicle is bound for or stands in waits: one vehicle works a trailer or a spot.
                // A free vehicle of the task's class that stands in the dead end (a reach truck at home on its rack's spur)
                // does not keep the task from itself: it is the one that takes it.
                const own = node => { const v = vehicles.get(traffic.claimOf(node)); return v && !v.job && v.class === by && v.at === node ? v : null; };
                const taken = node => (traffic.claimOf(node) && !own(node)) || [...vehicles.values()].some(v => v.job && [v.job.task.from, v.job.task.to].some(p => places.get(p)?.node === node));
                if ([from, to].some(pl => (N.deadEnd(pl.node) && taken(pl.node)) || spurWorker(pl.node, null)))
                    continue;
                let best = null;
                const inSpur = [from, to].map(pl => N.deadEnd(pl.node) ? own(pl.node) : null).find(Boolean);
                for (const v of vehicles.values()) {
                    if (inSpur && v !== inSpur)
                        continue;
                    // A vehicle with a driver works while its driver is on duty and aboard; one with none (an automated
                    // vehicle) whenever it is free.
                    if (v.class !== by || v.job || v.tipped || (v.driver && (workers.get(v.driver).on !== 'on' || !seated(v.driver))))
                        continue;
                    const d = dist(N.nodes.get(v.at).at, N.nodes.get(from.node).at);
                    if (!best || d < best.d)
                        best = { v, d };
                }
                mover = best?.v ?? null;
                if (mover)
                    startJob(t, mover, task, plan(task, mover), true);
            }
            else {
                let best = null;
                for (const w of workers.values()) {
                    if ((w.job && w.job.task.kind !== 'make-way') || w.on !== 'on' || w.vehicle || !takes(w, task.kind === 'patrol' ? 'patrol' : taskRole(task.kind)))
                        continue;
                    // A pallet jack's task is its own handler's (the person its policy names as its driver).
                    if (task.kind === 'jack-pallet' && vehicleCtl.get(task.jack)?.driver !== w.unit)
                        continue;
                    const p = personState(frame, w.unit), first = places.get(task.kind === 'jack-pallet' ? null : task.from ?? task.at ?? task.route?.[0]);
                    // One whose walks do not reach the task's first place is not asked (a loader at the shipping lanes
                    // was given an AMR's load at a pick face, and failed it at once with no way there).
                    if (first && !walkable(nearestNode(N, p.p, { vehicle: false }), first.node))
                        continue;
                    const d = first ? dist(p.p, N.nodes.get(first.node).at) : 0;
                    if (!best || d < best.d)
                        best = { w, d };
                }
                mover = best?.w ?? null;
                if (mover)
                    startJob(t, mover, task, plan(task, mover), false);
            }
            if (mover)
                queue.splice(queue.indexOf(task), 1);
        }
    }
    const taskRole = kind => ({ 'jack-pallet': 'move-pallet', 'move-pallet': 'put-away', 'unload-truck': 'unload-truck', 'load-truck': 'load-truck', pick: 'pick', pack: 'pack', replenish: 'replenish', inspect: 'inspect', maintain: 'maintain', operate: 'operate', assemble: 'assemble', patrol: 'patrol' })[kind] ?? kind;
    function startJob(t, mover, task, steps, isVehicle) {
        mover.job = { task, steps, i: 0, token: null, started: t, moving: null, vehicle: isVehicle };
        if (task.kind === 'make-way')
            return;
        counts.tasks++;
        event({ kind: 'assign', at: round(t), units: [mover.unit, ...(isVehicle && mover.driver ? [mover.driver] : [])], task: task.id, what: task.kind });
    }
    /** A task failed for good: every task that comes after it (and after those) is dropped, and says so. */
    function dropAfter(t, id) {
        lost.add(id);
        for (const task of [...queue])
            if (queue.includes(task) && (task.after ?? []).some(x => lost.has(x))) {
                queue.splice(queue.indexOf(task), 1);
                event({ kind: 'task-dropped', at: round(t), task: task.id, what: task.kind, why: `${id} failed` });
                dropAfter(t, task.id);
            }
    }
    function endJob(t, mover, ok, why) {
        const job = mover.job;
        if (!job)
            return;
        const quiet = job.task.kind === 'make-way';
        if (!quiet) {
            (ok ? done : failed).push({ task: job.task.id, kind: job.task.kind, by: mover.unit, started: round(job.started), ended: round(t) });
            counts[ok ? 'done' : 'failed']++;
            event({ kind: ok ? 'task-done' : 'task-failed', at: round(t), units: [mover.unit], task: job.task.id, what: job.task.kind, seconds: round(t - job.started), ...(why ? { why } : {}) });
        }
        // A failed task of the floor's own list is tried once more, ten seconds on (a break or a charge is the floor's
        // own doing again when it is due; a move of the operations model is the model's to ask again).
        if (ok)
            doneIds.add(job.task.id);
        if (!quiet && !ok && (job.task.tries ?? 0) < 1 && FLOOR_TASKS[job.task.kind] && job.task.kind !== 'patrol' && !job.task.ops)
            queue.push({ ...job.task, tries: (job.task.tries ?? 0) + 1, ready: t + 10 });
        else if (!quiet && !ok)
            dropAfter(t, job.task.id);
        if (traffic.m.has(mover.unit))
            traffic.stop(mover.unit);
        // A vehicle whose task failed stands: its last goal is given up with it (a MiR whose stalled delivery failed went
        // on driving that goal's wheels with its cart latched, and pushed its cart into an AMR parked beside it, 100 s on).
        if (!ok && vehicles.has(mover.unit))
            goal(mover.unit, { do: 'stop' }, null);
        mover.job = null;
        mover.idleSince = t;
        if (job.task.kind === 'move-cart' || job.task.kind === 'charge')
            fleet.finish(mover.unit, t);
    }
    function advance(t, frame, sensors, mover, isVehicle) {
        for (let guard = 0; guard < 8 && mover.job; guard++) {
            const r = runStep(t, frame, sensors, mover, isVehicle);
            if (r === 'wait')
                return;
            if (r === 'failed')
                return endJob(t, mover, false, mover.job.why ?? `step ${mover.job.i + 1} failed`);
            if (r === 'end')
                return endJob(t, mover, true);
            mover.job.i++;
            mover.job.token = null;
            mover.job.sent = null;
            mover.job.best = undefined;
            mover.job.bestAt = undefined;
        }
    }

    return {
        act({ t, frame, sensors = [] }) {
            commands.length = 0;
            sensorsNow = sensors;
            // The carts an AMR moves stand braked where they are set down (a hold of the ground on them), until one
            // latches them: on free castors a packer's hands reaching for the tote on one pushed it 1.5 m off its spot.
            // (Once they have settled on their castors, a second in.)
            if (!braked && t >= 1) {
                braked = new Map();
                for (const id of cartIds)
                    if (![...vehicles.values()].some(v => v.job?.steps?.some(st => st.latch === id)))
                        brake(frame, id, true);
            }
            const dt = Math.max(0, t - lastT);
            lastT = t;
            // Duty: shifts and breaks. A worker going on break finishes the step it is in, then goes to rest.
            for (const w of workers.values()) {
                const d = dutyAt(w, shifts, clock0, t), was = w.on;
                w.on = d.state;
                if (was !== w.on) {
                    event({ kind: 'duty', at: round(t), units: [w.unit], state: w.on, ...(d.until ? { until: round(d.until) } : {}) });
                    if (w.on === 'break')
                        counts.breaks++;
                }
                // Off to its break one at a time, 4 s apart (a whole group left at once and met at the break area's
                // hub), to a rest place of its own when the floor declares several (each a spot reached from its own
                // walkway node, off the hub), else to a spot round its one rest place.
                const rests = [...places.values()].filter(p => p.kind === 'rest');
                if (w.on !== 'on' && !w.job && (!w.vehicle || !seated(w.unit)) && w.resting !== true && t - (S.lastBreakAt ?? -Infinity) >= BREAK_GAP_S && rests.length > 1) {
                    const spot = freeRest(w);
                    if (spot) {
                        S.lastBreakAt = t;
                        w.restPlace = spot.id;
                        startJob(t, w, { id: `${w.unit}-break-${counts.breaks}`, kind: 'break' }, [{ walk: spot.node }, { restAt: spot.id }, { goal: { do: 'idle', activity: 'still', seconds: 30 } }], false);
                        w.resting = true;
                    }
                }
                if (w.on !== 'on' && !w.job && (!w.vehicle || !seated(w.unit)) && w.resting !== true && t - (S.lastBreakAt ?? -Infinity) >= BREAK_GAP_S && rests.length === 1) {
                    S.lastBreakAt = t;
                    const rest = rests[0];
                    if (rest) {
                        // Its own spot of the break area: round the rest place, 1.8 m out, a place no other resting person has.
                        const taken = new Set([...workers.values()].filter(o => o !== w && o.restSpot !== undefined && o.resting).map(o => o.restSpot));
                        let k = 0;
                        while (taken.has(k))
                            k++;
                        w.restSpot = k;
                        const a = (rest.facing ?? 0) + Math.PI + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.6, spot = [r3(rest.at[0] + 1.8 * Math.cos(a)), r3(rest.at[1] + 1.8 * Math.sin(a))];
                        startJob(t, w, { id: `${w.unit}-break-${counts.breaks}`, kind: 'break' }, [{ walk: rest.node }, { goal: { do: 'walk', route: [spot], speed: 0.8 } }, { goal: { do: 'idle', activity: 'still', seconds: 30 } }], false);
                        w.resting = true;
                    }
                }
                if (w.on === 'on') {
                    w.resting = false;
                    w.restPlace = undefined;
                    w.badRest = undefined;
                }
            }
            // Trucks at their docks, on their schedule: their pallets to unload.
            for (const tr of spec.trucks ?? []) {
                const arrive = tr.arrive !== undefined ? timeOf(tr.arrive) : 0;
                // A trailer a yard tractor spots is at its dock when that task is done (`after`).
                if (t >= arrive && (tr.after ?? []).every(id => doneIds.has(id)) && !S.trucksIn.has(tr.id)) {
                    S.trucksIn.add(tr.id);
                    event({ kind: 'truck', at: round(t), units: [], truck: tr.id, pallets: tr.pallets.length });
                    tr.pallets.forEach((b, i) => queue.push({ id: `${tr.id}-${b}`, kind: 'unload-truck', pallet: b, from: tr.from[i], to: tr.to[i], ready: t, tries: 0 }));
                }
            }
            for (const j of spec.jobs ?? [])
                if (t >= S.jobsNext.get(j.id)) {
                    S.jobsNext.set(j.id, S.jobsNext.get(j.id) + j.every_s);
                    const { every_s, start, ...task } = j;
                    const id = `${j.id}-${Math.round(t)}`;
                    if (FLOOR_TASKS[j.kind].by === 'amr')
                        fleet.add({ ...task, id, stations: [places.get(j.from).node, places.get(j.to).node] }, t);
                    else
                        queue.push({ ...task, id, ready: t, tries: 0 });
                }
            for (const task of [...queue])
                if (FLOOR_TASKS[task.kind]?.by === 'amr' && due(task, t)) {
                    queue.splice(queue.indexOf(task), 1);
                    fleet.add({ ...task, stations: [places.get(task.from).node, places.get(task.to).node] }, t);
                }
            // The fleet: battery from the frames, jobs and chargers.
            for (const v of amrs) {
                const s = vehicleState(frame, v.unit), r = fleet.r.get(v.unit);
                fleet.tick(v.unit, s.ref, dt);
                if (r.charging && !r.charging.docked && !v.job && v.at === r.charging.node)
                    fleet.docked(v.unit);
            }
            // A cart job waits while a cart (or anything loose) stands where it would put its own, or another vehicle is
            // bound for either end.
            const clear = (pl, own) => { const u = [Math.cos(pl.facing ?? 0), Math.sin(pl.facing ?? 0)]; return !loose.some(b => { if (b.id === own) return false; const dx = frame[b.at] - pl.at[0], dy = frame[b.at + 1] - pl.at[1], along = dx * u[0] + dy * u[1]; return along > 0 && along < 2.2 && Math.abs(-dx * u[1] + dy * u[0]) < 0.7 && Math.abs(frame[b.at + 2] - 0.5) < 1.5; }); };
            const jobReady = job => { const A = places.get(job.from), B = places.get(job.to); return A && B && clear(B, job.cart) && ![A, B].some(pl => N.deadEnd(pl.node) && (traffic.claimOf(pl.node) || [...vehicles.values()].some(v => v.job && [v.job.task.from, v.job.task.to].some(p => places.get(p)?.node === pl.node)))); };
            for (const d of fleet.decide(t, id => vehicles.get(id).job ? null : vehicles.get(id).at, jobReady)) {
                const v = vehicles.get(d.robot);
                if (d.job) {
                    startJob(t, v, { ...d.job, kind: d.job.kind ?? 'move-cart' }, plan(d.job, v), true);
                    event({ kind: 'fleet-assign', at: round(t), units: [v.unit], task: d.job.id, soc: round(fleet.r.get(v.unit).soc) });
                }
                else if (d.charge) {
                    const pl = chargerPlace(d.charge);
                    startJob(t, v, { id: `${v.unit}-charge-${t.toFixed(0)}`, kind: 'charge' }, [{ drive: d.charge }, ...(pl ? [{ goal: { do: 'dock', at: approach(pl), heading: pl.facing ?? 0 } }] : [])], true);
                    event({ kind: 'charge', at: round(t), units: [v.unit], charger: d.charge, soc: round(fleet.r.get(v.unit).soc) });
                }
                else if (d.unplug)
                    event({ kind: 'unplug', at: round(t), units: [v.unit], charger: d.unplug, soc: round(fleet.r.get(v.unit).soc) });
            }
            // A finished charge job leaves the robot docked: it charges until the fleet unplugs it.
            for (const v of amrs) {
                const r = fleet.r.get(v.unit);
                if (r.charging && !v.job && v.at === r.charging.node)
                    fleet.docked(v.unit);
            }
            // The operations model's moves of its physical members: each a task of the floor, for that member.
            for (const r of sensors)
                if (r.channel === 'ops' && !opsSeen.has(`${r.values.system}/${r.values.task}`) && (vehicles.has(r.robot) || workers.has(r.robot) || robots.has(r.robot))) {
                    opsSeen.add(`${r.values.system}/${r.values.task}`);
                    const id = `${r.values.system}/${r.values.task}`;
                    // A move with no place free for a load now (a station's every stop bound) is asked again while it is
                    // open, and said once: made a job with no steps, it was done at once, and the plant had the case at the
                    // station with no AMR to bring it.
                    const later = () => { opsSeen.delete(id); };
                    if (robots.has(r.robot)) {
                        const job = robotMove(t, frame, r.robot, r.values);
                        if (job)
                            (robots.get(r.robot).opsQueue ??= []).push(job);
                        else if (noPlaceSaid.has(id))
                            later();
                        continue;
                    }
                    const mover = vehicles.get(r.robot) ?? workers.get(r.robot), isVehicle = vehicles.has(r.robot), deck = isVehicle && mover.deck !== undefined;
                    const steps = [];
                    for (const b of r.values.bodies.filter(Boolean)) {
                        // a location whose handover presents (a station's stop) is where the load stays, on the deck
                        const from = placeOf(frame, r.values.from, b, true), to = placeOf(frame, r.values.to, b, false, steps) ?? (deck ? presentOf(r.values.to, steps) : null);
                        // A vehicle with a deck carries the load on it: it docks at the handover place of each location
                        // nearest the load, and a material handler puts it on and takes it off (`carry-load`).
                        const A = deck && from && handoverOf(from), B = deck && to && handoverOf(to);
                        if (!from || !to || (deck && (!A || !B))) {
                            if (!noPlaceSaid.has(id))
                                event({ kind: 'no-place', at: round(t), units: [r.robot], task: r.values.task, location: !from || (deck && !A) ? r.values.from : r.values.to, ...(deck && from && to ? { what: 'handover' } : {}) });
                            noPlaceSaid.add(id);
                            steps.length = 0;
                            steps.noPlace = true;
                            break;
                        }
                        // A small part of the plant (a board, an actuator) is taken in one hand: two hands do not close on it.
                        // What is larger (a parcel, a tote) takes two: in one hand a loader's palm stopped 6 cm short of a
                        // parcel's side, at its fullest lean (Factory D).
                        steps.push(...(deck ? plan({ id, kind: 'carry-load', load: b, from: A.id, to: B.id, source: from.id, dest: to.id }, mover) : isVehicle ? carrySteps(mover, b, from.id, to.id) : handSteps(from.id, to.id, b, 0, oneHanded(b) ? 'right' : null)));
                    }
                    if (steps.noPlace) {
                        later();
                        continue;
                    }
                    const task = { id, kind: isVehicle ? (deck ? 'carry-load' : mover.class === 'amr' ? 'move-cart' : 'move-pallet') : 'pick', ops: r.values };
                    (mover.opsQueue ??= []).push({ task, steps });
                }
            // A vehicle with a driver starts a move only with its driver in its seat (as the floor's own tasks do); a robot
            // runs one program at a time.
            for (const m of [...vehicles.values(), ...workers.values(), ...robots.values()])
                if (!m.job && !m.tipped && m.opsQueue?.length && (m.on === undefined || m.on === 'on') && (!m.driver || seated(m.driver))) {
                    // A vehicle's move whose first way is into a spur another works waits in its queue, so the vehicle is
                    // idle and goes home out of the way: started, it waited where it stood (at a staging lane's mouth,
                    // its counterweight over the aisle) and held the truck working the trailer, which held it.
                    const first = m.opsQueue[0].steps.find(st => st.drive !== undefined)?.drive;
                    if (vehicles.has(m.unit) && first !== undefined && spurWorker(first, m.unit))
                        continue;
                    const { task, steps } = m.opsQueue.shift();
                    startJob(t, m, task, steps, vehicles.has(m.unit));
                }
            // An AMR with nothing to do that stands anywhere but a waiting place or a charger goes to the nearest free one
            // (a cart spot is the next job's, the ring is everyone's).
            for (const v of amrs) {
                const r = fleet.r.get(v.unit), here = N.nodes.get(v.at);
                if (v.job || r.job || r.charging || ['wait', 'charger'].includes(here?.kind))
                    continue;
                v.idleSince ??= t;
                if (t - v.idleSince < 3)
                    continue;
                const free = [...N.nodes.values()].filter(n => n.kind === 'wait' && !traffic.claimOf(n.id, v.unit)).sort((a, b) => dist(a.at, here.at) - dist(b.at, here.at))[0];
                if (free)
                    startJob(t, v, { id: `${v.unit}-park-${Math.round(t)}`, kind: 'park' }, [{ drive: free.id }], true);
            }
            // A person with nothing to do for 5 s walks back to its home (a walkway node of its work), when no one stands
            // there: one left standing where its task ended stood on a walkway, and people walking by brushed it. The walk
            // is no task, and a task takes it over.
            for (const w of workers.values()) {
                if (w.job || w.vehicle || w.on !== 'on' || w.home === undefined)
                    continue;
                // A home that is a place is its stand point (`at`), off the walkways: one at a walkway's hub stood where
                // others walk, and they brushed it (the hall's operator at in-2, 48 s).
                const home = places.get(w.home)?.at?.slice(0, 2) ?? N.nodes.get(w.home)?.at, p = personState(frame, w.unit).p;
                w.idleSince ??= t;
                if (!home || t - w.idleSince < 5 || dist(p, home) < 1.5 || [...workers.values()].some(o => o !== w && dist(personState(frame, o.unit).p, home) < 1.0))
                    continue;
                startJob(t, w, { id: `${w.unit}-home-${Math.round(t)}`, kind: 'make-way' }, [{ goal: { do: 'walk', route: [home], speed: 0.8 } }], false);
            }
            assign(t, frame);
            // A truck with nothing to do that stands in a spur (a trailer, a staging lane) drives home, out of the next one's
            // way; one with a driver drives home from anywhere (left on a pallet spur's node, a forklift's tail stood in the
            // aisle, and its driver got off there for a break). Tasks are given first.
            for (const v of vehicles.values()) {
                if (v.job || v.tipped || amrs.includes(v) || v.at === v.home || (!spurOf(v.at) && !v.driver) || (spurOf(v.home)?.has(v.at) && !N.deadEnd(v.home)) || (v.driver && !seated(v.driver)) || traffic.claimOf(v.home, v.unit))
                    continue;
                v.idleSince ??= t;
                if (t - v.idleSince >= 3)
                    startJob(t, v, { id: `${v.unit}-home-${Math.round(t)}`, kind: 'park' }, [{ drive: v.home }], true);
            }
            // A vehicle that is not on a drive (docking at a stop, standing at it, parked) gives back what it holds behind
            // it as it comes clear of it, as it does on a drive: docked 0.5 m on from its spur's end node, an AMR at a pick
            // face kept the loop's node at the spur's mouth for as long as it stood there, and the loop stood shut behind it.
            for (const v of vehicles.values())
                if (!v.job?.moving)
                    traffic.moved(v.unit, vehicleState(frame, v.unit).ref);
            for (const v of vehicles.values())
                if (v.job)
                    advance(t, frame, sensors, v, true);
            for (const w of workers.values())
                if (w.job)
                    advance(t, frame, sensors, w, false);
            for (const r of robots.values())
                if (r.job)
                    advance(t, frame, sensors, r, false);
            // Traffic: deadlocks and long waits, resolved.
            // Who is stopped on the floor by whom (the wait-for graph's edges that are not grants): a vehicle by what its
            // field says stopped it, a person walking with a job that has stood 2 s with a vehicle within 2.5 m.
            for (const v of vehicles.values()) {
                const st = statusOf(sensors, v.unit);
                // A vehicle that tipped over is a safety event, counted as a person's fall is, and its job fails.
                if (st?.state === 'tipped' && !v.tipped) {
                    v.tipped = true;
                    counts.tipped++;
                    event({ kind: 'tipped', at: round(t), units: [v.unit, ...(st.by ? [st.by] : [])], roll: st.roll, pitch: st.pitch, why: st.why, ...(v.job ? { task: v.job.task.id } : {}) });
                    if (v.job)
                        endJob(t, v, false, st.why);
                }
                // One that waits to back out onto a lane another vehicle stands on waits for that vehicle.
                const by = v.job && st?.state === 'blocked' ? st.by ?? null : v.job?.moving?.backWait ?? null;
                // A driver in its seat is its vehicle.
                traffic.blockedBy(v.unit, workers.get(by)?.vehicle ?? by, t);
            }
            for (const w of workers.values()) {
                if (!w.job?.moving || w.vehicle) {
                    traffic.blockedBy(w.unit, null, t);
                    w.stillSince = null;
                    continue;
                }
                const ps = personState(frame, w.unit);
                w.stillSince = ps.v < 0.05 ? w.stillSince ?? t : null;
                const near = w.stillSince !== null && t - w.stillSince > 2 ? [...vehicles.values()].map(v => ({ u: v.unit, d: dist(vehicleState(frame, v.unit).p, ps.p) })).filter(x => x.d < 2.5).sort((a, b) => a.d - b.d)[0] : null;
                traffic.blockedBy(w.unit, near?.u ?? null, t);
            }
            for (const e of traffic.resolve(t)) {
                event(e);
                // A vehicle that gave way drives what it holds now: its goal is asked again.
                if (['deadlock', 'long-wait'].includes(e.kind) && e.how !== 'none' && vehicles.get(e.resolved_by)?.job?.moving)
                    vehicles.get(e.resolved_by).job.moving.goal = null;
                // A vehicle asked to clear the way: one with no job goes to the nearest free place of its kind (a waiting
                // place or a charger for an AMR, a parking bay for a forklift) that is not on the asker's route.
                if (e.kind === 'clear')
                    for (const u of e.units) {
                        // One with no job, or one whose job waits for a spur another works (it stands still): it goes to
                        // the nearest free waiting place, else home, off the asker's route.
                        const v = vehicles.get(u);
                        if (!v || (v.job && !(v.job.spurWait && !v.job.moving)))
                            continue;
                        const kinds = v.class === 'amr' ? ['wait', 'charger'] : ['park', 'wait'], here = N.nodes.get(v.at)?.at ?? vehicleState(frame, u).p;
                        const free = n => n.id !== v.at && !e.route.includes(n.id) && !traffic.claimOf(n.id, u) && !traffic.holder.has(`n:${n.id}`) && planRoute(N, v.class, v.at, n.id);
                        const to = [...N.nodes.values()].filter(n => kinds.includes(n.kind) && free(n)).sort((a, b) => dist(a.at, here) - dist(b.at, here))[0] ?? (N.nodes.has(v.home) && free(N.nodes.get(v.home)) ? N.nodes.get(v.home) : null);
                        if (to && v.job) {
                            v.job.steps.splice(v.job.i, 0, { drive: to.id });
                            v.job.spurWait = undefined;
                            event({ kind: 'make-way', at: round(t), units: [u, e.for], to: to.id, task: v.job.task.id });
                        }
                        else if (to)
                            startJob(t, v, { id: `${u}-clear-${Math.round(t)}`, kind: 'park' }, [{ drive: to.id }], true);
                    }
            }
            // Safety: every vehicle against every person.
            // A seated driver is in its cab: its vehicle is what meets others, not the driver.
            const people = [...workers.values()].filter(w => !w.vehicle || !seated(w.unit)).map(w => ({ id: w.unit, p: personState(frame, w.unit).p, ppe: w.ppe }));
            const vs = [...vehicles.values()].map(v => {
                const s = vehicleState(frame, v.unit), c = vehicleCtl.get(v.unit), lift = c?.lift ? frame[(layout.joints ?? []).find(j => j.id === bodyId(v.unit, c.lift.joint))?.at] : 0;
                // Its footprint's middle is `footprint.ahead` of its chassis body along its heading (a forklift's forks reach
                // far ahead of its centre of mass).
                const f = v.footprint ?? {}, ahead = f.ahead ?? 0, p = [s.p[0] + Math.cos(s.yaw) * ahead, s.p[1] + Math.sin(s.yaw) * ahead];
                return { id: v.unit, cls: v.class, p, yaw: s.yaw, v: s.v, length: f.length ?? v.length, width: f.width ?? v.width, forks: v.class === 'amr' ? 0 : lift, working: !!v.job && !(Math.abs(s.v) < 0.05 && (v.job.steps[v.job.i]?.until || v.job.yieldTo)), docking: v.job?.steps[v.job.i]?.goal?.do === 'dock', limit: MOVER_CLASSES[v.class].speed, riders: v.driver ? [v.driver] : [] };
            });
            for (const e of safety.observe(t, { people, vehicles: vs }))
                event(e);
            // Throughput every minute.
            if (t - S.lastThroughput >= 60) {
                S.lastThroughput = t;
                event({ kind: 'throughput', at: round(t), units: [], ...throughput(t) });
            }
            const busy = [...vehicles.values(), ...workers.values()].filter(m => m.job).length;
            return { commands: [...commands], predict: {}, phase: `${busy} busy, ${queue.length + fleet.queue.length} waiting` };
        },
        report: () => ({
            // Each mover's job now: its task, the step it is at, and what it waits for.
            movers: Object.fromEntries([...vehicles.values(), ...workers.values()].map(m => { const x = traffic.m.get(m.unit), st = m.job?.steps[m.job.i]; return [m.unit, m.job ? { task: m.job.task.id, step: m.job.i, doing: st ? Object.keys(st)[0] + (st.goal ? `:${st.goal.do}` : '') : 'end', waits: x?.want ? traffic.waitsFor(m.unit) : [], ...(x?.want?.busy?.length ? { busy: x.want.busy } : {}), ...(m.job.says ? { says: { state: m.job.says.state, why: m.job.says.why, since: m.job.says.since } } : {}) } : null]; })),
            counts: { ...counts }, done: [...done], failed: [...failed], events: [...events], traffic: { ...traffic.stats, stop_yields: yieldWaits.length, stop_yield_s_max: yieldWaits.length ? Math.max(...yieldWaits) : 0 }, safety: { ...safety.counts, closest_m: round(safety.closest), closest_moving_m: round(safety.closestMoving) }, fleet: { ...fleet.stats, soc: Object.fromEntries([...fleet.r].map(([id, r]) => [id, round(r.soc)])) }, throughput: throughput(lastT) }),
    };
    function throughput(t) {
        const h = Math.max(t, 1) / 3600;
        return { pallets: counts.pallets, totes: counts.totes, carts: counts.carts, inspections: counts.inspections, done: counts.done, per_hour: { pallets: round(counts.pallets / h), totes: round(counts.totes / h), carts: round(counts.carts / h), tasks: round(counts.done / h) } };
    }
}
export { ROLES, FLEET_DEFAULTS };
