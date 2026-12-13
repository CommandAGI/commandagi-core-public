/**
 * The JT shape codecs (ISO 14306:2012, JT File Format Reference 9.5 Rev-A § 8 and Appendices C, D and E), as a JT 9
 * Tri-Strip Set Shape LOD stores its triangles: Int32 Compressed Data Packets Mk. 2 (the Null, Bitlength and Arithmetic
 * codecs, the Chopper, out-of-band values), the residual predictors, the vertex coordinate and normal arrays (uniform
 * quantization, raw IEEE parts, the Deering normal codec), the topologically compressed dual mesh (the polygon mesh
 * topology decoder) and the Jenkins hash the file stores beside each so a reader can tell it decoded what was written.
 *
 * Where the reference's text and the files differ, the files win; each place says so. The decoders were written from the
 * reference; Open CASCADE's JT Assistant TKJT (GPL-2.0, https://github.com/Open-Cascade-SAS/JT-Assistant) was read to
 * settle what the text leaves open (the Mk. 2 Bitlength codec's layout, the order of a packet's fields), and no code of
 * it is copied. Pure: given bytes, it reads no file.
 */

/** Why a codec is not read: the JT feature's name, said to the person. */
export class JtRefusal extends Error {
    constructor(kind, message) {
        super(message);
        this.kind = kind;
    }
}

/** A little- or big-endian cursor over a JT file's bytes. */
export class JtBytes {
    constructor(bytes, littleEndian = true, at = 0) {
        this.u8a = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.le = littleEndian;
        this.pos = at;
    }
    need(n, what) {
        if (n < 0 || this.pos + n > this.u8a.length)
            throw Error(`${what ?? 'a field'} at byte ${this.pos} runs past the end of its data (${this.u8a.length} bytes)`);
    }
    u8() { this.need(1); return this.u8a[this.pos++]; }
    i16() { this.need(2); const v = this.view.getInt16(this.pos, this.le); this.pos += 2; return v; }
    u16() { this.need(2); const v = this.view.getUint16(this.pos, this.le); this.pos += 2; return v; }
    i32() { this.need(4); const v = this.view.getInt32(this.pos, this.le); this.pos += 4; return v; }
    u32() { this.need(4); const v = this.view.getUint32(this.pos, this.le); this.pos += 4; return v; }
    f32() { this.need(4); const v = this.view.getFloat32(this.pos, this.le); this.pos += 4; return v; }
    f64() { this.need(8); const v = this.view.getFloat64(this.pos, this.le); this.pos += 8; return v; }
    /** A U64 as its two halves, low first: the bindings are bit fields. */
    u64() { const a = this.u32(), b = this.u32(); return this.le ? { lo: a, hi: b } : { lo: b, hi: a }; }
    /** A GUID as the reference writes it: `10dd1035-2ac8-11d1-9b6b-0080c7bb5997`. */
    guid() {
        const a = this.u32(), b = this.u16(), c = this.u16();
        this.need(8);
        const d = Array.from(this.u8a.subarray(this.pos, this.pos + 8), x => x.toString(16).padStart(2, '0'));
        this.pos += 8;
        return `${a.toString(16).padStart(8, '0')}-${b.toString(16).padStart(4, '0')}-${c.toString(16).padStart(4, '0')}-${d.slice(0, 2).join('')}-${d.slice(2).join('')}`;
    }
    /** MbString: an I32 count of U16 characters. */
    mbString() {
        const n = this.i32();
        if (n < 0 || n > 1 << 20)
            throw Error(`a string at byte ${this.pos - 4} says it holds ${n} characters`);
        this.need(2 * n, 'a string');
        let s = '';
        for (let i = 0; i < n; i++)
            s += String.fromCharCode(this.u16());
        return s;
    }
    vecF32() {
        const n = this.i32();
        this.need(4 * Math.max(0, n), 'a VecF32');
        return Array.from({ length: n }, () => this.f32());
    }
    sub(n, what) {
        this.need(n, what);
        const out = this.u8a.subarray(this.pos, this.pos + n);
        this.pos += n;
        return out;
    }
}

/** Bits read most significant first from U32 words (a CodeText: words in the file's byte order). */
class WordBits {
    constructor(words, nBits) {
        this.w = words;
        this.total = nBits;
        this.i = 0;
        this.buf = 0;
        this.n = 0;
        this.read = 0;
    }
    bits(k) {
        if (!k)
            return 0;
        this.read += k;
        if (this.read > this.total + 64)
            throw Error(`the codec read past its ${this.total} bits of CodeText`);
        let v = 0;
        while (k > 0) {
            if (this.n === 0) {
                this.buf = (this.w[this.i++] ?? 0) >>> 0;
                this.n = 32;
            }
            const t = Math.min(k, this.n);
            const part = t === 32 ? this.buf : (this.buf >>> (this.n - t)) & ((1 << t) - 1);
            v = t === 32 ? part >>> 0 : ((v << t) | part) >>> 0;
            this.n -= t;
            k -= t;
        }
        return v;
    }
    signed(k) {
        if (!k)
            return 0;
        const v = this.bits(k);
        return k === 32 ? v | 0 : (v << (32 - k)) >> (32 - k);
    }
}

