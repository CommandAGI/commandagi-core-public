/**
 * A WORLD SET: the worlds one place offers, `{ worlds }`: the world files found along its search path (catalogs.js:
 * the pane's folder and every folder above it, the user level, cloud://home/user-commandagi/global). Each world is read with its address as
 * its id (worlds.js readWorld). A set is never saved: it is what the files say now. Serializable configuration only:
 * connections and credentials never belong here.
 */
import { validateWorld, exportWorld } from './worlds.js';
import { isDesign, realWorld, simulatedOnly } from './catalogs.js';
import { checkDesign } from './designs.js';
/**
 * Checks a set: every world valid, ids unique, a physical unit (one real unit) in one physical world only. May be empty.
 * A design a pane shows as a world (its units in the world view) is checked by its own rules: it has no kind.
 */
export function validateWorldSet(value) {
    if (!value || !Array.isArray(value.worlds))
        throw Error('a world set is { worlds: [...] }');
    const ids = new Set(), physical = new Map();
    for (const w of value.worlds) {
        if (isDesign(w))
            checkDesign(w);
        else
            validateWorld(w);
        if (typeof w.id !== 'string' || !w.id)
            throw Error(`world ${w.name} was not read from a file (it has no address)`);
        if (ids.has(w.id))
            throw Error(`world ${w.id} appears twice`);
        ids.add(w.id);
        // Hardware sessions are keyed by world and uid; a physical uid is one real unit, so two physical worlds open at
        // once never place the same uid. A simulation may model the same units.
        if (realWorld(w))
            for (const u of w.units) {
                if (physical.has(u.uid))
                    throw Error(`unit ${u.uid} appears in two physical worlds (${physical.get(u.uid)}, ${w.id})`);
                physical.set(u.uid, w.id);
            }
    }
    return value;
}
export { exportWorld };
export function worldOf(value, id) {
    const w = value.worlds.find(w => w.id === id);
    if (!w)
        throw Error(`unknown world ${id}`);
    return w;
}
const withWorlds = (value, worlds) => validateWorldSet({ ...value, worlds });
/**
 * A new world (its file at `address`, not written yet): it names real things (docs/worlds-and-runs.md). Units carry their device refs as written in the file they came from; `refOf(unit)` rewrites each for
 * the new file (the caller's: refFrom(new address, the unit's deviceAddress)).
 */
export function createWorld(value, { address, name, from, description, view, space, groups = [], units = [], refOf = u => u.device, model, links, scene }) {
    const doc = validateWorld({ name, ...(from ? { from } : {}), ...(description ? { description } : {}), ...(view ? { view: structuredClone(view) } : {}), ...(model ? { model } : {}), ...(links ? { links: structuredClone(links) } : {}), ...(space ? { space: structuredClone(space) } : {}), ...(groups.length ? { groups: structuredClone(groups) } : {}), units: structuredClone(units).map(u => ({ ...u, device: refOf(u) })), ...(scene ? { scene: structuredClone(scene) } : {}) });
    return withWorlds(value, [...value.worlds, { ...doc, id: address, address, units: doc.units.map((u, i) => ({ ...u, deviceAddress: units[i]?.deviceAddress })) }]);
}
/**
 * A copy of a world, which names the world it was copied from (`from`, a ref). A copy is new hardware: its uids get the
 * new world's folder name as a prefix. A world is simulated by a simulated run of itself, never by a copy
 * (docs/worlds-and-runs.md).
 */
export function duplicateWorld(value, fromId, { address, name, from, refOf, prefix }) {
    const w = worldOf(value, fromId);
    // Every uid gets the new world's prefix, and each `group` names the copy's groups.
    const renamed = uid => `${prefix}-${uid}`.slice(0, 48);
    const groups = (w.groups ?? []).map(g => ({ ...g, uid: renamed(g.uid), ...(g.group ? { group: renamed(g.group) } : {}) }));
    return createWorld(value, { address, name, from, space: w.space, groups, units: w.units.map(u => ({ ...u, uid: renamed(u.uid), ...(u.group ? { group: renamed(u.group) } : {}) })), refOf });
}
/**
 * The world with the policy `spec` on `<world policies>` (docs/follow.md § the declaration): it takes the place of the
 * policy with its id, else it is added. `patch` changes fields of the policy with id `id` (a field set to undefined
 * goes back to its default).
 */
