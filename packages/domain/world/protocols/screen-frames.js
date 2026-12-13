/**
 * Screen frames: the pixels a computer's capture tool writes, read into one image shape, made smaller, compared and
 * written as PNG or baseline JPEG (docs/computer-use.md § frames; JPEG for a recording's video.mjpeg). Pure: zlib
 * comes in as an argument (`inflate`, `deflate`), so this module runs in a page and in the local host alike.
 *
 * An image is { width, height, data } with data RGBA, 4 bytes a pixel, rows top first. Each capture tool has its own
 * format and this module reads exactly that one:
 *   X11      `xwd -root -silent`         XWD, ZPixmap, 24 or 32 bits a pixel (parseXwd)
 *   Wayland  `grim -t ppm -`             binary PPM, P6, maxval 255 (parsePpm)
 *   macOS    `screencapture -x -t png`   PNG, 8 bits a channel, not interlaced (decodePng)
 *   Windows  PowerShell CopyFromScreen   BMP, 24 or 32 bits a pixel (parseBmp)
 * A format it cannot read is refused by name, never guessed.
 */
const fail = message => { throw Object.assign(Error(message), { status: 422 }); };

export function image(width, height, data = new Uint8Array(width * height * 4)) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1)
        fail(`an image is at least 1×1, not ${width}×${height}`);
    if (data.length !== width * height * 4)
        fail(`an image of ${width}×${height} has ${width * height * 4} bytes of RGBA, not ${data.length}`);
    return { width, height, data };
}

// ─── capture formats ──────────────────────────────────────────────────────────────────────────────────────────────

/** XWD (X Window Dump, version 7), the format `xwd` writes. Reads ZPixmap images of 24 or 32 bits a pixel. */
export function parseXwd(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b.length < 100)
        fail('xwd: too short to be an X window dump');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    // The header is written in the byte order of the X server that wrote it; version 7 tells which one.
    const le = dv.getUint32(4, false) !== 7;
    const u32 = o => dv.getUint32(o, le);
    if (u32(4) !== 7)
        fail('xwd: not an X window dump (version is not 7)');
    const headerSize = u32(0), format = u32(8), width = u32(16), height = u32(20);
    const byteOrder = u32(28), bpp = u32(44), bytesPerLine = u32(48), ncolors = u32(76);
    const masks = [u32(56), u32(60), u32(64)];
    if (format !== 2)
        fail(`xwd: only ZPixmap dumps are read (format ${format})`);
    if (bpp !== 32 && bpp !== 24)
        fail(`xwd: ${bpp} bits a pixel is not read (24 or 32)`);
    const start = headerSize + ncolors * 12, step = bpp / 8;
    if (b.length < start + bytesPerLine * height)
        fail('xwd: the pixel data is shorter than the header says');
    const shift = m => { let s = 0; while (m && !(m & 1)) { m >>>= 1; s++; } return s; };
    const [rs, gs, bs] = masks.map(shift);
    const out = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        const row = start + y * bytesPerLine;
        for (let x = 0; x < width; x++) {
            const o = row + x * step;
            const px = step === 4
                ? (byteOrder === 0 ? (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0 : (b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]) >>> 0)
                : (byteOrder === 0 ? b[o] | b[o + 1] << 8 | b[o + 2] << 16 : b[o] << 16 | b[o + 1] << 8 | b[o + 2]);
            const i = (y * width + x) * 4;
            out[i] = (px & masks[0]) >>> rs;
            out[i + 1] = (px & masks[1]) >>> gs;
            out[i + 2] = (px & masks[2]) >>> bs;
            out[i + 3] = 255;
        }
    }
    return image(width, height, out);
}

/** Binary PPM (P6, maxval 255), what `grim -t ppm` writes. */
export function parsePpm(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let i = 0;
    const token = () => {
        while (i < b.length) {
            if (b[i] === 35)
                while (i < b.length && b[i] !== 10)
                    i++; // a comment line
            else if (b[i] === 32 || b[i] === 10 || b[i] === 13 || b[i] === 9)
                i++;
            else
                break;
        }
        let s = '';
        while (i < b.length && !(b[i] === 32 || b[i] === 10 || b[i] === 13 || b[i] === 9))
            s += String.fromCharCode(b[i++]);
        return s;
    };
    if (token() !== 'P6')
        fail('ppm: only binary PPM (P6) is read');
    const width = Number(token()), height = Number(token()), max = Number(token());
    i++; // the one whitespace byte before the pixels
    if (max !== 255)
        fail(`ppm: only maxval 255 is read, not ${max}`);
    if (b.length < i + width * height * 3)
        fail('ppm: the pixel data is shorter than the header says');
    const out = new Uint8Array(width * height * 4);
    for (let p = 0, o = i; p < width * height; p++, o += 3) {
        out[p * 4] = b[o];
        out[p * 4 + 1] = b[o + 1];
        out[p * 4 + 2] = b[o + 2];
        out[p * 4 + 3] = 255;
    }
    return image(width, height, out);
}

