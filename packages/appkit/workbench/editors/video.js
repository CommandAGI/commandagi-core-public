/**
 * Video and audio files with native controls. A stream's recording (runs/<run>/streams/<uid>.<channel>@<replica>/video.webm) is
 * an ordinary file that grows while its stream is open; a reload shows what the stream wrote since. There are no live
 * or virtual files. To watch a device live, use the place where it is operated (the devices view).
 */
import { h, button, tool, notice } from '../dom.js';
import { classify } from '../../../domain/world/namespace.js';
import { fileBar, flow } from './chrome.js';
import { mjpegPlayer } from './mjpeg.js';
import { linkMedia, probeDuration, timingDirOf } from './stream.js';
import { l10n } from '../i18n.js';
import { AUDIO_MIME, DECODE_LIMIT, mountAudio, wavLayout, pcmFrames } from './audio.js';
import { palette, surface, drawFitted, drawWaveform, decodeImage, peaksOf, DENSITY, MONO } from '../picture.js';
import { parseMjpeg } from '../../../domain/world/mjpeg.js';
import { clipsOf } from '../../../domain/world/clips.js';
import { parseRecords } from '../../../domain/world/streams.js';
const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4' };
const streamKind = p => { try {
    return classify(p)?.kind;
}
catch {
    return null;
} };
/** A stream's recording's medium ('video' | 'audio'), or null for a file that is not one. */
const streamMedium = p => { try {
    return classify(p)?.medium ?? null;
}
catch {
    return null;
} };
/** The videos the video editor imports (apps.json `video-editor`, its import row). */
const EDITABLE = new Set(['.mp4', '.m4v', '.webm', '.mov']);
const clock = s => Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–';
/** The stream's start stamp (epoch ms) from the stream.json beside a stream recording, or null (a plain video file has none). */
async function streamStart(ctx, where) {
    if (where?.kind !== 'stream-media' || !ctx.source)
        return null;
    const meta = await ctx.source.read(ctx.path.split('/').slice(0, -1).concat('stream.json').join('/')).then(r => JSON.parse(new TextDecoder().decode(r.bytes)), () => null);
    const start = Date.parse(meta?.started ?? '');
    return Number.isFinite(start) ? start : null;
}
/**
 * Where in a recording its picture is: a tenth of the way in. Many recordings open on black, a slate or a fade, so the
 * first frame is the least like the rest; a tenth in is past those and still in the opening shot.
 */
const POSTER_AT = 0.1;
/** A media element that never answers (a codec this browser lacks, a file cut short) gives no picture after this. */
const MEDIA_WAIT_MS = 15000;

