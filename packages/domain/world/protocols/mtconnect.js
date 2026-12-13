/**
 * MTConnect (ANSI/MTC1.4), read only: the agent's HTTP documents as data. Pure: no network (docs/devices.md § MTConnect).
 *
 * An agent answers `probe` with an MTConnectDevices document (each device's components and DataItems), `current` and
 * `sample` with an MTConnectStreams document (observations, each with the agent's `sequence` and `timestamp`), and a bad
 * request with an MTConnectError document. Sources: MTConnect Standard Part 1.0 (Overview and Fundamentals) and Part 3.0
 * (Streams Information Model), v1.8.0, github.com/mtconnect/documentation; the agent is mtconnect/cppagent.
 *
 * - An observation the agent cannot know is `UNAVAILABLE` (a sample or event's CDATA, Part 3 § 5.3.4 and § 5.5.4) or an
 *   `Unavailable` condition (§ 5.9). It stays unknown here: `unknown: true`, the agent's word as the value, no number.
 * - A sequence is the agent's buffer position. `from` before `firstSequence` was overwritten (Part 1 § 8.3.2, OUT_OF_RANGE),
 *   and a new `instanceId` is a restarted agent whose sequences start again: both lose what lay between.
 */
import { parseXml, kids, kid, attr, textOf, descendants } from '../xml.js';

export const UNAVAILABLE = 'UNAVAILABLE';
export const CATEGORIES = Object.freeze(['SAMPLE', 'EVENT', 'CONDITION']);
/** A condition element's name is its fault state (Part 3 § 5.8.1); `Unavailable` is the unknown one (§ 5.9). */
export const CONDITION_LEVELS = Object.freeze({ Normal: 'NORMAL', Warning: 'WARNING', Fault: 'FAULT', Unavailable: 'UNAVAILABLE' });
const CONTAINERS = { Samples: 'SAMPLE', Events: 'EVENT', Condition: 'CONDITION' };
const num = s => (s === undefined || s === '' ? undefined : Number(s));

/** The Header's numbers as numbers; `instanceId` stays a string (it names the agent's run, it is not counted). */
function header(root) {
    const h = kid(root, 'Header');
    if (!h)
        throw Error('mtconnect: the document has no Header');
    const out = {};
    for (const [k, v] of Object.entries(h.attrs)) {
        if (k.includes(':'))
            continue;
        out[k] = /Sequence$|Size$|Count$/.test(k) && /^\d+$/.test(v) ? Number(v) : v;
    }
    return out;
}

/** Which document an agent answered: 'devices' | 'streams' | 'error' | 'assets'. */
export function documentKind(text) {
    const root = typeof text === 'string' ? parseXml(text) : text;
    const kinds = { MTConnectDevices: 'devices', MTConnectStreams: 'streams', MTConnectError: 'error', MTConnectAssets: 'assets' };
    const kind = kinds[root.local];
    if (!kind)
        throw Error(`mtconnect: <${root.local}> is not an MTConnect response document`);
    return kind;
}

const DATA_ITEM_FIELDS = ['id', 'name', 'type', 'subType', 'category', 'units', 'nativeUnits', 'representation', 'coordinateSystem', 'statistic', 'significantDigits'];
/** One component's DataItems and its sub-components, depth first. `path` names the components from the device down, and
 *  `within` holds their ids (the device's own id first), so a channel of a component covers everything under it. */
function walkComponent(el, path, within, out) {
    const here = { id: attr(el, 'id'), name: attr(el, 'name') ?? el.local, type: el.local };
    const ids = [...within, here.id];
    for (const list of kids(el, 'DataItems'))
        for (const d of kids(list, 'DataItem')) {
            const item = {};
            for (const f of DATA_ITEM_FIELDS) {
                const v = attr(d, f);
                if (v !== undefined)
                    item[f] = f === 'significantDigits' ? Number(v) : v;
            }
            if (!item.id || !CATEGORIES.includes(item.category))
                throw Error(`mtconnect: a DataItem needs an id and a category of ${CATEGORIES.join(', ')} (${item.id ?? 'no id'})`);
            out.push({ ...item, componentId: here.id, component: here.type, path, within: ids });
        }
    for (const list of kids(el, 'Components'))
        for (const c of kids(list))
            walkComponent(c, [...path, attr(c, 'name') ?? c.local], ids, out);
}

