/**
 * Live channel media from a paired host (docs/commandagi.md §3 "reach"). It follows the channel's one growing
 * media file there (video.webm from a page's camera or screen, video.mjpeg from a host-wire camera) through the relay;
 * the other host pushes bytes as it writes them, and this module plays them on arrival:
 *
 *   .mjpeg  each whole frame drawn when complete (world/mjpeg.js), with its capture time
 *   .webm   appended in order to a MediaSource (codecs from the file header, world/streams.js webmType), near the
 *           live edge
 *   .mp4    the same for a fragmented MP4 (Safari's MediaRecorder); codecs from the moov (streams.js mp4Type), so it
 *           plays once the header is whole. A non-fragmented MP4 has no moov until it ends; it opens whole
 *   other   not played live; it says so, and the file opens whole from the files
 *
 * A channel's audio-only file is `audio.*` (a computer's microphone): it plays in an audio element under the product's
 * own controls, not a black video box. Its waveform is drawn from the element's own sound (an analyser), never from
 * the arriving file: those bytes are not decoded here.
 *
 * Nothing is invented between frames: a quiet camera shows its last frame and its time. The other host records; this
 * page records nothing. Bytes arrive raw (no base64) at the page's pace: a slow page makes the other host wait. A live
 * .mjpeg view far behind moves to a frame near the end (a "skipped" push, shown in the status line); the other host's
 * file keeps every frame. A .webm never skips (its clusters are continuous); a lagging player jumps to the live edge.
 *
 * An audio-only stream (`audio.webm`, `audio.mp4`: a microphone, a screen share's sound) gets the product's own audio
 * controls, as the audio editor has them: its waveform while it plays (an analyser on the element, drawn on a canvas),
 * play/pause, mute and a volume slider. A video stream keeps the element's own controls.
 *
 *   remoteMediaView({ host, path, follow(host, args, { onData, onEnd }) → { close }, audio }) → { el, close() }
 *   `path` is the file's address there (`local://<host>/<mount>/<path>`, as the host's tree names a stream), or a path
 *   of its home drive. `audio` says the channel records sound only (default: the file is named audio.*).
 */
