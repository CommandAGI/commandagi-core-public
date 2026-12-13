/**
 * The simulation format (docs/formats.md § simulation, docs/worlds-and-runs.md): the physics a design holds (its scene slot), held
 * in its `world.tsx` as `scene` (docs/addresses.md § worlds and runs). There is no separate simulation file. The world
 * says which units exist and where; its scene says what physics those units and the environment obey. `sceneOf(world)`
 * is the scene as the engine reads it: the world's name (and description) with the scene's fields. A run of that world
 * records what happened as one growing `data.bin` (a `frames` stream laid out by `simLayout`) beside the run's commands.
 *
 * ONE format for all the multiphysics that old commandagi's sim-core and its science studios covered. It has six
 * primitives, coupled through one expression language:
 *
 *   bodies, constraints, forces   rigid and articulated bodies (Rapier, WebAssembly); kinematic bodies may follow a
 *                                 path of equations (choreography); a body may move a unit of its world
 *   contacts                      pairs of body sets with their own friction and restitution, or that never touch,
 *                                 and what a frame records of how they touch (count, normal, slip, point)
 *   robots                        device definitions placed as servo-driven chains (sim-robots.js): what their
 *                                 definition's kinematics and dynamics declare, commanded joint by joint or by the
 *                                 tool point; their links push the bodies, their gripper holds one
 *   grids                         2-D fields: diffusion (heat, concentration; advected by a velocity), reaction-diffusion
 *                                 (Gray-Scott), waves, incompressible fluid (stable fluids), electromagnetics (FDTD, TMz),
 *                                 potential (electrostatics, steady current, a plate's steady heat; by relaxation)
 *   particles                     granular (PBD grains), fluid (position-based fluids), cloth, rod, soft (shape matching),
 *                                 molecular (Lennard-Jones and bonds, velocity Verlet), cells (growth, division,
 *                                 adhesion), pyro (burning stars: temperature, lifetime, emitted colour)
 *   systems                       ODEs written as equations; reaction networks (mass action, Arrhenius); spiking
 *                                 neuron populations (Izhikevich); lumped networks (vessels, circuits: R, C, L, valves)
 *   optics                        sequential ray tracing: sources, thin lenses, mirrors, glass, absorbers, detectors; a
 *                                 2-D bench (kind rays) or a 3-D one (kind rays3d, with scattering media)
 *   parameters                    named numbers a dashboard, an agent or a person sets; "$name" in any number
 *   aircraft, air                 device definitions that declare an airframe, flown as 6-DOF rigid bodies with lift,
 *                                 drag and thrust (sim-flight.js) in the scene's air: its wind, temperature and pressure,
 *                                 the solver input a 3D document's environment holds (the Matrix's weather stream writes it)
 *
 * SI units (metres, kilograms, seconds, radians, kelvin), Z up, quaternions [x, y, z, w]. Fixed step: `hz` steps per
 * second. So the file and the commands recorded in its run fully determine a simulation (every random choice comes from
 * a declared `seed`). Pure: no DOM, no files, no engine.
 */
import { ECONOMIC_SYSTEMS, validateEntities, validateEconomy, economyState, entityView } from './sim-entities.js';
import { robotFields } from './sim-robots.js';
import { interlockProblems } from './declared-bounds.js';
import { validatePolicies } from './sim-policies.js';
import { validateSceneAgents } from './sim-agents.js';
import { lookProblems } from './sim-bodies.js';
import { behaviorProblems } from './sim-behavior.js';
import { physiologyProblems, mindProblems, muscleProblems } from './sim-human-state.js';
import { validateSociety, societyState } from './sim-society.js';
import { validateOps, opsState } from './sim-ops.js';
import { deviceKey } from './factory.js';
import { catalogFile, simulatedOnly } from './catalogs.js';
import { clothForceCounts, curveError, stretchPair, MAX_RECORDED_EDGES } from './sim-cloth.js';
import { rodForceCounts, rodLawError, rodNodeCount, ROD_HOLDS } from './sim-rod.js';
import { AIRCRAFT_FIELDS, airProblems, aircraftEntryProblems } from './sim-flight.js';
import { sha256Parts } from './sha256.js';
const finite = x => typeof x === 'number' && Number.isFinite(x);
const ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(finite);
export const SHAPES = Object.freeze(['box', 'sphere', 'capsule', 'cylinder', 'hull', 'hulls', 'mesh', 'heightfield']);
/** The most samples a heightfield holds along one side (a zoom-15 elevation tile is 256). */
export const MAX_HEIGHTFIELD_SIDE = 4097;
/** The most convex pieces a `hulls` shape holds, and the most points over all of them. */
export const MAX_HULL_PIECES = 64, MAX_HULLS_POINTS = 65536;
export const BODY_TYPES = Object.freeze(['dynamic', 'fixed', 'kinematic']);
export const JOINTS = Object.freeze(['fixed', 'revolute', 'prismatic', 'cylindrical', 'screw', 'planar', 'spherical', 'universal', 'spring']);
/** The joints that need an axis. */
const AXIAL = new Set(['revolute', 'prismatic', 'cylindrical', 'screw', 'planar', 'universal']);
export const FORCES = Object.freeze(['drag', 'uniform', 'radial', 'expr']);
export const GRIDS = Object.freeze(['diffusion', 'reaction-diffusion', 'wave', 'fluid', 'em', 'potential']);
export const BOUNDARIES = Object.freeze(['fixed', 'insulated', 'periodic', 'open']);
export const PARTICLES = Object.freeze(['granular', 'fluid', 'cloth', 'rod', 'soft', 'molecular', 'cells', 'pyro']);
export const SYSTEMS = Object.freeze(['ode', 'reactions', 'neurons', 'network', ...ECONOMIC_SYSTEMS, 'society', 'operations']);
export const ELEMENTS = Object.freeze(['lens', 'mirror', 'absorber', 'glass']);
export const WAVEFORMS = Object.freeze(['sine', 'gaussian', 'ricker', 'step']);
export const SALTS = Object.freeze(['none', 'strontium', 'barium', 'copper', 'sodium', 'calcium', 'potassium']);
export const METHODS = Object.freeze(['rk4', 'euler']);
/**
 * The most cells of a grid that the run records frame by frame. A larger grid records every n-th cell along each axis
 * (`record: { every: n }`) or nothing (`record: false`; deterministic replay recomputes it).
 */
export const MAX_RECORDED_CELLS = 4096;
/** The most particles of a set that the run records frame by frame (five numbers each); `record: { every: n }` records every n-th slot. */
export const MAX_RECORDED_PARTICLES = 1024;
/**
 * How a grid or a particle set is recorded: 0 (`record: false`), 1 (`true` or absent: all of it) or n (`{ every: n }`:
 * every n-th cell along each axis, every n-th particle slot). Throws on any other shape.
 */
export function recordEvery(x, where = 'record') {
    if (x === undefined || x === true)
        return 1;
    if (x === false)
        return 0;
    if (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 1 && Number.isInteger(x.every) && x.every >= 1)
        return x.every;
    throw Error(`${where}: record is true, false or { every: n } (n a whole number from 1)`);
}
/**
 * The rows or columns a cloth sheet of `n` particles along one axis records every `every`: 0, every, 2·every … and
 * always the last, so its edges and corners (where pins and hems are) are recorded whatever the rate.
 */
export function latticeLine(n, every) {
    const out = [];
    for (let i = 0; i < n - 1; i += every)
        out.push(i);
    out.push(n - 1);
    return out;
}
/**
 * The particle slots a set records, in frame order, or null when it records every slot (every 1). A cloth sheet
 * (`cloth.n`) recorded `{ every: n }` records a lattice: every n-th particle along each axis, row by row, its last row
 * and column included (`lattice: { cols, rows }`, the sheet's indices along u and v). Any other set records every n-th slot.
 */
export function recordedSlots(p, every) {
    if (every <= 1)
        return null;
    if (p.kind === 'cloth' && p.cloth?.n && !p.cloth.mesh) {
        const [nx, ny] = p.cloth.n, cols = latticeLine(nx, every), rows = latticeLine(ny, every);
        return { slots: rows.flatMap(j => cols.map(i => j * nx + i)), lattice: { cols, rows } };
    }
    return { slots: Array.from({ length: Math.ceil(particleCapacity(p) / every) }, (_, k) => k * every), lattice: null };
}
/** The recorded size of a grid of `size` cells, recorded every `every` cells along each axis. */
export const recordedSize = (size, every) => [Math.ceil(size[0] / every), Math.ceil(size[1] / every)];
/** Numbers a particle contributes to a frame: x, y, z, its scalar (temperature, radius, speed …) and its tag. */
export const PARTICLE_FIELDS = Object.freeze(['x', 'y', 'z', 's', 'tag']);
/** A battery's fields (docs/g1.md § the battery). */
export const BATTERY_FIELDS = Object.freeze(['id', 'unit', 'capacity_wh', 'v_full', 'v_empty', 'r_ohm', 'idle_w', 'efficiency', 'copper_w_per_nm2', 'charge_w', 'soc']);
/** What a frame holds of each battery: its charge (%), its terminal voltage (V), its current (A, out of it; charging
 *  is negative), the power its unit draws (W) and whether a dock charges it (1 or 0). */
export const BATTERY_VALUES = Object.freeze(['soc', 'voltage', 'current', 'power', 'charging']);
const TOP = ['name', 'description', 'hz', 'record_hz', 'record_dtype', 'iterations', 'length_unit', 'contact_hz', 'balance', 'gravity', 'seed', 'parameters', 'entities', 'relations', 'bodies', 'constraints', 'contacts', 'forces', 'robots', 'grids', 'particles', 'systems', 'optics', 'policies', 'agents', 'interlocks', 'air', 'aircraft', 'faces', 'batteries', 'docks', 'holds', 'cameras', 'minds', 'muscles'];
/**
 * The scene of a design (designs.js readDesign), as the engine reads it (validated): its name
 * and description, then its `scene`.
 */
export function sceneOf(world) {
    if (!simulatedOnly(world) || !world.scene)
        throw Error(`${world?.name ? `${world.name}` : 'this file'} is not a design with a scene`);
    const sc = withUnitRobots(world.scene, world.units);
    return validateSim({ name: world.name, ...(world.description && sc.description === undefined ? { description: world.description } : {}), ...sc });
}
/**
 * The ids of the units a scene drives: those its policies and agents name, and an operations system's entities whose
 * bodies are units (a pallet load, a tote).
 */
export function unitsNamedByScene(sc) {
    const ops = (sc?.systems ?? []).filter(y => y?.kind === 'operations'), poolUnits = b => Array.isArray(b?.units) ? b.units : [];
    // A body of a unit (`<unit>-<node>`) names its unit: what a scene's holds join (a cart's drawbar in the next cart's
    // hitch) and what a floor's tasks tow (a train's drawbar, a trailer's body). Every leading part of the id is a
    // candidate; only a unit's id matches one.
    const ofBody = id => typeof id !== 'string' ? [] : id.split('-').map((_, i, a) => a.slice(0, i + 1).join('-'));
    const towed = (sc?.policies ?? []).filter(p => p?.kind === 'floor').flatMap(p => (p.tasks ?? []).flatMap(t => [t?.train, t?.trailer]));
    return new Set([...(sc?.policies ?? []).map(p => p?.unit), ...(sc?.agents ?? []).flatMap(a => Array.isArray(a?.units) ? a.units.map(u => String(u).split('.')[0]) : []),
        ...ops.flatMap(y => [...(y.items ?? []).flatMap(i => poolUnits(i?.body)), ...(y.routings ?? []).flatMap(r => (r?.ops ?? []).flatMap(o => poolUnits(o?.body)))]),
        ...(sc?.holds ?? []).flatMap(h => [...ofBody(h?.by), ...ofBody(h?.body)]), ...towed.flatMap(ofBody)].filter(Boolean));
}
/**
 * A scene with the units of its design that it drives (unitsNamedByScene) and does not declare, each placed as its
 * definition's robot where the unit stands (`units`: read units { uid, … } or `<unit>`s { id, … }; position mm,
 * rotation rad, tilt_deg): a person dragged into a design is driven by naming it (sim-bodies.js places it as its bodies).
 */
export function withUnitRobots(sc, units = []) {
    const named = unitsNamedByScene(sc);
    const declared = new Set([...(sc.robots ?? []).map(r => r.id), ...(sc.bodies ?? []).map(b => b.unit).filter(Boolean)]);
    const fromUnits = (units ?? []).map(u => ({ ...u, uid: u.uid ?? u.id })).filter(u => named.has(u.uid) && !declared.has(u.uid) && u.device).map(u => ({ id: u.uid, device: deviceKey(u.device, u.inputs), at: (u.position ?? [0, 0, 0]).map(x => x / 1000), ...(u.rotation ? { yaw: u.rotation } : {}), ...(u.tilt_deg ? { tilt: u.tilt_deg * Math.PI / 180 } : {}) }));
    return fromUnits.length ? { ...sc, robots: [...(sc.robots ?? []), ...fromUnits] } : sc;
}
/**
 * What a simulation on a thread boots and what its `load` takes (runtime/adapters/sim-thread.js, the cloud's
 * launch): the scene a run steps, validated, and `of`, the address of the file its runs are of (a design or a world).
 * The host reads no world and no design: the launch read the file and gives it this. Throws naming what is wrong.
 */
export function readSimulation(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s))
        throw Error('a simulation is { of, scene }');
    for (const k of Object.keys(s))
        if (k !== 'of' && k !== 'scene')
            throw Error(`a simulation has no field ${k}: it is { of, scene }`);
    if (typeof s.of !== 'string' || !/^[a-z]+:\/\/\S+$/.test(s.of) || s.of.length > 1024)
        throw Error('a simulation names the file its runs are of (of: an absolute address)');
    return { of: s.of, scene: validateSim(s.scene) };
}
const unknown = (obj, allowed, where) => { for (const k of Object.keys(obj))
    if (!allowed.includes(k))
        throw Error(`${where}: unknown field ${k}`); };
/** A number, or "$name" of a declared parameter (`resolveSim` resolves it; validation checks the resolved scene). */
const isNum = x => finite(x) || (typeof x === 'string' && /^\$[A-Za-z_]\w*$/.test(x));
/** A number, a "$name", or an equation (a string the expression language compiles when the engine builds the scene). */
const isExpr = x => finite(x) || (typeof x === 'string' && x.trim() !== '');
const norm3 = v => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const isVec = (v, n, test = isNum) => Array.isArray(v) && v.length === n && v.every(test);
const pos = (x, where) => { if (!isNum(x) || (finite(x) && x <= 0))
    throw Error(`${where} must be a positive number`); };
const nonneg = (x, where) => { if (x !== undefined && (!isNum(x) || (finite(x) && x < 0)))
    throw Error(`${where} must be a non-negative number`); };
const intIn = (x, lo, hi, where) => { if (!Number.isInteger(x) || x < lo || x > hi)
    throw Error(`${where} must be an integer from ${lo} to ${hi}`); };
/**
 * Validate a simulation scene (`sceneOf(world)`, or a world's `scene` with a name). Returns it. Each name (a body of a constraint, a parameter in
 * "$x") must exist. This function repairs nothing and adds no defaults.
 */
