/**
 * Feetech STS / SCS serial servo bus (STS3215 in the SO-100 / SO-101 arms): pure framing, checksum and status parsing.
 * Same packet shape as Dynamixel Protocol 1.0.
 *
 *   instruction  FF FF ID LEN INST PARAMS… CHK      LEN = params + 2
 *   status       FF FF ID LEN ERR  PARAMS… CHK      CHK = ~(ID + LEN + INST|ERR + Σparams) & 0xFF
 *
 * Registers (STS / SMS memory table): TORQUE_ENABLE 40 (1 byte), GOAL_POSITION 42 (2), GOAL_SPEED 46 (2),
 * PRESENT_POSITION 56 (2). STS/SMS words are little-endian; the older SCS series is big-endian (`order: 'be'`).
 * Positions are 0..4095 per turn (centre 2048); bit 15 of a position word is its sign (multi-turn modes).
 * Default bus speed 1 000 000 baud.
 *
 * Position offset (homing offset, `Ofs`): OFFSET 31 (2 bytes, EEPROM), sign-magnitude with the sign in bit 11
 * (−2047..2047). The servo reports and takes positions as (actual − offset) mod 4096, so an offset moves where its
 * 4095 → 0 seam is. An EEPROM write needs LOCK 55 set to 0 first and back to 1 after, else it does not last a power
 * cycle. Sources: Feetech's SCServo SDK, SMS_STS.h (SMS_STS_OFS_L 31, SMS_STS_OFS_H 32, SMS_STS_LOCK 55); LeRobot
 * lerobot/motors/feetech/tables.py (STS_SMS_SERIES_CONTROL_TABLE "Homing_Offset": (31, 2), "Lock": (55, 1);
 * STS_SMS_SERIES_ENCODINGS_TABLE "Homing_Offset": 11) and feetech.py (Present_Position = Actual_Position −
 * Homing_Offset; homing offset = actual − 2047 to put the middle at the half turn; Lock 0 with torque off).
 */
export const INST = Object.freeze({ PING: 0x01, READ: 0x02, WRITE: 0x03, SYNC_WRITE: 0x83 });
export const REG = Object.freeze({ OFFSET: 31, TORQUE_ENABLE: 40, GOAL_POSITION: 42, GOAL_SPEED: 46, PRESENT_POSITION: 56, LOCK: 55 });
/** The largest offset magnitude: 11 bits, the sign in bit 11. */
export const MAX_OFFSET = 2047;
export const BROADCAST = 0xfe;
export const BAUD = 1000000;
/** The error byte of a status packet, per bit (STS3215 manual). */
export const ERROR_BITS = Object.freeze(['input voltage', 'angle sensor', 'overheat', 'overcurrent', 'bit4', 'overload', 'bit6', 'bit7']);
const byte = v => { if (!Number.isInteger(v) || v < 0 || v > 255)
    throw Error(`feetech: not a byte: ${v}`); return v; };
