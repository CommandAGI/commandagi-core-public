/**
 * The endpoint a principal bound to a physical unit's channel (docs/devices.md § standing grants): where its driver
 * connects — a machine's address, a port, a serial device. A grant names a world, a unit and a channel, never a machine
 * on the network: an open that names an endpoint binds it, with the principal that opened it, and an open that names
 * none reaches only the bound endpoint, while the device there is the bound one. A person's open and an agent's are
 * held alike (owner decision 2026-10-31).
 *
 *   ~/.commandagi/endpoints.json   (mode 0600, beside grants.json; no secrets: an API key or a password is never kept)
 *   { "endpoints": [ { "world": "<world address>", "unit": "cnc-1", "channel": "gcode",
 *                      "endpoint": { "host": "10.0.0.5" }, "identity": { "mac": "aa:bb:cc:00:00:01" },
 *                      "by": "person:jacob", "at": ISO } ] }
 *
 * It stays on the host that drives the unit, never in world.tsx: a world names real things, and an endpoint is where
 * this host reaches one of them.
 *
 * `identity` is what the device at that endpoint said it was when it was bound (./drivers/identity.mjs), so a
 * swapped USB device or another machine on the bound address is not the unit a grant names. A row without one
 * is unchecked, and `unchecked` says why. A channel a page holds names no endpoint: its row is the identity alone.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { updateJsonFile } from './versions.mjs';
/** The connection fields that say which machine or port a driver reaches (tcp, udp, http, serial, adb, a listener). */
export const ENDPOINT_FIELDS = ['host', 'ip', 'port', 'url', 'path', 'serial', 'iface', 'bind'];
export const endpointsPath = userDir => path.join(userDir, 'endpoints.json');
/** The endpoint fields of an open's config ({} when it names none). */
export const endpointOf = (config = {}) => Object.fromEntries(ENDPOINT_FIELDS.filter(k => config?.[k] !== undefined && config[k] !== '').map(k => [k, config[k]]));
const same = (a, b) => a.world === b.world && a.unit === b.unit && a.channel === b.channel;
export async function readEndpoints(file) {
    let text;
    try {
        text = await readFile(file, 'utf8');
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return [];
        throw e;
    }
    try {
        const doc = JSON.parse(text);
        if (!Array.isArray(doc?.endpoints))
            throw Error('endpoints must be a list');
        return doc.endpoints;
    }
    catch (e) {
        // A file this host cannot read binds nothing: every agent open of a physical endpoint is refused until it is fixed.
        throw Object.assign(Error(`${file} is not valid (${e.message}); no agent opens a physical endpoint until it is fixed`), { status: 403 });
    }
}
export const boundEndpoint = async (file, at) => (await readEndpoints(file)).find(b => same(b, at)) ?? null;
/** A principal's act: the endpoint `config` names becomes the one for world/unit/channel (one per channel, the last open's). */
export async function bindEndpoint(file, { world, unit, channel, config, identity = null, unchecked = null, by, now = new Date() }) {
    if (!by)
        throw Object.assign(Error('a unit\'s endpoint is bound by a proven principal'), { status: 403 });
    const endpoint = endpointOf(config);
    if (!Object.keys(endpoint).length && !identity)
        return null;
    const when = { by, at: now.toISOString() };
    let row = { world, unit, channel, endpoint, ...(identity ? { identity } : unchecked ? { unchecked } : {}), ...when };
    await updateJsonFile(file, doc => {
        const rows = Array.isArray(doc?.endpoints) ? doc.endpoints : [];
        const was = rows.find(b => same(b, row));
        const here = was && JSON.stringify(was.endpoint) === JSON.stringify(endpoint);
        // An open that read nothing says nothing about the device: the one bound here stays the one agents must find.
        if (here && !identity && was.identity)
            row = { world, unit, channel, endpoint, identity: was.identity, ...when };
        if (here && JSON.stringify(was.identity) === JSON.stringify(row.identity) && was.unchecked === row.unchecked)
            return undefined;
        return { endpoints: [...rows.filter(b => !same(b, row)), row] };
    }, { mode: 0o600 });
    return row;
}
const shown = e => Object.entries(e).map(([k, v]) => k === 'host' || k === 'path' ? String(v) : `${k} ${v}`).join(', ');
/**
 * The config an agent's open of a physical run connects with: its own other fields, and the bound endpoint. An endpoint
 * field it names must equal the bound one; naming one with nothing bound, or one that was not bound, is refused.
 */
export function boundConfig(bound, config = {}, at) {
    const named = endpointOf(config), where = `${at.unit}.${at.channel}`;
    if (!bound) {
        if (Object.keys(named).length)
            throw Object.assign(Error(`nothing has bound an endpoint for ${where}: an open that names its address binds it, then an open that names none reaches it there`), { status: 403 });
        return config;
    }
    const off = Object.keys(named).filter(k => String(named[k]) !== String(bound.endpoint[k]));
    if (off.length)
        throw Object.assign(Error(`${where} is bound ${shown(bound.endpoint)} by ${bound.by}; this open names ${shown(Object.fromEntries(off.map(k => [k, named[k]])))}: an open away from the page reaches only the bound endpoint`), { status: 403 });
    const rest = Object.fromEntries(Object.entries(config ?? {}).filter(([k]) => !ENDPOINT_FIELDS.includes(k)));
    return { ...rest, ...bound.endpoint };
}
/**
 * The config an open away from the page connects with: its holder is held to the binding, and with nothing bound it has
 * no endpoint to reach.
 */
export function awayConfig(bound, config = {}, at) {
    if (!bound)
        throw Object.assign(Error(`nothing has bound an endpoint for ${at.unit}.${at.channel}: open it once at the page, then it opens there`), { status: 403 });
    return boundConfig(bound, config, at);
}
const said = i => Object.entries(i).map(([k, v]) => `${k} ${v}`).join(', ');
/** Why an open with nothing to compare is unchecked: what the bind kept, or that nothing was bound. */
export const uncheckedWhy = bound => bound ? bound.unchecked ?? `no identity was read when ${bound.by} bound it` : 'nothing has bound this channel, so no identity is kept';
/**
 * Whether the device answering now is the one bound and the one the unit declares: 'checked', 'unchecked'
 * when nothing could be compared, or a refusal. What was bound and cannot be read now is refused: an unknown device is
 * not the bound device. A declared serial is compared when the device reports one. `why` is why nothing was read.
 */
export function checkIdentity({ bound, declared, live, why = null }, at) {
    const where = `${at.unit}.${at.channel}`, stored = bound?.identity;
    if (stored) {
        if (!live)
            throw Object.assign(Error(`${where} was bound to the device with ${said(stored)} by ${bound.by}; its identity cannot be read now${why ? ` (${why})` : ''}, so nothing was opened: an open that names the endpoint binds what answers`), { status: 403 });
        const off = Object.keys(stored).filter(k => live[k] !== stored[k]);
        if (off.length)
            throw Object.assign(Error(`${where} was bound to the device with ${said(Object.fromEntries(off.map(k => [k, stored[k]])))} by ${bound.by}; the device answering there has ${off.map(k => `${k} ${live[k] ?? '(none read)'}`).join(', ')}: an open that names no endpoint reaches only the bound device; an open that names the endpoint binds this one`), { status: 403 });
    }
    if (declared && live?.serial && live.serial !== declared)
        throw Object.assign(Error(`${at.unit} declares serial ${declared}; the device answering at ${where} reports serial ${live.serial}: an agent opens only the machine the world names`), { status: 403 });
    return stored || (declared && live?.serial) ? 'checked' : 'unchecked';
}