export function validateSim(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s))
        throw Error('a simulation is a JSON object');
    unknown(s, TOP, 'simulation');
    if (typeof s.name !== 'string' || !s.name)
        throw Error('simulation: name required');
    if (!Number.isInteger(s.hz) || s.hz < 1 || s.hz > 20000)
        throw Error('simulation: hz (fixed steps per second) must be an integer from 1 to 20000');
    if (s.record_hz !== undefined && (!Number.isInteger(s.record_hz) || s.record_hz < 1 || s.record_hz > s.hz))
        throw Error('simulation: record_hz must be an integer no greater than hz');
    // The precision its frames are recorded at (the stream's encoding dtype): f64, or f32 (7 significant digits, half the bytes).
    if (s.record_dtype !== undefined && !RECORD_DTYPES.includes(s.record_dtype))
        throw Error(`simulation: record_dtype is ${RECORD_DTYPES.join(' or ')}`);
    // The rigid-body solver's iterations per step (Rapier's default is 4): a robot of light feet under a heavy body
    // needs more for its joints to hold.
    if (s.iterations !== undefined && (!Number.isInteger(s.iterations) || s.iterations < 1 || s.iterations > 64))
        throw Error('simulation: iterations must be an integer from 1 to 64');
    // The size of the scene's typical moving body, in metres (Rapier's length unit, 1 by default): the solver's
    // prediction distance and sleep speed scale with it.
    if (s.length_unit !== undefined && (!finite(s.length_unit) || s.length_unit < 0.001 || s.length_unit > 10))
        throw Error('simulation: length_unit must be a number from 0.001 to 10 (metres)');
    // The natural frequency of the solver's contact spring (Rapier's, 30 Hz by default): a body at rest on another sags
    // about g / (2 pi contact_hz)^2 into it, 0.28 mm at 30 Hz and 11 microns at 150.
    if (s.contact_hz !== undefined && (!finite(s.contact_hz) || s.contact_hz < 1 || s.contact_hz > 1000))
        throw Error('simulation: contact_hz must be a number from 1 to 1000 (Hz)');
    // How its people keep their balance (sim-engine.js applyAssists): "joints", by their joints' torques alone. Without
    // it a person's pelvis is turned upright by a torque from nowhere, which walking still needs
    // (docs/next/sim-people.md § walking under joint torque).
    if (s.balance !== undefined && s.balance !== 'joints')
        throw Error('simulation: balance is "joints" (its people balance by their joints\' torques alone), or absent');
    if (s.gravity !== undefined && !vec(s.gravity, 3))
        throw Error('simulation: gravity must be [x, y, z] in m/s^2');
    if (s.seed !== undefined && !(Number.isInteger(s.seed) && s.seed >= 0))
        throw Error('simulation: seed must be a non-negative integer');
    const params = s.parameters ?? {};
    for (const [k, p] of Object.entries(params)) {
        if (!NAME.test(k))
            throw Error(`parameter ${k}: a name is letters, digits and underscores`);
        if (!p || !finite(p.value))
            throw Error(`parameter ${k}: value must be a number`);
        unknown(p, ['value', 'min', 'max', 'step', 'unit', 'label'], `parameter ${k}`);
        if (p.min !== undefined && (!finite(p.min) || p.value < p.min))
            throw Error(`parameter ${k}: value is below min`);
        if (p.max !== undefined && (!finite(p.max) || p.value > p.max))
            throw Error(`parameter ${k}: value is above max`);
    }
    const ref = x => { if (typeof x === 'string' && x.startsWith('$') && !(x.slice(1) in params))
        throw Error(`unknown parameter ${x}`); };
    (function walk(o) { if (o && typeof o === 'object')
        for (const v of Object.values(o))
            walk(v);
    else
        ref(o); })({ ...s, parameters: undefined });
    // One namespace for everything an equation can name: bodies, grids, particle sets, systems and optics benches.
    const taken = new Set(), claim = (id, what, pattern = ID) => { if (!pattern.test(id ?? '') || taken.has(id))
        throw Error(`${what} ${id}: missing, malformed or duplicate id`); taken.add(id); };
    // Entities (states, firms, markets …) and the relations between them: world/sim-entities.js.
    const entities = validateEntities(s, claim);
    const body = new Map();
    for (const b of s.bodies ?? []) {
        claim(b?.id, 'body');
        body.set(b.id, b);
        validateBody(b);
    }
    const cids = new Set();
    for (const c of s.constraints ?? []) {
        if (!ID.test(c?.id ?? '') || cids.has(c.id))
            throw Error(`constraint ${c?.id}: missing, malformed or duplicate id`);
        cids.add(c.id);
        unknown(c, ['id', 'type', 'a', 'b', 'anchor_a', 'anchor_b', 'axis', 'limits', 'travel', 'pitch', 'efficiency', 'motor', 'spring', 'engage', 'dofs', 'start'], `constraint ${c.id}`);
        // A revolute joint whose bodies are placed turned (a person's starting pose, sim-bodies.js startingPose): the
        // angle they start at from where its model draws them, so its reading starts there and not at 0.
        if (c.start !== undefined && !(c.type === 'revolute' && finite(c.start)))
            throw Error(`constraint ${c.id}: start is the angle (radians) a revolute joint's bodies are placed at`);
        // A mate of an assembly: the joint holds only once its two anchors come within `within` metres (and, with
        // `angle`, its axis as each body carries it within that many radians) while neither body is held by a gripper.
        if (c.engage !== undefined) {
            if (!c.engage || typeof c.engage !== 'object')
                throw Error(`constraint ${c.id}: engage { within, angle? } (metres, radians)`);
            unknown(c.engage, ['within', 'angle'], `constraint ${c.id} engage`);
            pos(c.engage.within, `constraint ${c.id}: engage within`);
            if (c.engage.angle !== undefined && !(AXIAL.has(c.type) || c.axis))
                throw Error(`constraint ${c.id}: engage angle compares the axis as each body carries it: give the constraint an axis`);
            if (c.engage.angle !== undefined)
                pos(c.engage.angle, `constraint ${c.id}: engage angle`);
        }
        if (!JOINTS.includes(c.type))
            throw Error(`constraint ${c.id}: type must be one of ${JOINTS.join(', ')}`);
        for (const k of ['a', 'b'])
            if (!body.has(c[k]))
                throw Error(`constraint ${c.id}: ${k} must name a body`);
        for (const k of ['anchor_a', 'anchor_b'])
            if (!isVec(c[k], 3))
                throw Error(`constraint ${c.id}: ${k} [x, y, z] (a point in that body's frame) required`);
        // A universal joint's axis is its shaft: the twist about it is passed on, the two bends across it are free. A
        // cylindrical joint turns about its axis and slides along it; a planar joint slides in the plane normal to its
        // axis and turns about it.
        if (AXIAL.has(c.type) && !(isVec(c.axis, 3) && c.axis.some(x => x !== 0)))
            throw Error(`constraint ${c.id}: ${c.type} needs an axis [x, y, z]`);
        // A screw turns about its axis and slides along it by `pitch` metres per turn (right-handed for a positive pitch).
        if (c.type === 'screw' && !(finite(c.pitch) && c.pitch !== 0))
            throw Error(`constraint ${c.id}: a screw needs a pitch (m per turn, not 0)`);
        if (c.pitch !== undefined && c.type !== 'screw')
            throw Error(`constraint ${c.id}: pitch belongs to a screw joint`);
        // A screw's back-drive efficiency: the share of an axial load's work that reaches its turn. A ball screw is near
        // 0.9; a self-locking (Acme) screw is 0 or less, and holds. Absent: the screw holds.
        if (c.efficiency !== undefined && !(c.type === 'screw' && finite(c.efficiency) && c.efficiency <= 1))
            throw Error(`constraint ${c.id}: efficiency (the back-drive efficiency, at most 1) belongs to a screw joint`);
        // A revolute's or a prismatic's limits bound its one free axis. A cylindrical joint's `limits` bound its
        // turn and its `travel` its slide; a planar joint's `limits` bound its turn about the plane's normal. A screw's
        // `limits` bound its turn (radians, any number of turns, from where it starts), and with it its slide.
        if (c.limits !== undefined && !(['revolute', 'prismatic', 'cylindrical', 'screw', 'planar'].includes(c.type) && isVec(c.limits, 2) && (c.type !== 'screw' || c.limits[0] <= c.limits[1])))
            throw Error(`constraint ${c.id}: limits [min, max] belong to revolute, prismatic, cylindrical, screw and planar joints`);
        if (c.travel !== undefined && !(c.type === 'cylindrical' && isVec(c.travel, 2)))
            throw Error(`constraint ${c.id}: travel [min, max] (the slide) belongs to a cylindrical joint`);
        if (c.motor !== undefined) {
            // A torque actuator: `{ torque }` is the effort itself (N m about a revolute's axis, N along a prismatic's),
            // an equation, applied to b and its reaction to a; `max` clamps it. Else a servo: target or velocity.
            // A joint actuator with its driver's PD law (`{ pd: { q, dq, tau, kp, kd }, max, max_speed?, friction? }`): each
            // step its torque is kp (q - angle) + kd (dq - speed) + tau, at most `max` N m, none further in the direction
            // of a turn already at `max_speed` rad/s, less its Coulomb friction (`friction` N m). `pd` commands set it.
            if (c.motor && typeof c.motor === 'object' && 'pd' in c.motor) {
                unknown(c.motor, ['pd', 'max', 'max_speed', 'friction'], `constraint ${c.id} motor`);
                if (c.type !== 'revolute' || !c.motor.pd || typeof c.motor.pd !== 'object')
                    throw Error(`constraint ${c.id}: motor { pd } (a joint actuator) belongs to revolute joints`);
                unknown(c.motor.pd, ['q', 'dq', 'tau', 'kp', 'kd'], `constraint ${c.id} motor pd`);
                for (const k of ['q', 'dq', 'tau', 'kp', 'kd'])
                    if (c.motor.pd[k] !== undefined && !isNum(c.motor.pd[k]))
                        throw Error(`constraint ${c.id}: motor pd ${k} is a number`);
                pos(c.motor.max, `constraint ${c.id}: motor max`);
                if (c.motor.max_speed !== undefined)
                    pos(c.motor.max_speed, `constraint ${c.id}: motor max_speed`);
                if (c.motor.friction !== undefined && !(isNum(c.motor.friction) && c.motor.friction >= 0))
                    throw Error(`constraint ${c.id}: motor friction is N m, 0 or more`);
            }
            else if (c.motor && typeof c.motor === 'object' && 'torque' in c.motor) {
                unknown(c.motor, ['torque', 'max'], `constraint ${c.id} motor`);
                if (!(c.type === 'revolute' || c.type === 'prismatic' || c.type === 'screw') || !isExpr(c.motor.torque))
                    throw Error(`constraint ${c.id}: motor { torque } (an equation: N m, or N along a prismatic) belongs to revolute, prismatic and screw joints`);
                pos(c.motor.max ?? 1, `constraint ${c.id}: motor max`);
            }
            else {
                if (!(c.type === 'revolute' || c.type === 'prismatic') || !isNum(c.motor?.stiffness) || !isNum(c.motor?.damping) || !isNum(c.motor?.target ?? 0))
                    throw Error(`constraint ${c.id}: motor { target, stiffness, damping } or { torque } belongs to revolute and prismatic joints`);
                unknown(c.motor, ['target', 'velocity', 'stiffness', 'damping'], `constraint ${c.id} motor`);
            }
        }
        // A revolute joint's further turns (`dofs`): a hip turns about its flexion axis and about those of its
        // abduction and its twist, each axis at right angles to the joint's and to each other, each with its own id
        // (a motor command and a frame's joint value name it as they name a constraint), limits and servo.
        if (c.dofs !== undefined) {
            if (c.type !== 'revolute' || !Array.isArray(c.dofs) || c.dofs.length < 1 || c.dofs.length > 2)
                throw Error(`constraint ${c.id}: dofs (one or two further turns) belong to a revolute joint`);
            if (c.engage !== undefined)
                throw Error(`constraint ${c.id}: a joint with dofs holds from the start (no engage)`);
            const axes = [norm3(c.axis)];
            for (const d of c.dofs) {
                const where = `constraint ${c.id} dof ${d?.id}`;
                if (!ID.test(d?.id ?? '') || cids.has(d.id))
                    throw Error(`${where}: missing, malformed or duplicate id`);
                unknown(d, ['id', 'axis', 'limits', 'motor'], where);
                if (!(isVec(d.axis, 3, finite) && d.axis.some(x => x !== 0)))
                    throw Error(`${where}: axis [x, y, z] required`);
                const u = norm3(d.axis);
                if (axes.some(a => Math.abs(a[0] * u[0] + a[1] * u[1] + a[2] * u[2]) > 1e-6))
                    throw Error(`${where}: its axis is at right angles to the joint's axis and to its other dofs' axes`);
                axes.push(u);
                if (d.limits !== undefined && !(isVec(d.limits, 2) && !(finite(d.limits[0]) && finite(d.limits[1]) && d.limits[0] > d.limits[1])))
                    throw Error(`${where}: limits [min, max] (radians)`);
                if (d.motor !== undefined) {
                    if (!isNum(d.motor?.stiffness) || !isNum(d.motor?.damping) || !isNum(d.motor?.target ?? 0))
                        throw Error(`${where}: motor { target, stiffness, damping }`);
                    unknown(d.motor, ['target', 'velocity', 'stiffness', 'damping'], `${where} motor`);
                }
                cids.add(d.id);
            }
        }
        if (c.type === 'spring' && !(isNum(c.spring?.rest) && isNum(c.spring?.stiffness) && isNum(c.spring?.damping)))
            throw Error(`constraint ${c.id}: spring needs { rest, stiffness, damping }`);
    }
    validateContacts(s.contacts, body, claim, (s.robots ?? []).map(r => r.id));
    for (const r of s.robots ?? []) {
        claim(r?.id, 'robot');
        validateRobotEntry(r);
    }
    validatePolicies(s, { bodies: body, constraints: cids, robots: new Set((s.robots ?? []).map(r => r.id)) });
    // What holds what when the scene starts (a driver in its seat, a tool in a hand): each a `hold` the engine makes
    // before its first step (SimEngine.holdCommand).
    if (s.holds !== undefined) {
        if (!Array.isArray(s.holds))
            throw Error('simulation: holds is a list of { by, body, kind?, ride?, within? }');
        for (const h of s.holds) {
            const where = `simulation: hold ${h?.by} of ${h?.body}`;
            for (const k of Object.keys(h ?? {}))
                if (!['by', 'body', 'kind', 'ride', 'standing', 'join', 'within', 'at', 'from', 'seconds', 'stiffness', 'damping'].includes(k))
                    throw Error(`${where}: unknown field ${k}`);
            if (typeof h?.by !== 'string' || typeof h?.body !== 'string')
                throw Error(`${where}: by and body name two bodies`);
            if (h.kind !== undefined && !['fixed', 'ball', 'spring'].includes(h.kind))
                throw Error(`${where}: kind is fixed, ball or spring`);
        }
    }
    validateSceneAgents(s);
    // A face of a unit of bodies (a person): the names of its expression's units (0 to 1 each), which the `face`
    // command sets and each frame records (`face.<unit>.<name>`).
    if (s.faces !== undefined && !Array.isArray(s.faces))
        throw Error('simulation: faces is a list of { unit, names }');
    for (const f of s.faces ?? []) {
        unknown(f ?? {}, ['unit', 'names'], 'face');
        if (!ID.test(f?.unit ?? '') || ![...body.values()].some(b => b.unit === f.unit) || !(Array.isArray(f.names) && f.names.length && f.names.every(n => typeof n === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(n))))
            throw Error(`face ${f?.unit}: { unit (a unit of bodies of the scene), names: [the expression's units] }`);
    }
    // Lowered mind configs (personality, emotions, beliefs, thoughts, gaze) for units of bodies.
    if (s.minds !== undefined && !Array.isArray(s.minds))
        throw Error('simulation: minds is a list of { unit, personality?, emotions?, beliefs?, thoughts?, gaze? }');
    for (const m of s.minds ?? []) {
        if (!m || typeof m !== 'object' || !ID.test(m.unit ?? ''))
            throw Error(`mind ${m?.unit}: unit id required`);
        const { unit: _, ...rest } = m;
        const mp = mindProblems(rest, `mind ${m.unit}`);
        if (mp.length)
            throw Error(mp[0]);
    }
    // Lowered Hill-type joint muscle actuator configs for units of bodies.
    if (s.muscles !== undefined && !Array.isArray(s.muscles))
        throw Error('simulation: muscles is a list of { unit, ... }');
    for (const m of s.muscles ?? []) {
        if (!m || typeof m !== 'object' || !ID.test(m.unit ?? ''))
            throw Error(`muscles ${m?.unit}: unit id required`);
        const { unit: _, joints: _j, ...rest } = m;
        const mp = muscleProblems(rest, `muscles ${m.unit}`);
        if (mp.length)
            throw Error(mp[0]);
    }
    // Interlocks between its robots, as a world's are between its units (declared-bounds.js): the engine holds them.
    const ilErrors = interlockProblems(s.interlocks, { units: (s.robots ?? []).map(r => r.id) });
    if (ilErrors.length)
        throw Error(`simulation: ${ilErrors.join('; ')}`);
    // The cameras a host draws the scene from (sim-cameras.js): a design's camera units, or declared. Metres, as the scene.
    if (s.cameras !== undefined && !Array.isArray(s.cameras))
        throw Error('simulation: cameras is a list');
    const cameraIds = new Set();
    for (const c of s.cameras ?? []) {
        if (!c || typeof c !== 'object' || !ID.test(c.id ?? '') || cameraIds.has(c.id))
            throw Error(`camera ${c?.id}: missing, malformed or duplicate id`);
        cameraIds.add(c.id);
        unknown(c, ['id', 'at', 'look_at', 'up', 'fov_deg', 'width', 'height', 'hz'], `camera ${c.id}`);
        for (const k of ['at', 'look_at'])
            if (!vec(c[k], 3))
                throw Error(`camera ${c.id}: ${k} [x, y, z] in metres required`);
        if (c.at.every((v, i) => v === c.look_at[i]))
            throw Error(`camera ${c.id}: look_at must differ from at`);
        if (c.up !== undefined && !(vec(c.up, 3) && c.up.some(v => v !== 0)))
            throw Error(`camera ${c.id}: up [x, y, z] must not be zero`);
        if (c.fov_deg !== undefined && !(finite(c.fov_deg) && c.fov_deg > 0 && c.fov_deg < 180))
            throw Error(`camera ${c.id}: fov_deg (the vertical field of view) is from 0 to 180 degrees`);
        if (c.width !== undefined)
            intIn(c.width, 16, 640, `camera ${c.id}: width`);
        if (c.height !== undefined)
            intIn(c.height, 16, 480, `camera ${c.id}: height`);
        if (c.hz !== undefined && !(finite(c.hz) && c.hz >= 1 && c.hz <= 15))
            throw Error(`camera ${c.id}: hz is from 1 to 15 frames a second`);
    }
    // Aircraft (sim-flight.js) fly in the scene's air; a scene that places one declares it.
    const airErrors = airProblems(s.air);
    if (airErrors.length)
        throw Error(`simulation: ${airErrors.join('; ')}`);
    if (s.aircraft !== undefined && !Array.isArray(s.aircraft))
        throw Error('simulation: aircraft is a list');
    if ((s.aircraft ?? []).length && !s.air)
        throw Error('simulation: aircraft fly in the scene\'s air: declare air { wind: [east, north, up] m/s, temperature_k, pressure_pa }');
    for (const a of s.aircraft ?? []) {
        claim(a?.id, 'aircraft');
        const problems = aircraftEntryProblems(a);
        if (problems.length)
            throw Error(problems.join('; '));
        if (!catalogFile('devices', a.device.split('/').pop()))
            throw Error(`aircraft ${a.id}: device must name a definition.tsx`);
    }
    // A unit's battery (a robot of torque actuators: the G1's 13-cell pack) and the docks that charge it (docs/g1.md §
    // the battery). The engine draws each step's electrical power from its unit's motors and charges it on a dock.
    if (s.batteries !== undefined && !Array.isArray(s.batteries))
        throw Error('simulation: batteries is a list');
    for (const b of s.batteries ?? []) {
        claim(b?.id, 'battery');
        unknown(b, BATTERY_FIELDS, `battery ${b.id}`);
        if (typeof b.unit !== 'string')
            throw Error(`battery ${b.id}: unit names the unit of bodies it powers`);
        for (const k of ['capacity_wh', 'v_full', 'v_empty', 'idle_w', 'efficiency', 'charge_w'])
            pos(b[k], `battery ${b.id}: ${k}`);
        if (!(finite(b.efficiency) ? b.efficiency <= 1 : true) || !(finite(b.v_full) && finite(b.v_empty) && b.v_full > b.v_empty))
            throw Error(`battery ${b.id}: efficiency is at most 1, and v_full above v_empty`);
        for (const k of ['copper_w_per_nm2', 'r_ohm'])
            if (b[k] !== undefined && !(finite(b[k]) && b[k] >= 0))
                throw Error(`battery ${b.id}: ${k} is 0 or more`);
        if (b.soc !== undefined && !(finite(b.soc) && b.soc >= 0 && b.soc <= 100))
            throw Error(`battery ${b.id}: soc is a percentage, 0 to 100`);
    }
    if (s.docks !== undefined && !Array.isArray(s.docks))
        throw Error('simulation: docks is a list');
    for (const d of s.docks ?? []) {
        claim(d?.id, 'dock');
        unknown(d, ['id', 'at', 'radius_m', 'power_w'], `dock ${d.id}`);
        if (!vec(d.at, 2) || !(finite(d.radius_m) && d.radius_m > 0))
            throw Error(`dock ${d.id}: at [x, y] (m) and radius_m above 0`);
        if (d.power_w !== undefined)
            pos(d.power_w, `dock ${d.id}: power_w`);
    }
    for (const [i, f] of (s.forces ?? []).entries()) {
        if (!FORCES.includes(f?.kind))
            throw Error(`force ${i + 1}: kind must be one of ${FORCES.join(', ')}`);
        unknown(f, ['kind', 'bodies', 'k', 'force', 'at', 'strength', 'body', 'expr'], `force ${i + 1}`);
        if (f.bodies !== undefined && !(Array.isArray(f.bodies) && f.bodies.every(id => body.has(id))))
            throw Error(`force ${i + 1}: bodies must name bodies`);
        if (f.kind === 'drag' && !isNum(f.k))
            throw Error(`force ${i + 1}: drag needs k`);
        if (f.kind === 'uniform' && !isVec(f.force, 3))
            throw Error(`force ${i + 1}: uniform needs force [x, y, z] in newtons`);
        if (f.kind === 'radial' && !(isVec(f.at, 3) && isNum(f.strength)))
            throw Error(`force ${i + 1}: radial needs at [x, y, z] and strength`);
        if (f.kind === 'expr' && (!body.has(f.body) || !isVec(f.expr, 3, isExpr)))
            throw Error(`force ${i + 1}: expr needs body and expr [fx, fy, fz] (equations, newtons)`);
    }
    for (const g of s.grids ?? []) {
        claim(g?.id, 'grid');
        validateGrid(g);
    }
    // A cloth or a rod may collide with another cloth or rod set, by its id.
    const sets = new Map((s.particles ?? []).map(p => [p?.id, p?.kind]));
    for (const p of s.particles ?? []) {
        claim(p?.id, 'particles');
        validateParticles(p, body, sets);
    }
    for (const y of s.systems ?? []) {
        claim(y?.id, 'system');
        validateSystem(y, s, entities);
    }
    for (const o of s.optics ?? []) {
        claim(o?.id, 'optics');
        validateOptics(o);
    }
    // What an entity sees is part of this scene, and its equations read only what it sees (its first-person view).
    for (const e of entities.values()) {
        for (const n of e.sees ?? [])
            if (n !== 't' && !taken.has(n.split('.')[0]))
                throw Error(`entity ${e.id}: sees ${n}, which names nothing in this scene`);
        const { own, names } = entityView(e), look = name => (own.includes(name) || names.has(name) || name in params ? 0 : undefined);
        const check = (src, where) => { if (typeof src !== 'string')
            return; try {
            compileExpr(src, look);
        }
        catch (err) {
            const m = /unknown name (\S+)/.exec(err.message);
            throw Error(m ? `entity ${e.id}: ${where} reads ${m[1]}, which it does not see (add it to sees)` : `entity ${e.id}: ${where}: ${err.message}`);
        } };
        for (const [k, v] of Object.entries(e.update ?? {}))
            check(v, `update.${k}`);
        for (const [k, v] of Object.entries(e.predicts ?? {}))
            check(v, `predicts.${k}`);
    }
    return s;
}
/** What a frame may record of a contact, and the frame's fields each one writes. */
export const CONTACT_REPORTS = Object.freeze({ count: ['count'], normal: ['normal'], slip: ['slip'], point: ['x', 'y', 'z'] });
/** The values an equation reads of a contact (`<id>.normal` …), whatever its frames record. */
export const CONTACT_VALUES = Object.freeze(['count', 'normal', 'slip', 'x', 'y', 'z']);
/** A contact's side: one body id or a list of them. */
export const contactSide = x => (typeof x === 'string' ? [x] : x);
/**
 * A scene's contact pairs: { id, a, b, collide?, friction?, restitution?, report? }. `a` and `b` are a body id or a list
 * of them, and the pair is every body of `a` with every body of `b`. A body pair belongs to one contact at most, so
 * its coefficients are never two.
 */
