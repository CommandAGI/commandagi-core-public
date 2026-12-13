/**
 * THE WORLD'S OPERATIONS, declared once (docs/operations-and-tools.md § the shell). A world is code (`world.tsx`); these
 * are its parameterized one-shot verbs: place a unit, remove one, change a unit's device, rename the world, make a world. One
 * declaration each makes the shell's op panel (workbench/op-panel.js, opened from the world view and the palette), the
 * palette entry, and the local host's MCP tool with its validation (local-host/mcp.mjs: `world_place_unit`,
 * `world_set_device`, `world_remove_unit`, `world_rename`, `world_create`). A unit's position and rotation are not operations: the world
 * view's details edit them live (an inspector of the selected unit). `mountPart` carries a part on a unit: the part's
 * file is placed in the world's model and a link rides it on the unit's frame (`world_mount_part`).
 *
 * `run(params, ctx)` is the same function in both places; only `ctx` differs. The shell gives the world it shows and
 * edits its draft (saved into the code on save); the host reads the world's file and writes the edit back into it.
 *
 *   ctx.world              the world (readWorld: id = address), for placeUnit and rename
 *   ctx.worlds             the worlds here (create `from` names one, or a design)
 *   ctx.design(ref)        → the design (designs.js readDesign) a `.3d.tsx` ref or address names, for create
 *   ctx.writeModel(address, code)
 *                          writes a new model file for create (a world made from a design keeps its scene there)
 *   ctx.definition(ref)    → { address, def }: the device definition a ref from the world's file (or an address)
 *                          names; refuses one that does not read
 *   ctx.edit(change)       applies `change(worldSet) → worldSet` to the set that holds the world(s)
 *   ctx.freeAddress(name)  a world address in the folder that no world uses (worlds/<name>/world.tsx)
 *   ctx.placeInModel(part) → { node, model }: places the file `part` (an address) in the world's model as an
 *                          `<externalPart>` (world-model.js) and writes the model file; `node` is that part's id (the
 *                          name the model draws it by), `model` the model file's address
 *   ctx.say(key, english, values)
 *                          a refusal in the reader's language (the shell's resolver, key `workbench.world.errors.<key>`);
 *                          default: the English
 *
 * Pure: no DOM, no network, and no import of the layer: the layer is TypeScript (appkit-ui/operations/define.ts over
 * the SDK's schema.ts), which the shell and the local host load bundled (code/operations.js, built from
 * appkit-ui/operations/shell.ts). That module passes each declaration here through `defineOperation`.
 */
import { UNIT_ID } from './worlds.js';
import { placeUnit, patchUnit, removeUnit, addGroup, patchGroup, removeGroup, renameWorld, createWorld, duplicateWorld, freeUid, addSceneRobot, setWorldLinks, putPolicy } from './world-sets.js';
import { FOLLOW_DEFAULTS, followDirection } from './follow.js';
import { sceneRobotOf } from './sim-robots.js';
import { refFrom, folderOf, nameOf, resolveRef } from './addresses.js';
import { channelsOf } from './streams.js';
import { checkModelLinks, modelChannels } from './pose.js';
import { WORLD_MODEL_FILE, sceneWorldModel } from './world-model.js';
import { rebasedScene } from './designs.js';
import { realWorld, simulatedOnly } from './catalogs.js';

export const WORLD_ROOT = 'workbench.world';

