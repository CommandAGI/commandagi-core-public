/**
 * One MAVLink 2 link over UDP to one autopilot, shared by the sessions of its channels (telemetry, command, params,
 * logs: drivers/mavlink-*.mjs, ardupilot-log-udp.mjs). Frames are protocols/mavlink.js. This host is one more ground
 * station: it sends a GCS heartbeat at 1 Hz, so the autopilot's GCS failsafe (FS_GCS_ENABL) sees it.
 *
 * - Listen (no `host`): bind `bind`:`port` (default 0.0.0.0:14550) and take the first address that sends the autopilot's
 *   heartbeat (system `sysid`, component 1) as the vehicle. Datagrams from any other address are dropped.
 * - Connect (`host`): send to host:`port` (a mavlink-router UDP server endpoint) and take datagrams from it only.
 * - Sessions with the same settings share the link. Each session opens with `acquireLink` and ends with `release`.
 * - Several vehicles on one port (a mavlink-router endpoint, or SITL instances behind one relay): links that differ in
 *   `sysid` share the socket. Each frame goes to every link of the port, and a link takes the frames of its own sysid
 *   only, so each vehicle has its own heartbeat, peer, signing and loss. Signed links on one port use different
 *   `linkId`s: a signing stream (system, component, link id) must not be written by two timestamps.
 * - Lost: no autopilot heartbeat for `heartbeatTimeoutMs` (default 5 s), or a socket error. Then the link tells every
 *   session, stops its heartbeat, rejects what waits for an answer and closes. Nothing reconnects or resends: a new
 *   session opens a new link. Without our heartbeat the autopilot flies its own GCS failsafe.
 * - `command` sends one COMMAND_LONG and resolves with its final COMMAND_ACK. It never sends it again
 *   (`confirmation` stays 0). No ack in time → rejected with `unknown: true`.
 * - Signing (docs/devices.md § an ArduPilot aircraft over MAVLink): `signingKey` names the key in this host's secret
 *   store (`services.secret(name)`; the value is never in a config, a record or a log). A signed link signs every frame
 *   it sends (link id `linkId`) and refuses every frame that is unsigned, signed with another key, or replayed (its
 *   timestamp not after its stream's last). Each refusal goes to every session of the link, which records it; past
 *   REFUSALS_PER_SECOND in one second, the rest of that second is one record with their count. `useKey` moves the link
 *   to a new key (after SETUP_SIGNING). A link with no key signs nothing and checks nothing.
 * - A transport in place of UDP (`services.mavlinkTransport`: { id, send(bytes), onFrame(fn) → off }): the simulated
 *   autopilot of a simulated run (drivers/flight-sim.mjs) is reached through it, and every other rule here is the same.
 *   Its link and its port are its own, never shared with a UDP link of the same settings.
 */