/** Bits read most significant first from bytes (a probability context table, byte-aligned at its end). */
class ByteBits {
    constructor(r) {
        this.r = r;
        this.start = r.pos;
        this.at = 0;
    }
    bits(k) {
        let v = 0;
        for (let i = 0; i < k; i++) {
            const byte = this.start + (this.at >> 3);
            if (byte >= this.r.u8a.length)
                throw Error('a probability context table runs past the end of its data');
            v = (v * 2) + ((this.r.u8a[byte] >> (7 - (this.at & 7))) & 1);
            this.at++;
        }
        return v;
    }
    end() { this.r.pos = this.start + ((this.at + 7) >> 3); }
}

const CODEC = { 0: 'Null', 1: 'Bitlength', 2: 'Huffman', 3: 'Arithmetic', 4: 'Chopper' };

/**
 * One Int32 Compressed Data Packet Mk. 2 (§ 8.1.2) → Int32Array. A Mk. 2 packet with no values is empty. The Chopper
 * holds two packets (its high and low bit fields); the Arithmetic codec holds a packet of its out-of-band values.
 */
export function readInt32CDP2(r, depth = 0) {
    if (depth > 8)
        throw Error('an Int32 compressed data packet nests deeper than any JT writer writes');
    const count = r.i32();
    if (count < 0 || count > 1 << 28)
        throw Error(`an Int32 compressed data packet says it holds ${count} values`);
    if (count === 0)
        return new Int32Array(0);
    const codec = r.u8();
    if (codec === 4) {
        const chop = r.u8();
        if (chop === 0)
            return readInt32CDP2(r, depth + 1);
        const bias = r.i32(), span = r.u8();
        const msb = readInt32CDP2(r, depth + 1), lsb = readInt32CDP2(r, depth + 1);
        if (msb.length !== count || lsb.length !== count)
            throw Error(`a Chopper packet of ${count} values holds fields of ${msb.length} and ${lsb.length}`);
        const out = new Int32Array(count), shift = span - chop;
        for (let i = 0; i < count; i++)
            out[i] = ((msb[i] << shift) | lsb[i]) + bias;
        return out;
    }
    if (!(codec in CODEC) || codec === 2)
        throw new JtRefusal('codec', `an Int32 compressed data packet of codec type ${codec}${CODEC[codec] ? ` (${CODEC[codec]})` : ''}: a Mk. 2 packet is Null, Bitlength, Arithmetic or Chopper`);
    const nBits = r.i32();
    if (nBits < 0)
        throw Error(`an Int32 compressed data packet says its CodeText is ${nBits} bits`);
    const nWords = (nBits + 31) >>> 5;
    r.need(4 * nWords, 'a CodeText');
    const words = new Uint32Array(nWords);
    for (let i = 0; i < nWords; i++)
        words[i] = r.u32();
    if (codec === 0) {
        if (nWords !== count)
            throw Error(`a Null-codec packet of ${count} values holds ${nWords} words`);
        return Int32Array.from(words, w => w | 0);
    }
    const bits = new WordBits(words, nBits);
    if (codec === 1)
        return bitlength2(bits, count);
    const context = readContextMk2(r);
    const oob = readInt32CDP2(r, depth + 1);
    return arithmetic(bits, count, context, oob);
}

/**
 * The Mk. 2 Bitlength codec: a fixed width (the minimum and maximum, then each value biased by the minimum) or a
 * variable width (a mean, then runs of values each run after its width change). The reference's text (Appendix C § 2)
 * gives the Mk. 1 prefix-code form; the Mk. 2 layout is as JT 9 files hold it, which TKJT reads the same way.
 */
function bitlength2(b, count) {
    const out = new Int32Array(count);
    if (!b.bits(1)) {
        const minBits = b.bits(6), maxBits = b.bits(6);
        const min = b.signed(minBits), max = b.signed(maxBits);
        let range = max - min;
        if (range <= 0) {
            out.fill(min);
            return out;
        }
        let width = 1;
        for (range >>>= 1; range; range >>>= 1)
            width++;
        for (let i = 0; i < count; i++)
            out[i] = b.bits(width) + min;
        return out;
    }
    const mean = b.signed(32), chgBits = b.bits(3), runBits = b.bits(3);
    const maxDecr = -(1 << (chgBits - 1)), maxIncr = (1 << (chgBits - 1)) - 1;
    let width = 0, i = 0;
    while (i < count) {
        let change;
        do {
            change = b.signed(chgBits);
            width += change;
        } while (change === maxDecr || change === maxIncr);
        if (width < 0 || width > 32)
            throw Error(`the Bitlength codec's field width went to ${width} bits`);
        const run = b.bits(runBits);
        if (i + run > count)
            throw Error(`the Bitlength codec decoded a run past its ${count} values`);
        for (let k = 0; k < run; k++)
            out[i++] = width > 0 ? b.signed(width) + mean : mean;
    }
    return out;
}

/** An Int32 Probability Context Mk. 2 (§ 8.1.2.1): its entries in order, the escape symbol -2 among them. */
function readContextMk2(r) {
    const b = new ByteBits(r);
    const n = b.bits(16), symBits = b.bits(6), occBits = b.bits(6), valBits = b.bits(6);
    let min = b.bits(32);
    min = min | 0;
    const entries = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
        const symbol = b.bits(symBits) - 2, occ = b.bits(occBits), value = (b.bits(valBits) + min) | 0;
        entries.push({ symbol, occ, value });
        total += occ;
    }
    b.end();
    if (!total)
        throw Error('a probability context holds no occurrences');
    return { entries, total };
}

