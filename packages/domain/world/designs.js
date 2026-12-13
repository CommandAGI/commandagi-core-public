/**
 * A design that places units (docs/formats.md § a 3D document's units): a `.3d.tsx` whose `placements` are device
 * definitions placed as units (`<unit>`), and whose `scene` is what the simulator steps beside the bodies its features
 * make (`<slot name="scene">`, the scene format of sim.js). It is where a simulation lives: a world names only real
 * things (docs/next/dissolve-simulation-worlds.md).
 *
 * A unit of a design is never real. A run of a design is simulated: `unitMayJoin` (streams.js) admits a unit into a
 * physical run only when the run is of a world. So a design's unit needs no grant, and names no machine: the fields
 * that name one real machine (serial, revision, release, calibration) are a world's unit's, and a design's refuses them.
 * A design keys each unit by `id`, as a 3D document keys every element; it is the unit's uid (`<design address>#<id>`),
 * and the units are checked by the world's own rule (worlds.js validateUnits).
 */
import { deviceKey, splitDeviceKey } from './factory.js';
import { validateUnits, worldModelAddress } from './worlds.js';
import { validateSim, withUnitRobots, unitsNamedByScene } from './sim.js';
import { validateWorldView } from './view.js';
import { resolveRef, refFrom } from './addresses.js';
/** What a design's unit may say: a world's unit's fields less those of one real machine. */
export const DESIGN_UNIT_FIELDS = Object.freeze(['id', 'name', 'device', 'domain', 'support', 'position', 'rotation', 'tilt_deg', 'size_mm', 'channels', 'inputs']);
const REAL_MACHINE = ['serial', 'revision', 'release', 'calibration'];
/** The fields of a 3D document a design reader reads: its units, its scene, and how it is laid out and opens. */
const LAYOUT = ['description', 'placements', 'scene', 'view', 'space'];
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
/**
 * The fields a design reader needs, from either form a 3D document comes in: the 3D app's document
 * (`{ name, placements, scene }`) or the graph the SDK declares from the code (`{ nodes, meta: { name } }`, each field a
 * `3d.<field>` node whose `value` port holds it).
 */
function fieldsOf(doc) {
    if (doc && typeof doc === 'object' && doc.nodes && typeof doc.nodes === 'object') {
        const dynamics = Object.values(doc.nodes).find(n => n?.type === '3d.dynamics')?.inputs;
        return { name: doc.meta?.name, ...Object.fromEntries(LAYOUT.map(k => [k, doc.nodes[k]?.inputs?.value])), motion: dynamics };
    }
    return { name: doc?.name, ...Object.fromEntries(LAYOUT.map(k => [k, doc?.[k]])), motion: doc?.dynamics };
}
const MM = 0.001, RAD = Math.PI / 180;
/**
 * The design's `<unit>`s that its scene drives and does not declare, as robots of the scene (sim-robots.js): those its
 * states' robot tracks name, and those its scene's policies, agents or operations name (sim.js unitsNamedByScene). Each
 * is the unit's definition, standing where the unit's placement puts its model frame (mm → m), tilted by its `tilt_deg`
 * and turned by its heading; a tracked unit's joints start at its track's first targets (the starting state's track
 * first), a driven one's at its definition's home. So a robot of a definition is placed once, by its `<unit>`, in the 3D
 * app's simulation (3d-design sim/compile.ts) and in the host's run of the design (designRun) alike. A tracked unit
 * whose first waypoint gives no targets, or a unit whose id another element of the scene uses, is not placed: each is
 * said in `unmapped`. A robot the scene declares with the unit's id is that unit, declared by hand (`robots`). Whether
 * the targets are every joint, in range, is the engine's check when it reads the definition (sim-robots.js placeRobot).
 * `units`: `<unit>`s ({ id, device, position, rotation, tilt_deg }) or read units (`uid`); `scene`: the declared scene.
 * → [{ id, device, at, yaw?, tilt?, joints? }].
 */