export function putPolicy(value, worldId, spec) {
    const w = worldOf(value, worldId), list = w.policies ?? [];
    const policies = list.some(p => p.id === spec.id) ? list.map(p => p.id === spec.id ? spec : p) : [...list, spec];
    return withWorlds(value, value.worlds.map(x => x.id === worldId ? { ...x, policies } : x));
}
export function patchPolicy(value, worldId, id, patch) {
    const w = worldOf(value, worldId), had = (w.policies ?? []).find(p => p.id === id);
    if (!had)
        throw Error(`${w.name} declares no policy ${id}`);
    return putPolicy(value, worldId, dropUnset({ ...had, ...patch }));
}
/** The world without its policy `id` (a world with none left declares no `policies`). */
export function removePolicy(value, worldId, id) {
    const w = worldOf(value, worldId), list = (w.policies ?? []).filter(p => p.id !== id);
    return withWorlds(value, value.worlds.map(x => x.id === worldId ? dropUnset({ ...x, policies: list.length ? list : undefined }) : x));
}
export function renameWorld(value, id, name) { worldOf(value, id); return withWorlds(value, value.worlds.map(w => w.id === id ? { ...w, name } : w)); }
/** The set with a world that names `model` (a ref from its file to a `.3d.tsx`) as its model. */
export function setWorldModel(value, id, model) { worldOf(value, id); return withWorlds(value, value.worlds.map(w => w.id === id ? { ...w, model } : w)); }
/** The set with a world whose model (a ref to a `.3d.tsx`) and links (the parts a run moves, pose.js) are these. */
export function setWorldLinks(value, id, { model, links }) { worldOf(value, id); return withWorlds(value, value.worlds.map(w => w.id === id ? { ...w, model, links } : w)); }
/** The set without one world (the world's own file is untouched). */
export function removeWorld(value, id) {
    worldOf(value, id);
    return withWorlds(value, value.worlds.filter(w => w.id !== id));
}
/** Adds a standalone world file as a new world at `address` (its device refs as the file has them). */
export function importWorld(value, world, { address }) {
    const incoming = validateWorld(structuredClone(world));
    if (value.worlds.some(w => w.id === address))
        throw Error(`a world is already at ${address}`);
    return createWorld(value, { ...incoming, address });
}
/** A field a patch sets to `undefined` is taken out of the record (a unit leaving its group has no `group`). */
const dropUnset = r => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
const groupOf = (w, uid) => { const g = (w.groups ?? []).find(x => x.uid === uid); if (!g) throw Error('unknown group'); return g; };
const withGroups = (value, worldId, change) => withWorlds(value, value.worlds.map(x => x.id === worldId ? (g => g.length ? { ...x, groups: g } : (({ groups, ...rest }) => rest)(x))(change(x.groups ?? [], x)) : x));
/** A group added to a world (worlds.js GROUP_FIELDS): its uid is free among the world's units and groups. */
export function addGroup(value, worldId, group) {
    worldOf(value, worldId);
    return withGroups(value, worldId, (groups, w) => {
        if (w.units.some(u => u.uid === group.uid) || groups.some(g => g.uid === group.uid))
            throw Error(`${w.name} has a unit or group ${group.uid} already`);
        return [...groups, dropUnset({ ...group })];
    });
}
/** A group with these fields changed; a field set to `undefined` is taken out (a group out of its parent). */
export function patchGroup(value, worldId, uid, patch) {
    groupOf(worldOf(value, worldId), uid);
    return withGroups(value, worldId, groups => groups.map(g => g.uid === uid ? dropUnset({ ...g, ...patch, uid }) : g));
}
/** The world without a group: what stood in it stands in the group that held it (none: out of every group). */
export function removeGroup(value, worldId, uid) {
    const gone = groupOf(worldOf(value, worldId), uid), up = r => r.group === uid ? dropUnset({ ...r, group: gone.group }) : r;
    return withWorlds(value, value.worlds.map(x => x.id === worldId ? (g => g.length ? { ...x, groups: g, units: x.units.map(up) } : (({ groups, ...rest }) => ({ ...rest, units: x.units.map(up) }))(x))(x.groups.filter(g => g.uid !== uid).map(up)) : x));
}
export function patchUnit(value, worldId, uid, patch) {
    const w = worldOf(value, worldId);
    if (!w.units.some(u => u.uid === uid))
        throw Error('unknown unit');
    // The scene robot a unit is (its id is the unit's) stands where the unit stands.
    const moved = r => r.id !== uid ? r : { ...r, ...(patch.position ? { at: patch.position.map(v => v / 1000) } : {}), ...(patch.rotation !== undefined ? { yaw: patch.rotation } : {}) };
    return withWorlds(value, value.worlds.map(x => x.id === worldId ? { ...x, units: x.units.map(u => u.uid === uid ? dropUnset({ ...u, ...patch, uid }) : u), ...(x.scene?.robots ? { scene: { ...x.scene, robots: x.scene.robots.map(moved) } } : {}) } : x));
}
/**
 * A design with `robot` (sim-robots.js sceneRobotOf: a unit's scene robot) among its scene's robots; a design with no
 * scene gets one, stepped at 240 Hz and recorded at 30 Hz.
 */