import { h, button, notice } from './dom.js';
import { parseMjpeg } from '../../domain/world/mjpeg.js';
import { webmType, mp4Type } from '../../domain/world/streams.js';
import { l10n } from './i18n.js';
import { isAddress, parseAddress } from '../../domain/world/addresses.js';
const join = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a, 0); out.set(b, a.length); return out; };
export function remoteMediaView({ host, path, follow, audio }) {
    const kind = /\.mjpeg$/i.test(path) ? 'mjpeg' : /\.webm$/i.test(path) ? 'webm' : /\.mp4$/i.test(path) ? 'mp4' : 'other';
    const soundOnly = audio ?? /(^|\/)audio\.[^/]+$/i.test(path);
    const status = h('small', { class: 'muted selectable' }, l10n('workbench.ui.following-host-path', 'Following {host}:{path}…', { host, path }));
    const el = h('figure', { class: 'remote-media' });
    let received = 0, handle = null, closed = false, url = null, pending = new Uint8Array(0);
    // What the audio controls are doing (for the status line and the checks): the peak just heard, whether it plays.
    const sound = { level: 0, playing: false, graph: false };
    const say = text => { status.textContent = `${host}:${path} · ${text}`; };
    const end = ({ reason } = {}) => say(l10n('workbench.ui.received-bytes-value', '{received} bytes · {value}', { received, value: reason === 'let go' ? l10n('workbench.ui.stopped', 'Stopped') : l10n('workbench.ui.ended-value', 'Ended: {value}', { value: reason ?? 'the other host stopped' }) }));
    let onBytes, inside = () => ({});
    if (kind === 'mjpeg') {
        const img = h('img', { class: 'ev-video', alt: l10n('workbench.ui.path-on-host', '{path} on {host}', { path, host }) });
        el.append(img, status);
        onBytes = bytes => {
            pending = join(pending, bytes);
            const { frames } = parseMjpeg(pending);
            const last = frames.at(-1);
            if (!last)
                return;
            if (url)
                URL.revokeObjectURL(url);
            url = URL.createObjectURL(new Blob([pending.subarray(last.offset, last.offset + last.length)], { type: 'image/jpeg' }));
            img.src = url;
            say(l10n('workbench.ui.received-bytes-frame-value', '{received} bytes · frame {value}', { received, value: last.t ? l10n('workbench.ui.captured-slice-utc', 'Captured {slice} UTC', { slice: last.t.slice(11, 23) }) : l10n('workbench.ui.without-a-capture-time', 'Without a capture time') }));
            pending = pending.slice(last.offset + last.length);
        };
    }
    else if ((kind === 'webm' || kind === 'mp4') && globalThis.MediaSource) {
        const typeOf = kind === 'webm' ? webmType : mp4Type;
        // `audio.webm`/`audio.mp4` is a microphone's, not a camera's: it plays in an audio element, never muted, under
        // the product's own controls (a waveform, play/pause, mute and volume); a video keeps the element's own.
        const player = soundOnly ? h('audio', { class: 'ev-audio', autoplay: true, muted: false, controls: false, 'aria-label': l10n('workbench.ui.path-on-host', '{path} on {host}', { path, host }) })
            : h('video', { class: 'ev-video', autoplay: true, muted: true, playsInline: true, controls: true });
        el.append(player, ...(soundOnly ? audioControls(player, sound) : []), status);
        const ms = new MediaSource();
        player.src = url = URL.createObjectURL(ms);
        let head = new Uint8Array(0), buffer = null, queue = [], failed = null, waiting = [];
        inside = () => ({ mediaSource: ms.readyState, buffer: !!buffer, updating: buffer?.updating ?? null, queued: queue.length, header: head.length, failed });
        // The player's pace is the flow control: while more than a few parts wait, the push is not finished, so the
        // other host gets no credit for it.
        const QUEUED = 4, release = () => { if (queue.length <= QUEUED || failed)
            for (const w of waiting.splice(0))
                w(); };
        const pump = () => {
            if (!buffer || buffer.updating || !queue.length || failed)
                return release();
            try {
                buffer.appendBuffer(queue.shift());
            }
            catch (e) {
                failed = e.message;
                say(l10n('workbench.ui.cannot-be-played-here-failed', 'Cannot be played here: {failed}', { failed }));
            }
            release();
        };
        const opened = new Promise(r => ms.addEventListener('sourceopen', r, { once: true }));
        onBytes = async bytes => {
            if (!buffer) {
                head = join(head, bytes);
                const type = typeOf(head);
                if (!type) {
                    if (head.length > 65536)
                        say(l10n('workbench.ui.its-header-names-no-codec-this', 'Its header names no codec this page knows: open the file from the files when it ends'));
                    else
                        say(l10n('workbench.ui.received-bytes-waiting-for-the-header', '{received} bytes · waiting for the header that names its codecs', { received }));
                    return;
                }
                if (!MediaSource.isTypeSupported(type))
                    return say(l10n('workbench.ui.type-cannot-be-played-in-this', '{type} cannot be played in this browser', { type }));
                await opened;
                buffer = ms.addSourceBuffer(type);
                buffer.mode = 'sequence';
                buffer.addEventListener('updateend', () => {
                    pump();
                    // Stay near the live edge: arriving bytes are the other host's now.
                    const b = player.buffered;
                    if (b.length && b.end(b.length - 1) - player.currentTime > 3)
                        player.currentTime = Math.max(0, b.end(b.length - 1) - 0.5);
                });
                queue.push(head);
            }
            else
                queue.push(bytes);
            say(l10n('workbench.ui.received-bytes', '{received} bytes', { received }));
            pump();
            if (queue.length > QUEUED && !failed)
                return new Promise(r => waiting.push(r));
        };
    }
    else {
        el.append(notice(l10n('workbench.ui.path-is-not-played-live-here', '{path} is not played live here ({value}); open it from {host}\'s files when it ends.', { path, value: kind === 'webm' || kind === 'mp4' ? l10n('workbench.ui.this-browser-has-no-mediasource', 'This browser has no MediaSource') : l10n('workbench.ui.this-page-plays-a-growing-mjpeg', 'This page plays a growing .mjpeg, .webm or fragmented .mp4 live'), host }), 'muted'), status);
        onBytes = () => say(l10n('workbench.ui.received-bytes', '{received} bytes', { received }));
    }
    let skipped = 0, tries = 0;
    // The other host reads a file of one of its drives: the drive's mount name and the path in it.
    const at = isAddress(path) ? parseAddress(path) : null;
    const options = { mount: at ? at.drive.split('/').pop() : 'home', path: at ? at.path : path, offset: 0, ...(kind === 'mjpeg' ? { live: true } : {}) };
    const handlers = {
        // onData returns the page's pending work on the push; the next credit waits for it.
        onData: d => {
            if (closed)
                return;
            if (d.kind === 'bytes') {
                received += d.bytes.length;
                return onBytes(d.bytes);
            }
            if (d.kind === 'skipped') {
                skipped += d.to - d.from;
                pending = new Uint8Array(0);
                say(l10n('workbench.ui.received-bytes-this-view-fell-behind', '{received} bytes · this view fell behind and moved to a frame near the end ({skipped} bytes of the file not shown; the file on {host} has them)', { received, skipped, host }));
            }
            else if (d.kind === 'reset')
                say(l10n('workbench.ui.the-file-shrank-to-size-bytes', 'The file was rewritten on {host} (now {size} bytes): not a recording that only grows', { size: d.size, host }));
        },
        onEnd: end
    };
    // A stream is listed on open, before its first byte creates the file. Ask again each second, up to a minute, so a
    // starting recording is not given up on.
    const attempt = () => follow(host, options, handlers).then(f => { handle = f; if (closed)
        f.close(); }, e => {
        if (!closed && /does not exist/.test(e.message) && ++tries <= 60) {
            say(l10n('workbench.ui.waiting-for-host-to-write-the', 'Waiting for {host} to write the first bytes ({tries})…', { host, tries }));
            return void setTimeout(attempt, 1000);
        }
        say(l10n('workbench.ui.not-followed-message', 'Not followed: {message}', { message: e.message }));
    });
    void attempt();
    return { el, /** What this view is doing now (for the status line and the checks). */ state: () => ({ kind, received, skipped, tries, ...(soundOnly ? { audio: { level: sound.level, playing: sound.playing, graph: sound.graph } } : {}), ...inside() }), close() { closed = true; handle?.close(); sound.stop?.(); if (url)
            URL.revokeObjectURL(url); } };
}

