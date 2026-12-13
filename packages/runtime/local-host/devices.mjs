/**
 * Host drivers: the local commandagi host holds connections a browser cannot open (TCP, UDP, LAN HTTP, OS input) and
 * streams what the device says back to the page, which records it (packages/runtime/adapters/drivers/host.js). Every route
 * is called by the commandagi page with its token; opening a session, running a program and stopping are that page's
 * explicit actions. Nothing here retries a physical command, and connection settings stay in this process's memory.
 *
 *   POST /devices/open            { driver, channel, unit, config, stands?, start? }  → { session, status }  (stands:
 *                                 where the page's stream of a channel its device seals stands, StreamWriter.stands();
 *                                 start: the state a simulator continues from, which only a simulator takes)
 *   POST /devices/choices         { driver, key, config }  → [{ value, label }]  options for one connection field
 *   GET  /devices/<id>/events     newline-delimited JSON: { type: 'record' | 'log' | 'status' | 'frame' | 'bytes' | 'lines' |
 *                                 'media' | 'link' | 'drawing', ... } (bytes: { data: base64 } — a raw channel's output,
 *                                 recorded as its data.bin; lines: { lines } and media: { data: base64, t? } — what a device
 *                                 sealed itself, or a clip it posted (its arrival time in t), kept byte for byte;
 *                                 link: { state: 'lost' | 'back' } — its device's link;
 *                                 drawing: { code, frame, t } — a .draw.tsx an agent drew on the screen, kept in the run)
 *   POST /devices/<id>/run        { program, name?, confirmed, unitKey, confirmedUnitKey } → driver result (name: the
 *                                 program's own file name, which a print server uploads it under)
 *   POST /devices/<id>/send       { record }   one command record (drivers that take single commands)
 *                                 (the token names the principal; an arm or take_over needs the grant's arm verb)
 *   POST /devices/<id>/trajectory { op, … }    a screen's learned task (./computer-trajectory.mjs, docs/computer-use.md
 *                                 § learning a task from your own runs): start { goal } | finish { ok } | freeze { name }
 *                                 | chains | play { name, goal }. A run records what the person sends while it is open;
 *                                 freeze writes skills/<name>/skill.tsx in the request's folder (x-commandagi-folder)
 *   POST /devices/<id>/stop       the driver's safing action
 *   POST /devices/<id>/close
 *   GET  /devices/grants?world&unit&channel&verb   → { principal, grants, grant | null, reason? }  the page's own grants
 *   GET  /devices/grants?all=1    → { principal, grants: every grant on this computer }  (settings → grants)
 *   GET  /devices/streams         → [{ world, unit, channel, run, stream, root, medium }] streams held open now: this
 *                                   host's agents' (relay callers included) and every open page's; `root` is the folder
 *                                   whose runs/ holds the run, `medium` the stream's (records, video, audio …)
 *   POST /devices/grants          { principal?, world, units?, channels?, verbs?, hours?, note?, thread? } → the new grant; or
 *                                 { principal?, files: [prefix…], hours?, note? } → a files grant (write_file under those
 *                                 prefixes of the request's folder, x-commandagi-folder: the host names it by address,
 *                                 and a folder it cannot write has none); or
 *                                 { principal?, venues: [venue…], symbols?, maxQty?, maxNotional?, perDay?, hours?, note? }
 *                                 → a market grant (orders from the market files in the request's folder, docs/formats.md)
 *   DELETE /devices/grants/<id>   revoke one (the owner's explicit act at the page, like `commandagi grant revoke`: a
 *                                 thread's agent grant when the thread closes, or any grant from settings → grants);
 *                                 revoking only takes authority away
 *
 * Grants (./grants.mjs) replace the page's typed confirmation: the page arms and runs a physical unit without a prompt
 * when its person (`person:<os user>`) holds a grant on it, and otherwise offers to make one. Making a grant is the
 * owner's explicit act at their own page (a click on the grant form, carrying the per-launch page token behind the
 * Origin guard) — the same act as `commandagi grant add`; no MCP tool or agent route reaches it.
 *
 * The same sessions are opened by agents under standing grants (./control.mjs, the MCP tools): `open(body, extra)`
 * takes `extra.principal` and `extra.observe(event)`, and every command or note record a session emits carries `by`,
 * the principal whose action it was (the person at the page is `person:<os user>`).
 */
import { randomBytes, createHash } from 'node:crypto';
import { DRIVERS, simulates } from '../../domain/world/drivers.js';
import { gatedSession } from '../../domain/world/admission.js';
import { parseUnitKey } from '../../domain/world/streams.js';
import { awayConfig, checkIdentity, uncheckedWhy, boundEndpoint, endpointsPath, bindEndpoint } from './endpoints.mjs';
import { readGrants, addGrant, revokeGrant, authorize, isSafingCommand, safingRefusal, isFilePrefix, VERBS, SAFING, PRINCIPAL } from './grants.mjs';
import { hoursRefusal } from '../../domain/world/grants.js';
import { listensOnNetwork } from './drivers/mavlink-link.mjs';
import { nodeWebSerial, listSerialPorts } from './drivers/node-serial.mjs';
import { usbIdentity } from './drivers/identity.mjs';
import { unitBuses } from '../adapters/drivers/unit-buses.js';
import { simRapier } from './sim-rapier.mjs';
import { createTrajectory, freezeTrajectory, chainsIn, chainIn, playTrajectory, computerOver } from './computer-trajectory.mjs';
import path from 'node:path';
/** The hashes of the seals a session handed over (its newest 4096): the only ones its page may have anchored at once. */
function sealsOf(s, lines) {
    for (const line of lines)
        if (typeof line === 'string' && line.includes('"seal"') && (() => { try { return JSON.parse(line).kind === 'seal'; } catch { return false; } })()) {
            (s.seals ??= new Set()).add(createHash('sha256').update(line).digest('hex'));
            if (s.seals.size > 4096)
                s.seals.delete(s.seals.values().next().value);
        }
}
/** The host drivers that open a listener on this computer's network (./drivers/lan-relay.mjs) for devices that dial in.
 *  Off unless the person turns on `devices.lanListener` (settings.json, docs/devices.md § the LAN listener): nothing
 *  on the LAN reaches this host by default. */
