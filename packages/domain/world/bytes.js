/**
 * The `bytes` stream medium (docs/worlds-and-runs.md "stream media"): one plain file, data.bin, that only grows while
 * the stream is open, read by the encoding its stream.json declares. Exactly three encodings:
 *
 *   { type: 'frames', dtype: 'f64' | 'f32' | 'i32' | 'u16' | 'u8', fields: ['t', …], endian: 'little' }
 *       fixed-size little-endian frames; the first field is always t, seconds since the stream started (physics
 *       state, joint arrays at kHz, IMU, force/torque, fixed-size scans, spectra);
 *       It may say what its values are: `shape` ([rows, cols]: the values after t are a grid, row by row, as a
 *       tactile skin's taxels are; their product is the count of values) and `unit` (every value's unit, "kPa");
 *   { type: 'raw' }
 *       an opaque byte capture with no timing inside (a serial port's raw traffic, a vendor protocol not yet parsed);
 *   { type: 'splats', count, endian: 'little' }
 *       a set of `count` Gaussian splats a frame: t (f64, seconds since the stream started), then `count` 32-byte
 *       records in the .splat layout (geo-core splats.ts: position and scale 3 × f32, RGBA 4 × u8, rotation 4 × u8).
 *       A scene's splats over time (sim-splats.js: a simulation's renderer writes them, one frame per recorded step).
 *
 * Pure: no DOM, no files. The reader reports a partial last frame (a file caught mid-write) and never guesses it.
 */
export const DTYPES = Object.freeze({ f64: 8, f32: 4, i32: 4, u16: 2, u8: 1 });
const FIELD = /^[A-Za-z_][A-Za-z0-9_.:-]{0,63}$/;
export function validateEncoding(enc) {
    if (!enc || typeof enc !== 'object' || Array.isArray(enc))
        throw Error('a bytes stream declares its encoding: { type: "frames", … } or { type: "raw" }');
    if (enc.type === 'raw') {
        if (Object.keys(enc).some(k => k !== 'type'))
            throw Error('a raw encoding has nothing but its type: its timing lives in a records stream');
        return enc;
    }
    if (enc.type === 'splats') {
        if (!(Number.isInteger(enc.count) && enc.count >= 1 && enc.count <= 1 << 20) || enc.endian !== 'little' || Object.keys(enc).some(k => !['type', 'count', 'endian'].includes(k)))
            throw Error('a splats encoding is { type: "splats", count: <splats a frame, 1 to 1048576>, endian: "little" }');
        return enc;
    }
    if (enc.type !== 'frames')
        throw Error(`unknown bytes encoding ${enc.type}: frames, splats or raw`);
    if (!(enc.dtype in DTYPES))
        throw Error(`frames dtype must be one of ${Object.keys(DTYPES).join(', ')}`);
    if (enc.endian !== 'little')
        throw Error('frames are little-endian (endian: "little")');
    if (!Array.isArray(enc.fields) || enc.fields.length < 2 || enc.fields[0] !== 't' || !enc.fields.every(f => typeof f === 'string' && FIELD.test(f)) || new Set(enc.fields).size !== enc.fields.length)
        throw Error('frames fields are distinct names, the first always "t" (seconds since the stream started), then at least one value');
    if (enc.shape !== undefined && !(Array.isArray(enc.shape) && enc.shape.length && enc.shape.every(n => Number.isInteger(n) && n > 0) && enc.shape.reduce((a, b) => a * b, 1) === enc.fields.length - 1))
        throw Error('frames shape is whole sizes whose product is the count of values after t');
    if (enc.unit !== undefined && !(typeof enc.unit === 'string' && enc.unit.length && enc.unit.length <= 16))
        throw Error('frames unit is the values\' unit, a short name (kPa)');
    // What never moves, recorded once: each still thing's pose (metres, [x, y, z, qx, qy, qz, qw]), never a column of a
    // frame (a simulation's fixed bodies, world/sim.js simLayout).
    if (enc.fixed !== undefined && !(enc.fixed && typeof enc.fixed === 'object' && !Array.isArray(enc.fixed) && Object.values(enc.fixed).every(p => Array.isArray(p) && p.length === 7 && p.every(Number.isFinite))))
        throw Error('frames fixed is each still body\'s pose by its id, [x, y, z, qx, qy, qz, qw] (finite numbers)');
    // An integer t cannot say "seconds" with any precision; frames with integer dtypes still carry t, in whole units.
    return enc;
}
/** Bytes per frame (frames, splats) or 1 (raw). */
export const frameBytes = enc => enc.type === 'raw' ? 1 : enc.type === 'splats' ? 8 + SPLAT_RECORD * enc.count : DTYPES[enc.dtype] * enc.fields.length;
/** A splat's record in the .splat layout (geo-core splats.ts). */
export const SPLAT_RECORD = 32;
const view = (dv, dtype) => ({
    f64: [(o) => dv.getFloat64(o, true), (o, v) => dv.setFloat64(o, v, true)],
    f32: [(o) => dv.getFloat32(o, true), (o, v) => dv.setFloat32(o, v, true)],
    i32: [(o) => dv.getInt32(o, true), (o, v) => dv.setInt32(o, v, true)],
    u16: [(o) => dv.getUint16(o, true), (o, v) => dv.setUint16(o, v, true)],
    u8: [(o) => dv.getUint8(o), (o, v) => dv.setUint8(o, v)]
})[dtype];
const RANGE = { i32: [-2147483648, 2147483647], u16: [0, 65535], u8: [0, 255] };
/**
 * Encode frames: each a list in field order or an object keyed by field. Every value must be finite and fit the
 * dtype (integers for integer dtypes), except NaN in a float field other than t (a value not known); t must not go
 * backwards. The encoder never clamps or rounds silently.
 */