/**
 * An MTConnectDevices document (the `probe` answer): `{ header, devices: [{ id, name, uuid, agent, components, dataItems }] }`.
 * `components` are the device's top-level components; each DataItem names its component and the path to it. The
 * agent's own device (`<Agent>`, MTConnect 1.7+) is a device with `agent: true`.
 */
export function parseProbe(text) {
    const root = parseXml(text);
    if (documentKind(root) !== 'devices')
        throw Error(`mtconnect: a probe answers MTConnectDevices, not <${root.local}>`);
    const devices = [];
    for (const el of kids(kid(root, 'Devices'))) {
        if (el.local !== 'Device' && el.local !== 'Agent')
            continue;
        const dataItems = [];
        walkComponent(el, [], [], dataItems);
        const components = kids(kid(el, 'Components')).map(c => ({ id: attr(c, 'id'), name: attr(c, 'name') ?? c.local, type: c.local }));
        devices.push({ id: attr(el, 'id'), name: attr(el, 'name'), uuid: attr(el, 'uuid'), ...(el.local === 'Agent' ? { agent: true } : {}), components, dataItems });
    }
    return { header: header(root), devices };
}

/** A SAMPLE's value by its representation (Part 3 § 5.6): a number, numbers (a 3D position, a time series), or entries. */
function valueOf(el, category) {
    const text = textOf(el).trim();
    if (text === UNAVAILABLE)
        return { value: UNAVAILABLE, unknown: true };
    const entries = kids(el, 'Entry');
    if (entries.length || el.local.endsWith('DataSet') || el.local.endsWith('Table')) {
        const value = {};
        for (const e of entries) {
            const cells = kids(e, 'Cell');
            const key = attr(e, 'key');
            if (attr(e, 'removed') === 'true')
                value[key] = null;
            else if (cells.length)
                value[key] = Object.fromEntries(cells.map(c => [attr(c, 'key'), scalar(textOf(c).trim())]));
            else
                value[key] = scalar(textOf(e).trim());
        }
        return { value };
    }
    if (category !== 'SAMPLE')
        return { value: text };
    const parts = text.split(/\s+/).filter(Boolean);
    const numbers = parts.map(Number);
    if (!parts.length || numbers.some(n => !Number.isFinite(n)))
        return { value: text };
    return { value: el.local.endsWith('TimeSeries') || parts.length > 1 ? numbers : numbers[0] };
}
const scalar = s => (s !== '' && Number.isFinite(Number(s)) ? Number(s) : s);

/** "ACTUAL" stays; the element name's PascalCase back to the DataItem's type ("AxisFeedrate" → AXIS_FEEDRATE). */
export const typeOfElement = local => local.replace(/(TimeSeries|DataSet|Table)$/, '').replace(/^x:/, '').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();

/**
 * An MTConnectStreams document (`current` or `sample`): `{ header, observations }`, the observations in sequence order.
 * Each is `{ device, deviceUuid, componentId, component, dataItemId, name?, category, type, subType?, value, unknown?,
 * level? (a condition's fault state), nativeCode?, qualifier?, sampleCount?, timestamp, sequence }`.
 */