/** The English catalog of these declarations (the shell's English is its code's; es and zh-Hans are in workbench.json). */
export const WORLD_MESSAGES = {
    operations: {
        placeUnit: {
            label: 'Place a unit',
            description: 'Place a device in this world as a new unit: its device definition (a definition.tsx), where it stands and how it is turned.',
            params: { device: 'Device definition', name: 'Name', uid: 'Unit id', position: 'Position', rotation: 'Rotation' },
        },
        setDevice: {
            label: 'Change device',
            description: 'Change what a unit of this world is: the device definition (a definition.tsx) its ref names. Its id, its name and where it stands stay.',
            params: { unit: 'Unit', device: 'Device definition' },
        },
        removeUnit: {
            label: 'Remove a unit',
            description: 'Take a unit out of this world: the unit and, in a design, the scene robot it is. A unit that a link of the world\'s model reads (a joint, an emit or a frame) stays until the link is changed.',
            params: { unit: 'Unit' },
        },
        addGroup: {
            label: 'Add a group',
            description: 'Add a group to this world: what units stand in (a shelf, a bench, a rack). It may stand in another group and may have a box (size, position, rotation) the world view draws. It is not a unit: nothing runs on it.',
            params: { name: 'Name', uid: 'Group id', parent: 'In group', size_mm: 'Size', position: 'Position', rotation: 'Rotation' },
        },
        patchGroup: {
            label: 'Change a group',
            description: 'Change a group of this world: its name, the group it stands in, its box. A field you leave out stays; an empty parent takes the group out of the group that holds it.',
            params: { group: 'Group', name: 'Name', parent: 'In group', size_mm: 'Size', position: 'Position', rotation: 'Rotation' },
        },
        removeGroup: {
            label: 'Remove a group',
            description: 'Take a group out of this world. The units and groups that stood in it stand in the group that held it, or in none.',
            params: { group: 'Group' },
        },
        setUnitGroup: {
            label: 'Put a unit in a group',
            description: 'Put a unit (or a group) in a group of this world, or take it out of its group (leave the group out). A group never stands in itself or in a group it holds.',
            params: { unit: 'Unit or group', group: 'Group' },
        },
        mountPart: {
            label: 'Mount a part on a unit',
            description: 'Carry a part on a unit: the part\'s 3D document is placed in this world\'s model, and it rides on the end of the unit\'s kinematic chain (tip) or at its tool point (tool), moved by an offset and turned by roll, pitch and yaw in that frame. A run poses it from the unit\'s own state: a servo bus\'s readings, or the simulation\'s frames of the robot the unit is.',
            params: { part: 'Part', unit: 'Unit', channel: 'Channel', at: 'At', offset_mm: 'Offset', rpy_deg: 'Roll, pitch, yaw' },
            values: { at: { tip: 'End of the chain (tip)', tool: 'Tool point' } },
        },
        rename: {
            label: 'Rename world',
            description: 'Give this world a new name. Its file and its address stay the same.',
            params: { name: 'Name' },
        },
        addSimulatedComputer: {
            label: 'Add a simulated computer',
            description: 'Place a simulated computer in this design: a computer (or a phone, for iOS and Android) whose screen, keyboard and pointer run on computaco, a ComputerWorld desktop of the system you choose. Nothing it does reaches a real computer.',
            params: { platform: 'System', name: 'Name', position: 'Position' },
            values: { platform: { ubuntu: 'Ubuntu', macos: 'macOS', windows: 'Windows', ios: 'iOS', android: 'Android' } },
        },
        addFollow: {
            label: 'Add a follow policy',
            description: 'Make one unit of this world follow another unit\'s joints (docs/follow.md): the follower, the leader, which run of the leader leads (its twin, its physical run, or a recorded run) and where the follower is driven (real hardware, or its robot in the twin). It is written into world.tsx; nothing starts until it is started.',
            params: { robot: 'Follower', leader: 'Leader', run: 'Leader run', reality: 'Follower is driven', hz: 'Rate', maxSpeed: 'Speed cap' },
            values: { reality: { physical: 'Physical · real hardware', simulation: 'In the twin (simulation)' } },
        },
        create: {
            label: 'New world',
            description: 'Make a world in the folder (worlds/<name>/world.tsx): real hardware, made from a world (a copy: new unit ids) or from a design (a .3d.tsx that places units: its units, its space and its view, and its scene in the world\'s model). A world is simulated by a simulated run of itself; a new simulation is a new .3d.tsx.',
            params: { name: 'Name', from: 'Made from' },
        },
    },
    errors: {
        uidTaken: '{world} already has a unit {uid}',
        noUnit: '{world} has no unit {uid}',
        noWorld: 'No world {from} here',
        noDesign: 'No design {from}: {reason}',
        designUidTaken: '{uid} of {from} is a unit of {world} already: a unit id names one real machine; rename the unit in the design, or make the world in another folder',
        simulatedNeedsSimulation: '{world} is a world of real things: a simulated computer is placed in a design (a .3d.tsx)',
        noGroup: '{world} has no group {uid}',
        uidTakenByGroup: '{world} already has a unit or group {uid}',
        unitLinked: '{uid} is read by the link of {nodes}: change that link first',
        noFrame: '{uid} has no channel with a kinematic chain to carry a part: name the channel',
        badMount: 'The part cannot ride on {uid}: {problems}',
        followSelf: 'A unit follows another run of itself (twin or physical), not the same run: {uid} cannot lead itself in {run}',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, WORLD_MESSAGES.errors[key], values) : WORLD_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
const refused = (ctx, key, values) => Object.assign(Error(say(ctx, key, values)), { human: true });
const label = id => `${WORLD_ROOT}.operations.${id}.label`;
const DEVICE_REF = 'The device definition: a path from the world\'s file (../../devices/<name>/definition.tsx) or an address (cloud://home/user-commandagi/global/devices/<name>/definition.tsx).';

export const placeUnitOperation = Object.freeze({
    id: 'placeUnit',
    label: label('placeUnit'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            device: { type: 'string', pattern: '\\S', 'x-pick': 'definition', description: DEVICE_REF },
            name: { type: 'string', pattern: '\\S', description: 'The unit\'s name (default: the definition\'s name).' },
            uid: { type: 'string', pattern: UNIT_ID.source, description: 'The unit\'s id in this world: lower case letters, digits and - (default: the definition\'s folder name, numbered when it is taken).' },
            position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, 'x-unit': 'mm', default: [0, 0, 0], description: 'Where the unit stands: x, y, z.' },
            rotation: { type: 'number', 'x-unit': 'rad', default: 0, description: 'How far the unit is turned about the vertical axis.' },
        },
        required: ['device', 'position', 'rotation'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const { address, def } = await ctx.definition(p.device.trim());
        const uid = p.uid ?? freeUid(ctx.world, nameOf(folderOf(address)));
        if (ctx.world.units.some(u => u.uid === uid))
            throw refused(ctx, 'uidTaken', { world: ctx.world.name, uid });
        const device = refFrom(ctx.world.address, address);
        // In a design a unit whose definition the engine steps is also a robot of its scene (sim-robots.js).
        const robot = simulatedOnly(ctx.world) && !(ctx.world.scene?.robots ?? []).some(r => r.id === uid) ? sceneRobotOf(def, { id: uid, device, position: p.position, rotation: p.rotation }) : null;
        await ctx.edit(ws => { const placed = placeUnit(ws, ctx.world.id, { uid, name: p.name ?? def.name ?? uid, device, deviceAddress: address, position: p.position, rotation: p.rotation }); return robot ? addSceneRobot(placed, ctx.world.id, robot) : placed; });
        return { uid, ...(robot ? { robot: uid } : {}) };
    },
});