function validateContacts(list, body, claim, robots = []) {
    if (list === undefined)
        return;
    // A body of a robot of bodies not lowered yet (a vehicle's carriage, `<robot>-<node>`) is named before it exists:
    // the scene is checked again once its robots are placed.
    const known = id => body.has(id) || robots.some(r => id.startsWith(`${r}-`));
    if (!Array.isArray(list))
        throw Error('simulation: contacts is a list of contact pairs');
    const owner = new Map();
    for (const c of list) {
        claim(c?.id, 'contact');
        unknown(c, ['id', 'a', 'b', 'collide', 'friction', 'restitution', 'report'], `contact ${c.id}`);
        const sides = ['a', 'b'].map(k => {
            const v = contactSide(c[k]);
            if (!(Array.isArray(v) && v.length && v.every(id => known(id))))
                throw Error(`contact ${c.id}: ${k} must name a body, or a list of bodies`);
            return v;
        });
        for (const x of sides[0])
            for (const y of sides[1]) {
                if (x === y)
                    throw Error(`contact ${c.id}: body ${x} is on both sides`);
                const key = x < y ? `${x} ${y}` : `${y} ${x}`;
                if (owner.has(key))
                    throw Error(`contact ${c.id}: bodies ${x} and ${y} are already the pair of contact ${owner.get(key)}`);
                owner.set(key, c.id);
            }
        if (c.collide !== undefined && typeof c.collide !== 'boolean')
            throw Error(`contact ${c.id}: collide is true or false (false: the two sides pass through each other)`);
        if (c.collide === false && (c.friction !== undefined || c.restitution !== undefined))
            throw Error(`contact ${c.id}: a pair that never touches has no friction or restitution`);
        nonneg(c.friction, `contact ${c.id}: friction`);
        nonneg(c.restitution, `contact ${c.id}: restitution`);
        if (finite(c.restitution) && c.restitution > 1)
            throw Error(`contact ${c.id}: restitution is from 0 (no bounce) to 1`);
        if (c.report !== undefined && !(Array.isArray(c.report) && c.report.every(r => Object.hasOwn(CONTACT_REPORTS, r)) && new Set(c.report).size === c.report.length))
            throw Error(`contact ${c.id}: report is a list of ${Object.keys(CONTACT_REPORTS).join(', ')}, each once`);
    }
}
/**
 * A robot of a scene (sim-robots.js): its device by ref, where its model frame stands, every joint's starting angle
 * (radians) and an optional `load` ({ mass } kg at its tool point: what a study's payload is). Whether the device declares a machine that can be simulated, and whether these are its joints and in their
 * ranges, is checked when the engine reads the definition.
 */
function validateRobotEntry(r) {
    unknown(r, ['id', 'device', 'at', 'yaw', 'tilt', 'joints', 'load', 'look', 'soc', 'ghost', 'seat', 'behavior', 'state', 'physiology', 'mind', 'muscles'], `robot ${r.id}`);
    // Device-brought behavior overrides, internal state overrides, human physiology/mind/muscles.
    for (const err of [
        ...behaviorProblems(r.behavior, `robot ${r.id}.behavior`),
        ...physiologyProblems(r.physiology, `robot ${r.id}.physiology`),
        ...mindProblems(r.mind, `robot ${r.id}.mind`),
        ...muscleProblems(r.muscles, `robot ${r.id}.muscles`),
    ])
        throw Error(err);
    if (r.state !== undefined && (!r.state || typeof r.state !== 'object' || Array.isArray(r.state)))
        throw Error(`robot ${r.id}: state must be an object of initial system-state overrides`);
    // A ghost (docs/fpv-walker.md § decisions 5): a robot of bodies that touches only fixed bodies and that no one sees.
    if (r.ghost !== undefined && typeof r.ghost !== 'boolean')
        throw Error(`robot ${r.id}: ghost is true or false (a ghost touches only fixed bodies, and no view or person sees it)`);
    // A robot of bodies whose definition declares a battery starts with this charge (%; full when none is given).
    if (r.soc !== undefined && !(finite(r.soc) && r.soc >= 0 && r.soc <= 100))
        throw Error(`robot ${r.id}: soc is its battery's charge at the start, a percentage from 0 to 100`);
    // A robot of bodies (its definition floats: a person) may give its look (sim-bodies.js); it names no joints.
    const lp = lookProblems(r.look, `robot ${r.id}`);
    if (lp.length)
        throw Error(lp[0]);
    if (typeof r.device !== 'string' || !r.device || r.device.length > 1024 || r.device.includes('\\') || r.device.includes('\0'))
        throw Error(`robot ${r.id}: device must be a ref to a device definition (…/definition.tsx)`);
    // A definition is code: it is read through the one run path (sim-devices.js `read`).
    if (!catalogFile('devices', r.device.split('?')[0].split('/').pop()))
        throw Error(`robot ${r.id}: device must name a definition.tsx`);
    if (!isVec(r.at, 3))
        throw Error(`robot ${r.id}: at [x, y, z] (metres, where its model frame stands) required`);
    // A person placed in a seat (sim-bodies.js `seated`): a vehicle's seat or platform holds it there, wherever `at` says.
    if (r.seat !== undefined) {
        if (!r.seat || typeof r.seat !== 'object' || Array.isArray(r.seat) || typeof r.seat.by !== 'string' || !isVec(r.seat.at, 3) || ![undefined, 'string'].includes(r.seat.in === undefined ? undefined : typeof r.seat.in) || ![undefined, true, false].includes(r.seat.standing))
            throw Error(`robot ${r.id}: seat is { by (a body: a vehicle's seat or platform), at [x, y, z] (metres: where its hips go, in the frame of \`in\`, a body, else of by), in?, standing? }`);
        unknown(r.seat, ['by', 'at', 'in', 'standing'], `robot ${r.id} seat`);
    }
    if (r.yaw !== undefined && !isNum(r.yaw))
        throw Error(`robot ${r.id}: yaw must be a number (radians about z)`);
    // A unit's tilt_deg is within ±90° (worlds.js validateUnits): the same bound in radians.
    if (r.tilt !== undefined && !(isNum(r.tilt) && Math.abs(r.tilt) <= Math.PI / 2))
        throw Error(`robot ${r.id}: tilt must be a number (radians, the front up about the model's x) within -π/2 and π/2`);
    // A machine no joint moves (a fence) names none: {}. A robot of bodies starts at its rest pose and names none.
    if (r.joints !== undefined && (!r.joints || typeof r.joints !== 'object' || Array.isArray(r.joints)))
        throw Error(`robot ${r.id}: joints { <joint>: radians } (every joint's starting angle) required`);
    for (const [k, v] of Object.entries(r.joints ?? {}))
        if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(k) || !isNum(v))
            throw Error(`robot ${r.id}: joints.${k} must be a number (radians)`);
    if (r.load !== undefined) {
        if (!r.load || typeof r.load !== 'object' || Array.isArray(r.load))
            throw Error(`robot ${r.id}: load is { mass } (kg at its tool point)`);
        unknown(r.load, ['mass'], `robot ${r.id} load`);
        if (!(isNum(r.load.mass) && r.load.mass >= 0))
            throw Error(`robot ${r.id}: load.mass is the kilograms its tool point carries, 0 or more`);
    }
}
/**
 * THE GROUND OF A RUNNING SESSION (docs/formats.md § the simulation session, "ground"): `ground { id, bodies }` gives
 * the fixed bodies of one set (the Matrix's terrain patch and its buildings round the walker), replacing what that set
 * held; `bodies: []` removes it. Its bodies are a scene's bodies, checked by the same rules, and fixed: no unit, robot,
 * stock or parameter (a set is given while the world runs, so its numbers are numbers). A heightfield holds at most
 * MAX_GROUND_SIDE samples a side, a set at most MAX_GROUND_BODIES bodies. `taken`: the ids it may not use (the scene's
 * bodies and the other sets'). → its problem, or null.
 */
export const MAX_GROUND_SIDE = 256, MAX_GROUND_BODIES = 1024;
export function groundProblem(cmd, taken = new Set()) {
    if (!ID.test(cmd?.id ?? ''))
        return 'ground needs an id: lower-case letters, digits and -, the set it gives (the next ground of that id replaces it)';
    for (const k of Object.keys(cmd))
        if (!['verb', 'id', 'bodies'].includes(k))
            return `ground has no field ${k} (it has id and bodies)`;
    if (!Array.isArray(cmd.bodies) || cmd.bodies.length > MAX_GROUND_BODIES)
        return `ground needs bodies: a list of up to ${MAX_GROUND_BODIES} fixed bodies ([] removes the set)`;
    const ids = new Set();
    for (const b of cmd.bodies) {
        if (!b || typeof b !== 'object' || Array.isArray(b))
            return 'ground bodies are bodies of a scene: { id, shape, type: "fixed", at, … }';
        if (!ID.test(b.id ?? '') || ids.has(b.id) || taken.has(b.id))
            return `ground ${cmd.id}: body ${b.id}: missing, malformed or duplicate id (a scene's body or another ground's has it)`;
        ids.add(b.id);
        try {
            validateBody(b);
        }
        catch (e) {
            return `ground ${cmd.id}: ${e.message}`;
        }
        if (b.type !== 'fixed')
            return `ground ${cmd.id}: body ${b.id} is ${b.type ?? 'dynamic'}; a ground's bodies are fixed (type: "fixed")`;
        for (const k of ['unit', 'nodes', 'robot', 'stock', 'assist', 'motion', 'grade'])
            if (b[k] !== undefined)
                return `ground ${cmd.id}: body ${b.id} has ${k}, which a ground's body has not`;
        if (b.shape.type === 'heightfield' && (b.shape.nx > MAX_GROUND_SIDE || b.shape.ny > MAX_GROUND_SIDE))
            return `ground ${cmd.id}: body ${b.id}: a ground's heightfield holds at most ${MAX_GROUND_SIDE} samples a side`;
        let named = null;
        (function walk(v) { if (typeof v === 'string' && v.startsWith('$'))
            named = v;
        else if (v && typeof v === 'object')
            Object.values(v).forEach(walk); })(b);
        if (named)
            return `ground ${cmd.id}: body ${b.id} names the parameter ${named}; a ground's numbers are numbers`;
    }
    return null;
}
/** A shape's size as a ground's record says it: its own fields, or for one of many numbers how many. */
function shapeSize(sh) {
    if (sh.type === 'heightfield')
        return { nx: sh.nx, ny: sh.ny, sx: sh.sx, sy: sh.sy };
    if (sh.type === 'mesh')
        return { vertices: sh.vertices.length / 3, triangles: sh.indices.length / 3 };
    if (sh.type === 'hull')
        return { points: sh.points.length };
    if (sh.type === 'hulls')
        return { pieces: sh.pieces.length, points: sh.pieces.reduce((n, p) => n + p.length, 0) };
    const { type: _, ...size } = sh;
    return size;
}
/**
 * What a run records of a command (`streams/sim-input@<replica>/`): the command, but a `ground` as what it was, not
 * all its numbers (a 256 × 256 heightfield is a megabyte of text, ten times a second as the walker goes): each body's
 * id, where it is, its shape's kind and size, and the sha256 of the body as it was given (its JSON, UTF-8). The ground
 * is derived from the document (the Matrix's georeference), so a replay derives it again and checks it by the hashes.
 */
