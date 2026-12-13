/**
 * A DEVICE DEFINITION'S OPERATIONS, declared once (docs/operations-and-tools.md § the shell). A definition is code
 * (`definition.tsx`); its parameterized one-shot verbs start one (`newDefinition`, from the devices app), add a channel,
 * change what the definition says of itself, change one channel, and remove one. The declarations make the shell's op
 * panels (opened from the definition's own view and a card in the world view, and from the palette) and the local
 * host's MCP tools (`device_add_channel`, `device_edit_definition`, `device_edit_channel`, `device_remove_channel`; an
 * agent starts a definition by writing its file).
 *
 * `run(params, ctx)` is the same function in both places:
 *
 *   ctx.device             the definition as read (readDevice: its channels, its name)
 *   ctx.edit(change)       applies `change(document) → document` to the definition's document and writes the edit into
 *                          its code (the smallest change of its text; a change the code cannot say is refused)
 *   ctx.create(folder, doc) (newDefinition) writes `doc` into a new `devices/<folder>/definition.tsx` → its address
 *   ctx.say(key, english, values)
 *                          a refusal in the reader's language (key `workbench.device.errors.<key>`); default: English
 *
 * Pure: no DOM, no network, no import of the layer (./declared.js).
 */
import { DIRS, MEDIA, validateChannels } from './streams.js';

export const DEVICE_ROOT = 'workbench.device';

export const DEVICE_MESSAGES = {
    operations: {
        addChannel: {
            label: 'Add a channel',
            description: 'Add a channel to this device definition: a way the device takes commands or gives records, video, audio or bytes. A driver binds it by its format and transport.',
            params: { id: 'ID', dir: 'Direction', medium: 'Medium', format: 'Format', transport: 'Transport' },
            values: {
                dir: { in: 'In · to the device', out: 'Out · from the device', duplex: 'Both ways' },
                medium: { records: 'Records', video: 'Video', audio: 'Audio', bytes: 'Bytes' },
            },
        },
        newDefinition: {
            label: 'New device definition',
            description: 'Start a device definition in this folder: devices/<folder>/definition.tsx, written as code. It starts with no channels and no geometry (a layout placeholder); add its channels next.',
            params: { name: 'Name', folder: 'Folder' },
        },
        editDefinition: {
            label: 'Edit the definition',
            description: 'Change what this definition says of itself: its name, who makes it, its model number and its size. Each change is written into its code.',
            params: { name: 'Name', manufacturer: 'Manufacturer', modelNumber: 'Model number', dimensions: 'Size / mm' },
        },
        editChannel: {
            label: 'Change a channel',
            description: 'Change one of this definition\'s channels: the direction, medium, format or transport it takes, its encoding, or its joints (a servo bus\'s servos). The change is written into its code.',
            params: { id: 'Channel', dir: 'Direction', medium: 'Medium', format: 'Format', transport: 'Transport', encoding: 'Encoding', joints: 'Joints' },
            values: {
                dir: { in: 'In · to the device', out: 'Out · from the device', duplex: 'Both ways' },
                medium: { records: 'Records', video: 'Video', audio: 'Audio', bytes: 'Bytes' },
            },
        },
        removeChannel: {
            label: 'Remove a channel',
            description: 'Remove a channel from this definition, written out of its code. A unit that uses that channel loses it.',
            params: { id: 'Channel' },
        },
    },
    errors: {
        channelTaken: '{device} already has a channel {id}',
        channelMissing: '{device} has no channel {id}',
        nothingToChange: 'Nothing to change: set at least one field',
        definitionTaken: '{at} already holds a device definition',
        folderNeeded: 'Name the folder: lower case letters, digits and -',
    },
};

const say = (ctx, key, values) => ctx.say ? ctx.say(key, DEVICE_MESSAGES.errors[key], values) : DEVICE_MESSAGES.errors[key].replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));