export const setDeviceOperation = Object.freeze({
    id: 'setDevice',
    label: label('setDevice'),
    icon: 'cpu',
    params: {
        type: 'object',
        properties: {
            unit: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'unit', description: 'The unit: its id in this world.' },
            device: { type: 'string', pattern: '\\S', 'x-pick': 'definition', description: DEVICE_REF },
        },
        required: ['unit', 'device'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        if (!ctx.world.units.some(u => u.uid === p.unit))
            throw refused(ctx, 'noUnit', { world: ctx.world.name, uid: p.unit });
        const { address } = await ctx.definition(p.device.trim()), device = refFrom(ctx.world.address, address);
        await ctx.edit(ws => patchUnit(ws, ctx.world.id, p.unit, { device, deviceAddress: address }));
        return { unit: p.unit, device };
    },
});

export const removeUnitOperation = Object.freeze({
    id: 'removeUnit',
    label: label('removeUnit'),
    icon: 'x',
    params: {
        type: 'object',
        properties: { unit: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'unit', description: 'The unit: its id in this world.' } },
        required: ['unit'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        if (!ctx.world.units.some(u => u.uid === p.unit))
            throw refused(ctx, 'noUnit', { world: ctx.world.name, uid: p.unit });
        // A link that reads the unit would name a unit the world no longer has: the world would not read.
        const nodes = (ctx.world.links ?? []).filter(l => modelChannels([l]).some(c => c.unit === p.unit)).map(l => l.node);
        if (nodes.length)
            throw refused(ctx, 'unitLinked', { uid: p.unit, nodes: nodes.join(', ') });
        await ctx.edit(ws => removeUnit(ws, ctx.world.id, p.unit));
        return { unit: p.unit };
    },
});