/** BMP (BITMAPINFOHEADER or later, uncompressed or BI_BITFIELDS, 24 or 32 bits), what .NET's Bitmap.Save writes. */
export function parseBmp(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b[0] !== 0x42 || b[1] !== 0x4d)
        fail('bmp: not a bitmap (no BM signature)');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const offset = dv.getUint32(10, true), width = dv.getInt32(18, true), rawHeight = dv.getInt32(22, true);
    const bpp = dv.getUint16(28, true), compression = dv.getUint32(30, true);
    if (bpp !== 24 && bpp !== 32)
        fail(`bmp: ${bpp} bits a pixel is not read (24 or 32)`);
    if (compression !== 0 && compression !== 3)
        fail(`bmp: compression ${compression} is not read`);
    const height = Math.abs(rawHeight), topDown = rawHeight < 0, step = bpp / 8;
    const stride = Math.ceil(width * step / 4) * 4;
    if (b.length < offset + stride * height)
        fail('bmp: the pixel data is shorter than the header says');
    const out = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        const row = offset + (topDown ? y : height - 1 - y) * stride;
        for (let x = 0; x < width; x++) {
            const o = row + x * step, i = (y * width + x) * 4;
            out[i] = b[o + 2];
            out[i + 1] = b[o + 1];
            out[i + 2] = b[o];
            out[i + 3] = 255;
        }
    }
    return image(width, height, out);
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();
function crc32(bytes, start = 0, end = bytes.length) {
    let c = 0xffffffff;
    for (let i = start; i < end; i++)
        c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

/**
 * PNG → image. Reads 8-bit grayscale, gray+alpha, RGB, RGBA and palette images, not interlaced (what screenshot
 * tools write). `inflate` is zlib's inflate (node:zlib inflateSync, or a page's DecompressionStream wrapper).
 */
export function decodePng(bytes, inflate) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!PNG_SIGNATURE.every((v, i) => b[i] === v))
        fail('png: not a PNG (no signature)');
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let o = 8, width = 0, height = 0, depth = 0, color = 0, interlace = 0, palette = null, trns = null;
    const idat = [];
    while (o + 8 <= b.length) {
        const len = dv.getUint32(o), type = String.fromCharCode(b[o + 4], b[o + 5], b[o + 6], b[o + 7]), data = b.subarray(o + 8, o + 8 + len);
        if (type === 'IHDR') {
            width = dv.getUint32(o + 8);
            height = dv.getUint32(o + 12);
            depth = b[o + 16];
            color = b[o + 17];
            interlace = b[o + 20];
        }
        else if (type === 'PLTE')
            palette = data;
        else if (type === 'tRNS')
            trns = data;
        else if (type === 'IDAT')
            idat.push(data);
        else if (type === 'IEND')
            break;
        o += 12 + len;
    }
    if (depth !== 8)
        fail(`png: only 8 bits a channel is read, not ${depth}`);
    if (interlace)
        fail('png: interlaced images are not read');
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
    if (!channels)
        fail(`png: colour type ${color} is not read`);
    const joined = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
    idat.reduce((at, d) => (joined.set(d, at), at + d.length), 0);
    const raw = inflate(joined), stride = width * channels, px = new Uint8Array(stride * height);
    for (let y = 0; y < height; y++) {
        const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
        for (let x = 0; x < stride; x++) {
            const a = x >= channels ? px[dst + x - channels] : 0, up = y ? px[dst - stride + x] : 0, c = y && x >= channels ? px[dst - stride + x - channels] : 0;
            const v = raw[src + x];
            px[dst + x] = f === 0 ? v : f === 1 ? v + a : f === 2 ? v + up : f === 3 ? v + ((a + up) >> 1) : v + paeth(a, up, c);
        }
    }
    const out = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p++) {
        const s = p * channels, d = p * 4;
        if (color === 0 || color === 4) {
            out[d] = out[d + 1] = out[d + 2] = px[s];
            out[d + 3] = color === 4 ? px[s + 1] : 255;
        }
        else if (color === 3) {
            const k = px[s];
            out[d] = palette[k * 3];
            out[d + 1] = palette[k * 3 + 1];
            out[d + 2] = palette[k * 3 + 2];
            out[d + 3] = trns && k < trns.length ? trns[k] : 255;
        }
        else {
            out[d] = px[s];
            out[d + 1] = px[s + 1];
            out[d + 2] = px[s + 2];
            out[d + 3] = color === 6 ? px[s + 3] : 255;
        }
    }
    return image(width, height, out);
}
function paeth(a, b, c) {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** image → PNG (RGB, filter "up" on every row: small and fast for screens). `deflate` is zlib's deflate. */
export function encodePng(img, deflate) {
    const { width, height, data } = img, stride = width * 3, raw = new Uint8Array((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const row = y * (stride + 1);
        raw[row] = 2;
        for (let x = 0; x < width; x++) {
            const s = (y * width + x) * 4, d = row + 1 + x * 3;
            for (let k = 0; k < 3; k++)
                raw[d + k] = data[s + k] - (y ? data[s - width * 4 + k] : 0);
        }
    }
    return pngFile(width, height, 8, 2, deflate(raw));
}
/** A PNG file of one IDAT: the header of an image `bitDepth` bits a sample, `colorType` (0 grey, 2 RGB), and `z` its deflated rows. */
function pngFile(width, height, bitDepth, colorType, z) {
    const chunk = (type, body) => {
        const c = new Uint8Array(12 + body.length), dv = new DataView(c.buffer);
        dv.setUint32(0, body.length);
        for (let i = 0; i < 4; i++)
            c[4 + i] = type.charCodeAt(i);
        c.set(body, 8);
        dv.setUint32(8 + body.length, crc32(c, 4, 8 + body.length));
        return c;
    };
    const ihdr = new Uint8Array(13), hv = new DataView(ihdr.buffer);
    hv.setUint32(0, width);
    hv.setUint32(4, height);
    ihdr.set([bitDepth, colorType, 0, 0, 0], 8);
    const parts = [new Uint8Array(PNG_SIGNATURE), chunk('IHDR', ihdr), chunk('IDAT', z), chunk('IEND', new Uint8Array(0))];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
    return out;
}
/**
 * A depth picture → a 16-bit greyscale PNG of millimetres, the form a depth camera's frames take (a RealSense's z16):
 * each pixel its distance along the camera's axis rounded to the millimetre, 0 where nothing is or where it is past
 * 65535 mm. `depth`: one number a pixel (mm; Infinity where nothing is), rows top first. `deflate` is zlib's deflate;
 * it may answer a promise (a Worker's CompressionStream), so this does.
 */
export async function encodeDepthPng(depth, width, height, deflate) {
    const stride = width * 2, raw = new Uint8Array((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const row = y * (stride + 1);
        raw[row] = 0;
        for (let x = 0; x < width; x++) {
            const d = depth[y * width + x], v = Number.isFinite(d) && d > 0 && d <= 65535 ? Math.round(d) : 0;
            raw[row + 1 + x * 2] = v >> 8;
            raw[row + 2 + x * 2] = v & 255;
        }
    }
    return pngFile(width, height, 16, 0, await deflate(raw));
}

// ─── JPEG (baseline) ─────────────────────────────────────────────────────────────────────────────────────────────

// ITU T.81 Annex K: the example quantization tables (scaled by quality as libjpeg does) and the typical Huffman tables.
const Q_LUMA = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const Q_CHROMA = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array(32).fill(99)];
const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const HUFFMAN = {
    dcLuma: { bits: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    dcChroma: { bits: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] },
    acLuma: { bits: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d], values: [
        0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
        0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
        0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
        0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
        0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
        0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
        0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa] },
    acChroma: { bits: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77], values: [
        0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91,
        0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
        0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58,
        0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
        0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4,
        0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
        0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa] },
};
/** The canonical codes of a Huffman table: symbol → [code, length]. */
function huffmanCodes({ bits, values }) {
    const codes = new Array(256);
    let code = 0, k = 0;
    for (let len = 1; len <= 16; len++) {
        for (let i = 0; i < bits[len - 1]; i++)
            codes[values[k++]] = [code++, len];
        code <<= 1;
    }
    return codes;
}
const CODES = Object.fromEntries(Object.entries(HUFFMAN).map(([k, t]) => [k, huffmanCodes(t)]));
// COS[x * 8 + u] = C(u) / 2 · cos((2x + 1) u π / 16): one pass of the 8×8 forward DCT.
const COS = new Float64Array(64);
for (let x = 0; x < 8; x++)
    for (let u = 0; u < 8; u++)
        COS[x * 8 + u] = (u ? 1 : Math.SQRT1_2) / 2 * Math.cos((2 * x + 1) * u * Math.PI / 16);
