/**
 * Brother QL raster commands over a raw TCP socket (a QL-820NWB on port 9100), pure: the bytes of a label, and the
 * status the printer answers with. The reference is Brother's "Raster Command Reference" for the QL-800 / QL-810W /
 * QL-820NWB (version 1.01, 24 June 2022): §3 the command list, §4 each command, §2 the print data's order. The status
 * table, the media tables and the PackBits sample are the reference's own, and `tests/workbench/drivers-brother-ql.test.mjs`
 * holds this module to them byte for byte.
 *
 * A job's bytes, in the reference's order:
 *
 *   400 × 00h          NULL, which resets the printer's command state (the reference's "無効指令", 400 bytes)
 *   ESC @              initialize (also cancels a job in progress: this is the driver's stop)
 *   per page:
 *     ESC i a 01       switch to raster mode
 *     ESC i ! 00h      status auto-notification on (the printer reports printing / completed / error by itself)
 *     ESC i z …         print information: media type, width and length, the page's raster line count, first page
 *     ESC i M 40h       various mode: auto-cut on
 *     ESC i A 01h       cut every label
 *     ESC i K 08h       expanded mode: cut at the end of the job
 *     ESC i d 23 00h    margin (feed) of 35 dots = 3 mm, the reference's own example
 *     M 00h | M 02h     compression: none, or TIFF (PackBits)
 *     g 00h 5Ah <90>    one raster line: 720 pins, 90 bytes, the first pin in the MSB of the first byte
 *     0Ch, or 1Ah       print (a page that is not the last), or print and eject (the last page)
 *
 * The printer is 300 dpi: a 62 mm tape prints on 696 of its 720 pins, 12 either side (the reference's pin table). The
 * label's text is drawn here with the classic 5×7 bitmap font (Adafruit_GFX's glcdfont, public domain, glyphs 20h–7Eh,
 * five column bytes per glyph, the lowest bit the top row): a bin label is a few lines of text, and a printer driver
 * that cannot draw them would need a font from outside the core packages.
 */
export const PORT = 9100;
export const DPI = 300;
/** 720 pins a line, 90 bytes; every media of this printer family sends 90-byte lines (the reference's pin tables). */
export const PINS_PER_LINE = 720;
export const LINE_BYTES = PINS_PER_LINE / 8;
export const NULL_BYTES = 400;
export const STATUS_BYTES = 32;
export const STATUS_REQUEST = Uint8Array.of(0x1b, 0x69, 0x53);
/** The longest label text line a label takes: what fits the widest media at the smallest scale. */
export const MAX_LINE = 60;

/**
 * The continuous tapes, by width: the pins left blank, the pins that print, and the pins right. The reference's table
 * for 長尺テープ (the byte count is 90 for every one of them).
 */
