/**
 * Motion-JPEG as a stream's media container (streams.js MEDIA_FORMATS): `video.mjpeg` is concatenated JPEG frames, one
 * ordinary file that grows while the stream records. Each frame carries its capture time in a JPEG comment segment
 * right after its SOI (`FF FE <len> t=<ISO>`), which image decoders skip. So the bytes hold the frame boundaries and
 * times, and a replay needs nothing else. Pure: bytes in, frames out (no DOM, no network).
 */
const SOI = 0xd8, EOI = 0xd9, SOS = 0xda, COM = 0xfe;
const standalone = m => m === 0x01 || (m >= 0xd0 && m <= 0xd7);
const time = x => typeof x === 'string' && !Number.isNaN(Date.parse(x));

/** A JPEG frame stamped with its capture time: a COM segment `t=<ISO>` inserted right after the SOI. */
export function stampFrame(frame, t) {
    const b = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
    if (b.length < 4 || b[0] !== 0xff || b[1] !== SOI)
        throw Error('not a JPEG frame (no SOI)');
    if (!time(t))
        throw Error(`a frame stamp is an ISO time, not ${t}`);
    const note = new TextEncoder().encode(`t=${t}`), len = note.length + 2;
    const out = new Uint8Array(b.length + 4 + note.length);
    out.set(b.subarray(0, 2), 0);
    out.set([0xff, COM, (len >> 8) & 0xff, len & 0xff], 2);
    out.set(note, 6);
    out.set(b.subarray(2), 6 + note.length);
    return out;
}

/**
 * The frames of an MJPEG file: { frames: [{ offset, length, t }], incomplete, problems }. `t` is the frame's stamp (ISO)
 * or null when it carries none (never guessed). `incomplete` counts the bytes after the last whole frame: a file that
 * still grows ends mid-frame, and those bytes are not a frame yet. The reader skips bytes between frames that are not a
 * JPEG and reports them in `problems` ({ offset, message }). It repairs nothing.
 */
export function parseMjpeg(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const frames = [], problems = [], n = b.length;
    let i = 0, incomplete = 0;
    const text = (from, to) => new TextDecoder().decode(b.subarray(from, to));
    while (i < n) {
        if (!(b[i] === 0xff && b[i + 1] === SOI)) {
            // Not at a frame: find the next SOI and say how much was skipped.
            let next = i + 1;
            while (next < n - 1 && !(b[next] === 0xff && b[next + 1] === SOI))
                next++;
            if (next >= n - 1) {
                problems.push({ offset: i, message: `${n - i} byte(s) at the end are not a JPEG frame` });
                break;
            }
            problems.push({ offset: i, message: `${next - i} byte(s) between frames are not a JPEG frame; skipped` });
            i = next;
            continue;
        }
        const start = i;
        let j = i + 2, t = null, end = -1, broken = null;
        segments: while (j < n) {
            if (b[j] !== 0xff) {
                broken = 'a segment does not start with FF';
                break;
            }
            while (j < n && b[j] === 0xff && b[j + 1] === 0xff)
                j++;
            if (j + 1 >= n)
                break;
            const marker = b[j + 1];
            if (marker === EOI) {
                end = j + 2;
                break;
            }
            if (marker === SOI) {
                broken = 'a new frame starts before this one ended';
                break;
            }
            if (standalone(marker)) {
                j += 2;
                continue;
            }
            if (j + 3 >= n)
                break;
            const len = (b[j + 2] << 8) | b[j + 3];
            if (len < 2) {
                broken = 'a segment has an impossible length';
                break;
            }
            if (j + 2 + len > n)
                break;
            if (marker === COM && t === null) {
                const m = /^t=(.+)$/.exec(text(j + 4, j + 2 + len));
                if (m && time(m[1]))
                    t = m[1];
            }
            j += 2 + len;
            if (marker === SOS) {
                // Entropy-coded data: runs until a marker that is neither a stuffed zero nor a restart marker.
                while (j < n) {
                    if (b[j] === 0xff && j + 1 < n && b[j + 1] !== 0x00 && !(b[j + 1] >= 0xd0 && b[j + 1] <= 0xd7) && b[j + 1] !== 0xff)
                        continue segments;
                    j++;
                }
                break;
            }
        }
        if (end > 0) {
            frames.push({ offset: start, length: end - start, t });
            i = end;
            continue;
        }
        if (broken) {
            problems.push({ offset: start, message: `frame at byte ${start}: ${broken}; skipped` });
            i = start + 2;
            continue;
        }
        // Ran out of bytes inside a frame: the file is still growing (or was cut off).
        incomplete = n - start;
        break;
    }
    return { frames, incomplete, problems };
}

