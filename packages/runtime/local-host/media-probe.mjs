/**
 * A MEDIA FILE'S OWN FACTS, READ FROM ITS BYTES — the headless counterpart of the editor's probe
 * (packages/applets/video/src/ui/core/media.ts): its length in seconds, its picture's size in pixels and whether it
 * carries sound. The browser decodes the file (a media element, an image, a waveform); this host has no decoder, so it
 * reads the container's header instead. That is enough for a clip's length and size, which is what a headless run
 * needs (docs/code-sandbox.md § what headless evaluation gives an agent); a picture that decodes in a browser and not
 * here keeps its declared 0 rather than a guess.
 *
 * The frame rate is not read: the browser's probe takes it from the container too (video/frameRate.ts), and nothing
 * headless needs it yet.
 *
 * `probeMedia(bytes, name)` → { duration, width, height, hasAudio, fps? } or null when this probe does not know the
 * container. `bytes` is a Uint8Array (a Buffer is one).
 */

const u16be = (b, o) => (b[o] << 8) | b[o + 1];
const u16le = (b, o) => b[o] | (b[o + 1] << 8);
const u24le = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const u32be = (b, o) => ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | ((b[o + 3] << 24) >>> 0)) >>> 0;
const i32le = (b, o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);
/** A 64-bit unsigned big-endian count as a Number (a media file's own bounds are far below 2^53). */
const u64be = (b, o) => u32be(b, o) * 2 ** 32 + u32be(b, o + 4);
const u64le = (b, o) => u32le(b, o) + u32le(b, o + 4) * 2 ** 32;
const fourcc = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));

const still = (width, height) => ({ duration: 0, width, height, hasAudio: false });

/** A file of these bytes, by its container's own signature: its facts, or null when the probe does not know it. */
export function probeMedia(bytes, name = '') {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (b.length < 12) return null;
    void name;
    try {
        const probe = sourceOf(b);
        return probe ? sanitize(probe(b)) : null;
    }
    catch {
        // Bytes that are not the container their signature claims: the run keeps what the file declared.
        return null;
    }
}

function sourceOf(b) {
    if (b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d) return png;
    if (b[0] === 0xff && b[1] === 0xd8) return jpeg;
    if (ascii(b, 0, 3) === 'GIF') return gif;
    if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return webp;
    if (b[0] === 0x42 && b[1] === 0x4d) return bmp;
    if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') return wav;
    if (ascii(b, 0, 4) === 'fLaC') return flac;
    if (ascii(b, 0, 4) === 'OggS') return ogg;
    if (ascii(b, 4, 4) === 'ftyp') return mp4;
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return ebml;
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return mp3; // ID3v2 tag before the frames
    if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return mp3;
    return null;
}

function png(b) {
    if (ascii(b, 12, 4) !== 'IHDR') return null;
    return still(u32be(b, 16), u32be(b, 20));
}

function jpeg(b) {
    for (let i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1];
        if (marker === 0xff) { i++; continue; }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        const length = u16be(b, i + 2);
        if (length < 2) return null;
        // SOF0–SOF15 carry the picture's size; C4, C8 and CC carry something else.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
            return still(u16be(b, i + 7), u16be(b, i + 5));
        i += 2 + length;
    }
    return null;
}

function gif(b) {
    if (ascii(b, 0, 3) !== 'GIF') return null;
    return still(u16le(b, 6), u16le(b, 8));
}

function webp(b) {
    const chunk = ascii(b, 12, 4);
    if (chunk === 'VP8X') return still(u24le(b, 24) + 1, u24le(b, 27) + 1);
    if (chunk === 'VP8L' && b[20] === 0x2f) {
        const width = 1 + (((b[22] & 0x3f) << 8) | b[21]);
        const height = 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6));
        return still(width, height);
    }
    if (chunk === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a)
        return still(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
    return null;
}

function bmp(b) {
    const width = i32le(b, 18), height = i32le(b, 22);
    return width > 0 && height !== 0 ? still(width, Math.abs(height)) : null;
}

