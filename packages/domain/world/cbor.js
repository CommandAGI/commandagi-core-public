/**
 * CBOR (RFC 8949): what C2PA claims, COSE signatures and Apple's attestations are written in. A decoder that keeps
 * byte strings as bytes and tags as { tag, value }, and an encoder for the few structures a signature covers. Pure.
 */
const td = new TextDecoder();
export class Tagged {
    constructor(tag, value) { this.tag = tag; this.value = value; }
}
/** Decode one item at `at`. → { value, end }. Maps become Map (C2PA keys are text, COSE keys are integers). */
export function decodeAt(buf, at = 0) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const need = n => { if (at + n > buf.length)
        throw Error('CBOR: truncated'); };
    const arg = info => {
        if (info < 24)
            return info;
        if (info === 24) {
            need(1);
            return buf[at++];
        }
        if (info === 25) {
            need(2);
            const v = dv.getUint16(at);
            at += 2;
            return v;
        }
        if (info === 26) {
            need(4);
            const v = dv.getUint32(at);
            at += 4;
            return v;
        }
        if (info === 27) {
            need(8);
            const v = dv.getBigUint64(at);
            at += 8;
            return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
        }
        if (info === 31)
            return -1;
        throw Error('CBOR: bad length');
    };
    const item = () => {
        need(1);
        const ib = buf[at++], major = ib >> 5, info = ib & 31;
        if (major === 7) {
            if (info === 20)
                return false;
            if (info === 21)
                return true;
            if (info === 22)
                return null;
            if (info === 23)
                return undefined;
            if (info === 25) {
                need(2);
                const h = dv.getUint16(at);
                at += 2;
                const e = (h >> 10) & 31, m = h & 1023, s = h & 0x8000 ? -1 : 1;
                return s * (e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15));
            }
            if (info === 26) {
                need(4);
                const v = dv.getFloat32(at);
                at += 4;
                return v;
            }
            if (info === 27) {
                need(8);
                const v = dv.getFloat64(at);
                at += 8;
                return v;
            }
            if (info === 31)
                return BREAK;
            if (info < 24)
                return { simple: info };
            if (info === 24) {
                need(1);
                return { simple: buf[at++] };
            }
            throw Error('CBOR: bad simple value');
        }
        const n = arg(info);
        if (major === 0)
            return n;
        if (major === 1)
            return typeof n === 'bigint' ? -1n - n : -1 - n;
        if (major === 2 || major === 3) {
            let bytes;
            if (n === -1) {
                const parts = [];
                for (let p; (p = item()) !== BREAK;)
                    parts.push(major === 2 ? p : new TextEncoder().encode(p));
                bytes = new Uint8Array(parts.reduce((k, p) => k + p.length, 0));
                let o = 0;
                for (const p of parts) {
                    bytes.set(p, o);
                    o += p.length;
                }
            }
            else {
                need(n);
                bytes = buf.subarray(at, at + n);
                at += n;
            }
            return major === 2 ? bytes : td.decode(bytes);
        }
        if (major === 4) {
            const out = [];
            if (n === -1)
                for (let v; (v = item()) !== BREAK;)
                    out.push(v);
            else
                for (let i = 0; i < n; i++)
                    out.push(item());
            return out;
        }
        if (major === 5) {
            const out = new Map();
            if (n === -1)
                for (let k; (k = item()) !== BREAK;)
                    out.set(k, item());
            else
                for (let i = 0; i < n; i++) {
                    const k = item();
                    out.set(k, item());
                }
            return out;
        }
        if (major === 6)
            return new Tagged(n, item());
        throw Error('CBOR: unknown major type');
    };
    const value = item();
    return { value, end: at };
}
const BREAK = Symbol('break');
export function decode(buf) {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const { value, end } = decodeAt(b, 0);
    if (end !== b.length)
        throw Error(`CBOR: ${b.length - end} bytes after the item`);
    return value;
}
/** A map's value by key, for Map or plain objects. */
export const get = (m, k) => m instanceof Map ? m.get(k) : m?.[k];
// Encoder: canonical lengths (shortest form), definite lengths only.
function head(major, n) {
    if (typeof n === 'bigint' || n > 0xffffffff) {
        const b = new Uint8Array(9);
        b[0] = major << 5 | 27;
        new DataView(b.buffer).setBigUint64(1, BigInt(n));
        return b;
    }
    if (n < 24)
        return Uint8Array.of(major << 5 | n);
    if (n < 256)
        return Uint8Array.of(major << 5 | 24, n);
    if (n < 65536)
        return Uint8Array.of(major << 5 | 25, n >> 8, n & 255);
    return Uint8Array.of(major << 5 | 26, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255);
}
const join = parts => { const out = new Uint8Array(parts.reduce((k, p) => k + p.length, 0)); let o = 0; for (const p of parts) {
    out.set(p, o);
    o += p.length;
} return out; };
export function encode(v) {
    if (v === false)
        return Uint8Array.of(0xf4);
    if (v === true)
        return Uint8Array.of(0xf5);
    if (v === null)
        return Uint8Array.of(0xf6);
    if (v instanceof Uint8Array)
        return join([head(2, v.length), v]);
    if (typeof v === 'string') {
        const b = new TextEncoder().encode(v);
        return join([head(3, b.length), b]);
    }
    if (typeof v === 'number' && Number.isInteger(v))
        return v >= 0 ? head(0, v) : head(1, -1 - v);
    if (typeof v === 'bigint')
        return v >= 0n ? head(0, v) : head(1, -1n - v);
    if (Array.isArray(v))
        return join([head(4, v.length), ...v.map(encode)]);
    if (v instanceof Tagged)
        return join([head(6, v.tag), encode(v.value)]);
    if (v instanceof Map)
        return join([head(5, v.size), ...[...v].flatMap(([k, x]) => [encode(k), encode(x)])]);
    if (typeof v === 'object')
        return encode(new Map(Object.entries(v)));
    throw Error(`CBOR: cannot encode ${typeof v}`);
}