const GROUP_HINT = 'The group: its id in this world.';
const boxProps = {
    size_mm: { type: 'array', items: { type: 'number', exclusiveMinimum: 0 }, minItems: 3, maxItems: 3, 'x-unit': 'mm', description: 'The group\'s box: width, depth, height. Without it the group is only a name.' },
    position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, 'x-unit': 'mm', description: 'Where the box stands: x, y, z (needs size).' },
    rotation: { type: 'number', 'x-unit': 'rad', description: 'How far the box is turned about the vertical axis (needs size).' },
};
const hasGroup = (w, uid) => (w.groups ?? []).some(g => g.uid === uid);
const needGroup = (ctx, uid) => { if (!hasGroup(ctx.world, uid)) throw refused(ctx, 'noGroup', { world: ctx.world.name, uid }); };
/** An edit the world does not read (a cycle, a box without a size) is a refusal the reader sees; the world is not changed. */
const edited = async (ctx, change) => { try { await ctx.edit(change); } catch (e) { throw Object.assign(e, { human: true }); } };

export const addGroupOperation = Object.freeze({
    id: 'addGroup',
    label: label('addGroup'),
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The group\'s name.' },
            uid: { type: 'string', pattern: UNIT_ID.source, description: 'The group\'s id (default: its name as an id, numbered when it is taken).' },
            parent: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'group', description: 'The group it stands in.' },
            ...boxProps,
        },
        required: ['name'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const uid = p.uid ?? freeUid(ctx.world, p.name.trim());
        if (ctx.world.units.some(u => u.uid === uid) || hasGroup(ctx.world, uid))
            throw refused(ctx, 'uidTakenByGroup', { world: ctx.world.name, uid });
        if (p.parent !== undefined)
            needGroup(ctx, p.parent);
        await edited(ctx, ws => addGroup(ws, ctx.world.id, { uid, name: p.name.trim(), ...(p.parent ? { group: p.parent } : {}), ...(p.size_mm ? { size_mm: p.size_mm } : {}), ...(p.position ? { position: p.position } : {}), ...(p.rotation !== undefined ? { rotation: p.rotation } : {}) }));
        return { uid };
    },
});

export const patchGroupOperation = Object.freeze({
    id: 'patchGroup',
    label: label('patchGroup'),
    icon: 'pencil',
    params: {
        type: 'object',
        properties: {
            group: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'group', description: GROUP_HINT },
            name: { type: 'string', pattern: '\\S', description: 'The group\'s new name.' },
            parent: { type: 'string', description: 'The group it stands in; empty: in none.' },
            ...boxProps,
        },
        required: ['group'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        needGroup(ctx, p.group);
        if (p.parent)
            needGroup(ctx, p.parent);
        const patch = { ...(p.name !== undefined ? { name: p.name.trim() } : {}), ...(p.parent !== undefined ? { group: p.parent || undefined } : {}), ...(p.size_mm ? { size_mm: p.size_mm } : {}), ...(p.position ? { position: p.position } : {}), ...(p.rotation !== undefined ? { rotation: p.rotation } : {}) };
        await edited(ctx, ws => patchGroup(ws, ctx.world.id, p.group, patch));
        return { group: p.group };
    },
});

export const removeGroupOperation = Object.freeze({
    id: 'removeGroup',
    label: label('removeGroup'),
    icon: 'x',
    params: { type: 'object', properties: { group: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'group', description: GROUP_HINT } }, required: ['group'], additionalProperties: false },
    async run(p, ctx) {
        needGroup(ctx, p.group);
        await edited(ctx, ws => removeGroup(ws, ctx.world.id, p.group));
        return { group: p.group };
    },
});