export const LAN_LISTENERS = Object.freeze(['host-relay', 'host-wire-sealed-frames', 'host-wire-sealed-index', 'host-wire-sealed-state', 'host-wire-firmware', 'host-wire-speaker', 'lan-audio-push']);
/**
 * Host driver modules by id, loaded on first use. Each exports
 *   open({ channel, unit, config, onRecord, onLog, onStatus, onFrame, onBytes, onLines, onMedia, onLink, stands?, host,
 *          services }) → { status, send?, run?, stop?, close?, frameRequest? }
 * A channel with `seals: "device"` is written by its device alone, so its driver hands over only what the device sealed,
 * byte for byte: `onLines(lines)` (records and their seals), `onMedia(bytes)` (the growth of its media file) and
 * `onLink('lost' | 'back')` (its device's link; any driver may report its link so). `stands` says where that stream stands when it opens (StreamWriter
 * stands()), so the driver keeps only a group that extends it. `streamAt`: that stream's folder on this host, when the host
 * records it (control.mjs; never a page's word): a group waiting for its seal is kept on disk under it (./seal-groups.mjs). A driver whose device takes a frame request answers
 * `frameRequest({ requestId, expedite })` with `{ seq, hash }` of the device's seal over the frame (a seal it has
 * already handed over in `onLines`), or `{ refused }` when nothing was captured; it throws when what the device did is
 * unknown (docs/integrity.md § a frame on demand). `services` is what this host lends drivers (createDeviceHost).
 * A module whose device can say what it is also exports `identity({ channel, config, services })` →
 * `{ serial?, usb?, mac?, firmware?, sysid? }` | null, or throws why not (./drivers/identity.mjs), read with no session open.
 */
export const HOST_DRIVER_MODULES = Object.freeze({
    'computer': () => import('./drivers/computer.mjs'),
    'ios-wda': () => import('./drivers/ios-wda.mjs'),
    'android-adb': () => import('./drivers/android-adb.mjs'),
    'computaco': () => import('./drivers/computaco.mjs'),
    'flight-sim': () => import('./drivers/flight-sim.mjs'),
    'cdp-tab': () => import('./drivers/cdp-tab.mjs'),
    'usb-tether': () => import('./drivers/usb-tether.mjs'),
    'cdp-screencast': () => import('./drivers/cdp-tab.mjs'),
    'octoprint-http': () => import('./drivers/octoprint-http.mjs'),
    'moonraker-http': () => import('./drivers/moonraker-http.mjs'),
    'prusalink-http': () => import('./drivers/prusalink-http.mjs'),
    'repetier-http': () => import('./drivers/repetier-http.mjs'),
    'duet-http': () => import('./drivers/duet-http.mjs'),
    'grbl-tcp': () => import('./drivers/grbl-tcp.mjs'),
    'linuxcnc-rsh': () => import('./drivers/linuxcnc-rsh.mjs'),
    'host-relay': () => import('./drivers/host-relay.mjs'),
    'xarm-tcp': () => import('./drivers/xarm-tcp.mjs'),
    'ur-rtde': () => import('./drivers/ur-rtde.mjs'),
    'franka-fci': () => import('./drivers/franka-fci.mjs'),
    'ros2-rosbridge': () => import('./drivers/ros2-rosbridge.mjs'),
    'unitree-sdk2-rosbridge': () => import('./drivers/unitree-sdk2-rosbridge.mjs'),
    'scpi-tcp': () => import('./drivers/scpi-tcp.mjs'),
    'sdcp-websocket': () => import('./drivers/sdcp-websocket.mjs'),
    'brother-ql-tcp': () => import('./drivers/brother-ql-tcp.mjs'),
    'mtconnect-http': () => import('./drivers/mtconnect-http.mjs'),
    'bioshake-serial': () => import('./drivers/bioshake-serial.mjs'),
    'byonoy-hid': () => import('./drivers/byonoy-hid.mjs'),
    'opentrons-http': () => import('./drivers/opentrons-http.mjs'),
    // node-opcua is that package's dependency, not this one's: a host without it installed refuses the open and says why.
    // The specifier is built at run time so a bundler that reaches this file (the platform link's) does not pull node-opcua in.
    'opcua-tcp': () => import(new URL('../opcua-client/driver.mjs', import.meta.url).href).catch(e => {
        const missing = async () => { throw Error(`OPC UA needs the @commandagi/opcua-client package and its node-opcua on this host (pnpm install): ${e.message}`); };
        return { open: missing, identity: missing };
    }),
    'pty-shell': () => import('./drivers/pty-shell.mjs'),
    'cloud-shell': () => import('./drivers/cloud-shell.mjs'),
    'python-kernel': () => import('./drivers/python-kernel.mjs'),
    'openpnp-files': () => import('./drivers/openpnp-files.mjs'),
    'host-wire-sealed-frames': () => import('./drivers/host-wire.mjs'),
    'host-wire-sealed-index': () => import('./drivers/host-wire.mjs'),
    'host-wire-sealed-state': () => import('./drivers/host-wire.mjs'),
    'host-wire-firmware': () => import('./drivers/host-wire-firmware.mjs'),
    'host-wire-speaker': () => import('./drivers/host-wire-speaker.mjs'),
    'lan-audio-push': () => import('./drivers/lan-audio-push.mjs'),
    'eeg-tcp': () => import('./drivers/eeg-tcp.mjs'),
    'centaur-link-serial': () => import('./drivers/centaur-link.mjs'),
    'declared-value': () => import('../adapters/drivers/declared.js'),
    'centaur-link-sealed-serial': () => import('./drivers/centaur-link-sealed.mjs'),
    'mavlink-udp': () => import('./drivers/mavlink-udp.mjs'),
    'mavlink-command-udp': () => import('./drivers/mavlink-command-udp.mjs'),
    'mavlink-param-udp': () => import('./drivers/mavlink-param-udp.mjs'),
    'ardupilot-log-udp': () => import('./drivers/ardupilot-log-udp.mjs')
});
/** The MAVLink drivers (./drivers/mavlink-link.mjs): a LAN listener only when they listen on a network address (no
 *  `host`, `bind` not loopback); a connection out to the vehicle's address, or loopback (SITL), is not. */