/** The Arithmetic codec (Appendix C § 3), 16-bit range coding over one context; an escape takes the next OOB value. */
function arithmetic(b, count, ctx, oob) {
    const out = new Int32Array(count);
    let low = 0, high = 0xffff, code = b.bits(16), o = 0;
    for (let i = 0; i < count;) {
        const range = high - low + 1;
        const target = Math.floor(((code - low + 1) * ctx.total - 1) / range);
        let k = 0, symHigh = ctx.entries[0].occ;
        while (symHigh <= target) {
            k++;
            if (k >= ctx.entries.length)
                throw Error('the Arithmetic codec decoded a count past its probability context');
            symHigh += ctx.entries[k].occ;
        }
        const e = ctx.entries[k], symLow = symHigh - e.occ;
        if (e.symbol !== -2)
            out[i++] = e.value;
        else {
            if (o >= oob.length)
                throw Error('the Arithmetic codec escaped more values than its out-of-band packet holds');
            out[i++] = oob[o++];
        }
        high = (low + Math.floor((range * symHigh) / ctx.total) - 1) & 0xffff;
        low = (low + Math.floor((range * symLow) / ctx.total)) & 0xffff;
        if (((high ^ low) & 0x8000) === 0) {
            let shift = 1;
            for (let m = ~(high ^ low) & 0xffff; m & 0x4000; m = (m << 1) & 0xffff)
                shift++;
            low = (low << shift) & 0xffff;
            high = ((high << shift) | ((1 << shift) - 1)) & 0xffff;
            code = ((code << shift) | b.bits(shift)) & 0xffff;
        }
        if ((high & 0x4000) === 0 && (low & 0x4000) !== 0) {
            let shift = 1;
            for (let m = 0x2000; (high & m) === 0 && (low & m) !== 0; m >>= 1)
                shift++;
            low = (low << shift) & 0xffff;
            high = ((high << shift) | ((1 << shift) - 1)) & 0xffff;
            code = ((code << shift) | b.bits(shift)) & 0xffff;
            low &= 0x7fff;
            high |= 0x8000;
            code ^= 0x8000;
        }
    }
    return out;
}

/* ---- JT 10: the third-generation Int32 Compressed Data Packet (JT V10.5 Format Description § 10.2.1, Annex B) ---- */

/** The nibbler's group width: Annex B names `cNibbleWidth` without its value; 4 is the one JT 10 files' hashes confirm. */
const NIBBLE = 4;

/**
 * One JT 10 Int32 Compressed Data Packet → Int32Array: Null, Bitlength (fixed or run-length variable width, its
 * bounds as nibbler integers), Arithmetic (one context; an escape takes the next out-of-band value), Chopper and
 * Move-to-Front. `external`: the segment is LZMA-compressed whole, so out-of-band values are stored plain.
 */
export function readInt32CDP3(r, external = false, depth = 0) {
    if (depth > 8)
        throw Error('an Int32 compressed data packet nests deeper than eight (JT 10 allows eight)');
    const count = r.i32();
    if (count < 0 || count > 1 << 28)
        throw Error(`an Int32 compressed data packet says it holds ${count} values`);
    if (count === 0)
        return new Int32Array(0);
    const codec = r.u8();
    if (codec === 4) {
        const chop = r.u8(), bias = r.i32(), span = r.u8();
        const msb = readInt32CDP3(r, external, depth + 1), lsb = readInt32CDP3(r, external, depth + 1);
        if (msb.length !== count || lsb.length !== count)
            throw Error(`a Chopper packet of ${count} values holds fields of ${msb.length} and ${lsb.length}`);
        const out = new Int32Array(count), shift = span - chop;
        for (let i = 0; i < count; i++)
            out[i] = ((msb[i] << shift) | lsb[i]) + bias;
        return out;
    }
    if (codec === 5) {
        const values = readInt32CDP3(r, external, depth + 1), offsets = readInt32CDP3(r, external, depth + 1);
        return moveToFront(values, offsets, count);
    }
    if (codec !== 0 && codec !== 1 && codec !== 3)
        throw new JtRefusal('codec', `a JT 10 Int32 compressed data packet of codec type ${codec}: JT 10 defines Null (0), Bitlength (1), Arithmetic (3), Chopper (4) and Move-to-Front (5)`);
    const nBits = r.i32();
    if (nBits < 0)
        throw Error(`an Int32 compressed data packet says its CodeText is ${nBits} bits`);
    const nWords = (nBits + 31) >>> 5; // the CodeText's words follow with no count, as in JT 9
    r.need(4 * nWords, 'a CodeText');
    const words = new Uint32Array(nWords);
    for (let i = 0; i < nWords; i++)
        words[i] = r.u32();
    if (codec === 0) {
        if (nWords !== count)
            throw Error(`a Null-codec packet of ${count} values holds ${nWords} words`);
        return Int32Array.from(words, w => w | 0);
    }
    const bits = new WordBits(words, nBits);
    if (codec === 1)
        return bitlength3(bits, count);
    const context = readContext3(r);
    let oob;
    // Out-of-band values follow only a context that holds an escape entry (as JT 10 files are written).
    if (!context.entries.some(e => e.symbol === -2))
        oob = new Int32Array(0);
    else if (external) {
        const n = r.i32();
        r.need(4 * Math.max(0, n), 'out-of-band values');
        oob = Int32Array.from({ length: n }, () => r.i32());
    }
    else
        oob = readInt32CDP3(r, external, depth + 1);
    return arithmetic(bits, count, context, oob);
}