export function unitRobots(units, states, start, robots, taken, unmapped, scene = null) {
    const byId = new Map((units ?? []).map(u => [u.id ?? u.uid, u]));
    const named = Object.entries(states ?? {}).sort(([a], [b]) => Number(b === start) - Number(a === start));
    const out = [], seen = new Set();
    for (const [name, st] of named)
        for (const t of st?.tracks ?? []) {
            const u = t.robot !== undefined ? byId.get(t.robot) : undefined, id = u?.id ?? u?.uid;
            if (!u || seen.has(id) || robots.has(id))
                continue;
            seen.add(id);
            const first = t.path?.[0]?.targets ?? {};
            if (taken.has(id))
                unmapped.push(`unit ${id}: the scene already has an element of that id, so its track of state ${name} does not place the unit`);
            else if (!Object.keys(first).length)
                unmapped.push(`unit ${id}: the first waypoint of its track of state ${name} gives no joint targets, so the robot has no starting angles`);
            else
                out.push({ id, device: deviceKey(u.device, u.inputs), at: (u.position ?? [0, 0, 0]).map(x => x * MM), ...(u.rotation ? { yaw: u.rotation } : {}), ...(u.tilt_deg ? { tilt: u.tilt_deg * RAD } : {}), joints: { ...first } });
        }
    if (!scene)
        return out;
    // The units the scene drives (its policies, agents, operations) that no track placed.
    const drives = unitsNamedByScene(scene), driven = (units ?? []).filter(u => drives.has(u.id ?? u.uid) && !seen.has(u.id ?? u.uid) && !robots.has(u.id ?? u.uid));
    for (const u of driven)
        if (taken.has(u.id ?? u.uid))
            unmapped.push(`unit ${u.id ?? u.uid}: the scene already has an element of that id, so the scene's policies do not drive the unit`);
    // What names a unit there names it here (its holds too: a train's second cart is named only by its drawbar's hitch).
    const placed = withUnitRobots({ policies: scene.policies, agents: scene.agents, systems: scene.systems, bodies: scene.bodies, holds: scene.holds }, driven.filter(u => !taken.has(u.id ?? u.uid))).robots ?? [];
    return [...out, ...placed];
}
/** A state's track of a robot as the engine's command (sim-engine.js robotTrack): joint targets in radians. */
export const robotTrackCommand = (state, t) => ({ verb: 'track', id: `${state}:${t.robot}`, robot: t.robot, path: t.path.map(w => ({ at: w.at, targets: { ...(w.targets ?? {}) } })), ...(t.loop ? { loop: true } : {}) });
/**
 * A design as read from its file at `addr`: its name, `address`, its units (each with its definition's
 * `deviceAddress`) and its `scene` when it declares one. Throws the first problem, naming it.
 */
