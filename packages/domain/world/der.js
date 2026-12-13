/**
 * DER: the ASN.1 encoding of X.509 certificates, CMS and attestation records (docs/integrity.md). A reader that keeps
 * every element's exact bytes (signatures cover bytes, not values) and a writer for the few structures we issue. Pure.
 */
const td = new TextDecoder();
export const TAG = { BOOLEAN: 0x01, INTEGER: 0x02, BIT_STRING: 0x03, OCTET_STRING: 0x04, NULL: 0x05, OID: 0x06, ENUMERATED: 0x0a, UTF8: 0x0c, PRINTABLE: 0x13, IA5: 0x16, UTC_TIME: 0x17, GEN_TIME: 0x18, SEQUENCE: 0x30, SET: 0x31 };
/**
 * Read one element at `at`. → { tag, cls, constructed, number, header, length, start, end, bytes (whole element),
 * value (contents), children? }. Long-form tag numbers (as Android's attestation uses, [704]) are read.
 */
export function read(buf, at = 0, end = buf.length) {
    if (at + 2 > end)
        throw Error('DER: truncated');
    const tag = buf[at];
    let i = at + 1, number = tag & 0x1f;
    if (number === 0x1f) {
        number = 0;
        for (let b; ; i++) {
            if (i >= end)
                throw Error('DER: truncated tag');
            b = buf[i];
            number = number * 128 + (b & 0x7f);
            if (!(b & 0x80)) {
                i++;
                break;
            }
        }
    }
    if (i >= end)
        throw Error('DER: truncated length');
    let length = buf[i++];
    if (length & 0x80) {
        const n = length & 0x7f;
        if (n === 0 || n > 4 || i + n > end)
            throw Error('DER: bad length');
        length = 0;
        for (let k = 0; k < n; k++)
            length = length * 256 + buf[i++];
    }
    const start = i, stop = start + length;
    if (stop > end)
        throw Error('DER: element runs past its parent');
    const el = { tag, cls: tag >> 6, constructed: !!(tag & 0x20), number, start, end: stop, bytes: buf.subarray(at, stop), value: buf.subarray(start, stop) };
    if (el.constructed) {
        el.children = [];
        for (let j = start; j < stop;) {
            const c = read(buf, j, stop);
            el.children.push(c);
            j = c.end;
        }
    }
    return el;
}
export const parse = buf => read(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
export function oid(el) {
    const v = el.value, parts = [Math.floor(v[0] / 40), v[0] % 40];
    if (v[0] >= 80) {
        parts[0] = 2;
        parts[1] = v[0] - 80;
    }
    let n = 0n;
    for (let i = 1; i < v.length; i++) {
        n = n * 128n + BigInt(v[i] & 0x7f);
        if (!(v[i] & 0x80)) {
            parts.push(n.toString());
            n = 0n;
        }
    }
    return parts.join('.');
}
export const int = el => { let n = 0n; for (const b of el.value)
    n = n * 256n + BigInt(b); if (el.value[0] & 0x80)
    n -= 1n << BigInt(el.value.length * 8); return n; };
export const text = el => td.decode(el.value);
export function time(el) {
    const s = text(el);
    const m = el.tag === TAG.UTC_TIME ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s) : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d+))?Z$/.exec(s);
    if (!m)
        throw Error(`DER: bad time ${s}`);
    const year = el.tag === TAG.UTC_TIME ? (Number(m[1]) >= 50 ? 1900 : 2000) + Number(m[1]) : Number(m[1]);
    return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), m[7] ? Number(`0.${m[7]}`) * 1000 : 0);
}
/** The bits of a BIT STRING (its first byte counts unused bits; keys and signatures have none). */
export const bits = el => el.value.subarray(1);
/** Context-specific child [n] of a constructed element, or undefined. */
export const ctx = (el, n) => el.children?.find(c => c.cls === 2 && c.number === n);
// Writer.
const lengthBytes = n => { if (n < 128)
    return [n]; const out = []; while (n > 0) {
    out.unshift(n & 0xff);
    n = Math.floor(n / 256);
} return [0x80 | out.length, ...out]; };
export function tlv(tag, ...contents) {
    // Each content is bytes or a list of byte values.
    const body = contents.reduce((acc, c) => { const b = c instanceof Uint8Array ? c : Uint8Array.from(c); const o = new Uint8Array(acc.length + b.length); o.set(acc); o.set(b, acc.length); return o; }, new Uint8Array());
    const head = Array.isArray(tag) ? tag : [tag];
    return Uint8Array.from([...head, ...lengthBytes(body.length), ...body]);
}
export const seq = (...c) => tlv(TAG.SEQUENCE, ...c);
export const set = (...c) => tlv(TAG.SET, ...c);
export const utf8 = s => tlv(TAG.UTF8, new TextEncoder().encode(s));
export const octets = b => tlv(TAG.OCTET_STRING, b);
export const bitString = b => tlv(TAG.BIT_STRING, [0], b);
export const bool = v => tlv(TAG.BOOLEAN, [v ? 0xff : 0]);
export const nul = () => Uint8Array.of(TAG.NULL, 0);
export const explicit = (n, ...c) => tlv(0xa0 | n, ...c);
export function integer(n) {
    let v = BigInt(n);
    const out = [];
    do {
        out.unshift(Number(v & 0xffn));
        v >>= 8n;
    } while (v > 0n);
    if (out[0] & 0x80)
        out.unshift(0);
    return tlv(TAG.INTEGER, out);
}
/** An INTEGER from raw unsigned bytes (a serial number, an ECDSA r or s). */
export function uint(bytes) {
    let i = 0;
    while (i < bytes.length - 1 && bytes[i] === 0)
        i++;
    const b = Array.from(bytes.subarray(i));
    if (b[0] & 0x80)
        b.unshift(0);
    return tlv(TAG.INTEGER, b);
}
export function objectId(dotted) {
    const p = dotted.split('.').map(BigInt);
    const out = [Number(p[0] * 40n + p[1])];
    for (const n of p.slice(2)) {
        const chunk = [];
        let v = n;
        do {
            chunk.unshift(Number(v & 0x7fn));
            v >>= 7n;
        } while (v > 0n);
        out.push(...chunk.map((c, i) => i < chunk.length - 1 ? c | 0x80 : c));
    }
    return tlv(TAG.OID, out);
}
export function generalizedTime(ms) {
    const d = new Date(ms), p = (n, w = 2) => String(n).padStart(w, '0');
    return tlv(TAG.GEN_TIME, new TextEncoder().encode(`${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`));
}
/** PEM ↔ DER. */
export function pemBlocks(pem, label = 'CERTIFICATE') {
    const re = new RegExp(`-----BEGIN ${label}-----([\\s\\S]*?)-----END ${label}-----`, 'g');
    return [...String(pem).matchAll(re)].map(m => Uint8Array.from(atob(m[1].replace(/\s+/g, '')), c => c.charCodeAt(0)));
}
export function toPem(der, label = 'CERTIFICATE') {
    let s = '';
    for (const b of der)
        s += String.fromCharCode(b);
    return `-----BEGIN ${label}-----\n${btoa(s).replace(/.{64}/g, '$&\n').replace(/\n$/, '')}\n-----END ${label}-----\n`;
}