export function encodeFrames(enc, frames, { after = -Infinity } = {}) {
    validateEncoding(enc);
    if (enc.type === 'splats')
        return encodeSplatFrames(enc, frames, { after });
    if (enc.type !== 'frames')
        throw Error('raw captures are appended as bytes, not frames');
    const size = DTYPES[enc.dtype], n = enc.fields.length, out = new Uint8Array(frames.length * size * n), dv = new DataView(out.buffer);
    const [, set] = view(dv, enc.dtype), range = RANGE[enc.dtype];
    let last = after;
    frames.forEach((f, i) => {
        const row = Array.isArray(f) ? f : enc.fields.map(k => f?.[k]);
        if (row.length !== n)
            throw Error(`frame ${i + 1}: ${row.length} values for ${n} fields`);
        row.forEach((v, j) => {
            // NaN in a float field (never t) is a value not known yet (a forecast before the first step). Keep it as
            // NaN; never make it a zero. Refuse an infinity, or NaN anywhere else.
            if (!Number.isFinite(v) && !(Number.isNaN(v) && j > 0 && !range))
                throw Error(`frame ${i + 1}: ${enc.fields[j]} is not a finite number`);
            // f32 keeps 7 significant digits (the declared rounding); a value past its range would be an infinity.
            if (enc.dtype === 'f32' && Number.isFinite(v) && !Number.isFinite(Math.fround(v)))
                throw Error(`frame ${i + 1}: ${enc.fields[j]} ${v} does not fit f32`);
            if (range && (!Number.isInteger(v) || v < range[0] || v > range[1]))
                throw Error(`frame ${i + 1}: ${enc.fields[j]} ${v} does not fit ${enc.dtype}`);
            set((i * n + j) * size, v);
        });
        if (row[0] < last)
            throw Error(`frame ${i + 1}: t ${row[0]} goes backwards (after ${last})`);
        last = row[0];
    });
    return out;
}
/**
 * Decode data.bin. frames -> { fields, frames: [[t, …]], partial: trailing bytes that are not a whole frame,
 * problems: [{ frame, message }] } (the decoder reports t going backwards and keeps the frame as written).
 * raw -> { bytes: length, partial: 0 }.
 */
export function decodeFrames(enc, bytes) {
    validateEncoding(enc);
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (enc.type === 'raw')
        return { fields: [], frames: [], bytes: u8.length, partial: 0, problems: [] };
    if (enc.type === 'splats')
        return decodeSplatFrames(enc, u8);
    const size = DTYPES[enc.dtype], n = enc.fields.length, per = size * n, count = Math.floor(u8.length / per);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), [get] = view(dv, enc.dtype);
    const frames = [], problems = [];
    let last = -Infinity;
    for (let i = 0; i < count; i++) {
        const row = [];
        for (let j = 0; j < n; j++)
            row.push(get((i * n + j) * size));
        if (row[0] < last)
            problems.push({ frame: i + 1, message: `t ${row[0]} goes backwards (after ${last})` });
        last = Math.max(last, row[0]);
        frames.push(row);
    }
    const partial = u8.length - count * per;
    if (partial)
        problems.push({ frame: count + 1, message: `${partial} trailing byte${partial === 1 ? '' : 's'}: not a whole frame (still being written?)` });
    return { fields: [...enc.fields], frames, bytes: u8.length, partial, problems };
}
/**
 * Encode splat frames: each `{ t, splats }`, `splats` the frame's `count` records (count × 32 bytes, the .splat
 * layout). t must be finite and never go backwards.
 */
