/**
 * A world names real things in a place (docs/worlds-and-runs.md): a file, `worlds/<name>/world.tsx`, that places
 * units, the real machines its physical runs reach, optionally bounds a space. It has no kind: a simulation is a run (of
 * the world, its twin, or of a design: a `.3d.tsx`). A world has no id: it is its file, named by its address; a file that names it holds a ref. A unit names its
 * device definition by ref (`../../devices/<name>/definition.tsx`, or an address); `<world address>#<uid>` names one
 * real machine, and grants name worlds. A world may group what holds a unit (`groups`: a shelf, a bench, a rack), and a
 * unit or a group names the group it stands in. A group is not a unit: nothing runs, no grant and no offering names it.
 * A world declares no physics: its twin steps its model's scene (designs.js twinScene). Its runs, like any file's, are
 * in `runs/` beside it; each run says its own reality.
 */
import { validateWorldView, exportWorldView } from './view.js';
import { resolveRef } from './addresses.js';
import { validRef, UNIT_ID } from './refs.js';
export { validRef, mayAppend, UNIT_ID } from './refs.js';
import { codeFile } from './catalogs.js';
import { validateFollow } from './follow.js';
import { interlockProblems } from './declared-bounds.js';
const finite = x => typeof x === 'number' && Number.isFinite(x);
const cleanText = (x, max = 300) => typeof x === 'string' ? x.slice(0, max) : '';
const UNIT_FIELDS = ['uid', 'name', 'device', 'serial', 'revision', 'domain', 'group', 'size_mm', 'support', 'channels', 'manualUrl', 'position', 'rotation', 'tilt_deg', 'release', 'calibration', 'inputs', 'equipment_id'];
/**
 * A group: what one unit stands in (a shelf level, a bench, a rack, a desk). Its fields: `uid`, `name`, the `group` that
 * holds it (groups nest: a shelf holds its levels), and an optional `size_mm`/`position`/`rotation` so the world view
 * draws it as the box it is. It has no device and no channel: a group is not a thing in the world, only what holds them.
 */
const GROUP_FIELDS = ['uid', 'name', 'description', 'group', 'size_mm', 'position', 'rotation'];
const vec3 = v => Array.isArray(v) && v.length === 3 && v.every(finite);
/**
 * A world's model: the 3D document in code (`<name>.3d.tsx`) that models its environment (docs/worlds-and-runs.md), named
 * by a ref from the world's file (`model.3d.tsx`, `../scenes/yard.3d.tsx`, or an address). Never an id or a hash.
 */