import dgram from 'node:dgram';
import { encode, decode, createSigning, signingKey, AUTOPILOT_COMPONENT, AUTOPILOT_INVALID, TYPE_GCS, ARMED_FLAG, CMD, CMD_NAMES, RESULT, MESSAGE_IDS, versionString } from '../../../domain/world/protocols/mavlink.js';
const links = new Map();
/** The sockets: one per address and port, shared by the links of every vehicle (sysid) that talks through it. */
const ports = new Map();
export const REFUSALS_PER_SECOND = 20;
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const sameKey = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
/** The signing key a secret's name holds on this host, or a refusal that says how to put it there. */
export async function keyFromStore(secret, name) {
    if (!SECRET_NAME.test(name ?? ''))
        throw refuse('a signing key is named by its name in this host\'s secret store (letters, digits and _)', { status: 422 });
    const value = secret ? await secret(name) : null;
    if (!value)
        throw refuse(`this host's secret store holds no ${name}: run \`commandagi secret set ${name}\` (the key on standard input: 64 hex digits or a passphrase)`, { status: 422 });
    return signingKey(value);
}
const refuse = (message, extra) => Object.assign(Error(message), extra);
const num = (v, fallback) => (v === undefined || v === null || v === '' ? fallback : Number(v));
/** The link settings of a channel's config, checked. */
export function linkSettings(config = {}) {
    const host = String(config.host ?? '').trim();
    const s = {
        host, port: num(config.port, 14550), bind: String(config.bind ?? '').trim() || (host ? '' : '0.0.0.0'),
        sysid: num(config.sysid, 1), gcsSysid: num(config.gcsSysid, 255), gcsCompid: num(config.gcsCompid, 190),
        heartbeatTimeoutMs: num(config.heartbeatTimeoutMs, 5000),
        signingKey: String(config.signingKey ?? '').trim(), linkId: num(config.linkId, 0)
    };
    if (s.signingKey && !SECRET_NAME.test(s.signingKey))
        throw Error('signingKey is the name of the key in this host\'s secret store (letters, digits and _), never the key itself');
    if (!Number.isInteger(s.linkId) || s.linkId < 0 || s.linkId > 255)
        throw Error('linkId must be 0..255');
    if (host && !/^[A-Za-z0-9.\-:[\]]{1,253}$/.test(host))
        throw Error('the vehicle address must be a host name or IP address');
    if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535)
        throw Error('port must be 1..65535');
    for (const k of ['sysid', 'gcsSysid'])
        if (!Number.isInteger(s[k]) || s[k] < 1 || s[k] > 255)
            throw Error(`${k} must be 1..255`);
    if (s.sysid === s.gcsSysid)
        throw Error('this host\'s system id must differ from the vehicle\'s');
    if (!(s.heartbeatTimeoutMs >= 1000 && s.heartbeatTimeoutMs <= 60000))
        throw Error('heartbeatTimeoutMs must be 1000..60000');
    return s;
}
/** Whether these settings listen on this computer's network (a socket other hosts can reach), as opposed to loopback or a connection out. */
export const listensOnNetwork = config => { const s = linkSettings(config); return !s.host && !/^(127\.|::1$|localhost$)/.test(s.bind); };
export async function acquireLink(config = {}, { onLog = () => { }, secret = null, transport = null } = {}) {
    const s = { ...linkSettings(config), transport };
    const signKey = s.signingKey ? await keyFromStore(secret, s.signingKey) : null;
    const key = JSON.stringify([transport ? `transport ${transport.id}` : s.host || `listen ${s.bind}`, s.port, s.sysid, s.gcsSysid, s.gcsCompid]);
    let link = links.get(key);
    if (link && !link.lost && signKey && !(link.signing && sameKey(link.signing.key, signKey)))
        throw refuse(`this vehicle's link is open ${link.signing ? 'with another signing key' : 'unsigned'}; close its channels first, then open them with ${s.signingKey}`, { status: 409 });
    if (!link || link.lost) {
        const portKey = portKeyOf(s);
        const clash = signKey && [...links.values()].find(l => l !== link && !l.lost && l.portKey === portKey && l.signing && l.settings.linkId === s.linkId && l.settings.gcsSysid === s.gcsSysid && l.settings.gcsCompid === s.gcsCompid);
        if (clash)
            throw refuse(`vehicle ${clash.settings.sysid} signs on this port with link id ${s.linkId} already: give vehicle ${s.sysid} another linkId`, { status: 409 });
        link = await createLink(s, key, onLog, signKey);
        links.set(key, link);
    }
    link.users++;
    return link;
}
const portKeyOf = s => JSON.stringify([s.transport ? `transport ${s.transport.id}` : s.host || `listen ${s.bind}`, s.port]);
/** The socket of an address and port, opened by the first link that needs it and closed with the last. */
function acquirePort(s) {
    const key = portKeyOf(s);
    // The promise is kept: two links that open together share the one socket being bound.
    let open = ports.get(key);
    if (!open) {
        open = bindPort(s, key);
        ports.set(key, open);
        open.catch(() => { if (ports.get(key) === open) ports.delete(key); });
    }
    return open;
}
async function bindPort(s, key) {
    if (s.transport) {
        // Frames to the transport whatever the address; frames from it as datagrams from one peer.
        const port = { key, members: new Set() }, from = { address: `transport ${s.transport.id}`, port: 0 };
        const off = s.transport.onFrame(bytes => { for (const m of [...port.members]) m.datagram(bytes, from); });
        port.socket = { send: frame => s.transport.send(frame), close: () => off?.() };
        return port;
    }
    const socket = dgram.createSocket(s.host.includes(':') || s.bind.includes(':') ? 'udp6' : 'udp4');
    await new Promise((resolve, reject) => {
        socket.once('error', e => reject(Error(e.code === 'EADDRINUSE' ? `UDP port ${s.port} is in use (another program, or a session with other settings for this vehicle)` : `cannot open UDP: ${e.code ?? e.message}`)));
        if (s.host)
            socket.bind(0, () => socket.connect(s.port, s.host, err => err ? reject(Error(`cannot reach ${s.host}:${s.port}: ${err.message}`)) : resolve()));
        else
            socket.bind(s.port, s.bind, resolve);
    });
    socket.removeAllListeners('error');
    const port = { key, socket, members: new Set() };
    socket.on('error', e => { for (const m of [...port.members]) m.lose(`socket error ${e.code ?? e.message}`); });
    socket.on('message', (data, rinfo) => { for (const m of [...port.members]) m.datagram(data, rinfo); });
    return port;
}
async function createLink(s, key, onLog, signKey) {
    const port = await acquirePort(s);
    const { socket } = port;
    const listeners = new Set(), lostListeners = new Set(), refusedListeners = new Set(), waiting = new Map();
    let peer = null, seq = 0, hbTimer = null, beat = null, firstBeat = null, strangers = 0, signing = signKey ? createSigning({ key: signKey, linkId: s.linkId }) : null;
    const refusals = { total: 0, second: 0, count: 0, held: null, timer: null };
    /** One refused frame to every session: each one, up to REFUSALS_PER_SECOND a second; the rest of that second as a count. */
    const refused = r => {
        refusals.total++;
        const now = Math.floor(Date.now() / 1000);
        if (now !== refusals.second) {
            refusals.second = now;
            refusals.count = 0;
        }
        if (++refusals.count <= REFUSALS_PER_SECOND) {
            for (const fn of refusedListeners)
                fn(r);
            return;
        }
        refusals.held = refusals.held ? { ...refusals.held, more: refusals.held.more + 1 } : { ...r, more: 1 };
        refusals.timer ??= setTimeout(() => {
            const held = refusals.held;
            refusals.held = refusals.timer = null;
            for (const fn of refusedListeners)
                fn(held);
        }, 1000);
        refusals.timer.unref?.();
    };
    const ready = new Promise((resolve, reject) => { firstBeat = { resolve, reject }; });
    ready.catch(() => { });
    const link = {
        key, portKey: port.key, users: 0, lost: null, heartbeat: null, settings: s,
        get armed() { return link.heartbeat ? (link.heartbeat.base_mode & ARMED_FLAG) !== 0 : null; },
        /** The first autopilot heartbeat, or a refusal after `ms`. */
        ready(ms = 10000) {
            if (link.heartbeat)
                return Promise.resolve(link.heartbeat);
            return Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(Error(`no heartbeat from system ${s.sysid} within ${Math.round(ms / 1000)} s ${s.host ? `at ${s.host}:${s.port}` : `on UDP ${s.bind}:${s.port}`}${refusals.total ? `; ${refusals.total} frames were refused by signing: the autopilot may not hold this key (a vehicle that has none takes it by signing-setup on a link opened without signingKey)` : ''}`)), ms).unref?.())]);
        },
        on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        /** Each frame signing refused: { reason, message, sysid, compid, from, more? }. */
        onRefused(fn) { refusedListeners.add(fn); return () => refusedListeners.delete(fn); },
        /** This link's signing ({ key, linkId, timestamp(), … }), or null when it signs nothing. */
        get signing() { return signing; },
        /** Sign and check with `key` from now on (after SETUP_SIGNING gave it to the autopilot); its timestamps go on after the old key's. */
        useKey(key) { signing = createSigning({ key, linkId: s.linkId, after: signing ? signing.timestamp() : 0 }); },
        onLost(fn) { lostListeners.add(fn); return () => lostListeners.delete(fn); },
        /** One frame to the vehicle. Throws when the link is lost or the vehicle has not been heard yet. */
        send(name, fields) {
            if (link.lost)
                throw refuse(`link lost: ${link.lost}; open the channel again to go on`, { status: 502 });
            const frame = encode(name, fields, { sysid: s.gcsSysid, compid: s.gcsCompid, seq: seq++, signing: signing?.sign() ?? null });
            if (s.host)
                socket.send(frame);
            else if (peer)
                socket.send(frame, peer.port, peer.address);
            else
                throw refuse('the vehicle has not been heard on this link yet', { status: 502 });
        },
        target: () => ({ target_system: s.sysid, target_component: AUTOPILOT_COMPONENT }),
        /** One COMMAND_LONG → its final COMMAND_ACK { result, text, ack }. Rejects (unknown: true) without one in `timeoutMs`. */
        command(cmd, params = [], { timeoutMs = 3000 } = {}) {
            return new Promise((resolve, reject) => {
                const entry = { resolve, reject, timer: null };
                const arm = () => { clearTimeout(entry.timer); entry.timer = setTimeout(() => { drop(); reject(refuse(`no COMMAND_ACK for ${CMD_NAMES[cmd] ?? cmd} within ${timeoutMs / 1000} s: whether the autopilot did it is unknown`, { status: 504, unknown: true })); }, timeoutMs); entry.timer.unref?.(); };
                const queue = waiting.get(cmd) ?? [];
                const drop = () => { const q = waiting.get(cmd) ?? []; const i = q.indexOf(entry); if (i >= 0) q.splice(i, 1); };
                entry.progress = arm;
                queue.push(entry);
                waiting.set(cmd, queue);
                arm();
                try {
                    const p = Array.from({ length: 7 }, (_, i) => params[i] ?? 0);
                    link.send('COMMAND_LONG', { ...link.target(), command: cmd, confirmation: 0, ...Object.fromEntries(p.map((v, i) => [`param${i + 1}`, v])) });
                }
                catch (e) {
                    clearTimeout(entry.timer);
                    drop();
                    reject(e);
                }
            });
        },
        /** The autopilot's firmware, asked once per link (MAV_CMD_REQUEST_MESSAGE AUTOPILOT_VERSION): "4.8.0-dev (e204ca77)" or null. */
        version: null,
        release() {
            if (--link.users > 0)
                return;
            shut('released');
        }
    };
    function shut(why) {
        clearInterval(beat);
        clearTimeout(hbTimer);
        clearTimeout(refusals.timer);
        if (links.get(key) === link)
            links.delete(key);
        for (const q of waiting.values())
            for (const e of q.splice(0)) {
                clearTimeout(e.timer);
                e.reject(refuse(`link ${why}: whether the autopilot did it is unknown`, { status: 502, unknown: true }));
            }
        port.members.delete(member);
        if (!port.members.size) {
            ports.delete(port.key);
            try {
                socket.close();
            }
            catch { /* closed already */ }
        }
    }
    function lose(reason) {
        if (link.lost)
            return;
        link.lost = reason;
        firstBeat.reject(Error(reason));
        onLog(`! MAVLink link lost: ${reason}; state unknown (open the channel again to go on; nothing is resent)`);
        shut(`lost (${reason})`);
        for (const fn of lostListeners)
            fn(reason);
    }
    const watch = () => { clearTimeout(hbTimer); hbTimer = setTimeout(() => lose(`no heartbeat for ${s.heartbeatTimeoutMs / 1000} s`), s.heartbeatTimeoutMs); hbTimer.unref?.(); };
    const gcsBeat = () => { try {
        link.send('HEARTBEAT', { type: TYPE_GCS, autopilot: AUTOPILOT_INVALID, base_mode: 0, custom_mode: 0, system_status: 4, mavlink_version: 3 });
    }
    catch { /* not heard yet */ } };
    const member = { lose, datagram };
    port.members.add(member);
    function datagram(data, rinfo) {
        if (link.lost)
            return;
        const shared = port.members.size > 1;
        if (!s.host && peer && (rinfo.address !== peer.address || rinfo.port !== peer.port)) {
            if (strangers++ === 0 && !shared)
                onLog(`! dropped MAVLink from ${rinfo.address}:${rinfo.port}: this link talks to ${peer.address}:${peer.port} only`);
            return;
        }
        const { messages } = decode(new Uint8Array(data.buffer, data.byteOffset, data.length), { key: signing?.key ?? null });
        for (const msg of messages) {
            // On a shared port another vehicle's frames are its link's to check, not a refusal of this one's.
            if (shared && msg.sysid !== s.sysid)
                continue;
            const why = signing?.check(msg);
            if (why) {
                refused({ reason: why, message: msg.name, sysid: msg.sysid, compid: msg.compid, from: `${rinfo.address}:${rinfo.port}` });
                continue;
            }
            if (msg.sysid !== s.sysid)
                continue;
            if (msg.name === 'HEARTBEAT' && msg.compid === AUTOPILOT_COMPONENT && msg.autopilot !== AUTOPILOT_INVALID) {
                if (!peer && !s.host) {
                    peer = { address: rinfo.address, port: rinfo.port };
                    onLog(`vehicle ${s.sysid} heard at ${peer.address}:${peer.port}`);
                }
                const first = !link.heartbeat;
                link.heartbeat = msg;
                watch();
                if (first) {
                    firstBeat.resolve(msg);
                    gcsBeat();
                }
            }
            if (msg.name === 'COMMAND_ACK' && (!msg.target_system || msg.target_system === s.gcsSysid)) {
                const q = waiting.get(msg.command);
                const e = q?.[0];
                if (e) {
                    // IN_PROGRESS is not final: the autopilot answers again when it is done.
                    if (msg.result === 5) {
                        e.progress();
                    }
                    else {
                        q.shift();
                        clearTimeout(e.timer);
                        e.resolve({ result: msg.result, text: RESULT[msg.result] ?? `result ${msg.result}`, ack: msg });
                    }
                }
            }
            for (const fn of listeners)
                fn(msg);
        }
    }
    beat = setInterval(gcsBeat, 1000);
    beat.unref?.();
    if (s.host)
        gcsBeat();
    return link;
}
/** One ask of AUTOPILOT_VERSION: the message, or null when it did not come in `ms`. */
const askAutopilot = (link, ms) => new Promise(resolve => {
    const timer = setTimeout(() => { off(); resolve(null); }, ms);
    timer.unref?.();
    const off = link.on(msg => {
        if (msg.name === 'AUTOPILOT_VERSION' && msg.compid === AUTOPILOT_COMPONENT) {
            clearTimeout(timer);
            off();
            resolve(msg);
        }
    });
    link.command(CMD.REQUEST_MESSAGE, [MESSAGE_IDS.AUTOPILOT_VERSION]).catch(() => { });
});
/** The autopilot's firmware, from AUTOPILOT_VERSION (asked once per link), or null when it did not answer in `ms`. */
export function autopilotVersion(link, ms = 3000) {
    link.version ??= askAutopilot(link, ms).then(msg => msg && versionString(msg));
    return link.version;
}
const HEARD_MS = 3000, ANSWER_MS = 2000;
const hex = bytes => Array.from(bytes ?? [], b => b.toString(16).padStart(2, '0')).join('');
/** The board's own number: `uid`, else `uid2` (the longer form some autopilots fill instead), or null when both are zero. */
const boardId = msg => [msg.uid, hex(msg.uid2)].find(id => id && /[^0]/.test(id)) ?? null;
/**
 * What a vehicle says it is, for every MAVLink driver's `identity` (docs/devices.md § standing grants): `{ serial, sysid }`.
 * The link is the session's when one is open. REQUEST_MESSAGE is a read, asked here every time and never kept with
 * `link.version`: a vehicle swapped under an open link answers with its own uid. Nothing that arms or moves is sent.
 * A vehicle with no uid is not told from another by its sysid, which is 1 on most, so it reads as nothing.
 */