/**
 * Each frame's time in seconds from `startMs` (the stream's start; default the first stamped frame). A frame with no
 * stamp holds the previous frame's time (the player shows it, but never at a guessed moment). Returns
 * { times, duration, stamped }: `stamped` false when no frame has a time — then times are frame indices at 1 s, and
 * the caller must say that the timing is not known.
 */
export function frameTimes(frames, startMs = null) {
    const known = frames.map(f => f.t === null ? null : Date.parse(f.t));
    const first = known.find(x => x !== null) ?? null;
    if (first === null)
        return { times: frames.map((_, i) => i), duration: Math.max(0, frames.length - 1), stamped: false };
    const zero = Number.isFinite(startMs) ? startMs : first;
    let last = (first - zero) / 1000;
    const times = known.map(x => (last = x === null ? last : (x - zero) / 1000));
    return { times, duration: Math.max(0, ...times), stamped: true };
}

/**
 * The first STAMPED frame starting at or after `from` in `bytes` (a slice read from anywhere in a file): its offset
 * in `bytes` and its stamp, or null when none starts there. A stamped frame begins `FF D8 FF FE <len> t=<ISO>`, which
 * no JPEG's entropy-coded data can contain (an FF there is followed by 00 or a restart marker) — so a reader that
 * lands mid-file finds the next frame boundary without guessing, the way a player seeks in a long file by range reads.
 */
export function nextStampedFrame(bytes, from = 0) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = Math.max(0, from); i + 8 <= b.length; i++) {
        if (b[i] !== 0xff || b[i + 1] !== SOI || b[i + 2] !== 0xff || b[i + 3] !== COM || b[i + 6] !== 0x74 || b[i + 7] !== 0x3d)
            continue;
        const len = (b[i + 4] << 8) | b[i + 5];
        if (len < 4 || i + 4 + len > b.length)
            return null; // the stamp runs past what was read: read further to know it
        const t = new TextDecoder().decode(b.subarray(i + 8, i + 4 + len));
        if (time(t))
            return { offset: i, t };
    }
    return null;
}

/**
 * The frames to play at `fps`, at most `limit` of them, as indices into `frames` (ascending, no repeat): one at each
 * 1/fps second of the stream's own time when its frames are stamped, else the stream spread evenly over `limit`
 * frames. A stream captured slower than `fps` gives each of its frames once, so the art never repeats a still.
 * `stamped` is `frameTimes`' answer: without stamps, `times` holds frame indices, not seconds.
 */
export function sampledFrames(frames, times, { fps = 10, limit = 60, stamped = true } = {}) {
    const n = frames.length, most = Math.max(1, Math.min(Math.round(limit), n));
    if (!n) return [];
    if (!stamped)
        return Array.from({ length: most }, (_, k) => (most === 1 ? 0 : Math.round((k * (n - 1)) / (most - 1))));
    const step = 1 / Math.max(0.001, fps), out = [];
    for (let k = 0; out.length < most; k++) {
        const t = k * step;
        if (t > times[n - 1]) break;
        const at = frameAt(times, t);
        if (at >= 0 && out[out.length - 1] !== at) out.push(at);
    }
    return out;
}

/** The frame showing at `seconds` (the last one whose time is ≤ it), or -1 before the first (times ascending). */
export function frameAt(times, seconds) {
    let lo = 0, hi = times.length - 1, at = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (times[mid] <= seconds) {
            at = mid;
            lo = mid + 1;
        }
        else
            hi = mid - 1;
    }
    return at;
}

/**
 * The size of a JPEG frame from its start-of-frame segment (any SOFn but DHT, JPG and DAC): { width, height } in
 * pixels, or null when the bytes hold no SOF before the scan (not a JPEG, or cut short).
 */
export function jpegSize(frame) {
    const b = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
    if (b.length < 4 || b[0] !== 0xff || b[1] !== SOI)
        return null;
    for (let i = 2; i + 4 <= b.length;) {
        if (b[i] !== 0xff)
            return null;
        const marker = b[i + 1];
        if (marker === 0xff) {
            i++;
            continue;
        }
        if (standalone(marker)) {
            i += 2;
            continue;
        }
        if (marker === SOS || marker === EOI)
            return null;
        const len = (b[i + 2] << 8) | b[i + 3];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            if (i + 9 > b.length)
                return null;
            const height = (b[i + 5] << 8) | b[i + 6], width = (b[i + 7] << 8) | b[i + 8];
            return width && height ? { width, height } : null;
        }
        i += 2 + len;
    }
    return null;
}