/** The peak bars kept: the waveform is a rolling history of what has played, oldest at the left. */
const WAVE_BARS = 160, WAVE_H = 72;
/**
 * The product's controls for a sound-only stream: its waveform while it plays (an AnalyserNode on the element's own
 * output, drawn as a rolling history of peaks) and play/pause, mute and volume. The audio graph is made on the first
 * click: a MediaElementSource through a context the page may not start would silence the element, and a muted
 * autoplay needs no graph. Nothing is invented for silence: the line stays flat.
 */
function audioControls(media, state) {
    const canvas = h('canvas', { class: 'ev-wave', width: WAVE_BARS * 4, height: WAVE_H, role: 'img', 'aria-label': l10n('workbench.ui.waveform', 'Waveform') });
    const draw = canvas.getContext('2d');
    const bars = new Float32Array(WAVE_BARS);
    const play = button(l10n('workbench.ui.play', 'Play'), () => { if (media.paused)
        void media.play().catch(() => { });
    else
        media.pause(); }, { class: 'quiet' });
    const mute = button(l10n('workbench.ui.mute', 'Mute'), () => { media.muted = !media.muted; paint(); }, { class: 'quiet' });
    const volume = h('input', { type: 'range', min: '0', max: '100', value: '100', class: 'ev-volume', 'aria-label': l10n('workbench.ui.volume', 'Volume') });
    const paint = () => { play.textContent = media.paused ? l10n('workbench.ui.play', 'Play') : l10n('workbench.ui.pause', 'Pause'); mute.textContent = media.muted ? l10n('workbench.ui.unmute', 'Unmute') : l10n('workbench.ui.mute', 'Mute'); };
    let graph = null, frame = 0;
    // The view closing stops the drawing and the sound: nothing keeps playing behind a pane that is gone.
    state.stop = () => { cancelAnimationFrame(frame); graph?.stop?.(); try {
        media.pause();
    }
    catch { /* gone */ } };
    const paintWave = () => {
        const w = canvas.width, hgt = canvas.height, bw = w / WAVE_BARS, mid = hgt / 2;
        draw.clearRect(0, 0, w, hgt);
        draw.fillStyle = getComputedStyle(canvas).color || '#ededed';
        for (let i = 0; i < WAVE_BARS; i++) {
            const a = Math.min(1, bars[i]), bar = Math.max(1, a * (mid - 1));
            draw.fillRect(i * bw, mid - bar, Math.max(1, bw - 1), bar * 2);
        }
    };
    const listen = () => {
        if (graph)
            return graph;
        const Ctx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
        if (!Ctx)
            return null;
        const ctx = new Ctx(), source = ctx.createMediaElementSource(media), analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);
        analyser.connect(ctx.destination);
        void ctx.resume?.().catch(() => { });
        const data = new Uint8Array(analyser.fftSize);
        const tick = () => {
            if (media.paused) {
                frame = 0;
                return;
            }
            analyser.getByteTimeDomainData(data);
            let peak = 0;
            for (const v of data)
                peak = Math.max(peak, Math.abs(v - 128) / 128);
            state.level = peak;
            bars.copyWithin(0, 1);
            bars[WAVE_BARS - 1] = peak;
            paintWave();
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        state.graph = true;
        graph = { ctx, analyser, data, stop: () => { cancelAnimationFrame(frame); void ctx.close?.().catch(() => { }); } };
        return graph;
    };
    play.addEventListener('click', listen, { once: false });
    volume.addEventListener('input', () => { listen(); media.volume = Number(volume.value) / 100; media.muted = media.volume === 0; paint(); });
    mute.addEventListener('click', () => listen());
    media.addEventListener('play', () => { state.playing = true; listen(); paint(); });
    media.addEventListener('pause', () => { state.playing = false; paint(); });
    paint();
    paintWave();
    const controls = h('div', { class: 'toolbar ev-audio-controls' }, play, mute, volume);
    return [canvas, controls];
}