export function commandRecord(cmd) {
    if (cmd?.verb !== 'ground' || !Array.isArray(cmd.bodies))
        return cmd;
    const { bodies, ...rest } = cmd, bytes = new TextEncoder();
    return { ...rest, bodies: bodies.map(b => ({ id: b?.id, at: b?.at, shape: b?.shape?.type, size: b?.shape ? shapeSize(b.shape) : null, sha256: sha256Parts().update(bytes.encode(JSON.stringify(b))).hex() })) };
}
function validateBody(b) {
    unknown(b, ['id', 'shape', 'type', 'at', 'rot', 'vel', 'angvel', 'mass', 'density', 'friction', 'restitution', 'linear_damping', 'angular_damping', 'color', 'ccd', 'motion', 'unit', 'nodes', 'inertia', 'sensor', 'stock', 'grade', 'assist', 'robot'], `body ${b.id}`);
    // The root body of a robot of bodies says which placement it is (sim-bodies.js): its definition's ref and where it
    // was placed, so an engine given the scene already placed still knows the robot (its joints by name, its sensors).
    if (b.robot !== undefined && !(b.robot && typeof b.robot.device === 'string' && vec(b.robot.at, 3) && finite(b.robot.yaw ?? 0) && [undefined, true].includes(b.robot.ghost)))
        throw Error(`body ${b.id}: robot is { device (a definition's ref), at [x, y, z], yaw?, ghost? (true) }`);
    // What the body is made of: a grade of the materials tables, which the 3D compiler reads its density, friction and
    // restitution from where the body states none (world/materials.js withGrade, which the 3D compiler and the simulation editor apply; docs/formats.md § simulations).
    if (b.grade !== undefined && !(typeof b.grade === 'string' && b.grade.trim()))
        throw Error(`body ${b.id}: grade is the id of a row of a materials table ("OAK-EUROPEAN", "6061-T6")`);
    // A balance aid (sim-engine.js applyAssists): a torque that keeps the body upright and, given a heading by `assist`,
    // turns it there; each part is { stiffness (N m/rad), damping (N m s/rad), max_nm }. Declared, so a run says it.
    if (b.assist !== undefined) {
        if (!b.assist || typeof b.assist !== 'object' || Array.isArray(b.assist) || b.type === 'fixed' || b.type === 'kinematic')
            throw Error(`body ${b.id}: assist is { upright?, heading? } on a dynamic body`);
        unknown(b.assist, ['upright', 'heading'], `body ${b.id} assist`);
        for (const [k, a] of Object.entries(b.assist)) {
            if (!a || typeof a !== 'object')
                throw Error(`body ${b.id}: assist.${k} is { stiffness, damping, max_nm }`);
            unknown(a, ['stiffness', 'damping', 'max_nm'], `body ${b.id} assist.${k}`);
            for (const f of ['stiffness', 'damping', 'max_nm'])
                if (!(finite(a[f]) && a[f] >= 0))
                    throw Error(`body ${b.id}: assist.${k}.${f} is a number, 0 or more`);
        }
    }
    // Stock a robot's cutter takes material from (sim-engine.js cut): a box, its top kept as a grid of heights.
    if (b.stock !== undefined && !(b.shape?.type === 'box' && b.stock && typeof b.stock === 'object' && isNum(b.stock.cell_mm) && b.stock.cell_mm >= 0.5 && b.stock.cell_mm <= 50))
        throw Error(`body ${b.id}: stock is { cell_mm } (the grid its top is cut on, 0.5 to 50 mm) on a box`);
    if (b.sensor !== undefined && typeof b.sensor !== 'boolean')
        throw Error(`body ${b.id}: sensor is true or false (a sensor is a place: nothing touches it)`);
    if (!SHAPES.includes(b.shape?.type))
        throw Error(`body ${b.id}: shape.type must be one of ${SHAPES.join(', ')}`);
    const sh = b.shape;
    if (sh.type === 'hull') {
        unknown(sh, ['type', 'points'], `body ${b.id} shape`);
        if (!(Array.isArray(sh.points) && sh.points.length >= 4 && sh.points.length <= 4096 && sh.points.every(p => vec(p, 3))))
            throw Error(`body ${b.id}: a hull needs 4 to 4096 points [x, y, z] (metres, body frame)`);
    }
    else if (sh.type === 'hulls') {
        // A concave collider as convex pieces (convex.js convexDecomposition), each one hull in the body's frame.
        unknown(sh, ['type', 'pieces'], `body ${b.id} shape`);
        if (!(Array.isArray(sh.pieces) && sh.pieces.length >= 1 && sh.pieces.length <= MAX_HULL_PIECES))
            throw Error(`body ${b.id}: hulls needs 1 to ${MAX_HULL_PIECES} pieces, each a list of points [x, y, z] (metres, body frame)`);
        let total = 0;
        sh.pieces.forEach((piece, i) => {
            if (!(Array.isArray(piece) && piece.length >= 4 && piece.length <= 4096 && piece.every(p => vec(p, 3))))
                throw Error(`body ${b.id}: hulls piece ${i + 1} needs 4 to 4096 points [x, y, z] (metres, body frame)`);
            total += piece.length;
        });
        if (total > MAX_HULLS_POINTS)
            throw Error(`body ${b.id}: hulls holds ${total} points; at most ${MAX_HULLS_POINTS}`);
    }
    else if (sh.type === 'mesh') {
        unknown(sh, ['type', 'vertices', 'indices'], `body ${b.id} shape`);
        if (!(Array.isArray(sh.vertices) && sh.vertices.length >= 9 && sh.vertices.length % 3 === 0 && sh.vertices.every(finite)))
            throw Error(`body ${b.id}: a mesh needs vertices [x, y, z, …] (metres, body frame)`);
        const nv = sh.vertices.length / 3;
        if (!(Array.isArray(sh.indices) && sh.indices.length >= 3 && sh.indices.length % 3 === 0 && sh.indices.every(i => Number.isInteger(i) && i >= 0 && i < nv)))
            throw Error(`body ${b.id}: a mesh needs indices, three per triangle, naming its vertices`);
        if ((b.type ?? 'dynamic') === 'dynamic')
            throw Error(`body ${b.id}: a mesh shape is for fixed and kinematic bodies (a moving body is a hull)`);
    }
    else if (sh.type === 'heightfield') {
        // A grid of heights: nx samples east (x) by ny north (y), `sx` by `sy` metres, centred on the body; `heights`
        // row-major from the south-west corner (metres, body frame). Terrain: one height per cell corner, not triangles.
        unknown(sh, ['type', 'nx', 'ny', 'sx', 'sy', 'heights'], `body ${b.id} shape`);
        const side = n => Number.isInteger(n) && n >= 2 && n <= MAX_HEIGHTFIELD_SIDE;
        if (!(side(sh.nx) && side(sh.ny)))
            throw Error(`body ${b.id}: a heightfield needs nx and ny, 2 to ${MAX_HEIGHTFIELD_SIDE} samples a side`);
        if (!(finite(sh.sx) && sh.sx > 0 && finite(sh.sy) && sh.sy > 0))
            throw Error(`body ${b.id}: a heightfield needs sx and sy, its size in metres`);
        if (!(Array.isArray(sh.heights) && sh.heights.length === sh.nx * sh.ny && sh.heights.every(finite)))
            throw Error(`body ${b.id}: a heightfield needs heights, nx × ny numbers (metres), row-major from the south-west corner`);
        if ((b.type ?? 'dynamic') !== 'fixed')
            throw Error(`body ${b.id}: a heightfield is for fixed bodies (it is a surface with no interior)`);
    }
    else {
        const dims = { box: ['hx', 'hy', 'hz'], sphere: ['r'], capsule: ['r', 'half'], cylinder: ['r', 'half'] }[sh.type];
        for (const d of dims)
            if (!isNum(sh[d]) || (finite(sh[d]) && sh[d] <= 0))
                throw Error(`body ${b.id}: shape.${d} must be a positive number`);
        unknown(sh, ['type', ...dims], `body ${b.id} shape`);
    }
    if (b.type !== undefined && !BODY_TYPES.includes(b.type))
        throw Error(`body ${b.id}: type must be one of ${BODY_TYPES.join(', ')}`);
    for (const k of ['at', 'vel', 'angvel'])
        if (b[k] !== undefined && !isVec(b[k], 3))
            throw Error(`body ${b.id}: ${k} must be [x, y, z]`);
    if (!(Array.isArray(b.at) && b.at.length === 3))
        throw Error(`body ${b.id}: at [x, y, z] required`);
    if (b.rot !== undefined && !isVec(b.rot, 4))
        throw Error(`body ${b.id}: rot must be a quaternion [x, y, z, w]`);
    for (const k of ['mass', 'density', 'friction', 'restitution', 'linear_damping', 'angular_damping'])
        nonneg(b[k], `body ${b.id}: ${k}`);
    if (b.mass !== undefined && b.density !== undefined)
        throw Error(`body ${b.id}: give mass or density, not both`);
    if (b.color !== undefined && !(vec(b.color, 3) && b.color.every(x => x >= 0 && x <= 1)))
        throw Error(`body ${b.id}: color must be [r, g, b] in 0..1`);
    if (b.motion !== undefined && !(b.type === 'kinematic' && isVec(b.motion, 3, isExpr)))
        throw Error(`body ${b.id}: motion [x(t), y(t), z(t)] (equations, metres) belongs to a kinematic body`);
    if (b.unit !== undefined && !(typeof b.unit === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(b.unit)))
        throw Error(`body ${b.id}: unit must be the uid of a unit of the world`);
    // A body of a robot (docs/formats.md § a robot of bodies): it draws these nodes of its unit's model.
    if (b.nodes !== undefined && !(b.unit !== undefined && Array.isArray(b.nodes) && b.nodes.length && b.nodes.every(n => typeof n === 'string' && n)))
        throw Error(`body ${b.id}: nodes names nodes of the model of its unit (a body with nodes names its unit)`);
    // The published mass properties: the centre of mass in the body's frame, the principal moments and their axes.
    if (b.inertia !== undefined) {
        unknown(b.inertia ?? {}, ['com', 'principal', 'frame'], `body ${b.id} inertia`);
        if (b.mass === undefined)
            throw Error(`body ${b.id}: inertia goes with its mass`);
        if (!(vec(b.inertia.principal, 3) && b.inertia.principal.every(x => x > 0)))
            throw Error(`body ${b.id}: inertia.principal is three positive moments (kg m²)`);
        if (b.inertia.com !== undefined && !vec(b.inertia.com, 3))
            throw Error(`body ${b.id}: inertia.com is [x, y, z] (metres, body frame)`);
        if (b.inertia.frame !== undefined && !(vec(b.inertia.frame, 4) && Math.abs(Math.hypot(...b.inertia.frame) - 1) < 1e-3))
            throw Error(`body ${b.id}: inertia.frame is a unit quaternion [x, y, z, w]`);
    }
}
/** A region of a grid: a disc `at` [i, j] with radius `r` (cells), or a rectangle `rect` [i0, j0, i1, j1] (inclusive). */
function validRegion(r) {
    return (Array.isArray(r?.at) && r.at.length === 2 && r.at.every(finite) && isNum(r.r)) || (Array.isArray(r?.rect) && r.rect.length === 4 && r.rect.every(Number.isInteger));
}
function validateGrid(g) {
    unknown(g, ['id', 'kind', 'size', 'cell', 'time_scale', 'diffusivity', 'decay', 'du', 'dv', 'feed', 'kill', 'speed', 'damping', 'boundary', 'boundary_value', 'init', 'sources', 'record', 'at', 'velocity', 'viscosity', 'buoyancy', 'vorticity', 'iterations', 'materials', 'electrodes', 'permittivity', 'conductivity', 'tolerance', 'loss', 'ambient', 'cell_conductivity', 'cell_loss', 'cell_source'], `grid ${g.id}`);
    if (!GRIDS.includes(g.kind))
        throw Error(`grid ${g.id}: kind must be one of ${GRIDS.join(', ')}`);
    if (!(Array.isArray(g.size) && g.size.length === 2 && g.size.every(n => Number.isInteger(n) && n >= 3 && n <= 4096)))
        throw Error(`grid ${g.id}: size [nx, ny] must be integers from 3 to 4096`);
    pos(g.cell, `grid ${g.id}: cell (metres per cell)`);
    if (g.time_scale !== undefined)
        pos(g.time_scale, `grid ${g.id}: time_scale`);
    if (g.boundary !== undefined && !BOUNDARIES.includes(g.boundary))
        throw Error(`grid ${g.id}: boundary must be one of ${BOUNDARIES.join(', ')}`);
    if (g.boundary === 'open' && !['wave', 'fluid', 'em'].includes(g.kind))
        throw Error(`grid ${g.id}: an open boundary belongs to wave, fluid and em grids`);
    const need = { diffusion: ['diffusivity'], 'reaction-diffusion': ['du', 'dv', 'feed', 'kill'], wave: ['speed'], fluid: ['viscosity'], em: [], potential: [] }[g.kind];
    for (const k of need)
        if (!isNum(g[k]))
            throw Error(`grid ${g.id}: ${g.kind} needs ${need.join(', ')}`);
    const only = (keys, kinds) => { for (const k of keys)
        if (g[k] !== undefined && !kinds.includes(g.kind))
            throw Error(`grid ${g.id}: ${k} belongs to ${kinds.join(' and ')} grids`); };
    only(['velocity'], ['diffusion']);
    only(['viscosity', 'buoyancy', 'vorticity'], ['fluid']);
    only(['iterations'], ['fluid', 'potential']);
    only(['electrodes', 'tolerance', 'loss', 'ambient', 'cell_conductivity', 'cell_loss', 'cell_source'], ['potential']);
    // Per-cell maps (a program's plate: each cell's conductivity x thickness, loss and source density), row by row.
    for (const k of ['cell_conductivity', 'cell_loss', 'cell_source'])
        if (g[k] !== undefined && !(Array.isArray(g[k]) || ArrayBuffer.isView(g[k])) || (g[k] !== undefined && (g[k].length !== g.size[0] * g.size[1] || !Array.from(g[k]).every(finite))))
            throw Error(`grid ${g.id}: ${k} is one number per cell (${g.size[0] * g.size[1]}), row by row`);
    nonneg(g.loss, `grid ${g.id}: loss`);
    if (g.ambient !== undefined && !isNum(g.ambient))
        throw Error(`grid ${g.id}: ambient must be a number`);
    nonneg(g.tolerance, `grid ${g.id}: tolerance`);
    only(['permittivity'], ['em', 'potential']);
    only(['conductivity'], ['em', 'potential']);
    only(['materials'], ['fluid', 'em', 'potential', 'diffusion']);
    if (g.velocity !== undefined && !isVec(g.velocity, 2))
        throw Error(`grid ${g.id}: velocity must be [vx, vy] in m/s`);
    for (const k of ['viscosity', 'diffusivity', 'decay', 'damping', 'vorticity'])
        nonneg(g[k], `grid ${g.id}: ${k}`);
    if (g.iterations !== undefined)
        intIn(g.iterations, 1, 2000, `grid ${g.id}: iterations`);
    for (const k of ['permittivity', 'conductivity'])
        if (g[k] !== undefined)
            nonneg(g[k], `grid ${g.id}: ${k}`);
    const gEvery = recordEvery(g.record, `grid ${g.id}`), [rx, ry] = gEvery ? recordedSize(g.size, gEvery) : [0, 0];
    if (rx * ry > MAX_RECORDED_CELLS)
        throw Error(`grid ${g.id}: ${rx * ry} recorded cells is more than ${MAX_RECORDED_CELLS}: record every n-th cell (record: { every: ${Math.ceil(Math.sqrt(g.size[0] * g.size[1] / MAX_RECORDED_CELLS))} }), shrink it or set record: false`);
    for (const [i, src] of (g.sources ?? []).entries()) {
        unknown(src ?? {}, ['at', 'rate', 'r', 'velocity', 'waveform', 'frequency', 'amplitude'], `grid ${g.id} source ${i + 1}`);
        if (!(Array.isArray(src?.at) && src.at.length === 2 && src.at.every(Number.isInteger)) || !isExpr(src.rate ?? (g.kind === 'em' ? 1 : undefined)))
            throw Error(`grid ${g.id}: source ${i + 1} needs at [i, j] and rate (a number or an equation)`);
        if (src.velocity !== undefined && !(g.kind === 'fluid' && isVec(src.velocity, 2)))
            throw Error(`grid ${g.id}: source ${i + 1}: velocity [vx, vy] belongs to a fluid grid's source`);
        if (src.waveform !== undefined && !(g.kind === 'em' || g.kind === 'wave') )
            throw Error(`grid ${g.id}: source ${i + 1}: a waveform belongs to em and wave grids`);
        if (src.waveform !== undefined && !WAVEFORMS.includes(src.waveform))
            throw Error(`grid ${g.id}: source ${i + 1}: waveform must be one of ${WAVEFORMS.join(', ')}`);
        if (src.waveform !== undefined && src.waveform !== 'step')
            pos(src.frequency, `grid ${g.id}: source ${i + 1}: frequency (Hz)`);
        if (src.r !== undefined)
            pos(src.r, `grid ${g.id}: source ${i + 1}: r (cells)`);
    }
    for (const [i, bl] of (g.init?.blobs ?? []).entries())
        if (!(Array.isArray(bl?.at) && bl.at.length === 2 && bl.at.every(finite)) || !isNum(bl.r) || !isNum(bl.value ?? 1))
            throw Error(`grid ${g.id}: blob ${i + 1} needs at [i, j], r (cells) and value`);
    for (const [i, m] of (g.materials ?? []).entries()) {
        unknown(m ?? {}, ['at', 'r', 'rect', 'solid', 'permittivity', 'conductivity', 'diffusivity', 'loss'], `grid ${g.id} material ${i + 1}`);
        if (!validRegion(m))
            throw Error(`grid ${g.id}: material ${i + 1} needs a region: at [i, j] and r, or rect [i0, j0, i1, j1]`);
        for (const k of ['permittivity', 'conductivity', 'diffusivity', 'loss'])
            nonneg(m[k], `grid ${g.id}: material ${i + 1}: ${k}`);
        if (m.solid !== undefined && typeof m.solid !== 'boolean')
            throw Error(`grid ${g.id}: material ${i + 1}: solid is true or false`);
    }
    for (const [i, el] of (g.electrodes ?? []).entries()) {
        unknown(el ?? {}, ['at', 'r', 'rect', 'potential'], `grid ${g.id} electrode ${i + 1}`);
        if (!validRegion(el) || !isExpr(el.potential))
            throw Error(`grid ${g.id}: electrode ${i + 1} needs a region and a potential (volts, a number or an equation)`);
    }
}
function validateParticles(p, body, sets = new Map()) {
    unknown(p, ['id', 'kind', 'max', 'radius', 'mass', 'init', 'sources', 'bounds', 'ground', 'collide', 'record', 'color', 'damping', 'iterations', 'friction', 'rest_density', 'viscosity', 'cloth', 'rod', 'soft', 'stiffness', 'bend', 'time_scale', 'epsilon', 'sigma', 'cutoff', 'box', 'temperature', 'thermostat', 'bonds', 'growth', 'divide_at', 'adhesion', 'drag', 'plane', 'launches', 'seed'], `particles ${p.id}`);
    if (!PARTICLES.includes(p.kind))
        throw Error(`particles ${p.id}: kind must be one of ${PARTICLES.join(', ')}`);
    const where = `particles ${p.id}`;
    const fixedCount = p.kind === 'rod' ? (Array.isArray(p.rod?.strands) && p.rod.strands.every(Array.isArray) ? rodNodeCount(p.rod) : 0) : p.kind === 'cloth' ? (p.cloth?.mesh ? p.cloth.mesh.vertices?.length / 3 : p.cloth?.n?.[0] * p.cloth?.n?.[1]) : p.kind === 'soft' ? (p.soft ? (p.soft.mesh ? p.soft.mesh.vertices?.length / 3 : p.soft.n?.reduce?.((a, b) => a * b, 1)) : p.init?.points?.length) : undefined;
    if (fixedCount === undefined)
        intIn(p.max, 1, 65536, `${where}: max (the most particles at once)`);
    if (p.kind === 'rod') {
        if (p.radius !== undefined)
            pos(p.radius, `${where}: radius (metres: its contact radius; absent, its section's)`);
    }
    else
        pos(p.radius, `${where}: radius (metres)`);
    for (const k of ['mass', 'damping', 'friction', 'rest_density', 'viscosity', 'stiffness', 'bend', 'epsilon', 'sigma', 'cutoff', 'temperature', 'growth', 'divide_at', 'adhesion', 'drag'])
        nonneg(p[k], `${where}: ${k}`);
    if (p.time_scale !== undefined)
        pos(p.time_scale, `${where}: time_scale`);
    if (p.iterations !== undefined)
        intIn(p.iterations, 1, 100, `${where}: iterations`);
    if (p.seed !== undefined && !(Number.isInteger(p.seed) && p.seed >= 0))
        throw Error(`${where}: seed must be a non-negative integer`);
    if (p.bounds !== undefined && !(Array.isArray(p.bounds) && p.bounds.length === 2 && p.bounds.every(b => isVec(b, 3))))
        throw Error(`${where}: bounds must be [[x0, y0, z0], [x1, y1, z1]] (walls, metres)`);
    if (p.ground !== undefined && typeof p.ground !== 'boolean')
        throw Error(`${where}: ground is true or false`);
    const deformable = id => id !== p.id && (sets.get(id) === 'cloth' || sets.get(id) === 'rod');
    if (p.collide !== undefined && !(Array.isArray(p.collide) && p.collide.every(id => body.has(id) || ((p.kind === 'cloth' || p.kind === 'rod') && deformable(id)))))
        throw Error(`${where}: collide must name bodies${p.kind === 'cloth' || p.kind === 'rod' ? ', or other cloth and rod sets' : ''}`);
    if (p.color !== undefined && !(vec(p.color, 3) && p.color.every(x => x >= 0 && x <= 1)))
        throw Error(`${where}: color must be [r, g, b] in 0..1`);
    if (p.plane !== undefined && typeof p.plane !== 'boolean')
        throw Error(`${where}: plane is true or false (a monolayer in z = its start)`);
    const init = p.init;
    if (init !== undefined) {
        unknown(init, ['box', 'count', 'lattice', 'points', 'velocity'], `${where} init`);
        const ways = ['box', 'lattice', 'points'].filter(k => init[k] !== undefined);
        if (ways.length !== 1)
            throw Error(`${where}: init is one of box (with count), lattice or points`);
        if (init.box !== undefined && !(Array.isArray(init.box) && init.box.length === 2 && init.box.every(b => isVec(b, 3)) && Number.isInteger(init.count) && init.count >= 1))
            throw Error(`${where}: init.box [[x0, y0, z0], [x1, y1, z1]] needs count`);
        if (init.lattice !== undefined && !(isVec(init.lattice.at, 3) && Array.isArray(init.lattice.n) && init.lattice.n.length === 3 && init.lattice.n.every(n => Number.isInteger(n) && n >= 1) && isNum(init.lattice.spacing)))
            throw Error(`${where}: init.lattice needs at [x, y, z], n [nx, ny, nz] and spacing (metres)`);
        if (init.points !== undefined && !(Array.isArray(init.points) && init.points.every(q => isVec(q, 3))))
            throw Error(`${where}: init.points must be [[x, y, z], …]`);
        if (init.velocity !== undefined && !isVec(init.velocity, 3))
            throw Error(`${where}: init.velocity must be [vx, vy, vz]`);
    }
    for (const [i, src] of (p.sources ?? []).entries()) {
        unknown(src ?? {}, ['at', 'dir', 'speed', 'rate', 'spread'], `${where} source ${i + 1}`);
        if (!isVec(src?.at, 3) || !isExpr(src.rate) || (src.dir !== undefined && !isVec(src.dir, 3)))
            throw Error(`${where}: source ${i + 1} needs at [x, y, z] and rate (particles per second, a number or an equation); dir [x, y, z] is optional`);
        nonneg(src.speed, `${where}: source ${i + 1}: speed`);
        nonneg(src.spread, `${where}: source ${i + 1}: spread`);
    }
    if (p.kind === 'cloth') {
        const c = p.cloth;
        unknown(c ?? {}, ['at', 'size', 'n', 'axes', 'pin', 'hold', 'mesh', 'direction', 'rest_scale', 'fabric', 'loads', 'forces', 'max_substeps', 'fold', 'solver', 'nedo'], `${where} cloth`);
        if (c.solver !== undefined && c.solver !== 'vbd' && c.solver !== 'nedo')
            throw Error(`${where}: cloth.solver is "vbd" (default) or "nedo"`);
        if (c.fold !== undefined && c.fold !== 'mesh' && c.fold !== 'fabric')
            throw Error(`${where}: cloth.fold is "mesh" (no fold tighter than its cells, the default) or "fabric" (its fabric's bending at any mesh)`);
        if (c.max_substeps !== undefined)
            intIn(c.max_substeps, 1, 1024, `${where}: cloth.max_substeps`);
        for (const k of ['mass', 'stiffness', 'bend'])
            if (p[k] !== undefined)
                throw Error(`${where}: a cloth states its fabric in SI units (cloth.fabric: density kg/m², stretch N/m, shear N/m, bend N·m), not ${k}`);
        let count;
        if (c?.mesh !== undefined) {
            // A cloth of any triangle mesh: a particle per vertex, a membrane per triangle.
            const m = c.mesh;
            unknown(m ?? {}, ['vertices', 'indices', 'uv', 'rest'], `${where} cloth mesh`);
            if (!(Array.isArray(m?.vertices) && m.vertices.length >= 9 && m.vertices.length % 3 === 0 && m.vertices.length <= 3 * 65536 && m.vertices.every(finite) && Array.isArray(m.indices) && m.indices.length % 3 === 0 && m.indices.every(i => Number.isInteger(i) && i >= 0 && i < m.vertices.length / 3)))
                throw Error(`${where}: cloth.mesh needs vertices [x, y, z, …] (metres) and indices naming them, three per triangle`);
            count = m.vertices.length / 3;
            if (m.uv !== undefined && !(Array.isArray(m.uv) && m.uv.length === 2 * m.indices.length && m.uv.every(finite)))
                throw Error(`${where}: cloth.mesh.uv is [u, v] per triangle corner, in indices order (its u axis is the fabric's u direction)`);
            if (m.rest !== undefined && !(Array.isArray(m.rest) && m.rest.length === m.vertices.length && m.rest.every(finite)))
                throw Error(`${where}: cloth.mesh.rest is the fabric's rest shape, [x, y, z] per vertex of the mesh (metres)`);
            if (c.at !== undefined || c.size !== undefined || c.n !== undefined || c.axes !== undefined)
                throw Error(`${where}: a mesh cloth has no at, size, n or axes`);
            if (c.pin !== undefined && !(c.pin === 'none' || (Array.isArray(c.pin) && c.pin.every(i => Number.isInteger(i) && i >= 0 && i < count))))
                throw Error(`${where}: a mesh cloth's pin is none or a list of vertex indices`);
        }
        else {
            if (!(isVec(c?.at, 3) && isVec(c.size, 2) && Array.isArray(c.n) && c.n.length === 2 && c.n.every(n => Number.isInteger(n) && n >= 2 && n <= 256)))
                throw Error(`${where}: cloth needs at [x, y, z] (a corner), size [w, h] (metres) and n [nx, ny] (2 to 256 each), or a mesh`);
            count = c.n[0] * c.n[1];
            if (c.axes !== undefined && !['xy', 'xz', 'yz'].includes(c.axes))
                throw Error(`${where}: cloth.axes is xy, xz or yz`);
            if (c.pin !== undefined && !(['none', 'top', 'corners', 'edge'].includes(c.pin) || (Array.isArray(c.pin) && c.pin.every(i => Number.isInteger(i) && i >= 0 && i < count))))
                throw Error(`${where}: cloth.pin is none, top, corners, edge or a list of particle indices`);
        }
        // Vertices held on a body (a skirt's waistband on the hips): each keeps its place in the body's frame where the
        // cloth starts, and goes where the body takes it, as a pin goes nowhere.
        for (const [i, h] of (c.hold ?? []).entries()) {
            unknown(h ?? {}, ['body', 'vertices'], `${where} cloth hold ${i + 1}`);
            if (!body.has(h?.body) || !(Array.isArray(h.vertices) && h.vertices.length && h.vertices.every(v => Number.isInteger(v) && v >= 0 && v < count)))
                throw Error(`${where}: cloth hold ${i + 1} is { body (a body of the scene), vertices: [i, …] }`);
        }
        if (c.hold !== undefined && !(Array.isArray(c.hold) && c.mesh))
            throw Error(`${where}: cloth.hold is a list of { body, vertices } of a mesh cloth`);
        if (c.direction !== undefined && !(isVec(c.direction, 3) && Math.hypot(...c.direction) > 0))
            throw Error(`${where}: cloth.direction is the fabric's u direction [x, y, z]`);
        if (c.rest_scale !== undefined && !(isVec(c.rest_scale, 2) && c.rest_scale.every(s => s > 0)))
            throw Error(`${where}: cloth.rest_scale is [su, sv] (the fabric's rest length per length of the mesh along u and v, above 0)`);
        if (c.fabric !== undefined) {
            const f = c.fabric;
            unknown(f ?? {}, ['density', 'stretch', 'shear', 'bend', 'yield', 'hardening'], `${where} cloth fabric`);
            if (f.yield !== undefined) {
                unknown(f.yield ?? {}, ['curvature'], `${where} fabric yield`);
                pos(f.yield?.curvature, `${where}: fabric.yield.curvature (1/m: past it a fold sets)`);
            }
            if (f.hardening !== undefined && !(f.hardening >= 0 && f.hardening < 1))
                throw Error(`${where}: fabric.hardening is the slope past yield over the elastic slope, 0 to below 1`);
            if (f.density !== undefined)
                pos(f.density, `${where}: fabric.density (kg/m²)`);
            nonneg(f.shear, `${where}: fabric.shear (N/m)`);
            nonneg(f.bend, `${where}: fabric.bend (N·m)`);
            if (f.stretch !== undefined)
                for (const curve of stretchPair(f.stretch)) {
                    const e = typeof curve === 'string' && isNum(curve) ? null : curveError(curve);
                    if (e)
                        throw Error(`${where}: fabric.stretch: ${e}; one for both directions or [u, v]`);
                }
        }
        for (const [i, l] of (c.loads ?? []).entries()) {
            unknown(l ?? {}, ['vertices', 'force'], `${where} cloth load ${i + 1}`);
            if (!(Array.isArray(l?.vertices) && l.vertices.every(v => Number.isInteger(v) && v >= 0 && v < count) && isVec(l.force, 3)))
                throw Error(`${where}: cloth load ${i + 1} is { vertices: [i, …], force: [fx, fy, fz] } (N on each vertex)`);
        }
        if (c.forces !== undefined) {
            if (!(c.forces === true || c.forces === false || (typeof c.forces === 'object' && c.forces !== null)))
                throw Error(`${where}: cloth.forces is true, false or { edges: false }`);
            if (typeof c.forces === 'object' && c.forces) {
                unknown(c.forces, ['edges'], `${where} cloth forces`);
                if (c.forces.edges !== undefined && typeof c.forces.edges !== 'boolean')
                    throw Error(`${where}: cloth.forces.edges is true or false`);
            }
            const counts = clothForceCounts(c);
            if (counts && counts.edges > MAX_RECORDED_EDGES)
                throw Error(`${where}: ${counts.edges} edges is more than a frame records (${MAX_RECORDED_EDGES}): forces: { edges: false }`);
        }
        if (c.nedo !== undefined)
            validateNedoOptions(c.nedo, `${where} cloth.nedo`, count, 'cloth');
    }
    else if (p.cloth !== undefined)
        throw Error(`${where}: cloth belongs to cloth particles`);
    if (p.kind === 'rod')
        validateRod(p, where, body);
    else if (p.rod !== undefined)
        throw Error(`${where}: rod belongs to rod particles`);
    if (p.kind === 'soft') {
        const c = p.soft;
        if (c === undefined) {
            // A soft body of any point cloud (a mesh's vertices): its rest shape is those points.
            if (!(Array.isArray(p.init?.points) && p.init.points.length >= 4))
                throw Error(`${where}: soft needs soft { at, half, n } (a lattice) or init.points (its rest shape, 4 or more)`);
        }
        else {
            unknown(c ?? {}, ['at', 'half', 'n', 'shape', 'solver', 'nedo', 'pin', 'mesh'], `${where} soft`);
            if (c.solver !== undefined && c.solver !== 'shape-matching' && c.solver !== 'nedo')
                throw Error(`${where}: soft.solver is "shape-matching" (default) or "nedo"`);
            let count;
            if (c.mesh !== undefined) {
                unknown(c.mesh ?? {}, ['vertices', 'tets'], `${where} soft mesh`);
                const V = c.mesh?.vertices, T = c.mesh?.tets;
                if (!(Array.isArray(V) && V.length >= 12 && V.length % 3 === 0 && V.length <= 3 * 65536 && V.every(finite) && Array.isArray(T) && T.length >= 4 && T.length % 4 === 0 && T.every(i => Number.isInteger(i) && i >= 0 && i < V.length / 3)))
                    throw Error(`${where}: soft.mesh needs vertices [x, y, z, …] (metres) and tets [i, j, k, l, …] (four vertex indices per tetrahedron)`);
                count = V.length / 3;
            }
            else {
                if (!(isVec(c?.at, 3) && isVec(c.half, 3) && Array.isArray(c.n) && c.n.length === 3 && c.n.every(n => Number.isInteger(n) && n >= 2 && n <= 32)))
                    throw Error(`${where}: soft needs at [x, y, z] (centre), half [hx, hy, hz] (metres) and n [nx, ny, nz] (2 to 32 each)`);
                if (c.shape !== undefined && !['box', 'sphere'].includes(c.shape))
                    throw Error(`${where}: soft.shape is box or sphere`);
                count = c.n[0] * c.n[1] * c.n[2];
            }
            if (c.pin !== undefined && !(Array.isArray(c.pin) && c.pin.every(i => Number.isInteger(i) && i >= 0 && i < count)))
                throw Error(`${where}: soft.pin is a list of vertex indices`);
            if (c.nedo !== undefined)
                validateNedoOptions(c.nedo, `${where} soft.nedo`, count, 'soft');
        }
    }
    else if (p.soft !== undefined)
        throw Error(`${where}: soft belongs to soft particles`);
    if (p.kind === 'molecular') {
        for (const k of ['epsilon', 'sigma', 'mass'])
            pos(p[k], `${where}: molecular ${k}`);
        if (p.box !== undefined && !isVec(p.box, 3))
            throw Error(`${where}: box [lx, ly, lz] (a periodic cell from the origin, metres)`);
        if (p.thermostat !== undefined) {
            unknown(p.thermostat, ['temperature', 'tau'], `${where} thermostat`);
            if (!isExpr(p.thermostat.temperature))
                throw Error(`${where}: thermostat.temperature (K, a number or an equation) required`);
            pos(p.thermostat.tau, `${where}: thermostat.tau (seconds)`);
        }
        if (p.bonds !== undefined && !(Array.isArray(p.bonds) && p.bonds.every(b => Array.isArray(b) && b.length === 4 && Number.isInteger(b[0]) && Number.isInteger(b[1]) && isNum(b[2]) && isNum(b[3]))))
            throw Error(`${where}: bonds are [i, j, rest (m), stiffness (N/m)]`);
    }
    else
        for (const k of ['epsilon', 'sigma', 'cutoff', 'box', 'thermostat', 'bonds'])
            if (p[k] !== undefined)
                throw Error(`${where}: ${k} belongs to molecular particles`);
    if (p.kind === 'cells') {
        for (const k of ['growth', 'divide_at', 'stiffness', 'drag'])
            pos(p[k], `${where}: cells ${k}`);
    }
    else
        for (const k of ['growth', 'divide_at', 'adhesion'])
            if (p[k] !== undefined)
                throw Error(`${where}: ${k} belongs to cells`);
    if (p.kind === 'pyro') {
        if (!(Array.isArray(p.launches) && p.launches.length >= 1))
            throw Error(`${where}: pyro needs launches`);
        for (const [i, l] of p.launches.entries()) {
            unknown(l ?? {}, ['t', 'at', 'vel', 'fuse', 'stars', 'speed', 'salt', 'burn', 'temperature'], `${where} launch ${i + 1}`);
            if (!(isNum(l?.t) && isVec(l.at, 3) && isVec(l.vel, 3) && isNum(l.fuse) && Number.isInteger(l.stars) && l.stars >= 1 && isNum(l.speed) && isNum(l.burn) && isNum(l.temperature)))
                throw Error(`${where}: launch ${i + 1} needs t, at, vel, fuse (s), stars, speed (m/s), burn (s) and temperature (K)`);
            if (l.salt !== undefined && !SALTS.includes(l.salt))
                throw Error(`${where}: launch ${i + 1}: salt must be one of ${SALTS.join(', ')}`);
        }
    }
    else if (p.launches !== undefined)
        throw Error(`${where}: launches belong to pyro particles`);
    const count = fixedCount ?? p.max;
    const pEvery = recordEvery(p.record, where), recorded = pEvery ? recordedSlots({ ...p, max: count }, pEvery)?.slots.length ?? count : 0;
    if (recorded > MAX_RECORDED_PARTICLES)
        throw Error(`${where}: ${recorded} recorded particles is more than ${MAX_RECORDED_PARTICLES}: record every n-th (record: { every: ${Math.ceil(count / MAX_RECORDED_PARTICLES)} }), lower max or set record: false`);
}
function validateNedoOptions(n, where, count, mode) {
    if (!n || typeof n !== 'object' || Array.isArray(n))
        throw Error(`${where}: must be an object`);
    const keys = mode === 'cloth'
        ? ['iterations', 'dat', 'query_radius', 'dat_gamma', 'contact_radius', 'contact_stiffness', 'body_contact_radius', 'body_contact_stiffness', 'friction_eps', 'damping_rate', 'filter_rings', 'edge_eps', 'cloth_friction', 'tri_ke', 'tri_ka', 'stitch', 'fracture', 'step_hz']
        : ['iterations', 'dat', 'query_radius', 'dat_gamma', 'contact_radius', 'contact_stiffness', 'body_contact_radius', 'body_contact_stiffness', 'friction_eps', 'damping_rate', 'filter_rings', 'edge_eps', 'cloth_friction', 'young_modulus', 'poisson_ratio', 'density', 'fracture', 'step_hz'];
    unknown(n, keys, where);
    if (n.iterations !== undefined)
        intIn(n.iterations, 1, 200, `${where}: iterations`);
    if (n.dat !== undefined && typeof n.dat !== 'boolean')
        throw Error(`${where}: dat is true or false`);
    if (n.query_radius !== undefined)
        pos(n.query_radius, `${where}: query_radius`);
    if (n.dat_gamma !== undefined && !(finite(n.dat_gamma) && n.dat_gamma > 0 && n.dat_gamma < 1))
        throw Error(`${where}: dat_gamma must be in (0, 1)`);
    for (const k of ['contact_radius', 'body_contact_radius', 'friction_eps', 'edge_eps'])
        if (n[k] !== undefined)
            pos(n[k], `${where}: ${k}`);
    for (const k of ['contact_stiffness', 'body_contact_stiffness', 'damping_rate', 'cloth_friction', 'tri_ke', 'tri_ka'])
        if (n[k] !== undefined)
            nonneg(n[k], `${where}: ${k}`);
    if (n.filter_rings !== undefined)
        intIn(n.filter_rings, 0, 8, `${where}: filter_rings`);
    if (n.young_modulus !== undefined)
        pos(n.young_modulus, `${where}: young_modulus (Pa)`);
    if (n.poisson_ratio !== undefined && !(finite(n.poisson_ratio) && n.poisson_ratio > 0 && n.poisson_ratio < 0.5))
        throw Error(`${where}: poisson_ratio must be in (0, 0.5)`);
    if (n.density !== undefined)
        pos(n.density, `${where}: density (kg/m³)`);
    if (n.step_hz !== undefined)
        pos(n.step_hz, `${where}: step_hz (Hz)`);
    if (n.fracture !== undefined) {
        unknown(n.fracture ?? {}, ['strain'], `${where} fracture`);
        pos(n.fracture?.strain, `${where}: fracture.strain`);
    }
    if (n.stitch !== undefined) {
        const s = n.stitch;
        const pairs = Array.isArray(s) ? s : s?.pairs;
        if (!Array.isArray(s)) {
            unknown(s ?? {}, ['pairs', 'stiffness'], `${where} stitch`);
            if (s.stiffness !== undefined)
                pos(s.stiffness, `${where}: stitch.stiffness`);
        }
        if (!Array.isArray(pairs))
            throw Error(`${where}: stitch needs pairs [[i, j], ...] or [[i, j, k, ratio], ...]`);
        for (let i = 0; i < pairs.length; i++) {
            const p = pairs[i];
            const ok2 = Array.isArray(p) && p.length === 2 && p.every(v => Number.isInteger(v) && v >= 0 && v < count);
            const ok4 = Array.isArray(p) && p.length === 4 && Number.isInteger(p[0]) && p[0] >= 0 && p[0] < count && Number.isInteger(p[1]) && p[1] >= 0 && p[1] < count && Number.isInteger(p[2]) && p[2] >= 0 && p[2] < count && finite(p[3]) && p[3] >= 0 && p[3] <= 1;
            if (!ok2 && !ok4)
                throw Error(`${where}: stitch pair ${i + 1} is [i, j] or [i, j, k, ratio] with valid vertex indices`);
        }
    }
}
const SECTION_KEYS = ['d', 'wall', 'w', 'h', 'layers'];
/** A rod section: { d } (a solid circle), { d, wall } (a tube), { w, h } (a rectangle: a ribbon), or { layers }. */
function sectionError(s, where, layered) {
    if (!(s && typeof s === 'object'))
        return `${where}: rod.section is { d } (a circle), { d, wall } (a tube), { w, h } (a ribbon) or { layers: [{ d, material }, …] } (metres)`;
    unknown(s, layered ? ['d', 'wall', 'w', 'h', 'material'] : SECTION_KEYS, `${where} rod section`);
    if (s.layers !== undefined) {
        if (!(Array.isArray(s.layers) && s.layers.length >= 1))
            return `${where}: rod.section.layers is [{ d, material }, …], from the centre out`;
        let inner = 0;
        for (const [i, L] of s.layers.entries()) {
            const e = sectionError(L, `${where} layer ${i + 1}`, true) ?? materialError(L.material, `${where} layer ${i + 1}`);
            if (e)
                return e;
            if (!(L.d > inner))
                return `${where}: layer ${i + 1}'s d is more than the one inside it (each layer is a ring out to its d)`;
            inner = L.d;
        }
        return null;
    }
    if (s.w !== undefined || s.h !== undefined)
        return isNum(s.w) && s.w > 0 && isNum(s.h) && s.h > 0 && s.d === undefined ? null : `${where}: a ribbon section is { w, h } (metres, above 0; w along d1)`;
    if (!(isNum(s.d) && s.d > 0))
        return `${where}: a round section is { d } or { d, wall } (metres, above 0)`;
    if (s.wall !== undefined && !(isNum(s.wall) && s.wall > 0 && 2 * s.wall <= s.d))
        return `${where}: a tube's wall is above 0 and at most half its d`;
    return null;
}
/** A rod's solid: { E (Pa), G (Pa) or nu, density (kg/m³), yield (Pa), hardening (0..1) }. */
function materialError(m, where) {
    if (!(m && typeof m === 'object'))
        return `${where}: a rod's material is { E (Pa), density (kg/m³), G or nu, yield (Pa), hardening }`;
    unknown(m, ['E', 'G', 'nu', 'density', 'yield', 'hardening'], `${where} material`);
    if (!(m.E > 0 && m.density > 0))
        return `${where}: a rod's material states E (Pa) and density (kg/m³), each above 0`;
    if (m.G !== undefined && !(m.G > 0))
        return `${where}: G (Pa) is above 0`;
    if (m.nu !== undefined && !(m.nu > -1 && m.nu < 0.5))
        return `${where}: nu is between −1 and 0.5`;
    if (m.yield !== undefined && !(m.yield > 0))
        return `${where}: yield (Pa) is above 0`;
    if (m.hardening !== undefined && !(m.hardening >= 0 && m.hardening < 1))
        return `${where}: hardening is the slope past yield over the elastic slope, 0 to below 1`;
    return null;
}
function validateRod(p, where, body) {
    const r = p.rod;
    unknown(r ?? {}, ['strands', 'rest', 'section', 'material', 'law', 'up', 'attach', 'sockets', 'pins', 'loads', 'forces', 'substeps', 'max_substeps', 'strand_contact'], `${where} rod`);
    if (r?.strand_contact !== undefined && typeof r.strand_contact !== 'boolean')
        throw Error(`${where}: rod.strand_contact is true (its strands meet each other) or false (guide strands: they pass through each other)`);
    for (const k of ['mass', 'stiffness', 'bend'])
        if (p[k] !== undefined)
            throw Error(`${where}: a rod states its law in SI units (rod.section with rod.material, or rod.law), not ${k}`);
    const strandsOk = s => Array.isArray(s) && s.length >= 1 && s.every(q => Array.isArray(q) && q.length >= 2 && q.every(v => isVec(v, 3)));
    if (!strandsOk(r?.strands))
        throw Error(`${where}: rod.strands is [[[x, y, z], …], …] (metres): each strand two points or more`);
    if (r.rest !== undefined && !(strandsOk(r.rest) && r.rest.length === r.strands.length && r.rest.every((s, i) => s.length === r.strands[i].length)))
        throw Error(`${where}: rod.rest is each strand's rest shape, as many points as the strand`);
    if (r.section === undefined)
        throw Error(`${where}: a rod needs its section (its contact radius, and with a material its law)`);
    const se = sectionError(r.section, where, false);
    if (se)
        throw Error(se);
    if (r.law !== undefined) {
        if (r.material !== undefined || r.section.layers !== undefined)
            throw Error(`${where}: a rod states its law, or its section's materials, not both`);
        unknown(r.law, ['density', 'stretch', 'bend', 'twist', 'yield', 'hardening'], `${where} rod law`);
        const e = rodLawError(r.law);
        if (e)
            throw Error(`${where}: ${e}`);
    }
    else if (r.section.layers === undefined) {
        const e = materialError(r.material, where);
        if (e)
            throw Error(e);
    }
    else if (r.material !== undefined)
        throw Error(`${where}: a layered section names each layer's material, not rod.material`);
    // One `up` for every strand, or one per strand (null: its own default), so ribbons laid every way share one set.
    const upOk = u => isVec(u, 3) && Math.hypot(...u) > 0;
    if (r.up !== undefined && !(upOk(r.up) || (Array.isArray(r.up) && r.up.length === (r.strands ?? []).length && r.up.every(u => u === null || upOk(u)))))
        throw Error(`${where}: rod.up is the section's d1 at the start [x, y, z], or one per strand ([x, y, z] or null)`);
    const count = rodNodeCount(r), ends = new Set();
    let n = 0;
    for (const s of r.strands) {
        ends.add(n);
        ends.add(n + s.length - 1);
        n += s.length;
    }
    for (const [i, a] of (r.attach ?? []).entries()) {
        unknown(a ?? {}, ['node', 'hold', 'body', 'at', 'axis', 'depth', 'retention', 'socket'], `${where} attach ${i + 1}`);
        if (!(Number.isInteger(a?.node) && ends.has(a.node)))
            throw Error(`${where}: attach ${i + 1}'s node is a strand's first or last node`);
        if (!ROD_HOLDS.includes(a.hold))
            throw Error(`${where}: attach ${i + 1}'s hold is ${ROD_HOLDS.join(', ')}`);
        if (!isVec(a.at, 3))
            throw Error(`${where}: attach ${i + 1} needs at [x, y, z] (metres: in the body's frame, or the world's)`);
        if (a.body !== undefined && !body.has(a.body))
            throw Error(`${where}: attach ${i + 1}'s body ${a.body} is no body of the scene`);
        if (a.hold !== 'pin' && !(isVec(a.axis, 3) && Math.hypot(...a.axis) > 0))
            throw Error(`${where}: attach ${i + 1} (${a.hold}) needs its axis: the direction the rod leaves the joint${a.hold === 'insert' ? ', into the socket' : ''}`);
        if (a.hold === 'insert') {
            if (!(isNum(a.depth) && a.depth > 0))
                throw Error(`${where}: attach ${i + 1}: a socket's depth (metres) is above 0`);
            if (!(isNum(a.retention) && a.retention >= 0))
                throw Error(`${where}: attach ${i + 1}: a socket's retention (N, the pull it holds against) is 0 or more`);
        }
        else if (a.depth !== undefined || a.retention !== undefined)
            throw Error(`${where}: attach ${i + 1}: depth and retention belong to an insert`);
    }
    // Where the set's free ends can be put while the world runs (the `seat` command, by `id`): a socket's mouth `at` and
    // its `axis` into it (metres, in its body's frame, else the world's), its depth and retention as an insert's.
    const socketIds = new Set();
    for (const [i, k] of (r.sockets ?? []).entries()) {
        unknown(k ?? {}, ['id', 'body', 'at', 'axis', 'depth', 'retention'], `${where} socket ${i + 1}`);
        if (typeof k?.id !== 'string' || !k.id || socketIds.has(k.id))
            throw Error(`${where}: socket ${i + 1} needs an id of its own`);
        socketIds.add(k.id);
        if (k.body !== undefined && !body.has(k.body))
            throw Error(`${where}: socket ${k.id}'s body ${k.body} is no body of the scene`);
        if (!isVec(k.at, 3) || !(isVec(k.axis, 3) && Math.hypot(...k.axis) > 0) || !(isNum(k.depth) && k.depth > 0) || !(isNum(k.retention) && k.retention >= 0))
            throw Error(`${where}: socket ${k.id} needs at, axis (into it), a depth above 0 and a retention of 0 or more (metres, N)`);
    }
    for (const [i, a] of (r.attach ?? []).entries())
        if (a.socket !== undefined && (a.hold !== 'insert' || !socketIds.has(a.socket)))
            throw Error(`${where}: attach ${i + 1}'s socket is the id of one of the set's sockets, for an insert`);
    for (const [i, pin] of (r.pins ?? []).entries()) {
        unknown(pin ?? {}, ['node', 'at'], `${where} rod pin ${i + 1}`);
        if (!(Number.isInteger(pin?.node) && pin.node >= 0 && pin.node < count))
            throw Error(`${where}: rod pin ${i + 1}'s node is one of the rod's ${count} nodes`);
        if (pin.at !== undefined && !isVec(pin.at, 3))
            throw Error(`${where}: rod pin ${i + 1}'s at is [x, y, z] (metres, the world's)`);
    }
    for (const [i, l] of (r.loads ?? []).entries()) {
        unknown(l ?? {}, ['nodes', 'force'], `${where} rod load ${i + 1}`);
        if (!(Array.isArray(l?.nodes) && l.nodes.every(v => Number.isInteger(v) && v >= 0 && v < count) && isVec(l.force, 3)))
            throw Error(`${where}: rod load ${i + 1} is { nodes: [i, …], force: [fx, fy, fz] } (N on each node)`);
    }
    if (r.forces !== undefined && typeof r.forces !== 'boolean')
        throw Error(`${where}: rod.forces is true or false`);
    if (r.substeps !== undefined)
        intIn(r.substeps, 1, 1024, `${where}: rod.substeps`);
    if (r.max_substeps !== undefined)
        intIn(r.max_substeps, 1, 1024, `${where}: rod.max_substeps`);
}
function validateSystem(y, scene, entities) {
    const where = `system ${y.id}`;
    if (!SYSTEMS.includes(y.kind))
        throw Error(`${where}: kind must be one of ${SYSTEMS.join(', ')}`);
    if (ECONOMIC_SYSTEMS.includes(y.kind)) {
        validateEconomy(y, scene, entities);
        if (y.record !== undefined && typeof y.record !== 'boolean')
            throw Error(`${where}: record is true or false`);
        return;
    }
    if (y.kind === 'society') {
        validateSociety(y);
        return;
    }
    if (y.kind === 'operations') {
        validateOps(y);
        return;
    }
    if (y.method !== undefined && !METHODS.includes(y.method))
        throw Error(`${where}: method must be one of ${METHODS.join(', ')}`);
    if (y.substeps !== undefined)
        intIn(y.substeps, 1, 10000, `${where}: substeps`);
    if (y.kind === 'ode') {
        unknown(y, ['id', 'kind', 'state', 'params', 'equations', 'method', 'record', 'substeps'], where);
        const names = Object.keys(y.state ?? {});
        if (!names.length || !names.every(n => NAME.test(n)) || !Object.values(y.state).every(isNum))
            throw Error(`${where}: state is { name: initial value } with plain names`);
        for (const n of names)
            if (typeof y.equations?.[n] !== 'string' && !finite(y.equations?.[n]))
                throw Error(`${where}: equations.${n} (the derivative of ${n}) required`);
        for (const n of Object.keys(y.equations ?? {}))
            if (!names.includes(n))
                throw Error(`${where}: equations.${n} names no state variable`);
        for (const [k, v] of Object.entries(y.params ?? {}))
            if (!NAME.test(k) || !isNum(v))
                throw Error(`${where}: params.${k} must be a number`);
    }
    else if (y.kind === 'reactions') {
        unknown(y, ['id', 'kind', 'species', 'reactions', 'temperature', 'method', 'record', 'substeps'], where);
        const names = Object.keys(y.species ?? {});
        if (!names.length || !names.every(n => NAME.test(n)) || !Object.values(y.species).every(isNum))
            throw Error(`${where}: species is { name: initial amount } with plain names`);
        if (y.temperature !== undefined && !isExpr(y.temperature))
            throw Error(`${where}: temperature (K) is a number or an equation`);
        if (!(Array.isArray(y.reactions) && y.reactions.length))
            throw Error(`${where}: reactions required`);
        for (const [i, r] of y.reactions.entries()) {
            unknown(r ?? {}, ['eq', 'k', 'A', 'Ea', 'k_rev', 'A_rev', 'Ea_rev'], `${where} reaction ${i + 1}`);
            const eq = parseReaction(r?.eq);
            for (const n of [...eq.left, ...eq.right].map(x => x.name))
                if (!names.includes(n))
                    throw Error(`${where}: reaction ${i + 1} names species ${n}, which is not in species`);
            if (!(r.k !== undefined ? isExpr(r.k) : isNum(r.A) && isNum(r.Ea)))
                throw Error(`${where}: reaction ${i + 1} needs k (a rate constant or an equation), or A and Ea (Arrhenius)`);
            if (eq.reversible && !(r.k_rev !== undefined ? isExpr(r.k_rev) : isNum(r.A_rev) && isNum(r.Ea_rev)))
                throw Error(`${where}: reaction ${i + 1} is reversible (<->): it needs k_rev, or A_rev and Ea_rev`);
            if (!eq.reversible && (r.k_rev ?? r.A_rev ?? r.Ea_rev) !== undefined)
                throw Error(`${where}: reaction ${i + 1}: a reverse rate belongs to a reversible reaction (<->)`);
        }
    }
    else if (y.kind === 'neurons') {
        unknown(y, ['id', 'kind', 'groups', 'connect', 'seed', 'record', 'substeps'], where);
        if (!(Array.isArray(y.groups) && y.groups.length))
            throw Error(`${where}: groups required`);
        const gids = new Set();
        let total = 0;
        for (const [i, g] of y.groups.entries()) {
            unknown(g ?? {}, ['id', 'count', 'a', 'b', 'c', 'd', 'input', 'noise'], `${where} group ${i + 1}`);
            if (!ID.test(g?.id ?? '') || gids.has(g.id))
                throw Error(`${where}: group ${i + 1} needs a unique id`);
            gids.add(g.id);
            intIn(g.count, 1, 4096, `${where}: group ${g.id} count`);
            for (const k of ['a', 'b', 'c', 'd'])
                if (!isNum(g[k]))
                    throw Error(`${where}: group ${g.id} needs a, b, c and d (Izhikevich)`);
            if (g.input !== undefined && !isExpr(g.input))
                throw Error(`${where}: group ${g.id}: input is a number or an equation`);
            nonneg(g.noise, `${where}: group ${g.id}: noise`);
            total += g.count;
        }
        if (y.record !== false && total > MAX_RECORDED_PARTICLES)
            throw Error(`${where}: ${total} neurons is more than ${MAX_RECORDED_PARTICLES}: fewer, or record: false`);
        for (const [i, c] of (y.connect ?? []).entries()) {
            unknown(c ?? {}, ['from', 'to', 'p', 'weight'], `${where} connection ${i + 1}`);
            if (!gids.has(c?.from) || !gids.has(c.to) || !isNum(c.p) || !isNum(c.weight) || (finite(c.p) && (c.p < 0 || c.p > 1)))
                throw Error(`${where}: connection ${i + 1} needs from and to (groups), p (0..1) and weight`);
        }
        if (y.seed !== undefined && !(Number.isInteger(y.seed) && y.seed >= 0))
            throw Error(`${where}: seed must be a non-negative integer`);
    }
    else {
        unknown(y, ['id', 'kind', 'nodes', 'edges', 'method', 'record', 'substeps'], where);
        const nodes = Object.keys(y.nodes ?? {});
        if (!nodes.length || !nodes.every(n => NAME.test(n)))
            throw Error(`${where}: nodes is { name: { C, p? } | { fixed } } with plain names`);
        if (nodes.includes('ground'))
            throw Error(`${where}: ground is the reference node (pressure 0) and is not declared`);
        for (const [n, v] of Object.entries(y.nodes)) {
            unknown(v ?? {}, ['C', 'p', 'fixed'], `${where} node ${n}`);
            if (v.fixed !== undefined ? !isExpr(v.fixed) || v.C !== undefined : !(isNum(v.C) && (!finite(v.C) || v.C > 0)))
                throw Error(`${where}: node ${n} is { C (compliance > 0), p? (initial) } or { fixed (a pressure, number or equation) }`);
        }
        const eids = new Set();
        if (!(Array.isArray(y.edges) && y.edges.length))
            throw Error(`${where}: edges required`);
        for (const [i, e] of y.edges.entries()) {
            unknown(e ?? {}, ['id', 'from', 'to', 'R', 'L', 'flow', 'valve'], `${where} edge ${i + 1}`);
            if (!NAME.test(e?.id ?? '') || eids.has(e.id) || nodes.includes(e.id))
                throw Error(`${where}: edge ${i + 1} needs a unique plain id (not a node's name)`);
            eids.add(e.id);
            for (const k of ['from', 'to'])
                if (!(nodes.includes(e[k]) || e[k] === 'ground'))
                    throw Error(`${where}: edge ${e.id}: ${k} must name a node (or ground)`);
            if (e.flow !== undefined ? !isExpr(e.flow) || e.R !== undefined || e.L !== undefined : !(isNum(e.R) && (!finite(e.R) || e.R > 0)))
                throw Error(`${where}: edge ${e.id} is { R (> 0), L? } or { flow (a flow source, number or equation) }`);
            nonneg(e.L, `${where}: edge ${e.id}: L`);
            if (e.valve !== undefined && (typeof e.valve !== 'boolean' || e.flow !== undefined))
                throw Error(`${where}: edge ${e.id}: valve (true: flow only from → to) belongs to a resistive edge`);
            if (e.valve && e.L)
                throw Error(`${where}: edge ${e.id}: a valve edge has no inertance`);
        }
    }
    if (y.record !== undefined && typeof y.record !== 'boolean')
        throw Error(`${where}: record is true or false`);
}
function validateOptics(o) {
    if (o.kind === 'rays3d')
        return validateOptics3d(o);
    const where = `optics ${o.id}`;
    unknown(o, ['id', 'kind', 'sources', 'elements', 'detectors', 'bounces', 'record'], where);
    if (o.kind !== 'rays')
        throw Error(`${where}: kind must be rays or rays3d`);
    if (!(Array.isArray(o.sources) && o.sources.length))
        throw Error(`${where}: sources required`);
    for (const [i, s] of o.sources.entries()) {
        unknown(s ?? {}, ['at', 'dir', 'rays', 'spread', 'width', 'wavelength', 'power'], `${where} source ${i + 1}`);
        if (!isVec(s?.at, 2, isExpr) || !isExpr(s.dir))
            throw Error(`${where}: source ${i + 1} needs at [x, y] and dir (an angle, radians; numbers or equations)`);
        intIn(s.rays ?? 1, 1, 4096, `${where}: source ${i + 1}: rays`);
        if (s.spread !== undefined && s.width !== undefined)
            throw Error(`${where}: source ${i + 1}: spread (a fan) or width (a beam), not both`);
        for (const k of ['spread', 'width', 'power'])
            nonneg(s[k], `${where}: source ${i + 1}: ${k}`);
        if (s.wavelength !== undefined && !(isNum(s.wavelength) && (!finite(s.wavelength) || (s.wavelength >= 200 && s.wavelength <= 2000))))
            throw Error(`${where}: source ${i + 1}: wavelength is in nanometres, 200 to 2000`);
    }
    for (const [i, e] of (o.elements ?? []).entries()) {
        if (!ELEMENTS.includes(e?.type))
            throw Error(`${where}: element ${i + 1}: type must be one of ${ELEMENTS.join(', ')}`);
        if (e.type === 'lens') {
            unknown(e, ['id', 'type', 'at', 'angle', 'aperture', 'focal'], `${where} element ${i + 1}`);
            if (!isVec(e.at, 2, isExpr) || !isExpr(e.angle ?? 0) || !isNum(e.aperture) || !isExpr(e.focal))
                throw Error(`${where}: lens ${i + 1} needs at [x, y], aperture (m), focal (m); angle (radians, the lens's axis) is optional`);
        }
        else if (e.type === 'glass') {
            unknown(e, ['id', 'type', 'points', 'n', 'cauchy_b', 'coated', 'absorption'], `${where} element ${i + 1}`);
            if (e.coated !== undefined && typeof e.coated !== 'boolean')
                throw Error(`${where}: glass ${i + 1}: coated is true or false`);
            nonneg(e.absorption, `${where}: glass ${i + 1}: absorption (1/m)`);
            if (!(Array.isArray(e.points) && e.points.length >= 3 && e.points.every(p => isVec(p, 2))) || !isNum(e.n))
                throw Error(`${where}: glass ${i + 1} needs points (a polygon, [x, y] each, at least 3) and n`);
            nonneg(e.cauchy_b, `${where}: glass ${i + 1}: cauchy_b`);
        }
        else {
            unknown(e, ['id', 'type', 'from', 'to'], `${where} element ${i + 1}`);
            if (!isVec(e.from, 2, isExpr) || !isVec(e.to, 2, isExpr))
                throw Error(`${where}: ${e.type} ${i + 1} needs from [x, y] and to [x, y]`);
        }
    }
    const dids = new Set();
    for (const [i, d] of (o.detectors ?? []).entries()) {
        unknown(d ?? {}, ['id', 'from', 'to', 'bins'], `${where} detector ${i + 1}`);
        if (!NAME.test(d?.id ?? '') || dids.has(d.id))
            throw Error(`${where}: detector ${i + 1} needs a unique plain id`);
        dids.add(d.id);
        if (!isVec(d.from, 2, isExpr) || !isVec(d.to, 2, isExpr))
            throw Error(`${where}: detector ${d.id} needs from [x, y] and to [x, y]`);
        intIn(d.bins ?? 64, 1, 1024, `${where}: detector ${d.id}: bins`);
    }
    if (o.bounces !== undefined)
        intIn(o.bounces, 1, 256, `${where}: bounces`);
}
/** A 3-D bench (`kind: rays3d`): rays in space, glass with an index and an optional participating medium. */
function validateOptics3d(o) {
    const where = `optics ${o.id}`;
    unknown(o, ['id', 'kind', 'sources', 'elements', 'detectors', 'bounces', 'record', 'seed'], where);
    if (!(Array.isArray(o.sources) && o.sources.length))
        throw Error(`${where}: sources required`);
    for (const [i, s] of o.sources.entries()) {
        unknown(s ?? {}, ['at', 'dir', 'rays', 'spread', 'width', 'wavelength', 'power'], `${where} source ${i + 1}`);
        if (!isVec(s?.at, 3, isExpr) || !isVec(s.dir, 3, isExpr))
            throw Error(`${where}: source ${i + 1} needs at [x, y, z] and dir [dx, dy, dz] (numbers or equations)`);
        intIn(s.rays ?? 1, 1, 4096, `${where}: source ${i + 1}: rays`);
        if (s.spread !== undefined && s.width !== undefined)
            throw Error(`${where}: source ${i + 1}: spread (a cone) or width (a beam), not both`);
        for (const k of ['spread', 'width', 'power'])
            nonneg(s[k], `${where}: source ${i + 1}: ${k}`);
        if (s.wavelength !== undefined && !(isNum(s.wavelength) && (!finite(s.wavelength) || (s.wavelength >= 200 && s.wavelength <= 2000))))
            throw Error(`${where}: source ${i + 1}: wavelength is in nanometres, 200 to 2000`);
    }
    for (const [i, e] of (o.elements ?? []).entries()) {
        if (!ELEMENTS.includes(e?.type))
            throw Error(`${where}: element ${i + 1}: type must be one of ${ELEMENTS.join(', ')}`);
        if (e.type === 'lens') {
            unknown(e, ['id', 'type', 'at', 'axis', 'aperture', 'focal'], `${where} element ${i + 1}`);
            if (!isVec(e.at, 3, isExpr) || !isVec(e.axis, 3, isExpr) || !isNum(e.aperture) || !isExpr(e.focal))
                throw Error(`${where}: lens ${i + 1} needs at [x, y, z], axis [dx, dy, dz], aperture (m) and focal (m)`);
            pos(e.aperture, `${where}: lens ${i + 1}: aperture`);
        }
        else if (e.type === 'glass') {
            unknown(e, ['id', 'type', 'shape', 'n', 'cauchy_b', 'coated', 'absorption', 'scattering'], `${where} element ${i + 1}`);
            const sh = e.shape;
            if (!(sh && (sh.type === 'sphere' || sh.type === 'box') && isVec(sh.at, 3, isExpr)))
                throw Error(`${where}: glass ${i + 1} needs a shape: { type: sphere, at [x, y, z], r } or { type: box, at [x, y, z], half [hx, hy, hz] }`);
            if (sh.type === 'sphere') {
                unknown(sh, ['type', 'at', 'r'], `${where} glass ${i + 1} shape`);
                if (!isNum(sh.r))
                    throw Error(`${where}: glass ${i + 1}: a sphere needs r (m)`);
                pos(sh.r, `${where}: glass ${i + 1}: r`);
            }
            else {
                unknown(sh, ['type', 'at', 'half'], `${where} glass ${i + 1} shape`);
                if (!isVec(sh.half, 3))
                    throw Error(`${where}: glass ${i + 1}: a box needs half [hx, hy, hz] (m)`);
                for (const h of sh.half)
                    pos(h, `${where}: glass ${i + 1}: half`);
            }
            if (!isNum(e.n))
                throw Error(`${where}: glass ${i + 1}: n (the refractive index) is required`);
            nonneg(e.cauchy_b, `${where}: glass ${i + 1}: cauchy_b`);
            nonneg(e.absorption, `${where}: glass ${i + 1}: absorption (1/m)`);
            if (e.coated !== undefined && typeof e.coated !== 'boolean')
                throw Error(`${where}: glass ${i + 1}: coated is true or false`);
            if (e.scattering !== undefined) {
                const sc = e.scattering;
                unknown(sc ?? {}, ['mfp', 'albedo', 'g'], `${where}: glass ${i + 1} scattering`);
                if (!isNum(sc?.mfp) || (finite(sc.mfp) && sc.mfp <= 0))
                    throw Error(`${where}: glass ${i + 1}: scattering needs mfp (the mean free path, metres, > 0)`);
                if (!finite(sc.albedo ?? NaN) || sc.albedo < 0 || sc.albedo > 1)
                    throw Error(`${where}: glass ${i + 1}: scattering albedo must be a number from 0 to 1`);
                if (!finite(sc.g ?? NaN) || sc.g < -1 || sc.g > 1)
                    throw Error(`${where}: glass ${i + 1}: scattering g (the mean cosine) must be a number from -1 to 1`);
            }
        }
        else {
            unknown(e, ['id', 'type', 'at', 'normal', 'radius'], `${where} element ${i + 1}`);
            if (!isVec(e.at, 3, isExpr) || !isVec(e.normal, 3, isExpr) || !isNum(e.radius))
                throw Error(`${where}: ${e.type} ${i + 1} needs at [x, y, z], normal [nx, ny, nz] and radius (m)`);
            pos(e.radius, `${where}: ${e.type} ${i + 1}: radius`);
        }
    }
    const dids = new Set();
    for (const [i, d] of (o.detectors ?? []).entries()) {
        unknown(d ?? {}, ['id', 'at', 'normal', 'u', 'half', 'bins'], `${where} detector ${i + 1}`);
        if (!NAME.test(d?.id ?? '') || dids.has(d.id))
            throw Error(`${where}: detector ${i + 1} needs a unique plain id`);
        dids.add(d.id);
        if (!isVec(d.at, 3, isExpr) || !isVec(d.normal, 3, isExpr) || !isVec(d.u, 3, isExpr) || !isVec(d.half, 2))
            throw Error(`${where}: detector ${d.id} needs at [x, y, z], normal [nx, ny, nz], u [ux, uy, uz] (its bins' axis) and half [hu, hv] (m)`);
        for (const h of d.half)
            pos(h, `${where}: detector ${d.id}: half`);
        intIn(d.bins ?? 64, 1, 1024, `${where}: detector ${d.id}: bins`);
    }
    if (o.bounces !== undefined)
        intIn(o.bounces, 1, 256, `${where}: bounces`);
    if (o.seed !== undefined && !(Number.isInteger(o.seed) && o.seed >= 0))
        throw Error(`${where}: seed must be a non-negative integer`);
}
/**
 * `2 A + B -> C` or `A <-> B`: { left: [{ name, n }], right: [{ name, n }], reversible }. A side may be `0` (nothing:
 * an inflow or a decay). Throws on anything else.
 */