function encodeSplatFrames(enc, frames, { after = -Infinity } = {}) {
    const per = frameBytes(enc), out = new Uint8Array(frames.length * per), dv = new DataView(out.buffer);
    let last = after;
    frames.forEach((f, i) => {
        if (!Number.isFinite(f?.t) || f.t < last)
            throw Error(`frame ${i + 1}: t ${f?.t} is not a time after ${last}`);
        if (!(f.splats instanceof Uint8Array) || f.splats.byteLength !== per - 8)
            throw Error(`frame ${i + 1}: ${enc.count} splats are ${per - 8} bytes, not ${f.splats?.byteLength}`);
        dv.setFloat64(i * per, f.t, true);
        out.set(f.splats, i * per + 8);
        last = f.t;
    });
    return out;
}
/** Decode a splats stream: frames [[t]] for any reader of times, and `splats`, each frame's records (views, not copies). */
function decodeSplatFrames(enc, u8) {
    const per = frameBytes(enc), count = Math.floor(u8.length / per), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const frames = [], splats = [], problems = [];
    let last = -Infinity;
    for (let i = 0; i < count; i++) {
        const t = dv.getFloat64(i * per, true);
        if (t < last)
            problems.push({ frame: i + 1, message: `t ${t} goes backwards (after ${last})` });
        last = Math.max(last, t);
        frames.push([t]);
        splats.push(u8.subarray(i * per + 8, (i + 1) * per));
    }
    const partial = u8.length - count * per;
    if (partial)
        problems.push({ frame: count + 1, message: `${partial} trailing byte${partial === 1 ? '' : 's'}: not a whole frame (still being written?)` });
    return { fields: ['t'], frames, splats, bytes: u8.length, partial, problems };
}
/** The last frame at or before t seconds (stream time), as { t, values: { field: v } }, or null before the first. */
export function frameAt(decoded, tSec) {
    let lo = 0, hi = decoded.frames.length - 1, at = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (decoded.frames[mid][0] <= tSec) {
            at = mid;
            lo = mid + 1;
        }
        else
            hi = mid - 1;
    }
    if (at < 0)
        return null;
    const row = decoded.frames[at];
    return { t: row[0], values: Object.fromEntries(decoded.fields.slice(1).map((k, j) => [k, row[j + 1]])) };
}
/**
 * Frames as read-only state records on the run's clock, for the viewers and folds that read records ({ t ISO, seq,
 * src, kind: 'state', status: 'frame', values }). In memory only — never written as a file.
 */
export function framesAsRecords(decoded, started, src = 'device') {
    const t0 = Date.parse(started);
    return decoded.frames.map((row, i) => ({ t: new Date(t0 + row[0] * 1000).toISOString(), seq: i + 1, src, kind: 'state', status: 'frame', values: Object.fromEntries(decoded.fields.slice(1).map((k, j) => [k, row[j + 1]])) }));
}
/**
 * A raw capture carries no timing and no boundaries, so a writer that records one keeps them beside it: the records
 * stream `<channel>-at` of the same unit, one `event` per capture `{ data: { offset, length } }`: where the capture
 * sits in data.bin and when it arrived. It is an ordinary records stream (dir out, format byte-ranges). A frames
 * stream needs none: its t is inside every frame.
 */
export const timingChannelOf = channel => ({ id: `${channel.id}-at`, dir: 'out', medium: 'records', format: 'byte-ranges' });
/** Whether `bytes` are whole frames of a frames encoding, t never going backwards (from `after`). Pure. */
export function wholeFrames(enc, bytes, { after = -Infinity } = {}) {
    if (validateEncoding(enc).type === 'raw')
        return { ok: true, last: after };
    const d = decodeFrames(enc, bytes);
    if (d.partial || !d.frames.length)
        return { ok: false, message: d.partial ? `${d.partial} trailing bytes are not a whole frame` : 'no frames' };
    if (d.problems.length || d.frames[0][0] < after)
        return { ok: false, message: d.problems[0]?.message ?? `t ${d.frames[0][0]} goes backwards (after ${after})` };
    return { ok: true, last: d.frames.at(-1)[0] };
}