/** A nibbler integer: 4-bit groups, least significant first, each followed by a bit that says another follows. */
function nibbler(b) {
    let v = 0, n = 0, more;
    do {
        v |= b.bits(NIBBLE) << (n * NIBBLE);
        more = b.bits(1);
        n++;
        if (n * NIBBLE > 40)
            throw Error('a nibbler integer longer than 32 bits');
    } while (more);
    const width = n * NIBBLE;
    return width < 32 ? (v << (32 - width)) >> (32 - width) : v | 0;
}

/** The JT 10 Bitlength codec (Annex B § B.2): fixed width between nibbler bounds, or runs under a nibbler mean. */
function bitlength3(b, count) {
    const out = new Int32Array(count);
    if (!b.bits(1)) {
        const min = nibbler(b), max = nibbler(b);
        const span = (max - min) >>> 0, width = span ? 32 - Math.clz32(span) : 0;
        for (let i = 0; i < count; i++)
            out[i] = (b.bits(width) + min) | 0;
        return out;
    }
    const mean = nibbler(b);
    let width = 0, i = 0;
    while (i < count) {
        let change;
        do {
            change = b.signed(4);
            width += change;
        } while (change === -8 || change === 7);
        if (width < 0 || width > 32)
            throw Error(`the Bitlength codec's field width went to ${width} bits`);
        const run = b.bits(4);
        if (i + run > count)
            throw Error(`the Bitlength codec decoded a run past its ${count} values`);
        for (let k = 0; k < run; k++)
            out[i++] = (b.signed(width) + mean) | 0;
    }
    return out;
}

/** A JT 10 Int32 Probability Context: an escape flag, an occurrence count and a value per entry. */
function readContext3(r) {
    const b = new ByteBits(r);
    const n = b.bits(16), occBits = b.bits(6), valBits = b.bits(7);
    const min = b.bits(32) | 0;
    const entries = [];
    let total = 0;
    for (let i = 0; i < n; i++) {
        const escape = b.bits(1), occ = b.bits(occBits), value = (b.bits(valBits) + min) | 0;
        entries.push({ symbol: escape ? -2 : i, occ, value });
        total += occ;
    }
    b.end();
    if (!total)
        throw Error('a probability context holds no occurrences');
    return { entries, total };
}

/** The Move-to-Front pseudo-codec: an offset into the 16 most recent values, or an escape that takes the next new value. */
function moveToFront(values, offsets, count) {
    if (offsets.length !== count)
        throw Error(`a Move-to-Front packet of ${count} values holds ${offsets.length} offsets`);
    const window = [], out = new Int32Array(count);
    let next = 0;
    for (let i = 0; i < count; i++) {
        const o = offsets[i];
        let v;
        if (o < 0 || o >= window.length) {
            if (next >= values.length)
                throw Error('a Move-to-Front packet escaped more values than it holds');
            v = values[next++];
        }
        else {
            v = window[o];
            window.splice(o, 1);
        }
        window.unshift(v);
        if (window.length > 16)
            window.pop();
        out[i] = v;
    }
    return out;
}

/** One Int32 packet of generation `gen` (2: JT 9's Mk. 2; 3: JT 10's). */
export const readPacket = (r, gen, external) => (gen === 3 ? readInt32CDP3(r, external) : readInt32CDP2(r));

/** The residual predictors (Appendix C § 1.3): the first four values are primers. In place; returns the array. */
export function unpack(values, predictor) {
    if (predictor === 'null')
        return values;
    for (let i = 4; i < values.length; i++) {
        const v1 = values[i - 1], v2 = values[i - 2], v4 = values[i - 4], d = v2 - v4;
        const p = predictor === 'lag1' || predictor === 'xor1' ? v1
            : predictor === 'lag2' || predictor === 'xor2' ? v2
                : predictor === 'stride1' ? v1 + (v1 - v2)
                    : predictor === 'stride2' ? v2 + d
                        : predictor === 'stripIndex' ? v2 + (d > -8 && d < 8 ? d : 2)
                            : predictor === 'ramp' ? i : NaN;
        values[i] = predictor.startsWith('xor') ? values[i] ^ p : (values[i] + p) | 0;
    }
    return values;
}

/* ---- Appendix D: Bob Jenkins' 1996 hash (public domain), over U32 words and over U16 values ---- */
function mix(a, b, c) {
    a = (a - b - c) ^ (c >>> 13); b = (b - c - a) ^ (a << 8); c = (c - a - b) ^ (b >>> 13);
    a = (a - b - c) ^ (c >>> 12); b = (b - c - a) ^ (a << 16); c = (c - a - b) ^ (b >>> 5);
    a = (a - b - c) ^ (c >>> 3); b = (b - c - a) ^ (a << 10); c = (c - a - b) ^ (b >>> 15);
    return [a | 0, b | 0, c | 0];
}
/** hash32: Jenkins' hash2, the key as U32 words. */
export function hash32(words, seed) {
    let a = 0x9e3779b9 | 0, b = a, c = seed | 0, k = 0, len = words.length;
    while (len >= 3) {
        a = (a + words[k]) | 0; b = (b + words[k + 1]) | 0; c = (c + words[k + 2]) | 0;
        [a, b, c] = mix(a, b, c);
        k += 3;
        len -= 3;
    }
    c = (c + words.length) | 0;
    if (len === 2)
        b = (b + words[k + 1]) | 0;
    if (len >= 1)
        a = (a + words[k]) | 0;
    return mix(a, b, c)[2] >>> 0;
}
/** jthash16: Jenkins' hash3, the key as U16 values. */
export function hash16(shorts, seed) {
    let a = 0x9e3779b9 | 0, b = a, c = seed | 0, k = 0, len = shorts.length;
    const s = i => shorts[i] & 0xffff;
    while (len >= 6) {
        a = (a + s(k) + (s(k + 1) << 16)) | 0; b = (b + s(k + 2) + (s(k + 3) << 16)) | 0; c = (c + s(k + 4) + (s(k + 5) << 16)) | 0;
        [a, b, c] = mix(a, b, c);
        k += 6;
        len -= 6;
    }
    c = (c + shorts.length) | 0;
    if (len >= 5) c = (c + (s(k + 4) << 16)) | 0;
    if (len >= 4) b = (b + (s(k + 3) << 16)) | 0;
    if (len >= 3) b = (b + s(k + 2)) | 0;
    if (len >= 2) a = (a + (s(k + 1) << 16)) | 0;
    if (len >= 1) a = (a + s(k)) | 0;
    return mix(a, b, c)[2] >>> 0;
}