const scaledTable = (base, quality) => {
    const q = Math.max(1, Math.min(100, Math.round(quality))), s = q < 50 ? 5000 / q : 200 - 2 * q;
    return base.map(v => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
};

/**
 * RGBA (4 bytes a pixel, rows top first) → a baseline JPEG: JFIF, YCbCr 4:2:0, 8-bit, the Annex K tables. `quality`
 * 1–100 scales the quantization as libjpeg does. Pure, no dependencies: the frames of a screen recording (video.mjpeg).
 */
export function encodeJpeg(rgba, width, height, quality = 75) {
    image(width, height, rgba);
    const qy = scaledTable(Q_LUMA, quality), qc = scaledTable(Q_CHROMA, quality);
    let out = new Uint8Array(65536 + width * height), n = 0;
    const byte = b => { if (n === out.length) {
        const grown = new Uint8Array(out.length * 2);
        grown.set(out);
        out = grown;
    } out[n++] = b; };
    const word = w => { byte(w >> 8 & 0xff); byte(w & 0xff); };
    const segment = (marker, body) => { byte(0xff); byte(marker); word(body.length + 2); body.forEach(byte); };
    byte(0xff); byte(0xd8);
    segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    segment(0xdb, [0, ...ZIGZAG.map(i => qy[i]), 1, ...ZIGZAG.map(i => qc[i])]);
    segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    for (const [cls, key] of [[0x00, 'dcLuma'], [0x10, 'acLuma'], [0x01, 'dcChroma'], [0x11, 'acChroma']])
        segment(0xc4, [cls, ...HUFFMAN[key].bits, ...HUFFMAN[key].values]);
    segment(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
    // The entropy-coded data: bits packed most significant first, each 0xFF byte followed by a stuffed 0x00.
    let acc = 0, used = 0;
    const put = (code, len) => {
        for (let i = len - 1; i >= 0; i--) {
            acc = acc << 1 | (code >> i & 1);
            if (++used === 8) {
                byte(acc);
                if (acc === 0xff)
                    byte(0);
                acc = 0;
                used = 0;
            }
        }
    };
    const block = new Float64Array(64), tmp = new Float64Array(64), coef = new Int32Array(64);
    const size = v => { let a = v < 0 ? -v : v, s = 0; while (a) { a >>= 1; s++; } return s; };
    const encodeBlock = (q, prev, dc, ac) => {
        for (let y = 0; y < 8; y++)
            for (let u = 0; u < 8; u++) {
                let s = 0;
                for (let x = 0; x < 8; x++)
                    s += block[y * 8 + x] * COS[x * 8 + u];
                tmp[y * 8 + u] = s;
            }
        for (let v = 0; v < 8; v++)
            for (let u = 0; u < 8; u++) {
                let s = 0;
                for (let y = 0; y < 8; y++)
                    s += tmp[y * 8 + u] * COS[y * 8 + v];
                coef[v * 8 + u] = Math.round(s / q[v * 8 + u]);
            }
        const diff = coef[0] - prev, ds = size(diff);
        put(...dc[ds]);
        if (ds)
            put(diff < 0 ? diff + (1 << ds) - 1 : diff, ds);
        let run = 0;
        for (let k = 1; k < 64; k++) {
            const c = coef[ZIGZAG[k]];
            if (!c) {
                run++;
                continue;
            }
            while (run > 15) {
                put(...ac[0xf0]);
                run -= 16;
            }
            const s = size(c);
            put(...ac[run << 4 | s]);
            put(c < 0 ? c + (1 << s) - 1 : c, s);
            run = 0;
        }
        if (run)
            put(...ac[0]);
        return coef[0];
    };
    // One MCU is 16×16 pixels: four luma blocks, then one Cb and one Cr block of the 2×2 means. Edges repeat the last pixel.
    const at = (x, y) => (Math.min(y, height - 1) * width + Math.min(x, width - 1)) * 4;
    const Y = new Float64Array(256), Cb = new Float64Array(256), Cr = new Float64Array(256);
    let py = 0, pb = 0, pr = 0;
    for (let my = 0; my < height; my += 16)
        for (let mx = 0; mx < width; mx += 16) {
            for (let y = 0; y < 16; y++)
                for (let x = 0; x < 16; x++) {
                    const i = at(mx + x, my + y), r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], j = y * 16 + x;
                    Y[j] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
                    Cb[j] = -0.168736 * r - 0.331264 * g + 0.5 * b;
                    Cr[j] = 0.5 * r - 0.418688 * g - 0.081312 * b;
                }
            for (const [ox, oy] of [[0, 0], [8, 0], [0, 8], [8, 8]]) {
                for (let y = 0; y < 8; y++)
                    for (let x = 0; x < 8; x++)
                        block[y * 8 + x] = Y[(oy + y) * 16 + ox + x];
                py = encodeBlock(qy, py, CODES.dcLuma, CODES.acLuma);
            }
            for (const [plane, which] of [[Cb, 'b'], [Cr, 'r']]) {
                for (let y = 0; y < 8; y++)
                    for (let x = 0; x < 8; x++) {
                        const j = y * 32 + x * 2;
                        block[y * 8 + x] = (plane[j] + plane[j + 1] + plane[j + 16] + plane[j + 17]) / 4;
                    }
                if (which === 'b')
                    pb = encodeBlock(qc, pb, CODES.dcChroma, CODES.acChroma);
                else
                    pr = encodeBlock(qc, pr, CODES.dcChroma, CODES.acChroma);
            }
        }
    if (used)
        put((1 << (8 - used)) - 1, 8 - used);
    byte(0xff); byte(0xd9);
    return out.slice(0, n);
}

/**
 * A baseline JPEG's components, as decoded samples (level-shifted back to 0–255, not converted to RGB):
 * { width, height, hmax, vmax, components: [{ id, h, v, blocksW, blocksH, dc, crop }] }. `dc` holds every block's mean
 * (blocksW × blocksH, rows first): the frame at 1/8 of the component's resolution, read without an inverse DCT.
 * `crop` ({ x, y, width, height } in frame pixels, on whole MCUs) is the only region decoded in full; each component's
 * `crop` is then { x, y, width, height, data } in its own samples. One scan holding every component, no restart
 * intervals: what `encodeJpeg` writes. packages/applets/model-training/pixels.py reads frames the same way, step for step.
 */
export function jpegPlanes(bytes, crop = null) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b[0] !== 0xff || b[1] !== 0xd8)
        throw Error('not a JPEG (no SOI)');
    const quant = [], tables = {};
    let frame = null, pos = 2;
    while (pos < b.length) {
        if (b[pos] !== 0xff)
            throw Error(`a JPEG segment does not start with FF at ${pos}`);
        const m = b[pos + 1];
        pos += 2;
        if (m === 0xff) {
            pos--;
            continue;
        }
        if (m === 0x01 || (m >= 0xd0 && m <= 0xd8))
            continue;
        if (m === 0xd9)
            break;
        const len = b[pos] << 8 | b[pos + 1], seg = b.subarray(pos + 2, pos + len);
        if (m === 0xdb)
            for (let i = 0; i < seg.length;) {
                const wide = seg[i] >> 4, id = seg[i] & 15, q = new Float64Array(64);
                i++;
                for (let k = 0; k < 64; k++, i += wide ? 2 : 1)
                    q[ZIGZAG[k]] = wide ? seg[i] << 8 | seg[i + 1] : seg[i];
                quant[id] = q;
            }
        else if (m === 0xc4)
            for (let i = 0; i < seg.length;) {
                const key = seg[i] >> 4 ? `a${seg[i] & 15}` : `d${seg[i] & 15}`, bits = [...seg.subarray(i + 1, i + 17)], n = bits.reduce((s, x) => s + x, 0);
                tables[key] = huffmanDecoder(bits, [...seg.subarray(i + 17, i + 17 + n)]);
                i += 17 + n;
            }
        else if (m === 0xc0 || m === 0xc1) {
            const comps = [];
            for (let k = 0; k < seg[5]; k++)
                comps.push({ id: seg[6 + 3 * k], h: seg[7 + 3 * k] >> 4, v: seg[7 + 3 * k] & 15, q: seg[8 + 3 * k] });
            frame = { height: seg[1] << 8 | seg[2], width: seg[3] << 8 | seg[4], comps };
        }
        else if ((m >= 0xc2 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc))
            throw Error('only baseline JPEG is read');
        else if (m === 0xdd && (seg[0] << 8 | seg[1]))
            throw Error('a JPEG with restart intervals is not read');
        else if (m === 0xda) {
            if (!frame)
                throw Error('a JPEG scan before its frame header');
            if (seg[0] !== frame.comps.length)
                throw Error('a JPEG scan of fewer components than its frame is not read');
            for (let k = 0; k < seg[0]; k++) {
                const c = frame.comps.find(x => x.id === seg[1 + 2 * k]);
                c.dcT = tables[`d${seg[2 + 2 * k] >> 4}`];
                c.acT = tables[`a${seg[2 + 2 * k] & 15}`];
            }
            return decodeScan(b, pos + len, frame, quant, crop);
        }
        pos += len;
    }
    throw Error('a JPEG with no scan');
}
/** A Huffman table as the lookups a decoder walks: per code length, the largest code and where its symbols start. */
function huffmanDecoder(bits, values) {
    const maxcode = new Int32Array(18).fill(-1), valptr = new Int32Array(17), mincode = new Int32Array(17);
    let code = 0, k = 0;
    for (let len = 1; len <= 16; len++) {
        valptr[len] = k;
        mincode[len] = code;
        code += bits[len - 1];
        k += bits[len - 1];
        maxcode[len] = bits[len - 1] ? code - 1 : -1;
        code <<= 1;
    }
    return { maxcode, valptr, mincode, values };
}
function decodeScan(b, start, frame, quant, crop) {
    let pos = start, acc = 0, have = 0;
    // The entropy-coded bits: a stuffed 0x00 after 0xFF is dropped; at a marker the stream ends and reads as zeros.
    const bit = () => {
        if (!have) {
            let byte = 0;
            if (pos < b.length && b[pos] !== 0xff)
                byte = b[pos++];
            else if (pos + 1 < b.length && b[pos] === 0xff && b[pos + 1] === 0) {
                byte = 0xff;
                pos += 2;
            }
            acc = byte;
            have = 8;
        }
        have--;
        return acc >> have & 1;
    };
    const receive = s => { let v = 0; for (let i = 0; i < s; i++) v = v << 1 | bit(); return v < 1 << (s - 1) ? v - (1 << s) + 1 : v; };
    const symbol = t => {
        let code = bit(), len = 1;
        while (len <= 16 && code > t.maxcode[len]) {
            code = code << 1 | bit();
            len++;
        }
        if (len > 16)
            throw Error('a JPEG Huffman code that no table holds');
        return t.values[t.valptr[len] + code - t.mincode[len]];
    };
    const hmax = Math.max(...frame.comps.map(c => c.h)), vmax = Math.max(...frame.comps.map(c => c.v));
    const mcusX = Math.ceil(frame.width / (8 * hmax)), mcusY = Math.ceil(frame.height / (8 * vmax));
    if (crop && (crop.x % (8 * hmax) || crop.y % (8 * vmax) || crop.width % (8 * hmax) || crop.height % (8 * vmax)))
        throw Error(`a crop is whole MCUs of ${8 * hmax}×${8 * vmax} pixels`);
    const components = frame.comps.map(c => {
        const blocksW = mcusX * c.h, blocksH = mcusY * c.v;
        const out = { id: c.id, h: c.h, v: c.v, blocksW, blocksH, dc: new Float64Array(blocksW * blocksH), crop: null };
        if (crop) {
            const x = crop.x * c.h / hmax, y = crop.y * c.v / vmax, width = crop.width * c.h / hmax, height = crop.height * c.v / vmax;
            out.crop = { x, y, width, height, data: new Float64Array(width * height) };
        }
        return { ...c, out, pred: 0, q: quant[c.q] };
    });
    // A decoded block is the sum of its non-zero coefficients' basis images (encodeJpeg's table), in zigzag order.
    const at = new Int32Array(64), val = new Float64Array(64), px = new Float64Array(64);
    for (let my = 0; my < mcusY; my++)
        for (let mx = 0; mx < mcusX; mx++)
            for (const c of components)
                for (let v = 0; v < c.v; v++)
                    for (let h = 0; h < c.h; h++) {
                        const bx = mx * c.h + h, by = my * c.v + v, o = c.out.crop;
                        const full = o && bx * 8 >= o.x && bx * 8 < o.x + o.width && by * 8 >= o.y && by * 8 < o.y + o.height;
                        const s = symbol(c.dcT);
                        c.pred += s ? receive(s) : 0;
                        c.out.dc[by * c.out.blocksW + bx] = c.pred * c.q[0] / 8 + 128;
                        let n = 0;
                        if (full && c.pred) {
                            at[0] = 0;
                            val[0] = c.pred * c.q[0];
                            n = 1;
                        }
                        for (let k = 1; k < 64;) {
                            const rs = symbol(c.acT), r = rs >> 4, sz = rs & 15;
                            if (!sz) {
                                if (r !== 15)
                                    break;
                                k += 16;
                                continue;
                            }
                            k += r;
                            const x = receive(sz);
                            if (full) {
                                at[n] = ZIGZAG[k];
                                val[n++] = x * c.q[ZIGZAG[k]];
                            }
                            k++;
                        }
                        if (!full)
                            continue;
                        px.fill(128);
                        for (let i = 0; i < n; i++) {
                            const u = at[i] % 8, w = at[i] >> 3, f = val[i];
                            for (let y = 0; y < 8; y++) {
                                const fy = f * COS[y * 8 + w];
                                for (let x = 0; x < 8; x++)
                                    px[y * 8 + x] += fy * COS[x * 8 + u];
                            }
                        }
                        for (let y = 0; y < 8; y++)
                            for (let x = 0; x < 8; x++)
                                o.data[(by * 8 - o.y + y) * o.width + bx * 8 - o.x + x] = Math.min(255, Math.max(0, px[y * 8 + x]));
                    }
    return { width: frame.width, height: frame.height, hmax, vmax, components: components.map(c => c.out) };
}

