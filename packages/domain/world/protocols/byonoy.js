/**
 * The Byonoy Absorbance 96 (Automate) reader's USB HID reports, as PyLabRobot's driver speaks them: pylabrobot/byonoy/
 * driver.py and absorbance_96.py at PyLabRobot commit 182f92eab9f81b1f50c43b833420642bf8b0fb02
 * (https://github.com/PyLabRobot/pylabrobot/tree/182f92eab9f81b1f50c43b833420642bf8b0fb02/pylabrobot/byonoy), which
 * names Byonoy's own sources for its layouts (byonoy_device_library: byonoyusbhid.h, hid-reports abs96status.cpp). Pure:
 * the device file is packages/runtime/local-host/drivers/byonoy-hid.mjs.
 *
 * - USB vendor 0x16D0, product 0x1199 (the A96 Automate).
 * - A report is 64 bytes, little-endian: the report id (u16), its payload, zeros to byte 62, then two bytes of routing
 *   (`_assemble_command`). A request the device answers carries 0x80 0x40; a measurement trigger and the LED bar carry
 *   0x00 0x40 (the PC tag: the firmware drops an LED write that arrives untagged, driver.py says); the rest
 *   0x00 0x00. An answer starts with the id of the report it answers.
 * - A measurement (`_run_abs_measurement`): the supported-reports request (0x0010) and a read of data field 7 (0x0200),
 *   both unanswered there, then the trigger (0x0320: signal nm i16, reference nm i16, is-reference u8, 0 u8). The device
 *   answers in result chunks (0x0500), one row of 12 wells each, until every seq of seq_len has come. The status
 *   (0x0300) read after it says whether the firmware raised an error. An abort (0x0060) names the trigger's report id;
 *   "the firmware stops emitting result chunks but sends no closing notification".
 */
