/**
 * An .xz stream (the XZ file format 1.0.4, tukaani.org) holding LZMA2 data, decoded: how a JT 10 file compresses its
 * segments (docs/formats.md § JT). The LZMA decoder follows Igor Pavlov's LZMA specification and its reference decoder
 * (LzmaSpec.cpp in the LZMA SDK, placed in the public domain); no code is copied. XZ filters other than LZMA2 (BCJ,
 * delta) are refused by name; the block checks (CRC32, CRC64, SHA-256) are skipped, not verified: the JT reader checks
 * what it decodes against the hashes JT itself stores. Pure: given bytes, it reads no file.
 */

const MAGIC = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];
const CHECK_SIZE = [0, 4, 4, 4, 8, 8, 8, 16, 16, 16, 32, 32, 32, 64, 64, 64];

/** Whether these bytes start an .xz stream. */
export const isXz = bytes => MAGIC.every((b, i) => bytes[i] === b);

/** The LZMA range decoder over bytes [pos, end). */
class Range {
    constructor(data, pos, end) {
        this.d = data;
        this.p = pos;
        this.end = end;
        if (this.byte() !== 0)
            throw Error('an LZMA chunk does not begin with a zero byte');
        this.code = 0;
        for (let i = 0; i < 4; i++)
            this.code = ((this.code << 8) | this.byte()) >>> 0;
        this.range = 0xffffffff;
    }
    byte() {
        if (this.p >= this.end)
            throw Error('LZMA data runs past its chunk');
        return this.d[this.p++];
    }
    norm() {
        if (this.range < 0x1000000) {
            this.range = (this.range << 8) >>> 0;
            this.code = ((this.code << 8) | this.byte()) >>> 0;
        }
    }
    bit(probs, i) {
        const p = probs[i], bound = (this.range >>> 11) * p;
        let b;
        if (this.code < bound) {
            this.range = bound >>> 0;
            probs[i] = p + ((2048 - p) >>> 5);
            b = 0;
        }
        else {
            this.range = (this.range - bound) >>> 0;
            this.code = (this.code - bound) >>> 0;
            probs[i] = p - (p >>> 5);
            b = 1;
        }
        this.norm();
        return b;
    }
    direct(n) {
        let v = 0;
        for (let i = 0; i < n; i++) {
            this.range >>>= 1;
            let b = 0;
            if (this.code >= this.range) {
                this.code = (this.code - this.range) >>> 0;
                b = 1;
            }
            v = ((v << 1) | b) >>> 0;
            this.norm();
        }
        return v;
    }
    tree(probs, base, bits) {
        let m = 1;
        for (let i = 0; i < bits; i++)
            m = (m << 1) | this.bit(probs, base + m);
        return m - (1 << bits);
    }
    reverse(probs, base, bits) {
        let m = 1, v = 0;
        for (let i = 0; i < bits; i++) {
            const b = this.bit(probs, base + m);
            m = (m << 1) | b;
            v |= b << i;
        }
        return v;
    }
}

const prob = n => new Uint16Array(n).fill(1024);
class LenDecoder {
    constructor() {
        this.choice = prob(2);
        this.low = prob(16 << 3);
        this.mid = prob(16 << 3);
        this.high = prob(256);
    }
    decode(rc, posState) {
        if (!rc.bit(this.choice, 0))
            return rc.tree(this.low, posState << 3, 3);
        if (!rc.bit(this.choice, 1))
            return 8 + rc.tree(this.mid, posState << 3, 3);
        return 16 + rc.tree(this.high, 0, 8);
    }
}