function wav(b) {
    let byteRate = 0;
    for (let i = 12; i + 8 <= b.length;) {
        const id = ascii(b, i, 4), size = u32le(b, i + 4);
        if (id === 'fmt ') byteRate = u32le(b, i + 16);
        else if (id === 'data') return { duration: byteRate > 0 ? size / byteRate : 0, width: 0, height: 0, hasAudio: true };
        i += 8 + size + (size & 1);
    }
    return null;
}

function flac(b) {
    // STREAMINFO is the first metadata block: 20 bits of sample rate, 3 of channels, 5 of bit depth, 36 of samples.
    if ((b[4] & 0x7f) !== 0) return null;
    const at = 8, hi = u32be(b, at + 10), lo = u32be(b, at + 14);
    const rate = hi >>> 12;
    const samples = (hi & 0x0f) * 2 ** 32 + lo;
    return rate > 0 ? { duration: samples / rate, width: 0, height: 0, hasAudio: true } : null;
}

function ogg(b) {
    const first = ascii(b, 28, 8);
    let rate = 0, samples = 0;
    if (first === 'OpusHead') rate = 48000; // an Opus granule is always at 48 kHz
    else if (b[28] === 0x01 && ascii(b, 29, 6) === 'vorbis') rate = u32le(b, 40);
    if (!rate) return null;
    // The last page's granule is the stream's length; -1 (the end of the tag pages) names none.
    for (let i = b.length - 27; i >= 0; i--)
        if (ascii(b, i, 4) === 'OggS') {
            const granule = u64le(b, i + 6);
            if (granule > 0 && granule !== 2 ** 64 - 1) { samples = granule; break; }
        }
    return { duration: samples / rate, width: 0, height: 0, hasAudio: true };
}

/**
 * MP4, M4A, MOV: `moov/mvhd` for the length, a video `trak/tkhd` for the picture, any `soun` handler for sound. A
 * fragmented file (`moof` boxes, which a browser records) leaves `mvhd` at 0: then `mvex/mehd`, else the fragments'
 * own sample durations, give the length.
 */
