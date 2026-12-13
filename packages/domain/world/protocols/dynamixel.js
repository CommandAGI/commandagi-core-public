/**
 * Dynamixel Protocol 2.0 (X-series: XL330 / XL430 in Koch v1.1, WidowX): pure framing, CRC, byte stuffing and
 * status parsing, after the ROBOTIS e-Manual "Protocol 2.0".
 *
 *   instruction  FF FF FD 00 ID LEN_L LEN_H INST PARAMS… CRC_L CRC_H
 *   status       FF FF FD 00 ID LEN_L LEN_H 55   ERR PARAMS… CRC_L CRC_H
 *   LEN = stuffed (INST + PARAMS) + 2; CRC-16 (poly 0x8005, init 0, MSB first) over everything before the CRC.
 *   Stuffing: every FF FF FD inside INST+PARAMS gets one extra FD, so a payload can never fake a header.
 *
 * X-series control table (RAM): TORQUE_ENABLE 64 (1), PROFILE_VELOCITY 112 (4), GOAL_POSITION 116 (4),
 * PRESENT_POSITION 132 (4, signed). Positions are 0..4095 per turn (centre 2048).
 */
export const INST = Object.freeze({ PING: 0x01, READ: 0x02, WRITE: 0x03, SYNC_READ: 0x82, SYNC_WRITE: 0x83, STATUS: 0x55 });
export const ADDR = Object.freeze({ TORQUE_ENABLE: 64, PROFILE_VELOCITY: 112, GOAL_POSITION: 116, PRESENT_POSITION: 132 });
export const BROADCAST = 0xfe;
export const HEADER = Object.freeze([0xff, 0xff, 0xfd, 0x00]);
/** Status error numbers (bits 0..6); bit 7 is the hardware-alert flag. */
export const ERRORS = Object.freeze({ 1: 'result fail', 2: 'instruction error', 3: 'crc error', 4: 'data range error', 5: 'data length error', 6: 'data limit error', 7: 'access error' });
const byte = v => { if (!Number.isInteger(v) || v < 0 || v > 255)
    throw Error(`dynamixel: not a byte: ${v}`); return v; };
/** CRC-16/BUYPASS as Dynamixel uses it. */
export function crc16(bytes) {
    let crc = 0;
    for (const b of bytes) {
        crc ^= (b & 0xff) << 8;
        for (let i = 0; i < 8; i++)
            crc = crc & 0x8000 ? (crc << 1 ^ 0x8005) & 0xffff : crc << 1 & 0xffff;
    }
    return crc;
}
/** Insert FD after every FF FF FD in the INST+PARAMS region. */
export function stuff(payload) {
    const out = [];
    for (let i = 0; i < payload.length; i++) {
        out.push(payload[i]);
        if (i >= 2 && payload[i] === 0xfd && payload[i - 1] === 0xff && payload[i - 2] === 0xff)
            out.push(0xfd);
    }
    return out;
}
/** Remove the FD stuffed after every FF FF FD. */
export function unstuff(payload) {
    const out = [];
    for (let i = 0; i < payload.length; i++) {
        out.push(payload[i]);
        if (i >= 2 && payload[i] === 0xfd && payload[i - 1] === 0xff && payload[i - 2] === 0xff && payload[i + 1] === 0xfd)
            i++;
    }
    return out;
}
/** One packet for `id` with [INST, ...params] (unstuffed). */
export function packet(id, instAndParams) {
    const body = stuff(instAndParams.map(byte));
    const len = body.length + 2;
    const head = [...HEADER, byte(id), len & 0xff, len >> 8 & 0xff, ...body];
    const crc = crc16(head);
    return Uint8Array.from([...head, crc & 0xff, crc >> 8]);
}
export const le16 = v => [v & 0xff, v >> 8 & 0xff];
export function le32(v) {
    if (!Number.isInteger(v) || v < -2147483648 || v > 4294967295)
        throw Error(`dynamixel: not a 32-bit value: ${v}`);
    const u = v >>> 0;
    return [u & 0xff, u >>> 8 & 0xff, u >>> 16 & 0xff, u >>> 24 & 0xff];
}
/** A signed little-endian 32-bit value (present position is signed). */
export const int32 = (p, at = 0) => (p[at] | p[at + 1] << 8 | p[at + 2] << 16 | p[at + 3] << 24) | 0;
export const ping = id => packet(id, [INST.PING]);
export const read = (id, addr, length) => packet(id, [INST.READ, ...le16(addr), ...le16(length)]);
export const write = (id, addr, data) => packet(id, [INST.WRITE, ...le16(addr), ...data]);
export const torque = (id, on) => write(id, ADDR.TORQUE_ENABLE, [on ? 1 : 0]);
export const profileVelocity = (id, v) => write(id, ADDR.PROFILE_VELOCITY, le32(v));
export const readPosition = id => read(id, ADDR.PRESENT_POSITION, 4);
/** SYNC_WRITE one register block to many servos (broadcast; no status replies). */
export function syncWrite(addr, length, entries) {
    const params = [...le16(addr), ...le16(length)];
    for (const { id, data } of entries) {
        if (data.length !== length)
            throw Error(`dynamixel: sync write for id ${id} carries ${data.length} bytes, not ${length}`);
        params.push(id, ...data);
    }
    return packet(BROADCAST, [INST.SYNC_WRITE, ...params]);
}
export const syncGoals = goals => syncWrite(ADDR.GOAL_POSITION, 4, goals.map(g => ({ id: g.id, data: le32(g.position) })));
/** SYNC_READ one block from many servos: each answers with its own status packet, in id order. */
export const syncRead = (addr, length, ids) => packet(BROADCAST, [INST.SYNC_READ, ...le16(addr), ...le16(length), ...ids]);
/** A status error byte in words ('' when clear). */
export function errorText(err) {
    const parts = [];
    if (err & 0x7f)
        parts.push(ERRORS[err & 0x7f] ?? `error ${err & 0x7f}`);
    if (err & 0x80)
        parts.push('hardware alert');
    return parts.join(', ');
}
/**
 * Scan received bytes for status packets. -> { packets: [{ id, error, params }], rest, dropped }
 * Checks the CRC and unstuffs. Skips instruction packets (an adapter's echo). An incomplete tail is `rest`.
 */
export function parseStatus(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const packets = [];
    let i = 0, dropped = 0, skipped = 0;
    const header = k => b[k] === 0xff && b[k + 1] === 0xff && b[k + 2] === 0xfd && b[k + 3] === 0x00;
    while (i < b.length) {
        if (b.length - i < 4) {
            // keep a tail that could still become a header
            const tail = b.subarray(i);
            if (HEADER.slice(0, tail.length).every((x, k) => tail[k] === x))
                break;
            i++;
            dropped++;
            continue;
        }
        if (!header(i)) {
            i++;
            dropped++;
            continue;
        }
        if (b.length - i < 7)
            break;
        const len = b[i + 5] | b[i + 6] << 8, end = i + 7 + len;
        if (len < 3 || len > 1024) {
            i += 4;
            dropped += 4;
            continue;
        }
        if (end > b.length)
            break;
        const crc = b[end - 2] | b[end - 1] << 8;
        if (crc16(b.subarray(i, end - 2)) !== crc) {
            i += 4;
            dropped += 4;
            continue;
        }
        const body = unstuff([...b.subarray(i + 7, end - 2)]);
        if (body[0] === INST.STATUS && body.length >= 2)
            packets.push({ id: b[i + 4], error: body[1], params: body.slice(2) });
        else
            skipped++;
        i = end;
    }
    return { packets, rest: b.slice(i), dropped, skipped };
}
