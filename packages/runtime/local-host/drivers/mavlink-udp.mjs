/**
 * Host driver `mavlink-udp`: an ArduPilot autopilot's telemetry over MAVLink 2 on UDP (./mavlink-link.mjs). Format
 * `mavlink`: one record per message, in the shapes of protocols/mavlink.js (docs/devices.md § record shapes per format).
 *
 * - At open the driver asks the autopilot for the messages it records, at set rates (MAV_CMD_SET_MESSAGE_INTERVAL). Each
 *   request is a note before it is sent, and its COMMAND_ACK an ack (or a reply when refused). ArduPlane does not stream
 *   ATTITUDE_QUATERNION by default, and the VTOL's model binds it (the body frame in every mode), so it is asked for at
 *   `attitudeHz` (default 10).
 * - A HEARTBEAT is recorded when the arming or the mode changes. The status of every other state record is the last
 *   heartbeat's. STATUSTEXT is an event.
 * - No heartbeat for the link's timeout: `state: unknown`, and the session records nothing more. Open it again to go on.
 * - The channel is `out`: `send({ verb: 'interval', message, hz })` asks again for one message at a rate (hz 0 stops it).
 *   It is the principal's own act: a note, then the request, sent once.
 */
import { mavlinkRecord, createStatusTexts, AUTOPILOT_COMPONENT, CMD, MESSAGE_IDS, RESULT } from '../../../domain/world/protocols/mavlink.js';
import { openLink } from './mavlink-link.mjs';
export { vehicleIdentity as identity } from './mavlink-link.mjs';
const refuse = (message, extra) => Object.assign(Error(message), extra);
/** The messages asked for at open (Hz). HOME_POSITION is asked for once. */
export const RATES = Object.freeze({ LOCAL_POSITION_NED: 5, GLOBAL_POSITION_INT: 5, VFR_HUD: 2, SYS_STATUS: 1, BATTERY_STATUS: 1, GPS_RAW_INT: 1, EXTENDED_SYS_STATE: 1, MISSION_CURRENT: 1, SERVO_OUTPUT_RAW: 5 });
const MAX_HZ = 50;
/** What `interval` may ask for: the recorded messages. Not HEARTBEAT: the GCS failsafe counts on its rate. */
const ASKABLE = Object.freeze(['ATTITUDE', 'ATTITUDE_QUATERNION', 'HOME_POSITION', ...Object.keys(RATES)]);
export async function open({ config = {}, onRecord, onLog = () => { }, onStatus = () => { }, services = {} }) {
    const attitudeHz = config.attitudeHz === undefined || config.attitudeHz === '' ? 10 : Number(config.attitudeHz);
    if (!(attitudeHz > 0 && attitudeHz <= MAX_HZ))
        throw Error(`attitudeHz must be above 0 and at most ${MAX_HZ}`);
    const conn = await openLink({ config, onRecord, onLog, onStatus, services, what: 'telemetry' });
    const { link } = conn;
    let status = 'no heartbeat', lastBeat = '';
    const texts = createStatusTexts();
    const off = link.on(msg => {
        if (conn.lost() || msg.compid !== AUTOPILOT_COMPONENT)
            return;
        if (msg.name === 'STATUSTEXT') {
            const text = texts.push(msg);
            if (text !== null)
                onRecord({ src: 'device', ...mavlinkRecord({ ...msg, text }, status) });
            return;
        }
        const r = mavlinkRecord(msg, status);
        if (!r)
            return;
        if (msg.name === 'HEARTBEAT') {
            status = r.status;
            const key = `${r.status}|${r.mode}`;
            if (key === lastBeat)
                return;
            lastBeat = key;
        }
        onRecord({ src: 'device', ...r });
    });
    // The first heartbeat came before this session listened.
    const first = mavlinkRecord(link.heartbeat);
    status = first.status;
    lastBeat = `${first.status}|${first.mode}`;
    onRecord({ src: 'device', ...first });
    /** One rate request: a note first, sent once, its answer recorded. */
    async function ask(name, hz, by) {
        const id = MESSAGE_IDS[name];
        onRecord({ src: 'operator', kind: 'note', text: hz ? `ask the autopilot for ${name} at ${hz} Hz (MAV_CMD_SET_MESSAGE_INTERVAL)` : `ask the autopilot to stop sending ${name}`, ...(by ? { by } : {}) });
        try {
            const a = await link.command(CMD.SET_MESSAGE_INTERVAL, [id, hz ? Math.round(1e6 / hz) : -1]);
            onRecord({ src: 'device', kind: a.result === 0 ? 'ack' : 'reply', command: 'SET_MESSAGE_INTERVAL', message: name, text: a.text });
            return a.text;
        }
        catch (e) {
            onRecord({ src: 'operator', kind: 'note', text: e.message });
            return e.unknown ? 'unknown' : e.message;
        }
    }
    const asked = await Promise.all([['ATTITUDE_QUATERNION', attitudeHz], ...Object.entries(RATES)].map(([n, hz]) => ask(n, hz)));
    if (asked[0] !== RESULT[0])
        onLog(`! ATTITUDE_QUATERNION was not accepted (${asked[0]}): the model's attitude may not move`);
    onRecord({ src: 'operator', kind: 'note', text: 'ask the autopilot for HOME_POSITION once (MAV_CMD_REQUEST_MESSAGE)' });
    link.command(CMD.REQUEST_MESSAGE, [MESSAGE_IDS.HOME_POSITION]).then(a => onRecord({ src: 'device', kind: a.result === 0 ? 'ack' : 'reply', command: 'REQUEST_MESSAGE', message: 'HOME_POSITION', text: a.text }), e => onRecord({ src: 'operator', kind: 'note', text: e.message }));
    return {
        get status() { return conn.lost() ? 'link lost · state unknown' : `telemetry · ${status}`; },
        busy: false,
        async send(record) {
            if (record?.verb !== 'interval')
                throw refuse('telemetry takes one command: { verb: "interval", message, hz }', { status: 422 });
            const name = typeof record.message === 'number' ? Object.keys(MESSAGE_IDS).find(k => MESSAGE_IDS[k] === record.message) : String(record.message ?? '').toUpperCase();
            if (!ASKABLE.includes(name))
                throw refuse(`${record.message} is not a message this channel records`, { status: 422 });
            const hz = Number(record.hz);
            if (!(hz >= 0 && hz <= MAX_HZ))
                throw refuse(`hz is 0 (stop) to ${MAX_HZ}`, { status: 422 });
            conn.check();
            return { answer: await ask(name, hz, record.by) };
        },
        /** Telemetry only listens: stop sends nothing. */
        async stop() { return { stopped: true, note: 'telemetry sends no commands; nothing to stop' }; },
        async close() { off(); conn.close(); }
    };
}