export function addSceneRobot(value, worldId, robot) {
    const w = worldOf(value, worldId);
    if (!simulatedOnly(w))
        throw Error(`${w.name} is not a design: a world steps its model's scene`);
    const scene = w.scene ?? { hz: 240, record_hz: 30 };
    if ((scene.robots ?? []).some(r => r.id === robot.id))
        throw Error(`${w.name}'s scene has a robot ${robot.id} already`);
    return withWorlds(value, value.worlds.map(x => x.id === worldId ? { ...x, scene: { ...scene, robots: [...(scene.robots ?? []), robot] } } : x));
}
/** A uid for a new unit of world `w`: `base` as a uid (a definition's folder name), numbered when it is taken. */
export function freeUid(w, base) {
    const stem = String(base ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'unit';
    let uid = stem, n = 2;
    while (w.units.some(u => u.uid === uid) || (w.groups ?? []).some(g => g.uid === uid))
        uid = `${stem}-${n++}`;
    return uid;
}
/** A unit placed in a world: its device a ref from the world's file (`deviceAddress` what it names). */
export function placeUnit(value, worldId, unit) {
    const w = worldOf(value, worldId);
    if (w.units.some(u => u.uid === unit.uid) || (w.groups ?? []).some(g => g.uid === unit.uid))
        throw Error(`${w.name} has a unit ${unit.uid} already`);
    return withWorlds(value, value.worlds.map(x => x.id === worldId ? { ...x, units: [...x.units, { position: [0, 0, 0], rotation: 0, ...unit }] } : x));
}
/** The world without one of its units. */
export function removeUnit(value, worldId, uid) {
    const w = worldOf(value, worldId);
    if (!w.units.some(u => u.uid === uid))
        throw Error('unknown unit');
    // The scene robot the unit is goes with it (a scene left with nothing to step keeps its other parts).
    return withWorlds(value, value.worlds.map(x => x.id === worldId ? { ...x, units: x.units.filter(u => u.uid !== uid), ...(x.scene?.robots?.some(r => r.id === uid) ? { scene: { ...x.scene, robots: x.scene.robots.filter(r => r.id !== uid) } } : {}) } : x));
}
/** Units that can be connected to real hardware: in a physical world, declaring a support level (fixtures do not). */
export const commissionable = value => value.worlds.filter(realWorld).flatMap(w => w.units.filter(u => u.support).map(u => ({ ...u, world: w.id })));