export const setUnitGroupOperation = Object.freeze({
    id: 'setUnitGroup',
    label: label('setUnitGroup'),
    icon: 'link',
    params: {
        type: 'object',
        properties: {
            unit: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'unit', description: 'The unit (or the group) to move: its id in this world.' },
            group: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'group', description: 'The group it stands in. Absent: in none.' },
        },
        required: ['unit'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        if (p.group !== undefined)
            needGroup(ctx, p.group);
        if (hasGroup(ctx.world, p.unit))
            await edited(ctx, ws => patchGroup(ws, ctx.world.id, p.unit, { group: p.group }));
        else if (ctx.world.units.some(u => u.uid === p.unit))
            await edited(ctx, ws => patchUnit(ws, ctx.world.id, p.unit, { group: p.group }));
        else
            throw refused(ctx, 'noUnit', { world: ctx.world.name, uid: p.unit });
        return { unit: p.unit, ...(p.group ? { group: p.group } : {}) };
    },
});

/** The name the link to be written is checked under, before the part it names is placed. */
const PROBE = 'the part';
export const mountPartOperation = Object.freeze({
    id: 'mountPart',
    label: label('mountPart'),
    icon: 'link',
    params: {
        type: 'object',
        properties: {
            part: { type: 'string', pattern: '\\S', 'x-pick': 'part', description: 'The part: its 3D document (a .3d.tsx), a path from the world\'s file or an address. It is placed in the world\'s model by its ref, never copied.' },
            unit: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'unit', description: 'The unit that carries it: its id in this world.' },
            channel: { type: 'string', pattern: '\\S', description: 'The unit\'s channel whose frame it rides on (default: the first that declares a kinematic chain).' },
            at: { type: 'string', enum: ['tip', 'tool'], default: 'tip', description: 'Where on that channel: the end of its kinematic chain (an arm\'s flange) or its tool point.' },
            offset_mm: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, 'x-unit': 'mm', default: [0, 0, 0], description: 'Where the part sits in that frame: x, y, z.' },
            rpy_deg: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, 'x-unit': 'deg', default: [0, 0, 0], description: 'How the part is turned in that frame: roll, pitch, yaw.' },
        },
        required: ['part', 'unit', 'at'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const unit = ctx.world.units.find(u => u.uid === p.unit);
        if (!unit)
            throw refused(ctx, 'noUnit', { world: ctx.world.name, uid: p.unit });
        const { def } = await ctx.definition(unit.deviceAddress ?? unit.device);
        const channels = channelsOf(def, unit);
        const channel = p.channel ?? channels.find(c => Array.isArray(c.kinematics?.links))?.id;
        if (!channel)
            throw refused(ctx, 'noFrame', { uid: p.unit });
        const frame = { unit: p.unit, channel, at: p.at ?? 'tip', ...(p.offset_mm?.some(v => v !== 0) ? { offset_mm: p.offset_mm } : {}), ...(p.rpy_deg?.some(v => v !== 0) ? { rpy_deg: p.rpy_deg } : {}) };
        // The link is held against the unit's channels before anything is written: a part placed in the model and left
        // on no frame would be a half-done mount.
        const problems = checkModelLinks([{ node: PROBE, frame }], ctx.world.units, uid => uid === p.unit ? channels : null);
        if (problems.length)
            throw refused(ctx, 'badMount', { uid: p.unit, problems: problems.map(x => x.replace(`link ${PROBE}: `, '')).join('; ') });
        const part = resolveRef(ctx.world.address, p.part.trim());
        const { node, model } = await ctx.placeInModel(part);
        await ctx.edit(ws => setWorldLinks(ws, ctx.world.id, { model: ctx.world.model ?? refFrom(ctx.world.address, model), links: [...(ctx.world.links ?? []), { node, frame }] }));
        return { node, model, frame };
    },
});

export const renameOperation = Object.freeze({
    id: 'rename',
    label: label('rename'),
    icon: 'pencil',
    params: { type: 'object', properties: { name: { type: 'string', pattern: '\\S', description: 'The world\'s new name.' } }, required: ['name'], additionalProperties: false },
    defaults: ctx => ({ name: ctx.world?.name }),
    async run(p, ctx) {
        await ctx.edit(ws => renameWorld(ws, ctx.world.id, p.name.trim()));
        return { name: p.name.trim() };
    },
});

