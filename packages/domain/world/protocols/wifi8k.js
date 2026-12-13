/**
 * WIFI_8K / E99-class toy camera drones, reached through an ESP32 that joins the drone's access point and forwards
 * UDP (the `esp32_drone_link` firmware). Two layers, both pure:
 *
 *   control packet (to the drone, UDP 7099)   03 66 R P T Y FLAGS XOR 99      9 bytes, XOR over R P T Y FLAGS
 *     sticks 0..255, 128 = centred; flags: 01 takeoff, 02 land, 04 emergency, 08 flip, 10 headless, 80 calibrate
 *   "DL" serial frame (host <-> ESP32, 921600 baud, little-endian)
 *     'D' 'L' version(1) type(1) seq(u16) len(u16) payload crc16(u16)   CRC-16/CCITT-FALSE over header + payload
 *     host -> ESP32: CONFIG 01 (ssid, password, drone ip, port; NUL-separated), SEND 02 (one control packet), SCAN 03
 *     ESP32 -> host: STATUS 81 (text: BOOT, READY …, SCAN …, SCAN_DONE n), ACK 82, ERROR 83 (text)
 *
 * The aircraft needs a continuous packet stream (25 Hz) to hold a command. `rcAt` is the pure hold / decay rule the
 * driver ticks: sticks decay to neutral when commands stop (deadman), takeoff / land / emergency are momentary.
 */
export const HZ = 25;
export const BAUD = 921600;
export const FLAG = Object.freeze({ TAKEOFF: 0x01, LAND: 0x02, EMERGENCY: 0x04, FLIP: 0x08, HEADLESS: 0x10, CALIBRATE: 0x80 });
export const MSG = Object.freeze({ CONFIG: 0x01, SEND: 0x02, SCAN: 0x03, STATUS: 0x81, ACK: 0x82, ERROR: 0x83 });
export const VERSION = 1, HEADER_SIZE = 8, MAX_PAYLOAD = 2048;
export const NEUTRAL = Object.freeze({ roll: 128, pitch: 128, throttle: 128, yaw: 128 });
/** SSID prefixes these drones advertise (a sanity check on the joined AP, never proof of the protocol). */
export const DRONE_SSIDS = Object.freeze(['WIFI_8K', 'WIFI_CAM', 'WIFI-UAV', 'WIFI_UAV', 'WIFICAM', 'JJRC', 'E99']);
export const looksLikeDrone = ssid => DRONE_SSIDS.some(p => String(ssid).toUpperCase().includes(p));
const stickByte = v => Math.min(255, Math.max(0, Math.round(Number.isFinite(v) ? v : 128)));
/** The 9-byte control packet. */
export function controlPacket(a = {}) {
    let flags = 0;
    for (const [k, bit] of [['takeoff', FLAG.TAKEOFF], ['land', FLAG.LAND], ['emergency', FLAG.EMERGENCY], ['flip', FLAG.FLIP], ['headless', FLAG.HEADLESS], ['calibrate', FLAG.CALIBRATE]])
        if (a[k])
            flags |= bit;
    const c = [stickByte(a.roll ?? 128), stickByte(a.pitch ?? 128), stickByte(a.throttle ?? 128), stickByte(a.yaw ?? 128), flags];
    return Uint8Array.from([0x03, 0x66, ...c, c.reduce((x, b) => x ^ b, 0), 0x99]);
}
/** Normalized sticks (-1..1 each, 0 = centred) to bytes, at most `span` from centre (80 = commandagi's full command). */
export function sticksToBytes(sticks = {}, span = 80) {
    const out = {};
    for (const k of ['roll', 'pitch', 'throttle', 'yaw']) {
        const v = sticks[k] ?? 0;
        if (typeof v !== 'number' || !Number.isFinite(v))
            throw Error(`stick ${k} must be a finite number in -1..1`);
        out[k] = 128 + Math.round(Math.max(-1, Math.min(1, v)) * span);
    }
    return out;
}
export function crc16ccitt(bytes) {
    let crc = 0xffff;
    for (const b of bytes) {
        crc ^= (b & 0xff) << 8;
        for (let i = 0; i < 8; i++)
            crc = crc & 0x8000 ? (crc << 1 ^ 0x1021) & 0xffff : crc << 1 & 0xffff;
    }
    return crc;
}
/** One "DL" frame. */
export function encodeFrame(type, seq, payload = new Uint8Array()) {
    if (payload.length > MAX_PAYLOAD)
        throw Error(`payload too large: ${payload.length}`);
    const out = new Uint8Array(HEADER_SIZE + payload.length + 2);
    out.set([0x44, 0x4c, VERSION, type & 0xff, seq & 0xff, seq >> 8 & 0xff, payload.length & 0xff, payload.length >> 8 & 0xff]);
    out.set(payload, HEADER_SIZE);
    const crc = crc16ccitt(out.subarray(0, HEADER_SIZE + payload.length));
    out[out.length - 2] = crc & 0xff;
    out[out.length - 1] = crc >> 8;
    return out;
}
/**
 * Parse received bytes into CRC-checked frames. -> { frames: [{ type, seq, payload }], rest, dropped }
 * Resyncs on the magic past boot noise. On a bad CRC it skips the magic and rescans (as the firmware does); it never repairs.
 */
