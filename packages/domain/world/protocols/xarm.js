/**
 * The UFACTORY xArm / Lite 6 controller's private TCP protocol on port 502, as the vendor's own xArm-Python-SDK speaks
 * it (xarm/core/comm/uxbus_cmd_tcp.py, xarm/core/config/x_config.py UxbusReg). Pure framing, no socket:
 *
 *   request   trans_id u16 BE · protocol u16 BE (0x0002) · length u16 BE (1 + params) · register u8 · params
 *   response  trans_id u16 BE · protocol u16 BE · length u16 BE · register u8 · state u8 · params
 *
 * Floats are IEEE-754 fp32 little-endian (the SDK's convert.fp32s_to_bytes); angles are radians, lengths millimetres.
 * The response state byte carries the controller's error (0x40) and warning (0x20) flags and "not ready" (0x10). An
 * answer under another transaction id or register is a protocol error. The code never reinterprets it.
 *
 * This file lists only the registers that commandagi uses. Everything here comes from the SDK's source, not from a
 * controller. Tests run it against a software fake (tests/workbench/drivers-lan.test.mjs): `verified: loopback`.
 */
export const PORT = 502;
export const PROTOCOL = 0x0002;
export const REG = Object.freeze({
    GET_VERSION: 1,
    MOTION_EN: 11,
    SET_STATE: 12,
    GET_STATE: 13,
    GET_ERROR: 15,
    CLEAN_ERR: 16,
    CLEAN_WAR: 17,
    SET_MODE: 19,
    MOVE_LINE: 21,
    MOVE_JOINT: 23,
    MOVE_HOME: 25,
    GET_TCP_POSE: 41,
    GET_JOINT_POS: 42
});
/** Controller states (GET_STATE / SET_STATE): 1 moving, 2 sleeping (ready, no motion), 3 paused, 4 stopped; 0 is "set to ready". */
export const STATE = Object.freeze({ READY: 0, MOVING: 1, SLEEPING: 2, PAUSED: 3, STOPPED: 4 });
export const STATE_NAMES = Object.freeze({ 0: 'ready', 1: 'moving', 2: 'idle', 3: 'paused', 4: 'stopped' });
export const FLAGS = Object.freeze({ ERROR: 0x40, WARNING: 0x20, NOT_READY: 0x10 });
/** Joint slots the protocol always carries (xArm 7 has seven; six-axis arms send 0 in the last). */
export const SLOTS = 7;
const u16 = (v, out, at) => { out[at] = (v >> 8) & 0xff; out[at + 1] = v & 0xff; };
/** One request frame. `params` is a Uint8Array (use fp32 / u8 helpers). */
export function encodeRequest(transId, reg, params = new Uint8Array(0)) {
    if (!Number.isInteger(transId) || transId < 0 || transId > 0xffff)
        throw Error('transaction id must be 0..65535');
    if (!Number.isInteger(reg) || reg < 0 || reg > 0xff)
        throw Error('register must be 0..255');
    const out = new Uint8Array(7 + params.length);
    u16(transId, out, 0);
    u16(PROTOCOL, out, 2);
    u16(1 + params.length, out, 4);
    out[6] = reg;
    out.set(params, 7);
    return out;
}
/** Little-endian fp32 params. Refuses non-finite values. */
export function fp32(values) {
    const out = new Uint8Array(values.length * 4), view = new DataView(out.buffer);
    values.forEach((v, i) => {
        if (typeof v !== 'number' || !Number.isFinite(v))
            throw Error('xArm parameters must be finite numbers');
        view.setFloat32(i * 4, v, true);
    });
    return out;
}
export const u8 = values => Uint8Array.from(values.map(v => { if (!Number.isInteger(v) || v < 0 || v > 255)
    throw Error('byte parameter must be 0..255'); return v; }));
/** Read `n` little-endian fp32 values from response params. */
export function readFp32(params, n) {
    if (params.length < n * 4)
        throw Error(`response too short: ${n} floats need ${n * 4} bytes, got ${params.length}`);
    const view = new DataView(params.buffer, params.byteOffset, params.byteLength);
    return Array.from({ length: n }, (_, i) => view.getFloat32(i * 4, true));
}
/**
 * Split whole response frames off a byte buffer. -> { frames: [{ transId, protocol, reg, state, params }], rest }.
 * A frame that declares a length below 2 (register + state) cannot be a response and throws.
 */
