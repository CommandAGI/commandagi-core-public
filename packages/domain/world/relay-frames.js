/**
 * The relay's binary push frame (docs/commandagi.md §3 "reach"): what a host sends on a stream it serves, and what
 * the platform's thread forwards to the one caller that followed — the bytes themselves, not base64 inside JSON.
 *
 *   byte 0        0xC7 (magic)        byte 1  1 (version)        byte 2  n = the stream id's length (8..64)
 *   bytes 3..3+n  the stream id (ASCII)
 *   2 bytes       m = the meta JSON's length, big-endian
 *   m bytes       the meta JSON (UTF-8): the push without its `data` — { kind: 'bytes', offset } · { kind: 'output',
 *                 from, to, note? }
 *   the rest      the payload: the bytes
 *
 * A host sends a push that carries bytes (`bytes` = a file's bytes, `output` = a terminal's) as a frame when it fits
 * in `FRAME_MAX`; a caller takes frames when it asks with `?binary=1`. Otherwise the same push is the JSON
 * `{ ...meta, data: <base64> }`. `pushJson`
 * and `pushFromJson` convert between the two forms of one push. Every other push (records, status, beat, end, skipped)
 * is JSON.
 *
 * Both ends count flow control the same way (`pushWeight`): the bytes of the payload plus a fixed 64 for its envelope,
 * or a JSON push's length (a beat, a skip and an end cost nothing). Pure: bytes in, bytes out (no DOM, no network, no Buffer).
 */
export const FRAME_MAGIC = 0xc7, FRAME_VERSION = 1;
/** The push kinds whose payload is bytes. */
export const BYTE_KINDS = Object.freeze(['bytes', 'output']);
/** The largest frame a host sends (payload + header); the thread refuses more than 16 MiB on a runtime socket. */
export const FRAME_MAX = 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{8,64}$/;
const enc = new TextEncoder(), dec = new TextDecoder();
const asBytes = b => b instanceof Uint8Array ? b : new Uint8Array(b);

/** Whether a message starts like a push frame (the thread checks this before decoding). */
export function isPushFrame(buf) {
    const b = asBytes(buf);
    return b.length >= 6 && b[0] === FRAME_MAGIC && b[1] === FRAME_VERSION;
}
/** One push as a frame. `meta` is an object without `data`; `bytes` the payload. */
export function encodePush(stream, meta, bytes) {
    if (!ID.test(stream ?? ''))
        throw Error(`not a stream id: ${stream}`);
    if (!meta || typeof meta !== 'object' || 'data' in meta)
        throw Error('a frame\'s meta is an object without data (the bytes are the payload)');
    const m = enc.encode(JSON.stringify(meta)), p = asBytes(bytes ?? new Uint8Array(0)), id = enc.encode(stream);
    if (m.length > 0xffff)
        throw Error('a frame\'s meta is at most 65535 bytes');
    const out = new Uint8Array(3 + id.length + 2 + m.length + p.length);
    out[0] = FRAME_MAGIC;
    out[1] = FRAME_VERSION;
    out[2] = id.length;
    out.set(id, 3);
    out[3 + id.length] = m.length >> 8;
    out[4 + id.length] = m.length & 0xff;
    out.set(m, 5 + id.length);
    out.set(p, 5 + id.length + m.length);
    return out;
}
/** A frame → { stream, meta, bytes } (bytes is a view into the frame), or null when it is not a well-formed frame. */
export function decodePush(buf) {
    const b = asBytes(buf);
    if (!isPushFrame(b))
        return null;
    const n = b[2];
    if (n < 8 || b.length < 5 + n)
        return null;
    const stream = dec.decode(b.subarray(3, 3 + n));
    if (!ID.test(stream))
        return null;
    const m = (b[3 + n] << 8) | b[4 + n], start = 5 + n;
    if (b.length < start + m)
        return null;
    let meta;
    try {
        meta = JSON.parse(dec.decode(b.subarray(start, start + m)));
    }
    catch {
        return null;
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta) || 'data' in meta)
        return null;
    return { stream, meta, bytes: b.subarray(start + m) };
}
export function toBase64(bytes) {
    const b = asBytes(bytes);
    let s = '';
    for (let i = 0; i < b.length; i += 0x8000)
        s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(s);
}
export function fromBase64(text) {
    const s = atob(text), out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++)
        out[i] = s.charCodeAt(i);
    return out;
}
/** The JSON form of a push that carries bytes: the meta with `data` the base64 of the payload. */
export const pushJson = (meta, bytes) => ({ ...meta, data: toBase64(bytes) });
/** The frame form of a JSON push, or null when it carries no bytes (`kind` in BYTE_KINDS and a string `data`). */
export function pushFromJson(data) {
    if (!data || typeof data !== 'object' || !BYTE_KINDS.includes(data.kind) || typeof data.data !== 'string')
        return null;
    const { data: payload, ...meta } = data;
    return { meta, bytes: fromBase64(payload) };
}
/** The pushes that cost nothing against a window: control of the stream itself, never its data. */
const FREE_KINDS = Object.freeze(['beat', 'end', 'skipped', 'reset']);
/** What a push costs against a follower's window: its payload's bytes + 64, a JSON push's length, 0 for a beat or an end. */
export function pushWeight(data) {
    if (data && typeof data === 'object' && (FREE_KINDS.includes(data.kind) || data.end === true))
        return 0;
    if (data && typeof data === 'object' && BYTE_KINDS.includes(data.kind)) {
        if (data.bytes instanceof Uint8Array)
            return 64 + data.bytes.length;
        if (typeof data.data === 'string') {
            const n = data.data.length, pad = data.data.endsWith('==') ? 2 : data.data.endsWith('=') ? 1 : 0;
            return 64 + Math.floor(n * 3 / 4) - pad;
        }
    }
    return 64 + JSON.stringify(data ?? null).length;
}