/* ---- vertex records (§ 8.1.4, § 8.1.5) ---- */
const f32Bits = new DataView(new ArrayBuffer(4));
const bitsToF32 = u => { f32Bits.setUint32(0, u >>> 0); return f32Bits.getFloat32(0); };
const f32ToBits = f => { f32Bits.setFloat32(0, f); return f32Bits.getUint32(0); };

/** Uniform Quantizer Data: min, max, bits. */
function quantizer(r) {
    return { min: r.f32(), max: r.f32(), bits: r.u8() };
}
/** A code back to its value: the inverse of § 8.2.1's quantization. */
function dequantize(code, q) {
    const maxCode = q.bits < 32 ? 2 ** q.bits - 1 : 0xffffffff;
    return q.min + ((code >>> 0) * (q.max - q.min)) / maxCode;
}

/**
 * A Compressed Vertex Coordinate Array → { values: Float64Array (n × components), components, quantized, hashOk }.
 * Quantized: one packet of codes per component (Lag1). Unquantized, JT 9: per component, the exponents (with the sign)
 * and the mantissae of the IEEE single (Lag1), joined; JT 10: per component, the IEEE single's bits as one integer (Lag1).
 */
export function readVertexCoordinates(r, gen = 2, external = false) {
    const n = r.i32(), comps = r.u8();
    if (n < 0 || comps < 1 || comps > 4)
        throw Error(`a vertex coordinate array of ${n} vertices with ${comps} components`);
    const q = [quantizer(r), quantizer(r), quantizer(r)];
    const values = new Float64Array(n * comps);
    const packet = () => readPacket(r, gen, external);
    let hash = 0;
    if (q[0].bits > 0) {
        for (let c = 0; c < comps; c++) {
            const codes = unpack(packet(), 'lag1');
            if (codes.length !== n)
                throw Error(`vertex coordinate codes hold ${codes.length} values for ${n} vertices`);
            const qc = q[Math.min(c, 2)];
            for (let i = 0; i < n; i++)
                values[i * comps + c] = dequantize(codes[i], qc);
            hash = hash32(Uint32Array.from(codes, v => v >>> 0), hash);
        }
    }
    else {
        for (let c = 0; c < comps; c++) {
            if (gen === 3) {
                const raw = unpack(packet(), 'lag1');
                if (raw.length !== n)
                    throw Error(`binary vertex coordinates hold ${raw.length} values for ${n} vertices`);
                for (let i = 0; i < n; i++)
                    values[i * comps + c] = bitsToF32(raw[i]);
                // JT 10 files hash each component's array whole (the 10.5 pseudo-code hashes value by value).
                hash = hash32(Uint32Array.from(raw, v => v >>> 0), hash);
                continue;
            }
            const exp = unpack(packet(), 'lag1'), mant = unpack(packet(), 'lag1');
            if (exp.length !== n || mant.length !== n)
                throw Error(`vertex coordinate exponents and mantissae hold ${exp.length} and ${mant.length} values for ${n} vertices`);
            for (let i = 0; i < n; i++)
                values[i * comps + c] = bitsToF32((exp[i] << 23) | mant[i]);
        }
        if (gen !== 3)
            for (let c = 0; c < comps; c++)
                for (let i = 0; i < n; i++)
                    hash = hash32([f32ToBits(values[i * comps + c])], hash);
    }
    const stored = r.u32();
    return { values, components: comps, count: n, quantized: q[0].bits > 0, bits: q[0].bits, hashOk: stored === hash };
}

/** The Deering normal codec's tables (§ 8.2.4), 13 bits: the sextant's theta and psi angles. */
let deering = null;
function deeringTables() {
    if (deering)
        return deering;
    const size = 1 << 13, maxPsi = 0.615479709;
    const theta = new Float64Array(size + 1), psi = new Float64Array(size + 1);
    for (let i = 0; i <= size; i++) {
        theta[i] = Math.asin(Math.tan((maxPsi * (size - i)) / size));
        psi[i] = (maxPsi * i) / size;
    }
    deering = { theta, psi, bits: 13 };
    return deering;
}

/** One Deering normal from its sextant, octant and two angle codes of `bits` bits. */
function deeringNormal(t, bits, s, o, theta, psi) {
    const shift = t.bits - bits;
    const th = t.theta[(theta + (s & 1)) << shift], ps = t.psi[psi << shift];
    if (th === undefined || ps === undefined)
        throw Error('a Deering normal code is past the codec\'s table');
    const x = Math.cos(ps) * Math.cos(th), y = Math.sin(ps), z = Math.cos(ps) * Math.sin(th);
    const v = s === 1 ? [z, y, x] : s === 2 ? [y, z, x] : s === 3 ? [y, x, z] : s === 4 ? [z, x, y] : s === 5 ? [x, z, y] : [x, y, z];
    return [o & 4 ? v[0] : -v[0], o & 2 ? v[1] : -v[1], o & 1 ? v[2] : -v[2]];
}

