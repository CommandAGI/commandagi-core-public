const te = new TextEncoder();
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++)
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b)
    c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** ZIP STORE; no compression dependency, deterministic file order and timestamps. */
export function zipFiles(files) {
    const local = [], central = [];
    let offset = 0, centralSize = 0;
    for (const [name, value] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
        if (name.startsWith('/') || name.split('/').includes('..') || name.includes('\\'))
            throw Error('invalid archive path');
        const n = te.encode(name), data = typeof value === 'string' ? te.encode(value) : value;
        if (n.length > 65535 || data.length > 64000000)
            throw Error('archive entry too large');
        const crc = crc32(data), l = new Uint8Array(30 + n.length + data.length), v = new DataView(l.buffer);
        v.setUint32(0, 0x04034b50, true);
        v.setUint16(4, 20, true);
        v.setUint16(6, 0x800, true);
        v.setUint32(14, crc, true);
        v.setUint32(18, data.length, true);
        v.setUint32(22, data.length, true);
        v.setUint16(26, n.length, true);
        l.set(n, 30);
        l.set(data, 30 + n.length);
        local.push(l);
        const c = new Uint8Array(46 + n.length), w = new DataView(c.buffer);
        w.setUint32(0, 0x02014b50, true);
        w.setUint16(4, 20, true);
        w.setUint16(6, 20, true);
        w.setUint16(8, 0x800, true);
        w.setUint32(16, crc, true);
        w.setUint32(20, data.length, true);
        w.setUint32(24, data.length, true);
        w.setUint16(28, n.length, true);
        w.setUint32(42, offset, true);
        c.set(n, 46);
        central.push(c);
        centralSize += c.length;
        offset += l.length;
    }
    const end = new Uint8Array(22), e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, local.length, true);
    e.setUint16(10, local.length, true);
    e.setUint32(12, centralSize, true);
    e.setUint32(16, offset, true);
    const out = new Uint8Array(offset + centralSize + 22);
    let p = 0;
    for (const x of [...local, ...central, end]) {
        out.set(x, p);
        p += x.length;
    }
    return out;
}
/* ---- reading and compressed writing (spreadsheet packages) ----
   The caller injects inflate/deflate, or they come from the platform CompressionStream ('deflate-raw').
   This module never touches the DOM or network. It refuses ZIP64, encryption and multi-disk archives. */
export { crc32 };
async function streamThrough(stream, bytes) {
    const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
    return new Uint8Array(await out.arrayBuffer());
}
export function platformInflateRaw() {
    if (typeof globalThis.DecompressionStream !== 'function')
        return null;
    return bytes => streamThrough(new globalThis.DecompressionStream('deflate-raw'), bytes);
}
export function platformDeflateRaw() {
    if (typeof globalThis.CompressionStream !== 'function')
        return null;
    return bytes => streamThrough(new globalThis.CompressionStream('deflate-raw'), bytes);
}
const td = new TextDecoder();
/** Index a ZIP archive by its central directory. Returns Map name → { method, size, read() }. */
export function readZip(input, { inflateRaw = platformInflateRaw() } = {}) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--)
        if (v.getUint32(i, true) === 0x06054b50) {
            eocd = i;
            break;
        }
    if (eocd < 0)
        throw Error('not a zip archive (no end of central directory)');
    const count = v.getUint16(eocd + 10, true), cdSize = v.getUint32(eocd + 12, true), cdOffset = v.getUint32(eocd + 16, true);
    if (count === 0xffff || cdOffset === 0xffffffff)
        throw Error('ZIP64 archives are not supported');
    if (v.getUint16(eocd + 4, true) !== 0 || cdOffset + cdSize > bytes.length)
        throw Error('multi-disk or truncated zip archive');
    const entries = new Map();
    let p = cdOffset;
    for (let i = 0; i < count; i++) {
        if (p + 46 > bytes.length || v.getUint32(p, true) !== 0x02014b50)
            throw Error('corrupt zip central directory');
        const flags = v.getUint16(p + 8, true), method = v.getUint16(p + 10, true), crc = v.getUint32(p + 16, true);
        const csize = v.getUint32(p + 20, true), size = v.getUint32(p + 24, true);
        const nlen = v.getUint16(p + 28, true), xlen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
        const local = v.getUint32(p + 42, true), name = td.decode(bytes.subarray(p + 46, p + 46 + nlen));
        p += 46 + nlen + xlen + clen;
        if (name.endsWith('/'))
            continue;
        entries.set(name, {
            name, method, size,
            async read() {
                if (flags & 1)
                    throw Error(`${name}: encrypted zip entries are not supported`);
                if (local + 30 > bytes.length || v.getUint32(local, true) !== 0x04034b50)
                    throw Error(`${name}: corrupt local header`);
                const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
                if (start + csize > bytes.length)
                    throw Error(`${name}: truncated entry`);
                const raw = bytes.subarray(start, start + csize);
                let data;
                if (method === 0)
                    data = raw.slice();
                else if (method === 8) {
                    if (!inflateRaw)
                        throw Error('deflate is unavailable on this platform');
                    data = await inflateRaw(raw);
                }
                else
                    throw Error(`${name}: unsupported zip compression method ${method}`);
                if (data.length !== size || crc32(data) !== crc)
                    throw Error(`${name}: size or checksum mismatch`);
                return data;
            },
            async text() { return td.decode(await this.read()); },
        });
    }
    return entries;
}
/** ZIP with per-entry deflate when a deflater is available (else STORE). Order is the given order. */
export async function zipFilesCompressed(files, { deflateRaw = platformDeflateRaw() } = {}) {
    const local = [], central = [];
    let offset = 0, centralSize = 0;
    for (const [name, value] of Object.entries(files)) {
        if (name.startsWith('/') || name.split('/').includes('..') || name.includes('\\'))
            throw Error('invalid archive path');
        const n = te.encode(name), data = typeof value === 'string' ? te.encode(value) : value;
        if (n.length > 65535 || data.length > 64000000)
            throw Error('archive entry too large');
        const crc = crc32(data);
        let body = data, method = 0;
        if (deflateRaw && data.length > 64) {
            const packed = await deflateRaw(data);
            if (packed.length < data.length) {
                body = packed;
                method = 8;
            }
        }
        const l = new Uint8Array(30 + n.length + body.length), lv = new DataView(l.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(4, 20, true);
        lv.setUint16(6, 0x800, true);
        lv.setUint16(8, method, true);
        lv.setUint16(12, 0x21, true); // 1980-01-01, deterministic
        lv.setUint32(14, crc, true);
        lv.setUint32(18, body.length, true);
        lv.setUint32(22, data.length, true);
        lv.setUint16(26, n.length, true);
        l.set(n, 30);
        l.set(body, 30 + n.length);
        local.push(l);
        const c = new Uint8Array(46 + n.length), cv = new DataView(c.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x800, true);
        cv.setUint16(10, method, true);
        cv.setUint16(14, 0x21, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, body.length, true);
        cv.setUint32(24, data.length, true);
        cv.setUint16(28, n.length, true);
        cv.setUint32(42, offset, true);
        c.set(n, 46);
        central.push(c);
        centralSize += c.length;
        offset += l.length;
    }
    const end = new Uint8Array(22), e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, local.length, true);
    e.setUint16(10, local.length, true);
    e.setUint32(12, centralSize, true);
    e.setUint32(16, offset, true);
    const out = new Uint8Array(offset + centralSize + 22);
    let q = 0;
    for (const x of [...local, ...central, end]) {
        out.set(x, q);
        q += x.length;
    }
    return out;
}