export function parseReaction(eq) {
    if (typeof eq !== 'string')
        throw Error('a reaction is an equation like "2 A + B -> C"');
    const m = /^(.*?)(<->|->)(.*)$/.exec(eq);
    if (!m)
        throw Error(`reaction "${eq}": needs -> or <->`);
    const side = text => text.trim() === '0' ? [] : text.split('+').map(t => {
        const x = /^\s*(\d+(?:\.\d+)?)?\s*([A-Za-z_][A-Za-z0-9_]*)\s*$/.exec(t);
        if (!x)
            throw Error(`reaction "${eq}": "${t.trim()}" is not a species (with an optional count)`);
        return { name: x[2], n: x[1] ? Number(x[1]) : 1 };
    });
    return { left: side(m[1]), right: side(m[3]), reversible: m[2] === '<->' };
}
/**
 * The scene with every "$name" replaced by that parameter's value (`overrides` win over the file's own and must stay
 * inside min/max). Returns a new scene and its resolved `parameters` values. It never changes the file.
 */
export function resolveSim(scene, overrides = {}) {
    const params = scene.parameters ?? {}, values = {};
    for (const [k, p] of Object.entries(params)) {
        const v = overrides[k] ?? p.value;
        if (!finite(v) || (p.min !== undefined && v < p.min) || (p.max !== undefined && v > p.max))
            throw Error(`parameter ${k}: ${v} is outside ${p.min ?? '-inf'}..${p.max ?? 'inf'}`);
        values[k] = v;
    }
    for (const k of Object.keys(overrides))
        if (!(k in params))
            throw Error(`no parameter ${k}`);
    const sub = x => typeof x === 'string' && /^\$[A-Za-z_]\w*$/.test(x) ? values[x.slice(1)] : Array.isArray(x) ? x.map(sub) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, sub(v)])) : x;
    const { parameters: _p, ...rest } = scene;
    return { scene: sub(rest), values };
}
/** How many particles a set holds at most (a cloth and a soft body have a fixed count). */
export function particleCapacity(p) {
    return p.kind === 'rod' ? rodNodeCount(p.rod) : p.kind === 'cloth' ? (p.cloth.mesh ? p.cloth.mesh.vertices.length / 3 : p.cloth.n[0] * p.cloth.n[1]) : p.kind === 'soft' ? (p.soft ? (p.soft.mesh ? p.soft.mesh.vertices.length / 3 : p.soft.n[0] * p.soft.n[1] * p.soft.n[2]) : p.init.points.length) : p.max;
}
/** The names of what a system records and what an equation reads as `<system>.<name>`. */
export function systemState(y, scene = {}) {
    if (ECONOMIC_SYSTEMS.includes(y.kind))
        return economyState(y, scene);
    if (y.kind === 'society')
        return societyState(y);
    if (y.kind === 'operations')
        return opsState(y);
    if (y.kind === 'ode')
        return Object.keys(y.state);
    if (y.kind === 'reactions')
        return [...Object.keys(y.species), 'T'];
    if (y.kind === 'network')
        return [...Object.keys(y.nodes), ...y.edges.map(e => e.id)];
    return ['rate', 'v'];
}
/** Recorded values of a grid, by kind: the field names, each a full grid of cells. */
export const gridFields = kind => ({ 'reaction-diffusion': ['u', 'v'], fluid: ['dye', 'vx', 'vy'], em: ['ez'], potential: ['phi'] })[kind] ?? ['u'];
/**
 * The recording layout: which column of a frame is what. `frame[0]` is t (seconds since the run started).
 *
 * A frame lays out the bodies that move. A fixed body never moves (no command moves one: `move` takes a kinematic
 * body, a grab a dynamic one), so it has no columns: its pose is the scene's, `fixed` (metres, [x, y, z, qx, qy, qz,
 * qw]), which the stream records once (`simEncoding` `fixed`). Factory C's hall is 8,513 fixed bodies of 8,954: with
 * them in every frame a walk recorded 14 MB a second. Read a body's pose by `bodyPose`, which knows both.
 */