/**
 * A simulated computer is a computer placed in a design, nothing more: the definition of a computer (or of a
 * phone) with the system it is drawn as in its computer-use channel's config. In a simulation run that channel binds
 * the simulator `computer-sim`, a computaco simulated computer (drivers.js; docs/providers/computaco.md); the system is the
 * engine it is placed as (`device:computerworld-<system>`).
 */
export const SIMULATED_COMPUTERS = Object.freeze({
    ubuntu: { device: 'cloud://home/user-commandagi/global/devices/generic-computer/definition.tsx', channel: 'computer' },
    macos: { device: 'cloud://home/user-commandagi/global/devices/generic-computer/definition.tsx', channel: 'computer' },
    windows: { device: 'cloud://home/user-commandagi/global/devices/generic-computer/definition.tsx', channel: 'computer' },
    ios: { device: 'cloud://home/user-commandagi/global/devices/generic-iphone/definition.tsx', channel: 'device' },
    android: { device: 'cloud://home/user-commandagi/global/devices/generic-android-phone/definition.tsx', channel: 'device' },
});

export const addSimulatedComputerOperation = Object.freeze({
    id: 'addSimulatedComputer',
    label: label('addSimulatedComputer'),
    icon: 'monitor',
    params: {
        type: 'object',
        properties: {
            platform: { type: 'string', enum: Object.keys(SIMULATED_COMPUTERS), default: 'ubuntu', description: 'The system the simulated computer runs: its desktop, its applications and its engine.' },
            name: { type: 'string', pattern: '\\S', description: 'The unit\'s name (default: its id, as ubuntu-computer).' },
            position: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, 'x-unit': 'mm', default: [0, 0, 0], description: 'Where the unit stands: x, y, z.' },
        },
        required: ['platform', 'position'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        if (realWorld(ctx.world))
            throw refused(ctx, 'simulatedNeedsSimulation', { world: ctx.world.name });
        const { device, channel } = SIMULATED_COMPUTERS[p.platform];
        const { address } = await ctx.definition(device);
        const uid = freeUid(ctx.world, `${p.platform}-computer`);
        await ctx.edit(ws => placeUnit(ws, ctx.world.id, { uid, name: p.name ?? uid, device: refFrom(ctx.world.address, address), deviceAddress: address, position: p.position, rotation: 0, channels: [{ id: channel, config: { platform: p.platform } }] }));
        return { uid, channel };
    },
});

/**
 * A follow policy of `world` (docs/follow.md § the declaration): `robot` follows `leader` (default: itself) in `run`,
 * driven in `reality`. Its id names its direction (`sim-control`, `digital-twin`, `teleop`, `replay`), numbered when the
 * world has one by that name. Only the fields that differ from the defaults are written, except the rate and the speed
 * cap, which the unit's card shows beside the toggle and so are written out.
 */
export function followSpec(world, { robot, leader = robot, run, reality, hz = FOLLOW_DEFAULTS.hz, maxSpeed = FOLLOW_DEFAULTS.maxSpeed }) {
    const spec = { id: '', kind: 'follow', robot, reality, leader: { unit: leader, run }, hz, maxSpeed };
    const base = followDirection(spec), taken = new Set((world.policies ?? []).map(p => p.id));
    let id = taken.has(base) ? `${base}-${robot}` : base, n = 2;
    while (taken.has(id))
        id = `${base}-${robot}-${n++}`;
    return { ...spec, id };
}
/** The declared follow policy of `world` that drives `uid` in `direction` (sim-control | digital-twin | …), or null. */
export const followOf = (world, uid, direction) => (world?.policies ?? []).find(p => p.kind === 'follow' && p.robot === uid && followDirection(p) === direction) ?? null;