// ─── geometry: one coordinate rule ────────────────────────────────────────────────────────────────────────────────

/** The longest edge and the pixel count of a frame an agent sees (docs/computer-use.md § the coordinate rule). */
export const MAX_EDGE = 1280;
export const MAX_PIXELS = 1_150_000;

/** The size of the frame for a capture of w×h pixels: never larger, at most MAX_EDGE on the long edge and MAX_PIXELS. */
export function frameSize(w, h, { maxEdge = MAX_EDGE, maxPixels = MAX_PIXELS } = {}) {
    const s = Math.min(1, maxEdge / Math.max(w, h), Math.sqrt(maxPixels / (w * h)));
    return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/**
 * A point of a frame → the point of the input device. `frame` is { width, height, region } and region is the part
 * of the desktop the frame shows, in the input tool's own units ({ x, y, width, height }: X11 and Windows pixels,
 * macOS points). The centre of the frame pixel maps to the region, so both edges are reachable and nothing rounds
 * outside the region.
 */
export function toInput(x, y, frame) {
    const { width, height, region } = frame;
    const map = (v, size, origin, extent) => origin + Math.min(extent - 1, Math.max(0, Math.floor((v + 0.5) * extent / size)));
    return [map(x, width, region.x, region.width), map(y, height, region.y, region.height)];
}

/** The input-device point → the frame pixel that shows it (the overlay and the take-over pane go this way). */
export function toFrame(ix, iy, frame) {
    const { width, height, region } = frame;
    return [Math.floor((ix - region.x + 0.5) * width / region.width), Math.floor((iy - region.y + 0.5) * height / region.height)];
}

// ─── resizing, cropping, comparing ────────────────────────────────────────────────────────────────────────────────

/** A w×h copy by area averaging (each output pixel is the mean of the input pixels it covers). */
export function resize(img, w, h) {
    if (w === img.width && h === img.height)
        return img;
    const { width: W, height: H, data } = img, out = new Uint8Array(w * h * 4);
    const sx = W / w, sy = H / h;
    for (let y = 0; y < h; y++) {
        const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
        for (let x = 0; x < w; x++) {
            const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
            let r = 0, g = 0, b = 0, a = 0, n = 0;
            for (let yy = y0; yy < y1 && yy < H; yy++)
                for (let xx = x0; xx < x1 && xx < W; xx++) {
                    const i = (yy * W + xx) * 4;
                    r += data[i];
                    g += data[i + 1];
                    b += data[i + 2];
                    a += data[i + 3];
                    n++;
                }
            const o = (y * w + x) * 4;
            out[o] = r / n;
            out[o + 1] = g / n;
            out[o + 2] = b / n;
            out[o + 3] = a / n;
        }
    }
    return image(w, h, out);
}

/** The part { x, y, width, height } of an image (clamped to it). */
export function crop(img, { x, y, width, height }) {
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(img.width, x + width), y1 = Math.min(img.height, y + height);
    if (x1 <= x0 || y1 <= y0)
        fail('crop: the region is outside the image');
    const w = x1 - x0, h = y1 - y0, out = new Uint8Array(w * h * 4);
    for (let r = 0; r < h; r++)
        out.set(img.data.subarray(((y0 + r) * img.width + x0) * 4, ((y0 + r) * img.width + x1) * 4), r * w * 4);
    return image(w, h, out);
}

/** A small grayscale copy (96×64 by default): what the settle loop compares between captures. */
export function thumbnail(img, w = 96, h = 64) {
    const small = resize(img, w, h), out = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++)
        out[p] = (small.data[p * 4] * 77 + small.data[p * 4 + 1] * 150 + small.data[p * 4 + 2] * 29) >> 8;
    return { width: w, height: h, gray: out };
}

