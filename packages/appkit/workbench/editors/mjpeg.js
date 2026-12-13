/**
 * A player for `video.mjpeg` (a stream's Motion-JPEG recording: stamped JPEG frames, domain/world/mjpeg.js). Browsers
 * have no <video> for MJPEG, so this shows the frame at the current time in an <img> and behaves like the parts of an
 * HTMLMediaElement the stream viewer and the run replay drive: currentTime, duration, paused, playbackRate, play(),
 * pause(), readyState. Times come from each frame's own stamp (from `start`, the stream's start, when given). For a file
 * with no stamps, the player shows the frames in order at 1 s per frame and says that the timing is not known.
 */
import { h, button } from '../dom.js';
import { parseMjpeg, frameTimes, frameAt } from '../../../domain/world/mjpeg.js';
import { l10n } from '../i18n.js';

const clock = s => Number.isFinite(s) ? `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}` : '–';

/** → { el, url: null, parsed, stamped, dispose() }; `el` is a <div> carrying the media-element surface. */
export function mjpegPlayer(bytes, { start = null, controls = true, className = 'sv-video', loop = false } = {}) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const parsed = parseMjpeg(data), { times, duration, stamped } = frameTimes(parsed.frames, start);
    const img = h('img', { class: 'ev-mjpeg-frame', alt: '' });
    const label = h('span', { class: 'ed-ro' });
    const el = h('div', { class: `${className} ev-mjpeg` }, img);
    let url = null, shown = -2, t = 0, paused = true, rate = 1, raf = 0, last = 0;
    const show = () => {
        const i = frameAt(times, t);
        if (i === shown)
            return;
        shown = i;
        // Which frame shows, for a person's devtools and the replay's checks.
        el.dataset.frame = String(i);
        if (url)
            URL.revokeObjectURL(url);
        url = null;
        if (i < 0) {
            img.removeAttribute('src');
        }
        else {
            const f = parsed.frames[i];
            url = URL.createObjectURL(new Blob([data.subarray(f.offset, f.offset + f.length)], { type: 'image/jpeg' }));
            img.src = url;
        }
        // Before the first frame's stamp, nothing was captured yet. The picture is empty and says so.
        label.textContent = `${clock(t)} / ${clock(duration)} · ${i < 0 ? l10n('workbench.ui.no-frame-yet-length-frames', 'No frame yet ({length} frames)', { length: parsed.frames.length }) : `frame ${i + 1} of ${parsed.frames.length}`}${i >= 0 && parsed.frames[i].t ? ` · ${parsed.frames[i].t}` : ''}`;
        if (range)
            range.value = String(t);
    };
    const tick = now => {
        if (paused)
            return;
        t = Math.min(duration, t + (now - last) / 1000 * rate);
        last = now;
        show();
        if (t >= duration) {
            // A wall of cameras loops, so the picture keeps moving (a recording that ends is a recording, not a frozen frame).
            if (loop) {
                t = 0;
                raf = requestAnimationFrame(tick);
                return;
            }
            el.pause();
            el.dispatchEvent(new Event('ended'));
            return;
        }
        raf = requestAnimationFrame(tick);
    };
    Object.defineProperties(el, {
        currentTime: { get: () => t, set: v => { t = Math.max(0, Math.min(duration, Number(v) || 0)); show(); el.dispatchEvent(new Event('timeupdate')); } },
        duration: { get: () => parsed.frames.length ? duration : NaN },
        paused: { get: () => paused },
        playbackRate: { get: () => rate, set: v => { rate = Number(v) > 0 ? Number(v) : 1; } },
        readyState: { get: () => 4 },
        // The picture's own size, as a <video> has it: the run replay places pins on it (a phone's frame is portrait).
        videoWidth: { get: () => img.naturalWidth },
        videoHeight: { get: () => img.naturalHeight },
        picture: { get: () => img },
        play: { value: () => { if (paused && parsed.frames.length) {
                if (t >= duration)
                    t = 0;
                paused = false;
                last = performance.now();
                raf = requestAnimationFrame(tick);
                if (playBtn)
                    playBtn.textContent = 'pause';
                el.dispatchEvent(new Event('play'));
            } return Promise.resolve(); } },
        pause: { value: () => { if (!paused) {
                paused = true;
                cancelAnimationFrame(raf);
                if (playBtn)
                    playBtn.textContent = 'play';
                el.dispatchEvent(new Event('pause'));
            } } }
    });
    let range = null, playBtn = null;
    if (controls) {
        playBtn = button(l10n('workbench.ui.play', 'Play'), () => (paused ? el.play() : el.pause()), { title: l10n('workbench.ui.play-pause', 'Play / pause') });
        range = h('input', { type: 'range', min: '0', max: String(duration), step: '0.01', value: '0', 'aria-label': l10n('workbench.ui.position', 'Position'), onInput: e => { el.currentTime = Number(e.target.value); } });
        el.append(h('div', { class: 'toolbar ev-mjpeg-controls' }, playBtn, range, label));
    }
    let sized = false;
    img.addEventListener('load', () => { if (!sized) {
        sized = true;
        el.dispatchEvent(new Event('loadedmetadata'));
    } });
    const notes = [];
    if (!stamped && parsed.frames.length)
        notes.push(l10n('workbench.ui.these-frames-carry-no-capture-time', 'These frames carry no capture time: shown in order at 1 s each; the timing is not known.'));
    if (parsed.incomplete)
        notes.push(l10n('workbench.ui.the-last-incomplete-byte-s-are', 'The last {incomplete} byte(s) are an unfinished frame (the recording may still be growing).', { incomplete: parsed.incomplete }));
    for (const p of parsed.problems.slice(0, 5))
        notes.push(p.message);
    if (!parsed.frames.length)
        notes.push(l10n('workbench.ui.no-whole-frame-yet', 'No whole frame yet.'));
    if (notes.length)
        el.append(h('div', { class: 'sv-note warn' }, notes.join(' ')));
    show();
    const dispose = () => { el.pause(); if (url)
        URL.revokeObjectURL(url); url = null; };
    return { el, url: null, parsed, stamped, label, dispose };
}