export const validModelPath = p => validRef(p) && codeFile('\\.3d', 'i').test(p);
const where = w => w?.name ? `world ${w.name}` : 'world';
export function validateWorld(w) {
    if (!w || typeof w !== 'object' || Array.isArray(w))
        throw Error('a world is a JSON object');
    if (typeof w.name !== 'string' || !w.name)
        throw Error('world: missing name');
    // Refused by name: every world is real, so a world says no kind (docs/next/dissolve-simulation-worlds.md decision 9).
    if (w.kind !== undefined)
        throw Error(`${where(w)}: a world names real things: it has no kind; a simulation is a run of a .3d.tsx`);
    if (w.from !== undefined && !validRef(w.from))
        throw Error(`${where(w)}: from must be a ref to the world it was copied from`);
    if (w.model !== undefined && !validModelPath(w.model))
        throw Error(`${where(w)}: model must be a ref to a .3d.tsx file`);
    // The parts of the model a run moves (pose.js checkModelLinks holds the rest against the definitions and the model).
    if (w.links !== undefined) {
        if (w.model === undefined)
            throw Error(`${where(w)}: links move parts of the world's model: name the model`);
        // A link names its part (node), or the model's own joint it drives (assembly), whose moving body is the part.
        const named = l => (typeof l.node === 'string' && l.node) || (typeof l.assembly === 'string' && l.assembly);
        if (!Array.isArray(w.links) || !w.links.length || !w.links.every(l => l && typeof l === 'object' && named(l)))
            throw Error(`${where(w)}: links must list links, each naming a part of the model (node) or a joint of the model (assembly)`);
        const uids = new Set((w.units ?? []).map(u => u?.uid));
        for (const l of w.links)
            for (const e of [l.joint, ...[l.emit ?? []].flat(), l.frame])
                if (e?.channel !== undefined && !uids.has(e.unit))
                    throw Error(`${where(w)}: link ${named(l)}: ${e.unit === undefined ? 'a joint, emit or frame that reads a channel names its unit' : `unit ${e.unit} is not in the world`}`);
    }
    if (w.scene !== undefined)
        throw Error(`${where(w)}: a world declares no scene: its twin steps its model's scene (model="model.3d.tsx"), and a simulation's scene is a .3d.tsx's`);
    if (w.space !== undefined) {
        // The space's minimum corner in world millimetres. Explicit, so walls never move when machines do.
        if (!vec3(w.space?.size_mm) || !w.space.size_mm.every(x => x > 0))
            throw Error(`${where(w)}: invalid space size`);
        if (!vec3(w.space.origin_mm))
            throw Error(`${where(w)}: invalid space origin`);
    }
    // An optional suggested view (camera, quality, walls, selected): how the author means the world to open.
    if (w.view !== undefined)
        try {
            validateWorldView(w.view);
        }
        catch (e) {
            throw Error(`${where(w)}: ${e.message}`);
        }
    // What holds what: a group of the world, and the unit or group that stands in it.
    if (w.groups !== undefined && !Array.isArray(w.groups))
        throw Error(`${where(w)}: groups must be a list`);
    const groupUids = new Set();
    for (const g of w.groups ?? []) {
        if (typeof g?.uid !== 'string' || !UNIT_ID.test(g.uid) || groupUids.has(g.uid))
            throw Error(`${where(w)}: missing, malformed or duplicate group uid ${g?.uid}`);
        groupUids.add(g.uid);
        if (typeof g.name !== 'string' || !g.name)
            throw Error(`group ${g.uid}: a name is required`);
        if (g.description !== undefined && typeof g.description !== 'string')
            throw Error(`group ${g.uid}: description must be text`);
        const hasBox = g.size_mm !== undefined;
        if (hasBox && (!vec3(g.size_mm) || g.size_mm.some(x => !(x > 0))))
            throw Error(`group ${g.uid}: size_mm must be three positive lengths`);
        if (g.position !== undefined && (!hasBox || !vec3(g.position)))
            throw Error(`group ${g.uid}: position places the group's box: it needs size_mm`);
        if (g.rotation !== undefined && (!hasBox || !finite(g.rotation)))
            throw Error(`group ${g.uid}: rotation turns the group's box: it needs size_mm`);
    }
    validateUnits(w.units, { where: where(w), taken: groupUids });
    // Its follow policies (docs/follow.md): one unit's robot follows another's joints. A world's only policy kind is follow.
    if (w.policies !== undefined) {
        if (!Array.isArray(w.policies))
            throw Error(`${where(w)}: policies must be a list`);
        const ids = new Set();
        for (const p of w.policies) {
            if (ids.has(p?.id))
                throw Error(`${where(w)}: two policies have id ${p.id}`);
            ids.add(p?.id);
            validateFollow(p, w);
        }
    }
    // Interlocks between its units (declared-bounds.js): what the admission gate of each guarded unit holds.
    const interlockErrors = interlockProblems(w.interlocks, { units: w.units.map(u => u.uid) });
    if (interlockErrors.length)
        throw Error(`${where(w)}: ${interlockErrors.join('; ')}`);
    // What holds what: every `group` names a group of this world, and no group holds itself through its own chain.
    const held = [...(w.groups ?? []).map(g => [g, `group ${g.uid}`]), ...w.units.map(u => [u, `unit ${u.uid}`])];
    for (const [record, label] of held)
        if (record.group !== undefined && !groupUids.has(record.group))
            throw Error(`${label}: group ${JSON.stringify(record.group)} is not a group of this world`);
    const parent = new Map((w.groups ?? []).map(g => [g.uid, g.group]));
    for (const g of w.groups ?? []) {
        const seen = new Set([g.uid]);
        for (let p = parent.get(g.uid); p; p = parent.get(p)) {
            if (seen.has(p))
                throw Error(`group ${g.uid}: the groups that hold it form a cycle (${[...seen, p].join(' → ')})`);
            seen.add(p);
        }
    }
    return w;
}
/**
 * The units a world places, or a design (designs.js): each has a uid unique among them and among `taken` (a world's
 * groups), a name, a ref to its definition, a position and a heading. Returns them; throws the first problem.
 */