export function readDesign(doc, addr) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc))
        throw Error('a design is a 3D document');
    const { name, description, placements = [], scene, view, space, motion } = fieldsOf(doc);
    if (typeof name !== 'string' || !name)
        throw Error('design: missing name');
    const where = `design ${name}`;
    if (!Array.isArray(placements))
        throw Error(`${where}: its units (<unit>) are a list`);
    for (const u of placements) {
        if (!u || typeof u !== 'object' || Array.isArray(u))
            throw Error(`${where}: a unit is an object`);
        for (const k of REAL_MACHINE)
            if (u[k] !== undefined)
                throw Error(`unit ${u.id}: ${k} names one real machine; a world's unit says it, a design's unit is never real`);
        for (const k of Object.keys(u))
            if (!DESIGN_UNIT_FIELDS.includes(k))
                throw Error(`unit ${u.id}: unknown field ${k}`);
    }
    const units = validateUnits(placements.map(({ id, ...u }) => ({ uid: id, ...u })), { where });
    if (scene !== undefined) {
        if (!scene || typeof scene !== 'object' || Array.isArray(scene))
            throw Error(`${where}: its scene is an object in the scene format`);
        validateSim({ name, ...withUnitRobots(scene, units) });
    }
    // How it opens and the space its units stand in: a world's view and space, checked by the same rules.
    if (view !== undefined)
        try {
            validateWorldView(view);
        }
        catch (e) {
            throw Error(`${where}: ${e.message}`);
        }
    if (space !== undefined && !(vec3(space?.size_mm) && space.size_mm.every(x => x > 0) && vec3(space.origin_mm)))
        throw Error(`${where}: its space is { origin_mm, size_mm }, three lengths each, the size positive`);
    return {
        name, id: addr, address: addr,
        ...(typeof description === 'string' && description ? { description } : {}),
        units: units.map(u => ({ ...u, deviceAddress: resolveRef(addr, u.device) })),
        ...(scene !== undefined ? { scene } : {}),
        ...(view !== undefined ? { view } : {}),
        ...(space !== undefined ? { space } : {}),
        // Its states of motion (`<slot name="dynamics">`'s `states` and starting `state`): what its robots' tracks are.
        ...(motion?.states && typeof motion.states === 'object' ? { motion: { states: motion.states, ...(typeof motion.state === 'string' ? { state: motion.state } : {}), ...(Number.isFinite(motion.timestep) ? { timestep: motion.timestep } : {}) } } : {}),
    };
}
/** The scene a design's run steps: its declared scene with its name, checked (sim.js validateSim). Throws when it has none. */
export function sceneOfDesign(design) {
    if (!design?.scene)
        throw Error(`${design?.name ? `design ${design.name}` : 'this design'} declares no scene`);
    return validateSim({ name: design.name, ...design.scene });
}
/**
 * The units of a design's simulated run (docs/formats.md § a 3D document's units, the scene's robots): its `<unit>`s,
 * then each robot of the run's `scene` that is no `<unit>` (a person the scene places, a robot it declares by hand, one
 * a placed file's scene brings, `place-…`), named by its scene id, its definition by the ref the scene writes, standing
 * where the scene places it (m → mm, its yaw as the rotation). So a person of a walk file (its walker) is a unit whose
 * channels open (local-host/control.mjs), and list_units names it. Its definition resolves from the design's address.
 */
export function runUnits(design, scene) {
    const units = design?.units ?? [], have = new Set(units.map(u => u.uid));
    const robots = (scene?.robots ?? []).filter(r => typeof r?.device === 'string' && !have.has(r.id)).map(r => {
        const { ref, inputs } = splitDeviceKey(r.device);
        return { uid: r.id, name: r.name ?? r.id, device: ref, deviceAddress: resolveRef(design.address, ref), ...(inputs ? { inputs } : {}), position: (r.at ?? [0, 0, 0]).map(x => x / MM), rotation: r.yaw ?? 0, scene: true };
    });
    return [...units, ...robots];
}
/**
 * What the host's run of a design steps (local-host/control.mjs): its declared scene, with the robots of the `<unit>`s
 * its states' tracks name (unitRobots), and the starting state's robot tracks as the engine's commands, which the run
 * gives its scene when the scene is made, and the run's units (runUnits: its `<unit>`s and its scene's other robots). A
 * design that declares no scene and tracks no unit steps nothing: scene null.
 * → { scene, tracks: [command], units, unmapped: [sentence] }.
 */