export const TAPES = Object.freeze([
    { id: 'tape-12', widthMm: 12, offset: 585, printable: 106, right: 29 },
    { id: 'tape-29', widthMm: 29, offset: 408, printable: 306, right: 6 },
    { id: 'tape-38', widthMm: 38, offset: 295, printable: 413, right: 12 },
    { id: 'tape-50', widthMm: 50, offset: 154, printable: 554, right: 12 },
    { id: 'tape-54', widthMm: 54, offset: 130, printable: 590, right: 0 },
    { id: 'tape-62', widthMm: 62, offset: 12, printable: 696, right: 12 }
]);
/** The die-cut labels the printer takes (width × length in mm), with the reference's pins. */
export const DIE_CUT = Object.freeze([
    { id: '17x54', widthMm: 17, lengthMm: 54, offset: 555, printable: 165, right: 0 },
    { id: '17x87', widthMm: 17, lengthMm: 87, offset: 555, printable: 165, right: 0 },
    { id: '23x23', widthMm: 23, lengthMm: 23, offset: 442, printable: 236, right: 42 },
    { id: '29x42', widthMm: 29, lengthMm: 42, offset: 408, printable: 306, right: 6 },
    { id: '29x90', widthMm: 29, lengthMm: 90, offset: 408, printable: 306, right: 6 },
    { id: '38x90', widthMm: 38, lengthMm: 90, offset: 295, printable: 413, right: 12 },
    { id: '39x48', widthMm: 39, lengthMm: 48, offset: 289, printable: 425, right: 6 },
    { id: '52x29', widthMm: 52, lengthMm: 29, offset: 142, printable: 578, right: 0 },
    { id: '54x29', widthMm: 54, lengthMm: 29, offset: 59, printable: 602, right: 59 },
    { id: '60x86', widthMm: 60, lengthMm: 86, offset: 24, printable: 672, right: 24 },
    { id: '62x29', widthMm: 62, lengthMm: 29, offset: 12, printable: 696, right: 12 },
    { id: '62x100', widthMm: 62, lengthMm: 100, offset: 12, printable: 696, right: 12 },
    { id: 'dial-12', widthMm: 12, lengthMm: 12, offset: 513, printable: 94, right: 113 },
    { id: 'dial-24', widthMm: 24, lengthMm: 24, offset: 442, printable: 236, right: 42 },
    { id: 'dial-58', widthMm: 58, lengthMm: 58, offset: 51, printable: 618, right: 51 }
]);
/** The media type a status reports (the reference's table (4)). */
export const MEDIA_TYPES = Object.freeze({ 0x00: 'none', 0x4a: 'continuous', 0x4b: 'die-cut' });
/** What error information 1 says, by bit (the reference's table (1)). */
export const ERRORS_1 = Object.freeze({ 0: 'no media', 1: 'end of media', 2: 'cutter jam', 4: 'printer in use', 5: 'printer turned off', 6: 'high-voltage adapter', 7: 'fan motor' });
/** What error information 2 says, by bit (the reference's table (2)). */
export const ERRORS_2 = Object.freeze({ 0: 'replace media', 1: 'expansion buffer full', 2: 'communication error', 3: 'communication buffer full', 4: 'cover open', 5: 'cancel key', 6: 'media cannot be fed', 7: 'system error' });
/** The status types the printer sends by itself (the reference's table (5)). */
export const STATUS_TYPES = Object.freeze({ 0: 'reply', 1: 'printing completed', 2: 'error', 3: 'interface mode ended', 4: 'turned off', 5: 'notification', 6: 'phase change' });
/** The model code the status carries, byte 4 (the reference's status table): "8" is a QL-800, "A" a QL-820NWB. */
export const MODELS = Object.freeze({ 0x38: 'QL-800', 0x39: 'QL-810W', 0x41: 'QL-820NWB' });

const bits = (byte, table) => Object.entries(table).filter(([bit]) => byte & (1 << Number(bit))).map(([, name]) => name);
const mm = dots => Math.round(dots / DPI * 25.4 * 10) / 10;
const dots = mm_ => Math.round(mm_ * DPI / 25.4);
const u8 = (...v) => Uint8Array.from(v);

/**
 * The media a status reports, with the pins it prints: `{ type, widthMm, lengthMm, offset, printable }`, or null when
 * the printer holds no media (a job is then refused before anything is sent, not sent to jam the printer).
 */
export function mediaOf(status) {
    if (!status || status.mediaType === 'none')
        return null;
    const table = status.mediaType === 'die-cut' ? DIE_CUT : TAPES;
    // Only a media the reference tabulates: a width nobody declared is refused rather than printed on guessed pins.
    const row = table.find(m => m.widthMm === status.mediaWidthMm && (status.mediaType === 'continuous' || m.lengthMm === status.mediaLengthMm));
    if (!row)
        throw Error(`the printer reports ${status.mediaWidthMm} mm ${status.mediaType}${status.mediaType === 'die-cut' ? ` of ${status.mediaLengthMm} mm` : ''} media, which is not one the QL's pin tables list`);
    return { type: status.mediaType, widthMm: status.mediaWidthMm, lengthMm: status.mediaLengthMm || row.lengthMm || null, offset: row.offset, printable: row.printable };
}

/** The status information reply, parsed (the reference's 32-byte table; 8 = error 1, 9 = error 2, 10 width, 11 type). */
export function parseStatus(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []);
    if (b.length < STATUS_BYTES)
        throw Error(`a QL status is ${STATUS_BYTES} bytes; the printer sent ${b.length}`);
    if (b[0] !== 0x80 || b[1] !== 0x20)
        throw Error(`not a QL status: it starts ${b[0].toString(16)} ${b[1].toString(16)}, not 80 20`);
    const mediaType = MEDIA_TYPES[b[11]] ?? `media type ${b[11].toString(16)}`;
    return {
        model: MODELS[b[4]] ?? `model ${String.fromCharCode(b[4])}`,
        mediaType,
        mediaWidthMm: b[10],
        mediaLengthMm: b[17],
        errors: [...bits(b[8], ERRORS_1), ...bits(b[9], ERRORS_2)],
        status: STATUS_TYPES[b[18]] ?? `status ${b[18].toString(16)}`,
        phase: (b[20] << 8) | b[21],
        busy: !!(b[8] & (1 << 4))
    };
}