/**
 * Whether two thumbnails differ: more than `fraction` of the pixels (at least one) changed by more than `level` of
 * 255. A blinking caret stays under it (arc-cua's settle probe: 24/255 on 0.2 % of a 96×64 thumbnail).
 */
export function thumbsDiffer(a, b, { level = 24, fraction = 0.002 } = {}) {
    if (!a || !b || a.width !== b.width || a.height !== b.height)
        return true;
    const limit = Math.max(1, Math.floor(a.gray.length * fraction));
    let n = 0;
    for (let i = 0; i < a.gray.length; i++)
        if (Math.abs(a.gray[i] - b.gray[i]) > level && ++n >= limit)
            return true;
    return false;
}

/**
 * How many `block`×`block` cells of two grayscale thumbnails of one size differ by more than `level` anywhere: the
 * stale check's measure (a blinking caret moves a cell or two; a typed word, a dialog or a scroll move many).
 */
export function changedCells(a, b, { block = 4, level = 24, ignore = [] } = {}) {
    if (!a || !b || a.width !== b.width || a.height !== b.height)
        return Infinity;
    // Cells under `ignore` (rects in the images' own pixels: a driver's masked windows, masked in one frame and not the
    // other) do not count.
    const ignored = (bx, by) => ignore.some(r => bx < r.x + r.width && bx + block > r.x && by < r.y + r.height && by + block > r.y);
    let cells = 0;
    for (let by = 0; by < a.height; by += block)
        for (let bx = 0; bx < a.width; bx += block) {
            if (ignore.length && ignored(bx, by))
                continue;
            let moved = false;
            for (let y = by; y < Math.min(by + block, a.height) && !moved; y++)
                for (let x = bx; x < Math.min(bx + block, a.width); x++)
                    if (Math.abs(a.gray[y * a.width + x] - b.gray[y * a.width + x]) > level) {
                        moved = true;
                        break;
                    }
            if (moved)
                cells++;
        }
    return cells;
}
/**
 * Where two images of one size differ: the bounding box of the `block`×`block` cells in which any channel moved by
 * more than `level`, or null. What an action changed, in the images' own pixels.
 */