export function parseStreams(text) {
    const root = parseXml(text);
    if (documentKind(root) !== 'streams')
        throw Error(`mtconnect: current and sample answer MTConnectStreams, not <${root.local}>`);
    const observations = [];
    for (const ds of descendants(root, 'DeviceStream'))
        for (const cs of kids(ds, 'ComponentStream'))
            for (const box of kids(cs)) {
                const category = CONTAINERS[box.local];
                if (!category)
                    continue;
                for (const el of kids(box)) {
                    const sequence = num(attr(el, 'sequence'));
                    if (!Number.isInteger(sequence))
                        throw Error(`mtconnect: <${el.local}> has no sequence`);
                    const o = { device: attr(ds, 'name'), deviceUuid: attr(ds, 'uuid'), componentId: attr(cs, 'componentId'), component: attr(cs, 'component'), dataItemId: attr(el, 'dataItemId'), category, sequence, timestamp: attr(el, 'timestamp') };
                    for (const f of ['name', 'subType', 'nativeCode', 'nativeSeverity', 'qualifier', 'statistic', 'resetTriggered'])
                        if (attr(el, f) !== undefined)
                            o[f] = attr(el, f);
                    if (attr(el, 'sampleCount') !== undefined)
                        o.sampleCount = Number(attr(el, 'sampleCount'));
                    if (category === 'CONDITION') {
                        const level = CONDITION_LEVELS[el.local];
                        if (!level)
                            throw Error(`mtconnect: <${el.local}> is not a condition's fault state (Normal, Warning, Fault, Unavailable)`);
                        o.type = attr(el, 'type');
                        o.level = level;
                        const text = textOf(el).trim();
                        o.value = text || null;
                        if (level === 'UNAVAILABLE')
                            o.unknown = true;
                    }
                    else {
                        o.type = typeOfElement(el.local);
                        Object.assign(o, valueOf(el, category));
                    }
                    observations.push(o);
                }
            }
    observations.sort((a, b) => a.sequence - b.sequence);
    return { header: header(root), observations };
}

/** An MTConnectError document: `[{ errorCode, message }]` (Part 1 § 9; MTConnect 2.x names each error by its own element). */
export function parseError(text) {
    const root = parseXml(text);
    if (documentKind(root) !== 'error')
        throw Error(`mtconnect: <${root.local}> is not MTConnectError`);
    return kids(kid(root, 'Errors')).map(e => ({ errorCode: attr(e, 'errorCode'), message: (kid(e, 'ErrorMessage') ? textOf(kid(e, 'ErrorMessage')) : textOf(e)).trim() }));
}

/** The agent's request paths (Part 1 § 8): `/<device>/probe`, `/<device>/current`, `/<device>/sample?from&count`. */
export function requestPath(request, { device, from, count } = {}) {
    if (!['probe', 'current', 'sample'].includes(request))
        throw Error(`mtconnect: ${request} is not a request this client makes (probe, current, sample)`);
    const at = device ? `/${encodeURIComponent(device)}` : '';
    if (request !== 'sample')
        return `${at}/${request}`;
    if (!Number.isInteger(from) || from < 0 || !Number.isInteger(count) || count < 1)
        throw Error('mtconnect: a sample names from (a sequence) and count (1 or more)');
    return `${at}/sample?from=${from}&count=${count}`;
}

/**
 * Where a reader stands in an agent's buffer: `{ instanceId, next }`. `advance` takes the next streams document and says
 * what it covers: `{ observations, lost? }`. `lost: { from, to, why }` names sequences nobody will read again (the buffer
 * moved past them, or the agent restarted). A document of another device's agent or one that goes backwards throws.
 */
export function sequenceReader() {
    let instanceId = null, next = null;
    return {
        get next() { return next; },
        get instanceId() { return instanceId; },
        /** `current`: the state now, and where the next sample starts. */
        start({ header: h, observations }) {
            instanceId = String(h.instanceId);
            next = h.nextSequence;
            return { observations };
        },
        advance({ header: h, observations }) {
            if (instanceId === null)
                throw Error('mtconnect: read current before sample');
            if (String(h.instanceId) !== instanceId) {
                const was = instanceId;
                instanceId = String(h.instanceId);
                next = h.nextSequence;
                return { observations: [], lost: { from: null, to: null, why: `the agent restarted (instance ${was} → ${instanceId}): what it held is gone` }, restarted: true };
            }
            const fresh = observations.filter(o => o.sequence >= next);
            let lost;
            if (h.firstSequence > next)
                lost = { from: next, to: h.firstSequence - 1, why: 'the agent\'s buffer moved past them before they were read' };
            if (h.nextSequence < next)
                throw Error(`mtconnect: the agent's nextSequence went back (${h.nextSequence} < ${next}) with the same instance`);
            next = h.nextSequence;
            return { observations: fresh, ...(lost ? { lost } : {}) };
        }
    };
}