export const addChannelOperation = Object.freeze({
    id: 'addChannel',
    label: `${DEVICE_ROOT}.operations.addChannel.label`,
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$', description: 'The channel\'s id in this definition: lower case letters, digits and - (cam, gcode, arm).' },
            dir: { type: 'string', enum: DIRS, default: 'duplex', description: 'Seen from the device: in (commands into it), out (what it gives), or both ways.' },
            medium: { type: 'string', enum: MEDIA, default: 'records', description: 'What travels: records (JSON lines), video, audio or bytes.' },
            format: { type: 'string', pattern: '\\S', description: 'The format of what travels, which a driver binds: gcode-chat, robot-ctrl, print-job, video, audio …' },
            transport: { type: 'string', pattern: '\\S', description: 'How it is reached: serial, tcp, http, ble, relay … Absent: the driver\'s own.' },
        },
        required: ['id', 'dir', 'medium', 'format'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        if ((ctx.device.channels ?? []).some(c => c.id === p.id))
            throw Object.assign(Error(say(ctx, 'channelTaken', { device: ctx.device.name, id: p.id })), { human: true });
        const channel = { id: p.id, dir: p.dir, medium: p.medium, format: p.format.trim(), ...(p.transport !== undefined ? { transport: p.transport.trim() } : {}) };
        // The definition's own rules (a media format, seals on an out channel) refuse here, before anything is written.
        validateChannels([...(ctx.device.channels ?? []), channel]);
        await ctx.edit(doc => ({ ...doc, channels: [...(doc.channels ?? []), channel] }));
        return { channel: p.id };
    },
});

/**
 * The channel `id` of this definition, as read (`ctx.device`), and where it sits in the list. A channel the definition
 * does not have is refused by name, in the reader's language.
 */
const channelAt = (ctx, id) => {
    const channels = ctx.device.channels ?? [], i = channels.findIndex(c => c.id === id);
    if (i < 0)
        throw Object.assign(Error(say(ctx, 'channelMissing', { device: ctx.device.name, id })), { human: true });
    return { channels, i, channel: channels[i] };
};
const nothingToChange = ctx => Object.assign(Error(say(ctx, 'nothingToChange', {})), { human: true });

/** What a definition says of itself, in the fields this verb changes: what `readDevice` gives back for them. */
const saidOfItself = d => ({ name: d.name, manufacturer: d.manufacturer, model_number: d.model_number, dimensions_mm: d.dimensions_mm });

export const editDefinitionOperation = Object.freeze({
    id: 'editDefinition',
    label: `${DEVICE_ROOT}.operations.editDefinition.label`,
    icon: 'pencil',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'What the device is called (Bench lamp, Ender-3 V3 SE, Lab arm).' },
            manufacturer: { type: 'string', pattern: '\\S', description: 'Who makes it (Brother, Trossen Robotics, CommandAGI).' },
            modelNumber: { type: 'string', pattern: '\\S', description: 'Its model number (QL-820NWB, ALOHA).' },
            dimensions: { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3, 'x-unit': 'mm', description: 'Its size: x, y, z in mm.' },
        },
        additionalProperties: false,
    },
    async run(p, ctx) {
        const change = {};
        if (p.name !== undefined) change.name = p.name.trim();
        if (p.manufacturer !== undefined) change.manufacturer = p.manufacturer.trim();
        if (p.modelNumber !== undefined) change.model_number = p.modelNumber.trim();
        if (p.dimensions !== undefined) change.dimensions_mm = p.dimensions;
        const now = saidOfItself(ctx.device);
        if (Object.entries(change).every(([k, v]) => JSON.stringify(v) === JSON.stringify(now[k])))
            throw nothingToChange(ctx);
        await ctx.edit(doc => ({ ...doc, ...change }));
        return { name: change.name ?? ctx.device.name };
    },
});