/** LZMA's model: the probabilities and the state LZMA2 resets between chunks. */
class Lzma {
    props(byte) {
        if (byte > 224)
            throw Error(`LZMA properties byte ${byte} is out of range`);
        this.lc = byte % 9;
        this.lp = Math.floor(byte / 9) % 5;
        this.pb = Math.floor(byte / 45);
        if (this.lc + this.lp > 4)
            throw Error('LZMA2 allows lc + lp up to 4');
    }
    reset() {
        this.literal = prob(0x300 << (this.lc + this.lp));
        this.isMatch = prob(12 << 4);
        this.isRep = prob(12);
        this.isRepG0 = prob(12);
        this.isRepG1 = prob(12);
        this.isRepG2 = prob(12);
        this.isRep0Long = prob(12 << 4);
        this.posSlot = prob(4 << 6);
        this.posSpecial = prob(115);
        this.align = prob(16);
        this.len = new LenDecoder();
        this.repLen = new LenDecoder();
        this.state = 0;
        this.reps = [0, 0, 0, 0];
    }
    distance(rc, len) {
        const slot = rc.tree(this.posSlot, Math.min(len, 3) << 6, 6);
        if (slot < 4)
            return slot;
        const bits = (slot >>> 1) - 1;
        let dist = ((2 | (slot & 1)) << bits) >>> 0;
        if (slot < 14)
            return (dist + rc.reverse(this.posSpecial, dist - slot, bits)) >>> 0;
        dist = (dist + ((rc.direct(bits - 4) << 4) >>> 0)) >>> 0;
        return (dist + rc.reverse(this.align, 0, 4)) >>> 0;
    }
    /** Decode `size` bytes into out (a growable output) from rc. */
    run(rc, out, size) {
        const stop = out.n + size;
        const pbMask = (1 << this.pb) - 1, lpMask = (1 << this.lp) - 1;
        while (out.n < stop) {
            const posState = out.n & pbMask, s = this.state;
            if (!rc.bit(this.isMatch, (s << 4) + posState)) {
                const prev = out.n ? out.b[out.n - 1] : 0;
                const base = 0x300 * (((out.n & lpMask) << this.lc) + (prev >>> (8 - this.lc)));
                let sym = 1;
                if (s >= 7) {
                    let match = out.at(this.reps[0] + 1);
                    do {
                        const mb = (match >>> 7) & 1;
                        match <<= 1;
                        const b = rc.bit(this.literal, base + ((1 + mb) << 8) + sym);
                        sym = (sym << 1) | b;
                        if (mb !== b)
                            break;
                    } while (sym < 0x100);
                }
                while (sym < 0x100)
                    sym = (sym << 1) | rc.bit(this.literal, base + sym);
                out.push(sym & 0xff);
                this.state = s < 4 ? 0 : s < 10 ? s - 3 : s - 6;
                continue;
            }
            let len;
            if (rc.bit(this.isRep, s)) {
                if (!out.n)
                    throw Error('an LZMA repeated match before any output');
                if (!rc.bit(this.isRepG0, s)) {
                    if (!rc.bit(this.isRep0Long, (s << 4) + posState)) {
                        this.state = s < 7 ? 9 : 11;
                        out.push(out.at(this.reps[0] + 1));
                        continue;
                    }
                }
                else {
                    let dist;
                    if (!rc.bit(this.isRepG1, s))
                        dist = this.reps[1];
                    else {
                        if (!rc.bit(this.isRepG2, s))
                            dist = this.reps[2];
                        else {
                            dist = this.reps[3];
                            this.reps[3] = this.reps[2];
                        }
                        this.reps[2] = this.reps[1];
                    }
                    this.reps[1] = this.reps[0];
                    this.reps[0] = dist;
                }
                len = this.repLen.decode(rc, posState);
                this.state = s < 7 ? 8 : 11;
            }
            else {
                this.reps[3] = this.reps[2];
                this.reps[2] = this.reps[1];
                this.reps[1] = this.reps[0];
                len = this.len.decode(rc, posState);
                this.state = s < 7 ? 7 : 10;
                this.reps[0] = this.distance(rc, len);
                if (this.reps[0] === 0xffffffff)
                    throw Error('an LZMA end marker inside an LZMA2 chunk');
            }
            len += 2;
            if (this.reps[0] >= out.n)
                throw Error(`an LZMA match ${this.reps[0] + 1} bytes back, before the start of the data`);
            if (out.n + len > stop)
                throw Error('an LZMA match runs past its chunk');
            for (let i = 0; i < len; i++)
                out.push(out.at(this.reps[0] + 1));
        }
    }
}