export const UDP_LISTENERS = Object.freeze(['mavlink-udp', 'mavlink-command-udp', 'mavlink-param-udp', 'ardupilot-log-udp']);
const MODULES = HOST_DRIVER_MODULES;
/**
 * The serial drivers that run in a page (Web Serial) and that this host also holds itself, on a serial port of this
 * computer that the open names (`config.path`: the explicit act that binds it, as for openMachine), with the same driver
 * code over a Web Serial-shaped Node port (./drivers/node-serial.mjs), or over the port that the host lends for that path
 * (`services.serialAt(path)`: a test's fake at the byte edge). Every servo bus held here joins this host's one registry of units'
 * buses (`buses`, adapters/drivers/unit-buses.js), so a unit's limits across its buses are checked here, before its
 * driver sends.
 */
export const HOST_SERIAL_DRIVERS = Object.freeze({
    'feetech-sts-serial': () => import('../adapters/drivers/feetech-sts-serial.js'),
    'dynamixel2-serial': () => import('../adapters/drivers/dynamixel2-serial.js'),
    'deskassistant-body-serial': () => import('../adapters/drivers/deskassistant-body-serial.js'),
    'grbl-serial': () => import('../adapters/drivers/grbl-serial.js'),
    'marlin-serial': () => import('../adapters/drivers/marlin-serial.js'),
    'smoothie-serial': () => import('../adapters/drivers/smoothie-serial.js')
});
/**
 * A serial session as a host driver: the arming command that ./control.mjs and the page send ({ verb: 'arm',
 * confirmed, confirmedUnitKey }) arms it for its unit, and disarm is its stop. Everything else is the session's own.
 */
const asHostDriver = (session, unitKey) => ({
    get status() { return session.status; },
    get busy() { return session.busy; },
    get armed() { return session.armed; },
    send(r) {
        if (r?.verb === 'arm')
            return session.arm({ confirmed: r.confirmed === true, unitKey, confirmedUnitKey: r.confirmedUnitKey }).then(a => ({ armed: true, ...(a?.warning ? { warning: a.warning } : {}), ...(a?.disabled ? { disabled: a.disabled } : {}) }));
        if (r?.verb === 'disarm')
            return session.stop().then(() => ({ armed: false }));
        return session.send(r);
    },
    stop: () => session.stop(),
    read: () => session.read(),
    ...(session.recalibrate ? { recalibrate: applied => session.recalibrate(applied) } : {}),
    ...(session.setOffset ? { setOffset: (id, change, o) => session.setOffset(id, change, o) } : {}),
    close: () => session.close()
});
/** The G-code simulator (packages/runtime/adapters/drivers/simulate.js) runs here too, for simulated runs: src 'sim', nothing reaches hardware. */
const SIMULATE = { id: 'simulate', label: 'G-code simulator', runs: 'host', status: 'implemented', verified: 'none', simulator: true };
const BACKLOG = 2000;
const IDENTITY_MS = 6000;
const actorKinds = new Set(['command', 'note']);
/** The verbs that arm a session's gate: a page's `take_over` arms it too (./drivers/computer.mjs). */
const ARMS = new Set(['arm', 'take_over']);
/** The verbs whose driver reads `by` from the record (a gate's note, a person's check): the host writes it. */
const NAMED = new Set(['arm', 'disarm', 'take_over', 'hand_back', 'signing-setup']);
/**
 * `hostContext()` is what a driver may know about this host when it opens: `{ folder, writable, cwd }` — the folder of
 * the request (./here.mjs: the address the page names in x-commandagi-folder, else the focus; null with none), whether
 * this host writes it, and where a terminal starts when its channel's config names no `cwd` (that folder's path on this
 * computer, else home). `services` is what this host lends its drivers: `secret(name)` (one value of its secret store,
 * ./secrets.mjs: a MAVLink signing key), its anchors (`add(sealLine)`: a device's seal that a
 * driver kept is anchored like the host's own) and its public routes for the devices that seal (`publicChain(pathname)
 * → [code, body] | null`: the block feed and the contract log's head).
 */