export function changedRegion(a, b, { block = 8, level = 24 } = {}) {
    if (a.width !== b.width || a.height !== b.height)
        return { x: 0, y: 0, width: b.width, height: b.height };
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1, cells = 0;
    for (let by = 0; by < a.height; by += block)
        for (let bx = 0; bx < a.width; bx += block) {
            let moved = false;
            for (let y = by; y < Math.min(by + block, a.height) && !moved; y++)
                for (let x = bx; x < Math.min(bx + block, a.width); x++) {
                    const i = (y * a.width + x) * 4;
                    if (Math.abs(a.data[i] - b.data[i]) > level || Math.abs(a.data[i + 1] - b.data[i + 1]) > level || Math.abs(a.data[i + 2] - b.data[i + 2]) > level) {
                        moved = true;
                        break;
                    }
                }
            if (!moved)
                continue;
            cells++;
            x0 = Math.min(x0, bx);
            y0 = Math.min(y0, by);
            x1 = Math.max(x1, Math.min(bx + block, a.width));
            y1 = Math.max(y1, Math.min(by + block, a.height));
        }
    if (!cells)
        return null;
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0, cells };
}

/**
 * A frame's id: a short FNV-1a of its size and every pixel of the frame (RGBA). A frame names what it shows, not when:
 * two captures with one id show the same pixels, so a live view that holds that id needs no new picture.
 */