export async function vehicleIdentity({ config = {}, services = {} }) {
    const link = await acquireLink(config, { secret: services.secret });
    try {
        await link.ready(HEARD_MS);
        const msg = await askAutopilot(link, ANSWER_MS);
        if (!msg)
            throw Error('the autopilot did not answer AUTOPILOT_VERSION');
        const serial = boardId(msg);
        if (!serial)
            throw Error('the autopilot reports no uid in AUTOPILOT_VERSION');
        return { serial, sysid: String(link.settings.sysid) };
    }
    finally {
        link.release();
    }
}
/** What the heartbeat says the vehicle is, for the identified line. */
export const vehicleWords = hb => `autopilot ${hb.autopilot === 3 ? 'ArduPilot' : hb.autopilot} · MAV_TYPE ${hb.type}`;
/**
 * The open part every MAVLink session shares: the link, its first heartbeat, the firmware line (`identified: …`, the
 * runner reads it), and a lost link written as `state: unknown`. Returns { link, lost(), onLost(fn), close() }.
 */
export async function openLink({ config = {}, onRecord, onLog, onStatus, what, services = {} }) {
    const link = await acquireLink(config, { onLog, secret: services.secret, transport: services.mavlinkTransport ?? null });
    // Every refusal is in this session's stream, from before the vehicle is heard.
    const offRefused = link.onRefused(r => onRecord({ src: 'operator', kind: 'note', refused: r, text: `refused a MAVLink frame from ${r.from} (${r.message}, system ${r.sysid} component ${r.compid}): ${r.reason}${r.more ? `, and ${r.more} more in that second` : ''}` }));
    let hb;
    try {
        hb = await link.ready(num(config.connectTimeoutMs, 10000));
    }
    catch (e) {
        offRefused();
        link.release();
        throw e;
    }
    const version = await autopilotVersion(link);
    onLog(`identified: ${version ? `ArduPilot ${version}` : 'version not reported (no AUTOPILOT_VERSION)'} · ${vehicleWords(hb)} · system ${link.settings.sysid} · ${link.signing ? `signed (link id ${link.settings.linkId})` : 'unsigned'}`);
    if (!link.signing)
        onLog('! SAFETY (English only): this MAVLink link is unsigned. Any computer that can send to it can command the aircraft. Put a key in the secret store, send signing-setup from the command channel, and open the channels with signingKey.');
    let lostReason = null, closed = false;
    const hooks = new Set();
    const off = link.onLost(reason => {
        if (closed)
            return;
        lostReason = reason;
        onRecord({ src: 'device', kind: 'state', status: 'unknown' });
        onStatus?.('link lost · state unknown', false);
        for (const fn of hooks)
            fn(reason);
    });
    onStatus?.(`connected · ${what}`, false);
    return {
        link,
        lost: () => lostReason,
        onLost: fn => { hooks.add(fn); return () => hooks.delete(fn); },
        /** Refuse when the link is gone: nothing is sent on a lost link. */
        check() { if (lostReason)
            throw refuse(`link lost: ${lostReason}; the vehicle's state is unknown — open the channel again to go on`, { status: 502 }); },
        close() { if (closed)
            return; closed = true; off(); offRefused(); link.release(); }
    };
}