/**
 * The record of one observation on a channel's stream. A finite number is also `values[<key>]`, so the views and the
 * admission gate read it; anything else (a string, an array, entries, UNAVAILABLE) is only `value`.
 */
export function observationRecord(o, { key = o.name ?? o.dataItemId } = {}) {
    const r = { src: 'device', kind: 'state', status: 'reading', item: o.dataItemId, ...(o.name ? { name: o.name } : {}), category: o.category, type: o.type, ...(o.subType ? { subType: o.subType } : {}), value: o.value, timestamp: o.timestamp, sequence: o.sequence };
    if (o.level)
        r.level = o.level;
    for (const f of ['nativeCode', 'qualifier', 'sampleCount'])
        if (o[f] !== undefined)
            r[f] = o[f];
    if (o.unknown)
        r.unknown = true;
    else if (typeof o.value === 'number' && Number.isFinite(o.value))
        r.values = { [key]: o.value };
    return r;
}

/** Whether a channel covers an observation: its `items` (DataItem ids), else its `component` and everything below it. */
export function channelCovers(channel, probeDevice) {
    if (channel?.items) {
        const items = new Set(channel.items);
        return o => items.has(o.dataItemId);
    }
    if (!channel?.component)
        return () => true;
    const inside = new Set((probeDevice?.dataItems ?? []).filter(d => d.within.includes(channel.component)).map(d => d.id));
    if (!inside.size)
        throw Error(`mtconnect: the device has no component ${channel.component} with DataItems`);
    return o => inside.has(o.dataItemId);
}

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item';
/**
 * A device definition's channels from a probe: one read-only `mtconnect` channel per top-level component of the device,
 * and one for the DataItems on the device itself. Each names the agent's device and its component, so a session reads
 * only those DataItems. What a person or an agent writes into `definition.tsx`; nothing reads the probe at run time.
 */
export function channelsFromProbe(probe, { device } = {}) {
    const devices = probe.devices.filter(d => !d.agent);
    const d = device ? devices.find(x => x.name === device || x.uuid === device || x.id === device) : devices.length === 1 ? devices[0] : null;
    if (!d)
        throw Error(device ? `mtconnect: the agent has no device ${device}` : `mtconnect: the agent has ${devices.length} devices: name one (${devices.map(x => x.name).join(', ')})`);
    const channels = [];
    const ids = new Set();
    const add = (id, extra) => {
        let unique = id, n = 2;
        while (ids.has(unique))
            unique = `${id}-${n++}`;
        ids.add(unique);
        channels.push({ id: unique, dir: 'out', medium: 'records', format: 'mtconnect', transport: 'http', device: d.uuid ?? d.name, ...extra });
    };
    const own = d.dataItems.filter(x => x.componentId === d.id).map(x => x.id);
    if (own.length)
        add('device', { items: own });
    for (const c of d.components)
        if (d.dataItems.some(x => x.within[1] === c.id))
            add(slug(c.name), { component: c.id });
    return channels;
}

/** What an `mtconnect` channel may declare beyond the common fields (streams.js validateChannels). */
export function mtconnectChannelProblems(c) {
    const problems = [];
    if (c.dir !== 'out')
        problems.push('an mtconnect channel is read only: dir out');
    if (c.device !== undefined && (typeof c.device !== 'string' || !c.device))
        problems.push('device names the agent\'s device (its name or uuid)');
    if (c.component !== undefined && (typeof c.component !== 'string' || !c.component))
        problems.push('component is a component id');
    if (c.items !== undefined && (!Array.isArray(c.items) || !c.items.length || c.items.some(x => typeof x !== 'string' || !x)))
        problems.push('items is a list of DataItem ids');
    if (c.items !== undefined && c.component !== undefined)
        problems.push('a channel names its items or its component, not both');
    return problems;
}