export function simLayout(scene) {
    const fields = ['t'], bodies = [], fixed = [], grids = [], systems = [], particles = [], optics = [], robots = [], aircraft = [];
    for (const b of scene.bodies ?? []) {
        if (b.type === 'fixed') {
            fixed.push({ id: b.id, pose: [...b.at, ...(b.rot ?? [0, 0, 0, 1])] });
            continue;
        }
        bodies.push({ id: b.id, at: fields.length });
        for (const k of ['x', 'y', 'z', 'qx', 'qy', 'qz', 'qw', 'vx', 'vy', 'vz', 'wx', 'wy', 'wz'])
            fields.push(`body.${b.id}.${k}`);
    }
    // Each robot: every joint's angle, velocity and target, then the tool's pose and the body it holds (its index in
    // the layout's bodies that move, -1 for none). The joints are in the order the scene lists them.
    for (const r of scene.robots ?? []) {
        const joints = Object.keys(r.joints ?? {});
        robots.push({ id: r.id, at: fields.length, joints });
        for (const f of robotFields(joints))
            fields.push(`robot.${r.id}.${f}`);
    }
    // Each aircraft: its pose, its air data, its throttle and inputs, its thrust and energy (sim-flight.js AIRCRAFT_FIELDS).
    for (const a of scene.aircraft ?? []) {
        aircraft.push({ id: a.id, at: fields.length });
        for (const f of AIRCRAFT_FIELDS)
            fields.push(`aircraft.${a.id}.${f}`);
    }
    for (const g of scene.grids ?? []) {
        const every = recordEvery(g.record);
        if (!every)
            continue;
        // A grid recorded every n-th cell is a grid of its own size: `size` is what a frame holds, row by row.
        const size = recordedSize(g.size, every), n = size[0] * size[1], names = gridFields(g.kind);
        grids.push({ id: g.id, at: fields.length, cells: n, size, every, fields: names, kind: g.kind });
        for (const f of names)
            for (let i = 0; i < n; i++)
                fields.push(`grid.${g.id}.${f}.${i}`);
    }
    for (const p of scene.particles ?? []) {
        const every = recordEvery(p.record);
        if (!every)
            continue;
        // Recorded every n-th slot, or a cloth sheet's lattice (`recordedSlots`): `count` is how many recorded slots are alive.
        const picked = recordedSlots(p, every), max = picked ? picked.slots.length : particleCapacity(p);
        particles.push({ id: p.id, at: fields.length, max, every, kind: p.kind, per: PARTICLE_FIELDS.length, ...(picked ? { slots: picked.slots } : {}), ...(picked?.lattice ? { lattice: picked.lattice } : {}) });
        fields.push(`part.${p.id}.count`);
        for (let i = 0; i < max; i++)
            for (const k of PARTICLE_FIELDS)
                fields.push(`part.${p.id}.${i}.${k}`);
    }
    // A cloth that records its forces: per body it names, the net force on it (N), the normal force it presses with (N)
    // and the area it touches (m²); per pin, its reaction on the cloth (N); per recorded slot, the force its supports
    // give that particle (N); per edge, its tension (N). Its particles' s is their contact pressure (Pa) and tag the
    // body they touch (its index in collide; -1 the ground plane or a wall; -2 nothing).
    const cloths = [], bodyIds = new Set((scene.bodies ?? []).map(b => b.id));
    for (const p of scene.particles ?? []) {
        const counts = p.kind === 'cloth' ? clothForceCounts(p.cloth) : null;
        if (!counts)
            continue;
        const every = recordEvery(p.record), picked = every ? recordedSlots(p, every) : null, slots = !every ? 0 : picked ? picked.slots.length : particleCapacity(p), bodies = (p.collide ?? []).filter(id => bodyIds.has(id));
        cloths.push({ id: p.id, at: fields.length, bodies, pins: counts.pins, slots, every: every || 1, ...(picked ? { pick: picked.slots } : {}), edges: counts.edges });
        for (const b of bodies)
            for (const k of ['fx', 'fy', 'fz', 'press', 'area'])
                fields.push(`cloth.${p.id}.on.${b}.${k}`);
        for (let k = 0; k < counts.pins; k++)
            for (const c of ['fx', 'fy', 'fz'])
                fields.push(`cloth.${p.id}.pin.${k}.${c}`);
        for (let i = 0; i < slots; i++)
            for (const c of ['fx', 'fy', 'fz'])
                fields.push(`cloth.${p.id}.${i}.${c}`);
        for (let e = 0; e < counts.edges; e++)
            fields.push(`cloth.${p.id}.edge.${e}`);
    }
    // A rod that records its forces: per end, the force its hold gives it (N) and whether it still holds (1, or 0
    // once pulled out of its socket).
    const rods = [];
    for (const p of scene.particles ?? []) {
        const counts = p.kind === 'rod' ? rodForceCounts(p.rod) : null;
        if (!counts)
            continue;
        rods.push({ id: p.id, at: fields.length, ends: counts.ends });
        for (let k = 0; k < counts.ends; k++)
            for (const c of ['fx', 'fy', 'fz', 'held'])
                fields.push(`rod.${p.id}.end.${k}.${c}`);
    }
    for (const y of scene.systems ?? []) {
        if (y.record === false)
            continue;
        const state = systemState(y, scene), entry = { id: y.id, at: fields.length, state, kind: y.kind };
        for (const n of state)
            fields.push(`sys.${y.id}.${n}`);
        if (y.kind === 'neurons') {
            // Each neuron's membrane potential, then the time of its last spike (a raster reads each change of that time).
            const count = y.groups.reduce((a, g) => a + g.count, 0);
            entry.neurons = { at: fields.length, count };
            for (let i = 0; i < count; i++)
                fields.push(`sys.${y.id}.v.${i}`);
            for (let i = 0; i < count; i++)
                fields.push(`sys.${y.id}.spike.${i}`);
        }
        systems.push(entry);
    }
    for (const o of scene.optics ?? []) {
        if (o.record === false)
            continue;
        const entry = { id: o.id, at: fields.length, detectors: [] };
        for (const d of o.detectors ?? []) {
            const bins = d.bins ?? 64;
            entry.detectors.push({ id: d.id, at: fields.length, bins });
            for (let i = 0; i < bins; i++)
                fields.push(`opt.${o.id}.${d.id}.${i}`);
        }
        optics.push(entry);
    }
    // Each contact pair that reports: the points that touch, the normal force on its a side (N), how fast it slides (m/s), and the
    // force-weighted centre of the points (m; NaN while nothing touches).
    const contacts = [];
    for (const c of scene.contacts ?? []) {
        const names = (c.report ?? Object.keys(CONTACT_REPORTS)).flatMap(r => CONTACT_REPORTS[r]);
        if (!names.length)
            continue;
        contacts.push({ id: c.id, at: fields.length, values: names });
        for (const n of names)
            fields.push(`contact.${c.id}.${n}`);
    }
    // Every entity's state, then each prediction it made for this step and its error (actual − predicted; NaN before its first).
    const entities = [];
    for (const e of scene.entities ?? []) {
        const vars = Object.keys(e.state ?? {}), entry = { id: e.id, at: fields.length, vars, predictions: [] };
        for (const k of vars)
            fields.push(`ent.${e.id}.${k}`);
        for (const target of Object.keys(e.predicts ?? {})) {
            entry.predictions.push({ target, at: fields.length });
            fields.push(`pred.${e.id}.${target}`, `err.${e.id}.${target}`);
        }
        entities.push(entry);
    }
    // Each joint with a value: where it stands, counted from where it started, in the constraint's own coordinate (the
    // one its motor target and limits use: b's turn about the axis relative to a, radians, or b's slide along it,
    // metres); a cylindrical joint's slide is its `travel`. NaN while a mate has not engaged: not known, never zero.
    const joints = [];
    for (const c of scene.constraints ?? []) {
        const names = JOINT_VALUES[c.type];
        if (!names)
            continue;
        joints.push({ id: c.id, at: fields.length, type: c.type, values: names });
        for (const n of names)
            fields.push(`joint.${c.id}.${n}`);
        // Each further turn of a joint (`dofs`): its angle about its own axis, as a revolute's.
        for (const d of c.dofs ?? []) {
            joints.push({ id: d.id, at: fields.length, type: 'revolute', values: ['q'], of: c.id });
            fields.push(`joint.${d.id}.q`);
        }
    }
    const batteries = [];
    for (const b of scene.batteries ?? []) {
        batteries.push({ id: b.id, unit: b.unit, at: fields.length });
        for (const k of BATTERY_VALUES)
            fields.push(`battery.${b.id}.${k}`);
    }
    // Each person's face: its expression's units now (0 to 1).
    const faces = [];
    for (const f of scene.faces ?? []) {
        faces.push({ unit: f.unit, at: fields.length, names: f.names });
        for (const n of f.names)
            fields.push(`face.${f.unit}.${n}`);
    }
    return { fields, bodies, fixed, robots, aircraft, grids, systems, particles, cloths, rods, optics, contacts, entities, joints, batteries, faces };
}
/**
 * A body's pose at a frame laid out as `layout` (simLayout): `{ p, q }` (metres, a unit quaternion), with `v` and `w`
 * (m/s, rad/s) for a body that moves. A fixed body is at its recorded pose, still. Null for a body the scene lacks.
 */