export const VENDOR = 0x16d0;
export const PRODUCT_ABS96 = 0x1199;
export const SIZE = 64;
export const REPORT = Object.freeze({
    SUPPORTED_REPORTS: 0x0010, ACK: 0x0020, API_VERSION: 0x0050, ABORT: 0x0060, VERSIONS: 0x0080,
    DATA_READ: 0x0200, DATA_WRITE: 0x0210, STATUS: 0x0300, ENVIRONMENT: 0x0310, ABS_TRIGGER: 0x0320, ABS_WAVELENGTHS: 0x0330, ABS_RESULT: 0x0500
});
export const ROUTING = Object.freeze({ REQUEST: [0x80, 0x40], PC: [0x00, 0x40], UNTAGGED: [0x00, 0x00] });
/** device_data_field_id (byonoyusbhid.h, as driver.py quotes it). */
export const FIELD = Object.freeze({ DEVICE_ID: 0, DEVICE_NAME: 1, MANUFACTURER: 2, SERIAL_NO: 3, FIRMWARE_VERSION: 4, REF_NUMBER: 8 });
/** The reference wavelength PyLabRobot's setup reads (`initialize_measurements`: signal 660 nm, reference 0, is_reference). */
export const REFERENCE_NM = 660;
/** Abs96 firmware error codes (hid-reports abs96status.cpp, as driver.py's Abs96StatusError). */
export const ABS96_ERRORS = Object.freeze({ 0: 'NO_ERROR', 1: 'ERROR_CALIB', 2: 'ERROR_AMBIENT', 3: 'ERROR_USB', 4: 'ERROR_HARDWARE', 5: 'ERROR_TEMPERATURE', 6: 'ERROR_NO_MEASUREMENTUNIT', 10: 'ERROR_NO_ACK' });
export const describeError = code => ABS96_ERRORS[code] ?? `errorCode=0x${code.toString(16).padStart(2, '0')}`;
/** status_in_t slot_status → the SDK's slot state (driver.py request_status: "The HID slot_status codes differ"). */
const SLOT = { 0: 'empty', 1: 'occupied', 2: 'undetermined' };
/** One 64-byte report: id, payload, zeros to byte 62, routing (driver.py `_assemble_command`). */
export function packet(reportId, payload = [], routing = ROUTING.UNTAGGED) {
    const out = new Uint8Array(SIZE);
    if (payload.length > SIZE - 4)
        throw Error(`a report payload is at most ${SIZE - 4} bytes (got ${payload.length})`);
    new DataView(out.buffer).setUint16(0, reportId, true);
    out.set(payload, 2);
    out.set(routing, SIZE - 2);
    return out;
}
const view = bytes => new DataView(Uint8Array.from(bytes).buffer);
/** The report id an answer starts with. */
export const reportOf = bytes => bytes.length >= 2 ? view(bytes).getUint16(0, true) : null;
/** REP_STATUS_IN (0x0300). */
export function parseStatus(bytes) {
    const d = view(bytes);
    return { initialized: d.getUint8(2) !== 0, slot: SLOT[d.getUint8(3)] ?? 'unknown', errorCode: d.getUint8(4), uptimeS: d.getUint32(5, true), measuring: d.getUint8(9) !== 0, booted: d.getUint8(10) !== 0 };
}
/** REP_ENVIRONMENT_IN (0x0310): temperature in 1/100 °C, humidity in 1/1000, acceleration in LSB at 16384 per g. */
export function parseEnvironment(bytes) {
    const d = view(bytes), g = i => d.getInt16(i, true) / 16384;
    return { celsius: d.getInt16(2, true) / 100, humidity: d.getInt16(4, true) / 1000, accelerationG: [g(6), g(8), g(10)] };
}
/** REP_VERSIONS_IN (0x0080): six u32. */
export function parseVersions(bytes) {
    const d = view(bytes), u = i => d.getUint32(2 + 4 * i, true);
    return { system: u(0), stm: u(1), stmDev: u(2), esp: u(3), espDev: u(4), stmBootloader: u(5) };
}
/** The payload of a data-field read (0x0200): the field index u16, 0, then zeros (driver.py `_read_data_field`). */
export function dataFieldRead(index) {
    const p = new Uint8Array(60);
    new DataView(p.buffer).setUint16(0, index, true);
    return p;
}
/** A data field's answer: index, flags (type in the low nibble: 1 integer, 2 string, 3 boolean, 4 float; 0x10 more data), value. */
export function parseDataField(bytes) {
    const d = view(bytes), index = d.getUint16(2, true), flags = d.getUint8(4), type = flags & 0x0f, raw = Uint8Array.from(bytes).slice(5, 57);
    const value = type === 2 ? new TextDecoder().decode(raw.slice(0, raw.indexOf(0) < 0 ? raw.length : raw.indexOf(0)))
        : type === 1 ? new DataView(raw.buffer).getUint32(0, true)
            : type === 4 ? new DataView(raw.buffer).getFloat32(0, true)
                : type === 3 ? raw[0] !== 0 : raw;
    return { index, flags, type, more: (flags & 0x10) !== 0, value };
}
/** A write acknowledgement (0x0020): the report it acknowledges and its code (0: taken). */
export function parseAck(bytes) {
    const d = view(bytes);
    return { report: d.getUint16(2, true), code: d.getUint16(4, true) };
}
/** REP_ABS_WAVELENGTHS (0x0330): up to 30 i16, zero is padding. */
export function parseWavelengths(bytes) {
    const d = view(bytes), out = [];
    for (let i = 0; i < 30; i++) {
        const w = d.getInt16(2 + 2 * i, true);
        if (w !== 0)
            out.push(w);
    }
    return out;
}
/** The trigger's payload (0x0320): signal nm, reference nm, whether this is the reference reading. */
export function trigger({ signalNm, referenceNm = 0, reference = false }) {
    for (const [k, v] of [['signal', signalNm], ['reference', referenceNm]])
        if (!Number.isInteger(v) || v < -32768 || v > 32767)
            throw Object.assign(Error(`the ${k} wavelength is a whole number of nm (got ${v})`), { status: 422 });
    const p = new Uint8Array(6), d = new DataView(p.buffer);
    d.setInt16(0, signalNm, true);
    d.setInt16(2, referenceNm, true);
    p[4] = reference ? 1 : 0;
    return p;
}
/** The abort's payload (0x0060): the report id of the measurement in flight. */
export function abort(reportId) {
    const p = new Uint8Array(60);
    new DataView(p.buffer).setUint16(0, reportId, true);
    return p;
}
/** A result chunk (0x0500): seq, seq_len, signal and reference nm, duration ms, 12 f32 (one row), flags, progress. */
export function parseResultChunk(bytes) {
    const d = view(bytes);
    return {
        seq: d.getUint8(2), seqLen: d.getUint8(3), signalNm: d.getInt16(4, true), referenceNm: d.getInt16(6, true), durationMs: d.getUint32(8, true),
        row: Array.from({ length: 12 }, (_, i) => d.getFloat32(12 + 4 * i, true)), flags: d.getUint8(60), progress: d.getUint8(61)
    };
}
/**
 * The chunks of one measurement, gathered by seq as absorbance_96.py does: → { done, rows (8 × 12 once done), flags }.
 * A seq_len of 0, a seq_len that changes, or a seq outside it is the firmware breaking its own layout: thrown.
 */
export function gather() {
    let rows = null, flags = null;
    return {
        add(chunk) {
            if (chunk.seqLen === 0)
                throw Error('the reader sent a chunk with seq_len 0');
            if (!rows) {
                rows = new Array(chunk.seqLen).fill(null);
                flags = new Array(chunk.seqLen).fill(null);
            }
            else if (chunk.seqLen !== rows.length)
                throw Error(`the reader changed seq_len mid-stream: ${rows.length} → ${chunk.seqLen}`);
            if (chunk.seq >= rows.length)
                throw Error(`the reader sent seq ${chunk.seq} of ${rows.length}`);
            rows[chunk.seq] = chunk.row;
            flags[chunk.seq] = chunk.flags;
            return rows.every(r => r !== null);
        },
        get done() { return !!rows && rows.every(r => r !== null); },
        get rows() { return rows ? rows.map(r => r && [...r]) : null; },
        get flags() { return flags ? [...flags] : null; }
    };
}