/**
 * The follow door's body (the local host's `POST /network/follow` → the page): the same push without the relay's
 * envelope, as length-prefixed frames on a response body, so a page reads bytes as bytes and a slow page is a slow
 * reader (the response's own back-pressure):
 *
 *   4 bytes n (big-endian) · 4 bytes m (big-endian) · n bytes of JSON · m bytes of payload
 *
 * The JSON is `{ answer }`, `{ push: <the push without its bytes> }` or `{ end: { reason } }`; only a push that carries
 * bytes has a payload. `followFrameReader().feed(chunk)` → the whole messages the chunk completed, a push's bytes
 * back in its `bytes`.
 */
export function encodeFollowFrame(message, bytes) {
    const json = enc.encode(JSON.stringify(message)), p = bytes ? asBytes(bytes) : new Uint8Array(0);
    const out = new Uint8Array(8 + json.length + p.length), dv = new DataView(out.buffer);
    dv.setUint32(0, json.length);
    dv.setUint32(4, p.length);
    out.set(json, 8);
    out.set(p, 8 + json.length);
    return out;
}
export function followFrameReader() {
    let held = new Uint8Array(0);
    return {
        feed(chunk) {
            const c = asBytes(chunk);
            if (held.length) {
                const joined = new Uint8Array(held.length + c.length);
                joined.set(held, 0);
                joined.set(c, held.length);
                held = joined;
            }
            else
                held = c;
            const out = [];
            for (;;) {
                if (held.length < 8)
                    break;
                const dv = new DataView(held.buffer, held.byteOffset, held.byteLength), n = dv.getUint32(0), m = dv.getUint32(4);
                if (held.length < 8 + n + m)
                    break;
                const message = JSON.parse(dec.decode(held.subarray(8, 8 + n)));
                if (m && message.push)
                    message.push.bytes = held.slice(8 + n, 8 + n + m);
                out.push(message);
                held = held.subarray(8 + n + m);
            }
            // Keep only the unread rest (a copy, so that its last few bytes do not pin a large chunk in memory).
            held = held.length ? held.slice() : new Uint8Array(0);
            return out;
        }
    };
}