function mp4(b) {
    const movie = { timescale: 0, duration: 0 };
    const tracks = new Map(); // track id → { timescale, width, height, audio }
    const fragments = new Map(); // track id → its fragments' sample durations, in the track's timescale
    let track = null, traf = null, fragmentDuration = 0;
    const walk = (from, to) => {
        for (let i = from; i + 8 <= to;) {
            let size = u32be(b, i), header = 8;
            if (size === 1) { size = u64be(b, i + 8); header = 16; }
            else if (size === 0) size = to - i;
            if (size < header || i + size > to) return;
            const type = ascii(b, i + 4, 4), at = i + header, end = i + size;
            switch (type) {
                case 'moov': case 'mdia': case 'mvex': case 'moof': walk(at, end); break;
                case 'trak': {
                    const t = { timescale: 0, width: 0, height: 0, audio: false };
                    const outer = track;
                    track = t;
                    walk(at, end);
                    track = outer;
                    if (t.timescale) tracks.set(trackIdOf(at, b), t);
                    break;
                }
                case 'traf': {
                    const f = { trackId: 0, defaultDuration: 0, total: 0 };
                    const outer = traf;
                    traf = f;
                    walk(at, end);
                    traf = outer;
                    if (f.trackId) fragments.set(f.trackId, (fragments.get(f.trackId) ?? 0) + f.total);
                    break;
                }
                case 'mvhd': {
                    const version = b[at];
                    movie.timescale = u32be(b, at + (version === 1 ? 20 : 12));
                    movie.duration = version === 1 ? u64be(b, at + 24) : u32be(b, at + 16);
                    break;
                }
                case 'mehd':
                    fragmentDuration = b[at] === 1 ? u64be(b, at + 8) : u32be(b, at + 4);
                    break;
                case 'tkhd': {
                    // width and height are 16.16 fixed point; a sound track's are 0.
                    const version = b[at], o = at + (version === 1 ? 88 : 76);
                    if (track) {
                        track.width = Math.max(track.width, u32be(b, o) / 65536);
                        track.height = Math.max(track.height, u32be(b, o + 4) / 65536);
                    }
                    break;
                }
                case 'mdhd': if (track) track.timescale = u32be(b, at + (b[at] === 1 ? 20 : 12)); break;
                case 'hdlr': if (track && ascii(b, at + 8, 4) === 'soun') track.audio = true; break;
                case 'tfhd': {
                    const flags = u32be(b, at) & 0xffffff;
                    if (traf) {
                        traf.trackId = u32be(b, at + 4);
                        let o = at + 8;
                        if (flags & 0x01) o += 8; // base-data-offset
                        if (flags & 0x02) o += 4; // sample-description-index
                        if (flags & 0x08) traf.defaultDuration = u32be(b, o);
                    }
                    break;
                }
                case 'trun': {
                    if (!traf) break;
                    const flags = u32be(b, at) & 0xffffff, count = u32be(b, at + 4);
                    let o = at + 8;
                    if (flags & 0x01) o += 4; // data-offset
                    if (flags & 0x04) o += 4; // first-sample-flags
                    const durationAt = (flags & 0x100) ? o : -1;
                    const step = (flags & 0x100 ? 4 : 0) + (flags & 0x200 ? 4 : 0) + (flags & 0x400 ? 4 : 0) + (flags & 0x800 ? 4 : 0);
                    for (let n = 0; n < count; n++) {
                        const duration = durationAt >= 0 ? u32be(b, durationAt + n * step) : traf.defaultDuration;
                        traf.total += duration;
                    }
                    break;
                }
                default: break;
            }
            i += size;
        }
    };
    walk(0, b.length);
    if (!movie.timescale) return null;
    let width = 0, height = 0, audio = false;
    for (const t of tracks.values()) {
        width = Math.max(width, t.width);
        height = Math.max(height, t.height);
        audio ||= t.audio;
    }
    let duration = movie.duration ? movie.duration / movie.timescale : 0;
    if (!duration && fragmentDuration) duration = fragmentDuration / movie.timescale;
    if (!duration)
        for (const [id, total] of fragments) {
            const scale = tracks.get(id)?.timescale;
            if (scale) duration = Math.max(duration, total / scale);
        }
    return { duration, width: Math.round(width), height: Math.round(height), hasAudio: audio };
}

/** The track id of the `trak` whose payload starts at `at` (its `tkhd`), read where its box says. */
function trackIdOf(at, b) {
    for (let i = at; i + 8 < b.length;) {
        let size = u32be(b, i), header = 8;
        if (size === 1) { size = u64be(b, i + 8); header = 16; }
        if (size < header) return 0;
        if (ascii(b, i + 4, 4) === 'tkhd') {
            const o = i + header;
            return u32be(b, o + (b[o] === 1 ? 20 : 12));
        }
        i += size;
    }
    return 0;
}

/** WebM and Matroska: EBML's Info/Duration (in TimecodeScale units) and the first track's size and type. */
function ebml(b) {
    const readId = (at) => {
        const first = b[at];
        let length = 1;
        while (length <= 4 && !(first & (0x80 >> (length - 1)))) length++;
        let id = first;
        for (let i = 1; i < length; i++) id = id * 256 + b[at + i];
        return { id, length };
    };
    const readSize = (at) => {
        const first = b[at];
        if (!first) return null;
        let length = 1;
        while (length <= 8 && !(first & (0x80 >> (length - 1)))) length++;
        let size = first & (0xff >> length);
        for (let i = 1; i < length; i++) size = size * 256 + b[at + i];
        return { size, length };
    };
    let timecodeScale = 1_000_000, duration = 0, width = 0, height = 0, audio = false;
    const walk = (from, to, depth) => {
        for (let i = from; i + 2 <= to && depth < 8;) {
            const id = readId(i), size = readSize(i + id.length);
            if (!size) return;
            const at = i + id.length + size.length, end = at + size.size;
            if (end > b.length) return;
            switch (id.id) {
                case 0x18538067: walk(at, end, depth + 1); break; // Segment
                case 0x1549a966: walk(at, end, depth + 1); break; // Info
                case 0x1654ae6b: walk(at, end, depth + 1); break; // Tracks
                case 0xae: walk(at, end, depth + 1); break; // TrackEntry
                case 0xe0: walk(at, end, depth + 1); break; // Video: its PixelWidth and PixelHeight
                case 0x2ad7b1: timecodeScale = Number(readUint(b, at, end)); break;
                case 0x4489: duration = readFloat(b, at, end); break;
                case 0xb0: width = Number(readUint(b, at, end)); break;
                case 0xba: height = Number(readUint(b, at, end)); break;
                case 0x83: if (Number(readUint(b, at, end)) === 2) audio = true; break; // TrackType: 2 is sound
                default: break;
            }
            i = end;
        }
    };
    walk(0, b.length, 0);
    if (!duration && !width && !height && !audio) return null;
    return {
        duration: timecodeScale ? (duration * timecodeScale) / 1e9 : 0,
        width,
        height,
        hasAudio: audio,
    };
}