export const editChannelOperation = Object.freeze({
    id: 'editChannel',
    label: `${DEVICE_ROOT}.operations.editChannel.label`,
    icon: 'pencil',
    params: {
        type: 'object',
        properties: {
            id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$', description: 'The channel to change, by its id in this definition (cam, gcode, arm).' },
            dir: { type: 'string', enum: DIRS, description: 'Seen from the device: in (commands into it), out (what it gives), or both ways.' },
            medium: { type: 'string', enum: MEDIA, description: 'What travels: records (JSON lines), video, audio or bytes.' },
            format: { type: 'string', pattern: '\\S', description: 'The format of what travels, which a driver binds: gcode-chat, robot-ctrl, print-job, video, audio …' },
            transport: { type: 'string', pattern: '\\S', description: 'How it is reached: serial, tcp, http, ble, relay … Absent: the driver\'s own.' },
            encoding: { type: 'object', additionalProperties: true, description: 'A bytes channel\'s encoding (docs/formats.md § bytes): { "type": "frames", … } or { "type": "raw" }.' },
            joints: { type: 'object', additionalProperties: true, description: 'A servo-bus channel\'s joint map: joint id → { servo, min, max, home }.' },
        },
        required: ['id'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const { channels, i, channel } = channelAt(ctx, p.id);
        const next = { ...channel };
        if (p.dir !== undefined) next.dir = p.dir;
        if (p.medium !== undefined) next.medium = p.medium;
        if (p.format !== undefined) next.format = p.format.trim();
        if (p.transport !== undefined) next.transport = p.transport.trim();
        if (p.encoding !== undefined) next.encoding = p.encoding;
        if (p.joints !== undefined) next.joints = p.joints;
        if (JSON.stringify(next) === JSON.stringify(channel))
            throw nothingToChange(ctx);
        // The definition's own rules (a media format, seals on an out channel, a servo bus's joints) refuse here.
        validateChannels(channels.map((c, j) => j === i ? next : c));
        await ctx.edit(doc => ({ ...doc, channels: (doc.channels ?? []).map(c => c.id === p.id ? next : c) }));
        return { channel: p.id };
    },
});

export const removeChannelOperation = Object.freeze({
    id: 'removeChannel',
    label: `${DEVICE_ROOT}.operations.removeChannel.label`,
    icon: 'x',
    params: {
        type: 'object',
        properties: {
            id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$', description: 'The channel to remove, by its id in this definition (cam, gcode, arm).' },
        },
        required: ['id'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        channelAt(ctx, p.id);
        await ctx.edit(doc => ({ ...doc, channels: (doc.channels ?? []).filter(c => c.id !== p.id) }));
        return { channel: p.id };
    },
});

/**
 * What a definition is before anything is said about it: a name, no geometry (it draws the generic placeholder) and no
 * claim of being a product anyone picked. Its channels are added next (addChannel).
 */
export const blankDefinition = name => ({ name, fidelity: 'layout-proxy', status: 'proxy' });
/** A folder name made from a definition's name: `Bench lamp` → `bench-lamp`. */
export const definitionFolder = name => String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
/**
 * Start a definition (`devices/<folder>/definition.tsx`) in the folder the context offers. `ctx.create(folder, doc)`
 * writes the document into a new file there and answers its address; a file already there is refused by the shell.
 */
export const newDefinitionOperation = Object.freeze({
    id: 'newDefinition',
    label: `${DEVICE_ROOT}.operations.newDefinition.label`,
    icon: 'plus',
    params: {
        type: 'object',
        properties: {
            name: { type: 'string', pattern: '\\S', description: 'What the device is called: Bench lamp, Ender-3 V3 SE, Lab arm.' },
            folder: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]*$', description: 'Its folder under devices/: lower case letters, digits and - (bench-lamp). Absent: made from the name.' },
        },
        required: ['name'],
        additionalProperties: false,
    },
    async run(p, ctx) {
        const folder = p.folder ?? definitionFolder(p.name);
        if (!folder)
            throw Object.assign(Error(say(ctx, 'folderNeeded', {})), { human: true });
        return { definition: await ctx.create(folder, blankDefinition(p.name.trim())) };
    },
});

const DEVICE_TARGET = { properties: { device: { type: 'string', description: 'The definition: its definition.tsx as an address, an absolute path, or a path relative to the folder.' } }, required: ['device'] };
export const DEVICE_AGENT = { prefix: 'device', root: DEVICE_ROOT, messages: DEVICE_MESSAGES, target: DEVICE_TARGET, note: 'The edit is written into the definition\'s code (definition.tsx) as the smallest change of its text.' };

/** This module as the shell's index lists it (./declared.js). */
export const DEVICE = {
    root: DEVICE_ROOT, messages: DEVICE_MESSAGES,
    operations: [addChannelOperation, editDefinitionOperation, editChannelOperation, removeChannelOperation, newDefinitionOperation],
    agents: [addChannelOperation, editDefinitionOperation, editChannelOperation, removeChannelOperation].map(op => ({ op, agent: DEVICE_AGENT, host: 'device' })),
};