/**
 * A Compressed Vertex Normal Array → { values: Float64Array (n × 3), count, hashOk }. Deering-coded: JT 9 stores the
 * sextant, octant, theta and psi codes in four packets; JT 10 packs them in one code (octant, sextant, theta, psi from
 * the top). Unquantized: JT 9 the exponents and mantissae, JT 10 the IEEE single's bits, per component.
 */
export function readVertexNormals(r, gen = 2, external = false) {
    const n = r.i32(), comps = r.u8(), bits = r.u8();
    if (n < 0 || comps !== 3)
        throw Error(`a vertex normal array of ${n} normals with ${comps} components`);
    const values = new Float64Array(n * 3);
    const packet = () => readPacket(r, gen, external);
    let hash = 0;
    if (bits > 0) {
        if (bits > 13)
            throw Error(`a Deering normal array of ${bits} bits; the codec's table has 13`);
        const t = deeringTables();
        if (gen === 3) {
            const codes = packet();
            if (codes.length !== n)
                throw Error(`Deering normal codes hold ${codes.length} values for ${n} normals`);
            const m = (1 << bits) - 1;
            for (let i = 0; i < n; i++) {
                const c = codes[i] >>> 0;
                values.set(deeringNormal(t, bits, (c >>> (2 * bits)) & 7, (c >>> (3 + 2 * bits)) & 7, (c >>> bits) & m, c & m), i * 3);
            }
            hash = hash32(Uint32Array.from(codes, v => v >>> 0), hash);
        }
        else {
            const [sextant, octant, thetaC, psiC] = [packet(), packet(), packet(), packet()];
            if ([sextant, octant, thetaC, psiC].some(a => a.length !== n))
                throw Error(`Deering normal codes do not hold ${n} values each`);
            for (let i = 0; i < n; i++)
                values.set(deeringNormal(t, bits, sextant[i], octant[i], thetaC[i], psiC[i]), i * 3);
            for (const a of [sextant, octant, thetaC, psiC])
                hash = hash32(Uint32Array.from(a, v => v >>> 0), hash);
        }
    }
    else {
        for (let c = 0; c < 3; c++) {
            if (gen === 3) {
                const raw = packet();
                if (raw.length !== n)
                    throw Error(`binary vertex normals hold ${raw.length} values for ${n} normals`);
                for (let i = 0; i < n; i++)
                    values[i * 3 + c] = bitsToF32(raw[i]);
                // As the coordinates: each component's array hashed whole; no predictor (the text names Lag1, the
                // packet's type does not, and the files use none).
                hash = hash32(Uint32Array.from(raw, v => v >>> 0), hash);
                continue;
            }
            const exp = packet(), mant = packet();
            if (exp.length !== n || mant.length !== n)
                throw Error(`vertex normal exponents and mantissae hold ${exp.length} and ${mant.length} values for ${n} normals`);
            for (let i = 0; i < n; i++)
                values[i * 3 + c] = bitsToF32((exp[i] << 23) | mant[i]);
        }
        if (gen !== 3)
            for (let c = 0; c < 3; c++)
                for (let i = 0; i < n; i++)
                    hash = hash32([f32ToBits(values[i * 3 + c])], hash);
    }
    const stored = r.u32();
    return { values, count: n, hashOk: stored === hash };
}

/* ---- Appendix E: the polygon mesh topology decoder ---- */

/**
 * Topologically Compressed Rep Data (JT 9.5 § 7.2.2.1.2.5, JT 10.5 § 6.1): the symbol arrays of the dual mesh and its
 * composite hash. A face attribute mask of context 7 is 64 bits: JT 9 stores them as 30 + 30 + 4 bits, JT 10 as 32 +
 * 32. Both references list the High-Degree Face Attribute Masks as a plain VecU32; the files hold a packet there, as
 * TKJT reads JT 9 too.
 */
export function readTopology(r, gen = 2, external = false) {
    const packet = () => readPacket(r, gen, external);
    const deg = Array.from({ length: 8 }, packet);
    const valence = packet(), group = packet(), flags = unpack(packet(), 'lag1');
    const masks = Array.from({ length: 8 }, packet);
    const mask8Mid = packet(), mask8Top = gen === 3 ? new Int32Array(0) : packet(), masksLarge = packet();
    const splitFace = unpack(packet(), 'lag1'), splitPos = packet();
    const stored = r.u32();
    let h = 0;
    const u = a => Uint32Array.from(a, v => v >>> 0);
    for (const d of deg)
        h = hash32(u(d), h);
    h = hash32(u(valence), h);
    h = hash32(u(group), h);
    h = hash16(flags, h);
    for (let i = 0; i < 7; i++)
        h = hash32(u(masks[i]), h);
    for (const a of gen === 3 ? [masks[7], mask8Mid, masksLarge, splitFace, splitPos] : [masks[7], mask8Mid, mask8Top, masksLarge, splitFace, splitPos])
        h = hash32(u(a), h);
    return { deg, valence, group, flags, masks, mask8Mid, mask8Top, masksLarge, splitFace, splitPos, maskSplit: gen === 3 ? 32 : 30, hashOk: stored === h };
}