export function bodyPose(layout, frame, id) {
    const { at, fixed } = bodyIndex(layout), o = at.get(id);
    if (o !== undefined)
        return { p: [frame[o], frame[o + 1], frame[o + 2]], q: [frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]], v: [frame[o + 7], frame[o + 8], frame[o + 9]], w: [frame[o + 10], frame[o + 11], frame[o + 12]] };
    const f = fixed.get(id);
    return f ? { p: f.slice(0, 3), q: f.slice(3, 7), v: [0, 0, 0], w: [0, 0, 0], fixed: true } : null;
}
/** Every body of a layout: the ones that move (`{ id, at }`), then the fixed ones (`{ id, pose }`). */
export const layoutBodies = layout => [...layout.bodies, ...(layout.fixed ?? [])];
/** Where a body of `layoutBodies` is at a frame: `{ p, q }`, with `fixed: true` for a fixed one (it never moves). */
export function placeOf(b, frame) {
    if (b.pose)
        return { p: b.pose.slice(0, 3), q: b.pose.slice(3, 7), fixed: true };
    const o = b.at;
    return { p: [frame[o], frame[o + 1], frame[o + 2]], q: [frame[o + 3], frame[o + 4], frame[o + 5], frame[o + 6]] };
}
const indexes = new WeakMap();
/** A layout's bodies by id: each moving body's first column (`at`) and each fixed body's pose (`fixed`), kept per layout. */
export function bodyIndex(layout) {
    let x = indexes.get(layout);
    if (!x)
        indexes.set(layout, x = { at: new Map(layout.bodies.map(b => [b.id, b.at])), fixed: new Map((layout.fixed ?? []).map(f => [f.id, f.pose])) });
    return x;
}
/** The values a frame records for each kind of joint (a fixed joint has none). */
export const JOINT_VALUES = Object.freeze({
    revolute: ['q'], prismatic: ['q'], screw: ['q'], cylindrical: ['q', 'travel'],
    // A spherical or universal joint's value is b's turn relative to a since the start, a unit quaternion (qw >= 0)
    // in b's own axes. A planar joint's is b's anchor offset in a's axes since the start (m) and its turn about the axis (rad).
    spherical: ['qx', 'qy', 'qz', 'qw'], universal: ['qx', 'qy', 'qz', 'qw'], planar: ['x', 'y', 'z', 'turn'],
});
/** The precisions a scene may record its frames at (`record_dtype`; f64 when it says none). */
export const RECORD_DTYPES = Object.freeze(['f64', 'f32']);
/** The `frames` encoding of a simulation's state stream (docs/worlds-and-runs.md "stream media"): the scene's `record_dtype` (f64 by default), little-endian. */
export function simEncoding(scene) {
    const L = simLayout(scene);
    // The fixed bodies' poses, once (simLayout): a frame holds only what moves.
    return { type: 'frames', dtype: scene.record_dtype ?? 'f64', fields: L.fields, endian: 'little', ...(L.fixed.length ? { fixed: Object.fromEntries(L.fixed.map(f => [f.id, f.pose])) } : {}) };
}
/** The run's own streams a simulation writes: its state, the commands its principals gave it, and periodic resumable checkpoints. */
export const SIM_STATE = Object.freeze({ id: 'sim', dir: 'out', medium: 'bytes', format: 'sim-state' });
export const SIM_INPUT = Object.freeze({ id: 'sim-input', dir: 'in', medium: 'records', format: 'sim-command' });
export const SIM_CHECKPOINT = Object.freeze({ id: 'sim-checkpoint', dir: 'out', medium: 'records', format: 'sim-checkpoint' });
/** `run.json → simulator`: how a simulation ran, enough to run it again from its file and its commands. */
export const simulatorOf = (scene, values = {}) => ({ driver: 'sim', settings: { hz: scene.hz, ...(scene.record_hz ? { record_hz: scene.record_hz } : {}), ...(scene.iterations ? { iterations: scene.iterations } : {}), ...(scene.length_unit ? { length_unit: scene.length_unit } : {}), ...(scene.contact_hz ? { contact_hz: scene.contact_hz } : {}), ...tablesRead(scene), ...observedBy(scene), ...values } });
/**
 * What each controller of the scene that reads a robot's senses was given (`policy.<id>.observation`): `sensed`, what
 * the robot's sensors report, or `ground-truth`, the simulation's own state, in a run that evaluates a controller so.
 */