class Output {
    constructor(hint) {
        this.b = new Uint8Array(Math.max(1024, hint));
        this.n = 0;
    }
    grow(k) {
        if (this.n + k <= this.b.length)
            return;
        const next = new Uint8Array(Math.max(this.b.length * 2, this.n + k));
        next.set(this.b.subarray(0, this.n));
        this.b = next;
    }
    push(v) {
        if (this.n === this.b.length)
            this.grow(1);
        this.b[this.n++] = v;
    }
    at(back) { return this.b[this.n - back]; }
}

/** One LZMA2 stream: chunks up to the end byte 0x00. → the next position after it. */
function lzma2(data, pos, end, out) {
    const lz = new Lzma();
    let propsSet = false;
    for (;;) {
        if (pos >= end)
            throw Error('LZMA2 data ends before its end marker');
        const c = data[pos++];
        if (c === 0x00)
            return pos;
        if (c === 0x01 || c === 0x02) {
            const size = ((data[pos] << 8) | data[pos + 1]) + 1;
            pos += 2;
            if (pos + size > end)
                throw Error('an uncompressed LZMA2 chunk runs past the data');
            out.grow(size);
            out.b.set(data.subarray(pos, pos + size), out.n);
            out.n += size;
            pos += size;
            continue;
        }
        if (c < 0x80)
            throw Error(`LZMA2 control byte ${c} is not defined`);
        const unpacked = (((c & 0x1f) << 16) | (data[pos] << 8) | data[pos + 1]) + 1;
        const packed = ((data[pos + 2] << 8) | data[pos + 3]) + 1;
        pos += 4;
        const mode = (c >>> 5) & 3;
        if (mode >= 2) {
            lz.props(data[pos++]);
            propsSet = true;
        }
        if (!propsSet)
            throw Error('an LZMA2 chunk before any LZMA properties');
        if (mode >= 1)
            lz.reset();
        if (pos + packed > end)
            throw Error('an LZMA2 chunk runs past the data');
        out.grow(unpacked);
        lz.run(new Range(data, pos, pos + packed), out, unpacked);
        pos += packed;
    }
}

/** A variable-length integer of the XZ format. */
function varint(data, at) {
    let v = 0, shift = 0;
    for (let i = 0; i < 9; i++) {
        const b = data[at.p++];
        v += (b & 0x7f) * 2 ** shift;
        if (!(b & 0x80))
            return v;
        shift += 7;
    }
    throw Error('an XZ integer longer than nine bytes');
}

/**
 * Decode an .xz stream (one or more blocks, LZMA2 only) → Uint8Array. `sizeHint`: the expected output size, when known.
 */
export function unxz(bytes, sizeHint = 0) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!isXz(data))
        throw Error('not an .xz stream (its magic bytes are not FD 37 7A 58 5A 00)');
    const check = data[7] & 0x0f;
    const out = new Output(sizeHint || data.length * 4);
    let pos = 12;
    for (;;) {
        if (pos >= data.length)
            throw Error('an .xz stream ends before its index');
        const h = data[pos];
        if (h === 0x00)
            break; // the index: every block is read
        const headerEnd = pos + (h + 1) * 4;
        const flags = data[pos + 1];
        const at = { p: pos + 2 };
        if (flags & 0x40)
            varint(data, at);
        if (flags & 0x80)
            varint(data, at);
        const filters = (flags & 3) + 1;
        for (let f = 0; f < filters; f++) {
            const id = varint(data, at), size = varint(data, at);
            if (id !== 0x21)
                throw Error(`an .xz block uses filter ${id.toString(16)}${id === 3 ? ' (delta)' : id >= 4 && id <= 9 ? ' (BCJ)' : ''}; only LZMA2 (21) is read`);
            at.p += size;
        }
        pos = lzma2(data, headerEnd, data.length, out);
        while (pos % 4)
            pos++;
        pos += CHECK_SIZE[check];
    }
    return out.b.subarray(0, out.n);
}