export const addFollowOperation = Object.freeze({
    id: 'addFollow',
    label: label('addFollow'),
    icon: 'link',
    params: {
        type: 'object',
        properties: {
            robot: { type: 'string', pattern: UNIT_ID.source, 'x-pick': 'unit', description: 'The follower: a unit of this world.' },
            leader: { type: 'string', pattern: '\\S', 'x-pick': 'unit', description: 'The leader: a unit of this world, or an address <world>#<uid> (default: the follower itself).' },
            run: { type: 'string', pattern: '\\S', 'x-pick': 'leaderRun', default: 'twin', description: 'Which run of the leader leads: twin (the world\'s open simulated run), physical (its open physical run), or a ref to a recorded run\'s folder (replay).' },
            reality: { type: 'string', enum: ['physical', 'simulation'], default: 'physical', description: 'Where the follower is driven: physical (its hardware, through this computer\'s host) or simulation (its robot in the twin).' },
            hz: { type: 'number', exclusiveMinimum: 0, maximum: 200, 'x-unit': 'Hz', default: FOLLOW_DEFAULTS.hz, description: 'Goals per second to the follower.' },
            maxSpeed: { type: 'number', exclusiveMinimum: 0, 'x-unit': 'rad/s', default: FOLLOW_DEFAULTS.maxSpeed, description: 'The speed cap of each joint of the follower.' },
        },
        required: ['robot', 'run', 'reality'],
        additionalProperties: false,
    },
    defaults: ctx => ({ run: 'twin', reality: realWorld(ctx.world) ? 'physical' : 'simulation' }),
    async run(p, ctx) {
        if (!ctx.world.units.some(u => u.uid === p.robot))
            throw refused(ctx, 'noUnit', { world: ctx.world.name, uid: p.robot });
        const leader = p.leader ?? p.robot;
        if (!leader.includes('#') && !ctx.world.units.some(u => u.uid === leader))
            throw refused(ctx, 'noUnit', { world: ctx.world.name, uid: leader });
        // The same unit leads only from its other run: sim control (twin → physical), digital twin (physical → twin).
        if (leader === p.robot && ((p.run === 'twin' && p.reality === 'simulation') || (p.run === 'physical' && p.reality === 'physical')))
            throw refused(ctx, 'followSelf', { uid: p.robot, run: p.run });
        const spec = followSpec(ctx.world, { ...p, leader });
        await edited(ctx, ws => putPolicy(ws, ctx.world.id, spec));
        return { policy: spec.id, direction: followDirection(spec) };
    },
});

export const createOperation = Object.freeze({
    id: 'create',
    label: label('create'),
    icon: 'globe',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'The new world\'s name; its folder is made from it.' },
            from: { type: 'string', 'x-pick': 'world', description: 'What the world is made from: a world (a copy: new real hardware, so each unit id gets the new world\'s prefix) or a design, a .3d.tsx that places units (its units keep their ids, and its scene goes into the world\'s model, which a simulated run of the world steps).' },
        },
        required: ['name', 'from'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const name = p.name.trim(), at = await ctx.freeAddress(name);
        if (DESIGN_FILE.test(p.from))
            return createFromDesign(p, ctx, name, at);
        const from = ctx.worlds.find(w => w.id === p.from || w.address === p.from);
        if (!from)
            throw refused(ctx, 'noWorld', { from: p.from });
        const refOf = u => refFrom(at, u.deviceAddress);
        const prefix = nameOf(folderOf(at));
        await ctx.edit(ws => duplicateWorld(ws, from.id, { address: at, name, from: refFrom(at, from.id), refOf, prefix }));
        return { world: at };
    },
});
const DESIGN_FILE = /\.3d\.tsx$/;
/**
 * A world made from a design ("make it real", docs/next/dissolve-simulation-worlds.md decision 6): the design's units
 * with their ids (the scene's robots name them, so a simulated run of the world drives the same units), its space, view
 * and description, and `from` naming it. Its scene goes into the world's model, written beside the world
 * (`model.3d.tsx`, each ref named again from there): a world declares no physics of its own. A unit id that a world here
 * already uses is refused, since a world's unit id names one real machine.
 */
async function createFromDesign(p, ctx, name, at) {
    let design;
    try {
        design = await ctx.design(p.from);
    }
    catch (e) {
        throw refused(ctx, 'noDesign', { from: p.from, reason: e.message });
    }
    for (const u of design.units) {
        const holder = ctx.worlds.find(w => w.units.some(x => x.uid === u.uid));
        if (holder)
            throw refused(ctx, 'designUidTaken', { uid: u.uid, from: design.address, world: holder.name });
    }
    const model = design.scene ? WORLD_MODEL_FILE : undefined;
    if (model) {
        const modelAt = resolveRef(at, model);
        await ctx.writeModel(modelAt, sceneWorldModel(name, rebasedScene(design.scene, ref => refFrom(modelAt, resolveRef(design.address, ref)))));
    }
    await ctx.edit(ws => createWorld(ws, { address: at, name, from: refFrom(at, design.address), description: design.description, view: design.view, space: design.space, units: design.units, refOf: u => refFrom(at, u.deviceAddress), model }));
    return { world: at, ...(model ? { model: resolveRef(at, model) } : {}) };
}