const observedBy = scene => Object.fromEntries((scene.policies ?? []).filter(p => p.kind === 'locomotion' || p.kind === 'skills').map(p => [`policy.${p.id}.observation`, p.kind === 'skills' ? 'ground-truth' : p.observation ?? 'sensed']));
/**
 * What a run read for each system's table (sim-entities.js withTables): `table.<system>.<field>`. A leontief's year,
 * level and each file's ref and sha256; a ledger's year, the year its stocks start from, and the series file's ref and
 * sha256; a ledger of flows its period, the rows it summed, and the flow file's ref and sha256.
 */
const tablesRead = scene => Object.fromEntries((scene.systems ?? []).filter(y => y.table?.read).flatMap(y => {
    const r = y.table.read, k = `table.${y.id}`;
    if (y.kind === 'ledger' && y.table.flows !== undefined)
        return [[`${k}.period`, r.period], [`${k}.rows`, r.rows], [`${k}.flows`, y.table.flows], [`${k}.flows.sha256`, r.flows.sha256]];
    if (y.kind === 'ledger')
        return [[`${k}.period`, r.period], [`${k}.from`, r.from], [`${k}.stocks`, y.table.stocks], [`${k}.stocks.sha256`, r.stocks.sha256]];
    return [[`${k}.period`, r.period], [`${k}.level`, r.level], [`${k}.use`, y.table.use], [`${k}.use.sha256`, r.use.sha256], [`${k}.make`, y.table.make], [`${k}.make.sha256`, r.make.sha256]];
}));
// -------------------------------------------------------------------------------------------------------------
// Equations: one small expression language, compiled to closures (no eval: the CSP forbids it).
const FUNCTIONS = {
    sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2, exp: Math.exp, log: Math.log, log10: Math.log10, sqrt: Math.sqrt, abs: Math.abs, min: Math.min, max: Math.max, pow: Math.pow, floor: Math.floor, ceil: Math.ceil, sign: Math.sign, tanh: Math.tanh,
    clamp: (x, lo, hi) => x < lo ? lo : x > hi ? hi : x, step: x => x >= 0 ? 1 : 0, if: (c, a, b) => c ? a : b, hill: (x, k, n) => { const p = Math.pow(Math.max(x, 0), n); return p / (Math.pow(k, n) + p); },
    mod: (a, b) => a - b * Math.floor(a / b), pulse: (t, period, width) => (t - period * Math.floor(t / period)) < width ? 1 : 0
};
/** Constants every equation may use. */
const CONSTANTS = { pi: Math.PI };
const TOKEN = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)|(<=|>=|==|!=|[-+*/^(),<>]))/y;
/**
 * Compile `src` to `(vars) => number`. `lookup(name)` returns the index of `name` in `vars` (or a constant `{ value }`),
 * or undefined for a name that does not exist (the compiler then throws an error that names it). Returns { fn, refs };
 * `refs` are the names that `src` uses.
 * Grammar: numbers, names (dotted: `ball.z`, `heat.mean`, `neuron.v`), the constant pi, + - * / ^ (right), unary -,
 * < > <= >= == != (0 or 1), calls of sin cos tan asin acos atan atan2 exp log log10 sqrt abs min max pow floor ceil sign
 * tanh clamp step if hill mod pulse.
 */
export function compileExpr(src, lookup) {
    const text = String(src), toks = [];
    TOKEN.lastIndex = 0;
    let at = 0;
    while (at < text.length) {
        TOKEN.lastIndex = at;
        const m = TOKEN.exec(text);
        if (!m) {
            if (!text.slice(at).trim())
                break;
            throw Error(`equation "${text}": unexpected "${text.slice(at).trim()[0]}"`);
        }
        toks.push(m[1] !== undefined ? { n: Number(m[1]) } : m[2] !== undefined ? { id: m[2] } : { op: m[3] });
        at = TOKEN.lastIndex;
    }
    const refs = new Set(), fnOf = node => node.c !== undefined ? (c => () => c)(node.c) : node.f;
    let i = 0;
    const fail = why => { throw Error(`equation "${text}": ${why}`); };
    const peek = () => toks[i], eat = op => { if (toks[i]?.op === op) {
        i++;
        return true;
    } return false; };
    const BIN = { '<': [1, (a, b) => +(a < b)], '>': [1, (a, b) => +(a > b)], '<=': [1, (a, b) => +(a <= b)], '>=': [1, (a, b) => +(a >= b)], '==': [1, (a, b) => +(a === b)], '!=': [1, (a, b) => +(a !== b)], '+': [2, (a, b) => a + b], '-': [2, (a, b) => a - b], '*': [3, (a, b) => a * b], '/': [3, (a, b) => a / b] };
    function primary() {
        const t = toks[i++];
        if (!t)
            return fail('ends early');
        if (t.n !== undefined)
            return { c: t.n };
        if (t.op === '(') {
            const e = expr(0);
            if (!eat(')'))
                fail('missing )');
            return e;
        }
        if (t.op === '-') {
            const e = power();
            return e.c !== undefined ? { c: -e.c } : { f: (fe => v => -fe(v))(e.f) };
        }
        if (t.op === '+')
            return power();
        if (t.id !== undefined) {
            if (toks[i]?.op === '(') {
                i++;
                const fn = FUNCTIONS[t.id];
                if (!fn)
                    fail(`unknown function ${t.id}`);
                const args = [];
                if (!eat(')')) {
                    do
                        args.push(expr(0));
                    while (eat(','));
                    if (!eat(')'))
                        fail('missing )');
                }
                if (fn.length && args.length !== fn.length && !['min', 'max', 'atan2', 'pow'].includes(t.id))
                    fail(`${t.id} takes ${fn.length} arguments`);
                const fs = args.map(fnOf);
                return fs.length === 1 ? { f: v => fn(fs[0](v)) } : fs.length === 2 ? { f: v => fn(fs[0](v), fs[1](v)) } : { f: v => fn(...fs.map(f => f(v))) };
            }
            const slot = lookup(t.id) ?? (t.id in CONSTANTS ? { value: CONSTANTS[t.id] } : undefined);
            if (slot === undefined)
                fail(`unknown name ${t.id}`);
            refs.add(t.id);
            if (typeof slot === 'object')
                return { c: slot.value };
            return { f: v => v[slot] };
        }
        return fail(`unexpected ${t.op}`);
    }
    function power() {
        const base = primary();
        if (eat('^')) {
            const exp = power();
            if (base.c !== undefined && exp.c !== undefined)
                return { c: Math.pow(base.c, exp.c) };
            const fb = fnOf(base), fe = fnOf(exp);
            return { f: v => Math.pow(fb(v), fe(v)) };
        }
        return base;
    }
    function expr(min) {
        let left = power();
        for (;;) {
            const t = peek(), b = t?.op ? BIN[t.op] : null;
            if (!b || b[0] < min)
                return left;
            i++;
            const right = expr(b[0] + 1), op = b[1];
            if (left.c !== undefined && right.c !== undefined)
                left = { c: op(left.c, right.c) };
            else {
                const fl = fnOf(left), fr = fnOf(right);
                left = { f: v => op(fl(v), fr(v)) };
            }
        }
    }
    const e = expr(0);
    if (i < toks.length)
        fail(`unexpected ${toks[i].op ?? toks[i].id ?? toks[i].n}`);
    return { fn: e.c !== undefined ? () => e.c : e.f, refs };
}
