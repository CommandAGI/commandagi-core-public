/**
 * Host driver `mavlink-command-udp`: commands to an ArduPlane or ArduCopter autopilot over MAVLink 2 on UDP (./mavlink-link.mjs).
 * Format `mavlink-command`, a duplex channel: the commands in, the autopilot's acks and the heartbeat's state out.
 *
 *   { verb: 'mode', mode }        MAV_CMD_DO_SET_MODE (custom mode; the names of the vehicle's own table: ArduPlane's or ArduCopter's, from its heartbeat)
 *   { verb: 'arm-motors' }        MAV_CMD_COMPONENT_ARM_DISARM 1 (the autopilot runs its own arming checks)
 *   { verb: 'takeoff', alt }      MAV_CMD_NAV_TAKEOFF, m above here (ArduPlane: a QuadPlane, armed, in GUIDED)
 *   { verb: 'mission', items }    the mission upload (MISSION_COUNT, MISSION_REQUEST(_INT) ↔ MISSION_ITEM_INT, MISSION_ACK)
 *   { verb: 'mission-clear' }     MISSION_CLEAR_ALL
 *   { verb: 'mission-start' }     MAV_CMD_MISSION_START (ArduPlane: AUTO from the first item)
 *   { verb: 'signing-setup', key } SETUP_SIGNING with the key that `key` names in this host's secret store, then the
 *                                 link signs with it and refuses every frame not signed with it. A person's act only:
 *                                 the record's `by` must be a `person:` principal (control.mjs and the page set it).
 *                                 Refused while the aircraft is armed (ArduPilot ignores it then). SETUP_SIGNING has no
 *                                 ack: a heartbeat signed with the new key is the ack; none in time is unknown.
 *   safing, never gated:  { verb: 'rtl' }, { verb: 'qland' }, { verb: 'mode', mode: 'RTL' | 'QLAND' (plane) | 'LAND' | 'SMART_RTL' (copter) },
 *                         { verb: 'disarm' } and stop(): MAV_CMD_COMPONENT_ARM_DISARM 0, not forced
 *
 * - The session opens disarmed (./arming.mjs). A principal with a grant on the unit arms it ({ verb: 'arm', confirmed,
 *   confirmedUnitKey }); that sends nothing to the aircraft. The other verbs above need it armed; the safing ones do not.
 * - Bounds from the channel's `limits` are checked before anything is sent: `modes` (the modes `mode` may set besides
 *   the safing ones), `altitude_m` (takeoff and every mission item), `radius_m` (every mission position from home, which
 *   the autopilot reports in HOME_POSITION), `speed_ms`. Mission commands this driver does not know are refused.
 * - Every command is recorded before it is sent and sent once. An accepted COMMAND_ACK or MISSION_ACK is an `ack`: the
 *   autopilot took the command, not that the aircraft did it. A refusal is a `reply`, and the send fails with it. No
 *   answer in time is a note that says the outcome is unknown. The state comes from the heartbeat (armed, mode), written
 *   here when it changes, and from the telemetry channel.
 * - disarm is not forced: ArduPlane refuses a disarm from a GCS while it flies (AP_Arming_Plane::disarm), so stop never
 *   stops the motors in the air. To end a flight, send rtl or qland. A forced disarm or a flight termination is not a
 *   verb of this driver: the device definition names none, and either drops the aircraft.
 */
import { CMD, CMD_NAMES, MISSION_RESULT, AUTOPILOT_COMPONENT, modeTable, missionItems, mavlinkRecord, MESSAGE_IDS, signingTimestamp } from '../../../domain/world/protocols/mavlink.js';
import { openLink, keyFromStore } from './mavlink-link.mjs';
export { vehicleIdentity as identity } from './mavlink-link.mjs';
import { createArming } from './arming.mjs';
const refuse = (message, extra) => Object.assign(Error(message), extra);
const finite = v => typeof v === 'number' && Number.isFinite(v);
/**
 * The verbs that only make the aircraft safer: any principal with any grant may send them, armed or not. A mode is
 * safing by the table of the vehicle `hb` (its heartbeat) describes: LAND is a copter's, never a plane's.
 */