/**
 * The dual mesh decoded (Appendix E's MeshCodec and MeshDecoder, written here from its description): its vertices are
 * the primal polygons, its faces the primal (topological) vertices. → { polygons: [{ vertices, attrs, group }], cover,
 * dualFaces, attrs }: each primal polygon's topological vertices in order, the vertex attribute record of each corner,
 * its face group; cover polygons (added by the writer to close the mesh) are left out and counted.
 */
export function decodeTopology(t) {
    const read = { deg: new Array(8).fill(0), mask: new Array(8).fill(0), val: 0, grp: 0, flag: 0, lrg: 0, sf: 0, sp: 0 };
    // Dual vertices (primal polygons) and dual faces (primal vertices), each slot list in one flat array.
    const vVal = [], vFlags = [], vGrp = [], vFI = [], vtxFace = [];
    const fDeg = [], fEmpty = [], fAttrs = [], fVI = [], fAI = [], faceVtx = [], faceAttr = [], faceMask = [];
    let attrCounter = 0;
    const active = [], removed = new Set();
    const IncMod = (v, n) => (v + 1 === n ? 0 : v + 1);
    const DecMod = (v, n) => (v === 0 ? n - 1 : v - 1);
    const face = (v, s) => vtxFace[vFI[v] + s];
    const vtx = (f, s) => faceVtx[fVI[f] + s];
    const setVtxFace = (v, s, f) => { vtxFace[vFI[v] + s] = f; };
    const setFaceVtx = (f, s, v) => {
        const i = fVI[f] + s;
        if (faceVtx[i] !== v)
            fEmpty[f]--;
        faceVtx[i] = v;
    };
    const findVtxSlot = (f, v) => {
        for (let s = 0; s < fDeg[f]; s++)
            if (faceVtx[fVI[f] + s] === v)
                return s;
        return -1;
    };
    const findFaceSlot = (v, f) => {
        for (let s = 0; s < vVal[v]; s++)
            if (vtxFace[vFI[v] + s] === f)
                return s;
        return -1;
    };
    const ioVtx = () => {
        if (read.val >= t.valence.length)
            return -1;
        const val = t.valence[read.val++];
        if (val < 1)
            throw Error(`a dual vertex of valence ${val}`);
        const v = vVal.length;
        vVal.push(val);
        vFI.push(vtxFace.length);
        for (let i = 0; i < val; i++)
            vtxFace.push(-1);
        vGrp.push(read.grp < t.group.length ? t.group[read.grp++] : -1);
        vFlags.push(read.flag < t.flags.length ? t.flags[read.flag++] : 0);
        return v;
    };
    const faceContext = v => {
        const val = vVal[v];
        let known = 0, total = 0;
        for (let i = 0; i < val; i++) {
            const f = face(v, i);
            if (f >= 0 && f < fDeg.length) {
                known++;
                total += fDeg[f];
            }
        }
        if (val === 3)
            return total < known * 6 ? 0 : total === known * 6 ? 1 : 2;
        if (val === 4)
            return total < known * 4 ? 3 : total === known * 4 ? 4 : 5;
        return val === 5 ? 6 : 7;
    };
    const maskBits = deg => {
        const bits = [];
        if (deg <= 64) {
            const k = t.maskSplit, c = Math.min(7, Math.max(0, deg - 2)), at = read.mask[c]++;
            const low = at < t.masks[c].length ? t.masks[c][at] >>> 0 : 0;
            const mid = c === 7 && at < t.mask8Mid.length ? t.mask8Mid[at] >>> 0 : 0;
            const top = c === 7 && at < t.mask8Top.length ? t.mask8Top[at] >>> 0 : 0;
            for (let i = 0; i < deg; i++)
                bits.push(i < k ? (low >>> i) & 1 : i < 2 * k ? (mid >>> (i - k)) & 1 : (top >>> (i - 2 * k)) & 1);
        }
        else {
            const words = (deg + 31) >>> 5;
            for (let i = 0; i < deg; i++)
                bits.push(read.lrg + (i >>> 5) < t.masksLarge.length ? (t.masksLarge[read.lrg + (i >>> 5)] >>> (i & 31)) & 1 : 0);
            read.lrg += words;
        }
        return bits;
    };
    const ioFace = v => {
        const c = faceContext(v);
        if (read.deg[c] >= t.deg[c].length)
            throw Error(`the dual mesh ran out of face degrees of context ${c}`);
        const deg = t.deg[c][read.deg[c]++];
        if (deg === 0)
            return -1;
        if (deg < 0)
            throw Error(`a dual face of degree ${deg}`);
        const f = fDeg.length, bits = maskBits(deg);
        const nAttrs = bits.reduce((s, b) => s + b, 0);
        fDeg.push(deg);
        fEmpty.push(deg);
        fAttrs.push(nAttrs);
        fVI.push(faceVtx.length);
        fAI.push(faceAttr.length);
        for (let i = 0; i < deg; i++) {
            faceVtx.push(-1);
            faceMask.push(bits[i]);
        }
        for (let i = 0; i < nAttrs; i++)
            faceAttr.push(attrCounter++);
        return f;
    };
    const addVtxToFace = (v, vSlot, f, fSlot) => {
        const ccw = IncMod(fSlot, fDeg[f]), cw = DecMod(fSlot, fDeg[f]);
        setFaceVtx(f, fSlot, v);
        const fp = vtx(f, cw);
        if (fp !== -1) {
            let ip = findFaceSlot(fp, f);
            const s = IncMod(vSlot, vVal[v]);
            if (face(v, s) === -1) {
                ip = DecMod(ip, vVal[fp]);
                setVtxFace(v, s, face(fp, ip));
            }
        }
        const fn = vtx(f, ccw);
        if (fn !== -1) {
            let inn = findFaceSlot(fn, f);
            const s = DecMod(vSlot, vVal[v]);
            if (face(v, s) === -1) {
                inn = IncMod(inn, vVal[fn]);
                setVtxFace(v, s, face(fn, inn));
            }
        }
    };
    const activateF = (v, vSlot) => {
        const f = ioFace(v);
        if (f >= 0) {
            setVtxFace(v, vSlot, f);
            setFaceVtx(f, 0, v);
            active.push(f);
            return f;
        }
        // A split: the face is one already active, at an offset from the queue's end, and a slot on it.
        if (read.sf >= t.splitFace.length || read.sp >= t.splitPos.length)
            throw Error('the dual mesh ran out of split face symbols');
        const offset = t.splitFace[read.sf++], pos = t.splitPos[read.sp++];
        if (offset < 1 || offset > active.length)
            throw Error(`a split face offset ${offset} outside the ${active.length} active faces`);
        const g = active[active.length - offset];
        if (pos < 0 || pos >= fDeg[g])
            throw Error(`a split position ${pos} outside a face of degree ${fDeg[g]}`);
        setVtxFace(v, vSlot, g);
        addVtxToFace(v, vSlot, g, pos);
        return g;
    };
    const completeF = (v, vSlot) => {
        const val = vVal[v];
        let vp = face(v, 0), jp = vSlot, i = 1, vn;
        while ((vn = face(v, i)) !== -1) {
            jp = DecMod(jp, fDeg[vp]);
            const v2 = vtx(vp, jp);
            if (v2 === -1)
                break;
            let jn = findVtxSlot(vn, v2);
            if (jn < 0)
                throw Error('the dual mesh lost a face around a vertex');
            jn = DecMod(jn, fDeg[vn]);
            addVtxToFace(v, i, vn, jn);
            vp = vn;
            jp = jn;
            i++;
            if (i >= val)
                return;
        }
        let last = i;
        vp = face(v, 0);
        jp = vSlot;
        i = val - 1;
        while ((vn = face(v, i)) !== -1) {
            jp = IncMod(jp, fDeg[vp]);
            const v2 = vtx(vp, jp);
            if (v2 === -1)
                break;
            let jn = findVtxSlot(vn, v2);
            if (jn < 0)
                throw Error('the dual mesh lost a face around a vertex');
            jn = IncMod(jn, fDeg[vn]);
            addVtxToFace(v, i, vn, jn);
            vp = vn;
            jp = jn;
            i--;
            if (i < last)
                return;
        }
        for (; last <= i; last++)
            activateF(v, last);
    };
    const nextActive = () => {
        while (active.length && removed.has(active[active.length - 1]))
            active.pop();
        let best = -1, lowest = Infinity;
        for (let i = active.length - 1; i >= Math.max(0, active.length - 16); i--) {
            const f = active[i];
            if (removed.has(f)) {
                active.splice(i, 1);
                continue;
            }
            if (fEmpty[f] < lowest) {
                lowest = fEmpty[f];
                best = f;
            }
        }
        return best;
    };
    const limit = t.valence.length;
    for (let seed; (seed = ioVtx()) !== -1;) {
        for (let i = 0; i < vVal[seed]; i++)
            activateF(seed, i);
        for (let f; (f = nextActive()) !== -1;) {
            let slot;
            while ((slot = findVtxSlot(f, -1)) !== -1) {
                const v = ioVtx();
                if (v === -1)
                    throw Error('the dual mesh ran out of vertex valences');
                setVtxFace(v, 0, f);
                addVtxToFace(v, 0, f, slot);
                completeF(v, slot);
            }
            removed.add(f);
        }
        if (vVal.length > limit)
            throw Error('the dual mesh made more vertices than it has valences');
    }
    for (let c = 0; c < 8; c++)
        if (read.deg[c] !== t.deg[c].length)
            throw Error(`the dual mesh left ${t.deg[c].length - read.deg[c]} face degree(s) of context ${c} unread`);
    if (read.sf !== t.splitFace.length || read.sp !== t.splitPos.length)
        throw Error('the dual mesh left split symbols unread');
    const vtxFaceAttr = (v, f) => {
        if (fAttrs[f] <= 0)
            return -1;
        let slot = fAttrs[f] - 1;
        for (let s = 0; s < fDeg[f]; s++) {
            if (faceMask[fVI[f] + s])
                slot++;
            if (slot >= fAttrs[f])
                slot -= fAttrs[f];
            if (faceVtx[fVI[f] + s] === v)
                return faceAttr[fAI[f] + slot];
        }
        return -1;
    };
    const polygons = [];
    let cover = 0;
    for (let v = 0; v < vVal.length; v++) {
        if (vGrp[v] < 0 || vFlags[v] & 1) {
            cover++;
            continue;
        }
        const vertices = [], attrs = [];
        for (let s = 0; s < vVal[v]; s++) {
            const f = face(v, s);
            vertices.push(f);
            attrs.push(f < 0 ? -1 : vtxFaceAttr(v, f));
        }
        polygons.push({ vertices, attrs, group: vGrp[v] });
    }
    return { polygons, cover, dualFaces: fDeg.length, attrs: attrCounter };
}