export const checksum = bytes => ~bytes.reduce((s, b) => s + b, 0) & 0xff;
/** One instruction packet. */
export function packet(id, inst, params = []) {
    const body = [byte(id), byte(params.length + 2), byte(inst), ...params.map(byte)];
    return Uint8Array.from([0xff, 0xff, ...body, checksum(body)]);
}
/** A 16-bit register word in the servo's byte order. Negative values use bit 15 as the sign. */
export function word(v, order = 'le') {
    if (!Number.isInteger(v) || v < -32767 || v > 65535)
        throw Error(`feetech: not a 16-bit word: ${v}`);
    const u = v < 0 ? (-v | 0x8000) : v;
    return order === 'be' ? [u >> 8 & 0xff, u & 0xff] : [u & 0xff, u >> 8 & 0xff];
}
/** Decode a position word (sign-magnitude, bit 15). */
export function position(lo, hi, order = 'le') {
    const u = order === 'be' ? lo << 8 | hi : hi << 8 | lo;
    return u & 0x8000 ? -(u & 0x7fff) : u;
}
/** An offset word: sign-magnitude, the sign in bit 11 (not bit 15, as a position's). */
export function offsetWord(steps, order = 'le') {
    if (!Number.isInteger(steps) || Math.abs(steps) > MAX_OFFSET)
        throw Error(`feetech: an offset is an integer in −${MAX_OFFSET}..${MAX_OFFSET}, not ${steps}`);
    const u = steps < 0 ? (-steps | 0x800) : steps;
    return order === 'be' ? [u >> 8 & 0xff, u & 0xff] : [u & 0xff, u >> 8 & 0xff];
}
/** Decode an offset word (sign in bit 11). */
export function offsetOf(lo, hi, order = 'le') {
    const u = order === 'be' ? lo << 8 | hi : hi << 8 | lo;
    return u & 0x800 ? -(u & 0x7ff) : u & 0x7ff;
}
export const ping = id => packet(id, INST.PING);
export const read = (id, addr, length) => packet(id, INST.READ, [addr, length]);
export const write = (id, addr, data) => packet(id, INST.WRITE, [addr, ...data]);
export const torque = (id, on) => write(id, REG.TORQUE_ENABLE, [on ? 1 : 0]);
export const goalSpeed = (id, speed, order = 'le') => write(id, REG.GOAL_SPEED, word(speed, order));
export const readPosition = id => read(id, REG.PRESENT_POSITION, 2);
export const readOffset = id => read(id, REG.OFFSET, 2);
export const lock = (id, on) => write(id, REG.LOCK, [on ? 1 : 0]);
/** The three writes of an offset, in order: unlock the EEPROM, the offset, lock it again. Torque must be off. */
export const offsetWrites = (id, steps, order = 'le') => [lock(id, false), write(id, REG.OFFSET, offsetWord(steps, order)), lock(id, true)];
/** SYNC_WRITE one register block to many servos in one packet (broadcast; servos do not reply). */
export function syncWrite(addr, length, entries) {
    const params = [addr, length];
    for (const { id, data } of entries) {
        if (data.length !== length)
            throw Error(`feetech: sync write for id ${id} carries ${data.length} bytes, not ${length}`);
        params.push(id, ...data);
    }
    return packet(BROADCAST, INST.SYNC_WRITE, params);
}
/** Goal positions for [{ id, position }] in one SYNC_WRITE. */
export const syncGoals = (goals, order = 'le') => syncWrite(REG.GOAL_POSITION, 2, goals.map(g => ({ id: g.id, data: word(g.position, order) })));
/** Names of the bits set in a status error byte. */
export const errorNames = err => ERROR_BITS.filter((_, i) => err & 1 << i);
/**
 * Scan received bytes for status packets. -> { packets: [{ id, error, params }], rest, dropped }
 * `rest` holds an incomplete tail to prepend to the next chunk. The scanner drops (and counts) bytes that do not form
 * a packet with a valid checksum, and never repairs them. `echo`: the instruction just sent, which the scanner skips if
 * the adapter echoes it (half-duplex boards on one wire): an echoed READ has a valid checksum and the same length as its
 * answer.
 */
export function parseStatus(bytes, { echo } = {}) {
    const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    const packets = [];
    let i = 0, dropped = 0;
    while (i < b.length) {
        if (b[i] !== 0xff || (i + 1 < b.length && b[i + 1] !== 0xff)) {
            i++;
            dropped++;
            continue;
        }
        if (b.length - i < 4)
            break;
        if (b[i + 2] === 0xff) {
            i++;
            dropped++;
            continue;
        } // FF FF FF: resync one byte on
        const len = b[i + 3], end = i + 4 + len;
        if (len < 2) {
            i += 2;
            dropped += 2;
            continue;
        }
        if (end > b.length)
            break;
        if (echo && end - i === echo.length && echo.every((x, k) => b[i + k] === x)) {
            i = end;
            continue;
        }
        const body = b.subarray(i + 2, end - 1);
        if (checksum([...body]) !== b[end - 1]) {
            i += 2;
            dropped += 2;
            continue;
        }
        packets.push({ id: b[i + 2], error: b[i + 4], params: [...b.subarray(i + 5, end - 1)] });
        i = end;
    }
    return { packets, rest: b.slice(i), dropped };
}
