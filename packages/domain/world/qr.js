/**
 * QR codes (ISO/IEC 18004), pure: byte mode, error correction L or M, versions 1–40, the lowest-penalty mask. What
 * the devices app's pairing sheet draws (old commandagi's FleetHandoffModal imported the `qrcode` package; the workbench
 * has no runtime dependencies). After Project Nayuki's reference implementation (MIT), reduced to what a link needs.
 *
 *   qrMatrix(text, { ecl = 'M', mask? }) → { size, modules: boolean[][] (row-major, true = dark), version, mask }
 *   qrSvg(matrix, { scale = 4, border = 4 }) → an SVG document string
 */
const ECC_PER_BLOCK = {
    L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28]
};
const BLOCKS = {
    L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49]
};
const FORMAT_BITS = { L: 1, M: 0 };
/** Raw data modules of a version (everything but function patterns), in bits. */
function rawModules(ver) {
    let n = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
        const align = Math.floor(ver / 7) + 2;
        n -= (25 * align - 10) * align - 55;
        if (ver >= 7)
            n -= 36;
    }
    return n;
}
const dataCodewords = (ver, ecl) => Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ecl][ver] * BLOCKS[ecl][ver];
// GF(256) with the QR polynomial 0x11D.
function mul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
        z = (z << 1) ^ ((z >>> 7) * 0x11D);
        z ^= ((y >>> i) & 1) * x;
    }
    return z;
}
function divisor(degree) {
    const r = new Array(degree).fill(0);
    r[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
        for (let j = 0; j < r.length; j++) {
            r[j] = mul(r[j], root);
            if (j + 1 < r.length)
                r[j] ^= r[j + 1];
        }
        root = mul(root, 0x02);
    }
    return r;
}
function remainder(data, div) {
    const r = div.map(() => 0);
    for (const b of data) {
        const factor = b ^ r.shift();
        r.push(0);
        div.forEach((c, i) => { r[i] ^= mul(c, factor); });
    }
    return r;
}
function alignmentPositions(ver) {
    if (ver === 1)
        return [];
    const num = Math.floor(ver / 7) + 2, step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (num * 2 - 2)) * 2, out = [6];
    for (let pos = ver * 4 + 10; out.length < num; pos -= step)
        out.splice(1, 0, pos);
    return out;
}
function utf8(text) {
    return typeof TextEncoder === 'function' ? [...new TextEncoder().encode(text)] : [...unescape(encodeURIComponent(text))].map(c => c.charCodeAt(0));
}
/** The matrix of `text` (byte mode). Throws when it does not fit version 40. */
export function qrMatrix(text, { ecl = 'M', mask: forced = null } = {}) {
    if (!(ecl in BLOCKS))
        throw Error('error correction level must be L or M');
    const bytes = utf8(String(text));
    let ver = 1;
    for (;; ver++) {
        if (ver > 40)
            throw Error('too long for a QR code');
        const countBits = ver < 10 ? 8 : 16;
        if (4 + countBits + bytes.length * 8 <= dataCodewords(ver, ecl) * 8)
            break;
    }
    // Data bits: mode 0100, count, bytes, terminator, pad to a byte, then the pad codewords.
    const bits = [];
    const put = (v, n) => { for (let i = n - 1; i >= 0; i--)
        bits.push((v >>> i) & 1); };
    put(4, 4);
    put(bytes.length, ver < 10 ? 8 : 16);
    for (const b of bytes)
        put(b, 8);
    const capacity = dataCodewords(ver, ecl) * 8;
    put(0, Math.min(4, capacity - bits.length));
    put(0, (8 - bits.length % 8) % 8);
    for (let pad = 0xEC; bits.length < capacity; pad ^= 0xEC ^ 0x11)
        put(pad, 8);
    const data = [];
    for (let i = 0; i < bits.length; i += 8)
        data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
    // Blocks with error correction, interleaved.
    const numBlocks = BLOCKS[ecl][ver], eccLen = ECC_PER_BLOCK[ecl][ver], raw = Math.floor(rawModules(ver) / 8);
    const shortBlocks = numBlocks - raw % numBlocks, shortLen = Math.floor(raw / numBlocks), div = divisor(eccLen), blocks = [];
    for (let i = 0, k = 0; i < numBlocks; i++) {
        const dat = data.slice(k, k + shortLen - eccLen + (i < shortBlocks ? 0 : 1));
        k += dat.length;
        const ecc = remainder(dat, div);
        if (i < shortBlocks)
            dat.push(0);
        blocks.push(dat.concat(ecc));
    }
    const codewords = [];
    for (let i = 0; i < blocks[0].length; i++)
        blocks.forEach((b, j) => { if (i !== shortLen - eccLen || j >= shortBlocks)
            codewords.push(b[i]); });
    // Function patterns.
    const size = ver * 4 + 17, mods = Array.from({ length: size }, () => new Array(size).fill(false)), fn = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (x, y, dark) => { mods[y][x] = dark; fn[y][x] = true; };
    for (let i = 0; i < size; i++) {
        set(6, i, i % 2 === 0);
        set(i, 6, i % 2 === 0);
    }
    const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++)
        for (let dx = -4; dx <= 4; dx++) {
            const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy;
            if (x >= 0 && x < size && y >= 0 && y < size)
                set(x, y, d !== 2 && d !== 4);
        } };
    finder(3, 3);
    finder(size - 4, 3);
    finder(3, size - 4);
    const align = alignmentPositions(ver);
    for (let i = 0; i < align.length; i++)
        for (let j = 0; j < align.length; j++) {
            if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0))
                continue;
            for (let dy = -2; dy <= 2; dy++)
                for (let dx = -2; dx <= 2; dx++)
                    set(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
    const drawFormat = mask => {
        const d = (FORMAT_BITS[ecl] << 3) | mask;
        let rem = d;
        for (let i = 0; i < 10; i++)
            rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
        const b = ((d << 10) | rem) ^ 0x5412, bit = i => ((b >>> i) & 1) !== 0;
        for (let i = 0; i <= 5; i++)
            set(8, i, bit(i));
        set(8, 7, bit(6));
        set(8, 8, bit(7));
        set(7, 8, bit(8));
        for (let i = 9; i < 15; i++)
            set(14 - i, 8, bit(i));
        for (let i = 0; i < 8; i++)
            set(size - 1 - i, 8, bit(i));
        for (let i = 8; i < 15; i++)
            set(8, size - 15 + i, bit(i));
        set(8, size - 8, true);
    };
    drawFormat(0);
    if (ver >= 7) {
        let rem = ver;
        for (let i = 0; i < 12; i++)
            rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
        const b = (ver << 12) | rem;
        for (let i = 0; i < 18; i++) {
            const dark = ((b >>> i) & 1) !== 0, a = size - 11 + i % 3, c = Math.floor(i / 3);
            set(a, c, dark);
            set(c, a, dark);
        }
    }
    // Codewords in the zigzag.
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6)
            right = 5;
        for (let vert = 0; vert < size; vert++)
            for (let j = 0; j < 2; j++) {
                const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert;
                if (!fn[y][x] && i < codewords.length * 8) {
                    mods[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
                    i++;
                }
            }
    }
    const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0, (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
    const applyMask = m => { for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
            if (!fn[y][x] && MASKS[m](x, y))
                mods[y][x] = !mods[y][x]; };
    let best = 0, bestPenalty = Infinity;
    for (let m = 0; m < 8; m++) {
        if (forced !== null && m !== forced)
            continue;
        applyMask(m);
        drawFormat(m);
        const p = penalty(mods, size);
        if (p < bestPenalty) {
            best = m;
            bestPenalty = p;
        }
        applyMask(m);
    }
    applyMask(best);
    drawFormat(best);
    return { size, modules: mods, version: ver, mask: best };
}
function penalty(m, size) {
    let result = 0;
    const lines = [];
    for (let y = 0; y < size; y++)
        lines.push(m[y]);
    for (let x = 0; x < size; x++)
        lines.push(m.map(row => row[x]));
    for (const line of lines) {
        // Runs of five or more (N1) and finder-like patterns 1:1:3:1:1 with four light modules on a side (N3).
        let run = 1;
        for (let i = 1; i <= size; i++) {
            if (i < size && line[i] === line[i - 1])
                run++;
            else {
                if (run >= 5)
                    result += run - 2;
                run = 1;
            }
        }
        for (let i = 0; i + 11 <= size; i++) {
            const s = line.slice(i, i + 11).map(Number).join('');
            if (s === '10111010000' || s === '00001011101')
                result += 40;
        }
    }
    for (let y = 0; y + 1 < size; y++)
        for (let x = 0; x + 1 < size; x++) {
            const c = m[y][x];
            if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1])
                result += 3;
        }
    const dark = m.reduce((n, row) => n + row.filter(Boolean).length, 0), total = size * size;
    result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return result;
}
/** An SVG of the matrix: dark modules as one path, with a light quiet zone of `border` modules. */
export function qrSvg({ size, modules }, { scale = 4, border = 4 } = {}) {
    const dim = size + border * 2, parts = [];
    for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++)
            if (modules[y][x])
                parts.push(`M${x + border},${y + border}h1v1h-1z`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim * scale}" height="${dim * scale}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${parts.join('')}" fill="#000"/></svg>`;
}