/** The frame of a video file at POSTER_AT of its length, fit into the tile. Same bytes, same frame. */
async function videoPicture(file, type, ctx) {
    // A video the source answers by address (`file.href`: a large file, a share link) is read in ranges, not whole.
    const url = file.href && !file.bytes?.byteLength ? null : URL.createObjectURL(new Blob([file.bytes], { type }));
    const el = h('video', { muted: true, playsInline: true, preload: 'auto', src: url ?? file.href });
    try {
        await new Promise((resolve, reject) => {
            // i18n-ignore: caught by previews.js, never shown
            const timer = setTimeout(() => reject(Error('the video gave no frame')), MEDIA_WAIT_MS);
            const done = () => { clearTimeout(timer); resolve(); };
            // i18n-ignore: caught by previews.js, never shown
            el.addEventListener('error', () => { clearTimeout(timer); reject(Error('this browser cannot decode the video')); }, { once: true });
            el.addEventListener('loadedmetadata', () => {
                // A recording still being written has no duration and cannot be seeked: its first frame is the picture.
                const at = Number.isFinite(el.duration) ? el.duration * POSTER_AT : 0;
                if (at > 0) {
                    el.addEventListener('seeked', done, { once: true });
                    el.currentTime = at;
                }
                else if (el.readyState >= 2)
                    done();
                else
                    el.addEventListener('loadeddata', done, { once: true });
            }, { once: true });
        });
        const s = surface(ctx.width, ctx.height);
        drawFitted(s, el, el.videoWidth || ctx.width, el.videoHeight || ctx.height, { background: palette(ctx.theme).bg });
        return s.canvas;
    }
    finally {
        el.removeAttribute('src');
        el.load();
        URL.revokeObjectURL(url);
    }
}
const clockOf = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(s < 10 ? 1 : 0).padStart(s < 10 ? 4 : 2, '0')}`;
/** The last stretch of a recording of clips that a tile's picture draws: a shape, not an hour of an hour. */
const CLIP_PICTURE_MS = 20_000;
/**
 * The clips of an audio stream's recording, from its timing companion beside it (docs/formats.md § audio clips); null
 * when it has none, or names one clip (then the file is the recording, and the file itself is drawn).
 */
async function recordedClips(file, ctx) {
    if (!ctx.read || !file.path)
        return null;
    const dir = String(file.path).replace(/\/[^/]+$/, ''), timing = timingDirOf(dir), parent = dir.slice(0, dir.lastIndexOf('/'));
    if (!timing)
        return null;
    // The timing companion is the stream folder's sibling: a ref from the file's own folder climbs one level.
    const records = await ctx.read(`../${timing.slice(parent.length + 1)}/records.jsonl`).catch(() => null);
    if (!records)
        return null;
    const { records: parsed } = parseRecords(new TextDecoder().decode(records.bytes));
    // A seal is the stream's checkpoint, not a clip: it names no byte range.
    const { clips } = clipsOf(parsed.filter(r => r.kind !== 'seal'), file.bytes.byteLength);
    return clips.length > 1 ? clips : null;
}
/** One clip's samples (at most two channels) and its length, or null when the browser cannot decode it. */
async function clipSamples(file, ext, clip) {
    const bytes = file.bytes.slice(clip.offset, clip.offset + clip.length);
    if (ext === '.wav') {
        const layout = wavLayout(bytes);
        if (!layout?.encoding || layout.dataOffset === null)
            return null;
        const frame = layout.bits / 8 * layout.channels, size = Math.floor(Math.min(layout.dataBytes, bytes.byteLength - layout.dataOffset) / frame) * frame;
        const channels = pcmFrames(new Uint8Array(bytes, layout.dataOffset, size), layout).slice(0, 2);
        return channels.length ? { channels, seconds: size / frame / layout.rate } : null;
    }
    try {
        const b = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes);
        return { channels: Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c)), seconds: b.duration };
    }
    catch {
        return null;
    }
}
/**
 * A recording of clips as its picture: each clip at the time its timing companion names, the gaps between clips empty.
 * The last CLIP_PICTURE_MS of the recording is drawn, or all of it when it is shorter.
 */
async function clipPicture(file, ext, clips, ctx) {
    const drawn = [];
    let from = null, end = null;
    for (let i = clips.length - 1; i >= 0; i--) {
        const samples = await clipSamples(file, ext, clips[i]), at = Date.parse(clips[i].t);
        if (!samples || !Number.isFinite(at))
            continue;
        const stop = at + samples.seconds * 1000;
        if (end === null)
            end = stop;
        if (end - at > CLIP_PICTURE_MS && drawn.length)
            break;
        drawn.unshift({ at, stop, ...samples });
        from = at;
    }
    if (!drawn.length)
        return null;
    const span = Math.max(1, end - from), s = surface(ctx.width, ctx.height), { g, width, height } = s;
    const c = palette(ctx.theme), lanes = Math.max(1, Math.min(2, ...drawn.map(d => d.channels.length)));
    g.fillStyle = c.bg;
    g.fillRect(0, 0, width, height);
    const foot = 18, lane = (height - foot) / lanes, px = ms => (ms - from) / span * width;
    for (let ch = 0; ch < lanes; ch++) {
        const mid = lane * ch + lane / 2, amp = lane / 2 - 4;
        // The zero line runs through the gaps too: a gap is silence, not the end of the file.
        g.fillStyle = c.faint;
        g.fillRect(0, Math.round(mid), width, 1);
        g.fillStyle = c.muted;
        for (const d of drawn) {
            if (d.channels.length <= ch)
                continue;
            const x0 = px(d.at), cols = Math.max(1, Math.round((px(d.stop) - x0) * DENSITY)), p = peaksOf(d.channels[ch], cols), w = (px(d.stop) - x0) / cols;
            for (let i = 0; i < cols; i++)
                g.fillRect(x0 + i * w, mid - p[i * 2 + 1] * amp, Math.max(1 / DENSITY, w), Math.max(1 / DENSITY, (p[i * 2 + 1] - p[i * 2]) * amp));
        }
        if (ch) {
            g.fillStyle = c.line;
            g.fillRect(0, lane * ch, width, .5);
        }
    }
    g.font = `10px ${MONO}`;
    g.fillStyle = c.dim;
    g.textBaseline = 'middle';
    g.fillText(clockOf(span / 1000), 6, height - foot / 2);
    return s.canvas;
}
/**
 * A sound file's waveform, a lane per channel (at most two), as the audio view draws it. A PCM WAV is read as it is;
 * another file is decoded whole by the browser, only up to the audio view's own limit.
 */
async function soundPicture(file, ext, ctx) {
    let channels = null, seconds = 0;
    // A recording of clips (docs/formats.md § audio clips) is drawn clip by clip: the browser's own decode of such a
    // file is not the recording (a WAV or MP4 one plays its first clip and stops; a WebM one plays the gaps as sound).
    const clips = await recordedClips(file, ctx).catch(() => null);
    if (clips) {
        const picture = await clipPicture(file, ext, clips, ctx);
        if (picture)
            return picture;
    }
    const layout = ext === '.wav' ? wavLayout(file.bytes) : null;
    if (layout?.encoding && layout.dataOffset !== null) {
        const frameBytes = layout.bits / 8 * layout.channels, bytes = Math.floor(Math.min(layout.dataBytes, file.bytes.byteLength - layout.dataOffset) / frameBytes) * frameBytes;
        channels = pcmFrames(new Uint8Array(file.bytes, layout.dataOffset, bytes), layout).slice(0, 2);
        seconds = bytes / frameBytes / layout.rate;
    }
    else {
        const Offline = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
        if (!Offline || file.bytes.byteLength > DECODE_LIMIT)
            return null;
        const b = await new Offline(1, 1, 44100).decodeAudioData(file.bytes.slice(0));
        channels = Array.from({ length: Math.min(2, b.numberOfChannels) }, (_, c) => b.getChannelData(c));
        seconds = b.duration;
    }
    return drawWaveform(surface(ctx.width, ctx.height), channels, { colors: palette(ctx.theme), label: clockOf(seconds) }).canvas;
}
/** A Motion-JPEG recording's frame at POSTER_AT of its frames (stamped or not), fit into the tile. */
async function mjpegPicture(file, ctx) {
    const data = new Uint8Array(file.bytes), { frames } = parseMjpeg(data);
    if (!frames.length)
        return null;
    const f = frames[Math.min(frames.length - 1, Math.floor(frames.length * POSTER_AT))];
    const bitmap = await decodeImage(data.slice(f.offset, f.offset + f.length), 'image/jpeg', ctx);
    try {
        const s = surface(ctx.width, ctx.height);
        drawFitted(s, bitmap, bitmap.width, bitmap.height, { background: palette(ctx.theme).bg });
        return s.canvas;
    }
    finally {
        bitmap.close();
    }
}

export const video = {
    id: 'video', name: 'Media player', extensions: [...new Set([...Object.keys(MIME), ...Object.keys(AUDIO_MIME)]), '.mjpeg'], defaults: true, capabilities: { edit: false },
    // Kept across the shell's redraws (registry.js keepAlive): a remount made a fresh blob URL, which loaded the media
    // again, and dropped the keys pressed meanwhile.
    keepAlive: true,
    /**
     * A video's frame, a camera recording's frame, and a sound's waveform (docs/suggestions.md § previews): a sound file,
     * or an audio stream's recording (`audio.webm`, `audio.mp4` … in a run). Only a sound draws a waveform.
     */
    preview(file, ctx) {
        const ext = /\.[^.]+$/.exec(file.name.toLowerCase())?.[0] ?? '';
        if (ext === '.mjpeg')
            return mjpegPicture(file, ctx);
        if (AUDIO_MIME[ext] || streamMedium(file.path) === 'audio')
            return soundPicture(file, ext, ctx);
        return videoPicture(file, MIME[ext] ?? '', ctx);
    },
    mount(container, file, ctx) {
        const ext = /\.[^.]+$/.exec(file.name.toLowerCase())?.[0] ?? '';
        if (ext === '.mjpeg')
            return mountMjpeg(container, file, ctx);
        // A sound file shows its waveform; a stream's growing recording keeps the player and its clock.
        if (AUDIO_MIME[ext] && (file.bytes?.byteLength || file.href) && streamKind(ctx.path) !== 'stream-media')
            return mountAudio(container, file, ctx);
        // When a source serves the file by address (a share link: `file.href`), the browser reads it in byte ranges.
        const url = file.href && !file.bytes?.byteLength ? null : URL.createObjectURL(new Blob([file.bytes], { type: MIME[ext] ?? file.mime ?? '' }));
        const info = h('span', { class: 'ed-ro' }), notes = h('div', { class: 'ed-notes' });
        const el = h('video', { class: 'ev-video', src: url ?? file.href, controls: true, playsInline: true, preload: 'metadata' });
        el.addEventListener('loadedmetadata', () => { info.textContent = `${el.videoWidth} × ${el.videoHeight} · ${clock(el.duration)}`; if (ctx.state?.t && ctx.state.t < el.duration)
            el.currentTime = ctx.state.t; });
        el.addEventListener('pause', () => ctx.onState({ t: el.currentTime }));
        el.addEventListener('error', () => notes.replaceChildren(notice(l10n('workbench.ui.this-browser-cannot-decode-value-value2', 'This browser cannot decode {value}{value2}.', { value: ext || 'this video', value2: ext === '.mov' ? l10n('workbench.ui.quicktime-download-it-or-convert-to', ' (QuickTime); download it or convert to mp4/webm') : '' }), 'warn')));
        let where = null;
        try {
            where = classify(ctx.path);
        }
        catch { }
        if (where?.kind === 'stream-media')
            notes.replaceChildren(notice(l10n('workbench.ui.unit-channel-run-run-a-stream', '{unit} · {channel} · run {run}: a stream recording. It grows while the stream is open; reload for the latest.', { unit: where.unit, channel: where.channel, run: where.run }), 'muted'));
        // Reading the file again matters only for a recording that is still growing; a finished file has nothing new.
        const reload = ctx.reload && where?.kind === 'stream-media' ? tool('refresh', l10n('workbench.ui.reload', 'Reload'), () => { ctx.onState({ t: el.currentTime }); ctx.reload(); }, { title: l10n('workbench.ui.read-the-file-again-a-recording', 'Read the file again (a recording may have grown)') }) : null;
        // A video or a sound is the start of an edit: the video editor takes it as the first clip of a new sequence.
        const edit = ctx.openWith && EDITABLE.has(ext) ? tool('film', l10n('workbench.ui.edit-in-the-video-editor', 'Edit in the video editor'), () => { ctx.onState({ t: el.currentTime }); ctx.openWith('video-editor'); }, { title: l10n('workbench.ui.a-new-sequence-with-this-file-as', 'A new sequence with this file as its first clip; the file stays as it is') }) : null;
        container.append(fileBar(file, ctx, reload, edit, info), notes, h('div', { class: 'ev-media' }, el));
        // A video is worth watching alone, so this pane can go to cinema (Mod+Shift+Enter) while it is mounted.
        const release = ctx.claimCinema?.() ?? (() => { });
        // The stream's start stamp puts a stream's recording on its pane's clock; the time bar plays and seeks it while the pane has focus.
        let gone = false, link = null;
        void streamStart(ctx, where).then(start => {
            if (gone || start === null)
                return;
            let durationMs = null;
            link = linkMedia(ctx, { id: `media:${ctx.path}`, label: where.channel ?? file.name, el, start, durationMs: () => durationMs });
            if (!link.el)
                return;
            notes.after(link.el);
            void probeDuration(el).then(d => { if (!gone && d !== null) {
                durationMs = d * 1000;
                ctx.clock.touch();
            } });
        });
        // No `el.load()` after the src goes: in WebKit (Safari's engine) it stops the player's pipeline from the page's
        // own thread while the pipeline's source waits for that thread, and the page froze for good when a redraw
        // remounted the player (browser_media_webkit, gate 77c19cb255). The element is dropped; collecting it frees it.
        return () => { gone = true; link?.dispose(); release(); el.pause(); el.removeAttribute('src'); URL.revokeObjectURL(url); };
    }
};
/**
 * A stream's Motion-JPEG recording (video.mjpeg: stamped JPEG frames that grow while the stream records). The times are
 * the frames' own stamps, counted from the stream's start when its stream.json is beside it.
 */
async function mountMjpeg(container, file, ctx) {
    let where = null;
    try {
        where = classify(ctx.path);
    }
    catch { }
    let link = null;
    const start = await streamStart(ctx, where);
    const p = mjpegPlayer(file.bytes, { start, className: 'ev-video' });
    const info = h('span', { class: 'ed-ro' }, l10n('workbench.ui.frames-motion-jpeg', '{count, plural, one {# frame} other {# frames}} · motion JPEG', { count: p.parsed.frames.length }));
    const notes = h('div', { class: 'ed-notes' });
    if (where?.kind === 'stream-media')
        notes.replaceChildren(notice(l10n('workbench.ui.value-channel-run-run-a-stream', '{value} · {channel} · run {run}: a stream recording (stamped JPEG frames). It grows while the stream is open; reload for the latest.', { value: where.unit ?? 'run', channel: where.channel, run: where.run }), 'muted'));
    if (Number.isFinite(ctx.state?.t))
        p.el.currentTime = ctx.state.t;
    p.el.addEventListener('pause', () => ctx.onState({ t: p.el.currentTime }));
    const reload = ctx.reload ? tool('refresh', l10n('workbench.ui.reload', 'Reload'), () => { ctx.onState({ t: p.el.currentTime }); ctx.reload(); }, { title: l10n('workbench.ui.read-the-file-again-a-recording', 'Read the file again (a recording may have grown)') }) : null;
    container.append(fileBar(file, ctx, reload, info), notes, h('div', { class: 'ev-media' }, p.el));
    const release = ctx.claimCinema?.() ?? (() => { });
    // Its frames' stamps place it on its pane's clock; the time bar is its transport while the pane has focus.
    link = start === null ? { el: null, dispose() { } } : linkMedia(ctx, { id: `media:${ctx.path}`, label: where?.channel ?? file.name, el: p.el, start, durationMs: () => Number.isFinite(p.el.duration) ? p.el.duration * 1000 : null, controls: [...p.el.querySelectorAll('.ev-mjpeg-controls')] });
    if (link.el)
        notes.after(link.el);
    return () => { link.dispose(); release(); p.dispose(); };
}