function readUint(b, from, to) {
    let n = 0;
    for (let i = from; i < to; i++) n = n * 256 + b[i];
    return n;
}

function readFloat(b, from, to) {
    if (to - from === 4) return new DataView(b.buffer, b.byteOffset + from, 4).getFloat32(0);
    if (to - from === 8) return new DataView(b.buffer, b.byteOffset + from, 8).getFloat64(0);
    return 0;
}

const MP3_BITRATES = {
    // [version 1][layer 3, 2, 1] and [version 2/2.5][layer 3, 2, 1]: kbit/s.
    1: [[0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448], [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]],
    2: [[0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]],
};
const MP3_RATES = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 25: [11025, 12000, 8000] };

/** MP3: a Xing/Info header's frame count, else the bitrate a constant-bitrate stream declares. */
function mp3(b) {
    let at = 0;
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
        // ID3v2: 10 bytes, then four synchsafe size bytes.
        at = 10 + ((b[6] & 0x7f) << 21) + ((b[7] & 0x7f) << 14) + ((b[8] & 0x7f) << 7) + (b[9] & 0x7f);
    }
    for (let i = at; i + 4 < b.length; i++) {
        if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) continue;
        const bits = b[i + 1], versionBits = (bits >> 3) & 3, layerBits = (bits >> 1) & 3;
        if (versionBits === 1 || layerBits === 0) continue; // reserved
        const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 25;
        const layer = 4 - layerBits; // 3, 2 or 1
        const bitrateIndex = (b[i + 2] >> 4) & 0x0f, rateIndex = (b[i + 2] >> 2) & 3;
        if (bitrateIndex === 0 || bitrateIndex === 0x0f || rateIndex === 3) continue;
        const bitrate = MP3_BITRATES[version === 1 ? 1 : 2][layer - 1][bitrateIndex] * 1000;
        const rate = MP3_RATES[version][rateIndex];
        if (!bitrate || !rate) continue;
        // Xing/Info (the first frame's side information): a frame count, then the stream's length exactly.
        const mono = ((b[i + 3] >> 6) & 3) === 3;
        const side = version === 1 ? (mono ? 17 : 32) : (mono ? 9 : 17);
        for (const tag of ['Xing', 'Info']) {
            const x = b.indexOf(tag[0], i + 4 + side);
            if (x < 0) continue;
            if (ascii(b, x, 4) !== tag) continue;
            const flags = u32be(b, x + 4);
            if (flags & 1) {
                const frames = u32be(b, x + 8);
                const per = layer === 1 ? 384 : layer === 2 ? 1152 : version === 1 ? 1152 : 576;
                return { duration: (frames * per) / rate, width: 0, height: 0, hasAudio: true };
            }
        }
        return { duration: ((b.length - i) * 8) / bitrate, width: 0, height: 0, hasAudio: true };
    }
    return null;
}

/** A container's numbers, held to what a media asset means: seconds and pixels, non-negative and finite. */
function sanitize(facts) {
    const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
    const out = { duration: num(facts.duration), width: Math.round(num(facts.width)), height: Math.round(num(facts.height)), hasAudio: !!facts.hasAudio };
    if (facts.fps) out.fps = num(facts.fps);
    return out;
}