/**
 * The print information command (ESC i z): media type, width, length, this page's raster line count, and whether it is
 * the first page. The reference's own example, a 62 mm continuous tape of 266 lines:
 * 1B 69 7A 86 0A 3E 00 0A 01 00 00 00 00.
 */
export function printInformation({ media, rasterLines, first = true }) {
    if (!media || !Number.isInteger(media.widthMm) || media.widthMm < 1 || media.widthMm > 255)
        throw Error('print information needs a media width in mm (1..255)');
    if (!Number.isInteger(rasterLines) || rasterLines < 1 || rasterLines > 0xffffffff)
        throw Error('print information needs the page\'s raster line count');
    const dieCut = media.type === 'die-cut';
    const flags = 0x80 | 0x04 | 0x02 | (dieCut ? 0x08 : 0);
    const length = dieCut ? media.lengthMm : 0;
    if (!(length >= 0 && length <= 255))
        throw Error('a die-cut label\'s length is 0..255 mm');
    return u8(0x1b, 0x69, 0x7a, flags, dieCut ? 0x0b : 0x0a, media.widthMm, length,
        rasterLines & 0xff, (rasterLines >> 8) & 0xff, (rasterLines >> 16) & 0xff, (rasterLines >>> 24) & 0xff,
        first ? 0x00 : 0x01, 0x00);
}

/**
 * TIFF (PackBits) compression, one raster line. A run of N equal bytes is one byte of 257-N (the negative of N-1, the
 * reference's rule and its sample: twenty 00h start `ED 00`), then the byte; N different bytes are N-1, then the bytes.
 * `unpackBits` is the reference's own decode, which holds its sample line byte for byte (see the test). A line that does
 * not shrink is sent as it is: the reference treats a compression past 90 bytes as all different.
 */
export function packBits(row) {
    const out = [];
    let i = 0;
    while (i < row.length) {
        let run = 1;
        while (i + run < row.length && row[i + run] === row[i] && run < 128)
            run++;
        if (run >= 3) {
            out.push(257 - run, row[i]);
            i += run;
            continue;
        }
        const start = i;
        i++;
        while (i < row.length && i - start < 128) {
            let r = 1;
            while (i + r < row.length && row[i + r] === row[i] && r < 3)
                r++;
            if (r >= 3)
                break;
            i++;
        }
        out.push(i - start - 1, ...row.subarray(start, i));
    }
    return Uint8Array.from(out);
}

/** PackBits expanded: a raster line's 90 bytes from the compressed ones (the printer's own decode, for a test). */
export function unpackBits(data, bytes = LINE_BYTES) {
    const out = [];
    for (let i = 0; i < data.length && out.length < bytes;) {
        const n = data[i++];
        if (n < 128) {
            for (let k = 0; k <= n; k++)
                out.push(data[i++]);
        }
        else if (n > 128) {
            const count = 257 - n, v = data[i++];
            for (let k = 0; k < count; k++)
                out.push(v);
        }
    }
    if (out.length !== bytes)
        throw Error(`a compressed raster line expands to ${out.length} bytes, not ${bytes}`);
    return Uint8Array.from(out);
}

/** The classic 5×7 font, glyphs 20h–7Eh: five column bytes each, the lowest bit of a column the top row. */
const FONT = '000000000000005f00000007000700147f147f14242a7f2a12231308646236495620500008070300001c2241000041221c00'
    + '2a1c7f1c2a08083e080800807030000808080808000060600020100804023e5149453e00427f400072494949462141494d33'
    + '1814127f1027454545393c4a49493141211109073649494936464949291e0000140000004034000000081422411414141414'
    + '004122140802015909063e415d594e7c1211127c7f494949363e414141227f4141413e7f494949417f090909013e41415173'
    + '7f0808087f00417f41002040413f017f081422417f404040407f021c027f7f0408107f3e4141413e7f090909063e4151215e'
    + '7f09192946264949493203017f01033f4040403f1f2040201f3f4038403f631408146303047804036159494d43007f414141'
    + '0204081020004141417f04020102044040404040000307080020545478407f284444383844444428384444287f3854545418'
    + '00087e090218a4a49c787f0804047800447d40002040403d007f1028440000417f40007c047804787c080404783844444438'
    + 'fc1824241818242418fc7c08040408485454542404043f44243c4040207c1c2040201c3c4030403c44281028444c9090907c'
    + '4464544c440008364100000077000000413608000201020402';