export function validateUnits(units, { where = 'world', taken = new Set() } = {}) {
    if (!Array.isArray(units))
        throw Error(`${where}: units must be a list`);
    const uids = new Set();
    for (const u of units) {
        if (typeof u.uid !== 'string' || !UNIT_ID.test(u.uid) || uids.has(u.uid) || taken.has(u.uid))
            throw Error(`${where}: missing, malformed or duplicate unit uid ${u.uid}`);
        uids.add(u.uid);
        if (typeof u.name !== 'string' || !validRef(u.device))
            throw Error(`unit ${u.uid}: name and device (a ref to its definition) required`);
        if (u.size_mm !== undefined && (!vec3(u.size_mm) || u.size_mm.some(x => !(x > 0))))
            throw Error(`unit ${u.uid}: size_mm must be three positive lengths`);
        if (!vec3(u.position) || !finite(u.rotation))
            throw Error(`unit ${u.uid}: invalid position or rotation`);
        // How far the unit's front is raised above level (degrees; rotation is its heading). Absent is level.
        if (u.tilt_deg !== undefined && !(finite(u.tilt_deg) && Math.abs(u.tilt_deg) <= 90))
            throw Error(`unit ${u.uid}: tilt_deg is the front's angle above level in degrees, within -90 and 90`);
        // The one physical thing a unit is (its serial number) and its hardware revision: test results and firmware
        // updates are of a serial (docs/testplans.md, docs/firmware-updates.md).
        if (u.serial !== undefined && !(typeof u.serial === 'string' && /^[\x21-\x7e]{1,120}$/.test(u.serial)))
            throw Error(`unit ${u.uid}: serial is 1 to 120 printable characters with no space`);
        if (u.revision !== undefined && !(typeof u.revision === 'string' && /^[\x21-\x7e]{1,40}$/.test(u.revision)))
            throw Error(`unit ${u.uid}: revision is 1 to 40 printable characters with no space`);
        // The hardware release the unit was built from (docs/formats.md § a hardware release): a ref to its .release.tsx.
        if (u.release !== undefined && (!validRef(u.release) || !/\.release\.(?:[jt]sx|py|rs)$/i.test(u.release)))
            throw Error(`unit ${u.uid}: release is a ref to the .release.tsx it was built from, not ${JSON.stringify(u.release)}`);
        // The values it runs its definition at (docs/formats.md § factories, a unit's inputs); checked against the
        // definition's params where both are read (factory.js unitInputProblems).
        if (u.inputs !== undefined && !(u.inputs && typeof u.inputs === 'object' && !Array.isArray(u.inputs) && Object.entries(u.inputs).every(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && (finite(v) || typeof v === 'string' || typeof v === 'boolean'))))
            throw Error(`unit ${u.uid}: inputs is { <parameter>: a number, a text or true/false }`);
        // The plant's own asset number of the real machine (docs/factories.md § 4, identity).
        if (u.equipment_id !== undefined && !(typeof u.equipment_id === 'string' && /^[\x21-\x7e]{1,80}$/.test(u.equipment_id)))
            throw Error(`unit ${u.uid}: equipment_id is 1 to 80 printable characters with no space`);
        // The unit's own calibration (docs/formats.md § a unit's calibration): a ref to its .calibration.tsx.
        if (u.calibration !== undefined && (!validRef(u.calibration) || !/\.calibration\.(?:[jt]sx|py|rs)$/i.test(u.calibration)))
            throw Error(`unit ${u.uid}: calibration is a ref to the unit's .calibration.tsx, not ${JSON.stringify(u.calibration)}`);
    }
    return units;
}
/** The groups that hold a unit or a group, nearest first: the group it names, then the group holding that one, and so on. */
export function groupsHolding(w, uid) {
    const groups = new Map((w?.groups ?? []).map(g => [g.uid, g])), chain = [];
    let from = (groups.get(uid) ?? (w?.units ?? []).find(u => u.uid === uid))?.group;
    while (from && groups.has(from) && !chain.includes(from)) {
        chain.push(from);
        from = groups.get(from).group;
    }
    return chain.map(u => groups.get(u));
}
/**
 * A world as read from its file at `addr`: the file's fields, its `id` and `address` (the address: a world is named
 * by it), each unit's `deviceAddress` (its definition's address) and `fromAddress`, and its `policies` normalized
 * (follow.js validateFollow: defaults filled; channels and maps resolve when a runner gives the definitions). What a
 * view reads; never saved.
 */