export function decodeResponses(buffer) {
    const frames = [];
    let at = 0;
    while (buffer.length - at >= 6) {
        const length = (buffer[at + 4] << 8) | buffer[at + 5];
        if (length < 2)
            throw Error(`xArm response declares length ${length}; not a response frame`);
        if (buffer.length - at < 6 + length)
            break;
        const transId = (buffer[at] << 8) | buffer[at + 1], protocol = (buffer[at + 2] << 8) | buffer[at + 3];
        frames.push({ transId, protocol, reg: buffer[at + 6], state: buffer[at + 7], params: buffer.slice(at + 8, at + 6 + length) });
        at += 6 + length;
    }
    return { frames, rest: buffer.slice(at) };
}
/** The flags of a response state byte, readable. */
export const stateFlags = state => ({ error: !!(state & FLAGS.ERROR), warning: !!(state & FLAGS.WARNING), notReady: !!(state & FLAGS.NOT_READY) });
const DEG = Math.PI / 180;
export const toRad = deg => deg * DEG;
export const toDeg = rad => rad / DEG;
/**
 * The requests for one command record, validated against the channel's declared bounds:
 *   channel.axes            joint count (default 6)
 *   channel.limits.joints   [[minDeg, maxDeg], …] per joint (refused outside; absent = the controller's own limits only)
 *   channel.limits.speed    joint speed cap, °/s (default 30)       channel.limits.lineSpeed  mm/s (default 100)
 * Record shapes (degrees and millimetres at the edge; radians on the wire):
 *   { verb: 'joints', joints: [deg…], speed? }   { verb: 'line', pose: { x, y, z, roll, pitch, yaw }, speed? }
 *   { verb: 'home', speed? }   { verb: 'clear' } (clear error and warning, an explicit act only)
 * -> [{ reg, params, label }]. It refuses a speed above the cap and does not lower it: the person asked for something else.
 */
export function requestsFor(record, channel = {}) {
    const axes = channel.axes ?? 6, limits = channel.limits ?? {};
    const maxSpeed = limits.speed ?? 30, maxLine = limits.lineSpeed ?? 100;
    const speedOf = (v, cap, unit) => {
        const s = v ?? Math.min(cap, unit === '°/s' ? 20 : 50);
        if (typeof s !== 'number' || !Number.isFinite(s) || s <= 0)
            throw Error(`speed must be a positive number (${unit})`);
        if (s > cap)
            throw Error(`speed ${s} ${unit} is above this channel's cap of ${cap} ${unit}; not sent`);
        return s;
    };
    switch (record?.verb) {
        case 'joints': {
            const j = record.joints;
            if (!Array.isArray(j) || j.length !== axes || !j.every(v => typeof v === 'number' && Number.isFinite(v)))
                throw Error(`joints needs ${axes} angles in degrees`);
            (limits.joints ?? []).forEach(([lo, hi], i) => {
                if (j[i] < lo || j[i] > hi)
                    throw Error(`joint ${i + 1}: ${j[i]}° is outside the declared ${lo}..${hi}°; not sent`);
            });
            const speed = speedOf(record.speed, maxSpeed, '°/s');
            const slots = [...j, ...Array(SLOTS - axes).fill(0)].map(toRad);
            return [{ reg: REG.MOVE_JOINT, params: fp32([...slots, toRad(speed), toRad(speed * 5), 0]), label: `joints ${j.map(v => v.toFixed(1)).join(' ')} @ ${speed}°/s` }];
        }
        case 'line': {
            const p = record.pose ?? {};
            const keys = ['x', 'y', 'z', 'roll', 'pitch', 'yaw'];
            if (!keys.every(k => typeof p[k] === 'number' && Number.isFinite(p[k])))
                throw Error('line needs pose { x, y, z (mm), roll, pitch, yaw (°) }');
            const speed = speedOf(record.speed, maxLine, 'mm/s');
            return [{ reg: REG.MOVE_LINE, params: fp32([p.x, p.y, p.z, toRad(p.roll), toRad(p.pitch), toRad(p.yaw), speed, speed * 10, 0]), label: `line to ${keys.map(k => `${k}${p[k]}`).join(' ')} @ ${speed} mm/s` }];
        }
        case 'home': {
            const speed = speedOf(record.speed, maxSpeed, '°/s');
            return [{ reg: REG.MOVE_HOME, params: fp32([toRad(speed), toRad(speed * 5), 0]), label: `home @ ${speed}°/s` }];
        }
        case 'clear':
            return [{ reg: REG.CLEAN_ERR, params: new Uint8Array(0), label: 'clear error' }, { reg: REG.CLEAN_WAR, params: new Uint8Array(0), label: 'clear warning' }];
        default:
            throw Error(`unknown xArm verb ${record?.verb}; use joints, line, home, clear, stop`);
    }
}
/** Arming: enable every servo (8 = all), position mode, state ready. The arm holds its pose; nothing moves. */
export const ARM_REQUESTS = Object.freeze([{ reg: REG.MOTION_EN, params: u8([8, 1]), label: 'motion enable' }, { reg: REG.SET_MODE, params: u8([0]), label: 'position mode' }, { reg: REG.SET_STATE, params: u8([STATE.READY]), label: 'state ready' }]);
/** The safing action: state stop (the controller stops the motion and drops its queue). */
export const STOP_REQUEST = Object.freeze({ reg: REG.SET_STATE, params: u8([STATE.STOPPED]), label: 'state stop' });