export function designRun(design) {
    const declared = design?.scene ?? {}, unmapped = [], { states, state } = design?.motion ?? {};
    const declaredRobots = new Set((declared.robots ?? []).map(r => r.id));
    const taken = new Set(Object.values(declared).flatMap(v => Array.isArray(v) ? v.flatMap(x => x && typeof x === 'object' && 'id' in x ? [String(x.id)] : []) : []));
    const placed = unitRobots(design?.units, states, state, declaredRobots, taken, unmapped, declared);
    if (!design?.scene && !placed.length)
        return { scene: null, tracks: [], units: design?.units ?? [], unmapped };
    // A design that declares no scene steps at the 3D app's defaults (sim/compile.ts): 240 Hz, or its dynamics'
    // timestep; frames at 30 Hz at most; standard gravity (3d-core environment.ts). A declared scene says its own.
    const hz = design.motion?.timestep > 0 ? Math.max(30, Math.min(2000, Math.round(1 / design.motion.timestep))) : 240;
    const defaults = design.scene ? {} : { hz, record_hz: Math.min(hz, 30), gravity: [0, 0, -9.80665] };
    const scene = validateSim({ name: design.name, ...defaults, ...declared, ...(placed.length ? { robots: [...(declared.robots ?? []), ...placed] } : {}) });
    const robots = new Set([...declaredRobots, ...placed.map(r => r.id)]), tracks = [];
    for (const t of (state !== undefined ? states?.[state]?.tracks : null) ?? [])
        if (t.robot !== undefined && robots.has(t.robot))
            tracks.push(robotTrackCommand(state, t));
    return { scene, tracks, units: runUnits(design, scene), unmapped };
}
/**
 * A scene with each ref it holds named again by `rebase(ref)` (a copy written in another folder): its robots' and its
 * aircraft's definitions, and its systems' table files.
 */
export function rebasedScene(scene, rebase) {
    const out = structuredClone(scene);
    for (const r of [...(out.robots ?? []), ...(out.aircraft ?? [])])
        if (typeof r.device === 'string')
            r.device = rebase(r.device);
    for (const y of out.systems ?? [])
        for (const k of ['use', 'make', 'stocks'])
            if (typeof y.table?.[k] === 'string')
                y.table[k] = rebase(y.table[k]);
    return out;
}
/**
 * The scene a world's twin steps (docs/worlds-and-runs.md § the scene): its model's, a design read with readDesign, each
 * ref named again from the world's file, with the world's units that its policies or agents drive placed as the world
 * places them (sim.js withUnitRobots). A world declares no physics of its own. Null when the model declares none.
 */
export function twinScene(world, model) {
    if (!model?.scene)
        return null;
    return validateSim({ name: world.name, ...withUnitRobots(rebasedScene(model.scene, ref => refFrom(world.address, resolveRef(model.address, ref))), world.units) });
}
/**
 * The world whose model is the 3D document at `model` (worlds.js worldModelAddress), among `worlds` (read worlds, or
 * the world documents with their `address`), as the model's 3D view draws it: the world's address, its ref from the
 * model, and its units where the world places them, each definition named from the model's folder. A run of the world
 * (in `runs/` beside world.tsx) poses these units in the model's view, by the records its reality admits
 * (run-units.js unitTracks: a physical run's device records only). A unit is the world's: the model's own `<unit>` of
 * the same id is not drawn beside it. Null when no world of `worlds` names this model.
 */
export function modelWorld(model, worlds) {
    const w = (worlds ?? []).find(x => x?.address && worldModelAddress(x) === model);
    if (!w)
        return null;
    return {
        address: w.address, ref: refFrom(model, w.address),
        units: (w.units ?? []).map(u => ({ id: u.uid, name: u.name ?? u.uid, device: refFrom(model, resolveRef(w.address, u.device)), position: u.position ?? [0, 0, 0], rotation: u.rotation ?? 0, ...(u.tilt_deg ? { tilt_deg: u.tilt_deg } : {}) })),
    };
}
/** A read design's units as its `<unit>`s write them (`id` the uid; what was resolved on reading is not written). */
export const placementsOf = design => (design?.units ?? []).map(({ uid, ...u }) => ({ id: uid, ...Object.fromEntries(DESIGN_UNIT_FIELDS.filter(k => k !== 'id' && u[k] !== undefined).map(k => [k, u[k]])) }));
/** A read design (readDesign's shape, perhaps edited) checked again by the rules it was read by. Returns it; throws the first problem. */
export function checkDesign(design) {
    const { name, description, scene, view, space } = design ?? {};
    readDesign({ name, description, placements: placementsOf(design), scene, view, space }, design?.address);
    return design;
}