export function readWorld(doc, addr) {
    const w = validateWorld(doc);
    return { ...w, ...(w.policies ? { policies: w.policies.map(p => validateFollow(p, w)) } : {}), id: addr, address: addr, ...(w.from ? { fromAddress: resolveRef(addr, w.from) } : {}), units: w.units.map(u => ({ ...u, deviceAddress: resolveRef(addr, u.device), ...(u.release ? { releaseAddress: resolveRef(addr, u.release) } : {}), ...(u.calibration ? { calibrationAddress: resolveRef(addr, u.calibration) } : {}) })) };
}
/** The address of a world's model (`.3d.tsx`), or null. */
export const worldModelAddress = w => w?.model && w.address ? resolveRef(w.address, w.model) : null;
const allowed = (obj, fields) => Object.fromEntries(fields.filter(k => obj[k] !== undefined).map(k => [k, obj[k]]));
/** world.tsx as saved: what it was read as (id, address, resolved refs, draft) never reaches the file. */
export function exportWorld(w) {
    validateWorld(w);
    return JSON.stringify({ name: cleanText(w.name), ...(w.from ? { from: w.from } : {}), ...(w.model ? { model: w.model } : {}), ...(w.links ? { links: structuredClone(w.links) } : {}), ...(w.policies?.length ? { policies: structuredClone(w.policies) } : {}), ...(w.interlocks?.length ? { interlocks: structuredClone(w.interlocks) } : {}), ...(w.description ? { description: cleanText(w.description, 1000) } : {}), ...(w.space ? { space: { origin_mm: [...w.space.origin_mm], size_mm: [...w.space.size_mm] } } : {}), ...(w.groups?.length ? { groups: w.groups.map(g => ({ ...allowed(g, GROUP_FIELDS), ...(g.description !== undefined ? { description: cleanText(g.description) } : {}) })) } : {}), units: w.units.map(u => allowed(u, UNIT_FIELDS)), ...(w.view ? { view: exportWorldView(w.view) } : {}) }, null, 2);
}
/** The floor to draw: the declared space, or the units' footprint plus a margin when a world has no space. */
export function worldBounds(w, margin = 1500) {
    if (w.space) {
        const [ox, oy] = w.space.origin_mm, [sx, sy, sz] = w.space.size_mm;
        return { min: [ox, oy], max: [ox + sx, oy + sy], height: sz };
    }
    const placed = [...w.units, ...(w.groups ?? []).filter(g => g.size_mm)], xs = placed.map(u => u.position?.[0] ?? 0), ys = placed.map(u => u.position?.[1] ?? 0);
    if (!xs.length)
        return { min: [-margin, -margin], max: [margin, margin], height: 3000 };
    return { min: [Math.min(...xs) - margin, Math.min(...ys) - margin], max: [Math.max(...xs) + margin, Math.max(...ys) + margin], height: 3000 };
}