const GLYPH_W = 5, GLYPH_H = 7;
const glyph = ch => {
    const first = (ch.charCodeAt(0) - 0x20) * GLYPH_W;
    return [0, 1, 2, 3, 4].map(k => parseInt(FONT.slice((first + k) * 2, (first + k) * 2 + 2), 16));
};
/** One text line's width in font pixels: five columns a glyph, one blank column between glyphs. */
const linePixels = text => (text.length ? text.length * (GLYPH_W + 1) - 1 : 0);
/**
 * The scale the lines are drawn at, in dots a font pixel: the largest that fits the media's printable width, no larger
 * than the one asked for. A line that does not fit even at one dot is refused before anything is sent.
 */
export function scaleFor(lines, media, want = 8) {
    const widest = Math.max(...lines.map(linePixels));
    if (!widest)
        throw Error('a label needs at least one character');
    const fit = Math.floor((media.printable + 1) / widest);
    const scale = Math.min(want, fit);
    if (scale < 1)
        throw Error(`the line "${lines.find(l => linePixels(l) === widest)}" is too wide for ${media.widthMm} mm media: shorten it`);
    return scale;
}

/**
 * A label's raster lines, at `scale` dots a font pixel (default 8, shrunk to fit the media): the text centred across the
 * printable pins, with a margin above and below. A die-cut label's page is its own length in mm; a continuous tape's page
 * ends where the text does, so a bin label takes no length it does not need.
 */
export function labelRows(lines, media, { scale } = {}) {
    const text = lines.map(l => String(l));
    if (!text.length)
        throw Error('a label needs at least one line');
    for (const l of text)
        if (l.length > MAX_LINE || /[^ -~]/.test(l))
            throw Error(`a label line is 1..${MAX_LINE} printable ASCII characters: ${JSON.stringify(l)}`);
    const s = scale ?? scaleFor(text, media);
    if (s < 1)
        throw Error('a label\'s scale is one dot a font pixel or more');
    const widest = Math.max(...text.map(linePixels)) * s;
    if (widest > media.printable)
        throw Error(`the label is ${widest} dots wide and the media prints ${media.printable}: shorten it or ask for a smaller scale`);
    const gap = 2 * s, lineH = GLYPH_H * s, blockH = text.length * lineH + (text.length - 1) * gap, margin = 3 * s;
    const dieCut = media.type === 'die-cut';
    const height = dieCut ? dots(media.lengthMm) : blockH + 2 * margin;
    if (blockH + 2 * margin > height)
        throw Error(`the label needs ${blockH + 2 * margin} dots and a ${media.lengthMm} mm label has ${height}`);
    const left = media.offset + Math.floor((media.printable - widest) / 2), top = Math.floor((height - blockH) / 2);
    const rows = Array.from({ length: height }, () => new Uint8Array(LINE_BYTES));
    text.forEach((l, n) => {
        const y = top + n * (lineH + gap);
        for (let c = 0; c < l.length; c++) {
            const columns = glyph(l[c]);
            for (let col = 0; col < GLYPH_W; col++)
                for (let row = 0; row < GLYPH_H; row++) {
                    if (!(columns[col] & (1 << row)))
                        continue;
                    for (let dy = 0; dy < s; dy++)
                        for (let dx = 0; dx < s; dx++) {
                            const pin = left + (c * (GLYPH_W + 1) + col) * s + dx, py = y + row * s + dy;
                            if (pin >= 0 && pin < PINS_PER_LINE && py >= 0 && py < height)
                                rows[py][pin >> 3] |= 0x80 >> (pin & 7);
                        }
                }
        }
    });
    return rows;
}

/** One raster line's transfer: `g 00h <count> <data>` (the reference's §4 `g`), the count after compression. */
export function rasterLine(row, { compress = false } = {}) {
    if (!row || row.length !== LINE_BYTES)
        throw Error(`a raster line is ${LINE_BYTES} bytes`);
    if (!compress)
        return Uint8Array.from([0x67, 0x00, LINE_BYTES, ...row]);
    if (row.every(b => b === 0))
        return u8(0x5a); // zero raster: one blank line, valid in TIFF mode only
    const packed = packBits(row);
    return Uint8Array.from(packed.length >= LINE_BYTES ? [0x67, 0x00, LINE_BYTES, ...row] : [0x67, 0x00, packed.length, ...packed]);
}