export function parseFrames(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const frames = [];
    let i = 0, dropped = 0;
    while (i < b.length) {
        if (b[i] !== 0x44 || (i + 1 < b.length && b[i + 1] !== 0x4c)) {
            i++;
            dropped++;
            continue;
        }
        if (b.length - i < HEADER_SIZE)
            break;
        const len = b[i + 6] | b[i + 7] << 8;
        if (b[i + 2] !== VERSION || len > MAX_PAYLOAD) {
            i += 2;
            dropped += 2;
            continue;
        }
        const end = i + HEADER_SIZE + len + 2;
        if (end > b.length)
            break;
        const crc = b[end - 2] | b[end - 1] << 8;
        if (crc16ccitt(b.subarray(i, end - 2)) !== crc) {
            i += 2;
            dropped += 2;
            continue;
        }
        frames.push({ type: b[i + 3], seq: b[i + 4] | b[i + 5] << 8, payload: b.slice(i + HEADER_SIZE, end - 2) });
        i = end;
    }
    return { frames, rest: b.slice(i), dropped };
}
/** CONFIG payload: ssid, password, drone ip, port as NUL-separated fields (what the firmware's fieldAt splits on). */
export function configPayload({ ssid, password = '', ip = '192.168.1.1', port = 7099 }) {
    if (typeof ssid !== 'string' || !ssid)
        throw Error('the drone access point name (ssid) is required');
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip))
        throw Error(`invalid drone ip ${ip}`);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw Error(`invalid drone port ${port}`);
    for (const f of [ssid, password])
        if (f.includes('\0'))
            throw Error('ssid and password cannot contain NUL');
    return new TextEncoder().encode([ssid, password, ip, String(port)].join('\0'));
}
/** A STATUS text from the link, read. */
export function parseLinkStatus(text) {
    if (text === 'BOOT')
        return { kind: 'boot' };
    let m = /^READY (\S+) -> (\S+):(\d+)$/.exec(text);
    if (m)
        return { kind: 'ready', local: m[1], drone: m[2], port: Number(m[3]) };
    m = /^SCAN_DONE (-?\d+)$/.exec(text);
    if (m)
        return { kind: 'scan-done', count: Number(m[1]) };
    if (text.startsWith('SCAN ')) {
        const [ssid, rssi, enc] = text.slice(5).split('\t');
        return { kind: 'scan', ssid, rssi: Number(rssi), open: Number(enc) === 0 };
    }
    return { kind: 'other', text };
}
export const PULSE_MS = Object.freeze({ takeoff: 700, land: 700, emergency: 400 });
/**
 * The control packet fields to send at `now` for an rc state:
 *   { sticks: {roll,pitch,throttle,yaw} bytes, sticksUntil, pulse?: { verb, until }, stopped?: boolean }
 * Sticks hold until `sticksUntil` (the deadman), then centre. A pulse (takeoff / land / emergency) sets its flag
 * until it expires and then clears; it never latches. After an emergency (`stopped`) throttle stays at 0 with the
 * other sticks centred until a principal arms the session again.
 */
export function rcAt(state, now) {
    const pulse = state.pulse && now < state.pulse.until ? state.pulse.verb : null;
    if (state.stopped || pulse === 'emergency')
        return { ...NEUTRAL, throttle: 0, emergency: pulse === 'emergency' };
    const sticks = state.sticks && now < (state.sticksUntil ?? 0) ? state.sticks : NEUTRAL;
    return { ...(pulse ? NEUTRAL : sticks), takeoff: pulse === 'takeoff', land: pulse === 'land' };
}