export function createDeviceHost({ catalog = DRIVERS, modules = MODULES, pagePrincipal = 'person:local', grants = null, hostContext = () => ({}), lanListener = async () => false, services = {} } = {}) {
    const sessions = new Map();
    /** When each channel last admitted a command (../../domain/world/admission.js), across the sessions that hold it. */
    const admitted = new Map();
    /** What each channel's sessions have told its machine (admission.js `lineReach`), by the same key. */
    const reaches = new Map();
    // Each bounded field's last admitted value, by unit and channel (admission.js gatedSession), across the sessions of a channel.
    const commanded = new Map();
    /** The last state heard here on a unit's channel, from the newest session open on it: { record, at }, or null. */
    const stateOf = (unit, channel) => {
        let found = null;
        for (const s of sessions.values())
            if (s.heard && (s.unit?.key ?? null) === unit && s.channel?.id === channel && (!found || s.heard.at > found.at))
                found = s.heard;
        return found;
    };
    /** Every servo bus this host holds, by unit (the one place a unit's limits across its buses are checked). */
    const buses = unitBuses();
    modules = { simulate: () => import('../adapters/drivers/simulate.js'), ...modules };
    /** Whether this host holds a channel of `driver` itself when it is opened with `config` (a page driver on a named port). */
    const holds = (driver, config = {}) => !!HOST_SERIAL_DRIVERS[driver] && typeof config?.path === 'string' && !!config.path.trim();
    const load = async id => typeof modules[id] === 'function' ? modules[id]() : modules[id];
    /** What the device `driver` reaches at `config` says it is: `{ identity, why }`, `why` when nothing could be read. */
    async function deviceIdentity({ driver, channel, config = {} }) {
        let timer;
        const read = async () => {
            if (holds(driver, config))
                return usbIdentity(config.path);
            const mod = await load(driver);
            if (!mod?.identity)
                throw Error(`the ${driver} driver has no way to read what its device is`);
            // A read opens the socket an open would, so the open's rule for a listener on the network holds for it first.
            if (UDP_LISTENERS.includes(driver) && listensOnNetwork(config) && !(await lanListener()))
                throw Error('it listens on this computer\'s network, and devices.lanListener is off');
            return mod.identity({ channel, config, services });
        };
        try {
            const said = await Promise.race([read(), new Promise((_, reject) => { timer = setTimeout(reject, IDENTITY_MS, Error(`the device did not answer within ${IDENTITY_MS / 1000} s`)); })]);
            const known = Object.entries(said ?? {}).filter(([, v]) => typeof v === 'string' && v);
            return known.length ? { identity: Object.fromEntries(known), why: null } : { identity: null, why: 'the device did not say what it is' };
        }
        catch (e) {
            return { identity: null, why: e.message };
        }
        finally {
            clearTimeout(timer);
        }
    }
    async function readJson(req) {
        const chunks = [];
        let size = 0;
        for await (const c of req) {
            size += c.length;
            if (size > 32 * 1024 * 1024)
                throw Object.assign(Error('too large'), { status: 413 });
            chunks.push(c);
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    }
    function emit(s, event) {
        if (event.type === 'record' && actorKinds.has(event.record?.kind) && !event.record.by && s.actor)
            event = { ...event, record: { ...event.record, by: s.actor } };
        s.observe?.(event);
        for (const fn of s.taps ?? [])
            try { fn(event); } catch { /* a tap's own failure */ }
        // The newest state, with when it arrived (a driver's record has no time: its recorder stamps it). `heard`: the
        // same on the gate's clock, for a bound's rate and an interlock (stateOf).
        if (event.type === 'record' && event.record?.kind === 'state') {
            s.lastState = { t: new Date().toISOString(), ...event.record };
            s.heard = { record: event.record, at: performance.now() };
        }
        // A lost link leaves the channel's state unknown until it reads one again.
        if (event.type === 'link' && event.state === 'lost')
            s.heard = { record: { kind: 'state', status: 'unknown' }, at: performance.now() };
        // What a session heard may break an interlock that stops another's motion (admission.js watchInterlocks).
        if ((event.type === 'record' && event.record?.kind === 'state') || (event.type === 'link' && event.state === 'lost'))
            for (const o of sessions.values())
                void o.driver?.watchInterlocks?.(performance.now())?.catch?.(() => { });
        // Frames (screencast, screenshots) are live only: a late listener gets the next one, not a replay. What a device
        // sealed reaches its one recorder: the host's own (observe), else the first page that listens, from the backlog.
        const sealed = event.type === 'lines' || event.type === 'media';
        if (event.type !== 'frame' && !(sealed && (s.observe || s.listened))) {
            s.backlog.push(event);
            if (s.backlog.length > BACKLOG)
                s.backlog.shift();
        }
        for (const res of s.listeners)
            res.write(JSON.stringify(event) + '\n');
    }
    async function open(body, { principal = pagePrincipal, observe = null, owner = 'page', streamAt = null } = {}) {
        const row = body.driver === 'simulate' ? SIMULATE : catalog.find(d => d.id === body.driver);
        const serialBus = !!row && row.runs !== 'host' && holds(row.id, body.config);
        if (!row || (row.runs !== 'host' && !serialBus))
            return [422, row && HOST_SERIAL_DRIVERS[row.id] ? `${row.label} runs in the page, or on this host on a serial port that the open names (config.path)` : `no host driver ${body.driver}`];
        if (row.status !== 'implemented')
            return [422, `${row.label}: not implemented yet`];
        let listens = LAN_LISTENERS.includes(row.id);
        if (UDP_LISTENERS.includes(row.id)) {
            try {
                listens = listensOnNetwork(body.config ?? {});
            }
            catch (e) {
                return [422, `${row.label}: ${e.message}`];
            }
        }
        if (listens && !(await lanListener()))
            return [403, `${row.label} listens on this computer's network, and devices.lanListener is off: turn it on in your settings (settings.json "devices.lanListener": true) to let devices on the LAN dial in`];
        const mod = serialBus ? await HOST_SERIAL_DRIVERS[row.id]() : await load(row.id);
        if (!mod?.open)
            return [422, `${row.label}: no module`];
        const id = randomBytes(12).toString('hex'), s = { id, row, backlog: [], listeners: new Set(), driver: null, trajectory: null, actor: principal, openedBy: principal, owner, observe, unit: body.unit, channel: body.channel };
        sessions.set(id, s);
        const reachKey = `${body.unit?.key ?? body.unit?.uid}/${body.channel?.id}`;
        try {
            const lent = serialBus ? { ...services, serial: (services.serialAt ?? (path => nodeWebSerial({ path })))(body.config.path) } : services;
            s.driver = await mod.open({ channel: body.channel, unit: body.unit, config: body.config ?? {}, ...(body.start && row.simulator ? { start: body.start } : {}), ...(body.scene && (row.simulator || row.simulation) ? { scene: body.scene } : {}), ...(body.liquid && row.simulator ? { liquid: body.liquid } : {}), ...(body.stands ? { stands: body.stands } : {}), ...(streamAt ? { streamAt } : {}), onRecord: record => { reaches.get(reachKey)?.heard(record); emit(s, { type: 'record', record }); }, onLog: line => emit(s, { type: 'log', line: String(line) }), onStatus: (status, busy = false) => emit(s, { type: 'status', status, busy }), onFrame: frame => emit(s, { ...frame, type: 'frame' }), onBytes: bytes => emit(s, { type: 'bytes', data: Buffer.from(bytes).toString('base64') }), onLines: lines => { sealsOf(s, lines); emit(s, { type: 'lines', lines }); }, onMedia: (bytes, t) => emit(s, { type: 'media', data: Buffer.from(bytes).toString('base64'), ...(t ? { t } : {}) }), onDrawing: d => emit(s, { type: 'drawing', ...d }), onLink: state => { if (state === 'lost')
                    reaches.get(reachKey)?.lose(); emit(s, { type: 'link', state, t: new Date().toISOString() }); }, host: hostContext(), services: { rapier: simRapier, ...lent, buses }, actor: () => s.actor });
            // A session with its own arming gate (a servo bus) arms through the host's arm verb; a G-code session's
            // program is confirmed per unit and its safing verbs pass, as for every other G-code channel here.
            if (serialBus && s.driver.arm)
                s.driver = asHostDriver(s.driver, body.unit?.key);
            // Every door of this host reaches the driver through here: control, the page route, a replayed chain.
            gatedSession(s.driver, body.channel, { times: admitted, reaches, commanded, key: reachKey, unit: body.unit?.key ?? null, interlocks: body.unit?.interlocks ?? [], stateOf, note: (text, rule = {}) => emit(s, { type: 'record', record: { src: 'operator', kind: 'note', text, ...rule, by: s.actor } }), unchecked: (text, unchecked) => emit(s, { type: 'record', record: { src: 'operator', kind: 'state', status: 'unknown', text, unchecked } }) });
            // A screen's session can also learn a task from the person's own runs (./computer-trajectory.mjs).
            if (row.format === 'computer-use')
                s.trajectory = createTrajectory({ send: record => s.driver.send(record) });
        }
        catch (e) {
            sessions.delete(id);
            return [502, `${row.label}: ${e.message}`];
        }
        return [200, { session: id, status: s.driver.status }];
    }
    /** The serial ports a servo bus or a G-code controller may be held on here: the USB ones (a motherboard's /dev/ttyS* has nothing behind it),
     *  or every port when none is USB. */
    async function serialPortChoices() {
        const ports = await (services.listSerialPorts ?? listSerialPorts)();
        const usb = ports.filter(p => p.vendorId);
        return (usb.length ? usb : ports).map(p => ({ value: p.path, label: [p.path, p.manufacturer, p.serialNumber].filter(Boolean).join(' · ') }));
    }
    /** Options for one connection field (the tabs of a browser), from the driver's optional choices(). */
    async function choices(body) {
        const row = catalog.find(d => d.id === body.driver);
        if (row && HOST_SERIAL_DRIVERS[row.id] && body.key === 'path')
            return [200, await serialPortChoices()];
        if (!row || row.runs !== 'host' || row.status !== 'implemented')
            return [422, `no host driver ${body.driver}`];
        const mod = await load(row.id);
        if (!mod?.choices)
            return [200, []];
        try {
            return [200, await mod.choices({ key: String(body.key ?? ''), config: body.config ?? {} })];
        }
        catch (e) {
            return [502, `${row.label}: ${e.message}`];
        }
    }
    /** Who acts before a page session's stop or close (./follow.mjs: a follow policy driving it stops first): fn(session). */
    const stopping = new Set();
    const stoppingFirst = async s => { for (const fn of stopping)
        await Promise.resolve().then(() => fn(s)).catch(() => { }); };
    async function close(s) {
        await stoppingFirst(s);
        sessions.delete(s.id);
        try {
            await s.driver?.close?.();
        }
        finally {
            for (const res of s.listeners)
                res.end();
            s.listeners.clear();
        }
    }
    /** The page's person's grants, and the one that allows `verb` on world/unit/channel now (or why none does). */
    async function grantsFor(q) {
        if (!grants)
            return [404, 'this host keeps no grants'];
        const all = await readGrants(grants.file), mine = q.all ? all : all.filter(g => g.principal === pagePrincipal);
        const out = { principal: pagePrincipal, grants: mine, grant: null };
        if (q.all) {
            // Each grant says where it lives (owner decision 2026-11-02): this host's file, or the platform for a platform venue.
            out.grants = mine.map(g => ({ ...g, on: 'host' }));
            if (grants.platform) {
                try {
                    const { platformMarketGrantsListed } = await import('./platform-grants.mjs');
                    out.grants.push(...await platformMarketGrantsListed((await grants.platform()).send));
                }
                catch (e) {
                    out.platformUnread = e.message;
                }
            }
        }
        if (q.world && q.unit && q.verb) {
            if (![...VERBS, ...SAFING].includes(q.verb))
                return [400, `verb must be one of ${[...VERBS, ...SAFING].join(', ')}`];
            try {
                out.grant = authorize(all, { principal: pagePrincipal, world: q.world, unit: q.unit, channel: q.channel, verb: q.verb });
            }
            catch (e) {
                out.reason = e.message;
            }
        }
        return [200, out];
    }
    const endpointsFile = () => endpointsPath(path.dirname(grants.file));
    /** The grant verb `verb` of the page's person on the unit this session opened (`<world address>#<uid>`), or a refusal. */
    async function pageMay(s, verb) {
        if (!grants)
            throw Object.assign(Error(`${s.row.label} takes a standing grant, and this host keeps none`), { status: 403 });
        const { world } = parseUnitKey(s.unit?.key);
        return authorize(await readGrants(grants.file), { principal: pagePrincipal, world, unit: s.unit?.uid, channel: s.channel?.of ?? s.channel?.id, verb });
    }
    /** The owner's explicit act at their page: one grant, for the page's person or a named agent, bounded in time. */
    async function makeGrant(body) {
        if (!grants)
            return [404, 'this host keeps no grants'];
        const principal = body.principal ?? pagePrincipal;
        if (!PRINCIPAL.test(principal))
            return [400, 'principal must be agent:<name> or person:<name>'];
        const hours = body.hours === undefined || body.hours === null ? null : Number(body.hours);
        const long = hoursRefusal(hours);
        if (long)
            return [400, long];
        // A files grant (`write_file` under prefixes of a folder, the sources a graph is defined over) and a market grant
        // cover the request's folder (x-commandagi-folder: the page's focused pane's, ./here.mjs), named by its address; a
        // folder this host does not write (cloud://home/user-commandagi/global, an example) has none. Written at the page like every grant,
        // and to be held by an agent or the page's person. A unit grant names its world by absolute address.
        const ctx = hostContext() ?? {};
        if (body.files !== undefined || body.venues !== undefined) {
            if (body.world !== undefined || body.units !== undefined || body.channels !== undefined || body.verbs !== undefined || (body.files !== undefined && body.venues !== undefined))
                return [400, 'a files or market grant names paths or venues of a folder, not a world, units, channels or verbs'];
            if (!ctx.folder || !ctx.writable)
                return [409, ctx.folder ? `a files or market grant covers a folder of your own, and ${ctx.folder} is read-only here` : 'a files or market grant covers a folder: make it from a pane in one'];
            if (body.files !== undefined && (!Array.isArray(body.files) || !body.files.length || !body.files.every(isFilePrefix)))
                return [400, 'files must be a non-empty list of paths inside the folder (no .., no leading /; . is the whole folder)'];
        }
        const scope = body.venues !== undefined
            ? { folder: ctx.folder, venues: body.venues, symbols: body.symbols, maxQty: body.maxQty, maxNotional: body.maxNotional, perDay: body.perDay }
            : body.files !== undefined ? { folder: ctx.folder, files: body.files } : { world: body.world, units: body.units, channels: body.channels, verbs: body.verbs };
        try {
            const g = await addGrant(grants.file, { principal, grantedBy: typeof grants.grantedBy === 'function' ? await grants.grantedBy() : grants.grantedBy, ...scope, expires: hours ? new Date(Date.now() + hours * 3600000).toISOString() : undefined, note: body.note ? `${body.note} (made at the workbench page)` : 'made at the workbench page', ...(typeof body.thread === 'string' && body.thread ? { thread: body.thread } : {}), issue: principal !== pagePrincipal }, { platform: grants.platform ?? null });
            // A credential issued here is registered with the platform by its hash, so the principal crosses the relay as itself.
            if (g.credential && typeof grants.issued === 'function')
                void Promise.resolve().then(() => grants.issued()).catch(() => null);
            return [200, g];
        }
        catch (e) {
            return [e.status ?? 400, e.message];
        }
    }
    /** Who else holds streams open in this host (agent control sessions, open pages); set by the server once control exists. */
    let held = async () => [];
    /** What a world and its definition declare for an open away from the page; set by the server once control exists. */
    let declared = async () => { throw Error('this host reads no world for an open away from the page'); };
    /** The streams this host holds open now, as the page's viewer and a paired host read them. */
    const streamsHeld = async () => (await held()).filter(s => typeof s.stream === 'string').map(({ world, unit, channel, run, stream, root = null, medium = 'records' }) => ({ world, unit, channel, run, stream, root, medium }));
    return {
        setHeld(fn) { held = fn; },
        setDeclared(fn) { declared = fn; },
        heldStreams: streamsHeld,
        /** Handle a /devices/ request (already token-checked by the server). Returns [status, body] or null when streaming. */
        async handle(req, res, pathname) {
            // The streams this host holds open now (an agent's channels): a viewer shows them live, not interrupted.
            // `root` is the folder whose runs/ holds the run and `medium` what its stream is (records, video …): a
            // dashboard's live pane opens the stream's own file without reading the run first.
            if (pathname === '/devices/streams' && req.method === 'GET')
                return [200, await streamsHeld()];
            if (pathname === '/devices/grants' && req.method === 'GET')
                return grantsFor(Object.fromEntries(new URL(req.url ?? '/', 'http://x').searchParams));
            // Only a browser page makes or revokes a grant here: its fetch carries its own Origin and Sec-Fetch-Site. (A
            // local process holding the page token could forge both; docs/devices.md: a grant is intent, not isolation.)
            const atPage = req.headers.origin === `http://${req.headers.host}` && req.headers['sec-fetch-site'] === 'same-origin';
            if (pathname === '/devices/grants' && req.method === 'POST') {
                if (!atPage)
                    return [403, 'a grant is made at the commandagi page (or with commandagi grant add)'];
                return makeGrant(await readJson(req));
            }
            const revoking = /^\/devices\/grants\/(g-[a-z0-9]{6,32})$/.exec(pathname);
            if (revoking && req.method === 'DELETE') {
                if (!atPage)
                    return [403, 'a grant is revoked at the commandagi page (or with commandagi grant revoke)'];
                if (!grants)
                    return [404, 'this host keeps no grants'];
                // the page is its person's: the same principal that makes a grant here revokes it
                const by = typeof grants.grantedBy === 'function' ? await grants.grantedBy() : grants.grantedBy;
                return (await revokeGrant(grants.file, revoking[1], { by })) ? [200, { revoked: revoking[1] }] : [404, `no grant ${revoking[1]}`];
            }
            if (req.method === 'POST' && pathname === '/devices/open') {
                let awayUnchecked = null;
                const body = await readJson(req), binds = atPage && grants && body.driver !== 'simulate' && body.unit?.key;
                // The window token is not the person: a local process that holds it opens a unit only where the person bound
                // it, with the driver and the channel its world and definition declare. The gate reads that channel's limits.
                if (!atPage && grants && !simulates(body.driver))
                    try {
                        const { world, uid } = parseUnitKey(body.unit?.key), at = { world, unit: uid, channel: body.channel?.id };
                        const bound = await boundEndpoint(endpointsFile(), at);
                        body.config = awayConfig(bound, body.config, at);
                        const { driver, channel, unit, serial } = await declared({ ...at, config: body.config });
                        if (body.driver !== driver)
                            return [403, `${uid}.${at.channel} opens with the ${driver} driver its definition declares, not ${body.driver}`];
                        // The device answering at the bound endpoint must be the one bound (and the one the world names); one that
                        // cannot say what it is opens as unchecked, with the reason beside the answer.
                        if (bound?.identity || serial) {
                            const { identity: live, why } = await deviceIdentity({ driver, channel, config: body.config });
                            checkIdentity({ bound, declared: serial, live, why }, at);
                            if (!live)
                                awayUnchecked = why;
                        }
                        else
                            awayUnchecked = uncheckedWhy(bound);
                        Object.assign(body, { channel, unit });
                    }
                    catch (e) {
                        return [403, e.message];
                    }
                const { identity = null, why = null } = binds ? await deviceIdentity(body) : {}, [code, out] = await open(body);
                // The person's connect at their page binds the endpoint agents then open the unit at (./endpoints.mjs).
                if (code === 200 && binds)
                    try {
                        const { world, uid } = parseUnitKey(body.unit.key);
                        await bindEndpoint(endpointsFile(), { world, unit: uid, channel: body.channel?.id, config: body.config, identity, unchecked: why, by: pagePrincipal });
                    }
                    catch { /* a page whose person is not `person:` binds nothing */ }
                return [code, awayUnchecked && out && typeof out === 'object' ? { ...out, identity: 'unchecked', unchecked: awayUnchecked } : out];
            }
            // A port this page holds: the host cannot see it, so the person's connect says what getInfo or the Bluetooth id said.
            if (req.method === 'POST' && pathname === '/devices/bind') {
                if (!atPage)
                    return [403, 'a page\'s channel is bound at the commandagi page'];
                if (!grants)
                    return [404, 'this host keeps no grants'];
                const body = await readJson(req), { world, uid } = /#/.test(body.unit?.key ?? '') ? parseUnitKey(body.unit.key) : {};
                const identity = Object.fromEntries(['usb', 'bluetooth'].filter(k => typeof body.identity?.[k] === 'string' && body.identity[k]).map(k => [k, body.identity[k]]));
                if (!world || !uid || typeof body.channel !== 'string' || !Object.keys(identity).length)
                    return [422, 'a bind names a unit, a channel and what the port said it is'];
                await bindEndpoint(endpointsFile(), { world, unit: uid, channel: body.channel, config: body.config, identity, by: pagePrincipal });
                return [200, { bound: true }];
            }
            if (req.method === 'POST' && pathname === '/devices/choices')
                return choices(await readJson(req));
            const m = /^\/devices\/([0-9a-f]{24})\/(events|run|send|stop|close|trajectory|frame|anchor|read|recalibrate|offset)$/.exec(pathname);
            const s = m && sessions.get(m[1]);
            if (!s)
                return [404, 'no such device session'];
            const verb = m[2];
            if (verb === 'events' && req.method === 'GET') {
                res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
                for (const e of s.backlog)
                    res.write(JSON.stringify(e) + '\n');
                s.listeners.add(res);
                s.listened = true;
                s.backlog = s.backlog.filter(e => e.type !== 'lines' && e.type !== 'media');
                req.on('close', () => s.listeners.delete(res));
                return null;
            }
            if (req.method !== 'POST')
                return [405, 'POST only'];
            // An action through the page is the person's at the page (agents act through ./control.mjs).
            s.actor = pagePrincipal;
            try {
                if (verb === 'close') {
                    await close(s);
                    return [200, { closed: true }];
                }
                if (verb === 'stop') {
                    await stoppingFirst(s);
                    return [200, (await s.driver.stop?.()) ?? { stopped: true }];
                }
                // Every joint read now and recorded as a state (a servo bus: a guided calibration reads this way with
                // torque off). Sensing: it sends no command, so it needs no grant beyond the page's own session.
                if (verb === 'read') {
                    if (!s.driver.read)
                        return [405, `${s.row.label} reads nothing on request`];
                    return [200, { ...(await s.driver.read()), status: s.driver.status }];
                }
                const body = await readJson(req);
                // The unit's calibration as the page read it again (its file changed: a guided calibration, a re-zero),
                // at the page's command boundary after the page recorded the change (devices.js followCalibration). It
                // writes nothing to the bus: it changes how the next goal by angle is sent and which ranges hold it.
                // A servo's position offset (servo-bus.js setOffset): the person confirmed it in the guided calibration;
                // the driver records the config command before it writes and refuses it with torque on.
                if (verb === 'offset') {
                    if (!s.driver.setOffset)
                        return [405, `${s.row.label} has no offset to write`];
                    return [200, await s.driver.setOffset(body.id, body.change, { confirmed: body.confirmed === true })];
                }
                if (verb === 'recalibrate') {
                    if (!s.driver.recalibrate)
                        return [405, `${s.row.label} takes no calibration`];
                    s.driver.recalibrate(body.calibration ?? null);
                    return [200, { recalibrated: true }];
                }
                // A frame on demand on a camera the page holds: the page's askFrame (frame-requests.js) recorded the request
                // first, waits, checks the seal against the page's file and records the outcome. This is only its `ask`.
                if (verb === 'frame') {
                    if (!s.driver.frameRequest)
                        return [409, `${s.row.label} takes no frame request`];
                    try {
                        return [200, await s.driver.frameRequest({ requestId: body.requestId, expedite: body.expedite === true })];
                    }
                    catch (e) {
                        return [504, `${e.message}: whether the device captured a frame is unknown`];
                    }
                }
                // Its `anchor`: the hash of a seal this session handed over (and so a seal the page has checked is in its file).
                if (verb === 'anchor') {
                    if (!s.seals?.has(body.hash))
                        return [409, 'this session handed over no seal with that hash, so it is not anchored'];
                    return [200, services.anchors?.expedite ? await services.anchors.expedite([body.hash]) : { refused: 'this host is not signed in to the platform' }];
                }
                if (verb === 'run') {
                    if (!s.driver.run)
                        return [405, `${s.row.label} does not run programs`];
                    // Starting a job is the grant's run verb, as an arm is its arm verb: the page's own check is not the gate.
                    if (!simulates(s.row.id)) {
                        try {
                            await pageMay(s, 'run');
                        }
                        catch (e) {
                            emit(s, { type: 'record', record: { src: 'operator', kind: 'note', text: `${pagePrincipal}: run refused, nothing sent: ${e.message}`, by: pagePrincipal } });
                            return [e.status ?? 403, e.message];
                        }
                    }
                    return [200, (await s.driver.run(String(body.program ?? ''), { by: pagePrincipal, confirmed: body.confirmed === true, unitKey: body.unitKey, confirmedUnitKey: body.confirmedUnitKey, ...(typeof body.name === 'string' ? { name: body.name.slice(0, 200) } : {}) })) ?? {}];
                }
                if (verb === 'trajectory') {
                    if (!s.trajectory)
                        return [404, `${s.row.label} has no screen to learn a task on`];
                    const ctx = hostContext() ?? {}, dir = ctx.folder ? path.join(ctx.cwd, 'skills') : null;
                    const at = ctx.folder ? `${ctx.folder.replace(/\/$/, '')}/skills` : null;
                    switch (body.op) {
                        case 'start':
                            return [200, s.trajectory.start(body)];
                        case 'finish':
                            return [200, await s.trajectory.finish(body)];
                        case 'freeze': {
                            if (!dir || !ctx.writable)
                                return [409, 'a frozen skill is a file in a folder of your own: freeze from a pane in one'];
                            const frozen = await freezeTrajectory({ runs: s.trajectory.runs(), name: body.name, dir });
                            return [200, { ...s.trajectory.state(), frozen, ...(await chainsIn(dir, at)) }];
                        }
                        case 'chains':
                            if (!dir)
                                return [409, 'the chains are in the skills/ of the folder this page is in'];
                            return [200, { ...s.trajectory.state(), ...(await chainsIn(dir, at)) }];
                        case 'play': {
                            if (!dir)
                                return [409, 'the chains are in the skills/ of the folder this page is in'];
                            if (s.trajectory.recording)
                                return [409, 'a run is being recorded: finish it before replaying a chain'];
                            const { chain } = await chainIn(dir, body.name, at);
                            const played = await playTrajectory({ chain, args: body.args, computer: computerOver(record => s.driver.send(record)) });
                            return [200, { ...s.trajectory.state(), played: { name: body.name, ...played } }];
                        }
                        default:
                            return [400, `unknown trajectory op ${String(body.op).slice(0, 40)}`];
                    }
                }
                // A request to a device that seals its own streams is recorded on the host first (control.mjs frame).
                if (s.channel?.seals === 'device')
                    return [405, `ask ${s.channel.id} for a frame through the host's request_frame, which records the request before it is sent`];
                if (!s.driver.send)
                    return [405, `${s.row.label} takes programs, not single commands`];
                // The token is the only source of `by`: a record's own `by` never reaches a driver or a stream (./control.mjs send).
                const { by: _named, ...unnamed } = body.record ?? {}, asked = body.record?.by === undefined ? body.record : unnamed;
                const carried = safingRefusal(asked, s.channel);
                if (carried)
                    return [422, carried];
                // An arm by this route is an arm: the grant's arm verb, whatever the record confirms; the page's own check is
                // not the gate, because anything holding the token reaches this route. A driver with no arming gate (a terminal,
                // catalog `grant: 'send'`): holding a standing grant on the unit is enough, checked here on every input.
                const arming = ARMS.has(asked?.verb) && !simulates(s.row.id);
                if (arming || (s.row.grant && !isSafingCommand(asked, s.channel))) {
                    try {
                        await pageMay(s, arming ? 'arm' : s.row.grant);
                    }
                    catch (e) {
                        if (arming)
                            emit(s, { type: 'record', record: { src: 'operator', kind: 'note', text: `${pagePrincipal}: ${asked.verb} refused, nothing sent: ${e.message}`, by: pagePrincipal } });
                        return [e.status ?? 403, e.message];
                    }
                }
                const record = NAMED.has(asked?.verb) ? { ...asked, by: pagePrincipal } : asked;
                // A run being recorded keeps each action the person sends with the tree before and after it.
                if (s.trajectory?.recording)
                    return [200, (await s.trajectory.act(record)) ?? {}];
                return [200, (await s.driver.send(record)) ?? {}];
            }
            catch (e) {
                // A refusal on a physical path is a conflict with what the person must confirm, reported verbatim.
                return [e.safety ? 409 : e.status ?? 502, e.message];
            }
        },
        open,
        holds,
        identity: deviceIdentity,
        /** The units with a servo bus held here, and which: [{ key, channels }]. */
        buses: () => buses.units(),
        /**
         * The page's own session on a unit's channel (`key`: `<world address>#<uid>`), not one an agent opened through
         * ./control.mjs: { id, armed, status } or null. ./follow.mjs drives a follower through it.
         */
        pageSession(key, channel) {
            const s = [...sessions.values()].find(s => s.owner === 'page' && !s.observe && s.unit?.key === key && (channel === undefined || s.channel?.id === channel || s.channel?.of === channel));
            return s ? { id: s.id, armed: s.driver?.armed ?? null, status: s.driver?.status ?? null } : null;
        },
        /** The newest state record a page session's driver said, stamped with when it arrived, or null. */
        latestState(id) {
            return sessions.get(id)?.lastState ?? null;
        },
        /** A note by `principal` in a page session's stream: the page records it, before anything sent after it. */
        note(id, principal, text, extra = {}) {
            const s = sessions.get(id);
            if (!s)
                throw Object.assign(Error(`no device session ${id}`), { status: 404 });
            emit(s, { type: 'record', record: { src: 'operator', kind: 'note', text: `${principal}: ${text}`, by: principal, ...extra } });
        },
        /** One command by `principal` on a page session: noted (as control's send notes it), then through the driver's gate. */
        async sendAs(id, principal, record) {
            const s = sessions.get(id);
            if (!s)
                throw Object.assign(Error(`no device session ${id}`), { status: 404 });
            this.note(id, principal, `send ${JSON.stringify(record).slice(0, 300)}`);
            s.actor = principal;
            return (await s.driver.send(record)) ?? {};
        },
        /** Hear every event of a session (an agent that joined it reads its records here): fn(event) → unsubscribe. */
        tap(id, fn) {
            const s = sessions.get(id);
            if (!s)
                throw Object.assign(Error(`no device session ${id}`), { status: 404 });
            (s.taps ??= new Set()).add(fn);
            return () => s.taps.delete(fn);
        },
        /** Be told before a page session's stop or close: fn({ id, unit, channel }) → unsubscribe. */
        onStopping(fn) {
            stopping.add(fn);
            return () => stopping.delete(fn);
        },
        /** One session by id (for ./control.mjs), or undefined. */
        get: id => sessions.get(id),
        /** Close one session by id. */
        async close(id) { const s = sessions.get(id); if (s)
            await close(s); return !!s; },
        async closeAll() { for (const s of [...sessions.values()])
            await close(s).catch(() => { }); }
    };
}