/**
 * A whole job's bytes for one or more copies of one label (the reference's §2.1: initialize once, then each page's
 * control codes, its raster lines and its print command). `stop` bytes (ESC @) are what cancels a job in progress.
 */
export function labelJob(lines, media, { scale, copies = 1, marginDots = 0x23, compress = false, autocut = true } = {}) {
    if (!Number.isInteger(copies) || copies < 1 || copies > 99)
        throw Error('copies is 1..99');
    if (!Number.isInteger(marginDots) || marginDots < 0 || marginDots > 0xffff)
        throw Error('the margin is 0..65535 dots');
    const rows = labelRows(lines, media, { scale });
    const parts = [new Uint8Array(NULL_BYTES), u8(0x1b, 0x40)];
    for (let page = 0; page < copies; page++) {
        parts.push(u8(0x1b, 0x69, 0x61, 0x01), u8(0x1b, 0x69, 0x21, 0x00));
        parts.push(printInformation({ media, rasterLines: rows.length, first: page === 0 }));
        parts.push(u8(0x1b, 0x69, 0x4d, autocut ? 0x40 : 0x00), u8(0x1b, 0x69, 0x41, 0x01), u8(0x1b, 0x69, 0x4b, 0x08));
        parts.push(u8(0x1b, 0x69, 0x64, marginDots & 0xff, marginDots >> 8));
        parts.push(u8(0x4d, compress ? 0x02 : 0x00));
        for (const row of rows)
            parts.push(rasterLine(row, { compress }));
        parts.push(u8(page === copies - 1 ? 0x1a : 0x0c));
    }
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        bytes.set(p, at);
        at += p.length;
    }
    return { bytes, rasterLines: rows.length, mediaMm: mm(rows.length), rows };
}

/** The command a label channel takes: `{ verb: 'print', lines, scale?, copies?, compress? }` or `{ verb: 'status' }`. */
export function checkLabelCommand(record) {
    const refuse = message => Object.assign(Error(message), { status: 422 });
    if (!record || typeof record !== 'object')
        throw refuse('send one command record: { verb: \'print\', lines } or { verb: \'status\' }');
    if (record.verb === 'status')
        return { verb: 'status' };
    if (record.verb !== 'print')
        throw refuse(`the label printer takes print (lines of text) and status, not ${JSON.stringify(record.verb)}`);
    const lines = Array.isArray(record.lines) ? record.lines : typeof record.lines === 'string' ? [record.lines] : null;
    if (!lines || !lines.length)
        throw refuse('print needs the label\'s lines: { verb: \'print\', lines: [\'A01\', \'M3 x 10\'] }');
    for (const l of lines)
        if (typeof l !== 'string' || !l.length || l.length > MAX_LINE || /[^ -~]/.test(l))
            throw refuse(`a label line is 1..${MAX_LINE} printable ASCII characters`);
    const scale = record.scale === undefined ? undefined : Number(record.scale);
    if (scale !== undefined && (!Number.isInteger(scale) || scale < 1 || scale > 32))
        throw refuse('scale is the dots a font pixel is drawn at: 1..32');
    const copies = record.copies === undefined ? 1 : Number(record.copies);
    if (!Number.isInteger(copies) || copies < 1 || copies > 99)
        throw refuse('copies is 1..99');
    if (record.compress !== undefined && typeof record.compress !== 'boolean')
        throw refuse('compress is true or false');
    return { verb: 'print', lines, ...(scale === undefined ? {} : { scale }), copies, compress: record.compress === true };
}

/** A state record for the label printer: its own status, never a claim about what a job did. */
export function labelState(status) {
    const media = status ? { type: status.mediaType, widthMm: status.mediaWidthMm, lengthMm: status.mediaLengthMm } : null;
    return {
        src: 'device', kind: 'state',
        status: status?.busy ? 'printing' : status?.errors?.length ? 'error' : status ? 'idle' : 'unknown',
        ...(media ? { media } : {}),
        ...(status?.errors?.length ? { errors: status.errors } : {})
    };
}