export function frameId(img) {
    let h = 0x811c9dc5;
    const mix = v => { h ^= v; h = Math.imul(h, 0x01000193) >>> 0; };
    mix(img.width & 0xffff);
    mix(img.height & 0xffff);
    const d = img.data, words = d.byteOffset % 4 === 0 ? new Uint32Array(d.buffer, d.byteOffset, d.byteLength >> 2) : null;
    if (words)
        for (let i = 0; i < words.length; i++)
            mix(words[i]);
    else
        for (let i = 0; i < d.length; i++)
            mix(d[i]);
    return `f-${h.toString(16).padStart(8, '0')}`;
}

export const toBase64 = bytes => {
    if (typeof Buffer !== 'undefined')
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
};

/** Paint `rects` (image pixels) a flat grey in an RGBA image, in place: an application's own windows never reach a model. */
export function maskImage(img, rects) {
    for (const r of rects) {
        const x0 = Math.max(0, Math.floor(r.x)), y0 = Math.max(0, Math.floor(r.y)), x1 = Math.min(img.width, Math.ceil(r.x + r.width)), y1 = Math.min(img.height, Math.ceil(r.y + r.height));
        for (let y = y0; y < y1; y++)
            for (let x = x0; x < x1; x++) {
                const i = (y * img.width + x) * 4;
                img.data[i] = img.data[i + 1] = img.data[i + 2] = 96;
            }
    }
    return img;
}
