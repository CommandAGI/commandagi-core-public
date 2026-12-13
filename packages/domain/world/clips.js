/**
 * Audio as CLIPS (docs/formats.md § audio clips): what a host sends on an audio channel over the host wire is a train of
 * short clips, each a whole file in its own container (a ~1 s WebM/Opus clip from ffmpeg or a browser's MediaRecorder,
 * a WAV clip from sox or arecord, an AAC clip in MP4 from a phone). The cloud thread that terminates the socket cannot
 * decode or re-encode them, so it records them as they came. The stream's one media file `audio.<container>` is the
 * clips appended whole, one container per file. Each clip's place in the file and its capture time are an event of the
 * stream's timing companion `<channel>-at` (bytes.js `timingChannelOf`, `{ offset, length }`, the same record that a
 * raw bytes capture gets). A WebM file of clips is a valid EBML stream (RFC 8794: EBML documents concatenated). A WAV
 * or MP4 file of clips is not one playable file; a reader reads it clip by clip through its timing.
 *
 * Pure: bytes in, answers out. When a clip's own magic bytes name no known container, this module does not guess.
 */

/** The containers a clip may come in, and the content type of a file of them. */
export const CLIP_CONTAINERS = Object.freeze({ webm: 'audio/webm', ogg: 'audio/ogg', wav: 'audio/wav', mp4: 'audio/mp4' });

/**
 * The one container a device that pushes clips sends (a CommandAGI camera's microphone posts 1 s WAV clips over HTTPS,
 * drivers/lan-audio-push.mjs). A channel that a device pushes clips on is opened as `audio.wav`, and a clip in another
 * container is refused, never converted to this one.
 */
export const PUSHED_CLIP_FORMAT = 'wav';

const at = (b, i, ...xs) => xs.every((x, k) => b[i + k] === x);
const ascii = (b, i, s) => [...s].every((ch, k) => b[i + k] === ch.charCodeAt(0));

/** The container of one clip by its magic bytes (EBML, OggS, RIFF…WAVE, …ftyp), or null when it is none of them. */
export function clipContainer(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
    if (b.length >= 4 && at(b, 0, 0x1a, 0x45, 0xdf, 0xa3))
        return 'webm';
    if (b.length >= 4 && ascii(b, 0, 'OggS'))
        return 'ogg';
    if (b.length >= 12 && ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE'))
        return 'wav';
    if (b.length >= 8 && ascii(b, 4, 'ftyp'))
        return 'mp4';
    return null;
}

/**
 * The clips of an audio stream from its timing records (`<channel>-at` records.jsonl, parsed): each clip's byte range
 * and capture time, in file order, `[{ offset, length, t }]`. A record that does not name a whole byte range inside
 * `size` (when given) is left out and counted in `problems`. The function never stretches it to fit.
 */
export function clipsOf(timing, size = Infinity) {
    const clips = [];
    let problems = 0;
    for (const r of timing ?? []) {
        const d = r?.data, offset = d?.offset, length = d?.length;
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0 || offset + length > size || typeof r.t !== 'string' || Number.isNaN(Date.parse(r.t))) {
            problems++;
            continue;
        }
        clips.push({ offset, length, t: r.t });
    }
    clips.sort((a, b) => a.offset - b.offset);
    return { clips, problems };
}

/**
 * The clip sounding at `t` (epoch ms): the last one in file order captured at or before it, or -1 before the first.
 * A gap between two clips is a gap — the clip before it ends at its own end, and the player says nothing is sounding.
 */
export function clipAt(clips, t) {
    let found = -1;
    for (let i = 0; i < (clips ?? []).length; i++)
        if (Date.parse(clips[i].t) <= t)
            found = i;
    return found;
}