export const WORLD_OPERATIONS = [placeUnitOperation, addSimulatedComputerOperation, setDeviceOperation, removeUnitOperation, addGroupOperation, patchGroupOperation, removeGroupOperation, setUnitGroupOperation, mountPartOperation, renameOperation, addFollowOperation, createOperation];

/**
 * How an agent reaches them (operationAppTool): `world_place_unit`, `world_add_simulated_computer`, `world_mount_part` and `world_rename` take the world they act on;
 * `world_set_device` likewise; `world_create` takes none (the call's folder holds the new world).
 */
const WORLD_TARGET = { properties: { world: { type: 'string', description: 'The world: its world.tsx as an address, an absolute path, or a path relative to the folder.' } }, required: ['world'] };
const NOTE = 'The edit is written into the world\'s code (world.tsx) as the smallest change of its text.';
export const WORLD_AGENT = { prefix: 'world', root: WORLD_ROOT, messages: WORLD_MESSAGES, target: WORLD_TARGET, note: NOTE };
export const WORLDS_AGENT = { prefix: 'world', root: WORLD_ROOT, messages: WORLD_MESSAGES, target: { properties: {} }, note: NOTE };
/** Each operation with the agent surface its tool is made with. */
export const WORLD_DECLARED = [
    { op: placeUnitOperation, agent: WORLD_AGENT, host: 'world' },
    { op: addSimulatedComputerOperation, agent: WORLD_AGENT, host: 'world' },
    { op: setDeviceOperation, agent: WORLD_AGENT, host: 'world' },
    { op: removeUnitOperation, agent: WORLD_AGENT, host: 'world' },
    { op: addGroupOperation, agent: WORLD_AGENT, host: 'world' },
    { op: patchGroupOperation, agent: WORLD_AGENT, host: 'world' },
    { op: removeGroupOperation, agent: WORLD_AGENT, host: 'world' },
    { op: setUnitGroupOperation, agent: WORLD_AGENT, host: 'world' },
    { op: mountPartOperation, agent: WORLD_AGENT, host: 'world' },
    { op: renameOperation, agent: WORLD_AGENT, host: 'world' },
    { op: addFollowOperation, agent: WORLD_AGENT, host: 'world' },
    { op: createOperation, agent: WORLDS_AGENT, host: 'world' },
];
/**
 * The palette's entry of each operation on the world shown (`when`: whether it is offered for that world), the id the
 * command is registered under. The unit menu, the world view and the palette run the same declaration.
 */
export const WORLD_PALETTE = [
    { op: placeUnitOperation, id: 'world.place-unit', when: () => true },
    { op: addSimulatedComputerOperation, id: 'world.add-simulated-computer', when: w => !realWorld(w) },
    { op: setDeviceOperation, id: 'world.set-device', when: () => true },
    { op: removeUnitOperation, id: 'world.remove-unit', when: () => true },
    { op: addGroupOperation, id: 'world.add-group', when: () => true },
    { op: patchGroupOperation, id: 'world.change-group', when: w => (w.groups ?? []).length > 0 },
    { op: removeGroupOperation, id: 'world.remove-group', when: w => (w.groups ?? []).length > 0 },
    { op: setUnitGroupOperation, id: 'world.set-unit-group', when: w => (w.groups ?? []).length > 0 },
    { op: mountPartOperation, id: 'world.mount-part', when: () => true },
    { op: renameOperation, id: 'world.rename', when: () => true },
    { op: addFollowOperation, id: 'world.add-follow', when: w => w.units.length > 0 },
];
/** This module as the shell's index lists it (./declared.js). */
export const WORLD = { root: WORLD_ROOT, messages: WORLD_MESSAGES, operations: WORLD_OPERATIONS, agents: WORLD_DECLARED };