export const isSafing = (r, hb) => r?.verb === 'disarm' || r?.verb === 'rtl' || r?.verb === 'qland' || (r?.verb === 'mode' && !!modeTable(hb)?.safing.includes(String(r.mode ?? '').toUpperCase()));
export async function open({ channel = {}, unit = {}, config = {}, onRecord, onLog = () => { }, onStatus = () => { }, services = {} }) {
    const limits = channel.limits ?? {}, ackMs = Number(config.ackTimeoutMs ?? 3000), missionMs = Number(config.missionTimeoutMs ?? 3000);
    const conn = await openLink({ config, onRecord, onLog, onStatus, services, what: 'commands · disarmed' });
    const { link } = conn;
    const gate = createArming({ unitKey: unit.key ?? unit.uid, onRecord, onStatus: (s, busy) => onStatus(conn.lost() ? 'link lost · state unknown' : s, busy), idleMs: config.idleMs, label: 'aircraft commands', minGapMs: 0, perMinute: Infinity });
    conn.onLost(reason => gate.disarm(`link lost (${reason})`));
    let home = null, lastBeat = '';
    const beat = hb => {
        const r = mavlinkRecord(hb), key = `${r.status}|${r.mode}`;
        if (key !== lastBeat) {
            lastBeat = key;
            onRecord({ src: 'device', ...r });
        }
    };
    beat(link.heartbeat);
    const mission = { on: null };
    const off = link.on(msg => {
        if (conn.lost() || msg.compid !== AUTOPILOT_COMPONENT)
            return;
        if (msg.name === 'HEARTBEAT')
            beat(msg);
        else if (msg.name === 'HOME_POSITION')
            home = { lat: msg.latitude / 1e7, lon: msg.longitude / 1e7, alt: msg.altitude / 1000 };
        else if (/^MISSION_(REQUEST|REQUEST_INT|ACK)$/.test(msg.name))
            mission.on?.(msg);
    });
    /** Where home is, for the declared radius: a note, one request, and up to ackMs for the HOME_POSITION. */
    async function askHome() {
        onRecord({ src: 'operator', kind: 'note', text: 'ask the autopilot where home is (MAV_CMD_REQUEST_MESSAGE HOME_POSITION), for the declared radius' });
        const heard = new Promise(resolve => { const end = Date.now() + ackMs; const t = setInterval(() => { if (home || Date.now() > end) {
            clearInterval(t);
            resolve();
        } }, 20); t.unref?.(); });
        await link.command(CMD.REQUEST_MESSAGE, [MESSAGE_IDS.HOME_POSITION], { timeoutMs: ackMs }).then(a => { if (a.result !== 0)
            onRecord({ src: 'device', kind: 'reply', command: 'REQUEST_MESSAGE', result: a.result, text: a.text }); }, e => onRecord({ src: 'operator', kind: 'note', text: e.message }));
        await heard;
    }
    if (Number.isFinite(limits.radius_m))
        void askHome();
    const fields = record => { const { t: _t, seq: _s, kind: _k, src: _src, confirmed: _c, confirmedUnitKey: _u, unitKey: _uk, ...rest } = record; return rest; };
    /** Record, send once, record the answer. Throws the refusal, or that the outcome is unknown. */
    async function command(record, cmd, params) {
        conn.check();
        onRecord({ src: 'operator', kind: 'command', ...fields(record) });
        let a;
        try {
            a = await link.command(cmd, params, { timeoutMs: ackMs });
        }
        catch (e) {
            onRecord({ src: 'operator', kind: 'note', text: e.message });
            throw e;
        }
        const name = CMD_NAMES[cmd] ?? String(cmd);
        if (a.result === 0) {
            onRecord({ src: 'device', kind: 'ack', command: name, text: 'accepted' });
            return { status: 'accepted', note: 'the autopilot accepted the command; what the aircraft does is in its heartbeat and telemetry' };
        }
        onRecord({ src: 'device', kind: 'reply', command: name, result: a.result, text: a.text });
        throw refuse(`the autopilot answered ${name}: ${a.text}`, { status: 409, result: a.text });
    }
    /** The mode `name` names in the table of the vehicle this link talks to (ArduPlane's or ArduCopter's, from its heartbeat). */
    const vehicleMode = name => {
        const hb = link.heartbeat, table = modeTable(hb);
        if (!table)
            throw refuse(`mode names are ArduPlane's or ArduCopter's; this autopilot says autopilot ${hb?.autopilot}, MAV_TYPE ${hb?.type}`, { status: 422 });
        const m = String(name ?? '').toUpperCase();
        if (!(m in table.modes) || m === 'INITIALISING')
            throw refuse(`${name} is not an ${table.family === 'plane' ? 'ArduPlane' : 'ArduCopter'} mode (${Object.keys(table.modes).filter(k => k !== 'INITIALISING').join(', ')})`, { status: 422 });
        return { m, number: table.modes[m], safing: table.safing.includes(m) };
    };
    const setMode = (record, { m, number }) => command({ ...record, mode: m }, CMD.DO_SET_MODE, [1, number]);
    const disarm = record => { gate.disarm(record.verb === 'stop' ? 'stop' : 'disarm'); return command(record, CMD.COMPONENT_ARM_DISARM, [0, 0]); };
    async function safe(record) {
        if (record.verb === 'disarm')
            return disarm(record);
        const v = vehicleMode(record.verb === 'rtl' ? 'RTL' : record.verb === 'qland' ? 'QLAND' : record.mode);
        if (!v.safing)
            throw refuse(`${v.m} is not a safing mode of this vehicle (${modeTable(link.heartbeat).safing.join(', ')})`, { status: 422 });
        return setMode(record, v);
    }
    /** The mission upload: the autopilot asks for each item; an item is sent only when asked for. */
    async function upload(record, items) {
        conn.check();
        onRecord({ src: 'operator', kind: 'command', ...fields(record) });
        const result = await new Promise((resolve, reject) => {
            let timer = null, unhook = () => { };
            const done = (fn, v) => { clearTimeout(timer); unhook(); mission.on = null; fn(v); };
            const wait = () => { clearTimeout(timer); timer = setTimeout(() => done(reject, refuse(`the autopilot stopped asking for mission items: whether it holds the new mission, the old one or part of one is unknown`, { status: 504, unknown: true })), missionMs); timer.unref?.(); };
            mission.on = msg => {
                if (msg.name === 'MISSION_ACK') {
                    if ((msg.mission_type ?? 0) !== 0)
                        return;
                    return done(resolve, msg);
                }
                if ((msg.mission_type ?? 0) !== 0 || msg.target_system !== link.settings.gcsSysid)
                    return;
                const item = items[msg.seq];
                if (!item)
                    return done(reject, refuse(`the autopilot asked for item ${msg.seq} of ${items.length}: whether it holds a mission is unknown`, { status: 502, unknown: true }));
                wait();
                try {
                    link.send('MISSION_ITEM_INT', { ...link.target(), ...item });
                }
                catch (e) {
                    done(reject, e);
                }
            };
            unhook = conn.onLost(reason => done(reject, refuse(`link lost (${reason}) during the upload: whether the autopilot holds a mission is unknown`, { status: 502, unknown: true })));
            wait();
            try {
                link.send('MISSION_COUNT', { ...link.target(), count: items.length, mission_type: 0 });
            }
            catch (e) {
                done(reject, e);
            }
        }).catch(e => { onRecord({ src: 'operator', kind: 'note', text: e.message }); throw e; });
        const text = MISSION_RESULT[result.type] ?? `mission result ${result.type}`;
        if (result.type === 0) {
            onRecord({ src: 'device', kind: 'ack', command: 'MISSION_COUNT', text: `mission ${text}`, items: items.length - 1 });
            return { status: 'accepted', note: `the autopilot accepted ${items.length - 1} items (item 0 is home); it flies them only after mission-start or AUTO` };
        }
        onRecord({ src: 'device', kind: 'reply', command: 'MISSION_COUNT', result: result.type, text: `mission ${text}` });
        throw refuse(`the autopilot answered the mission: ${text}`, { status: 409, result: text });
    }
    async function clear(record) {
        conn.check();
        onRecord({ src: 'operator', kind: 'command', ...fields(record) });
        const result = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => { mission.on = null; reject(refuse('no MISSION_ACK for MISSION_CLEAR_ALL: whether the mission was cleared is unknown', { status: 504, unknown: true })); }, missionMs);
            timer.unref?.();
            mission.on = msg => { if (msg.name === 'MISSION_ACK' && (msg.mission_type ?? 0) === 0) {
                clearTimeout(timer);
                mission.on = null;
                resolve(msg);
            } };
            try {
                link.send('MISSION_CLEAR_ALL', { ...link.target(), mission_type: 0 });
            }
            catch (e) {
                clearTimeout(timer);
                mission.on = null;
                reject(e);
            }
        }).catch(e => { onRecord({ src: 'operator', kind: 'note', text: e.message }); throw e; });
        const text = MISSION_RESULT[result.type] ?? `mission result ${result.type}`;
        if (result.type === 0) {
            onRecord({ src: 'device', kind: 'ack', command: 'MISSION_CLEAR_ALL', text: `mission ${text}` });
            return { status: 'accepted', note: 'the autopilot cleared its mission' };
        }
        onRecord({ src: 'device', kind: 'reply', command: 'MISSION_CLEAR_ALL', result: result.type, text: `mission ${text}` });
        throw refuse(`the autopilot answered the clear: ${text}`, { status: 409, result: text });
    }
    /** SETUP_SIGNING: the record names who gave the key and the key's name, never the key. */
    async function signingSetup(record) {
        if (!record.by)
            throw refuse('signing-setup gives the aircraft its key: the record names the principal that gives it', { status: 403 });
        if (link.armed)
            throw refuse('the aircraft is armed: ArduPilot ignores SETUP_SIGNING while armed; send it on the ground, disarmed', { status: 409 });
        const key = await keyFromStore(services.secret, record.key);
        conn.check();
        const initial = link.signing ? link.signing.timestamp() : signingTimestamp(Date.now());
        onRecord({ src: 'operator', kind: 'command', verb: 'signing-setup', key: record.key, by: record.by });
        const heard = new Promise(resolve => {
            const timer = setTimeout(() => { stop(); resolve(false); }, ackMs);
            timer.unref?.();
            // After useKey, the link passes on only frames signed with the new key.
            const stop = link.on(msg => { if (msg.name === 'HEARTBEAT' && msg.compid === AUTOPILOT_COMPONENT) {
                clearTimeout(timer);
                stop();
                resolve(true);
            } });
        });
        link.send('SETUP_SIGNING', { ...link.target(), secret_key: key, initial_timestamp: initial });
        link.useKey(key);
        if (await heard) {
            onRecord({ src: 'device', kind: 'ack', command: 'SETUP_SIGNING', text: `the autopilot's heartbeat is signed with ${record.key}` });
            return { status: 'accepted', note: `the link now signs with ${record.key} and refuses every frame not signed with it; open this vehicle's channels with signingKey ${record.key} from now on` };
        }
        const text = `no heartbeat signed with ${record.key} within ${ackMs / 1000} s: whether the autopilot holds the key is unknown; this link refuses its unsigned frames, so it will be lost if the autopilot did not take the key`;
        onRecord({ src: 'operator', kind: 'note', text });
        throw refuse(text, { status: 504, unknown: true });
    }
    async function gated(record) {
        switch (record.verb) {
            case 'mode': {
                const v = vehicleMode(record.mode);
                if (Array.isArray(limits.modes) && !limits.modes.includes(v.m))
                    throw refuse(`${v.m} is not a mode this unit declares (${limits.modes.join(', ')}); this vehicle's safing modes (${modeTable(link.heartbeat).safing.join(', ')}) are always allowed`, { status: 422 });
                return setMode(record, v);
            }
            case 'arm-motors':
                return command(record, CMD.COMPONENT_ARM_DISARM, [1, 0]);
            case 'takeoff': {
                const alt = record.alt;
                if (!finite(alt) || alt <= 0)
                    throw refuse('takeoff takes alt, metres above here', { status: 422 });
                if (finite(limits.altitude_m) && alt > limits.altitude_m)
                    throw refuse(`takeoff to ${alt} m is above the declared ${limits.altitude_m} m`, { status: 422 });
                return command(record, CMD.NAV_TAKEOFF, [0, 0, 0, 0, 0, 0, alt]);
            }
            case 'mission': {
                if (Number.isFinite(limits.radius_m) && !home)
                    await askHome();
                let items;
                try {
                    items = missionItems(record.items, { home, limits });
                }
                catch (e) {
                    throw refuse(e.message, { status: 422 });
                }
                return upload(record, items);
            }
            case 'mission-clear':
                return clear(record);
            case 'mission-start':
                return command(record, CMD.MISSION_START, [0, 0]);
            case 'signing-setup':
                return signingSetup(record);
            default:
                throw refuse(`${record.verb ?? 'that'} is not a command of this channel (mode, arm-motors, takeoff, mission, mission-clear, mission-start, signing-setup; safing: rtl, qland, disarm)`, { status: 422 });
        }
    }
    const session = {
        get status() { return conn.lost() ? 'link lost · state unknown' : gate.status; },
        get busy() { return gate.busy; },
        get armed() { return gate.armed; },
        get home() { return home; },
        async send(record) {
            if (record?.verb === 'arm') {
                conn.check();
                return gate.arm(record);
            }
            if (isSafing(record, link.heartbeat))
                return safe(record);
            conn.check();
            return gate.act(() => gated(record));
        },
        /** The safing action: disarm, not forced (refused by ArduPlane in flight). Never gated, sent once. */
        async stop() {
            if (conn.lost()) {
                gate.disarm('stop');
                onRecord({ src: 'operator', kind: 'command', verb: 'stop' });
                return { stopped: false, reason: `link lost (${conn.lost()}): the aircraft's state is unknown; it flies its own GCS failsafe` };
            }
            try {
                return { stopped: true, ...(await disarm({ verb: 'stop' })) };
            }
            catch (e) {
                return { stopped: false, reason: `${e.message}. A flying ArduPlane refuses a disarm: send rtl or qland` };
            }
        },
        async close() { off(); gate.close(); conn.close(); }
    };
    return session;
}
